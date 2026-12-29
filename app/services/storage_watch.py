"""Ends a hosted process whose databases no longer take its saves, though the vault's storage
answers (docs/ready-to-build/commit-and-shutdown-protocol.md, section 2.2).

Network storage that did not hear from a machine for a while takes its locks away, and Linux
never takes them back (seen by the hosted service, 2026-12-28). From then on every real read or
write of the locked databases fails in this process, for good, while the claim file, which has no
lock, reads as always. Only a new process helps. A storage that is away fails both, and passes.

So a storage error raises a doubt, and StorageWatch settles it on a thread of its own: it saves
to each locked database, the notes and the files catalog, through to the database's own file. A
save that goes through ends the doubt. After FAILURES_BEFORE_LEAVING in a row, each with the claim
file read right after it, the process logs `vault.lock_lost` and exits with 1, to be started
again: every change it called saved is saved.

It can't ask while nobody uses the vault: such a save would make every idle hour look used to the
hourly snapshots.
"""

from __future__ import annotations

from contextlib import closing
import os
from pathlib import Path
import sqlite3
import threading
import time
from typing import NoReturn

from app.db.durability import synchronous_pragma
from app.db.storage_errors import is_storage_away, plain_sqlite_code
from app.db.vault_claim import CLAIM_WAIT_LIMIT_SECONDS, EXIT_CLAIM_NOT_READ, is_claim_file_readable, require_claim_held_to_commit
from app.db.vault_lock import this_process_holds
from app.services import safe_log
from app.services.bulk_operation import bulk_operation_guard
from app.services.exception_capture import CapturedExceptionContext

# A storage that comes back between a failure and the look at the claim file counts once; not three times.
FAILURES_BEFORE_LEAVING = 3
_SECONDS_BETWEEN_TRIES = 1
# The database answered, and said no: its storage is there and its lock is held.
_DATABASE_ANSWERED = frozenset({sqlite3.SQLITE_FULL, sqlite3.SQLITE_BUSY})


def _leave(status: int) -> NoReturn:
    """At once: a graceful stop would wait for the change that waits for this storage."""
    os._exit(status)


def _pause(seconds: float) -> None:
    time.sleep(seconds)


def _now() -> float:
    return time.monotonic()


class DatabaseFailures:
    """The storage errors of a database one after the other, as one caller met them."""

    def __init__(self, *, vault_folder: Path) -> None:
        self._vault_folder = vault_folder
        self._began = _now()
        self._while_storage_answered = 0

    def seconds(self) -> float:
        return _now() - self._began

    def failed(self, error: BaseException) -> None:
        """Ends the process at the failure that shows only a new one helps."""
        # Read after the failure: a storage that was away then, and is back, fails no next try.
        if not is_claim_file_readable(self._vault_folder):
            self._while_storage_answered = 0
            return
        self._while_storage_answered += 1
        if self._while_storage_answered < FAILURES_BEFORE_LEAVING:
            return
        safe_log.log_event("ERROR", "vault.lock_lost", error_type=type(error).__name__, seconds=self.seconds())
        _leave(EXIT_CLAIM_NOT_READ)


def _save_through_to_the_file(path: Path) -> None:
    """A save that changes nothing: the version the database has, written again, and moved from the
    log into the database's file. Only that file is locked, so a save in the log proves nothing.
    It shares the lock and the log's index with the connection held since the start (vault_lock.py),
    so opening it waits for no other open."""
    with closing(sqlite3.connect(path, isolation_level=None)) as connection:
        connection.execute(synchronous_pragma(environ=os.environ))
        connection.execute("BEGIN IMMEDIATE")
        version = int(connection.execute("PRAGMA user_version").fetchone()[0])
        connection.execute(f"PRAGMA user_version = {version}")
        connection.execute("COMMIT")
        connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()


def _save_to_every_held_database(vault_folder: Path) -> None:
    with bulk_operation_guard.holding_the_one_writer():
        # As before and after any save (vault_claim.py).
        require_claim_held_to_commit(vault_folder)
        for path in this_process_holds.paths():
            _save_through_to_the_file(path)
        require_claim_held_to_commit(vault_folder)


class StorageWatch:
    def __init__(self) -> None:
        self._has_doubt = threading.Event()
        self._thread: threading.Thread | None = None

    def start(self, *, vault_folder: Path) -> None:
        """Only for a hosted vault, whose databases this process keeps locked (vault_lock.py)."""
        self._thread = threading.Thread(target=self._run, args=(vault_folder,), name="metalist-storage-watch", daemon=True)
        self._thread.start()

    def is_watching(self) -> bool:
        return self._thread is not None and self._thread.is_alive()

    def doubt(self) -> None:
        """Somebody met a storage error. Costs nothing, and nothing waits for the answer."""
        self._has_doubt.set()

    def _run(self, vault_folder: Path) -> None:
        while True:
            self._has_doubt.wait()
            self.settle(vault_folder)

    def settle(self, vault_folder: Path) -> None:
        """Returns once the databases take a save again."""
        failures = DatabaseFailures(vault_folder=vault_folder)
        while True:
            # Before the try: an error met during it is looked at again.
            self._has_doubt.clear()
            if is_claim_file_readable(vault_folder):
                error = self._try_to_save(vault_folder)
                if error is None:
                    safe_log.log_event("INFO", "vault.storage_answers", seconds=failures.seconds())
                    return
                failures.failed(error)
            if failures.seconds() >= CLAIM_WAIT_LIMIT_SECONDS:
                safe_log.log_event("ERROR", "vault.claim_not_read", seconds=failures.seconds())
                _leave(EXIT_CLAIM_NOT_READ)
            _pause(_SECONDS_BETWEEN_TRIES)

    def _try_to_save(self, vault_folder: Path) -> BaseException | None:
        """The storage's error, if a database met one."""
        failed = CapturedExceptionContext(sqlite3.OperationalError, boundary="app/services/storage_watch.py:_try_to_save:failed")
        with failed:
            _save_to_every_held_database(vault_folder)
        error = failed.captured_exception
        if error is None:
            return None
        assert isinstance(error, sqlite3.OperationalError)
        if is_storage_away(error):
            return error
        if plain_sqlite_code(error) in _DATABASE_ANSWERED:
            return None
        raise error


storage_watch = StorageWatch()
