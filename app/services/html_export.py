from __future__ import annotations

import base64
import hashlib
from datetime import datetime
from collections.abc import Iterator
from dataclasses import dataclass
from functools import lru_cache
import html
import re
from pathlib import Path

from app.services.credential_display import CredentialDisplay
from app.security.rendered_html import sanitize_exported_html
from app.services.content_formatting import find_list_style
from app.services.content_formatting import showing_sites_above
from app.services.content_formatting import sites_linked_in
from app.services.subtree_stats import STATS_STYLES
from app.services.content_formatting import holds_password
from app.services.content_formatting import is_username_note
from app.services.embedded_references import EmbedRenderContext
from app.services.embedded_references import collect_active_reference_tokens
from app.services.embedded_references import text_with_references_as_words
from app.services.embedded_references import extract_collapsed_preview_source_html
from app.services.embedded_references import render_collapsed_note_content_with_embeds
from app.services.embedded_references import render_note_content_with_embeds
from app.services.embedded_references import resolve_held_source
from app.services.exchange_export import (
    CARRIED_PLACE_PREFIX, EXPORT_MARK, PICTURE_PLACE_PREFIX, ExchangeFile, build_exchange_data, exchange_data_script,
    exchange_note_ids, rules_about,
)
from app.services.markdown_rendering import strip_latex_source_attributes
from app.services.file_registry import file_registry
from app.upload_limits import MAX_IN_MEMORY_FILE_BYTES
from app.services.file_storage import download_file, find_file_preview, open_file_range
from app.services.file_storage import get_file_reference_record
from app.services.note_store import store as note_store
from app.services.reference_presentation import decorate_note_references
from app.services.root_date_filter import RootDateFilter
from app.services.snapshot import is_content_collapsible
from app.services.snapshot import resolve_view_scope_membership
from app.utils.file_names import replace_unsafe_filename_characters
from app.services.content_formatting import CREDENTIAL_MASK, SCOPED_PASSWORD_REDACTION, extract_note_text_for_agent
from app.services.search_index import search_index
from app.services.viewer_time import viewer_now


_VALID_EXPORT_THEMES = frozenset({"dark", "light"})
# The stylesheet and script sit two levels in (inside <head><style>, <body><script>),
# at two spaces per level. Note markup is not indented: a code block would show it.
_HTML_INNER_INDENT_SPACES = 4
# A note ID is a UUID written like this.
_NOTE_ID_SHAPE = "xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
_NOTE_ID_LENGTH = len(_NOTE_ID_SHAPE)
_NOTE_ID_HYPHEN_COUNT = _NOTE_ID_SHAPE.count("-")
_EXPORT_STYLE_OVERRIDES = """
/* The scrollbar's place is kept, as in MetaList: collapsing or expanding a
   note can stop or start the page scrolling, and the centred page must not
   move sideways when it does. */
html {
    scrollbar-gutter: stable;
}

body.html-export-body {
    max-width: 800px;
    /* Paper keeps the colours too (embed tints, code, tags): browsers drop
       backgrounds when printing unless the page asks to keep them. */
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
}

.html-export-body #notes-container {
    margin-top: 0;
    /* Room for the collapse arrows, which sit left of their notes. */
    margin-left: 30px;
}

.html-export-body .note {
    transition: none;
}

/* @secret is blurred in MetaList, behind an eye the page adds; an export has no eye, so its
   secrets show plainly (docs/ui/content-formatting.md, @secret). */
.html-export-body .meta-secret {
    filter: none;
}

.html-export-body .note:not(.editing):not(.locked):hover:not(:has(.note:hover)) {
    border-color: #e6e6e6;
}

html[data-theme="dark"] .html-export-body .note:not(.editing):not(.locked):hover:not(:has(.note:hover)) {
    border-color: #2a2a2a;
}

.html-export-body .note-content,
.html-export-body .note-content * {
    -webkit-user-select: text !important;
    user-select: text !important;
}

.html-export-body .note-tags,
.html-export-body .lock-icon,
.html-export-body .drag-handle {
    display: none !important;
}

.html-export-body .note-file-reference-link-static,
.html-export-body .note-file-image-static {
    cursor: default;
}

.html-export-body .note-file-reference-link-static .note-file-reference-title {
    text-decoration: none;
}

.html-export-body .note-file-reference-link-static[data-export-file],
.html-export-body .note-file-excalidraw-static[data-export-file] {
    cursor: pointer;
}

/* A link to a note that is in the page goes to it (the page's script marks these). */
.html-export-body .note-reference-link-in-page {
    cursor: pointer;
}

/* Collapsing (downloads): the first line rendered ahead replaces the text, and
   the children hide; expanded, the first line stays hidden. */
.html-export-body .note > .note-content-collapsed {
    display: none !important;
}

.html-export-body .note.collapsed > .note-content:not(.note-content-collapsed),
.html-export-body .note.collapsed > .note-children {
    display: none !important;
}

.html-export-body .note.collapsed > .note-content-collapsed {
    display: -webkit-box !important;
}

.html-export-body .note.collapsed > .note-content-collapsed:has(.note-reference-note.note-embed-block) {
    display: block !important;
}

/* The notes in an embed fold the same way, each with its own arrow. */
.html-export-body .note-embed-body > .note-embed-content-collapsed {
    display: none !important;
}

.html-export-body .note-embed-collapsed > .note-embed-body > .note-embed-content:not(.note-embed-content-collapsed),
.html-export-body .note-embed-collapsed > .note-embed-body > .note-embed-children {
    display: none !important;
}

.html-export-body .note-embed-collapsed > .note-embed-body > .note-embed-content-collapsed {
    display: block !important;
}

/* Hidden passwords and usernames are not there to copy. */
.html-export-body .meta-credential-value[data-redacted] {
    cursor: default;
    text-decoration: none;
}

.html-export-title {
    margin: 0 0 12px;
    font-size: 1.6rem;
    font-weight: 600;
}

/* The notes the page's links go to that were not exported themselves follow the rest, under a rule. */
.html-export-body .html-export-linked-rule {
    margin: 24px 0 16px;
    border: 0;
    border-top: 1px solid #c8c8c8;
}

html[data-theme="dark"] .html-export-body .html-export-linked-rule {
    border-top-color: var(--app-border-strong);
}

.html-export-linked-heading {
    margin: 0 0 12px;
    font-size: 1.15rem;
    font-weight: 600;
}

/* Images and diagrams never split across pages (below). On paper the print sets its own margins, on every page: that leaves the
   browser no room for its header and footer (title, address, date, page
   number). The page's full width is used: no column, no room for arrows. */
@page {
    margin: 0;
}

@media print {
    html {
        scrollbar-gutter: auto;
    }

    body.html-export-body {
        max-width: none;
        margin: 0;
        padding: 15mm;
        -webkit-box-decoration-break: clone;
        box-decoration-break: clone;
    }

    .html-export-body #notes-container {
        margin-left: 0;
    }

    .html-export-body .note-collapse-toggle,
    .html-export-body .note-embed-collapse-toggle {
        display: none !important;
    }

    .html-export-body img,
    .html-export-body .note-file-image-embed,
    .html-export-body .note-file-excalidraw-embed {
        break-inside: avoid;
    }
}
"""


