from __future__ import annotations

import os
import secrets
from dataclasses import dataclass
from datetime import datetime, timezone
from functools import wraps
from types import SimpleNamespace
from typing import Optional, Tuple, TypedDict

from cryptography.exceptions import InvalidTag
from zxcvbn import zxcvbn

from app.db.vault_claim import require_claim_held
from app.models.database import SafeSession
from app.config import (
    KDF_ALGORITHM,
    KDF_MAX_MEMORY_COST_KIB,
    KDF_MAX_PARALLELISM,
    KDF_MAX_TIME_COST,
    KDF_MEMORY_COST_KIB,
    KDF_MIN_MEMORY_COST_KIB,
    KDF_MIN_PARALLELISM,
    KDF_MIN_TIME_COST,
    KDF_PARALLELISM,
    KDF_TIME_COST,
    PASSWORD_MAX_LENGTH,
    PASSWORD_MIN_LENGTH,
    PASSWORD_MIN_ZXCVBN_SCORE,
    VAULT_VERSION,
)
from app.db.session import begin_writer, recoverable_database_change, get_request_session
from app.db.migrations import CURRENT_DATABASE_VERSION
from app.db.upgrade_snapshot import makes_its_own_safety_backups
from app.db.migrations import MigrationResult
from app.db.migrations import purge_migration_residue
from app.db.migrations import read_database_version
from app.db.migrations import run_database_migrations
from app.db.notes_sql import fetch_all_for_cache
from app.db.notes_sql import update_note_fields_preserving_updated_at
from app.services.edit_locks import edit_locks
from app.db.ontology_rules_sql import fetch_all_rules as fetch_all_ontology_rules
from app.db.ontology_rules_sql import update_rule as update_ontology_rule
from app.db.settings_sql import (
    clear_password_settings,
    fetch_settings,
    insert_default_settings,
    update_password_settings,
)
from app.process_memory import release_freed_memory
from app.services.content_cache import (
    cache_note,
    cache_note_proposed_tags,
    cache_note_tags,
    cache_note_text,
)
from app.services.file_storage import decrypt_all_files_for_plaintext, encrypt_all_files_for_active_dek
from app.services.search_history import (
    decrypt_all_search_history_for_plaintext,
    encrypt_all_search_history_for_active_dek,
)
from app.services.link_icons import rewrite_persisted_link_icons
from app.services.link_titles import rewrite_persisted_link_titles
from app.services.reminders import reminder_store
from app.utils.text_utils import strip_html
from app.security.crypto_sizes import AES_256_KEY_BYTES, SALT_BYTES
from app.services.encryption import EncryptionService
from app.services.exception_capture import CapturedExceptionContext
from app.services.maintenance_mode import maintenance_service
from app.services.note_store import store as note_store
from app.services.ai_chat import ai_chat_store
from app.services.import_origins import rewrite_persisted_import_origins
from app.services.tab_state import tab_state_store
from app.services.backup_service import create_timestamped_backup
from app.services.backup_service import trim_safety_backups
from app.services.client_state_service import rewrite_client_state_storage
from app.security.encryption import set_encryption_required
from app.services.password_note_fields import prepare_note_rewrite


def migrate_restored_database_if_unlocked(
    *,
    connection,
    password_required: bool,
) -> int:
    if not isinstance(password_required, bool):
        raise TypeError("password_required must be a bool")
    database_version = read_database_version(connection)
    if database_version > CURRENT_DATABASE_VERSION:
        raise RuntimeError(
            f"Restored database version {database_version} is newer than supported version "
            f"{CURRENT_DATABASE_VERSION}"
        )
    if password_required or database_version == CURRENT_DATABASE_VERSION:
        return database_version
    with connection:
        run_database_migrations(
            connection=connection,
            encryption_enabled=False,
            encryption_service=None,
        )
    purge_migration_residue(connection)
    return CURRENT_DATABASE_VERSION


_HEX_DIGITS = frozenset("0123456789abcdef")
# A verifier is a key's bytes written in hexadecimal: two characters a byte.
_HEX_CHARACTERS_PER_BYTE = 2
_VERIFIER_CHARACTERS = AES_256_KEY_BYTES * _HEX_CHARACTERS_PER_BYTE


