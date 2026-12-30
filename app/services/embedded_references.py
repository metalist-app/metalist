from __future__ import annotations

from app.services.credential_display import CredentialDisplay
from app.utils.byte_sizes import MIB
from app.utils.first_clause import first_clause
import html
from contextvars import ContextVar
import re
from pathlib import PurePath
from dataclasses import dataclass
from html.parser import HTMLParser
from itertools import islice
from typing import Callable, FrozenSet, Iterator, List, Optional, Tuple

from app.services.content_formatting import CREDENTIAL_MASK
from app.services.content_formatting import find_global_credential_tag
from app.services.content_formatting import text_shown_without_passwords
from app.services.content_formatting import render_credential_link_row
from app.services.content_formatting import format_note_content_for_view
from app.services.content_formatting import has_scoped_footnotes
from app.services.content_formatting import is_markdown_note
from app.services.content_formatting import kept_from_markdown
from app.services.content_formatting import render_standalone_link_title_html
from app.services.content_formatting import showing_sites_above
from app.services.content_formatting import sites_linked_in
from app.services.content_formatting import sites_shown_above
from app.services.file_view import (
    NO_VIEW, PREVIEW_CODE, PREVIEW_DATA, PREVIEW_TEXT, STATUS_READY, VIEW_EMAIL, build_file_view, preview_kind_of,
    text_file_badge, view_kind_of,
)
from app.services.file_registry import file_registry
from app.security.rendered_html import sanitize_rendered_html
from app.services.email_cards import email_card_name
from app.services.email_files import email_badge, is_email_file
from app.services.inline_image_occurrences import annotate_inline_image_occurrences
from app.services.subtree_stats import render_subtree_stats_footer
from app.services.note_gallery import every_note_shown, collect_gallery_items, gallery_kinds, render_gallery
from app.services.search_links import SearchLink, parse_search_link, render_search_link
from app.services.search_embeds import search_runner
from app.services.input_errors import InputRejected
from app.services.remote_image_proxy import (
    remote_image_proxy_registry,
    rewrite_remote_image_sources_for_proxy,
)
from app.security.sensitive_cache import sensitive_lru_cache
from app.utils.text_utils import strip_html


_HTML_TOKEN_SPLIT_RE = re.compile(r"(<[^>]+>)")
# An embedded note's arrow, by whether it is collapsed: (aria-expanded, label).
_EMBED_ARROW_STATES = {True: ("false", "Expand note"), False: ("true", "Collapse note")}
# An embedded note's classes, by whether it is the embed's root.
_EMBED_NODE_CLASSES = {True: "note-embed-node note-embed-root", False: "note-embed-node"}
# An embedded note showing a gallery (@gallery with pictures under it).
_EMBED_GALLERY_CLASS = "note-embed-gallery"
# The first line of a folded gallery inside an embed, above its row of pictures.
_EMBED_GALLERY_FIRST_LINE_CLASS = "note-embed-gallery-first-line"
# Editors write "first line<div>second line</div>", so a block's opening tag also ends a line.
_FIRST_LINE_BOUNDARY_RE = re.compile(
    r"(?i)<br\s*/?>|</?(?:div|p|li|h[1-6]|pre|blockquote|ul|ol|table|tr|td|th|section|article|header|footer)\b[^>]*>\s*|\n"
)
_TEXT_LINE_SPLIT_RE = re.compile(r"(\r\n|\r|\n)")
_HTML_TAG_NAME_RE = re.compile(r"^<\s*/?\s*([a-zA-Z][a-zA-Z0-9:-]*)")
_HTML_CLOSING_TAG_NAME_RE = re.compile(r"^<\s*/\s*([a-zA-Z][a-zA-Z0-9:-]*)")
_COLLAPSED_PREVIEW_BLOCK_TAGS = {
    "article",
    "blockquote",
    "div",
    "footer",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "header",
    "li",
    "main",
    "ol",
    "p",
    "pre",
    "section",
    "table",
    "tbody",
    "td",
    "tfoot",
    "th",
    "thead",
    "tr",
    "ul",
}
_COLLAPSED_PREVIEW_MEDIA_TAGS = {
    "audio",
    "canvas",
    "embed",
    "iframe",
    "img",
    "math",
    "object",
    "svg",
    "video",
}
# What a link to a note with no text reads.
EMPTY_NOTE_PREVIEW = "(empty note)"
_REFERENCE_TOKEN_RE = re.compile(r"!?\[\[[^\[\]\n]+\]\]")
_INLINE_IMG_TAG_RE = re.compile(r"<img\b(?:[^>\"']|\"[^\"]*\"|'[^']*')*>", re.IGNORECASE)
# File kinds that collapse to a thumbnail, in a collapsed note and in a compact reference to it.
_THUMBNAIL_FILE_KINDS = frozenset({"image", "excalidraw"})
_UUID_REFERENCE_ID_RE = re.compile(
    r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"
)
_WHITESPACE_RE = re.compile(r"\s+")
_LINK_OPEN = "[["
_EMBED_OPEN = "![["
_REFERENCE_CLOSE = "]]"
# Between a reference's UUID and its link text: [[UUID|shown text]].
_LINK_TEXT_SEPARATOR = "|"
# Between a reference's UUID and the text it leads to in the note: [[UUID#text in the note]].
_SECTION_SEPARATOR = "#"
# Between a note's first line and the text a link leads to in it, as the link reads.
_SECTION_LABEL_SEPARATOR = " > "
# The first meaningful fragment, plus a second one to tell whether more follow.
_PREVIEW_HEAD_FRAGMENT_COUNT = 2


@dataclass(frozen=True, slots=True)
class EmbedRenderContext:
    has_note: Callable[[str], bool]
    get_note: Callable[[str], object]
    get_children: Callable[[Optional[str]], List[str]]
    has_file: Callable[[str], bool]
    get_file: Callable[[str], object]
    # Whether some note in the vault gives a property (casefolded) a value: a stats
    # figure for a property used nowhere shows a dash (subtree_stats.py).
    is_property_used: Callable[[str], bool]
    # Whether a gallery (its note first) shows a note under it: under a search, the notes the
    # search shows, its matches and their ancestors (docs/future-plans/gallery.md, decision 8), the
    # gallery's own meta tags left out of it (snapshot.search_for_gallery_pictures). Every note
    # shows outside a search.
    is_shown_in_gallery: Callable[[str, str], bool]
    # A downloaded export: the notes in an embed get MetaList's arrows and start
    # as saved, and carry their first line and their full content, so the file
    # can fold them. False for the live view (it folds through the server) and
    # for prints (always fully expanded, no arrows).
    static_collapse_arrows: bool


@dataclass(frozen=True, slots=True)
class ReferenceToken:
    note_id: str
    start: int
    end: int
    is_embed: bool
    occurrence_index: int
    # The text after the first |, shown instead of the target's first line; None
    # with no |. An embed's is unused (docs/ui/references.md, "Link text").
    link_text: Optional[str]
    # The text after # that the link leads to inside its note; '' for the whole note
    # (docs/ui/references.md, "Links to a place in a note").
    section: str


@dataclass(frozen=True, slots=True)
class ReferenceTarget:
    note_id: str
    link_text: Optional[str]
    section: str


def parse_reference_inner(inner: str) -> Optional[ReferenceTarget]:
    """What is written between [[ and ]]: a UUID, then optionally | and link text
    (agreed 2026-10-27, docs/ui/references.md, "Link text"). The text runs to the
    ]], further | included; it holds no bracket or line break and is not empty.
    None when it is not a reference."""
    place, separator, link_text = inner.partition(_LINK_TEXT_SEPARATOR)
    # A place in the note: [[UUID#text in it]] (the maintainer, 2026-11-21). The text runs to
    # the | or the ]]; with none after the #, the link is to the whole note.
    note_id, _section_mark, section = place.partition(_SECTION_SEPARATOR)
    note_id = note_id.strip()
    section = html.unescape(section).strip()
    if not _is_valid_embed_note_id(note_id):
        return None
    if separator == "":
        return ReferenceTarget(note_id=note_id, link_text=None, section=section)
    if link_text.strip() == "" or any(character in link_text for character in "[]\n"):
        return None
    return ReferenceTarget(note_id=note_id, link_text=link_text, section=section)


class _FootnoteReferencePreview(HTMLParser):
    """Keep source citation superscripts, with no nested links or buttons."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.output: list[str] = []
        self.marker_open = False
        self.in_references = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "section" and any(
            name == "class" and value is not None and "meta-footnote-references" in value.split()
            for name, value in attrs
        ):
            self.in_references = True
        if tag == "sup" and any(
            name == "class" and value is not None and "meta-footnote-marker" in value.split()
            for name, value in attrs
        ):
            assert not self.marker_open
            self.marker_open = True
            self.output.append('<sup class="ai-chat-citation-marker meta-footnote-marker">')

    def handle_endtag(self, tag: str) -> None:
        if tag == "sup" and self.marker_open:
            self.output.append("</sup>")
            self.marker_open = False

    def handle_data(self, data: str) -> None:
        if not self.in_references:
            self.output.append(html.escape(_REFERENCE_TOKEN_RE.sub(_strip_reference_token_if_uuid, data)))


# Inline formatting a link's text keeps from its note's drawn first line; anything else
# (colours, headings, blocks, links, buttons) gives only its text, in the link's colour.
_LINK_TEXT_TAGS = frozenset({"strong", "b", "em", "i", "u", "s", "del", "sup", "sub", "mark"})
# Elements that end a line: in a link's text, a space.
_LINK_TEXT_BREAKS = frozenset({"br", "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "li", "tr", "td", "th"})
_MATH_TAG = "math"


class _LinkTextDrawing(HTMLParser):
    """A note's drawn first line made fit to sit inside its link: formulas (MathML) kept
    whole and shown inline, inline formatting kept bare, everything else its text."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.output: list[str] = []
        self.math_depth = 0
        self.has_drawing = False
        # A web link drawn in the line (its fetched title): links to it keep their own rules.
        self.has_web_link = False

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag == "a":
            self.has_web_link = True
        if tag == _MATH_TAG or self.math_depth > 0:
            self.math_depth += 1
            self.has_drawing = True
            kept = [(name, value) for name, value in attrs if name != "display" or tag != _MATH_TAG]
            if tag == _MATH_TAG:
                kept.append(("display", "inline"))
            assert all(value is not None for _name, value in kept), "MathML attributes carry values"
            attributes = "".join(f' {name}="{html.escape(str(value), quote=True)}"' for name, value in kept)
            self.output.append(f"<{tag}{attributes}>")
            return
        if tag in _LINK_TEXT_TAGS:
            self.has_drawing = True
            self.output.append(f"<{tag}>")
        elif tag in _LINK_TEXT_BREAKS:
            self.output.append(" ")

    def handle_endtag(self, tag: str) -> None:
        if self.math_depth > 0:
            self.math_depth -= 1
            self.output.append(f"</{tag}>")
            return
        if tag in _LINK_TEXT_TAGS:
            self.output.append(f"</{tag}>")
        elif tag in _LINK_TEXT_BREAKS:
            self.output.append(" ")

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if self.math_depth > 0:
            self.output.append(f"<{tag}/>")
        elif tag in _LINK_TEXT_BREAKS:
            self.output.append(" ")

    def handle_data(self, data: str) -> None:
        if self.math_depth > 0:
            self.output.append(html.escape(data, quote=False))
            return
        self.output.append(html.escape(_REFERENCE_TOKEN_RE.sub(_strip_reference_token_if_uuid, data), quote=False))

    def drawn_html(self) -> str:
        return _WHITESPACE_RE.sub(" ", "".join(self.output)).strip()


