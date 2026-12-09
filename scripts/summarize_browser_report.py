"""Aggregate one or more browser suite JSON reports into a flake and timing summary."""

from __future__ import annotations

import argparse
import json
import os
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
    runs: int
    passes: int
    failures: int
    total_seconds: float
    max_seconds: float
    isolated: bool
    log_paths: list[str]


def _load_reports(paths: list[Path]) -> list[dict[str, object]]:
    loaded: list[dict[str, object]] = []
    for path in paths:
        if not path.is_file():
            continue
        loaded.append(json.loads(path.read_text(encoding="utf-8")))
    return loaded


def aggregate_reports(reports: list[dict[str, object]]) -> dict[str, SuiteAggregate]:
    by_suite: dict[str, SuiteAggregate] = {}
    for report in reports:
        raw_results = report["results"]
        assert isinstance(raw_results, list)
        for item in raw_results:
            suite = str(item["suite"])
            passed = bool(item["passed"])
            elapsed = float(item["seconds"])
            isolated = bool(item["isolated"])
            log_path = item["logPath"]
            if suite not in by_suite:
                by_suite[suite] = SuiteAggregate(
                    suite=suite,
                    runs=0,
                    passes=0,
                    failures=0,
                    total_seconds=0.0,
                    max_seconds=0.0,
                    isolated=isolated,
                    log_paths=[],
                )
            entry = by_suite[suite]
            entry.runs += 1
            if passed:
                entry.passes += 1
            else:
                entry.failures += 1
                if isinstance(log_path, str) and log_path != "":
                    entry.log_paths.append(log_path)
            entry.total_seconds += elapsed
            if elapsed > entry.max_seconds:
                entry.max_seconds = elapsed
    return by_suite


def format_markdown_summary(reports: list[dict[str, object]]) -> str:
    if not reports:
        return "No browser suite report files found.\n"
    aggregates = aggregate_reports(reports)
    flaky = [item for item in aggregates.values() if item.passes > 0 and item.failures > 0]
    consistent_failures = [item for item in aggregates.values() if item.passes == 0 and item.failures > 0]
    slowest = sorted(aggregates.values(), key=lambda item: item.max_seconds, reverse=True)[:TOP_SLOWEST_LIMIT]

    total_runs = sum(item.runs for item in aggregates.values())
    total_passed = sum(item.passes for item in aggregates.values())
    total_failed = sum(item.failures for item in aggregates.values())

    lines = [
        "### Browser Suite Execution Summary",
        "",
        f"- **Runs**: {total_runs} ({total_passed} passed, {total_failed} failed)",
        f"- **Flaky suites (mixed pass/fail)**: {len(flaky)}",
        f"- **Consistent failures**: {len(consistent_failures)}",
        "",
    ]

    if flaky:
        lines.extend(["#### Flaky Suites", "", "| Suite | Pass/Runs | Max (s) |", "| --- | --- | --- |"])
        for item in sorted(flaky, key=lambda entry: entry.suite):
            lines.append(f"| `{item.suite}` | {item.passes}/{item.runs} | {item.max_seconds:.1f} |")
        lines.append("")

    if consistent_failures:
        lines.extend(["#### Failed Suites", "", "| Suite | Pass/Runs | Max (s) |", "| --- | --- | --- |"])
        for item in sorted(consistent_failures, key=lambda entry: entry.suite):
            lines.append(f"| `{item.suite}` | {item.passes}/{item.runs} | {item.max_seconds:.1f} |")
        lines.append("")

    lines.extend(["#### Slowest Suites", "", "| Suite | Mode | Runs | Max (s) |", "| --- | --- | --- | --- |"])
    for item in slowest:
        mode = "warm"
        if item.isolated:
            mode = "isolated"
        lines.append(f"| `{item.suite}` | {mode} | {item.runs} | {item.max_seconds:.1f} |")
    lines.append("")
    return "\n".join(lines)


def main() -> int:
    parser = argparse.ArgumentParser(description="Summarize browser suite JSON reports.")
    parser.add_argument("reports", nargs="+", type=Path, help="Report JSON files to summarize")
    parser.add_argument("--json-out", type=Path, help="Optional merged JSON flake summary output path")
    args = parser.parse_args()

    reports = _load_reports(args.reports)
    markdown = format_markdown_summary(reports)
    print(markdown)

    if "GITHUB_STEP_SUMMARY" in os.environ and os.environ["GITHUB_STEP_SUMMARY"] != "":
        summary_path = Path(os.environ["GITHUB_STEP_SUMMARY"])
        with summary_path.open("a", encoding="utf-8") as handle:
            handle.write(markdown)

    if args.json_out is not None:
        aggregates = aggregate_reports(reports)
        payload = {
            "suites": [
                {
                    "suite": entry.suite,
                    "runs": entry.runs,
                    "passes": entry.passes,
                    "failures": entry.failures,
                    "flaky": entry.passes > 0 and entry.failures > 0,
                    "maxSeconds": round(entry.max_seconds, MILLISECONDS_PRECISION),
                    "isolated": entry.isolated,
                }
                for entry in sorted(aggregates.values(), key=lambda item: item.suite)
            ],
        }
        args.json_out.write_text(json.dumps(payload, indent=JSON_INDENT) + "\n", encoding="utf-8")
    return EXIT_OK


if __name__ == "__main__":
    sys.exit(main())
