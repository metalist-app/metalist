"""A hosted vault's own copy, sent to its owner's browser (docs/future-plans/hosted-own-copy.md;
app/services/own_copy.py): the backup format, made from the live vault as it is sent, nothing
of it left on the service's disk, and the reminder's clock restarted only by a copy sent whole."""

from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path
import sqlite3
import tarfile
import threading

import pytest

from app.api.middleware.auth import AuthMiddleware
from app.api.routes import own_copy as own_copy_route
from app.config import API_PREFIX
from app.db.blob_store import StoredBlob, blob_store_for_database, resolve_file_catalog_path
from app.db.file_schema import initialize_file_schema
from app.db.schema import initialize_schema
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, refuse_own_copy_off_hosted
from app.services import own_copy
from app.services.backup_service import (
    _check_archive_would_restore,
    archive_filename_for_vault,
    restore_backup_to_paths,
    vault_archive_size_bytes,
)
from app.services.bulk_operation import bulk_operation_guard
from app.services.input_errors import InputRejected
from app.services.own_copy import (
    TICKET_SECONDS,
    WORK_FOLDER_NAME,
    OwnCopyTickets,
    delete_work_a_stop_left,
    own_copy_pieces,
    work_folder_of,
)

NOON = datetime(2026, 12, 3, 12, 0, 0, tzinfo=timezone.utc)
APP = Path(__file__).resolve().parents[2] / "app"
WAIT_TO_SEE_IT_HELD_SECONDS = 0.3
SIGNED_IN = "the session that asked"


def _vault(tmp_path: Path, contents: dict[str, bytes]) -> tuple[Path, dict[str, StoredBlob]]:
    """A vault as MetaList keeps one: its notes, files/catalog.db and one stored file per file."""
    database_path = tmp_path / "vaults" / "fixture" / "fixture.metalist.db"
    database_path.parent.mkdir(parents=True)
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        initialize_schema(connection)
        connection.execute("CREATE TABLE marker (text TEXT)")
        connection.execute("INSERT INTO marker VALUES ('Morning run')")
        connection.commit()
    catalog_path = resolve_file_catalog_path(database_path)
    catalog_path.parent.mkdir()
    store = blob_store_for_database(database_path)
    stored = {file_id: store.write(content, is_encrypted=False) for file_id, content in contents.items()}
    with closing(sqlite3.connect(catalog_path)) as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        initialize_file_schema(connection)
        for file_id, blob in stored.items():
            connection.execute(
                "INSERT INTO files (id, title, metadata_json, blob_id, blob_seal, created_at, updated_at) "
                "VALUES (?, 't', '{}', ?, ?, 'now', 'now')",
                (file_id, blob.blob_id, blob.seal.to_bytes()),
            )
        connection.commit()
    return database_path, stored


def _markers(database_path: Path) -> list[str]:
    with closing(sqlite3.connect(database_path)) as connection:
        return [row[0] for row in connection.execute("SELECT text FROM marker ORDER BY rowid")]


def _add_marker(database_path: Path, text: str) -> None:
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("INSERT INTO marker VALUES (?)", (text,))
        connection.commit()


@pytest.fixture
def remembered(monkeypatch: pytest.MonkeyPatch) -> list[tuple[datetime, str]]:
    """What a download wrote as the reminder's clock, for a session still signed in."""
    seen: list[tuple[datetime, str]] = []
    monkeypatch.setattr(own_copy.token_service, "verify_token", lambda token: token == SIGNED_IN)
    monkeypatch.setattr(
        own_copy, "remember_own_copy_downloaded", lambda *, moment, token: seen.append((moment, token)),
    )
    return seen


def _saved(database_path: Path, tmp_path: Path, *, token: str) -> Path:
    """The download as the browser saves it, under the name the server gives it."""
    downloads = tmp_path / "the person's Downloads"
    downloads.mkdir(exist_ok=True)
    saved = downloads / archive_filename_for_vault(database_path, now_utc=NOON)
    saved.write_bytes(b"".join(own_copy_pieces(database_path=database_path, now_utc=NOON, token=token)))
    return saved


# --- The copy ---


