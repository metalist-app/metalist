"""A hosted vault's databases stay locked by the one process that serves them, and SQLite's index
of their write-ahead logs stays in that process's memory (docs/design/hosted-search-stall.md,
"Why an open and a save can wait on each other").

SQLite otherwise keeps that index in a `-shm` file beside the database, which every connection
changes and locks. On network storage a save and an open that met there froze each other for up
to 30 seconds, and SQLite does not support the file there at all.

So a hosted start opens one connection to each database with SQLite's `unix-excl` VFS and keeps
it until the process ends. That connection takes a lock on the whole database and makes the index
in memory. Every other connection of the process, however it is opened, shares both: nothing else
about how MetaList opens a database changes. Another process is refused ("database is locked").

Two rules keep the lock:
- The connection comes first, before any thread opens the vault, and puts the database in
  write-ahead-log mode: in another mode an ordinary connection would give the lock back.
- Nothing in the process opens the database's file outside SQLite. The system drops all of a
  process's locks on a file when the process closes any descriptor of it (live_recovery.py).

A machine that vanished leaves its lock until the storage gives up on it, so a start waits for it.

The lock is on the database's file. A save writes to the log beside it, which no lock covers: a
save that hung in its commit while its machine was cut off reached the log 15 seconds after the
next process had the vault (the hosted service, 2026-12-27). Written over the next one's saves, it
would lose them at that one's next crash. So a start first puts a copy of each log in its place,
and a process it replaced holds only the file that is no longer there.
"""

from __future__ import annotations

from collections.abc import Mapping
from contextlib import closing
import os
from pathlib import Path
import shutil
import sqlite3
import threading
import time

from app.db.blob_store import resolve_file_catalog_path
from app.db.vault_claim import require_claim_held
from app.deployment_profile import HOSTED_DEPLOYMENT, resolve_deployment_profile
from app.services import safe_log
from app.services.exception_capture import CapturedExceptionContext

# Network storage commonly keeps a vanished machine's locks for a minute or two; well past that.
LOCK_WAIT_LIMIT_SECONDS = 600.0
# How long SQLite itself tries before a start looks at the vault's claim again.
_ONE_TRY_SECONDS = 1.0
# An extended SQLite result code holds the plain one in its lowest byte.
_PLAIN_RESULT_CODE = 0xFF


def locks_served_vault(*, environ: Mapping[str, str]) -> bool:
    """Only on the hosted service: elsewhere the launcher and other programs of the person's own
    open a vault beside its server. Windows has no such VFS; the hosted service runs on Linux,
    and Windows meets this only in the tests."""
    return resolve_deployment_profile(environ=environ) == HOSTED_DEPLOYMENT and os.name != "nt"


def _databases_of(database_path: Path) -> tuple[Path, ...]:
    """The vault's databases that exist: a new vault's catalog is made by its first start."""
    notes = database_path.resolve()
    return tuple(path for path in (notes, resolve_file_catalog_path(notes)) if path.is_file())


def _read_once(connection: sqlite3.Connection) -> None:
    """The first read takes the lock; in write-ahead-log mode the connection then keeps it."""
    connection.execute("SELECT count(*) FROM sqlite_master").fetchone()


def _locked_connection(path: Path) -> sqlite3.Connection:
    """Opened for writing, or SQLite could not take the lock. Refused, it is closed again."""
    connection = sqlite3.connect(
        f"{path.as_uri()}?mode=rw&vfs=unix-excl", uri=True, check_same_thread=False, timeout=_ONE_TRY_SECONDS,
    )
    is_locked = False
    try:
        # Closed, it leaves the vault's files as they are: what the log holds is moved by the sessions.
        connection.setconfig(sqlite3.SQLITE_DBCONFIG_NO_CKPT_ON_CLOSE)
        _read_once(connection)
        is_locked = True
        return connection
    finally:
        if not is_locked:
            connection.close()


