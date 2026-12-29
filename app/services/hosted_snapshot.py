"""Snapshots of a hosted vault, written for the hosted service's uploader
(docs/ready-to-build/commit-and-shutdown-protocol.md §4 and §4.1).

A snapshot is a folder `<snapshot id>/` in the vault's snapshot area (app/db/snapshot_area.py):
a copy of the notes database and of the files catalog, both taken with no change landing between
them, and `manifest.json`, written last. Stored files are not copied: the manifest names the
ones the catalog's copy refers to, and the vault keeps them until the uploader has taken the
snapshot away (blob_store.py). One of them that is not on disk is named under `missing` as well,
and the snapshot is still taken. Copying needs no key, so a locked vault is snapshotted as it is.

Nothing here changes anything in the area, or removes anything from a finished snapshot. Every
file is created new, in a folder created new; the manifest is written under another name,
synced, and given its name by a hard link, so a folder holds `manifest.json` only when
everything in it is complete. A stop in the middle leaves a folder with no manifest; the next
start that serves the vault removes it (delete_unfinished_snapshots_at_start).

When each is taken:
- before an upgrade, by the start that stops because no snapshot is confirmed (main.py);
- at a start, when the vault changed since the last snapshot that said it held the vault as it
  was (a stop that took none: a kill, a crash, a lost host);
- every hour in which something was written, and when the uploader leaves a request
  (SnapshotSchedule);
- at a stop the process was asked for (app/main.py).

A file in the vault's own folder, `current-snapshot`, names the last snapshot after which
nothing was written, with the size and time of each database file then. A start reads it to
tell whether the vault changed; any write changes those, so a file left by mistake proves
nothing.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator, Mapping
from contextlib import closing, contextmanager
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import secrets
import sqlite3
import threading
import time

from app.db.vault_claim import is_claim_file_readable, require_claim_held
from app.db.blob_store import BlobStore, blob_store_for_database, resolve_file_catalog_path
from app.db.files_sql import fetch_all_blob_ids
from app.db.live_recovery import recover_pending_change
from app.db.snapshot_area import (
    HOURLY_STOPS_AT_FINISHED_SNAPSHOTS,
    MANIFEST_FILE_NAME,
    MANIFEST_FORMAT,
    delete_unfinished_snapshot_folders,
    finished_snapshots,
    is_request_id,
    request_file_ids,
    snapshot_directory,
    waiting_request_ids,
)
from app.db.storage_errors import is_storage_away, plain_sqlite_code
from app.services import safe_log
from app.services.bulk_operation import bulk_operation_guard
from app.services.exception_capture import CapturedExceptionContext
from app.services.storage_watch import storage_watch
from app.version import __version__

HOURLY = "hourly"
GRACEFUL_STOP = "graceful_stop"
AFTER_ABRUPT_STOP = "after_abrupt_stop"
BEFORE_UPGRADE = "before_upgrade"
ON_REQUEST = "on_request"
SNAPSHOT_REASONS = frozenset({HOURLY, GRACEFUL_STOP, AFTER_ABRUPT_STOP, BEFORE_UPGRADE, ON_REQUEST})

CURRENT_SNAPSHOT_FILE_NAME = "current-snapshot"
# The manifest under the name it is written as, before the hard link gives it its own. It
# stays beside the manifest: MetaList removes nothing from a finished snapshot.
_UNPUBLISHED_SUFFIX = ".partial"
_ID_SUFFIX_BYTES = 4
_MANIFEST_INDENT = 2
_SECONDS_IN_AN_HOUR = 3_600
# How often the schedule looks for a request and at the clock (agreed 2026-12-02: about 30 s).
SCHEDULE_INTERVAL_SECONDS = 30.0
_EMPTY = 0


@dataclass(frozen=True)
class _FileStamp:
    """A live database file as it was when a snapshot copied it."""

    name: str
    size: int
    modified_ns: int


@dataclass(frozen=True)
class TakenSnapshot:
    snapshot_id: str
    # Each live database file when it was copied; None when a write-ahead log still held
    # changes then, so its size and time prove nothing later.
    live_files: tuple[_FileStamp, ...] | None


def _sync_directory(path: Path) -> None:
    if os.name == "nt":
        return  # Windows cannot open a directory this way; the files in it are synced themselves.
    descriptor = os.open(path, os.O_RDONLY)
    try:
        os.fsync(descriptor)
    finally:
        os.close(descriptor)


def _sync_file(path: Path) -> None:
    # Opened for update only so that every system can sync it (Windows refuses to sync a file
    # opened for reading); nothing is written to it.
    with open(path, "r+b") as handle:
        os.fsync(handle.fileno())


def _sha256_of(path: Path) -> str:
    with open(path, "rb") as handle:
        return hashlib.file_digest(handle, "sha256").hexdigest()


def new_snapshot_id(*, now: datetime) -> str:
    """Its time in UTC and a random ending, so ids sort by time and two never match."""
    assert now.tzinfo is not None, "a snapshot's time needs its zone"
    return f"{now.astimezone(timezone.utc):%Y%m%dT%H%M%SZ}-{secrets.token_hex(_ID_SUFFIX_BYTES)}"


def _database_uri(path: Path, *, mode: str) -> str:
    return f"{path.resolve().as_uri()}?{mode}"


def _write_ahead_log_of(database_path: Path) -> Path:
    return database_path.with_name(f"{database_path.name}-wal")


def _copy_database(source: Path, target: Path) -> None:
    """A complete copy of a live database at this instant, as one new file. `mode=rw` so a
    database that is missing fails instead of being created empty; VACUUM INTO refuses a
    target that exists."""
    with closing(sqlite3.connect(_database_uri(source, mode="mode=rw"), uri=True, isolation_level=None)) as connection:
        # Moves what the write-ahead log holds into the database file, so the copy reads one file.
        connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchall()
        connection.execute("VACUUM INTO ?", (str(target),))


def _read_copy(path: Path) -> sqlite3.Connection:
    """A copy opened to read it: `immutable`, so SQLite makes no file beside it."""
    return sqlite3.connect(_database_uri(path, mode="mode=ro&immutable=1"), uri=True)


def _stamp_of(database_path: Path) -> _FileStamp | None:
    """The live file's size and time, or None while its write-ahead log holds changes."""
    log_path = _write_ahead_log_of(database_path)
    if log_path.exists() and log_path.stat().st_size != _EMPTY:
        return None
    status = database_path.stat()
    return _FileStamp(name=database_path.name, size=status.st_size, modified_ns=status.st_mtime_ns)


