"""The notes a Logseq graph's pages become (docs/ready-to-build/import-export-launch.md §3):
each page and journal day a root note titled with its name (a day as the graph titles it, dated
that day), each block a note under it in order, nested as indented. `tags::` are tags, other
properties tag values; `collapsed:: true` writes the note folded; `#tag` and `#[[a tag]]` tag
their block and stay in its text. `[[Page]]`, `((block))` and `{{embed …}}` become MetaList's
references once every note has its id (links.py's tokens). An open task is @todo and a done one
@done (§9 item 3, the maintainer 2026-11-29); a canceled one, scheduled and deadline dates and
queries stay as text, counted for the summary."""

from __future__ import annotations

import re
import unicodedata
import uuid
from dataclasses import dataclass, replace
from datetime import date, datetime
from pathlib import PurePosixPath
from typing import Dict, List, Tuple
from urllib.parse import unquote

from app.services.file_view import plain_text_to_note_html
from app.services.logseq_import.journals import JournalFormats, journal_day, journal_title
from app.services.logseq_import.outline import OutlineBlock, parse_page
from app.services.obsidian_import import blocks as block_kinds
from app.services.obsidian_import.blocks import parse_blocks
from app.services.obsidian_import.content import Content, code_note, markdown_note, math_note, rich_inline
from app.services.obsidian_import.links import LinkReference, token_for, tokenize_text
from app.services.obsidian_import.notes import (
    FileFindings,
    PlannedNote,
    escaped_title,
    folder_tag_of_names,
    tag_of_name,
    with_standard_line_breaks,
)
from app.services.obsidian_import.tree import (
    CONTENT_MARKDOWN,
    HEADING_TAG,
    MARKDOWN_TAG,
    NUMBERED_TAG,
    TASK_TAGS,
    NoteNode,
    block_anchor,
)
from app.services.obsidian_import.vault import VaultContents, VaultFile
from app.services.quoted_values import is_closed_quoted_value, unquote_value
from app.services.tag_ontology import is_valid_tag_token
from app.services.viewer_time import start_of_viewer_day

# The graph's folders whose Markdown files are pages; its own settings and backups
# (`logseq/`, with `bak/` and `.recycle/`) are never notes or attachments.
PAGES_FOLDER = "pages"
JOURNALS_FOLDER = "journals"
SETTINGS_FOLDER = "logseq"
CONFIG_PATH = PurePosixPath(SETTINGS_FOLDER, "config.edn")
_PAGE_FOLDERS = frozenset({PAGES_FOLDER, JOURNALS_FOLDER})
# A namespaced page's file name: `a___b.md` (or `a%2Fb.md`) is the page `a/b`.
_NAMESPACE_IN_FILE_NAME = "___"
_NAMESPACE = "/"

_TITLE_KEY = "title"
_ALIAS_KEY = "alias"
_TAGS_KEY = "tags"
_ID_KEY = "id"
_COLLAPSED_KEY = "collapsed"
_HEADING_KEY = "heading"
_ORDER_LIST_KEY = "logseq.order-list-type"
_NUMBERED_ORDER = "number"
_TRUE = "true"
# Logseq's own bookkeeping: no tag value means anything to the user (flashcards, PDF highlights,
# templates, the page's publishing and icon).
_INTERNAL_KEYS = frozenset({
    "filters", "public", "icon", "template", "template-including-parent", "exclude-from-graph-view",
    "card-last-interval", "card-repeats", "card-ease-factor", "card-next-schedule", "card-last-reviewed",
    "card-last-score", "ls-type", "hl-type", "hl-page", "hl-stamp", "hl-color", "hl-value",
})
_HANDLED_KEYS = frozenset({_TITLE_KEY, _ALIAS_KEY, _TAGS_KEY, _ID_KEY, _COLLAPSED_KEY, _HEADING_KEY, _ORDER_LIST_KEY})