def _drawn_link_text_or_none(*, record: object, context: EmbedRenderContext, credentials: CredentialDisplay) -> str | None:
    """A link's text as its note's folded first line draws it (agreed 2026-10-29), or None
    when drawing changes nothing (its plain text says it all). Drawing can change the text
    with no formatting left: a Markdown heading `# Trip plan` draws as `Trip plan`."""
    content_html = getattr(record, "content")
    tags = getattr(record, "tags")
    first_line = _first_shown_line(extract_collapsed_preview_source_html(content_html), context=context)
    drawing = _link_text_drawing(format_note_content_for_view(content_html=first_line, tags=tags, credentials=credentials))
    if drawing.has_drawing:
        return drawing.drawn_html()
    if drawing.has_web_link or drawing.drawn_html() == _link_text_drawing(first_line).drawn_html():
        return None
    return drawing.drawn_html()


def _link_text_drawing(fragment_html: str) -> _LinkTextDrawing:
    drawing = _LinkTextDrawing()
    drawing.feed(fragment_html)
    drawing.close()
    assert drawing.math_depth == 0, "a drawn first line closes its formulas"
    return drawing


class _ImageSourceParser(HTMLParser):
    """The src of the first <img> in a fragment of stored note HTML."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.source: Optional[str] = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != "img" or self.source is not None:
            return
        for name, value in attrs:
            if name == "src" and value is not None:
                self.source = value


def collect_reference_tokens_from_html(content_html: str) -> List[ReferenceToken]:
    if not isinstance(content_html, str):
        raise TypeError("content_html must be a string")
    if _LINK_OPEN not in content_html:
        return []

    parts = _HTML_TOKEN_SPLIT_RE.split(content_html)
    tokens: List[ReferenceToken] = []
    text_offset = 0
    occurrence_index = 0
    for part in parts:
        if _is_html_segment(part):
            text_offset += len(part)
            continue
        part_tokens = _collect_reference_tokens_in_text(
            text=part,
            text_offset=text_offset,
            occurrence_start=occurrence_index,
        )
        tokens.extend(part_tokens)
        occurrence_index += len(part_tokens)
        text_offset += len(part)
    return tokens


def collect_active_reference_tokens(content_html: str) -> List[ReferenceToken]:
    """The note references the renderer shows: every [[note id]] and ![[note id]].

    A [[...]] holding exactly a note id is a link even in a note whose tag bar
    has a [[...]] formatting wrapper (docs/ui/references.md).
    """
    if _LINK_OPEN not in content_html:
        return []
    return collect_reference_tokens_from_html(content_html)


def render_note_content_with_embeds(
    *,
    note_id: str,
    content_html: str,
    tags: str,
    context: EmbedRenderContext,
    static_export: bool,
    credentials: CredentialDisplay,
) -> str:
    rendered_content = _render_note_content_with_embeds(
        note_id=note_id,
        content_html=content_html,
        tags=tags,
        context=context,
        static_export=static_export,
        credentials=credentials,
        folds_embeds=False,
        is_held=sole_embed_token(content_html) is not None,
    )
    # Totals of the subtree (@stats, @sum=…) and the gallery (@gallery) under the note's own
    # text; a folded note renders without them (render_collapsed_note_content_with_embeds).
    return (
        rendered_content
        + render_subtree_stats_footer(note_id=note_id, tags=tags, context=context)
        + _render_note_gallery(note_id=note_id, tags=tags, context=context, static_export=static_export, is_embedded=False)
    )


_PDF_THUMBNAIL_KIND = "pdf"
_IMAGE_THUMBNAIL_KIND = "image"
# The picture a PDF tile loads (file-image-preview-service.js): its first page, not the PDF.
FIRST_PAGE_PICTURE_SOURCE = "first-page"


def _render_pdf_tile(*, record: object, file_id: str, static_export: bool) -> str:
    """A PDF in a gallery: its first page once drawn (pdf_first_pages.py), else its badge and name.
    An export has no first pages: it shows the badge."""
    first_page_revision = getattr(record, "first_page_revision")
    assert isinstance(first_page_revision, int) and first_page_revision >= 0
    escaped_file_id = html.escape(file_id, quote=True)
    escaped_title = html.escape(getattr(record, "title"), quote=True)
    if first_page_revision > 0 and not static_export:
        return (
            f'<div class="note-file-image-embed" data-file-ref-id="{escaped_file_id}" '
            f'data-picture-source="{FIRST_PAGE_PICTURE_SOURCE}" data-preview-state="idle">'
            '<div class="note-file-image-preview-frame">'
            f'<img class="note-file-image-preview" data-file-ref-id="{escaped_file_id}" alt="{escaped_title}" loading="lazy" decoding="async" hidden />'
            '<div class="note-file-image-preview-placeholder note-loading-placeholder"></div>'
            "</div>"
            "</div>"
        )
    return (
        '<span class="meta-gallery-file">'
        f'<span class="note-file-reference-badge">{html.escape(_format_thumbnail_badge(_PDF_THUMBNAIL_KIND))}</span>'
        f'<span class="meta-gallery-file-name">{escaped_title}</span>'
        "</span>"
    )


# The kinds of file a gallery shows by a picture of its own.
_TILE_PICTURE_KINDS = frozenset({_IMAGE_THUMBNAIL_KIND, "excalidraw"})
# The kinds a tile draws the top of, as the viewer draws the whole file: Markdown and other text,
# code and data (file_view.py). A Word document or a web page is read whole to be drawn: its
# tile is its badge and name.
_TILE_DOCUMENT_KINDS = frozenset({PREVIEW_TEXT, PREVIEW_CODE, PREVIEW_DATA})
# How much of a file's start a tile draws: about a page, cut after its last whole line.
_TILE_DOCUMENT_BYTES = 6000
_LINE_END = b"\n"
# A tile is a button: nothing in the drawn document may be one (a browser ends the tile at a
# button inside it, and what follows spills out as tiles of its own).
_BUTTON_TAG_RE = re.compile(r"<(/?)button\b", re.IGNORECASE)
_AS_SPAN = r"<\1span"


def _render_file_tile(record: object) -> str:
    """A file with no picture of its own, in a gallery: its badge and name."""
    title = getattr(record, "title")
    original_filename = getattr(record, "original_filename")
    thumbnail_kind = getattr(record, "thumbnail_kind")
    assert all(isinstance(value, str) and value != "" for value in (title, original_filename, thumbnail_kind))
    badge = _format_file_badge(thumbnail_kind=thumbnail_kind, original_filename=original_filename)
    return (
        '<span class="meta-gallery-file">'
        f'<span class="note-file-reference-badge">{html.escape(badge)}</span>'
        f'<span class="meta-gallery-file-name">{html.escape(title)}</span>'
        "</span>"
    )


def _render_document_tile(*, record: object, file_id: str, context: EmbedRenderContext) -> str:
    """A Markdown, text, code or data file in a gallery: the top of the file drawn as the viewer
    draws it, shrunk to a page (the maintainer, 2026-11-18: a Markdown file's card, with its Open
    and Download, took three tiles). Any other file, or one too large to read: its badge and name."""
    original_filename = getattr(record, "original_filename")
    mime_type = getattr(record, "mime_type")
    assert isinstance(original_filename, str) and isinstance(mime_type, str)
    is_drawn = preview_kind_of(original_filename) in _TILE_DOCUMENT_KINDS and not is_email_file(
        mime_type=mime_type, original_filename=original_filename,
    )
    if not is_drawn:
        return _render_file_tile(record)
    stored = file_registry.read_stored_file(file_id)
    if stored is None:
        return _render_file_tile(record)
    start = getattr(stored, "content_bytes")[:_TILE_DOCUMENT_BYTES]
    if len(start) == _TILE_DOCUMENT_BYTES and _LINE_END in start:
        start = start[: start.rindex(_LINE_END)]
    view = build_file_view(original_filename=original_filename, content_bytes=start)
    if view.status != STATUS_READY:
        return _render_file_tile(record)
    drawn = sanitize_rendered_html(render_note_content_with_embeds(
        note_id=file_id, content_html=view.content_html, tags=view.render_tag, context=context,
        static_export=False, credentials=CredentialDisplay.HIDDEN,
    ))
    return f'<span class="meta-gallery-document" aria-hidden="true">{_BUTTON_TAG_RE.sub(_AS_SPAN, drawn)}</span>'


def _render_note_gallery(*, note_id: str, tags: str, context: EmbedRenderContext, static_export: bool, is_embedded: bool) -> str:
    kinds = gallery_kinds(tags)
    if kinds is None:
        return ""
    # In the list a search narrows the gallery to the notes it shows; an embed shows its source
    # whole whatever the search, so its gallery holds every picture, as its outline holds every
    # child (the maintainer, 2026-11-19: an embedded gallery showed an outline, never its grid).
    is_shown = context.is_shown_in_gallery
    if is_embedded:
        is_shown = every_note_shown
    items = collect_gallery_items(
        note_id=note_id, kinds=kinds, context=context, is_shown=is_shown,
        file_ids_in=lambda content_html: [(token.start, token.note_id) for token in collect_active_reference_tokens(content_html)],
        first_line_of=extract_collapsed_preview_source_html,
    )

    def tile_body(file_id: str) -> str:
        record = context.get_file(file_id)
        thumbnail_kind = getattr(record, "thumbnail_kind")
        if thumbnail_kind == _PDF_THUMBNAIL_KIND:
            return _render_pdf_tile(record=record, file_id=file_id, static_export=static_export)
        if thumbnail_kind == _IMAGE_THUMBNAIL_KIND and not static_export:
            # A tile has a size of its own: the picture's need not be read.
            return _render_picture(file_id=file_id, title=getattr(record, "title"), size_attribute="")
        if thumbnail_kind in _TILE_PICTURE_KINDS:
            return _render_file_embed_body(record=record, reference_note_id=file_id, static_export=static_export)
        # Any other file's card holds buttons (Open, Download), which a tile cannot.
        if static_export:
            return _render_file_tile(record)
        return _render_document_tile(record=record, file_id=file_id, context=context)

    def view_kind(file_id: str) -> str:
        return view_kind_of(getattr(context.get_file(file_id), "original_filename"))

    def written_picture(source: str) -> str:
        image = f'<img class="meta-gallery-written-image" src="{html.escape(source, quote=True)}" alt="" loading="lazy" decoding="async" />'
        if static_export:
            return image
        return rewrite_remote_image_sources_for_proxy(content_html=image, registry=remote_image_proxy_registry)

    return render_gallery(items=items, tile_body=tile_body, view_kind=view_kind, written_picture=written_picture)


def _render_note_content_with_embeds(
    *,
    note_id: str,
    content_html: str,
    tags: str,
    context: EmbedRenderContext,
    static_export: bool,
    credentials: CredentialDisplay,
    folds_embeds: bool,
    is_held: bool,
) -> str:
    if not isinstance(note_id, str) or note_id == "":
        raise TypeError("note_id must be a non-empty string")
    if not isinstance(content_html, str):
        raise TypeError("content_html must be a string")
    if not isinstance(tags, str):
        raise TypeError("tags must be a string")
    if not isinstance(static_export, bool):
        raise TypeError("static_export must be a bool")
    if not isinstance(credentials, CredentialDisplay):
        raise TypeError(f"credentials must be a CredentialDisplay, got {type(credentials)}")
    if not isinstance(folds_embeds, bool):
        raise TypeError("folds_embeds must be a bool")

    annotated_content = content_html
    if not static_export:
        annotated_content = annotate_inline_image_occurrences(content_html)
    content_with_embeds = _replace_reference_tokens_in_html(
        host_note_id=note_id,
        content_html=annotated_content,
        tags=tags,
        context=context,
        ancestry=(note_id,),
        static_export=static_export,
        credentials=credentials,
        folds_embeds=folds_embeds,
        is_held=is_held,
        # A Markdown note draws its text from plain source: its references are carried
        # through the Markdown pass and drawn after it (docs/ui/content-formatting.md).
        keeps_from_markdown=is_markdown_note(tags),
    )
    rendered_content = format_note_content_for_view(
        content_html=content_with_embeds,
        tags=tags,
        credentials=credentials,
    )
    if static_export:
        return rendered_content
    return rewrite_remote_image_sources_for_proxy(
        content_html=rendered_content,
        registry=remote_image_proxy_registry,
    )


# A Markdown footnote's marks: [^label] (defined on a later line) and ^[inline text].
_MARKDOWN_FOOTNOTE_MARKS = ("[^", "^[")


def _has_markdown_footnotes(*, content_html: str, tags: str) -> bool:
    return is_markdown_note(tags) and any(mark in content_html for mark in _MARKDOWN_FOOTNOTE_MARKS)


# The drawing of a note that starts with a diagram: @mermaid, a ((@mermaid)) region or a fence.
_STARTS_WITH_MERMAID_RE = re.compile(r'^\s*(?:<div>\s*)?(?:<div class="meta-mermaid"|<div class="meta-markdown"[^>]*>\s*<pre class="meta-mermaid-source")')
_MERMAID_WORD = "mermaid"


def _opens_with_mermaid_diagram(*, content_html: str, first_line_html: str, tags: str, credentials: CredentialDisplay) -> bool:
    if _MERMAID_WORD not in tags.casefold() and _MERMAID_WORD not in first_line_html.casefold():
        return False
    return _STARTS_WITH_MERMAID_RE.match(format_note_content_for_view(content_html=content_html, tags=tags, credentials=credentials)) is not None


def render_collapsed_note_content_with_embeds(
    *,
    note_id: str,
    content_html: str,
    tags: str,
    context: EmbedRenderContext,
    static_export: bool,
    credentials: CredentialDisplay,
    is_embedded: bool,
) -> str:
    preview_source_html = _first_shown_line(extract_collapsed_preview_source_html(content_html), context=context)
    if has_scoped_footnotes(tags) or _has_markdown_footnotes(content_html=content_html, tags=tags):
        # Footnotes on later source lines can attach markers to the first line.
        preview_source_html = content_html
    if _opens_with_mermaid_diagram(content_html=content_html, first_line_html=preview_source_html, tags=tags, credentials=credentials):
        # Drawn from its first line alone, a diagram is empty. main.css folds what follows it away.
        preview_source_html = content_html
    rendered_first_line = _render_note_content_with_embeds(
        note_id=note_id,
        content_html=preview_source_html,
        tags=tags,
        context=context,
        static_export=static_export,
        credentials=credentials,
        folds_embeds=True,
        # Whether the note is only its embed, not whether its first line is.
        is_held=sole_embed_token(content_html) is not None,
    )
    # A folded gallery shows one row of its pictures under its first line (main.css).
    gallery_html = _render_note_gallery(
        note_id=note_id, tags=tags, context=context, static_export=static_export, is_embedded=is_embedded,
    )
    if is_embedded and gallery_html != "":
        # A folded note in an embed is cut to one line by its box (main.css); with a row of
        # pictures under it, the line alone is cut.
        return f'<div class="{_EMBED_GALLERY_FIRST_LINE_CLASS}">{rendered_first_line}</div>{gallery_html}'
    return rendered_first_line + gallery_html


def _shown_note_embeds(preview_source_html: str, context: EmbedRenderContext) -> List[ReferenceToken]:
    return [
        token for token in collect_active_reference_tokens(preview_source_html)
        if token.is_embed and context.has_note(token.note_id)
    ]


def _first_shown_line(preview_source_html: str, *, context: EmbedRenderContext) -> str:
    """A note's first line as it is shown. An embed of a note always starts a line
    of its own and stays an embed (only the ! makes one; docs/ui/references.md):
    text before the first embed is the first line; with none, the embed is."""
    embeds = _shown_note_embeds(preview_source_html, context)
    if not embeds:
        return preview_source_html
    first = embeds[0]
    before = preview_source_html[:first.start]
    if _fragment_has_collapsed_preview_content([before]):
        return _closed_html(before)
    return _closed_html(preview_source_html[:first.end])


# Elements that never have content, so never close.
_VOID_ELEMENTS = frozenset({
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
})


class _OpenTags(HTMLParser):
    """The elements still open at the end of a cut piece of HTML."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=False)
        self.open: List[str] = []

    def handle_starttag(self, tag: str, attrs: List[Tuple[str, Optional[str]]]) -> None:
        if tag not in _VOID_ELEMENTS:
            self.open.append(tag)

    def handle_endtag(self, tag: str) -> None:
        if tag in self.open:
            del self.open[len(self.open) - 1 - self.open[::-1].index(tag):]


