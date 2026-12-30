from __future__ import annotations

from http import HTTPStatus
from functools import partial
from fastapi import APIRouter, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, Field, SecretStr, field_validator
from typing import Annotated, Iterator, Optional
from concurrent.futures import Future, ThreadPoolExecutor
from threading import Lock
import os
from pathlib import Path
import re
import threading
import time

from app.api.transactions import one_step_read_route, transactional_route, works_in_read_only_vault
from app.api.deps import get_db
from app.config import ACTIVE_NAMESPACE
from app.config import KDF_TIME_COST
from app.config import VERSION
from app.db.migrations import CURRENT_DATABASE_VERSION
from app.db.settings_sql import fetch_settings
from app.models.database import SafeSession
from app.services.auth_service import AuthService
from app.services.auth_service import DerivedPassword
from app.services.auth_service import migrate_restored_database_if_unlocked
from app.services.backup_service import (
    BackupFileInfo,
    create_timestamped_backup,
    restore_backup,
)
from app.process_memory import release_freed_memory
from app.services.content_cache import clear_cache, populate_cache_from_db
from app.services.exception_capture import CapturedExceptionContext
from app.services.login_rate_limit import login_rate_limiter
from app.services.maintenance_mode import maintenance_service
from app.services.namespace_switcher import build_namespace_catalog
from app.services.namespace_switcher import save_network_sharing_and_restart_changed_vaults
from app.services.namespace_switcher import build_login_namespace_catalog
from app.services.namespace_switcher import namespaces_shown_to_other_computers
from app.services.namespace_switcher import delete_namespace
from app.services.namespace_switcher import open_login_namespace
from app.services.namespace_switcher import open_or_launch_namespace
from app.services.namespace_switcher import rename_current_namespace
from app.services.namespace_switcher import save_namespace_port_profiles
from app.services.namespace_deletion_jobs import load_namespace_deletion_job
from app.services.namespace_rename_jobs import load_namespace_rename_job
from app.server_runtime import NamespaceLaunchProfile
from app.server_runtime import load_all_namespace_launch_profiles
from app.server_runtime import load_namespace_network_sharing
from app.server_runtime import save_namespace_network_sharing
from app.security.own_addresses import is_from_this_computer
from app.server_runtime import resolve_main_server_config
from app.server_runtime import resolve_namespace_directory
from app.server_runtime import resolve_namespaced_database_path
from app.server_runtime import validate_namespace
from app.services import safe_log
from app.services.request_history import RequestStep, measuring
from app.services.encryption import EncryptionService
from app.services.server_restart import restart_in_place
from app.services.tokens import environ_for_restart, token_service
from app.services.vault_access import vault_access
from app.services.ai_chat import ai_chat_store
from app.services.ai_chat_followed import chat_as_followed
from app.services.background_work import background_work
from app.services.agent.web_evidence import web_evidence_store
from app.services.agent.summary_batch_store import summary_batch_store
from app.services.agent.trace import agent_trace_store
from app.services.note_store import store as note_store
from app.services.sync import clear_all_locks
from app.services.tab_state import tab_state_store
from app.services.tag_suggestions import keep_tag_list_current
from app.services.edit_locks import EDITOR_PAGE_HEADER, edit_locks
from app.services.view_cache import view_cache
from app.services import auth_cache_state
from app.services.ontology_rules_store import ensure_rules_decrypted_and_compiled
from app.services.link_titles import link_title_store
from app.services.pdf_first_pages import pdf_first_pages
from app.services.reminders import reminder_store
from app.services.vault_time_zone import vault_time_zone_store
from app.services.search_history import search_history_store
from app.services.runtime_lock import purge_decrypted_runtime_state
from app.services.shell_session_service import shell_session_service
from app.services.root_sorting import clear_root_sort_cache
from app.services.undo_state import reset_all_undo_state
from app.services.sync import reset_state as reset_sync_state
from app.services.runtime_generation import current_generation, invalidate_runtime_work
from app.security.sensitive_cache import disable_and_clear_sensitive_caches, clear_sensitive_caches, enable_sensitive_caches
from app.services.bulk_operation import bulk_operation_guard
from app.services.diagnostics import activate_authenticated_logging
from app.services.diagnostics import deactivate_authenticated_logging
from app.services.hydration_state import hydration_state
from app.services.file_registry import file_registry
from app.services.file_storage import bootstrap_file_registry
from app.services.session_timeout_service import (
    MAX_SESSION_TIMEOUT_MINUTES,
    MIN_SESSION_TIMEOUT_MINUTES,
    get_session_timeout_minutes,
    save_session_timeout_minutes,
)
from app.security.encryption import (
    clear_encryption_key,
    set_encryption_required,
    set_session_dek,
)
from app.api.request_auth import clear_auth_cookie
from app.api.request_auth import get_request_auth_token
from app.api.request_auth import set_auth_cookie
from app.services.client_state_service import load_client_preferences
from app.services.client_state_service import load_client_state
from app.services.client_state_service import _validate_client_preferences, _validate_usage_state
from app.services.client_state_service import save_client_preferences
from app.services.client_state_service import save_command_palette_usage
from app.services.ai_credentials import clear_ai_credential_sessions, reset_ai_credentials
from app.services.input_errors import InputRejected, NamespaceInputRejected
from app.services.key_exchange_status import FIX_COMMAND, key_exchange_status
from app.deployment_profile import (
    asks_setup_code_for_first_password,
    is_hosted,
    refuse_opening_a_vault_without_a_password_on_a_server,
    refuse_opening_another_vault_before_sign_in_on_a_server,
    refuse_passwords_when_hosted,
    refuse_removing_the_password_on_a_server,
    refuse_servers_own_controls_when_hosted,
    runs_on_the_persons_computer,
)
from app.security.setup_code import SETUP_CODE_FILE_NAME, SETUP_CODE_HEADER, forget_setup_code, setup_code_matches
from app.services.link_title_retry import stop_link_title_retry


router = APIRouter(prefix="/auth", tags=["auth2"])

_PERCENT_COMPLETE = 100
# The sessions list shows at most this much of a browser's User-Agent.
_SESSION_USER_AGENT_MAX_CHARS = 100
_RESTART_AFTER_RESTORE_DELAY_SECONDS = 0.5


class LoginRequest(BaseModel):
    password: SecretStr


# --- What a browser derives from the password, sent in its place
# (docs/future-plans/browser-derives-vault-key.md). Bytes travel as lowercase hexadecimal.

class KeyLoginRequest(BaseModel):
    key: SecretStr


class DerivedPasswordRequest(BaseModel):
    auth_verifier: SecretStr
    auth_salt: str = Field(pattern=r"^[0-9a-f]*$")
    key: SecretStr
    key_salt: str = Field(pattern=r"^[0-9a-f]*$")
    time_cost: int
    memory_cost_kib: int
    parallelism: int


class KeyPasswordCreateRequest(BaseModel):
    new_password: DerivedPasswordRequest
    # As PasswordCreateRequest's.
    keeps_window_logged_in: bool


class KeyPasswordChangeRequest(BaseModel):
    current_key: SecretStr
    new_password: DerivedPasswordRequest


class KeyPasswordRemoveRequest(BaseModel):
    current_key: SecretStr


class LoginResponse(BaseModel):
    message: str
    hydration_required: bool


class SessionResponse(BaseModel):
    message: str


class ClientPreferencesResponse(BaseModel):
    preferences: dict[str, str]


class CommandPaletteUsageResponse(BaseModel):
    command_palette_usage: dict[str, dict[str, object]]


class ClientStateResponse(BaseModel):
    preferences: dict[str, str]
    command_palette_usage: dict[str, dict[str, object]]


class ClientPreferencesUpdateRequest(BaseModel):
    preferences: dict[str, str]

    @field_validator('preferences')
    @classmethod
    def validate_preferences(cls, value):
        return _validate_client_preferences(value)


class CommandPaletteUsageUpdateRequest(BaseModel):
    command_palette_usage: dict[str, dict[str, object]]

    @field_validator('command_palette_usage')
    @classmethod
    def validate_usage(cls, value):
        return _validate_usage_state(value)