_LIST_SEPARATOR_RE = re.compile(r"\s*,\s*")
_PAGE_REFERENCE_RE = re.compile(r"^\[\[(?P<name>.*)\]\]$")
_TAG_MARK = "#"
_ATX_HEADING_RE = re.compile(r"^#{1,6}\s+(?P<text>.+?)\s*$")
_FENCE_RE = re.compile(r"^\s*(?:`{3,}|~{3,})")
_CODE_SPAN_RE = re.compile(r"(`+)(.+?)\1")
_EMBED_PAGE_RE = re.compile(r"\{\{embed\s+\[\[(?P<name>[^\]]+)\]\]\s*\}\}")
_EMBED_BLOCK_RE = re.compile(r"\{\{embed\s+\(\((?P<id>[0-9a-fA-F-]{36})\)\)\s*\}\}")
_BLOCK_REFERENCE_RE = re.compile(r"\(\((?P<id>[0-9a-fA-F-]{36})\)\)")
_TAG_PAGE_RE = re.compile(r"(?:(?<=\s)|^)#\[\[(?P<name>[^\]]+)\]\]")
# `#tag` at the start or after a space; not `#+BEGIN_…`, a heading's `# `, or `[#A]` (a priority).
_TAG_RE = re.compile(r"(?:(?<=\s)|^)#(?P<name>[^\s#+\[\]()\{\},.;:!?\"'][^\s#\[\]()\{\},;!?\"']*)")
# Logseq's image size after an image: `![x](../assets/a.png){:height 300, :width 400}`.
_IMAGE_SIZE_RE = re.compile(r"(?<=\))\{:[^}]*\}")
# A task's marker opens its block: an open one is MetaList's @todo, a finished one @done (the
# maintainer, 2026-11-29), the word leaving the text. A canceled task has no MetaList match and
# keeps its marker as text, counted for the summary.
_TASK_MARKER_RE = re.compile(r"^(?P<marker>TODO|DOING|DONE|LATER|NOW|WAITING|WAIT|CANCELED|CANCELLED|IN-PROGRESS)(?:[ \t]+|$)")
_OPEN_TASK_MARKERS = frozenset({"TODO", "DOING", "LATER", "NOW", "WAITING", "WAIT", "IN-PROGRESS"})
_DONE_TASK_MARKER = "DONE"
_QUERY_RE = re.compile(r"\{\{query\b|^#\+BEGIN_QUERY\b", re.MULTILINE | re.IGNORECASE)
# A tag value needs quotes when it holds what a bare value can't (docs/design/tag-properties.md, Quoted values).
_BARE_VALUE_RE = re.compile(r"^[^\s:,\"\\><=\[\]{}()*|;~`]+$")
_VALUE_FORMAT = "{name}={value}"
_QUOTED_VALUE_FORMAT = '{name}="{value}"'


@dataclass(frozen=True)
class GraphPages:
    """The graph's page files (pages/ and journals/), the files notes may show, and the
    journals' formats."""

    contents: VaultContents
    formats: JournalFormats


def graph_pages(vault: VaultContents, formats: JournalFormats) -> GraphPages:
    """vault read as a Logseq graph: only pages/ and journals/ hold pages; nothing in logseq/
    comes in."""
    return GraphPages(
        contents=replace(
            vault,
            markdown_files=[vault_file for vault_file in vault.markdown_files if _is_page_path(vault_file.path)],
            other_files=[path for path in vault.other_files if not _is_settings_path(path)],
        ),
        formats=formats,
    )


def _is_page_path(path: PurePosixPath) -> bool:
    return len(path.parts) > 1 and path.parts[0].casefold() in _PAGE_FOLDERS


def _is_settings_path(path: PurePosixPath) -> bool:
    return len(path.parts) > 1 and path.parts[0].casefold() == SETTINGS_FOLDER


def is_graph_page(path: PurePosixPath) -> bool:
    """Whether a Markdown file at path (from the graph's top) is one of its pages."""
    return _is_page_path(path)


class _Page:
    """What one page's blocks gather while they become notes: its references and what the
    summary counts."""

    def __init__(self) -> None:
        self.links: List[LinkReference] = []
        self.dropped_tags: List[str] = []
        self.unread_keys: List[str] = []
        self.task_marker_count = 0
        self.query_count = 0


