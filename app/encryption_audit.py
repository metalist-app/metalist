"""Read-only audit of encrypted payload storage across MetaList namespaces."""

from __future__ import annotations

from app.security.crypto_sizes import AES_256_KEY_BYTES, GCM_NONCE_BYTES, GCM_TAG_BYTES, SALT_BYTES
import argparse
from collections import Counter
import base64
import os
from dataclasses import dataclass
from pathlib import Path
import re
import sqlite3
import sys

from app.data_directory import resolve_data_directory
from app.db.blob_store import blob_store_for_database, resolve_file_catalog_path
from app.db.version import CURRENT_DATABASE_VERSION


# The data encryption key is AES-256; GCM ciphertext is as long as its plaintext.
_ENCRYPTED_DEK_BYTES = AES_256_KEY_BYTES
# The vaults of the data folder MetaList itself uses (METALIST_DATA_DIRECTORY, else ~/MetaList).
_NAMESPACES_FOLDER_NAME = "namespaces"
_CANONICAL_BASE64_PATTERN = re.compile(
    r"^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$"
)


@dataclass(frozen=True, slots=True)
class _PayloadSpec:
    table: str
    value_column: str
    nonce_column: str
    tag_column: str
    storage_kind: str
    is_nullable: bool


@dataclass(frozen=True, slots=True)
class AuditFinding:
    namespace: str
    database_path: Path
    table: str
    field: str
    message: str
    is_migration_deferred: bool
    occurrences: int


@dataclass(frozen=True, slots=True)
class NamespaceAuditResult:
    namespace: str
    database_path: Path
    is_encrypted: bool
    checked_payload_count: int
    findings: tuple[AuditFinding, ...]


@dataclass(frozen=True, slots=True)
class EncryptionAuditReport:
    namespaces_directory: Path
    results: tuple[NamespaceAuditResult, ...]
    scan_findings: tuple[AuditFinding, ...]

    @property
    def findings(self) -> tuple[AuditFinding, ...]:
        namespace_findings = tuple(
            finding
            for result in self.results
            for finding in result.findings
        )
        return self.scan_findings + namespace_findings

    @property
    def namespace_count(self) -> int:
        return len(self.results)

    @property
    def migration_findings(self) -> tuple[AuditFinding, ...]:
        return tuple(finding for finding in self.findings if finding.is_migration_deferred)

    @property
    def fatal_findings(self) -> tuple[AuditFinding, ...]:
        return tuple(finding for finding in self.findings if not finding.is_migration_deferred)

    @property
    def encrypted_namespace_count(self) -> int:
        return sum(result.is_encrypted for result in self.results)

    @property
    def checked_payload_count(self) -> int:
        return sum(result.checked_payload_count for result in self.results)

    @property
    def passed(self) -> bool:
        return self.namespace_count > 0 and len(self.findings) == 0

    @property
    def startup_allowed(self) -> bool:
        return self.namespace_count > 0 and len(self.fatal_findings) == 0

    def namespace_statuses(self) -> list[tuple[str, str]]:
        """(namespace, PASS | MIGRATION REQUIRED | FAIL | SKIPPED (not encrypted)) per namespace."""
        statuses: list[tuple[str, str]] = []
        for result in self.results:
            result_status = "SKIPPED (not encrypted)"
            if result.is_encrypted:
                result_status = "PASS"
                if result.findings:
                    result_status = "MIGRATION REQUIRED"
                    if any(not finding.is_migration_deferred for finding in result.findings):
                        result_status = "FAIL"
            statuses.append((result.namespace, result_status))
        return statuses

    def render_text(self) -> str:
        status = "FAIL"
        if self.passed:
            status = "PASS"
        elif self.startup_allowed:
            status = "MIGRATION REQUIRED"
        lines = [
            f"Encrypted namespace audit: {status}",
            f"Namespace directory: {self.namespaces_directory}",
            (
                f"Namespaces: {self.namespace_count} "
                f"(encrypted={self.encrypted_namespace_count}, "
                f"plaintext={self.namespace_count - self.encrypted_namespace_count})"
            ),
            f"Sensitive payloads checked: {self.checked_payload_count}",
        ]
        for namespace, result_status in self.namespace_statuses():
            lines.append(f"- {namespace}: {result_status}")
        if self.findings:
            lines.append("Findings:")
            for finding in self.findings:
                disposition = "FATAL"
                if finding.is_migration_deferred:
                    disposition = "MIGRATION"
                count_suffix = ""
                if finding.occurrences > 1:
                    count_suffix = f" ({finding.occurrences} occurrences)"
                lines.append(
                    f"- [{disposition}] {finding.namespace} | {finding.database_path.name} | "
                    f"{finding.table}.{finding.field}: {finding.message}{count_suffix}"
                )
        return "\n".join(lines)


class _AuditState:
    def __init__(self, *, namespace: str, database_path: Path) -> None:
        self.namespace = namespace
        self.database_path = database_path
        self.checked_payload_count = 0
        self._finding_counts: Counter[tuple[Path, str, str, str, bool]] = Counter()
        self._used_nonces: dict[bytes, tuple[Path, str, str]] = {}

    def add_finding(
        self,
        *,
        database_path: Path,
        table: str,
        field: str,
        message: str,
    ) -> None:
        key = (database_path, table, field, message, False)
        self._finding_counts[key] += 1

    def add_migration_finding(
        self,
        *,
        database_path: Path,
        table: str,
        field: str,
        message: str,
    ) -> None:
        key = (database_path, table, field, message, True)
        self._finding_counts[key] += 1

    def record_nonce(
        self,
        *,
        nonce: bytes,
        database_path: Path,
        table: str,
        field: str,
    ) -> None:
        if nonce not in self._used_nonces:
            self._used_nonces[nonce] = (database_path, table, field)
            return
        previous_database_path, previous_table, previous_field = self._used_nonces[nonce]
        self.add_finding(
            database_path=database_path,
            table=table,
            field=field,
            message=(
                "AES-GCM nonce is reused by "
                f"{previous_database_path.name}:{previous_table}.{previous_field}"
            ),
        )

    def findings(self) -> tuple[AuditFinding, ...]:
        return tuple(
            AuditFinding(
                namespace=self.namespace,
                database_path=database_path,
                table=table,
                field=field,
                message=message,
                is_migration_deferred=is_migration_deferred,
                occurrences=count,
            )
            for (database_path, table, field, message, is_migration_deferred), count in sorted(
                self._finding_counts.items(),
                key=lambda entry: tuple(str(part) for part in entry[0]),
            )
        )


_LEGACY_SEARCH_HISTORY_COLUMNS = frozenset(
    {
        "query_hash", "query_key", "query_key_encryption_nonce",
        "query_key_encryption_tag", "root_tag", "root_tag_encryption_nonce",
        "root_tag_encryption_tag", "tags_json", "tags_json_encryption_nonce",
        "tags_json_encryption_tag", "score", "created_at", "last_interacted_at",
        "updated_at",
    }
)
_OPAQUE_SEARCH_HISTORY_COLUMNS = frozenset(
    {
        "storage_id", "payload_json", "payload_encryption_nonce",
        "payload_encryption_tag",
    }
)


_OPENAI_CREDENTIAL_COLUMNS = frozenset(
    {
        "openai_api_key_ciphertext",
        "openai_api_key_encryption_nonce",
        "openai_api_key_encryption_tag",
    }
)

