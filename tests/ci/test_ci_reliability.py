"""The report should count what ran and keep different runs apart."""
import json
import shlex
import subprocess
import sys
import time
from io import BytesIO
from zipfile import ZipFile
from datetime import datetime, timezone
from pathlib import Path

import yaml

from scripts import ci_reliability as ci


def test_infrastructure_requires_no_step_and_no_runner():
    job = dict(name="Python (macos-latest, 3.14)", conclusion="cancelled", runner_id=0,
               runner_name="", steps=[], run_attempt=1, id=123)
    assert ci.problem(job)["category"] == "No runner"
    assert ci.problem(dict(job, runner_id=1))["category"] == "Interrupted"
    assert ci.problem(dict(job, conclusion="failure"))["category"] == "Other check"
    failure = dict(job, conclusion="failure", steps=[{"name": "Run Python unit suite", "conclusion": "failure"}])
    assert ci.problem(failure)["category"] == "Test step"
    assert ci.problem(dict(failure, steps=[{"name": "Install dependencies", "conclusion": "failure"}]))["category"] == "Other check"


def test_python_test_steps_on_every_platform_match_the_report():
    workflow = yaml.safe_load((Path(__file__).parents[2] / ".github/workflows/publish-pypi.yml").read_text())
    for name in ("python-tests", "macos-python"):
        steps = workflow["jobs"][name]["steps"]
        unit, = [step for step in steps if "run" in step and "pytest " in step["run"] and "tests/unit" in step["run"]]
        job = dict(name=name, conclusion="failure", run_attempt=1, id=123,
                   steps=[dict(name=unit["name"], conclusion="failure")])
        assert ci.problem(job)["category"] == "Test step"


def test_scale_counts_only_the_test_step_and_keeps_operating_systems_separate():
    step = dict(name="Run the scale suite in Chrome", conclusion="success",
                started_at="2026-12-10T09:00:00Z", completed_at="2026-12-10T09:01:00Z")
    linux = dict(name="scale on ubuntu-latest round 1", steps=[step])
    windows = dict(name="scale on windows-latest round 1", steps=[dict(step, conclusion="failure")])
    skipped = dict(name="scale on ubuntu-latest round 2", steps=[dict(step, conclusion="skipped")])
    reports = ci.scale_reports([linux, windows, skipped])
    assert [(r["platform"], r["results"][0]["passed"]) for r in reports] == [("linux", True), ("win32", False)]


def test_history_only_counts_mixed_results_within_a_run_and_counts_missing_coverage():
    def run(number, conclusion):
        return dict(id=number, name="Browser suites", run_attempt=1, head_sha=str(number),
                    event="push", created_at="2026-12-12T09:00:00Z", conclusion=conclusion)
    def summary(passes, failures):
        return dict(suite="skin", browser="chrome", platform="linux", passes=passes,
                    failures=failures, runs=passes + failures, flaky=bool(passes and failures))
    records = [dict(run(1, "success"), suites=[summary(1, 0)], problems=[], missing=0),
               dict(run(2, "failure"), suites=[summary(0, 1)], problems=[], missing=0),
               dict(run(3, "failure"), suites=[summary(4, 1)], problems=[], missing=1),
               dict(run(4, "success"), suites=[], problems=[], missing=None)]
    text = ci.history_markdown(records)
    assert "| `skin` | chrome | linux | 2/7 | 1 |" in text
    assert "browser runs without a summary **1**" in text
    assert "missing slice reports **1**" in text


def test_window_excludes_tags_cancelled_and_old_runs():
    now = datetime(2026, 12, 12, tzinfo=timezone.utc)
    row = dict(created_at="2026-11-12T00:00:00Z", event="push", head_branch="main", conclusion="success")
    assert ci.in_window(row, now)
    assert not ci.in_window(dict(row, created_at="2026-11-11T23:59:59Z"), now)
    assert not ci.in_window(dict(row, head_branch="v1.2.3"), now)
    assert not ci.in_window(dict(row, conclusion="cancelled"), now)


