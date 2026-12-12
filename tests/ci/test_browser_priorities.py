"""The daily order may affect time to first failure, never suite selection or release evidence."""
from datetime import datetime, timedelta, timezone
import json
from pathlib import Path
import subprocess
import sys

import pytest
import yaml

from scripts import browser_priorities as ranking
from scripts import ci_reliability as ci

NOW = datetime(2026, 12, 12, 15, tzinfo=timezone.utc)
WORKFLOWS = Path(__file__).parents[2] / ".github/workflows"


def test_ranking_uses_executions_mean_cost_and_prior_passes_in_the_matching_environment():
    old = dict(suite="skin", platform="linux", browser="firefox", runs=2, failures=1, maxSeconds=3)
    reports = [
        dict(name="Browser suites", suites=[
            old, dict(old, platform="win32"), dict(old, browser="chrome", failures=0),
            dict(old, suite="slow", maxSeconds=20), dict(old, suite="scale"),
            dict(old, suite="new", maxSeconds=0, runs=1),
        ]),
        dict(name="Browser suites", suites=[dict(old, failures=0, runs=3, totalSeconds=14, maxSeconds=10)]),
        dict(name="Browser suites", suites=[]),
        dict(name="Publish to PyPI", suites=[old]),
    ]
    data = ranking.priorities(reports, NOW)
    assert ranking.scores_for(data, "linux/chrome", NOW) == {}
    assert ranking.scores_for(data, "win32/firefox", NOW) == {"skin": 1 / 7 / 3}
    assert ranking.scores_for(data, "linux/firefox", NOW) == {
        "skin": 1 / 10 / 4, "slow": 1 / 7 / 20, "new": 1 / 6,
    }


def test_daily_scores_lose_priority_as_passes_accumulate_and_expire_with_the_window():
    row = dict(suite="skin", platform="linux", browser="chrome", runs=1, failures=1, maxSeconds=2)
    red = dict(name="Browser suites", suites=[row])
    green = dict(name="Browser suites", suites=[dict(row, failures=0)])
    def scores(records):
        return ranking.scores_for(ranking.priorities(records, NOW), "linux/chrome", NOW)
    assert scores([red])["skin"] > scores([red, green])["skin"] > 0
    assert scores([green]) == scores([]) == {}


def test_invalid_or_expired_scores_cannot_reach_runner():
    data = ranking.priorities([], NOW)
    for time in (NOW + timedelta(days=8), NOW - timedelta(minutes=1)):
        with pytest.raises(ValueError, match="Outdated"):
            ranking.scores_for(data, "linux/chrome", time)
    for value in (0, -1, "1", True, float("nan"), float("inf")):
        with pytest.raises(ValueError, match="Invalid"):
            ranking.scores_for(dict(data, scores={"linux/chrome": {"skin": value}}), "linux/chrome", NOW)


def test_cold_start_does_not_download_or_set_an_order(tmp_path, monkeypatch):
    def no_history(command, **kwargs):
        assert command[1] == "api"
        return subprocess.CompletedProcess(command, 0, "null\n", "")
    monkeypatch.setenv("RUNNER_TEMP", str(tmp_path))
    monkeypatch.setenv("GITHUB_ENV", str(tmp_path / "env"))
    monkeypatch.setattr(subprocess, "run", no_history)
    ranking.main()
    assert not (tmp_path / "env").exists()