# Claude's and Gemini's API keys, from database version 11 (openai's are above).
_AI_PROVIDER_CREDENTIAL_COLUMNS = frozenset(
    {
        "anthropic_api_key_ciphertext",
        "anthropic_api_key_encryption_nonce",
        "anthropic_api_key_encryption_tag",
        "gemini_api_key_ciphertext",
        "gemini_api_key_encryption_nonce",
        "gemini_api_key_encryption_tag",
    }
)

# Migration 14→15 added each model's saved rate limits beside the API keys, encrypted like the
# AI settings (app/services/agent/saved_rate_limits.py).
_PROVIDER_RATE_LIMIT_COLUMNS = frozenset(
    {
        "provider_rate_limits_json",
        "provider_rate_limits_encryption_nonce",
        "provider_rate_limits_encryption_tag",
    }
)
_PROVIDER_RATE_LIMITS_DATABASE_VERSION = 15

# Migration 15→16 added each model's saved timing beside its rate limits, encrypted like them
# (app/services/agent/saved_rate_limits.py).
_MODEL_TIMING_COLUMNS = frozenset(
    {
        "model_timings_json",
        "model_timings_encryption_nonce",
        "model_timings_encryption_tag",
    }
)
_MODEL_TIMINGS_DATABASE_VERSION = 16

# Migration 11→12 added the link_icons table. Before version 12 it may be missing, or
# already present because opening a database creates it ahead of the migration.
_LINK_ICONS_TABLE = "link_icons"
_LINK_ICONS_DATABASE_VERSION = 12
# Migration 18→19 added the ai_chat table (the vault's AI conversation, its one payload
# encrypted). Before version 19 it may be missing, or already present because opening a
# database creates it ahead of the migration.
_AI_CHAT_TABLE = "ai_chat"
_AI_CHAT_DATABASE_VERSION = 19
# Migration 19→20 added shared_on_network to the launch profile: readable structural metadata,
# read before unlock to choose the listening address. Before version 20 it may be missing, or
# already present because opening a database adds it ahead of the migration.
_LAUNCH_PROFILE_TABLE = "namespace_launch_profile"
_SHARED_ON_NETWORK_COLUMNS = frozenset({"shared_on_network"})
_SHARED_ON_NETWORK_DATABASE_VERSION = 20
# Migration 20→21 added the import_origins table (where each import's notes came from, a row
# per import, its one payload encrypted). Before version 21 it may be missing, or already
# present because opening a database creates it ahead of the migration.
_IMPORT_ORIGINS_TABLE = "import_origins"
_IMPORT_ORIGINS_DATABASE_VERSION = 21
# Migration 21→22 added the applied_changes table (the change IDs of the changes applied and when:
# readable structural metadata, no payload). Before version 22 it may be missing, or already
# present because opening a database creates it ahead of the migration.
_APPLIED_CHANGES_TABLE = "applied_changes"
_APPLIED_CHANGES_DATABASE_VERSION = 22
# Migration 22→23 added each note's revision (an integer raised by every change to its text or
# tags: readable structural metadata). Before version 23 it may be missing, or already present
# because opening a database adds it ahead of the migration.
_NOTE_REVISION_COLUMNS = frozenset({"revision"})
_NOTE_REVISION_DATABASE_VERSION = 23
# Migration 23→24 added the zone a vault's tag rules count days in, encrypted like the other
# settings (app/services/vault_time_zone.py). Before version 24 it may be missing, or already
# present because opening a database adds it ahead of the migration.
_VAULT_TIME_ZONE_COLUMNS = frozenset(
    {
        "vault_time_zone",
        "vault_time_zone_encryption_nonce",
        "vault_time_zone_encryption_tag",
    }
)
_VAULT_TIME_ZONE_DATABASE_VERSION = 24

_PROPOSED_TAG_COLUMNS = frozenset(
    {
        "proposed_tags",
        "proposed_tags_encryption_nonce",
        "proposed_tags_encryption_tag",
    }
)


_MAIN_SCHEMA_BEFORE_CONTENT_MIGRATIONS = {
    "notes": frozenset(
        {
            "id", "content", "tags", "is_collapsed", "encryption_nonce",
            "encryption_tag", "tags_encryption_nonce", "tags_encryption_tag",
            *_PROPOSED_TAG_COLUMNS,
            "parent_id", "prev_id", "next_id", "created_at", "updated_at",
            *_NOTE_REVISION_COLUMNS,
        }
    ),
    "app_settings": frozenset(
        {
            "id", "auth_verifier", "auth_salt", "auth_iterations", "kek_salt",
            "kek_iterations", "vault_version", "kdf_algorithm",
            "kdf_memory_cost_kib", "kdf_parallelism", "encryption_enabled",
            "encryption_algorithm", "encrypted_dek", "dek_nonce", "dek_tag",
            "backup_settings_json", "backup_settings_encryption_nonce",
            "backup_settings_encryption_tag", "client_preferences_json",
            "client_preferences_encryption_nonce", "client_preferences_encryption_tag",
            "command_palette_usage_json", "command_palette_usage_encryption_nonce",
            "command_palette_usage_encryption_tag", "tag_prefix_settings_json",
            "tag_prefix_settings_encryption_nonce", "tag_prefix_settings_encryption_tag",
            *_OPENAI_CREDENTIAL_COLUMNS,
            *_AI_PROVIDER_CREDENTIAL_COLUMNS,
            *_PROVIDER_RATE_LIMIT_COLUMNS,
            *_MODEL_TIMING_COLUMNS,
            *_VAULT_TIME_ZONE_COLUMNS,
            "session_timeout_minutes", "created_at", "updated_at",
        }
    ),
    "ontology_rules": frozenset(
        {
            "id", "rule_text", "rule_encryption_nonce", "rule_encryption_tag",
            "created_at", "updated_at",
        }
    ),
    "tab_state": frozenset(
        {
            "id", "state_json", "state_encryption_nonce", "state_encryption_tag",
            "created_at", "updated_at",
        }
    ),
    # The AI conversation, from database version 19.
    _AI_CHAT_TABLE: frozenset(
        {
            "id", "state_json", "state_encryption_nonce", "state_encryption_tag",
            "created_at", "updated_at",
        }
    ),
    # Where each import's notes came from, from database version 21.
    _IMPORT_ORIGINS_TABLE: frozenset(
        {"id", "state_json", "state_encryption_nonce", "state_encryption_tag", "created_at"}
    ),
    # The change IDs of the changes applied, from database version 22: structural metadata.
    _APPLIED_CHANGES_TABLE: frozenset({"change_id", "applied_at"}),
    "link_titles": frozenset(
        {
            "id", "url", "url_encryption_nonce", "url_encryption_tag", "title",
            "title_encryption_nonce", "title_encryption_tag", "status",
            "last_error_kind", "last_checked_at", "last_success_at", "last_failure_at",
            "next_check_after", "failure_count", "created_at", "updated_at",
        }
    ),
    # Site icons beside link titles, from database version 12.
    _LINK_ICONS_TABLE: frozenset(
        {
            "id", "origin", "origin_encryption_nonce", "origin_encryption_tag", "icon_png",
            "icon_png_encryption_nonce", "icon_png_encryption_tag", "status", "last_error_kind",
            "failure_count", "last_checked_at", "next_check_after", "created_at", "updated_at",
        }
    ),
    "reminders": frozenset(
        {
            "id", "payload_json", "payload_encryption_nonce", "payload_encryption_tag",
            "created_at", "updated_at",
        }
    ),
    "search_interaction_history": _LEGACY_SEARCH_HISTORY_COLUMNS,
    _LAUNCH_PROFILE_TABLE: frozenset(
        {"namespace", "port", "https_port", "mcp_port", "created_at", "updated_at", "shared_on_network"}
    ),
}