def _closed_html(cut_html: str) -> str:
    parser = _OpenTags()
    parser.feed(cut_html)
    parser.close()
    return cut_html + "".join(f"</{tag}>" for tag in reversed(parser.open))


def _iter_collapsed_preview_meaningful_fragments(content_html: str) -> Iterator[str]:
    if not isinstance(content_html, str):
        raise TypeError("content_html must be a string")
    if content_html == "":
        return

    fragment_parts: List[str] = []
    for part in _HTML_TOKEN_SPLIT_RE.split(content_html):
        if part == "":
            continue
        if _is_html_segment(part):
            # Editors write "first line<div>second line</div>": a block opening after content
            # starts a new line, just as a block closing ends one.
            if _is_collapsed_preview_block_opening_tag(part) and _fragment_has_collapsed_preview_content(fragment_parts):
                yield "".join(fragment_parts).strip()
                fragment_parts = []
            fragment_parts.append(part)
            if _is_collapsed_preview_line_boundary_tag(part):
                if _fragment_has_collapsed_preview_content(fragment_parts):
                    yield "".join(fragment_parts).strip()
                fragment_parts = []
            continue

        for text_part in _TEXT_LINE_SPLIT_RE.split(part):
            if text_part == "":
                continue
            if _TEXT_LINE_SPLIT_RE.fullmatch(text_part):
                if _fragment_has_collapsed_preview_content(fragment_parts):
                    yield "".join(fragment_parts).strip()
                fragment_parts = []
                continue
            fragment_parts.append(text_part)

    if _fragment_has_collapsed_preview_content(fragment_parts):
        yield "".join(fragment_parts).strip()


_COLLAPSED_PREVIEW_MEMO_ENTRIES = 8192
_COLLAPSED_PREVIEW_MEMO_MIB = 32


@sensitive_lru_cache(name="collapsed_preview", maxsize=_COLLAPSED_PREVIEW_MEMO_ENTRIES, max_bytes=_COLLAPSED_PREVIEW_MEMO_MIB * MIB)
def _collapsed_preview_head(content_html: str) -> Tuple[str, bool]:
    """First meaningful fragment and whether another follows.

    Pure in the content string; a view asks for this several times per note,
    so it is cached and stops scanning once a second fragment is known.
    """
    head = tuple(islice(_iter_collapsed_preview_meaningful_fragments(content_html), _PREVIEW_HEAD_FRAGMENT_COUNT))
    if not head:
        return "", False
    return head[0], len(head) > 1


def collapsed_preview_head(content_html: str) -> Tuple[str, bool]:
    return _collapsed_preview_head(content_html)


def extract_collapsed_preview_source_html(content_html: str) -> str:
    return _collapsed_preview_head(content_html)[0]


def preview_html_has_media(preview_source_html: str) -> bool:
    if preview_source_html == "":
        return False
    return _fragment_has_media_tag(preview_source_html)


def preview_html_has_image_file_embed(*, preview_source_html: str, context: EmbedRenderContext) -> bool:
    if preview_source_html == "":
        return False
    tokens = collect_reference_tokens_from_html(preview_source_html)
    for token in tokens:
        if not token.is_embed:
            continue
        if not context.has_file(token.note_id):
            continue
        record = context.get_file(token.note_id)
        thumbnail_kind = getattr(record, "thumbnail_kind")
        if not isinstance(thumbnail_kind, str):
            raise TypeError("file thumbnail_kind must be a string")
        if thumbnail_kind in {"image", "excalidraw"}:
            return True
    return False


# The editor's own wrappers around a line; they add nothing visible.
_EDITOR_WRAPPER_TAG_RE = re.compile(r"</?(?:div|p|span|b|strong|i|em|u|s)\b[^>]*>", re.IGNORECASE)
# A line break right after text, ending its block: the editor's placeholder,
# not a new line.
_TRAILING_BLOCK_BREAK_RE = re.compile(r"(?<=[^>\s])\s*<br\s*/?>(?=\s*</(?:div|p)>)", re.IGNORECASE)
# Stands in for the reference while checking what else the note holds.
_SOLE_REFERENCE_MARK = "\x00"
# Characters with no width, unseen in the editor (a zero-width space left by ⌘B
# with nothing selected, a pasted byte-order mark): they are not content.
_INVISIBLE_CHARACTERS_RE = re.compile("[\u200b-\u200d\u2060\ufeff]")


def sole_reference_token(content_html: str) -> Optional[ReferenceToken]:
    """The reference that is a note's whole content, or None.

    A note reference that is its note's only content shows that note in place
    (an embed) when written ![[...]] (sole_embed_token); a link to a note that is
    only a reference reads as that reference's source.
    """
    tokens = collect_active_reference_tokens(content_html)
    if len(tokens) != 1:
        return None
    token = tokens[0]
    marked = content_html[:token.start] + _SOLE_REFERENCE_MARK + content_html[token.end:]
    unwrapped = _EDITOR_WRAPPER_TAG_RE.sub("", _TRAILING_BLOCK_BREAK_RE.sub("", marked))
    if _INVISIBLE_CHARACTERS_RE.sub("", html.unescape(unwrapped)).strip() != _SOLE_REFERENCE_MARK:
        return None
    return token


def sole_embed_token(content_html: str) -> Optional[ReferenceToken]:
    """The embed (![[...]]) that is a note's whole content, or None: such a note
    holds its source, folding as it does (docs/ui/references.md)."""
    token = sole_reference_token(content_html)
    if token is None or not token.is_embed:
        return None
    return token


def resolve_held_source(
    note_id: str, *, has_note: Callable[[str], bool], content_of: Callable[[str], str],
) -> str:
    """The note whose collapse a note shows: for a note that is only an embed,
    its source (followed through sources that are themselves only an embed);
    otherwise the note itself."""
    visited = [note_id]
    current = note_id
    while True:
        token = sole_embed_token(content_of(current))
        if token is None or not has_note(token.note_id) or token.note_id in visited:
            return current
        current = token.note_id
        visited.append(current)


def _context_content(context: EmbedRenderContext) -> Callable[[str], str]:
    return lambda note_id: context.get_note(note_id).content


def shows_note_embed(*, content_html: str, context: EmbedRenderContext) -> bool:
    """Whether a note's content is one embed of a note."""
    token = sole_embed_token(content_html)
    if token is None:
        return False
    return context.has_note(token.note_id)


