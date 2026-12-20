"""Ordered, transactional database migrations for namespace databases."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
import sqlite3
import re

from app.db.version import CURRENT_DATABASE_VERSION
from app.db.editable_files_migration import add_editable_file_schema
from app.db.file_texts_migration import add_file_texts_table
from app.db.file_first_pages_migration import add_file_first_pages_table
from app.db.file_versions_migration import add_text_versions
from app.db.move_files_to_blobs import move_files_to_blobs
from app.db.retire_sounds import retire_sounds
from app.db.schema import AI_CHAT_COLUMNS, AI_CHAT_TABLE, create_ai_chat_table
from app.db.schema import IMPORT_ORIGINS_COLUMNS, IMPORT_ORIGINS_TABLE, create_import_origins_table
from app.db.schema import APPLIED_CHANGES_COLUMNS, APPLIED_CHANGES_TABLE, create_applied_changes_table
from app.db.schema import NOTE_REVISION_COLUMN, NOTES_TABLE, add_note_revision_column
from app.db.schema import NAMESPACE_LAUNCH_PROFILE_TABLE, SHARED_ON_NETWORK_COLUMN, add_shared_on_network_column
from app.db.schema import create_namespace_launch_profile_table
from app.db.schema import LINK_ICONS_COLUMNS, LINK_ICONS_TABLE, create_link_icons_table, create_namespace_content_migrations_table
from app.services.encryption import EncryptionService


@dataclass(frozen=True, slots=True)
class MigrationResult:
    initial_version: int
    final_version: int
    applied_versions: tuple[int, ...]
    rewritten_payload_count: int


_CLIENT_STATE_PAYLOADS = (
    (
        "client_preferences_json",
        "client_preferences_encryption_nonce",
        "client_preferences_encryption_tag",
    ),
    (
        "command_palette_usage_json",
        "command_palette_usage_encryption_nonce",
        "command_palette_usage_encryption_tag",
    ),
    (
        "tag_prefix_settings_json",
        "tag_prefix_settings_encryption_nonce",
        "tag_prefix_settings_encryption_tag",
    ),
)


def read_database_version(connection: sqlite3.Connection) -> int:
    row = connection.execute("PRAGMA user_version").fetchone()
    if row is None:
        raise RuntimeError("Database user_version PRAGMA returned no row")
    version = row[0]
    if not isinstance(version, int) or version < 0:
        raise RuntimeError(f"Invalid database user_version: {version!r}")
    return version


def _table_columns(connection: sqlite3.Connection, *, table: str) -> set[str]:
    return {
        str(row[1])
        for row in connection.execute(f"PRAGMA table_info({table})").fetchall()
    }


def _assert_client_state_schema(connection: sqlite3.Connection) -> None:
    columns = _table_columns(connection, table="app_settings")
    required = {column for payload in _CLIENT_STATE_PAYLOADS for column in payload}
    missing = sorted(required - columns)
    if missing:
        raise RuntimeError(f"Database migration requires missing columns: {missing}")


def _rewrite_payload_for_encrypted_namespace(
    *,
    connection: sqlite3.Connection,
    encryption_service: EncryptionService,
    value_column: str,
    nonce_column: str,
    tag_column: str,
) -> int:
    row = connection.execute(
        f"SELECT {value_column}, {nonce_column}, {tag_column} FROM app_settings WHERE id = 1"
    ).fetchone()
    if row is None:
        raise RuntimeError("Database migration requires app_settings row id=1")
    value, nonce, tag = row
    if (nonce is None) != (tag is None):
        raise RuntimeError(f"{value_column} has incomplete encryption metadata")
    if value is None or value == "":
        if nonce is not None:
            raise RuntimeError(f"{value_column} has encryption metadata without a payload")
        return 0
    if not isinstance(value, str):
        raise RuntimeError(f"{value_column} must be stored as text")
    if nonce is not None:
        encryption_service.decrypt_from_storage(value, nonce, tag)
        return 0
    ciphertext, next_nonce, next_tag = encryption_service.encrypt_for_storage(value)
    connection.execute(
        f"""
        UPDATE app_settings
        SET {value_column} = ?, {nonce_column} = ?, {tag_column} = ?
        WHERE id = 1
        """,
        (ciphertext, next_nonce, next_tag),
    )
    return 1


def _migration_0_to_1(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,
    encryption_service: EncryptionService | None,
) -> int:
    _assert_client_state_schema(connection)
    if not encryption_enabled:
        return 0
    if encryption_service is None or encryption_service.dek is None:
        raise RuntimeError("Database migration 0→1 requires the namespace DEK")
    rewritten_count = 0
    for value_column, nonce_column, tag_column in _CLIENT_STATE_PAYLOADS:
        rewritten_count += _rewrite_payload_for_encrypted_namespace(
            connection=connection,
            encryption_service=encryption_service,
            value_column=value_column,
            nonce_column=nonce_column,
            tag_column=tag_column,
        )
    return rewritten_count


def _migration_1_to_2(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    create_namespace_content_migrations_table(connection)
    return 0


_LEGACY_SEARCH_HISTORY_COLUMNS = {
    "query_hash",
    "query_key",
    "query_key_encryption_nonce",
    "query_key_encryption_tag",
    "root_tag",
    "root_tag_encryption_nonce",
    "root_tag_encryption_tag",
    "tags_json",
    "tags_json_encryption_nonce",
    "tags_json_encryption_tag",
    "score",
    "created_at",
    "last_interacted_at",
    "updated_at",
}
_OPAQUE_SEARCH_HISTORY_COLUMNS = {
    "storage_id",
    "payload_json",
    "payload_encryption_nonce",
    "payload_encryption_tag",
}


def _migration_2_to_3(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    columns = _table_columns(connection, table="search_interaction_history")
    if columns == _OPAQUE_SEARCH_HISTORY_COLUMNS:
        return 0
    if columns != _LEGACY_SEARCH_HISTORY_COLUMNS:
        raise RuntimeError(
            "Database migration 2→3 found unexpected search history schema: "
            f"{sorted(columns)}"
        )
    legacy_row = connection.execute(
        "SELECT COUNT(*) FROM search_interaction_history"
    ).fetchone()
    if legacy_row is None:
        raise RuntimeError("Database migration 2→3 could not count legacy search history")
    deleted_count = int(legacy_row[0])

    connection.execute("DROP TABLE IF EXISTS search_interaction_history_v3")
    connection.execute(
        """
        CREATE TABLE search_interaction_history_v3 (
            storage_id TEXT PRIMARY KEY,
            payload_json TEXT NOT NULL,
            payload_encryption_nonce BLOB,
            payload_encryption_tag BLOB
        )
        """
    )
    connection.execute("DROP TABLE search_interaction_history")
    connection.execute(
        "ALTER TABLE search_interaction_history_v3 RENAME TO search_interaction_history"
    )
    return deleted_count


def _migration_3_to_4(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    columns = _table_columns(connection, table="search_interaction_history")
    if columns != _OPAQUE_SEARCH_HISTORY_COLUMNS:
        raise RuntimeError(
            "Database migration 3→4 found unexpected search history schema: "
            f"{sorted(columns)}"
        )
    row = connection.execute("SELECT COUNT(*) FROM search_interaction_history").fetchone()
    if row is None:
        raise RuntimeError("Database migration 3→4 could not count query-score rows")
    deleted_count = int(row[0])
    connection.execute("DELETE FROM search_interaction_history")
    return deleted_count


def _migration_4_to_5(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    columns = _table_columns(connection, table="app_settings")
    additions = (
        ("openai_api_key_ciphertext", "TEXT"),
        ("openai_api_key_encryption_nonce", "BLOB"),
        ("openai_api_key_encryption_tag", "BLOB"),
    )
    existing_additions = {column for column, _sql_type in additions} & columns
    if existing_additions == {column for column, _sql_type in additions}:
        return 0
    if existing_additions:
        raise RuntimeError(
            "Database migration 4→5 found a partial OpenAI credential schema: "
            f"{sorted(existing_additions)}"
        )
    for column, sql_type in additions:
        connection.execute(f"ALTER TABLE app_settings ADD COLUMN {column} {sql_type}")
    return 0


def _migration_5_to_6(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,
    encryption_service: EncryptionService | None,
) -> int:
    columns = _table_columns(connection, table="notes")
    additions = (
        ("proposed_tags", "TEXT NOT NULL DEFAULT ''"),
        ("proposed_tags_encryption_nonce", "BLOB"),
        ("proposed_tags_encryption_tag", "BLOB"),
    )
    addition_names = {column for column, _sql_type in additions}
    existing_additions = addition_names & columns
    if existing_additions and existing_additions != addition_names:
        raise RuntimeError(
            "Database migration 5→6 found a partial proposed-tag schema: "
            f"{sorted(existing_additions)}"
        )
    if not existing_additions:
        for column, sql_type in additions:
            connection.execute(f"ALTER TABLE notes ADD COLUMN {column} {sql_type}")

    if not encryption_enabled:
        return 0
    if encryption_service is None or encryption_service.dek is None:
        raise RuntimeError("Database migration 5→6 requires the namespace DEK")

    rows = connection.execute(
        "SELECT id, proposed_tags, proposed_tags_encryption_nonce, "
        "proposed_tags_encryption_tag FROM notes"
    ).fetchall()
    rewritten_count = 0
    for row in rows:
        note_id, proposed_tags, nonce, tag = row
        if not isinstance(note_id, str) or note_id == "":
            raise RuntimeError("Database migration 5→6 found invalid note id")
        if not isinstance(proposed_tags, str):
            raise RuntimeError(
                f"Database migration 5→6 requires text proposed_tags: note_id={note_id}"
            )
        if (nonce is None) != (tag is None):
            raise RuntimeError(
                "Database migration 5→6 found incomplete proposed-tag encryption metadata: "
                f"note_id={note_id}"
            )
        if nonce is not None:
            encryption_service.decrypt_from_storage(proposed_tags, nonce, tag)
            continue
        ciphertext, next_nonce, next_tag = encryption_service.encrypt_for_storage(
            proposed_tags
        )
        connection.execute(
            "UPDATE notes SET proposed_tags = ?, proposed_tags_encryption_nonce = ?, "
            "proposed_tags_encryption_tag = ? WHERE id = ?",
            (ciphertext, next_nonce, next_tag, note_id),
        )
        rewritten_count += 1
    return rewritten_count


def _migration_6_to_7(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,
    encryption_service: EncryptionService | None,
) -> int:
    # Retain the historical step so upgrades remain ordered and transactional.
    connection.execute(
        "CREATE TABLE IF NOT EXISTS embedded_documents ("
        "id TEXT PRIMARY KEY, payload TEXT NOT NULL, nonce BLOB, tag BLOB)"
    )
    return 0


def _remove_retired_document_references(
    *, connection: sqlite3.Connection, document_ids: set[str],
    encryption_enabled: bool, encryption_service: EncryptionService | None,
) -> int:
    if encryption_enabled and (encryption_service is None or encryption_service.dek is None):
        raise RuntimeError("Database migration 7→8 requires the namespace DEK")
    token_pattern = re.compile(r"!?\[\[([0-9a-fA-F-]{36})\]\]")
    rewritten_count = 0
    rows = connection.execute("SELECT id, content, encryption_nonce, encryption_tag FROM notes").fetchall()
    for note_id, content, nonce, tag in rows:
        if (nonce is None) != (tag is None):
            raise RuntimeError("Note has incomplete encryption metadata during migration 7→8")
        plaintext = content
        if nonce is not None:
            if encryption_service is None or encryption_service.dek is None:
                raise RuntimeError("Encrypted note requires the namespace DEK during migration 7→8")
            plaintext = encryption_service.decrypt_from_storage(content, nonce, tag)
        cleaned = token_pattern.sub(
            lambda match: "" if match.group(1).lower() in document_ids else match.group(0),
            plaintext,
        )
        if cleaned == plaintext:
            continue
        fields = (cleaned, None, None)
        if encryption_enabled:
            assert encryption_service is not None
            fields = encryption_service.encrypt_for_storage(cleaned)
        connection.execute(
            "UPDATE notes SET content = ?, encryption_nonce = ?, encryption_tag = ? WHERE id = ?",
            (*fields, note_id),
        )
        rewritten_count += 1
    return rewritten_count


def _migration_7_to_8(
    *, connection: sqlite3.Connection, encryption_enabled: bool,
    encryption_service: EncryptionService | None,
) -> int:
    """Remove retired diagrams and their placements from the installed live DB only."""
    document_ids = {row[0] for row in connection.execute("SELECT id FROM embedded_documents")}
    rewritten_count = 0
    if document_ids:
        rewritten_count = _remove_retired_document_references(
            connection=connection, document_ids=document_ids,
            encryption_enabled=encryption_enabled, encryption_service=encryption_service,
        )
    connection.execute("DROP TABLE embedded_documents")
    return rewritten_count


# The encrypted API-key columns of the AI providers added beside OpenAI (version 11).
AI_PROVIDER_CREDENTIAL_COLUMNS: tuple[tuple[str, str], ...] = (
    ("anthropic_api_key_ciphertext", "TEXT"),
    ("anthropic_api_key_encryption_nonce", "BLOB"),
    ("anthropic_api_key_encryption_tag", "BLOB"),
    ("gemini_api_key_ciphertext", "TEXT"),
    ("gemini_api_key_encryption_nonce", "BLOB"),
    ("gemini_api_key_encryption_tag", "BLOB"),
)


def add_ai_provider_credential_columns(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    """Version 10→11: an encrypted API-key slot for Claude (anthropic) and Gemini beside
    OpenAI's (docs/design/ai-providers.md). The on-open schema helper may have
    added some or all of the columns already; the missing ones are added, then the shape
    is checked."""
    columns = _table_columns(connection, table="app_settings")
    for column, sql_type in AI_PROVIDER_CREDENTIAL_COLUMNS:
        if column not in columns:
            connection.execute(f"ALTER TABLE app_settings ADD COLUMN {column} {sql_type}")
    missing = {column for column, _sql_type in AI_PROVIDER_CREDENTIAL_COLUMNS} - _table_columns(
        connection, table="app_settings",
    )
    if missing:
        raise RuntimeError(f"Database migration 10→11 left AI credential columns missing: {sorted(missing)}")
    return 0


def add_link_icons_table(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    """Version 11→12: a table of site icons beside link titles (docs/ui/content-formatting.md).
    The on-open schema helper may have created it already; then its shape is checked."""
    create_link_icons_table(connection)
    columns = _table_columns(connection, table=LINK_ICONS_TABLE)
    if columns != set(LINK_ICONS_COLUMNS):
        raise RuntimeError(
            f"Database migration 11→12 found a {LINK_ICONS_TABLE} table with other columns: {sorted(columns)}"
        )
    return 0


PROVIDER_RATE_LIMIT_COLUMNS: tuple[tuple[str, str], ...] = (
    ("provider_rate_limits_json", "TEXT"),
    ("provider_rate_limits_encryption_nonce", "BLOB"),
    ("provider_rate_limits_encryption_tag", "BLOB"),
)


def add_provider_rate_limit_columns(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    """Version 14→15: each model's rate limits, saved beside the API keys and encrypted like
    them (app/services/agent/saved_rate_limits.py), so a restart starts with them. The on-open
    schema helper may have added some or all of the columns already; the missing ones are
    added, then the shape is checked. Nothing is saved until a model's first answer."""
    columns = _table_columns(connection, table="app_settings")
    for column, sql_type in PROVIDER_RATE_LIMIT_COLUMNS:
        if column not in columns:
            connection.execute(f"ALTER TABLE app_settings ADD COLUMN {column} {sql_type}")
    missing = {column for column, _sql_type in PROVIDER_RATE_LIMIT_COLUMNS} - _table_columns(
        connection, table="app_settings",
    )
    if missing:
        raise RuntimeError(f"Database migration 14→15 left saved rate limit columns missing: {sorted(missing)}")
    return 0


