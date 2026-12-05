"""Convert to Note (docs/ready-to-build/files-shown-not-copied.md §6, checks 28 to 30): a text
or Markdown file's card becomes the file's text, in its note."""

from types import SimpleNamespace

import pytest

import app.usecases.convert_file_to_note as convert_module
from app.security.note_html import sanitize_note_html
from app.services.file_to_note import converts_to_note, note_with_file_text
from app.services.input_errors import InputRejected

FILE_ID = "00000000-0000-0000-0000-0000000000f1"
OTHER_ID = "00000000-0000-0000-0000-0000000000f2"
TEXT = "First line\nSecond <line> & more\n"
TEXT_HTML = "First line<br>Second &lt;line&gt; &amp; more"


FIRST = 0


def _converted(content_html: str, *, tags: str, name: str, occurrence_index: int, text: str):
    return note_with_file_text(
        content_html=content_html, tags=tags, file_id=FILE_ID, occurrence_index=occurrence_index, file_name=name, text=text)


@pytest.mark.parametrize("name, converts", [
    ("notes.txt", True), ("Plan.MD", True), ("readme.markdown", True),
    ("table.csv", False), ("data.json", False), ("report.pdf", False), ("script.py", False), ("txt", False),
])
def test_only_text_and_markdown_files_convert(name: str, converts: bool) -> None:
    assert converts_to_note(name) is converts


@pytest.mark.parametrize("card", [f"![[{FILE_ID}]]", f"[[{FILE_ID}]]"])
def test_a_card_alone_in_its_note_gives_the_note_the_files_text(card: str) -> None:
    converted = _converted(f"<div>{card}</div>", tags="work project", name="notes.txt", occurrence_index=FIRST, text=TEXT)
    assert (converted.content_html, converted.tags) == (TEXT_HTML, "work project")


def test_a_markdown_card_alone_makes_its_note_a_markdown_note() -> None:
    def tags_after(content_html: str, tags: str, name: str) -> str:
        return _converted(content_html, tags=tags, name=name, occurrence_index=FIRST, text=TEXT).tags

    assert tags_after(f"<div>![[{FILE_ID}]]</div>", "work", "plan.md") == "work @markdown"
    assert tags_after(f"![[{FILE_ID}]]", "", "plan.markdown") == "@markdown"
    # A note that is one already keeps its tags as they are.
    assert tags_after(f"![[{FILE_ID}]]", "@Markdown work", "plan.md") == "@Markdown work"


def test_a_card_among_other_text_is_replaced_where_it_stands_with_no_markdown_tag() -> None:
    content = f"<div>Before</div><div>![[{FILE_ID}]]</div><div>After</div>"
    converted = _converted(content, tags="work", name="plan.md", occurrence_index=FIRST, text=TEXT)
    assert converted.content_html == f"<div>Before</div><div>{TEXT_HTML}</div><div>After</div>"
    assert converted.tags == "work"


def test_the_card_pressed_is_the_one_replaced() -> None:
    content = f"<div>![[{FILE_ID}]]</div><div>[[{OTHER_ID}]]</div><div>![[{FILE_ID}]]</div>"
    last = _converted(content, tags="", name="notes.txt", occurrence_index=2, text=TEXT)
    assert last.content_html == f"<div>![[{FILE_ID}]]</div><div>[[{OTHER_ID}]]</div><div>{TEXT_HTML}</div>"
    first = _converted(content, tags="", name="notes.txt", occurrence_index=FIRST, text=TEXT)
    assert first.content_html == f"<div>{TEXT_HTML}</div><div>[[{OTHER_ID}]]</div><div>![[{FILE_ID}]]</div>"


def test_a_card_that_is_no_longer_there_is_refused_and_nothing_changes() -> None:
    for content, occurrence_index in (
        ("<div>No card</div>", 0),
        (f"<div>![[{FILE_ID}]]</div>", 1),
        # The reference at that place is another file's: the note changed since the page drew it.
        (f"<div>[[{OTHER_ID}]]</div><div>![[{FILE_ID}]]</div>", 0),
    ):
        with pytest.raises(InputRejected, match="no longer"):
            _converted(content, tags="", name="notes.txt", occurrence_index=occurrence_index, text=TEXT)