def _wait_for_lock(path: Path, *, vault_folder: Path) -> sqlite3.Connection:
    began = time.monotonic()
    is_waiting = False
    while True:
        # A process replaced while it waits stops here (vault_claim.py).
        require_claim_held(vault_folder)
        refused = CapturedExceptionContext(sqlite3.OperationalError, boundary="app/db/vault_lock.py:_wait_for_lock:refused")
        connection = None
        with refused:
            connection = _locked_connection(path)
        waited = time.monotonic() - began
        if connection is not None:
            if is_waiting:
                safe_log.log_event("INFO", "vault.lock_taken", seconds=waited)
            return connection
        error = refused.captured_exception
        assert isinstance(error, sqlite3.OperationalError)
        if error.sqlite_errorcode & _PLAIN_RESULT_CODE != sqlite3.SQLITE_BUSY:
            raise error
        if waited >= LOCK_WAIT_LIMIT_SECONDS:
            safe_log.log_event("ERROR", "vault.lock_not_given", seconds=waited)
            raise RuntimeError(
                f"Another process still holds {path.name} after {waited:.0f} seconds, so this one does not open it"
            ) from error
        if not is_waiting:
            is_waiting = True
            safe_log.log_event("WARNING", "vault.lock_waiting")


def _sync(path: Path, *, flags: int) -> None:
    descriptor = os.open(path, flags)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _put_log_in_a_new_file(path: Path, *, vault_folder: Path) -> None:
    """The database's log, byte for byte, in a file no other process has open. Copied, not moved
    into the database: SQLite then reads the new file and checks each save in it, so a save that
    lands in the old one meanwhile is there whole or not at all. An empty log is replaced too."""
    log_path = path.with_name(f"{path.name}-wal")
    # Listed: a storage that fails must not read as a log that is not there.
    if log_path.name not in os.listdir(log_path.parent):
        return
    new_path = path.with_name(f"{path.name}-wal.new")
    shutil.copy(log_path, new_path)
    _sync(new_path, flags=os.O_RDWR)
    # Replaced itself meanwhile, this process must not take the next one's log away.
    require_claim_held(vault_folder)
    os.replace(new_path, log_path)
    _sync(log_path.parent, flags=os.O_RDONLY)


def wait_until_vault_is_free(database_path: Path, *, environ: Mapping[str, str]) -> None:
    """Before a hosted start opens its vault for anything: until no other process holds it, and
    then out of reach of one that comes back. Nothing the vault holds changes, which may be a
    newer MetaList's."""
    if not locks_served_vault(environ=environ):
        return
    for path in _databases_of(database_path):
        with closing(_wait_for_lock(path, vault_folder=database_path.parent)):
            _put_log_in_a_new_file(path, vault_folder=database_path.parent)


class HeldDatabases:
    """The databases this process keeps locked, each by a connection that is never closed."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._connections: dict[Path, sqlite3.Connection] = {}

    def hold(self, database_path: Path, *, environ: Mapping[str, str]) -> None:
        """Lock the vault's databases for as long as this process runs. Called again once a new
        vault's catalog exists: one already held stays as it is."""
        if not locks_served_vault(environ=environ):
            return
        with self._lock:
            for path in _databases_of(database_path):
                if path in self._connections:
                    continue
                connection = _wait_for_lock(path, vault_folder=database_path.parent)
                connection.execute("PRAGMA journal_mode=WAL")
                connection.execute("PRAGMA query_only=ON")
                # A database just put in that mode was let go by the change.
                _read_once(connection)
                self._connections[path] = connection

    def paths(self) -> tuple[Path, ...]:
        with self._lock:
            return tuple(self._connections)

    def release(self) -> None:
        with self._lock:
            for connection in self._connections.values():
                connection.close()
            self._connections.clear()


# A process serves one vault for its whole life, so it never releases these.
this_process_holds = HeldDatabases()