@dataclass(frozen=True, slots=True)
class _ExportFileRecord:
    id: str
    title: str
    original_filename: str
    mime_type: str
    size_bytes: int
    thumbnail_kind: str
    export_data_url: str
    # A PDF's tile in a gallery reads it (embedded_references._render_pdf_tile); the export
    # shows the PDF's badge and name whatever it is. Without it, exporting a gallery that
    # held a PDF answered 500 (2026-11-18).
    first_page_revision: int
    # The block of the page that holds this file's bytes, for its cards to save from; '' in a
    # page that carries no files.
    export_block_id: str
    # A picture drawn in a page that carries MetaList data: its place there (image-N), named on the
    # picture, and its bytes' checksum, for the import (exchange_export.py); '' otherwise.
    export_image_id: str
    sha256: str


def _indent_block(text: str, spaces: int) -> str:
    if not isinstance(text, str):
        raise TypeError(f"text must be a string, got {type(text)}")
    if not isinstance(spaces, int):
        raise TypeError(f"spaces must be an int, got {type(spaces)}")
    if spaces < 0:
        raise ValueError("spaces must be >= 0")
    if text == "":
        return ""

    prefix = " " * spaces
    return "\n".join(f"{prefix}{line}" if line else "" for line in text.splitlines())


EXPORT_PURPOSES = frozenset({"download", "print"})
# A download's arrow, by whether its note starts collapsed: aria-expanded and label.
_ARROW_STATES = {True: ("false", "Expand note"), False: ("true", "Collapse note")}
_DEFAULT_TITLE = "MetaList"
_LINE_END = "\n"
# The blocks of a page that carries its files: file-1, file-2, ... as its cards name them.
_CARRIED_BLOCK_PREFIX = CARRIED_PLACE_PREFIX
_CARRIED_CARD_RE = re.compile(r' data-export-file="([^"]+)"')
# A carried file's base64 goes in lines of this many bytes: whole groups of three, so each line
# decodes by itself.
_BASE64_GROUP_BYTES = 3
_CARRIED_LINE_GROUPS = 16384
_CARRIED_LINE_BYTES = _BASE64_GROUP_BYTES * _CARRIED_LINE_GROUPS
_MAX_TITLE_CHARACTERS = 120
# Above the linked notes an export includes, like a references section (docs/ui/controls.md, "Linked
# notes in an HTML export"): a rule, then a heading that says what follows.
_LINKED_NOTES_RULE = '<hr class="html-export-linked-rule" />'
_LINKED_NOTES_HEADING = '<h2 class="html-export-linked-heading">Referenced Notes:</h2>'

# Exported files (downloads) work like MetaList where a file can: they start
# collapsed and expanded as MetaList shows the notes, a click on a note's arrow
# (in an embed too) shows only its first line and hides its children, and a
# click on a username, an included password or a copyable value copies it.
# Printing shows everything and drops the arrows.
# What the file may load: its images (inline data, or remote as in the note), its own
# styles, and the download's own script (by hash; a print has none). Nothing else.
_EXPORT_POLICY = (
    "default-src 'none'; img-src data: https: http:; style-src 'unsafe-inline'; "
    "script-src {script_source}; base-uri 'none'; form-action 'none'"
)
_EXPORT_SCRIPT = r"""
function flashCopied(element, className) {
  element.classList.remove(className);
  void element.offsetWidth;
  element.classList.add(className);
  setTimeout(function () { element.classList.remove(className); }, 700);
}

function copyText(text, element, className) {
  var copiedWithSelection = function () {
    var area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.style.left = '-9999px';
    document.body.appendChild(area);
    area.select();
    var copied = document.execCommand('copy');
    area.remove();
    if (copied) {
      flashCopied(element, className);
    }
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(function () { flashCopied(element, className); }, copiedWithSelection);
  } else {
    copiedWithSelection();
  }
}

// As MetaList copies: one line without its leading space, several lines
// without their shared indent.
function copyableText(element) {
  var text = element.hasAttribute('data-copy-value') ? element.getAttribute('data-copy-value') : element.textContent;
  text = text.replace(/ /g, ' ');
  if (text.indexOf('\n') === -1) {
    return text.replace(/^\s+/, '');
  }
  var lines = text.split('\n');
  var indents = lines.filter(function (line) { return line.trim() !== ''; })
    .map(function (line) { return line.match(/^[ \t]*/)[0].length; });
  if (indents.length === 0) {
    return text;
  }
  var indent = Math.min.apply(null, indents);
  return lines.map(function (line) { return line.slice(Math.min(indent, line.match(/^[ \t]*/)[0].length)); }).join('\n');
}

function showFolded(toggle, collapsed) {
  toggle.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
  toggle.setAttribute('aria-label', collapsed ? 'Expand note' : 'Collapse note');
}

// A file carried inside this page: its bytes are in a block of base64 lines, each line whole by
// itself, so a large file is never joined as one text.
function saveCarriedFile(card) {
  var block = document.querySelector('script[data-export-file-data="' + card.getAttribute('data-export-file') + '"]');
  if (!block) {
    return;
  }
  var parts = block.textContent.split('\n').filter(function (line) { return line !== ''; }).map(function (line) {
    var binary = atob(line);
    var bytes = new Uint8Array(binary.length);
    for (var index = 0; index < binary.length; index += 1) {
      bytes[index] = binary.charCodeAt(index);
    }
    return bytes;
  });
  var address = URL.createObjectURL(new Blob(parts, { type: block.getAttribute('data-type') }));
  var link = document.createElement('a');
  link.href = address;
  link.download = block.getAttribute('data-name');
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(function () { URL.revokeObjectURL(address); }, 60000);
}

// A link to a note that is in this page goes to it (import-export-launch.md, 6.7): the notes it
// sits in open first, and the page moves only when the note is not wholly in sight.
function noteLinkedFrom(link) {
  var reference = link.closest('[data-ref-note-id]');
  return reference ? document.getElementById('note-' + reference.getAttribute('data-ref-note-id')) : null;
}

function goToNote(note) {
  for (var holder = note.parentElement.closest('.note'); holder; holder = holder.parentElement.closest('.note')) {
    if (holder.classList.contains('collapsed')) {
      holder.classList.remove('collapsed');
      showFolded(holder.querySelector(':scope > .note-collapse-toggle'), false);
    }
  }
  var box = note.getBoundingClientRect();
  if (box.top < 0 || box.bottom > window.innerHeight) {
    note.scrollIntoView({ block: 'start' });
  }
}

Array.prototype.forEach.call(document.querySelectorAll('.note-reference-link-static'), function (link) {
  if (noteLinkedFrom(link)) {
    link.classList.add('note-reference-link-in-page');
    link.setAttribute('role', 'link');
    link.setAttribute('tabindex', '0');
  }
});

document.addEventListener('keydown', function (event) {
  var card = event.target.closest('[data-export-file]');
  if (card && (event.key === 'Enter' || event.key === ' ')) {
    event.preventDefault();
    saveCarriedFile(card);
    return;
  }
  var noteLink = event.target.closest('.note-reference-link-in-page');
  if (noteLink && event.key === 'Enter') {
    event.preventDefault();
    goToNote(noteLinkedFrom(noteLink));
  }
});

document.addEventListener('click', function (event) {
  var carried = event.target.closest('[data-export-file]');
  if (carried) {
    saveCarriedFile(carried);
    return;
  }
  var noteLink = event.target.closest('.note-reference-link-in-page');
  if (noteLink) {
    goToNote(noteLinkedFrom(noteLink));
    return;
  }
  var toggle = event.target.closest('.note-collapse-toggle');
  if (toggle) {
    showFolded(toggle, toggle.parentElement.classList.toggle('collapsed'));
    return;
  }
  var embedToggle = event.target.closest('.note-embed-collapse-toggle');
  if (embedToggle) {
    showFolded(embedToggle, embedToggle.closest('.note-embed-node').classList.toggle('note-embed-collapsed'));
    return;
  }
  var credential = event.target.closest('.meta-credential-value');
  if (credential) {
    if (!credential.hasAttribute('data-redacted')) {
      copyText(credential.getAttribute('data-copy-value'), credential, 'meta-credential-copied');
    }
    return;
  }
  var copyable = event.target.closest('.meta-copyable');
  if (!copyable || !window.getSelection().isCollapsed || event.target.closest('a')) {
    return;
  }
  var text = copyableText(copyable);
  if (text !== '') {
    copyText(text, copyable, 'meta-copyable-copied');
  }
});
""".strip()