MODEL_TIMING_COLUMNS: tuple[tuple[str, str], ...] = (
    ("model_timings_json", "TEXT"),
    ("model_timings_encryption_nonce", "BLOB"),
    ("model_timings_encryption_tag", "BLOB"),
)


def add_model_timing_columns(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    """Version 15→16: each model's timing, saved beside its rate limits and encrypted like them
    (app/services/agent/saved_rate_limits.py), so a summary's bar moves from its first second. The
    on-open schema helper may have added some or all of the columns already; the missing ones are
    added, then the shape is checked. Nothing is saved until a model's first finished summary."""
    columns = _table_columns(connection, table="app_settings")
    for column, sql_type in MODEL_TIMING_COLUMNS:
        if column not in columns:
            connection.execute(f"ALTER TABLE app_settings ADD COLUMN {column} {sql_type}")
    missing = {column for column, _sql_type in MODEL_TIMING_COLUMNS} - _table_columns(
        connection, table="app_settings",
    )
    if missing:
        raise RuntimeError(f"Database migration 15→16 left saved model timing columns missing: {sorted(missing)}")
    return 0


def add_ai_chat_table(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    """Version 18→19: the vault's AI conversation, saved so a restart or an upgrade keeps it
    (app/services/ai_chat.py; docs/ui/ai-chat.md). The on-open schema helper may have created
    the table already; then its shape is checked. Nothing is saved until the first question."""
    create_ai_chat_table(connection)
    columns = _table_columns(connection, table=AI_CHAT_TABLE)
    if columns != set(AI_CHAT_COLUMNS):
        raise RuntimeError(
            f"Database migration 18→19 found an {AI_CHAT_TABLE} table with other columns: {sorted(columns)}"
        )
    return 0


def add_network_sharing_column(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    """Version 19→20: whether the vault is shared on the network, saved beside its ports and read
    before unlock (docs/security/README.md, "Sharing on the Network"). The on-open schema helper
    may have added the column already; then it is checked. A vault upgraded here is not shared
    until a network-settings.json from before turns it on (app/network_settings.py). A database
    that never had a launch profile gets the table, with the column."""
    create_namespace_launch_profile_table(connection)
    add_shared_on_network_column(connection)
    if SHARED_ON_NETWORK_COLUMN not in _table_columns(connection, table=NAMESPACE_LAUNCH_PROFILE_TABLE):
        raise RuntimeError(f"Database migration 19→20 left {SHARED_ON_NETWORK_COLUMN} missing")
    return 0


def add_import_origins_table(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    """Version 20→21: where each import's notes came from, so importing a folder again can
    replace them (app/services/import_origins.py; docs/ready-to-build/import-export-launch.md §5). The on-open schema helper
    may have created the table already; then its shape is checked. Imports made before have no
    row: importing their folder again only adds, as it did."""
    create_import_origins_table(connection)
    columns = _table_columns(connection, table=IMPORT_ORIGINS_TABLE)
    if columns != set(IMPORT_ORIGINS_COLUMNS):
        raise RuntimeError(
            f"Database migration 20→21 found an {IMPORT_ORIGINS_TABLE} table with other columns: {sorted(columns)}"
        )
    return 0


def add_applied_changes_table(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    """Version 21→22: the change IDs of the changes applied, so a change sent again after its
    answer was lost applies once (app/services/applied_changes.py;
    docs/ready-to-build/commit-and-shutdown-protocol.md §3.3). The on-open schema helper may have
    created the table already; then its shape is checked. It starts empty."""
    create_applied_changes_table(connection)
    columns = _table_columns(connection, table=APPLIED_CHANGES_TABLE)
    if columns != set(APPLIED_CHANGES_COLUMNS):
        raise RuntimeError(
            f"Database migration 21→22 found an {APPLIED_CHANGES_TABLE} table with other columns: {sorted(columns)}"
        )
    return 0


def add_note_revisions(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    """Version 22→23: each note's revision, raised by every change to its text or tags, so a save
    made from an older one is refused (docs/ready-to-build/commit-and-shutdown-protocol.md §3.3).
    The on-open schema helper may have added the column already. Every note starts at 1."""
    add_note_revision_column(connection)
    if NOTE_REVISION_COLUMN not in _table_columns(connection, table=NOTES_TABLE):
        raise RuntimeError(f"Database migration 22→23 left {NOTES_TABLE}.{NOTE_REVISION_COLUMN} missing")
    unrevised = connection.execute(f"SELECT count(*) FROM {NOTES_TABLE} WHERE {NOTE_REVISION_COLUMN} < 1").fetchone()[0]
    if unrevised != 0:
        raise RuntimeError(f"Database migration 22→23 found {unrevised} notes without a revision")
    return 0


VAULT_TIME_ZONE_COLUMNS: tuple[tuple[str, str], ...] = (
    ("vault_time_zone", "TEXT"),
    ("vault_time_zone_encryption_nonce", "BLOB"),
    ("vault_time_zone_encryption_tag", "BLOB"),
)


def add_vault_time_zone_columns(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,  # noqa: ARG001
    encryption_service: EncryptionService | None,  # noqa: ARG001
) -> int:
    """Version 23→24: the zone a vault's tag rules count days in, encrypted like the other
    settings (app/services/vault_time_zone.py). The on-open schema helper may have added some or
    all of the columns already; the missing ones are added, then the shape is checked. Nothing is
    saved until a browser first opens the vault."""
    columns = _table_columns(connection, table="app_settings")
    for column, sql_type in VAULT_TIME_ZONE_COLUMNS:
        if column not in columns:
            connection.execute(f"ALTER TABLE app_settings ADD COLUMN {column} {sql_type}")
    missing = {column for column, _sql_type in VAULT_TIME_ZONE_COLUMNS} - _table_columns(
        connection, table="app_settings",
    )
    if missing:
        raise RuntimeError(f"Database migration 23→24 left the vault time zone columns missing: {sorted(missing)}")
    return 0


# One step per database version, in order: the step at position N upgrades version N to N + 1.
_MIGRATION_STEPS: tuple[Callable[..., int], ...] = (
    _migration_0_to_1,
    _migration_1_to_2,
    _migration_2_to_3,
    _migration_3_to_4,
    _migration_4_to_5,
    _migration_5_to_6,
    _migration_6_to_7,
    _migration_7_to_8,
    retire_sounds,
    add_editable_file_schema,
    add_ai_provider_credential_columns,
    add_link_icons_table,
    add_file_texts_table,
    add_text_versions,
    add_provider_rate_limit_columns,
    add_model_timing_columns,
    move_files_to_blobs,
    add_file_first_pages_table,
    add_ai_chat_table,
    add_network_sharing_column,
    add_import_origins_table,
    add_applied_changes_table,
    add_note_revisions,
    add_vault_time_zone_columns,
)
_MIGRATIONS: dict[int, Callable[..., int]] = dict(enumerate(_MIGRATION_STEPS))
assert len(_MIGRATION_STEPS) == CURRENT_DATABASE_VERSION, "every database version below the current one needs a step"


def run_database_migrations(
    *,
    connection: sqlite3.Connection,
    encryption_enabled: bool,
    encryption_service: EncryptionService | None,
) -> MigrationResult:
    initial_version = read_database_version(connection)
    if initial_version > CURRENT_DATABASE_VERSION:
        raise RuntimeError(
            f"Database version {initial_version} is newer than supported version "
            f"{CURRENT_DATABASE_VERSION}"
        )
    version = initial_version
    applied_versions: list[int] = []
    rewritten_payload_count = 0
    while version < CURRENT_DATABASE_VERSION:
        if version not in _MIGRATIONS:
            raise RuntimeError(f"No database migration registered from version {version}")
        rewritten_payload_count += _MIGRATIONS[version](
            connection=connection,
            encryption_enabled=encryption_enabled,
            encryption_service=encryption_service,
        )
        version += 1
        connection.execute(f"PRAGMA user_version = {version}")
        applied_versions.append(version)
    return MigrationResult(
        initial_version=initial_version,
        final_version=version,
        applied_versions=tuple(applied_versions),
        rewritten_payload_count=rewritten_payload_count,
    )


def purge_migration_residue(connection: sqlite3.Connection) -> None:
    """Remove pre-migration values from SQLite pages and the WAL."""
    if connection.in_transaction:
        raise RuntimeError("Database residue purge requires a committed connection")
    connection.execute("PRAGMA secure_delete=ON")
    checkpoint = connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
    if checkpoint is None or int(checkpoint[0]) != 0:
        raise RuntimeError(f"Database WAL checkpoint could not complete: {checkpoint!r}")
    connection.execute("VACUUM")
    checkpoint = connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
    if checkpoint is None or int(checkpoint[0]) != 0:
        raise RuntimeError(f"Database WAL truncation could not complete: {checkpoint!r}")
