"""A hosted process whose storage took its locks away (commit-and-shutdown-protocol.md §2.2): the
claim file still reads, but every real read or write of a database fails, for good. Only a new
process helps, so this one ends within seconds. Seen by the hosted service on 2026-12-28."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import closing
from datetime import datetime, timezone
import errno
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
import threading

import pytest

from app.db.blob_store import resolve_file_catalog_path
from app.db.file_session import FileSession
from app.db.vault_claim import CLAIM_FILE_NAME, CLAIM_GENERATION_VARIABLE_NAME, CLAIM_WAIT_LIMIT_SECONDS, EXIT_CLAIM_NOT_READ
from app.db.vault_lock import HeldDatabases
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT
from app.models.database import SafeSession
from app.services import hosted_snapshot, storage_watch
from app.services.hosted_snapshot import ServedVaultSnapshots
from app.services.storage_watch import FAILURES_BEFORE_LEAVING, StorageWatch

# A real server's app, whose files the system then refuses to write: SQLite's error is a real one,
# and everything can still be read, the claim file included.
_NOTHING_CAN_BE_WRITTEN = """
import resource, time
from fastapi.testclient import TestClient
from app.server_runtime import save_namespace_launch_profile
save_namespace_launch_profile(namespace="default", port=8600, https_port=None, mcp_port=None)
from app.main import app
from app.services.tokens import token_service

with TestClient(app, base_url="http://localhost", raise_server_exceptions=False) as client:
    token = token_service.create_token(client_info="fixture", dek=None)
    headers = {"Authorization": "Bearer " + token, "X-Metalist-Tab-Id": "tab", "Origin": "http://localhost"}
    def set_zone(name):
        return client.put("/api2/vault-time-zone", headers=headers, json={"zone": name}).status_code
    print("BEFORE", set_zone("Europe/Paris"), flush=True)
    _soft, hard = resource.getrlimit(resource.RLIMIT_FSIZE)
    resource.setrlimit(resource.RLIMIT_FSIZE, (0, hard))
    print("AFTER", set_zone("Asia/Tokyo"), flush=True)
    time.sleep(30)
    print("STILL RUNNING", flush=True)
"""


@pytest.mark.skipif(sys.platform == "win32", reason="the hosted service runs on Linux; Windows has no such limit to set")
def test_a_server_whose_databases_take_no_save_ends_to_be_started_again(tmp_path: Path) -> None:
    vault = tmp_path / "namespaces" / "default"
    vault.mkdir(parents=True)
    (tmp_path / "snapshots").mkdir()
    (vault / CLAIM_FILE_NAME).write_text("1\n", encoding="ascii")
    environment = dict(
        os.environ, METALIST_DATA_DIRECTORY=str(tmp_path), METALIST_ENVIRONMENT="production", METALIST_NAMESPACE="default",
        METALIST_NOTE_LIMIT="10", METALIST_FILE_BYTES_LIMIT="1048576", METALIST_VAULT_ACCESS="full",
        METALIST_ACCOUNT_URL="https://account.example", METALIST_SNAPSHOT_DIR=str(tmp_path / "snapshots"),
    )
    environment[DEPLOYMENT_VARIABLE_NAME] = HOSTED_DEPLOYMENT
    environment[CLAIM_GENERATION_VARIABLE_NAME] = "1"
    finished = subprocess.run(
        [sys.executable, "-c", _NOTHING_CAN_BE_WRITTEN],
        cwd=Path(__file__).resolve().parents[2], env=environment, capture_output=True, encoding="utf-8", timeout=90,
    )
    said = [line for line in finished.stdout.splitlines() if line.startswith(("BEFORE", "AFTER", "STILL"))]
    assert said == ["BEFORE 200", "AFTER 503"], finished.stderr[-3000:]
    assert finished.returncode == EXIT_CLAIM_NOT_READ


class Exited(Exception):
    """Stands in for the process's exit."""


def _sqlite_error(code: int) -> sqlite3.OperationalError:
    error = sqlite3.OperationalError("disk I/O error")
    error.sqlite_errorcode = code
    return error


