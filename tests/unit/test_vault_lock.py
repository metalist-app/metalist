"""A hosted vault's databases are locked by the process that serves them, with SQLite's index in
its memory and no `-shm` file (app/db/vault_lock.py; docs/design/hosted-search-stall.md)."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import subprocess
import sys

import pytest

import main
from app.db import vault_lock
from app.db.blob_store import resolve_file_catalog_path
from app.db.file_session import FileSession
from app.db.live_recovery import LiveDatabaseRecovery
from app.db.vault_claim import CLAIM_FILE_NAME, CLAIM_GENERATION_VARIABLE_NAME, EXIT_CLAIM_LOST
from app.db.vault_lock import HeldDatabases, wait_until_vault_is_free
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT, PERSONAL_DEPLOYMENT
from app.models.database import SafeSession
from app.services.hosted_snapshot import SnapshotSchedule, _copy_database

REPOSITORY = Path(__file__).resolve().parents[2]
SERVED_VAULT_START = "def _run_namespace_server_for_current_env("
pytestmark = pytest.mark.skipif(os.name == "nt", reason="POSIX only")

# What another process gets when it opens a database: its rows are there to read, or it is refused.
_OPEN_ELSEWHERE = """
import sqlite3, sys
connection = sqlite3.connect(sys.argv[1], timeout=0)
try:
    connection.execute("SELECT count(*) FROM sqlite_master").fetchone()
    print("opened")
except sqlite3.OperationalError as error:
    print(error.sqlite_errorname)
"""
# Another machine's server: it holds the database until it is killed.
_HOLD_ELSEWHERE = """
import sqlite3, sys
connection = sqlite3.connect(f"file:{sys.argv[1]}?mode=rw&vfs=unix-excl", uri=True)
connection.execute("PRAGMA journal_mode=WAL")
connection.execute("CREATE TABLE IF NOT EXISTS kept (text TEXT)")
connection.execute("INSERT INTO kept VALUES ('Morning run')")
connection.commit()
print("holding", flush=True)
sys.stdin.read()
"""


def _opened_elsewhere(path: Path) -> str:
    looked = subprocess.run(
        [sys.executable, "-c", _OPEN_ELSEWHERE, str(path)], capture_output=True, text=True, encoding="utf-8", check=True,
    )
    return looked.stdout.strip()


@pytest.fixture
def vault(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Path:
    """The path of a hosted vault's notes database, made by the sessions as at a first start."""
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT)
    monkeypatch.setenv(CLAIM_GENERATION_VARIABLE_NAME, "1")
    database_path = tmp_path / "vaults" / "dana" / "dana.metalist.db"
    database_path.parent.mkdir(parents=True)
    (database_path.parent / CLAIM_FILE_NAME).write_text("1\n", encoding="ascii")
    monkeypatch.setattr(SafeSession, "_db_path", database_path)
    monkeypatch.setattr(SafeSession, "_use_memory", False)
    monkeypatch.setattr(SafeSession, "_bootstrapped_databases", set())
    SafeSession().close()
    FileSession().close()
    return database_path


@pytest.fixture
def held() -> Iterator[HeldDatabases]:
    databases = HeldDatabases()
    yield databases
    databases.release()