class HydrationStatusResponse(BaseModel):
    status: str
    phase: str
    message: str
    processed: int
    total: int
    first_load: bool
    error: str
    overall_percent: int


class PasswordCreateRequest(BaseModel):
    password: SecretStr
    # The new vault wizard sets the password and goes on in the same window (docs/future-plans/scale-testing.md,
    # phase 2): the server logs that window in with it, as a login would, and every other
    # session ends. Add Password reloads into the login instead.
    keeps_window_logged_in: bool


class LogoutRequest(BaseModel):
    # Log Out signs out this browser or device; ticked "Sign out every device", every one, which
    # in a vault with a password locks it (multi-view editing, 2026-11-14).
    every_device: bool


class PasswordChangeRequest(BaseModel):
    current_password: SecretStr
    new_password: SecretStr


class PasswordRemoveRequest(BaseModel):
    current_password: SecretStr


class SessionTimeoutResponse(BaseModel):
    idle_timeout_minutes: int


class SessionTimeoutUpdateRequest(BaseModel):
    idle_timeout_minutes: int = Field(
        ...,
        ge=MIN_SESSION_TIMEOUT_MINUTES,
        le=MAX_SESSION_TIMEOUT_MINUTES,
    )


class BackupFileResponse(BaseModel):
    filename: str
    created_at: str
    size_bytes: int


class BackupCreateResponse(BaseModel):
    backup: BackupFileResponse
    message: str


class BackupRestoreRequest(BaseModel):
    filename: str


class BackupRestoreResponse(BaseModel):
    backup: BackupFileResponse
    message: str
    reauthentication_required: bool
    password_required: bool


class LoginNamespaceCatalogResponse(BaseModel):
    current_namespace: str
    namespaces: list[str]


class LoginNamespaceOpenRequest(BaseModel):
    namespace: str


class LoginNamespaceOpenResponse(BaseModel):
    namespace: str
    action: str
    url: str
    message: str


_hydration_executor = ThreadPoolExecutor(max_workers=1)
_hydration_lock = Lock()
_hydration_future: Future | None = None  # shockharness: ignore[STATE001] reason="read and written only under _hydration_lock"
# No hydration has started in this process yet; real generations count up from 0.
_NO_HYDRATION_GENERATION = -1
_hydration_generation = _NO_HYDRATION_GENERATION  # shockharness: ignore[STATE001] reason="read and written only under _hydration_lock"
_server_restart_lock = Lock()
_server_restart_scheduled = False  # shockharness: ignore[STATE001] reason="checked and set under _server_restart_lock"


def _active_diagnostics_namespace() -> str:
    if ACTIVE_NAMESPACE is None:
        return "default"
    if ACTIVE_NAMESPACE == "":
        raise RuntimeError("Active namespace must not be empty")
    return ACTIVE_NAMESPACE


def _reexec_server_process(*, extra_arguments: list[str], keeps_run: str | None) -> None:
    restart_in_place(
        extra_arguments=extra_arguments, environ=environ_for_restart(environ=os.environ, keeps_run=keeps_run),
    )


def _restart_arguments_for_ports(*, profile: NamespaceLaunchProfile) -> list[str]:
    """This vault's saved ports, given after its own launch arguments: argparse keeps the last
    --port it reads, so the vault comes back on them however it was started."""
    arguments = ["--port", str(profile.port)]
    if profile.https_port is not None:
        arguments.extend(["--https-port", str(profile.https_port)])
    return arguments


def _schedule_server_restart_after_restore(delay_seconds: float) -> None:
    # The views the restore signed out go to Session locked, as after a Lock (tokens.py).
    _schedule_server_restart(delay_seconds=delay_seconds, extra_arguments=[], keeps_run=token_service.run_id)


def _schedule_server_restart(*, delay_seconds: float, extra_arguments: list[str], keeps_run: str | None) -> None:
    if not isinstance(delay_seconds, float):
        raise TypeError(f"delay_seconds must be a float, got {type(delay_seconds)}")
    if delay_seconds < 0.0:
        raise ValueError(f"delay_seconds must be >= 0.0, got {delay_seconds}")

    global _server_restart_scheduled
    with _server_restart_lock:
        if _server_restart_scheduled:
            return
        _server_restart_scheduled = True

    def _restart_worker() -> None:
        time.sleep(delay_seconds)
        _reexec_server_process(extra_arguments=extra_arguments, keeps_run=keeps_run)

    restart_thread = threading.Thread(
        target=_restart_worker,
        name="auth-backup-restore-restart",
        daemon=True,
    )
    restart_thread.start()


def _namespace_target_exists(*, namespace: str) -> bool:
    namespace_directory = resolve_namespace_directory(namespace=namespace)
    namespace_database_path = resolve_namespaced_database_path(namespace=namespace)
    if namespace_directory.exists():
        return True
    if namespace_database_path.exists():
        return True
    return False


def _run_current_hydration(*, rebuild_required: bool, generation: int) -> None:
    with bulk_operation_guard.lock:
        if generation != current_generation():
            return
        _run_hydration(rebuild_required=rebuild_required)


def _run_hydration(*, rebuild_required: bool) -> None:
    hydration_state.set_phase(
        phase="database_check",
        message="Database is up to date",
        total=1,
    )
    hydration_state.update(1)
    if not rebuild_required:
        hydration_state.finish()
        return
    session = SafeSession()
    try:
        prefetched_rows = populate_cache_from_db(session, saved_searches=tab_state_store)
        session.commit()
    finally:
        session.close()

    note_store.load_from_db(None, prefetched_rows=prefetched_rows)
    auth_cache_state.mark_cache_ready()
    # Unlocking made and dropped many short-lived objects: hand their memory back.
    del prefetched_rows
    release_started = time.perf_counter()
    release_freed_memory()
    hydration_state.record_steps({"hand freed memory back": time.perf_counter() - release_started})
    hydration_state.finish()


def _on_current_hydration_done(future: Future, *, generation: int) -> None:
    with bulk_operation_guard.lock:
        if generation == current_generation():
            _on_hydration_done(future)


def _on_hydration_done(future: Future) -> None:
    if future.cancelled():
        hydration_state.fail("Hydration canceled")
        return
    error = future.exception()
    if error is not None:
        error_message = type(error).__name__
        safe_log.log_event(
            "ERROR", "hydration.failed",
            error_type=error_message,
            frames=safe_log.safe_code_frames(error.__traceback__),
        )
        hydration_state.fail(error_message)


def _start_hydration(*, first_load: bool, rebuild_required: bool) -> None:
    global _hydration_future, _hydration_generation
    with _hydration_lock:
        generation = current_generation()
        if _hydration_generation == generation and _hydration_future is not None and not _hydration_future.done():
            return
        hydration_state.begin(
            first_load=first_load,
            message="Preparing data",
        )
        _hydration_generation = generation
        _hydration_future = _hydration_executor.submit(
            _run_current_hydration,
            generation=generation,
            rebuild_required=rebuild_required,
        )
        _hydration_future.add_done_callback(partial(_on_current_hydration_done, generation=generation))


def _build_hydration_status() -> HydrationStatusResponse:
    snapshot = hydration_state.snapshot()
    if not auth_cache_state.cache_refresh_needed() and snapshot["status"] == "idle":
        snapshot["status"] = "ready"
        snapshot["phase"] = "complete"
        snapshot["message"] = "Workspace ready"
        snapshot["overall_percent"] = _PERCENT_COMPLETE
    return HydrationStatusResponse(**snapshot)


def _serialize_backup_file(backup_file: BackupFileInfo) -> BackupFileResponse:
    return BackupFileResponse(
        filename=backup_file.filename,
        created_at=backup_file.created_at,
        size_bytes=backup_file.size_bytes,
    )


