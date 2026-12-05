"""Planning the note each Markdown file of an Obsidian vault becomes (PLAN.md, slice 1;
docs/ready-to-build/obsidian-mapping.md rows B1-B4, C1, F1, H2, H13): its first line the
file's name, its tags (folder, frontmatter, @markdown, the source tag), its times, and its
Markdown, with Obsidian's own line breaks and block IDs made standard. A tag written in the
text (`#meeting`) is a tag of the note the text is in (rows G1-G6). What each file loses or
changes is collected for the import report."""

from __future__ import annotations

import re
import unicodedata
from dataclasses import dataclass, replace
from datetime import date, datetime, time, timezone
from pathlib import PurePosixPath
from typing import Callable, Dict, List, Tuple

import yaml

from app.services.exception_capture import CapturedExceptionContext
from app.services.input_errors import InputRejected
from app.services.markdown_inline_tags import inline_tag_names
from app.services.obsidian_import.links import LinkReference, tokenize_links
from app.services.obsidian_import.tree import (
    BLOCK_MARKER_FORMAT,
    CONTENT_MARKDOWN,
    SPLIT_NONE,
    NoteNode,
    build_file_tree,
    whole_markdown_note,
)
from app.services.obsidian_import.vault import VaultFile
from app.services.tag_characters import clean_tag_text
from app.services.tag_ontology import is_valid_tag_token
from app.services.viewer_time import in_viewer_zone

# Every imported root note carries it: `imported` finds (and `-imported` hides) every import,
# children included; its values tell the source and the import apart (the maintainer, 2026-10-31).
_SOURCE_TAG_START = "imported:source="
SOURCE_TAG_FORMAT = _SOURCE_TAG_START + "{source}:at={at}"
SOURCE_TAG_TIME_FORMAT = "%Y-%m-%dT%H:%M"

_FRONTMATTER_FENCE = "---"
_FRONTMATTER_ENDS = (_FRONTMATTER_FENCE, "...")
_TAGS_KEYS = ("tags", "tag")
_CREATED_KEY = "created"
_UPDATED_KEY = "updated"
_ALIASES_KEYS = ("aliases", "alias")
_HANDLED_KEYS = frozenset({*_TAGS_KEYS, *_ALIASES_KEYS, _CREATED_KEY, _UPDATED_KEY})
_TAG_LIST_SEPARATORS_RE = re.compile(r"[,\s]+")
_TAG_MARK = "#"
_META_TAG_MARK = "@"
_FOLDER_SEPARATOR = "/"
# What the tag bar refuses in a tag (docs/ui/tag-bar.md), = and , included: an imported
# name is never a value or two tags.
_TAG_FORBIDDEN_CHARACTERS = frozenset(':,"\\><=[]{}()*|;~`')
_TAG_FORBIDDEN_STARTS = frozenset("-+/\"'()")
_WHITESPACE_RE = re.compile(r"\s+")
_TAG_WORD_JOINER = "-"

# The file's name over a whole file's text, as a top-level heading.
_TITLE_HEADING_MARK = "# "
# A split file's top note, holding just its name: drawn as a heading.
_HEADING_TAG = "@heading"
_ATX_HEADING_RE = re.compile(r"^ {0,3}#{1,6}\s+(?P<text>.*?)(?:\s+#+)?\s*$")
_FENCE_RE = re.compile(r"^ {0,3}(?:```|~~~)")
_MATH_BLOCK_FENCE = "$$"
_BLOCK_ID_RE = re.compile(r"(?:^|\s+)\^(?P<id>[A-Za-z0-9-]+)\s*$")
_COMMENT_MARK = "%%"
_COMMENT_MARKS_PER_COMMENT = 2
_LIST_ITEM_RE = re.compile(r"^\s*(?:[-+*]|\d+[.)])\s")
_QUOTE_RE = re.compile(r"^\s*>")
_CALLOUT_HEADER_RE = re.compile(r"^\s*>\s*\[!")
_HORIZONTAL_RULE_RE = re.compile(r"^ {0,3}(?:-\s*){3,}$|^ {0,3}(?:\*\s*){3,}$|^ {0,3}(?:_\s*){3,}$")
_TABLE_ROW_MARK = "|"
_HTML_BLOCK_START = "<"
_FOOTNOTE_DEFINITION_START = "[^"
_HARD_BREAK_SPACES = "  "
_HARD_BREAK_BACKSLASH = "\\"
_LINE_BREAK_TAG = "<br>"
# A title that would read as Markdown (a heading, a list item, emphasis) is escaped.
_TITLE_LIST_NUMBER_RE = re.compile(r"^(?P<number>\d+)(?P<delimiter>[.)])(?=\s|$)")
_TITLE_BLOCK_MARKS = frozenset("#>-+")
_TITLE_INLINE_MARKS = frozenset("\\*_`[]<$=~")