def build_notes_export_document(
    *,
    search: str | None,
    sort_mode: str,
    date_filter: RootDateFilter | None, file_filter: str | None,
    is_untagged_view: bool,
    theme: str,
    stats_style: str,
    token: str,
    root_note_id: str | None,
    purpose: str,
    title: str,
    include_credentials: bool,
    editing_note_id: str | None,
    include_data: bool,
    include_rules: bool,
    include_linked_notes: bool,
) -> str:
    """The page with no file carried inside it: a print, or a download whose files were left
    out (their cards then show their names)."""
    page = _export_page(
        search=search, sort_mode=sort_mode, date_filter=date_filter, file_filter=file_filter,
        is_untagged_view=is_untagged_view, theme=theme, stats_style=stats_style, token=token, root_note_id=root_note_id,
        purpose=purpose, title=title, include_credentials=include_credentials, editing_note_id=editing_note_id,
        include_files=False, include_data=include_data, include_rules=include_rules,
        include_linked_notes=include_linked_notes,
    )
    if page.carried:
        raise RuntimeError("a page exported without its files carries none")
    return page.before + _LINE_END + _finished_data_block(page, carried_checksums={}) + page.after


def notes_export_chunks(
    *,
    search: str | None,
    sort_mode: str,
    date_filter: RootDateFilter | None, file_filter: str | None,
    is_untagged_view: bool,
    theme: str,
    stats_style: str,
    token: str,
    root_note_id: str | None,
    purpose: str,
    title: str,
    include_credentials: bool,
    editing_note_id: str | None,
    include_files: bool,
    include_data: bool,
    include_rules: bool,
    include_linked_notes: bool,
) -> Iterator[bytes]:
    """The page as it is sent. With its files included (the maintainer, 2026-11-29: an export
    never leaves information out unasked), every file drawn as a card is inside the page, after
    the notes, as base64 read from the encrypted store a piece at a time: the server never holds
    a file whole, however large. Pressing a card saves its file (the page's own script)."""
    page = _export_page(
        search=search, sort_mode=sort_mode, date_filter=date_filter, file_filter=file_filter,
        is_untagged_view=is_untagged_view, theme=theme, stats_style=stats_style, token=token, root_note_id=root_note_id,
        purpose=purpose, title=title, include_credentials=include_credentials, editing_note_id=editing_note_id,
        include_files=include_files, include_data=include_data, include_rules=include_rules,
        include_linked_notes=include_linked_notes,
    )
    yield (page.before + _LINE_END).encode("utf-8")
    # The data block names each carried file's checksum: worked out as its bytes go out.
    carried_checksums: dict[str, str] = {}
    for record in page.carried:
        yield (
            f'<script type="application/octet-stream" data-export-file-data="{html.escape(record.export_block_id, quote=True)}" '
            f'data-name="{html.escape(record.original_filename, quote=True)}" '
            f'data-type="{html.escape(record.mime_type, quote=True)}">{_LINE_END}'
        ).encode("utf-8")
        stored = open_file_range(file_id=record.id, token=token, start=0, length=record.size_bytes)
        checksum = hashlib.sha256()
        yield from _base64_lines(_hashed(stored.pieces, checksum))
        carried_checksums[record.id] = checksum.hexdigest()
        yield f"</script>{_LINE_END}".encode("utf-8")
    yield _finished_data_block(page, carried_checksums=carried_checksums).encode("utf-8")
    yield page.after.encode("utf-8")


def _hashed(pieces: Iterator[bytes], checksum: "hashlib._Hash") -> Iterator[bytes]:
    for piece in pieces:
        checksum.update(piece)
        yield piece


def _finished_data_block(page: "_ExportPage", *, carried_checksums: dict[str, str]) -> str:
    """The MetaList data block, after the files it names (their checksums are known then), or ''
    for a page without it (Include MetaList Data unticked, or a print)."""
    pending = page.exchange
    if pending is None:
        return ""
    files = []
    for record in pending.files:
        place = ""
        sha256 = ""
        if record.id in carried_checksums:
            place = record.export_block_id
            sha256 = carried_checksums[record.id]
        elif record.export_image_id != "":
            place = record.export_image_id
            sha256 = record.sha256
        files.append(ExchangeFile(
            file_id=record.id, name=record.original_filename, mime_type=record.mime_type,
            size_bytes=record.size_bytes, sha256=sha256, place=place,
        ))
    data = build_exchange_data(
        title=pending.title, exported_at=pending.exported_at, note_ids=pending.note_ids, files=files,
        include_rules=pending.include_rules, shows_credentials=pending.shows_credentials,
    )
    return exchange_data_script(data) + _LINE_END


