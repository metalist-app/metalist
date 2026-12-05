"""Convert to Note (docs/ready-to-build/files-shown-not-copied.md §6, check 29): a text or
Markdown file's card becomes the file's text, in its note. A card alone in its note gives the
note the text (a Markdown file's note becomes an @markdown note, as a dropped one's does); a
card among other text is replaced where it stands, and the note's tags stay as they are."""

from dataclasses import dataclass
from pathlib import PurePath

from app.services.embedded_references import collect_active_reference_tokens, sole_reference_token
from app.services.file_view import plain_text_to_note_html
from app.services.input_errors import InputRejected

MARKDOWN_TAG = "@markdown"
_PLAIN_TEXT = ""
# The tag each kind of file gives a note that holds nothing else.
_NOTE_TAG_BY_ENDING = {".txt": _PLAIN_TEXT, ".md": MARKDOWN_TAG, ".markdown": MARKDOWN_TAG}


@dataclass(frozen=True, slots=True)
class NoteWithFileText:
    content_html: str
    tags: str


def converts_to_note(file_name: str) -> bool:
    assert isinstance(file_name, str)
    return PurePath(file_name).suffix.lower() in _NOTE_TAG_BY_ENDING


def note_with_file_text(
    *, content_html: str, tags: str, file_id: str, occurrence_index: int, file_name: str, text: str,
) -> NoteWithFileText:
    """The note's content and tags once the card at `occurrence_index` (a reference to
    `file_id`, counted as the page counts them) is the file's text."""
    assert isinstance(content_html, str) and isinstance(tags, str) and isinstance(text, str)
    if not converts_to_note(file_name):
        raise InputRejected("Only text and Markdown files can become a note.")
    cards = [
        token for token in collect_active_reference_tokens(content_html)
        if token.occurrence_index == occurrence_index and token.note_id == file_id
    ]
    if not cards:
        raise InputRejected("That file's card is no longer in this note. Nothing was changed.")
    card = cards[0]
    text_html = plain_text_to_note_html(text)
    if text.strip() == "":
        raise InputRejected("That file has no text, so there is nothing to make a note of.")
    if sole_reference_token(content_html) is None:
        return NoteWithFileText(content_html=content_html[:card.start] + text_html + content_html[card.end:], tags=tags)
    note_tag = _NOTE_TAG_BY_ENDING[PurePath(file_name).suffix.lower()]
    if note_tag == _PLAIN_TEXT or note_tag in tags.lower().split():
        return NoteWithFileText(content_html=text_html, tags=tags)
    return NoteWithFileText(content_html=text_html, tags=f"{tags.strip()} {note_tag}".strip())
