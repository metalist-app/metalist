"""Exercise the Mac controller on Linux and macOS without VMs, GitHub or credentials."""
from pathlib import Path
import subprocess

import pytest

_ROOT = Path(__file__).resolve().parents[2]
_LAUNCHER = _ROOT / "scripts" / "mac-runners" / "run.sh"
_COMMAND = Path(__file__).with_name("fixtures") / "mac-command.sh"
_TRIAL = "codex/disposable-mac-runners"
_SHA = "a" * 40
_PYTHON = "metalist-vm-123-1-macos-python"
_BROWSER = "metalist-vm-123-1-macos-browser"


def _run(tmp_path: Path, scenario: str, branch: str) -> subprocess.CompletedProcess[str]:
    for name in ("tart", "git", "gh", "sleep"):
        command = tmp_path / name
        command.write_text(_COMMAND.read_text(encoding="utf-8"), encoding="utf-8")
        command.chmod(0o700)
    env = dict(STATE=str(tmp_path), SHA=_SHA, CASE=scenario, BRANCH=branch, PATH=f"{tmp_path}:/usr/bin:/bin")
    result = subprocess.run(
        ["/bin/bash", str(_LAUNCHER), branch, _SHA, "123", "1"],
        env=env, capture_output=True, encoding="utf-8", timeout=15, check=False,
    )
    assert "temporary_placeholder" not in result.stdout + result.stderr
    assert not (tmp_path / "vm").exists()
    assert not (tmp_path / "registered").exists()
    return result


@pytest.mark.parametrize(("scenario", "branch"), [("ok", _TRIAL), ("residual", _TRIAL), ("main_push", "main")])
def test_two_fresh_guests_one_at_a_time(tmp_path, scenario, branch):
    result = _run(tmp_path, scenario, branch)
    assert result.returncode == 0, (result.stdout, result.stderr)
    assert (tmp_path / "launched").read_text(encoding="utf-8").splitlines() == [_PYTHON, _BROWSER]


@pytest.mark.parametrize("scenario", [
    "fork", "stale", "wrong_event", "attempt", "path", "finished", "ambiguous", "assigned",
    "wrong_label", "wrong_name", "steps", "race", "other_runner", "shared_label", "incomplete", "dirty_guest",
])
def test_refuse_before_registration(tmp_path, scenario):
    result = _run(tmp_path, scenario, _TRIAL)
    assert result.returncode != 0
    assert not (tmp_path / "launched").exists()


@pytest.mark.parametrize("scenario", ["failed_guest", "red", "wrong_runner"])
def test_a_failed_or_misdirected_job_stops_after_cleanup(tmp_path, scenario):
    result = _run(tmp_path, scenario, _TRIAL)
    assert result.returncode != 0
    assert (tmp_path / "launched").read_text(encoding="utf-8").splitlines() == [_PYTHON]