def preview_html_has_note_embed(*, preview_source_html: str, context: EmbedRenderContext) -> bool:
    if preview_source_html == "":
        return False
    return shows_note_embed(content_html=preview_source_html, context=context)


def _replace_reference_tokens_in_html(
    *,
    host_note_id: str,
    content_html: str,
    tags: str,
    context: EmbedRenderContext,
    ancestry: Tuple[str, ...],
    static_export: bool,
    credentials: CredentialDisplay,
    folds_embeds: bool,
    is_held: bool,
    keeps_from_markdown: bool,
) -> str:
    parts = _HTML_TOKEN_SPLIT_RE.split(content_html)
    output: List[str] = []
    occurrence_index = 0
    for part in parts:
        if _is_html_segment(part):
            output.append(part)
            continue
        replaced_text, next_occurrence_index = _replace_reference_tokens_in_text(
            host_note_id=host_note_id,
            text=part,
            context=context,
            ancestry=ancestry,
            occurrence_start=occurrence_index,
            static_export=static_export,
            credentials=credentials,
            folds_embeds=folds_embeds,
            is_held=is_held,
            keeps_from_markdown=keeps_from_markdown,
        )
        output.append(replaced_text)
        occurrence_index = next_occurrence_index
    return "".join(output)


def _replace_reference_tokens_in_text(
    *,
    host_note_id: str,
    text: str,
    context: EmbedRenderContext,
    ancestry: Tuple[str, ...],
    occurrence_start: int,
    static_export: bool,
    credentials: CredentialDisplay,
    folds_embeds: bool,
    is_held: bool,
    keeps_from_markdown: bool,
) -> tuple[str, int]:
    if text == "":
        return "", occurrence_start

    output: List[str] = []
    index = 0
    occurrence_index = occurrence_start
    while index < len(text):
        token_start, token_open_length, is_embed = _find_next_reference_token_start(text=text, start=index)
        if token_start is None:
            output.append(text[index:])
            break

        output.append(text[index:token_start])
        end = text.find(_REFERENCE_CLOSE, token_start + token_open_length)
        if end == -1:
            output.append(text[token_start:])
            break

        target = parse_reference_inner(text[token_start + token_open_length : end])

        # A link that opens a search (search_links.py): drawn here, before any wrapper formats
        # the note's text, so a scoped wrapper leaves it a link as it leaves a note link.
        search_link = parse_search_link(text[token_start + token_open_length : end])
        if target is None and search_link is not None and not is_embed:
            search_html = render_search_link(search_link, static_export=static_export)
            if keeps_from_markdown and not static_export:
                search_html = kept_from_markdown(search_html, is_block=False)
            output.append(search_html)
            index = end + len(_REFERENCE_CLOSE)
            continue
        if target is None and search_link is not None:
            try:
                search_html = _render_search_embed(link=search_link, context=context, static_export=static_export, credentials=credentials)
            except InputRejected:
                # A search that doesn't parse stays text as typed, as a broken link does.
                output.append(text[token_start : end + len(_REFERENCE_CLOSE)])
                index = end + len(_REFERENCE_CLOSE)
                continue
            if keeps_from_markdown and not static_export:
                search_html = kept_from_markdown(search_html, is_block=True)
            output.append(search_html)
            index = end + len(_REFERENCE_CLOSE)
            continue

        if target is None:
            # Not a note id (a formatting wrapper or plain brackets): keep the opener
            # and scan on, so a link nested inside, as in [[see [[id]] here]], still counts.
            output.append(text[token_start : token_start + token_open_length])
            index = token_start + token_open_length
            continue

        reference_html = _render_reference_block(
            host_note_id=host_note_id,
            reference_note_id=target.note_id,
            link_text=target.link_text,
            section=target.section,
            occurrence_index=occurrence_index,
            is_embed=is_embed,
            context=context,
            ancestry=ancestry,
            static_export=static_export,
            credentials=credentials,
            folds_embeds=folds_embeds,
            is_held=is_held,
            # In a Markdown paragraph a <div> would end the <p> it sits in.
            is_in_paragraph=keeps_from_markdown and not is_embed,
        )
        if keeps_from_markdown:
            # A link stays in its paragraph; an embed is a block between paragraphs.
            reference_html = kept_from_markdown(reference_html, is_block=is_embed)
        output.append(reference_html)
        occurrence_index += 1
        index = end + len(_REFERENCE_CLOSE)

    return "".join(output), occurrence_index


# Set while an embedded search draws its results: a result's own embedded search draws its heading
# only, so a search never draws inside a search (search-links.md §11).
_drawing_search_results: ContextVar[bool] = ContextVar("drawing_search_results", default=False)


def _render_search_embed(
    *, link: SearchLink, context: EmbedRenderContext, static_export: bool, credentials: CredentialDisplay,
) -> str:
    """An embedded search (search_embeds.py): its heading (the search link and how many notes it
    finds), then the first results, each its note's folded first line, then how many more. An export
    keeps the markup, as for a search link."""
    if static_export:
        return _EMBED_OPEN[:1] + render_search_link(link, static_export=True)
    results = search_runner.results(link.search)
    search_attribute = html.escape(html.unescape(link.search), quote=True)
    heading = (
        '<div class="note-search-embed-heading">'
        f'{render_search_link(link, static_export=False)}'
        f'<span class="note-search-embed-count">· {results.count}</span></div>'
    )
    if _drawing_search_results.get():
        return f'<div class="note-search-embed note-search-embed-nested" data-search-query="{search_attribute}">{heading}</div>'
    rows: List[str] = []
    drawing = _drawing_search_results.set(True)
    try:
        for note_id in results.first_note_ids:
            record = context.get_note(note_id)
            first_line = render_collapsed_note_content_with_embeds(
                note_id=note_id, content_html=getattr(record, "content"), tags=getattr(record, "tags"),
                context=context, static_export=False, credentials=credentials, is_embedded=False,
            )
            rows.append(
                f'<div class="note-search-embed-result" data-result-note-id="{html.escape(note_id, quote=True)}">'
                f'<div class="note-search-embed-line">{first_line}</div></div>'
            )
    finally:
        _drawing_search_results.reset(drawing)
    more = ""
    if results.count > len(rows):
        more = (
            f'<a class="note-search-link note-search-embed-more" data-search-query="{search_attribute}">'
            f'… and {results.count - len(rows)} more</a>'
        )
    # Its ▾/▸ folds it to the heading (search-embed-service.js keeps the fold).
    toggle = '<button type="button" class="note-search-embed-toggle" aria-label="Fold search results"></button>'
    return (
        f'<div class="note-search-embed" data-search-query="{search_attribute}">{toggle}{heading}'
        f'<div class="note-search-embed-results">{"".join(rows)}{more}</div></div>'
    )


def _collect_reference_tokens_in_text(
    *,
    text: str,
    text_offset: int,
    occurrence_start: int,
) -> List[ReferenceToken]:
    tokens: List[ReferenceToken] = []
    index = 0
    occurrence_index = occurrence_start
    while index < len(text):
        token_start, token_open_length, is_embed = _find_next_reference_token_start(text=text, start=index)
        if token_start is None:
            break

        token_end_inner = text.find(_REFERENCE_CLOSE, token_start + token_open_length)
        if token_end_inner == -1:
            break

        target = parse_reference_inner(text[token_start + token_open_length : token_end_inner])
        if target is not None:
            tokens.append(
                ReferenceToken(
                    note_id=target.note_id,
                    start=text_offset + token_start,
                    end=text_offset + token_end_inner + len(_REFERENCE_CLOSE),
                    is_embed=is_embed,
                    occurrence_index=occurrence_index,
                    link_text=target.link_text,
                    section=target.section,
                )
            )
            occurrence_index += 1
            index = token_end_inner + len(_REFERENCE_CLOSE)
        else:
            # Same rule as rendering: only the opener is skipped, so nested links are found.
            index = token_start + token_open_length

    return tokens


def _find_next_reference_token_start(*, text: str, start: int) -> tuple[Optional[int], int, bool]:
    # An embed "![[" at i implies "[[" at i + 1, so the earliest token begins at
    # the first "[[" or one character before it when that character is "!".
    assert start >= 0
    bracket_index = text.find(_LINK_OPEN, start)
    if bracket_index == -1:
        return None, 0, False
    if bracket_index > start and text[bracket_index - 1] == "!":
        return bracket_index - 1, len(_EMBED_OPEN), True
    return bracket_index, len(_LINK_OPEN), False


def _is_valid_embed_note_id(note_id: str) -> bool:
    return _UUID_REFERENCE_ID_RE.fullmatch(note_id) is not None


# A reference's wrapper, by whether it sits inside a paragraph (a link in a Markdown note).
_REFERENCE_ELEMENTS = {True: "span", False: "div"}


def _render_reference_block(
    *,
    host_note_id: str,
    reference_note_id: str,
    link_text: Optional[str],
    section: str,
    occurrence_index: int,
    is_embed: bool,
    context: EmbedRenderContext,
    ancestry: Tuple[str, ...],
    static_export: bool,
    credentials: CredentialDisplay,
    folds_embeds: bool,
    is_held: bool,
    is_in_paragraph: bool,
) -> str:
    mode = "link"
    if is_embed:
        mode = "embed"
    escaped_reference_note_id = html.escape(reference_note_id, quote=True)
    escaped_host_note_id = html.escape(host_note_id, quote=True)
    note_exists = context.has_note(reference_note_id)
    file_exists = context.has_file(reference_note_id)

    if note_exists and file_exists:
        raise RuntimeError(f"Reference UUID {reference_note_id} resolves to both a note and a file")

    # The written form decides, for notes as for files: ![[...]] embeds, [[...]]
    # links, anywhere in the text, folded or not (docs/ui/references.md).
    display_as_embed = is_embed
    wrapper_classes = "note-reference-block"
    if display_as_embed:
        wrapper_classes = f"{wrapper_classes} note-reference-embed note-embed-block"
    else:
        wrapper_classes = f"{wrapper_classes} note-reference-link-mode"
    if display_as_embed and is_held:
        # Its note's whole content: the note holds it, with no panel or arrow of its own.
        wrapper_classes = f"{wrapper_classes} note-embed-held"

    if note_exists:
        wrapper_classes = f"{wrapper_classes} note-reference-note"
        # A referenced note is drawn without its ancestors: its links keep their sites
        # (docs/ui/content-formatting.md, Links In View Mode).
        with showing_sites_above(frozenset()):
            body_html = _render_note_reference_body(
                reference_note_id=reference_note_id, display_as_embed=display_as_embed, link_text=link_text,
                context=context, ancestry=ancestry, static_export=static_export,
                credentials=credentials, folds_embeds=folds_embeds,
            )
    elif file_exists:
        wrapper_classes = f"{wrapper_classes} note-reference-file"
        record = context.get_file(reference_note_id)
        thumbnail_kind = getattr(record, "thumbnail_kind")
        if not isinstance(thumbnail_kind, str) or thumbnail_kind == "":
            raise TypeError("file thumbnail_kind must be a non-empty string")
        if display_as_embed and thumbnail_kind == "image":
            wrapper_classes = f"{wrapper_classes} note-reference-file-image"
        if display_as_embed and thumbnail_kind == "excalidraw":
            wrapper_classes = f"{wrapper_classes} note-reference-file-excalidraw"
        if display_as_embed:
            body_html = _render_file_embed_body(
                record=record,
                reference_note_id=reference_note_id,
                static_export=static_export,
            )
        else:
            body_html = _render_file_link_body(
                record=record,
                reference_note_id=reference_note_id,
                link_text=link_text,
                static_export=static_export,
            )
    else:
        body_html = _render_missing_reference_body(reference_note_id, element=_REFERENCE_ELEMENTS[is_in_paragraph])

    # A link to a place in a note says where it leads, and reads "first line > those words"
    # unless it has text of its own. An embed always shows its whole note.
    section_attribute = ""
    if section != "" and note_exists and not display_as_embed:
        section_attribute = f' data-ref-section="{html.escape(section, quote=True)}"'
        if link_text is None:
            # Each by its first part (first_clause.py): a link is a line's worth, not two sentences.
            first_line, _redacted_credential = _resolve_note_reference_preview(
                reference_note_id=reference_note_id, context=context, credentials=credentials,
            )
            body_html = _render_link_text_body(
                reference_note_id=reference_note_id, static_export=static_export,
                link_text=html.escape(f"{first_clause(first_line)}{_SECTION_LABEL_SEPARATOR}{first_clause(section)}"),
            )

    element = _REFERENCE_ELEMENTS[is_in_paragraph]
    return (
        f'<{element} class="{wrapper_classes}" '
        f'data-ref-host-note-id="{escaped_host_note_id}" '
        f'data-ref-note-id="{escaped_reference_note_id}" '
        f'data-ref-occurrence="{occurrence_index}" '
        f'data-ref-mode="{mode}"{section_attribute} '
        f'data-embed-ref-id="{escaped_reference_note_id}">'
        f'<{element} class="note-reference-content">{body_html}</{element}>'
        f"</{element}>"
    )