_MAIN_SCHEMA = {
    **_MAIN_SCHEMA_BEFORE_CONTENT_MIGRATIONS,
    "namespace_content_migrations": frozenset(
        {
            "migration_id", "status", "converted_count", "unresolved_count",
            "last_attempt_at", "completed_at", "created_at", "updated_at",
        }
    ),
}

_OPAQUE_MAIN_SCHEMA_BEFORE_CONTENT_MIGRATIONS = {
    **_MAIN_SCHEMA_BEFORE_CONTENT_MIGRATIONS,
    "search_interaction_history": _OPAQUE_SEARCH_HISTORY_COLUMNS,
}

_OPAQUE_MAIN_SCHEMA = {
    **_MAIN_SCHEMA,
    "search_interaction_history": _OPAQUE_SEARCH_HISTORY_COLUMNS,
}

_ATTACHMENT_COLUMNS = frozenset(
    {
        "id", "title", "title_encryption_nonce", "title_encryption_tag",
        "metadata_json", "metadata_encryption_nonce", "metadata_encryption_tag",
        "blob_data", "blob_encryption_nonce", "blob_encryption_tag", "created_at",
        "updated_at",
    }
)

# Migration 9→10 added a plaintext revision counter to files and a table of encrypted
# rendered diagram previews. Before version 10 either may be missing, or already present
# because opening a files database adds them ahead of the authenticated migration.
_FILE_REVISION_COLUMN = "content_revision"
_FILE_PREVIEWS_TABLE = "file_previews"
_EDITABLE_FILES_DATABASE_VERSION = 10
# Migration 12→13 added the encrypted file_texts table (a file's text and bloom filter, for
# search). Before version 13 it may be missing, or already present because opening a files
# database adds it ahead of the authenticated migration.
_FILE_TEXTS_TABLE = "file_texts"
_FILE_TEXTS_DATABASE_VERSION = 13
# Migration 13→14 added file_texts' plaintext reader and filter versions. Before version 14
# they may be missing, or already present because opening a files database adds them ahead of
# the authenticated migration.
_FILE_TEXT_VERSION_COLUMNS = frozenset({"reader_version", "filter_version"})
_TEXT_VERSIONS_DATABASE_VERSION = 14
# Migration 1→2 added the namespace_content_migrations table.
_CONTENT_MIGRATIONS_DATABASE_VERSION = 2
# Migration 2→3 replaced legacy deterministic search history with opaque columns.
_OPAQUE_SEARCH_HISTORY_DATABASE_VERSION = 3
# Migration 4→5 added the OpenAI credential columns.
_OPENAI_CREDENTIALS_DATABASE_VERSION = 5
# Migration 5→6 added the proposed-tag columns.
_PROPOSED_TAGS_DATABASE_VERSION = 6
_AI_PROVIDER_CREDENTIALS_DATABASE_VERSION = 11
# Migration 6→7 created embedded_documents; migration 7→8 dropped it.
_EMBEDDED_DOCUMENTS_DATABASE_VERSION = 7
_EMBEDDED_DOCUMENTS_RETIRED_DATABASE_VERSION = 8
# Migration 8→9 retired the files-database sounds table.
_SOUNDS_RETIRED_DATABASE_VERSION = 9
_EXPECTED_VAULT_VERSION = 3

_FILE_SCHEMA = {
    "files": _ATTACHMENT_COLUMNS | {_FILE_REVISION_COLUMN},
    _FILE_PREVIEWS_TABLE: frozenset(
        {
            "file_id", "variant", "mime_type", "preview_data", "preview_encryption_nonce",
            "preview_encryption_tag", "content_revision", "updated_at",
        }
    ),
    _FILE_TEXTS_TABLE: frozenset(
        {
            "file_id", "text_data", "text_encryption_nonce", "text_encryption_tag", "filter_data",
            "filter_encryption_nonce", "filter_encryption_tag", "is_cut", "content_revision", "updated_at",
        }
    ) | _FILE_TEXT_VERSION_COLUMNS,
    "sounds": _ATTACHMENT_COLUMNS,
}

_MAIN_PAYLOADS_WITHOUT_SEARCH_HISTORY = (
    _PayloadSpec("notes", "content", "encryption_nonce", "encryption_tag", "text", is_nullable=False),
    _PayloadSpec("notes", "tags", "tags_encryption_nonce", "tags_encryption_tag", "text", is_nullable=False),
    _PayloadSpec(
        "notes",
        "proposed_tags",
        "proposed_tags_encryption_nonce",
        "proposed_tags_encryption_tag",
        "text",
        is_nullable=False,
    ),
    _PayloadSpec(
        "app_settings", "backup_settings_json", "backup_settings_encryption_nonce",
        "backup_settings_encryption_tag", "text", is_nullable=True,
    ),
    _PayloadSpec(
        "app_settings", "provider_rate_limits_json", "provider_rate_limits_encryption_nonce",
        "provider_rate_limits_encryption_tag", "text", is_nullable=True,
    ),
    _PayloadSpec(
        "app_settings", "model_timings_json", "model_timings_encryption_nonce",
        "model_timings_encryption_tag", "text", is_nullable=True,
    ),
    _PayloadSpec(
        "app_settings", "vault_time_zone", "vault_time_zone_encryption_nonce",
        "vault_time_zone_encryption_tag", "text", is_nullable=True,
    ),
    _PayloadSpec(
        "app_settings", "client_preferences_json", "client_preferences_encryption_nonce",
        "client_preferences_encryption_tag", "text", is_nullable=True,
    ),
    _PayloadSpec(
        "app_settings", "command_palette_usage_json",
        "command_palette_usage_encryption_nonce", "command_palette_usage_encryption_tag",
        "text", is_nullable=True,
    ),
    _PayloadSpec(
        "app_settings", "tag_prefix_settings_json", "tag_prefix_settings_encryption_nonce",
        "tag_prefix_settings_encryption_tag", "text", is_nullable=True,
    ),
    _PayloadSpec(
        "app_settings", "openai_api_key_ciphertext",
        "openai_api_key_encryption_nonce", "openai_api_key_encryption_tag",
        "text", is_nullable=True,
    ),
    _PayloadSpec(
        "app_settings", "anthropic_api_key_ciphertext",
        "anthropic_api_key_encryption_nonce", "anthropic_api_key_encryption_tag",
        "text", is_nullable=True,
    ),
    _PayloadSpec(
        "app_settings", "gemini_api_key_ciphertext",
        "gemini_api_key_encryption_nonce", "gemini_api_key_encryption_tag",
        "text", is_nullable=True,
    ),
    _PayloadSpec(
        "ontology_rules", "rule_text", "rule_encryption_nonce", "rule_encryption_tag", "text",
        is_nullable=False,
    ),
    _PayloadSpec("embedded_documents", "payload", "nonce", "tag", "text", is_nullable=False),
    _PayloadSpec("tab_state", "state_json", "state_encryption_nonce", "state_encryption_tag", "text", is_nullable=False),
    _PayloadSpec(_AI_CHAT_TABLE, "state_json", "state_encryption_nonce", "state_encryption_tag", "text", is_nullable=False),
    _PayloadSpec(
        _IMPORT_ORIGINS_TABLE, "state_json", "state_encryption_nonce", "state_encryption_tag", "text", is_nullable=False,
    ),
    _PayloadSpec("link_titles", "url", "url_encryption_nonce", "url_encryption_tag", "text", is_nullable=False),
    _PayloadSpec(
        "link_titles", "title", "title_encryption_nonce", "title_encryption_tag", "text",
        is_nullable=True,
    ),
    _PayloadSpec(
        "reminders", "payload_json", "payload_encryption_nonce", "payload_encryption_tag", "text",
        is_nullable=False,
    ),
    _PayloadSpec(
        _LINK_ICONS_TABLE, "origin", "origin_encryption_nonce", "origin_encryption_tag", "text",
        is_nullable=False,
    ),
    _PayloadSpec(
        _LINK_ICONS_TABLE, "icon_png", "icon_png_encryption_nonce", "icon_png_encryption_tag", "text",
        is_nullable=True,
    ),
)

