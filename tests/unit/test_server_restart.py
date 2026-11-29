"""A vault's server starting itself again in place, after a restore or new ports
(app/services/server_restart.py). Reported 2026-11-29 from Windows: after Restore from Backup
the server never came back ("MetaList can't reach its server") and had to be started by hand."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.services.server_restart import arguments_for_exec, restart_command

PYTHON = "/usr/bin/python3"


def test_a_python_file_is_run_by_python_again(tmp_path: Path) -> None:
    # A checkout's serve_namespace.py, or the installed `metalist` script on macOS and Linux.
    script = tmp_path / "metalist"
    script.write_text("#!python\n")
    command = restart_command(executable=PYTHON, argv=[str(script), "--namespace", "work"], extra_arguments=["--port", "8010"])
    assert command == [PYTHON, str(script), "--namespace", "work", "--port", "8010"]


def test_on_windows_the_installed_launcher_is_run_again(tmp_path: Path) -> None:
    # Installed on Windows the command is metalist.exe, and its launcher trims ".exe" from
    # sys.argv[0]: no file has that name, so Python could not open it and the server stayed down.
    launcher = tmp_path / "Scripts" / "metalist.exe"
    launcher.parent.mkdir()
    launcher.write_bytes(b"MZ")
    trimmed = str(launcher)[:-len(".exe")]
    command = restart_command(executable=PYTHON, argv=[trimmed, "--namespace", "work"], extra_arguments=[])
    assert command == [str(launcher), "--namespace", "work"]


def test_a_server_that_cannot_find_itself_fails_loudly(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError, match="can't restart itself"):
        restart_command(executable=PYTHON, argv=[str(tmp_path / "gone"), "--namespace", "work"], extra_arguments=[])


def test_windows_arguments_with_spaces_are_quoted_and_others_left_alone() -> None:
    # Windows' exec joins the arguments with spaces and quotes nothing itself.
    command = [r"C:\Users\Sam Rivera\bin\metalist.exe", "--namespace", "work"]
    assert arguments_for_exec(command, platform="win32") == [r'"C:\Users\Sam Rivera\bin\metalist.exe"', "--namespace", "work"]
    assert arguments_for_exec(command, platform="darwin") == command
