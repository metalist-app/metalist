"""Run both GitHub workflows on the current feature branch, before it merges (AGENTS.md,
"Check Before Merging"; decided 2026-11-18 after a push to main went red in suites the
change had not touched).

    git push -u origin feature/my-branch
    .venv/bin/python scripts/check_branch.py

After pushing main, follow its push runs without dispatching another matrix:

    .venv/bin/python scripts/check_branch.py --watch-main <full-commit-sha>

It starts "Publish to PyPI" (Linux only, the installed package opened in Chrome and Firefox
included; every system with --full; nothing is published) and "Browser suites" on the
branch's pushed commit, waits for both, and prints each failed job.
Exit status 1 when either fails. The branch must be pushed and clean: GitHub runs commits.
A release's evidence is still the push to main (scripts/release.py); this run only shows a
red run before main has it.

Since 2026-12-08 (AGENTS.md, "Browser Tests Wait for a Fact, Never for a Time") "Browser suites"
also runs the ShockHarness gate, and every suite the branch touched five more times in each
browser (scripts/changed-browser-suites.mjs). A job GitHub never started (no machine, no step,
as when macOS runners are short) has no result: it is started again, up to three times, as
scripts/release.py does; a job that ran and failed never is.
"""

from __future__ import annotations

import argparse
import json
import math
import re
import subprocess
import sys
import time
from datetime import datetime, timezone

PUBLISH = "Publish to PyPI"
BROWSER_SUITES = "Browser suites"
WORKFLOWS = (PUBLISH, BROWSER_SUITES)
# The repeated runs share out the touched suites, about this many to a slice, at most this many
# slices (the whole set of suites, ten slices, is the nightly run's size).
SUITES_PER_REPEAT_SLICE = 12
MOST_REPEAT_SLICES = 10
SUITES_PER_BRANCH_SLICE = 24
MOST_BRANCH_SLICES = 5
# A job GitHub never started is started again at most this many times (scripts/release.py too).
MOST_NEVER_STARTED_RERUNS = 3
MAIN = "main"
POLL_SECONDS = 30
SECONDS_PER_MINUTE = 60
# Both workflows finish in about 20 minutes when machines are free; macOS ones can be scarce.
TIMEOUT_MINUTES = 180
RUNS_LISTED = "20"
EXIT_PASSED = 0
EXIT_FAILED = 1
EXIT_NOT_READY = 2


def _output_of(*command: str) -> str:
    return subprocess.run(command, check=True, capture_output=True, text=True).stdout.strip()


# GitHub's API drops a request now and then (a reset connection, a 502; 2026-12-08, the check
# stopped on one): a read is asked again a few times, the pause doubling, before it fails.
GITHUB_READ_TRIES = 5
GITHUB_READ_FIRST_PAUSE_SECONDS = 5
GITHUB_READ_PAUSE_GROWTH = 2
# How much of GitHub's error a retry line shows.
SHOWN_ERROR_CHARACTERS = 200
SUCCEEDED = 0


def _github_read(*command: str) -> str:
    return github_read_bytes(*command).decode("utf-8").strip()


def github_read_bytes(*command: str) -> bytes:
    """The output of a gh command that only reads, asked again while GitHub drops it."""
    pause = GITHUB_READ_FIRST_PAUSE_SECONDS
    for attempt in range(1, GITHUB_READ_TRIES + 1):
        result = subprocess.run(command, check=False, capture_output=True)
        if result.returncode == SUCCEEDED:
            return result.stdout
        error = result.stderr.decode("utf-8", errors="replace").strip()
        if attempt < GITHUB_READ_TRIES:
            print(f"GitHub did not answer ({error[:SHOWN_ERROR_CHARACTERS]}); asking again in {pause} s.")
            time.sleep(pause)
            pause *= GITHUB_READ_PAUSE_GROWTH
    raise RuntimeError(f"GitHub did not answer {' '.join(command)} after {GITHUB_READ_TRIES} tries: {error}")


def _runs_started_since(branch: str, commit: str, since: datetime) -> dict[str, dict[str, object]]:
    """This check's run of each workflow, once GitHub lists it: by workflow name."""
    if branch == MAIN:
        event = "push"
    else:
        event = "workflow_dispatch"
    listed = json.loads(_github_read(
        "gh", "run", "list", "--branch", branch, "--event", event, "--commit", commit,
        "--limit", RUNS_LISTED, "--json", "databaseId,workflowName,status,conclusion,createdAt,attempt",
    ))
    runs: dict[str, dict[str, object]] = {}
    for run in sorted(listed, key=lambda listed_run: listed_run["createdAt"]):
        created = datetime.fromisoformat(run["createdAt"].replace("Z", "+00:00"))
        if created >= since and run["workflowName"] in WORKFLOWS:
            runs[run["workflowName"]] = run
    return runs