@dataclass(frozen=True)
class FileFindings:
    """What one file's import changed or left out, for the report."""

    renamed_tags: List[Tuple[str, str]]
    dropped_tags: List[str]
    frontmatter_problem: str
    unread_keys: List[str]
    has_comments: bool
    block_id_count: int
    # Callouts (`> [!note] …`), which come in as @quote notes or regions.
    callout_count: int
    # A Logseq page's canceled tasks and queries, which stay as text (§3).
    task_marker_count: int
    query_count: int


@dataclass(frozen=True)
class PlannedNote:
    """The notes a file becomes: its root note (with the file's tags) and what is under it,
    their times, and the file they come from."""

    root: NoteNode
    # The file's folder as a tag ("" at the vault's top).
    folder_tag: str
    # Its links and embeds, each a token in the notes' HTML (links.py), and its other names.
    links: List[LinkReference]
    aliases: List[str]
    created_at: datetime
    updated_at: datetime
    source_path: str
    findings: FileFindings


def plan_file_note(
    vault_file: VaultFile, *, uses_strict_line_breaks: bool, source_tag: str, split_mode: str, content_format: str,
    folder_prefix: str,
) -> PlannedNote:
    """The notes vault_file becomes (PLAN.md, slices 1 and 4), its folder tag under folder_prefix
    (import_folder_prefix; '' for none)."""
    text = vault_file.text.replace("\r\n", "\n").replace("\r", "\n")
    frontmatter, body, frontmatter_problem = _read_frontmatter(text)
    renamed_tags: List[Tuple[str, str]] = []
    dropped_tags: List[str] = []
    tags: List[str] = []
    folder_tag = _folder_tag(vault_file.path, folder_prefix, renamed_tags=renamed_tags, dropped_tags=dropped_tags)
    if folder_tag != "":
        tags.append(folder_tag)
    for name in _frontmatter_tag_names(frontmatter):
        tag = _made_tag(name, renamed_tags=renamed_tags, dropped_tags=dropped_tags)
        if tag != "":
            tags.append(tag)
    lines = body.split("\n")
    lines, block_id_count = _with_block_markers(lines)
    has_comments = _has_comments(lines)
    if not uses_strict_line_breaks:
        lines = _with_standard_line_breaks(lines)
    links: List[LinkReference] = []
    lines = tokenize_links(lines, links)
    title_line, rest = _title_and_body(_title(vault_file), lines)
    # The file's name is its note's title (the maintainer, 2026-11-01): kept whole, it goes on
    # top as a heading; split, the top note holding it is a heading note. A file whose first
    # heading is its name has its title already.
    title_is_heading = _ATX_HEADING_RE.match(title_line) is not None
    if not title_is_heading and split_mode == SPLIT_NONE:
        title_line = f"{_TITLE_HEADING_MARK}{title_line}"
    if not title_is_heading and split_mode != SPLIT_NONE:
        tags.append(_HEADING_TAG)
    written_tags = _WrittenTags(renamed_tags=renamed_tags, dropped_tags=dropped_tags)
    root = _file_root(title_line, rest, split_mode=split_mode, content_format=content_format, tag_of_name=written_tags.tag_of_name)
    # The tree tags each note with what the body says; the root's own text is a heading of the
    # file's (its name is not text), and the whole body when the file is kept as written.
    root_text: List[str] = []
    if title_is_heading:
        root_text.append(title_line)
    if split_mode == SPLIT_NONE and content_format == CONTENT_MARKDOWN:
        root_text.append(rest)
    root = replace(root, tags=tuple(_unique_tags([*tags, *root.tags, *written_tags.in_text("\n".join(root_text)), source_tag])))
    times_problem = ""
    created_at, problem = _frontmatter_time(frontmatter, _CREATED_KEY, vault_file.created_at)
    times_problem += problem
    updated_at, problem = _frontmatter_time(frontmatter, _UPDATED_KEY, vault_file.modified_at)
    times_problem += problem
    findings = FileFindings(
        renamed_tags=renamed_tags,
        dropped_tags=dropped_tags,
        frontmatter_problem=(frontmatter_problem + times_problem).strip(),
        unread_keys=sorted(key for key in frontmatter if key.casefold() not in _HANDLED_KEYS),
        has_comments=has_comments,
        block_id_count=block_id_count,
        callout_count=_callout_count(lines),
        task_marker_count=0,
        query_count=0,
    )
    return PlannedNote(
        root=root,
        folder_tag=folder_tag,
        links=links,
        aliases=_frontmatter_aliases(frontmatter),
        created_at=created_at,
        updated_at=updated_at,
        source_path=str(vault_file.path),
        findings=findings,
    )


