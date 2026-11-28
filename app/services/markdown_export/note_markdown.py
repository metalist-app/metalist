"""One note, as MetaList draws it, written as standard Markdown
(docs/design/markdown-export.md, "What each thing becomes").

The export reads the server's own drawing of a note (render_note_content_with_embeds), not
its stored text: the drawing has every meta tag, scoped region, Markdown note, formula, task,
footnote and link already worked out, in a small set of shapes this module knows by their
classes. What Markdown cannot say (a colour, a font, a size) is left out and counted, so the
export's summary can say so; nothing is dropped without a count.
"""

from __future__ import annotations

import re
from collections.abc import Callable
from dataclasses import dataclass

from app.services.markdown_export.html_tree import Element, parse_html
from app.services.search_links import parse_search_link

# --- What the summary counts -----------------------------------------------------------------
LOSS_COLOR = "color"
LOSS_FONT = "font"
LOSS_SIZE = "size"
LOSS_LINK_OUTSIDE = "link_outside"
LOSS_MISSING_NOTE = "missing_note"
LOSS_IMAGE_LEFT_OUT = "image_left_out"
LOSS_FILE_LEFT_OUT = "file_left_out"
LOSS_NOT_CONVERTED = "not_converted"

TASK_NONE = "none"
TASK_OPEN = "open"
TASK_DONE = "done"

# A line break inside a paragraph: a backslash before the newline, the standard break
# (decided 2026-10-31 for the import; the export writes the same).
HARD_BREAK = "\\\n"
PARAGRAPH_GAP = "\n\n"
# A fence is at least three backticks, and longer than any run of them in its code.
_MIN_FENCE_LENGTH = 3
# Lines under a list item are indented four spaces, or as far as a longer marker reaches
# (docs/design/markdown-export.md, "Lists and indentation").
LIST_INDENT = 4
_MAX_HEADING_LEVEL = 6
_HEADING_TAGS = {f"h{level}": level for level in range(1, _MAX_HEADING_LEVEL + 1)}
_OWN_BULLET = "*"
_OWN_NUMBER_DELIMITER = ")"
_MISSING_NOTE_TEXT = "(missing note)"
_EMBEDDED_NOTE_TEXT = "embedded note"
_TABLE_BREAK = "<br>"

_SKIPPED_TAGS = frozenset({"svg", "button", "script", "style", "math"})
_SKIPPED_CLASSES = frozenset({
    "link-title-domain", "link-title-icon", "note-reference-link-icon", "meta-code-language",
    "meta-shell-output", "meta-status-toggle", "meta-credential-icon", "meta-email-icon",
    "meta-markdown-task-toggle", "ai-chat-references-heading", "ai-chat-reference-number",
})
# Styles Markdown has a mark for: what opens and closes the text.
_WRAPS_BY_CLASS = {
    "meta-bold": ("**", "**"),
    "meta-italic": ("*", "*"),
    "meta-strikethrough": ("~~", "~~"),
    "meta-highlighter": ("<mark>", "</mark>"),
}
_WRAPS_BY_TAG = {
    "b": ("**", "**"), "strong": ("**", "**"),
    "i": ("*", "*"), "em": ("*", "*"),
    "s": ("~~", "~~"), "strike": ("~~", "~~"), "del": ("~~", "~~"),
    "u": ("<u>", "</u>"), "mark": ("<mark>", "</mark>"),
    "sup": ("<sup>", "</sup>"), "sub": ("<sub>", "</sub>"),
}
_LOSS_BY_CLASS = {
    "meta-red": LOSS_COLOR, "meta-green": LOSS_COLOR, "meta-blue": LOSS_COLOR, "meta-grey": LOSS_COLOR,
    "meta-serif": LOSS_FONT, "meta-size": LOSS_SIZE,
}
_FENCE_LANGUAGE_BY_CLASS = {"meta-json": "json", "meta-shell": "shell", "meta-diff": "diff", "meta-mermaid": "mermaid"}
_FENCE_CODE_CLASS = {
    "meta-code": "meta-code-code", "meta-json": "meta-json-code", "meta-shell": "meta-shell-code",
    "meta-diff": "meta-diff-code", "meta-mermaid": "meta-mermaid-source",
}
_BLOCK_TAGS = frozenset({
    "p", "div", "section", "article", "ul", "ol", "li", "blockquote", "pre", "table", "hr",
    *_HEADING_TAGS,
})

