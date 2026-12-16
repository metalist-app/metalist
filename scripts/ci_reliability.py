"""Report completed checks without changing their result. Run from the checkout with -m scripts.ci_reliability."""

from __future__ import annotations

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
from io import BytesIO
import json
import os
from pathlib import Path
from statistics import median
from zipfile import ZipFile

from scripts.browser_priorities import priorities
from scripts.check_branch import github_read_bytes
from scripts.resolve_release_validation import BROWSER_SUITES, PUBLISH, never_started
from scripts.summarize_browser_report import (
    count_not_run, format_markdown_summary, load_reports, normalize_report, publish_summary, suite_records,
)

WINDOW_DAYS = 30
REPOSITORY = "metalist-app/metalist"
RUN_URL = f"https://github.com/{REPOSITORY}/actions/runs"
RECORD_NAME = "ci-observation"
MAX_RECORD_BYTES = 2_000_000
MAX_LINKS = 50
TOP_PROBLEMS = 15
API_SEARCH_LIMIT = 1000
# Keep the one-time backfill bounded even when the previous month had many failures.
HISTORY_WORKERS = 3
SCALE_STEP = "Run the scale suite in Chrome"
SCALE_OS = {"ubuntu-latest": "linux", "windows-latest": "win32"}
SLICE_STEPS = ("Run slice ", "Run touched suites in ", "Run the touched suites again in ")
TEST_STEPS = (*SLICE_STEPS, SCALE_STEP, "Run Python unit suite", "Run macOS Python unit suite", "Run JavaScript unit suite",
              "Run CI-tooling ", "Run one cold browser ", "Run repeated cold starts ",
              "Smoke test installed CLI", "Test real uv update")
RUN_FIELDS = ("id", "name", "event", "head_sha", "created_at", "run_attempt", "conclusion")
MAIN_PUSH = "Main pushes"
BRANCH = "Feature branches"
NIGHTLY = "Nightly"
MANUAL_MAIN = "Manual on main"
OTHER = "Other runs"


def problem(job: dict) -> dict:
    """Record the observable failure stage. A failed test step says nothing about fault in the app vs the test."""
    failed = [step["name"] for step in job["steps"] if step["conclusion"] == "failure"]
    category = "Other check"
    if never_started(job):
        category = "No runner"
    elif job["conclusion"] in ("cancelled", "timed_out"):
        category = "Interrupted"
    elif failed and failed[0].startswith(TEST_STEPS):
        category = "Test step"
    return dict(category=category, job=job["name"], steps=failed, attempt=job["run_attempt"], id=job["id"])


def scale_reports(jobs: list[dict]) -> list[dict]:
    """Scale has its own job. An installation failure or an interrupted measurement is not a scale result."""
    reports = []
    for job in jobs:
        if not job["name"].startswith("scale on "):
            continue
        for step in job["steps"]:
            if step["name"] != SCALE_STEP or step["conclusion"] not in ("success", "failure"):
                continue
            elapsed = datetime.fromisoformat(step["completed_at"]) - datetime.fromisoformat(step["started_at"])
            result = dict(suite="scale", passed=step["conclusion"] == "success",
                          isolated=True, seconds=elapsed.total_seconds(), logPath=None)
            os_name = job["name"].removeprefix("scale on ").split()[0]
            reports.append(dict(browser="chrome", platform=SCALE_OS[os_name], results=[result]))
    return reports


def _matrix(job: dict) -> tuple[int, str]:
    for prefix in ("branch suites (", "repeat ", "scale on "):
        if job["name"].startswith(prefix):
            return job["run_attempt"], prefix
    if job["name"].startswith(("chrome slice ", "firefox slice ")):
        return job["run_attempt"], "suites"
    return job["run_attempt"], job["name"]


def _record(run: dict, jobs: list[dict]) -> dict:
    failed_matrices = set()
    if run["name"] == BROWSER_SUITES.name and run["event"] == "workflow_dispatch" and run["head_branch"] != "main":
        failed_matrices = {_matrix(j) for j in jobs if j["conclusion"] == "failure"}
    issues = []
    for job in jobs:
        if job["conclusion"] in ("success", "skipped"):
            continue
        issue = problem(job)
        # Matrix fail-fast can cancel a queued sibling before it ever gets a runner.
        if issue["category"] == "No runner" and _matrix(job) in failed_matrices:
            issue["category"] = "Interrupted"
        issues.append(issue)
    return {**{field: run[field] for field in RUN_FIELDS}, "problems": issues, "suites": [], "missing": None}


