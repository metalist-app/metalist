"""A vault's own time zone (the maintainer, 2026-12-19): the zone its tag rules count days
in, set by the first browser to open the vault and changed only in its setting. Database
version 24 adds it as an encrypted payload (app_settings.vault_time_zone)."""
from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
import sqlite3
from zoneinfo import ZoneInfo

import pytest

from app.db.migrations import VAULT_TIME_ZONE_COLUMNS, run_database_migrations
from app.db.schema import initialize_schema
from app.db.session import begin_writer
from app.db.settings_sql import fetch_settings, insert_default_settings
from app.db.version import CURRENT_DATABASE_VERSION
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, get_encryption_service, set_encryption_required, set_session_dek
from app.services import viewer_time
from app.services.client_state_service import rewrite_client_state_storage
from app.services.encryption import EncryptionService
from app.services.input_errors import InputRejected
from app.services.vault_time_zone import NO_VAULT_ZONE, VaultTimeZoneStore, in_vault_zone, vault_time_zone_store

NEW_COLUMNS = {column for column, _sql_type in VAULT_TIME_ZONE_COLUMNS}
LOS_ANGELES = "America/Los_Angeles"
PARIS = "Europe/Paris"
KEY = b"d" * 32
# 06:30 UTC on 13 December: still the 12th in Los Angeles, already the 13th in Paris.
EARLY_ON_THE_13TH = datetime(2026, 12, 13, 6, 30, tzinfo=timezone.utc)