def plan_page(
    vault_file: VaultFile, *, formats: JournalFormats, source_tag: str, content_format: str, folder_prefix: str,
) -> PlannedNote:
    """The notes a page file becomes: its root note (its title, its page tags and values, its
    folder and source tags) holding its blocks."""
    outline = parse_page(vault_file.text)
    page = _Page()
    properties = outline.properties
    day = None
    if vault_file.path.parts[0].casefold() == JOURNALS_FOLDER:
        day = journal_day(vault_file.path.stem, formats)
    title = _page_title(vault_file.path, properties, day, formats)
    folder_tag = folder_prefix
    if vault_file.path.parts[0].casefold() == JOURNALS_FOLDER:
        folder_tag = folder_tag_of_names((JOURNALS_FOLDER,), folder_prefix)
    tags = [tag for tag in (folder_tag, *_property_tags(properties, page)) if tag != ""]
    root = _title_note(title, content_format)
    children = tuple(_block_note(block, page, content_format=content_format) for block in outline.blocks if _is_kept(block))
    root = replace(root, tags=_unique((*root.tags, *tags, *_list_tag(outline.blocks), source_tag)), children=children)
    created_at, updated_at = vault_file.created_at, vault_file.modified_at
    if day is not None:
        created_at = start_of_viewer_day(day)
    return PlannedNote(
        root=root,
        folder_tag=folder_tag,
        links=page.links,
        aliases=[title, *_property_list(properties, _ALIAS_KEY)],
        created_at=created_at,
        updated_at=_later(updated_at, created_at),
        source_path=str(vault_file.path),
        findings=FileFindings(
            renamed_tags=[], dropped_tags=page.dropped_tags, frontmatter_problem="",
            unread_keys=sorted(set(page.unread_keys)), has_comments=False, block_id_count=0, callout_count=0,
            task_marker_count=page.task_marker_count, query_count=page.query_count,
        ),
    )


def _later(updated_at: datetime, created_at: datetime) -> datetime:
    """A journal day edited only on that day is never updated before it was made."""
    if updated_at < created_at:
        return created_at
    return updated_at


def _page_title(path: PurePosixPath, properties: Tuple[Tuple[str, str], ...], day: date | None, formats: JournalFormats) -> str:
    """The page's name: its `title::`, a journal day as the graph titles it, or the file's name
    (`a___b` and `a%2Fb` are the page `a/b`)."""
    titles = [value.strip() for key, value in properties if key == _TITLE_KEY and value.strip() != ""]
    if titles:
        return unicodedata.normalize("NFC", titles[0])
    if day is not None:
        return journal_title(day, formats)
    name = unquote(path.stem.replace(_NAMESPACE_IN_FILE_NAME, _NAMESPACE))
    return unicodedata.normalize("NFC", name)


def _title_note(title: str, content_format: str) -> NoteNode:
    """The page's own note: its name, drawn as a heading over its blocks."""
    text = escaped_title(title)
    if content_format == CONTENT_MARKDOWN:
        return NoteNode(
            note_id=str(uuid.uuid4()), content_html=markdown_note(text, []).html, tags=(MARKDOWN_TAG, HEADING_TAG),
            anchors=(), children=(), is_collapsed=False,
        )
    return NoteNode(
        note_id=str(uuid.uuid4()), content_html=rich_inline(text, []).html, tags=(HEADING_TAG,),
        anchors=(), children=(), is_collapsed=False,
    )


def _is_kept(block: OutlineBlock) -> bool:
    """An empty bullet with nothing under it and no properties is left out."""
    is_empty = block.text.strip() == "" and len(block.children) == 0 and len(block.properties) == 0
    return not is_empty