_LEGACY_SEARCH_HISTORY_PAYLOADS = (
    _PayloadSpec(
        "search_interaction_history", "query_key", "query_key_encryption_nonce",
        "query_key_encryption_tag", "text",
        is_nullable=False,
    ),
    _PayloadSpec(
        "search_interaction_history", "root_tag", "root_tag_encryption_nonce",
        "root_tag_encryption_tag", "text",
        is_nullable=False,
    ),
    _PayloadSpec(
        "search_interaction_history", "tags_json", "tags_json_encryption_nonce",
        "tags_json_encryption_tag", "text",
        is_nullable=False,
    ),
)

_OPAQUE_SEARCH_HISTORY_PAYLOADS = (
    _PayloadSpec(
        "search_interaction_history", "payload_json", "payload_encryption_nonce",
        "payload_encryption_tag", "text",
        is_nullable=False,
    ),
)

_FILES_IN_BLOBS_DATABASE_VERSION = 17
_BLOB_SEAL_COLUMNS = frozenset({"blob_id", "blob_seal", "blob_seal_encryption_nonce", "blob_seal_encryption_tag"})
# From version 17 a vault's files are blobs named by this catalog (app/db/file_schema.py). The plaintext
# columns are its structure: IDs, variant, MIME type of a preview, flags, revisions and times.
_CATALOG_SCHEMA = {
    "files": _BLOB_SEAL_COLUMNS | frozenset(
        {
            "id", "title", "title_encryption_nonce", "title_encryption_tag", "metadata_json", "metadata_encryption_nonce",
            "metadata_encryption_tag", "created_at", "updated_at", _FILE_REVISION_COLUMN,
        }
    ),
    _FILE_PREVIEWS_TABLE: _BLOB_SEAL_COLUMNS | frozenset({"file_id", "variant", "mime_type", "content_revision", "updated_at"}),
    _FILE_TEXTS_TABLE: _BLOB_SEAL_COLUMNS | frozenset(
        {
            "file_id", "filter_data", "filter_encryption_nonce", "filter_encryption_tag", "is_cut", "content_revision",
            "updated_at",
        }
    ) | _FILE_TEXT_VERSION_COLUMNS,
}
# Migration 17→18 added file_first_pages (a PDF's first page as a picture, for galleries). Before
# version 18 it may be missing, or already present because opening a catalog adds it ahead of the
# authenticated migration. Its plaintext columns are structure: the file's ID, the picture's MIME
# type ("" when the PDF can't be drawn), revisions and time.
_FILE_FIRST_PAGES_TABLE = "file_first_pages"
_FIRST_PAGES_DATABASE_VERSION = 18
_CATALOG_SCHEMA[_FILE_FIRST_PAGES_TABLE] = _BLOB_SEAL_COLUMNS | frozenset(
    {"file_id", "mime_type", "content_revision", "drawer_version", "updated_at"}
)
_CATALOG_PAYLOADS = (
    _PayloadSpec("files", "title", "title_encryption_nonce", "title_encryption_tag", "text", is_nullable=False),
    _PayloadSpec("files", "metadata_json", "metadata_encryption_nonce", "metadata_encryption_tag", "text", is_nullable=False),
    *(
        _PayloadSpec(table, "blob_seal", "blob_seal_encryption_nonce", "blob_seal_encryption_tag", "bytes", is_nullable=False)
        for table in ("files", _FILE_PREVIEWS_TABLE, _FILE_TEXTS_TABLE, _FILE_FIRST_PAGES_TABLE)
    ),
    _PayloadSpec(_FILE_TEXTS_TABLE, "filter_data", "filter_encryption_nonce", "filter_encryption_tag", "bytes", is_nullable=False),
)
_ENCRYPTED_BLOB_HEADER = b"ML\x01\x01"

_FILE_PAYLOADS = tuple(
    _PayloadSpec(table, value, f"{prefix}_encryption_nonce", f"{prefix}_encryption_tag", kind, is_nullable=False)
    for table in ("files", "sounds")
    for value, prefix, kind in (
        ("title", "title", "text"),
        ("metadata_json", "metadata", "text"),
        ("blob_data", "blob", "bytes"),
    )
) + (
    _PayloadSpec(
        _FILE_PREVIEWS_TABLE, "preview_data", "preview_encryption_nonce", "preview_encryption_tag", "bytes",
        is_nullable=False,
    ),
    _PayloadSpec(_FILE_TEXTS_TABLE, "text_data", "text_encryption_nonce", "text_encryption_tag", "bytes", is_nullable=False),
    _PayloadSpec(_FILE_TEXTS_TABLE, "filter_data", "filter_encryption_nonce", "filter_encryption_tag", "bytes", is_nullable=False),
)

# Plaintext fields a not-yet-migrated database may still hold, one entry per
# database version in order (the entry at position N is version N).
_MIGRATION_DEFERRED_PLAINTEXT_FIELDS_BY_DATABASE_VERSION = dict(enumerate((
    # version 0
    frozenset(
        {
            ("app_settings", "client_preferences_json"),
            ("app_settings", "command_palette_usage_json"),
            ("app_settings", "tag_prefix_settings_json"),
            ("notes", "proposed_tags"),
        }
    ),
    # version 1
    frozenset({("notes", "proposed_tags")}),
    # version 2
    frozenset({("notes", "proposed_tags")}),
    # version 3
    frozenset({("notes", "proposed_tags")}),
    # version 4
    frozenset({("notes", "proposed_tags")}),
    # version 5
    frozenset({("notes", "proposed_tags")}),
    # version 6
    frozenset(),
    # version 7
    frozenset(),
    # version 8
    frozenset(),
    # version 9
    frozenset(),
    # version 10
    frozenset(),
    # version 11
    frozenset(),
    # version 12
    frozenset(),
    # version 13
    frozenset(),
    # version 14
    frozenset(),
    # version 15
    frozenset(),
    # version 16
    frozenset(),
    # version 17
    frozenset(),
    # version 18
    frozenset(),
    # version 19
    frozenset(),
    # version 20
    frozenset(),
    # version 21
    frozenset(),
    # version 22
    frozenset(),
    # version 23
    frozenset(),
)))


def _migration_deferred_plaintext_fields(
    *,
    database_version: int,
) -> frozenset[tuple[str, str]]:
    if not isinstance(database_version, int) or database_version < 0:
        raise ValueError("database_version must be a non-negative integer")
    if database_version in _MIGRATION_DEFERRED_PLAINTEXT_FIELDS_BY_DATABASE_VERSION:
        return _MIGRATION_DEFERRED_PLAINTEXT_FIELDS_BY_DATABASE_VERSION[database_version]
    if database_version == CURRENT_DATABASE_VERSION:
        return frozenset()
    raise RuntimeError(
        f"No encryption-audit migration classification for database version {database_version}"
    )


