"""SQLite schema helpers for MetaList."""

from __future__ import annotations

import os
from sqlite3 import Connection

from app.db.upgrade_snapshot import require_snapshot_before_setting_up_tables
from app.db.version import require_connection_not_newer

NOTES_TABLE = "notes"
APP_SETTINGS_TABLE = "app_settings"
ONTOLOGY_RULES_TABLE = "ontology_rules"
TAB_STATE_TABLE = "tab_state"
# The vault's AI conversation, one row (docs/ui/ai-chat.md, "Saved with the vault").
AI_CHAT_TABLE = "ai_chat"
# Where each import's notes came from, a row per import (docs/ready-to-build/import-export-launch.md §5, "Importing again").
IMPORT_ORIGINS_TABLE = "import_origins"
# The change IDs of the changes applied, kept CHANGE_ID_RETENTION_DAYS, so a change sent again
# after its answer was lost applies once (docs/ready-to-build/commit-and-shutdown-protocol.md §3.3).
APPLIED_CHANGES_TABLE = "applied_changes"
APPLIED_CHANGES_COLUMNS = ("change_id", "applied_at")
LINK_TITLES_TABLE = "link_titles"
LINK_ICONS_TABLE = "link_icons"
REMINDERS_TABLE = "reminders"
SEARCH_HISTORY_TABLE = "search_interaction_history"
NAMESPACE_LAUNCH_PROFILE_TABLE = "namespace_launch_profile"
# Whether the vault's server listens on the network as well as on this computer, chosen per vault
# in Manage Vault Ports (docs/security/README.md, "Sharing on the Network"). Read before unlock.
SHARED_ON_NETWORK_COLUMN = "shared_on_network"
SHARED_ON_NETWORK_COLUMN_SQL = "INTEGER NOT NULL DEFAULT 0 CHECK (shared_on_network IN (0, 1))"
NAMESPACE_CONTENT_MIGRATIONS_TABLE = "namespace_content_migrations"
# Each note's revision: raised by every change to its text or tags, so a save made from an older
# one is refused (docs/ready-to-build/commit-and-shutdown-protocol.md §3.3). A note starts at 1.
NOTE_REVISION_COLUMN = "revision"
FIRST_NOTE_REVISION = 1
NOTE_REVISION_COLUMN_SQL = f"INTEGER NOT NULL DEFAULT {FIRST_NOTE_REVISION}"

_CREATE_NOTES_TABLE = f"""
CREATE TABLE IF NOT EXISTS {NOTES_TABLE} (
    id TEXT PRIMARY KEY,
    content TEXT NOT NULL,
    tags TEXT NOT NULL DEFAULT '',
    proposed_tags TEXT NOT NULL DEFAULT '',
    is_collapsed INTEGER NOT NULL DEFAULT 0,
    encryption_nonce BLOB,
    encryption_tag BLOB,
    tags_encryption_nonce BLOB,
    tags_encryption_tag BLOB,
    proposed_tags_encryption_nonce BLOB,
    proposed_tags_encryption_tag BLOB,
    parent_id TEXT,
    prev_id TEXT,
    next_id TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    revision {NOTE_REVISION_COLUMN_SQL}
);
"""

_CREATE_NOTES_PARENT_INDEX = f"""
CREATE INDEX IF NOT EXISTS idx_{NOTES_TABLE}_parent ON {NOTES_TABLE}(parent_id);
"""

_CREATE_NOTES_PREV_INDEX = f"""
CREATE INDEX IF NOT EXISTS idx_{NOTES_TABLE}_prev ON {NOTES_TABLE}(prev_id);
"""

_CREATE_NOTES_NEXT_INDEX = f"""
CREATE INDEX IF NOT EXISTS idx_{NOTES_TABLE}_next ON {NOTES_TABLE}(next_id);
"""