def test_the_copy_is_named_and_restores_as_a_backup(tmp_path: Path, remembered: list) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes" * 100_000})

    saved = _saved(database_path, tmp_path, token=SIGNED_IN)

    assert saved.name == "fixture-20261203-120000-000000.metalist-backup.tar.gz"
    _check_archive_would_restore(saved, namespace="fixture")
    # What a person's own MetaList does with it: the vault comes back as it was when the copy was taken.
    _add_marker(database_path, "Written after the copy")
    store = blob_store_for_database(database_path)
    store.path_of(stored["photo"].blob_id).unlink()
    restore_backup_to_paths(saved, database_path, accepts_missing_files=False)
    assert _markers(database_path) == ["Morning run"]
    assert store.read_all(stored["photo"].blob_id, stored["photo"].seal) == b"photo bytes" * 100_000
    assert store.read_all(stored["report"].blob_id, stored["report"].seal) == b"report bytes"


def test_the_manifest_is_the_last_member_and_says_what_was_sent(tmp_path: Path, remembered: list) -> None:
    # The hosted service, 2026-12-03: bytes from the start. Each member's checksum is taken as
    # it goes out, so the manifest closes the archive instead of opening it.
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes" * 100_000})

    saved = _saved(database_path, tmp_path, token=SIGNED_IN)

    with tarfile.open(saved, mode="r:gz") as archive:
        names = [member.name for member in archive.getmembers()]
        contents = {name: archive.extractfile(name).read() for name in names}
    assert names[-1] == "manifest.json" and names[0] == "fixture.metalist.db"
    manifest = json.loads(contents["manifest.json"])
    assert [entry["archive_name"] for entry in manifest["files"]] == names[:-1]
    for entry in manifest["files"]:
        sent = contents[entry["archive_name"]]
        assert entry["size_bytes"] == len(sent) and entry["sha256"] == hashlib.sha256(sent).hexdigest()
    assert {entry["database_role"] for entry in manifest["files"]} == {"notes", "catalog", "blob"}
    assert manifest["namespace"] == "fixture" and manifest["encryption_enabled"] is False


def test_the_download_starts_before_the_stored_files_are_read(tmp_path: Path, remembered: list) -> None:
    database_path, stored = _vault(tmp_path, {"photo": b"photo bytes" * 100_000})
    photo = blob_store_for_database(database_path).path_of(stored["photo"].blob_id)
    # Out of reach until the download has started, an empty file in its place (the download
    # looks which stored files are there, and sends the copy without one that is not): a
    # download that read it first would send the empty file.
    elsewhere = tmp_path / "out of reach"
    photo.rename(elsewhere)
    photo.write_bytes(b"")
    pieces = own_copy_pieces(database_path=database_path, now_utc=NOON, token=SIGNED_IN)

    first = next(pieces)

    assert first != b""
    os.replace(elsewhere, photo)
    saved = tmp_path / "saved.metalist-backup.tar.gz"
    saved.write_bytes(first + b"".join(pieces))
    with tarfile.open(saved, mode="r:gz") as archive:
        sent = archive.extractfile(f"files/blobs/{photo.parent.name}/{photo.name}").read()
    assert sent == photo.read_bytes()


def test_nothing_of_a_download_stays_on_the_services_disk(tmp_path: Path, remembered: list) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes"})
    before = sorted(path for path in database_path.parent.rglob("*") if path.is_file())

    saved = _saved(database_path, tmp_path, token=SIGNED_IN)

    # No archive and no database copy beside the vault; the only archive is the one the browser saved.
    assert list(work_folder_of(database_path).iterdir()) == []
    after = sorted(path for path in database_path.parent.rglob("*") if path.is_file())
    assert [path for path in after if path not in before and not path.name.endswith(("-wal", "-shm"))] == []
    assert list(tmp_path.rglob("*.tar.gz*")) == [saved]
    # And its stored files are unpinned: one an edit retires now goes at once.
    store = blob_store_for_database(database_path)
    store.retire([stored["report"].blob_id])
    assert not store.contains(stored["report"].blob_id)


def test_the_size_said_before_a_download_is_what_the_vault_holds(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"r" * 5_000, "photo": b"p" * 70_000})
    store = blob_store_for_database(database_path)

    expected = database_path.stat().st_size + resolve_file_catalog_path(database_path).stat().st_size
    expected += sum(store.stored_size(blob.blob_id) for blob in stored.values())

    assert vault_archive_size_bytes(database_path) == expected


