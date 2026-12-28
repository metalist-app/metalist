"""A hosted vault's claim: a process the control plane has replaced commits nothing more
(app/db/vault_claim.py; agreed with the hosted service 2026-12-03)."""

from __future__ import annotations

from collections.abc import Callable
from contextlib import closing
import errno
from pathlib import Path
import sqlite3
import threading

import pytest

from app.db import vault_claim
from app.db.file_session import FileSession
from app.db.live_recovery import LiveDatabaseRecovery
from app.db.vault_claim import (
    CLAIM_FILE_NAME,
    CLAIM_GENERATION_VARIABLE_NAME,
    CLAIM_WAIT_LIMIT_SECONDS,
    EXIT_CLAIM_LOST,
    EXIT_CLAIM_NOT_READ,
    ClaimWatch,
    VaultClaim,
    require_claim_held,
    require_claim_held_to_commit,
    resolve_vault_claim,
)
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT, SELF_HOSTED_DEPLOYMENT
from app.models.database import SafeSession
from app.services import safe_log

THIS_PROCESS = 7
THE_NEXT = 8


class ClaimLost(Exception):
    """Stands in for the process's exit, so a test can see it and what was committed."""

    def __init__(self, status: int) -> None:
        super().__init__(status)
        self.status = status


@pytest.fixture
def hosted(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """This process, started by the control plane as generation THIS_PROCESS of the vault in
    the folder returned, which the claim file names."""
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT)
    monkeypatch.setenv(CLAIM_GENERATION_VARIABLE_NAME, str(THIS_PROCESS))
    vault_folder = tmp_path / "vaults" / "dana"
    vault_folder.mkdir(parents=True)
    _claim(vault_folder, f"{THIS_PROCESS}\n")
    return vault_folder


@pytest.fixture
def exits(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str, dict[str, object]]]:
    """The process's exit raises ClaimLost; returns what was logged."""
    def leave(status: int) -> None:
        raise ClaimLost(status)

    logged: list[tuple[str, str, dict[str, object]]] = []
    monkeypatch.setattr(vault_claim, "_leave", leave)
    monkeypatch.setattr(vault_claim.safe_log, "log_event", lambda level, event, **fields: logged.append((level, event, fields)))
    return logged


def _claim(vault_folder: Path, written: str) -> None:
    """The control plane's write-and-rename of the claim file."""
    staged = vault_folder / f"{CLAIM_FILE_NAME}.new"
    staged.write_text(written, encoding="ascii")
    staged.replace(vault_folder / CLAIM_FILE_NAME)


# --- The claim this process was started with ---


def test_a_hosted_process_is_told_its_generation(monkeypatch: pytest.MonkeyPatch) -> None:
    environ = {DEPLOYMENT_VARIABLE_NAME: HOSTED_DEPLOYMENT, CLAIM_GENERATION_VARIABLE_NAME: "12"}
    assert resolve_vault_claim(environ=environ) == VaultClaim(generation=12)


@pytest.mark.parametrize("written", ["", "0", "-3", "seven", "7.0", " 7", "٣"])
def test_a_generation_that_is_no_whole_number_from_one_up_is_refused(written: str) -> None:
    with pytest.raises(RuntimeError, match=CLAIM_GENERATION_VARIABLE_NAME):
        resolve_vault_claim(environ={DEPLOYMENT_VARIABLE_NAME: HOSTED_DEPLOYMENT, CLAIM_GENERATION_VARIABLE_NAME: written})


def test_a_hosted_process_without_a_claim_does_not_start() -> None:
    with pytest.raises(RuntimeError, match=f"hosted needs {CLAIM_GENERATION_VARIABLE_NAME}"):
        resolve_vault_claim(environ={DEPLOYMENT_VARIABLE_NAME: HOSTED_DEPLOYMENT})


@pytest.mark.parametrize("environ", [{}, {DEPLOYMENT_VARIABLE_NAME: SELF_HOSTED_DEPLOYMENT}])
def test_off_the_hosted_service_no_claim_is_given_or_checked(environ: dict[str, str]) -> None:
    assert resolve_vault_claim(environ=environ) is None
    with pytest.raises(RuntimeError, match="hosted only"):
        resolve_vault_claim(environ={**environ, CLAIM_GENERATION_VARIABLE_NAME: "3"})


