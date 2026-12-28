"""Which errors say that the vault's storage did not answer, not that something is wrong with the
request or the code (network storage on the hosted service; commit-and-shutdown-protocol.md §2.2)."""

from __future__ import annotations

import errno
import sqlite3

# An extended SQLite result code holds the plain one in its lowest byte.
_PLAIN_RESULT_CODE = 0xFF
_SQLITE_STORAGE_AWAY = frozenset({sqlite3.SQLITE_IOERR, sqlite3.SQLITE_CANTOPEN})
_FILE_STORAGE_AWAY = frozenset({errno.EIO, errno.ESTALE, errno.ETIMEDOUT})


def plain_sqlite_code(error: sqlite3.OperationalError) -> int:
    """SQLite's result code; SQLITE_ERROR for an error Python raised itself, which has none."""
    if not hasattr(error, "sqlite_errorcode"):
        return sqlite3.SQLITE_ERROR
    return error.sqlite_errorcode & _PLAIN_RESULT_CODE


def is_storage_away(error: BaseException) -> bool:
    """The storage failed a read or a write. A full disk is not this: it answers, and says no."""
    if isinstance(error, sqlite3.OperationalError):
        return plain_sqlite_code(error) in _SQLITE_STORAGE_AWAY
    return isinstance(error, OSError) and error.errno in _FILE_STORAGE_AWAY
