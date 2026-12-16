"""Publish one validated MetaList version through the GitHub/PyPI release path."""
from __future__ import annotations

from http import HTTPStatus
import argparse
import ast
from collections import Counter
from typing import NamedTuple
from datetime import datetime, timezone
import hashlib
from io import BytesIO
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import venv
import zipfile

import requests
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry
from rich.console import Console
from rich.panel import Panel
from rich.progress import Progress, SpinnerColumn, TextColumn, TimeElapsedColumn


REPOSITORY = "metalist-app/metalist"
WORKFLOW = "publish-pypi.yml"
WORKFLOW_NAME = "Publish to PyPI"
# ubuntu-24.04-arm: Linux on arm64, which the hosted service's servers run (2026-12-02).
SEPARATE_JOB_SYSTEMS = ("ubuntu-latest", "ubuntu-24.04-arm", "windows-latest")
SUPPORTED_PYTHONS = ("3.14",)
_MAJOR_MINOR_PARTS = 2
POLL_SECONDS = 15
WORKFLOW_TIMEOUT_SECONDS = 3 * 60 * 60
PYPI_TIMEOUT_SECONDS = 5 * 60
HTTP_REQUEST_TIMEOUT_SECONDS = 30
ARTIFACT_DOWNLOAD_TIMEOUT_SECONDS = 60
# Build and skipped publish, nine Linux/Windows platform jobs, six browser jobs
# and two combined macOS jobs. Keep this independent of the computed job list.
PUBLISH_WORKFLOW_JOB_COUNT = 19
SHORT_COMMIT_LENGTH = 12
# Notes the maintainer drops into inbox/ at any time (AGENTS.md, "Design Inbox") are not
# part of a release: they do not count as uncommitted work (as in full_checks.py).
INBOX_PATHSPEC = ":(exclude)inbox"
# GitHub's API drops a request now and then (502, 504, a closed connection; three times
# during the 0.25.0 release): ask again a few times before stopping the release.
GITHUB_REQUEST_RETRIES = 5
# Pauses double from this: 10, 20, 40, 80 and 160 seconds.
GITHUB_RETRY_BACKOFF_SECONDS = 10
GITHUB_RETRIED_STATUSES = (
    HTTPStatus.INTERNAL_SERVER_ERROR, HTTPStatus.BAD_GATEWAY,
    HTTPStatus.SERVICE_UNAVAILABLE, HTTPStatus.GATEWAY_TIMEOUT,
)
# A job GitHub never gave a machine (no runner, no step ran) has no result: rerun it, up
# to this many times, and then stop and say so.
MAX_NEVER_STARTED_RERUNS = 3
FAILURE_LOG_TAIL_LINES = 60


class ReleaseError(RuntimeError):
    """An external release precondition or operation failed."""


class Workflow(NamedTuple):
    file: str
    name: str
    # The release workflow's jobs are checked one by one (validate_jobs); the browser suites'
    # run must just pass.
    has_job_matrix: bool


PUBLISH = Workflow(file=WORKFLOW, name=WORKFLOW_NAME, has_job_matrix=True)
# Required too since 2026-11-15 (AGENTS.md, "Main Stays Green"), as resolve_release_validation.py
# requires it of a tag.
BROWSER_SUITES = Workflow(file="browser-suites.yml", name="Browser suites", has_job_matrix=False)


def run_command(
    command: list[str],
    *,
    directory: Path,
    stdin: str,
) -> subprocess.CompletedProcess[str]:
    environment = dict(os.environ)
    environment["GIT_TERMINAL_PROMPT"] = "0"
    completed = subprocess.run(
        command,
        cwd=directory,
        env=environment,
        input=stdin,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )
    if completed.returncode != 0:
        detail = completed.stderr.strip()
        if not detail:
            detail = completed.stdout.strip()
        raise ReleaseError(f"Command failed ({' '.join(command)}):\n{detail}")
    return completed


def run_command_allow_failure(command: list[str], *, directory: Path) -> subprocess.CompletedProcess[str]:
    environment = dict(os.environ)
    environment["GIT_TERMINAL_PROMPT"] = "0"
    return subprocess.run(
        command,
        cwd=directory,
        env=environment,
        input="",
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
    )


def git_output(root: Path, *arguments: str) -> str:
    return run_command(["git", *arguments], directory=root, stdin="").stdout.strip()