def _base64_lines(pieces: Iterator[bytes]) -> Iterator[bytes]:
    """Bytes as lines of base64, each line whole by itself (no group split between two lines)."""
    waiting = b""
    for piece in pieces:
        waiting += piece
        whole = len(waiting) - len(waiting) % _CARRIED_LINE_BYTES
        for start in range(0, whole, _CARRIED_LINE_BYTES):
            yield base64.b64encode(waiting[start:start + _CARRIED_LINE_BYTES]) + _LINE_END.encode("ascii")
        waiting = waiting[whole:]
    if waiting:
        yield base64.b64encode(waiting) + _LINE_END.encode("ascii")


@dataclass(frozen=True, slots=True)
class _PendingExchange:
    """What the MetaList data block will hold, finished once the carried files have gone out."""

    title: str
    exported_at: datetime
    note_ids: tuple[str, ...]
    # Every file the data's notes show, as the page met them (or looked up when it did not).
    files: tuple[_ExportFileRecord, ...]
    include_rules: bool
    shows_credentials: bool


@dataclass(frozen=True, slots=True)
class _ExportPage:
    """The page in two parts, the files that go between them, and the MetaList data that follows
    them (None without it)."""

    before: str
    carried: tuple[_ExportFileRecord, ...]
    after: str
    exchange: _PendingExchange | None


def _export_page(
    *,
    search: str | None,
    sort_mode: str,
    date_filter: RootDateFilter | None, file_filter: str | None,
    is_untagged_view: bool,
    theme: str,
    stats_style: str,
    token: str,
    root_note_id: str | None,
    purpose: str,
    title: str,
    include_credentials: bool,
    editing_note_id: str | None,
    include_files: bool,
    include_data: bool,
    include_rules: bool,
    include_linked_notes: bool,
) -> _ExportPage:
    """A note with its children, or the view as it is shown (its search, sort order
    and kind), with the user's title as its heading and page title (blank: no
    heading, and "MetaList"). A download has collapse arrows and starts collapsed
    and expanded as MetaList shows it (the note being edited open, with its
    ancestors); a print has no arrows and shows every note expanded. Passwords
    and usernames show only when the user chose to include them. No tag shows on the page
    (docs/design/metalist-html-exchange.md §1); with MetaList data included, the notes as
    stored follow out of sight (exchange_export.py). With its linked notes included, the notes its
    links go to that are not in it follow the rest under a rule, each with the notes under it."""
    if purpose not in EXPORT_PURPOSES:
        raise ValueError(f"Unknown export purpose: {purpose}")
    if not isinstance(title, str):
        raise TypeError("title must be a string")
    if search is not None and not isinstance(search, str):
        raise TypeError("search must be a string or null")
    if not isinstance(sort_mode, str) or not isinstance(is_untagged_view, bool):
        raise TypeError("sort_mode must be a string and is_untagged_view a bool")
    if not isinstance(include_credentials, bool) or not isinstance(include_files, bool):
        raise TypeError("include_credentials and include_files must be bools")
    if not isinstance(include_data, bool) or not isinstance(include_rules, bool):
        raise TypeError("include_data and include_rules must be bools")
    if not isinstance(include_linked_notes, bool):
        raise TypeError("include_linked_notes must be a bool")
    if include_files and purpose != "download":
        raise ValueError("A print carries no files: paper holds none")
    if (include_data or include_rules) and purpose != "download":
        raise ValueError("A print carries no MetaList data: paper is read, not imported")
    if include_rules and not include_data:
        raise ValueError("Tag rules go with the MetaList data")
    if not isinstance(theme, str):
        raise TypeError("theme must be a string")
    if stats_style not in STATS_STYLES:
        raise ValueError(f"stats_style must be one of {sorted(STATS_STYLES)}, got {stats_style!r}")
    if not isinstance(token, str) or token == "":
        raise TypeError("token must be a non-empty string")
    if root_note_id is not None and (not isinstance(root_note_id, str) or root_note_id == ""):
        raise TypeError("root_note_id must be a non-empty string or null")
    if editing_note_id is not None and (not isinstance(editing_note_id, str) or editing_note_id == ""):
        raise TypeError("editing_note_id must be a non-empty string or null")

    normalized_theme = theme.strip().lower()
    if normalized_theme not in _VALID_EXPORT_THEMES:
        raise ValueError("theme must be 'light' or 'dark'")

    is_download = purpose == "download"
    root_ids, allowed_note_ids = resolve_export_scope(
        search=search, sort_mode=sort_mode, date_filter=date_filter, file_filter=file_filter, is_untagged_view=is_untagged_view,
        root_note_id=root_note_id,
    )
    linked_note_ids: list[str] = []
    if include_linked_notes:
        linked_note_ids = _linked_notes_outside(root_ids, allowed_note_ids)
    notes_markup, carried, met_files = _render_exported_notes_markup(
        root_ids=root_ids,
        allowed_note_ids=allowed_note_ids,
        linked_note_ids=linked_note_ids,
        token=token,
        collapsible=is_download,
        open_note_ids=_open_while_editing(editing_note_id),
        credentials=_export_credentials(include_credentials),
        carries_files=include_files,
        carries_data=include_data,
    )
    stylesheet = _load_export_stylesheet()
    document_title = title.strip()
    if document_title == "":
        document_title = _DEFAULT_TITLE
    # The download's own script, as the element holds it, which the policy names by hash.
    script_text = "\n" + _indent_block(_EXPORT_SCRIPT + _load_fold_arrow_script(), _HTML_INNER_INDENT_SPACES) + "\n  "
    script_source = "'none'"
    if is_download:
        script_source = f"'sha256-{base64.b64encode(hashlib.sha256(script_text.encode('utf-8')).digest()).decode('ascii')}'"
    lines = [
        # The mark another MetaList recognises the file by (metalist-html-exchange.md §2).
        EXPORT_MARK,
        "<!DOCTYPE html>",
        # The Stats Style the user chose (subtree_stats.py; main.css), as MetaList shows it.
        f'<html lang="en" data-theme="{normalized_theme}" data-stats-style="{stats_style}">',
        "<head>",
        '  <meta charset="utf-8" />',
        # A download opens from disk, outside MetaList's own policy: the file sets its own.
        f'  <meta http-equiv="Content-Security-Policy" content="{_EXPORT_POLICY.format(script_source=script_source)}" />',
        '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
        f"  <title>{html.escape(document_title)}</title>",
        "  <style>",
        _indent_block(stylesheet, _HTML_INNER_INDENT_SPACES),
        "  </style>",
        "</head>",
        '<body class="html-export-body">',
    ]
    if _shows_heading(title=title, root_ids=root_ids):
        lines.append(f'  <h1 class="html-export-title">{html.escape(title.strip())}</h1>')
    lines.append('  <main id="notes-container">')
    if notes_markup != "":
        # Note markup is never indented: inside a code block every added space would show.
        lines.append(notes_markup)
    lines.append("  </main>")
    closing = ["</body>", "</html>"]
    if is_download:
        closing.insert(0, f"  <script>{script_text}</script>")
    exchange = None
    if include_data:
        data_note_ids = tuple(exchange_note_ids(
            root_ids=root_ids, allowed_note_ids=allowed_note_ids, linked_note_ids=linked_note_ids,
            drawn_whole=_notes_drawn_whole(root_ids, allowed_note_ids, linked_note_ids=linked_note_ids),
        ))
        exchange = _PendingExchange(
            title=document_title, exported_at=viewer_now(), note_ids=data_note_ids,
            files=_files_shown_by(data_note_ids, met_files=met_files, token=token),
            include_rules=include_rules, shows_credentials=include_credentials,
        )
    return _ExportPage(before=_LINE_END.join(lines), carried=carried, after=_LINE_END.join(closing), exchange=exchange)