def _reset_runtime_state_after_restore() -> bool:
    shell_session_service.reset()
    clear_root_sort_cache()
    disable_and_clear_sensitive_caches()
    invalidate_runtime_work()
    clear_sensitive_caches()
    ai_chat_store.reset()
    web_evidence_store.reset()
    summary_batch_store.reset()
    agent_trace_store.reset()
    reset_ai_credentials()
    view_cache.clear()
    tab_state_store.reset()
    link_title_store.reset()
    reminder_store.reset()
    vault_time_zone_store.reset()
    search_history_store.reset()
    clear_all_locks()
    token_service.revoke_all_tokens()
    token_service.forget_timed_out()
    clear_encryption_key()
    clear_cache()
    note_store.reset()
    auth_cache_state.reset_cache_state()
    file_registry.reset()
    bootstrap_file_registry()

    session = SafeSession()
    try:
        connection = session.connection()
        with SafeSession.allow_reads("auth:backup_restore:settings"):
            settings = fetch_settings(connection)
        if settings is None:
            raise RuntimeError("App settings missing after backup restore")

        password_required = bool(settings["encryption_enabled"])
        set_encryption_required(password_required)
        database_version = migrate_restored_database_if_unlocked(
            connection=connection,
            password_required=password_required,
        )

        with SafeSession.allow_reads("auth:backup_restore:runtime_stores"):
            tab_state_store.bootstrap(connection=connection)
            link_title_store.bootstrap(connection=connection)
            reminder_store.bootstrap(connection=connection)
            vault_time_zone_store.bootstrap(connection=connection)
            if not password_required or database_version == CURRENT_DATABASE_VERSION:
                search_history_store.bootstrap(connection=connection)
                ai_chat_store.bootstrap(connection=connection)
            else:
                search_history_store.reset()
                ai_chat_store.reset()

        if password_required:
            return True

        prefetched_rows = populate_cache_from_db(session, saved_searches=tab_state_store)
        note_store.load_from_db(None, prefetched_rows=prefetched_rows)
        auth_cache_state.mark_cache_ready()
        # Unlocking turns the caches of note text back on (set_encryption_key); a vault
        # without a password has no unlock, so they come back on once its notes are loaded.
        enable_sensitive_caches()
        del prefetched_rows
        release_freed_memory()
        return False
    finally:
        session.close()


def _client_info(request: Request) -> str:
    # The sessions list labels a browser that sends no User-Agent.
    user_agent = "Unknown"
    if "user-agent" in request.headers:
        user_agent = request.headers["user-agent"]
    if request.client:
        client_host = request.client.host
    else:
        client_host = "Unknown"
    return f"{user_agent[:_SESSION_USER_AGENT_MAX_CHARS]} - {client_host}"


def _login_rate_limit_key(request: Request) -> str:
    if request.client is None or request.client.host == "":
        raise RuntimeError("Login request is missing client metadata")
    return f"ip:{request.client.host}"


def _require_tab_id(
    x_metalist_tab_id: Annotated[str, Header(alias="X-Metalist-Tab-Id")],
) -> str:
    return x_metalist_tab_id


def _verify_token(
    request: Request,
    tab_id: Annotated[str, Depends(_require_tab_id)],
) -> Optional[str]:
    token = get_request_auth_token(request)
    if token is None:
        return None
    if token_service.verify_token(token):
        return token
    return None


def _require_auth(token: Annotated[Optional[str], Depends(_verify_token)]) -> str:
    if not token:
        raise HTTPException(status_code=HTTPStatus.UNAUTHORIZED, detail="Authentication required")
    return token


def _require_body_object(payload: object) -> dict[str, object]:
    if not isinstance(payload, dict):
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="Request body must be a JSON object")
    return payload


def _require_string_field(payload: dict[str, object], field_name: str) -> str:
    if field_name not in payload:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{field_name} is required")
    value = payload[field_name]
    if not isinstance(value, str):
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{field_name} must be a string")
    if value.strip() == "":
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{field_name} must not be empty")
    return value


def _require_int_field(payload: dict[str, object], field_name: str) -> int:
    if field_name not in payload:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{field_name} is required")
    value = payload[field_name]
    if not isinstance(value, int):
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{field_name} must be an integer")
    return value


def _require_bool_field(payload: dict[str, object], field_name: str) -> bool:
    if field_name not in payload:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{field_name} is required")
    value = payload[field_name]
    if not isinstance(value, bool):
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{field_name} must be true or false")
    return value


def _optional_int_field(payload: dict[str, object], field_name: str) -> int | None:
    if field_name not in payload:
        return None
    value = payload[field_name]
    if value is None:
        return None
    if not isinstance(value, int):
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{field_name} must be an integer or null")
    return value


def _require_list_field(payload: dict[str, object], field_name: str) -> list[object]:
    if field_name not in payload:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{field_name} is required")
    value = payload[field_name]
    if not isinstance(value, list):
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{field_name} must be a list")
    return value


_HEX_KEY_RE = re.compile(r"[0-9a-f]*")
_HEX_CHARACTERS_PER_BYTE = 2


def _bytes_sent_as_hex(value: str, *, what: str) -> bytes:
    """Bytes a browser sent as lowercase hexadecimal; anything else is refused without echoing it."""
    if _HEX_KEY_RE.fullmatch(value) is None or len(value) % _HEX_CHARACTERS_PER_BYTE != 0:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{what} must be lowercase hexadecimal")
    return bytes.fromhex(value)


def _derived_password_sent(payload: DerivedPasswordRequest) -> DerivedPassword:
    return DerivedPassword(
        auth_verifier=payload.auth_verifier.get_secret_value(),
        auth_salt=_bytes_sent_as_hex(payload.auth_salt, what="auth_salt"),
        key=_bytes_sent_as_hex(payload.key.get_secret_value(), what="key"),
        key_salt=_bytes_sent_as_hex(payload.key_salt, what="key_salt"),
        time_cost=payload.time_cost, memory_cost_kib=payload.memory_cost_kib, parallelism=payload.parallelism,
    )


@router.get("/key-settings")
@one_step_read_route
def key_settings(db: Annotated[SafeSession, Depends(get_db)]) -> dict[str, object]:
    """The vault's public key-derivation settings, before unlock: what a browser needs to derive
    the vault's key from its password, and what a new password must be derived with. Nothing
    here is secret (a salt makes each vault's derivation its own); it is new to serve, and
    anyone who can reach the vault's sign-in page can read it."""
    settings = AuthService(db).key_settings()
    key_salt = None
    if settings.key_salt is not None:
        key_salt = settings.key_salt.hex()
    return {
        "has_password": settings.has_password,
        "algorithm": settings.algorithm,
        "key_bytes": settings.key_bytes,
        "key_salt": key_salt,
        "key_time_cost": settings.key_time_cost,
        "memory_cost_kib": settings.memory_cost_kib,
        "parallelism": settings.parallelism,
        "new_password": {
            "time_cost": settings.new_time_cost,
            "memory_cost_kib": settings.new_memory_cost_kib,
            "parallelism": settings.new_parallelism,
            "salt_bytes": settings.new_salt_bytes,
        },
    }


def _refuse_too_many_login_attempts(rate_limit_key: str) -> None:
    allowed, retry_after_seconds = login_rate_limiter.check_allowed(rate_limit_key)
    if not allowed:
        raise HTTPException(
            status_code=HTTPStatus.TOO_MANY_REQUESTS,
            detail=f"Too many login attempts. Try again in {retry_after_seconds} seconds.",
        )


@router.post("/login/key", response_model=LoginResponse)
@transactional_route
@works_in_read_only_vault
def login_with_key(
    request: Request,
    response: Response,
    payload: KeyLoginRequest,
    db: Annotated[SafeSession, Depends(get_db)],
):
    """Sign in with the key the browser derived from the password, which stays on the device.
    The vault's data key unwrapping is the check; a wrong key counts as a wrong password."""
    rate_limit_key = _login_rate_limit_key(request)
    _refuse_too_many_login_attempts(rate_limit_key)
    auth = AuthService(db)
    if not auth.has_password():
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="No password is set. Please set a password first.")
    dek = auth.unwrap_dek_for_key(_bytes_sent_as_hex(payload.key.get_secret_value(), what="key"))
    if dek is None:
        login_rate_limiter.record_failure(rate_limit_key)
        raise HTTPException(status_code=HTTPStatus.UNAUTHORIZED, detail="Invalid password")
    return _logged_in(request=request, response=response, db=db, auth=auth, dek=dek, rate_limit_key=rate_limit_key)