def _main_schema_for_database_version(
    *,
    expected_schema: dict[str, frozenset[str]],
    database_version: int,
    actual_app_settings_columns: frozenset[str],
    actual_notes_columns: frozenset[str],
    actual_launch_profile_columns: frozenset[str],
    actual_tables: set[str],
) -> dict[str, frozenset[str]]:
    if database_version < 0 or database_version > CURRENT_DATABASE_VERSION:
        raise ValueError("database_version is outside the supported audit range")
    resolved_schema = expected_schema
    # Read-only audits must still validate retired payloads before the live 7→8 migration.
    if database_version < _EMBEDDED_DOCUMENTS_RETIRED_DATABASE_VERSION and (
        database_version == _EMBEDDED_DOCUMENTS_DATABASE_VERSION or "embedded_documents" in actual_tables
    ):
        resolved_schema = {
            **resolved_schema,
            "embedded_documents": frozenset({"id", "payload", "nonce", "tag"}),
        }
    if database_version < _PROPOSED_TAGS_DATABASE_VERSION and _PROPOSED_TAG_COLUMNS.isdisjoint(actual_notes_columns):
        note_columns = resolved_schema["notes"]
        if not _PROPOSED_TAG_COLUMNS.issubset(note_columns):
            raise RuntimeError("Current audit schema is missing proposed-tag columns")
        resolved_schema = {
            **resolved_schema,
            "notes": note_columns - _PROPOSED_TAG_COLUMNS,
        }
    # Before version 11 the Claude and Gemini key slots may be absent, or already added
    # by the on-open schema helper.
    if database_version < _AI_PROVIDER_CREDENTIALS_DATABASE_VERSION and _AI_PROVIDER_CREDENTIAL_COLUMNS.isdisjoint(
        actual_app_settings_columns
    ):
        if not _AI_PROVIDER_CREDENTIAL_COLUMNS.issubset(resolved_schema["app_settings"]):
            raise RuntimeError("Current audit schema is missing AI provider credential columns")
        resolved_schema = {
            **resolved_schema,
            "app_settings": resolved_schema["app_settings"] - _AI_PROVIDER_CREDENTIAL_COLUMNS,
        }
    # Before version 15 the saved rate limits may be absent, or already added by the on-open
    # schema helper.
    if database_version < _PROVIDER_RATE_LIMITS_DATABASE_VERSION and _PROVIDER_RATE_LIMIT_COLUMNS.isdisjoint(
        actual_app_settings_columns
    ):
        if not _PROVIDER_RATE_LIMIT_COLUMNS.issubset(resolved_schema["app_settings"]):
            raise RuntimeError("Current audit schema is missing the saved rate limit columns")
        resolved_schema = {
            **resolved_schema,
            "app_settings": resolved_schema["app_settings"] - _PROVIDER_RATE_LIMIT_COLUMNS,
        }
    # Before version 16 the saved timings may be absent, or already added by the on-open schema helper.
    if database_version < _MODEL_TIMINGS_DATABASE_VERSION and _MODEL_TIMING_COLUMNS.isdisjoint(
        actual_app_settings_columns
    ):
        if not _MODEL_TIMING_COLUMNS.issubset(resolved_schema["app_settings"]):
            raise RuntimeError("Current audit schema is missing the saved model timing columns")
        resolved_schema = {
            **resolved_schema,
            "app_settings": resolved_schema["app_settings"] - _MODEL_TIMING_COLUMNS,
        }
    if database_version < _LINK_ICONS_DATABASE_VERSION and _LINK_ICONS_TABLE not in actual_tables:
        resolved_schema = {table: columns for table, columns in resolved_schema.items() if table != _LINK_ICONS_TABLE}
    if database_version < _AI_CHAT_DATABASE_VERSION and _AI_CHAT_TABLE not in actual_tables:
        resolved_schema = {table: columns for table, columns in resolved_schema.items() if table != _AI_CHAT_TABLE}
    if database_version < _IMPORT_ORIGINS_DATABASE_VERSION and _IMPORT_ORIGINS_TABLE not in actual_tables:
        resolved_schema = {table: columns for table, columns in resolved_schema.items() if table != _IMPORT_ORIGINS_TABLE}
    if database_version < _APPLIED_CHANGES_DATABASE_VERSION and _APPLIED_CHANGES_TABLE not in actual_tables:
        resolved_schema = {table: columns for table, columns in resolved_schema.items() if table != _APPLIED_CHANGES_TABLE}
    # Before version 24 the vault's time zone may be absent, or already added by the on-open schema helper.
    if database_version < _VAULT_TIME_ZONE_DATABASE_VERSION and _VAULT_TIME_ZONE_COLUMNS.isdisjoint(
        actual_app_settings_columns
    ):
        if not _VAULT_TIME_ZONE_COLUMNS.issubset(resolved_schema["app_settings"]):
            raise RuntimeError("Current audit schema is missing the vault time zone columns")
        resolved_schema = {
            **resolved_schema,
            "app_settings": resolved_schema["app_settings"] - _VAULT_TIME_ZONE_COLUMNS,
        }
    # Before version 23 each note's revision may be absent, or already added by the on-open schema helper.
    if database_version < _NOTE_REVISION_DATABASE_VERSION and _NOTE_REVISION_COLUMNS.isdisjoint(actual_notes_columns):
        resolved_schema = {**resolved_schema, "notes": resolved_schema["notes"] - _NOTE_REVISION_COLUMNS}
    # Before version 20 the network-sharing choice may be absent, or already added by the on-open
    # schema helper.
    if database_version < _SHARED_ON_NETWORK_DATABASE_VERSION and _SHARED_ON_NETWORK_COLUMNS.isdisjoint(
        actual_launch_profile_columns
    ):
        if not _SHARED_ON_NETWORK_COLUMNS.issubset(resolved_schema[_LAUNCH_PROFILE_TABLE]):
            raise RuntimeError("Current audit schema is missing the network-sharing column")
        resolved_schema = {
            **resolved_schema,
            _LAUNCH_PROFILE_TABLE: resolved_schema[_LAUNCH_PROFILE_TABLE] - _SHARED_ON_NETWORK_COLUMNS,
        }
    if database_version >= _OPENAI_CREDENTIALS_DATABASE_VERSION or not _OPENAI_CREDENTIAL_COLUMNS.isdisjoint(
        actual_app_settings_columns
    ):
        return resolved_schema
    app_settings_columns = resolved_schema["app_settings"]
    if not _OPENAI_CREDENTIAL_COLUMNS.issubset(app_settings_columns):
        raise RuntimeError("Current audit schema is missing OpenAI credential columns")
    return {
        **resolved_schema,
        "app_settings": app_settings_columns - _OPENAI_CREDENTIAL_COLUMNS,
    }


def _connect_read_only(database_path: Path) -> sqlite3.Connection:
    uri = f"{database_path.resolve().as_uri()}?mode=ro"
    connection = sqlite3.connect(uri, uri=True)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA query_only = ON")
    return connection


def _table_names(connection: sqlite3.Connection) -> set[str]:
    rows = connection.execute(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
    ).fetchall()
    return {str(row[0]) for row in rows}


def _column_names(connection: sqlite3.Connection, *, table: str) -> set[str]:
    return {str(row[1]) for row in connection.execute(f"PRAGMA table_info({table})").fetchall()}