class _PasswordSettings(TypedDict):
    """The settings row's password fields, as update_password_settings takes them."""

    auth_verifier: str
    auth_salt: bytes
    auth_iterations: int
    kek_salt: bytes
    kek_iterations: int
    vault_version: int
    kdf_algorithm: str
    kdf_memory_cost_kib: int
    kdf_parallelism: int
    encrypted_dek: bytes
    dek_nonce: bytes
    dek_tag: bytes
    encryption_algorithm: str


@dataclass(frozen=True, slots=True)
class DerivedPassword:
    """What a new password comes to under the key settings: the verifier that checks it and the
    key that wraps the vault's data key, each with its salt. Worked out by the server from the
    password, or by the browser so that the password never leaves the device
    (docs/future-plans/browser-derives-vault-key.md). Either way the vault stores the same
    things, so it opens on a MetaList that takes passwords and on one that takes keys."""

    auth_verifier: str
    auth_salt: bytes
    key: bytes
    key_salt: bytes
    time_cost: int
    memory_cost_kib: int
    parallelism: int


@dataclass(frozen=True, slots=True)
class KeySettings:
    """A vault's public key-derivation settings, served before unlock: what a browser needs to
    derive the vault's key from its password (none of it secret: a salt only makes each vault's
    derivation its own), and what a new password must be derived with."""

    has_password: bool
    algorithm: str
    key_bytes: int
    # The vault's own, for unlocking; None where it has no password.
    key_salt: bytes | None
    key_time_cost: int | None
    memory_cost_kib: int
    parallelism: int
    # This MetaList's, for a new password.
    new_time_cost: int
    new_memory_cost_kib: int
    new_parallelism: int
    new_salt_bytes: int


def _recoverable_password_transition(function):
    @wraps(function)
    def wrapped(self, *args, **kwargs):
        with recoverable_database_change(SafeSession._db_path):
            previous_session = self.db
            self.db = get_request_session()
            try:
                return function(self, *args, **kwargs)
            finally:
                self.db = previous_session
    return wrapped


