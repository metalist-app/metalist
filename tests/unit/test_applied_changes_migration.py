"""Migration 21→22: the vault gains the applied_changes table, the change IDs of the changes applied
(docs/ready-to-build/commit-and-shutdown-protocol.md §3.3)."""
from __future__ import annotations

from contextlib import closing
from pathlib import Path
import sqlite3

import pytest

from app.db.migrations import run_database_migrations
from app.db.schema import APPLIED_CHANGES_COLUMNS, APPLIED_CHANGES_TABLE, initialize_schema
from app.db.settings_sql import insert_default_settings
from app.db.version import CURRENT_DATABASE_VERSION

_PREVIOUS_VERSION = 21


def _version_21_vault(tmp_path: Path, *, has_table: bool) -> Path:
    """A vault at version 21; opening it with this MetaList may already have added the table."""
    notes = tmp_path / "fixture.metalist.db"
    with closing(sqlite3.connect(notes)) as connection:
        initialize_schema(connection)
        insert_default_settings(connection)
        if not has_table:
            connection.execute(f"DROP TABLE {APPLIED_CHANGES_TABLE}")
        connection.execute(f"PRAGMA user_version = {_PREVIOUS_VERSION}")
        connection.commit()
    return notes


def _migrate(notes: Path) -> tuple[int, ...]:
    with closing(sqlite3.connect(notes)) as connection:
        with connection:
            result = run_database_migrations(connection=connection, encryption_enabled=False, encryption_service=None)
        assert connection.execute("PRAGMA user_version").fetchone()[0] == CURRENT_DATABASE_VERSION
        return result.applied_versions


def test_this_is_the_current_version() -> None:
    assert CURRENT_DATABASE_VERSION >= _PREVIOUS_VERSION + 1


@pytest.mark.parametrize("has_table", [False, True], ids=["before-open", "added-on-open"])
def test_migration_adds_the_applied_changes_table(tmp_path: Path, has_table: bool) -> None:
    notes = _version_21_vault(tmp_path, has_table=has_table)

    assert _migrate(notes) == (22, 23, 24)
    assert _migrate(notes) == ()

    with closing(sqlite3.connect(notes)) as connection:
        assert {row[1] for row in connection.execute(f"PRAGMA table_info({APPLIED_CHANGES_TABLE})")} == set(APPLIED_CHANGES_COLUMNS)
        assert connection.execute(f"SELECT count(*) FROM {APPLIED_CHANGES_TABLE}").fetchone() == (0,)


def test_a_table_of_another_shape_stops_the_migration(tmp_path: Path) -> None:
    notes = _version_21_vault(tmp_path, has_table=False)
    with closing(sqlite3.connect(notes)) as connection:
        connection.execute(f"CREATE TABLE {APPLIED_CHANGES_TABLE} (change_id TEXT PRIMARY KEY, note_text TEXT)")
        connection.commit()
    with pytest.raises(RuntimeError, match="other columns"):
        _migrate(notes)