def _stamps_of(database_paths: tuple[Path, ...]) -> tuple[_FileStamp, ...] | None:
    stamps = tuple(_stamp_of(path) for path in database_paths)
    if any(stamp is None for stamp in stamps):
        return None
    return tuple(stamp for stamp in stamps if stamp is not None)


@contextmanager
def _nothing_else_writes() -> Iterator[None]:
    """At a start the vault's server is not serving yet: nothing else can change the vault."""
    yield


def _publish_manifest(folder: Path, manifest: Mapping[str, object]) -> None:
    unpublished = folder / f"{MANIFEST_FILE_NAME}{_UNPUBLISHED_SUFFIX}"
    with open(unpublished, "x", encoding="utf-8") as handle:
        json.dump(manifest, handle, indent=_MANIFEST_INDENT)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    # Fails if the name is taken; from here on the folder is a finished snapshot.
    os.link(unpublished, folder / MANIFEST_FILE_NAME)
    _sync_directory(folder)


def _database_version_of_copy(path: Path) -> int:
    with closing(_read_copy(path)) as copy:
        return int(copy.execute("PRAGMA user_version").fetchone()[0])


def _synced_and_measured(folder: Path, name: Path) -> dict[str, object]:
    """A copied database, on storage for good, as the manifest lists it."""
    _sync_file(folder / name)
    _sync_directory((folder / name).parent)
    return {"path": name.as_posix(), "size": (folder / name).stat().st_size, "sha256": _sha256_of(folder / name)}


def _path_in_vault(store: BlobStore, blob_id: str, vault_folder: Path) -> str:
    """A stored file as a manifest names it: its path under the vault's folder."""
    return store.path_of(blob_id).relative_to(vault_folder).as_posix()


def _nothing_to_remember() -> None:
    """For a snapshot nobody compares later writes with."""


