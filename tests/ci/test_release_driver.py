from __future__ import annotations

import hashlib
from io import BytesIO, StringIO
import importlib.util
from itertools import chain, repeat
import json
from pathlib import Path
import re
from types import SimpleNamespace
import zipfile

import pytest
import yaml

from app.version import __version__


SCRIPT = Path(__file__).resolve().parents[2] / "scripts/release.py"
SPEC = importlib.util.spec_from_file_location("release_driver", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
release = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(release)


def successful_jobs(*, is_tag: bool) -> list[dict[str, str]]:
    if is_tag:
        return [
            {"name": name, "conclusion": conclusion, "status": "completed"}
            for name, conclusion in (
                ("build", "skipped"),
                ("Python (${{ matrix.os }}, 3.14)", "skipped"),
                ("JavaScript and sanity (${{ matrix.os }})", "skipped"),
                ("Package and update (${{ matrix.os }}, 3.14)", "skipped"),
                ("Browser smoke (${{ matrix.label }})", "skipped"),
                ("Browser soak (${{ matrix.label }})", "skipped"),
                ("macOS Python, package and update", "skipped"),
                ("macOS JavaScript, sanity, browser smoke and soak", "skipped"),
                ("publish", "success"),
            )
        ]
    return [
        {"name": name, "conclusion": expected, "status": "completed"}
        for name, expected in release.expected_jobs(publish_conclusion="skipped").items()
    ]


def test_required_matrix_is_symmetric_and_publish_is_event_specific() -> None:
    main = release.expected_jobs(publish_conclusion="skipped")
    tag = successful_jobs(is_tag=True)
    assert len(main) == 19
    assert len(tag) == 9
    for system in ("ubuntu-latest", "ubuntu-24.04-arm", "windows-latest"):
        assert main[f"Python ({system}, 3.14)"] == "success"
        assert main[f"Package and update ({system}, 3.14)"] == "success"
        assert main[f"JavaScript and sanity ({system})"] == "success"
    assert main["macOS Python, package and update"] == "success"
    assert main["macOS JavaScript, sanity, browser smoke and soak"] == "success"
    assert main["publish"] == "skipped"
    assert [job["name"] for job in tag if job["conclusion"] == "success"] == ["publish"]


def test_release_driver_matrix_matches_workflow_source() -> None:
    workflow = (SCRIPT.parents[1] / ".github/workflows/publish-pypi.yml").read_text(encoding="utf-8")
    assert '    branches:\n      - "main"\n' in workflow
    assert '    tags:\n      - "v*"\n' in workflow
    assert "  pull_request:" not in workflow
    assert "  schedule:" not in workflow
    assert "${{ github.event_name }}-${{ github.ref }}" in workflow
    full_systems = '["ubuntu-latest","ubuntu-24.04-arm","windows-latest"]'
    assert workflow.count(full_systems) == 2
    assert "os: [ubuntu-latest, ubuntu-24.04-arm, windows-latest]" in workflow
    assert "matrix.python-version" not in workflow
    assert "default: branch" in workflow
    # Fast branch runs default to Linux checks; main push and explicit full dispatch run all platforms.
    assert workflow.count("if: ${{ github.ref == 'refs/heads/main' || github.event_name == 'workflow_dispatch' }}") == 4
    assert workflow.count("if: ${{ github.ref == 'refs/heads/main' || (github.event_name == 'workflow_dispatch' && inputs.scope == 'full') }}") == 4
    assert workflow.count("if: github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v')") == 1
    assert "run-id: ${{ steps.validation.outputs.run_id }}" in workflow
    assert "python scripts/resolve_release_validation.py" in workflow


def _validation_jobs() -> dict:
    workflow = SCRIPT.parents[1] / ".github/workflows/publish-pypi.yml"
    return yaml.safe_load(workflow.read_text(encoding="utf-8"))["jobs"]


def _browser_smoke_legs() -> tuple[list[dict[str, str]], list[dict[str, str]]]:
    """Every browser and system of the startup check, and those of the quick branch check."""
    choice = re.fullmatch(
        r"\$\{\{ fromJSON\(\(github\.ref == 'refs/heads/main' \|\| inputs\.scope == 'full'\)"
        r" && '(?P<full>[^']+)' \|\| '(?P<branch>[^']+)'\) \}\}",
        _validation_jobs()["browser-smoke"]["strategy"]["matrix"]["include"],
    )
    assert choice is not None, "the startup check picks its systems as the Python job does"
    return json.loads(choice["full"]), json.loads(choice["branch"])


def test_main_starts_the_installed_app_in_every_required_browser() -> None:
    full, _ = _browser_smoke_legs()
    assert [leg["label"] for leg in full] == ["Linux Chrome and Firefox", "Windows Chrome and Firefox", "Windows Edge HTTPS"]
    assert full == _validation_jobs()["browser-soak"]["strategy"]["matrix"]["include"]
    expected = release.expected_jobs(publish_conclusion="skipped")
    for leg in full:
        assert expected[f"Browser smoke ({leg['label']})"] == "success"
        assert expected[f"Browser soak ({leg['label']})"] == "success"


def test_the_quick_branch_check_starts_the_installed_app_on_linux() -> None:
    # The startup check expected 400 separate scripts after they were joined in two files. Only
    # main ran it, so main went red at the release of 0.38.6 (2026-12-24).
    full, branch = _browser_smoke_legs()
    assert branch == [leg for leg in full if leg["os"] == "ubuntu-latest"]
    assert [leg["arguments"] for leg in branch] == ["--browser chrome --browser firefox"]
    jobs = _validation_jobs()
    assert jobs["browser-smoke"]["if"] == jobs["build"]["if"] == jobs["python-tests"]["if"]


def test_both_mac_jobs_have_stable_names_and_require_the_build() -> None:
    jobs = _validation_jobs()
    assert all(not str(job["runs-on"]).startswith("macos-") for job in jobs.values())
    mac_jobs = {key for key, job in jobs.items() if str(job["runs-on"]).startswith("metalist-vm-")}
    assert mac_jobs == {"macos-python", "macos-browser"}
    expected = release.expected_jobs(publish_conclusion="skipped")
    for key in mac_jobs:
        # GitHub appends unreferenced matrix values to literal job names, even
        # with one row (run 49695249044). Both gates need an exact name match.
        label = "metalist-vm-${{ github.run_id }}-${{ github.run_attempt }}-" + key
        assert jobs[key]["runs-on"] == label
        guard = jobs[key]["steps"][0]["run"]
        assert "hw.model" in guard and "VirtualMac" in guard
        assert "RUNNER_NAME" in guard and "GITHUB_JOB" in guard
        assert "strategy" not in jobs[key]
        assert expected[jobs[key]["name"]] == "success"
        assert jobs[key]["needs"] == "build"
        assert all("continue-on-error" not in step for step in jobs[key]["steps"])


@pytest.mark.parametrize("key, sources", [
    ("macos-python", ("python-tests", "installed-package")),
    ("macos-browser", ("platform-checks", "browser-smoke", "browser-soak")),
])
def test_mac_runner_executes_the_same_release_checks(key: str, sources: tuple[str, ...]) -> None:
    jobs = _validation_jobs()
    mac_steps = jobs[key]["steps"]
    downloads = [step for step in mac_steps if "uses" in step and "download-artifact@" in step["uses"]]
    assert [step["with"]["name"] for step in downloads] == ["pypi-distributions"]
    mac_commands = (step["run"] for step in mac_steps if "run" in step)
    for source in sources:
        for step in jobs[source]["steps"]:
            if "run" in step and "Linux x64 only" not in step["name"]:
                assert step["run"] in mac_commands, step["name"]
    assert all("if" not in step for step in mac_steps if "run" in step)


def test_mac_browser_passes_keep_both_browsers_and_separate_diagnostics() -> None:
    jobs = _validation_jobs()
    browser = jobs["macos-browser"]
    assert browser["env"] == {
        "BROWSER_ARGUMENTS": "--browser chrome --browser firefox",
        "BROWSER_ARTIFACT": "macos-chrome-firefox",
    }
    install = next(step["run"] for step in browser["steps"] if step["name"] == "Prepare macOS browsers")
    assert "brew install --cask google-chrome" in install
    assert "brew install --cask firefox" in install
    assert jobs["publish"]["runs-on"] == "ubuntu-latest"
    for key in ("browser-smoke", "browser-soak"):
        assert jobs[key]["env"] == {
            "BROWSER_ARGUMENTS": "${{ matrix.arguments }}",
            "BROWSER_ARTIFACT": "${{ matrix.artifact }}",
        }
    artifacts = [step["with"]["name"] for step in browser["steps"] if "uses" in step and "upload-artifact@" in step["uses"]]
    assert artifacts == ["browser-smoke-${{ env.BROWSER_ARTIFACT }}", "browser-soak-${{ env.BROWSER_ARTIFACT }}"]


@pytest.mark.parametrize("is_tag", [False, True])
def test_complete_required_matrix_passes(is_tag: bool) -> None:
    release.validate_jobs(successful_jobs(is_tag=is_tag), is_tag=is_tag)


@pytest.mark.parametrize("mutation", ["missing", "failed", "extra", "duplicate"])
def test_incomplete_or_failed_matrix_blocks_release(mutation: str) -> None:
    jobs = successful_jobs(is_tag=True)
    if mutation == "missing":
        jobs.pop()
    elif mutation == "failed":
        jobs[0]["conclusion"] = "failure"
    elif mutation == "extra":
        jobs.append({"name": "Unexpected", "conclusion": "success", "status": "completed"})
    else:
        jobs.append(jobs[0].copy())
    with pytest.raises(release.ReleaseError):
        release.validate_jobs(jobs, is_tag=True)


def test_tag_validation_rejects_repeated_main_matrix() -> None:
    jobs = successful_jobs(is_tag=False)
    jobs[-1]["conclusion"] = "success"
    with pytest.raises(release.ReleaseError, match="without rerunning checks"):
        release.validate_jobs(jobs, is_tag=True)


def test_run_selection_requires_exact_commit_branch_event_and_workflow() -> None:
    valid = {
        "id": 12,
        "head_sha": "abc",
        "head_branch": "v1.2.3",
        "event": "push",
        "name": release.WORKFLOW_NAME,
        "path": f".github/workflows/{release.WORKFLOW}",
    }
    wrong_runs = [
        dict(valid, id=13, head_sha="different"),
        dict(valid, id=14, head_branch="main"),
        dict(valid, id=15, event="workflow_dispatch"),
        dict(valid, id=16, name="Other workflow"),
        dict(valid, id=17, path=".github/workflows/other.yml"),
    ]
    assert release.matching_runs([*wrong_runs, valid], commit="abc", branch="v1.2.3", workflow=release.PUBLISH) == [valid]
    assert release.matching_runs(wrong_runs, commit="abc", branch="v1.2.3", workflow=release.PUBLISH) == []


MAIN_RUN = {
    "id": 12,
    "head_sha": "abc",
    "head_branch": "main",
    "event": "push",
    "name": release.WORKFLOW_NAME,
    "path": f".github/workflows/{release.WORKFLOW}",
}


def never_started_job(name: str) -> dict[str, object]:
    """A job GitHub gave up on before any runner took it (macOS capacity, 2026-10-28)."""
    return {"name": name, "conclusion": "cancelled", "status": "completed", "runner_id": 0, "runner_name": "", "steps": []}


def failed_job(name: str) -> dict[str, object]:
    return {"name": name, "conclusion": "failure", "status": "completed", "runner_id": 7,
            "runner_name": "GitHub Actions 7", "steps": [{"name": "Run tests"}]}


def jobs_with(*replacements: dict[str, object]) -> list[dict[str, object]]:
    jobs = [dict(job, runner_id=7, runner_name="GitHub Actions 7", steps=[{"name": "step"}])
            for job in successful_jobs(is_tag=False)]
    by_name = {str(job["name"]): job for job in replacements}
    return [by_name[str(job["name"])] if job["name"] in by_name else job for job in jobs]


class FakeRunClient:
    """GitHub as the driver sees it: each poll returns the next run state, and each
    attempt's jobs; rerun_failed_jobs records the request."""

    def __init__(self, *, states: list[dict[str, object]], attempts: dict[int, list[dict[str, object]]]) -> None:
        self._states = states
        self._attempts = attempts
        self.reruns: list[int] = []

    def workflow_runs(self, *, branch: str, workflow: object) -> list[dict[str, object]]:
        assert branch == "main" and workflow == release.PUBLISH
        state = self._states[0]
        self._current_attempt = int(state["run_attempt"])
        if len(self._states) > 1:
            self._states.pop(0)
        return [dict(MAIN_RUN, **state)]

    def jobs(self, *, run_id: int) -> list[dict[str, object]]:
        assert run_id == MAIN_RUN["id"]
        return self._attempts[self._current_attempt]

    def attempt_jobs(self, *, run_id: int, attempt: int) -> list[dict[str, object]]:
        assert run_id == MAIN_RUN["id"]
        return self._attempts[attempt]

    def rerun_failed_jobs(self, *, run_id: int) -> None:
        assert run_id == MAIN_RUN["id"]
        self.reruns.append(run_id)


def wait_for_main(client: FakeRunClient, monkeypatch: pytest.MonkeyPatch) -> dict[str, object]:
    monkeypatch.setattr(release.time, "sleep", lambda _seconds: None)
    console = release.Console(file=StringIO(), force_terminal=False)
    return release.wait_for_workflow(client, workflow=release.PUBLISH, commit="abc", branch="main", is_tag=False, console=console)


def test_jobs_github_never_started_are_rerun_and_the_release_goes_on(monkeypatch: pytest.MonkeyPatch) -> None:
    first = jobs_with(never_started_job("macOS Python, package and update"), never_started_job("macOS JavaScript, sanity, browser smoke and soak"))
    client = FakeRunClient(
        states=[
            {"status": "completed", "conclusion": "failure", "run_attempt": 1},
            {"status": "in_progress", "conclusion": None, "run_attempt": 2},
            {"status": "completed", "conclusion": "success", "run_attempt": 2},
        ],
        attempts={1: first, 2: jobs_with()},
    )
    assert wait_for_main(client, monkeypatch)["run_attempt"] == 2
    assert client.reruns == [MAIN_RUN["id"]]


def test_a_job_that_ran_and_failed_is_never_rerun(monkeypatch: pytest.MonkeyPatch) -> None:
    client = FakeRunClient(
        states=[{"status": "completed", "conclusion": "failure", "run_attempt": 1}],
        attempts={1: jobs_with(failed_job("Browser smoke (Linux Chrome and Firefox)"), never_started_job("macOS Python, package and update"))},
    )
    with pytest.raises(release.ReleaseError, match="failed"):
        wait_for_main(client, monkeypatch)
    assert client.reruns == []


def test_missing_job_evidence_is_never_a_reason_to_rerun(monkeypatch: pytest.MonkeyPatch) -> None:
    client = FakeRunClient(
        states=[{"status": "completed", "conclusion": "failure", "run_attempt": 1}],
        attempts={1: []},
    )
    monkeypatch.setattr(client, "rerun_failed_jobs", lambda **kwargs: pytest.fail("No eligible jobs"))
    with pytest.raises(release.ReleaseError, match="failed"):
        wait_for_main(client, monkeypatch)
    assert client.reruns == []


def test_a_run_rerun_after_a_real_failure_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    # Someone reran a failed job by hand: the green attempt does not erase the failure.
    client = FakeRunClient(
        states=[{"status": "completed", "conclusion": "success", "run_attempt": 2}],
        attempts={1: jobs_with(failed_job("Browser smoke (Linux Chrome and Firefox)")), 2: jobs_with()},
    )
    with pytest.raises(release.ReleaseError, match="rerun after a job that ran and failed"):
        wait_for_main(client, monkeypatch)


def test_reruns_of_jobs_that_never_started_are_limited(monkeypatch: pytest.MonkeyPatch) -> None:
    states = []
    attempts = {}
    for attempt in range(1, release.MAX_NEVER_STARTED_RERUNS + 2):
        states.append({"status": "completed", "conclusion": "failure", "run_attempt": attempt})
        attempts[attempt] = jobs_with(never_started_job("macOS Python, package and update"))
    client = FakeRunClient(states=states, attempts=attempts)
    with pytest.raises(release.ReleaseError, match="never started"):
        wait_for_main(client, monkeypatch)
    assert len(client.reruns) == release.MAX_NEVER_STARTED_RERUNS


def test_github_requests_ask_again_when_githubs_side_fails() -> None:
    # 502, 504 and dropped connections each stopped the 0.25.0 release (2026-10-28).
    client = release.GitHubClient(username="u", password="p")
    retry = client._session.get_adapter("https://api.github.com/").max_retries
    assert retry.total == release.GITHUB_REQUEST_RETRIES
    assert {502, 504} <= set(retry.status_forcelist)
    assert {"GET", "POST"} <= set(retry.allowed_methods)
    assert retry.backoff_factor > 0


class _CutOffSession:
    """A session whose first answers are cut off while their body arrives, as GitHub's was on
    2026-12-09 ("Connection broken: IncompleteRead"), stopping the 0.36.1 release."""

    def __init__(self, *, cut_off_answers: int) -> None:
        self.cut_off_answers = cut_off_answers
        self.asked = 0

    def get(self, url: str, **_request: object) -> SimpleNamespace:
        self.asked += 1
        if self.asked <= self.cut_off_answers:
            raise release.requests.exceptions.ChunkedEncodingError("Connection broken: IncompleteRead(0 bytes read)")
        return SimpleNamespace(raise_for_status=lambda: None, url=url)


def test_an_answer_cut_off_mid_body_is_asked_again(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(release.time, "sleep", lambda _seconds: None)
    client = release.GitHubClient(username="u", password="p")
    client._session = _CutOffSession(cut_off_answers=2)
    response = client._request("actions/runs", parameters={})
    assert response.url.endswith("/actions/runs")
    assert client._session.asked == 3


def test_answers_cut_off_every_time_stop_the_release_with_the_cause(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(release.time, "sleep", lambda _seconds: None)
    client = release.GitHubClient(username="u", password="p")
    client._session = _CutOffSession(cut_off_answers=release.GITHUB_REQUEST_RETRIES)
    with pytest.raises(release.ReleaseError, match="cut off") as stopped:
        client._request("actions/runs", parameters={})
    assert isinstance(stopped.value.__cause__, release.requests.exceptions.ChunkedEncodingError)
    assert client._session.asked == release.GITHUB_REQUEST_RETRIES


def distribution_zip(version: str, files: dict[str, bytes]) -> bytes:
    stream = BytesIO()
    with zipfile.ZipFile(stream, "w") as archive:
        for name, content in files.items():
            archive.writestr(name, content)
    return stream.getvalue()


def test_distribution_and_pypi_hashes_match_exact_release_files() -> None:
    version = "1.2.3"
    files = {
        f"metalist-{version}-py3-none-any.whl": b"wheel",
        f"metalist-{version}.tar.gz": b"source",
    }
    artifact = release.artifact_hashes(distribution_zip(version, files), version=version)
    payload = {
        "info": {"version": version},
        "urls": [
            {"filename": name, "digests": {"sha256": hashlib.sha256(content).hexdigest()}}
            for name, content in files.items()
        ],
    }
    assert artifact == release.pypi_hashes(payload, version=version)


def test_pypi_hashes_reject_duplicate_filenames() -> None:
    payload = {
        "info": {"version": "1.2.3"},
        "urls": [
            {
                "filename": "metalist-1.2.3-py3-none-any.whl",
                "digests": {"sha256": "a"},
            },
            {
                "filename": "metalist-1.2.3-py3-none-any.whl",
                "digests": {"sha256": "b"},
            },
        ],
    }
    with pytest.raises(release.ReleaseError, match="duplicate"):
        release.pypi_hashes(payload, version="1.2.3")


@pytest.mark.parametrize(
    "files",
    [
        {"metalist-1.2.3-py3-none-any.whl": b"wheel"},
        {
            "metalist-1.2.3-py3-none-any.whl": b"wheel",
            "metalist-1.2.3.tar.gz": b"source",
            "unexpected.txt": b"unexpected",
        },
    ],
)
def test_distribution_artifact_rejects_missing_or_extra_files(files: dict[str, bytes]) -> None:
    with pytest.raises(release.ReleaseError, match="unexpected files"):
        release.artifact_hashes(distribution_zip("1.2.3", files), version="1.2.3")


def pypi_release_page(version: str, filenames: list[str]) -> dict[str, object]:
    return {
        "info": {"version": version},
        "urls": [{"filename": name, "digests": {"sha256": name}} for name in filenames],
    }


def answer_pypi_with(monkeypatch: pytest.MonkeyPatch, pages: list[dict[str, object]]) -> list[str]:
    answers = iter(pages)
    requests = []

    def get_release(url: str, *, timeout: int) -> SimpleNamespace:
        requests.append(url)
        payload = next(answers)
        return SimpleNamespace(status_code=release.HTTPStatus.OK, json=lambda: payload)

    monkeypatch.setattr(release.requests, "get", get_release)
    monkeypatch.setattr(release.time, "sleep", lambda seconds: None)
    return requests


def test_the_pypi_wait_goes_on_until_both_files_are_listed(monkeypatch: pytest.MonkeyPatch) -> None:
    # PyPI lists a release's files as each upload lands: during 0.26.0 it answered with
    # the wheel alone, and the driver stopped on "unexpected files" before the source
    # distribution appeared a moment later.
    wheel, source = "metalist-1.2.3-py3-none-any.whl", "metalist-1.2.3.tar.gz"
    requests = answer_pypi_with(monkeypatch, [
        pypi_release_page("1.2.3", [wheel]),
        pypi_release_page("1.2.3", [wheel]),
        pypi_release_page("1.2.3", [wheel, source]),
    ])
    console = release.Console(file=StringIO(), force_terminal=False)
    payload = release.wait_for_pypi(version="1.2.3", console=console)
    assert release.pypi_hashes(payload, version="1.2.3") == {wheel: wheel, source: source}
    assert requests == ["https://pypi.org/pypi/metalist/1.2.3/json"] * 3


def test_the_pypi_wait_stops_at_once_on_a_file_that_is_not_ours(monkeypatch: pytest.MonkeyPatch) -> None:
    answer_pypi_with(monkeypatch, [
        pypi_release_page("1.2.3", ["metalist-1.2.3-py3-none-any.whl", "metalist-1.2.3-cp314-win_amd64.whl"]),
    ])
    console = release.Console(file=StringIO(), force_terminal=False)
    with pytest.raises(release.ReleaseError, match="unexpected files.*cp314-win_amd64"):
        release.wait_for_pypi(version="1.2.3", console=console)


def test_the_pypi_wait_names_the_files_still_missing_when_it_times_out(monkeypatch: pytest.MonkeyPatch) -> None:
    answer_pypi_with(monkeypatch, [pypi_release_page("1.2.3", ["metalist-1.2.3-py3-none-any.whl"])] * 2)
    clock = chain((0, 0), repeat(release.PYPI_TIMEOUT_SECONDS + 1))
    monkeypatch.setattr(release.time, "monotonic", lambda: next(clock))
    console = release.Console(file=StringIO(), force_terminal=False)
    with pytest.raises(release.ReleaseError, match=r"Timed out.*metalist-1\.2\.3\.tar\.gz"):
        release.wait_for_pypi(version="1.2.3", console=console)


def test_clean_install_waits_for_the_index_pip_reads(monkeypatch: pytest.MonkeyPatch) -> None:
    # PyPI serves the simple index as HTML and as JSON, cached separately; pip asks
    # for JSON. The 0.15.0 release saw the HTML list the wheel while pip still got
    # an index without it ("No matching distribution found"). The driver waits
    # until the index pip reads lists the wheel.
    wheel = "metalist-1.2.3-py3-none-any.whl"
    json_pages = iter((
        {"files": [{"filename": "metalist-1.2.2-py3-none-any.whl"}]},
        {"files": [{"filename": "metalist-1.2.2-py3-none-any.whl"}]},
        {"files": [{"filename": "metalist-1.2.2-py3-none-any.whl"}, {"filename": wheel}]},
    ))
    requests = []

    def get_index(url: str, *, headers: dict[str, str], timeout: int) -> SimpleNamespace:
        requests.append((url, headers["Accept"], timeout))
        payload = next(json_pages)
        return SimpleNamespace(
            json=lambda: payload,
            headers={"Content-Type": release.PIP_SIMPLE_INDEX_JSON_TYPE},
            raise_for_status=lambda: None,
        )

    monkeypatch.setattr(release.requests, "get", get_index)
    monkeypatch.setattr(release.time, "sleep", lambda seconds: None)
    console = release.Console(file=StringIO(), force_terminal=False)
    release.wait_for_pypi_install_index(version="1.2.3", console=console)
    assert requests == [("https://pypi.org/simple/metalist/", release.PIP_SIMPLE_INDEX_ACCEPT, 30)] * 3


def test_the_index_wait_asks_for_what_pip_asks_for() -> None:
    # pip's own Accept header (pip/_internal/index/collector.py): JSON first.
    assert release.PIP_SIMPLE_INDEX_ACCEPT == (
        "application/vnd.pypi.simple.v1+json, application/vnd.pypi.simple.v1+html; q=0.1, text/html; q=0.01"
    )


def test_the_index_wait_rejects_an_answer_that_is_not_the_json_index(monkeypatch: pytest.MonkeyPatch) -> None:
    def get_html(url: str, *, headers: dict[str, str], timeout: int) -> SimpleNamespace:
        return SimpleNamespace(json=lambda: {}, headers={"Content-Type": "text/html"}, raise_for_status=lambda: None)

    monkeypatch.setattr(release.requests, "get", get_html)
    console = release.Console(file=StringIO(), force_terminal=False)
    with pytest.raises(release.ReleaseError, match="not the JSON simple index"):
        release.wait_for_pypi_install_index(version="1.2.3", console=console)

def test_version_file_must_be_one_exact_assignment(tmp_path: Path) -> None:
    (tmp_path / "app").mkdir()
    (tmp_path / "app/version.py").write_text(
        '"""Application version."""\n\n__version__ = "1.2.3"\n', encoding="utf-8"
    )
    assert release.read_version(tmp_path) == "1.2.3"
    (tmp_path / "app/version.py").write_text('__version__ = "1.2.3"\nOTHER = True\n', encoding="utf-8")
    with pytest.raises(release.ReleaseError, match="exactly one"):
        release.read_version(tmp_path)


def test_release_driver_accepts_actual_application_version_file() -> None:
    assert release.read_version(SCRIPT.parents[1]) == __version__


def configure_preflight(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    override: dict[str, str],
) -> list[list[str]]:
    configuration = {
        "status": "",
        "branch": "main",
        "remote": "https://github.com/metalist-app/metalist.git",
        "origin_commit": "abc",
        "declared_version": "1.2.3",
        "local_tag": "",
        "remote_tag": "",
    }
    configuration.update(override)
    (tmp_path / "app").mkdir()
    (tmp_path / "app/version.py").write_text(
        f'__version__ = "{configuration["declared_version"]}"\n', encoding="utf-8",
    )
    responses = {
        ("status", "--porcelain", "--", ".", release.INBOX_PATHSPEC): configuration["status"],
        ("branch", "--show-current"): configuration["branch"],
        ("remote", "get-url", "origin"): configuration["remote"],
        ("rev-parse", "HEAD"): "abc",
        ("rev-parse", "origin/main"): configuration["origin_commit"],
    }
    monkeypatch.setattr(release, "git_output", lambda root, *arguments: responses[arguments])
    monkeypatch.setattr(release, "local_tag_target", lambda root, tag: configuration["local_tag"])
    monkeypatch.setattr(release, "remote_tag_target", lambda root, tag: configuration["remote_tag"])
    commands = []

    def record_command(command: list[str], **options: object) -> SimpleNamespace:
        commands.append(command)
        return SimpleNamespace(stdout="", stderr="", returncode=0)

    monkeypatch.setattr(release, "run_command", record_command)
    return commands


def test_preflight_refuses_an_unsupported_release_interpreter(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    commands = configure_preflight(tmp_path, monkeypatch, {})
    monkeypatch.setattr(release, "sys", SimpleNamespace(version_info=(3, 13, 0)))
    with pytest.raises(release.ReleaseError, match="Python 3.14"):
        release.preflight(tmp_path, version="1.2.3", console=release.Console(file=StringIO()))
    assert commands == []


def test_preflight_accepts_only_clean_synchronized_main(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    commands = configure_preflight(tmp_path, monkeypatch, {})
    console = release.Console(file=StringIO(), force_terminal=False)
    assert release.preflight(tmp_path, version="1.2.3", console=console) == ("abc", "v1.2.3", False)
    assert commands == [["git", "fetch", "--prune", "--tags", "origin", "main"]]


@pytest.mark.parametrize(
    ("override", "message"),
    [
        ({"status": "?? untracked"}, "clean"),
        ({"branch": "feature/work"}, "main branch"),
        ({"remote": "https://github.com/example/fork.git"}, "does not point"),
        # The repository moved to the metalist-app organization (2026-10-20).
        ({"remote": "https://github.com/evolvingstuff/metalist.git"}, "does not point"),
        ({"origin_commit": "different"}, "same commit"),
        ({"declared_version": "1.2.4"}, "does not declare"),
        ({"local_tag": "different"}, "Local v1.2.3 points"),
        ({"remote_tag": "different"}, "Remote v1.2.3 points"),
    ],
)
def test_preflight_rejects_unsafe_release_state(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    override: dict[str, str],
    message: str,
) -> None:
    configure_preflight(tmp_path, monkeypatch, override)
    console = release.Console(file=StringIO(), force_terminal=False)
    with pytest.raises(release.ReleaseError, match=message):
        release.preflight(tmp_path, version="1.2.3", console=console)


BROWSER_SUITES_RUN = dict(MAIN_RUN, id=77, name="Browser suites", path=".github/workflows/browser-suites.yml")


class FakeTwoWorkflowClient:
    """GitHub with both main runs: the release workflow passed; the browser suites as given."""

    def __init__(self, *, suites_conclusion: str) -> None:
        self.suites_conclusion = suites_conclusion

    def workflow_runs(self, *, branch: str, workflow: object) -> list[dict[str, object]]:
        if workflow == release.BROWSER_SUITES:
            return [dict(BROWSER_SUITES_RUN, status="completed", conclusion=self.suites_conclusion, run_attempt=1)]
        return [dict(MAIN_RUN, status="completed", conclusion="success", run_attempt=1)]

    def jobs(self, *, run_id: int) -> list[dict[str, object]]:
        if run_id == BROWSER_SUITES_RUN["id"]:
            # The run's one job ends as the run does ("success" or "failure").
            return [dict(failed_job("chrome slice 5/10"), conclusion=self.suites_conclusion)]
        return jobs_with()


# The release driver waits for the exact commit's "Browser suites" run too, and stops on a red
# one (AGENTS.md, "Main Stays Green", 2026-11-15).
@pytest.mark.parametrize("conclusion", ["success", "failure"])
def test_the_release_waits_for_the_browser_suites_and_stops_on_red(monkeypatch: pytest.MonkeyPatch, conclusion: str) -> None:
    monkeypatch.setattr(release.time, "sleep", lambda _seconds: None)
    console = release.Console(file=StringIO(), force_terminal=False)
    client = FakeTwoWorkflowClient(suites_conclusion=conclusion)
    if conclusion == "success":
        run = release.wait_for_main_validation(client, commit="abc", console=console)
        assert run["id"] == MAIN_RUN["id"]
        return
    with pytest.raises(release.ReleaseError, match="Browser suites"):
        release.wait_for_main_validation(client, commit="abc", console=console)