def folder_tag_for(path: PurePosixPath, folder_prefix: str) -> str:
    """The tag of the folder holding path, for a file that is no note (its renames are not
    reported: the notes in the same folder report them)."""
    return _folder_tag(path, folder_prefix, renamed_tags=[], dropped_tags=[])


# A typed folder path may use either separator.
_TYPED_FOLDER_SEPARATORS_RE = re.compile(r"[\\/]+")


def import_folder_prefix(name: str) -> str:
    """The folder an import goes into (docs/design/import-prefix-folder.md), from the
    name the user typed: each part of a path made a tag part as a folder's name is (spaces as
    dashes), ending in `/`; '' for a blank name (no prefix). A name with nothing a tag can
    hold is refused."""
    parts = [_tag_text(part) for part in _TYPED_FOLDER_SEPARATORS_RE.split(name)]
    kept = [part for part in parts if part != ""]
    if not kept:
        if name.strip() != "":
            raise InputRejected(f"{name.strip()} has nothing a folder name can use. Choose another name.")
        return ""
    prefix = _FOLDER_SEPARATOR.join(kept) + _FOLDER_SEPARATOR
    if not is_valid_tag_token(prefix):
        raise InputRejected(f"{name.strip()} can't be a folder name. Choose another name.")
    return prefix


def source_tag_for(imported_at: datetime, source: str) -> str:
    """The source tag of an import made at imported_at, in the importing user's local time."""
    assert imported_at.tzinfo is not None, "an import time knows its zone"
    return SOURCE_TAG_FORMAT.format(source=source, at=in_viewer_zone(imported_at).strftime(SOURCE_TAG_TIME_FORMAT))


def is_source_tag(tag: str) -> bool:
    """Whether a tag says which import a note came from."""
    return tag.casefold().startswith(_SOURCE_TAG_START)


def _read_frontmatter(text: str) -> Tuple[Dict[str, object], str, str]:
    """The frontmatter's properties, the text after it, and why the frontmatter could not be
    read ("" when it could, or there is none)."""
    lines = text.split("\n")
    if lines[0].rstrip() != _FRONTMATTER_FENCE:
        return {}, text, ""
    closing = [index for index, line in enumerate(lines[1:], start=1) if line.rstrip() in _FRONTMATTER_ENDS]
    if len(closing) == 0:
        return {}, text, ""
    end = closing[0]
    body = "\n".join(lines[end + 1:])
    yaml_capture = CapturedExceptionContext(
        yaml.YAMLError, boundary="app/services/obsidian_import/notes.py:_read_frontmatter:yaml_capture",
    )
    frontmatter_text = "\n".join(lines[1:end])
    values: object = None
    with yaml_capture:
        values = yaml.safe_load(frontmatter_text)
    if yaml_capture.captured_exception is not None:
        return {}, body, "frontmatter is not valid YAML, so its properties were left out."
    if values is None:
        return {}, body, ""
    if not isinstance(values, dict):
        return {}, body, "frontmatter holds no properties, so it was left out."
    return {str(key): value for key, value in values.items()}, body, ""


def _frontmatter_tag_names(frontmatter: Dict[str, object]) -> List[str]:
    names: List[str] = []
    for key, value in frontmatter.items():
        if key.casefold() not in _TAGS_KEYS:
            continue
        if isinstance(value, list):
            # Each entry is one tag; spaces in it become dashes.
            names.extend(str(entry) for entry in value if entry is not None)
            continue
        if value is not None:
            # One string lists tags, split at spaces or commas (Obsidian 1.9.3+).
            names.extend(part for part in _TAG_LIST_SEPARATORS_RE.split(str(value)) if part != "")
    return [name.strip().removeprefix(_TAG_MARK) for name in names]


