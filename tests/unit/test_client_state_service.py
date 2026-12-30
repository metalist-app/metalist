from __future__ import annotations

from datetime import datetime, timezone
import json
from pathlib import Path

import pytest

from app.db.settings_sql import fetch_settings
from app.db.settings_sql import update_client_preferences_json
from app.db.session import begin_writer
from app.models.database import SafeSession
from app.security.encryption import set_encryption_required
from app.security.encryption import clear_encryption_key
from app.security.encryption import set_session_dek
from app.security.encryption import get_encryption_service
from app.services.client_state_service import ClientStateValidationError
from app.services.client_state_service import _validate_client_preferences
from app.services.client_state_service import load_client_preferences
from app.services.client_state_service import load_client_state
from app.services.client_state_service import load_command_palette_usage
from app.services.client_state_service import save_client_preferences
from app.services.client_state_service import save_command_palette_usage
from app.services.client_state_service import COPIED_NOTE_PREFERENCE_KEY
from app.services.client_state_service import copied_note_ids
from app.services.client_state_service import remember_copied_note
from app.services.client_state_service import own_copy_downloaded_times, remember_own_copy_downloaded
from app.security.sensitive_cache import clear_sensitive_caches
from app.services.agent.cloud_privacy import CLOUD_PRIVACY_POLICY_PREFERENCE_KEY, CloudPrivacyPolicy, serialize_cloud_privacy_policy
from app.services.agent.privacy_guard import cloud_privacy_revision


@pytest.fixture(autouse=True)
def forget_preferences_in_memory():
    # These tests write app_settings directly, which the app never does (every
    # save goes through save_client_preferences); start each from storage.
    clear_sensitive_caches()
    yield
    clear_sensitive_caches()


@pytest.fixture
def memory_settings_db(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
):
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    SafeSession.use_memory_db()
    set_encryption_required(False)
    try:
        yield
    finally:
        clear_encryption_key()
        set_encryption_required(False)
        SafeSession.use_file_db()


def test_load_client_state_returns_empty_objects_when_settings_row_is_missing(
    memory_settings_db,
) -> None:
    del memory_settings_db

    assert load_client_preferences(token="") == {}
    assert load_command_palette_usage(token="") == {}
    assert load_client_state(token="") == {
        "preferences": {},
        "command_palette_usage": {},
    }


def test_a_skin_is_saved_as_the_theme(memory_settings_db) -> None:
    del memory_settings_db

    saved = save_client_preferences(preferences={"pref.theme": "illuminated"}, token="")

    assert saved == {"pref.theme": "illuminated"}


def test_save_client_preferences_round_trips_through_app_settings(
    memory_settings_db,
) -> None:
    del memory_settings_db

    expected_preferences = {
        "pref.show_search_results_count": "true",
        "pref.animated_transitions": "false",
        "pref.reminder_surface_expanded": "false",
        "pref.theme": "dark",
        "pref.search_suggestion_windows": "[30,7,1]",
        "pref.show_search_suggestion_window_labels": "false",
        "pref.limit_note_credits_per_search_context": "true",
    }

    saved = save_client_preferences(preferences=expected_preferences, token="")

    assert saved == expected_preferences
    assert load_client_preferences(token="") == expected_preferences

    session = SafeSession()
    try:
        with SafeSession.allow_reads("tests:client_state:preferences"):
            settings = fetch_settings(session.connection())
        assert settings is not None
        assert json.loads(settings["client_preferences_json"]) == expected_preferences
    finally:
        session.close()


