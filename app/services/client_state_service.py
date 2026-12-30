from __future__ import annotations

from app.utils.byte_sizes import KIB
import hashlib
import json
import re
import threading
from datetime import datetime, timedelta

from app.db.session import begin_writer
from app.db.settings_sql import (
    fetch_settings,
    insert_default_settings,
    update_client_preferences_json,
    update_command_palette_usage_json,
    update_model_timings_json,
    update_provider_rate_limits_json,
    update_tag_prefix_settings_json,
    update_vault_time_zone,
)
from app.models.database import SafeSession
from app.security.sensitive_cache import SensitiveMemo
from app.security.encryption import get_encryption_service
from app.security.encryption import get_encryption_service_with_token
from app.security.encryption import is_encryption_required
from app.services.agent.prompt_settings import RETIRED_PROMPT_PREFERENCE_KEYS
from app.services.agent.skill_settings import RETIRED_SKILL_PREFERENCE_KEYS
from app.services.agent.cloud_privacy import CLOUD_PRIVACY_POLICY_PREFERENCE_KEY
from app.services.agent.cloud_privacy import validate_cloud_privacy_policy_preference
from app.services.agent.privacy_guard import cloud_privacy_revision
from app.services.preference_values import preference_or_default
from app.services.viewer_time import is_zone_name
from app.services.agent.retrieval_settings import OPENAI_MAX_PAGE_APPROXIMATE_TOKENS_PREFERENCE_KEY
from app.services.agent.retrieval_settings import AGENT_WINDOW_PERCENT_PREFERENCE_KEY
from app.services.agent.retrieval_settings import validate_agent_window_percent_preference
from app.services.agent.retrieval_settings import validate_openai_max_page_approximate_tokens_preference
from app.services.agent.web_settings import WEB_ACCESS_MODE_PREFERENCE_KEY
from app.services.agent.web_settings import WEB_ACCESS_MODES
from app.services.ai_catalog import AI_CATALOG
from app.services.ai_catalog import validate_model_name

_DICTATION_PHRASE_MIN_CHARS = 2
_DICTATION_PHRASE_MAX_CHARS = 64
# Sessions whose decrypted preferences may be held in memory at once.
_PREFERENCES_MEMO_MAX_SESSIONS = 2
_PREFERENCES_MEMO_MAX_KIB = 256
# The same bounds as the browser's AI chat panel and search suggestion windows.
AI_CHAT_MINIMUM_WIDTH = 280
AI_CHAT_MAXIMUM_WIDTH = 5000
AI_CHAT_COMPOSER_MINIMUM_HEIGHT = 74
AI_CHAT_COMPOSER_MAXIMUM_HEIGHT = 220
_MAX_SEARCH_SUGGESTION_WINDOW_SLOTS = 20
_MAX_SEARCH_SUGGESTION_WINDOW_DAYS = 365

COPIED_NOTE_PREFERENCE_KEY = "pref.copied_note_id"
OWN_COPY_DOWNLOADED_AT_PREFERENCE_KEY = "pref.own_copy_downloaded_at"

