"""A file whose contents are already stored is stored once (docs/design/file-storage.md, "The same
file twice"; the maintainer, 2026-12-07): adding it again, under any name and by any path, gives
the file already stored, under its first name. Diagrams are the exception: each stays its own."""

from __future__ import annotations

import json
import os
from pathlib import Path

import pytest

import app.services.file_storage as file_storage_module
from app.db.file_schema import FILE_PREVIEWS_TABLE
from app.db.file_session import begin_file_writer, live_blob_store
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required, set_session_dek
from app.services.file_registry import file_registry
from app.services.file_storage import (
    copies_of_stored_files,
    create_file,
    create_file_from_pieces,
    duplicate_editable_file,
    rename_file,
)

SCENE = json.dumps({"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {}}).encode()
LEASE = b"%PDF-1.7 the lease, signed"
# As long as LEASE, so only the contents tell them apart.
OTHER_LEASE = b"%PDF-1.7 the lease, drafts"


def _clear_shared_memory_file_database() -> None:
    # The in-memory file database is shared for the whole test process; start each test empty.
    with begin_file_writer() as connection:
        connection.execute("DELETE FROM files")
        assert connection.execute(f"SELECT count(*) FROM {FILE_PREVIEWS_TABLE}").fetchone()[0] == 0


class _NoNotes:
    def has_note(self, note_id: str) -> bool:
        return False

    def note_ids_referencing(self, target_ids: set[str]) -> set[str]:
        return set()

    def refresh_search_text_for_notes(self, note_ids: set[str]) -> None:
        pass


@pytest.fixture(params=["with a password", "without a password"])
def files(request, tmp_path: Path, monkeypatch):
    is_encrypted = request.param == "with a password"
    set_encryption_required(is_encrypted)
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    SafeSession.use_memory_db()
    if is_encrypted:
        set_session_dek(os.urandom(32))
    file_registry.reset()
    _clear_shared_memory_file_database()
    monkeypatch.setattr(file_storage_module, "note_store", _NoNotes())
    yield
    file_registry.reset()
    clear_encryption_key()
    set_encryption_required(False)
    SafeSession.use_file_db()


def _blob_count() -> int:
    return len(list(live_blob_store().directory.rglob("*.mlb")))


def _add(name: str, content: bytes, mime_type: str):
    return create_file(original_filename=name, mime_type=mime_type, content_bytes=content, token="token")


def test_the_same_contents_again_is_the_file_already_stored_under_its_first_name(files) -> None:
    first = _add("Lease 2026.pdf", LEASE, "application/pdf")
    blobs = _blob_count()

    again = _add("lease.pdf", LEASE, "application/pdf")

    assert again.id == first.id
    assert again.title == "Lease 2026.pdf"
    assert file_registry.list_ids() == {first.id}
    assert _blob_count() == blobs, "nothing of the second copy is left on disk"


def test_other_contents_of_the_same_size_are_another_file(files) -> None:
    assert len(LEASE) == len(OTHER_LEASE)
    first = _add("Lease 2026.pdf", LEASE, "application/pdf")

    other = _add("Lease 2026.pdf", OTHER_LEASE, "application/pdf")

    assert other.id != first.id
    assert file_registry.list_ids() == {first.id, other.id}


def test_each_files_contents_are_looked_up_once_however_many_of_its_size_follow(files, monkeypatch) -> None:
    """1,420 files of one size took over two minutes to import: each was compared with every
    one before it, read from the database again each time (2027-01-01)."""
    read_ids: list[str] = []
    read_hash = file_storage_module._contents_sha256

    def reading(*, file_id: str, encryption_service: object) -> str:
        read_ids.append(file_id)
        return read_hash(file_id=file_id, encryption_service=encryption_service)

    monkeypatch.setattr(file_storage_module, "_contents_sha256", reading)
    first = _add("Lease 2026.pdf", LEASE, "application/pdf")
    other = _add("Draft.pdf", OTHER_LEASE, "application/pdf")

    for _again in range(3):
        assert _add("lease.pdf", LEASE, "application/pdf").id == first.id
        assert _add("draft again.pdf", OTHER_LEASE, "application/pdf").id == other.id

    assert sorted(read_ids) == sorted([first.id, other.id])


def test_a_deleted_files_contents_are_forgotten_with_it(files) -> None:
    first = _add("Lease 2026.pdf", LEASE, "application/pdf")
    assert _add("lease.pdf", LEASE, "application/pdf").id == first.id
    file_registry.remove_many({first.id})

    assert _add("Lease again.pdf", LEASE, "application/pdf").id != first.id


def test_a_file_streamed_in_pieces_is_found_too(files) -> None:
    first = _add("Lease 2026.pdf", LEASE, "application/pdf")
    half = len(LEASE) // 2

    again = create_file_from_pieces(
        pieces=[LEASE[:half], LEASE[half:]], original_filename="scan.pdf", mime_type="application/pdf", token="token",
    )

    assert again.id == first.id
    assert again.title == "Lease 2026.pdf"


def test_a_renamed_file_is_found_under_its_new_name(files) -> None:
    first = _add("scan_0042.pdf", LEASE, "application/pdf")
    rename_file(file_id=first.id, name="Lease 2026.pdf", token="token")

    again = _add("scan_0042.pdf", LEASE, "application/pdf")

    assert (again.id, again.title) == (first.id, "Lease 2026.pdf")


def test_diagrams_stay_their_own_whatever_their_contents(files) -> None:
    first = _add("Plan.excalidraw", SCENE, mime_type="application/json")

    again = _add("Plan.excalidraw", SCENE, mime_type="application/json")
    copy = duplicate_editable_file(file_id=first.id, name="Plan copy.excalidraw", token="token")

    assert len({first.id, again.id, copy.id}) == 3


def test_a_file_like_a_diagram_does_not_become_that_diagram(files) -> None:
    diagram = _add("Plan.excalidraw", SCENE, mime_type="application/json")

    text = _add("plan.json", SCENE, mime_type="application/json")

    assert text.id != diagram.id


def test_copies_already_stored_are_counted_with_the_space_they_take(files, monkeypatch) -> None:
    # Stored before this change, when nothing looked for the same contents.
    with monkeypatch.context() as before_this_change:
        before_this_change.setattr(file_storage_module, "_stored_file_with_same_contents", lambda **_: None)
        for name in ("a.pdf", "b.pdf", "c.pdf"):
            _add(name, LEASE, "application/pdf")
        _add("other.pdf", OTHER_LEASE, "application/pdf")
        _add("Plan.excalidraw", SCENE, mime_type="application/json")
        _add("Plan copy.excalidraw", SCENE, mime_type="application/json")

    copies = copies_of_stored_files()

    assert (copies.file_count, copies.copy_count, copies.copy_bytes) == (6, 2, 2 * len(LEASE))


def test_the_count_is_written_to_the_log_as_numbers_only(files, monkeypatch) -> None:
    logged: list[tuple[str, str, dict[str, object]]] = []
    monkeypatch.setattr(file_storage_module.safe_log, "log_event", lambda level, event, **fields: logged.append((level, event, fields)))
    _add("Lease 2026.pdf", LEASE, "application/pdf")

    file_storage_module.log_stored_copies()

    assert logged == [("INFO", "files.stored_copies", {"files": 1, "copies": 0, "copy_bytes": 0})]
    file_storage_module.safe_log.render_event("files.stored_copies", logged[0][2])