def _jobs_not_passed(run_id: object) -> list[dict[str, object]]:
    return _unsuccessful(f"{run_id}/jobs?filter=latest&per_page=100")


def _unsuccessful(path: str) -> list[dict[str, object]]:
    # gh run view omits runner identity. A late page can contain an actual failure.
    endpoint = f"repos/{{owner}}/{{repo}}/actions/runs/{path}"
    pages = json.loads(_github_read("gh", "api", "--paginate", "--slurp", endpoint))
    return [job for page in pages for job in page["jobs"] if job["conclusion"] not in ("success", "skipped")]


def _never_started(job: dict[str, object]) -> bool:
    """Cancelled before any machine took it: no step ran (scripts/release.py, never_started)."""
    return (
        job["conclusion"] == "cancelled" and job["steps"] == []
        and "runner_id" in job and job["runner_id"] in (0, None)
        and "runner_name" in job and job["runner_name"] in ("", None)
    )


def _only_unassigned(jobs: list[dict[str, object]]) -> bool:
    return bool(jobs) and all(_never_started(job) for job in jobs)


def _check_previous_attempts(run: dict[str, object]) -> None:
    for attempt in range(1, int(run["attempt"])):
        jobs = _unsuccessful(f"{run['databaseId']}/attempts/{attempt}/jobs?per_page=100")
        if not _only_unassigned(jobs):
            raise RuntimeError(f"Run {run['databaseId']} attempt {attempt} was rerun without evidence "
                               "that only unassigned jobs needed a runner")


def _merge_base() -> str:
    _output_of("git", "fetch", "--quiet", "origin", MAIN)
    return _output_of("git", "merge-base", f"origin/{MAIN}", "HEAD")


def _changed_files(base: str) -> list[str]:
    raw = _output_of("git", "diff", "--name-only", f"{base}...HEAD")
    return [line for line in raw.splitlines() if line != ""]


def _touches_scale(changed: list[str]) -> bool:
    return any(
        path in ("scripts/browser-scale-regressions.mjs", "scripts/generate_large_vault.py")
        or path.startswith("tests/fixtures/scripted-ai/")
        for path in changed
    )


def _touched_suites(base: str) -> str:
    """The suites this branch touched directly (for 5x repeat runs), comma-separated."""
    return _output_of("node", "scripts/changed-browser-suites.mjs", base)


def _branch_suites(base: str) -> str:
    """Suites to run once on a fast branch check (touched suites, or core on shared app changes)."""
    return _output_of("node", "scripts/changed-browser-suites.mjs", "--mode", "branch", base)


def _repeat_slices(suites: str) -> str:
    count = len([suite for suite in suites.split(",") if suite != ""])
    slices = min(MOST_REPEAT_SLICES, max(1, math.ceil(count / SUITES_PER_REPEAT_SLICE)))
    return json.dumps(list(range(1, slices + 1)))


def _branch_slices(suites: str) -> str:
    count = len([suite for suite in suites.split(",") if suite != ""])
    slices = min(MOST_BRANCH_SLICES, max(1, math.ceil(count / SUITES_PER_BRANCH_SLICE)))
    return json.dumps(list(range(1, slices + 1)))


def _wait_until_completed(branch: str, commit: str, since: datetime, deadline: float,
                          awaited: dict[str, int]) -> dict[str, dict[str, object]] | None:
    """Both runs once completed, or None at the deadline."""
    while True:
        runs = _runs_started_since(branch, commit, since)
        if len(runs) == len(WORKFLOWS) and all(
            run["status"] == "completed" and int(run["attempt"]) >= awaited[name] for name, run in runs.items()
        ):
            return runs
        if time.monotonic() > deadline:
            print(f"Not finished after {TIMEOUT_MINUTES} minutes: {runs}")
            return None
        time.sleep(POLL_SECONDS)


def _completed_with_reruns(branch: str, commit: str, since: datetime) -> dict[str, dict[str, object]] | None:
    """Both runs completed, the jobs GitHub never started started again (at most
    MOST_NEVER_STARTED_RERUNS times a run); None at the deadline."""
    deadline = time.monotonic() + TIMEOUT_MINUTES * SECONDS_PER_MINUTE
    awaited = {workflow: 1 for workflow in WORKFLOWS}
    while True:
        runs = _wait_until_completed(branch, commit, since, deadline, awaited)
        if runs is None:
            return None
        restarted = False
        for workflow in WORKFLOWS:
            run = runs[workflow]
            _check_previous_attempts(run)
            attempt = int(run["attempt"])
            if run["conclusion"] != "failure" or attempt > MOST_NEVER_STARTED_RERUNS:
                continue
            not_passed = _jobs_not_passed(run["databaseId"])
            if not _only_unassigned(not_passed):
                continue
            names = ", ".join(str(job["name"]) for job in not_passed)
            print(f"GitHub never started {names}; starting them again ({attempt} of {MOST_NEVER_STARTED_RERUNS}).")
            _output_of("gh", "run", "rerun", str(run["databaseId"]), "--failed")
            awaited[workflow] = attempt + 1
            restarted = True
        if not restarted:
            return runs
        # The rerun shows as queued only after a moment; until then the run still reads completed.
        time.sleep(POLL_SECONDS)


