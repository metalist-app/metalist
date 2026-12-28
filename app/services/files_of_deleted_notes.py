"""The files that go with notes deleted in bulk (the maintainer, 2026-11-18): Delete Folder with
its notes and Delete Notes (Current View) say how many files and how much space go with the
notes, and delete them in the same step, with no Trim Unused Files afterwards.

A file goes when the deleted notes use it and nothing else could: no note that stays, no
other tab's undo or redo history, no tab's copied note, no text a page has yet to save
(unused_files.py). The deletion clears the deleting tab's own undo, so that history keeps
nothing. Files already unused before the deletion are not its files: Trim Unused Files still
removes those.

The files go only once the notes' deletion is committed. They are in another database and on the
disk, so the two can't be one step: with the files first, a full disk or a stop in between brought
the notes back without them. With the notes first, it leaves files no note uses, for Trim."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Sequence

from app.db.session import after_request_commit
from app.services.file_registry import file_registry
from app.services.file_storage import delete_unused_files, stored_size_of_files, unused_file_ids
from app.services.note_store import store as note_store
from app.services.unused_files import files_still_needed, files_still_needed_once_cleared


@dataclass(frozen=True)
class FilesOfNotes:
    """The files a bulk deletion takes with its notes, and the space their content takes."""

    file_ids: frozenset[str]
    size_bytes: int

    @property
    def count(self) -> int:
        return len(self.file_ids)


def _with_notes_under(top_note_ids: Sequence[str]) -> frozenset[str]:
    note_ids: set[str] = set()
    waiting = list(top_note_ids)
    while waiting:
        note_id = waiting.pop()
        assert note_id not in note_ids, f"note {note_id} is under two of the notes to delete"
        note_ids.add(note_id)
        waiting.extend(note_store.get_children(note_id))
    return frozenset(note_ids)


def files_of_notes_to_delete(top_note_ids: Sequence[str], *, client_id: str) -> FilesOfNotes:
    """The files deleting these notes, each with everything under it, would take: counted for
    the confirmation, and read again, before the notes go, by the deletion itself."""
    assert isinstance(client_id, str) and client_id != "", "the deleting tab is named"
    only_theirs = note_store.targets_referenced_only_by(_with_notes_under(top_note_ids)) & file_registry.list_ids()
    file_ids = frozenset(only_theirs - files_still_needed_once_cleared(client_id))
    return FilesOfNotes(file_ids=file_ids, size_bytes=stored_size_of_files(set(file_ids)))


def delete_files_of_deleted_notes(files: FilesOfNotes) -> int:
    """Delete the files found before their notes were deleted and the tab's undo cleared: those
    of them still unused now, once the deletion of the notes is committed. Returns how many go."""
    if not files.file_ids:
        return 0
    still_unused = unused_file_ids(kept_file_ids=files_still_needed()) & files.file_ids

    def delete_them() -> None:
        deleted = delete_unused_files(still_unused)
        assert deleted.deleted_count == len(still_unused), "every file found unused was deleted"

    after_request_commit(delete_them)
    return len(still_unused)