def test_reporting_runs_separately_with_read_only_permissions():
    workflow = yaml.safe_load((Path(__file__).parents[2] / ".github/workflows/ci-reliability.yml").read_text())
    assert workflow["permissions"] == {"contents": "read", "actions": "read"}
    assert workflow[True]["workflow_run"]["types"] == ["completed"]
    assert workflow[True]["schedule"]
    upload, = [step for step in workflow["jobs"]["observe"]["steps"] if "name" in step and step["name"] == "Keep the combined report"]
    assert upload["with"]["retention-days"] >= ci.WINDOW_DAYS


def test_nightly_collects_the_slice_after_the_first_hundred_artifacts(tmp_path, monkeypatch):
    # One failure log pushes the oldest of 100 reports onto a second page.
    run = dict(id=7, name="Browser suites", run_attempt=1, head_sha="ab", event="schedule",
               created_at="2026-12-12T09:00:00Z", conclusion="failure")
    jobs = [dict(name=f"chrome slice {n}", conclusion="success") for n in range(100)]
    artifacts = [dict(id=n, name=f"browser-report-chrome-{n}", expired=False) for n in range(100)]
    first = [dict(id=101, name="browser-suites-firefox-9-round-3", expired=False), *artifacts[:-1]]
    row = dict(suite="skin", passed=True, seconds=1, isolated=False, logPath=None)
    report = json.dumps(dict(browser="chrome", platform="linux", results=[row]))
    downloaded = []

    def read(*command):
        if command[-1].endswith("/runs/7/artifacts?per_page=100"):
            assert "--paginate" in command and "--slurp" in command
            return json.dumps([dict(artifacts=first), dict(artifacts=artifacts[-1:])]).encode()
        downloaded.append(command[-1])
        data = BytesIO()
        with ZipFile(data, "w") as archive:
            archive.writestr("report.json", report)
        return data.getvalue()

    workflow = yaml.safe_load((Path(__file__).parents[2] / ".github/workflows/ci-reliability.yml").read_text())
    steps = workflow["jobs"]["observe"]["steps"]
    command, = [step["run"] for step in steps if "run" in step and "ci_reliability observe" in step["run"]]
    monkeypatch.chdir(tmp_path)
    (tmp_path / "event.json").write_text(json.dumps(dict(workflow_run=run)))
    monkeypatch.setenv("GITHUB_EVENT_PATH", str(tmp_path / "event.json"))
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(tmp_path / "summary.md"))
    monkeypatch.setattr(sys, "argv", shlex.split(command)[2:])
    monkeypatch.setattr(ci, "_jobs", lambda run: jobs)
    monkeypatch.setattr(ci, "github_read_bytes", read)
    ci.main()
    record = json.loads((tmp_path / "observation.json").read_text())
    assert set(downloaded) == {f"repos/metalist-app/metalist/actions/artifacts/{n}/zip" for n in range(100)}
    assert record["missing"] == 0
    assert record["suites"][0]["runs"] == 100


def test_collects_distinct_slice_rounds_and_reports_missing_artifacts(tmp_path):
    run = dict(id=7, name="Browser suites", run_attempt=1, head_sha="ab", event="schedule",
               created_at="2026-12-12T09:00:00Z", conclusion="failure")
    jobs = []
    for n in range(1, 6):
        jobs.append(dict(name=f"firefox slice 9/10 round {n}", conclusion="success", steps=[]))
        if n == 3:
            continue
        folder = tmp_path / f"browser-report-firefox-9-round-{n}"
        folder.mkdir()
        result = dict(suite="file-text-snippets", passed=n != 5, seconds=8, isolated=False, logPath=None)
        (folder / "report.json").write_text(json.dumps(dict(
            browser="firefox", results=[result, dict(result, suite="phone", passed=True)],
        )))
    jobs[-1].update(conclusion="failure", id=88, run_attempt=1,
                    steps=[dict(name="Run slice 9 of the suites in firefox", conclusion="failure")])
    record, text = ci.observe(run, jobs, tmp_path)
    assert "Incomplete coverage" in text and "4/5" in text
    assert record["missing"] == 1
    suite, = record["suites"]
    assert (suite["passes"], suite["failures"], suite["flaky"]) == (3, 1, True)
    assert "actions/runs/7/job/88" in text