# The shares (percent) of a storage limit at which a hosted vault says so; 0 is none yet.
_NEARING_MARK = 80
_NEARLY_FULL_MARK = 95
_STORAGE_MARKS = (0, _NEARING_MARK, _NEARLY_FULL_MARK)
_STORAGE_MARKS_SHOWN = {f"notes:{notes},files:{files}" for notes in _STORAGE_MARKS for files in _STORAGE_MARKS}
_ALLOWED_CLIENT_PREFERENCES = {
    "pref.ai.tagging.vocabulary": {"existing", "new"},
    "pref.ai.tagging.focus": {"existing", "new", "both"},
    # The AI Privacy tab's Send file text (ai-reads-whole-view.md §2).
    "pref.ai.send_file_text": {"true", "false"},
    # Warn before sending more than this many MB of text (0: never), §4.
    "pref.ai.warn_above_mb": "whole_number",
    "pref.show_tab_ui": {"true", "false"},
    "pref.show_search_results_count": {"true", "false"},
    "pref.show_ai_chat": {"true", "false"},
    "pref.animated_transitions": {"true", "false"},
    "pref.edit_previews": {"true", "false"},
    "pref.drag_ghost": {"true", "false"},
    "pref.drop_indicator": {"true", "false"},
    "pref.drag_direction_icon": {"true", "false"},
    # In dictated text pasted into a note, this phrase starts the tags.
    "pref.dictation.tag_phrase": "dictation_phrase",
    # The spoken phrases around a quoted phrase when dictating.
    "pref.dictation.quote_open": "dictation_phrase",
    "pref.dictation.quote_close": "dictation_phrase",
    # Spoken before a search term to exclude it when dictating.
    "pref.dictation.negate": "dictation_phrase",
    "pref.update_notice_version": "release_version",
    "pref.reminder_surface_expanded": {"true", "false"},
    # How often to remind the user to back up this namespace (backup-reminder-service.js).
    "pref.backup_reminder": {"off", "daily", "weekly", "every_2_weeks", "monthly"},
    # Until when the dismissed backup reminder stays hidden.
    "pref.backup_reminder_hidden_until": "utc_timestamp",
    # The browser zones the vault's own zone was kept against (vault-time-zone-service.js): a
    # browser in one of them does not ask again whether to switch.
    "pref.vault_time_zone_kept_against": "time_zone_list",
    # When this vault's own copy was last sent to a browser whole (own_copy.py): the clock of
    # the hosted reminder. The server sets it.
    "pref.own_copy_downloaded_at": "utc_timestamp",
    # The password generator's Fit most sites' rules (password-site-rules.js), on unless turned off.
    "pref.password_generator.fit_site_rules": {"true", "false"},
    # Password Audit (docs/ui/password-audit.md): below which zxcvbn score a password
    # is weak, and whether it asks Have I Been Pwned about leaks (off unless turned on).
    "pref.password_audit.weak_below": {"3", "4"},
    "pref.password_audit.check_leaks": {"true", "false"},
    # How often a card reminds you to run the audit, when the vault has a password; when it last
    # ran; until when × hides the card (a week).
    "pref.password_audit_reminder": {"off", "monthly", "every_3_months", "every_6_months", "yearly"},
    "pref.password_audit.last_audited_at": "utc_timestamp",
    # How many passwords the last audit left leaked, reused or weak: while any are, the reminder
    # comes back after a month at most.
    "pref.password_audit.open_issues": "whole_number",
    "pref.password_audit_reminder_hidden_until": "utc_timestamp",
    # On the hosted service: the shares of its limits of notes and of files the vault has
    # already said it reached, so each is said once (storage/storage-use.js).
    "pref.storage.marks_shown": _STORAGE_MARKS_SHOWN,
    # Whether a card offers to trim files no note uses (trim-reminder-service.js).
    "pref.trim_reminder": {"on", "off"},
    # How many bytes of unused files there were when its card was last dismissed.
    "pref.trim_reminder_dismissed_bytes": "byte_count",
    "pref.note_layout.top_level_note_size": {"same", "larger", "largest"},
    "pref.note_layout.child_indentation": {"compact", "standard", "wide"},
    "pref.note_layout.vertical_spacing": {"compact", "comfortable", "spacious"},
    "pref.note_layout.note_corners": {"subtle", "rounded", "round"},
    "pref.theme": {"system", "light", "dark", "illuminated", "fathom", "phosphor", "vellum"},
    # How @stats and @sum=… totals look (subtree_stats.STATS_STYLES).
    "pref.stats_style": {"strip", "tiles", "ledger"},
    # The @gallery notes shown as an outline instead of their grid (gallery-view-service.js).
    "pref.gallery_outline_notes": "note_id_list",
    # The embedded searches folded to their heading, by note and search (search-embed-service.js).
    "pref.folded_search_embeds": "search_embed_fold_list",
    "pref.search_suggestion_windows": "tag_activity_windows",
    "pref.show_search_suggestion_window_labels": {"true", "false"},
    "pref.limit_note_credits_per_search_context": {"true", "false"},
    # The provider of the model picked in the chat.
    "pref.ai.provider": set(AI_CATALOG),
    # Each provider's picked model. Whether MetaList still offers it is checked where it is
    # used (ai_catalog.require_shipped_model), so a release that drops a model never stops
    # a vault from loading.
    **{f"pref.ai.{provider}_model": "model_name" for provider in AI_CATALOG},
    "pref.ai.thinking_level": {"off", "low", "medium", "high"},
    "pref.ai.show_diagnostics": {"true", "false"},
    "pref.ai.show_spend": {"true", "false"},
    "pref.ai.show_developer_tools": {"true", "false"},
    WEB_ACCESS_MODE_PREFERENCE_KEY: WEB_ACCESS_MODES,
    CLOUD_PRIVACY_POLICY_PREFERENCE_KEY: "cloud_privacy_policy",
    AGENT_WINDOW_PERCENT_PREFERENCE_KEY: "agent_window_percent",
    OPENAI_MAX_PAGE_APPROXIMATE_TOKENS_PREFERENCE_KEY: (
        "openai_agent_max_page_approximate_tokens"
    ),
    "pref.ai.chat_width": "ai_chat_width",
    "pref.ai.composer_height": "ai_chat_composer_height",
    # The note copied last in any window, offered first by [[ (remember_copied_note).
    COPIED_NOTE_PREFERENCE_KEY: "note_id",
}

