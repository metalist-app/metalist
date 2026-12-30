"""The server keeps the session's decrypted preferences in memory.

Requests read preferences often; decrypting the stored preferences each time
would be wasteful. The copy belongs to the session that
read it, every copy goes at a save, and all go with the other sensitive caches.
"""

from contextlib import contextmanager

import pytest

import app.services.client_state_service as client_state
from app.security.sensitive_cache import clear_sensitive_caches
from app.security.sensitive_cache import disable_and_clear_sensitive_caches
from app.security.sensitive_cache import enable_sensitive_caches


@pytest.fixture
def stored(monkeypatch: pytest.MonkeyPatch) -> dict:
    """The stored preferences, with a count of how often they are decrypted."""
    database = {"preferences": {"pref.show_search_results_count": "true"}, "reads": 0}

    def read_client_preferences(*, token: str) -> dict[str, str]:
        database["reads"] += 1
        return dict(database["preferences"])

    @contextmanager
    def begin_writer():
        yield object()

    def update_client_preferences_json(connection, *, client_preferences_json, **_metadata):
        database["preferences"] = dict(database["pending"])

    def encode_json_for_storage(*, plaintext_json: str, token: str):
        return plaintext_json, None, None

    monkeypatch.setattr(client_state, "_read_client_preferences", read_client_preferences)
    monkeypatch.setattr(client_state, "begin_writer", begin_writer)
    monkeypatch.setattr(client_state, "insert_default_settings", lambda connection: None)
    monkeypatch.setattr(client_state, "update_client_preferences_json", update_client_preferences_json)
    monkeypatch.setattr(client_state, "_encode_json_for_storage", encode_json_for_storage)
    clear_sensitive_caches()
    yield database
    enable_sensitive_caches()
    clear_sensitive_caches()


def _save(database: dict, preferences: dict[str, str], token: str) -> None:
    database["pending"] = preferences
    client_state.save_client_preferences(preferences=preferences, token=token)


def test_a_session_decrypts_its_preferences_once(stored: dict) -> None:
    first = client_state.load_client_preferences(token="session-a")
    first["pref.show_search_results_count"] = "changed by the caller"
    second = client_state.load_client_preferences(token="session-a")
    assert second == {"pref.show_search_results_count": "true"}
    assert stored["reads"] == 1


def test_a_save_replaces_the_copy_in_memory(stored: dict) -> None:
    client_state.load_client_preferences(token="session-a")
    _save(stored, {"pref.show_search_results_count": "false"}, "session-a")
    assert client_state.load_client_preferences(token="session-a") == {"pref.show_search_results_count": "false"}
    assert stored["reads"] == 1


def test_a_save_reaches_every_other_session(stored: dict) -> None:
    # Found 2026-12-23: a save replaced only the saving session's copy, so a second browser
    # signed in to the vault went on reading the preferences as they were before it.
    client_state.load_client_preferences(token="session-a")
    client_state.load_client_preferences(token="session-b")
    _save(stored, {"pref.show_search_results_count": "false"}, "session-a")
    assert client_state.load_client_preferences(token="session-b") == {"pref.show_search_results_count": "false"}
    assert client_state.load_client_preferences(token="session-a") == {"pref.show_search_results_count": "false"}
    assert stored["reads"] == 3


def test_a_save_reaches_the_sign_in_status_of_a_vault_without_a_password(stored: dict) -> None:
    # The sign-in status of a vault with no password reads the preferences with no session
    # (auth.py, token ""), and the page applies the theme and note layout from that answer
    # before its first notes are drawn: an old copy there showed the old look at every reload.
    client_state.load_client_preferences(token="")
    _save(stored, {"pref.note_layout.top_level_note_size": "same"}, "session-a")
    assert client_state.load_client_preferences(token="") == {"pref.note_layout.top_level_note_size": "same"}


def test_a_new_session_reads_them_again(stored: dict) -> None:
    client_state.load_client_preferences(token="session-a")
    client_state.load_client_preferences(token="session-b")
    assert stored["reads"] == 2


def test_lock_logout_and_restore_drop_the_copy(stored: dict) -> None:
    client_state.load_client_preferences(token="session-a")
    clear_sensitive_caches()
    client_state.load_client_preferences(token="session-a")
    assert stored["reads"] == 2


def test_nothing_is_kept_while_the_namespace_is_locked(stored: dict) -> None:
    disable_and_clear_sensitive_caches()
    client_state.load_client_preferences(token="session-a")
    client_state.load_client_preferences(token="session-a")
    assert stored["reads"] == 2


def test_the_removed_tag_suggestions_setting_is_dropped_when_read() -> None:
    # "Allow suggesting tags that already apply" was removed (2026-10-21); namespaces that saved it still open.
    saved = {"pref.show_search_results_count": "true", "pref.suggest_already_applying_tags": "true"}
    assert client_state._validate_client_preferences(saved) == {"pref.show_search_results_count": "true"}


def test_the_removed_tag_column_settings_are_dropped_when_read() -> None:
    # The grey tag column in the list and its Tag style were removed (2026-12-05); vaults that
    # saved either still open, and the rest of their settings stay.
    saved = {
        "pref.show_note_tags": "true", "pref.note_layout.tag_style": "text",
        "pref.note_layout.note_corners": "subtle",
    }
    assert client_state._validate_client_preferences(saved) == {"pref.note_layout.note_corners": "subtle"}
