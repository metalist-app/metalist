"""The branch check (scripts/check_branch.py): how many slices the repeated runs of the touched
suites take, and which jobs it starts again (only those GitHub never started)."""
from __future__ import annotations

import importlib.util
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "scripts" / "check_branch.py"
SPEC = importlib.util.spec_from_file_location("check_branch", SCRIPT)
assert SPEC is not None and SPEC.loader is not None
check_branch = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(check_branch)


def test_the_repeated_runs_take_a_slice_per_dozen_suites_up_to_ten() -> None:
    assert check_branch._repeat_slices("") == "[1]"
    assert check_branch._repeat_slices("skin,phone") == "[1]"
    assert check_branch._repeat_slices(",".join(["suite"] * 13)) == "[1, 2]"
    assert check_branch._repeat_slices(",".join(["suite"] * 111)) == "[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]"


def test_only_a_job_no_machine_took_is_started_again() -> None:
    assert check_branch._never_started({"conclusion": "cancelled", "steps": []}) is True
    # Cancelled while running (a timeout) and failed are results: never started again.
    assert check_branch._never_started({"conclusion": "cancelled", "steps": [{"name": "Set up job"}]}) is False
    assert check_branch._never_started({"conclusion": "failure", "steps": []}) is False