# Preferences only the server sets: a browser saving its preferences keeps their
# stored values, whatever it sends (it may hold an older value, or none).
_SERVER_OWNED_PREFERENCES = frozenset({COPIED_NOTE_PREFERENCE_KEY, OWN_COPY_DOWNLOADED_AT_PREFERENCE_KEY})
_NOTE_ID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")

# Saving preferences reads them, changes them and writes them back: one at a time,
# so a copied note remembered meanwhile isn't lost.
_preferences_write_lock = threading.Lock()

_OBSOLETE_CLIENT_PREFERENCES = frozenset(
    {
        # The offer of the old MetaList's notes, declined; the offer was removed (2026-11-08).
        "pref.legacy_import_declined",
        # Tagging batches now read as much as an answer does: one limit (2026-10-23).
        "pref.ai.openai.tagging.batch_tokens",
        # Models a vault typed in (2026-10-23, removed the same day): MetaList offers
        # only the models it has tested.
        *(f"pref.ai.{provider}.added_models" for provider in AI_CATALOG),
        # The interface sound effects tried in October 2026 and not kept: a namespace
        # that tried them may still hold their settings.
        "pref.sound_effects",
        "pref.sound_effects_volume",
        "pref.sound_effects_enabled",
        "pref.sound_effects_typing",
        "pref.sound_effects_keyboard",
        "pref.sound_effects_key_volume",
        "pref.sound_effects_action_volume",
        "pref.sound_effects_action.click",
        "pref.sound_effects_action.pick_up",
        "pref.sound_effects_action.drop",
        "pref.sound_effects_action.insert",
        "pref.sound_effects_action.delete",
        # The grey tag column in the list and its Tag style (Pills / Plain text), removed
        # 2026-12-05: the column cluttered a note with many tags.
        "pref.show_note_tags",
        "pref.note_layout.tag_style",
        "pref.ai.ollama_base_url",
        "pref.ai.ollama_model",
        "pref.ai.retrieval.max_page_approximate_tokens",
        "pref.ai.tagging.batch_tokens",
        "pref.show_perf_overlay",
        "pref.reminder_default_popup_sound_enabled",
        "pref.reminder_default_popup_sound_id",
        "pref.reminder_default_ack_sound_enabled",
        "pref.reminder_default_ack_sound_id",
        "pref.reminder_popup_sound_enabled",
        "pref.reminder_ack_sound_enabled",
        "pref.reminder_popup_sound_id",
        "pref.reminder_ack_sound_id",
        "pref.search_suggestion_falloff",
        "pref.show_note_timestamps",
        "pref.show_rhs_panel",
        # The Backlinks panel shown while editing; replaced by ↖ / Referenced by.
        "pref.show_backlinks",
        "pref.ai.retrieval.max_note_characters",
        "pref.ai.retrieval.max_page_characters",
        "pref.ai.retrieval.max_notes_per_page",
        "pref.ai.retrieval.max_ranked_tags_per_page",
        "pref.ai.retrieval.max_working_summary_characters",
        "pref.ai.retrieval.ideal_narrowed_scope_approximate_tokens",
        "pref.ai.openai.retrieval.max_note_characters",
        "pref.ai.openai.retrieval.max_page_characters",
        "pref.ai.openai.retrieval.max_notes_per_page",
        "pref.ai.openai.retrieval.max_ranked_tags_per_page",
        "pref.ai.openai.retrieval.max_working_summary_characters",
        "pref.ai.openai.retrieval.ideal_narrowed_scope_approximate_tokens",
        "pref.position_cue",
        # The Tag Suggestions setting for tags that already apply, removed 2026-10-21.
        "pref.suggest_already_applying_tags",
        *RETIRED_PROMPT_PREFERENCE_KEYS,
        *RETIRED_SKILL_PREFERENCE_KEYS,
    }
)

_UUID_PATTERN = re.compile(
    r"^[0-9a-fA-F]{8}-"
    r"[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{4}-"
    r"[0-9a-fA-F]{12}$"
)


def _parse_json_object(*, raw_json: object, label: str) -> dict[str, object]:
    if not isinstance(label, str) or label == "":
        raise ValueError("label must be a non-empty string")
    if raw_json is None:
        return {}
    if not isinstance(raw_json, str):
        raise RuntimeError(f"{label} must be stored as a string")
    if raw_json == "":
        return {}

    parsed = json.loads(raw_json)
    if not isinstance(parsed, dict):
        raise RuntimeError(f"{label} must decode to an object")
    normalized: dict[str, object] = {}
    for key, value in parsed.items():
        if not isinstance(key, str):
            raise RuntimeError(f"{label} keys must be strings")
        normalized[key] = value
    return normalized


def _serialize_json_object(*, payload: dict[str, object], label: str) -> str:
    if not isinstance(payload, dict):
        raise TypeError(f"{label} must be a dict")
    return json.dumps(payload, separators=(",", ":"), sort_keys=True)


