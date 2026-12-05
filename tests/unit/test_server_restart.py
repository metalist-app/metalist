"""A vault's server starting itself again in place, after a restore or new ports
(app/services/server_restart.py). Reported 2026-11-29 from Windows: after Restore from Backup
the server never came back ("MetaList can't reach its server") and had to be started by hand."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.services import server_restart
from app.services.server_restart import restart_command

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


def test_on_windows_the_new_server_is_started_and_this_one_ends(monkeypatch, tmp_path: Path) -> None:
    # Windows has no exec: the new server is started as any process is (its arguments quoted by
    # subprocess, a folder named "Sam Rivera" included), writing to this one's log, then this one ends.
    launcher = tmp_path / "Sam Rivera" / "metalist.exe"
    launcher.parent.mkdir()
    launcher.write_bytes(b"MZ")
    started: list[dict[str, object]] = []
    ended: list[int] = []

    def fake_popen(command, **options):
        started.append({"command": command, **options})

    def fake_exit(code: int) -> None:
        ended.append(code)
        raise SystemExit(code)

    monkeypatch.setattr(server_restart.sys, "platform", "win32")
    monkeypatch.setattr(server_restart.sys, "argv", [str(launcher)[:-len(".exe")], "--namespace", "work"])
    monkeypatch.setattr(server_restart.subprocess, "Popen", fake_popen)
    monkeypatch.setattr(server_restart.os, "_exit", fake_exit)
    with pytest.raises(SystemExit):
        server_restart.restart_in_place(extra_arguments=["--port", "8010"], environ={"PATH": "x"})
    assert started[0]["command"] == [str(launcher), "--namespace", "work", "--port", "8010"]
    assert started[0]["env"] == {"PATH": "x"}
    assert ended == [0]


def test_elsewhere_the_process_is_replaced(monkeypatch, tmp_path: Path) -> None:
    script = tmp_path / "metalist"
    script.write_text("#!python\n")
    replaced: list[tuple[str, list[str], dict[str, str]]] = []
    monkeypatch.setattr(server_restart.sys, "platform", "darwin")
    monkeypatch.setattr(server_restart.sys, "argv", [str(script), "--namespace", "work"])
    monkeypatch.setattr(server_restart.os, "execve", lambda path, argv, env: replaced.append((path, argv, env)))
    server_restart.restart_in_place(extra_arguments=[], environ={"PATH": "x"})
    assert replaced == [(server_restart.sys.executable, [server_restart.sys.executable, str(script), "--namespace", "work"], {"PATH": "x"})]
