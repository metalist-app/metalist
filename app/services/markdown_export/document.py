"""The export's document: the notes in the user's order, children under their parents, laid
out as the user chose (docs/design/markdown-export.md, "The document").

Nothing here reads the vault: a NoteSource hands over each note as MetaList draws it, with its
tags and dates, so the layouts are tested on plain data.
"""

from __future__ import annotations

import json
import re
import unicodedata
from collections.abc import Callable
from dataclasses import dataclass
from datetime import datetime
from typing import Protocol

from app.services.markdown_export.note_markdown import (
    HARD_BREAK, KIND_HEADING, KIND_LIST, KIND_OTHER, KIND_TEXT, LIST_INDENT, PARAGRAPH_GAP, TASK_DONE, TASK_NONE,
    AttachedFile, Block, Conversion, Losses, NoteMarkdown, link_destination, list_item, note_to_markdown,
    without_blank_line_indents, wrap_inline,
)
from app.services.markdown_inline_tags import inline_tag_names
from app.services.search_index import own_tag_tokens
from app.services.tag_ontology import FOLDER_TAG_END

# --- The choices -----------------------------------------------------------------------------
LAYOUT_OUTLINE = "outline"
LAYOUT_DOCUMENT = "document"
LAYOUT_PARAGRAPHS = "paragraphs"
LAYOUTS = (LAYOUT_OUTLINE, LAYOUT_DOCUMENT, LAYOUT_PARAGRAPHS)
METADATA_NONE = "none"
METADATA_DATES = "dates"
METADATA_DATES_AND_TAGS = "dates_and_tags"
METADATA_CHOICES = (METADATA_NONE, METADATA_DATES, METADATA_DATES_AND_TAGS)

LIST_BULLETED = "bulleted"
LIST_NUMBERED = "numbered"
LOSS_TAG_NOT_STANDARD = "tag_not_standard"

_NOTE_BULLET = "-"
_MAX_HEADING_DEPTH = 6
# A heading in a layout that does not show nesting (Plain paragraphs).
_FLAT_HEADING_LEVEL = 2
_DISCLOSURE_LINE = "*This file also carries tags and dates for MetaList, in comments a Markdown app does not show.*"
_FILE_EXTENSION = ".md"
_UNTITLED = "Untitled"
# One file per root note: a name from the note's first line, safe on every system.
_UNSAFE_FILE_NAME_RE = re.compile(r'[\\/:*?"<>|#^\[\]\x00-\x1f]')
_MAX_FILE_NAME_CHARACTERS = 120
_FIRST_COPY_NUMBER = 2
# A link to a note, until every note's place in the export is known.
_NOTE_ADDRESS = "metalist-note:"
_NOTE_ADDRESS_RE = re.compile(r"\]\(metalist-note:([0-9A-Za-z-]+)\)")
# What common Markdown apps read as a tag after `#`: letters, digits, `_`, `-`, `/`, and not
# digits alone (Obsidian's rule, the strictest of them).
_STANDARD_TAG_RE = re.compile(r"^(?!\d+$)[\w/-]+$")
_COMMENT_END = "-->"
_COMMENT_END_WRITTEN = "--&gt;"
_FOOTNOTE_INDENT = " " * LIST_INDENT
# The backslash that ends a line broken inside a paragraph.
_LINE_BREAK_MARK = HARD_BREAK.rstrip("\n")


@dataclass(frozen=True, slots=True)
class ExportOptions:
    layout: str
    shows_tags: bool
    hidden_metadata: str
    copies_embeds: bool
    one_file_per_root: bool

    def __post_init__(self) -> None:
        if self.layout not in LAYOUTS:
            raise ValueError(f"layout must be one of {LAYOUTS}, got {self.layout!r}")
        if self.hidden_metadata not in METADATA_CHOICES:
            raise ValueError(f"hidden_metadata must be one of {METADATA_CHOICES}, got {self.hidden_metadata!r}")
        for name in ("shows_tags", "copies_embeds", "one_file_per_root"):
            if not isinstance(getattr(self, name), bool):
                raise TypeError(f"{name} must be a bool")


class NoteSource(Protocol):
    """The notes being exported, as the vault has them."""

    def children(self, note_id: str) -> list[str]:
        """A note's children that are in the export, in order."""

    def rendered(self, note_id: str) -> str:
        """The note as MetaList draws it."""

    def tags(self, note_id: str) -> str:
        """The note's own tags, as its tag bar holds them."""

    def list_style(self, note_id: str) -> str | None:
        """LIST_BULLETED or LIST_NUMBERED when the note's children are that list."""

    def created_at(self, note_id: str) -> datetime | None: ...

    def updated_at(self, note_id: str) -> datetime | None: ...

    def title(self, note_id: str) -> str:
        """The note's first line as plain text ('' for none, or for a password)."""


