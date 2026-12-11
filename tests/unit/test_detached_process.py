"""A vault's server outlives the terminal that started MetaList (app/utils/detached_process.py).

Found 2026-12-11, from the maintainer's dad on Windows: "User also has to keep the terminal
window open". `metalist` starts each vault's server and exits, but on Windows the servers were
started with only `start_new_session`, which Windows ignores: they stayed attached to the
terminal's console and stopped when its window closed."""
from __future__ import annotations

import ctypes
import os
import subprocess
import sys
from pathlib import Path

import pytest

from app.server_runtime import NamespaceLaunchProfile
from app.services import namespace_switcher
from app.utils.detached_process import (
    WINDOWS_CREATE_NEW_PROCESS_GROUP,
    WINDOWS_CREATE_NO_WINDOW,
    detached_process_options,
)

WINDOWS = "win32"
MAC = "darwin"
LINUX = "linux"


def test_on_windows_the_process_gets_a_hidden_console_and_group_of_its_own() -> None:
    options = detached_process_options(platform=WINDOWS)
    assert options == {
        "creationflags": WINDOWS_CREATE_NEW_PROCESS_GROUP | WINDOWS_CREATE_NO_WINDOW,
        "stdin": subprocess.DEVNULL,
    }


@pytest.mark.parametrize("platform", [MAC, LINUX])
def test_elsewhere_the_process_gets_a_session_of_its_own(platform: str) -> None:
    assert detached_process_options(platform=platform) == {"start_new_session": True}


@pytest.mark.skipif(sys.platform != WINDOWS, reason="the Windows constants exist in subprocess on Windows only")
def test_the_windows_flags_are_the_ones_python_names() -> None:
    assert WINDOWS_CREATE_NO_WINDOW == subprocess.CREATE_NO_WINDOW
    assert WINDOWS_CREATE_NEW_PROCESS_GROUP == subprocess.CREATE_NEW_PROCESS_GROUP


# What the started process says of itself: on Windows whether the process that started it is on
# its console (a console's window closing stops every process attached to it), elsewhere
# whether it leads its own session.
_SAYS_WHETHER_DETACHED = """
import os, sys
starter = int(sys.argv[2])
if sys.platform == "win32":
    import ctypes
    listed = (ctypes.c_uint32 * 64)()
    count = ctypes.windll.kernel32.GetConsoleProcessList(listed, len(listed))
    is_detached = starter not in list(listed)[:count]
else:
    is_detached = os.getsid(0) == os.getpid()
open(sys.argv[1], "w", encoding="utf-8").write("detached" if is_detached else "attached")
"""


def test_a_process_started_this_way_is_detached_on_this_system(tmp_path: Path) -> None:
    said = tmp_path / "said.txt"
    process = subprocess.Popen(
        [sys.executable, "-c", _SAYS_WHETHER_DETACHED, str(said), str(os.getpid())],
        **detached_process_options(platform=sys.platform),
    )
    assert process.wait(timeout=60) == 0
    assert said.read_text(encoding="utf-8") == "detached"


def _console_process_count() -> int:
    """How many processes share this process's console on Windows: none without a console."""
    listed = (ctypes.c_uint32 * 64)()
    return int(ctypes.windll.kernel32.GetConsoleProcessList(listed, len(listed)))


@pytest.mark.skipif(sys.platform != WINDOWS, reason="a console's window closing stops its processes on Windows only")
def test_started_as_before_the_process_shared_its_starters_console(tmp_path: Path) -> None:
    """The check above can tell: without the options the process is on its starter's console."""
    if _console_process_count() == 0:
        pytest.skip("these tests run without a console here, so there is none to share")
    said = tmp_path / "said.txt"
    process = subprocess.Popen([sys.executable, "-c", _SAYS_WHETHER_DETACHED, str(said), str(os.getpid())])
    assert process.wait(timeout=60) == 0
    assert said.read_text(encoding="utf-8") == "attached"


class _StartedProcess:
    pid = 4242


@pytest.mark.parametrize("platform", [WINDOWS, MAC])
def test_a_vaults_server_is_started_detached(monkeypatch: pytest.MonkeyPatch, tmp_path: Path, platform: str) -> None:
    started: list[dict[str, object]] = []

    def start(command: list[str], **options: object) -> _StartedProcess:
        started.append(options)
        return _StartedProcess()

    monkeypatch.setattr(namespace_switcher.sys, "platform", platform)
    monkeypatch.setattr(namespace_switcher.subprocess, "Popen", start)
    monkeypatch.setattr(namespace_switcher, "resolve_runtime_logs_directory", lambda: tmp_path)
    monkeypatch.setattr(namespace_switcher, "_resolve_main_launch_command", lambda *, environ: ["metalist"])

    namespace_switcher._launch_namespace_process(
        environ=dict(os.environ),
        chosen_profile=NamespaceLaunchProfile(namespace="dad", port=8001, https_port=None, mcp_port=None),
    )

    assert len(started) == 1
    for name, value in detached_process_options(platform=platform).items():
        assert started[0][name] == value, name
    # Windows ignores start_new_session: passed alone, as before, the server kept the console.
    if platform == WINDOWS:
        assert "start_new_session" not in started[0]