def _audit_schema(
    *,
    connection: sqlite3.Connection,
    database_path: Path,
    expected_schema: dict[str, frozenset[str]],
    state: _AuditState,
) -> set[str]:
    actual_tables = _table_names(connection)
    for table in sorted(actual_tables - expected_schema.keys()):
        state.add_finding(
            database_path=database_path,
            table=table,
            field="*",
            message="unknown table; no encryption policy exists for its columns",
        )
    for table in sorted(expected_schema.keys() - actual_tables):
        state.add_finding(
            database_path=database_path,
            table=table,
            field="*",
            message="expected table is missing",
        )
    for table in sorted(actual_tables & expected_schema.keys()):
        actual_columns = _column_names(connection, table=table)
        for column in sorted(actual_columns - expected_schema[table]):
            state.add_finding(
                database_path=database_path,
                table=table,
                field=column,
                message="unknown column; no encryption policy exists for it",
            )
        for column in sorted(expected_schema[table] - actual_columns):
            state.add_finding(
                database_path=database_path,
                table=table,
                field=column,
                message="expected column is missing",
            )
    return actual_tables


def _audit_integrity(
    *,
    connection: sqlite3.Connection,
    database_path: Path,
    state: _AuditState,
) -> None:
    rows = connection.execute("PRAGMA quick_check").fetchall()
    messages = [str(row[0]) for row in rows]
    if messages != ["ok"]:
        state.add_finding(
            database_path=database_path,
            table="<database>",
            field="integrity",
            message="SQLite quick_check failed",
        )


def _is_valid_base64_ciphertext(value: object) -> bool:
    if not isinstance(value, str):
        return False
    if _CANONICAL_BASE64_PATTERN.fullmatch(value) is None:
        return False
    decoded = base64.b64decode(value)
    return base64.b64encode(decoded).decode("ascii") == value


def _audit_payload_row(
    *,
    row: sqlite3.Row,
    spec: _PayloadSpec,
    database_path: Path,
    state: _AuditState,
    migration_deferred_plaintext_fields: frozenset[tuple[str, str]],
) -> None:
    value = row[spec.value_column]
    nonce = row[spec.nonce_column]
    tag = row[spec.tag_column]
    if value in (None, "") and spec.is_nullable and nonce is None and tag is None:
        return
    state.checked_payload_count += 1
    if nonce is None and tag is None:
        field_key = (spec.table, spec.value_column)
        if field_key in migration_deferred_plaintext_fields:
            state.add_migration_finding(
                database_path=database_path,
                table=spec.table,
                field=spec.value_column,
                message="plaintext payload requires authenticated database migration",
            )
            return
        state.add_finding(
            database_path=database_path,
            table=spec.table,
            field=spec.value_column,
            message="sensitive value has no encryption metadata",
        )
        return
    if nonce is None or tag is None:
        state.add_finding(
            database_path=database_path,
            table=spec.table,
            field=spec.value_column,
            message="sensitive value has incomplete encryption metadata",
        )
        return
    if not isinstance(nonce, bytes) or len(nonce) != GCM_NONCE_BYTES:
        state.add_finding(
            database_path=database_path,
            table=spec.table,
            field=spec.nonce_column,
            message=f"AES-GCM nonce must be a {GCM_NONCE_BYTES}-byte BLOB",
        )
    else:
        state.record_nonce(
            nonce=nonce,
            database_path=database_path,
            table=spec.table,
            field=spec.value_column,
        )
    if not isinstance(tag, bytes) or len(tag) != GCM_TAG_BYTES:
        state.add_finding(
            database_path=database_path,
            table=spec.table,
            field=spec.tag_column,
            message=f"AES-GCM tag must be a {GCM_TAG_BYTES}-byte BLOB",
        )
    if spec.storage_kind == "text" and not _is_valid_base64_ciphertext(value):
        state.add_finding(
            database_path=database_path,
            table=spec.table,
            field=spec.value_column,
            message="encrypted text must be canonical Base64 ciphertext",
        )
    if spec.storage_kind == "bytes" and not isinstance(value, bytes):
        state.add_finding(
            database_path=database_path,
            table=spec.table,
            field=spec.value_column,
            message="encrypted binary payload must be stored as a BLOB",
        )


def _audit_payloads(
    *,
    connection: sqlite3.Connection,
    database_path: Path,
    specs: tuple[_PayloadSpec, ...],
    actual_tables: set[str],
    state: _AuditState,
    migration_deferred_plaintext_fields: frozenset[tuple[str, str]],
) -> None:
    for spec in specs:
        if spec.table not in actual_tables:
            continue
        actual_columns = _column_names(connection, table=spec.table)
        needed_columns = {spec.value_column, spec.nonce_column, spec.tag_column}
        if not needed_columns.issubset(actual_columns):
            continue
        value_expression = spec.value_column
        if spec.storage_kind == "bytes":
            # Binary checks need only the storage type: stand an empty BLOB in
            # for each BLOB so file contents are never read into memory.
            value_expression = (
                f"CASE WHEN typeof({spec.value_column}) = 'blob' THEN zeroblob(0) "
                f"ELSE {spec.value_column} END AS {spec.value_column}"
            )
        # Stream rows: payload tables can be far larger than memory should hold.
        rows = connection.execute(
            f"SELECT {value_expression}, {spec.nonce_column}, {spec.tag_column} FROM {spec.table}"
        )
        for row in rows:
            _audit_payload_row(
                row=row,
                spec=spec,
                database_path=database_path,
                state=state,
                migration_deferred_plaintext_fields=migration_deferred_plaintext_fields,
            )


def _audit_vault_settings(
    *,
    connection: sqlite3.Connection,
    database_path: Path,
    state: _AuditState,
) -> None:
    required_columns = {
        "id", "auth_verifier", "auth_salt", "auth_iterations", "kek_salt",
        "kek_iterations", "vault_version", "kdf_algorithm", "kdf_memory_cost_kib",
        "kdf_parallelism", "encryption_algorithm", "encrypted_dek", "dek_nonce",
        "dek_tag",
    }
    if not required_columns.issubset(_column_names(connection, table="app_settings")):
        return
    rows = connection.execute("SELECT * FROM app_settings ORDER BY id").fetchall()
    if len(rows) != 1 or rows[0]["id"] != 1:
        state.add_finding(
            database_path=database_path,
            table="app_settings",
            field="id",
            message="encrypted namespace must have exactly one settings row with id=1",
        )
        return
    row = rows[0]
    required_values = {
        "auth_verifier": str,
        "auth_salt": bytes,
        "auth_iterations": int,
        "kek_salt": bytes,
        "kek_iterations": int,
        "vault_version": int,
        "kdf_algorithm": str,
        "kdf_memory_cost_kib": int,
        "kdf_parallelism": int,
        "encryption_algorithm": str,
        "encrypted_dek": bytes,
        "dek_nonce": bytes,
        "dek_tag": bytes,
    }
    for field, expected_type in required_values.items():
        if not isinstance(row[field], expected_type):
            state.add_finding(
                database_path=database_path,
                table="app_settings",
                field=field,
                message=f"encrypted vault metadata must be stored as {expected_type.__name__}",
            )
    _audit_vault_metadata_values(row=row, database_path=database_path, state=state)


def _audit_vault_metadata_values(
    *,
    row: sqlite3.Row,
    database_path: Path,
    state: _AuditState,
) -> None:
    exact_values = {
        "vault_version": _EXPECTED_VAULT_VERSION,
        "kdf_algorithm": "ARGON2ID",
        "encryption_algorithm": "AES-256-GCM",
    }
    for field, expected in exact_values.items():
        if row[field] != expected:
            state.add_finding(
                database_path=database_path,
                table="app_settings",
                field=field,
                message=f"expected current encrypted-vault value {expected!r}",
            )
    byte_lengths = {
        "auth_salt": SALT_BYTES,
        "kek_salt": SALT_BYTES,
        "encrypted_dek": _ENCRYPTED_DEK_BYTES,
        "dek_nonce": GCM_NONCE_BYTES,
        "dek_tag": GCM_TAG_BYTES,
    }
    for field, expected_length in byte_lengths.items():
        value = row[field]
        if isinstance(value, bytes) and len(value) != expected_length:
            state.add_finding(
                database_path=database_path,
                table="app_settings",
                field=field,
                message=f"must be a {expected_length}-byte BLOB",
            )
    for field in (
        "auth_iterations", "kek_iterations", "kdf_memory_cost_kib", "kdf_parallelism"
    ):
        value = row[field]
        if isinstance(value, int) and value <= 0:
            state.add_finding(
                database_path=database_path,
                table="app_settings",
                field=field,
                message="must be a positive integer",
            )