def test_the_databases_are_copied_between_two_changes(tmp_path: Path, remembered: list) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})
    pieces = own_copy_pieces(database_path=database_path, now_utc=NOON, token=SIGNED_IN)
    first: list[bytes] = []
    starting = threading.Thread(target=lambda: first.append(next(pieces)))

    bulk_operation_guard.claim_mutation_slot()
    try:
        starting.start()
        starting.join(timeout=WAIT_TO_SEE_IT_HELD_SECONDS)
        # A change is running: no database is copied yet.
        assert starting.is_alive() and not list(work_folder_of(database_path).glob("*/*.db"))
    finally:
        bulk_operation_guard.release_mutation_slot()
    starting.join()

    assert first and list(work_folder_of(database_path).glob("*/*.db"))
    # While the archive is sent, changes run again: the copy holds the writer only for its copies.
    bulk_operation_guard.claim_mutation_slot()
    bulk_operation_guard.release_mutation_slot()
    pieces.close()


def test_a_stored_file_dropped_during_a_download_stays_until_it_ends(tmp_path: Path, remembered: list) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes"})
    store = blob_store_for_database(database_path)
    pieces = own_copy_pieces(database_path=database_path, now_utc=NOON, token=SIGNED_IN)

    sent = [next(pieces)]
    store.retire([stored["report"].blob_id])
    assert store.contains(stored["report"].blob_id)
    sent += list(pieces)

    assert not store.contains(stored["report"].blob_id)
    saved = tmp_path / archive_filename_for_vault(database_path, now_utc=NOON)
    saved.write_bytes(b"".join(sent))
    _check_archive_would_restore(saved, namespace="fixture")


# --- The reminder's clock ---


def test_a_copy_sent_whole_restarts_the_clock_from_when_it_was_taken(tmp_path: Path, remembered: list) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})
    pieces = own_copy_pieces(database_path=database_path, now_utc=NOON, token=SIGNED_IN)

    all_but_the_end = [next(pieces)]
    assert remembered == []
    all_but_the_end += list(pieces)

    assert remembered == [(NOON, SIGNED_IN)]


def test_a_download_cut_off_leaves_nothing_and_keeps_the_clock(tmp_path: Path, remembered: list) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes"})
    pieces = own_copy_pieces(database_path=database_path, now_utc=NOON, token=SIGNED_IN)

    next(pieces)
    assert len(list(work_folder_of(database_path).iterdir())) == 1
    pieces.close()  # as when the browser's connection goes

    assert remembered == []
    assert list(work_folder_of(database_path).iterdir()) == []
    store = blob_store_for_database(database_path)
    store.retire([stored["report"].blob_id])
    assert not store.contains(stored["report"].blob_id)


def test_a_download_never_started_leaves_nothing(tmp_path: Path, remembered: list) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})

    own_copy_pieces(database_path=database_path, now_utc=NOON, token=SIGNED_IN).close()

    assert not work_folder_of(database_path).exists() and remembered == []


def test_a_session_signed_out_meanwhile_still_gets_its_copy(tmp_path: Path, remembered: list) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})

    saved = _saved(database_path, tmp_path, token="signed out while it ran")

    _check_archive_would_restore(saved, namespace="fixture")
    assert remembered == []


# --- What a stop leaves ---