@router.post("/login", response_model=LoginResponse, dependencies=[Depends(refuse_passwords_when_hosted)])
@transactional_route
@works_in_read_only_vault
def login(
    request: Request,
    response: Response,
    payload: LoginRequest,
    db: Annotated[SafeSession, Depends(get_db)],
):
    submitted_password = payload.password.get_secret_value()
    rate_limit_key = _login_rate_limit_key(request)
    _refuse_too_many_login_attempts(rate_limit_key)

    auth = AuthService(db)
    if not auth.has_password():
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="No password is set. Please set a password first.")
    if not auth.verify_password(submitted_password):
        login_rate_limiter.record_failure(rate_limit_key)
        raise HTTPException(status_code=HTTPStatus.UNAUTHORIZED, detail="Invalid password")

    dek = auth.unwrap_dek_for_password(submitted_password)
    return _logged_in(request=request, response=response, db=db, auth=auth, dek=dek, rate_limit_key=rate_limit_key)


def _logged_in(
    *, request: Request, response: Response, db: SafeSession, auth: AuthService, dek: bytes, rate_limit_key: str,
) -> LoginResponse:
    """The vault unlocked with its data key, however the sign-in proved the password."""
    migration = auth.run_authenticated_database_migrations(dek=dek)
    # An upgrade may have moved the vault's files into the catalog this process listed as empty.
    if migration.applied_versions:
        bootstrap_file_registry()
    _open_password_session(request=request, response=response, db=db, dek=dek)
    login_rate_limiter.record_success(rate_limit_key)
    return LoginResponse(
        message="Login successful",
        hydration_required=True,
    )


def _sign_in_beside_the_others(*, request: Request, response: Response, dek: bytes | None) -> bool:
    """Another browser or device signing in to a vault already open: it gets its own sign-in and
    nothing else changes; the others' undo, shell, caches and work go on (multi-view editing,
    2026-11-14). Returns whether the vault was open; the first sign-in starts the vault clean."""
    if not token_service.has_active_tokens():
        return False
    token = token_service.create_token(_client_info(request), dek=dek)
    set_auth_cookie(request=request, response=response, token=token)
    return True


def _open_password_session(*, request: Request, response: Response, db: SafeSession, dek: bytes) -> None:
    """Log this window in with the vault's key (dek, unlocked by its password): the runtime
    state starts clean, and the window gets a session cookie; the notes are then hydrated
    (POST /hydrate). Login, and setting a password that keeps the window logged in. A vault
    another device has open only gains this sign-in."""
    if _sign_in_beside_the_others(request=request, response=response, dek=dek):
        return
    set_session_dek(dek)
    with SafeSession.allow_reads("auth:search_history_post_migration"):
        search_history_store.bootstrap(connection=db.connection())
        # Read once the vault is upgraded (a restore or startup left it unread before).
        ai_chat_store.bootstrap_if_reset(connection=db.connection())
    activate_authenticated_logging(
        namespace=_active_diagnostics_namespace(),
        dek=dek,
    )
    ensure_rules_decrypted_and_compiled(token="")
    tab_state_store.ensure_decrypted(token="")
    ai_chat_store.ensure_decrypted(token="")
    link_title_store.ensure_decrypted(token="")
    reminder_store.ensure_decrypted(token="")
    vault_time_zone_store.ensure_decrypted(token="")
    search_history_store.ensure_decrypted(token="")

    invalidate_runtime_work()
    clear_sensitive_caches()
    web_evidence_store.reset()
    summary_batch_store.reset()
    agent_trace_store.reset()
    reset_ai_credentials()
    view_cache.clear()
    reset_all_undo_state()
    reset_sync_state()
    edit_locks.reset()
    shell_session_service.reset()
    token = token_service.create_token(_client_info(request), dek=dek)
    set_auth_cookie(request=request, response=response, token=token)
    clear_all_locks()


@router.post("/logout")
@transactional_route
@works_in_read_only_vault
def logout(
    response: Response,
    payload: LogoutRequest,
    token: Annotated[str, Depends(_require_auth)],
):
    """Signs out this browser or device (every tab of it shares the sign-in), or every device.
    The vault stays open while another device is signed in; the last sign-in's end locks it, as
    every logout did while there was only one (multi-view editing, 2026-11-14)."""
    # The AI's working state is the vault's (step 5): it goes when the last sign-in ends, below.
    session_key = token_service.get_session_key(token)
    if payload.every_device:
        token_service.revoke_all_tokens()
        edit_locks.reset()
    else:
        token_service.revoke_token(token)
        # This browser's views let go of what they edit; the other devices keep theirs.
        edit_locks.forget_browsers(tokens=[token])
    clear_auth_cookie(response=response)
    if token_service.has_active_tokens():
        return {"message": "Logout successful"}
    web_evidence_store.clear_session(session_key=session_key)
    summary_batch_store.clear_session(session_key=session_key)
    agent_trace_store.clear_session(session_key=session_key)
    clear_ai_credential_sessions(session_key=session_key)
    shell_session_service.reset()
    # Lock and login end a retry through the runtime generation; a passwordless
    # logout does not change it, so stop the retry here.
    stop_link_title_retry()
    view_cache.clear()
    reset_all_undo_state()
    reset_sync_state()
    edit_locks.reset()
    if not purge_decrypted_runtime_state():
        clear_all_locks()
        clear_encryption_key()
    deactivate_authenticated_logging()
    return {"message": "Logout successful"}


# Not on the hosted service: its backups, and the restart a restore ends in, are the operator's.
@router.post("/backup/create", response_model=BackupCreateResponse, dependencies=[Depends(refuse_servers_own_controls_when_hosted)])
@transactional_route
def create_backup(token: Annotated[str, Depends(_require_auth)]):
    backup_file = create_timestamped_backup()
    return BackupCreateResponse(
        backup=_serialize_backup_file(backup_file),
        message="Backup created successfully",
    )


@router.post("/backup/restore", response_model=BackupRestoreResponse, dependencies=[Depends(refuse_servers_own_controls_when_hosted)])
@transactional_route
def restore_from_backup(
    payload: BackupRestoreRequest,
    token: Annotated[str, Depends(_require_auth)],
):
    # A restore keeps whether the vault is shared on the network, as a restore from a folder
    # does (backups.py): this computer's choice, not the backup's. A test run has no vault.
    shared_on_network = None
    if ACTIVE_NAMESPACE is not None:
        shared_on_network = load_namespace_network_sharing(namespace=ACTIVE_NAMESPACE)
    maintenance_service.enter_maintenance("Restoring backup")
    try:
        backup_file = restore_backup(payload.filename)
        if ACTIVE_NAMESPACE is not None:
            assert shared_on_network is not None
            save_namespace_network_sharing(namespace=ACTIVE_NAMESPACE, shared=shared_on_network)
        password_required = _reset_runtime_state_after_restore()
        deactivate_authenticated_logging()
    finally:
        maintenance_service.exit_maintenance()

    _schedule_server_restart_after_restore(delay_seconds=_RESTART_AFTER_RESTORE_DELAY_SECONDS)

    return BackupRestoreResponse(
        backup=_serialize_backup_file(backup_file),
        message="Backup restored successfully",
        reauthentication_required=True,
        password_required=password_required,
    )


@router.post("/session", response_model=SessionResponse, dependencies=[Depends(refuse_opening_a_vault_without_a_password_on_a_server)])
@transactional_route
@works_in_read_only_vault
def create_passwordless_session(
    request: Request,
    response: Response,
    db: Annotated[SafeSession, Depends(get_db)],
):
    auth = AuthService(db)
    if auth.has_password():
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="Password is set. Use /login instead.")
    if _sign_in_beside_the_others(request=request, response=response, dek=None):
        return SessionResponse(message="Session established")

    invalidate_runtime_work()
    clear_sensitive_caches()
    web_evidence_store.reset()
    summary_batch_store.reset()
    agent_trace_store.reset()
    reset_ai_credentials()
    view_cache.clear()
    reset_all_undo_state()
    reset_sync_state()
    edit_locks.reset()
    shell_session_service.reset()
    token = token_service.create_token(_client_info(request), dek=None)
    set_auth_cookie(request=request, response=response, token=token)
    clear_all_locks()
    return SessionResponse(message="Session established")