def _reported_green(runs: dict[str, dict[str, object]]) -> bool:
    """Prints each run's result and its jobs that did not pass; whether both passed."""
    is_green = True
    for workflow in WORKFLOWS:
        run = runs[workflow]
        print(f"{str(run['conclusion']).upper():8} {workflow}  (gh run view {run['databaseId']})")
        if run["conclusion"] != "success":
            is_green = False
            for job in _jobs_not_passed(run["databaseId"]):
                print(f"         {job['conclusion']}: {job['name']}")
    return is_green


def _dispatch_arguments(*, branch: str, full: bool, repeat: bool, base: str, changed: list[str]) -> tuple[list[str], list[str], str, str]:
    scope = "branch"
    if full:
        scope = "full"
    touched = _touched_suites(base)
    branch_suites = ""
    if not full:
        branch_suites = _branch_suites(base)
    repeat_suites = ""
    if full or repeat:
        repeat_suites = touched
    run_scale = "false"
    if _touches_scale(changed):
        run_scale = "true"
    publish_cmd = ["gh", "workflow", "run", PUBLISH, "--ref", branch, "-f", f"scope={scope}"]
    browser_cmd = [
        "gh", "workflow", "run", BROWSER_SUITES, "--ref", branch,
        "-f", f"scope={scope}",
        "-f", f"branch_suites={branch_suites}",
        "-f", f"branch_shards={_branch_slices(branch_suites)}",
        "-f", f"run_scale={run_scale}",
        "-f", f"repeat_suites={repeat_suites}",
        "-f", f"repeat_shards={_repeat_slices(repeat_suites)}",
    ]
    return publish_cmd, browser_cmd, branch_suites, repeat_suites


def _follow(branch: str, commit: str, since: datetime) -> int:
    runs = _completed_with_reruns(branch, commit, since)
    if runs is None or not _reported_green(runs):
        return EXIT_FAILED
    return EXIT_PASSED


def main() -> int:
    parser = argparse.ArgumentParser(description="Check a feature branch or watch an existing main push.")
    parser.add_argument("--full", action="store_true", help="Run full multi-OS matrix and 5x repeats for touched suites.")
    parser.add_argument("--repeat", action="store_true", help="Run 5x repeats for touched suites on Linux.")
    parser.add_argument("--watch-main", metavar="SHA", help="Follow both main push runs and retry only unassigned jobs.")
    args = parser.parse_args()

    if args.watch_main is not None:
        if args.full or args.repeat or not re.fullmatch("[0-9a-f]{40}", args.watch_main):
            parser.error("--watch-main takes a full commit SHA and no dispatch options")
        return _follow(MAIN, args.watch_main, datetime.min.replace(tzinfo=timezone.utc))
    return _dispatch_branch(args)


def _dispatch_branch(args: argparse.Namespace) -> int:
    branch = _output_of("git", "rev-parse", "--abbrev-ref", "HEAD")
    if branch == MAIN:
        print("This checks a feature branch before it merges; main is checked by its push.")
        return EXIT_NOT_READY
    if _output_of("git", "status", "--porcelain", "--untracked-files=no") != "":
        print("Uncommitted changes: commit first. GitHub runs commits.")
        return EXIT_NOT_READY
    commit = _output_of("git", "rev-parse", "HEAD")
    # Empty when the branch was never pushed.
    pushed = _output_of("git", "for-each-ref", "--format=%(objectname)", f"refs/remotes/origin/{branch}")
    if pushed != commit:
        print(f"origin/{branch} is not at {commit}: push the branch first (git push -u origin {branch}).")
        return EXIT_NOT_READY

    base = _merge_base()
    changed = _changed_files(base)
    publish_cmd, browser_cmd, branch_suites, repeat_suites = _dispatch_arguments(
        branch=branch, full=args.full, repeat=args.repeat, base=base, changed=changed,
    )
    since = datetime.now(timezone.utc).replace(microsecond=0)
    _output_of(*publish_cmd)
    _output_of(*browser_cmd)
    tier = "fast branch tier"
    if args.full:
        tier = "full matrix"
    print(f"Started {' and '.join(WORKFLOWS)} ({tier}) on {branch} at {commit}; waiting.")
    if not args.full:
        if branch_suites == "":
            print("No browser suite needed for fast branch tier.")
        else:
            print(f"Branch browser suites: {branch_suites.replace(',', ', ')}")
    if repeat_suites == "":
        print("No browser suite repeated 5x.")
    else:
        print(f"Repeated five more times in each browser: {repeat_suites.replace(',', ', ')}")

    return _follow(branch, commit, since)


if __name__ == "__main__":
    sys.exit(main())
