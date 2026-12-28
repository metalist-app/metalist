"""A hosted vault's snapshots for the hosted service's uploader
(docs/ready-to-build/commit-and-shutdown-protocol.md §4 and §4.1; app/services/hosted_snapshot.py,
app/db/snapshot_area.py): both databases copied at one instant into a new folder, the manifest
written last, nothing in the area ever changed or removed."""

from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone
import errno
import hashlib
import json
import math
import os
from pathlib import Path
import shutil
import sqlite3
import sys
import threading
import time

import pytest

import main as main_module

from app.db import vault_claim as vault_claim_module
from app.db.vault_claim import CLAIM_FILE_NAME, CLAIM_GENERATION_VARIABLE_NAME
from app.db.blob_store import StoredBlob, blob_store_for_database, resolve_file_catalog_path
from app.db.file_schema import initialize_file_schema
from app.db.snapshot_area import (
    HOURLY_STOPS_AT_FINISHED_SNAPSHOTS,
    MANIFEST_FILE_NAME,
    REQUEST_FILE_PREFIX,
    SNAPSHOT_DIRECTORY_VARIABLE_NAME,
    delete_unfinished_snapshot_folders,
    finished_snapshots,
    is_snapshot_id,
    snapshot_directory,
    stored_file_names_listed,
    stored_file_names_snapshots_need,
    waiting_request_ids,
)
from app.db.upgrade_snapshot import (
    EXIT_UPGRADE_NEEDS_SNAPSHOT,
    SNAPSHOT_VARIABLE_NAME,
    UpgradeNeedsSnapshot,
    require_snapshot_before_setting_up_tables,
    require_snapshot_before_upgrade,
)
from app.db.version import CURRENT_DATABASE_VERSION
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT, SELF_HOSTED_DEPLOYMENT
from app.services import hosted_snapshot, safe_log
from app.services.bulk_operation import bulk_operation_guard
from app.services.hosted_snapshot import (
    AFTER_ABRUPT_STOP,
    BEFORE_UPGRADE,
    DRAIN_VARIABLE_NAME,
    GRACEFUL_STOP,
    HOSTED_DRAIN_SECONDS,
    HOURLY,
    ON_REQUEST,
    ServedVaultSnapshots,
    SnapshotSchedule,
    StartsLookedAt,
    delete_unfinished_snapshots_at_start,
    drain_seconds,
    new_snapshot_id,
    served_vault_snapshots,
    snapshot_at_graceful_stop,
    snapshot_at_start_if_vault_changed,
    snapshot_before_upgrade,
    snapshot_holding_vault_as_it_is,
    take_snapshot,
)
from app.version import __version__

NOON = datetime(2026, 12, 2, 12, 0, 0, tzinfo=timezone.utc)
DATABASE_VERSION = 23
APP = Path(__file__).resolve().parents[2] / "app"
AN_HOUR = 3_600.0
WAIT_TO_SEE_IT_HELD_SECONDS = 0.3


def _vault(tmp_path: Path, contents: dict[str, bytes]) -> tuple[Path, dict[str, StoredBlob]]:
    """A vault's two databases, in write-ahead-log mode as MetaList keeps them, and its stored files."""
    database_path = tmp_path / "vaults" / "fixture" / "fixture.metalist.db"
    database_path.parent.mkdir(parents=True)
    # The hosted control plane's claim file, naming the generation _hosted starts with (vault_claim.py).
    (database_path.parent / CLAIM_FILE_NAME).write_text(f"{GENERATION}\n", encoding="ascii")
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        connection.execute("CREATE TABLE notes (text TEXT)")
        connection.execute("INSERT INTO notes VALUES ('Morning run')")
        connection.execute(f"PRAGMA user_version = {DATABASE_VERSION}")
        connection.commit()
    catalog_path = resolve_file_catalog_path(database_path)
    catalog_path.parent.mkdir()
    store = blob_store_for_database(database_path)
    stored = {file_id: store.write(content, is_encrypted=False) for file_id, content in contents.items()}
    with closing(sqlite3.connect(catalog_path)) as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        initialize_file_schema(connection)
        for file_id, blob in stored.items():
            _add_to_catalog(connection, file_id=file_id, blob=blob)
        connection.commit()
    return database_path, stored


def _add_to_catalog(connection: sqlite3.Connection, *, file_id: str, blob: StoredBlob) -> None:
    connection.execute(
        "INSERT INTO files (id, title, metadata_json, blob_id, blob_seal, created_at, updated_at) VALUES (?, 't', '{}', ?, ?, 'now', 'now')",
        (file_id, blob.blob_id, blob.seal.to_bytes()),
    )


def _area(tmp_path: Path) -> Path:
    area = tmp_path / "snapshots"
    area.mkdir()
    return area


GENERATION = 7


def _hosted(area: Path) -> dict[str, str]:
    return {
        DEPLOYMENT_VARIABLE_NAME: HOSTED_DEPLOYMENT, SNAPSHOT_DIRECTORY_VARIABLE_NAME: str(area),
        CLAIM_GENERATION_VARIABLE_NAME: str(GENERATION),
    }


def _take(database_path: Path, area: Path, *, reason: str, at: datetime) -> str:
    return take_snapshot(
        database_path=database_path, directory=area, reason=reason, request_id=None, now=at, is_serving=False, once_copied=hosted_snapshot._nothing_to_remember,
    ).snapshot_id


def _manifest(area: Path, snapshot_id: str) -> dict:
    return json.loads((area / snapshot_id / MANIFEST_FILE_NAME).read_text(encoding="utf-8"))