def test_a_start_removes_the_copies_a_stop_left(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    cut_off = work_folder_of(database_path) / "0123456789abcdef"
    cut_off.mkdir(parents=True)
    (cut_off / "fixture.metalist.db").write_bytes(b"a copy")

    assert delete_work_a_stop_left(database_path=database_path) == 1

    assert not work_folder_of(database_path).exists()
    assert sorted(path.name for path in database_path.parent.iterdir() if path.is_file())[0] == "fixture.metalist.db"
    # Nothing to remove is no error.
    assert delete_work_a_stop_left(database_path=database_path) == 0


def test_the_start_that_serves_the_vault_removes_them() -> None:
    # app.main is only read: importing it starts MetaList's own logging for the whole test run.
    source = (APP / "main.py").read_text(encoding="utf-8")
    assert "delete_work_a_stop_left(database_path=SafeSession._db_path)" in source
    assert WORK_FOLDER_NAME == "own-copy-work"


# --- The ticket a download's link carries ---


def test_a_ticket_is_good_once_for_the_session_that_asked() -> None:
    tickets = OwnCopyTickets()
    ticket = tickets.issue(token=SIGNED_IN, now_seconds=100.0)

    assert tickets.redeem(ticket=ticket, now_seconds=100.0 + TICKET_SECONDS) == SIGNED_IN
    with pytest.raises(InputRejected, match="Choose Download Your Own Copy… again"):
        tickets.redeem(ticket=ticket, now_seconds=101.0)


def test_a_ticket_too_old_or_unknown_is_refused() -> None:
    tickets = OwnCopyTickets()
    with pytest.raises(InputRejected):
        tickets.redeem(ticket="never issued", now_seconds=1.0)

    ticket = tickets.issue(token=SIGNED_IN, now_seconds=100.0)
    with pytest.raises(InputRejected):
        tickets.redeem(ticket=ticket + "x", now_seconds=101.0)
    with pytest.raises(InputRejected):
        tickets.redeem(ticket=ticket, now_seconds=100.0 + TICKET_SECONDS + 1.0)


def test_a_new_ticket_takes_the_place_of_one_not_used() -> None:
    tickets = OwnCopyTickets()
    first = tickets.issue(token=SIGNED_IN, now_seconds=100.0)
    second = tickets.issue(token=SIGNED_IN, now_seconds=101.0)

    assert first != second
    with pytest.raises(InputRejected):
        tickets.redeem(ticket=first, now_seconds=102.0)
    assert tickets.redeem(ticket=second, now_seconds=102.0) == SIGNED_IN


# --- The routes ---


def test_every_own_copy_route_refuses_off_the_hosted_service(monkeypatch: pytest.MonkeyPatch) -> None:
    for route in own_copy_route.router.routes:
        calls = [dependency.call for dependency in route.dependant.dependencies]
        assert refuse_own_copy_off_hosted in calls, route.path
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "hosted")
    refuse_own_copy_off_hosted()
    for elsewhere in ("personal", "self-hosted"):
        monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, elsewhere)
        with pytest.raises(InputRejected, match="use Back Up Now…"):
            refuse_own_copy_off_hosted()


def test_only_the_download_is_reached_without_the_sign_in_headers() -> None:
    # A link carries no header: the ticket is the download's sign-in. The other two are asked by the page.
    assert AuthMiddleware.is_public_path(path=f"{API_PREFIX}/own-copy/download")
    assert not AuthMiddleware.is_public_path(path=f"{API_PREFIX}/own-copy/ticket")
    assert not AuthMiddleware.is_public_path(path=f"{API_PREFIX}/own-copy/times")


def test_a_download_needs_a_ticket_of_a_session_still_signed_in(monkeypatch: pytest.MonkeyPatch) -> None:
    with pytest.raises(InputRejected):
        own_copy_route.download_own_copy(ticket="made up")

    monkeypatch.setattr(own_copy_route.token_service, "verify_token", lambda token: False)
    ticket = own_copy_route.own_copy_tickets.issue(token="signed out since", now_seconds=own_copy_route.time.monotonic())
    with pytest.raises(own_copy_route.HTTPException) as refused:
        own_copy_route.download_own_copy(ticket=ticket)
    assert refused.value.status_code == 401


def test_the_download_is_an_attachment_named_as_a_backup(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, remembered: list) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})
    monkeypatch.setattr(own_copy_route, "resolve_live_database_path", lambda: database_path)
    monkeypatch.setattr(own_copy_route.token_service, "verify_token", lambda token: token == SIGNED_IN)
    ticket = own_copy_route.own_copy_ticket(token=SIGNED_IN)
    assert ticket.size_bytes == vault_archive_size_bytes(database_path)

    answer = own_copy_route.download_own_copy(ticket=ticket.ticket)

    disposition = answer.headers["content-disposition"]
    assert disposition.startswith("attachment; filename*=UTF-8''fixture-") and disposition.endswith(".metalist-backup.tar.gz")
    assert answer.media_type == "application/gzip" and answer.headers["cache-control"] == "no-store"
    # Nothing was copied for an answer nobody has read yet.
    assert not work_folder_of(database_path).exists()