def read_version(root: Path) -> str:
    source = (root / "app/version.py").read_text(encoding="utf-8")
    statements = ast.parse(source).body
    if (
        statements
        and isinstance(statements[0], ast.Expr)
        and isinstance(statements[0].value, ast.Constant)
        and isinstance(statements[0].value.value, str)
    ):
        statements = statements[1:]
    if len(statements) != 1 or not isinstance(statements[0], ast.Assign):
        raise ReleaseError("app/version.py must contain exactly one semantic __version__ assignment")
    assignment = statements[0]
    if (
        len(assignment.targets) != 1
        or not isinstance(assignment.targets[0], ast.Name)
        or assignment.targets[0].id != "__version__"
        or not isinstance(assignment.value, ast.Constant)
        or not isinstance(assignment.value.value, str)
        or re.fullmatch(r"\d+\.\d+\.\d+", assignment.value.value) is None
    ):
        raise ReleaseError("app/version.py must contain exactly one semantic __version__ assignment")
    return assignment.value.value


def expected_jobs(*, publish_conclusion: str) -> dict[str, str]:
    jobs = {"build": "success", "publish": publish_conclusion}
    for system in SEPARATE_JOB_SYSTEMS:
        jobs[f"JavaScript and sanity ({system})"] = "success"
        for python_version in SUPPORTED_PYTHONS:
            jobs[f"Python ({system}, {python_version})"] = "success"
            jobs[f"Package and update ({system}, {python_version})"] = "success"
    browser_labels = (
        "Linux Chrome and Firefox",
        "Windows Chrome and Firefox",
        "Windows Edge HTTPS",
    )
    jobs["macOS Python, package and update"] = "success"
    jobs["macOS JavaScript, sanity, browser smoke and soak"] = "success"
    for label in browser_labels:
        jobs[f"Browser smoke ({label})"] = "success"
        jobs[f"Browser soak ({label})"] = "success"
    assert len(jobs) == PUBLISH_WORKFLOW_JOB_COUNT
    return jobs


def validate_jobs(jobs: list[dict[str, object]], *, is_tag: bool) -> None:
    names = [str(job["name"]) for job in jobs]
    duplicates = sorted(name for name, count in Counter(names).items() if count != 1)
    if duplicates:
        raise ReleaseError(f"Workflow returned duplicate jobs: {duplicates}")
    actual = {str(job["name"]): str(job["conclusion"]) for job in jobs}
    if is_tag:
        if "publish" not in actual:
            raise ReleaseError("Tag workflow did not create a publication job")
        publication = actual["publish"]
        del actual["publish"]
        if publication != "success" or any(conclusion != "skipped" for conclusion in actual.values()):
            raise ReleaseError(
                "Tag workflow must publish from the validated main artifact without rerunning checks: "
                f"publish={publication}; other jobs={actual}"
            )
        expected_skipped_prefixes = (
            "build", "Python (", "JavaScript and sanity (", "Package and update (",
            "Browser smoke (", "Browser soak (",
            "macOS Python, package and update", "macOS JavaScript, sanity, browser smoke and soak",
        )
        if len(actual) != len(expected_skipped_prefixes) or any(
            sum(name.startswith(prefix) for name in actual) != 1
            for prefix in expected_skipped_prefixes
        ):
            raise ReleaseError(f"Tag workflow did not skip exactly the eight validation jobs: {actual}")
        return
    expected = expected_jobs(publish_conclusion="skipped")
    if actual != expected:
        missing = sorted(set(expected) - set(actual))
        extra = sorted(set(actual) - set(expected))
        wrong = sorted(name for name in expected.keys() & actual.keys() if actual[name] != expected[name])
        raise ReleaseError(
            f"Main release job matrix did not match the required {PUBLISH_WORKFLOW_JOB_COUNT} jobs. "
            f"Missing={missing}; extra={extra}; wrong conclusions="
            f"{[(name, actual[name], expected[name]) for name in wrong]}"
        )


def matching_runs(
    runs: list[dict[str, object]], *, commit: str, branch: str, workflow: Workflow,
) -> list[dict[str, object]]:
    return [
        run for run in runs
        if run["head_sha"] == commit
        and run["head_branch"] == branch
        and run["event"] == "push"
        and run["name"] == workflow.name
        and run["path"] == f".github/workflows/{workflow.file}"
    ]