def _files_shown_by(note_ids: tuple[str, ...], *, met_files: dict[str, _ExportFileRecord], token: str) -> tuple[_ExportFileRecord, ...]:
    """Every file the notes show, each once: as the page met it, or looked up (named in the data,
    its bytes not in the page) when the page did not draw it."""
    files: dict[str, _ExportFileRecord] = {}
    for note_id in note_ids:
        for reference in collect_active_reference_tokens(note_store.get_note(note_id).content):
            file_id = reference.note_id
            if file_id in files or not file_registry.has_file(file_id):
                continue
            if file_id in met_files:
                files[file_id] = met_files[file_id]
                continue
            record = get_file_reference_record(file_id, token=token)
            files[file_id] = _ExportFileRecord(
                id=record.id, title=record.title, original_filename=record.original_filename, mime_type=record.mime_type,
                size_bytes=record.size_bytes, thumbnail_kind=record.thumbnail_kind, export_data_url="",
                first_page_revision=record.first_page_revision, export_block_id="", export_image_id="", sha256="",
            )
    return tuple(files.values())


def _first_line_title(note_id: str) -> str:
    """A note's first line as a title: as its collapsed preview shows it, or the
    rest when that line is only an embedded note or file; never a password ('')."""
    record = note_store.get_note(note_id)
    for content_html in (extract_collapsed_preview_source_html(record.content), record.content):
        text, redacted = extract_note_text_for_agent(content_html=content_html, tags=record.tags)
        if redacted:
            return ""
        # A password in its text is dots, as MetaList shows it, not the AI's redaction.
        text = text.replace(SCOPED_PASSWORD_REDACTION, CREDENTIAL_MASK)
        words = " ".join(text_with_references_as_words(text.split("\n")[0]).split())
        if words != "":
            return words[:_MAX_TITLE_CHARACTERS]
    return ""


def note_first_line_title(note_id: str) -> str:
    """A note's first line as plain text, never a password (''): what names it in an export."""
    return _first_line_title(note_id)


def _shows_heading(*, title: str, root_ids: list[str]) -> bool:
    """A title heads the page unless blank, or the first note says it already."""
    heading = " ".join(title.split())
    if heading == "":
        return False
    if not root_ids:
        return True
    return heading.casefold() != _first_line_title(root_ids[0]).casefold()


def default_export_title(*, search: str | None, is_untagged_view: bool, root_note_id: str | None) -> str:
    """What an export or print is called unless the user changes it: a note's first
    line as it shows (never a password), or MetaList with the view's search."""
    if root_note_id is not None:
        first_line = _first_line_title(root_note_id)
        if first_line == "":
            return _DEFAULT_TITLE
        return first_line
    if is_untagged_view:
        return f"{_DEFAULT_TITLE} — Untagged notes"
    if search is None or search.strip() == "" or _is_note_id_search(search):
        return _DEFAULT_TITLE
    return f"{_DEFAULT_TITLE} — {search.strip()}"[:_MAX_TITLE_CHARACTERS]


def _is_note_id_search(search: str) -> bool:
    # A references view searches for note IDs: no use as a title.
    return any(len(word) == _NOTE_ID_LENGTH and word.count("-") == _NOTE_ID_HYPHEN_COUNT for word in search.replace(":", " ").split())





_MAX_FILENAME_CHARACTERS = 120


def build_notes_export_filename(title: str) -> str:
    """The export's file name: its title, or the time it was made for a blank title."""
    if not isinstance(title, str):
        raise TypeError("title must be a string")
    name = replace_unsafe_filename_characters(title)[:_MAX_FILENAME_CHARACTERS].strip(" .")
    if name == "":
        timestamp = viewer_now().strftime("%Y%m%d-%H%M%S")
        return f"metalist-export-{timestamp}.html"
    return f"{name}.html"


def resolve_export_scope(
    *, search: str | None, sort_mode: str, date_filter: RootDateFilter | None, file_filter: str | None, is_untagged_view: bool,
    root_note_id: str | None,
) -> tuple[list[str], set[str] | None]:
    """The roots exported, in order, and the notes allowed under them (None: all)."""
    if root_note_id is not None:
        if not note_store.has_note(root_note_id):
            raise ValueError(f"Export root note not found: {root_note_id}")
        return [root_note_id], None
    # What the view shows: as /notes/view resolves it (search, sort order, Untagged).
    search_text = ""
    if search is not None:
        search_text = search
    scope = resolve_view_scope_membership(
        search=search_text, sort_mode=sort_mode, date_filter=date_filter, file_filter=file_filter, is_untagged_view=is_untagged_view,
    )
    if not scope.filter_active:
        return list(scope.ordered_root_ids), None
    allowed_note_ids = set(scope.allowed_note_ids)
    return [root for root in scope.ordered_root_ids if root in allowed_note_ids], allowed_note_ids


@dataclass(frozen=True, slots=True)
class CredentialCounts:
    passwords: int
    usernames: int


def exported_credential_counts(
    *, search: str | None, sort_mode: str, date_filter: RootDateFilter | None, file_filter: str | None, is_untagged_view: bool,
    root_note_id: str | None, include_linked_notes: bool,
) -> CredentialCounts:
    """How many @password and @username notes an export or print would show: those
    exported, and those shown inside them (embedded notes with their children,
    and the notes references point to). With its linked notes included, theirs too."""
    root_ids, allowed_note_ids = resolve_export_scope(
        search=search, sort_mode=sort_mode, date_filter=date_filter, file_filter=file_filter, is_untagged_view=is_untagged_view,
        root_note_id=root_note_id,
    )
    passwords: set[str] = set()
    usernames: set[str] = set()
    # (note, whether the export's scope limits its children): an embedded note
    # shows all of its children, and so does a linked note that is included.
    pending = [(root_id, True) for root_id in root_ids]
    if include_linked_notes:
        pending.extend((linked_id, False) for linked_id in _linked_notes_outside(root_ids, allowed_note_ids))
    visited: set[tuple[str, bool]] = set()
    while pending:
        visit = pending.pop()
        if visit in visited:
            continue
        visited.add(visit)
        note_id, in_scope = visit
        record = note_store.get_note(note_id)
        if holds_password(record.tags):
            passwords.add(note_id)
        if is_username_note(record.tags):
            usernames.add(note_id)
        pending.extend(
            (child, in_scope) for child in note_store.get_children(note_id)
            if not in_scope or allowed_note_ids is None or child in allowed_note_ids
        )
        # An embed (![[...]]) shows its source's subtree; a link ([[...]]) only the source.
        for reference in collect_active_reference_tokens(record.content):
            if not note_store.has_note(reference.note_id):
                continue
            if reference.is_embed:
                pending.append((reference.note_id, False))
                continue
            linked_tags = note_store.get_note(reference.note_id).tags
            if holds_password(linked_tags):
                passwords.add(reference.note_id)
            if is_username_note(linked_tags):
                usernames.add(reference.note_id)
    return CredentialCounts(passwords=len(passwords), usernames=len(usernames))