_WHITESPACE_RE = re.compile(r"[ \t\r\n\f\v ]+")
_SPACES_RE = re.compile(r" {2,}")
_ENTITY_RE = re.compile(r"&(?=#?\w+;)")
_TAG_START_RE = re.compile(r"<(?=[A-Za-z/!?])")
_INTRAWORD_UNDERSCORE_RE = re.compile(r"(?<![A-Za-z0-9])_|_(?![A-Za-z0-9])")
_NUMBERED_START_RE = re.compile(r"^(\d+)([.)])(?=\s|$)")
_MARKER_START_RE = re.compile(r"^(#{1,6}|[+\-])(?=\s|$)")
_QUOTE_START_RE = re.compile(r"^>")
_RULE_LINE_RE = re.compile(r"^(=+|-+|_{3,})\s*$")
_BACKTICK_RUN_RE = re.compile(r"`+")
_INDENT_ON_BLANK_LINE_RE = re.compile(r"\n[ ]+(?=\n)")
# A link that opens a search, or a search shown in place, as an export's drawing keeps it.
_SEARCH_LINK_RE = re.compile(r"!?\[\[(search:[^\]]+)\]\]")
_LINK_DESTINATION_ESCAPES = {" ": "%20", "(": "%28", ")": "%29", "<": "%3C", ">": "%3E"}


class Losses:
    """What the export left out, by kind, for its summary."""

    def __init__(self) -> None:
        self.counts: dict[str, int] = {}

    def add(self, kind: str) -> None:
        if kind not in self.counts:
            self.counts[kind] = 0
        self.counts[kind] += 1


@dataclass(frozen=True, slots=True)
class AttachedFile:
    """A file of the vault among the export's files: where it is, and whether it shows as a
    picture there (an image, or a drawing's picture)."""

    path: str
    is_picture: bool


@dataclass(frozen=True, slots=True)
class Conversion:
    """What a note's conversion needs from the export around it."""

    # Where a note is in the export ("#note-3", "Other.md#note-3"); None when it is not in it.
    link_to_note: Callable[[str], str | None]
    # A copy of an embedded note in each place, instead of a link to it.
    copies_embeds: bool
    # The path of an inline picture among the export's files; None when files are left out.
    image_path: Callable[[str, str], str | None]
    # A file of the vault among the export's files, by its id; None when files are left out.
    attached_file: Callable[[str], AttachedFile | None]
    # A note's footnote number as a label no other note of the export uses.
    footnote_label: Callable[[str], str]
    losses: Losses


# What a block is, for whoever lays the note out: only text and a heading have a first line
# that a bullet, a task box or tags can share.
KIND_TEXT = "text"
KIND_HEADING = "heading"
KIND_LIST = "list"
KIND_OTHER = "other"


@dataclass(frozen=True, slots=True)
class Block:
    text: str
    kind: str

    @property
    def is_list(self) -> bool:
        return self.kind == KIND_LIST


@dataclass(frozen=True, slots=True)
class NoteMarkdown:
    """A note's own text as Markdown blocks (none for an empty note), whether the note is a
    task or a heading, and its footnotes as (label, blocks)."""

    blocks: tuple[Block, ...]
    task: str
    is_heading: bool
    footnotes: tuple[tuple[str, tuple[str, ...]], ...]

    def texts(self) -> tuple[str, ...]:
        return tuple(block.text for block in self.blocks)


