"""Says to every MetaList on this computer that one of them is copying a vault's stored files
(models/FileCleanup.tla, KeptCopyIsWhole).

A backup of several vaults, or one made by the launcher, copies a vault that another MetaList
process serves. That process's memory of what is being read (blob_store.py, pins) knows nothing of
it, so a stored file deleted meanwhile was missing from the backup. So the copy holds a lock on a
file in the vault's folder, and whoever would delete a stored file asks for it first.

The system gives the lock back when the process that held it ends, however it ends."""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
import sys
import time
from typing import IO

from app.services.exception_capture import CapturedExceptionContext

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl

LOCK_FILE_NAME = ".copying.lock"
_SECONDS_BETWEEN_TRIES = 0.2
_LOCKED_BYTES = 1


def _lock_at_once(handle: IO[bytes]) -> None:
    if sys.platform == "win32":
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, _LOCKED_BYTES)
    else:
        fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)


def _unlock(handle: IO[bytes]) -> None:
    if sys.platform == "win32":
        handle.seek(0)
        msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, _LOCKED_BYTES)
    else:
        fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _is_taken(handle: IO[bytes]) -> bool:
    """Takes the lock unless another holds it."""
    # Windows says PermissionError for a locked byte, the others BlockingIOError.
    refused = CapturedExceptionContext(
        BlockingIOError, PermissionError, boundary="app/db/copying_lock.py:_is_taken:refused",
    )
    with refused:
        _lock_at_once(handle)
    return refused.captured_exception is None


@contextmanager
def held_while_copying(vault_folder: Path) -> Iterator[None]:
    """No other process deletes a stored file of this vault meanwhile. Waits for another
    copy, or a deletion, that is running."""
    with (vault_folder / LOCK_FILE_NAME).open("a+b") as handle:
        while not _is_taken(handle):
            time.sleep(_SECONDS_BETWEEN_TRIES)
        try:
            yield
        finally:
            _unlock(handle)


@contextmanager
def deleting_unless_copied(vault_folder: Path) -> Iterator[bool]:
    """Whether stored files of this vault may be deleted now: not while one is being copied.
    No copy starts until this ends."""
    with (vault_folder / LOCK_FILE_NAME).open("a+b") as handle:
        is_taken = _is_taken(handle)
        try:
            yield is_taken
        finally:
            if is_taken:
                _unlock(handle)
