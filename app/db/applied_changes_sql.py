"""SQLite helpers for the applied_changes table: the change IDs of the changes applied, and when."""

from __future__ import annotations

from datetime import datetime
import sqlite3

from app.db.engine import GuardedConnection
from app.db.raw_connection import raw_sqlite_connection
from app.db.schema import APPLIED_CHANGES_TABLE


def _conn(connection: object) -> GuardedConnection | sqlite3.Connection:
    if isinstance(connection, GuardedConnection):
        return connection
    return raw_sqlite_connection(connection)


def _stored_time(moment: datetime) -> str:
    if moment.tzinfo is None:
        raise ValueError("applied_changes times are stored in UTC, with their zone")
    return moment.isoformat(timespec="microseconds")


def has_applied_change(connection: object, *, change_id: str) -> bool:
    row = _conn(connection).execute(
        f"SELECT 1 FROM {APPLIED_CHANGES_TABLE} WHERE change_id = ?", (change_id,),
    ).fetchone()
    return row is not None


def insert_applied_change(connection: object, *, change_id: str, applied_at: datetime) -> None:
    _conn(connection).execute(
        f"INSERT INTO {APPLIED_CHANGES_TABLE} (change_id, applied_at) VALUES (?, ?)",
        (change_id, _stored_time(applied_at)),
    )


def delete_applied_changes_before(connection: object, *, cutoff: datetime) -> int:
    """Forget the changes applied before the cutoff; how many were forgotten."""
    cursor = _conn(connection).execute(
        f"DELETE FROM {APPLIED_CHANGES_TABLE} WHERE applied_at < ?", (_stored_time(cutoff),),
    )
    return cursor.rowcount