def _notes_in(database_path: Path) -> list[str]:
    with closing(sqlite3.connect(f"{database_path.as_uri()}?mode=ro&immutable=1", uri=True)) as connection:
        return [row[0] for row in connection.execute("SELECT text FROM notes ORDER BY rowid")]


def _write_note(database_path: Path, text: str) -> None:
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("INSERT INTO notes VALUES (?)", (text,))
        connection.commit()


def _every_file(folder: Path) -> dict[str, bytes]:
    return {path.relative_to(folder).as_posix(): path.read_bytes() for path in sorted(folder.rglob("*")) if path.is_file()}


# --- One snapshot ---


def test_a_snapshot_is_a_folder_with_both_databases_and_a_manifest(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    area = _area(tmp_path)

    snapshot_id = _take(database_path, area, reason=HOURLY, at=NOON)

    assert snapshot_id.startswith("20261202T120000Z-")
    folder = area / snapshot_id
    assert set(_every_file(folder)) == {
        "fixture.metalist.db", "files/catalog.db", MANIFEST_FILE_NAME, f"{MANIFEST_FILE_NAME}.partial",
    }
    manifest = _manifest(area, snapshot_id)
    assert {key: manifest[key] for key in ("format", "id", "vault", "taken_at", "reason", "database_version", "metalist_version", "request")} == {
        "format": 1, "id": snapshot_id, "vault": "fixture", "taken_at": "2026-12-02T12:00:00Z", "reason": HOURLY,
        "database_version": DATABASE_VERSION, "metalist_version": __version__, "request": None,
    }
    assert [entry["path"] for entry in manifest["files"]] == ["fixture.metalist.db", "files/catalog.db"]
    for entry in manifest["files"]:
        copied = (folder / entry["path"]).read_bytes()
        assert entry["size"] == len(copied) and entry["sha256"] == hashlib.sha256(copied).hexdigest()
    assert manifest["stored_files"] == sorted(f"files/blobs/{blob.blob_id[:2]}/{blob.blob_id}.mlb" for blob in stored.values())
    for path in manifest["stored_files"]:
        assert (database_path.parent / path).is_file()
    assert manifest["missing"] == []
    assert _notes_in(folder / "fixture.metalist.db") == ["Morning run"]


def test_a_stored_file_that_is_not_on_disk_is_named_as_missing_and_the_snapshot_is_still_taken(tmp_path: Path) -> None:
    # The hosted service, 2026-12-03: one lost file must not stop the backup of everything
    # else; its uploader raises the alarm on a `missing` that is not empty.
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes", "plan": b"plan bytes"})
    area = _area(tmp_path)
    paths = {name: f"files/blobs/{blob.blob_id[:2]}/{blob.blob_id}.mlb" for name, blob in stored.items()}
    for lost in ("report", "plan"):
        (database_path.parent / paths[lost]).unlink()

    snapshot_id = _take(database_path, area, reason=HOURLY, at=NOON)

    manifest = _manifest(area, snapshot_id)
    assert manifest["stored_files"] == sorted(paths.values())
    assert manifest["missing"] == sorted([paths["report"], paths["plan"]])
    assert _notes_in(area / snapshot_id / "fixture.metalist.db") == ["Morning run"]


def test_a_snapshot_holds_what_the_write_ahead_log_held(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    # A second connection keeps the log from being folded into the database when the writer closes.
    with closing(sqlite3.connect(database_path)) as reader:
        reader.execute("SELECT count(*) FROM notes").fetchall()
        _write_note(database_path, "Typed a moment ago")
        assert database_path.with_name("fixture.metalist.db-wal").stat().st_size > 0

        snapshot_id = _take(database_path, area, reason=HOURLY, at=NOON)

    assert _notes_in(area / snapshot_id / "fixture.metalist.db") == ["Morning run", "Typed a moment ago"]
    assert _notes_in(database_path) == ["Morning run", "Typed a moment ago"]


def test_a_requested_snapshot_names_its_request(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)

    taken = take_snapshot(
        database_path=database_path, directory=area, reason=ON_REQUEST, request_id="req-7f3a", now=NOON, is_serving=False, once_copied=hosted_snapshot._nothing_to_remember,
    )

    assert _manifest(area, taken.snapshot_id)["request"] == "req-7f3a"


def test_a_snapshot_never_writes_into_a_folder_that_exists(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    first = _take(database_path, area, reason=HOURLY, at=NOON)
    before = _every_file(area)
    monkeypatch.setattr(hosted_snapshot, "new_snapshot_id", lambda *, now: first)

    with pytest.raises(FileExistsError):
        _take(database_path, area, reason=HOURLY, at=NOON)

    assert _every_file(area) == before


def test_a_vault_with_no_database_is_not_snapshotted_and_none_is_made(tmp_path: Path) -> None:
    database_path = tmp_path / "vaults" / "fixture" / "fixture.metalist.db"
    database_path.parent.mkdir(parents=True)
    area = _area(tmp_path)

    with pytest.raises(sqlite3.OperationalError):
        _take(database_path, area, reason=HOURLY, at=NOON)

    assert not database_path.exists()
    assert finished_snapshots(area) == ()


def test_a_stop_before_the_manifest_leaves_an_unfinished_folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)

    def stopped(folder: Path, manifest: dict) -> None:
        raise KeyboardInterrupt

    monkeypatch.setattr(hosted_snapshot, "_publish_manifest", stopped)
    with pytest.raises(KeyboardInterrupt):
        _take(database_path, area, reason=HOURLY, at=NOON)

    assert len(list(area.iterdir())) == 1
    assert finished_snapshots(area) == ()
    # The next one is taken beside it; the unfinished folder stays as it was left.
    monkeypatch.undo()
    left = _every_file(area)
    later = _take(database_path, area, reason=HOURLY, at=NOON.replace(hour=13))
    assert [snapshot.snapshot_id for snapshot in finished_snapshots(area)] == [later]
    assert left.items() <= _every_file(area).items()


# --- Unfinished folders go at a start (the maintainer, 2026-12-02) ---


def _unfinished(database_path: Path, area: Path, monkeypatch: pytest.MonkeyPatch, *, at: datetime) -> Path:
    """A snapshot a stop interrupted before its manifest had its name."""
    before = set(area.iterdir())

    def stopped(folder: Path, manifest: dict) -> None:
        raise KeyboardInterrupt

    monkeypatch.setattr(hosted_snapshot, "_publish_manifest", stopped)
    with pytest.raises(KeyboardInterrupt):
        _take(database_path, area, reason=HOURLY, at=at)
    monkeypatch.undo()
    (folder,) = set(area.iterdir()) - before
    return folder


def test_a_start_deletes_the_unfinished_folders_and_nothing_else_in_the_area(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    finished = _take(database_path, area, reason=HOURLY, at=NOON)
    unfinished = _unfinished(database_path, area, monkeypatch, at=NOON.replace(hour=13))
    assert (unfinished / "files" / "catalog.db").is_file()
    # A manifest written, synced and not yet given its name: still unfinished.
    (unfinished / f"{MANIFEST_FILE_NAME}.partial").write_text("{}", encoding="utf-8")
    (area / f"{REQUEST_FILE_PREFIX}try-1").write_bytes(b"")
    # Not named as a snapshot is: not MetaList's, whatever it holds.
    (area / "kept-by-the-uploader").mkdir()
    (area / "kept-by-the-uploader" / "notes.txt").write_text("its own", encoding="utf-8")
    # Named as a snapshot is, and no folder.
    (area / new_snapshot_id(now=NOON.replace(hour=14))).write_text("a plain file", encoding="utf-8")
    kept = {name: content for name, content in _every_file(area).items() if not name.startswith(f"{unfinished.name}/")}
    logged: list[tuple[str, dict]] = []
    monkeypatch.setattr(safe_log, "log_event", lambda level, event, **fields: logged.append((event, fields)))

    delete_unfinished_snapshots_at_start(environ=_hosted(area))

    assert not unfinished.exists()
    assert _every_file(area) == kept
    assert (area / "kept-by-the-uploader").is_dir()
    assert [snapshot.snapshot_id for snapshot in finished_snapshots(area)] == [finished]
    assert logged == [("snapshot.unfinished_deleted", {"count": 1})]
    # Nothing unfinished: nothing deleted, nothing said.
    delete_unfinished_snapshots_at_start(environ=_hosted(area))
    assert _every_file(area) == kept
    assert len(logged) == 1


def test_away_from_the_hosted_service_a_start_deletes_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    unfinished = _unfinished(database_path, area, monkeypatch, at=NOON)
    left = _every_file(area)

    delete_unfinished_snapshots_at_start(
        environ={DEPLOYMENT_VARIABLE_NAME: SELF_HOSTED_DEPLOYMENT, SNAPSHOT_DIRECTORY_VARIABLE_NAME: str(area)},
    )

    assert unfinished.is_dir()
    assert _every_file(area) == left


def test_a_folder_the_uploader_is_removing_at_the_same_moment_is_no_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # The uploader removes a confirmed snapshot's manifest, then the rest; a start in between
    # sees a folder with no manifest and removes it too.
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    unfinished = _unfinished(database_path, area, monkeypatch, at=NOON)
    unlink = Path.unlink

    def unlink_after_the_uploader_took_the_folder(path: Path, *, missing_ok: bool) -> None:
        shutil.rmtree(unfinished, ignore_errors=True)
        unlink(path, missing_ok=missing_ok)

    monkeypatch.setattr(Path, "unlink", unlink_after_the_uploader_took_the_folder)

    assert delete_unfinished_snapshot_folders(area) == (unfinished.name,)
    assert list(area.iterdir()) == []


def test_every_snapshot_id_made_is_one_the_area_knows_as_a_snapshot() -> None:
    assert is_snapshot_id(new_snapshot_id(now=NOON))
    assert is_snapshot_id("20261202T101500Z-3f9a1c2e")
    for other in ("kept-by-the-uploader", ".request-try-1", "20261202T101500Z-3f9a1c2e.partial", ".20261202T101500Z-3f9a1c2e"):
        assert not is_snapshot_id(other)


# --- The area ---


def test_only_the_hosted_service_has_a_snapshot_area(tmp_path: Path) -> None:
    area = _area(tmp_path)

    assert snapshot_directory(environ={}) is None
    assert snapshot_directory(environ={DEPLOYMENT_VARIABLE_NAME: SELF_HOSTED_DEPLOYMENT, SNAPSHOT_DIRECTORY_VARIABLE_NAME: str(area)}) is None
    assert snapshot_directory(environ=_hosted(area)) == area
    assert stored_file_names_snapshots_need(environ={}) == frozenset()


def test_a_hosted_vault_must_name_a_snapshot_area_that_exists(tmp_path: Path) -> None:
    with pytest.raises(RuntimeError, match="METALIST_SNAPSHOT_DIR must name"):
        snapshot_directory(environ={DEPLOYMENT_VARIABLE_NAME: HOSTED_DEPLOYMENT})
    with pytest.raises(RuntimeError, match="full path of a folder that exists"):
        snapshot_directory(environ=_hosted(tmp_path / "missing"))
    with pytest.raises(RuntimeError, match="full path of a folder that exists"):
        snapshot_directory(environ={DEPLOYMENT_VARIABLE_NAME: HOSTED_DEPLOYMENT, SNAPSHOT_DIRECTORY_VARIABLE_NAME: "snapshots"})


def test_finished_snapshots_are_listed_oldest_first_with_what_they_name(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes"})
    area = _area(tmp_path)
    later = _take(database_path, area, reason=GRACEFUL_STOP, at=NOON.replace(hour=14))
    earlier = _take(database_path, area, reason=HOURLY, at=NOON)
    (area / "20261202T130000Z-unfinished").mkdir()
    (area / f"{REQUEST_FILE_PREFIX}req-1").write_bytes(b"")
    (area / "a-stray-file").write_bytes(b"")

    listed = finished_snapshots(area)

    assert [(snapshot.snapshot_id, snapshot.reason, snapshot.database_version) for snapshot in listed] == [
        (earlier, HOURLY, DATABASE_VERSION), (later, GRACEFUL_STOP, DATABASE_VERSION),
    ]
    assert stored_file_names_listed(area) == {f"{stored['report'].blob_id}.mlb"}
    assert stored_file_names_snapshots_need(environ=_hosted(area)) == {f"{stored['report'].blob_id}.mlb"}


def test_a_request_waits_until_a_finished_snapshot_names_it(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    for name in ("req-b", "req-a", "not an id!"):
        (area / f"{REQUEST_FILE_PREFIX}{name}").write_bytes(b"")

    assert waiting_request_ids(area) == ("req-a", "req-b")

    take_snapshot(database_path=database_path, directory=area, reason=ON_REQUEST, request_id="req-a", now=NOON, is_serving=False, once_copied=hosted_snapshot._nothing_to_remember)
    assert waiting_request_ids(area) == ("req-b",)


# --- Stored files a snapshot names ---


def test_a_stored_file_a_finished_snapshot_names_outlives_its_retiring(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path, stored = _vault(tmp_path, {"drawing": b"first drawing"})
    area = _area(tmp_path)
    for name, value in _hosted(area).items():
        monkeypatch.setenv(name, value)
    store = blob_store_for_database(database_path)
    snapshot_id = _take(database_path, area, reason=HOURLY, at=NOON)
    edited = store.write(b"second drawing", is_encrypted=False)

    # Editing the drawing retires its first stored file; a replaced one no snapshot names goes at once.
    store.retire([stored["drawing"].blob_id, edited.blob_id])

    assert store.contains(stored["drawing"].blob_id)
    assert not store.contains(edited.blob_id)
    # While the snapshot waits, the sweep keeps it too; once the uploader has removed the snapshot, it goes.
    assert store.sweep(referenced_blob_ids=set(), grace_seconds=0) == 0
    shutil.rmtree(area / snapshot_id)
    assert store.sweep(referenced_blob_ids=set(), grace_seconds=0) == 1
    assert not store.contains(stored["drawing"].blob_id)


def test_a_stored_file_retired_while_its_snapshot_is_written_stays(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path, stored = _vault(tmp_path, {"drawing": b"first drawing"})
    area = _area(tmp_path)
    for name, value in _hosted(area).items():
        monkeypatch.setenv(name, value)
    store = blob_store_for_database(database_path)
    publish = hosted_snapshot._publish_manifest

    def retire_then_publish(folder: Path, manifest: dict) -> None:
        store.retire([stored["drawing"].blob_id])
        publish(folder, manifest)

    monkeypatch.setattr(hosted_snapshot, "_publish_manifest", retire_then_publish)
    snapshot_id = _take(database_path, area, reason=HOURLY, at=NOON)

    assert _manifest(area, snapshot_id)["stored_files"] == [f"files/blobs/{stored['drawing'].blob_id[:2]}/{stored['drawing'].blob_id}.mlb"]
    assert store.contains(stored["drawing"].blob_id)


def test_away_from_the_hosted_service_a_retired_stored_file_goes_at_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path, stored = _vault(tmp_path, {"drawing": b"first drawing"})
    area = _area(tmp_path)
    monkeypatch.delenv(DEPLOYMENT_VARIABLE_NAME, raising=False)
    monkeypatch.setenv(SNAPSHOT_DIRECTORY_VARIABLE_NAME, str(area))
    store = blob_store_for_database(database_path)
    _take(database_path, area, reason=HOURLY, at=NOON)

    store.retire([stored["drawing"].blob_id])

    assert not store.contains(stored["drawing"].blob_id)


# --- At a start and at a stop ---


def _reasons(area: Path) -> list[str]:
    return [snapshot.reason for snapshot in finished_snapshots(area)]


def test_the_start_that_waits_for_a_snapshot_writes_it_once(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    before = {name: (database_path.parent / name).read_bytes() for name in ("fixture.metalist.db", "files/catalog.db")}

    snapshot_before_upgrade(database_path=database_path, environ=_hosted(area), now=NOON)
    snapshot_before_upgrade(database_path=database_path, environ=_hosted(area), now=NOON.replace(minute=5))

    assert _reasons(area) == [BEFORE_UPGRADE]
    # Only copied: the vault's databases are byte for byte as they were.
    assert {name: (database_path.parent / name).read_bytes() for name in before} == before


def test_the_start_that_waits_writes_another_once_the_first_is_gone_or_stale(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    snapshot_before_upgrade(database_path=database_path, environ=_hosted(area), now=NOON)

    # The release before ran once more and wrote: the snapshot no longer holds the vault as it is.
    _write_note(database_path, "Written by the release before")
    snapshot_before_upgrade(database_path=database_path, environ=_hosted(area), now=NOON.replace(minute=5))
    assert _reasons(area) == [BEFORE_UPGRADE, BEFORE_UPGRADE]
    assert _notes_in(area / finished_snapshots(area)[1].snapshot_id / "fixture.metalist.db") == ["Morning run", "Written by the release before"]

    # The uploader took both away: the hosted service still waits for one, so one is written.
    for snapshot in finished_snapshots(area):
        shutil.rmtree(area / snapshot.snapshot_id)
    snapshot_before_upgrade(database_path=database_path, environ=_hosted(area), now=NOON.replace(minute=10))
    assert _reasons(area) == [BEFORE_UPGRADE]


def test_a_start_after_a_stop_that_took_a_snapshot_takes_none(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    snapshot_at_graceful_stop(database_path=database_path, environ=_hosted(area), now=NOON)
    assert snapshot_holding_vault_as_it_is(database_path=database_path) == finished_snapshots(area)[0].snapshot_id

    snapshot_at_start_if_vault_changed(database_path=database_path, environ=_hosted(area), now=NOON.replace(hour=13), starts=StartsLookedAt())

    assert _reasons(area) == [GRACEFUL_STOP]
    # The vault is about to change: its note of the last snapshot is gone.
    assert snapshot_holding_vault_as_it_is(database_path=database_path) is None
    assert not (database_path.parent / hosted_snapshot.CURRENT_SNAPSHOT_FILE_NAME).exists()


def test_a_start_after_a_stop_that_took_none_takes_one_before_serving(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    snapshot_at_graceful_stop(database_path=database_path, environ=_hosted(area), now=NOON)
    snapshot_at_start_if_vault_changed(database_path=database_path, environ=_hosted(area), now=NOON.replace(hour=13), starts=StartsLookedAt())
    _write_note(database_path, "Saved, then the host was lost")

    snapshot_at_start_if_vault_changed(database_path=database_path, environ=_hosted(area), now=NOON.replace(hour=14), starts=StartsLookedAt())

    assert _reasons(area) == [GRACEFUL_STOP, AFTER_ABRUPT_STOP]
    assert _notes_in(area / finished_snapshots(area)[1].snapshot_id / "fixture.metalist.db") == ["Morning run", "Saved, then the host was lost"]


def test_only_a_starts_first_look_at_its_vault_counts(tmp_path: Path) -> None:
    """A start opens its vault several times and writes in between: the launcher saves the
    vault's port before the server looks (found 2026-12-02 in a real start, which took a
    snapshot after every clean stop)."""
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    snapshot_at_graceful_stop(database_path=database_path, environ=_hosted(area), now=NOON)
    this_start = StartsLookedAt()

    snapshot_at_start_if_vault_changed(database_path=database_path, environ=_hosted(area), now=NOON.replace(hour=13), starts=this_start)
    _write_note(database_path, "The launcher's own write")
    snapshot_at_start_if_vault_changed(database_path=database_path, environ=_hosted(area), now=NOON.replace(hour=13), starts=this_start)

    assert _reasons(area) == [GRACEFUL_STOP]


def test_a_note_of_a_snapshot_proves_nothing_once_the_vault_was_written(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    snapshot_at_graceful_stop(database_path=database_path, environ=_hosted(area), now=NOON)
    # Something wrote to the vault without a serving start having removed the note.
    _write_note(database_path, "Written behind the note's back")

    snapshot_at_start_if_vault_changed(database_path=database_path, environ=_hosted(area), now=NOON.replace(hour=13), starts=StartsLookedAt())

    assert _reasons(area) == [GRACEFUL_STOP, AFTER_ABRUPT_STOP]


def test_a_new_vault_and_a_vault_elsewhere_take_no_snapshot_at_a_start(tmp_path: Path) -> None:
    area = _area(tmp_path)
    # A vault's first start finds its notes database made already, empty, and no files catalog
    # (found 2026-12-02 in a real start: it failed on the missing catalog).
    new_vault = tmp_path / "vaults" / "new" / "new.metalist.db"
    new_vault.parent.mkdir(parents=True)
    with closing(sqlite3.connect(new_vault)) as connection:
        connection.execute("CREATE TABLE notes (text TEXT)")
        connection.execute(f"PRAGMA user_version = {DATABASE_VERSION}")
        connection.commit()
    snapshot_at_start_if_vault_changed(database_path=new_vault, environ=_hosted(area), now=NOON, starts=StartsLookedAt())

    database_path, _ = _vault(tmp_path / "elsewhere", {})
    snapshot_at_start_if_vault_changed(database_path=database_path, environ={}, now=NOON, starts=StartsLookedAt())
    snapshot_at_graceful_stop(database_path=database_path, environ={}, now=NOON)

    assert list(area.iterdir()) == []
    assert not (database_path.parent / hosted_snapshot.CURRENT_SNAPSHOT_FILE_NAME).exists()


def test_a_snapshot_of_a_served_vault_waits_for_the_change_running(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    taking = threading.Thread(
        target=snapshot_at_graceful_stop, kwargs={"database_path": database_path, "environ": _hosted(area), "now": NOON},
    )

    bulk_operation_guard.claim_mutation_slot()
    try:
        taking.start()
        taking.join(timeout=WAIT_TO_SEE_IT_HELD_SECONDS)
        assert taking.is_alive() and finished_snapshots(area) == ()
        # No database is copied while the change runs: the folder is there, and empty of them.
        assert not list(area.glob("*/*.db"))
    finally:
        bulk_operation_guard.release_mutation_slot()
    taking.join()

    assert _reasons(area) == [GRACEFUL_STOP]


# --- While the vault is served ---


def _schedule(database_path: Path, area: Path) -> SnapshotSchedule:
    return SnapshotSchedule(database_path=database_path, directory=area, started=0.0)


def test_an_hour_in_which_nothing_was_written_takes_no_snapshot(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    schedule = _schedule(database_path, area)

    schedule.look(now=NOON, clock=AN_HOUR)
    assert _reasons(area) == []

    _write_note(database_path, "Lunch")
    schedule.look(now=NOON, clock=AN_HOUR + 30)
    assert _reasons(area) == [], "the hour is not over"
    schedule.look(now=NOON.replace(hour=13), clock=2 * AN_HOUR)
    assert _reasons(area) == [HOURLY]

    # The snapshot itself is no write: the next hour takes none.
    schedule.look(now=NOON.replace(hour=14), clock=3 * AN_HOUR)
    assert _reasons(area) == [HOURLY]
    schedule.close()


def test_a_stored_file_added_is_a_write_too(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    schedule = _schedule(database_path, area)
    added = blob_store_for_database(database_path).write(b"a photo", is_encrypted=False)
    with closing(sqlite3.connect(resolve_file_catalog_path(database_path))) as connection:
        _add_to_catalog(connection, file_id="photo", blob=added)
        connection.commit()

    schedule.look(now=NOON, clock=AN_HOUR)

    assert _reasons(area) == [HOURLY]
    schedule.close()


def test_each_request_gets_one_snapshot_at_the_next_look(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    schedule = _schedule(database_path, area)
    for name in ("req-b", "req-a"):
        (area / f"{REQUEST_FILE_PREFIX}{name}").write_bytes(b"")

    schedule.look(now=NOON, clock=30.0)
    schedule.look(now=NOON.replace(minute=1), clock=60.0)

    # Taken in one second, so their ids sort by their random endings.
    assert sorted((snapshot.reason, snapshot.request_id) for snapshot in finished_snapshots(area)) == [(ON_REQUEST, "req-a"), (ON_REQUEST, "req-b")]
    # MetaList removes nothing in the area: the request files are the uploader's to remove.
    assert sorted(path.name for path in area.glob(f"{REQUEST_FILE_PREFIX}*")) == [f"{REQUEST_FILE_PREFIX}req-a", f"{REQUEST_FILE_PREFIX}req-b"]
    schedule.close()


def test_hourly_snapshots_stop_while_six_wait_and_the_others_are_still_taken(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    logged: list[tuple[str, str]] = []
    monkeypatch.setattr(hosted_snapshot.safe_log, "log_event", lambda level, event, **fields: logged.append((level, event)))
    for hour in range(HOURLY_STOPS_AT_FINISHED_SNAPSHOTS):
        _take(database_path, area, reason=HOURLY, at=NOON.replace(hour=hour))
    schedule = _schedule(database_path, area)
    _write_note(database_path, "Lunch")

    schedule.look(now=NOON, clock=AN_HOUR)
    schedule.look(now=NOON, clock=AN_HOUR + 30)

    assert schedule.is_hourly_stopped
    assert len(finished_snapshots(area)) == HOURLY_STOPS_AT_FINISHED_SNAPSHOTS
    assert logged == [("WARNING", "snapshot.hourly_stopped")], "said once, not at every look"

    (area / f"{REQUEST_FILE_PREFIX}req-a").write_bytes(b"")
    schedule.look(now=NOON.replace(minute=1), clock=AN_HOUR + 60)
    assert _reasons(area)[-1] == ON_REQUEST

    # The uploader caught up: the next hour's snapshot is taken again.
    for snapshot in finished_snapshots(area)[:2]:
        shutil.rmtree(area / snapshot.snapshot_id)
    _write_note(database_path, "Dinner")
    schedule.look(now=NOON.replace(hour=13), clock=2 * AN_HOUR)
    assert not schedule.is_hourly_stopped
    assert _reasons(area)[-1] == HOURLY
    assert ("INFO", "snapshot.hourly_resumed") in logged
    schedule.close()


def test_a_request_file_whose_name_is_no_id_is_passed_over_and_said_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    logged: list[str] = []
    monkeypatch.setattr(hosted_snapshot.safe_log, "log_event", lambda level, event, **fields: logged.append(event))
    (area / f"{REQUEST_FILE_PREFIX}not an id!").write_bytes(b"")
    schedule = _schedule(database_path, area)

    schedule.look(now=NOON, clock=30.0)
    schedule.look(now=NOON, clock=60.0)

    assert finished_snapshots(area) == ()
    assert logged == ["snapshot.request_ignored"]
    schedule.close()


def test_the_log_takes_the_snapshot_events() -> None:
    safe_log.render_event("snapshot.taken", {"reason": HOURLY, "seconds": 1.5})
    safe_log.render_event("snapshot.hourly_stopped", {"waiting": HOURLY_STOPS_AT_FINISHED_SNAPSHOTS})
    safe_log.render_event("snapshot.hourly_resumed", {"waiting": 0})
    safe_log.render_event("snapshot.request_ignored", {})
    safe_log.render_event("snapshot.unfinished_deleted", {"count": 1})
    assert safe_log.SNAPSHOT_REASONS == hosted_snapshot.SNAPSHOT_REASONS


# --- Wired into the start, the stop and the health answer ---


def test_the_command_that_stops_for_a_snapshot_writes_it_and_says_which(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
) -> None:
    database_path, _ = _vault(tmp_path, {})
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute(f"PRAGMA user_version = {CURRENT_DATABASE_VERSION - 1}")
    area = _area(tmp_path)
    for name, value in _hosted(area).items():
        monkeypatch.setenv(name, value)
    monkeypatch.delenv(SNAPSHOT_VARIABLE_NAME, raising=False)
    monkeypatch.delenv("METALIST_ORCHESTRATED_CHILD", raising=False)
    monkeypatch.setattr(sys, "argv", ["metalist"])
    monkeypatch.setattr(main_module, "main", lambda argv: require_snapshot_before_upgrade(database_path=database_path, environ=os.environ))

    for _ in range(2):
        with pytest.raises(SystemExit) as stopped:
            main_module.cli()
        assert stopped.value.code == EXIT_UPGRADE_NEEDS_SNAPSHOT

    [snapshot] = finished_snapshots(area)
    assert (snapshot.reason, snapshot.database_version) == (BEFORE_UPGRADE, CURRENT_DATABASE_VERSION - 1)
    said = capsys.readouterr().err
    assert said.count(f"Snapshot {snapshot.snapshot_id} in the snapshot area holds the vault as it is.") == 2
    assert "The vault was not upgraded." in said


def test_the_refusal_names_the_database_whether_read_from_disk_or_from_a_connection(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute(f"PRAGMA user_version = {CURRENT_DATABASE_VERSION - 1}")
        with pytest.raises(UpgradeNeedsSnapshot) as from_connection:
            require_snapshot_before_setting_up_tables(connection, environ={DEPLOYMENT_VARIABLE_NAME: HOSTED_DEPLOYMENT})
    with pytest.raises(UpgradeNeedsSnapshot) as from_disk:
        require_snapshot_before_upgrade(database_path=database_path, environ={DEPLOYMENT_VARIABLE_NAME: HOSTED_DEPLOYMENT})

    assert from_disk.value.database_path == database_path
    assert from_connection.value.database_path is not None
    assert from_connection.value.database_path.resolve() == database_path.resolve()


def test_a_served_vaults_start_looks_at_its_snapshot_before_anything_is_set_up() -> None:
    source = (APP / "main.py").read_text(encoding="utf-8")
    upgrade_check = source.index("require_snapshot_before_upgrade(database_path=SafeSession._db_path, environ=os.environ)")
    start_snapshot = source.index("snapshot_at_start_if_vault_changed(")
    assert upgrade_check < start_snapshot < source.index("back_up_before_passwordless_upgrade(SafeSession._db_path)")
    assert start_snapshot < source.index("with begin_writer() as connection:")
    # The launcher opens the vault first, and writes to it: it looks before that.
    launcher = (APP / "server_runtime.py").read_text(encoding="utf-8")
    opening = launcher.index("def _connect_namespace_database(")
    assert opening < launcher.index("snapshot_at_start_if_vault_changed(", opening) < launcher.index("sqlite3.connect(str(database_path)", opening)
    # Unfinished folders go once the start's own snapshot is taken, and only where a vault is
    # served: a command beside a running server opens the vault too, and that server may be in
    # the middle of a snapshot.
    assert start_snapshot < source.index("delete_unfinished_snapshots_at_start(environ=os.environ)") < source.index("with begin_writer() as connection:")
    assert "delete_unfinished" not in launcher
    # The last snapshot is the last shutdown step: every other one has ended its work by then.
    assert source.rindex("@app.on_event('shutdown')") < source.index("async def take_the_last_hosted_snapshot")


def test_only_a_hosted_vault_has_a_schedule_and_it_says_how_hourly_snapshots_stand(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    assert served_vault_snapshots(database_path=database_path, environ={}) is None

    served = served_vault_snapshots(database_path=database_path, environ=_hosted(area))
    assert served is not None
    served.start()
    assert served.hourly_state() == "running"
    for hour in range(HOURLY_STOPS_AT_FINISHED_SNAPSHOTS):
        _take(database_path, area, reason=HOURLY, at=NOON.replace(hour=hour))
    served._schedule.look(now=NOON, clock=0.0)
    assert served.hourly_state() == "stopped"
    served.stop()
    assert served.hourly_state() == "stopped", "a schedule ended by the stop has not failed"


def test_a_schedule_that_ended_on_an_error_says_failed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    monkeypatch.setattr(hosted_snapshot, "SCHEDULE_INTERVAL_SECONDS", 0.0)
    monkeypatch.setattr(threading, "excepthook", lambda args: None)
    served = served_vault_snapshots(database_path=database_path, environ=_hosted(area))
    assert served is not None

    def broken(*, now: datetime, clock: float) -> None:
        raise RuntimeError("the area went away")

    monkeypatch.setattr(served._schedule, "look", broken)
    served.start()
    served._thread.join()

    assert served.hourly_state() == "failed"
    served.stop()


def test_the_schedule_outlives_a_storage_that_is_away(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 2026-12-27: the first pass that met an error ended the schedule until a restart.
    database_path, _ = _vault(tmp_path, {})
    monkeypatch.setattr(hosted_snapshot, "SCHEDULE_INTERVAL_SECONDS", 0.0)
    read_text = Path.read_text
    reads: list[bool] = []

    def read(path: Path, *args: object, **kwargs: object) -> str:
        if path.name == CLAIM_FILE_NAME:
            reads.append(True)
            if len(reads) <= 3:
                raise OSError(errno.EIO, "Input/output error")
        return read_text(path, *args, **kwargs)

    monkeypatch.setattr(Path, "read_text", read)
    served = served_vault_snapshots(database_path=database_path, environ=_hosted(_area(tmp_path)))
    assert served is not None
    looked_after = []
    looked = threading.Event()

    def look(*, now: datetime, clock: float) -> None:
        looked_after.append(len(reads))
        looked.set()

    monkeypatch.setattr(served._schedule, "look", look)
    served.start()
    assert looked.wait(timeout=30)
    assert served.hourly_state() == "running"
    served.stop()
    assert looked_after[0] == 4, "no pass while the storage gave errors"


def _served(tmp_path: Path, area: Path) -> tuple[Path, ServedVaultSnapshots, float]:
    """A served vault with a change to copy, and the time by its clock when an hour has passed."""
    database_path, _ = _vault(tmp_path, {})
    served = served_vault_snapshots(database_path=database_path, environ=_hosted(area))
    assert served is not None
    _write_note(database_path, "a change")
    # Played by hand below, without its thread: as a stop leaves it, not as one that ended by itself.
    served._stopping.set()
    return database_path, served, time.monotonic() + AN_HOUR + 1


def test_a_snapshot_that_fails_halfway_is_taken_later(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 2026-12-27: the error ended the schedule, and no snapshot was taken until a restart.
    area = _area(tmp_path)
    _, served, clock = _served(tmp_path, area)
    publish = hosted_snapshot._publish_manifest

    def storage_goes_away(folder: Path, manifest: dict[str, object]) -> None:
        raise OSError(errno.EIO, "Input/output error")

    # After both databases were copied: the change must still count as not in any snapshot.
    monkeypatch.setattr(hosted_snapshot, "_publish_manifest", storage_goes_away)
    served.look(now=NOON, clock=clock)
    assert served.hourly_state() == "failed"
    monkeypatch.setattr(hosted_snapshot, "_publish_manifest", publish)
    served.look(now=NOON, clock=clock + 59)
    assert finished_snapshots(area) == (), "not before a minute has passed"
    served.look(now=NOON, clock=clock + 60)
    assert [snapshot.reason for snapshot in finished_snapshots(area)] == ["hourly"]
    assert served.hourly_state() == "running"


def test_the_waits_between_failed_snapshots_grow_to_an_hour(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _, served, clock = _served(tmp_path, _area(tmp_path))
    tries: list[float] = []

    def fails(*, now: datetime, clock: float) -> None:
        tries.append(clock)
        raise sqlite3.OperationalError("disk I/O error")

    monkeypatch.setattr(hosted_snapshot, "plain_sqlite_code", lambda error: sqlite3.SQLITE_IOERR)
    monkeypatch.setattr(served._schedule, "look", fails)
    # Whole seconds: with a fraction, rounding can put a look just before the moment it is meant for.
    began = math.ceil(clock)
    for minute in range(5 * 60):
        served.look(now=NOON, clock=float(began + 60 * minute))
    waits = [round((later - earlier) / 60) for earlier, later in zip(tries, tries[1:])]
    assert waits == [1, 2, 4, 8, 16, 32, 60, 60, 60]


def test_an_error_that_is_not_the_storages_still_ends_the_schedule(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _, served, clock = _served(tmp_path, _area(tmp_path))

    def broken(*, now: datetime, clock: float) -> None:
        sqlite3.connect(":memory:").execute("SELECT * FROM no_such")

    monkeypatch.setattr(served._schedule, "look", broken)
    with pytest.raises(sqlite3.OperationalError, match="no such table"):
        served.look(now=NOON, clock=clock)


def test_a_hosted_stop_waits_a_bounded_time_for_the_requests_running(tmp_path: Path) -> None:
    area = _area(tmp_path)

    assert drain_seconds(environ={}) is None
    assert drain_seconds(environ={DRAIN_VARIABLE_NAME: "5"}) is None
    assert drain_seconds(environ=_hosted(area)) == HOSTED_DRAIN_SECONDS
    assert drain_seconds(environ={**_hosted(area), DRAIN_VARIABLE_NAME: "25"}) == 25
    for written in ("0", "-3", "ten", "2.5", ""):
        with pytest.raises(RuntimeError, match="whole number of seconds"):
            drain_seconds(environ={**_hosted(area), DRAIN_VARIABLE_NAME: written})


def test_a_replaced_process_takes_and_publishes_no_snapshot(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # vault_claim.py: the uploader takes a finished snapshot as the vault's, so a replaced
    # process must not leave one.
    database_path, _ = _vault(tmp_path, {})
    area = _area(tmp_path)
    for name, value in _hosted(area).items():
        monkeypatch.setenv(name, value)

    def leave(status: int) -> None:
        raise RuntimeError(f"exited {status}")

    monkeypatch.setattr(vault_claim_module, "_leave", leave)
    (database_path.parent / CLAIM_FILE_NAME).write_text(f"{GENERATION + 1}\n", encoding="ascii")

    with pytest.raises(RuntimeError, match="exited 5"):
        _take(database_path, area, reason=HOURLY, at=NOON)

    assert finished_snapshots(area) == ()
