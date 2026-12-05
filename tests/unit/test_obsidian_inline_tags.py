"""A tag written in a file's text (`#meeting`) is a tag of the note the text is in
(docs/ready-to-build/obsidian-mapping.md, G1 to G6; agreed): the paragraph's, item's or
heading's note when the file is split, the file's note when it is kept whole. The text keeps
it as written."""

from __future__ import annotations

import re
from datetime import datetime, timezone
from pathlib import PurePosixPath

import pytest

from app.services.obsidian_import.notes import PlannedNote, plan_file_note, source_tag_for
from app.services.obsidian_import.tree import (
    CONTENT_MARKDOWN,
    CONTENT_RICH,
    SPLIT_HEADINGS_AND_LISTS,
    SPLIT_NONE,
    SPLIT_PARAGRAPHS,
    NoteNode,
)
from app.services.obsidian_import.vault import VaultFile
from app.services.structured_note_renderers import extract_plain_text_from_note_html

FILE_TIME = datetime(2025, 1, 2, 3, 4, tzinfo=timezone.utc)
SOURCE_TAG = source_tag_for(datetime(2026, 12, 2, 10, 0, tzinfo=timezone.utc), "obsidian")
BOTH_FORMATS = pytest.mark.parametrize("content_format", [CONTENT_MARKDOWN, CONTENT_RICH])
# A note kept as Markdown shows a heading's or a quote's marks in its text.
_BLOCK_MARKS_RE = re.compile(r"^(?:#{1,6}\s+|>\s*)")
# What an imported note carries besides what its text says: meta tags (`@markdown`), region
# tags (`((@quote))`) and the import's own tag.
_NOT_FROM_THE_TEXT_STARTS = ("@", "((")

TRIP = """Planning the #trip with Ada.

## Budget #money

Flights are booked #done-early.

- Pack the tent #gear
- Call the hut
    - Ask about #dogs

```python
#not-a-tag
```

> A quote about #mountains
"""


def _planned(path: str, text: str, *, split_mode: str, content_format: str) -> PlannedNote:
    vault_file = VaultFile(path=PurePosixPath(path), text=text, created_at=FILE_TIME, modified_at=FILE_TIME)
    return plan_file_note(
        vault_file, uses_strict_line_breaks=False, source_tag=SOURCE_TAG, split_mode=split_mode,
        content_format=content_format, folder_prefix="",
    )


def _text(node: NoteNode) -> str:
    return extract_plain_text_from_note_html(node.content_html).strip()


def _written_tags(node: NoteNode) -> list[str]:
    return [tag for tag in node.tags if tag != SOURCE_TAG and not tag.startswith(_NOT_FROM_THE_TEXT_STARTS)]


def _tags_by_note(node: NoteNode, found: dict[str, list[str]]) -> dict[str, list[str]]:
    found[_BLOCK_MARKS_RE.sub("", _text(node).split("\n")[0])] = _written_tags(node)
    for child in node.children:
        _tags_by_note(child, found)
    return found


@BOTH_FORMATS
def test_a_file_kept_whole_carries_every_tag_its_text_says(content_format: str) -> None:
    note = _planned("Trip.md", TRIP, split_mode=SPLIT_NONE, content_format=content_format)

    assert _written_tags(note.root) == ["trip", "money", "done-early", "gear", "dogs", "mountains"]
    assert note.root.children == ()
    assert "#trip" in _text(note.root) and "#mountains" in _text(note.root)


@BOTH_FORMATS
def test_split_at_paragraphs_each_note_carries_the_tags_its_own_text_says(content_format: str) -> None:
    note = _planned("Trip.md", TRIP, split_mode=SPLIT_PARAGRAPHS, content_format=content_format)

    tags = _tags_by_note(note.root, {})

    assert tags["Trip"] == []
    assert tags["Planning the #trip with Ada."] == ["trip"]
    assert tags["Budget #money"] == ["money"]
    assert tags["Flights are booked #done-early."] == ["done-early"]
    assert tags["Pack the tent #gear"] == ["gear"]
    assert tags["Call the hut"] == []
    assert tags["Ask about #dogs"] == ["dogs"]
    assert tags["#not-a-tag"] == []
    assert tags["A quote about #mountains"] == ["mountains"]


@BOTH_FORMATS
def test_paragraphs_joined_into_one_note_give_it_all_their_tags(content_format: str) -> None:
    text = "First #one\n\nSecond #two\n"

    note = _planned("Joined.md", text, split_mode=SPLIT_HEADINGS_AND_LISTS, content_format=content_format)

    (joined,) = note.root.children
    assert _written_tags(joined) == ["one", "two"]


@pytest.mark.parametrize("split_mode", [SPLIT_NONE, SPLIT_PARAGRAPHS])
def test_a_tag_in_the_files_first_heading_is_the_files_but_one_in_its_name_is_not(split_mode: str) -> None:
    # A file's first heading is its title when it repeats the file's name.
    headed = _planned("Trip #travel.md", "# Trip #travel\n\nText.\n", split_mode=split_mode, content_format=CONTENT_MARKDOWN)
    named = _planned("Ideas #later.md", "Text.\n", split_mode=split_mode, content_format=CONTENT_MARKDOWN)

    assert _written_tags(headed.root) == ["travel"]
    assert _written_tags(named.root) == []


def test_a_tag_written_and_in_the_frontmatter_is_on_the_note_once() -> None:
    text = "---\ntags: [Meeting]\n---\nNotes from the #meeting.\n"

    note = _planned("Call.md", text, split_mode=SPLIT_NONE, content_format=CONTENT_MARKDOWN)

    assert _written_tags(note.root) == ["Meeting"]


def test_a_written_tag_that_must_change_is_reported_once() -> None:
    text = "One #-odd here.\n\nAgain #-odd there.\n"

    note = _planned("Odd.md", text, split_mode=SPLIT_PARAGRAPHS, content_format=CONTENT_MARKDOWN)

    assert [_written_tags(child) for child in note.root.children] == [["odd"], ["odd"]]
    assert note.findings.renamed_tags == [("-odd", "odd")]
    assert note.findings.dropped_tags == []