def _encryption_enabled(connection: sqlite3.Connection) -> bool:
    tables = _table_names(connection)
    if "app_settings" not in tables:
        raise sqlite3.DatabaseError("app_settings table is missing")
    columns = _column_names(connection, table="app_settings")
    if "encryption_enabled" not in columns:
        raise sqlite3.DatabaseError("app_settings.encryption_enabled is missing")
    rows = connection.execute(
        "SELECT encryption_enabled FROM app_settings WHERE id = 1"
    ).fetchall()
    if len(rows) != 1:
        raise sqlite3.DatabaseError("app_settings row id=1 is missing")
    value = rows[0][0]
    if value not in (0, 1):
        raise sqlite3.DatabaseError("app_settings.encryption_enabled must be 0 or 1")
    return bool(value)


def _database_version(connection: sqlite3.Connection) -> int:
    row = connection.execute("PRAGMA user_version").fetchone()
    if row is None:
        raise sqlite3.DatabaseError("Database user_version PRAGMA returned no row")
    version = row[0]
    if not isinstance(version, int) or version < 0:
        raise sqlite3.DatabaseError("Database user_version must be a non-negative integer")
    return version


def _audit_database(
    *,
    database_path: Path,
    expected_schema: dict[str, frozenset[str]],
    payload_specs: tuple[_PayloadSpec, ...],
    state: _AuditState,
    is_main_database: bool,
    migration_deferred_plaintext_fields: frozenset[tuple[str, str]],
) -> None:
    connection = _connect_read_only(database_path)
    try:
        _audit_integrity(connection=connection, database_path=database_path, state=state)
        if not is_main_database and "sounds" in expected_schema:
            legacy_sound_table = connection.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='sounds'").fetchone()
            if legacy_sound_table is None:
                expected_schema = {name: columns for name, columns in expected_schema.items() if name != "sounds"}
        tables = _audit_schema(
            connection=connection,
            database_path=database_path,
            expected_schema=expected_schema,
            state=state,
        )
        _audit_payloads(
            connection=connection,
            database_path=database_path,
            specs=payload_specs,
            actual_tables=tables,
            state=state,
            migration_deferred_plaintext_fields=migration_deferred_plaintext_fields,
        )
        if is_main_database:
            if "app_settings" in tables:
                _audit_vault_settings(
                    connection=connection,
                    database_path=database_path,
                    state=state,
                )
    finally:
        connection.close()


def _file_schema_for_database_version(
    *,
    file_database_path: Path,
    database_version: int,
) -> dict[str, frozenset[str]]:
    resolved_schema = {
        name: columns
        for name, columns in _FILE_SCHEMA.items()
        if name != "sounds" or database_version < _SOUNDS_RETIRED_DATABASE_VERSION
    }
    if database_version >= _TEXT_VERSIONS_DATABASE_VERSION:
        return resolved_schema
    connection = _connect_read_only(file_database_path)
    try:
        # Before version 14 the 13→14 additions may be missing or already added on open.
        actual_tables = _table_names(connection)
        if _FILE_TEXTS_TABLE in actual_tables and not _FILE_TEXT_VERSION_COLUMNS & _column_names(connection, table=_FILE_TEXTS_TABLE):
            resolved_schema[_FILE_TEXTS_TABLE] = resolved_schema[_FILE_TEXTS_TABLE] - _FILE_TEXT_VERSION_COLUMNS
        if database_version >= _FILE_TEXTS_DATABASE_VERSION:
            return resolved_schema
        # Before version 13 the file_texts table may be missing or already added on open.
        if _FILE_TEXTS_TABLE not in actual_tables:
            del resolved_schema[_FILE_TEXTS_TABLE]
        if database_version >= _EDITABLE_FILES_DATABASE_VERSION:
            return resolved_schema
        return _file_schema_before_editable_files(connection=connection, expected_schema=resolved_schema)
    finally:
        connection.close()


def _file_schema_before_editable_files(
    *,
    connection: sqlite3.Connection,
    expected_schema: dict[str, frozenset[str]],
) -> dict[str, frozenset[str]]:
    """Accept a version 9 or older files database with or without the 9→10 additions."""
    resolved_schema = dict(expected_schema)
    actual_tables = _table_names(connection)
    if _FILE_PREVIEWS_TABLE not in actual_tables:
        del resolved_schema[_FILE_PREVIEWS_TABLE]
    if "files" in actual_tables and _FILE_REVISION_COLUMN not in _column_names(connection, table="files"):
        resolved_schema["files"] = resolved_schema["files"] - {_FILE_REVISION_COLUMN}
    return resolved_schema


def _resolve_file_database_path(note_database_path: Path) -> Path:
    suffix = note_database_path.suffix
    stem = note_database_path.stem
    if suffix == "":
        return note_database_path.with_name(f"{stem}.files")
    return note_database_path.with_name(f"{stem}.files{suffix}")


