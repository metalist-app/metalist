"""A change the hosted service's storage fails (commit-and-shutdown-protocol.md §2.2): the vault is
read again once the storage answers, nobody is signed out, and the page is told to send the change
again. Before 2026-12-27 the reading failed too, and the vault stayed closed until a restart."""

from __future__ import annotations

from collections.abc import Callable
import errno
import os
from pathlib import Path
import sqlite3
import subprocess
import sys
from types import SimpleNamespace

import pytest

from app.db.session import begin_request_transaction, begin_writer
from app.db.storage_errors import is_storage_away
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT
from app.db.vault_claim import CLAIM_FILE_NAME, CLAIM_GENERATION_VARIABLE_NAME, CLAIM_WAIT_LIMIT_SECONDS, EXIT_CLAIM_NOT_READ
from app.models.database import SafeSession
from app.services import request_recovery, storage_watch
from app.services.maintenance_mode import maintenance_service


class Exited(Exception):
    """Stands in for the process's exit."""


def _sqlite_error(code: int) -> sqlite3.OperationalError:
    error = sqlite3.OperationalError("disk I/O error")
    error.sqlite_errorcode = code
    return error


@pytest.fixture
def hosted(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT)
    monkeypatch.setenv(CLAIM_GENERATION_VARIABLE_NAME, "1")
    (tmp_path / CLAIM_FILE_NAME).write_text("1\n", encoding="ascii")
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    monkeypatch.setattr(SafeSession, "_use_memory", False)
    monkeypatch.setattr(maintenance_service, "enter_maintenance", _never("the vault was closed"))
    monkeypatch.setattr(request_recovery.token_service, "revoke_all_tokens", _never("everyone was signed out"))
    return tmp_path


def _never(what: str) -> Callable[..., None]:
    def fail(*_args: object) -> None:
        raise AssertionError(what)
    return fail


def _change_whose_commit_fails(monkeypatch: pytest.MonkeyPatch, error: Exception) -> None:
    def commit(_session: SafeSession) -> None:
        raise error

    with monkeypatch.context() as patched:
        patched.setattr(SafeSession, "commit", commit)
        with begin_request_transaction():
            request_recovery.register_runtime_recovery()
            with begin_writer() as connection:
                connection.execute("CREATE TABLE changed (x)", ())


def _reloads(monkeypatch: pytest.MonkeyPatch, errors: list[Exception]) -> list[str]:
    """Each reading of the vault fails with the next of these, then succeeds; returns what happened."""
    happened: list[str] = []

    def reload(**_kwargs: object) -> None:
        if errors:
            happened.append("failed")
            raise errors.pop(0)
        happened.append("read")

    monkeypatch.setattr(request_recovery, "reload_runtime_from_database", reload)
    monkeypatch.setattr(request_recovery, "_pause", lambda _seconds: happened.append("waited"))
    return happened


