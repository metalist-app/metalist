"""Admit a release tag only after its exact main commit passed the full matrix and the browser
suites (AGENTS.md, "Main Stays Green")."""

from __future__ import annotations

import argparse
import ast
from collections import Counter
from typing import NamedTuple
import json
import os
from pathlib import Path
import re
import subprocess
import urllib.parse
import urllib.request


WORKFLOW = "publish-pypi.yml"
WORKFLOW_NAME = "Publish to PyPI"
SEPARATE_JOB_SYSTEMS = ("ubuntu-latest", "ubuntu-24.04-arm", "windows-latest")
PYTHONS = ("3.14",)
BROWSER_LABELS = (
    "Linux Chrome and Firefox",
    "Windows Chrome and Firefox",
    "Windows Edge HTTPS",
)
# Build and skipped publish, nine Linux/Windows platform jobs, six browser jobs
# and two combined macOS jobs. Keep this independent of the computed job list.
EXPECTED_MAIN_JOB_COUNT = 19
GITHUB_API_TIMEOUT_SECONDS = 30


class ReleaseValidationError(RuntimeError):
    """The tag cannot be safely published from an earlier validation run."""


class Workflow(NamedTuple):
    file: str
    name: str


PUBLISH = Workflow(file=WORKFLOW, name=WORKFLOW_NAME)
# Every focused browser suite in Chrome and Firefox on Linux, and the scale suite: required too
# since 2026-11-15, when 0.26 to 0.30 had shipped while it was red.
BROWSER_SUITES = Workflow(file="browser-suites.yml", name="Browser suites")


def expected_main_jobs() -> dict[str, str]:
    jobs = {"build": "success", "publish": "skipped"}
    for system in SEPARATE_JOB_SYSTEMS:
        jobs[f"JavaScript and sanity ({system})"] = "success"
        for python_version in PYTHONS:
            jobs[f"Python ({system}, {python_version})"] = "success"
            jobs[f"Package and update ({system}, {python_version})"] = "success"
    jobs["macOS Python, package and update"] = "success"
    jobs["macOS JavaScript, sanity, browser smoke and soak"] = "success"
    for label in BROWSER_LABELS:
        jobs[f"Browser smoke ({label})"] = "success"
        jobs[f"Browser soak ({label})"] = "success"
    assert len(jobs) == EXPECTED_MAIN_JOB_COUNT
    return jobs


def validate_main_jobs(jobs: list[dict[str, object]]) -> None:
    names = [str(job["name"]) for job in jobs]
    duplicates = sorted(name for name, count in Counter(names).items() if count != 1)
    actual = {str(job["name"]): str(job["conclusion"]) for job in jobs}
    expected = expected_main_jobs()
    if duplicates or actual != expected:
        missing = sorted(set(expected) - set(actual))
        extra = sorted(set(actual) - set(expected))
        wrong = sorted(name for name in expected.keys() & actual.keys() if actual[name] != expected[name])
        raise ReleaseValidationError(
            "Exact-commit main validation is incomplete or failed: "
            f"duplicates={duplicates}; missing={missing}; extra={extra}; "
            f"wrong={[(name, actual[name], expected[name]) for name in wrong]}"
        )


def select_main_run(
    runs: list[dict[str, object]], *, repository: str, commit: str, workflow: Workflow,
) -> dict[str, object]:
    matches = [
        run for run in runs
        if run["head_sha"] == commit
        and run["head_branch"] == "main"
        and run["event"] == "push"
        and run["name"] == workflow.name
        and run["path"] == f".github/workflows/{workflow.file}"
        and run["head_repository"] is not None
        and run["head_repository"]["full_name"] == repository
    ]
    if len(matches) != 1:
        raise ReleaseValidationError(
            f"Expected one main {workflow.name} run at {commit}, found {len(matches)}"
        )
    run = matches[0]
    if run["status"] != "completed" or run["conclusion"] != "success":
        raise ReleaseValidationError(f"Main {workflow.name} run {run['id']} has not passed")
    return run


def never_started(job: dict[str, object]) -> bool:
    """A job GitHub cancelled before any machine took it: no runner, no step (as in
    release.py, tested to agree). Rerunning it is running it for the first time."""
    return (
        job["conclusion"] == "cancelled"
        and job["runner_id"] in (0, None)
        and job["runner_name"] in ("", None)
        and job["steps"] == []
    )


def check_earlier_attempts(jobs_by_attempt: dict[int, list[dict[str, object]]]) -> None:
    """A rerun main run counts only when every job its earlier attempts did not pass had
    never started: a job that ran and failed is never erased by a green rerun."""
    failures = [
        (attempt, job["name"], job["conclusion"])
        for attempt, jobs in sorted(jobs_by_attempt.items())
        for job in jobs
        if job["conclusion"] not in {"success", "skipped"} and not never_started(job)
    ]
    if failures:
        raise ReleaseValidationError(f"Main validation was rerun after jobs that ran and failed: {failures}")


def validate_artifact(
    artifacts: list[dict[str, object]], *, run_id: int, commit: str,
) -> None:
    candidates = [artifact for artifact in artifacts if artifact["name"] == "pypi-distributions"]
    if len(candidates) != 1:
        raise ReleaseValidationError(f"Expected one tested distribution artifact, found {len(candidates)}")
    artifact = candidates[0]
    if artifact["expired"] is not False:
        raise ReleaseValidationError("Tested distribution artifact has expired")
    source_run = artifact["workflow_run"]
    if source_run["id"] != run_id or source_run["head_sha"] != commit:
        raise ReleaseValidationError("Distribution artifact belongs to another workflow run or commit")