def test_off_the_hosted_service_the_file_is_never_read(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, exits: list) -> None:
    monkeypatch.delenv(DEPLOYMENT_VARIABLE_NAME, raising=False)
    monkeypatch.delenv(CLAIM_GENERATION_VARIABLE_NAME, raising=False)
    # No claim file at all: a personal vault has none, and goes on.
    require_claim_held(tmp_path)
    assert exits == []


# --- Reading the claim file ---


def test_a_process_the_file_names_goes_on(hosted: Path, exits: list) -> None:
    require_claim_held(hosted)
    _claim(hosted, str(THIS_PROCESS))  # without a line end, as another writer might
    require_claim_held(hosted)
    assert exits == []


@pytest.mark.parametrize(("written", "file", "found"), [
    (f"{THE_NEXT}\n", "another", THE_NEXT),          # replaced
    (f"{THIS_PROCESS - 1}\n", "another", THIS_PROCESS - 1),  # an older number: not this process's either
    (None, "missing", 0),
    ("garbage\n", "unreadable", 0),
])
def test_a_process_the_file_does_not_name_exits_5_and_says_why(
    hosted: Path, exits: list, written: str | None, file: str, found: int,
) -> None:
    if written is None:
        (hosted / CLAIM_FILE_NAME).unlink()
    else:
        _claim(hosted, written)

    with pytest.raises(ClaimLost) as stopped:
        require_claim_held(hosted)

    assert stopped.value.status == EXIT_CLAIM_LOST == 5
    assert exits == [("ERROR", "vault.claim_lost", {"generation": THIS_PROCESS, "found": found, "file": file})]
    safe_log.render_event("vault.claim_lost", exits[0][2])


# --- Two processes, one vault: the replaced one commits nothing more ---