def test_a_file_that_does_not_convert_or_has_no_text_is_refused() -> None:
    with pytest.raises(InputRejected, match="Only text and Markdown files"):
        _converted(f"![[{FILE_ID}]]", tags="", name="table.csv", occurrence_index=FIRST, text=TEXT)
    with pytest.raises(InputRejected, match="no text"):
        _converted(f"![[{FILE_ID}]]", tags="", name="notes.txt", occurrence_index=FIRST, text=" \n\n")


# --- The command: one saved change, one undo step, the file left stored ---


class _Notes:
    def __init__(self, content: str, tags: str) -> None:
        self.record = SimpleNamespace(id="note-1", content=content, tags=tags)

    def get(self, note_id: str) -> SimpleNamespace:
        assert note_id == "note-1"
        return SimpleNamespace(id="note-1", content=self.record.content, tags=self.record.tags)


def _command_on(monkeypatch, *, content: str, tags: str, name: str | None, file_bytes: bytes, size_bytes: int):
    notes = _Notes(content, tags)
    undone: list[dict[str, object]] = []
    read: list[str] = []

    def save(note_id: str, new_content: str, new_tags: str, token: str) -> None:
        notes.record.content = sanitize_note_html(new_content)
        notes.record.tags = new_tags

    def download(file_id: str, token: str) -> SimpleNamespace:
        read.append(file_id)
        return SimpleNamespace(content_bytes=file_bytes)

    monkeypatch.setattr(convert_module, "store", notes)
    monkeypatch.setattr(convert_module, "apply_update_content", save)
    monkeypatch.setattr(convert_module, "generate_new_uuid", lambda: "uuid-converted")
    monkeypatch.setattr(convert_module, "file_registry", SimpleNamespace(title_of=lambda file_id: name))
    monkeypatch.setattr(convert_module, "download_file", download)
    monkeypatch.setattr(convert_module, "get_file_reference_record", lambda file_id, token: SimpleNamespace(size_bytes=size_bytes))
    monkeypatch.setattr("app.services.undo_state.record_update", lambda *args, **kwargs: undone.append(kwargs))
    command = convert_module.CmdConvertFileToNote(
        note_id="note-1", file_id=FILE_ID, occurrence_index=0, token="token", client_id="client",
        undo_context="tab:1|search:|epoch:0", viewport={"scrollY": 0, "scrollAnchor": None})
    return command, notes, undone, read


def test_converting_saves_the_note_once_and_one_undo_puts_the_card_back(monkeypatch) -> None:
    card = f"<div>![[{FILE_ID}]]</div>"
    # A byte order mark, as Windows editors write, is no part of the text.
    file_bytes = b"\xef\xbb\xbf# Plan\n\n- one <b>\n"
    command, notes, undone, _read = _command_on(
        monkeypatch, content=card, tags="work", name="plan.md", file_bytes=file_bytes, size_bytes=len(file_bytes))

    result = command.execute()

    assert result == {"status": "converted", "content": "# Plan<br><br>- one &lt;b&gt;", "tags": "work @markdown",
                      "updateUUID": "uuid-converted"}
    assert (notes.record.content, notes.record.tags) == ("# Plan<br><br>- one &lt;b&gt;", "work @markdown")
    # The one undo step goes back to the card and the tags as they were.
    assert len(undone) == 1
    assert (undone[0]["before"], undone[0]["before_tags"]) == (card, "work")
    assert (undone[0]["after"], undone[0]["after_tags"]) == (notes.record.content, "work @markdown")


@pytest.mark.parametrize("name, size_bytes, said", [
    (None, len(b"text"), "no longer in this vault"),
    ("report.pdf", len(b"text"), "Only text and Markdown files"),
    ("huge.txt", convert_module.MAX_VIEW_TEXT_BYTES + 1, "too large for a note"),
])
def test_a_file_that_cannot_become_a_note_is_refused_before_it_is_read(monkeypatch, name, size_bytes, said) -> None:
    card = f"<div>![[{FILE_ID}]]</div>"
    command, notes, undone, read = _command_on(
        monkeypatch, content=card, tags="work", name=name, file_bytes=b"text", size_bytes=size_bytes)
    with pytest.raises(InputRejected, match=said):
        command.execute()
    assert (notes.record.content, notes.record.tags, undone, read) == (card, "work", [], [])