def test_history_uses_the_final_attempt_once_and_preserves_runner_evidence(monkeypatch):
    run = dict(id=7, name="Publish to PyPI", run_attempt=2, head_sha="ab", head_branch="main", event="push",
               created_at="2026-12-12T09:00:00Z", updated_at="2026-12-12T09:18:00Z", conclusion="success")
    never_ran = dict(name="Python (macos-latest, 3.14)", conclusion="cancelled", runner_id=0,
                     runner_name="", steps=[], run_attempt=1, id=123)
    def listed(path, key):
        if path.startswith("workflows/browser-suites.yml"):
            return []
        if path.startswith("workflows/publish-pypi.yml"):
            return [run]
        if "/attempts/1/" in path:
            return [never_ran]
        assert "/attempts/2/" in path
        return [dict(never_ran, conclusion="success", run_attempt=2)]
    monkeypatch.setattr(ci, "_list", listed)
    monkeypatch.setattr(ci, "_observations", lambda since: {(7, 1): {"conclusion": "failure"}})
    records = ci.history(datetime(2026, 12, 13, tzinfo=timezone.utc), jobs_only=False)
    assert len(records) == 1
    assert "| Publish to PyPI | 1 | 0 | 1 | 0 | 1 | 0 | 0 | 0 |" in ci.history_markdown(records)
    assert "| Main pushes | Publish to PyPI | 1 | 0 | 1 | 0 | 1 | 0 | 0 | 0 | 0.0% | 18.0 |" in ci.history_markdown(records)


def test_history_separates_run_types_even_with_older_observations(monkeypatch):
    # Same commit on every ref. Only the run list knows the branches and end times.
    base = dict(name="Browser suites", run_attempt=1, head_sha="ab", head_branch="main",
                created_at="2026-12-12T09:00:00Z", updated_at="2026-12-12T09:10:00Z", conclusion="success")
    runs = [dict(base, id=1, event="push"),
            dict(base, id=2, event="push", conclusion="failure", updated_at="2026-12-12T09:16:00Z"),
            dict(base, id=3, event="workflow_dispatch", head_branch="feature/demo", conclusion="failure"),
            dict(base, id=4, event="schedule"), dict(base, id=5, event="workflow_dispatch")]
    suite = dict(suite="skin", browser="chrome", platform="linux", runs=1, failures=0, flaky=False)
    saved = {}
    for run in runs:
        old = {k: v for k, v in run.items() if k not in ("head_branch", "updated_at")}
        saved[run["id"], 1] = dict(old, problems=[], suites=[suite], missing=0)
    issue = dict(category="Test step", job="branch suites", steps=["Run touched suites in chrome"], id=42, attempt=1)
    saved[3, 1].update(suites=[dict(suite, failures=1)], missing=1, notRun=2, problems=[issue])
    monkeypatch.setattr(ci, "_observations", lambda since: saved)
    def listed(path, key):
        assert key == "workflow_runs"
        if path.startswith("workflows/browser-suites.yml"):
            return runs
        assert path.startswith("workflows/publish-pypi.yml")
        return []
    monkeypatch.setattr(ci, "_list", listed)
    records = ci.history(datetime(2026, 12, 13, tzinfo=timezone.utc), jobs_only=False)
    assert len(records) == 5
    text = ci.history_markdown(records)
    assert "| Main pushes | Browser suites | 2 | 1 | 0 | 1 | 0 | 0 | 0 | 0 | 50.0% | 13.0 |" in text
    assert "| Feature branches | Browser suites | 1 | 0 | 0 | 1 | 0 | 1 | 0 | 0 | 0.0% | 10.0 |" in text
    assert "| Nightly | Browser suites | 1 | 1 | 0 | 0 |" in text
    assert "| Manual on main | Browser suites | 1 | 1 | 0 | 0 |" in text
    assert "| Nightly | Publish to PyPI |" not in text
    assert "| `skin` | chrome | linux | 1/1 | 0 |" in text
    assert text.count("missing slice reports **1**") == 1
    assert text.count("queued executions stopped early **2**") == 1
    assert text.count("No failures observed") == 3
    assert "/runs/3/job/42" in text


