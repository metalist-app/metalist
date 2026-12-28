"""Uploaded files whose text is not saved yet (models/FileCleanup.tla, UnsavedKeepsFile).

An upload answers a page with a file, new or already stored, and the page puts it in text the
server has not seen. Until that view saves a note naming it, only the page knows the file is
needed: Trim Unused Files, the trim reminder and a bulk deletion leave it alone.

Kept in memory only, by view: two views may each be given the same file. A page that never saves
it (the text was thrown away, the tab closed) says nothing, so the wait ends by itself after
WAIT_SECONDS; a restart ends it too. The file is then unused like any other."""

from __future__ import annotations

from threading import RLock
from time import monotonic

from app.db.session import after_request_commit
from app.services.edit_locks import edit_locks

# A day: far longer than text stays unsaved, and soon enough for a file nobody kept.
WAIT_SECONDS = 24 * 60 * 60


class WaitingUploads:
    def __init__(self) -> None:
        self._lock = RLock()
        # (view, file id) -> when the wait ends by itself.
        self._until: dict[tuple[str, str], float] = {}

    def given_to_a_page(self, file_id: str) -> None:
        """The asking view was given this file for its text."""
        assert isinstance(file_id, str) and file_id, "an upload has an id"
        with self._lock:
            self._until[(edit_locks.request_view_id(), file_id)] = monotonic() + WAIT_SECONDS

    def named_by_a_note(self, file_ids: frozenset[str]) -> None:
        """The asking view's change put these into a note. Once it is committed they wait no more;
        undone, the text is still unsaved."""
        view_id = edit_locks.request_view_id()
        with self._lock:
            saved = [(view_id, file_id) for file_id in file_ids if (view_id, file_id) in self._until]
        if saved:
            after_request_commit(lambda: self._end(saved))

    def _end(self, waits: list[tuple[str, str]]) -> None:
        with self._lock:
            for wait in waits:
                if wait in self._until:
                    del self._until[wait]

    def file_ids(self) -> frozenset[str]:
        """The files some page may still be about to save."""
        now = monotonic()
        with self._lock:
            self._until = {wait: until for wait, until in self._until.items() if now < until}
            return frozenset(file_id for _view_id, file_id in self._until)

    def forget_all(self) -> None:
        with self._lock:
            self._until.clear()


waiting_uploads = WaitingUploads()
