"""Uploaded files whose text is not saved yet (models/FileCleanup.tla, UnsavedKeepsFile).

An upload answers a page with a file, new or already stored, and the page puts it in text the
server has not seen. Until that view saves a note naming it, only the page knows the file is
needed: Trim Unused Files, the trim reminder and a bulk deletion leave it alone.

Kept in memory, by view: two views may each be given the same file. A page that never saves
it (the text was thrown away, the tab closed) says nothing, so the wait ends by itself after
WAIT_SECONDS. The file is then unused like any other.

A restart forgets which views were given what, while their pages keep their text. So a start waits
for every file the catalog says was given out within WAIT_SECONDS before it, saved or not
(file_storage.wait_for_uploads_from_before_the_start), and no save ends that: another page may
still have the same file in its text."""

from __future__ import annotations

from collections.abc import Mapping
from threading import RLock
from time import monotonic

from app.db.session import after_request_commit
from app.services.edit_locks import edit_locks

# A day: far longer than text stays unsaved, and soon enough for a file nobody kept.
WAIT_SECONDS = 24 * 60 * 60
# In a view's place, for a file given out before this start. No view has this id.
_BEFORE_THE_START = "before the start"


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

    def given_before_the_start(self, seconds_ago_by_file_id: Mapping[str, float]) -> None:
        """Files some page was given that long before this start: each waits for what is left."""
        now = monotonic()
        with self._lock:
            for file_id, seconds_ago in seconds_ago_by_file_id.items():
                # A clock set back since says less than nothing: as if given just now.
                self._until[(_BEFORE_THE_START, file_id)] = now + WAIT_SECONDS - max(seconds_ago, 0)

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