def take_snapshot(
    *, database_path: Path, directory: Path, reason: str, request_id: str | None, now: datetime, is_serving: bool,
    once_copied: Callable[[], None],
) -> TakenSnapshot:
    """Write one snapshot of the vault into the area and return its id. `is_serving` says the
    vault's server is taking requests, so the copies wait for the change running, if any, and
    hold the others off. `once_copied` runs right after the copies, before any other change
    can land: the moment the snapshot holds the vault as it is."""
    assert reason in SNAPSHOT_REASONS, reason
    assert (reason == ON_REQUEST) == (request_id is not None), "only a requested snapshot names a request"
    vault_folder = database_path.resolve().parent
    catalog_path = resolve_file_catalog_path(database_path.resolve())
    notes_name = Path(database_path.name)
    catalog_name = catalog_path.relative_to(vault_folder)

    snapshot_id = new_snapshot_id(now=now)
    folder = directory / snapshot_id
    folder.mkdir()
    (folder / catalog_name.parent).mkdir()

    store = blob_store_for_database(database_path.resolve())
    holding_writer = _nothing_else_writes
    if is_serving:
        holding_writer = bulk_operation_guard.holding_the_one_writer
    # The lifecycle lock from before the catalog is copied until its stored files are pinned:
    # none the copy names can go in between.
    with holding_writer(), store.lifecycle_lock:
        # A replaced process's copy is not the vault's (vault_claim.py).
        require_claim_held(vault_folder)
        _copy_database(database_path, folder / notes_name)
        _copy_database(catalog_path, folder / catalog_name)
        live_files = _stamps_of((database_path, catalog_path))
        once_copied()
        with closing(_read_copy(folder / catalog_name)) as catalog_copy:
            blob_ids = sorted(fetch_all_blob_ids(catalog_copy))
        store.pin(blob_ids)
    try:
        # Named, not fatal (the hosted service, 2026-12-03): one lost file must not stop the
        # backup of everything else. Its uploader raises the alarm on a `missing` with entries.
        missing_blob_ids = store.absent(blob_ids)
        if missing_blob_ids:
            safe_log.log_event("ERROR", "snapshot.stored_files_missing", count=len(missing_blob_ids))
        # Published only while it is still this process's vault: the uploader takes a finished one.
        require_claim_held(vault_folder)
        _publish_manifest(folder, {
            "format": MANIFEST_FORMAT,
            "id": snapshot_id,
            "vault": vault_folder.name,
            "taken_at": now.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "reason": reason,
            "database_version": _database_version_of_copy(folder / notes_name),
            "metalist_version": __version__,
            "files": [_synced_and_measured(folder, name) for name in (notes_name, catalog_name)],
            "stored_files": [_path_in_vault(store, blob_id, vault_folder) for blob_id in blob_ids],
            "missing": [_path_in_vault(store, blob_id, vault_folder) for blob_id in missing_blob_ids],
            "request": request_id,
        })
        _sync_directory(directory)
    finally:
        # A stored file retired meanwhile stays: the manifest names it now (blob_store.py).
        store.unpin(blob_ids)
    return TakenSnapshot(snapshot_id=snapshot_id, live_files=live_files)


# --- The vault's own note of its last snapshot ---


def _current_snapshot_path(database_path: Path) -> Path:
    return database_path.resolve().parent / CURRENT_SNAPSHOT_FILE_NAME


def record_vault_unchanged_since(taken: TakenSnapshot, *, database_path: Path) -> None:
    """Note, in the vault's folder, that this snapshot holds the vault as it is. Written only
    when nothing writes to the vault any more: at a stop, or by a start that stops."""
    if taken.live_files is None:
        return
    note_path = _current_snapshot_path(database_path)
    unfinished = note_path.with_name(f"{note_path.name}.tmp")
    note = {
        "snapshot": taken.snapshot_id,
        "databases": [{"name": stamp.name, "size": stamp.size, "modified_ns": stamp.modified_ns} for stamp in taken.live_files],
    }
    with open(unfinished, "w", encoding="utf-8") as handle:
        json.dump(note, handle)
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(unfinished, note_path)
    _sync_directory(note_path.parent)


def snapshot_holding_vault_as_it_is(*, database_path: Path) -> str | None:
    """The id of the snapshot the vault's note names, when the vault has not changed since;
    None with no note, or when a database file is not as the note says."""
    note_path = _current_snapshot_path(database_path)
    if not note_path.is_file():
        return None
    note = json.loads(note_path.read_text(encoding="utf-8"))
    noted = tuple(
        _FileStamp(name=str(entry["name"]), size=int(entry["size"]), modified_ns=int(entry["modified_ns"]))
        for entry in note["databases"]
    )
    if _stamps_of((database_path.resolve(), resolve_file_catalog_path(database_path.resolve()))) != noted:
        return None
    return str(note["snapshot"])


