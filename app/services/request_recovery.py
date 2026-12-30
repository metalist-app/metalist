"""Reload persisted runtime state after a failed mutating HTTP request."""

import os
import sqlite3
import time

from app.db.session import after_request_rollback, current_request_state
from app.db.settings_sql import fetch_settings
from app.db.storage_errors import is_storage_away
from app.db.vault_claim import CLAIM_WAIT_LIMIT_SECONDS, EXIT_CLAIM_NOT_READ, require_claim_held_to_commit
from app.deployment_profile import HOSTED_DEPLOYMENT, resolve_deployment_profile
from app.models.database import SafeSession
from app.security.encryption import get_encryption_service, set_encryption_required, set_session_dek, clear_encryption_key
from app.services import auth_cache_state
from app.process_memory import release_freed_memory
from app.services.content_cache import clear_cache, populate_cache_from_db
from app.services.file_registry import file_registry
from app.services.file_storage import bootstrap_file_registry
from app.services.link_titles import link_title_store
from app.services.note_store import store
from app.services.ontology_rules_store import bootstrap_ontology_rules_store, ensure_rules_decrypted_and_compiled
from app.services.reminders import reminder_store
from app.services.vault_time_zone import vault_time_zone_store
from app.services.search_history import search_history_store
from app.services.session_timeout_service import reset_session_timeout_cache
from app.services.ai_chat import ai_chat_store
from app.services.tab_state import tab_state_store
from app.services.view_cache import view_cache
from app.services.sync import capture_sync_state, restore_sync_state
from app.services.undo_state import capture_undo_state, restore_undo_state
from app.services import safe_log
from app.services.exception_capture import CapturedExceptionContext
from app.services.maintenance_mode import maintenance_service
from app.services.tokens import token_service
from app.security.sensitive_cache import disable_and_clear_sensitive_caches
from app.services.runtime_generation import invalidate_runtime_work
from app.services.storage_watch import DatabaseFailures


def register_runtime_recovery() -> None:
    state = current_request_state()
    if state is None:
        raise RuntimeError('Runtime recovery requires a request transaction')
    was_loaded = store.loaded
    encryption = get_encryption_service()
    dek = None
    if encryption is not None:
        dek = encryption.dek
    undo = capture_undo_state()
    sync = capture_sync_state()
    # The notes' revision before the request: a refused change that left it and the database as
    # they were needs no reload (below).
    notes_revision = store.revision
    # A failed request never delivered its view, so the browser still shows the
    # warm view recorded before the request.
    warm_views = view_cache.capture()

    def recover() -> None:
        restore_undo_state(undo)
        restore_sync_state(sync)
        view_cache.restore(warm_views)
        # A failed save already cached its timeout: read it again from what was committed.
        reset_session_timeout_cache()
        if not (state.did_write or state.recoveries):
            return
        # Refused (rejected input: a note another view edits, a paste the search leaves out) before
        # the request changed anything (no row, no note in memory, no other database): nothing to
        # read again. Reloading the vault took seconds and held up every view (multi-view editing,
        # 2026-11-15; a refused paste took 7.3 s, 2026-12-05).
        is_unchanged = not state.changed_rows and not state.recoveries and store.revision == notes_revision
        if state.was_change_refused and is_unchanged:
            return
        recovered = False
        try:
            _reload_once_the_storage_answers(was_loaded=was_loaded, dek=dek)
            recovered = True
        finally:
            if not recovered:
                maintenance_service.enter_maintenance("Database recovery failed; restart after resolving the storage error")
                token_service.revoke_all_tokens()
                invalidate_runtime_work()
                disable_and_clear_sensitive_caches()
                clear_encryption_key()
                clear_cache()
                store.reset()

    after_request_rollback(recover)


_SECONDS_BETWEEN_RELOADS = 1


def _pause(seconds: float) -> None:
    time.sleep(seconds)


def _now() -> float:
    return time.monotonic()


def _reload_once_the_storage_answers(*, was_loaded: bool, dek: bytes | None) -> None:
    """The reload; on the hosted service, once the vault's storage answers again (2026-12-27). A
    change its storage failed had the vault read again from that same storage at once, and the
    failure of that ended every sign-in until a restart nobody would make. Everything else waits
    meanwhile, as it does while the storage hangs. After CLAIM_WAIT_LIMIT_SECONDS the process exits
    with 1, to be started again: every change it answered is saved. A storage that answers while the
    database keeps failing took this process's lock away, and it exits within seconds
    (storage_watch.py)."""
    if resolve_deployment_profile(environ=os.environ) != HOSTED_DEPLOYMENT or SafeSession._use_memory:
        reload_runtime_from_database(was_loaded=was_loaded, dek=dek)
        return
    began = _now()
    failures = DatabaseFailures(vault_folder=SafeSession._db_path.parent)
    while True:
        # Reads the claim file until the storage answers. A process replaced meanwhile ends here.
        require_claim_held_to_commit(SafeSession._db_path.parent)
        storage_away = CapturedExceptionContext(
            OSError, sqlite3.OperationalError,
            boundary="app/services/request_recovery.py:_reload_once_the_storage_answers:storage_away",
        )
        with storage_away:
            reload_runtime_from_database(was_loaded=was_loaded, dek=dek)
        error = storage_away.captured_exception
        if error is None:
            return
        if not is_storage_away(error):
            raise error
        failures.failed(error)
        seconds = _now() - began
        if seconds >= CLAIM_WAIT_LIMIT_SECONDS:
            safe_log.log_event("ERROR", "vault.reload_given_up", error_type=type(error).__name__, seconds=seconds)
            os._exit(EXIT_CLAIM_NOT_READ)
        safe_log.log_event("WARNING", "vault.reload_failed", error_type=type(error).__name__, seconds=seconds)
        _pause(_SECONDS_BETWEEN_RELOADS)


def reload_runtime_from_database(*, was_loaded: bool, dek: bytes | None) -> None:
    # Rebuild only on failure; ordinary edits do not copy the full namespace.
    view_cache.clear()
    clear_cache()
    store.reset()
    file_registry.reset()
    SafeSession.invalidate_schema_bootstrap()
    session = SafeSession()
    try:
        with SafeSession.allow_reads('request rollback recovery'):
            connection = session.connection()
            settings = fetch_settings(connection)
            encrypted = settings is not None and bool(settings['encryption_enabled'])
            set_encryption_required(encrypted)
            clear_encryption_key()
            if encrypted and dek is not None:
                set_session_dek(dek)
            bootstrap_ontology_rules_store(connection=connection)
            tab_state_store.bootstrap(connection=connection)
            ai_chat_store.bootstrap(connection=connection)
            link_title_store.reset()
            link_title_store.bootstrap(connection=connection)
            reminder_store.bootstrap(connection=connection)
            vault_time_zone_store.bootstrap(connection=connection)
            search_history_store.bootstrap(connection=connection)
            bootstrap_file_registry()
            if was_loaded and (not encrypted or dek is not None):
                ensure_rules_decrypted_and_compiled(token='')
                tab_state_store.ensure_decrypted(token='')
                ai_chat_store.ensure_decrypted(token='')
                link_title_store.ensure_decrypted(token='')
                reminder_store.ensure_decrypted(token='')
                vault_time_zone_store.ensure_decrypted(token='')
                search_history_store.ensure_decrypted(token='')
                rows = populate_cache_from_db(session, saved_searches=tab_state_store)
                store.load_from_db(None, prefetched_rows=rows)
                auth_cache_state.mark_cache_ready()
                del rows
                release_freed_memory()
            else:
                auth_cache_state.reset_cache_state()
    finally:
        session.close()