def _block_note(block: OutlineBlock, page: _Page, *, content_format: str) -> NoteNode:
    text = _IMAGE_SIZE_RE.sub("", block.text)
    task_tags: List[str] = []
    marker = _TASK_MARKER_RE.match(text)
    if marker is not None and marker.group("marker") in _OPEN_TASK_MARKERS:
        task_tags.append(TASK_TAGS[block_kinds.TASK_TODO])
        text = text[marker.end():]
    elif marker is not None and marker.group("marker") == _DONE_TASK_MARKER:
        task_tags.append(TASK_TAGS[block_kinds.TASK_DONE])
        text = text[marker.end():]
    elif marker is not None:
        page.task_marker_count += 1
    page.query_count += len(_QUERY_RE.findall(text))
    inline_tags: List[str] = []
    lines = _tokenized(text.split("\n"), page, inline_tags)
    tags = [*task_tags, *_property_tags(block.properties, page), *inline_tags]
    is_heading = any(key == _HEADING_KEY and value.strip() != "" and value.strip().casefold() != "false"
                     for key, value in block.properties)
    heading = _ATX_HEADING_RE.match(lines[0])
    if heading is not None and len(lines) == 1:
        lines = [heading.group("text")]
        is_heading = True
    if is_heading:
        tags.insert(0, HEADING_TAG)
    content = _block_content(lines, content_format)
    children = tuple(_block_note(child, page, content_format=content_format) for child in block.children if _is_kept(child))
    anchors = tuple(block_anchor(value.strip()) for key, value in block.properties if key == _ID_KEY and value.strip() != "")
    is_collapsed = len(children) > 0 and any(
        key == _COLLAPSED_KEY and value.strip().casefold() == _TRUE for key, value in block.properties
    )
    return NoteNode(
        note_id=str(uuid.uuid4()), content_html=content.html,
        tags=_unique((*content.tags, *tags, *_list_tag(block.children))),
        anchors=anchors, children=children, is_collapsed=is_collapsed,
    )


def _block_content(lines: List[str], content_format: str) -> Content:
    """A block's text as its note's content. A block that is a fenced code block (or $$ math)
    alone is a note of that kind, as a vault's is (code highlighted, Mermaid drawn), in either
    format; otherwise rich text, or Markdown tagged @markdown. Logseq shows each Return in a
    block as a line break."""
    whole = parse_blocks(lines)
    if len(whole) == 1 and whole[0].kind == block_kinds.CODE:
        return code_note(whole[0].text, whole[0].language)
    if len(whole) == 1 and whole[0].kind == block_kinds.MATH:
        return math_note(whole[0].text)
    markdown = "\n".join(with_standard_line_breaks(lines))
    if markdown.strip() == "":
        return Content(plain_text_to_note_html(""), frozenset())
    if content_format == CONTENT_MARKDOWN:
        return Content(markdown_note(markdown, []).html, frozenset({MARKDOWN_TAG}))
    return rich_inline(markdown, [])


def _list_tag(blocks: Tuple[OutlineBlock, ...]) -> Tuple[str, ...]:
    """@numbered on a note whose blocks Logseq numbers (`logseq.order-list-type:: number`), all of them."""
    kept = [block for block in blocks if _is_kept(block)]
    if kept and all((_ORDER_LIST_KEY, _NUMBERED_ORDER) in block.properties for block in kept):
        return (NUMBERED_TAG,)
    return ()


def _tokenized(lines: List[str], page: _Page, inline_tags: List[str]) -> List[str]:
    """lines with each reference and embed outside code a token (page.links), and the tags
    written in them gathered in inline_tags."""
    tokenized: List[str] = []
    fence = False
    for line in lines:
        if _FENCE_RE.match(line) is not None:
            fence = not fence
            tokenized.append(line)
            continue
        if fence:
            tokenized.append(line)
            continue
        parts: List[str] = []
        cursor = 0
        for code in _CODE_SPAN_RE.finditer(line):
            parts.append(_tokenized_text(line[cursor:code.start()], page, inline_tags))
            parts.append(code.group(0))
            cursor = code.end()
        parts.append(_tokenized_text(line[cursor:], page, inline_tags))
        tokenized.append("".join(parts))
    return tokenized