def _status_database(
    request: Request, token: Annotated[Optional[str], Depends(_verify_token)],
) -> Iterator[SafeSession | None]:
    """A signed-in workspace polls only the in-memory revisions. A lost session
    needs the full answer, including has_password, to sign back in after a restart."""
    # Only the workspace heartbeat supplies Editing, including an empty value
    # while browsing. This also covers pages open across a server upgrade.
    if token is not None and "x-metalist-editing" in request.headers:
        yield None
        return
    yield from get_db()


@router.get("/status")
@one_step_read_route
def auth_status(
    request: Request,
    db: Annotated[SafeSession | None, Depends(_status_database)],
    token: Annotated[Optional[str], Depends(_verify_token)],
):
    # The view asking: what every view shares is counted as that view sees it (its own search lock
    # is no news to it). The login page asks before it is a view; nobody types a search for it.
    asking_view_id = ""
    if "x-metalist-tab-id" in request.headers:
        asking_view_id = request.headers["x-metalist-tab-id"]
    # A view's status check says what it edits (multi-view step 4): it keeps or takes that root,
    # and hears when another view has taken it over.
    edit_lock: dict[str, object] = {}
    if token is not None and "x-metalist-editing" in request.headers:
        view_id = request.headers["x-metalist-tab-id"]
        user_agent = ""
        if "user-agent" in request.headers:
            user_agent = request.headers["user-agent"]
        edit_locks.heard_from(view_id=view_id, token=token, user_agent=user_agent)
        page_id = ""
        if EDITOR_PAGE_HEADER in request.headers:
            page_id = request.headers[EDITOR_PAGE_HEADER]
        edit_lock = edit_locks.sync_editing(
            view_id=view_id, note_id=request.headers["x-metalist-editing"], tells_taken=True, page_id=page_id,
        )
    # An open view's check: the tag list its tag bars will ask for is worked out ahead of them
    # (nothing is done for a vault still locked, or while nothing changed).
    if asking_view_id != "":
        with measuring(RequestStep.STATUS_INDEX):
            keep_tag_list_current()
    with measuring(RequestStep.STATUS_REVISIONS):
        status = _view_status(asking_view_id, edit_lock, authenticated=token is not None)
        if token is not None and "x-metalist-editing" in request.headers:
            status.update(_beside_the_notes(asking_view_id))
    # Why a page is signed out: timed out, it keeps its unsaved text for the login (auth.js).
    status["sign_in_timed_out"] = token is None and _has_timed_out(request)
    if db is not None:
        with measuring(RequestStep.STATUS_SETTINGS):
            status.update(_full_status_fields(db, token))
    return status


def _has_timed_out(request: Request) -> bool:
    sent_token = get_request_auth_token(request)
    return sent_token is not None and token_service.has_timed_out(sent_token)


def _view_status(asking_view_id: str, edit_lock: dict[str, object], *, authenticated: bool) -> dict[str, object]:
    return {
        "authenticated": authenticated,
        # This server process's run: a new one means a sign-in was lost to a restart (auth.js).
        "server_run_id": token_service.run_id,
        # Whether the vault takes changes, as this run was started: a page open across a restart
        # hears it here, without a reload (a hosted account's state changed; vault_access.py).
        "vault_access": vault_access().access,
        "link_title_revision": link_title_store.get_revision(),
        # A PDF's first page drawn in the background: its galleries are drawn again.
        "first_page_revision": pdf_first_pages.revision(),
        # Any change to the notes, from any tab or computer: an open Password Audit updates.
        "notes_revision": note_store.revision,
        # The search contexts every view shares changed (another tab, the phone): each view takes
        # them again (multi-view editing step 3).
        "search_contexts_revision": tab_state_store.shared_revision(view_id=asking_view_id),
        # Notes and searches being edited in a view: the others show markers (multi-view step 4).
        "edit_locks_revision": edit_locks.revision(view_id=asking_view_id),
        "edit_lock": edit_lock,
    }


def _beside_the_notes(asking_view_id: str) -> dict[str, object]:
    """What else an open view follows every second, in the one answer: the work the server does
    beside the user's, and the AI conversation (hosted-search-stall.md, "One status check a
    second"). A view whose vault is just being unlocked hears of the conversation at a later check."""
    beside: dict[str, object] = {"background_work": background_work.snapshot()}
    if ai_chat_store.can_be_read():
        beside["ai_chat"] = chat_as_followed(view_id=asking_view_id)
    return beside


def _full_status_fields(db: SafeSession, token: str | None) -> dict[str, object]:
    auth = AuthService(db)
    settings = auth.get_settings()
    database_user_version_row = db.connection().execute("PRAGMA user_version").fetchone()
    if database_user_version_row is None:
        raise RuntimeError("Database user_version PRAGMA returned no row")
    database_user_version = database_user_version_row[0]
    if not isinstance(database_user_version, int) or database_user_version < 0:
        raise RuntimeError(f"Invalid database user_version: {database_user_version!r}")
    client_preferences: dict[str, str] = {}
    if not bool(settings and settings.encryption_enabled):
        client_preferences = load_client_preferences(token="")
    elif token is not None:
        client_preferences = load_client_preferences(token=token)
    return {
        "version": VERSION,
        "database_user_version": database_user_version,
        # The next login backs up and upgrades this database (the login screen says so).
        "database_upgrade_pending": database_user_version < CURRENT_DATABASE_VERSION,
        # Same answer as AuthService.has_password(), from the row already read.
        "has_password": settings is not None and bool(settings.encryption_enabled),
        "encryption_enabled": settings.encryption_enabled if settings else False,
        "encryption_algorithm": settings.encryption_algorithm if settings else None,
        "vault_version": settings.vault_version if settings else None,
        "kdf_algorithm": settings.kdf_algorithm if settings else None,
        "kdf_memory_cost_kib": settings.kdf_memory_cost_kib if settings else None,
        "kdf_parallelism": settings.kdf_parallelism if settings else None,
        "cache_ready": not auth_cache_state.cache_refresh_needed(),
        "namespace": ACTIVE_NAMESPACE,
        "client_preferences": client_preferences,
        "key_exchange": _key_exchange_shown(authenticated=token is not None),
    }


def _key_exchange_shown(*, authenticated: bool) -> dict[str, object] | None:
    """Version Info's TLS rows (post-quantum-key-exchange.md, section 6): the OpenSSL version and
    whether this install's connections use post-quantum key exchange, with how to fix it when
    they don't. On a server they are told only to someone signed in; before sign-in the route
    answers as before them (None)."""
    if not runs_on_the_persons_computer() and not authenticated:
        return None
    status = key_exchange_status()
    return {"openssl_version": status.openssl_version, "uses_post_quantum": status.uses_post_quantum, "fix_command": FIX_COMMAND}


@router.get("/client-state", response_model=ClientStateResponse)
@one_step_read_route
def get_client_state(token: Annotated[str, Depends(_require_auth)]):
    payload = load_client_state(token=token)
    return ClientStateResponse(**payload)


@router.put("/client-state/preferences", response_model=ClientPreferencesResponse)
@transactional_route
@works_in_read_only_vault
def put_client_preferences(
    payload: ClientPreferencesUpdateRequest,
    token: Annotated[str, Depends(_require_auth)],
):
    normalized = save_client_preferences(preferences=payload.preferences, token=token)
    return ClientPreferencesResponse(preferences=normalized)


@router.put("/client-state/command-palette-usage", response_model=CommandPaletteUsageResponse)
@transactional_route
@works_in_read_only_vault
def put_command_palette_usage(
    payload: CommandPaletteUsageUpdateRequest,
    token: Annotated[str, Depends(_require_auth)],
):
    normalized = save_command_palette_usage(
        usage_state=payload.command_palette_usage,
        token=token,
    )
    return CommandPaletteUsageResponse(command_palette_usage=normalized)


def _is_from_this_computer(request: Request) -> bool:
    client_host = None
    if request.client is not None:
        client_host = request.client.host
    return is_from_this_computer(client_host=client_host)


