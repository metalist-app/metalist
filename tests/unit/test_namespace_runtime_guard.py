from __future__ import annotations

import errno
import shutil
import sqlite3
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from pathlib import Path
from threading import Event

import pytest

import app.server_runtime as server_runtime
import app.services.namespace_runtime_guard as namespace_runtime_guard
from app.db.schema import NAMESPACE_LAUNCH_PROFILE_TABLE
from app.models.database import SafeSession
from app.server_runtime import save_namespace_launch_profile


def test_namespace_runtime_guard_accepts_registered_namespace(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(server_runtime, "_DEFAULT_DATABASE_DIRECTORY", tmp_path)
    save_namespace_launch_profile(
        namespace="work",
        port=8001,
        https_port=None,
        mcp_port=None,
    )

    legitimacy = namespace_runtime_guard.inspect_namespace_runtime_legitimacy(namespace="work")

    assert legitimacy.is_legitimate is True
    assert legitimacy.failure_reason == ""


def test_namespace_runtime_guard_rejects_removed_namespace(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(server_runtime, "_DEFAULT_DATABASE_DIRECTORY", tmp_path)
    save_namespace_launch_profile(
        namespace="work",
        port=8001,
        https_port=None,
        mcp_port=None,
    )
    shutil.rmtree(server_runtime.resolve_namespace_directory(namespace="work"))

    legitimacy = namespace_runtime_guard.inspect_namespace_runtime_legitimacy(namespace="work")

    assert legitimacy.is_legitimate is False
    assert "database is missing" in legitimacy.failure_reason


def test_namespace_runtime_guard_rejects_namespace_without_launch_profile(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(server_runtime, "_DEFAULT_DATABASE_DIRECTORY", tmp_path)
    save_namespace_launch_profile(
        namespace="work",
        port=8001,
        https_port=None,
        mcp_port=None,
    )
    database_path = server_runtime.resolve_namespaced_database_path(namespace="work")
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute(f"DELETE FROM {NAMESPACE_LAUNCH_PROFILE_TABLE} WHERE namespace = ?", ("work",))
        connection.commit()

    legitimacy = namespace_runtime_guard.inspect_namespace_runtime_legitimacy(namespace="work")

    assert legitimacy.is_legitimate is False
    assert legitimacy.failure_reason == "Vault work launch profile is missing"


def test_the_check_opens_the_database_only_between_two_connections_being_set_up(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # On network storage, a check that opened the database while a request was setting its
    # connection up made both wait for 3 to 15 seconds (docs/design/hosted-search-stall.md).
    monkeypatch.setattr(server_runtime, "_DEFAULT_DATABASE_DIRECTORY", tmp_path)
    save_namespace_launch_profile(namespace="work", port=8001, https_port=None, mcp_port=None)
    monkeypatch.setattr(SafeSession, "_db_path", server_runtime.resolve_namespaced_database_path(namespace="work"))
    monkeypatch.setattr(SafeSession, "_use_memory", False)
    is_setting_up, may_finish, is_checking, has_check_opened = Event(), Event(), Event(), Event()
    connect = sqlite3.connect

    class ObservedConnection(sqlite3.Connection):
        def execute(self, statement: str, *args: object) -> sqlite3.Cursor:
            if statement == "PRAGMA journal_mode=WAL":
                is_setting_up.set()
                assert may_finish.wait(10)
            return super().execute(statement, *args)

    def observe(address: str, **kwargs: object) -> sqlite3.Connection:
        if address.endswith("?mode=ro"):
            has_check_opened.set()
        return connect(address, factory=ObservedConnection, **kwargs)

    def check() -> namespace_runtime_guard.NamespaceRuntimeLegitimacy:
        is_checking.set()
        return namespace_runtime_guard.inspect_namespace_runtime_legitimacy(namespace="work")

    monkeypatch.setattr(sqlite3, "connect", observe)
    with ThreadPoolExecutor(max_workers=2) as workers:
        opening = workers.submit(SafeSession)
        try:
            assert is_setting_up.wait(5)
            checking = workers.submit(check)
            assert is_checking.wait(5)
            opened_during_setup = has_check_opened.wait(0.25)
        finally:
            may_finish.set()
        session = opening.result(timeout=5)
        try:
            # The session is still open: only its setup held the check back.
            assert checking.result(timeout=5).is_legitimate is True
        finally:
            session.close()

    assert has_check_opened.is_set()
    assert not opened_during_setup


def test_namespace_runtime_guard_terminates_after_failed_check(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    events: list[object] = []
    monkeypatch.setattr(
        namespace_runtime_guard,
        "inspect_namespace_runtime_legitimacy",
        lambda *, namespace: namespace_runtime_guard.NamespaceRuntimeLegitimacy(
            is_legitimate=False,
            failure_reason=f"Vault {namespace} is gone",
            is_storage_away=False,
        ),
    )
    monkeypatch.setattr(
        namespace_runtime_guard,
        "_terminate_current_process",
        lambda: events.append("terminate"),
    )

    namespace_runtime_guard._run_namespace_runtime_guard(
        namespace="work",
        check_interval_seconds=5.0,
        sleep=lambda seconds: events.append(("sleep", seconds)),
    )

    assert events == [("sleep", 5.0), "terminate"]


class _LastSleep(Exception):
    """Stands in for the guard's next wait, to end its loop."""


@pytest.mark.parametrize(("is_watching", "expected"), [
    (True, ["doubt", "doubt"]),  # hosted: the storage watch decides, and the guard looks again
    (False, ["terminate"]),
], ids=["hosted", "elsewhere"])
def test_a_storage_error_ends_a_hosted_server_only_if_the_storage_watch_says_so(
    monkeypatch: pytest.MonkeyPatch, is_watching: bool, expected: list[str],
) -> None:
    events: list[str] = []
    looks_left = [None, None]

    def sleep(_seconds: float) -> None:
        if not looks_left:
            raise _LastSleep
        looks_left.pop()

    monkeypatch.setattr(
        namespace_runtime_guard, "inspect_namespace_runtime_legitimacy",
        lambda *, namespace: namespace_runtime_guard.NamespaceRuntimeLegitimacy(
            is_legitimate=False, failure_reason=namespace, is_storage_away=True,
        ),
    )
    monkeypatch.setattr(namespace_runtime_guard.storage_watch, "is_watching", lambda: is_watching)
    monkeypatch.setattr(namespace_runtime_guard.storage_watch, "doubt", lambda: events.append("doubt"))
    monkeypatch.setattr(namespace_runtime_guard, "_terminate_current_process", lambda: events.append("terminate"))
    if is_watching:
        with pytest.raises(_LastSleep):
            namespace_runtime_guard._run_namespace_runtime_guard(namespace="work", check_interval_seconds=5.0, sleep=sleep)
    else:
        namespace_runtime_guard._run_namespace_runtime_guard(namespace="work", check_interval_seconds=5.0, sleep=sleep)
    assert events == expected


def test_a_storage_error_is_no_missing_database(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(server_runtime, "_DEFAULT_DATABASE_DIRECTORY", tmp_path)
    save_namespace_launch_profile(namespace="work", port=8001, https_port=None, mcp_port=None)
    path = server_runtime.resolve_namespaced_database_path(namespace="work")
    look_up = Path.stat

    def stale(self: Path, **kwargs: object) -> object:
        if self == path:
            raise OSError(errno.ESTALE, "Stale file handle")
        return look_up(self, **kwargs)

    monkeypatch.setattr(Path, "stat", stale)
    legitimacy = namespace_runtime_guard.inspect_namespace_runtime_legitimacy(namespace="work")
    assert (legitimacy.is_legitimate, legitimacy.is_storage_away) == (False, True)