def _forget_current_snapshot(*, database_path: Path) -> None:
    """A start that will serve: the vault is about to change."""
    note_path = _current_snapshot_path(database_path)
    if note_path.is_file():
        note_path.unlink()


# --- When a start takes one ---


def snapshot_before_upgrade(*, database_path: Path, environ: Mapping[str, str], now: datetime) -> str:
    """The start that stops because the vault would upgrade with no confirmed snapshot writes
    that snapshot itself, unless one that holds the vault as it is waits in the area already
    (a second such start). It only copies: no table is set up. Returns the id of the snapshot
    in the area that holds the vault as it is."""
    directory = snapshot_directory(environ=environ)
    assert directory is not None, "only a hosted start waits for a snapshot"
    current = snapshot_holding_vault_as_it_is(database_path=database_path)
    if current is not None and current in {snapshot.snapshot_id for snapshot in finished_snapshots(directory)}:
        return current
    taken = take_snapshot(
        database_path=database_path, directory=directory, reason=BEFORE_UPGRADE, request_id=None, now=now, is_serving=False,
        once_copied=_nothing_to_remember,
    )
    record_vault_unchanged_since(taken, database_path=database_path)
    return taken.snapshot_id


class StartsLookedAt:
    """The vaults this process has compared with their last snapshot. A start opens its vault
    more than once before it serves, and writes to it in between (the launcher saves the
    vault's port, 2026-12-02); only the first opening finds the vault as the stop left it."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._vaults: set[Path] = set()

    def is_first_look_at(self, database_path: Path) -> bool:
        with self._lock:
            if database_path in self._vaults:
                return False
            self._vaults.add(database_path)
            return True


this_process_starts = StartsLookedAt()


def snapshot_at_start_if_vault_changed(
    *, database_path: Path, environ: Mapping[str, str], now: datetime, starts: StartsLookedAt,
) -> None:
    """Before a start writes anything to a hosted vault: when the vault is not as its last
    snapshot left it, the stop before took none (a kill, a crash), so one is taken now. Called
    wherever a start first opens the vault to write (server_runtime.py, app/main.py); only the
    first call of a process does anything. A vault no server has served yet has nothing to
    copy: its files catalog is made by its first start, after this
    (file_storage.bootstrap_file_registry), while its notes database is there already, made
    empty by the launcher."""
    directory = snapshot_directory(environ=environ)
    if directory is None or not resolve_file_catalog_path(database_path.resolve()).is_file():
        return
    if not starts.is_first_look_at(database_path.resolve()):
        return
    # A change to the vault's storage that the stop interrupted is undone first, as opening
    # the vault would do a moment later: the snapshot holds a vault that is whole.
    recover_pending_change(database_path)
    is_unchanged = snapshot_holding_vault_as_it_is(database_path=database_path) is not None
    _forget_current_snapshot(database_path=database_path)
    if is_unchanged:
        return
    take_snapshot(
        database_path=database_path, directory=directory, reason=AFTER_ABRUPT_STOP, request_id=None, now=now, is_serving=False,
        once_copied=_nothing_to_remember,
    )


def delete_unfinished_snapshots_at_start(*, environ: Mapping[str, str]) -> None:
    """A start that will serve a hosted vault removes the snapshot folders a stop left with no
    manifest (the maintainer, 2026-12-02), once its own first snapshot is taken and before the
    schedule runs: nothing of this process is being written then. Not called where a command
    only opens the vault (server_runtime.py): a server beside it may be in the middle of one."""
    directory = snapshot_directory(environ=environ)
    if directory is None:
        return
    deleted = delete_unfinished_snapshot_folders(directory)
    if deleted:
        safe_log.log_event("INFO", "snapshot.unfinished_deleted", count=len(deleted))


def snapshot_at_graceful_stop(*, database_path: Path, environ: Mapping[str, str], now: datetime) -> None:
    """The last thing a hosted vault's server does when asked to stop: requests have ended, so
    this snapshot holds everything the vault acknowledged."""
    directory = snapshot_directory(environ=environ)
    if directory is None:
        return
    taken = take_snapshot(
        database_path=database_path, directory=directory, reason=GRACEFUL_STOP, request_id=None, now=now, is_serving=True,
        once_copied=_nothing_to_remember,
    )
    record_vault_unchanged_since(taken, database_path=database_path)


# --- While the vault is served ---


class SnapshotSchedule:
    """The hourly snapshots and the requested ones of a served vault. `look` is called every
    SCHEDULE_INTERVAL_SECONDS by one thread; it remembers what the databases looked like at
    the last snapshot, so an hour in which nothing was written takes none."""

    def __init__(self, *, database_path: Path, directory: Path, started: float) -> None:
        self._database_path = database_path
        self._directory = directory
        self._hour_began = started
        # Each stays open: SQLite tells a connection whether another one committed since it last asked.
        self._watching = tuple(
            sqlite3.connect(_database_uri(path, mode="mode=ro"), uri=True, check_same_thread=False)
            for path in (database_path.resolve(), resolve_file_catalog_path(database_path.resolve()))
        )
        self._seen_at_last_snapshot = self._data_versions()
        self._seen_when_copied = self._seen_at_last_snapshot
        self._request_names_reported: set[str] = set()
        self.is_hourly_stopped = False

    def _data_versions(self) -> tuple[int, ...]:
        return tuple(int(connection.execute("PRAGMA data_version").fetchone()[0]) for connection in self._watching)

    def _remember_databases_as_copied(self) -> None:
        # Read after the copy, which moves the number itself (it empties the write-ahead log),
        # and before another change can land.
        self._seen_when_copied = self._data_versions()

    def look(self, *, now: datetime, clock: float) -> None:
        self._report_request_names_that_are_no_id()
        for request_id in waiting_request_ids(self._directory):
            self._take(reason=ON_REQUEST, request_id=request_id, now=now)
        self._note_whether_hourly_stopped()
        if clock - self._hour_began < _SECONDS_IN_AN_HOUR:
            return
        if not self.is_hourly_stopped and self._data_versions() != self._seen_at_last_snapshot:
            self._take(reason=HOURLY, request_id=None, now=now)
        # Only now: one that failed is still due at the next look.
        self._hour_began = clock

    def _take(self, *, reason: str, request_id: str | None, now: datetime) -> None:
        began = time.perf_counter()
        take_snapshot(
            database_path=self._database_path, directory=self._directory, reason=reason, request_id=request_id, now=now,
            is_serving=True, once_copied=self._remember_databases_as_copied,
        )
        self._seen_at_last_snapshot = self._seen_when_copied
        safe_log.log_event("INFO", "snapshot.taken", reason=reason, seconds=time.perf_counter() - began)

    def _note_whether_hourly_stopped(self) -> None:
        """Hourly snapshots stop while the area holds as many finished ones as the uploader was
        to have taken away; the others are still taken."""
        waiting = len(finished_snapshots(self._directory))
        is_stopped = waiting >= HOURLY_STOPS_AT_FINISHED_SNAPSHOTS
        if is_stopped and not self.is_hourly_stopped:
            safe_log.log_event("WARNING", "snapshot.hourly_stopped", waiting=waiting)
        if self.is_hourly_stopped and not is_stopped:
            safe_log.log_event("INFO", "snapshot.hourly_resumed", waiting=waiting)
        self.is_hourly_stopped = is_stopped

    def _report_request_names_that_are_no_id(self) -> None:
        for name in request_file_ids(self._directory):
            if not is_request_id(name) and name not in self._request_names_reported:
                self._request_names_reported.add(name)
                # The name is the hosted service's text: the log says only that one was passed over.
                safe_log.log_event("ERROR", "snapshot.request_ignored")

    def close(self) -> None:
        for connection in self._watching:
            connection.close()


HOURLY_RUNNING = "running"
HOURLY_STOPPED = "stopped"
HOURLY_FAILED = "failed"

# After a failed pass the next waits a minute, then twice as long each time, up to an hour: a try
# can leave an unfinished folder, which only a start removes (snapshot_area.py).
_FIRST_WAIT_AFTER_A_FAILURE_SECONDS = 60
_LONGEST_WAIT_AFTER_A_FAILURE_SECONDS = 3_600


def _is_worth_another_try(error: BaseException) -> bool:
    """What the storage says (away, full, busy) can pass; a statement SQLite can't run stays wrong."""
    if isinstance(error, sqlite3.OperationalError):
        return plain_sqlite_code(error) != sqlite3.SQLITE_ERROR
    return isinstance(error, OSError)


