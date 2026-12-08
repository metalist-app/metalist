"""Replacing text in every note (Replace Text (Global)…, the maintainer, 2026-12-07: a misspelling
is fixed everywhere, whatever the search; docs/ui/command-palette.md): every match in the text of
every note in the vault (app/services/text_replace.py says what matches). A note that is or holds a
password is left as it is. One undo step."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict, Iterator, List

from app.services.content_formatting import holds_password
from app.services.input_errors import InputRejected
from app.services.search_index import search_index
from app.services.store import store
from app.services.sync import generate_new_uuid
from app.services.text_replace import TextReplacement, replace_in_note_html
from app.services.undo_state import record_content_batch
from app.usecases.base import QueryCommand
from app.usecases.update_content import apply_update_content

# The parent of a top-level note.
_TOP_LEVEL = None


@dataclass(frozen=True)
class ContentChange:
    note_id: str
    before: str
    after: str
    match_count: int


def replacement_from_input(*, find_text: str, replace_with: str) -> TextReplacement:
    """What the dialog's fields ask for, refused with a message when they ask for nothing."""
    if find_text.strip() == "":
        raise InputRejected("Enter the text to replace.")
    return TextReplacement(find_text=find_text, replace_with=replace_with)


def _every_note_in_list_order() -> Iterator[str]:
    """Every note of the vault, as the list with no search shows them, top to bottom."""
    stack = list(reversed(store.children(_TOP_LEVEL)))
    while stack:
        note_id = stack.pop()
        yield note_id
        stack.extend(reversed(store.children(note_id)))


def _candidate_note_ids(replacement: TextReplacement) -> frozenset[str]:
    """The notes whose searchable text holds every word of the find text: the only ones that can
    change (as find reads them, snapshot.find_in_view). The search index answers at once, where
    reading every note's text took about two seconds per count in a large vault (2026-12-07)."""
    return search_index.note_ids_containing_words(tuple(replacement.find_text.casefold().split()))


def _change_of(note_id: str, replacement: TextReplacement) -> ContentChange | None:
    """How replacing changes the note, or None when it leaves it as it is (a password note, or
    no match in its own text)."""
    record = store.get(note_id)
    if holds_password(record.tags):
        return None
    replaced = replace_in_note_html(record.content, replacement)
    if replaced.html == record.content:
        return None
    return ContentChange(note_id=note_id, before=record.content, after=replaced.html, match_count=replaced.match_count)


def counted_changes(replacement: TextReplacement) -> List[ContentChange]:
    """The notes replacing changes, in no particular order: what the dialog counts as it is typed,
    reading only the notes the search index names."""
    changes = (_change_of(note_id, replacement) for note_id in _candidate_note_ids(replacement))
    return [change for change in changes if change is not None]


def content_changes(replacement: TextReplacement) -> List[ContentChange]:
    """The notes replacing changes, in list order, and how."""
    candidates = _candidate_note_ids(replacement)
    if not candidates:
        return []
    ordered = (note_id for note_id in _every_note_in_list_order() if note_id in candidates)
    changes = (_change_of(note_id, replacement) for note_id in ordered)
    return [change for change in changes if change is not None]


@dataclass(frozen=True)
class ReplaceCount:
    note_count: int
    match_count: int


def count_replacements(changes: List[ContentChange]) -> ReplaceCount:
    return ReplaceCount(note_count=len(changes), match_count=sum(change.match_count for change in changes))


@dataclass
class CmdReplaceText(QueryCommand):
    """Replace the text, if it still changes the expected_note_count notes the dialog said."""

    replacement: TextReplacement
    expected_note_count: int
    token: str
    client_id: str
    undo_context: str
    viewport: Dict[str, object]

    def execute(self) -> Dict[str, object]:
        changes = content_changes(self.replacement)
        if len(changes) != self.expected_note_count:
            raise InputRejected("The notes changed while the dialog was open. Try again.")
        if not changes:
            raise InputRejected("No note changes.")
        for change in changes:
            apply_update_content(change.note_id, change.after, store.get(change.note_id).tags, self.token)
        record_content_batch(
            self.client_id, self.undo_context, changes[0].note_id,
            changes=[
                {"note_id": change.note_id, "before": change.before, "after": change.after,
                 "tags": store.get(change.note_id).tags}
                for change in changes
            ],
            viewport=self.viewport,
        )
        count = count_replacements(changes)
        return {"changedCount": count.note_count, "matchCount": count.match_count, "updateUUID": generate_new_uuid()}