@pytest.fixture
def vault(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Iterator[Path]:
    """A hosted vault's notes database, with its catalog; both held by this process where the
    system has such locks."""
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT)
    monkeypatch.setenv(CLAIM_GENERATION_VARIABLE_NAME, "1")
    path = tmp_path / "vaults" / "dana" / "dana.metalist.db"
    path.parent.mkdir(parents=True)
    (path.parent / CLAIM_FILE_NAME).write_text("1\n", encoding="ascii")
    monkeypatch.setattr(SafeSession, "_db_path", path)
    monkeypatch.setattr(SafeSession, "_use_memory", False)
    monkeypatch.setattr(SafeSession, "_bootstrapped_databases", set())
    SafeSession().close()
    FileSession().close()
    held = HeldDatabases()
    held.hold(path, environ=os.environ)
    monkeypatch.setattr(storage_watch, "this_process_holds", held)
    # Windows has no such lock and holds none: there the watch is given the same two files.
    monkeypatch.setattr(held, "paths", lambda: (path.resolve(), resolve_file_catalog_path(path.resolve())))
    yield path
    held.release()


@pytest.fixture
def events(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """What the watch logs and does, on a clock that only its own waits move."""
    happened: list[str] = []
    clock = [0.0]

    def leave(status: int) -> None:
        happened.append(f"exit {status}")
        raise Exited(status)

    def pause(seconds: float) -> None:
        clock[0] += seconds

    monkeypatch.setattr(storage_watch, "_leave", leave)
    monkeypatch.setattr(storage_watch, "_pause", pause)
    monkeypatch.setattr(storage_watch, "_now", lambda: clock[0])
    monkeypatch.setattr(storage_watch.safe_log, "log_event", lambda _level, event, **_fields: happened.append(event))
    return happened


def _saves_fail(monkeypatch: pytest.MonkeyPatch, errors: list[Exception], *, of: Callable[[Path], bool]) -> list[Path]:
    """Each save to such a database fails with the next of these, then succeeds; returns those tried."""
    tried: list[Path] = []
    save = storage_watch._save_through_to_the_file

    def try_to_save(path: Path) -> None:
        tried.append(path)
        if errors and of(path):
            raise errors.pop(0)
        save(path)

    monkeypatch.setattr(storage_watch, "_save_through_to_the_file", try_to_save)
    return tried


def _either(_path: Path) -> bool:
    return True


def _is_catalog(path: Path) -> bool:
    return path.name == "catalog.db"


def test_a_save_reaches_both_databases_own_files_and_changes_nothing(vault: Path, events: list[str]) -> None:
    databases = (vault, resolve_file_catalog_path(vault))

    def contents() -> list[object]:
        read = []
        for path in databases:
            with closing(sqlite3.connect(path)) as connection:
                read.append((connection.execute("PRAGMA user_version").fetchone()[0], list(connection.iterdump())))
        return read

    before = contents()
    # SQLite counts the changes of the file itself there.
    counters = [path.read_bytes()[24:28] for path in databases]
    StorageWatch().settle(vault.parent)
    assert all(path.read_bytes()[24:28] != counter for path, counter in zip(databases, counters, strict=True))
    assert contents() == before
    assert events == ["vault.storage_answers"]


@pytest.mark.parametrize("fails", [_either, _is_catalog], ids=["notes", "files"])
def test_either_database_failing_while_the_storage_answers_ends_the_process(
    vault: Path, events: list[str], monkeypatch: pytest.MonkeyPatch, fails: Callable[[Path], bool],
) -> None:
    errors: list[Exception] = [_sqlite_error(sqlite3.SQLITE_IOERR_WRITE) for _ in range(9)]
    _saves_fail(monkeypatch, errors, of=fails)
    with pytest.raises(Exited) as ended:
        StorageWatch().settle(vault.parent)
    assert ended.value.args == (EXIT_CLAIM_NOT_READ,)
    assert len(errors) == 9 - FAILURES_BEFORE_LEAVING
    assert events == ["vault.lock_lost", f"exit {EXIT_CLAIM_NOT_READ}"]


def test_a_short_failure_ends_nothing(vault: Path, events: list[str], monkeypatch: pytest.MonkeyPatch) -> None:
    _saves_fail(monkeypatch, [_sqlite_error(sqlite3.SQLITE_IOERR_READ) for _ in range(FAILURES_BEFORE_LEAVING - 1)], of=_either)
    StorageWatch().settle(vault.parent)
    assert events == ["vault.storage_answers"]


def test_a_storage_that_is_away_is_waited_for_and_nothing_is_tried(
    vault: Path, events: list[str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    tried = _saves_fail(monkeypatch, [], of=_either)
    answers = iter([False] * 100 + [True])
    monkeypatch.setattr(storage_watch, "is_claim_file_readable", lambda _folder: next(answers))
    StorageWatch().settle(vault.parent)
    assert events == ["vault.storage_answers"]
    assert len(tried) == 2


def test_a_storage_that_stays_away_ends_the_process_after_the_limit(
    vault: Path, events: list[str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(storage_watch, "is_claim_file_readable", lambda _folder: False)
    with pytest.raises(Exited):
        StorageWatch().settle(vault.parent)
    assert storage_watch._now() == CLAIM_WAIT_LIMIT_SECONDS
    assert events == ["vault.claim_not_read", f"exit {EXIT_CLAIM_NOT_READ}"]


def test_failures_count_only_with_the_storage_answering_after_each(
    vault: Path, events: list[str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    _saves_fail(monkeypatch, [_sqlite_error(sqlite3.SQLITE_IOERR) for _ in range(4)], of=_either)
    # Asked before and after each failed try: away after the second one.
    answers = iter([True, True, True, False, True, True, True, True, True])
    monkeypatch.setattr(storage_watch, "is_claim_file_readable", lambda _folder: next(answers))
    StorageWatch().settle(vault.parent)
    assert events == ["vault.storage_answers"]


@pytest.mark.parametrize("code", [sqlite3.SQLITE_FULL, sqlite3.SQLITE_BUSY], ids=["full", "busy"])
def test_a_database_that_says_no_has_its_storage(
    vault: Path, events: list[str], monkeypatch: pytest.MonkeyPatch, code: int,
) -> None:
    _saves_fail(monkeypatch, [_sqlite_error(code)], of=_either)
    StorageWatch().settle(vault.parent)
    assert events == ["vault.storage_answers"]


def test_an_error_of_our_own_is_not_the_storages(vault: Path, events: list[str], monkeypatch: pytest.MonkeyPatch) -> None:
    _saves_fail(monkeypatch, [_sqlite_error(sqlite3.SQLITE_ERROR)], of=_either)
    with pytest.raises(sqlite3.OperationalError):
        StorageWatch().settle(vault.parent)
    assert events == []


def test_the_watch_looks_only_when_somebody_doubts(vault: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    looks: list[Path] = []
    looked = threading.Event()
    watch = StorageWatch()
    assert not watch.is_watching()

    def settle(vault_folder: Path) -> None:
        watch._has_doubt.clear()
        looks.append(vault_folder)
        looked.set()

    monkeypatch.setattr(watch, "settle", settle)
    watch.start(vault_folder=vault.parent)
    assert watch.is_watching()
    assert looks == []
    for number in (1, 2):
        looked.clear()
        watch.doubt()
        assert looked.wait(10)
        assert len(looks) == number


def test_a_snapshot_the_storage_failed_raises_a_doubt(vault: Path, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    doubts: list[str] = []
    monkeypatch.setattr(hosted_snapshot.storage_watch, "doubt", lambda: doubts.append("doubt"))
    directory = tmp_path / "snapshots"
    directory.mkdir()
    snapshots = ServedVaultSnapshots(database_path=vault, directory=directory)
    errors: list[Exception] = [OSError(errno.ENOSPC, "No space left"), OSError(errno.EIO, "Input/output error")]

    def look(**_kwargs: object) -> None:
        raise errors.pop(0)

    monkeypatch.setattr(snapshots._schedule, "look", look)
    now = datetime.now(timezone.utc)
    snapshots.look(now=now, clock=snapshots._next_try_at)
    assert doubts == []
    snapshots.look(now=now, clock=snapshots._next_try_at)
    assert doubts == ["doubt"]
    snapshots._schedule.close()