def _render_note_reference_body(
    *,
    reference_note_id: str,
    display_as_embed: bool,
    link_text: Optional[str],
    context: EmbedRenderContext,
    ancestry: Tuple[str, ...],
    static_export: bool,
    credentials: CredentialDisplay,
    folds_embeds: bool,
) -> str:
    if display_as_embed:
        return _render_embed_body(
            reference_note_id=reference_note_id,
            context=context,
            ancestry=ancestry,
            static_export=static_export,
            credentials=credentials,
            # A folded note shows one line: an embed on it shows its note folded.
            folds_root=folds_embeds,
        )
    if link_text is not None:
        return _render_link_text_body(
            reference_note_id=reference_note_id, link_text=link_text, static_export=static_export,
        )
    return _render_link_body(
        reference_note_id=reference_note_id,
        context=context,
        static_export=static_export,
        credentials=credentials,
        show_media=True,
    )


def _render_embed_body(
    *,
    reference_note_id: str,
    context: EmbedRenderContext,
    ancestry: Tuple[str, ...],
    static_export: bool,
    credentials: CredentialDisplay,
    folds_root: bool,
) -> str:
    escaped_note_id = html.escape(reference_note_id, quote=True)

    if reference_note_id in ancestry:
        embedded_content = (
            '<div class="note-reference-marker note-embed-cycle">'
            '<span class="note-embed-marker-icon" aria-hidden="true">&#8635;</span>'
            f'<span class="note-embed-marker-text">Circular reference: {escaped_note_id}</span>'
            "</div>"
        )
    else:
        embedded_content = _render_embedded_note_node(
            note_id=reference_note_id,
            context=context,
            ancestry=ancestry + (reference_note_id,),
            is_root=True,
            folds_root=folds_root,
            static_export=static_export,
            credentials=credentials,
        )
    if static_export:
        return embedded_content
    return (
        '<div class="note-embed-with-source">'
        f'<a href="#" class="note-reference-link note-source-arrow" data-ref-note-id="{escaped_note_id}" '
        'title="Go to source note" aria-label="Go to source note">'
        '<span class="note-reference-icon" aria-hidden="true"></span></a>'
        f"{embedded_content}</div>"
    )


def _render_link_body(
    *,
    reference_note_id: str,
    context: EmbedRenderContext,
    static_export: bool,
    credentials: CredentialDisplay,
    show_media: bool,
) -> str:
    escaped_note_id = html.escape(reference_note_id, quote=True)
    preview, redacted_credential = _resolve_note_reference_preview(
        reference_note_id=reference_note_id,
        context=context,
        credentials=credentials,
    )
    preview_html = None
    if credentials is not CredentialDisplay.HIDDEN:
        preview_html = _credential_link_row_or_none(
            reference_note_id=reference_note_id, context=context, credentials=credentials,
        )
    # Where credentials are hidden (or the row isn't drawn) the mask stands in.
    is_credential_preview = preview_html is None and redacted_credential != ""
    title_classes = "note-reference-link-title"
    if show_media and not is_credential_preview and preview_html is None:
        # A source that collapses to a thumbnail is referenced by the same thumbnail.
        thumbnail_html, caption = _render_link_preview_thumbnail(
            record=context.get_note(reference_note_id),
            context=context,
            static_export=static_export,
        )
        if thumbnail_html != "":
            title_classes = "note-reference-link-title note-reference-link-title-media"
            preview_html = thumbnail_html
            if caption != "":
                preview_html = f'{thumbnail_html}<span class="note-reference-link-caption">{html.escape(caption)}</span>'
    if preview_html is None and not is_credential_preview:
        record = context.get_note(reference_note_id)
        if has_scoped_footnotes(record.tags):
            # Format the entire source first: standalone scopes on later lines
            # can attach their markers to the source's opening line.
            formatted = format_note_content_for_view(
                content_html=record.content, tags=record.tags, credentials=credentials,
            )
            parser = _FootnoteReferencePreview()
            parser.feed(extract_collapsed_preview_source_html(formatted))
            parser.close()
            assert not parser.marker_open
            if parser.output:
                preview_html = "".join(parser.output).strip()
        if preview_html is None:
            preview_html = _drawn_link_text_or_none(
                record=context.get_note(resolve_held_source(
                    reference_note_id, has_note=context.has_note, content_of=_context_content(context),
                )),
                context=context, credentials=credentials,
            )
        if preview_html is None:
            preview_html = render_standalone_link_title_html(preview)
    if preview_html is None:
        preview_html = html.escape(preview)
    if static_export:
        if is_credential_preview:
            # Hidden, so nothing to copy.
            return (
                f'<span class="note-reference-link note-reference-link-static meta-credential-{redacted_credential}">'
                f'<span class="meta-credential-value" data-redacted="true">{preview_html}</span>'
                "</span>"
            )
        return (
            f'<span class="note-reference-link note-reference-link-static">'
            f"{preview_html}"
            "</span>"
        )
    return (
        f'<a href="#" class="note-reference-link" data-ref-note-id="{escaped_note_id}">'
        '<span class="note-reference-link-icon note-reference-icon" aria-hidden="true" title="Go to source note"></span>'
        f'<span class="{title_classes}">{preview_html}</span>'
        "</a>"
    )


def _render_link_text_body(*, reference_note_id: str, link_text: str, static_export: bool) -> str:
    """A link with the text written after its | (agreed 2026-10-27): fixed, plain text,
    whatever the target's first line, a password note's included."""
    # The text comes from the note's HTML, its < and & already entities: shown as written.
    shown_html = html.escape(html.unescape(link_text))
    if static_export:
        return f'<span class="note-reference-link note-reference-link-static">{shown_html}</span>'
    escaped_note_id = html.escape(reference_note_id, quote=True)
    return (
        f'<a href="#" class="note-reference-link" data-ref-note-id="{escaped_note_id}">'
        '<span class="note-reference-link-icon note-reference-icon" aria-hidden="true" title="Go to source note"></span>'
        f'<span class="note-reference-link-title">{shown_html}</span>'
        "</a>"
    )


def _credential_link_row_or_none(
    *, reference_note_id: str, context: EmbedRenderContext, credentials: CredentialDisplay,
) -> str | None:
    """A link to an @password or @username note (where credentials are not hidden) is that
    note's own copyable row (agreed 2026-10-26): clicking the value copies it, the link's
    reference icon goes to the note. None for any other note."""
    shown_note_id = resolve_held_source(
        reference_note_id, has_note=context.has_note, content_of=_context_content(context),
    )
    record = context.get_note(shown_note_id)
    content_html = getattr(record, "content")
    tags = getattr(record, "tags")
    if not isinstance(content_html, str) or not isinstance(tags, str):
        raise TypeError("a referenced note's content and tags must be strings")
    credential_tag = find_global_credential_tag(tags)
    if credential_tag is None:
        return None
    return render_credential_link_row(content_html=content_html, credential_tag=credential_tag, credentials=credentials)


def _render_link_preview_thumbnail(
    *,
    record: object,
    context: EmbedRenderContext,
    static_export: bool,
) -> tuple[str, str]:
    """When the source's first visible line shows an image or diagram, its thumbnail and that line's text.

    Returns ("", "") when the first line has no thumbnail, so the link keeps its text preview.
    """
    content_html = getattr(record, "content")
    if not isinstance(content_html, str):
        raise TypeError("linked note content must be a string")
    fragment = extract_collapsed_preview_source_html(content_html)
    if fragment == "":
        return "", ""
    candidates: list[tuple[int, str]] = []
    for token in collect_reference_tokens_from_html(fragment):
        if not token.is_embed or not context.has_file(token.note_id):
            continue
        file_record = context.get_file(token.note_id)
        thumbnail_kind = getattr(file_record, "thumbnail_kind")
        if not isinstance(thumbnail_kind, str):
            raise TypeError("file thumbnail_kind must be a string")
        if thumbnail_kind not in _THUMBNAIL_FILE_KINDS:
            continue
        thumbnail = _render_file_link_thumbnail(
            record=file_record, file_id=token.note_id, thumbnail_kind=thumbnail_kind, static_export=static_export,
        )
        if thumbnail != "":
            candidates.append((token.start, thumbnail))
            break
    image_match = _INLINE_IMG_TAG_RE.search(fragment)
    if image_match is not None:
        thumbnail = _render_inline_image_link_thumbnail(tag_html=image_match.group(0), static_export=static_export)
        if thumbnail != "":
            candidates.append((image_match.start(), thumbnail))
    if not candidates:
        return "", ""
    first_thumbnail = min(candidates, key=lambda candidate: candidate[0])[1]
    caption = text_shown_without_passwords(_strip_reference_tokens(strip_html(fragment)), getattr(record, "tags"))
    return first_thumbnail, caption


def _render_file_link_thumbnail(*, record: object, file_id: str, thumbnail_kind: str, static_export: bool) -> str:
    kind_class = "note-reference-link-thumbnail-image"
    if thumbnail_kind == "excalidraw":
        kind_class = "note-reference-link-thumbnail-diagram"
    if static_export:
        export_data_url = getattr(record, "export_data_url")
        if not isinstance(export_data_url, str):
            raise TypeError("static export file must provide an export_data_url string")
        if export_data_url == "":
            return ""
        return (
            f'<span class="note-reference-link-thumbnail {kind_class}">'
            f'<img class="note-reference-link-thumbnail-static" src="{html.escape(export_data_url, quote=True)}" alt=""{_picture_place_attribute(record)} />'
            "</span>"
        )
    escaped_file_id = html.escape(file_id, quote=True)
    if thumbnail_kind == "excalidraw":
        content_revision = getattr(record, "content_revision")
        if not isinstance(content_revision, int) or content_revision < 1:
            raise TypeError("excalidraw file content_revision must be a positive int")
        images = "".join(
            f'<img class="note-file-excalidraw-preview note-file-excalidraw-preview-{variant}" '
            f'data-preview-variant="{variant}" alt="" decoding="async" draggable="false" hidden />'
            for variant in ("light", "dark")
        )
        # Hydrated by the diagram preview service; not editable from here.
        return (
            f'<span class="note-reference-link-thumbnail {kind_class} note-file-excalidraw-embed" '
            f'data-file-ref-id="{escaped_file_id}" data-file-revision="{content_revision}" data-preview-state="idle">'
            f'<span class="note-file-excalidraw-frame">{images}'
            '<span class="note-file-excalidraw-placeholder note-loading-placeholder">Loading diagram...</span>'
            "</span></span>"
        )
    # Hydrated by the image file preview service.
    return (
        f'<span class="note-reference-link-thumbnail {kind_class} note-file-image-embed" '
        f'data-file-ref-id="{escaped_file_id}" data-preview-state="idle">'
        '<span class="note-file-image-preview-frame">'
        '<img class="note-file-image-preview" alt="" loading="lazy" decoding="async" draggable="false" hidden />'
        '<span class="note-file-image-preview-placeholder note-loading-placeholder">Loading image...</span>'
        "</span></span>"
    )