def distribution_filenames(version: str) -> set[str]:
    return {
        f"metalist-{version}-py3-none-any.whl",
        f"metalist-{version}.tar.gz",
    }


def artifact_hashes(archive: bytes, *, version: str) -> dict[str, str]:
    with zipfile.ZipFile(BytesIO(archive)) as bundle:
        names = bundle.namelist()
        if len(names) != len(set(names)) or set(names) != distribution_filenames(version):
            raise ReleaseError(f"Distribution artifact had unexpected files: {names}")
        return {
            name: hashlib.sha256(bundle.read(name)).hexdigest()
            for name in sorted(names)
        }


def pypi_hashes(payload: dict[str, object], *, version: str) -> dict[str, str]:
    info = payload["info"]
    assert isinstance(info, dict)
    if info["version"] != version:
        raise ReleaseError(f"PyPI returned a different version for {version}")
    urls = payload["urls"]
    assert isinstance(urls, list)
    filenames = [str(entry["filename"]) for entry in urls]
    if len(filenames) != len(set(filenames)):
        raise ReleaseError(f"PyPI returned duplicate distribution files: {filenames}")
    hashes = {
        str(entry["filename"]): str(entry["digests"]["sha256"])
        for entry in urls
    }
    if set(hashes) != distribution_filenames(version):
        raise ReleaseError(f"PyPI release had unexpected files: {sorted(hashes)}")
    return hashes


def github_session() -> requests.Session:
    """Requests to GitHub's API that ask again, with growing pauses, when GitHub's side
    fails (a 5xx, a dropped connection, no answer in time); after that the release stops
    with the error. Rerunning jobs (a POST) is safe to repeat: GitHub refuses a second
    rerun of a run already rerunning, and the release stops on that."""
    retry = Retry(
        total=GITHUB_REQUEST_RETRIES,
        backoff_factor=GITHUB_RETRY_BACKOFF_SECONDS,
        status_forcelist=GITHUB_RETRIED_STATUSES,
        allowed_methods=frozenset({"GET", "POST"}),
    )
    session = requests.Session()
    session.mount("https://", HTTPAdapter(max_retries=retry))
    return session