def test_save_client_preferences_drops_obsolete_preferences(
    memory_settings_db,
) -> None:
    del memory_settings_db

    saved = save_client_preferences(
        token="",
        preferences={
            "pref.theme": "dark",
            "pref.reminder_popup_sound_enabled": "true",
            "pref.reminder_popup_sound_id": "11111111-1111-4111-8111-111111111111",
            "pref.reminder_ack_sound_enabled": "true",
            "pref.reminder_ack_sound_id": "builtin.default_chime",
            "pref.show_note_timestamps": "true",
            "pref.show_rhs_panel": "true",
            "pref.show_perf_overlay": "true",
            "pref.show_backlinks": "false",
            "pref.legacy_import_declined": "true",
        }
    )

    assert saved == {"pref.theme": "dark"}
    assert load_client_preferences(token="") == {"pref.theme": "dark"}


def test_save_client_preferences_discards_retired_reminder_sound_keys(
    memory_settings_db,
) -> None:
    del memory_settings_db

    expected_preferences = {
        "pref.reminder_default_popup_sound_enabled": "true",
        "pref.reminder_default_popup_sound_id": "builtin.default_chime",
        "pref.reminder_default_ack_sound_enabled": "true",
        "pref.reminder_default_ack_sound_id": "11111111-1111-4111-8111-111111111111",
    }

    saved = save_client_preferences(preferences=expected_preferences, token="")

    assert saved == {}
    assert load_client_preferences(token="") == {}


def test_save_client_preferences_accepts_note_layout_keys(
    memory_settings_db,
) -> None:
    del memory_settings_db

    expected_preferences = {
        "pref.note_layout.top_level_note_size": "largest",
        "pref.note_layout.child_indentation": "wide",
        "pref.note_layout.vertical_spacing": "spacious",
        "pref.note_layout.note_corners": "subtle",
    }

    saved = save_client_preferences(preferences=expected_preferences, token="")

    assert saved == expected_preferences
    assert load_client_preferences(token="") == expected_preferences


def test_save_client_preferences_accepts_ai_configuration(memory_settings_db) -> None:
    del memory_settings_db

    expected_preferences = {
        "pref.show_ai_chat": "true",
        "pref.ai.provider": "openai",
        "pref.ai.openai_model": "gpt-5.6-sol",
        "pref.ai.thinking_level": "low",
        "pref.ai.show_diagnostics": "false",
        "pref.ai.show_spend": "true",
        "pref.ai.web_access_mode": "contextual",
        "pref.ai.tagging.vocabulary": "new",
        "pref.ai.tagging.focus": "both",
        "pref.ai.cloud_privacy_policy": (
            '{"blacklist_phrases":["secret phrase"],'
            '"blacklist_tags":["private"],'
            '"whitelist_phrases":[],"whitelist_tags":["project"]}'
        ),
        "pref.ai.openai.retrieval.max_page_approximate_tokens": "500000",
        "pref.ai.chat_width": "640",
        "pref.ai.composer_height": "180",
    }

    saved = save_client_preferences(preferences=expected_preferences, token="")

    assert saved == expected_preferences
    assert load_client_preferences(token="") == expected_preferences


@pytest.mark.parametrize(
    "policy",
    [
        "{}",
        '{"blacklist_phrases":[],"blacklist_tags":[],"whitelist_phrases":[]}',
        (
            '{"blacklist_phrases":[],"blacklist_tags":["bad tag"],'
            '"whitelist_phrases":[],"whitelist_tags":[]}'
        ),
        (
            '{"blacklist_phrases":[],"blacklist_tags":["private","PRIVATE"],'
            '"whitelist_phrases":[],"whitelist_tags":[]}'
        ),
    ],
)
def test_save_client_preferences_rejects_invalid_cloud_privacy_policy(
    memory_settings_db,
    policy,
) -> None:
    del memory_settings_db

    with pytest.raises(RuntimeError, match="Cloud privacy"):
        save_client_preferences(
            preferences={"pref.ai.cloud_privacy_policy": policy},
            token="",
        )


@pytest.mark.parametrize("width", ["279", "5001", "640.5", "0640"])
def test_save_client_preferences_rejects_invalid_ai_chat_width(
    memory_settings_db,
    width,
) -> None:
    del memory_settings_db

    with pytest.raises(RuntimeError, match="Invalid client preference value"):
        save_client_preferences(
            preferences={"pref.ai.chat_width": width},
            token="",
        )