@dataclass(frozen=True, slots=True)
class ExportHeader:
    """What the document says about itself, at its top."""

    title: str
    source: str
    exported_at: datetime
    vault: str


@dataclass(frozen=True, slots=True)
class ExportedFile:
    name: str
    text: str


@dataclass(frozen=True, slots=True)
class ExportedDocument:
    files: tuple[ExportedFile, ...]
    note_count: int
    losses: dict[str, int]
    # The tags written with `#` that common apps do not read as tags, each once.
    tags_not_standard: tuple[str, ...]
    # Every tag the export writes, visibly or in its hidden metadata, as MetaList names it.
    tags_written: frozenset[str]


@dataclass(slots=True)
class _Entry:
    note_id: str
    depth: int
    root_id: str
    number: int
    children: list[str]
    markdown: NoteMarkdown


def build_document(
    *, root_ids: list[str], source: NoteSource, options: ExportOptions, header: ExportHeader, file_name: str,
    image_path: Callable[[str, str], str | None], attached_file: Callable[[str], AttachedFile | None],
) -> ExportedDocument:
    """The export of the roots and everything under them. `file_name` names the one document;
    with one file per root note each file is named from its note's first line."""
    builder = _Builder(source=source, options=options, image_path=image_path, attached_file=attached_file)
    builder.read(root_ids)
    if options.one_file_per_root:
        files = builder.files_per_root(root_ids, header)
    else:
        files = (ExportedFile(name=file_name, text=builder.document(root_ids, header, file_of={})),)
    return ExportedDocument(
        files=files, note_count=len(builder.entries), losses=dict(builder.losses.counts),
        tags_not_standard=tuple(builder.tags_not_standard), tags_written=frozenset(builder.tags_written),
    )