@dataclass(frozen=True, slots=True)
class CarriedFileFacts:
    """The files an export would carry inside its page: how many, and their size together."""

    file_count: int
    file_bytes: int


def _notes_drawn_whole(
    root_ids: list[str], allowed_note_ids: set[str] | None, *, linked_note_ids: list[str],
) -> Iterator[str]:
    """Every note an export draws with its text, in the order the page shows them: the exported
    notes, the notes embedded in them with all their children (as exported_credential_counts
    walks them), then the linked notes it includes, with all of theirs."""
    # Taken from the end: the next note to draw is last.
    pending = [(linked_id, False) for linked_id in reversed(linked_note_ids)]
    pending.extend((root_id, True) for root_id in reversed(root_ids))
    visited: set[tuple[str, bool]] = set()
    while pending:
        visit = pending.pop()
        if visit in visited:
            continue
        visited.add(visit)
        note_id, in_scope = visit
        yield note_id
        children = [
            (child, in_scope) for child in note_store.get_children(note_id)
            if not in_scope or allowed_note_ids is None or child in allowed_note_ids
        ]
        embedded = [
            (reference.note_id, False) for reference in collect_active_reference_tokens(note_store.get_note(note_id).content)
            if reference.is_embed and note_store.has_note(reference.note_id)
        ]
        # A note's embeds are in its text, above the notes under it.
        pending.extend(reversed(children))
        pending.extend(reversed(embedded))


def _exported_note_ids(root_ids: list[str], allowed_note_ids: set[str] | None) -> set[str]:
    """The notes an export draws as notes of the page (a link to one goes to it)."""
    exported: set[str] = set()
    pending = list(root_ids)
    while pending:
        note_id = pending.pop()
        if note_id in exported:
            continue
        exported.add(note_id)
        pending.extend(
            child for child in note_store.get_children(note_id) if allowed_note_ids is None or child in allowed_note_ids
        )
    return exported


def _is_under_one_of(note_id: str, note_ids: dict[str, None]) -> bool:
    seen = {note_id}
    parent_id = note_store.get_note(note_id).parent_id
    while parent_id is not None:
        if parent_id in note_ids:
            return True
        if parent_id in seen:
            raise RuntimeError("Cycle in linked note ancestry")
        seen.add(parent_id)
        parent_id = note_store.get_note(parent_id).parent_id
    return False


def _linked_notes_outside(root_ids: list[str], allowed_note_ids: set[str] | None) -> list[str]:
    """The notes an export's links go to that it does not draw as its own, in the order the
    links are met (the links in the exported notes and in the notes embedded in them). A linked
    note under another linked note is left to it: it goes out once, with the notes above it."""
    exported = _exported_note_ids(root_ids, allowed_note_ids)
    linked: dict[str, None] = {}
    for note_id in _notes_drawn_whole(root_ids, allowed_note_ids, linked_note_ids=[]):
        for reference in collect_active_reference_tokens(note_store.get_note(note_id).content):
            if not reference.is_embed and reference.note_id not in exported and note_store.has_note(reference.note_id):
                linked[reference.note_id] = None
    outside = [note_id for note_id in linked if not _is_under_one_of(note_id, linked)]
    assert exported.isdisjoint(outside), "a note of the page is never also one of its linked notes"
    return outside


@dataclass(frozen=True, slots=True)
class ExportChoices:
    """What an export's dialog may offer besides passwords and files."""

    # The notes its links go to that are not in it: what "Include N Referenced Notes" would add.
    linked_note_count: int
    # The tag rules about the notes going out: what "Include N Tag Rules" would add, without the
    # linked notes and with them (metalist-html-exchange.md §1).
    rules: tuple[str, ...]
    rules_with_linked_notes: tuple[str, ...]


def exported_choices(
    *, search: str | None, sort_mode: str, date_filter: RootDateFilter | None, file_filter: str | None, is_untagged_view: bool,
    root_note_id: str | None,
) -> ExportChoices:
    root_ids, allowed_note_ids = resolve_export_scope(
        search=search, sort_mode=sort_mode, date_filter=date_filter, file_filter=file_filter, is_untagged_view=is_untagged_view,
        root_note_id=root_note_id,
    )
    linked_note_ids = _linked_notes_outside(root_ids, allowed_note_ids)
    rules = []
    for linked in ([], linked_note_ids):
        data_note_ids = exchange_note_ids(
            root_ids=root_ids, allowed_note_ids=allowed_note_ids, linked_note_ids=linked,
            drawn_whole=_notes_drawn_whole(root_ids, allowed_note_ids, linked_note_ids=linked),
        )
        rules.append(rules_about(data_note_ids))
    return ExportChoices(linked_note_count=len(linked_note_ids), rules=rules[0], rules_with_linked_notes=rules[1])


def _is_whole_in_the_page(*, is_embed: bool, thumbnail_kind: str, size_bytes: int) -> bool:
    """Whether the page already holds all of a file by drawing it: a picture shown as itself (the
    rule of _render_exported_notes_markup and embedded_references._render_static_file_body). A
    diagram's picture is not its scene, so a diagram is carried however it is drawn."""
    return is_embed and thumbnail_kind == "image" and size_bytes <= MAX_IN_MEMORY_FILE_BYTES