def _render_inline_image_link_thumbnail(*, tag_html: str, static_export: bool) -> str:
    parser = _ImageSourceParser()
    parser.feed(tag_html)
    parser.close()
    source = parser.source
    if source is None or source.strip() == "":
        return ""
    image = f'<img class="note-reference-link-thumbnail-inline" src="{html.escape(source, quote=True)}" alt="" draggable="false" />'
    if not static_export:
        image = rewrite_remote_image_sources_for_proxy(content_html=image, registry=remote_image_proxy_registry)
    return f'<span class="note-reference-link-thumbnail note-reference-link-thumbnail-image">{image}</span>'


def _resolve_note_reference_preview(
    *,
    reference_note_id: str,
    context: EmbedRenderContext,
    credentials: CredentialDisplay,
) -> tuple[str, str]:
    """The linked note's first line, and which credential it hides ('' for none):
    a password or username is shown as the mask where credentials are hidden, and a password
    in MetaList too (CredentialDisplay.DOTS).
    A note that is only a reference shows its source, so a link to it reads
    as the source's first line (followed until a note with content of its own)."""
    visited: List[str] = []
    note_id = reference_note_id
    while True:
        record = context.get_note(note_id)
        record_content = record.content
        record_tags = record.tags
        if not isinstance(record_content, str):
            raise TypeError("linked note content must be a string")
        if not isinstance(record_tags, str):
            raise TypeError("linked note tags must be a string")
        visited.append(note_id)
        credential_tag = find_global_credential_tag(record_tags)
        if credential_tag is not None and (
            credentials is CredentialDisplay.HIDDEN
            or (credentials is CredentialDisplay.DOTS and credential_tag == "password")
        ):
            return CREDENTIAL_MASK, credential_tag
        held = sole_reference_token(record_content)
        if held is None or not context.has_note(held.note_id) or held.note_id in visited:
            break
        note_id = held.note_id
    preview = text_shown_without_passwords(_extract_first_line_preview(record_content), record_tags)
    if preview == "":
        preview = EMPTY_NOTE_PREVIEW
    return preview, ""


def get_note_reference_preview(
    *,
    reference_note_id: str,
    context: EmbedRenderContext,
    credentials: CredentialDisplay,
) -> str:
    if not isinstance(reference_note_id, str) or reference_note_id == "":
        raise TypeError("reference_note_id must be a non-empty string")
    if not isinstance(credentials, CredentialDisplay):
        raise TypeError(f"credentials must be a CredentialDisplay, got {type(credentials)}")
    if not context.has_note(reference_note_id):
        raise KeyError(f"Cannot preview missing note reference {reference_note_id}")
    preview, _redacted_credential = _resolve_note_reference_preview(
        reference_note_id=reference_note_id,
        context=context,
        credentials=credentials,
    )
    return preview


def render_compact_note_reference_link(
    *,
    reference_note_id: str,
    context: EmbedRenderContext,
    credentials: CredentialDisplay,
) -> str:
    if not isinstance(reference_note_id, str) or reference_note_id == "":
        raise TypeError("reference_note_id must be a non-empty string")
    if not isinstance(credentials, CredentialDisplay):
        raise TypeError(f"credentials must be a CredentialDisplay, got {type(credentials)}")
    if not context.has_note(reference_note_id):
        raise KeyError(f"Cannot render missing note reference {reference_note_id}")
    escaped_note_id = html.escape(reference_note_id, quote=True)
    # AI chat citations stay text-only chips.
    link_body = _render_link_body(
        reference_note_id=reference_note_id,
        context=context,
        static_export=False,
        credentials=credentials,
        show_media=False,
    )
    return (
        '<span class="ai-chat-note-reference note-reference-block '
        'note-reference-link-mode note-reference-note" '
        f'data-ref-note-id="{escaped_note_id}">'
        '<span class="note-reference-content">'
        f"{link_body}"
        "</span>"
        "</span>"
    )


def _render_missing_reference_body(reference_note_id: str, *, element: str) -> str:
    escaped_note_id = html.escape(reference_note_id, quote=True)
    return (
        f'<{element} class="note-reference-marker note-embed-missing">'
        '<span class="note-embed-marker-icon" aria-hidden="true">&#9888;</span>'
        f'<span class="note-embed-marker-text">Missing reference: {escaped_note_id}</span>'
        f"</{element}>"
    )


def _render_file_embed_body(
    *,
    record: object,
    reference_note_id: str,
    static_export: bool,
) -> str:
    return _render_file_body(
        record=record,
        reference_note_id=reference_note_id,
        # An embed's text after | is unused for now (an image's size later).
        link_text=None,
        is_embed=True,
        static_export=static_export,
    )


def _render_file_link_body(
    *,
    record: object,
    reference_note_id: str,
    link_text: Optional[str],
    static_export: bool,
) -> str:
    return _render_file_body(
        record=record,
        reference_note_id=reference_note_id,
        link_text=link_text,
        is_embed=False,
        static_export=static_export,
    )


def _render_picture(*, file_id: str, title: str, size_attribute: str) -> str:
    """A stored picture, loaded by the page (file-image-preview-service.js)."""
    escaped_file_id = html.escape(file_id, quote=True)
    escaped_title = html.escape(title, quote=True)
    return (
        f'<div class="note-file-image-embed" data-file-ref-id="{escaped_file_id}"{size_attribute} data-preview-state="idle">'
        '<div class="note-file-image-preview-frame">'
        f'<img class="note-file-image-preview" data-file-ref-id="{escaped_file_id}" alt="{escaped_title}" loading="lazy" decoding="async" hidden />'
        '<div class="note-file-image-preview-placeholder note-loading-placeholder">Loading image preview...</div>'
        "</div>"
        "</div>"
    )


def _picture_size_attribute(file_id: str) -> str:
    """A picture's size, so the page keeps its space free and loads it only once it is near
    (file-image-preview-service.js); nothing when its file does not say."""
    size = file_registry.picture_size_of(file_id)
    if size is None:
        return ""
    width, height = size
    return f' data-picture-size="{width}/{height}"'


def _render_file_body(
    *,
    record: object,
    reference_note_id: str,
    link_text: Optional[str],
    is_embed: bool,
    static_export: bool,
) -> str:
    title = getattr(record, "title")
    original_filename = getattr(record, "original_filename")
    mime_type = getattr(record, "mime_type")
    size_bytes = getattr(record, "size_bytes")
    thumbnail_kind = getattr(record, "thumbnail_kind")

    if not isinstance(title, str) or title == "":
        raise TypeError("file title must be a non-empty string")
    if not isinstance(original_filename, str) or original_filename == "":
        raise TypeError("file original_filename must be a non-empty string")
    if not isinstance(mime_type, str):
        raise TypeError("file mime_type must be a string")
    if not isinstance(size_bytes, int) or size_bytes < 0:
        raise TypeError("file size_bytes must be a non-negative int")
    if not isinstance(thumbnail_kind, str) or thumbnail_kind == "":
        raise TypeError("file thumbnail_kind must be a non-empty string")

    escaped_note_id = html.escape(reference_note_id, quote=True)
    escaped_title = html.escape(title)
    if link_text is not None and not is_embed:
        # A link's text from its | stands in for the file's name (agreed 2026-10-27).
        escaped_title = html.escape(html.unescape(link_text))
    escaped_title_attribute = html.escape(title, quote=True)
    is_email = is_email_file(mime_type=mime_type, original_filename=original_filename)
    badge_text = html.escape(_format_file_badge(thumbnail_kind=thumbnail_kind, original_filename=original_filename))
    if is_email:
        # A card as any file's, named by its subject and sender, opened in the viewer (2026-11-03).
        badge_text = html.escape(email_badge(original_filename))
        card_name = email_card_name(reference_note_id)
        if card_name != "" and link_text is None:
            escaped_title = html.escape(card_name)
    if static_export:
        return _render_static_file_body(
            record=record,
            escaped_title=escaped_title,
            escaped_title_attribute=escaped_title_attribute,
            badge_text=badge_text,
            is_embed=is_embed,
            thumbnail_kind=thumbnail_kind,
        )
    if is_embed and thumbnail_kind == "excalidraw":
        return _render_excalidraw_embed(
            record=record,
            escaped_note_id=escaped_note_id,
            escaped_title_attribute=escaped_title_attribute,
        )
    # A picture stored as a file shows itself, with no download line (files-shown-not-copied.md
    # §3, 2026-11-03): its right-click menu's Download File gets the original.
    if is_embed and thumbnail_kind == _IMAGE_THUMBNAIL_KIND:
        return _render_picture(
            file_id=reference_note_id, title=title, size_attribute=_picture_size_attribute(reference_note_id),
        )
    if is_embed and thumbnail_kind in _MEDIA_KINDS:
        return _render_media_embed(escaped_note_id=escaped_note_id, escaped_title=escaped_title, media_kind=thumbnail_kind)
    view_kind = view_kind_of(original_filename)
    if is_email:
        view_kind = VIEW_EMAIL
    if not is_embed:
        # A file linked in text is its name: a click opens it in the viewer, or downloads one the
        # viewer doesn't show (the maintainer, 2026-11-03).
        action = "Open"
        if view_kind == NO_VIEW:
            action = "Download"
        link_tooltip = html.escape(f"{action} {original_filename}", quote=True)
        return (
            f'<button type="button" class="note-file-reference-link" data-file-ref-id="{escaped_note_id}" '
            f'data-file-view="{view_kind}" title="{link_tooltip}">'
            f'<span class="note-file-reference-header">'
            f'<span class="note-file-reference-badge">{badge_text}</span>'
            f'<span class="note-file-reference-title"><span class="note-file-reference-name">{escaped_title}</span></span>'
            "</span>"
            "</button>"
        )
    # An embedded file's card: its badge and name, then Open (a file the viewer shows) and
    # Download (files-shown-not-copied.md §3). A click elsewhere on it edits the note.
    open_button = ""
    if view_kind != NO_VIEW:
        open_button = (
            f'<button type="button" class="note-file-action note-file-open" data-file-ref-id="{escaped_note_id}" '
            f'data-file-view="{view_kind}" title="{html.escape(f"Open {original_filename}", quote=True)}">Open</button>'
        )
    return (
        f'<span class="note-file-reference-link note-file-reference-link-embed" data-file-ref-id="{escaped_note_id}">'
        f'<span class="note-file-reference-header">'
        f'<span class="note-file-reference-badge">{badge_text}</span>'
        f'<span class="note-file-reference-title"><span class="note-file-reference-name">{escaped_title}</span></span>'
        f'<span class="note-file-actions">{open_button}'
        f'<button type="button" class="note-file-action note-file-download" data-file-ref-id="{escaped_note_id}" '
        f'title="{html.escape(f"Download {original_filename}", quote=True)}">Download</button>'
        "</span>"
        "</span>"
        "</span>"
    )