@pytest.mark.parametrize("height", ["73", "221", "180.5", "0180"])
def test_save_client_preferences_rejects_invalid_ai_chat_composer_height(
    memory_settings_db,
    height,
) -> None:
    del memory_settings_db

    with pytest.raises(RuntimeError, match="Invalid client preference value"):
        save_client_preferences(
            preferences={"pref.ai.composer_height": height},
            token="",
        )


def test_save_client_preferences_rejects_unknown_ai_thinking_level(
    memory_settings_db,
) -> None:
    del memory_settings_db

    with pytest.raises(RuntimeError, match="Invalid client preference value"):
        save_client_preferences(
            preferences={"pref.ai.thinking_level": "extreme"},
            token="",
        )


def test_save_client_preferences_rejects_invalid_ai_diagnostic_visibility(
    memory_settings_db,
) -> None:
    del memory_settings_db

    with pytest.raises(RuntimeError, match="Invalid client preference value"):
        save_client_preferences(
            preferences={"pref.ai.show_diagnostics": "sometimes"},
            token="",
        )


def test_save_client_preferences_rejects_invalid_agent_web_access_mode(
    memory_settings_db,
) -> None:
    del memory_settings_db

    with pytest.raises(RuntimeError, match="Invalid client preference value"):
        save_client_preferences(
            preferences={"pref.ai.web_access_mode": "context"},
            token="",
        )


@pytest.mark.parametrize(
    ("key", "value"),
    [
        ("pref.ai.openai.retrieval.max_page_approximate_tokens", "499"),
        ("pref.ai.openai.retrieval.max_page_approximate_tokens", "500001"),
    ],
)
def test_save_client_preferences_rejects_invalid_agent_retrieval_limits(
    memory_settings_db,
    key,
    value,
) -> None:
    del memory_settings_db

    with pytest.raises(ValueError):
        save_client_preferences(preferences={key: value}, token="")


@pytest.mark.parametrize(
    "key",
    [
        "pref.ai.prompt.system",
        "pref.ai.prompt.final_response",
        "pref.ai.prompt.tool_result",
        "pref.ai.prompt.tagging",
        "pref.ai.skill.scoped_investigation_v7",
        "pref.ai.skill.help_ai_v1",
        "pref.ai.skill.search_notes",
    ],
)
def test_saved_prompt_and_skill_overrides_are_ignored_and_dropped(memory_settings_db, key) -> None:
    del memory_settings_db
    # AI instructions are no longer editable; old overrides must not reach the model.
    saved = save_client_preferences(preferences={key: "Custom instructions", "pref.ai.thinking_level": "low"}, token="")
    assert saved == {"pref.ai.thinking_level": "low"}
    assert load_client_preferences(token="") == {"pref.ai.thinking_level": "low"}


def test_retired_local_settings_discard_obsolete_model_selection(memory_settings_db):
    retired = {
        "pref.ai.provider": "ollama",
        "pref.ai.ollama_model": "qwen3:8b",
        "pref.ai.ollama_base_url": "http://127.0.0.1:11434",
        "pref.ai.retrieval.max_page_approximate_tokens": "5000",
        "pref.ai.tagging.batch_tokens": "2000",
        "pref.ai.openai_model": "gpt-5.6-sol",
        "pref.ai.openai.retrieval.max_page_approximate_tokens": "10000",
        "pref.theme": "dark",
    }
    save_client_preferences(token="", preferences=retired)
    assert load_client_preferences(token="") == {
        "pref.ai.openai.retrieval.max_page_approximate_tokens": "10000",
        "pref.theme": "dark",
    }