@pytest.fixture
def elsewhere(vault: Path) -> Iterator[subprocess.Popen[str]]:
    """Another process holding the vault's notes database."""
    holder = subprocess.Popen(
        [sys.executable, "-c", _HOLD_ELSEWHERE, str(vault)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        text=True, encoding="utf-8",
    )
    assert holder.stdout is not None
    assert holder.stdout.readline().strip() == "holding"
    yield holder
    holder.kill()
    holder.communicate()


def _when_logged(monkeypatch: pytest.MonkeyPatch, *, waiting: Callable[[], None]) -> list[str]:
    """Returns the events the wait logs, and runs `waiting` when it says that it waits."""
    logged: list[str] = []

    def log_event(level: str, event: str, **fields: object) -> None:
        logged.append(event)
        if event == "vault.lock_waiting":
            waiting()

    monkeypatch.setattr(vault_lock.safe_log, "log_event", log_event)
    return logged


# --- While the vault is served ---


def _both(vault: Path) -> tuple[Path, Path]:
    return vault, resolve_file_catalog_path(vault)


def test_no_other_process_opens_a_served_vault_and_its_index_is_no_file(vault: Path, held: HeldDatabases) -> None:
    held.hold(vault, environ=os.environ)
    sessions = (SafeSession(), FileSession())
    for path in _both(vault):
        assert _opened_elsewhere(path) == "SQLITE_BUSY"
        assert not Path(f"{path}-shm").exists()
    for session in sessions:
        session.close()
    for path in _both(vault):
        assert _opened_elsewhere(path) == "SQLITE_BUSY"


def test_sessions_checks_and_snapshots_of_the_process_share_the_vault_and_keep_the_lock(
    vault: Path, held: HeldDatabases, tmp_path: Path,
) -> None:
    held.hold(vault, environ=os.environ)
    schedule = SnapshotSchedule(database_path=vault, directory=tmp_path, started=0.0)
    seen = schedule._data_versions()
    session = SafeSession()
    session.connection().execute("CREATE TABLE kept (text TEXT)")
    session.connection().execute("INSERT INTO kept VALUES ('Morning run')")
    session.commit()
    # As the check every 5 seconds opens it (namespace_runtime_guard.py).
    with closing(sqlite3.connect(f"file:{vault}?mode=ro", uri=True)) as check:
        assert check.execute("SELECT text FROM kept").fetchall() == [("Morning run",)]
    assert schedule._data_versions() != seen
    session.close()
    copy = tmp_path / "copy.db"
    _copy_database(vault, copy)
    with closing(sqlite3.connect(copy)) as copied:
        assert copied.execute("SELECT text FROM kept").fetchall() == [("Morning run",)]
    schedule.close()
    assert _opened_elsewhere(vault) == "SQLITE_BUSY"
    assert not Path(f"{vault}-shm").exists()


@pytest.mark.parametrize("ends", ["commit", "rollback"])
def test_a_password_change_keeps_the_lock(vault: Path, held: HeldDatabases, ends: str) -> None:
    held.hold(vault, environ=os.environ)
    change = LiveDatabaseRecovery(vault)
    change.begin()
    session = SafeSession()
    session.connection().execute("CREATE TABLE kept (text TEXT)")
    session.commit()
    session.close()
    getattr(change, ends)()
    for path in _both(vault):
        assert _opened_elsewhere(path) == "SQLITE_BUSY"
    with closing(sqlite3.connect(vault)) as after:
        tables = after.execute("SELECT count(*) FROM sqlite_master WHERE name = 'kept'").fetchone()[0]
    assert tables == {"commit": 1, "rollback": 0}[ends]


def test_a_database_not_yet_in_write_ahead_log_mode_is_put_in_it_and_stays_locked(vault: Path, held: HeldDatabases) -> None:
    with closing(sqlite3.connect(vault)) as connection:
        assert connection.execute("PRAGMA journal_mode=DELETE").fetchone() == ("delete",)
    held.hold(vault, environ=os.environ)
    with closing(sqlite3.connect(vault)) as plain:
        plain.execute("CREATE TABLE kept (text TEXT)")
        plain.commit()
    assert _opened_elsewhere(vault) == "SQLITE_BUSY"


def test_a_new_vaults_catalog_is_held_once_it_exists(vault: Path, held: HeldDatabases) -> None:
    catalog = resolve_file_catalog_path(vault)
    catalog.unlink()
    held.hold(vault, environ=os.environ)
    FileSession().close()
    assert _opened_elsewhere(catalog) == "opened"
    held.hold(vault, environ=os.environ)
    assert _opened_elsewhere(catalog) == "SQLITE_BUSY"


def test_away_from_the_hosted_service_nothing_is_locked(vault: Path, held: HeldDatabases, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(CLAIM_GENERATION_VARIABLE_NAME)
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, PERSONAL_DEPLOYMENT)
    held.hold(vault, environ=os.environ)
    wait_until_vault_is_free(vault, environ=os.environ)
    session = SafeSession()
    assert _opened_elsewhere(vault) == "opened"
    session.close()


# --- A start while another process still holds the vault ---


def test_a_start_waits_until_the_other_process_is_gone(
    vault: Path, elsewhere: subprocess.Popen[str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    logged = _when_logged(monkeypatch, waiting=elsewhere.kill)
    wait_until_vault_is_free(vault, environ=os.environ)
    assert logged == ["vault.lock_waiting", "vault.lock_taken"]
    with closing(sqlite3.connect(vault)) as connection:
        assert connection.execute("SELECT text FROM kept").fetchall() == [("Morning run",)]


def test_a_start_says_so_when_the_other_process_never_goes(
    vault: Path, elsewhere: subprocess.Popen[str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    logged = _when_logged(monkeypatch, waiting=lambda: None)
    monkeypatch.setattr(vault_lock, "LOCK_WAIT_LIMIT_SECONDS", 0.0)
    with pytest.raises(RuntimeError, match="Another process still holds dana.metalist.db"):
        wait_until_vault_is_free(vault, environ=os.environ)
    assert logged == ["vault.lock_not_given"]
    assert elsewhere.poll() is None


def test_a_start_replaced_while_it_waits_leaves_as_any_replaced_process_does(
    vault: Path, elsewhere: subprocess.Popen[str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    def replaced() -> None:
        (vault.parent / CLAIM_FILE_NAME).write_text("2\n", encoding="ascii")

    def leave(status: int) -> None:
        raise SystemExit(status)

    _when_logged(monkeypatch, waiting=replaced)
    monkeypatch.setattr("app.db.vault_claim._leave", leave)
    with pytest.raises(SystemExit) as left:
        wait_until_vault_is_free(vault, environ=os.environ)
    assert left.value.code == EXIT_CLAIM_LOST
    assert elsewhere.poll() is None


def test_the_wait_changes_no_file_of_a_vault_whose_server_was_killed(vault: Path, elsewhere: subprocess.Popen[str]) -> None:
    elsewhere.kill()
    elsewhere.wait()
    before = {path.name: path.read_bytes() for path in vault.parent.iterdir() if path.is_file()}
    assert before[f"{vault.name}-wal"] != b""
    wait_until_vault_is_free(vault, environ=os.environ)
    assert {path.name: path.read_bytes() for path in vault.parent.iterdir() if path.is_file()} == before


def _names(database_path: Path) -> list[str]:
    with closing(sqlite3.connect(database_path)) as connection:
        return [row[0] for row in connection.execute("SELECT name FROM saved ORDER BY rowid")]


# One process's saves, each a commit, and then it is gone without closing anything.
_SAVE_AND_DIE = """
import os, sqlite3, sys
connection = sqlite3.connect(f"file:{sys.argv[1]}?mode=rw&vfs=unix-excl", uri=True)
connection.execute("CREATE TABLE IF NOT EXISTS saved (name TEXT)")
for name in sys.argv[2:]:
    connection.execute("INSERT INTO saved VALUES (?)", (name,))
    connection.commit()
os._exit(0)
"""


def _save_and_die(database_path: Path, *names: str) -> None:
    subprocess.run([sys.executable, "-c", _SAVE_AND_DIE, str(database_path), *names], check=True, timeout=60)


@pytest.mark.parametrize("which", ["notes", "files"])
def test_a_replaced_process_that_finishes_a_save_late_harms_no_save_of_the_next(vault: Path, which: str) -> None:
    # The hosted service, 2026-12-27: a save hung in its commit while the storage was cut off, and
    # reached the log 15 seconds after the next process had the vault's lock.
    database_path = {"notes": vault, "files": resolve_file_catalog_path(vault)}[which]
    log_path = Path(f"{database_path}-wal")
    _save_and_die(database_path, "before the cut")
    whole = log_path.stat().st_size
    _save_and_die(database_path, "late")
    with log_path.open("r+b") as held_by_the_replaced:
        held_by_the_replaced.seek(whole)
        late_save = held_by_the_replaced.read()
        assert late_save != b""
        held_by_the_replaced.truncate(whole)

        wait_until_vault_is_free(vault, environ=os.environ)
        saves = [f"save {number}" for number in range(5)]
        _save_and_die(database_path, *saves)
        held_by_the_replaced.seek(whole)
        held_by_the_replaced.write(late_save)
    assert _names(database_path) == ["before the cut", *saves]


def test_a_start_replaced_while_it_makes_the_new_log_leaves_the_next_ones_alone(
    vault: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _save_and_die(vault, "kept")
    copy_log = vault_lock.shutil.copy

    def replaced_meanwhile(source: Path, target: Path) -> None:
        copy_log(source, target)
        (vault.parent / CLAIM_FILE_NAME).write_text("2\n", encoding="ascii")

    def leave(status: int) -> None:
        raise SystemExit(status)

    log = Path(f"{vault}-wal")
    before = log.stat().st_ino
    monkeypatch.setattr(vault_lock.shutil, "copy", replaced_meanwhile)
    monkeypatch.setattr("app.db.vault_claim._leave", leave)
    with pytest.raises(SystemExit) as left:
        wait_until_vault_is_free(vault, environ=os.environ)
    assert left.value.code == EXIT_CLAIM_LOST
    assert log.stat().st_ino == before


def test_a_vault_with_no_database_yet_has_nothing_to_wait_for(vault: Path) -> None:
    new_vault = vault.parent / "new.metalist.db"
    resolve_file_catalog_path(vault).unlink()
    wait_until_vault_is_free(new_vault, environ=os.environ)
    assert not new_vault.exists()


# --- Where a start does it ---


def test_a_start_waits_for_the_vault_before_anything_opens_it(vault: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    done: list[tuple[str, Path]] = []
    monkeypatch.setattr(main, "wait_until_vault_is_free", lambda path, *, environ: done.append(("waited for", path)))
    monkeypatch.setattr(main, "recover_pending_namespaces", lambda directory: done.append(("opened those in", directory)))
    monkeypatch.setattr(main, "resolve_startup_environment", lambda **_: "production")
    vaults = vault.parent.parent
    main._prepare_namespaces_for_startup(namespaces_directory=vaults, repo_root=REPOSITORY)
    assert done == [("waited for", vault), ("opened those in", vaults)]


def test_the_vault_is_held_before_the_app_starts_its_first_thread() -> None:
    source = (REPOSITORY / "main.py").read_text(encoding="utf-8")
    start = source[source.index(SERVED_VAULT_START):]
    assert start.index("this_process_holds.hold(") < start.index("from app.main import app as metalist_app")