# Files the note plays in the browser's own player (files-shown-not-copied.md §3).
_MEDIA_KINDS = frozenset({"audio", "video"})


def _render_media_embed(*, escaped_note_id: str, escaped_title: str, media_kind: str) -> str:
    """An audio or video file as its player: Play loads the whole file, then plays it (a file
    request needs the tab's header, which a player can't send: the maintainer, 2026-11-03)."""
    return (
        f'<div class="note-file-media-embed" data-file-ref-id="{escaped_note_id}" data-media-kind="{media_kind}" data-media-state="idle">'
        f'<button type="button" class="note-file-media-play" data-file-ref-id="{escaped_note_id}" aria-label="Play {escaped_title}">'
        '<span class="note-file-media-play-icon" aria-hidden="true">▶</span>'
        f'<span class="note-file-media-name">{escaped_title}</span>'
        "</button>"
        "</div>"
    )


def _render_excalidraw_embed(*, record: object, escaped_note_id: str, escaped_title_attribute: str) -> str:
    """An Excalidraw diagram in view mode: light and dark SVG previews, loaded by the browser."""
    content_revision = getattr(record, "content_revision")
    if not isinstance(content_revision, int) or content_revision < 1:
        raise TypeError("excalidraw file content_revision must be a positive int")
    images = "".join(
        f'<img class="note-file-excalidraw-preview note-file-excalidraw-preview-{variant}" '
        f'data-file-ref-id="{escaped_note_id}" data-file-kind="excalidraw" data-preview-variant="{variant}" '
        f'alt="{escaped_title_attribute}" decoding="async" draggable="false" hidden />'
        for variant in ("light", "dark")
    )
    return (
        f'<div class="note-file-excalidraw-embed" data-file-ref-id="{escaped_note_id}" '
        f'data-file-revision="{content_revision}" data-preview-state="idle" title="Double-click to edit the diagram">'
        '<div class="note-file-excalidraw-frame">'
        f"{images}"
        '<div class="note-file-excalidraw-placeholder note-loading-placeholder">Loading diagram...</div>'
        "</div>"
        "</div>"
    )


def _picture_place_attribute(record: object) -> str:
    """A picture drawn in an export that carries MetaList data names its place there, where the
    import finds its bytes (exchange_export.py, metalist-html-exchange.md §1). '' elsewhere."""
    export_image_id = getattr(record, "export_image_id")
    if not isinstance(export_image_id, str):
        raise TypeError("static export file must provide an export_image_id string")
    if export_image_id == "":
        return ""
    return f' data-export-image="{html.escape(export_image_id, quote=True)}"'


def _carried_file_attributes(record: object) -> str:
    """An export that carries its files inside the page names the file where it is drawn:
    pressing that saves it (html_export.py, notes_export_chunks). '' everywhere else."""
    export_block_id = getattr(record, "export_block_id")
    if not isinstance(export_block_id, str):
        raise TypeError("static export file must provide an export_block_id string")
    if export_block_id == "":
        return ""
    return f' data-export-file="{html.escape(export_block_id, quote=True)}" role="button" tabindex="0"'


def _render_static_file_body(
    *,
    record: object,
    escaped_title: str,
    escaped_title_attribute: str,
    badge_text: str,
    is_embed: bool,
    thumbnail_kind: str,
) -> str:
    if is_embed and thumbnail_kind == "image":
        export_data_url = getattr(record, "export_data_url")
        if not isinstance(export_data_url, str):
            raise TypeError("static export image file must provide an export_data_url string")
        # A picture too large to hold in memory has no address: it is drawn as a card, below
        # (it raised here, and the export answered 500; found 2026-11-29).
        if export_data_url != "":
            escaped_data_url = html.escape(export_data_url, quote=True)
            return (
                '<div class="note-file-image-embed note-file-image-static" data-preview-state="loaded">'
                '<div class="note-file-image-preview-frame">'
                f'<img class="note-file-image-preview" src="{escaped_data_url}" alt="{escaped_title_attribute}" loading="lazy" decoding="async"{_picture_place_attribute(record)} />'
                "</div>"
                "</div>"
            )

    if is_embed and thumbnail_kind == "excalidraw":
        export_data_url = getattr(record, "export_data_url")
        if not isinstance(export_data_url, str):
            raise TypeError("static export excalidraw file must provide an export_data_url string")
        if export_data_url != "":
            escaped_data_url = html.escape(export_data_url, quote=True)
            # The picture is not the diagram: where the export carries its files, pressing the
            # picture saves the scene file, and its tooltip says so.
            carried_scene = _carried_file_attributes(record)
            if carried_scene != "":
                saved_name = html.escape(f"Save {getattr(record, 'original_filename')}", quote=True)
                carried_scene = f'{carried_scene} title="{saved_name}"'
            return (
                f'<div class="note-file-excalidraw-embed note-file-excalidraw-static" data-preview-state="loaded"{carried_scene}>'
                '<div class="note-file-excalidraw-frame">'
                f'<img class="note-file-excalidraw-preview" src="{escaped_data_url}" alt="{escaped_title_attribute}" decoding="async" />'
                "</div>"
                "</div>"
            )

    classes = "note-file-reference-link note-file-reference-link-static"
    if is_embed:
        classes = f"{classes} note-file-reference-link-embed"
    carried = _carried_file_attributes(record)
    return (
        f'<div class="{classes}"{carried}>'
        f'<span class="note-file-reference-header">'
        f'<span class="note-file-reference-badge">{badge_text}</span>'
        f'<span class="note-file-reference-title">{escaped_title}</span>'
        "</span>"
        "</div>"
    )


def _render_embedded_note_node(
    *,
    note_id: str,
    context: EmbedRenderContext,
    ancestry: Tuple[str, ...],
    is_root: bool,
    folds_root: bool,
    static_export: bool,
    credentials: CredentialDisplay,
) -> str:
    record = context.get_note(note_id)
    record_content = record.content
    record_tags = record.tags
    if not isinstance(record_content, str):
        raise TypeError("embedded note content must be a string")
    if not isinstance(record_tags, str):
        raise TypeError("embedded note tags must be a string")

    annotated_content = _annotated_embedded_content(content_html=record_content, static_export=static_export)
    escaped_note_id = html.escape(note_id, quote=True)
    classes = _EMBED_NODE_CLASSES[is_root]
    if shows_note_embed(content_html=record_content, context=context):
        # A note in the embed that is itself only a reference: a deeper embed.
        classes = f"{classes} note-embed-holds-embed"
    # Its gallery, as the list draws it: under its text, its children hidden while the grid
    # shows (main.css, gallery-view-service.js); folded, one row under its first line.
    gallery_html = _render_note_gallery(note_id=note_id, tags=record_tags, context=context, static_export=static_export, is_embedded=True)
    if gallery_html != "":
        classes = f"{classes} {_EMBED_GALLERY_CLASS}"
    child_ids = context.get_children(note_id)
    assert static_export or not context.static_collapse_arrows, "only a static export folds in the file"
    # Collapse is shared: an embedded note shows the state saved for it, as in
    # the main tree, with an arrow where it can collapse. A print shows the
    # whole subtree, as a document; a download starts as MetaList shows it.
    can_collapse = _is_embedded_note_collapsible(content_html=record_content, child_ids=child_ids, context=context)
    has_arrow = can_collapse and not static_export
    if context.static_collapse_arrows:
        # The embed's first note folds with its holder, whose own arrow does it.
        has_arrow = can_collapse and not is_root
    shown_state_id = resolve_held_source(note_id, has_note=context.has_note, content_of=_context_content(context))
    is_collapsed = has_arrow and bool(context.get_note(shown_state_id).is_collapsed)
    if folds_root:
        # A folded note showing this embed on its first line: it shows the embed
        # folded, an export's folded copy too, where the embed's first note has no
        # arrow of its own.
        # A note that cannot fold looks the same folded, but for a footnote note
        # whose references main.css hides.
        assert is_root, "only an embed's first note folds with its holder"
        is_collapsed = True
    toggle_html = ""
    if has_arrow:
        toggle_html = _embed_arrow_html(escaped_note_id=escaped_note_id, is_collapsed=is_collapsed)
    if has_arrow and context.static_collapse_arrows:
        return _render_foldable_static_embedded_note_node(
            note_id=note_id, record_tags=record_tags, annotated_content=annotated_content, classes=classes,
            escaped_note_id=escaped_note_id, toggle_html=toggle_html, is_collapsed=is_collapsed, child_ids=child_ids,
            context=context, ancestry=ancestry, credentials=credentials,
        )
    children_html = ""
    if is_collapsed:
        classes = f"{classes} note-embed-collapsed"
        rendered_content = render_collapsed_note_content_with_embeds(
            note_id=note_id,
            content_html=annotated_content,
            tags=record_tags,
            context=context,
            static_export=static_export,
            credentials=credentials,
            is_embedded=True,
        )
    else:
        rendered_content = _render_expanded_embedded_content(
            note_id=note_id,
            annotated_content=annotated_content,
            tags=record_tags,
            context=context,
            ancestry=ancestry,
            static_export=static_export,
            credentials=credentials,
        ) + gallery_html
        # Its children are shown under it: its sites are shown above them.
        with showing_sites_above(sites_shown_above() | sites_linked_in(record_content)):
            children_html = _render_embedded_children(
                child_ids=child_ids,
                context=context,
                ancestry=ancestry,
                static_export=static_export,
                credentials=credentials,
            )

    content_classes = "note-embed-content"
    if is_collapsed and static_export:
        # A folded holder's embed in an export: the file shows it as its folded copy.
        content_classes = "note-embed-content note-embed-content-collapsed"
    return (
        f'<div class="{classes}" data-embed-note-id="{escaped_note_id}">'
        '<div class="note-embed-body">'
        f"{toggle_html}"
        f'<div class="{content_classes}">{rendered_content}</div>'
        f"{children_html}"
        "</div>"
        "</div>"
    )


def _render_foldable_static_embedded_note_node(
    *,
    note_id: str,
    record_tags: str,
    annotated_content: str,
    classes: str,
    escaped_note_id: str,
    toggle_html: str,
    is_collapsed: bool,
    child_ids: List[str],
    context: EmbedRenderContext,
    ancestry: Tuple[str, ...],
    credentials: CredentialDisplay,
) -> str:
    """An embedded note in a downloaded export: its first line and its full
    content with its children, the file's arrow showing one or the other."""
    if is_collapsed:
        classes = f"{classes} note-embed-collapsed"
    collapsed_content = render_collapsed_note_content_with_embeds(
        note_id=note_id,
        content_html=annotated_content,
        tags=record_tags,
        context=context,
        static_export=True,
        credentials=credentials,
        is_embedded=True,
    )
    expanded_content = _render_expanded_embedded_content(
        note_id=note_id,
        annotated_content=annotated_content,
        tags=record_tags,
        context=context,
        ancestry=ancestry,
        static_export=True,
        credentials=credentials,
    ) + _render_note_gallery(note_id=note_id, tags=record_tags, context=context, static_export=True, is_embedded=True)
    with showing_sites_above(sites_shown_above() | sites_linked_in(annotated_content)):
        children_html = _render_embedded_children(
            child_ids=child_ids,
            context=context,
            ancestry=ancestry,
            static_export=True,
            credentials=credentials,
        )
    return (
        f'<div class="{classes}" data-embed-note-id="{escaped_note_id}">'
        '<div class="note-embed-body">'
        f"{toggle_html}"
        f'<div class="note-embed-content">{expanded_content}</div>'
        f'<div class="note-embed-content note-embed-content-collapsed">{collapsed_content}</div>'
        f"{children_html}"
        "</div>"
        "</div>"
    )