def _frontmatter_aliases(frontmatter: Dict[str, object]) -> List[str]:
    """The file's other names, which links may use instead of its name (mapping C3)."""
    aliases: List[str] = []
    for key, value in frontmatter.items():
        if key.casefold() not in _ALIASES_KEYS:
            continue
        if isinstance(value, list):
            aliases.extend(str(entry).strip() for entry in value if entry is not None)
            continue
        if value is not None:
            aliases.append(str(value).strip())
    return [alias for alias in aliases if alias != ""]


def _frontmatter_time(frontmatter: Dict[str, object], key: str, file_time: datetime) -> Tuple[datetime, str]:
    """The frontmatter's date or date-time under key, or the file's own time when there is
    none; a value that is no date is reported and the file's time used."""
    values = [value for name, value in frontmatter.items() if name.casefold() == key]
    if len(values) == 0:
        return file_time, ""
    value = values[0]
    if isinstance(value, datetime):
        # A time without a zone is the user's own local time, as Obsidian writes it.
        return value.astimezone(timezone.utc), ""
    if isinstance(value, date):
        return datetime.combine(value, time()).astimezone(timezone.utc), ""
    return file_time, f" {key}: {value!r} is not a date, so the file's own time was used."


def _folder_tag(
    path: PurePosixPath, folder_prefix: str, *, renamed_tags: List[Tuple[str, str]], dropped_tags: List[str],
) -> str:
    """The folder path as one tag ending in `/`, which makes it a folder
    (`Projects/Client A/` → `Projects/Client-A/`: docs/design/virtual-folders.md §1;
    nested tags stay `a/b`), under folder_prefix (import_folder_prefix); at the vault's top,
    folder_prefix itself ("" without one). Each folder's name is made a tag part as a tag is."""
    assert folder_prefix == "" or folder_prefix.endswith(_FOLDER_SEPARATOR), folder_prefix
    folders = path.parent.parts
    if len(folders) == 0:
        return folder_prefix
    original = _FOLDER_SEPARATOR.join(folders) + _FOLDER_SEPARATOR
    parts = [_tag_text(folder) for folder in folders]
    tag = _FOLDER_SEPARATOR.join(part for part in parts if part != "")
    if tag != "":
        tag += _FOLDER_SEPARATOR
    checked = _checked_tag(original, tag, renamed_tags=renamed_tags, dropped_tags=dropped_tags)
    return folder_prefix + checked


def folder_tag_of_names(names: Tuple[str, ...], folder_prefix: str) -> str:
    """The folder tag of a folder given by its names from the top (a browser's bookmark
    folders: docs/design/bookmark-import.md §2), under folder_prefix, each name made
    a tag part as a vault folder's is; a `/` inside a name keeps it one folder."""
    assert folder_prefix == "" or folder_prefix.endswith(_FOLDER_SEPARATOR), folder_prefix
    parts = [_tag_text(name.replace(_FOLDER_SEPARATOR, _TAG_WORD_JOINER)) for name in names]
    tag = _FOLDER_SEPARATOR.join(part for part in parts if part != "")
    if tag == "":
        return folder_prefix
    return folder_prefix + _checked_tag(tag, tag + _FOLDER_SEPARATOR, renamed_tags=[], dropped_tags=[])


def tag_of_name(name: str) -> str:
    """name made a tag as an imported tag is (spaces as dashes, forbidden characters removed);
    '' when nothing of it can be a tag."""
    return _made_tag(name, renamed_tags=[], dropped_tags=[])


def _made_tag(name: str, *, renamed_tags: List[Tuple[str, str]], dropped_tags: List[str]) -> str:
    return _checked_tag(name, _tag_text(name), renamed_tags=renamed_tags, dropped_tags=dropped_tags)


def _tag_text(name: str) -> str:
    """name as tag text the tag bar accepts: spaces as dashes, forbidden characters and
    forbidden starts removed, a leading @ too (an imported name is never a meta tag)."""
    text = _WHITESPACE_RE.sub(_TAG_WORD_JOINER, clean_tag_text(name).strip())
    text = "".join(character for character in text if character not in _TAG_FORBIDDEN_CHARACTERS)
    while text != "" and (text[0] in _TAG_FORBIDDEN_STARTS or text[0] == _META_TAG_MARK):
        text = text[1:]
    return text