def test_loader_scopes_download_to_main_history_and_exports_only_matching_scores(tmp_path, monkeypatch):
    commands = []
    data = ranking.priorities([], datetime.now(timezone.utc))
    data["scores"] = {f"{sys.platform}/chrome": {"skin": 0.2}, f"{sys.platform}/firefox": {"leaving": 1}}
    def gh(command, **kwargs):
        commands.append(command)
        if command[1] == "api":
            return subprocess.CompletedProcess(command, 0, "123\n", "")
        folder = Path(command[-1])
        folder.mkdir()
        (folder / "priorities.json").write_text(json.dumps(data))
        return subprocess.CompletedProcess(command, 0)
    monkeypatch.setenv("RUNNER_TEMP", str(tmp_path))
    monkeypatch.setenv("GITHUB_ENV", str(tmp_path / "env"))
    monkeypatch.setattr(subprocess, "run", gh)
    monkeypatch.setattr(sys, "argv", ["browser_priorities", "chrome"])
    ranking.main()
    lookup, fetch = commands
    assert "workflows/ci-reliability.yml/runs?branch=main&status=success" in lookup[2]
    assert '"schedule"' in lookup[-1] and '"workflow_dispatch"' in lookup[-1]
    assert fetch[:6] == ["gh", "run", "download", "123", "--name", "browser-priorities"]
    assert (tmp_path / "env").read_text() == 'BROWSER_TEST_PRIORITIES={"skin": 0.2}\n'


def test_branch_early_stop_distinguishes_queued_suites_cancelled_siblings_and_missing_machines(tmp_path):
    run = dict(name="Browser suites", id=8, run_attempt=1, event="workflow_dispatch", head_branch="feature/test",
               head_sha="abcd", created_at=NOW.isoformat(), conclusion="failure")
    folder = tmp_path / "browser-report-branch-firefox-1"
    folder.mkdir()
    row = dict(suite="skin", passed=False, seconds=2, isolated=False, logPath=None)
    report = dict(browser="firefox", platform="linux", results=[row], scheduled=3, notRun=["core", "leaving"])
    (folder / "report.json").write_text(json.dumps(report))
    failed = dict(name="branch suites (firefox slice 1)", id=1, conclusion="failure", run_attempt=1,
                  steps=[dict(name="Run touched suites in firefox", conclusion="failure")])
    cancelled = dict(name="branch suites (chrome slice 1)", id=2, conclusion="cancelled",
                     run_attempt=1, runner_id=0, runner_name="", steps=[])
    jobs = [failed, cancelled, dict(cancelled, id=3, name="repeat chrome round 1 slice 1")]
    record, text = ci.observe(run, jobs, tmp_path)
    assert [issue["category"] for issue in record["problems"]] == ["Test step", "Interrupted", "No runner"]
    assert record["missing"] == record["notRun"] == 2
    suite, = record["suites"]
    assert suite["suite"] == "skin" and suite["totalSeconds"] == 2
    assert "2 queued executions did not run" in text
    assert "queued executions stopped early **2**" in ci.history_markdown([record])
    main, _ = ci.observe(dict(run, head_branch="main"), jobs, tmp_path)
    assert main["problems"][1]["category"] == "No runner"


def test_only_branch_matrices_stop_early_and_priority_loading_is_optional():
    workflow = yaml.safe_load((WORKFLOWS / "browser-suites.yml").read_text())
    assert workflow["permissions"] == {"contents": "read", "actions": "read"}
    for name in ("suites", "branch-suites", "repeat", "scale"):
        job = workflow["jobs"][name]
        assert job["strategy"]["fail-fast"] == (
            "${{ github.event_name == 'workflow_dispatch' && startsWith(github.ref, 'refs/heads/') "
            "&& github.ref != 'refs/heads/main' }}"
        )
        if name == "scale":
            continue
        steps = job["steps"]
        load, = [step for step in steps if "scripts.browser_priorities" in step.get("run", "")]
        execute, = [step for step in steps if "run-browser-suites.mjs" in step.get("run", "")]
        assert steps.index(load) < steps.index(execute)
        assert 'timeout ' in load["run"] and '|| echo "::warning::' in load["run"]
        assert "strategy.fail-fast && '--fail-fast'" in execute["run"]
        assert "GH_TOKEN" not in execute["env"]
    history = yaml.safe_load((WORKFLOWS / "ci-reliability.yml").read_text())["jobs"]["history"]["steps"]
    assert any("--priorities priorities.json" in step.get("run", "") for step in history)
    upload, = [step for step in history if step.get("with", {}).get("name") == ranking.ARTIFACT]
    assert upload["with"]["path"] == ranking.FILENAME and upload["if"] == "github.ref == 'refs/heads/main'"
