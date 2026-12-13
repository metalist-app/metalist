"""Aggregate one or more browser suite JSON reports into a flake and timing summary."""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
from dataclasses import dataclass
from pathlib import Path

TOP_SLOWEST_LIMIT = 15
MILLISECONDS_PRECISION = 1
JSON_INDENT = 2
EXIT_OK = 0


@dataclass
class SuiteAggregate:
    suite: str
    browser: str
    platform: str
    runs: int
    passes: int
    failures: int
    total_seconds: float
    max_seconds: float
    isolated: bool
    log_paths: list[str]

    def add(self, item: dict) -> None:
        self.runs += 1
        if item["passed"]:
            self.passes += 1
        else:
            self.failures += 1
            log_path = item["logPath"]
            if isinstance(log_path, str) and log_path != "":
                self.log_paths.append(log_path)
        elapsed = float(item["seconds"])
        self.total_seconds += elapsed
        self.max_seconds = max(self.max_seconds, elapsed)


def _validate_result(key: tuple[str, str, str], item: dict) -> None:
    suite, browser, _ = key
    if not all(re.fullmatch(r"[A-Za-z0-9_.-]+", part) for part in key):
        raise ValueError("Invalid suite or environment name")
    if not isinstance(item["passed"], bool) or ("browser" in item and item["browser"] != browser):
        raise ValueError(f"Invalid result for {suite}")


def normalize_report(data: dict, *, linux_slice: bool) -> dict:
    # Earlier slice artifacts predate the platform field. All three slice jobs run on Linux.
    if "platform" not in data and linux_slice:
        data["platform"] = "linux"
    if data["browser"] == "firefox":
        # The registry explicitly skips phone on Firefox, which has no touch emulation.
        data["results"] = [r for r in data["results"] if r["suite"] != "phone" or not r["passed"]]
    return data


def load_reports(paths: list[Path]) -> list[dict]:
    reports = []
    for path in paths:
        if not path.is_file():
            continue
        data = json.loads(path.read_text(encoding="utf-8"))
        reports.append(normalize_report(data, linux_slice=path.parent.name.startswith("browser-report-")))
    return reports


def aggregate_reports(reports: list[dict]) -> dict[tuple[str, str, str], SuiteAggregate]:
    """Only compare observations within one workflow run and one environment."""
    by_suite: dict[tuple[str, str, str], SuiteAggregate] = {}
    for report in reports:
        browser, platform = report["browser"], report["platform"]
        for item in report["results"]:
            suite = item["suite"]
            key = suite, browser, platform
            _validate_result(key, item)
            if key not in by_suite:
                by_suite[key] = SuiteAggregate(
                    suite=suite, browser=browser, platform=platform,
                    runs=0, passes=0, failures=0, total_seconds=0.0, max_seconds=0.0,
                    isolated=item["isolated"], log_paths=[],
                )
            by_suite[key].add(item)
    return by_suite


def _failure_tables(flaky: list[SuiteAggregate], consistent_failures: list[SuiteAggregate],
                    singles: list[SuiteAggregate]) -> list[str]:
    lines = []
    groups = (("Mixed results", flaky), ("Failed every round", consistent_failures), ("Failed once, no repeat", singles))
    for heading, entries in groups:
        if not entries:
            continue
        lines.extend([f"#### {heading}", "", "| Suite | Pass/Runs | Browser | OS | Max (s) |",
                      "| --- | --- | --- | --- | --- |"])
        for item in sorted(entries, key=lambda entry: (entry.suite, entry.browser, entry.platform)):
            lines.append(f"| `{item.suite}` | {item.passes}/{item.runs} | {item.browser} | {item.platform} | {item.max_seconds:.1f} |")
        lines.append("")

    return lines


def count_not_run(reports: list[dict]) -> int:
    return sum(len(report["notRun"]) for report in reports if "notRun" in report)


def _early_stop(reports: list[dict]) -> list[str]:
    skipped = count_not_run(reports)
    if not skipped:
        return []
    return [f"**Stopped early.** {skipped} queued executions did not run. See each slice report for names.", ""]


def format_markdown_summary(reports: list[dict]) -> str:
    if not reports:
        return "No browser suite report files found.\n"
    aggregates = aggregate_reports(reports)
    flaky = [item for item in aggregates.values() if item.passes > 0 and item.failures > 0]
    consistent_failures = [item for item in aggregates.values() if item.passes == 0 and item.failures > 1]
    singles = [item for item in aggregates.values() if item.runs == 1 and item.failures == 1]
    slowest = sorted(aggregates.values(), key=lambda item: item.max_seconds, reverse=True)[:TOP_SLOWEST_LIMIT]

    total_passed = sum(item.passes for item in aggregates.values())
    total_failed = sum(item.failures for item in aggregates.values())
    total_runs = total_passed + total_failed

    lines = [
        "### Browser Suite Execution Summary",
        "",
        f"- **Runs**: {total_runs} ({total_passed} passed, {total_failed} failed)",
        f"- **Flaky suites (mixed pass/fail)**: {len(flaky)}",
        f"- **Consistent failures**: {len(consistent_failures)}",
        f"- **Single failures**: {len(singles)}",
        "",
    ]

    lines.extend(_early_stop(reports))
    lines.extend(_failure_tables(flaky, consistent_failures, singles))

    lines.extend(["#### Slowest Suites", "", "| Suite | Browser | OS | Mode | Runs | Max (s) |",
                  "| --- | --- | --- | --- | --- | --- |"])
    for item in slowest:
        mode = "warm"
        if item.isolated:
            mode = "isolated"
        lines.append(f"| `{item.suite}` | {item.browser} | {item.platform} | {mode} | {item.runs} | {item.max_seconds:.1f} |")
    lines.append("")
    return "\n".join(lines)


def suite_records(reports: list[dict]) -> list[dict]:
    return [
        {
            "suite": entry.suite, "browser": entry.browser, "platform": entry.platform,
            "runs": entry.runs, "passes": entry.passes, "failures": entry.failures,
            "flaky": entry.passes > 0 and entry.failures > 0,
            "maxSeconds": round(entry.max_seconds, MILLISECONDS_PRECISION),
            "totalSeconds": round(entry.total_seconds, MILLISECONDS_PRECISION),
            "isolated": entry.isolated,
        }
        for _, entry in sorted(aggregate_reports(reports).items())
    ]


def publish_summary(markdown: str) -> None:
    print(markdown)

    if "GITHUB_STEP_SUMMARY" in os.environ and os.environ["GITHUB_STEP_SUMMARY"] != "":
        summary_path = Path(os.environ["GITHUB_STEP_SUMMARY"])
        with summary_path.open("a", encoding="utf-8") as handle:
            handle.write(markdown)


def main() -> int:
    parser = argparse.ArgumentParser(description="Summarize browser suite JSON reports.")
    parser.add_argument("reports", nargs="+", type=Path, help="Report JSON files to summarize")
    parser.add_argument("--json-out", type=Path, help="Optional merged JSON flake summary output path")
    args = parser.parse_args()

    reports = load_reports(args.reports)
    markdown = format_markdown_summary(reports)
    publish_summary(markdown)

    if args.json_out is not None:
        payload = {"suites": suite_records(reports)}
        args.json_out.write_text(json.dumps(payload, indent=JSON_INDENT) + "\n", encoding="utf-8")
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