def _checked_tag(original: str, tag: str, *, renamed_tags: List[Tuple[str, str]], dropped_tags: List[str]) -> str:
    if tag == "" or not is_valid_tag_token(tag):
        dropped_tags.append(original)
        return ""
    if tag != unicodedata.normalize("NFC", original):
        renamed_tags.append((original, tag))
    return tag


def _unique_tags(tags: List[str]) -> List[str]:
    seen = set()
    unique: List[str] = []
    for tag in tags:
        if tag.casefold() in seen:
            continue
        seen.add(tag.casefold())
        unique.append(tag)
    return unique


def _title(vault_file: VaultFile) -> str:
    return unicodedata.normalize("NFC", vault_file.path.stem)


def _title_and_body(title: str, lines: List[str]) -> Tuple[str, str]:
    """The root note's first line and the file's text under it: a first heading that repeats
    the title is that first line (mapping B2), otherwise the title as Markdown text."""
    content_index = 0
    while content_index < len(lines) and lines[content_index].strip() == "":
        content_index += 1
    if content_index < len(lines):
        heading = _ATX_HEADING_RE.match(lines[content_index])
        if heading is not None and _same_title(heading.group("text"), title):
            return lines[content_index].strip(), "\n".join(lines[content_index + 1:]).strip("\n")
    return _escaped_title(title), "\n".join(lines[content_index:]).rstrip("\n")


class _WrittenTags:
    """The tags a file's text says (`#meeting`), each name checked once, so the report lists
    a renamed or dropped one once however often it is written."""

    def __init__(self, *, renamed_tags: List[Tuple[str, str]], dropped_tags: List[str]) -> None:
        self._renamed_tags = renamed_tags
        self._dropped_tags = dropped_tags
        self._checked: Dict[str, str] = {}

    def tag_of_name(self, name: str) -> str:
        if name not in self._checked:
            self._checked[name] = _made_tag(name, renamed_tags=self._renamed_tags, dropped_tags=self._dropped_tags)
        return self._checked[name]

    def in_text(self, markdown: str) -> List[str]:
        tags = [self.tag_of_name(name) for name in inline_tag_names(markdown)]
        return [tag for tag in tags if tag != ""]


def _file_root(
    title_line: str, body: str, *, split_mode: str, content_format: str, tag_of_name: Callable[[str], str],
) -> NoteNode:
    """The file's notes. Kept whole as Markdown, the note is the file's text as written."""
    if split_mode == SPLIT_NONE and content_format == CONTENT_MARKDOWN:
        text = title_line
        if body != "":
            text = f"{title_line}\n\n{body}"
        return whole_markdown_note(text)
    return build_file_tree(
        title_line=title_line, body=body, split_mode=split_mode, content_format=content_format, tag_of_name=tag_of_name,
    )


def _same_title(heading: str, title: str) -> bool:
    return unicodedata.normalize("NFC", heading.strip()).casefold() == title.strip().casefold()


def _escaped_title(title: str) -> str:
    """The file name as a first line Markdown shows as written."""
    escaped = "".join(_HARD_BREAK_BACKSLASH + character if character in _TITLE_INLINE_MARKS else character for character in title)
    # A backslash escapes only punctuation: a list number's own . or ) is escaped, not its digits.
    numbered = _TITLE_LIST_NUMBER_RE.match(escaped)
    if numbered is not None:
        return f"{numbered.group('number')}{_HARD_BREAK_BACKSLASH}{numbered.group('delimiter')}{escaped[numbered.end():]}"
    if escaped != "" and escaped[0] in _TITLE_BLOCK_MARKS:
        return _HARD_BREAK_BACKSLASH + escaped
    return escaped


def _outside_fences(lines: List[str]) -> List[bool]:
    """For each line, whether it is Markdown text: not in a code fence or a $$ math block,
    nor a fence line itself."""
    flags: List[bool] = []
    fence = ""
    for line in lines:
        stripped = line.strip()
        if fence == "":
            if _FENCE_RE.match(line) is not None:
                fence = stripped[:len("```")]
                flags.append(False)
                continue
            if stripped == _MATH_BLOCK_FENCE:
                fence = _MATH_BLOCK_FENCE
                flags.append(False)
                continue
            flags.append(True)
            continue
        flags.append(False)
        if stripped.startswith(fence) and (fence == _MATH_BLOCK_FENCE or stripped.rstrip(fence[0]) == ""):
            fence = ""
    return flags