@pytest.mark.parametrize("encrypted", [False, True])
@pytest.mark.parametrize("provider", ["ollama", "openai"])
def test_load_legacy_provider_preferences_from_live_storage(
    memory_settings_db, encrypted, provider,
):
    if encrypted:
        set_encryption_required(True)
        set_session_dek(b"d" * 32)
    save_client_preferences(preferences={}, token="")
    legacy = {
        "pref.ai.provider": provider,
        "pref.ai.ollama_model": "qwen3:8b",
        "pref.ai.ollama_base_url": "http://127.0.0.1:11434",
        "pref.ai.retrieval.max_page_approximate_tokens": "5000",
        "pref.ai.tagging.batch_tokens": "2000",
        "pref.ai.openai_model": "gpt-5.6-sol",
        "pref.ai.openai.retrieval.max_page_approximate_tokens": "10000",
        "pref.ai.openai.tagging.batch_tokens": "8000",
        "pref.theme": "dark",
    }
    stored_json, nonce, tag = json.dumps(legacy), None, None
    if encrypted:
        stored_json, nonce, tag = get_encryption_service().encrypt_for_storage(stored_json)
    with begin_writer() as connection:
        update_client_preferences_json(
            connection,
            client_preferences_json=stored_json,
            client_preferences_encryption_nonce=nonce,
            client_preferences_encryption_tag=tag,
        )
    # Legacy values are already stored when a session first reads them.
    clear_sensitive_caches()
    # The separate tagging window is retired: one limit covers both (2026-10-23).
    expected = {
        "pref.ai.openai.retrieval.max_page_approximate_tokens": "10000",
        "pref.theme": "dark",
    }
    if provider == "openai":
        expected.update({"pref.ai.provider": "openai", "pref.ai.openai_model": "gpt-5.6-sol"})
    assert load_client_preferences(token="") == expected
    assert save_client_preferences(preferences=expected, token="") == expected
    assert load_client_preferences(token="") == expected


def test_save_client_preferences_validates_search_suggestion_windows(
    memory_settings_db,
) -> None:
    del memory_settings_db

    expected_preferences = {"pref.search_suggestion_windows": "[1,30]"}
    assert save_client_preferences(preferences=expected_preferences, token="") == expected_preferences

    for invalid_value in ("[0]", "[366]", "[7,7]", "[1, 7]", "not-json"):
        with pytest.raises((RuntimeError, json.JSONDecodeError)):
            save_client_preferences(
                preferences={"pref.search_suggestion_windows": invalid_value},
                token="",
            )


def test_save_command_palette_usage_round_trips_through_app_settings(
    memory_settings_db,
) -> None:
    del memory_settings_db

    expected_usage = {
        "command.logout": {
            "count": 2,
            "lastUsedAt": 1234567890,
            "lastQueryTokens": ["logout"],
        },
    }

    saved = save_command_palette_usage(
        usage_state={
            **expected_usage,
            "pref.show_perf_overlay": {"count": 3, "lastUsedAt": 100, "lastQueryTokens": ["perf"]},
        },
        token="",
    )

    assert saved == expected_usage
    assert load_command_palette_usage(token="") == expected_usage
    assert load_client_state(token="") == {
        "preferences": {},
        "command_palette_usage": expected_usage,
    }

    session = SafeSession()
    try:
        with SafeSession.allow_reads("tests:client_state:usage"):
            settings = fetch_settings(session.connection())
        assert settings is not None
        assert json.loads(settings["command_palette_usage_json"]) == expected_usage
    finally:
        session.close()