class GitHubClient:
    def __init__(self, *, username: str, password: str) -> None:
        assert username
        assert password
        self._authentication = (username, password)
        self._base_url = f"https://api.github.com/repos/{REPOSITORY}"
        self._headers = {
            "Accept": "application/vnd.github+json",
            "User-Agent": "metalist-release-driver",
            "X-GitHub-Api-Version": "2022-11-28",
        }
        self._session = github_session()

    def _request(self, path: str, *, parameters: dict[str, str]) -> requests.Response:
        """One read of GitHub's API. An answer cut off while its body arrives is asked again: the
        session's own retries end once the headers are in (2026-12-09, a release stopped on
        "Connection broken: IncompleteRead" eleven seconds into waiting for main's run)."""
        cut_off: requests.exceptions.ChunkedEncodingError | None = None
        for attempt in range(1, GITHUB_REQUEST_RETRIES + 1):
            # lint: allow-PY001 rationale="GitHub's answer can be cut off mid-body; it is asked again a limited number of times, then the release stops with that error as its cause"
            try:
                response = self._session.get(
                    f"{self._base_url}/{path}",
                    params=parameters,
                    auth=self._authentication,
                    headers=self._headers,
                    timeout=HTTP_REQUEST_TIMEOUT_SECONDS,
                )
            # lint: allow-PY001 rationale="GitHub's answer can be cut off mid-body; it is asked again a limited number of times, then the release stops with that error as its cause"
            except requests.exceptions.ChunkedEncodingError as error:
                cut_off = error
                time.sleep(GITHUB_RETRY_BACKOFF_SECONDS * attempt)
                continue
            response.raise_for_status()
            return response
        raise ReleaseError(f"GitHub's answer to {path} was cut off {GITHUB_REQUEST_RETRIES} times in a row") from cut_off

    def rerun_failed_jobs(self, *, run_id: int) -> None:
        """Asks GitHub to run the run's unsuccessful jobs again, as a new attempt."""
        response = self._session.post(
            f"{self._base_url}/actions/runs/{run_id}/rerun-failed-jobs",
            auth=self._authentication,
            headers=self._headers,
            timeout=HTTP_REQUEST_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        if response.status_code != HTTPStatus.CREATED:
            raise ReleaseError(f"GitHub answered HTTP {response.status_code} to rerunning the jobs of run {run_id}")

    def attempt_jobs(self, *, run_id: int, attempt: int) -> list[dict[str, object]]:
        payload = self._request(
            f"actions/runs/{run_id}/attempts/{attempt}/jobs",
            parameters={"per_page": "100"},
        ).json()
        jobs = payload["jobs"]
        assert isinstance(jobs, list)
        if payload["total_count"] != len(jobs):
            raise ReleaseError("Release workflow attempt unexpectedly exceeded one page of jobs")
        return jobs

    def workflow_runs(self, *, branch: str, workflow: Workflow) -> list[dict[str, object]]:
        response = self._request(
            f"actions/workflows/{workflow.file}/runs",
            parameters={"branch": branch, "event": "push", "per_page": "100"},
        )
        payload = response.json()
        runs = payload["workflow_runs"]
        assert isinstance(runs, list)
        return runs

    def jobs(self, *, run_id: int) -> list[dict[str, object]]:
        payload = self._request(
            f"actions/runs/{run_id}/jobs",
            parameters={"filter": "latest", "per_page": "100"},
        ).json()
        jobs = payload["jobs"]
        assert isinstance(jobs, list)
        if payload["total_count"] != len(jobs):
            raise ReleaseError("Release workflow unexpectedly exceeded one page of jobs")
        return jobs

    def artifact(self, *, run_id: int, name: str) -> dict[str, object]:
        payload = self._request(
            f"actions/runs/{run_id}/artifacts",
            parameters={"per_page": "100"},
        ).json()
        artifacts = [entry for entry in payload["artifacts"] if entry["name"] == name]
        if len(artifacts) != 1:
            raise ReleaseError(f"Expected one {name!r} artifact, found {len(artifacts)}")
        if artifacts[0]["expired"] is not False:
            raise ReleaseError(f"The {name!r} artifact has expired")
        return artifacts[0]

    def download_artifact(self, *, artifact_id: int) -> bytes:
        path = f"actions/artifacts/{artifact_id}/zip"
        response = requests.get(
            f"{self._base_url}/{path}",
            auth=self._authentication,
            headers=self._headers,
            allow_redirects=False,
            timeout=HTTP_REQUEST_TIMEOUT_SECONDS,
        )
        response.raise_for_status()
        if response.status_code != HTTPStatus.FOUND:
            raise ReleaseError(f"GitHub artifact request returned HTTP {response.status_code}, expected 302")
        download = requests.get(response.headers["Location"], timeout=ARTIFACT_DOWNLOAD_TIMEOUT_SECONDS)
        download.raise_for_status()
        return download.content


def github_credentials(root: Path) -> tuple[str, str]:
    if "GITHUB_TOKEN" in os.environ:
        token = os.environ["GITHUB_TOKEN"]
        if not token:
            raise ReleaseError("GITHUB_TOKEN is present but empty")
        return "x-access-token", token
    completed = run_command(
        ["git", "credential", "fill"],
        directory=root,
        stdin="protocol=https\nhost=github.com\n\n",
    )
    credentials = dict(
        line.split("=", 1)
        for line in completed.stdout.splitlines()
        if "=" in line
    )
    if "username" not in credentials or "password" not in credentials:
        raise ReleaseError("No GitHub credential found; configure git credentials or GITHUB_TOKEN")
    if not credentials["username"] or not credentials["password"]:
        raise ReleaseError("The configured GitHub credential is empty")
    return credentials["username"], credentials["password"]


def remote_tag_target(root: Path, tag: str) -> str:
    output = git_output(
        root,
        "ls-remote",
        "--tags",
        "origin",
        f"refs/tags/{tag}",
        f"refs/tags/{tag}^{{}}",
    )
    targets = {
        reference: sha
        for sha, reference in (line.split("\t", 1) for line in output.splitlines() if line)
    }
    # An annotated tag lists its commit as the peeled ^{} reference; a lightweight
    # tag points at it directly; a tag not on the remote yet has no target ("").
    for reference in (f"refs/tags/{tag}^{{}}", f"refs/tags/{tag}"):
        if reference in targets:
            return targets[reference]
    return ""


def local_tag_target(root: Path, tag: str) -> str:
    completed = run_command_allow_failure(
        ["git", "show-ref", "--verify", "--quiet", f"refs/tags/{tag}"],
        directory=root,
    )
    if completed.returncode == 1:
        return ""
    if completed.returncode != 0:
        detail = completed.stderr.strip()
        if not detail:
            detail = completed.stdout.strip()
        raise ReleaseError(f"Could not inspect local tag {tag}: {detail}")
    return git_output(root, "rev-parse", f"refs/tags/{tag}^{{commit}}")


def preflight(root: Path, *, version: str, console: Console) -> tuple[str, str, bool]:
    if ".".join(map(str, sys.version_info[:_MAJOR_MINOR_PARTS])) not in SUPPORTED_PYTHONS:
        raise ReleaseError("Run the release driver with Python 3.14")
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        raise ReleaseError("Version must use X.Y.Z format")
    if git_output(root, "status", "--porcelain", "--", ".", INBOX_PATHSPEC):
        raise ReleaseError("The repository must be clean before release")
    if git_output(root, "branch", "--show-current") != "main":
        raise ReleaseError("Releases must run from the main branch")
    remote = git_output(root, "remote", "get-url", "origin")
    if not re.search(rf"(?:github\.com[:/]){re.escape(REPOSITORY)}(?:\.git)?$", remote):
        raise ReleaseError(f"origin does not point to {REPOSITORY}: {remote}")
    console.print("[cyan]Fetching current main and release tags…[/cyan]")
    run_command(
        ["git", "fetch", "--prune", "--tags", "origin", "main"], directory=root, stdin="",
    )
    commit = git_output(root, "rev-parse", "HEAD")
    if commit != git_output(root, "rev-parse", "origin/main"):
        raise ReleaseError("Local main and origin/main must resolve to the same commit")
    if read_version(root) != version:
        raise ReleaseError(f"app/version.py does not declare requested version {version}")
    tag = f"v{version}"
    local_target = local_tag_target(root, tag)
    remote_target = remote_tag_target(root, tag)
    if local_target and local_target != commit:
        raise ReleaseError(f"Local {tag} points to {local_target}, expected {commit}")
    if remote_target and remote_target != commit:
        raise ReleaseError(f"Remote {tag} points to {remote_target}, expected {commit}")
    if remote_target and not local_target:
        run_command(
            ["git", "fetch", "origin", f"refs/tags/{tag}:refs/tags/{tag}"],
            directory=root,
            stdin="",
        )
        assert local_tag_target(root, tag) == commit
    return commit, tag, bool(remote_target)


def never_started(job: dict[str, object]) -> bool:
    """A job GitHub cancelled before any machine took it: no runner, no step. It has no
    result, unlike a job that ran and failed or was cancelled while running (a timeout).
    Mirrored in resolve_release_validation.py, and tested to agree."""
    return (
        job["conclusion"] == "cancelled"
        and job["runner_id"] in (0, None)
        and job["runner_name"] in ("", None)
        and job["steps"] == []
    )


def unsuccessful_jobs(jobs: list[dict[str, object]]) -> list[dict[str, object]]:
    return [job for job in jobs if job["conclusion"] not in {"success", "skipped"}]


def earlier_attempt_failures(client: GitHubClient, run: dict[str, object]) -> list[tuple[int, str, str]]:
    """Jobs of the run's earlier attempts that ran and did not pass. A rerun counts as
    one clean run only when every job it ran again had never started."""
    failures = []
    for attempt in range(1, int(run["run_attempt"])):
        for job in unsuccessful_jobs(client.attempt_jobs(run_id=int(run["id"]), attempt=attempt)):
            if not never_started(job):
                failures.append((attempt, str(job["name"]), str(job["conclusion"])))
    return failures


def workflow_summary(jobs: list[dict[str, object]]) -> str:
    counts = Counter(str(job["status"]) for job in jobs)
    successful = sum(job["conclusion"] == "success" for job in jobs)
    return (
        f"{successful} passed · {counts['in_progress']} running · "
        f"{counts['queued']} queued · {len(jobs)} created"
    )


def sentence_start(text: str) -> str:
    """Text with its first letter capital and the rest as written (workflow names keep theirs)."""
    return text[:1].upper() + text[1:]


def wait_for_workflow(
    client: GitHubClient,
    *,
    workflow: Workflow,
    commit: str,
    branch: str,
    is_tag: bool,
    console: Console,
) -> dict[str, object]:
    deadline = time.monotonic() + WORKFLOW_TIMEOUT_SECONDS
    label = f"exact main {workflow.name}"
    if is_tag:
        label = "tag publication"
    with Progress(
        SpinnerColumn(), TextColumn("{task.description}"), TimeElapsedColumn(), console=console
    ) as progress:
        task = progress.add_task(f"Waiting for {label}", total=None)
        reruns = 0
        # After asking for a rerun, the run reads as finished until GitHub starts the
        # new attempt: wait for that attempt rather than asking again.
        awaited_attempt = 1
        while time.monotonic() < deadline:
            runs = matching_runs(
                client.workflow_runs(branch=branch, workflow=workflow), commit=commit, branch=branch, workflow=workflow,
            )
            if not runs:
                progress.update(task, description=f"Waiting for {label} to appear")
                time.sleep(POLL_SECONDS)
                continue
            runs.sort(key=lambda run: int(run["id"]), reverse=True)
            run = runs[0]
            if int(run["run_attempt"]) < awaited_attempt:
                time.sleep(POLL_SECONDS)
                continue
            jobs = client.jobs(run_id=int(run["id"]))
            progress.update(task, description=f"{sentence_start(label)}: {workflow_summary(jobs)}")
            if run["status"] == "completed":
                if run["conclusion"] != "success":
                    unsuccessful = unsuccessful_jobs(jobs)
                    failures = [(job["name"], job["conclusion"]) for job in unsuccessful]
                    if is_tag or not unsuccessful or not all(never_started(job) for job in unsuccessful):
                        raise ReleaseError(f"{sentence_start(label)} failed: {failures}")
                    if reruns == MAX_NEVER_STARTED_RERUNS:
                        raise ReleaseError(
                            f"GitHub never started {failures} after {reruns} reruns; try again later"
                        )
                    client.rerun_failed_jobs(run_id=int(run["id"]))
                    reruns += 1
                    awaited_attempt = int(run["run_attempt"]) + 1
                    console.print(f"GitHub never started {failures}; rerunning them ({reruns} of {MAX_NEVER_STARTED_RERUNS})")
                    time.sleep(POLL_SECONDS)
                    continue
                if not is_tag and run["run_attempt"] != 1:
                    failures = earlier_attempt_failures(client, run)
                    if failures:
                        raise ReleaseError(
                            "Main validation was rerun after a job that ran and failed; "
                            f"create a new candidate commit: {failures}"
                        )
                if workflow.has_job_matrix:
                    validate_jobs(jobs, is_tag=is_tag)
                return run
            time.sleep(POLL_SECONDS)
    raise ReleaseError(f"Timed out waiting for {label}")


def ensure_remote_tag(root: Path, *, tag: str, commit: str, already_remote: bool, console: Console) -> None:
    if already_remote:
        console.print(f"[cyan]Resuming existing remote tag {tag} at {commit[:SHORT_COMMIT_LENGTH]}[/cyan]")
        return
    if not local_tag_target(root, tag):
        run_command(
            ["git", "tag", "-a", tag, "-m", f"MetaList {tag.removeprefix('v')}", commit],
            directory=root,
            stdin="",
        )
    assert local_tag_target(root, tag) == commit
    console.print(f"[cyan]Pushing {tag} at {commit[:SHORT_COMMIT_LENGTH]}…[/cyan]")
    run_command(["git", "push", "origin", f"refs/tags/{tag}"], directory=root, stdin="")
    if remote_tag_target(root, tag) != commit:
        raise ReleaseError(f"Remote {tag} did not resolve to {commit} after push")


def missing_pypi_files(payload: dict[str, object], *, version: str) -> set[str]:
    """The release's files PyPI does not list yet. PyPI lists each file as its upload lands
    (0.26.0 answered with the wheel alone for a moment); a file that is not ours stops at once."""
    urls = payload["urls"]
    assert isinstance(urls, list)
    listed = {str(entry["filename"]) for entry in urls}
    expected = distribution_filenames(version)
    if not listed <= expected:
        raise ReleaseError(f"PyPI release had unexpected files: {sorted(listed)}")
    return expected - listed


def wait_for_pypi(*, version: str, console: Console) -> dict[str, object]:
    deadline = time.monotonic() + PYPI_TIMEOUT_SECONDS
    url = f"https://pypi.org/pypi/metalist/{version}/json"
    missing = distribution_filenames(version)
    with Progress(
        SpinnerColumn(), TextColumn("{task.description}"), TimeElapsedColumn(), console=console
    ) as progress:
        progress.add_task(f"Waiting for metalist {version} on PyPI", total=None)
        while time.monotonic() < deadline:
            response = requests.get(url, timeout=HTTP_REQUEST_TIMEOUT_SECONDS)
            if response.status_code not in (HTTPStatus.OK, HTTPStatus.NOT_FOUND):
                raise ReleaseError(f"PyPI returned HTTP {response.status_code} for {version}")
            if response.status_code == HTTPStatus.OK:
                payload = response.json()
                assert isinstance(payload, dict)
                missing = missing_pypi_files(payload, version=version)
                if not missing:
                    return payload
            time.sleep(POLL_SECONDS)
    raise ReleaseError(f"Timed out waiting for metalist {version} on PyPI; still missing: {sorted(missing)}")


# PyPI serves the simple index as HTML and as JSON, cached separately; pip asks
# for JSON with this header (pip/_internal/index/collector.py). Waiting on the
# HTML page let 0.15.0's clean install run while pip still got an index without
# the release, so the wait reads the index exactly as pip does.
PIP_SIMPLE_INDEX_ACCEPT = (
    "application/vnd.pypi.simple.v1+json, application/vnd.pypi.simple.v1+html; q=0.1, text/html; q=0.01"
)
PIP_SIMPLE_INDEX_JSON_TYPE = "application/vnd.pypi.simple.v1+json"


def pip_index_lists(filename: str) -> bool:
    response = requests.get(
        "https://pypi.org/simple/metalist/",
        headers={"Accept": PIP_SIMPLE_INDEX_ACCEPT},
        timeout=HTTP_REQUEST_TIMEOUT_SECONDS,
    )
    response.raise_for_status()
    content_type = response.headers["Content-Type"]
    if not content_type.startswith(PIP_SIMPLE_INDEX_JSON_TYPE):
        raise ReleaseError(f"PyPI answered pip's index request with {content_type}, not the JSON simple index")
    files = response.json()["files"]
    return any(entry["filename"] == filename for entry in files)


def wait_for_pypi_install_index(*, version: str, console: Console) -> None:
    deadline = time.monotonic() + PYPI_TIMEOUT_SECONDS
    filename = f"metalist-{version}-py3-none-any.whl"
    with Progress(
        SpinnerColumn(), TextColumn("{task.description}"), TimeElapsedColumn(), console=console
    ) as progress:
        progress.add_task(f"Waiting for metalist {version} in the PyPI install index", total=None)
        while time.monotonic() < deadline:
            if pip_index_lists(filename):
                return
            time.sleep(POLL_SECONDS)
    raise ReleaseError(f"Timed out waiting for metalist {version} in the PyPI install index")


def command_to_log(command: list[str], *, directory: Path, log_path: Path) -> None:
    with log_path.open("a", encoding="utf-8") as log:
        log.write(f"\n$ {' '.join(command)}\n")
        log.flush()
        completed = subprocess.run(
            command,
            cwd=directory,
            stdout=log,
            stderr=subprocess.STDOUT,
            text=True,
            encoding="utf-8",
            errors="replace",
            env=dict(os.environ, PIP_CONFIG_FILE=os.devnull),
        )
    if completed.returncode != 0:
        lines = log_path.read_text(encoding="utf-8", errors="replace").splitlines()
        tail = "\n".join(lines[-FAILURE_LOG_TAIL_LINES:])
        raise ReleaseError(f"Installed-package verification failed. Log: {log_path}\n{tail}")


def verify_clean_install(root: Path, *, version: str, run_id: int, console: Console) -> Path:
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    log_path = root / "logs/releases" / f"{timestamp}-{version}-{run_id}.log"
    log_path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=f"metalist-pypi-{version}-") as temporary_name:
        temporary = Path(temporary_name)
        environment = temporary / "environment"
        with console.status("[cyan]Creating clean verification environment[/cyan]"):
            venv.EnvBuilder(with_pip=True).create(environment)
        scripts = environment / ("Scripts" if os.name == "nt" else "bin")
        python = scripts / ("python.exe" if os.name == "nt" else "python")
        commands = [
            [
                str(python), "-m", "pip", "--isolated", "install", "--no-cache-dir",
                "--index-url", "https://pypi.org/simple", f"metalist=={version}",
            ],
            [str(python), "-m", "pip", "--isolated", "check"],
            [
                str(python), "-I", "-c",
                f"import importlib.metadata as m; assert m.version('metalist') == '{version}'",
            ],
            [
                str(python), "-I", str(root / "scripts/smoke_installed_package.py"),
                "--browser-cold-runs", "1", "--browser-reloads", "1",
            ],
        ]
        descriptions = (
            "Installing the public PyPI release",
            "Checking installed dependencies",
            "Checking installed version identity",
            "Running real HTTP/HTTPS installed-package smoke",
        )
        for description, command in zip(descriptions, commands, strict=True):
            with console.status(f"[cyan]{description}[/cyan]"):
                command_to_log(command, directory=temporary, log_path=log_path)
    return log_path