def _resolve_encryption_service(*, token: str):
    if not isinstance(token, str):
        raise TypeError("token must be a string")
    if token != "":
        return get_encryption_service_with_token(token)
    return get_encryption_service()


def _decode_stored_json(
    *,
    stored_json: object,
    nonce: object,
    tag: object,
    label: str,
    token: str,
) -> object:
    if (nonce is None) != (tag is None):
        raise RuntimeError(f"{label} has incomplete encryption metadata")
    if stored_json is None or stored_json == "":
        if nonce is not None:
            raise RuntimeError(f"{label} has encryption metadata without a payload")
        return stored_json
    if not isinstance(stored_json, str):
        raise RuntimeError(f"{label} must be stored as a string")
    if nonce is None:
        if is_encryption_required():
            raise RuntimeError(f"{label} is plaintext in an encrypted namespace")
        return stored_json
    service = _resolve_encryption_service(token=token)
    if service is None:
        raise RuntimeError(f"{label} decryption requires an active DEK")
    return service.decrypt_from_storage(stored_json, nonce, tag)


def _encode_json_for_storage(*, plaintext_json: str, token: str) -> tuple[str, bytes | None, bytes | None]:
    service = _resolve_encryption_service(token=token)
    if service is not None:
        return service.encrypt_for_storage(plaintext_json)
    if is_encryption_required():
        raise RuntimeError("Client-state persistence requires an active DEK")
    return plaintext_json, None, None


class ClientStateValidationError(ValueError, RuntimeError):
    """Invalid serialized client preference or usage input."""