# The auth_*, kek_*, kdf_* and *dek* columns hold the one way to unlock a namespace.
# A recovery key, passkey or second password moves them to a key_wrappers table first:
# docs/security/FUTURE-SECURITY-WORK.md, "Deferred: Multiple Unlock Methods".
_CREATE_APP_SETTINGS_TABLE = f"""
CREATE TABLE IF NOT EXISTS {APP_SETTINGS_TABLE} (
    id INTEGER PRIMARY KEY,
    auth_verifier TEXT,
    auth_salt BLOB,
    auth_iterations INTEGER,
    kek_salt BLOB,
    kek_iterations INTEGER,
    vault_version INTEGER,
    kdf_algorithm TEXT,
    kdf_memory_cost_kib INTEGER,
    kdf_parallelism INTEGER,
    encryption_enabled INTEGER NOT NULL DEFAULT 0,
    encryption_algorithm TEXT,
    encrypted_dek BLOB,
    dek_nonce BLOB,
    dek_tag BLOB,
    backup_settings_json TEXT,
    backup_settings_encryption_nonce BLOB,
    backup_settings_encryption_tag BLOB,
    client_preferences_json TEXT,
    client_preferences_encryption_nonce BLOB,
    client_preferences_encryption_tag BLOB,
    command_palette_usage_json TEXT,
    command_palette_usage_encryption_nonce BLOB,
    command_palette_usage_encryption_tag BLOB,
    tag_prefix_settings_json TEXT,
    tag_prefix_settings_encryption_nonce BLOB,
    tag_prefix_settings_encryption_tag BLOB,
    openai_api_key_ciphertext TEXT,
    openai_api_key_encryption_nonce BLOB,
    openai_api_key_encryption_tag BLOB,
    anthropic_api_key_ciphertext TEXT,
    anthropic_api_key_encryption_nonce BLOB,
    anthropic_api_key_encryption_tag BLOB,
    gemini_api_key_ciphertext TEXT,
    gemini_api_key_encryption_nonce BLOB,
    gemini_api_key_encryption_tag BLOB,
    provider_rate_limits_json TEXT,
    provider_rate_limits_encryption_nonce BLOB,
    provider_rate_limits_encryption_tag BLOB,
    model_timings_json TEXT,
    model_timings_encryption_nonce BLOB,
    model_timings_encryption_tag BLOB,
    vault_time_zone TEXT,
    vault_time_zone_encryption_nonce BLOB,
    vault_time_zone_encryption_tag BLOB,
    session_timeout_minutes INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""

_CREATE_ONTOLOGY_RULES_TABLE = f"""
CREATE TABLE IF NOT EXISTS {ONTOLOGY_RULES_TABLE} (
    id INTEGER PRIMARY KEY,
    rule_text TEXT NOT NULL,
    rule_encryption_nonce BLOB,
    rule_encryption_tag BLOB,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""

_CREATE_TAB_STATE_TABLE = f"""
CREATE TABLE IF NOT EXISTS {TAB_STATE_TABLE} (
    id INTEGER PRIMARY KEY,
    state_json TEXT NOT NULL,
    state_encryption_nonce BLOB,
    state_encryption_tag BLOB,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""

AI_CHAT_COLUMNS: tuple[str, ...] = (
    "id", "state_json", "state_encryption_nonce", "state_encryption_tag", "created_at", "updated_at",
)

_CREATE_AI_CHAT_TABLE = f"""
CREATE TABLE IF NOT EXISTS {AI_CHAT_TABLE} (
    id INTEGER PRIMARY KEY,
    state_json TEXT NOT NULL,
    state_encryption_nonce BLOB,
    state_encryption_tag BLOB,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""


def create_ai_chat_table(connection: Connection) -> None:
    connection.execute(_CREATE_AI_CHAT_TABLE)


IMPORT_ORIGINS_COLUMNS: tuple[str, ...] = (
    "id", "state_json", "state_encryption_nonce", "state_encryption_tag", "created_at",
)

_CREATE_IMPORT_ORIGINS_TABLE = f"""
CREATE TABLE IF NOT EXISTS {IMPORT_ORIGINS_TABLE} (
    id INTEGER PRIMARY KEY,
    state_json TEXT NOT NULL,
    state_encryption_nonce BLOB,
    state_encryption_tag BLOB,
    created_at TEXT NOT NULL
);
"""


def create_import_origins_table(connection: Connection) -> None:
    connection.execute(_CREATE_IMPORT_ORIGINS_TABLE)


_CREATE_APPLIED_CHANGES_TABLE = f"""
CREATE TABLE IF NOT EXISTS {APPLIED_CHANGES_TABLE} (
    change_id TEXT PRIMARY KEY,
    applied_at TEXT NOT NULL
);
"""


def create_applied_changes_table(connection: Connection) -> None:
    connection.execute(_CREATE_APPLIED_CHANGES_TABLE)


_CREATE_LINK_TITLES_TABLE = f"""
CREATE TABLE IF NOT EXISTS {LINK_TITLES_TABLE} (
    id INTEGER PRIMARY KEY,
    url TEXT NOT NULL,
    url_encryption_nonce BLOB,
    url_encryption_tag BLOB,
    title TEXT,
    title_encryption_nonce BLOB,
    title_encryption_tag BLOB,
    status TEXT NOT NULL,
    last_error_kind TEXT,
    last_checked_at TEXT NOT NULL,
    last_success_at TEXT,
    last_failure_at TEXT,
    next_check_after TEXT,
    failure_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""

# Site icons beside link titles, one row per origin (database version 12). The origin
# and the icon (a 32-pixel PNG, base64) are encrypted like link titles.
LINK_ICONS_COLUMNS: tuple[str, ...] = (
    "id", "origin", "origin_encryption_nonce", "origin_encryption_tag", "icon_png",
    "icon_png_encryption_nonce", "icon_png_encryption_tag", "status", "last_error_kind",
    "failure_count", "last_checked_at", "next_check_after", "created_at", "updated_at",
)

_CREATE_LINK_ICONS_TABLE = f"""
CREATE TABLE IF NOT EXISTS {LINK_ICONS_TABLE} (
    id INTEGER PRIMARY KEY,
    origin TEXT NOT NULL,
    origin_encryption_nonce BLOB,
    origin_encryption_tag BLOB,
    icon_png TEXT,
    icon_png_encryption_nonce BLOB,
    icon_png_encryption_tag BLOB,
    status TEXT NOT NULL,
    last_error_kind TEXT,
    failure_count INTEGER NOT NULL DEFAULT 0,
    last_checked_at TEXT NOT NULL,
    next_check_after TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""


def create_link_icons_table(connection: Connection) -> None:
    connection.execute(_CREATE_LINK_ICONS_TABLE)


_CREATE_REMINDERS_TABLE = f"""
CREATE TABLE IF NOT EXISTS {REMINDERS_TABLE} (
    id TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    payload_encryption_nonce BLOB,
    payload_encryption_tag BLOB,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
"""

_CREATE_SEARCH_HISTORY_TABLE = f"""
CREATE TABLE IF NOT EXISTS {SEARCH_HISTORY_TABLE} (
    storage_id TEXT PRIMARY KEY,
    payload_json TEXT NOT NULL,
    payload_encryption_nonce BLOB,
    payload_encryption_tag BLOB
);
"""

_CREATE_NAMESPACE_LAUNCH_PROFILE_TABLE = f"""
CREATE TABLE IF NOT EXISTS {NAMESPACE_LAUNCH_PROFILE_TABLE} (
    namespace TEXT PRIMARY KEY,
    port INTEGER,
    https_port INTEGER,
    mcp_port INTEGER,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    {SHARED_ON_NETWORK_COLUMN} {SHARED_ON_NETWORK_COLUMN_SQL}
);
"""

_CREATE_NAMESPACE_CONTENT_MIGRATIONS_TABLE = f"""
CREATE TABLE IF NOT EXISTS {NAMESPACE_CONTENT_MIGRATIONS_TABLE} (
    migration_id TEXT PRIMARY KEY,
    status TEXT NOT NULL,
    converted_count INTEGER NOT NULL,
    unresolved_count INTEGER NOT NULL,
    last_attempt_at TEXT NOT NULL,
    completed_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    CHECK (status IN ('pending', 'running', 'complete', 'error')),
    CHECK (converted_count >= 0),
    CHECK (unresolved_count >= 0)
);
"""


def create_namespace_content_migrations_table(connection: Connection) -> None:
    """Create the v2 content-migration ledger inside the active namespace DB."""
    connection.execute(_CREATE_NAMESPACE_CONTENT_MIGRATIONS_TABLE)


def create_namespace_launch_profile_table(connection: Connection) -> None:
    connection.execute(_CREATE_NAMESPACE_LAUNCH_PROFILE_TABLE)


def add_note_revision_column(connection: Connection) -> None:
    """Adds each note's revision when missing: every note there starts at 1."""
    _ensure_columns(connection, NOTES_TABLE, {NOTE_REVISION_COLUMN: NOTE_REVISION_COLUMN_SQL})


def add_shared_on_network_column(connection: Connection) -> None:
    """Adds the vault's network-sharing choice to its launch profile when missing: a vault never
    shared before is not shared."""
    _ensure_columns(
        connection,
        NAMESPACE_LAUNCH_PROFILE_TABLE,
        {SHARED_ON_NETWORK_COLUMN: SHARED_ON_NETWORK_COLUMN_SQL},
    )


def _ensure_columns(connection: Connection, table: str, columns: dict[str, str]) -> None:
    existing = {
        row[1]
        for row in connection.execute(f"PRAGMA table_info({table})").fetchall()
        if row and len(row) > 1
    }

    for name, col_type in columns.items():
        if name in existing:
            continue
        connection.execute(f"ALTER TABLE {table} ADD COLUMN {name} {col_type}")


def initialize_schema(connection: Connection) -> None:
    """Create tables and indexes if they do not already exist; never in a vault saved by a newer
    MetaList, which is refused first, nor on the hosted service in an older vault the deploy took
    no snapshot of (upgrade_snapshot.py)."""

    require_connection_not_newer(connection)
    require_snapshot_before_setting_up_tables(connection, environ=os.environ)
    connection.execute(_CREATE_NOTES_TABLE)
    connection.execute(_CREATE_APP_SETTINGS_TABLE)
    connection.execute(_CREATE_ONTOLOGY_RULES_TABLE)
    connection.execute(_CREATE_TAB_STATE_TABLE)
    create_ai_chat_table(connection)
    create_import_origins_table(connection)
    create_applied_changes_table(connection)
    connection.execute(_CREATE_LINK_TITLES_TABLE)
    create_link_icons_table(connection)
    connection.execute(_CREATE_REMINDERS_TABLE)
    connection.execute(_CREATE_SEARCH_HISTORY_TABLE)
    connection.execute(_CREATE_NAMESPACE_LAUNCH_PROFILE_TABLE)
    add_shared_on_network_column(connection)
    connection.execute(_CREATE_NAMESPACE_CONTENT_MIGRATIONS_TABLE)
    _ensure_columns(
        connection,
        NOTES_TABLE,
        {
            "tags": "TEXT NOT NULL DEFAULT ''",
            "tags_encryption_nonce": "BLOB",
            "tags_encryption_tag": "BLOB",
            "proposed_tags": "TEXT NOT NULL DEFAULT ''",
            "proposed_tags_encryption_nonce": "BLOB",
            "proposed_tags_encryption_tag": "BLOB",
        },
    )
    add_note_revision_column(connection)
    _ensure_columns(
        connection,
        APP_SETTINGS_TABLE,
        {
            "auth_verifier": "TEXT",
            "auth_salt": "BLOB",
            "auth_iterations": "INTEGER",
            "kek_salt": "BLOB",
            "kek_iterations": "INTEGER",
            "vault_version": "INTEGER",
            "kdf_algorithm": "TEXT",
            "kdf_memory_cost_kib": "INTEGER",
            "kdf_parallelism": "INTEGER",
            "backup_settings_json": "TEXT",
            "backup_settings_encryption_nonce": "BLOB",
            "backup_settings_encryption_tag": "BLOB",
            "client_preferences_json": "TEXT",
            "client_preferences_encryption_nonce": "BLOB",
            "client_preferences_encryption_tag": "BLOB",
            "command_palette_usage_json": "TEXT",
            "command_palette_usage_encryption_nonce": "BLOB",
            "command_palette_usage_encryption_tag": "BLOB",
            "tag_prefix_settings_json": "TEXT",
            "tag_prefix_settings_encryption_nonce": "BLOB",
            "tag_prefix_settings_encryption_tag": "BLOB",
            "openai_api_key_ciphertext": "TEXT",
            "openai_api_key_encryption_nonce": "BLOB",
            "openai_api_key_encryption_tag": "BLOB",
            "anthropic_api_key_ciphertext": "TEXT",
            "anthropic_api_key_encryption_nonce": "BLOB",
            "anthropic_api_key_encryption_tag": "BLOB",
            "gemini_api_key_ciphertext": "TEXT",
            "gemini_api_key_encryption_nonce": "BLOB",
            "gemini_api_key_encryption_tag": "BLOB",
            "provider_rate_limits_json": "TEXT",
            "provider_rate_limits_encryption_nonce": "BLOB",
            "provider_rate_limits_encryption_tag": "BLOB",
            "model_timings_json": "TEXT",
            "model_timings_encryption_nonce": "BLOB",
            "model_timings_encryption_tag": "BLOB",
            "vault_time_zone": "TEXT",
            "vault_time_zone_encryption_nonce": "BLOB",
            "vault_time_zone_encryption_tag": "BLOB",
            "session_timeout_minutes": "INTEGER",
        },
    )
    connection.execute(_CREATE_NOTES_PARENT_INDEX)
    connection.execute(_CREATE_NOTES_PREV_INDEX)
    connection.execute(_CREATE_NOTES_NEXT_INDEX)
