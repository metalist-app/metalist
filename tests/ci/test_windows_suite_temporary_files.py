"""On GitHub's Windows machines the Python unit suite keeps its temporary files on the fast drive.

Temporary files go to C: there by default, where a save takes ten times as long as on D:,
which holds the runner's own temporary folder. With them on C: the suite took 10 minutes, on
D: 3 (measured 2026-12-19, run 50521742371). Losing the setting would bring the 10 minutes
back without any test failing."""

from __future__ import annotations

from pathlib import Path

import yaml

_ROOT = Path(__file__).resolve().parents[2]
_UNIT_SUITE_STEP = "Run Python unit suite"
# Python's tempfile reads these, in this order, where TMPDIR is not set (as on Windows).
_WINDOWS_TEMPORARY_FOLDER_VARIABLES = ("TEMP", "TMP")
# The runner's own folder on Windows; empty elsewhere, which Python reads as not set.
_RUNNER_FOLDER_ON_WINDOWS_ONLY = "${{ runner.os == 'Windows' && runner.temp || '' }}"


def _unit_suite_environment() -> dict[str, str]:
    workflow = yaml.safe_load((_ROOT / ".github" / "workflows" / "publish-pypi.yml").read_text(encoding="utf-8"))
    steps = [step for step in workflow["jobs"]["python-tests"]["steps"] if step["name"] == _UNIT_SUITE_STEP]
    assert len(steps) == 1, steps
    environment = steps[0]["env"]
    assert isinstance(environment, dict)
    return environment


def test_windows_runs_the_unit_suite_with_temporary_files_in_the_runner_folder() -> None:
    environment = _unit_suite_environment()
    for variable in _WINDOWS_TEMPORARY_FOLDER_VARIABLES:
        assert environment[variable] == _RUNNER_FOLDER_ON_WINDOWS_ONLY, variable


def test_the_setting_leaves_the_other_systems_temporary_folder_alone() -> None:
    assert "TMPDIR" not in _unit_suite_environment()