def test_the_vault_is_read_again_once_the_storage_answers(hosted: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    away = _sqlite_error(sqlite3.SQLITE_IOERR_READ)
    happened = _reloads(monkeypatch, [away, OSError(errno.ESTALE, "Stale file handle")])
    lost = _sqlite_error(sqlite3.SQLITE_IOERR_FSYNC)
    with pytest.raises(sqlite3.OperationalError) as raised:
        _change_whose_commit_fails(monkeypatch, lost)
    assert raised.value is lost
    assert happened == ["failed", "waited", "failed", "waited", "read"]


def test_after_the_limit_the_process_ends_to_be_started_again(hosted: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    clock = [0.0]

    def leave(status: int) -> None:
        raise Exited(status)

    def reload(**_kwargs: object) -> None:
        raise _sqlite_error(sqlite3.SQLITE_IOERR)

    monkeypatch.setattr(request_recovery, "reload_runtime_from_database", reload)
    # The claim file reads before each try and not after it: a storage that comes and goes.
    monkeypatch.setattr(storage_watch, "is_claim_file_readable", lambda _folder: False)
    monkeypatch.setattr(request_recovery, "_now", lambda: clock[0])
    monkeypatch.setattr(request_recovery, "_pause", lambda seconds: clock.__setitem__(0, clock[0] + seconds))
    monkeypatch.setattr(request_recovery, "os", SimpleNamespace(environ=request_recovery.os.environ, _exit=leave))
    with pytest.raises(Exited) as ended:
        request_recovery._reload_once_the_storage_answers(was_loaded=False, dek=None)
    assert ended.value.args == (EXIT_CLAIM_NOT_READ,)
    assert clock[0] == CLAIM_WAIT_LIMIT_SECONDS


def test_a_database_that_fails_while_the_storage_answers_ends_the_process_at_once(
    hosted: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Up to 5 minutes before 2026-12-29, though the lock the storage took is never given back.
    def leave(status: int) -> None:
        raise Exited(status)

    happened = _reloads(monkeypatch, [_sqlite_error(sqlite3.SQLITE_IOERR_READ) for _ in range(9)])
    monkeypatch.setattr(storage_watch, "_leave", leave)
    with pytest.raises(Exited) as ended:
        request_recovery._reload_once_the_storage_answers(was_loaded=False, dek=None)
    assert ended.value.args == (EXIT_CLAIM_NOT_READ,)
    assert happened == ["failed", "waited", "failed", "waited", "failed"]


def test_an_error_that_is_not_the_storages_is_not_waited_for(hosted: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    happened = _reloads(monkeypatch, [_sqlite_error(sqlite3.SQLITE_ERROR)])
    with pytest.raises(sqlite3.OperationalError):
        request_recovery._reload_once_the_storage_answers(was_loaded=False, dek=None)
    assert happened == ["failed"]


def test_off_the_hosted_service_nothing_waits(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(DEPLOYMENT_VARIABLE_NAME, raising=False)
    happened = _reloads(monkeypatch, [_sqlite_error(sqlite3.SQLITE_IOERR)])
    with pytest.raises(sqlite3.OperationalError):
        request_recovery._reload_once_the_storage_answers(was_loaded=False, dek=None)
    assert happened == ["failed"]


@pytest.mark.parametrize(("error", "is_away"), [
    (_sqlite_error(sqlite3.SQLITE_IOERR_WRITE), True),
    (_sqlite_error(sqlite3.SQLITE_CANTOPEN), True),
    (_sqlite_error(sqlite3.SQLITE_FULL), False),
    (_sqlite_error(sqlite3.SQLITE_BUSY), False),
    (sqlite3.OperationalError("raised by Python itself"), False),
    (OSError(errno.EIO, "Input/output error"), True),
    (FileNotFoundError(errno.ENOENT, "No such file"), False),
    (ValueError("a bug"), False),
])
def test_which_errors_are_the_storages(error: Exception, is_away: bool) -> None:
    assert is_storage_away(error) is is_away


# In a process of its own: importing app.main starts MetaList's own logging for the whole test run.
_REQUESTS_THE_STORAGE_FAILS = """
import errno, json, sqlite3
from fastapi.testclient import TestClient
from app.main import app
from app.services import safe_log
from app.services.tokens import token_service


def storage_fails():
    error = sqlite3.OperationalError("disk I/O error")
    error.sqlite_errorcode = sqlite3.SQLITE_IOERR_FSYNC
    raise error


def folder_is_stale():
    raise OSError(errno.ESTALE, "Stale file handle")


def statement_is_wrong():
    sqlite3.connect(":memory:").execute("SELECT * FROM no_such")


def file_is_not_there():
    raise FileNotFoundError(errno.ENOENT, "No such file")


failures = (storage_fails, folder_is_stale, statement_is_wrong, file_is_not_there)
for failure in failures:
    app.add_api_route("/api2/" + failure.__name__, failure)
safe_log.allow_route_templates(app.routes)
token = token_service.create_token(client_info="fixture", dek=None)
headers = {"Authorization": "Bearer " + token, "X-Metalist-Tab-Id": "tab", "Origin": "http://localhost"}
client = TestClient(app, base_url="http://localhost", raise_server_exceptions=False)
for failure in failures:
    answer = client.get("/api2/" + failure.__name__, headers=headers)
    print("ANSWER", failure.__name__, answer.status_code, json.dumps(answer.json() == {"restarting": True}))
"""


_HOSTED_SETTINGS = {
    DEPLOYMENT_VARIABLE_NAME: HOSTED_DEPLOYMENT, CLAIM_GENERATION_VARIABLE_NAME: "1", "METALIST_NOTE_LIMIT": "10",
    "METALIST_FILE_BYTES_LIMIT": "1048576", "METALIST_VAULT_ACCESS": "full", "METALIST_ACCOUNT_URL": "https://account.example",
    "METALIST_SNAPSHOT_DIR": "{folder}/snapshots",
}


@pytest.mark.parametrize(("settings", "answer_to_the_storage"), [
    (_HOSTED_SETTINGS, "503 true"),
    ({DEPLOYMENT_VARIABLE_NAME: "personal"}, "500 false"),
], ids=["hosted", "personal"])
def test_only_the_hosted_service_tells_the_page_to_send_the_change_again(
    tmp_path: Path, settings: dict[str, str], answer_to_the_storage: str,
) -> None:
    vault = tmp_path / "namespaces" / "default"
    vault.mkdir(parents=True)
    (tmp_path / "snapshots").mkdir()
    (vault / CLAIM_FILE_NAME).write_text("1\n", encoding="ascii")
    environment = dict(
        os.environ, METALIST_DATA_DIRECTORY=str(tmp_path), METALIST_ENVIRONMENT="production",
        METALIST_NAMESPACE="default", **{name: value.format(folder=tmp_path) for name, value in settings.items()},
    )
    finished = subprocess.run(
        [sys.executable, "-c", _REQUESTS_THE_STORAGE_FAILS],
        cwd=Path(__file__).resolve().parents[2], env=environment, capture_output=True, encoding="utf-8", timeout=60,
    )
    assert finished.returncode == 0, finished.stderr[-3000:]
    assert [line for line in finished.stdout.splitlines() if line.startswith("ANSWER")] == [
        f"ANSWER storage_fails {answer_to_the_storage}",
        f"ANSWER folder_is_stale {answer_to_the_storage}",
        "ANSWER statement_is_wrong 500 false",
        "ANSWER file_is_not_there 500 false",
    ]
