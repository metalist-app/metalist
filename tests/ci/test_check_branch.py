"""The branch check (scripts/check_branch.py) and flake report summary (scripts/summarize_browser_report.py)."""
from __future__ import annotations

import importlib.util
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts" / "check_branch.py"
SPEC = importlib.util.spec_from_file_location("check_branch", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
check_branch = importlib.util.module_from_spec(SPEC)
sys.modules["check_branch"] = check_branch
SPEC.loader.exec_module(check_branch)

REPORT_SCRIPT = ROOT / "scripts" / "summarize_browser_report.py"
REPORT_SPEC = importlib.util.spec_from_file_location("summarize_browser_report", REPORT_SCRIPT)
assert REPORT_SPEC is not None and REPORT_SPEC.loader is not None
report_summary = importlib.util.module_from_spec(REPORT_SPEC)
sys.modules["summarize_browser_report"] = report_summary
REPORT_SPEC.loader.exec_module(report_summary)


def test_the_repeated_runs_take_a_slice_per_dozen_suites_up_to_ten() -> None:
    assert check_branch._repeat_slices("") == "[1]"
    assert check_branch._repeat_slices("skin,phone") == "[1]"
    assert check_branch._repeat_slices(",".join(["suite"] * 13)) == "[1, 2]"
    assert check_branch._repeat_slices(",".join(["suite"] * 111)) == "[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]"


def test_branch_slices_scale_up_only_when_many_suites_are_selected() -> None:
    assert check_branch._branch_slices("") == "[1]"
    assert check_branch._branch_slices("skin,phone") == "[1]"
    assert check_branch._branch_slices(",".join(["suite"] * 25)) == "[1, 2]"
    assert check_branch._branch_slices(",".join(["suite"] * 112)) == "[1, 2, 3, 4, 5]"


def test_shared_ai_chat_script_path_in_registry_exists() -> None:
    registry = (ROOT / "scripts" / "browser-suite-registry.mjs").read_text(encoding="utf-8")
    target = ROOT / "tests" / "fixtures" / "scripted-ai" / "slow-answer.json"
    assert target.is_file()
    assert f"'{target.relative_to(ROOT).as_posix()}'" in registry


def test_only_a_job_no_machine_took_is_started_again() -> None:
    assert check_branch._never_started({"conclusion": "cancelled", "steps": []}) is True
    # Cancelled while running (a timeout) and failed are results: never started again.
    assert check_branch._never_started({"conclusion": "cancelled", "steps": [{"name": "Set up job"}]}) is False
    assert check_branch._never_started({"conclusion": "failure", "steps": []}) is False


def test_touches_scale_detects_scale_harness_and_ai_fixtures() -> None:
    assert check_branch._touches_scale(["scripts/browser-skin-regressions.mjs"]) is False
    assert check_branch._touches_scale(["scripts/browser-scale-regressions.mjs"]) is True
    assert check_branch._touches_scale(["tests/fixtures/scripted-ai/search-view.json"]) is True


def test_dispatch_arguments_use_fast_branch_tier_by_default(monkeypatch) -> None:
    monkeypatch.setattr(check_branch, "_touched_suites", lambda base: "skin")
    monkeypatch.setattr(check_branch, "_branch_suites", lambda base: "skin,core")

    publish_cmd, browser_cmd, branch_suites, repeat_suites = check_branch._dispatch_arguments(
        branch="feature/x", full=False, repeat=False, base="main", changed=["app/main.py"],
    )
    assert publish_cmd == ["gh", "workflow", "run", "Publish to PyPI", "--ref", "feature/x", "-f", "scope=branch"]
    assert "-f" in browser_cmd and "scope=branch" in browser_cmd
    assert "branch_suites=skin,core" in browser_cmd
    assert "run_scale=false" in browser_cmd
    assert "repeat_suites=" in browser_cmd
    assert branch_suites == "skin,core"
    assert repeat_suites == ""

    full_publish, full_browser, full_branch, full_repeat = check_branch._dispatch_arguments(
        branch="feature/x", full=True, repeat=False, base="main", changed=["scripts/browser-scale-regressions.mjs"],
    )
    assert "scope=full" in full_publish
    assert "scope=full" in full_browser
    assert "run_scale=true" in full_browser
    assert "repeat_suites=skin" in full_browser
    assert full_branch == ""
    assert full_repeat == "skin"


def test_summarize_browser_report_distinguishes_flaky_vs_consistent_failures() -> None:
    reports = [
        {
            "browser": "chrome", "platform": "Linux",
            "results": [
                {"suite": "skin", "passed": True, "seconds": 12.0, "isolated": False, "logPath": None},
                {"suite": "connection-drop", "passed": True, "seconds": 40.0, "isolated": True, "logPath": None},
                {"suite": "broken-test", "passed": False, "seconds": 8.0, "isolated": False, "logPath": "/tmp/a.log"},
            ],
        },
        {
            "browser": "chrome", "platform": "Linux",
            "results": [
                {"suite": "skin", "passed": True, "seconds": 10.0, "isolated": False, "logPath": None},
                {"suite": "connection-drop", "passed": False, "seconds": 41.0, "isolated": True, "logPath": "/tmp/b.log"},
                {"suite": "broken-test", "passed": False, "seconds": 9.0, "isolated": False, "logPath": "/tmp/c.log"},
            ],
        },
    ]
    markdown = report_summary.format_markdown_summary(reports)
    assert "**Flaky suites (mixed pass/fail)**: 1" in markdown
    assert "**Consistent failures**: 1" in markdown
    assert "| `connection-drop` | 1/2 |" in markdown
    assert "| `broken-test` | 0/2 |" in markdown


def _snippet(browser, platform, passed):
    return {
        "browser": browser, "platform": platform,
        "results": [{"suite": "file-text-snippets", "passed": passed, "seconds": 7.8,
                     "isolated": False, "logPath": None}],
    }


def test_nightly_snippet_failure_needs_the_other_four_firefox_rounds() -> None:
    failure = _snippet("firefox", "Linux", False)
    alone = report_summary.format_markdown_summary([failure])
    assert "**Consistent failures**: 0" in alone
    assert "**Single failures**: 1" in alone
    rounds = [_snippet("firefox", "Linux", True) for _ in range(4)]
    markdown = report_summary.format_markdown_summary([*rounds, failure])
    assert "**Flaky suites (mixed pass/fail)**: 1" in markdown
    assert "| `file-text-snippets` | 4/5 | firefox | Linux |" in markdown


def test_same_suite_on_different_platforms_or_browsers_is_never_combined() -> None:
    reports = [_snippet("chrome", "Linux", True), _snippet("firefox", "Linux", False),
               _snippet("firefox", "Windows", True)]
    markdown = report_summary.format_markdown_summary(reports)
    assert "**Flaky suites (mixed pass/fail)**: 0" in markdown
    assert "**Single failures**: 1" in markdown
    assert len(report_summary.aggregate_reports(reports)) == 3


def test_failed_matrix_reports_actual_failure_and_cancelled_siblings_separately(monkeypatch, capsys):
    runs = {
        check_branch.PUBLISH: {"databaseId": 1, "conclusion": "success"},
        check_branch.BROWSER_SUITES: {"databaseId": 2, "conclusion": "failure"},
    }
    monkeypatch.setattr(check_branch, "_jobs_not_passed", lambda run_id: [
        {"name": "chrome slice 2", "conclusion": "failure"},
        {"name": "firefox slice 1", "conclusion": "cancelled"},
    ])
    assert not check_branch._reported_green(runs)
    output = capsys.readouterr().out
    assert "failure: chrome slice 2" in output
    assert "cancelled: firefox slice 1" in output