def test_legacy_dispatch_without_metadata_does_not_inflate_branch_or_main_rates():
    row = dict(id=1, name="Browser suites", event="workflow_dispatch", run_attempt=1, conclusion="success",
               created_at="2026-12-12T09:00:00Z", problems=[], suites=[], missing=None)
    text = ci.history_markdown([row])
    assert "| Other runs | Browser suites | 1 | 1 | 0 | 0 | 0 | 0 | 0 | 0 | 100.0% | — |" in text
    assert "No completed checks" in ci.history_markdown([])


def test_observations_ignore_another_workflow_and_expired_archives(monkeypatch):
    def listed(path, key):
        if key == "workflow_runs":
            return [dict(id=40, event="workflow_run"), dict(id=41, event="workflow_dispatch")]
        item = dict(id=1, created_at="2026-12-12T12:00:00Z", workflow_run={"id": 40}, expired=False)
        return [item, dict(item, id=2, expired=True), dict(item, id=3, workflow_run={"id": 41})]
    monkeypatch.setattr(ci, "_list", listed)
    monkeypatch.setattr(ci, "_download", lambda number: {"id": number, "run_attempt": 1})
    assert ci._observations("2026-11-12") == {(1, 1): dict(id=1, run_attempt=1)}


def test_archive_download_retries_only_the_read_and_preserves_zip_bytes(monkeypatch):
    commands = []
    def read(command, **kwargs):
        commands.append(list(command))
        if len(commands) == 1:
            return subprocess.CompletedProcess(command, 1, b"", b"502")
        return subprocess.CompletedProcess(command, 0, data.getvalue(), b"")
    data = BytesIO()
    with ZipFile(data, "w") as archive:
        archive.writestr("observation.json", '{"id":42}')
    monkeypatch.setattr(subprocess, "run", read)
    monkeypatch.setattr(time, "sleep", lambda seconds: None)
    assert ci._download(18) == {"id": 42}
    assert commands == [["gh", "api", "repos/metalist-app/metalist/actions/artifacts/18/zip"]] * 2


def test_history_ranks_recurring_problems_by_affected_runs_not_job_count():
    def issue(job):
        return dict(job=job, id=42, category="No runner", steps=[], attempt=1)
    run = dict(id=7, name="Publish to PyPI", run_attempt=1, created_at="2026-12-12T09:00:00Z",
               event="push", conclusion="failure", suites=[], missing=None)
    reports = [dict(run, problems=[issue("Python (macos-latest, 3.14)"), issue("Browser soak (macOS Chrome)")]),
               dict(run, id=8, problems=[issue("Browser smoke (macOS Chrome)")])]
    text = ci.history_markdown(reports)
    assert "| No runner | macOS | 2 | 3 |" in text
    assert "No suite results available" in text


def test_direct_summary_can_still_read_older_linux_artifacts(tmp_path):
    directory = tmp_path / "browser-report-firefox-9-round-5"
    directory.mkdir()
    path = directory / "report.json"
    row = dict(suite="skin", passed=True, seconds=3, logPath=None, isolated=False)
    path.write_text(json.dumps(dict(browser="firefox", results=[row, dict(row, suite="phone")])))
    reports = ci.load_reports([path])
    result, = ci.suite_records(reports)
    assert (result["suite"], result["platform"]) == ("skin", "linux")