# A UTC moment as JavaScript's Date.toISOString() writes it.
_UTC_TIMESTAMP_RE = re.compile(r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z")


def _validate_utc_timestamp_preference(*, key: str, value: str) -> None:
    if _UTC_TIMESTAMP_RE.fullmatch(value) is None:
        raise ClientStateValidationError(f"Client preference {key} must be a UTC timestamp like 2026-10-16T12:00:00.000Z")
    # The pattern fixes the shape; an impossible date such as month 13 fails loudly here.
    moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    assert moment.utcoffset() == timedelta(0)


def _validate_client_preferences(preferences: dict[str, object]) -> dict[str, str]:
    if not isinstance(preferences, dict):
        raise TypeError("preferences must be a dict")

    normalized: dict[str, str] = {}
    for key, value in preferences.items():
        if not isinstance(key, str) or key == "":
            raise ClientStateValidationError("client preference keys must be non-empty strings")
        if key in _OBSOLETE_CLIENT_PREFERENCES:
            continue
        # Retire the local-provider selection and its stale cloud-model override.
        if "pref.ai.provider" in preferences and preferences["pref.ai.provider"] == "ollama" and key in {
            "pref.ai.provider", "pref.ai.openai_model",
        }:
            continue
        if key not in _ALLOWED_CLIENT_PREFERENCES:
            raise ClientStateValidationError(f"Unknown client preference key: {key}")
        if not isinstance(value, str):
            raise ClientStateValidationError(f"Client preference {key} must be a string")
        allowed_values = _ALLOWED_CLIENT_PREFERENCES[key]
        if allowed_values == "release_version":
            if re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", value) is None:
                raise ClientStateValidationError("Invalid update notice version")
        elif allowed_values == "utc_timestamp":
            _validate_utc_timestamp_preference(key=key, value=value)
        elif allowed_values == "byte_count":
            if re.fullmatch(r"0|[1-9][0-9]*", value) is None:
                raise ClientStateValidationError(f"Client preference {key} must be a whole number of bytes")
        elif allowed_values == "whole_number":
            if re.fullmatch(r"0|[1-9][0-9]*", value) is None:
                raise ClientStateValidationError(f"Client preference {key} must be a whole number")
        elif allowed_values == "tag_activity_windows":
            _validate_tag_activity_windows_preference(key=key, value=value)
        elif allowed_values == "dictation_phrase":
            if (
                len(value) < _DICTATION_PHRASE_MIN_CHARS
                or len(value) > _DICTATION_PHRASE_MAX_CHARS
                or re.fullmatch(r"[A-Za-z]+(?: [A-Za-z]+)*", value) is None
            ):
                raise ClientStateValidationError(
                    "Dictation phrases must be words of letters, "
                    f"{_DICTATION_PHRASE_MIN_CHARS} to {_DICTATION_PHRASE_MAX_CHARS} characters"
                )
        elif allowed_values == "note_id_list":
            _validate_note_id_list_preference(key=key, value=value)
        elif allowed_values == "time_zone_list":
            _validate_time_zone_list_preference(key=key, value=value)
        elif allowed_values == "search_embed_fold_list":
            _validate_search_embed_fold_list_preference(key=key, value=value)
        elif allowed_values == "note_id":
            if _NOTE_ID_RE.fullmatch(value) is None:
                raise ClientStateValidationError(f"Client preference {key} must be a note id")
        elif allowed_values == "model_name":
            value = validate_model_name(value)
        elif allowed_values == "ai_chat_width":
            _validate_ai_chat_width_preference(key=key, value=value)
        elif allowed_values == "ai_chat_composer_height":
            _validate_ai_chat_composer_height_preference(key=key, value=value)
        elif allowed_values == "agent_window_percent":
            value = validate_agent_window_percent_preference(value)
        elif allowed_values == "openai_agent_max_page_approximate_tokens":
            value = validate_openai_max_page_approximate_tokens_preference(value)
        elif allowed_values == "cloud_privacy_policy":
            value = validate_cloud_privacy_policy_preference(value)
        elif value not in allowed_values:
            raise ClientStateValidationError(f"Invalid client preference value for {key}: {value}")
        normalized[key] = value
    return normalized



# More gallery notes than this shown as an outline is not a choice anyone makes.
_MAX_NOTE_ID_LIST_LENGTH = 5000


def _validate_note_id_list_preference(*, key: str, value: str) -> None:
    """A JSON list of distinct note ids."""
    try:
        note_ids = json.loads(value)
    except json.JSONDecodeError as error:
        raise ClientStateValidationError(f"Client preference {key} must be a list of note ids") from error
    if not isinstance(note_ids, list) or len(note_ids) > _MAX_NOTE_ID_LIST_LENGTH:
        raise ClientStateValidationError(f"Client preference {key} must be a list of note ids")
    for note_id in note_ids:
        if not isinstance(note_id, str) or _NOTE_ID_RE.fullmatch(note_id) is None:
            raise ClientStateValidationError(f"Client preference {key} must be a list of note ids")
    if len(set(note_ids)) != len(note_ids):
        raise ClientStateValidationError(f"Client preference {key} must not repeat a note id")


# The zones a person can have declined to switch to: a few places they travel between.
_MAX_TIME_ZONE_LIST_LENGTH = 16


def _validate_time_zone_list_preference(*, key: str, value: str) -> None:
    """A JSON list of distinct IANA zone names."""
    try:
        zone_names = json.loads(value)
    except json.JSONDecodeError as error:
        raise ClientStateValidationError(f"Client preference {key} must be a list of time zones") from error
    if not isinstance(zone_names, list) or len(zone_names) > _MAX_TIME_ZONE_LIST_LENGTH:
        raise ClientStateValidationError(f"Client preference {key} must be a list of time zones")
    if not all(is_zone_name(zone_name) for zone_name in zone_names):
        raise ClientStateValidationError(f"Client preference {key} must be a list of time zones")
    if len(set(zone_names)) != len(zone_names):
        raise ClientStateValidationError(f"Client preference {key} must not repeat a time zone")


# A fold is the note's id, |, then the embedded search, which a search link keeps under this length.
_MAX_SEARCH_EMBED_FOLD_LENGTH = 1000
_SEARCH_EMBED_FOLD_SEPARATOR = "|"


def _validate_search_embed_fold_list_preference(*, key: str, value: str) -> None:
    """A JSON list of distinct folds, each `<note id>|<search>`."""
    try:
        folds = json.loads(value)
    except json.JSONDecodeError as error:
        raise ClientStateValidationError(f"Client preference {key} must be a list of folds") from error
    if not isinstance(folds, list) or len(folds) > _MAX_NOTE_ID_LIST_LENGTH:
        raise ClientStateValidationError(f"Client preference {key} must be a list of folds")
    for fold in folds:
        if not isinstance(fold, str) or len(fold) > _MAX_SEARCH_EMBED_FOLD_LENGTH:
            raise ClientStateValidationError(f"Client preference {key} must be a list of folds")
        note_id, separator, search = fold.partition(_SEARCH_EMBED_FOLD_SEPARATOR)
        if separator == "" or search.strip() == "" or _NOTE_ID_RE.fullmatch(note_id) is None:
            raise ClientStateValidationError(f"Client preference {key} must be a list of folds")
    if len(set(folds)) != len(folds):
        raise ClientStateValidationError(f"Client preference {key} must not repeat a fold")


def _validate_ai_chat_width_preference(*, key: str, value: str) -> None:
    if re.fullmatch(r"[1-9][0-9]*", value) is None:
        raise ClientStateValidationError(f"Invalid client preference value for {key}: {value}")
    width = int(value)
    if width < AI_CHAT_MINIMUM_WIDTH or width > AI_CHAT_MAXIMUM_WIDTH:
        raise ClientStateValidationError(f"Invalid client preference value for {key}: {value}")


def _validate_ai_chat_composer_height_preference(*, key: str, value: str) -> None:
    if re.fullmatch(r"[1-9][0-9]*", value) is None:
        raise ClientStateValidationError(f"Invalid client preference value for {key}: {value}")
    height = int(value)
    if height < AI_CHAT_COMPOSER_MINIMUM_HEIGHT or height > AI_CHAT_COMPOSER_MAXIMUM_HEIGHT:
        raise ClientStateValidationError(f"Invalid client preference value for {key}: {value}")


def _validate_tag_activity_windows_preference(*, key: str, value: str) -> None:
    parsed = json.loads(value)
    if not isinstance(parsed, list):
        raise ClientStateValidationError(f"Invalid client preference value for {key}: expected a list")
    if len(parsed) > _MAX_SEARCH_SUGGESTION_WINDOW_SLOTS:
        raise ClientStateValidationError(f"Invalid client preference value for {key}: too many slots")
    seen: set[int] = set()
    for day_count in parsed:
        if not isinstance(day_count, int) or isinstance(day_count, bool):
            raise ClientStateValidationError(f"Invalid client preference value for {key}: expected integers")
        if day_count < 1 or day_count > _MAX_SEARCH_SUGGESTION_WINDOW_DAYS:
            raise ClientStateValidationError(f"Invalid client preference value for {key}: out-of-range window")
        if day_count in seen:
            raise ClientStateValidationError(f"Invalid client preference value for {key}: duplicate window")
        seen.add(day_count)
    canonical = json.dumps(parsed, separators=(",", ":"))
    if canonical != value:
        raise ClientStateValidationError(f"Invalid client preference value for {key}: non-canonical JSON")


def _validate_usage_state(usage_state: dict[str, object]) -> dict[str, dict[str, object]]:
    if not isinstance(usage_state, dict):
        raise TypeError("usage_state must be a dict")

    normalized: dict[str, dict[str, object]] = {}
    for endpoint_id, raw_record in usage_state.items():
        if not isinstance(endpoint_id, str) or endpoint_id == "":
            raise ClientStateValidationError("usage endpoint ids must be non-empty strings")
        if endpoint_id in _OBSOLETE_CLIENT_PREFERENCES:
            continue
        if not isinstance(raw_record, dict):
            raise ClientStateValidationError(f"Usage record for {endpoint_id} must be an object")
        if "count" not in raw_record:
            raise ClientStateValidationError(f"Usage record for {endpoint_id} missing count")
        if "lastUsedAt" not in raw_record:
            raise ClientStateValidationError(f"Usage record for {endpoint_id} missing lastUsedAt")
        if "lastQueryTokens" not in raw_record:
            raise ClientStateValidationError(f"Usage record for {endpoint_id} missing lastQueryTokens")

        count = raw_record["count"]
        last_used_at = raw_record["lastUsedAt"]
        last_query_tokens = raw_record["lastQueryTokens"]

        if not isinstance(count, int) or count < 1:
            raise ClientStateValidationError(f"Usage count for {endpoint_id} must be a positive integer")
        if not isinstance(last_used_at, int) or last_used_at < 0:
            raise ClientStateValidationError(f"Usage lastUsedAt for {endpoint_id} must be a non-negative integer")
        if not isinstance(last_query_tokens, list):
            raise ClientStateValidationError(f"Usage lastQueryTokens for {endpoint_id} must be a list")

        normalized_tokens: list[str] = []
        for token in last_query_tokens:
            if not isinstance(token, str):
                raise ClientStateValidationError(f"Usage lastQueryTokens for {endpoint_id} must be strings")
            normalized_tokens.append(token)

        normalized[endpoint_id] = {
            "count": count,
            "lastUsedAt": last_used_at,
            "lastQueryTokens": normalized_tokens,
        }
    return normalized


# The server keeps the decrypted preferences of each session in memory, so
# code that needs a preference on every request (tag suggestions) does not decrypt
# them each time. Keyed by the session token: a new login reads them again. Every
# save goes through _write_client_preferences, which drops every copy and keeps the
# saved one for the saving session: another session's copy, and the one the sign-in
# status of a vault with no password reads with no session (auth.py), would otherwise
# stay as they were before the save (found 2026-12-23). Cleared with the other
# sensitive caches (lock, logout, restore) and never kept while locked.
_preferences_in_memory = SensitiveMemo(name="client_preferences", maxsize=_PREFERENCES_MEMO_MAX_SESSIONS, max_bytes=_PREFERENCES_MEMO_MAX_KIB * KIB)


def _preferences_memory_key(token: str) -> str:
    if not isinstance(token, str):
        raise TypeError("token must be a string")
    return hashlib.sha256(token.encode("utf-8")).hexdigest()


# Held while a copy is read into memory and while a save replaces the copies: a copy read
# just before a save is then dropped by it, never kept after it.
_preferences_copy_lock = threading.Lock()


def load_client_preferences(*, token: str) -> dict[str, str]:
    memory_key = _preferences_memory_key(token)
    found, remembered = _preferences_in_memory.lookup(memory_key)
    if found:
        return dict(remembered)
    with _preferences_copy_lock:
        decrypted = _read_client_preferences(token=token)
        _preferences_in_memory.store(memory_key, dict(decrypted))
    return decrypted


def _read_client_preferences(*, token: str) -> dict[str, str]:
    session = SafeSession()
    try:
        with SafeSession.allow_reads("client_state:load_preferences"):
            settings = fetch_settings(session.connection())
        if settings is None:
            return {}
        stored_json = _decode_stored_json(
            stored_json=settings["client_preferences_json"],
            nonce=settings["client_preferences_encryption_nonce"],
            tag=settings["client_preferences_encryption_tag"],
            label="client_preferences_json",
            token=token,
        )
        parsed = _parse_json_object(
            raw_json=stored_json,
            label="client_preferences_json",
        )
        return _validate_client_preferences(parsed)
    finally:
        session.close()


def save_client_preferences(*, preferences: dict[str, object], token: str) -> dict[str, str]:
    with _preferences_write_lock:
        previous = load_client_preferences(token=token)
        normalized = {
            key: value for key, value in _validate_client_preferences(preferences).items()
            if key not in _SERVER_OWNED_PREFERENCES
        }
        for key in _SERVER_OWNED_PREFERENCES & previous.keys():
            normalized[key] = previous[key]
        _write_client_preferences(normalized=normalized, token=token)
    # AI requests already running were judged under the old policy: they stop
    # before their next send (privacy_guard.py). A setting never saved is "".
    previous_policy = preference_or_default(previous, CLOUD_PRIVACY_POLICY_PREFERENCE_KEY, default="")
    if preference_or_default(normalized, CLOUD_PRIVACY_POLICY_PREFERENCE_KEY, default="") != previous_policy:
        cloud_privacy_revision.advance()
    return normalized


def remember_copied_note(*, note_id: str, token: str) -> None:
    """Copy Note: this note is the one [[ offers first, in every window of the vault
    and after a restart, until another is copied (docs/ui/references.md)."""
    if _NOTE_ID_RE.fullmatch(note_id) is None:
        raise ValueError(f"Not a note id: {note_id!r}")
    with _preferences_write_lock:
        previous = load_client_preferences(token=token)
        if copied_note_ids(token=token) == {note_id}:
            return
        _write_client_preferences(normalized={**previous, COPIED_NOTE_PREFERENCE_KEY: note_id}, token=token)


def copied_note_ids(*, token: str) -> frozenset[str]:
    """The note copied last (remember_copied_note): one id, or none before any is copied."""
    preferences = load_client_preferences(token=token)
    return frozenset(value for key, value in preferences.items() if key == COPIED_NOTE_PREFERENCE_KEY)


def _as_utc_timestamp_preference(moment: datetime) -> str:
    """A moment as the browser writes one (Date.toISOString()), which is how a preference holds it."""
    if moment.utcoffset() != timedelta(0):
        raise ValueError(f"A preference holds a UTC moment, got {moment!r}")
    return moment.isoformat(timespec="milliseconds").replace("+00:00", "Z")


def remember_own_copy_downloaded(*, moment: datetime, token: str) -> None:
    """This vault's own copy was sent to a browser whole at this moment (own_copy.py)."""
    with _preferences_write_lock:
        previous = load_client_preferences(token=token)
        normalized = _validate_client_preferences(
            {**previous, OWN_COPY_DOWNLOADED_AT_PREFERENCE_KEY: _as_utc_timestamp_preference(moment)},
        )
        _write_client_preferences(normalized=normalized, token=token)


def own_copy_downloaded_times(*, token: str) -> tuple[str, ...]:
    """When this vault's own copy was last sent whole: one moment, or none before the first."""
    preferences = load_client_preferences(token=token)
    return tuple(value for key, value in preferences.items() if key == OWN_COPY_DOWNLOADED_AT_PREFERENCE_KEY)


def _write_client_preferences(*, normalized: dict[str, str], token: str) -> None:
    assert _preferences_write_lock.locked()
    serialized = _serialize_json_object(payload=normalized, label="preferences")
    stored_json, nonce, tag = _encode_json_for_storage(
        plaintext_json=serialized,
        token=token,
    )
    with begin_writer() as connection:
        insert_default_settings(connection)
        update_client_preferences_json(
            connection,
            client_preferences_json=stored_json,
            client_preferences_encryption_nonce=nonce,
            client_preferences_encryption_tag=tag,
        )
    with _preferences_copy_lock:
        _preferences_in_memory.clear()
        _preferences_in_memory.store(_preferences_memory_key(token), dict(normalized))


def load_command_palette_usage(*, token: str) -> dict[str, dict[str, object]]:
    session = SafeSession()
    try:
        with SafeSession.allow_reads("client_state:load_usage"):
            settings = fetch_settings(session.connection())
        if settings is None:
            return {}
        stored_json = _decode_stored_json(
            stored_json=settings["command_palette_usage_json"],
            nonce=settings["command_palette_usage_encryption_nonce"],
            tag=settings["command_palette_usage_encryption_tag"],
            label="command_palette_usage_json",
            token=token,
        )
        parsed = _parse_json_object(
            raw_json=stored_json,
            label="command_palette_usage_json",
        )
        return _validate_usage_state(parsed)
    finally:
        session.close()


def save_command_palette_usage(
    *,
    usage_state: dict[str, object],
    token: str,
) -> dict[str, dict[str, object]]:
    normalized = _validate_usage_state(usage_state)
    serialized = _serialize_json_object(payload=normalized, label="usage_state")
    stored_json, nonce, tag = _encode_json_for_storage(
        plaintext_json=serialized,
        token=token,
    )
    with begin_writer() as connection:
        insert_default_settings(connection)
        update_command_palette_usage_json(
            connection,
            command_palette_usage_json=stored_json,
            command_palette_usage_encryption_nonce=nonce,
            command_palette_usage_encryption_tag=tag,
        )
    return normalized


def load_client_state(*, token: str) -> dict[str, object]:
    return {
        "preferences": load_client_preferences(token=token),
        "command_palette_usage": load_command_palette_usage(token=token),
    }


def rewrite_client_state_storage(
    *,
    connection,
    encryption_service: object,
    force_plaintext: bool,
) -> int:
    if encryption_service is None:
        raise RuntimeError("Client-state rewrite requires an active encryption service")
    rewritten_count = 0
    fields = (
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
        # Each model's saved rate limits (saved_rate_limits.py): which models you use.
        (
            "provider_rate_limits_json",
            "provider_rate_limits_encryption_nonce",
            "provider_rate_limits_encryption_tag",
        ),
        # Each model's saved timing (saved_rate_limits.py): which models you use.
        (
            "model_timings_json",
            "model_timings_encryption_nonce",
            "model_timings_encryption_tag",
        ),
        # The zone the vault's tag rules count days in (vault_time_zone.py): where its owner lives.
        (
            "vault_time_zone",
            "vault_time_zone_encryption_nonce",
            "vault_time_zone_encryption_tag",
        ),
    )
    settings = fetch_settings(connection)
    if settings is None:
        raise RuntimeError("Client-state rewrite requires app_settings row")
    for value_column, nonce_column, tag_column in fields:
        value = settings[value_column]
        nonce = settings[nonce_column]
        tag = settings[tag_column]
        if value is None or value == "":
            if nonce is not None or tag is not None:
                raise RuntimeError(f"{value_column} has metadata without a payload")
            continue
        if not isinstance(value, str):
            raise RuntimeError(f"{value_column} must be stored as a string")
        if (nonce is None) != (tag is None):
            raise RuntimeError(f"{value_column} has incomplete encryption metadata")
        if force_plaintext:
            if nonce is None:
                continue
            stored_value = encryption_service.decrypt_from_storage(value, nonce, tag)
            next_nonce = None
            next_tag = None
        else:
            if nonce is not None:
                continue
            stored_value, next_nonce, next_tag = encryption_service.encrypt_for_storage(value)
        if value_column == "client_preferences_json":
            update_client_preferences_json(
                connection,
                client_preferences_json=stored_value,
                client_preferences_encryption_nonce=next_nonce,
                client_preferences_encryption_tag=next_tag,
            )
        elif value_column == "command_palette_usage_json":
            update_command_palette_usage_json(
                connection,
                command_palette_usage_json=stored_value,
                command_palette_usage_encryption_nonce=next_nonce,
                command_palette_usage_encryption_tag=next_tag,
            )
        elif value_column == "provider_rate_limits_json":
            update_provider_rate_limits_json(
                connection,
                provider_rate_limits_json=stored_value,
                provider_rate_limits_encryption_nonce=next_nonce,
                provider_rate_limits_encryption_tag=next_tag,
            )
        elif value_column == "vault_time_zone":
            update_vault_time_zone(
                connection,
                vault_time_zone=stored_value,
                vault_time_zone_encryption_nonce=next_nonce,
                vault_time_zone_encryption_tag=next_tag,
            )
        elif value_column == "model_timings_json":
            update_model_timings_json(
                connection,
                model_timings_json=stored_value,
                model_timings_encryption_nonce=next_nonce,
                model_timings_encryption_tag=next_tag,
            )
        else:
            if value_column != "tag_prefix_settings_json":
                raise RuntimeError(f"Unsupported client-state storage field: {value_column}")
            update_tag_prefix_settings_json(
                connection,
                tag_prefix_settings_json=stored_value,
                tag_prefix_settings_encryption_nonce=next_nonce,
                tag_prefix_settings_encryption_tag=next_tag,
            )
        rewritten_count += 1
    return rewritten_count
