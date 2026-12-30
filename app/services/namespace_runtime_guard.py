"""Terminate a namespace process whose on-disk namespace identity disappears."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
import os
import signal
import sqlite3
import stat
import threading
import time

from app.services import safe_log

from app.db.schema import NAMESPACE_LAUNCH_PROFILE_TABLE
from app.db.storage_errors import is_storage_away
from app.models.database import SafeSession
from app.server_runtime import resolve_namespaced_database_path
from app.server_runtime import validate_namespace
from app.services.exception_capture import CapturedExceptionContext
from app.services.storage_watch import storage_watch


_CHECK_INTERVAL_SECONDS = 5.0
_guard_lock = threading.Lock()
_guard_started = False  # shockharness: ignore[STATE001] reason="checked and set under _guard_lock"


@dataclass(frozen=True)
class NamespaceRuntimeLegitimacy:
    is_legitimate: bool
    failure_reason: str
    # The storage gave an error instead of an answer: nothing says that the vault is gone.
    is_storage_away: bool


def _launch_profile_row(*, database_path: object, namespace: str) -> tuple[object, ...] | None:
    with SafeSession.turn_to_open(), closing(
        sqlite3.connect(
            f"file:{database_path}?mode=ro",
            uri=True,
            check_same_thread=False,
        )
    ) as connection:
        return connection.execute(
            f"""
            SELECT namespace
            FROM {NAMESPACE_LAUNCH_PROFILE_TABLE}
            WHERE namespace = ?
            """,
            (namespace,),
        ).fetchone()


def inspect_namespace_runtime_legitimacy(*, namespace: str) -> NamespaceRuntimeLegitimacy:
    normalized_namespace = validate_namespace(namespace=namespace)
    database_path = resolve_namespaced_database_path(namespace=normalized_namespace)
    # Asked with stat: Python's is_file() says no when the storage fails.
    file_capture = CapturedExceptionContext(OSError, boundary='app/services/namespace_runtime_guard.py:inspect_namespace_runtime_legitimacy:file_capture')
    found = None
    with file_capture:
        found = database_path.stat()
    if found is None or not stat.S_ISREG(found.st_mode):
        file_error = file_capture.captured_exception
        return NamespaceRuntimeLegitimacy(
            is_legitimate=False,
            is_storage_away=file_error is not None and is_storage_away(file_error),
            failure_reason=(
                f"Vault {normalized_namespace} database is missing: {database_path}"
            ),
        )

    database_capture = CapturedExceptionContext(OSError, sqlite3.Error, boundary='app/services/namespace_runtime_guard.py:inspect_namespace_runtime_legitimacy:database_capture')
    row = None
    with database_capture:
        row = _launch_profile_row(database_path=database_path, namespace=normalized_namespace)
    if database_capture.captured_exception is not None:
        return NamespaceRuntimeLegitimacy(
            is_legitimate=False,
            is_storage_away=is_storage_away(database_capture.captured_exception),
            failure_reason=(
                f"Vault {normalized_namespace} database check failed with "
                f"{type(database_capture.captured_exception).__name__}"
            ),
        )
    if row is None:
        return NamespaceRuntimeLegitimacy(
            is_legitimate=False,
            is_storage_away=False,
            failure_reason=f"Vault {normalized_namespace} launch profile is missing",
        )
    stored_namespace = str(row[0])
    if stored_namespace != normalized_namespace:
        return NamespaceRuntimeLegitimacy(
            is_legitimate=False,
            is_storage_away=False,
            failure_reason=(
                f"Vault runtime identity mismatch: expected {normalized_namespace}, "
                f"found {stored_namespace}"
            ),
        )
    return NamespaceRuntimeLegitimacy(is_legitimate=True, failure_reason="", is_storage_away=False)


def _terminate_current_process() -> None:
    os.kill(os.getpid(), signal.SIGTERM)


def _run_namespace_runtime_guard(
    *,
    namespace: str,
    check_interval_seconds: float,
    sleep: Callable[[float], None],
) -> None:
    if check_interval_seconds <= 0.0:
        raise ValueError("check_interval_seconds must be positive")
    while True:
        sleep(check_interval_seconds)
        legitimacy = inspect_namespace_runtime_legitimacy(namespace=namespace)
        if legitimacy.is_legitimate:
            continue
        if legitimacy.is_storage_away and storage_watch.is_watching():
            # Hosted: it tells a storage that will be back from one that took this process's lock.
            storage_watch.doubt()
            continue
        # The reason names the vault: the log says only that the check failed.
        safe_log.log_event("CRITICAL", "namespace_guard.failed")
        _terminate_current_process()
        return


def start_namespace_runtime_guard(*, namespace: str | None, enabled: bool) -> bool:
    global _guard_started

    if not enabled:
        return False
    if namespace is None:
        raise RuntimeError("Namespace runtime guard requires an active namespace")
    normalized_namespace = validate_namespace(namespace=namespace)
    with _guard_lock:
        if _guard_started:
            return False
        thread = threading.Thread(
            target=_run_namespace_runtime_guard,
            kwargs={
                "namespace": normalized_namespace,
                "check_interval_seconds": _CHECK_INTERVAL_SECONDS,
                "sleep": time.sleep,
            },
            name="metalist-namespace-runtime-guard",
            daemon=True,
        )
        _guard_started = True
        thread.start()
    return True