@pytest.fixture
def notes(hosted: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """The vault's notes database, which SafeSession opens."""
    database_path = hosted / "dana.metalist.db"
    monkeypatch.setattr(SafeSession, "_db_path", database_path)
    SafeSession.use_file_db()
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("CREATE TABLE IF NOT EXISTS replaced_check (said TEXT)")
        connection.commit()
    return database_path


def _said(database_path: Path) -> list[str]:
    with closing(sqlite3.connect(database_path)) as connection:
        return [row[0] for row in connection.execute("SELECT said FROM replaced_check ORDER BY rowid")]


def test_a_replaced_process_commits_nothing_more(notes: Path, hosted: Path, exits: list) -> None:
    session = SafeSession()
    session.execute("INSERT INTO replaced_check VALUES (?)", ("before the next process started",))
    session.commit()

    # The control plane starts the next generation.
    _claim(hosted, f"{THE_NEXT}\n")
    session.execute("INSERT INTO replaced_check VALUES (?)", ("after it started",))
    with pytest.raises(ClaimLost):
        session.commit()
    session.close()

    assert _said(notes) == ["before the next process started"]


class ReplacedDuringTheCommit:
    """A session's connection whose commit hangs until the next process has the vault."""

    def __init__(self, connection: sqlite3.Connection, vault_folder: Path) -> None:
        self._connection = connection
        self._vault_folder = vault_folder

    def __getattr__(self, name: str) -> object:
        return getattr(self._connection, name)

    def commit(self) -> None:
        self._connection.commit()
        _claim(self._vault_folder, f"{THE_NEXT}\n")


@pytest.mark.parametrize("session_type", [SafeSession, FileSession])
def test_a_process_replaced_during_its_commit_does_not_say_it_saved(
    notes: Path, hosted: Path, exits: list, session_type: type[SafeSession] | type[FileSession],
) -> None:
    # The hosted service, 2026-12-27: the commit succeeded on a storage that came back, and the
    # replaced process answered 200 for a change the next one might never have seen.
    session = session_type()
    session.connection().execute("CREATE TABLE IF NOT EXISTS replaced_check (said TEXT)")
    session.connection().execute("INSERT INTO replaced_check VALUES ('during')")
    session._connection = ReplacedDuringTheCommit(session._connection, hosted)
    with pytest.raises(ClaimLost):
        session.commit()
    session.close()


def test_a_read_with_nothing_to_commit_does_not_read_the_claim(notes: Path, hosted: Path, exits: list) -> None:
    (hosted / CLAIM_FILE_NAME).unlink()
    session = SafeSession()
    session.execute("SELECT count(*) FROM replaced_check", ())
    session.commit()
    session.close()
    assert exits == []


def test_a_replaced_process_writes_nothing_more_to_the_files_catalog(notes: Path, hosted: Path, exits: list) -> None:
    session = FileSession()
    session.connection().execute("CREATE TABLE IF NOT EXISTS replaced_check (said TEXT)")
    session.commit()
    _claim(hosted, f"{THE_NEXT}\n")
    session.connection().execute("INSERT INTO replaced_check VALUES ('after')")
    with pytest.raises(ClaimLost):
        session.commit()
    session.close()


def test_a_replaced_process_copies_nothing_for_a_journal_the_next_would_restore(notes: Path, hosted: Path, exits: list) -> None:
    _claim(hosted, f"{THE_NEXT}\n")
    with pytest.raises(ClaimLost):
        LiveDatabaseRecovery(notes).begin()
    assert not notes.with_name(f".{notes.name}.recovery").exists()


def test_the_start_checks_the_claim_before_it_opens_the_vault() -> None:
    root = Path(__file__).resolve().parents[2]
    for source_path, opening in (
        (root / "app" / "main.py", "require_database_not_newer(SafeSession._db_path)"),
        (root / "app" / "server_runtime.py", "require_database_not_newer(database_path)"),
    ):
        source = source_path.read_text(encoding="utf-8")
        assert source.index("require_claim_held(") < source.index(opening), source_path.name


# --- The storage answers with an error (2026-12-27): that says nothing about the claim ---


class Storage:
    """The claim file's storage, away while is_away: a read fails, and Python's exists() says no.
    Each wait between two reads runs the next of `meanwhile`."""

    def __init__(self) -> None:
        self.is_away = True
        self.now = 1000.0
        self.meanwhile: list[Callable[[], None]] = []

    def back(self) -> None:
        self.is_away = False

    def pause(self, seconds: float) -> None:
        self.now += seconds
        if self.meanwhile:
            self.meanwhile.pop(0)()


@pytest.fixture
def storage(monkeypatch: pytest.MonkeyPatch) -> Storage:
    state = Storage()
    read_text, exists = Path.read_text, Path.exists

    def read(path: Path, *args: object, **kwargs: object) -> str:
        if state.is_away and path.name == CLAIM_FILE_NAME:
            raise OSError(errno.EIO, "Input/output error")
        return read_text(path, *args, **kwargs)

    def is_there(path: Path, **kwargs: object) -> bool:
        return not (state.is_away and path.name == CLAIM_FILE_NAME) and exists(path, **kwargs)

    monkeypatch.setattr(Path, "read_text", read)
    monkeypatch.setattr(Path, "exists", is_there)
    monkeypatch.setattr(vault_claim, "_pause", state.pause)
    monkeypatch.setattr(vault_claim, "_now", lambda: state.now)
    return state


def _events(exits: list) -> list[str]:
    for _level, event, fields in exits:
        safe_log.render_event(event, fields)
    return [event for _level, event, _fields in exits]


def test_a_save_waits_while_the_storage_is_away_and_is_committed_once_it_is_back(
    notes: Path, exits: list, storage: Storage,
) -> None:
    storage.meanwhile = [lambda: None, storage.back]
    session = SafeSession()
    session.execute("INSERT INTO replaced_check VALUES (?)", ("typed meanwhile",))
    session.commit()
    session.close()
    assert _said(notes) == ["typed meanwhile"]
    assert _events(exits) == ["vault.claim_unreadable", "vault.claim_read_again"]


def test_a_file_waits_for_the_storage_too(notes: Path, exits: list, storage: Storage) -> None:
    storage.meanwhile = [storage.back]
    session = FileSession()
    session.connection().execute("CREATE TABLE IF NOT EXISTS replaced_check (said TEXT)")
    session.connection().execute("INSERT INTO replaced_check VALUES ('after')")
    session.commit()
    session.close()
    assert _events(exits) == ["vault.claim_unreadable", "vault.claim_read_again"]


def test_a_process_replaced_while_the_storage_was_away_commits_nothing(
    notes: Path, hosted: Path, exits: list, storage: Storage,
) -> None:
    _claim(hosted, f"{THE_NEXT}\n")
    storage.meanwhile = [storage.back]
    session = SafeSession()
    session.execute("INSERT INTO replaced_check VALUES (?)", ("too late",))
    with pytest.raises(ClaimLost) as stopped:
        session.commit()
    session.close()
    assert stopped.value.status == EXIT_CLAIM_LOST
    assert _said(notes) == []


def test_storage_away_for_too_long_ends_the_process_with_a_status_that_is_started_again(
    notes: Path, exits: list, storage: Storage,
) -> None:
    began = storage.now
    session = SafeSession()
    session.execute("INSERT INTO replaced_check VALUES (?)", ("never answered",))
    with pytest.raises(ClaimLost) as stopped:
        session.commit()
    session.close()
    assert stopped.value.status == EXIT_CLAIM_NOT_READ != EXIT_CLAIM_LOST
    assert storage.now - began == CLAIM_WAIT_LIMIT_SECONDS
    assert _said(notes) == []
    assert _events(exits) == ["vault.claim_unreadable", "vault.claim_not_read"]


def test_a_start_that_cannot_read_the_claim_fails_and_has_not_lost_it(hosted: Path, exits: list, storage: Storage) -> None:
    with pytest.raises(OSError, match="Input/output error"):
        require_claim_held(hosted)
    assert exits == []


def test_off_the_hosted_service_a_save_reads_no_claim(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, storage: Storage) -> None:
    monkeypatch.delenv(DEPLOYMENT_VARIABLE_NAME, raising=False)
    monkeypatch.delenv(CLAIM_GENERATION_VARIABLE_NAME, raising=False)
    require_claim_held_to_commit(tmp_path)
    assert storage.now == 1000.0
    assert ClaimWatch.of_vault(tmp_path) is None


# --- A process nobody uses finds out too (the hosted service, 2026-12-27) ---


def test_an_idle_process_that_was_replaced_exits_at_the_next_look(hosted: Path, exits: list) -> None:
    watch = ClaimWatch.of_vault(hosted)
    assert watch is not None
    watch.look()
    assert exits == []
    _claim(hosted, f"{THE_NEXT}\n")
    with pytest.raises(ClaimLost) as stopped:
        watch.look()
    assert stopped.value.status == EXIT_CLAIM_LOST
    assert exits == [("ERROR", "vault.claim_lost", {"generation": THIS_PROCESS, "found": THE_NEXT, "file": "another"})]


def test_an_idle_process_goes_on_until_the_file_names_another(hosted: Path, exits: list, storage: Storage) -> None:
    watch = ClaimWatch.of_vault(hosted)
    assert watch is not None
    watch.look()  # the storage answers with an error
    storage.back()
    (hosted / CLAIM_FILE_NAME).unlink()
    watch.look()
    _claim(hosted, "garbage\n")
    watch.look()
    assert exits == []
    _claim(hosted, f"{THE_NEXT}\n")
    with pytest.raises(ClaimLost):
        watch.look()


def test_the_watch_looks_by_itself_from_the_start_to_the_stop(hosted: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(vault_claim, "CLAIM_WATCH_INTERVAL_SECONDS", 0.0)
    watch = ClaimWatch.of_vault(hosted)
    assert watch is not None
    looked = threading.Event()
    monkeypatch.setattr(watch, "look", looked.set)
    watch.start()
    assert looked.wait(timeout=30)
    watch.stop()
    watch._thread.join(timeout=30)
    assert not watch._thread.is_alive()