def _annotated_embedded_content(*, content_html: str, static_export: bool) -> str:
    if static_export:
        return content_html
    return annotate_inline_image_occurrences(content_html)


def _is_embedded_note_collapsible(*, content_html: str, child_ids: List[str], context: EmbedRenderContext) -> bool:
    """Whether an embedded note can collapse, as in the main tree: it has
    children, or more text than its first line."""
    if len(child_ids) > 0:
        return True
    return is_content_collapsible(content_html=content_html, context=context)


def _embed_arrow_html(*, escaped_note_id: str, is_collapsed: bool) -> str:
    expanded, label = _EMBED_ARROW_STATES[is_collapsed]
    return (
        f'<button type="button" class="note-embed-collapse-toggle" data-embed-collapse-note-id="{escaped_note_id}" '
        f'aria-expanded="{expanded}" aria-label="{label}"></button>'
    )


def _render_expanded_embedded_content(
    *,
    note_id: str,
    annotated_content: str,
    tags: str,
    context: EmbedRenderContext,
    ancestry: Tuple[str, ...],
    static_export: bool,
    credentials: CredentialDisplay,
) -> str:
    rendered_content = _replace_reference_tokens_in_html(
        host_note_id=note_id,
        content_html=annotated_content,
        tags=tags,
        context=context,
        ancestry=ancestry,
        static_export=static_export,
        credentials=credentials,
        folds_embeds=False,
        is_held=sole_embed_token(annotated_content) is not None,
        keeps_from_markdown=is_markdown_note(tags),
    )
    return format_note_content_for_view(
        content_html=rendered_content,
        tags=tags,
        credentials=credentials,
    )


def _render_embedded_children(
    *,
    child_ids: List[str],
    context: EmbedRenderContext,
    ancestry: Tuple[str, ...],
    static_export: bool,
    credentials: CredentialDisplay,
) -> str:
    if len(child_ids) == 0:
        return ""
    child_parts: List[str] = []
    for child_id in child_ids:
        child_parts.append(
            _render_embedded_note_node(
                note_id=child_id,
                context=context,
                ancestry=ancestry + (child_id,),
                is_root=False,
                folds_root=False,
                static_export=static_export,
                credentials=credentials,
            )
        )
    return f'<div class="note-embed-children">{"".join(child_parts)}</div>'


def is_content_collapsible(*, content_html: str, context: EmbedRenderContext) -> bool:
    """Whether a note's text is more than its collapsed first line (so it gets a
    collapse arrow even without children); exports decide the same way."""
    return _is_content_collapsible(content_html=content_html, context=context, follows_embed=True)


def _is_content_collapsible(*, content_html: str, context: EmbedRenderContext, follows_embed: bool) -> bool:
    # One preview-head lookup serves all four collapsibility checks.
    collapsed_preview_source, preview_has_more = collapsed_preview_head(content_html)
    if collapsed_preview_source == "":
        return False
    if preview_has_more:
        return True
    if preview_html_has_media(collapsed_preview_source):
        return True
    if preview_html_has_image_file_embed(preview_source_html=collapsed_preview_source, context=context):
        return True
    if preview_html_has_note_embed(preview_source_html=collapsed_preview_source, context=context):
        # Only an embed: it shows its source, so it folds when the source does;
        # an arrow that would change nothing is not shown (docs/ui/references.md).
        return follows_embed and _held_source_can_collapse(preview_source_html=collapsed_preview_source, context=context)
    # Any other embed of a note starts a line of its own after other content.
    return len(_shown_note_embeds(collapsed_preview_source, context)) > 0


def _held_source_can_collapse(*, preview_source_html: str, context: EmbedRenderContext) -> bool:
    token = sole_embed_token(preview_source_html)
    assert token is not None, "a note embed preview is one embed"
    source_id = resolve_held_source(token.note_id, has_note=context.has_note, content_of=_context_content(context))
    if len(context.get_children(source_id)) > 0:
        return True
    source_content = getattr(context.get_note(source_id), "content")
    if not isinstance(source_content, str):
        raise TypeError("an embedded note's content must be a string")
    # The source is not followed further: notes that embed each other show nothing to fold.
    return _is_content_collapsible(content_html=source_content, context=context, follows_embed=False)


def first_line_preview(content_html: str) -> str:
    """A note's first line as plain text, as a link to it shows it (reference tokens dropped)."""
    return _extract_first_line_preview(content_html)


def _extract_first_line_preview(content_html: str) -> str:
    if not isinstance(content_html, str):
        raise TypeError("content_html must be a string")
    if content_html == "":
        return ""

    for segment in _FIRST_LINE_BOUNDARY_RE.split(content_html):
        preview = _strip_reference_tokens(strip_html(segment))
        if preview:
            return preview
    return _strip_reference_tokens(strip_html(content_html))


def _strip_reference_tokens(text: str) -> str:
    if not isinstance(text, str):
        raise TypeError("text must be a string")
    without_refs = _REFERENCE_TOKEN_RE.sub(_strip_reference_token_if_uuid, text)
    normalized = _WHITESPACE_RE.sub(" ", without_refs)
    return normalized.strip()


# Anything in double brackets, as plain text read for words drops it.
_BRACKETED_SPAN_RE = re.compile(r"!?\[\[[^\]]+\]\]")


def text_with_references_as_words(text: str) -> str:
    """Plain text with every [[...]] and ![[...]] dropped, but for a link's text
    after | (docs/ui/references.md, "Link text"), which reads in its place."""
    if not isinstance(text, str):
        raise TypeError("text must be a string")
    return _BRACKETED_SPAN_RE.sub(_link_text_or_space, text)


def _link_text_or_space(match: re.Match[str]) -> str:
    token = match.group(0)
    if token.startswith(_EMBED_OPEN):
        return " "
    inner = token[len(_LINK_OPEN) : -len(_REFERENCE_CLOSE)]
    search_link = parse_search_link(inner)
    if search_link is not None:
        return f" {search_link.shown_text} "
    target = parse_reference_inner(inner)
    if target is None or target.link_text is None:
        return " "
    return f" {target.link_text} "


def _strip_reference_token_if_uuid(match: re.Match[str]) -> str:
    """A reference in a line read as text: its link text where it has one (shown
    there in its place), else a space. Anything else in brackets stays."""
    token = match.group(0)
    if token.startswith(_EMBED_OPEN):
        embedded_search = parse_search_link(token[len(_EMBED_OPEN) : -len(_REFERENCE_CLOSE)])
        if embedded_search is not None:
            return f" {embedded_search.shown_text} "
        target = parse_reference_inner(token[len(_EMBED_OPEN) : -len(_REFERENCE_CLOSE)])
        if target is None:
            return token
        return " "
    inner = token[len(_LINK_OPEN) : -len(_REFERENCE_CLOSE)]
    # A search link reads its text, or its search (search_links.py).
    search_link = parse_search_link(inner)
    if search_link is not None:
        return f" {search_link.shown_text} "
    target = parse_reference_inner(inner)
    if target is None:
        return token
    if target.link_text is not None:
        return f" {target.link_text} "
    return " "


def _is_collapsed_preview_line_boundary_tag(tag_html: str) -> bool:
    if not isinstance(tag_html, str):
        raise TypeError("tag_html must be a string")
    tag_name = _extract_html_tag_name(tag_html)
    if tag_name == "br":
        return True
    closing_tag_name = _extract_html_closing_tag_name(tag_html)
    if closing_tag_name in _COLLAPSED_PREVIEW_BLOCK_TAGS:
        return True
    return False


def _is_collapsed_preview_block_opening_tag(tag_html: str) -> bool:
    if not isinstance(tag_html, str):
        raise TypeError("tag_html must be a string")
    if _extract_html_closing_tag_name(tag_html) != "":
        return False
    return _extract_html_tag_name(tag_html) in _COLLAPSED_PREVIEW_BLOCK_TAGS


def _fragment_has_collapsed_preview_content(fragment_parts: List[str]) -> bool:
    if not isinstance(fragment_parts, list):
        raise TypeError("fragment_parts must be a list")
    fragment_html = "".join(fragment_parts)
    if fragment_html == "":
        return False
    if _fragment_has_media_tag(fragment_html):
        return True

    text = strip_html(fragment_html)
    if _REFERENCE_TOKEN_RE.search(text):
        return True
    return _strip_reference_tokens(text) != ""


def _fragment_has_media_tag(fragment_html: str) -> bool:
    if not isinstance(fragment_html, str):
        raise TypeError("fragment_html must be a string")
    for tag_match in re.finditer(r"<[^>]+>", fragment_html):
        tag_name = _extract_html_tag_name(tag_match.group(0))
        if tag_name in _COLLAPSED_PREVIEW_MEDIA_TAGS:
            return True
    return False


def _extract_html_tag_name(tag_html: str) -> str:
    if not isinstance(tag_html, str):
        raise TypeError("tag_html must be a string")
    match = _HTML_TAG_NAME_RE.match(tag_html)
    if not match:
        return ""
    return match.group(1).lower()


def _extract_html_closing_tag_name(tag_html: str) -> str:
    if not isinstance(tag_html, str):
        raise TypeError("tag_html must be a string")
    match = _HTML_CLOSING_TAG_NAME_RE.match(tag_html)
    if not match:
        return ""
    return match.group(1).lower()


# A pill fits an extension this long (.DOCX); a longer one (.excalidraw) shows the file's kind.
_MAX_BADGE_EXTENSION_LETTERS = 4
_EXTENSION_DOT = "."


def _format_file_badge(*, thumbnail_kind: str, original_filename: str) -> str:
    """The pill label: the file's own type, its extension (.CSS, .RTF, .PDF; a Markdown file's
    .MD), as the user knows the file (the maintainer, 2026-11-02: TXT for a .css and FILE for
    an .rtf were "very nonspecific"); its kind (FILE, DRAW) when it has no short extension."""
    text_badge = text_file_badge(original_filename)
    if text_badge != "":
        return text_badge
    extension = PurePath(original_filename).suffix
    letters = extension[len(_EXTENSION_DOT):]
    if letters != "" and len(letters) <= _MAX_BADGE_EXTENSION_LETTERS and letters.isascii() and letters.isalnum():
        return extension.upper()
    return _format_thumbnail_badge(thumbnail_kind)


def _format_thumbnail_badge(thumbnail_kind: str) -> str:
    if thumbnail_kind == "pdf":
        return "PDF"
    if thumbnail_kind == "image":
        return "IMG"
    if thumbnail_kind == "audio":
        return "AUD"
    if thumbnail_kind == "video":
        return "VID"
    if thumbnail_kind == "text":
        return "TXT"
    if thumbnail_kind == "archive":
        return "ZIP"
    if thumbnail_kind == "excalidraw":
        return "DRAW"
    return "FILE"


def _is_html_segment(value: str) -> bool:
    return value.startswith("<") and value.endswith(">")