def require_vaults_shown_to_requester(*, request: Request, namespaces: list[str]) -> None:
    """Another computer may name only the vault it is in and the vaults shared on the network
    (namespaces_shown_to_other_computers); the refusal reads the same whether the vault is not
    shared or does not exist, so it leaves no trace of a vault that is not shared."""
    if _is_from_this_computer(request):
        return
    shown = _namespaces_shown_to_other_computers_here()
    for namespace in namespaces:
        if namespace not in shown:
            raise HTTPException(
                status_code=HTTPStatus.BAD_REQUEST,
                detail=f"{namespace} is not a vault shared on the network. Open it on the computer MetaList runs on.",
            )


def namespaces_shown_to_requester(request: Request) -> frozenset[str] | None:
    """None when the request came from this computer, which sees every vault. On the hosted
    service a container runs one vault and nobody sits at it: every requester sees that vault alone."""
    if not is_hosted() and _is_from_this_computer(request):
        return None
    return _namespaces_shown_to_other_computers_here()


def namespaces_shown_before_sign_in(request: Request) -> frozenset[str] | None:
    """What the sign-in screen may name. On a server, the one vault whose address was opened,
    wherever the request came from (deployment-profiles.md §3 item 3, 2026-12-02): a list of
    vault names is for someone signed in. On the person's own computer, as for any requester."""
    if runs_on_the_persons_computer():
        return namespaces_shown_to_requester(request)
    if ACTIVE_NAMESPACE is None:
        raise RuntimeError("Only a vault's server answers the sign-in screen")
    return frozenset({ACTIVE_NAMESPACE})


def _namespaces_shown_to_other_computers_here() -> frozenset[str]:
    if ACTIVE_NAMESPACE is None:
        raise RuntimeError("Only a vault's server answers another computer")
    return namespaces_shown_to_other_computers(current_namespace=ACTIVE_NAMESPACE)


def _entries_named(entries: object, shown: frozenset[str]) -> list[dict[str, object]]:
    if not isinstance(entries, list):
        raise RuntimeError("Namespace catalog entries must be a list")
    kept: list[dict[str, object]] = []
    for entry in entries:
        if not isinstance(entry, dict):
            raise RuntimeError("Namespace catalog entry must be an object")
        if entry["namespace"] in shown:
            kept.append(entry)
    return kept


@router.get("/login-namespaces", response_model=LoginNamespaceCatalogResponse)
@one_step_read_route
def login_namespace_catalog(request: Request):
    payload = build_login_namespace_catalog(current_namespace=ACTIVE_NAMESPACE)
    shown = namespaces_shown_before_sign_in(request)
    if shown is not None:
        names = payload["namespaces"]
        if not isinstance(names, list):
            raise RuntimeError("Login namespace catalog must list names")
        payload["namespaces"] = [namespace for namespace in names if namespace in shown]
    return LoginNamespaceCatalogResponse(**payload)


@router.post(
    "/login-namespaces/open", response_model=LoginNamespaceOpenResponse,
    dependencies=[Depends(refuse_servers_own_controls_when_hosted), Depends(refuse_opening_another_vault_before_sign_in_on_a_server)],
)
@transactional_route
def open_login_namespace_route(payload: LoginNamespaceOpenRequest, request: Request):
    require_vaults_shown_to_requester(request=request, namespaces=[payload.namespace])
    launch_capture = CapturedExceptionContext(NamespaceInputRejected, FileNotFoundError, boundary='app/api/routes/auth.py:open_login_namespace_route:launch_capture')
    result = None
    with launch_capture:
        result = open_login_namespace(
            environ=os.environ,
            current_namespace=ACTIVE_NAMESPACE,
            namespace=payload.namespace,
        )
    if launch_capture.captured_exception is not None:
        exc = launch_capture.captured_exception
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    if result is None:
        raise RuntimeError("Namespace login open did not return a result")
    return LoginNamespaceOpenResponse(
        namespace=result.namespace,
        action=result.action,
        url=result.url,
        message=result.message,
    )


# Not on the hosted service: the list names every vault's ports, and a container runs one vault.
@router.get("/namespaces", dependencies=[Depends(refuse_servers_own_controls_when_hosted)])
@one_step_read_route
def namespace_catalog(request: Request, token: Annotated[str, Depends(_require_auth)]):
    catalog = build_namespace_catalog(
        environ=os.environ,
        current_namespace=ACTIVE_NAMESPACE,
    )
    shown = namespaces_shown_to_requester(request)
    if shown is not None:
        catalog["namespaces"] = _entries_named(catalog["namespaces"], shown)
        catalog["reserved_ports"] = _entries_named(catalog["reserved_ports"], shown)
    return catalog


@router.post("/namespaces/open", dependencies=[Depends(refuse_servers_own_controls_when_hosted)])
@transactional_route
def open_namespace(
    payload: dict[str, object],
    request: Request,
    token: Annotated[str, Depends(_require_auth)],
):
    body = _require_body_object(payload)
    namespace = _require_string_field(body, "namespace")
    require_vaults_shown_to_requester(request=request, namespaces=[namespace])
    port = _require_int_field(body, "port")
    https_port = _optional_int_field(body, "https_port")
    launch_capture = CapturedExceptionContext(NamespaceInputRejected, FileNotFoundError, boundary='app/api/routes/auth.py:open_namespace:launch_capture')
    result = None
    with launch_capture:
        result = open_or_launch_namespace(
            environ=os.environ,
            current_namespace=ACTIVE_NAMESPACE,
            namespace=namespace,
            port=port,
            https_port=https_port,
        )
    if launch_capture.captured_exception is not None:
        exc = launch_capture.captured_exception
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    if result is None:
        raise RuntimeError("Namespace launch did not return a result")
    return {
        "namespace": result.namespace,
        "action": result.action,
        "url": result.url,
        "saved_profile": {
            "namespace": result.saved_profile.namespace,
            "port": result.saved_profile.port,
            "https_port": result.saved_profile.https_port,
        },
        "saved_for_next_launch": result.saved_for_next_launch,
        "message": result.message,
    }


# Not on the hosted service: its vaults' ports and sharing are the operator's (deployment-profiles.md §4).
@router.post("/namespaces/ports", dependencies=[Depends(refuse_servers_own_controls_when_hosted)])
@transactional_route
def save_namespace_ports(
    payload: dict[str, object],
    request: Request,
    token: Annotated[str, Depends(_require_auth)],
):
    body = _require_body_object(payload)
    raw_profiles = _require_list_field(body, "profiles")
    saved_profiles = {
        profile.namespace: profile
        for profile in load_all_namespace_launch_profiles()
    }
    requested_profiles: list[NamespaceLaunchProfile] = []
    requested_sharing: dict[str, bool] = {}
    require_vaults_shown_to_requester(request=request, namespaces=[
        _require_string_field(raw_profile, "namespace") for raw_profile in raw_profiles if isinstance(raw_profile, dict)
    ])
    for raw_profile in raw_profiles:
        if not isinstance(raw_profile, dict):
            raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="profiles entries must be objects")
        namespace = _require_string_field(raw_profile, "namespace")
        port = _require_int_field(raw_profile, "port")
        https_port = _optional_int_field(raw_profile, "https_port")
        requested_sharing[namespace] = _require_bool_field(raw_profile, "shared_on_network")
        # A namespace never launched or configured has no saved profile.
        legacy_mcp_port = None
        if namespace in saved_profiles:
            legacy_mcp_port = saved_profiles[namespace].mcp_port
        requested_profiles.append(
            NamespaceLaunchProfile(
                namespace=namespace,
                port=port,
                https_port=https_port,
                mcp_port=legacy_mcp_port,
            )
        )

    save_capture = CapturedExceptionContext(NamespaceInputRejected, FileNotFoundError, boundary='app/api/routes/auth.py:save_namespace_ports:save_capture')
    result = None
    with save_capture:
        result = save_namespace_port_profiles(
            environ=os.environ,
            current_namespace=ACTIVE_NAMESPACE,
            requested_profiles=requested_profiles,
        )
    if save_capture.captured_exception is not None:
        exc = save_capture.captured_exception
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    if result is None:
        raise RuntimeError("Namespace ports save did not return a result")
    # Where this server listens now: the page moves to the new address once it is back.
    running_config = resolve_main_server_config(environ=os.environ)
    listening_change = save_network_sharing_and_restart_changed_vaults(
        environ=os.environ,
        current_namespace=ACTIVE_NAMESPACE,
        requested_sharing=requested_sharing,
        profiles_before_save=saved_profiles,
        saved_profiles=result.saved_profiles,
    )
    if listening_change.restarts_current:
        current_profiles = [profile for profile in result.saved_profiles if profile.namespace == ACTIVE_NAMESPACE]
        if len(current_profiles) != 1:
            raise RuntimeError(f"The saved ports must include this vault, {ACTIVE_NAMESPACE}, once")
        # After this answer is sent; the page moves once the server is back (namespace-modals.js).
        _schedule_server_restart(
            delay_seconds=_RESTART_AFTER_RESTORE_DELAY_SECONDS,
            extra_arguments=_restart_arguments_for_ports(profile=current_profiles[0]),
            keeps_run=None,
        )
    return {
        "profiles": [
            {
                "namespace": profile.namespace,
                "port": profile.port,
                "https_port": profile.https_port,
                "shared_on_network": requested_sharing[profile.namespace],
            }
            for profile in result.saved_profiles
        ],
        "restarted_namespaces": listening_change.restarted_namespaces,
        "restarts_current": listening_change.restarts_current,
        "running_ports": {"port": running_config.port, "https_port": running_config.https_port},
        "message": result.message,
    }