def _issues(record: dict) -> list[str]:
    lines = []
    for issue in record["problems"]:
        job_id = int(issue["id"])
        details = " · ".join([issue["job"], *issue["steps"]]).replace("|", "/").replace("`", "'")
        link = f"{RUN_URL}/{int(record['id'])}/job/{job_id}"
        lines.append(f"- [{issue['category']}]({link}) · attempt {issue['attempt']} · `{details}`")
    return lines


def observe(run: dict, jobs: list[dict], folder: Path | None) -> tuple[dict, str]:
    record = _record(run, jobs)
    lines = [f"## [{run['name']} #{run['id']}]({RUN_URL}/{run['id']}) · {run['conclusion']}", "", *_issues(record)]
    if run["name"] == BROWSER_SUITES.name:
        if folder is None:
            reports = _slice_reports(int(run["id"]))
        else:
            reports = load_reports(sorted(folder.glob("browser-report-*/report.json")))
        # Only the last attempt of each slice owns a report. Reruns of never-started jobs add no observations.
        expected = {j["name"] for j in jobs if j["conclusion"] != "skipped"
                    and j["name"].startswith(("chrome slice ", "firefox slice ", "repeat ", "branch suites ("))}
        missing = len(expected) - len(reports)
        if missing < 0:
            raise ValueError("More browser artifacts than slice jobs")
        record["missing"] = missing
        record["notRun"] = count_not_run(reports)
        lines.extend(["", f"Slice reports received **{len(reports)}/{len(expected)}**."])
        if missing:
            lines.append("**Incomplete coverage.** Counts below include only observed results.")
        reports.extend(scale_reports(jobs))
        record["suites"] = suite_records(reports)
        lines.extend(["", format_markdown_summary(reports)])
    return record, "\n".join(lines)


def in_window(run: dict, now: datetime) -> bool:
    return (now - timedelta(days=WINDOW_DAYS) <= datetime.fromisoformat(run["created_at"]) <= now
            and run["conclusion"] not in (None, "cancelled", "skipped")
            and (run["event"] != "push" or run["head_branch"] == "main"))


def _suite_history(records: list[dict]) -> list[str]:
    counts = {}
    latest = {}
    for run in sorted(records, key=lambda item: item["created_at"]):
        for suite in run["suites"]:
            key = suite["suite"], suite["browser"], suite["platform"]
            if key not in counts:
                counts[key] = Counter()
            counts[key].update(runs=suite["runs"], failures=suite["failures"], mixed=int(suite["flaky"]))
            if suite["failures"]:
                latest[key] = int(run["id"])
    lines = ["### Suites with failures", "", "Mixed means a pass and a failure in the same workflow run.",
             "", "| Suite | Browser | OS | Failed / executed | Mixed runs | Latest failure |",
             "| --- | --- | --- | --- | --- | --- |"]
    for key in sorted(latest, key=lambda k: (-counts[k]["mixed"], -counts[k]["failures"], k)):
        item = counts[key]
        suite, browser, platform = key
        lines.append(f"| `{suite}` | {browser} | {platform} | {item['failures']}/{item['runs']} | "
                     f"{item['mixed']} | [run]({RUN_URL}/{latest[key]}) |")
    if not counts:
        lines.append("| No suite results available | | | | | |")
    elif not latest:
        lines.append("| No failures observed | | | | | |")
    return lines


def _run_type(record: dict) -> str:
    # in_window already excludes tag and non-main pushes.
    if record["event"] == "push":
        return MAIN_PUSH
    if record["event"] == "schedule":
        return NIGHTLY
    if record["event"] == "workflow_dispatch" and "head_branch" in record and record["head_branch"]:
        if record["head_branch"] == "main":
            return MANUAL_MAIN
        return BRANCH
    return OTHER


def _elapsed_minutes(run: dict) -> float:
    elapsed = datetime.fromisoformat(run["updated_at"]) - datetime.fromisoformat(run["created_at"])
    return elapsed / timedelta(minutes=1)


def _workflow_rows(label: str, records: list[dict]) -> list[str]:
    lines = []
    for workflow in (BROWSER_SUITES, PUBLISH):
        group = [r for r in records if r["name"] == workflow.name]
        if not group:
            continue
        issues = Counter(category for r in group for category in {i["category"] for i in r["problems"]})
        green = [r for r in group if r["conclusion"] == "success"]
        first = sum(r["run_attempt"] == 1 for r in green)
        # A median over only the timed subset would describe a different set of runs.
        if all("updated_at" in run and run["updated_at"] for run in group):
            duration = f"{median(_elapsed_minutes(run) for run in group):.1f}"
        else:
            duration = "—"
        lines.append(f"| {label} | {workflow.name} | {len(group)} | {first} | {len(green)-first} | {len(group)-len(green)} | "
                     f"{issues['No runner']} | {issues['Test step']} | {issues['Interrupted']} | {issues['Other check']} | "
                     f"{first / len(group):.1%} | {duration} |")
    return lines