def _audit_namespace(*, namespace: str, database_path: Path) -> NamespaceAuditResult:
    state = _AuditState(namespace=namespace, database_path=database_path)
    main_connection = _connect_read_only(database_path)
    try:
        is_encrypted = _encryption_enabled(main_connection)
        database_version = _database_version(main_connection)
        main_table_names = _table_names(main_connection)
        app_settings_columns = frozenset(
            _column_names(main_connection, table="app_settings")
        )
        notes_columns = frozenset(_column_names(main_connection, table="notes"))
        launch_profile_columns = frozenset(_column_names(main_connection, table=_LAUNCH_PROFILE_TABLE))
        search_history_columns = frozenset()
        if "search_interaction_history" in main_table_names:
            search_history_columns = frozenset(
                _column_names(main_connection, table="search_interaction_history")
            )
    finally:
        main_connection.close()
    if not is_encrypted:
        return NamespaceAuditResult(
            namespace=namespace,
            database_path=database_path,
            is_encrypted=False,
            checked_payload_count=0,
            findings=(),
        )
    uses_legacy_search_history = (
        database_version < _OPAQUE_SEARCH_HISTORY_DATABASE_VERSION
        and search_history_columns == _LEGACY_SEARCH_HISTORY_COLUMNS
    )
    expected_main_schema = _OPAQUE_MAIN_SCHEMA_BEFORE_CONTENT_MIGRATIONS
    payload_specs: tuple[_PayloadSpec, ...] = (
        _MAIN_PAYLOADS_WITHOUT_SEARCH_HISTORY + _OPAQUE_SEARCH_HISTORY_PAYLOADS
    )
    if uses_legacy_search_history:
        expected_main_schema = _MAIN_SCHEMA_BEFORE_CONTENT_MIGRATIONS
        payload_specs = (
            _MAIN_PAYLOADS_WITHOUT_SEARCH_HISTORY + _LEGACY_SEARCH_HISTORY_PAYLOADS
        )
        state.add_migration_finding(
            database_path=database_path,
            table="search_interaction_history",
            field="*",
            message=(
                "legacy deterministic search-history metadata requires authenticated "
                "database migration"
            ),
        )
    elif (
        database_version in (_CONTENT_MIGRATIONS_DATABASE_VERSION, _OPAQUE_SEARCH_HISTORY_DATABASE_VERSION)
        and search_history_columns == _OPAQUE_SEARCH_HISTORY_COLUMNS
    ):
        state.add_migration_finding(
            database_path=database_path,
            table="search_interaction_history",
            field="*",
            message="authenticated live-database tag-activity reset has not completed",
        )
    if database_version >= _CONTENT_MIGRATIONS_DATABASE_VERSION or "namespace_content_migrations" in main_table_names:
        if uses_legacy_search_history:
            expected_main_schema = _MAIN_SCHEMA
        else:
            expected_main_schema = _OPAQUE_MAIN_SCHEMA
    expected_main_schema = _main_schema_for_database_version(
        expected_schema=expected_main_schema,
        database_version=database_version,
        actual_app_settings_columns=app_settings_columns,
        actual_notes_columns=notes_columns,
        actual_launch_profile_columns=launch_profile_columns,
        actual_tables=main_table_names,
    )
    _audit_database(
        database_path=database_path,
        expected_schema=expected_main_schema,
        payload_specs=payload_specs,
        state=state,
        is_main_database=True,
        migration_deferred_plaintext_fields=_migration_deferred_plaintext_fields(
            database_version=database_version,
        ),
    )
    file_database_path = _resolve_file_database_path(database_path)
    if database_version >= _FILES_IN_BLOBS_DATABASE_VERSION:
        _audit_catalog(database_path=database_path, database_version=database_version, state=state)
    elif file_database_path.exists():
        _audit_database(
            database_path=file_database_path,
            expected_schema=_file_schema_for_database_version(
                file_database_path=file_database_path,
                database_version=database_version,
            ),
            payload_specs=tuple(
                spec
                for spec in _FILE_PAYLOADS
                if spec.table != "sounds" or database_version < _SOUNDS_RETIRED_DATABASE_VERSION
            ),
            state=state,
            is_main_database=False,
            migration_deferred_plaintext_fields=frozenset(),
        )
    return NamespaceAuditResult(
        namespace=namespace,
        database_path=database_path,
        is_encrypted=True,
        checked_payload_count=state.checked_payload_count,
        findings=state.findings(),
    )


def _catalog_schema_for_database_version(*, catalog_path: Path, database_version: int) -> dict[str, frozenset[str]]:
    """From version 18 the catalog has file_first_pages; before, it may lack it or have it already."""
    if database_version >= _FIRST_PAGES_DATABASE_VERSION:
        return dict(_CATALOG_SCHEMA)
    connection = _connect_read_only(catalog_path)
    try:
        actual_tables = _table_names(connection)
    finally:
        connection.close()
    return {table: columns for table, columns in _CATALOG_SCHEMA.items() if table != _FILE_FIRST_PAGES_TABLE or table in actual_tables}


def _audit_catalog(*, database_path: Path, database_version: int, state: _AuditState) -> None:
    """The catalog's encrypted fields, and that every blob it names is there and encrypted."""
    catalog_path = resolve_file_catalog_path(database_path)
    if not catalog_path.exists():
        return
    expected_schema = _catalog_schema_for_database_version(catalog_path=catalog_path, database_version=database_version)
    _audit_database(
        database_path=catalog_path,
        expected_schema=expected_schema,
        payload_specs=tuple(spec for spec in _CATALOG_PAYLOADS if spec.table in expected_schema),
        state=state,
        is_main_database=False,
        migration_deferred_plaintext_fields=frozenset(),
    )
    store = blob_store_for_database(database_path)
    connection = _connect_read_only(catalog_path)
    try:
        # A missing table is a finding of _audit_database already: there are no blobs to check in it.
        for table in sorted(expected_schema.keys() & _table_names(connection)):
            for blob_id, in connection.execute(f"SELECT blob_id FROM {table}").fetchall():
                path = store.path_of(blob_id)
                if not path.exists():
                    state.add_finding(database_path=catalog_path, table=table, field="blob_id", message="names a blob that is missing")
                    continue
                with path.open("rb") as blob:
                    if blob.read(len(_ENCRYPTED_BLOB_HEADER)) != _ENCRYPTED_BLOB_HEADER:
                        state.add_finding(database_path=catalog_path, table=table, field="blob_id", message="names a blob that is not encrypted")
    finally:
        connection.close()


def _scan_finding(*, namespaces_directory: Path, message: str) -> AuditFinding:
    return AuditFinding(
        namespace="<scan>",
        database_path=namespaces_directory,
        table="<discovery>",
        field="path",
        message=message,
        is_migration_deferred=False,
        occurrences=1,
    )


def _discover_namespace_databases(
    *,
    namespaces_directory: Path,
) -> tuple[list[tuple[str, Path]], list[AuditFinding]]:
    if not namespaces_directory.exists():
        return [], [
            _scan_finding(
                namespaces_directory=namespaces_directory,
                message="namespace directory does not exist",
            )
        ]
    if not namespaces_directory.is_dir():
        return [], [
            _scan_finding(
                namespaces_directory=namespaces_directory,
                message="namespace path is not a directory",
            )
        ]
    discovered: list[tuple[str, Path]] = []
    findings: list[AuditFinding] = []
    for namespace_directory in sorted(namespaces_directory.iterdir(), key=lambda path: path.name):
        if not namespace_directory.is_dir():
            continue
        namespace = namespace_directory.name
        database_path = namespace_directory / f"{namespace}.metalist.db"
        if not database_path.is_file():
            findings.append(
                _scan_finding(
                    namespaces_directory=namespaces_directory,
                    message=f"namespace {namespace!r} has no canonical database file",
                )
            )
            continue
        discovered.append((namespace, database_path))
    if not discovered and not findings:
        findings.append(
            _scan_finding(
                namespaces_directory=namespaces_directory,
                message="no namespace databases were discovered",
            )
        )
    return discovered, findings


def audit_all_namespaces(*, namespaces_directory: Path) -> EncryptionAuditReport:
    if not isinstance(namespaces_directory, Path):
        raise TypeError("namespaces_directory must be a Path")
    databases, scan_findings = _discover_namespace_databases(
        namespaces_directory=namespaces_directory,
    )
    results: list[NamespaceAuditResult] = []
    for namespace, database_path in databases:
        result = _audit_namespace(namespace=namespace, database_path=database_path)
        results.append(result)
    return EncryptionAuditReport(
        namespaces_directory=namespaces_directory,
        results=tuple(results),
        scan_findings=tuple(scan_findings),
    )


def _parse_args(argv: list[str]) -> argparse.Namespace:
    default_namespaces_directory = resolve_data_directory(environ=os.environ) / _NAMESPACES_FOLDER_NAME
    parser = argparse.ArgumentParser(
        description=(
            "Read-only, fail-closed audit of sensitive payload encryption in every MetaList namespace"
        )
    )
    parser.add_argument(
        "--namespaces-dir",
        type=Path,
        default=default_namespaces_directory,
        help=f"namespace root (default: {default_namespaces_directory})",
    )
    return parser.parse_args(argv)


def main(argv: list[str]) -> int:
    args = _parse_args(argv)
    report = audit_all_namespaces(namespaces_directory=args.namespaces_dir)
    print(report.render_text())
    if report.passed:
        return 0
    return 1


def cli() -> int:
    return main(sys.argv[1:])


if __name__ == "__main__":
    raise SystemExit(cli())
