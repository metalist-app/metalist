"""⌘Z after a change that has no undo of its own (deleting a view's notes or a folder, sorting the
list, an import): it never meets notes that are gone or moved. Another view's change empties undo
(docs/design/multi-view-editing.md §10), these included; found 2026-12-27 by
test_file_cleanup_simulation.py: the phone's ⌘Z after the Mac had deleted that view's notes
stopped on a red card."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Callable

import pytest

from app.api.routes import imports as imports_route
from app.db.session import begin_request_transaction
from app.services.snapshot import ResolvedViewScope
from app.usecases.alphabetize_root_notes import CmdAlphabetizeRootNotes
from app.usecases.delete_notes_in_view import CmdDeleteNotesInView
from app.usecases.undo import CmdUndo
from test_note_changes import UNDO_CONTEXT, _change, _roots, _save, _send, _body, vault  # noqa: F401

VIEW = "client"
OTHER_VIEW = "phone"
VIEWPORT = {"scrollY": 0, "scrollAnchor": None}
CHANGED_ELSEWHERE = "Nothing to undo: notes were changed on another device."
BOOKMARKS = """<!DOCTYPE NETSCAPE-Bookmark-file-1>
<TITLE>Bookmarks</TITLE>
<H1>Bookmarks</H1>
<DL><p>
    <DT><A HREF="https://example.org/" ADD_DATE="1700000000">Example</A>
</DL><p>
"""


def _undo(view: str) -> dict:
    with begin_request_transaction():
        return CmdUndo(client_id=view, token="test", undo_context=UNDO_CONTEXT).execute()


def _delete_in_view(note_id: str) -> None:
    found = frozenset({note_id})
    CmdDeleteNotesInView(
        scope=ResolvedViewScope(
            filter_active=True, allowed_note_ids=found, matched_note_ids=found, ordered_root_ids=(), total_root_count=0,
        ),
        expected_note_count=1, client_id=OTHER_VIEW, undo_context=UNDO_CONTEXT,
    ).execute()


def _sort_the_list() -> None:
    CmdAlphabetizeRootNotes(
        direction="desc", search_query=None, client_id=OTHER_VIEW, undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
    ).execute()


@pytest.mark.parametrize("bulk_change", [lambda: _delete_in_view("second"), _sort_the_list])
def test_another_views_bulk_change_empties_this_views_undo(vault, bulk_change: Callable[[], None]) -> None:  # noqa: F811
    _send(_body(_save("second", "A new text", 1)))
    with begin_request_transaction():
        bulk_change()

    answer = _undo(VIEW)

    assert (answer["status"], answer["message"]) == ("noop", CHANGED_ELSEWHERE)


def test_undo_after_an_import_leaves_the_list_as_it_is(vault, monkeypatch) -> None:  # noqa: F811
    """The last note was moved up, then bookmarks came in after the new last one: the move's undo
    no longer has the end of the list to go back to."""
    _send(_body(_change("move", "third", sibling_id="first", position="BEFORE", new_parent_id=None, tab_id="0")))
    assert _roots() == ["third", "first", "second"]
    monkeypatch.setattr(imports_route, "require_request_auth_token", lambda request: "test")
    imports_route.import_bookmarks(None, {"fileText": BOOKMARKS, "prefixFolder": ""})
    after_the_import = _roots()
    assert len(after_the_import) == 4

    answer = _undo(VIEW)

    assert answer["status"] == "noop"
    assert _roots() == after_the_import