def _problem_detail(issue: dict) -> str:
    job = issue["job"]
    if issue["category"] == "No runner":
        for name, platform in (("macos", "macOS"), ("windows", "Windows"), ("ubuntu", "Linux")):
            if name in job.lower():
                return platform
    if not issue["steps"]:
        return job
    step = issue["steps"][0]
    if step.startswith(SLICE_STEPS):
        return "Browser suites · " + step.split()[-1]
    return step


def _recurring_problems(records: list[dict]) -> list[str]:
    runs, jobs = Counter(), Counter()
    for record in records:
        keys = [(issue["category"], _problem_detail(issue)) for issue in record["problems"]]
        runs.update(set(keys))
        jobs.update(keys)
    if not jobs:
        return []
    lines = ["### Most frequent job problems", "",
             "| Category | Step or platform | Affected runs | Job attempts |",
             "| --- | --- | --- | --- |"]
    for key in sorted(jobs, key=lambda k: (-runs[k], -jobs[k], k))[:TOP_PROBLEMS]:
        category, detail = key
        lines.append(f"| {category} | {detail.replace('|', '/')} | {runs[key]} | {jobs[key]} |")
    return lines


def _history_details(label: str, records: list[dict]) -> list[str]:
    lines = ["", f"## {label}", "", *_recurring_problems(records)]
    browser = [r for r in records if r["name"] == BROWSER_SUITES.name]
    absent = sum(r["missing"] is None for r in browser)
    missing = sum(r["missing"] for r in browser if r["missing"] is not None)
    not_run = sum(r["notRun"] for r in browser if "notRun" in r)
    lines.extend(["", f"Coverage gaps · browser runs without a summary **{absent}** · missing slice reports **{missing}**"
                  f" · queued executions stopped early **{not_run}**",
                  "", *_suite_history(browser)])
    return lines


def history_markdown(records: list[dict]) -> str:
    title = f"## CI reliability over the last {WINDOW_DAYS} days"
    if not records:
        return f"{title}\n\nNo completed checks in this window."
    groups: dict[str, list[dict]] = {label: [] for label in (MAIN_PUSH, BRANCH, NIGHTLY, MANUAL_MAIN, OTHER)}
    for run in records:
        groups[_run_type(run)].append(run)
    lines = [title, "",
             "Counts are workflow runs. Each issue column counts affected runs once, including earlier attempts. "
             "One run can have several issues. Tags and cancelled runs are excluded. "
             "Elapsed time runs from creation to last update, including queueing and retries.", "",
             "| Run type | Workflow | Runs | Passed first try | Recovered | Ended red | No runner | Test step | "
             "Interrupted | Other check | First try % | Median min |",
             "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |"]
    for label, group in groups.items():
        lines.extend(_workflow_rows(label, group))
    for label, group in groups.items():
        if group:
            lines.extend(_history_details(label, group))
    lines.extend(["", f"## Latest affected jobs (up to {MAX_LINKS})", ""])
    links = [f"{line} · {_run_type(r)}" for r in sorted(records, key=lambda r: r["created_at"], reverse=True)
             for line in _issues(r)]
    lines.extend(links[:MAX_LINKS])
    return "\n".join(lines)


def _list(path: str, key: str) -> list[dict]:
    endpoint = f"repos/{REPOSITORY}/actions/{path}"
    pages = json.loads(github_read_bytes("gh", "api", "--paginate", "--slurp", endpoint))
    rows = [item for page in pages for item in page[key]]
    if key == "workflow_runs" and len(rows) >= API_SEARCH_LIMIT:
        raise ValueError("GitHub's filtered run search reached its limit. Split the date range.")
    return rows


def _jobs(run: dict) -> list[dict]:
    run_id = int(run["id"])
    return [job for attempt in range(1, run["run_attempt"] + 1)
            for job in _list(f"runs/{run_id}/attempts/{attempt}/jobs?per_page=100", "jobs")]