def wait_for_main_validation(client: GitHubClient, *, commit: str, console: Console) -> dict[str, object]:
    """The exact commit's release matrix and browser suites, both passed: the release run."""
    main_run = wait_for_workflow(
        client, workflow=PUBLISH, commit=commit, branch="main", is_tag=False, console=console,
    )
    console.print("[green]✓[/green] Exact main matrix passed")
    wait_for_workflow(
        client, workflow=BROWSER_SUITES, commit=commit, branch="main", is_tag=False, console=console,
    )
    console.print("[green]✓[/green] Exact main browser suites passed")
    return main_run


def release(version: str, *, console: Console) -> None:
    root = Path(__file__).resolve().parents[1]
    commit, tag, already_remote = preflight(root, version=version, console=console)
    username, password = github_credentials(root)
    client = GitHubClient(username=username, password=password)
    main_run = wait_for_main_validation(client, commit=commit, console=console)
    console.print(f"[green]✓[/green] Exact main validation: {main_run['html_url']}")
    artifact = client.artifact(run_id=int(main_run["id"]), name="pypi-distributions")
    archive = client.download_artifact(artifact_id=int(artifact["id"]))
    ci_hashes = artifact_hashes(archive, version=version)
    console.print("[green]✓[/green] Exact main distribution artifact is available")
    ensure_remote_tag(
        root, tag=tag, commit=commit, already_remote=already_remote, console=console,
    )
    tag_run = wait_for_workflow(
        client, workflow=PUBLISH, commit=commit, branch=tag, is_tag=True, console=console,
    )
    console.print(f"[green]✓[/green] Tag publication passed: {tag_run['html_url']}")
    pypi_payload = wait_for_pypi(version=version, console=console)
    public_hashes = pypi_hashes(pypi_payload, version=version)
    if ci_hashes != public_hashes:
        raise ReleaseError(
            f"PyPI files differ from the tested GitHub artifact: CI={ci_hashes}; PyPI={public_hashes}"
        )
    console.print("[green]✓[/green] PyPI wheel and source distribution match tested CI artifacts")
    wait_for_pypi_install_index(version=version, console=console)
    log_path = verify_clean_install(
        root, version=version, run_id=int(tag_run["id"]), console=console,
    )
    console.print(
        Panel.fit(
            f"[bold green]MetaList {version} released and verified[/bold green]\n"
            f"Commit: {commit}\n"
            f"Workflow: {tag_run['html_url']}\n"
            f"PyPI: https://pypi.org/project/metalist/{version}/\n"
            f"Verification log: {log_path}",
            title="Release complete",
        )
    )


def main() -> int:
    parser = argparse.ArgumentParser(
        description="Validate, tag, publish, and verify one MetaList release without an LLM.",
    )
    parser.add_argument("version", help="Release version in X.Y.Z form; must match app/version.py")
    arguments = parser.parse_args()
    console = Console()
    original_exception_hook = sys.excepthook

    def render_uncaught_error(exception_type, error, traceback) -> None:
        if isinstance(error, ReleaseError):
            console.print(Panel.fit(str(error), title="Release stopped", border_style="red"))
        else:
            original_exception_hook(exception_type, error, traceback)

    sys.excepthook = render_uncaught_error
    release(arguments.version, console=console)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