class AuthService:
    """Service for managing passwords and authentication."""

    def __init__(self, db: SafeSession):
        self.db = db
        self.encryption = EncryptionService()

    def get_settings(self) -> Optional[SimpleNamespace]:
        """Fetch application settings from the database.

        Only the changes that turn encryption on or off (and startup, restore and
        rollback recovery) set the "encryption required" flag: this read can run
        beside a password change and see the row from before it commits."""
        with SafeSession.allow_reads("auth:get_settings"):
            row = fetch_settings(self.db.connection())
        if not row:
            return None
        return SimpleNamespace(**row)

    def initialize_settings(self) -> SimpleNamespace:
        """Ensure settings exist before continuing."""
        settings = self.get_settings()
        if settings:
            return settings

        with begin_writer() as connection:
            insert_default_settings(connection)
        settings = self.get_settings()
        if not settings:
            raise RuntimeError("App settings initialization failed")
        return settings

    def hash_password(
        self,
        password: str,
        salt: bytes,
        time_cost: int,
        memory_cost_kib: int,
        parallelism: int,
    ) -> str:
        """Return Argon2id digest used for password verifier storage."""
        key = self.encryption.derive_master_key(
            password,
            salt,
            time_cost,
            memory_cost_kib,
            parallelism,
        )
        return key.hex()

    def verify_password(self, password: str) -> bool:
        """Return True if supplied password matches stored hash."""
        settings = self.get_settings()
        if not settings or not settings.encryption_enabled:
            return False

        self._assert_supported_vault_profile(settings)
        if settings.auth_verifier is None:
            raise RuntimeError("Encryption enabled but auth_verifier is missing")
        if settings.auth_salt is None:
            raise RuntimeError("auth_verifier set but auth_salt is NULL")
        if settings.auth_iterations is None:
            raise RuntimeError("auth_verifier set but auth_iterations is NULL")
        if settings.kdf_memory_cost_kib is None:
            raise RuntimeError("auth_verifier set but kdf_memory_cost_kib is NULL")
        if settings.kdf_parallelism is None:
            raise RuntimeError("auth_verifier set but kdf_parallelism is NULL")
        candidate = self.hash_password(
            password,
            settings.auth_salt,
            settings.auth_iterations,
            settings.kdf_memory_cost_kib,
            settings.kdf_parallelism,
        )
        return secrets.compare_digest(candidate, settings.auth_verifier)

    @staticmethod
    def password_policy_error(password: str) -> str | None:
        """Return a user-facing policy error for a new password, if any."""
        if not isinstance(password, str):
            raise TypeError("password must be a string")
        if len(password) < PASSWORD_MIN_LENGTH:
            return f"Password must be at least {PASSWORD_MIN_LENGTH} characters"
        if len(password) > PASSWORD_MAX_LENGTH:
            return f"Password must be no more than {PASSWORD_MAX_LENGTH} characters"

        strength = zxcvbn(password, user_inputs=["metalist"])
        if "score" not in strength:
            raise RuntimeError("zxcvbn result is missing score")
        score = strength["score"]
        if not isinstance(score, int):
            raise RuntimeError("zxcvbn score must be an integer")
        if score < PASSWORD_MIN_ZXCVBN_SCORE:
            return (
                "Password is too common or predictable. "
                "Use a longer passphrase or a less predictable password."
            )
        return None

    def has_password(self) -> bool:
        """Return True if password protection is enabled."""
        settings = self.get_settings()
        return settings is not None and bool(settings.encryption_enabled)

    def _assert_supported_vault_profile(self, settings: SimpleNamespace) -> None:
        if settings.vault_version is None:
            raise RuntimeError("Encryption enabled but vault_version is NULL")
        if settings.vault_version != VAULT_VERSION:
            raise RuntimeError(f"Unsupported vault version: {settings.vault_version}")
        if settings.kdf_algorithm is None:
            raise RuntimeError("Encryption enabled but kdf_algorithm is NULL")
        if settings.kdf_algorithm != KDF_ALGORITHM:
            raise RuntimeError(f"Unsupported kdf_algorithm: {settings.kdf_algorithm}")
        if settings.auth_iterations is None:
            raise RuntimeError("Encryption enabled but auth_iterations is NULL")
        if not (KDF_MIN_TIME_COST <= settings.auth_iterations <= KDF_MAX_TIME_COST):
            raise RuntimeError(f"auth_iterations out of range: {settings.auth_iterations}")
        if settings.kek_iterations is None:
            raise RuntimeError("Encryption enabled but kek_iterations is NULL")
        if not (KDF_MIN_TIME_COST <= settings.kek_iterations <= KDF_MAX_TIME_COST):
            raise RuntimeError(f"kek_iterations out of range: {settings.kek_iterations}")
        if settings.kdf_memory_cost_kib is None:
            raise RuntimeError("Encryption enabled but kdf_memory_cost_kib is NULL")
        if not (KDF_MIN_MEMORY_COST_KIB <= settings.kdf_memory_cost_kib <= KDF_MAX_MEMORY_COST_KIB):
            raise RuntimeError(
                f"kdf_memory_cost_kib out of range: {settings.kdf_memory_cost_kib}"
            )
        if settings.kdf_parallelism is None:
            raise RuntimeError("Encryption enabled but kdf_parallelism is NULL")
        if not (KDF_MIN_PARALLELISM <= settings.kdf_parallelism <= KDF_MAX_PARALLELISM):
            raise RuntimeError(f"kdf_parallelism out of range: {settings.kdf_parallelism}")

    def _derive_kek_from_settings(self, password: str, settings: SimpleNamespace) -> bytes:
        self._assert_supported_vault_profile(settings)
        if settings.kek_salt is None:
            raise RuntimeError("Encryption enabled but kek_salt is NULL")
        if settings.kek_iterations is None:
            raise RuntimeError("Encryption enabled but kek_iterations is NULL")
        if settings.kdf_memory_cost_kib is None:
            raise RuntimeError("Encryption enabled but kdf_memory_cost_kib is NULL")
        if settings.kdf_parallelism is None:
            raise RuntimeError("Encryption enabled but kdf_parallelism is NULL")
        return self.encryption.derive_master_key(
            password,
            settings.kek_salt,
            settings.kek_iterations,
            settings.kdf_memory_cost_kib,
            settings.kdf_parallelism,
        )

    def unwrap_dek_for_password(self, password: str) -> bytes:
        """Return the decrypted DEK for a verified password."""
        settings = self.get_settings()
        if not settings:
            raise RuntimeError("Failed to retrieve settings")
        if not settings.encryption_enabled:
            raise RuntimeError("Encryption is not enabled")

        self._assert_supported_vault_profile(settings)
        if settings.encrypted_dek is None or settings.dek_nonce is None or settings.dek_tag is None:
            raise RuntimeError("Encryption enabled but DEK metadata is missing")

        kek = self._derive_kek_from_settings(password, settings)
        return self.encryption.decrypt_dek(
            settings.encrypted_dek,
            settings.dek_nonce,
            settings.dek_tag,
            kek,
        )

    def key_settings(self) -> KeySettings:
        """The vault's public key-derivation settings, readable before unlock."""
        settings = self.get_settings()
        key_salt = None
        key_time_cost = None
        memory_cost_kib = KDF_MEMORY_COST_KIB
        parallelism = KDF_PARALLELISM
        has_password = settings is not None and bool(settings.encryption_enabled)
        if has_password:
            assert settings is not None
            self._assert_supported_vault_profile(settings)
            if settings.kek_salt is None:
                raise RuntimeError("Encryption enabled but kek_salt is NULL")
            key_salt = bytes(settings.kek_salt)
            key_time_cost = settings.kek_iterations
            memory_cost_kib = settings.kdf_memory_cost_kib
            parallelism = settings.kdf_parallelism
        return KeySettings(
            has_password=has_password, algorithm=KDF_ALGORITHM, key_bytes=AES_256_KEY_BYTES,
            key_salt=key_salt, key_time_cost=key_time_cost, memory_cost_kib=memory_cost_kib, parallelism=parallelism,
            new_time_cost=KDF_TIME_COST, new_memory_cost_kib=KDF_MEMORY_COST_KIB, new_parallelism=KDF_PARALLELISM,
            new_salt_bytes=SALT_BYTES,
        )

    def unwrap_dek_for_key(self, key: bytes) -> bytes | None:
        """The vault's data key, unwrapped with the key a browser derived from the password; None
        when it is not the vault's key. The data key's own authentication tag is the check: a
        wrong key cannot unwrap it."""
        if not isinstance(key, bytes):
            raise TypeError("key must be bytes")
        settings = self.get_settings()
        if not settings:
            raise RuntimeError("Failed to retrieve settings")
        if not settings.encryption_enabled:
            raise RuntimeError("Encryption is not enabled")
        self._assert_supported_vault_profile(settings)
        if settings.encrypted_dek is None or settings.dek_nonce is None or settings.dek_tag is None:
            raise RuntimeError("Encryption enabled but DEK metadata is missing")
        # A key of another length is no vault's key; the cipher would refuse it as a bug.
        if len(key) != AES_256_KEY_BYTES:
            return None
        tag_capture = CapturedExceptionContext(InvalidTag, boundary='app/services/auth_service.py:unwrap_dek_for_key:tag_capture')
        dek = None
        with tag_capture:
            dek = self.encryption.decrypt_dek(settings.encrypted_dek, settings.dek_nonce, settings.dek_tag, key)
        if tag_capture.captured_exception is not None:
            return None
        return dek

    @staticmethod
    def derived_password_error(derived: DerivedPassword) -> str | None:
        """Why what a browser sent for a new password cannot be taken, if it cannot. The server
        never sees the password, so it checks what it can: the shapes, and that the settings are
        this MetaList's own, never weaker ones a page chose."""
        if not isinstance(derived, DerivedPassword):
            raise TypeError("derived must be a DerivedPassword")
        if len(derived.auth_salt) != SALT_BYTES or len(derived.key_salt) != SALT_BYTES:
            return f"A new password's salts must be {SALT_BYTES} bytes"
        if derived.auth_salt == derived.key_salt:
            return "A new password's two salts must differ"
        if len(derived.key) != AES_256_KEY_BYTES:
            return f"A new password's key must be {AES_256_KEY_BYTES} bytes"
        if len(derived.auth_verifier) != _VERIFIER_CHARACTERS or not set(derived.auth_verifier) <= _HEX_DIGITS:
            return f"A new password's verifier must be {_VERIFIER_CHARACTERS} hexadecimal characters"
        if (derived.time_cost, derived.memory_cost_kib, derived.parallelism) != (
                KDF_TIME_COST, KDF_MEMORY_COST_KIB, KDF_PARALLELISM):
            return "A new password must be derived with this MetaList's key settings"
        return None

    def derive_new_password(self, password: str, time_cost: int) -> DerivedPassword:
        """What a new password comes to, worked out here from the password itself, with new salts."""
        auth_salt = self.encryption.generate_salt()
        key_salt = self.encryption.generate_salt()
        return DerivedPassword(
            auth_verifier=self.hash_password(password, auth_salt, time_cost, KDF_MEMORY_COST_KIB, KDF_PARALLELISM),
            auth_salt=auth_salt,
            key=self.encryption.derive_master_key(password, key_salt, time_cost, KDF_MEMORY_COST_KIB, KDF_PARALLELISM),
            key_salt=key_salt, time_cost=time_cost, memory_cost_kib=KDF_MEMORY_COST_KIB, parallelism=KDF_PARALLELISM,
        )

    def _settings_wrapping(self, dek: bytes, derived: DerivedPassword) -> _PasswordSettings:
        """The settings row of a vault whose data key this password's key wraps."""
        encrypted_dek, dek_nonce, dek_tag = self.encryption.encrypt_dek(dek, derived.key)
        return _PasswordSettings(
            auth_verifier=derived.auth_verifier,
            auth_salt=derived.auth_salt,
            auth_iterations=derived.time_cost,
            kek_salt=derived.key_salt,
            kek_iterations=derived.time_cost,
            vault_version=VAULT_VERSION,
            kdf_algorithm=KDF_ALGORITHM,
            kdf_memory_cost_kib=derived.memory_cost_kib,
            kdf_parallelism=derived.parallelism,
            encrypted_dek=encrypted_dek,
            dek_nonce=dek_nonce,
            dek_tag=dek_tag,
            encryption_algorithm="AES-256-GCM",
        )

    def run_authenticated_database_migrations(self, *, dek: bytes) -> MigrationResult:
        if not isinstance(dek, bytes) or len(dek) == 0:
            raise ValueError("Database migrations require a non-empty DEK")
        connection = self.db.connection()
        initial_version = read_database_version(connection)
        if initial_version > CURRENT_DATABASE_VERSION:
            raise RuntimeError(
                f"Database version {initial_version} is newer than supported version "
                f"{CURRENT_DATABASE_VERSION}"
            )
        if initial_version == CURRENT_DATABASE_VERSION:
            return MigrationResult(
                initial_version=initial_version,
                final_version=initial_version,
                applied_versions=(),
                rewritten_payload_count=0,
            )
        # The upgrade commits on its own connection: only while this process holds the claim.
        if not SafeSession._use_memory:
            require_claim_held(SafeSession._db_path.parent)
        maintenance_service.enter_maintenance("Upgrading vault database")
        try:
            # On the hosted service the deploy's snapshot is the safety copy, and the start has
            # required it (upgrade_snapshot.py).
            if makes_its_own_safety_backups(environ=os.environ):
                create_timestamped_backup()
            migration_encryption = EncryptionService()
            migration_encryption.dek = dek
            with SafeSession.allow_reads("auth:database_migrations"):
                with connection:
                    migration_result = run_database_migrations(
                        connection=connection,
                        encryption_enabled=True,
                        encryption_service=migration_encryption,
                    )
            if migration_result.applied_versions:
                connection.execute(f"PRAGMA user_version = {initial_version}")
                connection.commit()
                purge_migration_residue(connection)
                connection.execute(f"PRAGMA user_version = {CURRENT_DATABASE_VERSION}")
                connection.commit()
            trim_safety_backups()
            return migration_result
        finally:
            maintenance_service.exit_maintenance()

    @_recoverable_password_transition
    def set_password(self, password: str, time_cost: int) -> Tuple[bool, str]:
        """Enable password protection by encrypting all existing content."""
        if self.has_password():
            return False, "Password already exists. Use change_password instead."
        password_policy_error = self.password_policy_error(password)
        if password_policy_error is not None:
            return False, password_policy_error
        if not (KDF_MIN_TIME_COST <= time_cost <= KDF_MAX_TIME_COST):
            return (
                False,
                f"KDF time cost must be between {KDF_MIN_TIME_COST} and {KDF_MAX_TIME_COST}",
            )

        return self._encrypt_vault_under(self.derive_new_password(password, time_cost))

    def set_derived_password(self, derived: DerivedPassword) -> Tuple[bool, str]:
        """Enable password protection from what a browser derived: as set_password, the password
        itself never seen here (its strength is the page's to check)."""
        if self.has_password():
            return False, "Password already exists. Use change_password instead."
        derived_error = self.derived_password_error(derived)
        if derived_error is not None:
            return False, derived_error
        return self._encrypt_vault_under(derived)

    def _encrypt_vault_under(self, derived: DerivedPassword) -> Tuple[bool, str]:
        password_settings = self._prepare_password_creation(derived)

        maintenance_service.enter_maintenance("Encrypting all notes with new password")
        encrypted_count = 0
        encrypted_rule_count = 0
        encrypted_file_count = 0
        encrypted_search_history_count = 0
        encrypted_reminder_count = 0
        try:
            with begin_writer() as connection:
                encrypted_count, note_cache_updates = self._persist_note_rewrites(connection, encrypted=True)
                encrypted_rule_count = self._persist_ontology_rewrites(connection, encrypted=True)

                update_password_settings(connection, **password_settings)
                encrypted_file_count = encrypt_all_files_for_active_dek(
                    encryption_service=self.encryption,
                )
                encrypted_search_history_count = encrypt_all_search_history_for_active_dek(
                    connection=connection,
                    encryption_service=self.encryption,
                )
                with SafeSession.allow_reads("auth:set_password:fetch_link_titles"):
                    encrypted_link_title_count = rewrite_persisted_link_titles(
                        connection=connection,
                        encryption_service=self.encryption,
                        force_plaintext=False,
                    )
                    rewrite_persisted_link_icons(
                        connection=connection,
                        encryption_service=self.encryption,
                        force_plaintext=False,
                    )
                tab_state_store.rewrite_persisted_state(
                    connection=connection,
                    encryption_service=self.encryption,
                    force_plaintext=False,
                )
                ai_chat_store.rewrite_persisted_state(
                    connection=connection,
                    encryption_service=self.encryption,
                    force_plaintext=False,
                )
                rewrite_persisted_import_origins(
                    connection=connection,
                    encryption_service=self.encryption,
                    force_plaintext=False,
                )
                encrypted_reminder_count = reminder_store.rewrite_persisted_reminders(
                    connection=connection,
                    encryption_service=self.encryption,
                    force_plaintext=False,
                )
                rewrite_client_state_storage(
                    connection=connection,
                    encryption_service=self.encryption,
                    force_plaintext=False,
                )
        finally:
            maintenance_service.exit_maintenance()

        set_encryption_required(True)
        self._publish_note_rewrites(note_cache_updates)

        if note_store.loaded:
            with SafeSession.allow_reads("auth:set_password:refresh_store"):
                note_store.load_from_db(get_request_session(), prefetched_rows=None)
            release_freed_memory()

        return (
            True,
            "Password set successfully. "
            f"Encrypted {encrypted_count} notes, {encrypted_rule_count} ontology rules, "
            f"{encrypted_file_count} files, "
            f"{encrypted_search_history_count} search histories, "
            f"{encrypted_link_title_count} link titles, and {encrypted_reminder_count} reminders.",
        )

    def change_password(
        self,
        current_password: str,
        new_password: str,
        time_cost: int,
    ) -> Tuple[bool, str]:
        """Change the password while keeping the existing DEK."""
        if not self.has_password():
            return False, "No password is currently set. Use set_password instead."
        if not self.verify_password(current_password):
            return False, "Current password is incorrect"
        password_policy_error = self.password_policy_error(new_password)
        if password_policy_error is not None:
            return False, password_policy_error

        settings = self.get_settings()
        if not settings:
            raise RuntimeError("App settings missing during password change")
        if not (KDF_MIN_TIME_COST <= time_cost <= KDF_MAX_TIME_COST):
            return (
                False,
                f"KDF time cost must be between {KDF_MIN_TIME_COST} and {KDF_MAX_TIME_COST}",
            )
        return self._rewrap_data_key(
            current_key=self._derive_kek_from_settings(current_password, settings),
            new=self.derive_new_password(new_password, time_cost),
        )

    def change_derived_password(self, *, current_key: bytes, new: DerivedPassword) -> Tuple[bool, str]:
        """Change the password from what a browser derived: the current password's key, and the
        new password's verifier and key. The data key stays the same."""
        if not self.has_password():
            return False, "No password is currently set. Use set_password instead."
        derived_error = self.derived_password_error(new)
        if derived_error is not None:
            return False, derived_error
        return self._rewrap_data_key(current_key=current_key, new=new)

    def _rewrap_data_key(self, *, current_key: bytes, new: DerivedPassword) -> Tuple[bool, str]:
        dek = self.unwrap_dek_for_key(current_key)
        if dek is None:
            return False, "Current password is incorrect"
        with begin_writer() as connection:
            update_password_settings(connection, **self._settings_wrapping(dek, new))

        self.encryption.master_key = None
        self.encryption.dek = dek
        return True, "Password changed successfully. Notes remain encrypted with the same key."

    @_recoverable_password_transition
    def remove_password(self, current_password: str) -> Tuple[bool, str]:
        """Disable password protection by decrypting notes and clearing settings."""
        if not self.has_password():
            return False, "No password is currently set"
        if not self.verify_password(current_password):
            return False, "Password is incorrect"
        settings = self.get_settings()
        if not settings:
            raise RuntimeError("App settings missing during password removal")
        return self._decrypt_vault_with(self._derive_kek_from_settings(current_password, settings))

    @_recoverable_password_transition
    def remove_password_with_key(self, current_key: bytes) -> Tuple[bool, str]:
        """Disable password protection, given the key a browser derived from the password."""
        if not self.has_password():
            return False, "No password is currently set"
        return self._decrypt_vault_with(current_key)

    def _decrypt_vault_with(self, current_key: bytes) -> Tuple[bool, str]:
        dek = self.unwrap_dek_for_key(current_key)
        if dek is None:
            return False, "Password is incorrect"
        self.encryption.master_key = None
        self.encryption.dek = dek

        maintenance_service.enter_maintenance("Decrypting all notes (removing password protection)")
        decrypted_file_count = 0
        decrypted_search_history_count = 0
        decrypted_reminder_count = 0
        try:
            decrypted_count = 0
            decrypted_rule_count = 0
            with begin_writer() as connection:
                decrypted_count, note_cache_updates = self._persist_note_rewrites(connection, encrypted=False)
                decrypted_rule_count = self._persist_ontology_rewrites(connection, encrypted=False)

                decrypted_file_count = decrypt_all_files_for_plaintext(
                    encryption_service=self.encryption,
                )
                decrypted_search_history_count = decrypt_all_search_history_for_plaintext(
                    connection=connection,
                    encryption_service=self.encryption,
                )
                with SafeSession.allow_reads("auth:remove_password:fetch_link_titles"):
                    decrypted_link_title_count = rewrite_persisted_link_titles(
                        connection=connection,
                        encryption_service=self.encryption,
                        force_plaintext=True,
                    )
                    rewrite_persisted_link_icons(
                        connection=connection,
                        encryption_service=self.encryption,
                        force_plaintext=True,
                    )
                tab_state_store.rewrite_persisted_state(
                    connection=connection,
                    encryption_service=None,
                    force_plaintext=True,
                )
                ai_chat_store.rewrite_persisted_state(
                    connection=connection,
                    encryption_service=None,
                    force_plaintext=True,
                )
                rewrite_persisted_import_origins(
                    connection=connection,
                    encryption_service=self.encryption,
                    force_plaintext=True,
                )
                decrypted_reminder_count = reminder_store.rewrite_persisted_reminders(
                    connection=connection,
                    encryption_service=None,
                    force_plaintext=True,
                )
                rewrite_client_state_storage(
                    connection=connection,
                    encryption_service=self.encryption,
                    force_plaintext=True,
                )
                clear_password_settings(connection)
            self.encryption.clear_keys()
        finally:
            maintenance_service.exit_maintenance()

        set_encryption_required(False)

        self._publish_note_rewrites(note_cache_updates)

        if note_store.loaded:
            with SafeSession.allow_reads("auth:remove_password:refresh_store"):
                note_store.load_from_db(get_request_session(), prefetched_rows=None)
            release_freed_memory()

        return (
            True,
            "Password removed successfully. "
            f"Decrypted {decrypted_count} notes, {decrypted_rule_count} ontology rules, "
            f"{decrypted_file_count} files, "
            f"{decrypted_search_history_count} search histories, "
            f"{decrypted_link_title_count} link titles, and {decrypted_reminder_count} reminders.",
        )

    def _prepare_password_creation(self, derived: DerivedPassword) -> _PasswordSettings:
        self.initialize_settings()
        dek = self.encryption.generate_dek()
        password_settings = self._settings_wrapping(dek, derived)
        self.encryption.master_key = None
        self.encryption.dek = dek
        return password_settings

    def _persist_note_rewrites(self, connection, *, encrypted: bool) -> tuple[int, dict[str, dict[str, str]]]:
        with SafeSession.allow_reads('auth:password_transition:notes'):
            notes = fetch_all_for_cache(connection)
        updates: dict[str, dict[str, str]] = {}
        for note in notes:
            rewrite = prepare_note_rewrite(note, self.encryption, encrypted=encrypted)
            if not rewrite.persisted:
                continue
            # The same text, stored for the new key: no edit, so a note being edited elsewhere is
            # rewritten too (multi-view step 4).
            with edit_locks.storage_rewrite():
                update_note_fields_preserving_updated_at(connection, note['id'], raises_revision=False, **rewrite.persisted)
            updates[note['id']] = rewrite.plaintext
        return len(updates), updates

    def _persist_ontology_rewrites(self, connection, *, encrypted: bool) -> int:
        with SafeSession.allow_reads('auth:password_transition:ontology'):
            rules = fetch_all_ontology_rules(connection)
        changed_count = 0
        for rule in rules:
            rule_id, text = rule['id'], rule['rule_text']
            nonce, tag = rule['rule_encryption_nonce'], rule['rule_encryption_tag']
            if not isinstance(rule_id, int) or not isinstance(text, str):
                raise RuntimeError('Ontology rule has invalid id or text')
            if (nonce is None) != (tag is None):
                raise RuntimeError(f'Ontology rule {rule_id} has incomplete encryption metadata')
            if encrypted == (nonce is not None):
                continue
            if encrypted:
                text, nonce, tag = self.encryption.encrypt_for_storage(text)
            else:
                text = self.encryption.decrypt_from_storage(text, nonce, tag)
                nonce = tag = None
            update_ontology_rule(connection, rule_id, rule_text=text, rule_encryption_nonce=nonce,
                                 rule_encryption_tag=tag, updated_at=datetime.now(timezone.utc))
            changed_count += 1
        return changed_count

    @staticmethod
    def _publish_note_rewrites(updates: dict[str, dict[str, str]]) -> None:
        for note_id, fields in updates.items():
            if 'content' in fields:
                cache_note(note_id, fields['content'])
                cache_note_text(note_id, strip_html(fields['content']))
            if 'tags' in fields:
                cache_note_tags(note_id, fields['tags'])
            if 'proposed_tags' in fields:
                cache_note_proposed_tags(note_id, fields['proposed_tags'])
