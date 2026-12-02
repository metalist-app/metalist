from __future__ import annotations

from pathlib import Path

import pytest

from app.db.session import begin_request_transaction
from app.db.session import begin_writer
from app.db.settings_sql import fetch_settings, insert_default_settings
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT, PERSONAL_DEPLOYMENT, SELF_HOSTED_DEPLOYMENT
from app.models.database import SafeSession
from app.security.encryption import set_encryption_required
from app.services import request_recovery
from app.services.session_timeout_service import (
    MAX_SESSION_TIMEOUT_MINUTES,
    MIN_SESSION_TIMEOUT_MINUTES,
    get_session_timeout_minutes,
    reset_session_timeout_cache,
    save_session_timeout_minutes,
)


@pytest.fixture
def memory_settings_db(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    SafeSession.use_memory_db()
    set_encryption_required(False)
    reset_session_timeout_cache()
    try:
        yield
    finally:
        reset_session_timeout_cache()
        set_encryption_required(False)
        SafeSession.use_file_db()


def test_get_session_timeout_minutes_returns_default_when_settings_row_missing(
    memory_settings_db,
) -> None:
    del memory_settings_db

    assert get_session_timeout_minutes() == 0


# Decided 2026-12-02 (docs/ready-to-build/deployment-profiles.md §3 item 7): on a server a
# vault starts with a 24-hour idle timeout; the person's own computer keeps none; a choice
# the owner saved, off included, wins.
DAY_MINUTES = 24 * 60


@pytest.mark.parametrize(
    ("profile", "minutes"),
    [(PERSONAL_DEPLOYMENT, 0), (SELF_HOSTED_DEPLOYMENT, DAY_MINUTES), (HOSTED_DEPLOYMENT, DAY_MINUTES)],
)
def test_a_vault_that_never_chose_starts_with_its_profiles_timeout(memory_settings_db, monkeypatch, profile: str, minutes: int) -> None:
    del memory_settings_db
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, profile)

    assert get_session_timeout_minutes() == minutes


def test_a_vault_with_settings_but_no_chosen_timeout_gets_the_profiles(memory_settings_db, monkeypatch) -> None:
    """Setting a password makes the settings row; the timeout in it stays unchosen."""
    del memory_settings_db
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT)
    with begin_writer() as connection:
        insert_default_settings(connection)

    assert get_session_timeout_minutes() == DAY_MINUTES


@pytest.mark.parametrize("chosen", [0, 45])
def test_the_owners_saved_choice_wins_on_a_server_off_included(memory_settings_db, monkeypatch, chosen: int) -> None:
    del memory_settings_db
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT)

    save_session_timeout_minutes(timeout_minutes=chosen)
    reset_session_timeout_cache()

    assert get_session_timeout_minutes() == chosen


def test_the_longest_timeout_the_dialog_takes_is_the_servers_default() -> None:
    assert MAX_SESSION_TIMEOUT_MINUTES == DAY_MINUTES


def test_save_session_timeout_minutes_round_trips_through_app_settings(
    memory_settings_db,
) -> None:
    del memory_settings_db

    saved = save_session_timeout_minutes(timeout_minutes=45)

    assert saved == 45
    assert get_session_timeout_minutes() == 45

    session = SafeSession()
    try:
        with SafeSession.allow_reads("tests:session_timeout:settings"):
            settings = fetch_settings(session.connection())
        assert settings is not None
        assert settings["session_timeout_minutes"] == 45
    finally:
        session.close()


def test_save_session_timeout_minutes_accepts_zero_to_disable_timeout(
    memory_settings_db,
) -> None:
    del memory_settings_db

    saved = save_session_timeout_minutes(timeout_minutes=0)

    assert saved == 0
    assert get_session_timeout_minutes() == 0


def test_save_session_timeout_minutes_rejects_out_of_range_values(
    memory_settings_db,
) -> None:
    del memory_settings_db

    with pytest.raises(RuntimeError, match="must be >="):
        save_session_timeout_minutes(timeout_minutes=MIN_SESSION_TIMEOUT_MINUTES - 1)

    with pytest.raises(RuntimeError, match="must be <="):
        save_session_timeout_minutes(timeout_minutes=MAX_SESSION_TIMEOUT_MINUTES + 1)


def test_a_failed_request_leaves_the_session_timeout_it_committed(
    memory_settings_db,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """The save updates the cached timeout before its request commits; when the
    request fails, the rollback must not leave the unsaved value in force."""
    del memory_settings_db
    # The full reload after a failed write is not what this checks.
    monkeypatch.setattr(request_recovery, "reload_runtime_from_database", lambda **arguments: None)
    committed = get_session_timeout_minutes()

    with pytest.raises(_RequestFailed):
        with begin_request_transaction():
            request_recovery.register_runtime_recovery()
            save_session_timeout_minutes(timeout_minutes=committed + 45)
            raise _RequestFailed()

    assert get_session_timeout_minutes() == committed


class _RequestFailed(Exception):
    pass