class _Builder:
    def __init__(self, *, source: NoteSource, options: ExportOptions,
                 image_path: Callable[[str, str], str | None],
                 attached_file: Callable[[str], AttachedFile | None]) -> None:
        self.source = source
        self.options = options
        self.losses = Losses()
        self.entries: dict[str, _Entry] = {}
        self.tags_not_standard: list[str] = []
        self.tags_written: set[str] = set()
        self._image_path = image_path
        self._attached_file = attached_file
        self._linked: set[str] = set()

    # --- Reading the notes ---------------------------------------------------------------

    def read(self, root_ids: list[str]) -> None:
        """Every note of the export, converted. A note's number is its place in the export."""
        pending = [(root_id, 1, root_id) for root_id in reversed(root_ids)]
        order: list[tuple[str, int, str, list[str]]] = []
        seen: set[str] = set()
        while pending:
            note_id, depth, root_id = pending.pop()
            if note_id in seen:
                raise RuntimeError(f"A note is in the export twice: {note_id}")
            seen.add(note_id)
            children = self.source.children(note_id)
            order.append((note_id, depth, root_id, children))
            pending.extend((child, depth + 1, root_id) for child in reversed(children))
        for number, (note_id, depth, root_id, children) in enumerate(order, start=1):
            self.entries[note_id] = _Entry(
                note_id=note_id, depth=depth, root_id=root_id, number=number, children=children,
                markdown=NoteMarkdown(blocks=(), task=TASK_NONE, is_heading=False, footnotes=()),
            )
        for entry in self.entries.values():
            entry.markdown = note_to_markdown(self.source.rendered(entry.note_id), self._conversion(entry))

    def _conversion(self, entry: _Entry) -> Conversion:
        def link_to_note(note_id: str) -> str | None:
            if note_id not in self.entries:
                return None
            self._linked.add(note_id)
            return _NOTE_ADDRESS + note_id

        return Conversion(
            link_to_note=link_to_note, copies_embeds=self.options.copies_embeds,
            image_path=self._image_path, attached_file=self._attached_file,
            footnote_label=lambda number: f"{entry.number}-{number}", losses=self.losses,
        )

    # --- Files ---------------------------------------------------------------------------

    def files_per_root(self, root_ids: list[str], header: ExportHeader) -> tuple[ExportedFile, ...]:
        names = unique_file_names([self.source.title(root_id) for root_id in root_ids],
                                  untitled=[self._untitled(root_id) for root_id in root_ids])
        file_of = dict(zip(root_ids, names))
        return tuple(ExportedFile(name=file_of[root_id], text=self.document([root_id], header, file_of=file_of))
                     for root_id in root_ids)

    def _untitled(self, root_id: str) -> str:
        created = self.source.created_at(root_id)
        if created is None:
            return _UNTITLED
        return f"{_UNTITLED} {created.date().isoformat()}"

    def document(self, root_ids: list[str], header: ExportHeader, *, file_of: dict[str, str]) -> str:
        """One file: what it says about itself, the notes, then their footnotes."""
        parts = [_front_matter(header)]
        layouts = {LAYOUT_OUTLINE: self._outline, LAYOUT_DOCUMENT: self._document, LAYOUT_PARAGRAPHS: self._paragraphs}
        notes = layouts[self.options.layout](root_ids)
        if notes != "":
            parts.append(notes)
        footnotes = self._footnotes(root_ids)
        if footnotes != "":
            parts.append(footnotes)
        if self.options.hidden_metadata != METADATA_NONE:
            parts.append(_DISCLOSURE_LINE)
        this_file = ""
        if root_ids and root_ids[0] in file_of:
            this_file = file_of[root_ids[0]]
        return self._with_addresses(PARAGRAPH_GAP.join(parts), file_of=file_of, this_file=this_file) + "\n"

    def _with_addresses(self, text: str, *, file_of: dict[str, str], this_file: str) -> str:
        def address(match: re.Match[str]) -> str:
            entry = self.entries[match.group(1)]
            anchor = f"#note-{entry.number}"
            if entry.root_id in file_of and file_of[entry.root_id] != this_file:
                return f"]({link_destination(file_of[entry.root_id])}{anchor})"
            return f"]({anchor})"

        return _NOTE_ADDRESS_RE.sub(address, text)

    def _subtree(self, note_id: str) -> list[_Entry]:
        found = []
        pending = [note_id]
        while pending:
            entry = self.entries[pending.pop()]
            found.append(entry)
            pending.extend(reversed(entry.children))
        return found

    def _footnotes(self, root_ids: list[str]) -> str:
        """Footnotes go at the end of the document: inside a list item few apps read them."""
        lines = []
        for root_id in root_ids:
            for entry in self._subtree(root_id):
                for label, blocks in entry.markdown.footnotes:
                    body = PARAGRAPH_GAP.join(blocks).replace("\n", "\n" + _FOOTNOTE_INDENT)
                    lines.append(without_blank_line_indents(f"[^{label}]: {body}"))
        return "\n".join(lines)

    # --- A note's own blocks, with what goes on its first line -------------------------------

    def _blocks(self, entry: _Entry, *, bolds_heading: bool, shows_task: bool) -> list[Block]:
        """The note's blocks. Its anchor (when another note links to it), its task box, its
        tags and its hidden dates and tags share its first line; a note that starts with a
        table, code or a list gets a first line for them."""
        blocks = list(entry.markdown.blocks)
        before = ""
        if entry.note_id in self._linked:
            before = f'<a id="note-{entry.number}"></a>'
        if shows_task and entry.markdown.task != TASK_NONE:
            box = "[ ] "
            if entry.markdown.task == TASK_DONE:
                box = "[x] "
            before += box
        after = " ".join(part for part in (self._visible_tags(entry), self._hidden_metadata(entry)) if part != "")
        first_line = ""
        rest = ""
        kind = KIND_TEXT
        if blocks and blocks[0].kind in {KIND_TEXT, KIND_HEADING}:
            first = blocks.pop(0)
            kind = first.kind
            first_line, _newline, rest = first.text.partition("\n")
        is_bold = bolds_heading and entry.markdown.is_heading and kind == KIND_TEXT
        marks = ""
        if kind == KIND_HEADING:
            # A heading's marks start its line: what goes before its text goes after them.
            marks, _space, first_line = first_line.partition(" ")
            marks += " "
        decorated = marks + _first_line(before=before, line=first_line, after=after, has_rest=rest != "", is_bold=is_bold)
        if rest != "":
            decorated = f"{decorated}\n{rest}"
        if decorated == "":
            return blocks
        return [Block(text=decorated, kind=kind), *blocks]

    def _visible_tags(self, entry: _Entry) -> str:
        if not self.options.shows_tags:
            return ""
        # A tag the note's own text says (`#meeting`, as an imported note keeps it) is there
        # already: writing it again would say it twice (obsidian-mapping.md G1).
        said_in_text = {name.casefold() for name in inline_tag_names("\n".join(block.text for block in entry.markdown.blocks))}
        written = []
        for name, _as_written in own_tag_tokens(self.source.tags(entry.note_id)):
            tag = name.removesuffix(FOLDER_TAG_END)
            if tag == "":
                continue
            if tag.casefold() in said_in_text:
                self.tags_written.add(name)
                continue
            if _STANDARD_TAG_RE.match(tag) is None and tag not in self.tags_not_standard:
                self.tags_not_standard.append(tag)
                self.losses.add(LOSS_TAG_NOT_STANDARD)
            written.append(f"#{tag}")
            self.tags_written.add(name)
        return " ".join(dict.fromkeys(written))

    def _hidden_metadata(self, entry: _Entry) -> str:
        choice = self.options.hidden_metadata
        if choice == METADATA_NONE:
            return ""
        fields = []
        for label, moment in (("created", self.source.created_at(entry.note_id)),
                              ("updated", self.source.updated_at(entry.note_id))):
            if moment is not None:
                fields.append(f"{label}: {moment.isoformat(timespec='seconds')}")
        if choice == METADATA_DATES_AND_TAGS:
            tokens = own_tag_tokens(self.source.tags(entry.note_id))
            tags = " ".join(as_written for _name, as_written in tokens)
            self.tags_written.update(name for name, _as_written in tokens)
            if tags != "":
                fields.append(f"tags: {tags.replace(_COMMENT_END, _COMMENT_END_WRITTEN)}")
        if not fields:
            return ""
        return f"<!-- {'; '.join(fields)} -->"

    # --- Outline: every note a list item -----------------------------------------------------

    def _outline(self, root_ids: list[str]) -> str:
        return self._items(root_ids, numbered=False)

    def _items(self, note_ids: list[str], *, numbered: bool) -> str:
        """The notes and everything under them as one list."""
        items: dict[str, str] = {}
        pending = [(note_id, False) for note_id in reversed(note_ids)]
        markers = {note_id: _marker(index, numbered) for index, note_id in enumerate(note_ids)}
        while pending:
            note_id, is_finishing = pending.pop()
            entry = self.entries[note_id]
            if not is_finishing:
                pending.append((note_id, True))
                pending.extend((child, False) for child in reversed(entry.children))
                numbers_children = self.source.list_style(note_id) == LIST_NUMBERED
                for index, child in enumerate(entry.children):
                    markers[child] = _marker(index, numbers_children)
                continue
            blocks = [(block.text, block.is_list) for block in self._blocks(entry, bolds_heading=True, shows_task=True)]
            if entry.children:
                blocks.append(("\n".join(items.pop(child) for child in entry.children), True))
            items[note_id] = list_item(markers[note_id], blocks)
        return "\n".join(items[note_id] for note_id in note_ids)

    # --- Document: a note with children a heading for its depth ------------------------------

    def _document(self, root_ids: list[str]) -> str:
        parts: list[str] = []
        pending = list(reversed(root_ids))
        while pending:
            entry = self.entries[pending.pop()]
            is_section = any((bool(entry.children), entry.markdown.is_heading))
            if entry.depth > _MAX_HEADING_DEPTH and entry.children:
                # Deeper than headings go: this note and everything under it as a list.
                parts.append(self._items([entry.note_id], numbered=False))
                continue
            if not is_section:
                parts.extend(self._standing_alone(entry))
                continue
            parts.extend(_as_section(self._blocks(entry, bolds_heading=False, shows_task=False),
                                     level=min(entry.depth, _MAX_HEADING_DEPTH), task=entry.markdown.task))
            style = self.source.list_style(entry.note_id)
            if style is not None and entry.children:
                parts.append(self._items(entry.children, numbered=style == LIST_NUMBERED))
                continue
            pending.extend(reversed(entry.children))
        return PARAGRAPH_GAP.join(parts)

    def _standing_alone(self, entry: _Entry) -> list[str]:
        """A note written as its own paragraphs; a task as a one-item list, so its box shows."""
        if entry.markdown.task != TASK_NONE:
            blocks = [(block.text, block.is_list) for block in self._blocks(entry, bolds_heading=False, shows_task=True)]
            return [list_item(_NOTE_BULLET, blocks)]
        return [block.text for block in self._blocks(entry, bolds_heading=False, shows_task=False)]

    # --- Plain paragraphs: one after another, nesting not shown ------------------------------

    def _paragraphs(self, root_ids: list[str]) -> str:
        parts: list[str] = []
        pending = list(reversed(root_ids))
        while pending:
            entry = self.entries[pending.pop()]
            if entry.markdown.is_heading:
                parts.extend(_as_section(self._blocks(entry, bolds_heading=False, shows_task=False),
                                         level=_FLAT_HEADING_LEVEL, task=entry.markdown.task))
            else:
                parts.extend(self._standing_alone(entry))
            style = self.source.list_style(entry.note_id)
            if style is not None and entry.children:
                parts.append(self._items(entry.children, numbered=style == LIST_NUMBERED))
                continue
            pending.extend(reversed(entry.children))
        return PARAGRAPH_GAP.join(parts)


