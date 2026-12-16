"""The Python unit suite runs on several processes at once (pytest-xdist, 2026-12-13).

One at a time it took 13 minutes on GitHub's Windows machines, which set how long a push to
main waited. Losing the option, or the pinned package behind it, would bring that back
without any test failing."""

from __future__ import annotations

from pathlib import Path

from scripts import full_checks

_ROOT = Path(__file__).resolve().parents[2]
_UNIT_SUITE_STEP = "- name: Run Python unit suite"


def _unit_suite_command() -> str:
    workflow = (_ROOT / ".github" / "workflows" / "publish-pypi.yml").read_text(encoding="utf-8")
    assert workflow.count(_UNIT_SUITE_STEP) == 1
    step = workflow.split(_UNIT_SUITE_STEP)[1].split("- name:")[0]
    commands = [line.strip() for line in step.splitlines() if line.strip().startswith("run:")]
    assert len(commands) == 1, commands
    return commands[0]


def test_github_runs_the_unit_suite_on_every_core() -> None:
    command = _unit_suite_command()
    assert " -n auto " in command, command
    assert command.endswith(" tests/unit"), command


def test_the_package_that_runs_it_in_parallel_is_pinned_for_ci() -> None:
    requirements = (_ROOT / "requirements" / "ci.txt").read_text(encoding="utf-8")
    assert "\npytest-xdist==" in requirements


def test_the_full_checks_give_each_pytest_run_its_processes() -> None:
    arguments = full_checks._pytest(full_checks.LOCAL_PYTHON, _ROOT).arguments
    assert arguments[arguments.index("-n") + 1] == str(full_checks.PYTEST_PROCESSES)
    assert full_checks.PYTEST_PROCESSES > 1