@dataclass(slots=True)
class _NoteState:
    task: str
    is_heading: bool
    footnotes: list[tuple[str, tuple[str, ...]]]


class _Writer:
    """Collects blocks; text gathers into the paragraph being written until a block ends it."""

    def __init__(self) -> None:
        self.blocks: list[Block] = []
        self._parts: list[str] = []
        # Styles that span lines or paragraphs: (opens, closes, where its text starts).
        self._spans: list[list] = []

    def text(self, text: str) -> None:
        self._parts.append(text)

    def hard_break(self) -> None:
        self._close_spans()
        self._parts.append(HARD_BREAK)
        self._reopen_spans()

    def end_line(self) -> None:
        """The end of a line that is not a paragraph of its own (a `div` of typed text)."""
        if "".join(self._parts).strip() == "" or self._parts[-1] == HARD_BREAK:
            return
        self.hard_break()

    def end_paragraph(self) -> None:
        self._close_spans()
        paragraph = _tidy_paragraph("".join(self._parts))
        self._parts = []
        self._reopen_spans()
        if paragraph != "":
            self.blocks.append(Block(text=paragraph, kind=KIND_TEXT))

    def block(self, text: str, kind: str) -> None:
        self.end_paragraph()
        if text != "":
            self.blocks.append(Block(text=text, kind=kind))

    def open_span(self, opens: str, closes: str) -> None:
        self._spans.append([opens, closes, len(self._parts)])

    def close_span(self) -> None:
        self._close_spans_from(len(self._spans) - 1)
        self._spans.pop()

    def _close_spans(self) -> None:
        self._close_spans_from(0)

    def _close_spans_from(self, first: int) -> None:
        # Innermost first, so the marks nest.
        for opens, closes, start in reversed(self._spans[first:]):
            inner = "".join(self._parts[start:])
            self._parts[start:] = [wrap_inline(inner, opens, closes)]

    def _reopen_spans(self) -> None:
        for span in self._spans:
            span[-1] = len(self._parts)

    def joined(self) -> str:
        """Everything written, as one run of inline text. Text alone keeps the spaces at its
        ends, so marks put around it can leave them outside."""
        if not self.blocks:
            self._close_spans()
            text = _SPACES_RE.sub(" ", "".join(self._parts))
            if text.strip() == "":
                return ""
            return text
        self.end_paragraph()
        return " ".join(block.text for block in self.blocks)

    def finished(self) -> tuple[Block, ...]:
        self.end_paragraph()
        return tuple(self.blocks)


def note_to_markdown(rendered_html: str, conversion: Conversion) -> NoteMarkdown:
    state = _NoteState(task=TASK_NONE, is_heading=False, footnotes=[])
    writer = _Writer()
    _convert_children(parse_html(rendered_html), writer, conversion, state)
    return NoteMarkdown(blocks=writer.finished(), task=state.task, is_heading=state.is_heading,
                        footnotes=tuple(state.footnotes))


# --- Text ------------------------------------------------------------------------------------

def escape_text(text: str) -> str:
    """Text that Markdown would read as marks, written so that it shows as typed."""
    escaped = text.replace("\\", "\\\\")
    for mark in ("`", "*", "[", "]", "$"):
        escaped = escaped.replace(mark, "\\" + mark)
    escaped = escaped.replace("~~", "\\~\\~")
    # An underscore inside a word never emphasizes (CommonMark), so it stays as typed.
    escaped = _INTRAWORD_UNDERSCORE_RE.sub(lambda match: "\\_", escaped)
    escaped = _TAG_START_RE.sub("\\\\<", escaped)
    return _ENTITY_RE.sub("\\\\&", escaped)


def escape_line_start(line: str) -> str:
    """A line of a note that would read as a list item, a heading, a quote or a rule."""
    numbered = _NUMBERED_START_RE.match(line)
    if numbered is not None:
        return f"{numbered.group(1)}\\{line[numbered.end(1):]}"
    if _MARKER_START_RE.match(line) is not None or _QUOTE_START_RE.match(line) is not None:
        return "\\" + line
    if _RULE_LINE_RE.match(line) is not None:
        return "\\" + line
    return line


