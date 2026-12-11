"""Terminate a namespace process whose on-disk namespace identity disappears."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import closing
from dataclasses import dataclass
import os
import signal
import sqlite3
import threading

from app.services import safe_log

from app.db.schema import NAMESPACE_LAUNCH_PROFILE_TABLE
from app.server_runtime import resolve_namespaced_database_path
from app.server_runtime import validate_namespace
from app.services.exception_capture import CapturedExceptionContext
from app.services.runtime_clock import RuntimeClock, SystemRuntimeClock


_CHECK_INTERVAL_SECONDS = 5.0
_guard_lock = threading.Lock()
_guard_started = False  # shockharness: ignore[STATE001] reason="checked and set under _guard_lock"


@dataclass(frozen=True)
class NamespaceRuntimeLegitimacy:
    is_legitimate: bool
    failure_reason: str


def _launch_profile_row(*, database_path: object, namespace: str) -> tuple[object, ...] | None:
    with closing(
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
    if not database_path.is_file():
        return NamespaceRuntimeLegitimacy(
            is_legitimate=False,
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
            failure_reason=(
                f"Vault {normalized_namespace} database check failed with "
                f"{type(database_capture.captured_exception).__name__}"
            ),
        )
    if row is None:
        return NamespaceRuntimeLegitimacy(
            is_legitimate=False,
            failure_reason=f"Vault {normalized_namespace} launch profile is missing",
        )
    stored_namespace = str(row[0])
    if stored_namespace != normalized_namespace:
        return NamespaceRuntimeLegitimacy(
            is_legitimate=False,
            failure_reason=(
                f"Vault runtime identity mismatch: expected {normalized_namespace}, "
                f"found {stored_namespace}"
            ),
        )
    return NamespaceRuntimeLegitimacy(is_legitimate=True, failure_reason="")


def _terminate_current_process() -> None:
    os.kill(os.getpid(), signal.SIGTERM)


def _check_once(*, namespace: str, on_failure: Callable[[], None]) -> bool:
    legitimacy = inspect_namespace_runtime_legitimacy(namespace=namespace)
    if legitimacy.is_legitimate:
        return True
    # The reason names the vault: the log says only that the check failed.
    safe_log.log_event("CRITICAL", "namespace_guard.failed")
    on_failure()
    return False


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
        if not _check_once(namespace=namespace, on_failure=_terminate_current_process):
            return


def run_watchdog_with_clock(
    *,
    namespace: str,
    interval_seconds: float,
    clock: RuntimeClock,
    on_failure: Callable[[], None],
    max_checks: int,
) -> bool:
    """Run up to ``max_checks`` watchdog intervals using an injected clock; returns True if all passed."""
    if interval_seconds <= 0.0:
        raise ValueError("interval_seconds must be positive")
    if max_checks < 1:
        raise ValueError("max_checks must be at least 1")
    for _ in range(max_checks):
        clock.sleep(interval_seconds)
        if not _check_once(namespace=namespace, on_failure=on_failure):
            return False
    return True


def start_namespace_runtime_guard(*, namespace: str | None, enabled: bool) -> bool:
    global _guard_started

    if not enabled:
        return False
    if namespace is None:
        raise RuntimeError("Namespace runtime guard requires an active namespace")
    normalized_namespace = validate_namespace(namespace=namespace)
    clock = SystemRuntimeClock()
    with _guard_lock:
        if _guard_started:
            return False
        thread = threading.Thread(
            target=_run_namespace_runtime_guard,
            kwargs={
                "namespace": normalized_namespace,
                "check_interval_seconds": _CHECK_INTERVAL_SECONDS,
                "sleep": clock.sleep,
            },
            name="metalist-namespace-runtime-guard",
            daemon=True,
        )
        _guard_started = True
        thread.start()
    return True