def test_encrypted_client_state_never_persists_plaintext(memory_settings_db) -> None:
    del memory_settings_db
    set_encryption_required(True)
    set_session_dek(b"d" * 32)
    preferences = {"pref.theme": "dark"}
    usage = {
        "command.logout": {
            "count": 1,
            "lastUsedAt": 42,
            "lastQueryTokens": ["secret-query"],
        },
    }

    save_client_preferences(preferences=preferences, token="")
    save_command_palette_usage(usage_state=usage, token="")

    session = SafeSession()
    try:
        with SafeSession.allow_reads("tests:client_state:encrypted"):
            settings = fetch_settings(session.connection())
        assert settings is not None
        assert "dark" not in settings["client_preferences_json"]
        assert "secret-query" not in settings["command_palette_usage_json"]
        assert settings["client_preferences_encryption_nonce"] is not None
        assert settings["client_preferences_encryption_tag"] is not None
        assert settings["command_palette_usage_encryption_nonce"] is not None
        assert settings["command_palette_usage_encryption_tag"] is not None
    finally:
        session.close()

    assert load_client_preferences(token="") == preferences
    assert load_command_palette_usage(token="") == usage


def test_whether_passwords_fit_site_rules_is_remembered(memory_settings_db) -> None:
    del memory_settings_db

    for choice in ("false", "true"):
        saved = save_client_preferences(preferences={"pref.password_generator.fit_site_rules": choice}, token="")
        assert saved["pref.password_generator.fit_site_rules"] == choice
        assert load_client_preferences(token="") == saved
    with pytest.raises(RuntimeError, match="fit_site_rules"):
        save_client_preferences(preferences={"pref.password_generator.fit_site_rules": "sometimes"}, token="")


def test_save_client_preferences_rejects_unknown_preference_key(
    memory_settings_db,
) -> None:
    del memory_settings_db

    with pytest.raises(RuntimeError, match="Unknown client preference key"):
        save_client_preferences(preferences={"pref.not-real": "dark"}, token="")


def test_save_command_palette_usage_rejects_invalid_usage_record(
    memory_settings_db,
) -> None:
    del memory_settings_db

    with pytest.raises(RuntimeError, match="Usage count for command.logout must be a positive integer"):
        save_command_palette_usage(
            token="",
            usage_state={
                "command.logout": {
                    "count": 0,
                    "lastUsedAt": 1234567890,
                    "lastQueryTokens": ["logout"],
                },
            },
        )


def test_the_dictation_tag_phrase_is_words_of_letters(memory_settings_db) -> None:
    del memory_settings_db
    for key in ["pref.dictation.tag_phrase", "pref.dictation.quote_open", "pref.dictation.quote_close",
                "pref.dictation.negate"]:
        for valid in ["start tags", "armadillo", "now add these tags"]:
            saved = save_client_preferences(preferences={key: valid}, token="")
            assert saved == {key: valid}
        for invalid in ["", "t", "start  tags", " start tags", "tags1", "start-tags", "a" * 65]:
            with pytest.raises(ClientStateValidationError):
                save_client_preferences(preferences={key: invalid}, token="")


def test_settings_from_the_sound_effects_that_were_tried_and_not_kept_are_dropped():
    saved = {
        "pref.sound_effects": "typing",
        "pref.sound_effects_volume": "medium",
        "pref.sound_effects_enabled": "true",
        "pref.sound_effects_keyboard": "kbsim-holypanda",
        "pref.sound_effects_key_volume": "60",
        "pref.sound_effects_action.drop": "false",
        "pref.theme": "dark",
    }
    assert _validate_client_preferences(saved) == {"pref.theme": "dark"}


def test_saving_a_changed_cloud_privacy_policy_advances_its_revision(memory_settings_db) -> None:
    """AI requests already running check the revision before each send (privacy_guard.py)."""
    del memory_settings_db
    journal_blacklisted = serialize_cloud_privacy_policy(CloudPrivacyPolicy(
        whitelist_tags=(), whitelist_phrases=(), blacklist_tags=("journal",), blacklist_phrases=()))
    save_client_preferences(preferences={"pref.theme": "dark"}, token="")
    before = cloud_privacy_revision.current()
    save_client_preferences(preferences={"pref.theme": "light"}, token="")
    assert cloud_privacy_revision.current() == before, "other settings leave it alone"
    save_client_preferences(preferences={"pref.theme": "light", CLOUD_PRIVACY_POLICY_PREFERENCE_KEY: journal_blacklisted}, token="")
    assert cloud_privacy_revision.current() == before + 1, "a new privacy policy advances it"
    save_client_preferences(preferences={"pref.theme": "dark", CLOUD_PRIVACY_POLICY_PREFERENCE_KEY: journal_blacklisted}, token="")
    assert cloud_privacy_revision.current() == before + 1, "saving the same privacy policy again does not"