def wrap_inline(inner: str, opens: str, closes: str) -> str:
    """Marks around text hug it: spaces at its ends stay outside, and nothing is not marked."""
    stripped = inner.strip()
    if stripped == "":
        return inner
    lead = inner[:len(inner) - len(inner.lstrip())]
    trail = inner[len(inner.rstrip()):]
    return f"{lead}{opens}{stripped}{closes}{trail}"


def _tidy_paragraph(text: str) -> str:
    lines = [_SPACES_RE.sub(" ", line).strip() for line in text.split(HARD_BREAK)]
    while lines and lines[0] == "":
        lines.pop(0)
    while lines and lines[-1] == "":
        lines.pop()
    return HARD_BREAK.join(escape_line_start(line) for line in lines)


def code_span(code: str) -> str:
    text = _WHITESPACE_RE.sub(" ", code)
    if text.strip() == "":
        return ""
    fence = "`" * (_longest_backtick_run(text) + 1)
    if text.startswith("`") or text.endswith("`"):
        text = f" {text} "
    return f"{fence}{text}{fence}"


def fenced_code(language: str, code: str) -> str:
    body = code.strip("\n")
    fence = "`" * max(_MIN_FENCE_LENGTH, _longest_backtick_run(body) + 1)
    return f"{fence}{language}\n{body}\n{fence}"


def _longest_backtick_run(text: str) -> int:
    return max((len(run) for run in _BACKTICK_RUN_RE.findall(text)), default=0)  # shockharness: ignore[DEF002] reason="text with no backtick has no run: its longest is none"


def link_destination(address: str) -> str:
    """An address as a link writes it: the characters that would end it, escaped."""
    written = address
    for character, escape in _LINK_DESTINATION_ESCAPES.items():
        written = written.replace(character, escape)
    return written


def markdown_link(text: str, address: str) -> str:
    if text.strip() == "":
        return f"<{link_destination(address)}>"
    return f"[{text.strip()}]({link_destination(address)})"


# --- The tree --------------------------------------------------------------------------------