def validate_tag_version(*, root: Path, tag: str) -> str:
    if re.fullmatch(r"v\d+\.\d+\.\d+", tag) is None:
        raise ReleaseValidationError(f"Invalid release tag: {tag}")
    version = tag[1:]
    statements = ast.parse((root / "app/version.py").read_text(encoding="utf-8")).body
    if statements and isinstance(statements[0], ast.Expr) and isinstance(
        statements[0].value, ast.Constant
    ) and isinstance(statements[0].value.value, str):
        statements = statements[1:]
    if len(statements) != 1 or not isinstance(statements[0], ast.Assign):
        raise ReleaseValidationError(f"Tag {tag} does not match app/version.py")
    assignment = statements[0]
    if (
        len(assignment.targets) != 1
        or not isinstance(assignment.targets[0], ast.Name)
        or assignment.targets[0].id != "__version__"
        or not isinstance(assignment.value, ast.Constant)
        or assignment.value.value != version
    ):
        raise ReleaseValidationError(f"Tag {tag} does not match app/version.py")
    return version


def check_distributions(*, directory: Path, version: str) -> None:
    expected = {
        f"metalist-{version}-py3-none-any.whl",
        f"metalist-{version}.tar.gz",
    }
    actual = {path.name for path in directory.iterdir()}
    if actual != expected or any(not path.is_file() or path.is_symlink() for path in directory.iterdir()):
        raise ReleaseValidationError(
            f"Downloaded distributions do not match tag v{version}: {sorted(actual)}"
        )


def github_json(*, repository: str, token: str, path: str, parameters: dict[str, str]) -> dict:
    url = f"https://api.github.com/repos/{repository}/{path}"
    if parameters:
        url = f"{url}?{urllib.parse.urlencode(parameters)}"
    request = urllib.request.Request(
        url,
        headers={
            "Accept": "application/vnd.github+json",
            "Authorization": f"Bearer {token}",
            "User-Agent": "metalist-release-validation",
            "X-GitHub-Api-Version": "2022-11-28",
        },
    )
    with urllib.request.urlopen(request, timeout=GITHUB_API_TIMEOUT_SECONDS) as response:
        payload = json.load(response)
    if not isinstance(payload, dict):
        raise ReleaseValidationError(f"GitHub returned a non-object response for {path}")
    return payload


def resolve_passed_run(*, repository: str, token: str, commit: str, workflow: Workflow) -> dict[str, object]:
    """The exact commit's run of `workflow` on main, passed, with no job in an earlier attempt
    that ran and failed."""
    listing = github_json(
        repository=repository, token=token,
        path=f"actions/workflows/{workflow.file}/runs",
        parameters={"branch": "main", "event": "push", "head_sha": commit, "per_page": "100"},
    )
    runs = listing["workflow_runs"]
    if listing["total_count"] != len(runs):
        raise ReleaseValidationError(f"Main {workflow.name} search exceeded one API page")
    run = select_main_run(runs, repository=repository, commit=commit, workflow=workflow)
    run_id = int(run["id"])
    earlier_jobs: dict[int, list[dict[str, object]]] = {}
    for attempt in range(1, int(run["run_attempt"])):
        attempt_listing = github_json(
            repository=repository, token=token,
            path=f"actions/runs/{run_id}/attempts/{attempt}/jobs",
            parameters={"per_page": "100"},
        )
        if attempt_listing["total_count"] != len(attempt_listing["jobs"]):
            raise ReleaseValidationError("Main validation attempt jobs exceeded one API page")
        earlier_jobs[attempt] = attempt_listing["jobs"]
    check_earlier_attempts(earlier_jobs)
    return run


def resolve_main_run(*, repository: str, token: str, commit: str) -> int:
    resolve_passed_run(repository=repository, token=token, commit=commit, workflow=BROWSER_SUITES)
    run_id = int(resolve_passed_run(repository=repository, token=token, commit=commit, workflow=PUBLISH)["id"])
    jobs_listing = github_json(
        repository=repository, token=token,
        path=f"actions/runs/{run_id}/jobs",
        parameters={"filter": "latest", "per_page": "100"},
    )
    jobs = jobs_listing["jobs"]
    if jobs_listing["total_count"] != len(jobs):
        raise ReleaseValidationError("Main validation jobs exceeded one API page")
    validate_main_jobs(jobs)
    artifact_listing = github_json(
        repository=repository, token=token,
        path=f"actions/runs/{run_id}/artifacts",
        parameters={"per_page": "100"},
    )
    artifacts = artifact_listing["artifacts"]
    if artifact_listing["total_count"] != len(artifacts):
        raise ReleaseValidationError("Main validation artifacts exceeded one API page")
    validate_artifact(artifacts, run_id=run_id, commit=commit)
    return run_id


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--check-distributions", type=Path)
    arguments = parser.parse_args()
    root = Path(__file__).resolve().parents[1]
    tag = os.environ["RELEASE_TAG"]
    version = validate_tag_version(root=root, tag=tag)
    if arguments.check_distributions is not None:
        check_distributions(directory=arguments.check_distributions, version=version)
        return
    token = os.environ["GITHUB_TOKEN"]
    repository = os.environ["GITHUB_REPOSITORY"]
    commit = subprocess.check_output(
        ["git", "rev-parse", "HEAD"], cwd=root, text=True, encoding="utf-8",
    ).strip()
    run_id = resolve_main_run(repository=repository, token=token, commit=commit)
    with Path(os.environ["GITHUB_OUTPUT"]).open("a", encoding="utf-8") as output:
        output.write(f"run_id={run_id}\n")
    print(f"Validated main commit {commit} in run {run_id}; reusing its tested distributions")


if __name__ == "__main__":
    main()