COPIED_ID = "11111111-2222-3333-4444-555555555555"
LATER_COPIED_ID = "66666666-7777-8888-9999-aaaaaaaaaaaa"


def test_the_copied_note_is_remembered_and_only_the_server_sets_it(memory_settings_db) -> None:
    del memory_settings_db
    assert copied_note_ids(token="") == frozenset()

    remember_copied_note(note_id=COPIED_ID, token="")
    assert copied_note_ids(token="") == frozenset({COPIED_ID})

    # A window saving its preferences (without the key, or with an older value) keeps it.
    save_client_preferences(preferences={"pref.theme": "dark"}, token="")
    save_client_preferences(preferences={"pref.theme": "light", COPIED_NOTE_PREFERENCE_KEY: LATER_COPIED_ID}, token="")
    assert copied_note_ids(token="") == frozenset({COPIED_ID})

    remember_copied_note(note_id=LATER_COPIED_ID, token="")
    clear_sensitive_caches()  # as after a restart: read from storage
    assert copied_note_ids(token="") == frozenset({LATER_COPIED_ID})
    assert load_client_preferences(token="")["pref.theme"] == "light"


def test_the_own_copy_download_time_is_remembered_and_only_the_server_sets_it(memory_settings_db) -> None:
    del memory_settings_db
    assert own_copy_downloaded_times(token="") == ()

    remember_own_copy_downloaded(moment=datetime(2026, 12, 3, 12, 0, 0, 123_456, tzinfo=timezone.utc), token="")
    # As the browser writes a moment, so the page reads it like the times of backups.
    assert own_copy_downloaded_times(token="") == ("2026-12-03T12:00:00.123Z",)

    # A window saving its preferences (without the key, or claiming a later download) keeps it.
    save_client_preferences(preferences={"pref.backup_reminder": "daily"}, token="")
    save_client_preferences(
        preferences={"pref.backup_reminder": "weekly", "pref.own_copy_downloaded_at": "2027-01-01T00:00:00.000Z"}, token="",
    )
    clear_sensitive_caches()  # as after a restart: read from storage
    assert own_copy_downloaded_times(token="") == ("2026-12-03T12:00:00.123Z",)
    assert load_client_preferences(token="")["pref.backup_reminder"] == "weekly"

    with pytest.raises(ValueError, match="A preference holds a UTC moment"):
        remember_own_copy_downloaded(moment=datetime(2026, 12, 3, 12, 0, 0), token="")


_GALLERY_NOTE_ID = "0b6e8f8e-2c1d-4f6a-9d3e-5a7b8c9d0e1f"


def test_gallery_outline_notes_accept_a_list_of_distinct_note_ids() -> None:
    value = json.dumps([_GALLERY_NOTE_ID])
    assert _validate_client_preferences({"pref.gallery_outline_notes": value}) == {"pref.gallery_outline_notes": value}


@pytest.mark.parametrize(
    "value",
    ["not json", json.dumps({"id": _GALLERY_NOTE_ID}), json.dumps(["x"]), json.dumps([{"id": 1}]), json.dumps([_GALLERY_NOTE_ID, _GALLERY_NOTE_ID])],
)
def test_gallery_outline_notes_reject_anything_but_distinct_note_ids(value: str) -> None:
    with pytest.raises(ClientStateValidationError):
        _validate_client_preferences({"pref.gallery_outline_notes": value})