class ServedVaultSnapshots:
    """The schedule of the vault this process serves, on a thread of its own, from the server's
    start to its stop."""

    def __init__(self, *, database_path: Path, directory: Path) -> None:
        self._schedule = SnapshotSchedule(database_path=database_path, directory=directory, started=time.monotonic())
        self._vault_folder = database_path.resolve().parent
        self._stopping = threading.Event()
        # 0 while the last pass went well.
        self._wait_after_failure = 0
        self._next_try_at = time.monotonic()
        self._thread = threading.Thread(target=self._run, name="metalist-hosted-snapshots", daemon=True)

    def _run(self) -> None:
        while not self._stopping.wait(SCHEDULE_INTERVAL_SECONDS):
            self.look(now=datetime.now(timezone.utc), clock=time.monotonic())

    def look(self, *, now: datetime, clock: float) -> None:
        """One pass. An error from the storage does not end the schedule (2026-12-27): the pass is
        tried again later, and the health answer says `failed` until one goes well."""
        # While the vault's storage answers with errors there is nothing to copy.
        if clock < self._next_try_at or not is_claim_file_readable(self._vault_folder):
            return
        storage_failed = CapturedExceptionContext(
            OSError, sqlite3.OperationalError, boundary="app/services/hosted_snapshot.py:look:storage_failed",
        )
        with storage_failed:
            self._schedule.look(now=now, clock=clock)
        error = storage_failed.captured_exception
        if error is None:
            self._wait_after_failure = 0
            return
        if not _is_worth_another_try(error):
            raise error
        if is_storage_away(error):
            storage_watch.doubt()
        self._wait_after_failure = min(
            max(self._wait_after_failure + self._wait_after_failure, _FIRST_WAIT_AFTER_A_FAILURE_SECONDS), _LONGEST_WAIT_AFTER_A_FAILURE_SECONDS,
        )
        self._next_try_at = clock + self._wait_after_failure
        safe_log.log_event("ERROR", "snapshot.failed", error_type=type(error).__name__, again_in=self._wait_after_failure)

    def start(self) -> None:
        self._thread.start()

    def hourly_state(self) -> str:
        """For the health answer: whether hourly snapshots are taken, have stopped because the
        uploader is behind, or the last pass failed (which the log holds)."""
        has_ended = not self._thread.is_alive() and not self._stopping.is_set()
        if has_ended or self._wait_after_failure > 0:
            return HOURLY_FAILED
        if self._schedule.is_hourly_stopped:
            return HOURLY_STOPPED
        return HOURLY_RUNNING

    def stop(self) -> None:
        """Ends the thread, waiting for a snapshot it is in the middle of."""
        self._stopping.set()
        self._thread.join()
        self._schedule.close()


