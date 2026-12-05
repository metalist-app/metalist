"""The export's document (docs/design/markdown-export.md, "The document"): the notes in the
user's order, children under their parents, in the layout and with the tags the user chose."""
from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone

import pytest
from markdown_it import MarkdownIt

from app.services.markdown_export.document import (
    LAYOUT_DOCUMENT, LAYOUT_OUTLINE, LAYOUT_PARAGRAPHS, LIST_BULLETED, LIST_NUMBERED, LOSS_TAG_NOT_STANDARD,
    METADATA_DATES, METADATA_DATES_AND_TAGS, METADATA_NONE, ExportHeader, ExportOptions, build_document,
    safe_file_name, unique_file_names,
)
from app.services.markdown_export.note_markdown import LOSS_LINK_OUTSIDE

EXPORTED_AT = datetime(2026, 11, 27, 14, 5, tzinfo=timezone.utc)
HEADER = ExportHeader(title="Trip plans", source="search: trips", exported_at=EXPORTED_AT, vault="default")
FRONT = '---\ntitle: "Trip plans"\nsource: "search: trips"\nexported: "2026-11-27T14:05:00+00:00"\nvault: "default"\n---'
CREATED = datetime(2026, 11, 1, 9, 30, tzinfo=timezone.utc)
UPDATED = datetime(2026, 11, 2, 18, 0, tzinfo=timezone.utc)
PARSER_NESTING = 100


@dataclass
class _StyledVault:
    """Notes as (drawn HTML, tags, children), by id, and which notes' children are a list."""

    notes: dict[str, tuple[str, str, list[str]]]
    styles: dict[str, str]

    def children(self, note_id: str) -> list[str]:
        return list(self.notes[note_id][2])

    def rendered(self, note_id: str) -> str:
        return self.notes[note_id][0]

    def tags(self, note_id: str) -> str:
        return self.notes[note_id][1]

    def list_style(self, note_id: str) -> str | None:
        if note_id in self.styles:
            return self.styles[note_id]
        return None

    def created_at(self, note_id: str) -> datetime | None:
        return CREATED

    def updated_at(self, note_id: str) -> datetime | None:
        return UPDATED

    def title(self, note_id: str) -> str:
        return self.notes[note_id][0].replace("<p>", "").split("</p>")[0]


def _Vault(*, notes: dict[str, tuple[str, str, list[str]]]) -> _StyledVault:
    return _StyledVault(notes=notes, styles={})


def _options(**changes) -> ExportOptions:
    choices = {"layout": LAYOUT_OUTLINE, "shows_tags": True, "hidden_metadata": METADATA_NONE,
               "copies_embeds": False, "one_file_per_root": False}
    return ExportOptions(**{**choices, **changes})


def _export(vault: _StyledVault, roots: list[str], **changes):
    return build_document(root_ids=roots, source=vault, options=_options(**changes), header=HEADER,
                          file_name="Trip plans.md", image_path=lambda source, alt: None,
                          attached_file=lambda file_id: None)


def _body(vault: _StyledVault, roots: list[str], **changes) -> str:
    document = _export(vault, roots, **changes)
    assert [file.name for file in document.files] == ["Trip plans.md"]
    text = document.files[0].text
    assert text.startswith(FRONT + "\n\n") and text.endswith("\n")
    return text[len(FRONT) + 2:-1]


TRIPS = _Vault(notes={
    "japan": ("<p>Trip to Japan</p>", "trips Travel/Asia/", ["flights", "hotel"]),
    "flights": ("<p>Book flights</p>", "@todo jogging:miles=3", []),
    "hotel": ("<p>Hotel in Kyoto</p><p>Ask for a room facing the garden.</p>", "", ["room"]),
    "room": ("<p>Garden side</p>", "", []),
    "groceries": ("<p>Groceries</p>", "", []),
})
# As the renderer draws a task note.
TRIPS.notes["flights"] = (
    '<div class="meta-status meta-status-todo"><span class="meta-status-toggle"></span><div class="meta-status-text"><p>Book flights</p></div></div>',
    "@todo jogging:miles=3", [])