@pytest.fixture
def memory_settings_db(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    SafeSession.use_memory_db()
    set_encryption_required(False)
    try:
        yield
    finally:
        clear_encryption_key()
        set_encryption_required(False)
        SafeSession.use_file_db()


def _read(store: VaultTimeZoneStore) -> None:
    session = SafeSession()
    try:
        with SafeSession.allow_reads("tests:vault_time_zone"):
            store.bootstrap(connection=session.connection())
    finally:
        session.close()


def _stored_payload() -> tuple[object, object, object]:
    session = SafeSession()
    try:
        with SafeSession.allow_reads("tests:vault_time_zone"):
            settings = fetch_settings(session.connection())
    finally:
        session.close()
    assert settings is not None
    return settings["vault_time_zone"], settings["vault_time_zone_encryption_nonce"], settings["vault_time_zone_encryption_tag"]


# --- Who sets it --------------------------------------------------------------------------


@pytest.mark.parametrize("encrypted", [False, True], ids=["no password", "password"])
def test_the_first_browser_gives_the_vault_its_zone_and_a_later_one_changes_nothing(memory_settings_db, encrypted: bool) -> None:
    if encrypted:
        set_encryption_required(True)
        set_session_dek(KEY)
    store = VaultTimeZoneStore()
    _read(store)
    assert store.zone_name() is NO_VAULT_ZONE

    assert store.set_if_unset(name=LOS_ANGELES) is True
    assert store.set_if_unset(name=PARIS) is False
    assert store.zone_name() == LOS_ANGELES

    # Kept, not only remembered: another start reads the same zone.
    restarted = VaultTimeZoneStore()
    _read(restarted)
    assert restarted.zone_name() == LOS_ANGELES
    stored, nonce, tag = _stored_payload()
    assert (nonce is not None, tag is not None) == (encrypted, encrypted)
    assert (stored == LOS_ANGELES) is not encrypted


def test_the_setting_changes_it_and_says_whether_it_changed(memory_settings_db) -> None:
    store = VaultTimeZoneStore()
    _read(store)
    assert store.set_zone(name=LOS_ANGELES) is True
    assert store.set_zone(name=LOS_ANGELES) is False
    assert store.set_zone(name=PARIS) is True
    assert store.zone_name() == PARIS
    assert _stored_payload() == (PARIS, None, None)


@pytest.mark.parametrize("name", ["", "Mars/Olympus_Mons", "UTC+2", "America/Los_Angeles; DROP"])
def test_only_a_zone_the_iana_database_holds_is_taken(memory_settings_db, name: str) -> None:
    store = VaultTimeZoneStore()
    _read(store)
    with pytest.raises(InputRejected):
        store.set_zone(name=name)
    with pytest.raises(InputRejected):
        store.set_if_unset(name=name)
    assert store.zone_name() is NO_VAULT_ZONE


def test_a_store_not_read_yet_takes_no_zone(memory_settings_db) -> None:
    with pytest.raises(RuntimeError, match="not been read"):
        VaultTimeZoneStore().set_zone(name=PARIS)


# --- While the vault is locked ------------------------------------------------------------


def test_a_locked_vault_hides_its_zone_until_it_is_unlocked(memory_settings_db) -> None:
    set_encryption_required(True)
    set_session_dek(KEY)
    store = VaultTimeZoneStore()
    _read(store)
    store.set_zone(name=PARIS)

    clear_encryption_key()
    store.reset()
    _read(store)
    assert store.zone_name() is NO_VAULT_ZONE
    with pytest.raises(RuntimeError, match="locked"):
        store.set_zone(name=LOS_ANGELES)
    with pytest.raises(RuntimeError, match="locked"):
        store.ensure_decrypted(token="")

    set_session_dek(KEY)
    store.ensure_decrypted(token="")
    assert store.zone_name() == PARIS


def test_setting_and_removing_a_password_rewrites_it(memory_settings_db) -> None:
    store = VaultTimeZoneStore()
    _read(store)
    store.set_zone(name=PARIS)
    set_encryption_required(True)
    set_session_dek(KEY)

    with begin_writer() as connection:
        rewrite_client_state_storage(connection=connection, encryption_service=get_encryption_service(), force_plaintext=False)
    stored, nonce, _tag = _stored_payload()
    assert nonce is not None and stored != PARIS
    reread = VaultTimeZoneStore()
    _read(reread)
    assert reread.zone_name() == PARIS

    with begin_writer() as connection:
        rewrite_client_state_storage(connection=connection, encryption_service=get_encryption_service(), force_plaintext=True)
    assert _stored_payload() == (PARIS, None, None)


def test_a_saved_zone_that_is_no_zone_is_damage(memory_settings_db) -> None:
    with begin_writer() as connection:
        insert_default_settings(connection)
        connection.execute("UPDATE app_settings SET vault_time_zone = 'Mars/Olympus_Mons'")
    with pytest.raises(RuntimeError, match="not a time zone"):
        _read(VaultTimeZoneStore())


# --- What a rule's day reads -----------------------------------------------------------------


def test_a_stored_time_is_read_on_the_vaults_clock_whoever_looks(monkeypatch: pytest.MonkeyPatch) -> None:
    token = viewer_time.enter_request(ZoneInfo("Pacific/Kiritimati"))
    try:
        monkeypatch.setattr(vault_time_zone_store, "_zone_name", LOS_ANGELES)
        assert in_vault_zone(EARLY_ON_THE_13TH).date().isoformat() == "2026-12-12"
        monkeypatch.setattr(vault_time_zone_store, "_zone_name", PARIS)
        assert in_vault_zone(EARLY_ON_THE_13TH).date().isoformat() == "2026-12-13"
    finally:
        viewer_time.leave_request(token)


def test_a_vault_no_browser_has_opened_counts_on_the_servers_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(vault_time_zone_store, "_zone_name", NO_VAULT_ZONE)
    assert in_vault_zone(EARLY_ON_THE_13TH) == viewer_time.in_server_zone(EARLY_ON_THE_13TH)
    assert in_vault_zone(EARLY_ON_THE_13TH).utcoffset() == EARLY_ON_THE_13TH.astimezone().utcoffset()


def test_a_time_without_a_zone_is_refused() -> None:
    with pytest.raises(ValueError, match="carries its zone"):
        in_vault_zone(datetime(2026, 12, 13, 6, 30))


def test_the_page_names_the_zone_a_first_browser_gives() -> None:
    token = viewer_time.enter_request(ZoneInfo(PARIS))
    try:
        assert viewer_time.viewer_zone_name() == PARIS
    finally:
        viewer_time.leave_request(token)
    with pytest.raises(InputRejected):
        viewer_time.viewer_zone_name()


# --- Database version 24 ----------------------------------------------------------------------


def _version_23_namespace(tmp_path: Path, *, kept_columns: set[str]) -> Path:
    """A version-23 notes database whose app_settings has only kept_columns of the new ones
    (the on-open schema helper may have added some or all of them already)."""
    notes = tmp_path / "fixture.metalist.db"
    with closing(sqlite3.connect(notes)) as connection:
        initialize_schema(connection)
        insert_default_settings(connection)
        for column in sorted(NEW_COLUMNS - kept_columns):
            connection.execute(f"ALTER TABLE app_settings DROP COLUMN {column}")
        connection.execute("PRAGMA user_version = 23")
        connection.commit()
    return notes


@pytest.mark.parametrize("encrypted", [False, True])
@pytest.mark.parametrize("kept_columns", [set(), {"vault_time_zone"}, NEW_COLUMNS], ids=["none", "some", "all"])
def test_version_23_gains_the_vaults_time_zone(tmp_path: Path, encrypted: bool, kept_columns: set[str]) -> None:
    notes = _version_23_namespace(tmp_path, kept_columns=kept_columns)
    service = None
    if encrypted:
        service = EncryptionService()
        service.dek = b"k" * 32

    def migrate() -> tuple[int, ...]:
        with closing(sqlite3.connect(notes)) as connection:
            with connection:
                result = run_database_migrations(connection=connection, encryption_enabled=encrypted, encryption_service=service)
            assert connection.execute("PRAGMA user_version").fetchone()[0] == CURRENT_DATABASE_VERSION
            assert NEW_COLUMNS <= {row[1] for row in connection.execute("PRAGMA table_info(app_settings)")}
            return result.applied_versions

    assert CURRENT_DATABASE_VERSION == 24
    assert migrate() == (24,)
    assert migrate() == ()
    with closing(sqlite3.connect(notes)) as connection:
        row = connection.execute("SELECT vault_time_zone FROM app_settings").fetchone()
    # Nothing saved yet: the first browser to open the vault gives it its zone.
    assert row == (None,)