def _marker(index: int, numbered: bool) -> str:
    if numbered:
        return f"{index + 1}."
    return _NOTE_BULLET


def _first_line(*, before: str, line: str, after: str, has_rest: bool, is_bold: bool) -> str:
    """A first line with what goes before its text and after it. The backslash that breaks the
    line stays at its end."""
    text = line
    line_break = ""
    if has_rest and text.endswith("\\"):
        text = text[:-1]
        line_break = "\\"
    if is_bold:
        text = wrap_inline(text, "**", "**")
    joined = " ".join(part for part in (f"{before}{text}".strip(), after) if part != "")
    if joined == "":
        return ""
    return joined + line_break


def _as_section(blocks: list[Block], *, level: int, task: str) -> list[str]:
    """A note that heads a section: its first line the heading, the rest under it."""
    if not blocks:
        return []
    first = blocks[0]
    if first.kind != KIND_TEXT:
        # It starts with a heading of its own, or with a table, code or a list.
        return [block.text for block in blocks]
    first_line, _newline, rest = first.text.partition("\n")
    box = ""
    if task != TASK_NONE:
        box = "[ ] "
        if task == TASK_DONE:
            box = "[x] "
    written = [f"{'#' * level} {box}{first_line.removesuffix(_LINE_BREAK_MARK)}"]
    if rest != "":
        written.append(rest)
    written.extend(block.text for block in blocks[1:])
    return written