def test_outline_every_note_a_list_item_nested_by_depth() -> None:
    assert _body(TRIPS, ["japan", "groceries"]) == (
        "- Trip to Japan #trips #Travel/Asia\n"
        "    - [ ] Book flights #jogging\n"
        "    - Hotel in Kyoto\n"
        "\n"
        "        Ask for a room facing the garden.\n"
        "\n"
        "        - Garden side\n"
        "- Groceries"
    )


def test_outline_parses_to_the_same_tree_as_the_notes() -> None:
    tokens = MarkdownIt("commonmark").parse(_body(TRIPS, ["japan", "groceries"], shows_tags=False))
    opened = [token.level for token in tokens if token.type == "list_item_open"]
    # japan, flights, hotel, room, groceries: each an item at its depth.
    assert [level // 2 for level in opened] == [0, 1, 1, 2, 0]
    assert "\t" not in _body(TRIPS, ["japan", "groceries"])


def test_outline_keeps_any_depth() -> None:
    deep = _Vault(notes={f"n{level}": (f"<p>level {level}</p>", "", [f"n{level + 1}"]) for level in range(1, 13)})
    deep.notes["n12"] = ("<p>level 12</p>", "", [])
    body = _body(deep, ["n1"])
    assert body.split("\n")[-1] == " " * 44 + "- level 12"
    # The test's parser stops nesting at 20 levels unless told otherwise.
    tokens = MarkdownIt("commonmark", {"maxNesting": PARSER_NESTING}).parse(body)
    assert max(token.level for token in tokens if token.type == "list_item_open") // 2 == 11


def test_a_note_with_paragraphs_code_and_a_table_keeps_all_of_it_inside_its_item() -> None:
    rich = _Vault(notes={
        "top": ("<p>Top</p>", "", ["mid"]),
        "mid": ("<p>Mid</p>", "", ["rich"]),
        "rich": ("<p>First paragraph</p><p>Second paragraph</p><pre>code here</pre>"
                 "<table><tr><th>A</th></tr><tr><td>1</td></tr></table>", "", ["under"]),
        "under": ("<p>Under it</p>", "", []),
    })
    body = _body(rich, ["top"])
    tokens = MarkdownIt("commonmark").enable("table").parse(body)
    depth_of_rich = 2
    inside = [token.type for token in tokens if token.level > depth_of_rich * 2]
    assert "fence" in inside and "table_open" in inside and inside.count("paragraph_open") >= 3


def test_a_notes_own_list_and_its_children_use_different_markers() -> None:
    lists = _StyledVault(notes={
        "bullets": ("<p>Shopping</p><ul><li>milk</li><li>eggs</li></ul>", "", ["a", "b"]),
        "a": ("<p>child one</p>", "", []), "b": ("<p>child two</p>", "", []),
        "numbers": ("<p>Steps</p><ol><li>mix</li><li>bake</li></ol>", "", ["c", "d"]),
        "c": ("<p>first child</p>", "", []), "d": ("<p>second child</p>", "", []),
    }, styles={"numbers": LIST_NUMBERED})
    assert _body(lists, ["bullets", "numbers"]) == (
        "- Shopping\n"
        "    * milk\n"
        "    * eggs\n"
        "\n"
        "    - child one\n"
        "    - child two\n"
        "- Steps\n"
        "    1) mix\n"
        "    2) bake\n"
        "\n"
        "    1. first child\n"
        "    2. second child"
    )


def test_a_numbered_note_with_120_children_keeps_item_100s_content_inside_it() -> None:
    children = [f"c{number}" for number in range(1, 121)]
    notes = {"list": ("<p>Long list</p>", "", children)}
    for child in children:
        notes[child] = (f"<p>item {child}</p>", "", [])
    notes["c100"] = ("<p>item c100</p><p>its second paragraph</p>", "", ["deep"])
    notes["deep"] = ("<p>under a hundred</p>", "", [])
    body = _body(_StyledVault(notes=notes, styles={"list": LIST_NUMBERED}), ["list"])
    assert "    100. item c100\n\n         its second paragraph\n\n         - under a hundred\n    101. item c101" in body
    tokens = MarkdownIt("commonmark").parse(body)
    ordered = [token for token in tokens if token.type == "ordered_list_open"]
    assert len(ordered) == 1


def test_lines_that_would_read_as_marks_come_out_as_text() -> None:
    odd = _Vault(notes={name: (f"<div>{line}</div>", "", []) for name, line in [
        ("year", "1990. A great year"), ("hash", "# not a heading"), ("quote", "> not a quote"),
        ("dash", "- not an item"), ("plus", "+ not an item"), ("star", "* not an item"),
    ]})
    odd.notes["rule"] = ("<div>Text</div><div>---</div>", "", [])
    body = _body(odd, list(odd.notes))
    tokens = MarkdownIt("commonmark").parse(body)
    assert [token.type for token in tokens if token.type in {"heading_open", "blockquote_open", "hr", "ordered_list_open"}] == []
    assert sum(token.type == "list_item_open" for token in tokens) == len(odd.notes)


def test_document_a_note_with_children_is_a_heading_for_its_depth() -> None:
    assert _body(TRIPS, ["japan", "groceries"], layout=LAYOUT_DOCUMENT) == (
        "# Trip to Japan #trips #Travel/Asia\n\n"
        "- [ ] Book flights #jogging\n\n"
        "## Hotel in Kyoto\n\n"
        "Ask for a room facing the garden.\n\n"
        "Garden side\n\n"
        "Groceries"
    )


def test_document_below_six_levels_falls_back_to_a_list() -> None:
    deep = _Vault(notes={f"n{level}": (f"<p>level {level}</p>", "", [f"n{level + 1}"]) for level in range(1, 9)})
    deep.notes["n9"] = ("<p>level 9</p>", "", [])
    assert _body(deep, ["n1"], layout=LAYOUT_DOCUMENT).split("\n\n")[5:] == [
        "###### level 6", "- level 7\n    - level 8\n        - level 9"]


def test_plain_paragraphs_one_after_another() -> None:
    assert _body(TRIPS, ["japan", "groceries"], layout=LAYOUT_PARAGRAPHS, shows_tags=False) == (
        "Trip to Japan\n\n- [ ] Book flights\n\nHotel in Kyoto\n\nAsk for a room facing the garden.\n\nGarden side\n\nGroceries")


@pytest.mark.parametrize("layout", [LAYOUT_DOCUMENT, LAYOUT_PARAGRAPHS])
def test_children_of_a_bullets_or_numbered_note_are_that_list_in_every_layout(layout: str) -> None:
    lists = _StyledVault(notes={
        "steps": ("<p>Steps</p>", "", ["one", "two"]),
        "one": ("<p>mix</p>", "", ["detail"]), "detail": ("<p>slowly</p>", "", []), "two": ("<p>bake</p>", "", []),
        "things": ("<p>Things</p>", "", ["x"]), "x": ("<p>thing</p>", "", []),
    }, styles={"steps": LIST_NUMBERED, "things": LIST_BULLETED})
    body = _body(lists, ["steps", "things"], layout=layout)
    assert "1. mix\n    - slowly\n2. bake" in body
    assert body.endswith("- thing")


def test_a_heading_note_is_bold_in_the_outline_and_a_heading_elsewhere() -> None:
    heading = _Vault(notes={"h": ('<span class="meta-global meta-heading"><p>Section</p></span>', "", [])})
    assert _body(heading, ["h"]) == "- **Section**"
    assert _body(heading, ["h"], layout=LAYOUT_DOCUMENT) == "# Section"
    assert _body(heading, ["h"], layout=LAYOUT_PARAGRAPHS) == "## Section"


def test_tags_each_note_only_its_own_without_values_or_none() -> None:
    assert "#trips #Travel/Asia" in _body(TRIPS, ["japan"])
    assert "#" not in _body(TRIPS, ["japan"], shows_tags=False)
    odd = _Vault(notes={"n": ("<p>Note</p>", "@markdown ((@bold)) node.js c++ 2024 Café calories=700 jogging:miles=3", [])})
    document = _export(odd, ["n"])
    assert document.files[0].text.endswith("- Note #node.js #c++ #2024 #Café #calories #jogging\n")
    # What common apps will not read as a tag is listed, each once.
    assert document.tags_not_standard == ("node.js", "c++", "2024")
    assert document.losses == {LOSS_TAG_NOT_STANDARD: 3}


def test_a_note_that_starts_with_code_gets_a_first_line_for_its_tags() -> None:
    code = _Vault(notes={"c": ("<pre>x = 1</pre>", "snippets", [])})
    assert _body(code, ["c"]) == "- #snippets\n\n    ```\n    x = 1\n    ```"
    assert _body(code, ["c"], shows_tags=False) == "- ```\n    x = 1\n    ```"


def test_hidden_dates_and_tags_are_a_comment_on_every_note_and_the_file_says_so() -> None:
    dates = _body(TRIPS, ["japan"], hidden_metadata=METADATA_DATES, shows_tags=False)
    assert dates.split("\n")[0] == "- Trip to Japan <!-- created: 2026-11-01T09:30:00+00:00; updated: 2026-11-02T18:00:00+00:00 -->"
    assert dates.count("<!-- created:") == 4
    assert dates.endswith("*This file also carries tags and dates for MetaList, in comments a Markdown app does not show.*")
    both = _body(TRIPS, ["japan"], hidden_metadata=METADATA_DATES_AND_TAGS, shows_tags=False)
    assert "; tags: trips Travel/Asia/ -->" in both
    # Tags with their values exactly as MetaList writes them; never the meta tags.
    assert "; tags: jogging:miles=3 -->" in both
    assert "<!--" not in _body(TRIPS, ["japan"])
    assert "This file also carries" not in _body(TRIPS, ["japan"])


LINKED = "11111111-1111-1111-1111-111111111111"


def _link(note_id: str, text: str) -> str:
    return (f'<div class="note-reference-block note-reference-link-mode note-reference-note" data-ref-note-id="{note_id}" '
            f'data-ref-mode="link"><div class="note-reference-content"><span class="note-reference-link">{text}</span></div></div>')


def test_a_link_to_a_note_in_the_export_jumps_to_it_and_one_outside_is_text() -> None:
    vault = _Vault(notes={
        "from": (f"<p>See {_link(LINKED, 'the plan')} and {_link('elsewhere', 'another')}</p>", "", []),
        LINKED: ("<p>The plan</p>", "", []),
    })
    document = _export(vault, ["from", LINKED])
    assert document.files[0].text.endswith(
        '- See [the plan](#note-2) and another\n- <a id="note-2"></a>The plan\n')
    assert document.losses == {LOSS_LINK_OUTSIDE: 1}
    assert document.note_count == 2


def test_a_linked_note_that_starts_with_a_heading_keeps_its_heading() -> None:
    vault = _Vault(notes={
        "from": (f"<p>See {_link(LINKED, 'the plan')}</p>", "", []),
        LINKED: ("<h1>Trip plan</h1><p>Details</p>", "trips", []),
    })
    assert _export(vault, ["from", LINKED]).files[0].text.endswith(
        '- See [the plan](#note-2)\n- # <a id="note-2"></a>Trip plan #trips\n\n    Details\n')


def test_blank_lines_in_code_under_a_note_hold_no_spaces() -> None:
    code = _Vault(notes={"c": ("<pre>one\n\n\ntwo</pre>", "", [])})
    assert _body(code, ["c"]) == "- ```\n    one\n\n\n    two\n    ```"


def test_one_file_per_root_note_named_from_its_first_line() -> None:
    vault = _Vault(notes={
        "from": (f"<p>2026-11-01 Monday</p><p>See {_link(LINKED, 'the plan')}</p>", "", ["child"]),
        "child": ("<p>a child</p>", "", []),
        LINKED: ("<p>The plan: v2?</p>", "", []),
        "same": ("<p>The plan v2</p>", "", []),
        "blank": ("", "", []),
    })
    document = _export(vault, ["from", LINKED, "same", "blank"], one_file_per_root=True)
    assert [file.name for file in document.files] == [
        "2026-11-01 Monday.md", "The plan v2.md", "The plan v2 (2).md", "Untitled 2026-11-01.md"]
    # A link to a note in another file names the file.
    assert "See [the plan](The%20plan%20v2.md#note-3)" in document.files[0].text
    assert document.files[1].text.endswith('- <a id="note-3"></a>The plan: v2?\n')
    assert document.files[0].text.startswith(FRONT)


def test_file_names_are_safe_and_never_collide() -> None:
    assert safe_file_name('a/b\\c:d*e?f"g<h>i|j#k^l[m]n') == "abcdefghijklmn"
    assert safe_file_name("  spaced   out . ") == "spaced out"
    assert len(safe_file_name("x" * 500)) == 120
    # Composed and decomposed é are one name; so are names that differ only in case.
    assert unique_file_names(["Café", "Café", "CAFÉ", ""], untitled=["U", "U", "U", "U"]) == [
        "Café.md", "Café (2).md", "CAFÉ (3).md", "U.md"]


def test_footnotes_go_to_the_end_with_labels_no_two_notes_share() -> None:
    def footnoted(text: str) -> str:
        return ('<div class="meta-footnotes-note"><p>' + text + '<sup class="meta-footnote-marker"><button class="meta-footnote-link" '
                'data-footnote-number="1">[1]</button></sup></p><section class="meta-footnote-references"><ol>'
                '<li data-footnote-reference="1"><div class="meta-footnote-body"><p>about ' + text + '</p><p>more</p></div></li></ol></section></div>')

    vault = _Vault(notes={"a": (footnoted("first"), "", []), "b": (footnoted("second"), "", [])})
    assert _body(vault, ["a", "b"]) == (
        "- first[^1-1]\n- second[^2-1]\n\n[^1-1]: about first\n\n    more\n[^2-1]: about second\n\n    more")


def test_an_export_of_nothing_is_its_header_alone() -> None:
    document = _export(_Vault(notes={}), [])
    assert document.files[0].text == FRONT + "\n"
    assert document.note_count == 0


def test_the_choices_must_be_ones_the_export_has() -> None:
    with pytest.raises(ValueError):
        _options(layout="folders")
    with pytest.raises(ValueError):
        _options(hidden_metadata="everything")
    with pytest.raises(TypeError):
        _options(shows_tags="yes")


def test_a_tag_the_notes_text_already_says_is_written_once() -> None:
    """An imported note keeps `#meeting` in its text and carries the tag (obsidian-mapping.md
    G1): going back out, the text says it, and the first line adds only the others."""
    vault = _Vault(notes={
        "call": ("<p>Notes from the #meeting with Ada.</p><p>Bring the #Budget sheet.</p>", "meeting budget trips", []),
        "code": ("<p>Run <code>#meeting</code> first</p>", "meeting", []),
    })
    assert _body(vault, ["call", "code"]) == (
        "- Notes from the #meeting with Ada. #trips\n"
        "\n"
        "    Bring the #Budget sheet.\n"
        "- Run `#meeting` first #meeting"
    )
    # The hidden tags are the note's whole tag bar, as MetaList writes it.
    assert "<!-- tags: meeting budget trips -->" in _body(vault, ["call"], hidden_metadata=METADATA_DATES_AND_TAGS).replace(
        f"created: {CREATED.isoformat(timespec='seconds')}; updated: {UPDATED.isoformat(timespec='seconds')}; ", "")