def _with_block_markers(lines: List[str]) -> Tuple[List[str], int]:
    """The lines with Obsidian's block IDs (`text ^37066d`, or `^37066d` on a line of its
    own), outside code, as markers the notes take as anchors (tree.py, mapping F1); and how
    many there were. An ID on its own line right under its block's last line joins that line."""
    marked: List[str] = []
    count = 0
    for line, is_text in zip(lines, _outside_fences(lines)):
        block_id = _BLOCK_ID_RE.search(line)
        if not is_text or block_id is None:
            marked.append(line)
            continue
        count += 1
        marker = BLOCK_MARKER_FORMAT.format(hex=block_id.group("id").encode().hex())
        without = _BLOCK_ID_RE.sub("", line)
        if without.strip() == "" and len(marked) > 0 and marked[-1].strip() != "":
            marked[-1] = f"{marked[-1]} {marker}"
            continue
        marked.append(f"{without} {marker}".lstrip())
    return marked, count


def _callout_count(lines: List[str]) -> int:
    """How many callouts (a quote whose first line is `[!type]`) the text holds outside code."""
    return sum(
        1 for line, is_text in zip(lines, _outside_fences(lines))
        if is_text and _CALLOUT_HEADER_RE.match(line) is not None
    )


def _has_comments(lines: List[str]) -> bool:
    """Whether the text holds an Obsidian %%comment%% outside code (kept as text, H13)."""
    marks = sum(line.count(_COMMENT_MARK) for line, is_text in zip(lines, _outside_fences(lines)) if is_text)
    return marks >= _COMMENT_MARKS_PER_COMMENT


def with_standard_line_breaks(lines: List[str]) -> List[str]:
    """lines with each single Return inside a paragraph a standard break (a Logseq block's lines
    too, which Logseq shows as line breaks)."""
    return _with_standard_line_breaks(lines)


def escaped_title(title: str) -> str:
    """A name as a first line Markdown shows as written."""
    return _escaped_title(title)


def _with_standard_line_breaks(lines: List[str]) -> List[str]:
    """Obsidian shows a single Return inside a paragraph as a line break; standard Markdown
    joins the lines. Each such line ends with a backslash, the standard break (decided
    2026-10-31), outside code and math, and never where a new block starts."""
    is_text = _outside_fences(lines)
    broken: List[str] = []
    for index, line in enumerate(lines):
        is_last = index == len(lines) - 1
        if is_last or not is_text[index] or not is_text[index + 1]:
            broken.append(line)
            continue
        if _breaks_before(line, lines[index + 1]):
            broken.append(line.rstrip() + _HARD_BREAK_BACKSLASH)
            continue
        broken.append(line)
    return broken


def _breaks_before(line: str, next_line: str) -> bool:
    if line.strip() == "" or next_line.strip() == "":
        return False
    if line.endswith(_HARD_BREAK_SPACES) or line.rstrip().endswith(_HARD_BREAK_BACKSLASH):
        return False
    if line.rstrip().endswith(_LINE_BREAK_TAG):
        return False
    if _ATX_HEADING_RE.match(line) or _HORIZONTAL_RULE_RE.match(line) or _CALLOUT_HEADER_RE.match(line):
        return False
    if _TABLE_ROW_MARK in line and _TABLE_ROW_MARK in next_line:
        return False
    if _QUOTE_RE.match(line) is not None and _QUOTE_RE.match(next_line) is None:
        return False
    return not _starts_block(next_line, is_in_quote=_QUOTE_RE.match(line) is not None)


def _starts_block(line: str, *, is_in_quote: bool) -> bool:
    stripped = line.lstrip()
    if is_in_quote:
        stripped = stripped.removeprefix(">").lstrip()
    if stripped == "" or stripped.startswith(_HTML_BLOCK_START) or stripped.startswith(_FOOTNOTE_DEFINITION_START):
        return True
    if _ATX_HEADING_RE.match(stripped) or _HORIZONTAL_RULE_RE.match(stripped) or _FENCE_RE.match(stripped):
        return True
    if _LIST_ITEM_RE.match(stripped) or stripped == _MATH_BLOCK_FENCE:
        return True
    return not is_in_quote and _QUOTE_RE.match(stripped) is not None