def exported_file_facts(
    *, search: str | None, sort_mode: str, date_filter: RootDateFilter | None, file_filter: str | None, is_untagged_view: bool,
    root_note_id: str | None, token: str, include_linked_notes: bool,
) -> CarriedFileFacts:
    """What an export's files would add to its page: every file some note shows as a card, and
    every diagram's scene, each once (with its linked notes included, theirs too). Worked out from
    the notes' references, without drawing the page."""
    if not isinstance(token, str) or token == "":
        raise TypeError("token must be a non-empty string")
    root_ids, allowed_note_ids = resolve_export_scope(
        search=search, sort_mode=sort_mode, date_filter=date_filter, file_filter=file_filter, is_untagged_view=is_untagged_view,
        root_note_id=root_note_id,
    )
    linked_note_ids: list[str] = []
    if include_linked_notes:
        linked_note_ids = _linked_notes_outside(root_ids, allowed_note_ids)
    size_of_carried: dict[str, int] = {}
    for note_id in _notes_drawn_whole(root_ids, allowed_note_ids, linked_note_ids=linked_note_ids):
        for reference in collect_active_reference_tokens(note_store.get_note(note_id).content):
            file_id = reference.note_id
            if file_id in size_of_carried or not file_registry.has_file(file_id):
                continue
            record = get_file_reference_record(file_id, token=token)
            if not _is_whole_in_the_page(is_embed=reference.is_embed, thumbnail_kind=record.thumbnail_kind, size_bytes=record.size_bytes):
                size_of_carried[file_id] = record.size_bytes
    return CarriedFileFacts(file_count=len(size_of_carried), file_bytes=sum(size_of_carried.values()))


def _open_while_editing(editing_note_id: str | None) -> frozenset[str]:
    """The notes MetaList shows open whatever their saved state: the note being
    edited and its ancestors."""
    if editing_note_id is None:
        return frozenset()
    open_ids = [editing_note_id]
    current = note_store.get_note(editing_note_id)
    while current.parent_id is not None:
        if current.parent_id in open_ids:
            raise RuntimeError("Cycle in editing note ancestry")
        open_ids.append(current.parent_id)
        current = note_store.get_note(current.parent_id)
    return frozenset(open_ids)


def _export_credentials(include_credentials: bool) -> CredentialDisplay:
    """Passwords and usernames as their text in an export the user included them in,
    hidden as the mask otherwise."""
    if include_credentials:
        return CredentialDisplay.SHOWN
    return CredentialDisplay.HIDDEN


def _render_exported_notes_markup(
    *, root_ids: list[str], allowed_note_ids: set[str] | None, linked_note_ids: list[str], token: str,
    collapsible: bool, open_note_ids: frozenset[str], credentials: CredentialDisplay, carries_files: bool,
    carries_data: bool,
) -> tuple[str, tuple[_ExportFileRecord, ...], dict[str, _ExportFileRecord]]:
    """The notes as the page draws them, and the files its cards name (none unless files are
    carried): every file drawn as a card, each once, in the order first met. The linked notes it
    includes follow the rest under a rule, each with all the notes under it."""
    if not isinstance(token, str) or token == "":
        raise TypeError("token must be a non-empty string")

    file_record_cache: dict[str, _ExportFileRecord] = {}

    def _get_file_record(file_id: str) -> object:
        if file_id not in file_record_cache:
            record = get_file_reference_record(file_id, token=token)
            thumbnail_kind = record.thumbnail_kind
            if not isinstance(thumbnail_kind, str) or thumbnail_kind == "":
                raise TypeError("file thumbnail_kind must be a non-empty string")

            export_data_url = ""
            export_image_id = ""
            sha256 = ""
            # An image too large to hold in memory exports as a file card.
            if thumbnail_kind == "image" and record.size_bytes <= MAX_IN_MEMORY_FILE_BYTES:
                downloaded = download_file(file_id, token)
                export_data_url = _build_file_data_url(
                    mime_type=downloaded.record.mime_type,
                    content_bytes=downloaded.content_bytes,
                )
                if carries_data:
                    # The picture's bytes are in the page once: the data names where and checks them.
                    export_image_id = f"{PICTURE_PLACE_PREFIX}{len(file_record_cache) + 1}"
                    sha256 = hashlib.sha256(downloaded.content_bytes).hexdigest()
            if thumbnail_kind == "excalidraw":
                # Exports show the light rendering; a diagram never rendered exports as a file card.
                preview = find_file_preview(file_id=file_id, variant="light", token=token)
                if preview is not None:
                    export_data_url = _build_file_data_url(
                        mime_type=preview.mime_type,
                        content_bytes=preview.content_bytes,
                    )

            export_block_id = ""
            if carries_files:
                export_block_id = f"{_CARRIED_BLOCK_PREFIX}{len(file_record_cache) + 1}"
            file_record_cache[file_id] = _ExportFileRecord(
                id=record.id,
                title=record.title,
                original_filename=record.original_filename,
                mime_type=record.mime_type,
                size_bytes=record.size_bytes,
                thumbnail_kind=thumbnail_kind,
                export_data_url=export_data_url,
                first_page_revision=record.first_page_revision,
                export_block_id=export_block_id,
                export_image_id=export_image_id,
                sha256=sha256,
            )
        return file_record_cache[file_id]

    embed_render_context = EmbedRenderContext(
        has_note=note_store.has_note,
        get_note=note_store.get_note,
        get_children=note_store.get_children,
        has_file=file_registry.has_file,
        get_file=_get_file_record,
        is_property_used=search_index.is_property_name_used,
        # Not a searched list: every note shows.
        is_shown_in_gallery=lambda gallery_note_id, note_id: True,
        static_collapse_arrows=collapsible,
    )

    parts: list[str] = []
    for root_id in root_ids:
        parts.append(
            _render_exported_note(
                note_id=root_id,
                allowed_note_ids=allowed_note_ids,
                embed_render_context=embed_render_context,
                collapsible=collapsible,
                open_note_ids=open_note_ids,
                credentials=credentials,
                drawn_above=frozenset(),
            )
        )
    if linked_note_ids:
        parts.extend((_LINKED_NOTES_RULE, _LINKED_NOTES_HEADING))
        # A linked note above a note of the page draws it again under itself: the page's own
        # stays the one its links go to.
        drawn_above = frozenset(_exported_note_ids(root_ids, allowed_note_ids))
        parts.extend(
            _render_exported_note(
                note_id=linked_id, allowed_note_ids=None, embed_render_context=embed_render_context, collapsible=collapsible,
                open_note_ids=open_note_ids, credentials=credentials, drawn_above=drawn_above,
            )
            for linked_id in linked_note_ids
        )
    markup = "\n".join(parts)
    # A picture drawn in the page got a block id too and names none: only the files the page names
    # (the cards' and the diagrams') are carried.
    named = set(_CARRIED_CARD_RE.findall(markup))
    carried = tuple(record for record in file_record_cache.values() if record.export_block_id in named)
    return markup, carried, dict(file_record_cache)


def _build_file_data_url(*, mime_type: str, content_bytes: bytes) -> str:
    if not isinstance(mime_type, str) or mime_type == "":
        raise TypeError("mime_type must be a non-empty string")
    if not isinstance(content_bytes, bytes):
        raise TypeError(f"content_bytes must be bytes, got {type(content_bytes)}")

    encoded = base64.b64encode(content_bytes).decode("ascii")
    return f"data:{mime_type};base64,{encoded}"


