"""How MetaList starts a process that must outlive the terminal it was started from: a vault's
server, and the workers that delete or rename a vault.

`metalist` starts each vault's server, prints the addresses and exits. On macOS and Linux a
session of its own keeps the server from the terminal's hang-up. Windows ignores that option:
a process stays attached to the console it was started from, and closing the console's window
stops every process attached to it (2026-12-11, the maintainer's dad: "User also has to keep
the terminal window open").

On Windows the process gets a console of its own with no window, and a process group of its
own so Ctrl+C in the terminal does not reach it. Not no console at all (DETACHED_PROCESS):
the server starts helpers (PowerShell to stop a vault, the server that takes over after a
restore), and a helper started by a process with no console opens a console window of its own
on screen; with a hidden console they share it. That console has no keyboard to read."""
from __future__ import annotations

import subprocess
from typing import TypedDict

# Process creation flags of the Windows API (CreateProcess, "Process Creation Flags"); Python
# names them in `subprocess` on Windows only, and these are checked against it there
# (tests/unit/test_detached_process.py).
WINDOWS_CREATE_NO_WINDOW = 0x08000000
WINDOWS_CREATE_NEW_PROCESS_GROUP = 0x00000200
_WINDOWS = "win32"


class DetachedProcessOptions(TypedDict, total=False):
    """The `subprocess.Popen` options one system needs; the others are left out."""

    creationflags: int
    stdin: int
    start_new_session: bool


def detached_process_options(*, platform: str) -> DetachedProcessOptions:
    """The `subprocess.Popen` options that detach a process on `platform` (`sys.platform`)."""
    if not isinstance(platform, str) or platform == "":
        raise TypeError("platform must be sys.platform's name")
    if platform == _WINDOWS:
        return {
            "creationflags": WINDOWS_CREATE_NEW_PROCESS_GROUP | WINDOWS_CREATE_NO_WINDOW,
            "stdin": subprocess.DEVNULL,
        }
    return {"start_new_session": True}