def _front_matter(header: ExportHeader) -> str:
    """What the export is, as YAML a Markdown app reads or skips. Nothing per note."""
    fields = [
        ("title", header.title), ("source", header.source),
        ("exported", header.exported_at.isoformat(timespec="seconds")), ("vault", header.vault),
    ]
    lines = ["---"]
    # A JSON string is a YAML string, whatever it holds.
    lines.extend(f"{name}: {json.dumps(value, ensure_ascii=False)}" for name, value in fields if value != "")
    lines.append("---")
    return "\n".join(lines)


def safe_file_name(title: str) -> str:
    """A note's first line as a file name: no character a file system refuses, a safe length,
    one Unicode form. '' when nothing is left."""
    name = unicodedata.normalize("NFC", _UNSAFE_FILE_NAME_RE.sub("", title))
    return " ".join(name.split())[:_MAX_FILE_NAME_CHARACTERS].strip(" .")


def unique_file_names(titles: list[str], *, untitled: list[str]) -> list[str]:
    """A file name for each title, in order; names that would collide, also when they differ
    only in letter case (a file system may not tell them apart), get (2), (3) and so on."""
    if len(titles) != len(untitled):
        raise ValueError("Each title has a name for when it is blank")
    taken: set[str] = set()
    names = []
    for title, fallback in zip(titles, untitled):
        base = safe_file_name(title)
        if base == "":
            base = fallback
        name = base
        copy = _FIRST_COPY_NUMBER
        while name.casefold() in taken:
            name = f"{base} ({copy})"
            copy += 1
        taken.add(name.casefold())
        names.append(name + _FILE_EXTENSION)
    return names


__all__ = [
    "ExportHeader", "ExportOptions", "ExportedDocument", "ExportedFile", "HARD_BREAK", "KIND_OTHER", "KIND_LIST",
    "LAYOUTS", "LAYOUT_DOCUMENT", "LAYOUT_OUTLINE", "LAYOUT_PARAGRAPHS", "LIST_BULLETED", "LIST_NUMBERED",
    "LOSS_TAG_NOT_STANDARD", "METADATA_CHOICES", "METADATA_DATES", "METADATA_DATES_AND_TAGS", "METADATA_NONE",
    "NoteSource", "build_document", "safe_file_name", "unique_file_names",
]
