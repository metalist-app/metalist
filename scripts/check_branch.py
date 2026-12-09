"""Run both GitHub workflows on the current feature branch, before it merges (AGENTS.md,
"Check Before Merging"; decided 2026-11-18 after a push to main went red in suites the
change had not touched).

    git push -u origin feature/my-branch
    .venv/bin/python scripts/check_branch.py

It starts "Publish to PyPI" (the Windows, macOS and Linux matrix; nothing is published) and
"Browser suites" on the branch's pushed commit, waits for both, and prints each failed job.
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

import json
import math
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
    """The output of a gh command that only reads, asked again while GitHub drops it."""
    pause = GITHUB_READ_FIRST_PAUSE_SECONDS
    for attempt in range(1, GITHUB_READ_TRIES + 1):
        result = subprocess.run(command, check=False, capture_output=True, text=True)
        if result.returncode == SUCCEEDED:
            return result.stdout.strip()
        if attempt < GITHUB_READ_TRIES:
            print(f"GitHub did not answer ({result.stderr.strip()[:SHOWN_ERROR_CHARACTERS]}); asking again in {pause} s.")
            time.sleep(pause)
            pause *= GITHUB_READ_PAUSE_GROWTH
    raise RuntimeError(f"GitHub did not answer {' '.join(command)} after {GITHUB_READ_TRIES} tries: {result.stderr.strip()}")


def _runs_started_since(branch: str, commit: str, since: datetime) -> dict[str, dict[str, object]]:
    """This check's run of each workflow, once GitHub lists it: by workflow name."""
    listed = json.loads(_github_read(
        "gh", "run", "list", "--branch", branch, "--event", "workflow_dispatch", "--commit", commit,
        "--limit", RUNS_LISTED, "--json", "databaseId,workflowName,status,conclusion,createdAt",
    ))
    runs: dict[str, dict[str, object]] = {}
    for run in sorted(listed, key=lambda listed_run: listed_run["createdAt"]):
        created = datetime.fromisoformat(run["createdAt"].replace("Z", "+00:00"))
        if created >= since and run["workflowName"] in WORKFLOWS:
            runs[run["workflowName"]] = run
    return runs


def _jobs_not_passed(run_id: object) -> list[dict[str, object]]:
    jobs = json.loads(_github_read("gh", "run", "view", str(run_id), "--json", "jobs"))["jobs"]
    return [job for job in jobs if job["conclusion"] not in ("success", "skipped")]


def _never_started(job: dict[str, object]) -> bool:
    """Cancelled before any machine took it: no step ran (scripts/release.py, never_started)."""
    steps = job["steps"]
    assert isinstance(steps, list)
    return job["conclusion"] == "cancelled" and len(steps) == 0


def _touched_suites() -> str:
    """The suites this branch touched since it left main, comma-separated (may be empty)."""
    _output_of("git", "fetch", "--quiet", "origin", MAIN)
    base = _output_of("git", "merge-base", f"origin/{MAIN}", "HEAD")
    return _output_of("node", "scripts/changed-browser-suites.mjs", base)


def _repeat_slices(suites: str) -> str:
    count = len([suite for suite in suites.split(",") if suite != ""])
    slices = min(MOST_REPEAT_SLICES, max(1, math.ceil(count / SUITES_PER_REPEAT_SLICE)))
    return json.dumps(list(range(1, slices + 1)))


def _wait_until_completed(branch: str, commit: str, since: datetime, deadline: float) -> dict[str, dict[str, object]] | None:
    """Both runs once completed, or None at the deadline."""
    while True:
        runs = _runs_started_since(branch, commit, since)
        if len(runs) == len(WORKFLOWS) and all(run["status"] == "completed" for run in runs.values()):
            return runs
        if time.monotonic() > deadline:
            print(f"Not finished after {TIMEOUT_MINUTES} minutes: {runs}")
            return None
        time.sleep(POLL_SECONDS)


def _completed_with_reruns(branch: str, commit: str, since: datetime) -> dict[str, dict[str, object]] | None:
    """Both runs completed, the jobs GitHub never started started again (at most
    MOST_NEVER_STARTED_RERUNS times a run); None at the deadline."""
    deadline = time.monotonic() + TIMEOUT_MINUTES * SECONDS_PER_MINUTE
    reruns = {workflow: 0 for workflow in WORKFLOWS}
    while True:
        runs = _wait_until_completed(branch, commit, since, deadline)
        if runs is None:
            return None
        restarted = False
        for workflow in WORKFLOWS:
            not_passed = _jobs_not_passed(runs[workflow]["databaseId"])
            if not not_passed or not all(_never_started(job) for job in not_passed):
                continue
            if reruns[workflow] >= MOST_NEVER_STARTED_RERUNS:
                continue
            reruns[workflow] += 1
            names = ", ".join(str(job["name"]) for job in not_passed)
            print(f"GitHub never started {names}; starting them again ({reruns[workflow]} of {MOST_NEVER_STARTED_RERUNS}).")
            _output_of("gh", "run", "rerun", str(runs[workflow]["databaseId"]), "--failed")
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
                print(f"         failed: {job['name']}")
    return is_green


def main() -> int:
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

    suites = _touched_suites()
    since = datetime.now(timezone.utc).replace(microsecond=0)
    _output_of("gh", "workflow", "run", PUBLISH, "--ref", branch)
    _output_of(
        "gh", "workflow", "run", BROWSER_SUITES, "--ref", branch,
        "-f", f"repeat_suites={suites}", "-f", f"repeat_shards={_repeat_slices(suites)}",
    )
    print(f"Started {' and '.join(WORKFLOWS)} on {branch} at {commit}; waiting.")
    if suites == "":
        print("No browser suite touched: none is repeated.")
    else:
        print(f"Repeated five more times in each browser: {suites.replace(',', ', ')}")

    runs = _completed_with_reruns(branch, commit, since)
    if runs is None:
        return EXIT_FAILED
    if _reported_green(runs):
        return EXIT_PASSED
    return EXIT_FAILED


if __name__ == "__main__":
    sys.exit(main())
