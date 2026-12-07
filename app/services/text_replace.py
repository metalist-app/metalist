"""Replace Text (Current View)… (docs/ui/command-palette.md): where a note's stored HTML holds the
text to replace, and the HTML with it replaced.

The text matches as find matches it (find_text.count_occurrences): in any case, also inside
words, and a space at an edge of what is typed limits it to a word edge on that side. Replacing
goes left to right, one match after another, never overlapping.

Only the words a note's text holds change: never a tag or attribute of its HTML, a reference to
another note or file (`[[…]]`, `![[…]]`), or a web address (a link's address shown as text). A
word split by formatting ("cap<b>pucino</b>") is left as it is.
"""

from __future__ import annotations

from dataclasses import dataclass
import html
import re

from app.services.find_text import is_word_edge, lowercase_in_place

# A tag of the stored HTML, kept whole; what lies between two tags is text.
_HTML_TAG_RE = re.compile(r"(<[^>]*>)")
# Text never changed: a reference to a note or file, a web address.
_KEPT_TEXT_RE = re.compile(r"!?\[\[[^\[\]\n]+\]\]|https?://[^\s<]+", re.IGNORECASE)
# How a non-breaking space is written in the HTML the editor stores.
_NBSP = " "
_NBSP_ENTITY = "&nbsp;"
# A match in capitals: at least this many letters, all of them capitals ("CAPPUCINO").
_CAPITALS_MIN_LETTERS = 2


@dataclass(frozen=True)
class TextReplacement:
    """What to replace and with what, as typed. find_text holds a word; replace_with may be
    empty (the matches are removed)."""

    find_text: str
    replace_with: str

    def __post_init__(self) -> None:
        if not isinstance(self.find_text, str) or not isinstance(self.replace_with, str):
            raise TypeError("find_text and replace_with must be strings")
        if self.find_text.strip() == "":
            raise ValueError("The text to replace must not be blank")


@dataclass(frozen=True)
class ReplacedHtml:
    html: str
    match_count: int


def replace_in_note_html(note_html: str, replacement: TextReplacement) -> ReplacedHtml:
    """note_html with every match of the find text in its text replaced; the HTML unchanged,
    character for character, where nothing matched."""
    if not isinstance(note_html, str):
        raise TypeError(f"note_html must be a string, got {type(note_html)}")
    parts: list[str] = []
    match_count = 0
    for segment in _HTML_TAG_RE.split(note_html):
        if segment.startswith("<") or segment == "":
            parts.append(segment)
            continue
        text = html.unescape(segment)
        replaced, count = _replace_in_text(text, replacement)
        if count == 0:
            parts.append(segment)
            continue
        parts.append(_escape_text(replaced))
        match_count += count
    result = "".join(parts)
    assert match_count > 0 or result == note_html, "HTML where nothing matched is kept as it is"
    return ReplacedHtml(html=result, match_count=match_count)


def _replace_in_text(text: str, replacement: TextReplacement) -> tuple[str, int]:
    core = lowercase_in_place(replacement.find_text.strip())
    word_starts = replacement.find_text.startswith(" ")
    word_ends = replacement.find_text.endswith(" ")
    lowered = lowercase_in_place(text)
    start = lowered.find(core)
    if start == -1:
        return text, 0
    typed = replacement.find_text.strip()
    replace_with = replacement.replace_with.strip()
    kept = [(match.start(), match.end()) for match in _KEPT_TEXT_RE.finditer(text)]
    pieces: list[str] = []
    count = 0
    position = 0
    while start != -1:
        end = start + len(core)
        if (
            is_word_edge(lowered, start - 1, word_starts)
            and is_word_edge(lowered, end, word_ends)
            and not any(kept_start < end and start < kept_end for kept_start, kept_end in kept)
        ):
            pieces.append(text[position:start])
            pieces.append(replacement_in_case_of(found=text[start:end], typed=typed, replace_with=replace_with))
            position = end
            count += 1
            start = lowered.find(core, end)
            continue
        start = lowered.find(core, start + 1)
    pieces.append(text[position:])
    return "".join(pieces), count


def replacement_in_case_of(*, found: str, typed: str, replace_with: str) -> str:
    """replace_with as it goes in place of found. Found as typed: as typed. Found in another case
    keeps its own: in capitals, in capitals ("CAPPUCINO"); capitalized where typed in lower case
    (a sentence's first word), capitalized; in lower case where typed capitalized, in lower case."""
    if found == typed or replace_with == "":
        return replace_with
    letters = [character for character in found if character.isalpha()]
    if len(letters) >= _CAPITALS_MIN_LETTERS and all(letter.isupper() for letter in letters):
        return replace_with.upper()
    if found[0].isupper() and typed[0].islower():
        return replace_with[0].upper() + replace_with[1:]
    if found[0].islower() and typed[0].isupper():
        return replace_with[0].lower() + replace_with[1:]
    return replace_with


def _escape_text(text: str) -> str:
    """Text as the editor stores it: &, < and > escaped, a non-breaking space as &nbsp;."""
    return html.escape(text, quote=False).replace(_NBSP, _NBSP_ENTITY)