def _delete_namespace_from_body(*, body: dict[str, object], target_namespace: str) -> dict[str, object]:
    normalized_target_namespace = validate_namespace(namespace=target_namespace)
    confirmed_namespace = _require_string_field(body, "confirmed_namespace")
    redirect_namespace = _require_string_field(body, "redirect_namespace")

    delete_capture = CapturedExceptionContext(NamespaceInputRejected, FileNotFoundError, boundary='app/api/routes/auth.py:_delete_namespace_from_body:delete_capture')
    result = None
    with delete_capture:
        result = delete_namespace(
            environ=os.environ,
            current_namespace=ACTIVE_NAMESPACE,
            target_namespace=normalized_target_namespace,
            confirmed_namespace=confirmed_namespace,
            redirect_namespace=redirect_namespace,
        )
    if delete_capture.captured_exception is not None:
        exc = delete_capture.captured_exception
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    if result is None:
        raise RuntimeError("Namespace deletion did not return a result")

    return {
        "deleted_namespace": result.deleted_namespace,
        "redirect_url": result.redirect_url,
        "delete_job_id": result.delete_job_id,
        "active_namespace_deleted": result.active_namespace_deleted,
        "message": result.message,
    }


@router.post("/namespaces/delete/preflight", dependencies=[Depends(refuse_servers_own_controls_when_hosted)])
@transactional_route
def namespace_delete_preflight(
    payload: dict[str, object],
    request: Request,
    token: Annotated[str, Depends(_require_auth)],
):
    body = _require_body_object(payload)
    target_namespace = validate_namespace(
        namespace=_require_string_field(body, "target_namespace"),
    )
    require_vaults_shown_to_requester(request=request, namespaces=[target_namespace])
    shown = namespaces_shown_to_requester(request)
    target_exists = _namespace_target_exists(namespace=target_namespace)
    catalog = build_namespace_catalog(
        environ=os.environ,
        current_namespace=ACTIVE_NAMESPACE,
    )
    raw_namespaces = catalog["namespaces"]
    if not isinstance(raw_namespaces, list):
        raise RuntimeError("Namespace catalog missing namespaces")
    redirect_namespaces: list[str] = []
    for raw_entry in raw_namespaces:
        if not isinstance(raw_entry, dict):
            raise RuntimeError("Namespace catalog entry must be an object")
        namespace = raw_entry["namespace"]
        if not isinstance(namespace, str) or namespace == "":
            raise RuntimeError("Namespace catalog entry missing namespace")
        if namespace != target_namespace and (shown is None or namespace in shown):
            redirect_namespaces.append(namespace)
    redirect_namespaces.sort()
    recreates_default = target_namespace == ACTIVE_NAMESPACE and len(redirect_namespaces) == 0
    if recreates_default:
        redirect_namespaces.append("default")
    return {
        "target_namespace": target_namespace,
        "target_exists": target_exists,
        "is_current_namespace": target_namespace == ACTIVE_NAMESPACE,
        "redirect_namespaces": redirect_namespaces,
        "recreates_default": recreates_default,
    }


@router.post("/namespaces/delete", dependencies=[Depends(refuse_servers_own_controls_when_hosted)])
@transactional_route
def delete_named_namespace(
    payload: dict[str, object],
    request: Request,
    token: Annotated[str, Depends(_require_auth)],
):
    body = _require_body_object(payload)
    target_namespace = _require_string_field(body, "target_namespace")
    require_vaults_shown_to_requester(
        request=request, namespaces=[target_namespace, _require_string_field(body, "redirect_namespace")],
    )
    return _delete_namespace_from_body(
        body=body,
        target_namespace=target_namespace,
    )


@router.post("/namespaces/delete-current", dependencies=[Depends(refuse_servers_own_controls_when_hosted)])
@transactional_route
def delete_active_namespace(
    payload: dict[str, object],
    request: Request,
    token: Annotated[str, Depends(_require_auth)],
):
    body = _require_body_object(payload)
    require_vaults_shown_to_requester(request=request, namespaces=[_require_string_field(body, "redirect_namespace")])
    return _delete_namespace_from_body(
        body=body,
        target_namespace=ACTIVE_NAMESPACE,
    )


@router.post("/namespaces/rename-current", dependencies=[Depends(refuse_servers_own_controls_when_hosted)])
@transactional_route
def rename_active_namespace(
    payload: dict[str, object],
    token: Annotated[str, Depends(_require_auth)],
):
    body = _require_body_object(payload)
    target_namespace = _require_string_field(body, "target_namespace")
    rename_capture = CapturedExceptionContext(NamespaceInputRejected, FileNotFoundError, boundary='app/api/routes/auth.py:rename_active_namespace:rename_capture')
    result = None
    with rename_capture:
        result = rename_current_namespace(
            environ=os.environ,
            current_namespace=ACTIVE_NAMESPACE,
            target_namespace=target_namespace,
        )
    if rename_capture.captured_exception is not None:
        exc = rename_capture.captured_exception
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    if result is None:
        raise RuntimeError("Namespace rename did not return a result")
    return {
        "source_namespace": result.source_namespace,
        "target_namespace": result.target_namespace,
        "redirect_url": result.redirect_url,
        "rename_job_id": result.rename_job_id,
        "message": result.message,
    }


@router.get("/namespaces/delete-jobs/{job_id}")
@one_step_read_route
def namespace_delete_job_status(
    job_id: str,
):
    job_record_capture = CapturedExceptionContext(NamespaceInputRejected, FileNotFoundError, boundary='app/api/routes/auth.py:namespace_delete_job_status:job_record_capture')
    job_record: dict[str, object] | None = None
    with job_record_capture:
        job_record = load_namespace_deletion_job(job_id=job_id)
    if job_record_capture.captured_exception is not None:
        exc = job_record_capture.captured_exception
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    if job_record is None:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail=f"Vault deletion job not found: {job_id}")
    return job_record


@router.get("/namespaces/rename-jobs/{job_id}")
@one_step_read_route
def namespace_rename_job_status(job_id: str):
    job_record_capture = CapturedExceptionContext(NamespaceInputRejected, FileNotFoundError, boundary='app/api/routes/auth.py:namespace_rename_job_status:job_record_capture')
    job_record: dict[str, object] | None = None
    with job_record_capture:
        job_record = load_namespace_rename_job(job_id=job_id)
    if job_record_capture.captured_exception is not None:
        exc = job_record_capture.captured_exception
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    if job_record is None:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail=f"Vault rename job not found: {job_id}")
    return job_record


@router.post("/hydrate", response_model=HydrationStatusResponse)
@transactional_route
@works_in_read_only_vault
def hydrate_cache(
    db: Annotated[SafeSession, Depends(get_db)],
    token: Annotated[str, Depends(_require_auth)],
):
    auth = AuthService(db)
    if not auth.has_password():
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="Hydration is only required when a password is set.")

    needs_hydration = auth_cache_state.cache_refresh_needed()
    if not note_store.loaded:
        needs_hydration = True

    _start_hydration(
        first_load=auth_cache_state.cache_refresh_needed(),
        rebuild_required=needs_hydration,
    )

    return _build_hydration_status()