def served_vault_snapshots(*, database_path: Path, environ: Mapping[str, str]) -> ServedVaultSnapshots | None:
    """The schedule for a hosted vault's server; None anywhere else."""
    directory = snapshot_directory(environ=environ)
    if directory is None:
        return None
    return ServedVaultSnapshots(database_path=database_path, directory=directory)


# --- How long a stop waits for the requests running ---

DRAIN_VARIABLE_NAME = "METALIST_DRAIN_SECONDS"
# Until the container says otherwise: longer than the page keeps sending a change again (8 s),
# far below a container's usual 30 s between the stop signal and the kill.
HOSTED_DRAIN_SECONDS = 10


def drain_seconds(*, environ: Mapping[str, str]) -> int | None:
    """How long the server waits, once asked to stop, for the requests running before it ends
    them and takes the last snapshot. On the hosted service a bound, so the snapshot is taken
    before the container is killed; elsewhere none, as before."""
    if snapshot_directory(environ=environ) is None:
        return None
    if DRAIN_VARIABLE_NAME not in environ:
        return HOSTED_DRAIN_SECONDS
    written = environ[DRAIN_VARIABLE_NAME]
    if not written.isascii() or not written.isdigit() or int(written) < 1:
        raise RuntimeError(f"{DRAIN_VARIABLE_NAME} must be a whole number of seconds, 1 or more, got: {written!r}")
    return int(written)
