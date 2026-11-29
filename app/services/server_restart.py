"""Starting this server's process again in place: after a restore, or when its ports change
(app/api/routes/auth.py). The command is the one the server was started with.

On macOS and Linux `sys.argv[0]` is a Python file (a checkout's `serve_namespace.py`, or the
installed `metalist` script), which Python runs again. Installed on Windows the command is
`metalist.exe`, whose launcher trims `.exe` from `sys.argv[0]`: no file has that name, so the
launcher itself is run again. Until 2026-11-29 Python was handed the trimmed name there, could
not open it, and the server stayed down after every restore.
"""

from __future__ import annotations

import os
import subprocess
import sys
from collections.abc import Mapping
from pathlib import Path

_WINDOWS_LAUNCHER_SUFFIX = ".exe"
_WINDOWS = "win32"


def restart_command(*, executable: str, argv: list[str], extra_arguments: list[str]) -> list[str]:
    """The command that starts this server again as it was started (argv: its sys.argv;
    executable: its Python), with extra_arguments after its own."""
    if not argv:
        raise RuntimeError("MetaList can't restart itself: it does not know how it was started")
    entry = Path(argv[0])
    if entry.is_file():
        return [executable, *argv, *extra_arguments]
    launcher = entry.with_name(entry.name + _WINDOWS_LAUNCHER_SUFFIX)
    if launcher.is_file():
        return [str(launcher), *argv[1:], *extra_arguments]
    raise RuntimeError(f"MetaList can't restart itself: {entry} is neither a Python file nor an installed command")


def arguments_for_exec(command: list[str], *, platform: str) -> list[str]:
    """command as exec takes its arguments: Windows' exec joins them with spaces and quotes
    nothing, so each is quoted there as Windows reads a command line (a folder named
    "Sam Rivera" would otherwise split in two)."""
    if platform != _WINDOWS:
        return list(command)
    return [subprocess.list2cmdline([argument]) for argument in command]


def restart_in_place(*, extra_arguments: list[str], environ: Mapping[str, str]) -> None:
    """Replace this process with a fresh start of the same server; never returns."""
    command = restart_command(executable=sys.executable, argv=list(sys.argv), extra_arguments=extra_arguments)
    os.execve(command[0], arguments_for_exec(command, platform=sys.platform), dict(environ))