def _artifact_json(artifact_id: int, member: str) -> dict:
    endpoint = f"repos/{REPOSITORY}/actions/artifacts/{artifact_id}/zip"
    archive = github_read_bytes("gh", "api", endpoint)
    with ZipFile(BytesIO(archive)) as bundle:
        if bundle.getinfo(member).file_size > MAX_RECORD_BYTES:
            raise ValueError(f"Oversized CI artifact member {member}")
        return json.loads(bundle.read(member))


def _download(artifact_id: int) -> dict:
    return _artifact_json(artifact_id, "observation.json")


def _slice_reports(run_id: int) -> list[dict]:
    # A nightly has 100 reports. Just one failure log pushes a report onto page two.
    artifacts = _list(f"runs/{run_id}/artifacts?per_page=100", "artifacts")
    ids = [int(item["id"]) for item in artifacts if item["name"].startswith("browser-report-") and not item["expired"]]
    def read_slice(artifact_id: int) -> dict:
        return normalize_report(_artifact_json(artifact_id, "report.json"), linux_slice=True)
    with ThreadPoolExecutor(max_workers=HISTORY_WORKERS) as pool:
        return list(pool.map(read_slice, ids))


def _observations(since: str) -> dict[tuple[int, int], dict]:
    # Only trust artifacts from our own reporting workflow, never a same-named artifact from a test.
    sources = _list(f"workflows/ci-reliability.yml/runs?created=>={since}&per_page=100", "workflow_runs")
    allowed = {run["id"] for run in sources if run["event"] == "workflow_run"}
    artifacts = _list(f"artifacts?name={RECORD_NAME}&per_page=100", "artifacts")
    ids = [int(item["id"]) for item in sorted(artifacts, key=lambda a: a["created_at"])
           if not item["expired"] and item["workflow_run"]["id"] in allowed]
    records = {}
    with ThreadPoolExecutor(max_workers=HISTORY_WORKERS) as pool:
        for row in pool.map(_download, ids):
            records[row["id"], row["run_attempt"]] = row
    return records


def _backfill(run: dict) -> dict:
    # Checks before rollout have no consolidated artifact. Job metadata still identifies
    # failed steps and attempts that never got a machine, even after the logs expire.
    jobs = []
    if run["conclusion"] != "success" or run["run_attempt"] > 1:
        jobs = _jobs(run)
    return _record(run, jobs)


def history(now: datetime, *, jobs_only: bool) -> list[dict]:
    since = (now - timedelta(days=WINDOW_DAYS)).date().isoformat()
    saved = {}
    if not jobs_only:
        saved = _observations(since)
    runs_in_window = []
    for workflow in (BROWSER_SUITES, PUBLISH):
        runs = _list(f"workflows/{workflow.file}/runs?created=>={since}&per_page=100", "workflow_runs")
        runs_in_window.extend(run for run in runs if in_window(run, now))

    def history_record(run: dict) -> dict:
        key = run["id"], run["run_attempt"]
        if key in saved and all(saved[key][field] == run[field] for field in RUN_FIELDS):
            record = saved[key]
        else:
            record = _backfill(run)
        # The run list supplies metadata even for old observations without losing their suite results.
        return dict(record, head_branch=run["head_branch"], updated_at=run["updated_at"])

    with ThreadPoolExecutor(max_workers=HISTORY_WORKERS) as pool:
        return sorted(pool.map(history_record, runs_in_window), key=lambda r: r["created_at"], reverse=True)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="command", required=True)
    current = commands.add_parser("observe")
    current.add_argument("reports", type=Path, nargs="?", help="Read local slice reports instead of downloading them")
    current.add_argument("output", type=Path)
    rolling = commands.add_parser("history")
    rolling.add_argument("output", type=Path)
    rolling.add_argument("--priorities", type=Path, help="Write browser suite priorities for future checks")
    rolling.add_argument("--jobs-only", action="store_true", help="Read job metadata before the reporting workflow exists")
    args = parser.parse_args()
    if args.command == "observe":
        event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text(encoding="utf-8"))
        run = event["workflow_run"]
        record, markdown = observe(run, _jobs(run), args.reports)
        args.output.write_text(json.dumps(record), encoding="utf-8")
    else:
        now = datetime.now(timezone.utc)
        records = history(now, jobs_only=args.jobs_only)
        markdown = history_markdown(records)
        args.output.write_text(json.dumps(dict(asOf=now.isoformat(), runs=records)), encoding="utf-8")
        if args.priorities is not None:
            scores = priorities(records, now)
            args.priorities.write_text(json.dumps(scores, allow_nan=False), encoding="utf-8")
    publish_summary(markdown + '\n')


if __name__ == "__main__":
    main()