def _convert_children(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    for child in element.children:
        _convert(child, writer, conversion, state)


def _convert(node: Element | str, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    if isinstance(node, str):
        writer.text(_typed_text(_WHITESPACE_RE.sub(" ", node)))
        return
    if node.tag in _SKIPPED_TAGS or not node.classes().isdisjoint(_SKIPPED_CLASSES):
        return
    for class_name, handler in _CLASS_HANDLERS:
        if node.has_class(class_name):
            handler(node, writer, conversion, state)
            return
    if not node.classes().isdisjoint({*_WRAPS_BY_CLASS, *_LOSS_BY_CLASS, "meta-monospace", "meta-heading", "meta-quote"}):
        _styled(node, writer, conversion, state)
        return
    if node.tag in _TAG_HANDLERS:
        _TAG_HANDLERS[node.tag](node, writer, conversion, state)
        return
    if node.tag in _WRAPS_BY_TAG:
        opens, closes = _WRAPS_BY_TAG[node.tag]
        _wrapped(node, writer, conversion, state, ((opens, closes),))
        return
    _convert_children(node, writer, conversion, state)


def _typed_text(text: str) -> str:
    """Typed text, escaped. A link that opens a search has no meaning outside MetaList: its
    text is written, then its search (docs/design/search-links.md §6)."""
    written = []
    position = 0
    for match in _SEARCH_LINK_RE.finditer(text):
        link = parse_search_link(match.group(1))
        if link is None:
            continue
        written.append(escape_text(text[position:match.start()]))
        written.append(f"{escape_text(link.shown_text)} (search: {code_span(link.search)})")
        position = match.end()
    written.append(escape_text(text[position:]))
    return "".join(written)


def _inline(element: Element, conversion: Conversion, state: _NoteState) -> str:
    writer = _Writer()
    _convert_children(element, writer, conversion, state)
    return writer.joined()


def _blocks(element: Element, conversion: Conversion, state: _NoteState) -> list[Block]:
    writer = _Writer()
    _convert_children(element, writer, conversion, state)
    writer.end_paragraph()
    return writer.blocks


def _has_block(element: Element) -> bool:
    return any(child.tag in _BLOCK_TAGS or _has_block(child) for child in element.elements())


def _wrapped(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState,
             wraps: tuple[tuple[str, str], ...]) -> None:
    """The element's text inside the marks; over several lines or paragraphs, each inside them."""
    if not _has_block(element):
        inner = _inline(element, conversion, state)
        for opens, closes in reversed(wraps):
            inner = wrap_inline(inner, opens, closes)
        writer.text(inner)
        return
    for opens, closes in wraps:
        writer.open_span(opens, closes)
    _convert_children(element, writer, conversion, state)
    for _wrap in wraps:
        writer.close_span()


def _styled(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    """A whole note's style (meta-global) or a region's (meta-scope)."""
    classes = element.classes()
    for class_name, loss in _LOSS_BY_CLASS.items():
        if class_name in classes:
            conversion.losses.add(loss)
    if "meta-quote" in classes:
        writer.block(_quoted(_blocks(element, conversion, state)), KIND_OTHER)
        return
    if "meta-monospace" in classes:
        _monospace(element, writer)
        return
    wraps = [_WRAPS_BY_CLASS[class_name] for class_name in _WRAPS_BY_CLASS if class_name in classes]
    if "meta-heading" in classes:
        if "meta-global" in classes:
            # The whole note is a heading: the document's layout says how that is written.
            state.is_heading = True
        else:
            wraps.append(_WRAPS_BY_CLASS["meta-bold"])
    _wrapped(element, writer, conversion, state, tuple(wraps))


def _monospace(element: Element, writer: _Writer) -> None:
    if not _has_block(element):
        writer.text(code_span(element.text()))
        return
    lines = [child.text() if isinstance(child, Element) else child for child in element.children]
    lines = [line for line in lines if line.strip() != ""]
    if len(lines) == 1:
        # One line of a whole monospace note: code in a line of its own.
        writer.block(code_span(lines[0]), KIND_TEXT)
        return
    writer.block(fenced_code("", "\n".join(lines)), KIND_OTHER)


def _paragraph(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    writer.end_paragraph()
    _convert_children(element, writer, conversion, state)
    writer.end_paragraph()


def _division(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    """A `div`: a line of typed text, an empty line between paragraphs, or a holder of blocks."""
    visible = [child for child in element.children if isinstance(child, Element) or child.strip() != ""]
    if all(isinstance(child, Element) and child.tag == "br" for child in visible):
        writer.end_paragraph()
        return
    writer.end_line()
    _convert_children(element, writer, conversion, state)
    writer.end_line()


def _heading(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    text = _inline(element, conversion, state)
    if text != "":
        writer.block(f"{'#' * _HEADING_TAGS[element.tag]} {text.replace(HARD_BREAK, ' ')}", KIND_HEADING)


def _break(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    writer.hard_break()


def _rule(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    writer.block("---", KIND_OTHER)


def _code(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    writer.text(code_span(element.text()))


def _preformatted(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    language = ""
    for code in element.elements():
        for class_name in sorted(code.classes()):
            if class_name.startswith("language-"):
                language = class_name.removeprefix("language-")
    writer.block(fenced_code(language, element.text()), KIND_OTHER)


def _renderer_block(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    """Code, JSON, a shell script, a diff or a Mermaid diagram: a fence holding its text."""
    for class_name, code_class in _FENCE_CODE_CLASS.items():
        if not element.has_class(class_name):
            continue
        code = element.find(code_class)
        assert code is not None, f"a drawn {class_name} block holds its text"
        language = ""
        if class_name in _FENCE_LANGUAGE_BY_CLASS:
            language = _FENCE_LANGUAGE_BY_CLASS[class_name]
        label = element.find("meta-code-language")
        if class_name == "meta-code" and label is not None:
            language = label.text().strip().lower()
        writer.block(fenced_code(language, code.text()), KIND_OTHER)
        return
    raise AssertionError("a renderer block has one of the known classes")


def _formula(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    source = element.attrs["data-latex-source"].strip()
    if element.has_class("meta-latex-inline"):
        writer.text(f"${source}$")
    elif element.tag == "div":
        writer.block(f"$$\n{source}\n$$", KIND_OTHER)
    else:
        # A displayed formula in a line of text.
        writer.text(f"$${source}$$")


def _status(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    state.task = TASK_OPEN
    if element.has_class("meta-status-done"):
        state.task = TASK_DONE
    _convert_children(element, writer, conversion, state)


def _credential(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    value = element.find("meta-credential-value")
    assert value is not None, "a drawn credential holds its value"
    if "data-redacted" in value.attrs:
        # Hidden as MetaList hides it: eight dots, whatever its length.
        writer.text(value.text())
        return
    writer.text(code_span(value.text()))


def _email(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    address = element.find("meta-email-value")
    assert address is not None, "a drawn email row holds its address"
    writer.text(f"<{address.text().strip()}>")


def _anchor(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    text = _inline(element, conversion, state)
    if "href" not in element.attrs or element.attrs["href"] == "":
        writer.text(text)
        return
    address = element.attrs["href"]
    if text.replace("\\", "") == address:
        text = ""
    writer.text(markdown_link(text, address))


def _image(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    if "src" not in element.attrs:
        return
    source = element.attrs["src"]
    alt = ""
    if "alt" in element.attrs:
        alt = escape_text(element.attrs["alt"])
    if source.startswith("data:"):
        path = conversion.image_path(source, alt)
        if path is None:
            conversion.losses.add(LOSS_IMAGE_LEFT_OUT)
            return
        source = path
    writer.text(f"![{alt}]({link_destination(source)})")


def _list(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    """A list in a note's own text: `*` bullets and `1)` numbers, so it never reads as notes."""
    is_numbered = element.tag == "ol"
    number = 1
    if "start" in element.attrs and element.attrs["start"].isdigit():
        number = int(element.attrs["start"])
    items = []
    for item in element.elements():
        if item.tag != "li":
            continue
        marker = _OWN_BULLET
        if is_numbered:
            marker = f"{number}{_OWN_NUMBER_DELIMITER}"
        number += 1
        blocks = _blocks(item, conversion, state)
        toggle = item.find("meta-markdown-task-toggle")
        if toggle is not None:
            box = "[ ]"
            if toggle.attrs["aria-checked"] == "true":
                box = "[x]"
            if blocks and not blocks[0].is_list:
                # The box goes on the task's first line.
                first, *rest = blocks
                blocks = [Block(text=f"{box} {first.text}", kind=KIND_TEXT), *rest]
            else:
                blocks = [Block(text=box, kind=KIND_TEXT), *blocks]
        items.append(list_item(marker, [(block.text, block.is_list) for block in blocks]))
    writer.block("\n".join(items), KIND_LIST)


def list_item(marker: str, blocks: list[tuple[str, bool]]) -> str:
    """A list item: its first block on the marker's line, the rest indented under it. A list
    right under the item's text follows it at once; anything else after a blank line."""
    indent = " " * max(LIST_INDENT, len(marker) + 1)
    if not blocks:
        return marker
    first_text, _first_is_list = blocks[0]
    lines = [f"{marker} {first_text}".replace("\n", "\n" + indent)]
    is_after_text_only = True
    for text, is_list in blocks[1:]:
        gap = "\n\n"
        if is_list and is_after_text_only:
            gap = "\n"
        is_after_text_only = False
        lines.append(gap + indent + text.replace("\n", "\n" + indent))
    return without_blank_line_indents("".join(lines))


def without_blank_line_indents(text: str) -> str:
    """Indented text whose blank lines hold nothing, also several in a row."""
    return _INDENT_ON_BLANK_LINE_RE.sub("\n", text)


def _quote(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    writer.block(_quoted(_blocks(element, conversion, state)), KIND_OTHER)


def _quoted(blocks: list[Block]) -> str:
    if not blocks:
        return ""
    lines = PARAGRAPH_GAP.join(block.text for block in blocks).split("\n")
    return "\n".join(f"> {line}".rstrip() for line in lines)


def _table(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    rows = [[_cell(cell, conversion, state) for cell in row.elements() if cell.tag in {"td", "th"}]
            for row in _table_rows(element)]
    rows = [row for row in rows if row]
    if not rows:
        return
    width = max(len(row) for row in rows)
    padded = [row + [""] * (width - len(row)) for row in rows]
    lines = [_table_line(padded[0]), _table_line(["---"] * width)]
    lines.extend(_table_line(row) for row in padded[1:])
    writer.block("\n".join(lines), KIND_OTHER)


def _table_rows(element: Element) -> list[Element]:
    rows = []
    for child in element.elements():
        if child.tag == "tr":
            rows.append(child)
        elif child.tag in {"thead", "tbody", "tfoot"}:
            rows.extend(_table_rows(child))
    return rows


def _cell(cell: Element, conversion: Conversion, state: _NoteState) -> str:
    text = PARAGRAPH_GAP.join(block.text for block in _blocks(cell, conversion, state))
    return text.replace(HARD_BREAK, _TABLE_BREAK).replace("\n", _TABLE_BREAK).replace("|", "\\|")


def _table_line(cells: list[str]) -> str:
    return "| " + " | ".join(cells) + " |"


def _csv(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    table = element.find("meta-csv-table")
    assert table is not None, "a drawn CSV note holds its table"
    _table(table, writer, conversion, state)


def _footnote_marker(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    link = element.find("meta-footnote-link")
    assert link is not None, "a footnote's marker holds its number"
    writer.text(f"[^{conversion.footnote_label(link.attrs['data-footnote-number'])}]")


def _footnote_references(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    """The note's References list: kept for the end of the document, where footnotes go."""
    for holder in element.elements():
        for item in holder.elements():
            if "data-footnote-reference" not in item.attrs:
                continue
            label = conversion.footnote_label(item.attrs["data-footnote-reference"])
            body = [block.text for block in _blocks(item, conversion, state)]
            state.footnotes.append((label, tuple(body)))


def _note_reference(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    """A link to a note, or an embedded note: `[[UUID]]` and `![[UUID]]` as drawn."""
    if element.find("note-reference-marker") is not None:
        conversion.losses.add(LOSS_MISSING_NOTE)
        writer.text(_MISSING_NOTE_TEXT)
        return
    note_id = element.attrs["data-ref-note-id"]
    is_embed = element.attrs["data-ref-mode"] == "embed"
    if element.has_class("note-reference-file"):
        _file_reference(element, writer, conversion, file_id=note_id, is_embed=is_embed)
        return
    if is_embed and conversion.copies_embeds:
        root = element.find("note-embed-root")
        assert root is not None, "a drawn embed holds its note"
        for text, is_list in _embedded_note(root, conversion, state):
            kind = KIND_OTHER
            if is_list:
                kind = KIND_LIST
            writer.block(text, kind)
        return
    text = _reference_text(element, is_embed, conversion, state)
    address = conversion.link_to_note(note_id)
    if address is None:
        conversion.losses.add(LOSS_LINK_OUTSIDE)
        writer.text(text)
        return
    writer.text(markdown_link(text, address))


def _file_reference(element: Element, writer: _Writer, conversion: Conversion, *, file_id: str, is_embed: bool) -> None:
    """A file of the vault: a picture where it is shown as one, otherwise a link to it by name."""
    name = ""
    title = element.find("note-file-reference-title")
    if title is not None:
        name = title.text().strip()
    for picture in (element.find("note-file-image-preview"), element.find("note-file-excalidraw-preview")):
        if picture is not None and "alt" in picture.attrs:
            name = picture.attrs["alt"]
    attached = conversion.attached_file(file_id)
    if attached is None:
        conversion.losses.add(LOSS_FILE_LEFT_OUT)
        writer.text(escape_text(name))
        return
    if attached.is_picture and is_embed:
        writer.text(f"![{escape_text(name)}]({link_destination(attached.path)})")
        return
    writer.text(markdown_link(escape_text(name), attached.path))


def _chess(element: Element, writer: _Writer, conversion: Conversion, state: _NoteState) -> None:
    """A chess board has no Markdown: its description is written, and the summary says so."""
    conversion.losses.add(LOSS_NOT_CONVERTED)
    board = element.find("meta-chess-board")
    raw = element.find("meta-chess-raw")
    if board is not None and "title" in board.attrs:
        writer.text(escape_text(board.attrs["title"]))
    elif raw is not None:
        writer.text(code_span(raw.text()))


def _reference_text(element: Element, is_embed: bool, conversion: Conversion, state: _NoteState) -> str:
    if not is_embed:
        link = element.find("note-reference-link")
        assert link is not None, "a drawn link to a note holds its text"
        return _inline(link, conversion, state)
    content = element.find("note-embed-content")
    assert content is not None, "a drawn embed holds its note's content"
    blocks = _blocks(content, conversion, state)
    if not blocks or blocks[0].kind not in {KIND_TEXT, KIND_HEADING}:
        # It starts with a table, code or a list: nothing of it reads as a link's text.
        return _EMBEDDED_NOTE_TEXT
    # The embedded note's first line stands for it.
    return blocks[0].text.split("\n")[0].removesuffix("\\").lstrip("# ")


def _embedded_note(node: Element, conversion: Conversion, state: _NoteState) -> list[tuple[str, bool]]:
    """A copy of an embedded note: its own text, then its children as a list under it."""
    body = node.find("note-embed-body")
    assert body is not None, "an embedded note has a body"
    blocks: list[tuple[str, bool]] = []
    children: list[str] = []
    for part in body.elements():
        if part.has_class("note-embed-content"):
            blocks.extend((block.text, block.is_list) for block in _blocks(part, conversion, state))
        elif part.has_class("note-embed-children"):
            for child in part.elements():
                if child.has_class("note-embed-node"):
                    children.append(list_item(_OWN_BULLET, _embedded_note(child, conversion, state)))
    if children:
        blocks.append(("\n".join(children), True))
    return blocks


_CLASS_HANDLERS: tuple[tuple[str, Callable[[Element, _Writer, Conversion, _NoteState], None]], ...] = (
    ("meta-footnote-marker", _footnote_marker),
    ("meta-footnote-references", _footnote_references),
    ("note-reference-block", _note_reference),
    ("meta-latex", _formula),
    ("meta-code", _renderer_block),
    ("meta-json", _renderer_block),
    ("meta-shell", _renderer_block),
    ("meta-diff", _renderer_block),
    ("meta-mermaid", _renderer_block),
    ("meta-csv", _csv),
    ("meta-status", _status),
    ("meta-credential", _credential),
    ("meta-email", _email),
    ("meta-chess", _chess),
)

_TAG_HANDLERS: dict[str, Callable[[Element, _Writer, Conversion, _NoteState], None]] = {
    "p": _paragraph,
    "div": _division,
    "br": _break,
    "hr": _rule,
    "code": _code,
    "pre": _preformatted,
    "a": _anchor,
    "img": _image,
    "ul": _list,
    "ol": _list,
    "blockquote": _quote,
    "table": _table,
    **{tag: _heading for tag in _HEADING_TAGS},
}
