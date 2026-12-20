"""Migration 22→23: each note gains its revision, raised by every change to its text or tags
(docs/ready-to-build/commit-and-shutdown-protocol.md §3.3). Every note there starts at 1."""
from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
import sqlite3

import pytest

from app.db.migrations import run_database_migrations
from app.db.notes_sql import fetch_note_revision, update_note_fields, update_note_fields_preserving_updated_at
from app.db.schema import NOTE_REVISION_COLUMN, NOTES_TABLE, initialize_schema
from app.db.settings_sql import insert_default_settings
from app.db.version import CURRENT_DATABASE_VERSION

_PREVIOUS_VERSION = 22
_NOTE_ROW = "INSERT INTO notes (id, content, created_at, updated_at) VALUES (?, '<p>Shopping</p>', 'now', 'now')"


def _version_22_vault(tmp_path: Path, *, has_column: bool) -> Path:
    """A vault at version 22 with one note; opening it with this MetaList may already have added the column."""
    notes = tmp_path / "fixture.metalist.db"
    with closing(sqlite3.connect(notes)) as connection:
        initialize_schema(connection)
        insert_default_settings(connection)
        if not has_column:
            connection.execute(f"ALTER TABLE {NOTES_TABLE} DROP COLUMN {NOTE_REVISION_COLUMN}")
        connection.execute(_NOTE_ROW, ("shopping",))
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


@pytest.mark.parametrize("has_column", [False, True], ids=["before-open", "added-on-open"])
def test_migration_gives_every_note_revision_one(tmp_path: Path, has_column: bool) -> None:
    notes = _version_22_vault(tmp_path, has_column=has_column)

    assert _migrate(notes) == (23, 24)
    assert _migrate(notes) == ()

    with closing(sqlite3.connect(notes)) as connection:
        assert connection.execute(f"SELECT {NOTE_REVISION_COLUMN} FROM {NOTES_TABLE}").fetchall() == [(1,)]


# What raises a note's revision: the user's changes to its text or tags; not a rewrite that keeps
# what they read (encrypting with a new password, cleaning stored HTML).
def test_only_the_users_changes_raise_the_revision() -> None:
    with closing(sqlite3.connect(":memory:")) as connection:
        initialize_schema(connection)
        connection.execute(_NOTE_ROW, ("shopping",))
        assert fetch_note_revision(connection, "shopping") == 1
        update_note_fields(connection, "shopping", updated_at=datetime.now(timezone.utc), content="<p>Milk</p>")
        assert fetch_note_revision(connection, "shopping") == 2
        update_note_fields_preserving_updated_at(connection, "shopping", raises_revision=True, tags="groceries")
        assert fetch_note_revision(connection, "shopping") == 3
        update_note_fields_preserving_updated_at(connection, "shopping", raises_revision=False, content="<p>Milk</p>")
        assert fetch_note_revision(connection, "shopping") == 3
        with pytest.raises(ValueError):
            update_note_fields_preserving_updated_at(connection, "shopping", raises_revision=True, proposed_tags="dairy")
