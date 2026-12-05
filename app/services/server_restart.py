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
_EXIT_OK = 0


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


def restart_in_place(*, extra_arguments: list[str], environ: Mapping[str, str]) -> None:
    """Start this server again in this one's place; never returns. The vault's log gets a line
    naming what is run, so a restart that fails says where it stopped."""
    command = restart_command(executable=sys.executable, argv=list(sys.argv), extra_arguments=extra_arguments)
    print(f"MetaList restarting itself: {command[0]}", flush=True)
    if sys.platform == _WINDOWS:
        _start_then_exit(command, environ)
    os.execve(command[0], command, dict(environ))


def _start_then_exit(command: list[str], environ: Mapping[str, str]) -> None:
    """Windows has no exec (its emulation starts a process without quoting the arguments or
    saying whether it started): the new server is started as any process is, writing to this
    one's log, and this one then ends, which frees its ports for the new one. A server that
    cannot be started raises here, in the log, and this one stays up."""
    subprocess.Popen(
        command, env=dict(environ), stdin=subprocess.DEVNULL, stdout=_log_stream(sys.stdout),
        stderr=_log_stream(sys.stderr),
    )
    os._exit(_EXIT_OK)


def _log_stream(stream: object) -> int:
    """Where the new server writes: this one's own stream, or nowhere when it has none."""
    if stream is None or not hasattr(stream, "fileno"):
        return subprocess.DEVNULL
    return stream.fileno()