def _tokenized_text(text: str, page: _Page, inline_tags: List[str]) -> str:
    text = _EMBED_PAGE_RE.sub(lambda found: _token(page, target=found.group("name").strip(), block_id="",
                                                   is_embed=True, written=found.group(0)), text)
    text = _EMBED_BLOCK_RE.sub(lambda found: _token(page, target="", block_id=found.group("id").casefold(),
                                                    is_embed=True, written=found.group(0)), text)
    text = _BLOCK_REFERENCE_RE.sub(lambda found: _token(page, target="", block_id=found.group("id").casefold(),
                                                        is_embed=False, written=found.group(0)), text)
    text = _TAG_PAGE_RE.sub(lambda found: _tag_written(found.group("name"), page, inline_tags), text)
    for found in _TAG_RE.finditer(text):
        _add_tag(found.group("name"), page, inline_tags)
    return tokenize_text(text, page.links)


def _token(page: _Page, *, target: str, block_id: str, is_embed: bool, written: str) -> str:
    return token_for(page.links, LinkReference(
        target=target, heading="", block_id=block_id, text="", is_embed=is_embed, is_markdown_link=False, written=written,
    ))


def _tag_written(name: str, page: _Page, inline_tags: List[str]) -> str:
    """`#[[a tag]]`: the tag `a-tag` on the block, written `#a-tag` in its text."""
    tag = _add_tag(name, page, inline_tags)
    if tag == "":
        return f"{_TAG_MARK}{name}"
    return f"{_TAG_MARK}{tag}"


def _add_tag(name: str, page: _Page, tags: List[str]) -> str:
    tag = tag_of_name(name)
    if tag == "":
        page.dropped_tags.append(name)
        return ""
    tags.append(tag)
    return tag


def _property_tags(properties: Tuple[Tuple[str, str], ...], page: _Page) -> List[str]:
    """A page's or block's properties as tags: `tags::` each a tag, the others tag values;
    Logseq's own and the ones that shape the note (`id::`, `collapsed::`…) none."""
    tags: List[str] = []
    for name in _property_list(properties, _TAGS_KEY):
        _add_tag(name, page, tags)
    for key, value in properties:
        if key in _HANDLED_KEYS:
            continue
        if key in _INTERNAL_KEYS:
            page.unread_keys.append(key)
            continue
        valued = _value_tag(key, _page_name(value.strip()))
        if valued == "":
            page.unread_keys.append(key)
            continue
        tags.append(valued)
    return tags


def _property_list(properties: Tuple[Tuple[str, str], ...], key: str) -> List[str]:
    """A list property's entries (`tags:: a, [[b c]], #d`), each a name."""
    names: List[str] = []
    for name, value in properties:
        if name != key:
            continue
        names.extend(_page_name(entry) for entry in _LIST_SEPARATOR_RE.split(value.strip()) if entry.strip() != "")
    return [name for name in names if name != ""]


def _page_name(text: str) -> str:
    """`[[a b]]` and `#a` as the name they write, other text as it is."""
    stripped = text.strip()
    reference = _PAGE_REFERENCE_RE.match(stripped)
    if reference is not None:
        return reference.group("name").strip()
    return stripped.removeprefix(_TAG_MARK)


def _value_tag(key: str, value: str) -> str:
    """`key=value` (quoted when the value holds spaces or marks), '' when it can't be a tag value."""
    name = tag_of_name(key)
    if name == "" or value == "" or not is_valid_tag_token(name):
        return ""
    if _BARE_VALUE_RE.match(value) is not None:
        return _VALUE_FORMAT.format(name=name, value=value)
    quoted = '"' + value.replace("\\", "\\\\").replace('"', '\\"') + '"'
    # As the tag bar takes a quoted value (docs/design/tag-properties.md, Quoted values).
    assert is_closed_quoted_value(quoted) and unquote_value(quoted) == value, value
    return _QUOTED_VALUE_FORMAT.format(name=name, value=quoted[1:-1])


def _unique(tags: Tuple[str, ...]) -> Tuple[str, ...]:
    """tags without blanks and repeats (case aside), in order."""
    seen: Dict[str, str] = {}
    for tag in tags:
        if tag != "" and tag.casefold() not in seen:
            seen[tag.casefold()] = tag
    return tuple(seen.values())