def _render_exported_note(*, note_id, allowed_note_ids, embed_render_context, collapsible, open_note_ids, credentials, drawn_above):
    pending = [(note_id, False)]
    visiting = set()
    rendered = {}
    # The file shows a note under its ancestors in it, as MetaList does: its links to their
    # sites show their text alone (docs/ui/content-formatting.md). The top note has none.
    sites_above = {note_id: frozenset()}
    while pending:
        current, finishing = pending.pop()
        children = [child for child in note_store.get_children(current) if allowed_note_ids is None or child in allowed_note_ids]
        if not finishing:
            if current in visiting:
                raise RuntimeError('Cycle in exported hierarchy')
            visiting.add(current)
            pending.append((current, True))
            pending.extend((child, False) for child in reversed(children))
            below_current = sites_above[current] | sites_linked_in(note_store.get_note(current).content)
            for child in children:
                sites_above[child] = below_current
            continue
        visiting.remove(current)
        with showing_sites_above(sites_above.pop(current)):
            rendered[current] = _render_exported_note_node(note_id=current, allowed_note_ids=allowed_note_ids, embed_render_context=embed_render_context, children_html_parts=[rendered.pop(child) for child in children], collapsible=collapsible, open_note_ids=open_note_ids, credentials=credentials, is_drawn_above=current in drawn_above)
    return rendered[note_id]


def _render_exported_note_node(
    *,
    children_html_parts: list[str],
    note_id: str,
    allowed_note_ids: set[str] | None,
    embed_render_context: EmbedRenderContext,
    collapsible: bool,
    open_note_ids: frozenset[str],
    credentials: CredentialDisplay,
    is_drawn_above: bool,
) -> str:
    record = note_store.get_note(note_id)
    record_content = record.content
    record_tags = record.tags
    if not isinstance(record_content, str):
        raise TypeError("note content must be a string")
    if not isinstance(record_tags, str):
        raise TypeError("note tags must be a string")

    rendered_content = _as_drawn_in_metalist(note_id=note_id, record=record, context=embed_render_context, rendered_content=strip_latex_source_attributes(render_note_content_with_embeds(
        note_id=note_id,
        content_html=record_content,
        tags=record_tags,
        context=embed_render_context,
        static_export=True,
        credentials=credentials,
    )))

    classes = ["note"]
    list_style = find_list_style(record_tags)
    if list_style == "bulleted":
        classes.append("list-bulleted")
    elif list_style == "numbered":
        classes.append("list-numbered")

    children_html = ""
    if children_html_parts:
        children_markup = "\n".join(children_html_parts)
        children_html = (
            "<div class=\"note-children\">\n"
            f"{children_markup}\n"
            "</div>"
        )

    # The page names each note once: a link goes to the note drawn first.
    id_attr = ""
    if not is_drawn_above:
        id_attr = f' id="note-{html.escape(note_id, quote=True)}"'
    class_attr = " ".join(classes)
    # The same notes get an arrow as in MetaList: those with children, or with
    # more than a first line. The first line is rendered ahead for collapsing.
    can_collapse = collapsible and (
        bool(children_html_parts)
        or is_content_collapsible(content_html=record_content, context=embed_render_context)
    )
    if not can_collapse:
        lines = [
            f'<article class="{class_attr}"{id_attr}>',
            '  <div class="note-content">',
            rendered_content,
            "  </div>",
        ]
    else:
        collapsed_content = _as_drawn_in_metalist(note_id=note_id, record=record, context=embed_render_context, rendered_content=strip_latex_source_attributes(render_collapsed_note_content_with_embeds(
            note_id=note_id,
            content_html=record_content,
            tags=record_tags,
            context=embed_render_context,
            static_export=True,
            credentials=credentials,
            is_embedded=False,
        )))
        # It starts as MetaList shows it: a note that is only a reference folds as its source.
        shown_state_id = resolve_held_source(
            note_id, has_note=embed_render_context.has_note,
            content_of=lambda held_id: embed_render_context.get_note(held_id).content,
        )
        starts_collapsed = (
            note_id not in open_note_ids and bool(embed_render_context.get_note(shown_state_id).is_collapsed)
        )
        expanded_attr, toggle_label = _ARROW_STATES[starts_collapsed]
        if starts_collapsed:
            class_attr = f"{class_attr} collapsed"
        lines = [
            f'<article class="{class_attr}"{id_attr} data-can-collapse="true">',
            f'  <button type="button" class="note-collapse-toggle" aria-expanded="{expanded_attr}" aria-label="{toggle_label}"></button>',
            '  <div class="note-content">',
            rendered_content,
            "  </div>",
            '  <div class="note-content note-content-collapsed">',
            collapsed_content,
            "  </div>",
        ]
    if children_html != "":
        lines.append(children_html)
    lines.append("</article>")
    return "\n".join(lines)


def _as_drawn_in_metalist(*, note_id: str, record, context: EmbedRenderContext, rendered_content: str) -> str:
    """A note's content with the wrapper MetaList's view gives it: a holder (a note
    that is only a reference) is tinted and its embed has no panel of its own.
    There is no Referenced by badge: a file has no Referenced by view to open. Like the
    view, it is sanitized last (rendered_html.py), allowing the file's inline images."""
    return sanitize_exported_html(decorate_note_references(
        note_id=note_id, content_html=record.content, tags=record.tags,
        rendered_content=rendered_content, context=context, referrer_count=0,
    ))


# The export's script keeps fold arrows on their first lines with MetaList's own code
# (fold-arrow-alignment-service.js): one module, its `export`s dropped, in the file's one script.
_EXPORT_KEYWORD_RE = re.compile(r"^export (?=function |const )", re.MULTILINE)
# Its own scope: the page's global scope keeps no names that a second load of the file
# into the same window (document.open) would declare again.
_FOLD_ARROW_START = "\nwatchFoldArrows(document.getElementById('notes-container'));\n})();\n"


@lru_cache(maxsize=1)
def _load_fold_arrow_script() -> str:
    script_path = (
        Path(__file__).resolve().parent.parent / "static" / "js" / "modules" / "mode-manager" / "services"
        / "fold-arrow-alignment-service.js"
    )
    if not script_path.is_file():
        raise FileNotFoundError(f"MetaList fold arrow script missing at {script_path}")
    source = script_path.read_text(encoding="utf-8")
    if "import " in source:
        raise ValueError("The export inlines fold-arrow-alignment-service.js, which must import nothing")
    return "\n(function () {\n" + _EXPORT_KEYWORD_RE.sub("", source) + _FOLD_ARROW_START


@lru_cache(maxsize=1)
def _load_export_stylesheet() -> str:
    css_path = Path(__file__).resolve().parent.parent / "static" / "css" / "main.css"
    if not css_path.is_file():
        raise FileNotFoundError(f"MetaList stylesheet missing at {css_path}")
    return css_path.read_text(encoding="utf-8") + "\n" + _EXPORT_STYLE_OVERRIDES