@router.get("/workspace-ready")
@one_step_read_route
def workspace_ready(token: Annotated[str, Depends(_require_auth)]) -> dict[str, str]:
    """The page has finished starting: caches built ahead of use may start."""
    del token
    auth_cache_state.page_is_ready()
    return {"status": "success"}


@router.get("/hydration-status", response_model=HydrationStatusResponse)
@one_step_read_route
def hydration_status(token: Annotated[str, Depends(_require_auth)]):
    return _build_hydration_status()


@router.post("/settings/password/create/key")
@transactional_route
@works_in_read_only_vault
def create_password_from_browser(
    request: Request,
    response: Response,
    payload: KeyPasswordCreateRequest,
    db: Annotated[SafeSession, Depends(get_db)],
):
    """Set the vault's first password from what the browser derived from it."""
    auth = AuthService(db)
    if auth.has_password():
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="Password already exists. Use change endpoint instead.")
    _require_setup_code(request)
    success, message = auth.set_derived_password(_derived_password_sent(payload.new_password))
    return _password_created(
        request=request, response=response, db=db, auth=auth, success=success, message=message,
        keeps_window_logged_in=payload.keeps_window_logged_in,
    )


@router.post("/settings/password/create", dependencies=[Depends(refuse_passwords_when_hosted)])
@transactional_route
@works_in_read_only_vault
def create_password(
    request: Request,
    response: Response,
    payload: PasswordCreateRequest,
    db: Annotated[SafeSession, Depends(get_db)],
):
    auth = AuthService(db)
    if auth.has_password():
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="Password already exists. Use change endpoint instead.")
    _require_setup_code(request)
    password = payload.password.get_secret_value()
    success, message = auth.set_password(password, KDF_TIME_COST)
    return _password_created(
        request=request, response=response, db=db, auth=auth, success=success, message=message,
        keeps_window_logged_in=payload.keeps_window_logged_in,
    )


def _vault_folder() -> Path:
    return Path(SafeSession._db_path).parent


def _require_setup_code(request: Request) -> None:
    """On a person's own server a vault's first password also takes the one-time code MetaList
    printed where it started (deployment-profiles.md §3 item 1; app/security/setup_code.py)."""
    if not asks_setup_code_for_first_password():
        return
    if SETUP_CODE_HEADER not in request.headers:
        raise InputRejected("Enter the setup code MetaList printed when it started")
    if not setup_code_matches(vault_folder=_vault_folder(), typed=request.headers[SETUP_CODE_HEADER]):
        raise InputRejected(
            f"That setup code doesn't match. It is in {SETUP_CODE_FILE_NAME} in the vault's folder on the server."
        )


def _password_created(
    *, request: Request, response: Response, db: SafeSession, auth: AuthService, success: bool, message: str,
    keeps_window_logged_in: bool,
) -> dict[str, object]:
    if not success:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=message)
    # The vault has its password: the setup code has done its work.
    if asks_setup_code_for_first_password():
        forget_setup_code(_vault_folder())
    token_service.revoke_all_tokens()
    invalidate_runtime_work()
    clear_sensitive_caches()
    web_evidence_store.reset()
    summary_batch_store.reset()
    agent_trace_store.reset()
    reset_ai_credentials()
    clear_all_locks()
    if keeps_window_logged_in:
        # The key the password was just set with (the database, read in this request, still
        # shows the vault as it was before).
        dek = auth.encryption.dek
        assert isinstance(dek, bytes), "setting a password leaves its key active"
        _open_password_session(request=request, response=response, db=db, dek=dek)
    return {"message": message, "hydrationRequired": keeps_window_logged_in}


@router.put("/settings/password/change/key")
@transactional_route
@works_in_read_only_vault
def change_password_from_browser(
    payload: KeyPasswordChangeRequest,
    db: Annotated[SafeSession, Depends(get_db)],
    token: Annotated[str, Depends(_require_auth)],
):
    """Change the password from what the browser derived: the current one's key, the new one's
    verifier and key."""
    success, message = AuthService(db).change_derived_password(
        current_key=_bytes_sent_as_hex(payload.current_key.get_secret_value(), what="current_key"),
        new=_derived_password_sent(payload.new_password),
    )
    return _password_changed(token=token, success=success, message=message)


@router.put("/settings/password/change", dependencies=[Depends(refuse_passwords_when_hosted)])
@transactional_route
@works_in_read_only_vault
def change_password(
    payload: PasswordChangeRequest,
    db: Annotated[SafeSession, Depends(get_db)],
    token: Annotated[str, Depends(_require_auth)],
):
    auth = AuthService(db)
    success, message = auth.change_password(
        payload.current_password.get_secret_value(),
        payload.new_password.get_secret_value(),
        KDF_TIME_COST,
    )
    return _password_changed(token=token, success=success, message=message)


def _password_changed(*, token: str, success: bool, message: str) -> dict[str, object]:
    if not success:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=message)
    # The device it was changed on stays signed in; every other is signed out: a common reason to
    # change it is suspecting someone else has it (multi-view editing §9, 2026-10-27).
    token_service.revoke_all_tokens_except(token)
    edit_locks.forget_all_but(token=token)
    invalidate_runtime_work()
    clear_sensitive_caches()
    web_evidence_store.reset()
    summary_batch_store.reset()
    agent_trace_store.reset()
    reset_ai_credentials()
    clear_all_locks()
    return {"message": message}


@router.delete("/settings/password/remove/key", dependencies=[Depends(refuse_removing_the_password_on_a_server)])
@transactional_route
def remove_password_from_browser(
    payload: KeyPasswordRemoveRequest,
    db: Annotated[SafeSession, Depends(get_db)],
    token: Annotated[str, Depends(_require_auth)],
):
    """Remove the password, given the key the browser derived from it."""
    success, message = AuthService(db).remove_password_with_key(
        _bytes_sent_as_hex(payload.current_key.get_secret_value(), what="current_key"))
    return _password_removed(success=success, message=message)


@router.delete(
    "/settings/password/remove",
    dependencies=[Depends(refuse_passwords_when_hosted), Depends(refuse_removing_the_password_on_a_server)],
)
@transactional_route
def remove_password(
    payload: PasswordRemoveRequest,
    db: Annotated[SafeSession, Depends(get_db)],
    token: Annotated[str, Depends(_require_auth)],
):
    auth = AuthService(db)
    success, message = auth.remove_password(payload.current_password.get_secret_value())
    return _password_removed(success=success, message=message)


def _password_removed(*, success: bool, message: str) -> dict[str, object]:
    if not success:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=message)
    token_service.revoke_all_tokens()
    invalidate_runtime_work()
    clear_sensitive_caches()
    web_evidence_store.reset()
    summary_batch_store.reset()
    agent_trace_store.reset()
    reset_ai_credentials()
    clear_all_locks()
    clear_encryption_key()
    deactivate_authenticated_logging()
    return {"message": message}


@router.get("/settings/session-timeout", response_model=SessionTimeoutResponse)
@one_step_read_route
def get_session_timeout_settings(
    token: Annotated[str, Depends(_require_auth)],
):
    del token
    return SessionTimeoutResponse(
        idle_timeout_minutes=get_session_timeout_minutes(),
    )


@router.put("/settings/session-timeout", response_model=SessionTimeoutResponse)
@transactional_route
@works_in_read_only_vault
def put_session_timeout_settings(
    payload: SessionTimeoutUpdateRequest,
    token: Annotated[str, Depends(_require_auth)],
):
    del token
    timeout_minutes = save_session_timeout_minutes(
        timeout_minutes=payload.idle_timeout_minutes,
    )
    token_service.refresh_active_tokens_for_current_timeout()
    return SessionTimeoutResponse(
        idle_timeout_minutes=timeout_minutes,
    )


@router.get("/sessions")
@one_step_read_route
def sessions(token: Annotated[str, Depends(_require_auth)]):
    return {"sessions": token_service.list_active_sessions()}
