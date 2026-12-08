from __future__ import annotations

import base64
from contextlib import contextmanager
from contextvars import ContextVar
from decimal import Decimal
import html
import json
import re
import urllib.parse
from collections.abc import Callable
from dataclasses import dataclass
from typing import Dict, FrozenSet, Iterator, List, Mapping, Sequence, Set, Tuple

# Keep existing formatting helper imports available to callers during this extraction.
from app.services.credential_display import CredentialDisplay
from app.services.structured_note_renderers import (
    CsvScopeFormatting,
    _render_json_meta as render_json,
    _render_csv_meta as render_csv,
    _consume_json_string,
    _copyable_attr,
    _csv_column_count,
    _extract_csv_image_placeholders,
    _extract_plain_text,
    _highlight_json,
    _is_full_width_csv_media_row,
    _json_string_is_key,
    _match_json_word,
    _parse_csv_rows,
    _pretty_print_json,
    _remove_csv_image_placeholders,
    _render_csv_error,
    _render_json_error,
    _restore_csv_image_placeholders,
    _wrap_json_span,
    extract_plain_text_from_note_html,
)
from app.services.footnote_rendering import collect_footnotes, finish_footnotes
from app.services.chess_rendering import render_chess_meta
from app.services.code_rendering import parse_code_tag_language, render_code_meta
from app.services.diff_rendering import render_diff_meta
from app.services.mermaid_note_rendering import render_mermaid_meta
from app.services.latex_rendering import render_latex_to_html
from app.utils.text_utils import HTMLStripper, LinkUrlKeepingStripper, strip_html
from app.utils.text_utils import sanitized_anchor_hrefs, strip_sanitized_html_keeping_link_urls
from app.services.markdown_rendering import render_note_markdown
from app.services.status_icons import EMPTY_BOX_ICON, TICKED_BOX_ICON
from app.services.ontology_rules_store import get_ontology_if_ready
from app.services.file_registry import file_registry
from app.security.rendered_html import RENDERER_CLASS_PREFIXES
from app.services.link_titles import display_domain_for_url
from app.services.quoted_values import VALUE_QUOTE, token_end
from app.services.link_titles import site_of_url
from app.services.link_icons import link_icon_store
from app.services.link_titles import link_title_store
from app.services.link_titles import normalize_url_for_link_title


_OPEN_TO_CLOSE = {
    "[": "]",
    "{": "}",
    "(": ")",
}
_CLOSE_TO_OPEN = {value: key for key, value in _OPEN_TO_CLOSE.items()}
# Any wrapper opener, found in one C-level search (unlocking scans every note's tags).
_WRAPPER_OPENER_RE = re.compile("[" + re.escape("".join(_OPEN_TO_CLOSE)) + "]")

MAX_DELIMITER_DEPTH = 3
# A wrapped tag token has an opener run and an equally long closer run.
_WRAPPER_RUNS_PER_TOKEN = 2
COMMENT_OPEN = "/*"
COMMENT_CLOSE = "*/"

_SECRET = "secret"

_META_TAG_TO_CLASS = {
    "footnote": "meta-footnote",
    "monospace": "meta-monospace",
    "heading": "meta-heading",
    # A quote as Markdown means it: a block with a bar at its left (2026-10-31).
    "quote": "meta-quote",
    "red": "meta-red",
    "green": "meta-green",
    "blue": "meta-blue",
    "grey": "meta-grey",
    # Both spellings work, and neither is converted (agreed 2026-10-28).
    "gray": "meta-grey",
    "highlight": "meta-highlighter",
    "bold": "meta-bold",
    "italic": "meta-italic",
    "strikethrough": "meta-strikethrough",
    "serif": "meta-serif",
    "copyable": "meta-copyable",
    # Blurred in MetaList until its eye is pressed, and private from the AI (the maintainer,
    # 2026-12-06; docs/ui/content-formatting.md, @secret).
    _SECRET: "meta-secret",
}

_SUGGESTED_SIZE_TAG_NAMES = (
    "size=0.1",
    "size=0.25",
    "size=0.5",
    "size=0.75",
    "size=1",
    "size=1.25",
    "size=1.5",
    "size=2",
    "size=3",
)

_LIST_STYLE_TAGS = {
    "bullets": "bulleted",
    "numbered": "numbered",
}

_RENDERER_TAGS = frozenset({"markdown", "latex", "json", "csv", "shell", "chess", "diff", "mermaid"})
# Removing formatting keeps @secret: it keeps the note from the AI too, not only from a glance.
_REMOVABLE_FORMATTING_TAGS = frozenset((set(_META_TAG_TO_CLASS) - {_SECRET}) | set(_RENDERER_TAGS))

_CREDENTIAL_TAGS = frozenset({"username", "password"})
# A hidden password or username shows this, whatever its length, so the length
# stays hidden too; MetaList shows a password so (CredentialDisplay.DOTS).
_CREDENTIAL_MASK_LENGTH = 8
CREDENTIAL_MASK = "\u2022" * _CREDENTIAL_MASK_LENGTH
# What a screen reader says for a password's dots, instead of eight bullets; its copy and
# show buttons are added in the page (value-buttons-service.js).
_HIDDEN_PASSWORD_LABEL = "Hidden password"
# A password in a note's text: the region a wrapped @password names (`((@password))`), drawn
# and kept from the AI as a password note's value is (docs/ui/content-formatting.md,
# "A password in a note's text"; the maintainer, 2026-11-11).
_SCOPED_PASSWORD = "password"
# What the AI reads in place of such a region, as it reads a password note.
SCOPED_PASSWORD_REDACTION = f"[REDACTED: @{_SCOPED_PASSWORD}]"
_EMAIL_TAGS = frozenset({"email"})

_CREDENTIAL_META = {
    "username": {
        "label": "Username",
        "icon": (
            '<svg class="meta-credential-icon-svg" viewBox="0 0 24 24" '
            'aria-hidden="true" focusable="false">'
            '<path fill="currentColor" d="M12 12c2.761 0 5-2.239 5-5'
            's-2.239-5-5-5-5 2.239-5 5 2.239 5 5 5Zm0 2c-3.866 0-7'
            ' 2.239-7 5v3h14v-3c0-2.761-3.134-5-7-5Z"/>'
            "</svg>"
        ),
    },
    "password": {
        "label": "Password",
        "icon": (
            '<svg class="meta-credential-icon-svg" viewBox="0 0 24 24" '
            'aria-hidden="true" focusable="false">'
            '<path fill="currentColor" d="M7 10V7a5 5 0 0110 0v3h1a2'
            ' 2 0 012 2v8a2 2 0 01-2 2H6a2 2 0 01-2-2v-8a2 2 0 012-2'
            'h1zm2 0h6V7a3 3 0 00-6 0v3z"/>'
            "</svg>"
        ),
    },
}

_EMAIL_META = {
    "email": {
        "label": "Email",
        "icon": (
            '<svg class="meta-email-icon-svg" viewBox="0 0 24 24" '
            'aria-hidden="true" focusable="false">'
            '<path fill="currentColor" d="M4 4h16a2 2 0 012 2v12a2 2 '
            '0 01-2 2H4a2 2 0 01-2-2V6a2 2 0 012-2zm0 4.236V18h16V8.236'
            'l-7.4 5.18a1 1 0 01-1.2 0L4 8.236zm0-2.472l8 5.6 8-5.6V6H4v-.236z"/>'
            "</svg>"
        ),
    },
}

_STATUS_TAGS = frozenset({"todo", "done"})

_STATUS_META = {
    "todo": {"icon": EMPTY_BOX_ICON},
    "done": {"icon": TICKED_BOX_ICON},
}

# In a Markdown note, what a scoped renderer drew is kept from the Markdown pass as a
# placeholder and put back after it. An inline drawing (a formula, a chess board) stays in
# its paragraph; a block (a table, code, a diagram) gets blank lines around it, so it is a
# paragraph of its own, which the block then replaces: a block never sits in a paragraph.
_LATEX_PLACEHOLDER_PREFIX = "@@MLLATEX["
_LATEX_PLACEHOLDER_SUFFIX = "]@@"
_LATEX_PLACEHOLDER_RE = re.compile(r"@@MLLATEX\[([A-Za-z0-9+/=]+)\]@@")
_BLOCK_PLACEHOLDER_PREFIX = "@@MLBLOCK["
_BLOCK_PLACEHOLDER_SUFFIX = "]@@"
_BLOCK_PLACEHOLDER_RE = re.compile(r"@@MLBLOCK\[([A-Za-z0-9+/=]+)\]@@")
_BLOCK_PARAGRAPH_RE = re.compile(r"<p>@@MLBLOCK\[([A-Za-z0-9+/=]+)\]@@</p>")
_BLOCK_SEPARATOR = "\n\n"
_INLINE_SCOPED_RENDERERS = frozenset({"latex", "chess", _SCOPED_PASSWORD})
_PLAIN_URL_RE = re.compile(r"https?://[^\s<]+", re.IGNORECASE)
_HTML_TAG_SPLIT_RE = re.compile(r"(<[^>]+>)")
_ANCHOR_START_TAG_RE = re.compile(r"<\s*a\b", re.IGNORECASE)
_ANCHOR_END_TAG_RE = re.compile(r"<\s*/\s*a\s*>", re.IGNORECASE)
_ANCHOR_HREF_ATTR_RE = re.compile(r'(\bhref\s*=\s*)(["\'])(?P<value>.*?)\2', re.IGNORECASE)
_ANCHOR_TARGET_ATTR_RE = re.compile(r'(\btarget\s*=\s*)(["\'])(.*?)\2', re.IGNORECASE)
_ANCHOR_CLASS_ATTR_RE = re.compile(r'(\bclass\s*=\s*)(["\'])(?P<value>.*?)\2', re.IGNORECASE)
_ANCHOR_REL_ATTR_RE = re.compile(r'(\brel\s*=\s*)(["\'])(?P<value>.*?)\2', re.IGNORECASE)
_URL_LABEL_ANCHOR_RE = re.compile(
    r'(?P<opener><a\b[^>]*>)(?P<label>https?://[^<]*)</a\s*>', re.IGNORECASE,
)
_NEW_TAB_REL_TOKENS = ("noopener", "noreferrer")
_QUOTE_CLASS = "meta-quote"
_SPAN_TAG_RE = re.compile(r"<(?P<closing>/?)span\b[^>]*>", re.IGNORECASE)
_LINE_BREAK_TAG_RE = re.compile(r"<br\s*/?>", re.IGNORECASE)
_SELF_CLOSING_TAG_END = "/>"
_BLOCK_HTML_TAG_RE = re.compile(
    r"<(?:blockquote|div|dl|fieldset|figure|figcaption|footer|form|h[1-6]|header|hr|li|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)\b",
    re.IGNORECASE,
)
_BLOCK_HTML_CLOSE_TAG_RE = re.compile(
    r"</(?:blockquote|div|dl|fieldset|figure|figcaption|footer|form|h[1-6]|header|li|ol|p|pre|section|table|tbody|td|tfoot|th|thead|tr|ul)\s*>",
    re.IGNORECASE,
)
_INLINE_HTML_TAG_RE = re.compile(r"<(?P<closing>/?)(?P<name>[A-Za-z][A-Za-z0-9]*)\b[^>]*>")
# Elements with no closing tag.
_VOID_HTML_ELEMENTS = frozenset({"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"})
_SIZE_TAG_VALUE_RE = re.compile(r"(?:\d+(?:\.\d*)?|\.\d+)")


def _canonical_meta_tag_name(tag_name: str) -> str:
    if not isinstance(tag_name, str) or tag_name == "":
        raise TypeError("tag_name must be a non-empty string")
    size_factor = _parse_size_factor(tag_name)
    if size_factor is None:
        return tag_name
    return f"size={_format_size_factor(size_factor)}"


def _parse_size_factor(tag_name: str) -> Decimal | None:
    if not isinstance(tag_name, str) or tag_name == "":
        raise TypeError("tag_name must be a non-empty string")
    if not tag_name.startswith("size="):
        return None
    raw_size_value = tag_name[len("size="):]
    if _SIZE_TAG_VALUE_RE.fullmatch(raw_size_value) is None:
        return None
    size_factor = Decimal(raw_size_value)
    if size_factor <= 0:
        return None
    return size_factor


def _format_size_factor(size_factor: Decimal) -> str:
    if not isinstance(size_factor, Decimal) or size_factor <= 0:
        raise TypeError("size_factor must be a positive Decimal")
    formatted = format(size_factor, "f")
    if "." in formatted:
        formatted = formatted.rstrip("0").rstrip(".")
    if formatted == "":
        raise AssertionError("Positive size factor formatted as empty text")
    return formatted


def _is_renderer_tag_name(tag_name: str) -> bool:
    """A renderer tag: one of _RENDERER_TAGS, or code=<language> (@code=python)."""
    # A lone "@" in the tag bar is a tag name of "", which is no renderer.
    if tag_name == "":
        return False
    if tag_name in _RENDERER_TAGS:
        return True
    return parse_code_tag_language(tag_name) is not None


def _is_formatting_meta_tag_name(tag_name: str) -> bool:
    if not isinstance(tag_name, str) or tag_name == "":
        raise TypeError("tag_name must be a non-empty string")
    if tag_name in _META_TAG_TO_CLASS:
        return True
    return _parse_size_factor(tag_name) is not None


def list_known_meta_tag_terms() -> FrozenSet[str]:
    terms = {f"@{name}" for name in _META_TAG_TO_CLASS.keys()}
    terms.update(f"@{name}" for name in _SUGGESTED_SIZE_TAG_NAMES)
    terms.update(f"@{name}" for name in _LIST_STYLE_TAGS.keys())
    terms.update(f"@{name}" for name in _CREDENTIAL_TAGS)
    terms.update(f"@{name}" for name in _EMAIL_TAGS)
    terms.update(f"@{name}" for name in _STATUS_TAGS)
    terms.add("@markdown")
    terms.add("@ai")
    terms.add("@LaTeX")
    terms.add("@shell")
    terms.add("@json")
    terms.add("@csv")
    terms.add("@chess")
    terms.add("@diff")
    terms.add("@mermaid")
    # Totals of a note's subtree (subtree_stats.py); the summary tags name a property.
    terms.add("@stats")
    terms.update(("@sum=", "@avg=", "@min=", "@max=", "@count="))
    # The pictures of a note's subtree as a grid (note_gallery.py).
    terms.add("@gallery")
    return frozenset(terms)


_KNOWN_META_TAG_CASEFOLDS = frozenset(known.casefold() for known in list_known_meta_tag_terms())
# A summary tag naming a property (@sum=calories; subtree_stats.py).
_SUMMARY_PROPERTY_TAG_RE = re.compile(r"@(?:sum|avg|min|max|count)=[a-z][^\s=:]*", re.IGNORECASE)
# A gallery narrowed to file kinds (@gallery=image,pdf; note_gallery.py).
_GALLERY_KINDS_TAG_RE = re.compile(r"@gallery=[a-z0-9_.+,-]+", re.IGNORECASE)


def is_known_meta_tag_term(term: str) -> bool:
    """Whether MetaList knows an @ tag, so the tag bar keeps it when saving
    (isSupportedMetaTag in tag-syntax-service.js). A tag notes still carry from
    elsewhere or from an older MetaList (@date-headline) is not one."""
    if not isinstance(term, str) or not term.startswith("@"):
        raise ValueError(f"term must be an @ tag, got {term!r}")
    if term.casefold() in _KNOWN_META_TAG_CASEFOLDS:
        return True
    name = term[1:].casefold()
    if name == "":
        return False
    if parse_code_tag_language(name) is not None or _parse_size_factor(name) is not None:
        return True
    if _GALLERY_KINDS_TAG_RE.fullmatch(term) is not None:
        return True
    return _SUMMARY_PROPERTY_TAG_RE.fullmatch(term) is not None


def find_global_credential_tag(tags: str) -> str | None:
    if not isinstance(tags, str):
        raise TypeError(f"tags must be a string, got {type(tags)}")
    return _find_global_credential_tag(tags)


def has_scoped_footnotes(tags: str) -> bool:
    if not isinstance(tags, str):
        raise TypeError("tags must be a string")
    config = _add_implied_meta_tags(tags=tags, config=_parse_meta_tags(tags))
    return any("footnote" in names for names in config.scoped_tags.values())


def remove_added_style_tags(tags: str) -> tuple[str, FrozenSet[Tuple[str, int]]]:
    if not isinstance(tags, str):
        raise TypeError(f"tags must be a string, got {type(tags)}")

    retained_tokens: List[str] = []
    removed_wrapper_keys: Set[Tuple[str, int]] = set()
    retained_wrapper_keys: Set[Tuple[str, int]] = set()

    for token in _tokenize_tag_bar_preserving_comments(tags):
        if token.startswith("/*"):
            retained_tokens.append(token)
            continue

        base, wrapper = _unwrap_tag_token(token)
        if wrapper is None:
            if _is_removable_formatting_tag(base):
                continue
            retained_tokens.append(token)
            continue

        inner_tokens = [inner for inner in base.split() if inner]
        retained_inner = [
            inner for inner in inner_tokens if not _is_removable_formatting_tag(inner)
        ]
        if len(retained_inner) == len(inner_tokens):
            retained_tokens.append(token)
            retained_wrapper_keys.add(wrapper)
            continue

        removed_wrapper_keys.add(wrapper)
        if retained_inner:
            opener, depth = wrapper
            open_token = opener * depth
            close_token = _OPEN_TO_CLOSE[opener] * depth
            retained_tokens.append(f"{open_token}{' '.join(retained_inner)}{close_token}")
            retained_wrapper_keys.add(wrapper)

    wrappers_to_remove = removed_wrapper_keys - retained_wrapper_keys
    return " ".join(retained_tokens), frozenset(wrappers_to_remove)


def remove_formatting_scope_delimiters(
    content_html: str,
    wrappers_to_remove: FrozenSet[Tuple[str, int]],
) -> str:
    if not isinstance(content_html, str):
        raise TypeError(f"content_html must be a string, got {type(content_html)}")
    if not isinstance(wrappers_to_remove, frozenset):
        raise TypeError("wrappers_to_remove must be a frozenset")
    if not wrappers_to_remove:
        return content_html

    for opener, depth in wrappers_to_remove:
        if opener not in _OPEN_TO_CLOSE:
            raise ValueError(f"Unsupported formatting scope opener: {opener}")
        if not isinstance(depth, int) or not 1 <= depth <= MAX_DELIMITER_DEPTH:
            raise ValueError(f"Unsupported formatting scope depth: {depth}")

    return _apply_scoped_meta_tags(
        content_html=content_html,
        wrappers_to_consume=wrappers_to_remove,
        scoped_tags={},
        scoped_renderers={},
        protect_from_markdown=False,
    )


def _is_removable_formatting_tag(token: str) -> bool:
    if not isinstance(token, str):
        raise TypeError(f"token must be a string, got {type(token)}")
    if not token.startswith("@") or token == "@":
        return False
    tag_name = _canonical_meta_tag_name(token[1:].casefold())
    if tag_name in _REMOVABLE_FORMATTING_TAGS:
        return True
    if parse_code_tag_language(tag_name) is not None:
        return True
    return _parse_size_factor(tag_name) is not None


@dataclass(frozen=True, slots=True)
class MetaTagConfig:
    global_tags: FrozenSet[str]
    wrappers_to_consume: FrozenSet[Tuple[str, int]]
    scoped_tags: Mapping[Tuple[str, int], FrozenSet[str]]
    scoped_renderers: Mapping[Tuple[str, int], str]


class _AgentNoteText(LinkUrlKeepingStripper):
    """Visible text with the URLs link labels hide, and anchor destinations for cached-title lookup."""

    def __init__(self) -> None:
        super().__init__()
        self.anchor_urls: list[str] = []

    def handle_starttag(self, tag: str, attrs) -> None:
        super().handle_starttag(tag, attrs)
        if tag.lower() == "a" and self._ignore_depth == 0:
            for name, value in attrs:
                if name.lower() == "href" and value:
                    self.anchor_urls.append(value)


def find_plain_text_urls(text: str) -> list[str]:
    """URLs written out in plain text, in order, without trailing punctuation."""
    if not isinstance(text, str):
        raise TypeError(f"text must be a string, got {type(text)}")
    return [_split_trailing_url_punctuation(match.group(0))[0] for match in _PLAIN_URL_RE.finditer(text)]


def _cached_agent_url_titles(text: str, anchor_urls: list[str], title_lookup: Callable[[str], str | None]) -> list[dict[str, str]]:
    urls = [*anchor_urls, *find_plain_text_urls(text)]
    seen = set()
    titles = []
    for url in urls:
        normalized_url = normalize_url_for_link_title(url)
        if normalized_url is None or normalized_url in seen:
            continue
        seen.add(normalized_url)
        title = title_lookup(url)
        if title is not None:
            titles.append({"url": url, "title": title})
    return titles


def extract_note_text_for_agent(*, content_html: str, tags: str) -> tuple[str, bool]:
    return extract_agent_note_text(content_html=content_html, tags=tags,
        title_lookup=link_title_store.get_ok_title)


def extract_agent_note_text(
    *, content_html: str, tags: str,
    title_lookup: Callable[[str], str | None],
) -> tuple[str, bool]:
    """Return disclosure-safe plain text and whether content was withheld.

    Agent retrieval must never expose the value of a note tagged ``@password`` or
    ``@username``.
    Search-redacted notes are excluded by the agent search tool before this helper
    is called; this function enforces the independent credential boundary.
    Cached URL titles and the names of referenced files are included as metadata
    without fetching or rewriting notes.
    """
    if not isinstance(content_html, str):
        raise TypeError(f"content_html must be a string, got {type(content_html)}")
    if not isinstance(tags, str):
        raise TypeError(f"tags must be a string, got {type(tags)}")
    credential_tag = _find_global_credential_tag(tags)
    if credential_tag is not None:
        return f"[REDACTED: @{credential_tag}]", True
    parser = _AgentNoteText()
    parser.feed(content_html)
    text, anchor_urls = _without_scoped_passwords(parser.get_data(), parser.anchor_urls, tags)
    text = re.sub(r"\s+", " ", text).strip()
    return _with_agent_metadata(text, anchor_urls, title_lookup), False


def note_text_for_agent_from_kept_text(*, content_html: str, kept_text: str, tags: str) -> tuple[str, bool]:
    return agent_note_text_from_kept_text(content_html=content_html, kept_text=kept_text, tags=tags,
        title_lookup=link_title_store.get_ok_title)


def agent_note_text_from_kept_text(
    *, content_html: str, kept_text: str, tags: str,
    title_lookup: Callable[[str], str | None],
) -> tuple[str, bool]:
    """extract_agent_note_text's result for a stored note, without Python's HTML parser.

    kept_text is the visible text the vault keeps for the note (content_cache: strip_html
    of the sanitizer's output, current on every edit), all a note without links needs; a
    note with links strips its sanitized HTML with the fast strippers search uses. Every
    message reads every note in view: about 53 µs a note with the parser, 3 µs this way
    (100,000 generated notes, a fifth with links, 2026-11-07).
    """
    if not isinstance(content_html, str):
        raise TypeError(f"content_html must be a string, got {type(content_html)}")
    if not isinstance(kept_text, str):
        raise TypeError(f"kept_text must be a string, got {type(kept_text)}")
    if not isinstance(tags, str):
        raise TypeError(f"tags must be a string, got {type(tags)}")
    credential_tag = _find_global_credential_tag(tags)
    if credential_tag is not None:
        return f"[REDACTED: @{credential_tag}]", True
    if "href" not in content_html:
        text, _ = _without_scoped_passwords(kept_text, [], tags)
        return _with_agent_metadata(text, [], title_lookup), False
    text, anchor_urls = _without_scoped_passwords(
        strip_sanitized_html_keeping_link_urls(content_html), sanitized_anchor_hrefs(content_html), tags)
    return _with_agent_metadata(text, anchor_urls, title_lookup), False


def _without_scoped_passwords(text: str, anchor_urls: list[str], tags: str) -> tuple[str, list[str]]:
    """The AI's text with the note's password regions redacted, and the links whose
    addresses are still in it: a link inside a password region is not looked up either."""
    redacted = redact_scoped_passwords(text, tags)
    if redacted == text:
        return text, anchor_urls
    return redacted, [url for url in anchor_urls if url in redacted]


def _with_agent_metadata(text: str, anchor_urls: list[str], title_lookup: Callable[[str], str | None]) -> str:
    """The note's text, then the cached titles of the pages it links and the names of the files it shows."""
    titles = _cached_agent_url_titles(text, anchor_urls, title_lookup)
    # A [[id]] naming a file shows in MetaList as the file's name.
    file_names = [{"id": file_id, "name": name} for file_id, name in file_registry.referenced_file_names(text)]
    if titles:
        text += "\nCached URL titles (metadata, not page contents): " + json.dumps(titles, ensure_ascii=False)
    if file_names:
        text += "\nReferenced files (names only, not file contents): " + json.dumps(file_names, ensure_ascii=False)
    return text


def format_note_content_for_view(*, content_html: str, tags: str, credentials: CredentialDisplay) -> str:
    if not isinstance(content_html, str):
        raise TypeError(f"content_html must be a string, got {type(content_html)}")
    if not isinstance(tags, str):
        raise TypeError(f"tags must be a string, got {type(tags)}")
    if not isinstance(credentials, CredentialDisplay):
        raise TypeError(f"credentials must be a CredentialDisplay, got {type(credentials)}")

    credentials_token = _CREDENTIALS_IN_RENDER.set(credentials)
    try:
        if _LINK_FETCHES_IN_RENDER.get() is not None:
            return _format_note_content_with_footnotes(content_html=content_html, tags=tags, credentials=credentials)
        reset_token = _LINK_FETCHES_IN_RENDER.set(set())
        try:
            return _format_note_content_with_footnotes(content_html=content_html, tags=tags, credentials=credentials)
        finally:
            _LINK_FETCHES_IN_RENDER.reset(reset_token)
    finally:
        _CREDENTIALS_IN_RENDER.reset(credentials_token)


def _format_note_content_with_footnotes(*, content_html: str, tags: str, credentials: CredentialDisplay) -> str:
    footnotes: list[tuple[str, str]] = []
    output = _format_note_content_for_view(
        content_html=content_html, tags=tags, credentials=credentials,
        footnotes=footnotes,
    )
    if not footnotes or (credentials is CredentialDisplay.HIDDEN and _find_global_credential_tag(tags) is not None):
        return output
    return _linkify_plain_view_links(
        finish_footnotes(output, footnotes, _render_footnote_url_titles),
    )


def _format_note_content_for_view(
    *, content_html: str, tags: str, credentials: CredentialDisplay,
    footnotes: list[tuple[str, str]],
) -> str:
    config = _parse_meta_tags(tags)
    config = _add_implied_meta_tags(tags=tags, config=config)
    config = MetaTagConfig(
        global_tags=config.global_tags - {"footnote"},
        wrappers_to_consume=config.wrappers_to_consume,
        scoped_tags=config.scoped_tags,
        scoped_renderers=config.scoped_renderers,
    )
    credential_tag = _find_global_credential_tag(tags)
    email_tag = _find_global_email_tag(tags)
    status_tag = _find_global_status_tag(tags)
    renderer_tag = _find_first_renderer_tag(tags)

    if (
        renderer_tag is None
        and not config.global_tags
        and not config.wrappers_to_consume
        and credential_tag is None
        and email_tag is None
        and status_tag is None
    ):
        return _linkify_view_links(content_html)

    output = content_html
    apply_wrappers = True
    if renderer_tag == "csv":
        apply_wrappers = False
    if apply_wrappers and config.wrappers_to_consume:
        protect_from_markdown = renderer_tag == "markdown"
        output = _apply_scoped_meta_tags(
            content_html=output,
            wrappers_to_consume=config.wrappers_to_consume,
            scoped_tags=config.scoped_tags,
            scoped_renderers=config.scoped_renderers,
            protect_from_markdown=protect_from_markdown,
        )

    if any("footnote" in names for names in config.scoped_tags.values()):
        output, collected = collect_footnotes(output)
        footnotes.extend(collected)

    if renderer_tag is not None:
        if renderer_tag == "shell":
            return _render_shell_meta(
                content_html=output,
                formatting_tags=config.global_tags,
            )
        if renderer_tag == "markdown":
            # Its own footnotes ([^1], ^[text]) join the note's, numbered and listed as
            # {{@footnote}} ones are (docs/ui/content-formatting.md, Markdown footnotes).
            markdown_html, markdown_footnotes = _render_markdown_meta(
                content_html=output,
                formatting_tags=config.global_tags,
                takes_footnotes=True,
            )
            footnotes.extend(markdown_footnotes)
            return markdown_html
        if renderer_tag == "latex":
            return _render_latex_meta(
                content_html=output,
                formatting_tags=config.global_tags,
            )
        if renderer_tag == "json":
            return _render_json_meta(
                content_html=output,
                formatting_tags=config.global_tags,
            )
        if renderer_tag == "csv":
            # A CSV note's regions are its cells' own, except a password: its cells draw it.
            password_wrappers = _scoped_password_wrappers(tags)
            return _render_csv_meta(
                content_html=output,
                formatting_tags=config.global_tags,
                inline=False,
                cell_wrappers=password_wrappers,
                cell_scoped_tags={key: value for key, value in config.scoped_tags.items() if key in password_wrappers},
                cell_scoped_renderers={key: _SCOPED_PASSWORD for key in password_wrappers},
            )
        if renderer_tag == "chess":
            return _render_chess_meta(
                content_html=output,
                formatting_tags=config.global_tags,
            )
        if renderer_tag == "diff":
            return _render_diff_meta(
                content_html=output,
                formatting_tags=config.global_tags,
            )
        if renderer_tag == "mermaid":
            return render_mermaid_meta(
                content_html=output,
                formatting_tags=config.global_tags,
            )
        code_language = parse_code_tag_language(renderer_tag)
        if code_language is not None:
            return _render_code_meta(
                content_html=output,
                language=code_language,
                formatting_tags=config.global_tags,
            )
        raise KeyError(f"Unknown renderer tag: {renderer_tag}")

    if credential_tag is not None:
        return _linkify_view_links(
            _render_credential_meta(
                content_html=output,
                credential_tag=credential_tag,
                formatting_tags=config.global_tags,
                credentials=credentials,
            )
        )

    if email_tag is not None:
        return _linkify_view_links(
            _render_email_meta(
                content_html=output,
                email_tag=email_tag,
                formatting_tags=config.global_tags,
            )
        )

    if status_tag is not None:
        return _linkify_view_links(
            _render_status_meta(
                content_html=output,
                status_tag=status_tag,
                formatting_tags=config.global_tags,
            )
        )

    if config.global_tags:
        copy_attr = ""
        if "copyable" in config.global_tags:
            plain_text = _extract_plain_text(output)
            copy_attr = _copyable_attr(config.global_tags, plain_text)
        output = _wrap_meta_html(
            inner_html=output,
            tag_names=config.global_tags,
            wrapper_class="meta-global",
            copy_attr=copy_attr,
            allow_block_wrapper=True,
        )

    return _linkify_view_links(output)


def _linkify_view_links(content_html: str) -> str:
    return _linkify_plain_view_links(_render_standalone_url_label_titles(content_html))


def _linkify_plain_view_links(content_html: str) -> str:
    if not isinstance(content_html, str):
        raise TypeError(f"content_html must be a string, got {type(content_html)}")
    if content_html == "":
        return ""

    pieces = _HTML_TAG_SPLIT_RE.split(content_html)
    output: List[str] = []
    inside_anchor_depth = 0
    # The pieces of a web link with its own text, from its start tag to its end tag: it is
    # shown as every web link is once read whole (_decorate_web_link).
    web_link: List[str] = []

    for piece in pieces:
        if piece == "":
            continue
        is_tag = piece.startswith("<") and piece.endswith(">")
        if web_link:
            web_link.append(piece)
            if is_tag and _ANCHOR_START_TAG_RE.match(piece):
                inside_anchor_depth += 1
            elif is_tag and _ANCHOR_END_TAG_RE.fullmatch(piece):
                inside_anchor_depth -= 1
                if inside_anchor_depth == 0:
                    output.append(_decorate_web_link(web_link))
                    web_link = []
            continue
        if is_tag:
            normalized_tag = _normalize_anchor_tag(piece)
            if _ANCHOR_END_TAG_RE.fullmatch(piece):
                output.append(normalized_tag)
                if inside_anchor_depth > 0:
                    inside_anchor_depth -= 1
                continue
            if _ANCHOR_START_TAG_RE.match(piece):
                inside_anchor_depth += 1
                if inside_anchor_depth == 1 and _undecorated_web_link_url(piece) is not None:
                    web_link = [normalized_tag]
                    continue
            output.append(normalized_tag)
            continue
        if inside_anchor_depth > 0:
            output.append(piece)
            continue
        output.append(_autolink_plain_urls_in_text(piece))

    # A link left open shows as it was written.
    output.extend(web_link)
    return "".join(output)


# The address of a web link the renderers have not drawn yet (an http(s) link the note
# holds, with its own text); None for anything else: mailto:, in-page and in-app links,
# links the renderers already drew (link titles, note references, files, footnotes).
def _undecorated_web_link_url(tag_html: str) -> str | None:
    class_match = _ANCHOR_CLASS_ATTR_RE.search(tag_html)
    if class_match is not None and any(
        name.startswith(RENDERER_CLASS_PREFIXES) for name in class_match.group("value").split()
    ):
        return None
    href_match = _ANCHOR_HREF_ATTR_RE.search(tag_html)
    if href_match is None:
        return None
    url = html.unescape(href_match.group("value")).strip()
    if not url.casefold().startswith(("http://", "https://")):
        return None
    if normalize_url_for_link_title(url) is None:
        return None
    return url


# A web link with its own text, as every web link shows (agreed 2026-10-26): the site's icon,
# its text, " · domain". Text that is the address shows the address's fetched title;
# text that is the domain is not followed by it again; a link with no text (a linked
# picture) shows as written.
def _decorate_web_link(pieces: List[str]) -> str:
    start_tag, inner, end_tag = pieces[0], "".join(pieces[1:-1]), pieces[-1]
    url = _undecorated_web_link_url(start_tag)
    assert url is not None, "only web links are decorated"
    text = html.unescape(_HTML_TAG_SPLIT_RE.sub("", inner)).strip()
    if text == "":
        return "".join(pieces)
    if text == url:
        escaped_url = html.escape(url, quote=True)
        return _render_plain_url_anchor(link_text=escaped_url, href_value=escaped_url)
    domain_html = _link_domain_html(url)
    if _bare_host(text) == _bare_host(display_domain_for_url(url)):
        domain_html = ""
    return f"{_with_link_title_class(start_tag)}{_link_icon_html(url)}{inner}{domain_html}{end_tag}"


def _with_link_title_class(start_tag: str) -> str:
    class_match = _ANCHOR_CLASS_ATTR_RE.search(start_tag)
    if class_match is None:
        return re.sub(r"^<a\b", '<a class="link-title"', start_tag, count=1, flags=re.IGNORECASE)
    return _ANCHOR_CLASS_ATTR_RE.sub(rf'\1\2{class_match.group("value")} link-title\2', start_tag, count=1)



def _bare_host(text: str) -> str:
    host = text.strip().casefold()
    if host.startswith("www."):
        return host[len("www."):]
    return host


def _autolink_plain_urls_in_text(text: str) -> str:
    if not isinstance(text, str):
        raise TypeError(f"text must be a string, got {type(text)}")
    if text == "":
        return ""

    output: List[str] = []
    cursor = 0
    for match in _PLAIN_URL_RE.finditer(text):
        raw_url = match.group(0)
        link_text, trailing_suffix = _split_trailing_url_punctuation(raw_url)
        if link_text == "":
            continue
        output.append(text[cursor:match.start()])
        href_value = html.escape(html.unescape(link_text), quote=True)
        output.append(_render_plain_url_anchor(link_text=link_text, href_value=href_value))
        output.append(trailing_suffix)
        cursor = match.end()
    output.append(text[cursor:])
    return "".join(output)


def _render_plain_url_anchor(*, link_text: str, href_value: str) -> str:
    if not isinstance(link_text, str) or link_text == "":
        raise TypeError("link_text must be a non-empty string")
    if not isinstance(href_value, str) or href_value == "":
        raise TypeError("href_value must be a non-empty string")

    # Alone on its line or inside a sentence, an address shows its fetched title (agreed 2026-10-26).
    decoded_url = html.unescape(link_text)
    title_html = _link_title_html(decoded_url)
    if title_html is None:
        diagnostic = link_title_store.get_diagnostic(decoded_url)
        diagnostic_title_attr = ""
        if diagnostic is not None:
            escaped_diagnostic = html.escape(diagnostic.message, quote=True)
            diagnostic_title_attr = f' title="{escaped_diagnostic}"'
        return (
            f'<a href="{href_value}"{diagnostic_title_attr} '
            f'target="_blank" rel="noopener noreferrer">{link_text}</a>'
        )

    return (
        f'<a class="link-title" href="{href_value}" title="{href_value}" '
        'target="_blank" rel="noopener noreferrer">'
        f"{title_html}"
        "</a>"
    )


def _render_footnote_url_titles(content_html: str) -> str:
    return _URL_LABEL_ANCHOR_RE.sub(_render_footnote_url_title_match, content_html)


def _render_standalone_url_label_titles(content_html: str) -> str:
    def replace_anchor(match: re.Match[str]) -> str:
        before_start = content_html.rfind(">", 0, match.start()) + 1
        after_end = content_html.find("<", match.end())
        if after_end == -1:
            after_end = len(content_html)
        before = content_html[before_start:match.start()]
        after = content_html[match.end():after_end]
        if before.strip() or after.strip():
            return match.group(0)
        if not html.unescape(match.group("label")).startswith(("https://", "http://")):
            return match.group(0)
        return _render_footnote_url_title_match(match)

    return _URL_LABEL_ANCHOR_RE.sub(replace_anchor, content_html)


def _render_footnote_url_title_match(match: re.Match[str]) -> str:
    href_match = _ANCHOR_HREF_ATTR_RE.search(match.group("opener"))
    if href_match is None:
        return match.group(0)
    href = html.unescape(href_match.group("value"))
    label = html.unescape(match.group("label"))
    if label != href:
        return match.group(0)
    escaped_url = html.escape(href, quote=True)
    return _render_plain_url_anchor(link_text=escaped_url, href_value=escaped_url)


# Rendering requests link-title and site-icon fetches as a side effect (first lookup and
# backoff retries). Cached renders record those requests, with what each was for, so a
# cache hit can replay exactly the calls a fresh render would make.
_TITLE_FETCH = "title"
_ICON_FETCH = "icon"
_LINK_TITLE_FETCH_RECORDER: ContextVar[List[Tuple[str, str]] | None] = ContextVar(
    "link_title_fetch_recorder", default=None,
)


# What one render has asked for: a note with footnotes is linked twice (the body, then with
# its footnotes), and each link asks once.
_LINK_FETCHES_IN_RENDER: ContextVar[Set[Tuple[str, str]] | None] = ContextVar(
    "link_fetches_in_render", default=None,
)


# How the note being rendered shows passwords, for the password regions in its text. No
# default: a password region drawn outside format_note_content_for_view fails loudly.
_CREDENTIALS_IN_RENDER: ContextVar[CredentialDisplay] = ContextVar("credentials_in_render")


REGION_CSV = "csv"
REGION_JSON = "json"


@dataclass(frozen=True, slots=True)
class FoundRegion:
    """A CSV table or JSON value a render met: its kind, the HTML it was made from, and
    how to draw it as the render would."""

    kind: str
    source_html: str
    render: Callable[[], str]


# Open while finding_regions() lists the tables and JSON values a render meets.
_REGIONS_FOUND: ContextVar[List[FoundRegion] | None] = ContextVar("regions_found", default=None)


@contextmanager
def finding_regions() -> Iterator[List[FoundRegion]]:
    """While open, every CSV table and JSON value a render meets is listed, in order, instead of drawn."""
    assert _REGIONS_FOUND.get() is None, "finding regions does not nest"
    found: List[FoundRegion] = []
    reset_token = _REGIONS_FOUND.set(found)
    try:
        yield found
    finally:
        _REGIONS_FOUND.reset(reset_token)


# Lists the region when regions are being found; True when it was (its render draws nothing).
def _found_region(*, kind: str, source_html: str, render: Callable[[], str]) -> bool:
    found = _REGIONS_FOUND.get()
    if found is None:
        return False
    found.append(FoundRegion(kind=kind, source_html=source_html, render=render))
    return True


# True while a render must ask for no link's title or icon (a preview of text being typed).
_LINK_FETCHES_HELD: ContextVar[bool] = ContextVar("link_fetches_held", default=False)


@contextmanager
def holding_link_fetches() -> Iterator[None]:
    """While open, renders fetch no link titles or icons: a half-typed address is no site."""
    reset_token = _LINK_FETCHES_HELD.set(True)
    try:
        yield
    finally:
        _LINK_FETCHES_HELD.reset(reset_token)


# False when this render already asked for it, or must not ask.
def _record_link_fetch(kind: str, url: str) -> bool:
    if _LINK_FETCHES_HELD.get():
        return False
    asked = _LINK_FETCHES_IN_RENDER.get()
    if asked is not None:
        if (kind, url) in asked:
            return False
        asked.add((kind, url))
    recorded = _LINK_TITLE_FETCH_RECORDER.get()
    if recorded is not None:
        recorded.append((kind, url))
    return True


def _request_link_title_fetch(url: str) -> None:
    if _record_link_fetch(_TITLE_FETCH, url):
        link_title_store.maybe_enqueue_fetch(url)


# A link with its own text needs only its site's icon, never its page's title.
def _request_link_icon_fetch(url: str) -> None:
    if _record_link_fetch(_ICON_FETCH, url):
        link_icon_store.maybe_enqueue_fetch(url)


def _enqueue_link_fetches(url: str) -> None:
    """A cached render's request again: the link's title, or once titled its site's icon."""
    if link_title_store.get_ok_title(url) is None:
        link_title_store.maybe_enqueue_fetch(url)
        return
    link_icon_store.maybe_enqueue_fetch(url)


@contextmanager
def recording_link_title_fetches() -> Iterator[List[Tuple[str, str]]]:
    assert _LINK_TITLE_FETCH_RECORDER.get() is None, "link-title fetch recording does not nest"
    recorded: List[Tuple[str, str]] = []
    reset_token = _LINK_TITLE_FETCH_RECORDER.set(recorded)
    try:
        yield recorded
    finally:
        _LINK_TITLE_FETCH_RECORDER.reset(reset_token)


def replay_link_title_fetches(requests: Tuple[Tuple[str, str], ...]) -> None:
    for kind, url in requests:
        if kind == _ICON_FETCH:
            link_icon_store.maybe_enqueue_fetch(url)
            continue
        assert kind == _TITLE_FETCH, f"unknown link fetch: {kind}"
        _enqueue_link_fetches(url)


def render_standalone_link_title_html(text: str) -> str | None:
    if not isinstance(text, str):
        raise TypeError("text must be a string")
    stripped = text.strip()
    if stripped == "":
        return None

    match = _PLAIN_URL_RE.fullmatch(stripped)
    if match is None:
        return None
    link_text, trailing_suffix = _split_trailing_url_punctuation(match.group(0))
    if link_text != stripped or trailing_suffix != "":
        return None

    return _link_title_html(link_text)


# A bare address's fetched title as every web link shows it: the site's icon, the title,
# " · domain"; None (its title asked for) until the title is known.
def _link_title_html(url: str) -> str | None:
    title = link_title_store.get_ok_title(url)
    if title is None:
        _request_link_title_fetch(url)
        return None
    return f'{_link_icon_html(url)}<span class="link-title-text">{html.escape(title)}</span>{_link_domain_html(url)}'


# The sites the notes shown above the one being drawn link to (its ancestors, as far up as
# they are shown): its links to those sites show their text alone, no icon and no
# " · domain" (docs/ui/content-formatting.md, Links In View Mode). Nothing is shown above a
# note drawn on its own (a preview, an embed's note), so nothing is left out there.
_SITES_SHOWN_ABOVE: ContextVar[FrozenSet[str]] = ContextVar("sites_shown_above", default=frozenset())
_WEB_LINK_HREF_RE = re.compile(r"""<a\b[^>]*?\bhref\s*=\s*(?P<quote>["'])(?P<url>https?://[^"']+)(?P=quote)""", re.IGNORECASE)


@contextmanager
def showing_sites_above(sites: FrozenSet[str]) -> Iterator[None]:
    """Draw with these sites already linked from the notes shown above."""
    if not isinstance(sites, frozenset):
        raise TypeError(f"sites must be a frozenset, got {type(sites)}")
    reset_token = _SITES_SHOWN_ABOVE.set(sites)
    try:
        yield
    finally:
        _SITES_SHOWN_ABOVE.reset(reset_token)


def sites_shown_above() -> FrozenSet[str]:
    """The sites linked from the notes shown above the one being drawn."""
    return _SITES_SHOWN_ABOVE.get()


def urls_linked_in(content_html: str) -> FrozenSet[str]:
    """The web addresses a note's text links to, anywhere in it: its links and its bare addresses."""
    if not isinstance(content_html, str):
        raise TypeError(f"content_html must be a string, got {type(content_html)}")
    urls = [html.unescape(match.group("url")) for match in _WEB_LINK_HREF_RE.finditer(content_html)]
    urls.extend(find_plain_text_urls(strip_html(content_html)))
    return frozenset(urls)


def sites_linked_in(content_html: str) -> FrozenSet[str]:
    """The sites a note's text links to, anywhere in it: its links and its bare addresses."""
    return frozenset(site_of_url(url) for url in urls_linked_in(content_html) if urllib.parse.urlsplit(url).hostname)


def _is_site_shown_above(url: str) -> bool:
    sites = _SITES_SHOWN_ABOVE.get()
    return len(sites) > 0 and site_of_url(url) in sites


# The site's icon before a web link (docs/ui/content-formatting.md); '' (and asked for) until known.
def _link_icon_html(url: str) -> str:
    if _is_site_shown_above(url):
        return ""
    icon_png_base64 = link_icon_store.get_icon_base64(url)
    if icon_png_base64 is None:
        _request_link_icon_fetch(url)
        return ""
    return f'<img class="link-title-icon" src="data:image/png;base64,{icon_png_base64}" alt="">'


def _link_domain_html(url: str) -> str:
    if _is_site_shown_above(url):
        return ""
    return f'<span class="link-title-domain"> · {html.escape(display_domain_for_url(url))}</span>'


def _split_trailing_url_punctuation(raw_url: str) -> Tuple[str, str]:
    if not isinstance(raw_url, str):
        raise TypeError(f"raw_url must be a string, got {type(raw_url)}")
    if raw_url == "":
        return "", ""

    url_text = raw_url
    suffix = ""
    while url_text:
        last_char = url_text[-1]
        if last_char in {".", ",", "!", "?", ";", ":", "'", '"'}:
            suffix = last_char + suffix
            url_text = url_text[:-1]
            continue
        if last_char == ")":
            if url_text.count(")") > url_text.count("("):
                suffix = ")" + suffix
                url_text = url_text[:-1]
                continue
            break
        if last_char == "]":
            if url_text.count("]") > url_text.count("["):
                suffix = "]" + suffix
                url_text = url_text[:-1]
                continue
            break
        if last_char == "}":
            if url_text.count("}") > url_text.count("{"):
                suffix = "}" + suffix
                url_text = url_text[:-1]
                continue
            break
        break

    return url_text, suffix


def _normalize_anchor_tag(tag_html: str) -> str:
    if not isinstance(tag_html, str):
        raise TypeError(f"tag_html must be a string, got {type(tag_html)}")
    if not _ANCHOR_START_TAG_RE.match(tag_html):
        return tag_html

    href_match = _ANCHOR_HREF_ATTR_RE.search(tag_html)
    if href_match is None:
        return tag_html
    href_value = href_match.group("value")
    if href_value.startswith("#"):
        return tag_html

    normalized = _ensure_anchor_target_attr(tag_html)
    normalized = _ensure_anchor_rel_attr(normalized)
    return normalized


def _ensure_anchor_target_attr(tag_html: str) -> str:
    if _ANCHOR_TARGET_ATTR_RE.search(tag_html):
        return _ANCHOR_TARGET_ATTR_RE.sub(r'\1\2_blank\2', tag_html, count=1)
    if tag_html.endswith(_SELF_CLOSING_TAG_END):
        return f'{tag_html[:-len(_SELF_CLOSING_TAG_END)]} target="_blank"/>'
    return f'{tag_html[:-1]} target="_blank">'


def _ensure_anchor_rel_attr(tag_html: str) -> str:
    rel_match = _ANCHOR_REL_ATTR_RE.search(tag_html)
    if rel_match is not None:
        existing_tokens = rel_match.group("value").split()
        merged_tokens = list(existing_tokens)
        for token in _NEW_TAB_REL_TOKENS:
            if token not in merged_tokens:
                merged_tokens.append(token)
        merged_value = " ".join(merged_tokens)
        return _ANCHOR_REL_ATTR_RE.sub(
            rf'\1\2{merged_value}\2',
            tag_html,
            count=1,
        )
    if tag_html.endswith(_SELF_CLOSING_TAG_END):
        return f'{tag_html[:-len(_SELF_CLOSING_TAG_END)]} rel="noopener noreferrer"/>'
    return f'{tag_html[:-1]} rel="noopener noreferrer">'


def find_list_style(tags: str) -> str | None:
    if not isinstance(tags, str):
        raise TypeError("tags must be a string")

    list_style = None
    tokens = _tokenize_tag_bar(tags)
    for token in tokens:
        base, wrapper = _unwrap_tag_token(token)
        if wrapper is not None:
            continue
        if base.startswith("@"):
            tag_name = base[1:].casefold()
            if tag_name in _LIST_STYLE_TAGS:
                list_style = _LIST_STYLE_TAGS[tag_name]
    return list_style


def _add_implied_meta_tags(*, tags: str, config: MetaTagConfig) -> MetaTagConfig:
    if not isinstance(tags, str):
        raise TypeError("tags must be a string")
    if not isinstance(config, MetaTagConfig):
        raise TypeError("config must be a MetaTagConfig")

    ontology = get_ontology_if_ready()
    if ontology is None or ontology.is_empty:
        return config

    global_tags = set(config.global_tags)
    scoped_tags: Dict[Tuple[str, int], Set[str]] = {
        key: set(tag_names) for key, tag_names in config.scoped_tags.items()
    }
    for token in _tokenize_tag_bar(tags):
        base, wrapper = _unwrap_tag_token(token)
        source_terms = frozenset(
            term
            for term in base.split()
            if term and not term.startswith("@")
        )
        if not source_terms:
            continue
        implied_terms = ontology.infer_implication_only(base_tags=source_terms)
        implied_meta_tags: Set[str] = set()
        for term in implied_terms:
            if not term.startswith("@") or term == "@":
                continue
            tag_name = _canonical_meta_tag_name(term[1:].casefold())
            if _is_formatting_meta_tag_name(tag_name):
                implied_meta_tags.add(tag_name)
        if not implied_meta_tags:
            continue
        if wrapper is None:
            global_tags.update(implied_meta_tags)
            continue
        assert wrapper in config.wrappers_to_consume
        if wrapper not in scoped_tags:
            scoped_tags[wrapper] = set()
        scoped_tags[wrapper].update(implied_meta_tags)

    return MetaTagConfig(
        global_tags=frozenset(global_tags),
        wrappers_to_consume=config.wrappers_to_consume,
        scoped_tags={
            key: frozenset(tag_names) for key, tag_names in scoped_tags.items()
        },
        scoped_renderers=config.scoped_renderers,
    )


def _find_first_renderer_tag(tags: str) -> str | None:
    tokens = _tokenize_tag_bar(tags)
    for token in tokens:
        base, wrapper = _unwrap_tag_token(token)
        if wrapper is not None:
            continue
        if not base.startswith("@"):
            continue
        tag_name = base[1:].casefold()
        if _is_renderer_tag_name(tag_name):
            return tag_name
    return None


def is_markdown_note(tags: str) -> bool:
    """Whether a note is drawn as Markdown: @markdown is its renderer."""
    return _find_first_renderer_tag(tags) == "markdown"


def kept_from_markdown(rendered_html: str, *, is_block: bool) -> str:
    """Drawn HTML (a reference) written into a Markdown note's source so that the Markdown
    pass leaves it whole and puts it back after (_render_markdown_meta), as scoped regions
    are: inline in its paragraph, or a block as a paragraph of its own."""
    if is_block:
        return _encode_block_placeholder(rendered_html)
    return _encode_inline_placeholder(rendered_html)


def is_password_note(tags: str) -> bool:
    """A note whose value is a password: tagged @password for the whole note."""
    if not isinstance(tags, str):
        raise TypeError(f"tags must be a string, got {type(tags)}")
    return _find_global_credential_tag(tags) == "password"


def is_username_note(tags: str) -> bool:
    """A note whose value is a username: tagged @username (and not @password)."""
    if not isinstance(tags, str):
        raise TypeError(f"tags must be a string, got {type(tags)}")
    return _find_global_credential_tag(tags) == "username"


def _find_global_credential_tag(tags: str) -> str | None:
    tokens = _tokenize_tag_bar(tags)
    found_password = False
    found_username = False
    for token in tokens:
        base, wrapper = _unwrap_tag_token(token)
        if wrapper is not None:
            continue
        if not base.startswith("@"):
            continue
        tag_name = base[1:].casefold()
        if tag_name == "password":
            found_password = True
            continue
        if tag_name == "username":
            found_username = True
            continue

    if found_password:
        return "password"
    if found_username:
        return "username"
    return None


def _find_global_email_tag(tags: str) -> str | None:
    tokens = _tokenize_tag_bar(tags)
    for token in tokens:
        base, wrapper = _unwrap_tag_token(token)
        if wrapper is not None:
            continue
        if base.casefold() == "@email":
            return "email"
    return None


def _render_credential_meta(
    *,
    content_html: str,
    credential_tag: str,
    formatting_tags: FrozenSet[str],
    credentials: CredentialDisplay,
) -> str:
    if credential_tag not in _CREDENTIAL_TAGS:
        raise KeyError(f"Unknown credential meta tag: {credential_tag}")
    if not isinstance(credentials, CredentialDisplay):
        raise TypeError(f"credentials must be a CredentialDisplay, got {type(credentials)}")

    credential_meta = _CREDENTIAL_META[credential_tag]
    label_text = credential_meta["label"]
    icon_html = credential_meta["icon"]

    extra_classes = ""
    if formatting_tags:
        extra_classes = _meta_classes_for_tag_names(formatting_tags)

    value_class = "meta-credential-value"
    if extra_classes:
        value_class = f"{value_class} {extra_classes}"
    size_style_attr = _meta_size_style_attr(formatting_tags)
    value_html = _credential_value_html(
        value_text=strip_html(content_html), credential_tag=credential_tag, credentials=credentials,
        value_class=value_class, style_attr=size_style_attr,
    )

    return (
        f'<div class="meta-credential meta-credential-{credential_tag}">'
        # The icon says what the value is, on hover and to screen readers.
        f'<span class="meta-credential-icon" role="img" title="{label_text}" aria-label="{label_text}">{icon_html}</span>'
        f"{value_html}"
        "</div>"
    )


def _credential_value_html(
    *, value_text: str, credential_tag: str, credentials: CredentialDisplay, value_class: str, style_attr: str,
) -> str:
    """A credential's click-to-copy value: its text, or CREDENTIAL_MASK where it is hidden
    (HIDDEN: nothing to copy) and for a password in MetaList (DOTS: the value only in
    data-copy-value, never the page's text; the maintainer, 2026-11-03)."""
    assert credential_tag in _CREDENTIAL_TAGS
    if credentials is CredentialDisplay.HIDDEN:
        return f'<span class="{value_class}"{style_attr} data-redacted="true" data-copy-value="{CREDENTIAL_MASK}">{CREDENTIAL_MASK}</span>'
    escaped_value = html.escape(value_text, quote=True)
    if credentials is CredentialDisplay.DOTS and credential_tag == "password":
        return (
            f'<span class="{value_class}"{style_attr} role="img" aria-label="{_HIDDEN_PASSWORD_LABEL}" '
            f'data-copy-value="{escaped_value}">{CREDENTIAL_MASK}</span>'
        )
    return f'<span class="{value_class}"{style_attr} data-copy-value="{escaped_value}">{escaped_value}</span>'


# A credential note's row inside a link to it (docs/ui/references.md): the same icon and
# click-to-copy value as the note's own row (a password as dots), in a span to sit in a line.
def render_credential_link_row(*, content_html: str, credential_tag: str, credentials: CredentialDisplay) -> str:
    if credential_tag not in _CREDENTIAL_TAGS:
        raise KeyError(f"Unknown credential meta tag: {credential_tag}")
    if credentials is CredentialDisplay.HIDDEN:
        raise ValueError("a link to a credential note is its row only where credentials are not hidden")
    credential_meta = _CREDENTIAL_META[credential_tag]
    label_text = credential_meta["label"]
    value_html = _credential_value_html(
        value_text=strip_html(content_html), credential_tag=credential_tag, credentials=credentials,
        value_class="meta-credential-value", style_attr="",
    )
    return (
        f'<span class="meta-credential meta-credential-{credential_tag}">'
        f'<span class="meta-credential-icon" role="img" title="{label_text}" aria-label="{label_text}">{credential_meta["icon"]}</span>'
        f"{value_html}"
        "</span>"
    )


def _render_scoped_password(*, content_html: str, formatting_tags: FrozenSet[str]) -> str:
    """A password region in a note's text: the password note's icon and click-to-copy value
    (dots in MetaList, the mask where credentials are hidden), in a span to sit in its line."""
    credentials = _CREDENTIALS_IN_RENDER.get()
    credential_meta = _CREDENTIAL_META[_SCOPED_PASSWORD]
    label_text = credential_meta["label"]
    value_class = "meta-credential-value"
    if formatting_tags:
        value_class = f"{value_class} {_meta_classes_for_tag_names(formatting_tags)}"
    value_html = _credential_value_html(
        value_text=strip_html(content_html), credential_tag=_SCOPED_PASSWORD, credentials=credentials,
        value_class=value_class, style_attr=_meta_size_style_attr(formatting_tags),
    )
    return (
        f'<span class="meta-credential meta-credential-{_SCOPED_PASSWORD} meta-credential-scoped">'
        f'<span class="meta-credential-icon" role="img" title="{label_text}" aria-label="{label_text}">{credential_meta["icon"]}</span>'
        f"{value_html}"
        "</span>"
    )


def holds_password(tags: str) -> bool:
    """A note that is a password (@password) or has one in its text (`((@password))`)."""
    if is_password_note(tags):
        return True
    return len(_scoped_password_wrappers(tags)) > 0


def _scoped_password_wrappers(tags: str) -> FrozenSet[Tuple[str, int]]:
    """The wrappers whose regions are passwords in a note with these tags (`((@password))`)."""
    renderers = _parse_meta_tags(tags).scoped_renderers
    return frozenset(key for key, render_tag in renderers.items() if render_tag == _SCOPED_PASSWORD)


def _delimiter_run_re(char: str, depth: int) -> re.Pattern[str]:
    """A run of exactly `depth` of `char`, as the renderer counts one (_count_run)."""
    escaped = re.escape(char)
    return re.compile(f"(?<!{escaped}){escaped}{{{depth}}}(?!{escaped})")


def redact_scoped_passwords(text: str, tags: str) -> str:
    """`text` (a note's plain text) for the AI: each password region, delimiters and all, as
    SCOPED_PASSWORD_REDACTION."""
    return _replace_scoped_passwords(text, tags, SCOPED_PASSWORD_REDACTION)


def text_shown_without_passwords(text: str, tags: str) -> str:
    """Text taken from a note to show elsewhere (its first line in a link, a caption, a
    suggestion, a snippet): a password note's as CREDENTIAL_MASK, and in any other note each
    password region as CREDENTIAL_MASK, as MetaList draws it."""
    if is_password_note(tags):
        return CREDENTIAL_MASK
    return _replace_scoped_passwords(text, tags, CREDENTIAL_MASK)


@dataclass(frozen=True)
class ScopedPasswordRegion:
    """One password region of a note's plain text: its delimiters and the password between them.
    closer is "" for a region the note never closes, which runs to the end as the renderer
    draws it."""

    opener: str
    value: str
    closer: str


def has_scoped_password_tag(tags: str) -> bool:
    """Whether a note's tags mark password regions in its text (`((@password))`): without one its
    text holds none, whatever it says."""
    if not isinstance(tags, str):
        raise TypeError(f"tags must be a string, got {type(tags)}")
    return _WRAPPER_OPENER_RE.search(tags) is not None and _SCOPED_PASSWORD in tags.casefold()


def scoped_password_regions(text: str, tags: str) -> List[ScopedPasswordRegion]:
    """Each password region of `text` (a note's plain text), in order, found as
    _replace_scoped_passwords finds them (Password Audit, docs/ui/password-audit.md)."""
    if not isinstance(text, str):
        raise TypeError(f"text must be a string, got {type(text)}")
    if not isinstance(tags, str):
        raise TypeError(f"tags must be a string, got {type(tags)}")
    if not has_scoped_password_tag(tags):
        return []
    wrappers = _scoped_password_wrappers(tags)
    openers = {key: _delimiter_run_re(key[0], key[1]) for key in wrappers}
    closers = {key: _delimiter_run_re(_OPEN_TO_CLOSE[key[0]], key[1]) for key in wrappers}
    regions: List[ScopedPasswordRegion] = []
    index = 0
    while True:
        found = [(match.start(), key, match) for key, opener in openers.items()
                 if (match := opener.search(text, index)) is not None]
        if not found:
            return regions
        _start, key, opened = min(found, key=lambda entry: entry[0])
        closed = closers[key].search(text, opened.end())
        if closed is None:
            regions.append(ScopedPasswordRegion(opener=opened.group(0), value=text[opened.end():], closer=""))
            return regions
        regions.append(ScopedPasswordRegion(opener=opened.group(0), value=text[opened.end():closed.start()], closer=closed.group(0)))
        index = closed.end()


def _replace_scoped_passwords(text: str, tags: str, replacement: str) -> str:
    """`text` (a note's plain text) with each password region, delimiters and all, as
    `replacement`. A region the note never closes runs to the end: the text after an
    unclosed opener may be a password (the renderer draws it so too). A region the renderer
    would leave as text (inside another renderer's region) is replaced too: more hidden
    than shown is the safe side."""
    if not isinstance(text, str):
        raise TypeError(f"text must be a string, got {type(text)}")
    if not isinstance(tags, str):
        raise TypeError(f"tags must be a string, got {type(tags)}")
    # Every note the AI reads passes here: most have no wrapped tag at all.
    if _WRAPPER_OPENER_RE.search(tags) is None or _SCOPED_PASSWORD not in tags.casefold():
        return text
    wrappers = _scoped_password_wrappers(tags)
    if not wrappers:
        return text
    openers = {key: _delimiter_run_re(key[0], key[1]) for key in wrappers}
    closers = {key: _delimiter_run_re(_OPEN_TO_CLOSE[key[0]], key[1]) for key in wrappers}
    kept: List[str] = []
    index = 0
    while True:
        found = [(match.start(), key, match) for key, opener in openers.items()
                 if (match := opener.search(text, index)) is not None]
        if not found:
            kept.append(text[index:])
            return "".join(kept)
        start, key, opened = min(found, key=lambda entry: entry[0])
        kept.append(text[index:start])
        kept.append(replacement)
        closed = closers[key].search(text, opened.end())
        if closed is None:
            return "".join(kept)
        index = closed.end()


def _render_email_meta(
    *,
    content_html: str,
    email_tag: str,
    formatting_tags: FrozenSet[str],
) -> str:
    if email_tag not in _EMAIL_TAGS:
        raise KeyError(f"Unknown email meta tag: {email_tag}")

    email_meta = _EMAIL_META[email_tag]
    label_text = email_meta["label"]
    icon_html = email_meta["icon"]

    value_text = strip_html(content_html)
    escaped_value = html.escape(value_text, quote=True)
    href_value = urllib.parse.quote(value_text, safe="@._+-")

    extra_classes = ""
    if formatting_tags:
        extra_classes = _meta_classes_for_tag_names(formatting_tags)

    value_class = "meta-email-value"
    if extra_classes:
        value_class = f"{value_class} {extra_classes}"
    size_style_attr = _meta_size_style_attr(formatting_tags)

    return (
        '<div class="meta-email">'
        f'<span class="meta-email-icon" role="img" title="{label_text}" aria-label="{label_text}">{icon_html}</span>'
        f'<a class="{value_class}"{size_style_attr} href="mailto:{href_value}">{escaped_value}</a>'
        "</div>"
    )


def _find_global_status_tag(tags: str) -> str | None:
    tokens = _tokenize_tag_bar(tags)
    found_todo = False
    found_done = False
    for token in tokens:
        base, wrapper = _unwrap_tag_token(token)
        if wrapper is not None:
            continue
        if not base.startswith("@"):
            continue
        tag_name = base[1:].casefold()
        if tag_name == "done":
            found_done = True
            continue
        if tag_name == "todo":
            found_todo = True
            continue

    if found_done:
        return "done"
    if found_todo:
        return "todo"
    return None


def _render_status_meta(
    *,
    content_html: str,
    status_tag: str,
    formatting_tags: FrozenSet[str],
) -> str:
    if status_tag not in _STATUS_TAGS:
        raise KeyError(f"Unknown status meta tag: {status_tag}")

    status_meta = _STATUS_META[status_tag]
    icon_html = status_meta["icon"]

    text_class = "meta-status-text"
    formatted_content = content_html
    if formatting_tags:
        if _should_use_box_wrapper(formatting_tags):
            formatted_content = _wrap_meta_html(
                inner_html=content_html,
                tag_names=formatting_tags,
                wrapper_class="meta-status-format",
                copy_attr="",
                allow_block_wrapper=True,
            )
        else:
            extra_classes = _meta_classes_for_tag_names(formatting_tags)
            if extra_classes:
                text_class = f"{text_class} {extra_classes}"

    return (
        f'<div class="meta-status meta-status-{status_tag}">'
        f'<span class="meta-status-toggle" data-status="{status_tag}">{icon_html}</span>'
        f'<div class="{text_class}">{formatted_content}</div>'
        "</div>"
    )


def _render_shell_meta(*, content_html: str, formatting_tags: FrozenSet[str]) -> str:
    raw_text = _extract_plain_text(content_html)
    escaped_text = html.escape(raw_text, quote=False)
    copy_attr = _copyable_attr(formatting_tags, raw_text)

    extra_classes = ""
    if formatting_tags:
        extra_classes = _meta_classes_for_tag_names(formatting_tags)

    code_class = "meta-shell-code"
    if extra_classes:
        code_class = f"{code_class} {extra_classes}"
    size_style_attr = _meta_size_style_attr(formatting_tags)

    return (
        f'<div class="meta-shell"{copy_attr}>'
        f'<pre class="meta-shell-script"><code class="{code_class}"{size_style_attr}>{escaped_text}</code></pre>'
        '<div class="meta-shell-output" aria-live="polite"></div>'
        "</div>"
    )


def _render_markdown_meta(
    *, content_html: str, formatting_tags: FrozenSet[str], takes_footnotes: bool,
) -> tuple[str, list[tuple[str, str]]]:
    raw_text = _extract_plain_text(content_html)
    copy_attr = _copyable_attr(formatting_tags, raw_text)
    note_markdown = render_note_markdown(raw_text, takes_footnotes=takes_footnotes)
    rendered_markdown = _replace_block_placeholders(_replace_inline_placeholders(note_markdown.html))

    extra_classes = ""
    if formatting_tags:
        extra_classes = _meta_classes_for_tag_names(formatting_tags)

    block_class = "meta-markdown"
    if extra_classes:
        block_class = f"{block_class} {extra_classes}"
    size_style_attr = _meta_size_style_attr(formatting_tags)

    markdown_html = (
        f'<div class="{block_class}"{size_style_attr} data-markdown-rendered="true"{copy_attr}>'
        f"{_linkify_view_links(rendered_markdown)}"
        "</div>"
    )
    return markdown_html, note_markdown.footnotes


def _render_latex_meta(*, content_html: str, formatting_tags: FrozenSet[str]) -> str:
    raw_text = _extract_plain_text(content_html)
    return _render_latex_container(
        raw_text=raw_text,
        formatting_tags=formatting_tags,
        wrapper_tag="div",
    )


def _render_scoped_renderer(
    *,
    render_tag: str,
    content_html: str,
    formatting_tags: FrozenSet[str],
    wrappers_to_consume: FrozenSet[Tuple[str, int]],
    scoped_tags: Mapping[Tuple[str, int], FrozenSet[str]],
    scoped_renderers: Mapping[Tuple[str, int], str],
    render_key: Tuple[str, int] | None,
    protect_from_markdown: bool,
) -> str:
    rendered_html = _draw_scoped_region(
        render_tag=render_tag, content_html=content_html, formatting_tags=formatting_tags,
        wrappers_to_consume=wrappers_to_consume, scoped_tags=scoped_tags, scoped_renderers=scoped_renderers,
        render_key=render_key,
    )
    if not protect_from_markdown:
        return rendered_html
    if render_tag in _INLINE_SCOPED_RENDERERS:
        return _encode_inline_placeholder(rendered_html)
    return _encode_block_placeholder(rendered_html)


def _draw_scoped_region(
    *,
    render_tag: str,
    content_html: str,
    formatting_tags: FrozenSet[str],
    wrappers_to_consume: FrozenSet[Tuple[str, int]],
    scoped_tags: Mapping[Tuple[str, int], FrozenSet[str]],
    scoped_renderers: Mapping[Tuple[str, int], str],
    render_key: Tuple[str, int] | None,
) -> str:
    if render_tag == _SCOPED_PASSWORD:
        return _render_scoped_password(content_html=content_html, formatting_tags=formatting_tags)
    if render_tag == "latex":
        raw_text = _extract_plain_text(content_html)
        return _render_latex_container(
            raw_text=raw_text,
            formatting_tags=formatting_tags,
            wrapper_tag="span",
        )
    if render_tag == "csv":
        filtered_wrappers = wrappers_to_consume
        filtered_scoped = scoped_tags
        filtered_renderers = scoped_renderers
        if render_key is not None:
            filtered_wrappers = frozenset(
                key for key in wrappers_to_consume if key != render_key
            )
            filtered_scoped = {
                key: value for key, value in scoped_tags.items() if key != render_key
            }
            filtered_renderers = {
                key: value for key, value in scoped_renderers.items() if key != render_key
            }
        return _render_csv_meta(
            content_html=content_html,
            formatting_tags=formatting_tags,
            inline=True,
            cell_wrappers=filtered_wrappers,
            cell_scoped_tags=filtered_scoped,
            cell_scoped_renderers=filtered_renderers,
        )
    if render_tag == "markdown":
        markdown_html, markdown_footnotes = _render_markdown_meta(
            content_html=content_html,
            formatting_tags=formatting_tags,
            takes_footnotes=False,
        )
        assert markdown_footnotes == [], "a Markdown region takes no footnotes"
        return markdown_html
    if render_tag == "json":
        return _render_json_meta(
            content_html=content_html,
            formatting_tags=formatting_tags,
        )
    if render_tag == "shell":
        return _render_shell_meta(
            content_html=content_html,
            formatting_tags=formatting_tags,
        )
    if render_tag == "chess":
        return _render_chess_meta(
            content_html=content_html,
            formatting_tags=formatting_tags,
        )
    if render_tag == "diff":
        return _render_diff_meta(
            content_html=content_html,
            formatting_tags=formatting_tags,
        )
    if render_tag == "mermaid":
        return render_mermaid_meta(
            content_html=content_html,
            formatting_tags=formatting_tags,
        )
    code_language = parse_code_tag_language(render_tag)
    if code_language is not None:
        return _render_code_meta(
            content_html=content_html,
            language=code_language,
            formatting_tags=formatting_tags,
        )
    raise KeyError(f"Unknown scoped renderer: {render_tag}")


def _should_use_box_wrapper(tag_names: Set[str] | FrozenSet[str]) -> bool:
    if "strikethrough" in tag_names or "highlight" in tag_names:
        return True
    return any(tag_name.startswith("size=") for tag_name in tag_names)


def _requires_layout_box(tag_names: Set[str] | FrozenSet[str]) -> bool:
    return any(tag_name.startswith("size=") for tag_name in tag_names)


def _html_contains_block_elements(content_html: str) -> bool:
    if not isinstance(content_html, str):
        raise TypeError("content_html must be a string")
    return _BLOCK_HTML_TAG_RE.search(content_html) is not None


def _wrap_meta_html(
    *,
    inner_html: str,
    tag_names: Set[str] | FrozenSet[str],
    wrapper_class: str,
    copy_attr: str,
    allow_block_wrapper: bool,
) -> str:
    if not isinstance(inner_html, str):
        raise TypeError("inner_html must be a string")
    if not isinstance(wrapper_class, str) or wrapper_class == "":
        raise TypeError("wrapper_class must be a non-empty string")
    if not isinstance(copy_attr, str):
        raise TypeError("copy_attr must be a string")

    classes = _meta_classes_for_tag_names(tag_names)
    if classes == "":
        raise AssertionError("Formatted wrapper requires at least one CSS class")

    class_names: List[str] = [wrapper_class]
    wrapper_tag = "span"
    if _should_use_box_wrapper(tag_names):
        if allow_block_wrapper and _html_contains_block_elements(inner_html):
            wrapper_tag = "div"
            class_names.append("meta-box-block")
        else:
            class_names.append("meta-box-inline")
    class_names.append(classes)
    class_attr = " ".join(class_names)
    size_style_attr = _meta_size_style_attr(tag_names)
    return (
        f'<{wrapper_tag} class="{class_attr}"{size_style_attr}{copy_attr}>'
        f"{inner_html}</{wrapper_tag}>"
    )


def _encode_inline_placeholder(rendered_html: str) -> str:
    if not isinstance(rendered_html, str):
        raise TypeError("rendered_html must be a string")
    encoded = base64.b64encode(rendered_html.encode("utf-8")).decode("ascii")
    return f"{_LATEX_PLACEHOLDER_PREFIX}{encoded}{_LATEX_PLACEHOLDER_SUFFIX}"


def _encode_block_placeholder(rendered_html: str) -> str:
    if not isinstance(rendered_html, str):
        raise TypeError("rendered_html must be a string")
    encoded = base64.b64encode(rendered_html.encode("utf-8")).decode("ascii")
    return f"{_BLOCK_SEPARATOR}{_BLOCK_PLACEHOLDER_PREFIX}{encoded}{_BLOCK_PLACEHOLDER_SUFFIX}{_BLOCK_SEPARATOR}"


# A block's own paragraph becomes the block. One Markdown kept inside something else (a
# list item, a table cell) becomes the block there.
def _replace_block_placeholders(html_text: str) -> str:
    if not isinstance(html_text, str):
        raise TypeError("html_text must be a string")

    def decoded(match: re.Match[str]) -> str:
        return base64.b64decode(match.group(1).encode("ascii")).decode("utf-8")

    return _BLOCK_PLACEHOLDER_RE.sub(decoded, _BLOCK_PARAGRAPH_RE.sub(decoded, html_text))


def _replace_inline_placeholders(html_text: str) -> str:
    if not isinstance(html_text, str):
        raise TypeError("html_text must be a string")

    def replace_match(match: re.Match[str]) -> str:
        encoded_html = match.group(1)
        decoded_html = base64.b64decode(encoded_html.encode("ascii")).decode("utf-8")
        return decoded_html

    return _LATEX_PLACEHOLDER_RE.sub(replace_match, html_text)


def _parse_meta_tags(tags: str) -> MetaTagConfig:
    tokens = _tokenize_tag_bar(tags)
    global_tags: Set[str] = set()
    wrappers_to_consume: Set[Tuple[str, int]] = set()
    scoped: Dict[Tuple[str, int], Set[str]] = {}
    scoped_renderers: Dict[Tuple[str, int], str] = {}

    for token in tokens:
        base, wrapper = _unwrap_tag_token(token)
        if wrapper is None:
            if not base.startswith("@") or base == "@":
                continue
            tag_name = _canonical_meta_tag_name(base[1:].casefold())
            if not _is_formatting_meta_tag_name(tag_name):
                continue
            if tag_name == "footnote":
                continue
            global_tags.add(tag_name)
            continue

        inner_tokens = [inner for inner in base.split() if inner]
        if not inner_tokens:
            continue

        opener, depth = wrapper
        key = (opener, depth)
        wrappers_to_consume.add(key)
        for inner in inner_tokens:
            if not inner.startswith("@") or inner == "@":
                continue
            tag_name = _canonical_meta_tag_name(inner[1:].casefold())
            # A password region is one whatever else its wrapper names: no other renderer
            # may draw its text.
            if tag_name == _SCOPED_PASSWORD:
                scoped_renderers[key] = _SCOPED_PASSWORD
                continue
            if not _is_formatting_meta_tag_name(tag_name):
                if key in scoped_renderers and scoped_renderers[key] == _SCOPED_PASSWORD:
                    continue
                if _is_renderer_tag_name(tag_name):
                    existing = None
                    if key in scoped_renderers:
                        existing = scoped_renderers[key]
                    if existing is not None and existing != tag_name:
                        continue
                    scoped_renderers[key] = tag_name
                continue
            if key not in scoped:
                scoped[key] = set()
            scoped[key].add(tag_name)

    frozen_scoped: Dict[Tuple[str, int], FrozenSet[str]] = {
        key: frozenset(value) for key, value in scoped.items()
    }
    return MetaTagConfig(
        global_tags=frozenset(global_tags),
        wrappers_to_consume=frozenset(wrappers_to_consume),
        scoped_tags=frozen_scoped,
        scoped_renderers=dict(scoped_renderers),
    )


def _tokenize_tag_bar(tags: str) -> List[str]:
    # Without comments, wrapper openers or quoted values the scanner below only
    # splits on whitespace (str.isspace, the same set str.split uses), so take
    # the C-speed path for plain tag strings.
    if "/*" not in tags and VALUE_QUOTE not in tags and _WRAPPER_OPENER_RE.search(tags) is None:
        return tags.split()
    return _scan_tag_bar_tokens(tags)


def _scan_tag_bar_tokens(tags: str) -> List[str]:
    tokens: List[str] = []
    index = 0
    while index < len(tags):
        while index < len(tags) and tags[index].isspace():
            index += 1
        if index >= len(tags):
            break

        if tags.startswith(COMMENT_OPEN, index):
            end = tags.find(COMMENT_CLOSE, index + len(COMMENT_OPEN))
            if end == -1:
                break
            index = end + len(COMMENT_CLOSE)
            continue

        start = index
        opener = tags[index]
        if opener in _OPEN_TO_CLOSE:
            opener_run = 1
            while index + opener_run < len(tags) and tags[index + opener_run] == opener:
                opener_run += 1
            if opener_run <= MAX_DELIMITER_DEPTH:
                closer = _OPEN_TO_CLOSE[opener]
                needle = closer * opener_run
                close_at = tags.find(needle, index + opener_run)
                if close_at != -1:
                    index = close_at + opener_run
                    token = tags[start:index]
                    if token:
                        tokens.append(token)
                    continue

        # A quoted value (author="Ursula Le Guin") keeps its spaces.
        index = token_end(tags, index)
        token = tags[start:index]
        if token:
            tokens.append(token)
    return tokens


def note_tags_include(tags: str, expected_tag: str) -> bool:
    if not isinstance(tags, str):
        raise TypeError("tags must be a string")
    if not isinstance(expected_tag, str) or expected_tag == "":
        raise TypeError("expected_tag must be a non-empty string")
    expected_key = expected_tag.casefold()
    return any(token.casefold() == expected_key for token in _tokenize_tag_bar(tags))


def _tokenize_tag_bar_preserving_comments(tags: str) -> List[str]:
    tokens: List[str] = []
    index = 0
    while index < len(tags):
        while index < len(tags) and tags[index].isspace():
            index += 1
        if index >= len(tags):
            break

        start = index
        if tags.startswith(COMMENT_OPEN, index):
            end = tags.find(COMMENT_CLOSE, index + len(COMMENT_OPEN))
            if end == -1:
                tokens.append(tags[start:])
                break
            index = end + len(COMMENT_CLOSE)
            tokens.append(tags[start:index])
            continue

        opener = tags[index]
        if opener in _OPEN_TO_CLOSE:
            opener_run = 1
            while index + opener_run < len(tags) and tags[index + opener_run] == opener:
                opener_run += 1
            if opener_run <= MAX_DELIMITER_DEPTH:
                closer = _OPEN_TO_CLOSE[opener]
                needle = closer * opener_run
                close_at = tags.find(needle, index + opener_run)
                if close_at != -1:
                    index = close_at + opener_run
                    tokens.append(tags[start:index])
                    continue

        index = token_end(tags, index)
        tokens.append(tags[start:index])
    return tokens


def _unwrap_tag_token(token: str) -> Tuple[str, Tuple[str, int] | None]:
    if not token:
        return token, None

    opener = token[0]
    if opener not in _OPEN_TO_CLOSE:
        return token, None

    opener_run = 1
    while opener_run < len(token) and token[opener_run] == opener:
        opener_run += 1
    if opener_run > MAX_DELIMITER_DEPTH:
        return token, None
    depth = opener_run

    closer = _OPEN_TO_CLOSE[opener]
    if len(token) < depth * _WRAPPER_RUNS_PER_TOKEN:
        return token, None

    if token[-1] != closer:
        return token, None

    closer_run = 1
    while closer_run < len(token) and token[-(closer_run + 1)] == closer:
        closer_run += 1
    if closer_run != depth:
        return token, None

    if token[-depth:] != closer * depth:
        return token, None

    inner = token[depth:-depth]
    if not inner:
        return token, None

    return inner, (opener, depth)


@dataclass(slots=True)
class _OpenFrame:
    opener: str
    closer: str
    depth: int
    placeholder_index: int
    opener_text: str
    open_html: str
    block_open_html: str
    close_html: str
    render_tag: str | None
    formatting_tags: FrozenSet[str] | None
    render_key: Tuple[str, int] | None
    renderer_nested_delimiter_depth: int
    was_crossed: bool
    block_close_placeholder_indices: List[int]
    block_open_placeholder_indices: List[int]
    # The inline elements (<b>, <a>, ...) opened inside the region and not yet closed.
    inline_elements_open_inside: int


def _apply_scoped_meta_tags(
    *,
    content_html: str,
    wrappers_to_consume: FrozenSet[Tuple[str, int]],
    scoped_tags: Mapping[Tuple[str, int], FrozenSet[str]],
    scoped_renderers: Mapping[Tuple[str, int], str],
    protect_from_markdown: bool,
) -> str:
    parts = re.split(r"(<[^>]+>)", content_html)
    output: List[str] = []
    stack: List[_OpenFrame] = []
    suspended_formatting_frames: List[_OpenFrame] = []

    for part in parts:
        if part.startswith("<") and part.endswith(">"):
            if _BLOCK_HTML_CLOSE_TAG_RE.fullmatch(part) is not None:
                has_active_renderer = any(frame.render_tag is not None for frame in stack)
                if not suspended_formatting_frames and not has_active_renderer:
                    suspended_formatting_frames = [
                        frame
                        for frame in stack
                        if frame.render_tag is None and frame.open_html != ""
                    ]
                    for frame in reversed(suspended_formatting_frames):
                        placeholder_index = len(output)
                        output.append("")
                        frame.block_close_placeholder_indices.append(placeholder_index)
            elif not _has_renderer_open(stack):
                suspended_formatting_frames.extend(
                    _frames_left_by_inline_tag(tag=part, output=output, stack=stack, suspended=suspended_formatting_frames)
                )
            output.append(part)
            continue
        if suspended_formatting_frames and part.strip() != "":
            live_suspended_frames = [
                frame
                for frame in suspended_formatting_frames
                if any(active_frame is frame for active_frame in stack)
            ]
            for frame in live_suspended_frames:
                placeholder_index = len(output)
                output.append("")
                frame.block_open_placeholder_indices.append(placeholder_index)
            suspended_formatting_frames = []
        _process_text_segment(
            text=part,
            output=output,
            stack=stack,
            wrappers_to_consume=wrappers_to_consume,
            scoped_tags=scoped_tags,
            scoped_renderers=scoped_renderers,
            escape_text=False,
            protect_from_markdown=protect_from_markdown,
        )

    _mask_open_password_region(output=output, stack=stack, protect_from_markdown=protect_from_markdown)
    for frame in stack:
        output[frame.placeholder_index] = frame.opener_text

    return _without_breaks_after_quotes("".join(output))


def _has_renderer_open(stack: Sequence[_OpenFrame]) -> bool:
    return any(frame.render_tag is not None for frame in stack)


def _frames_left_by_inline_tag(
    *, tag: str, output: List[str], stack: Sequence[_OpenFrame], suspended: Sequence[_OpenFrame],
) -> List[_OpenFrame]:
    """The styled regions an inline tag (not a block's, which the caller handles) takes the text
    out of: a closing tag whose element opened before the region did, as the `</b>` in
    `<b>{one</b> two}`. Each gets a place in `output` to close before the tag, and is returned
    to open again at the next text, as at a block's end: a span left open across the tag is
    closed there by the browser, and the style stopped where the bold ended (a user's report,
    2026-11-22). An element opened inside a region is counted, so its own closing tag is not
    taken for one."""
    inline = _INLINE_HTML_TAG_RE.fullmatch(tag)
    if inline is None or inline.group("name").lower() in _VOID_HTML_ELEMENTS or tag.endswith(_SELF_CLOSING_TAG_END) or _BLOCK_HTML_TAG_RE.match(tag) is not None:
        return []
    styled = [frame for frame in stack if frame.render_tag is None and frame.open_html != ""]
    if inline.group("closing") == "":
        for frame in styled:
            frame.inline_elements_open_inside += 1
        return []
    left: List[_OpenFrame] = []
    for frame in reversed(styled):
        if frame.inline_elements_open_inside > 0:
            frame.inline_elements_open_inside -= 1
        elif not any(waiting is frame for waiting in suspended):
            frame.block_close_placeholder_indices.append(len(output))
            output.append("")
            left.append(frame)
    return left


def _without_breaks_after_quotes(rendered_html: str) -> str:
    """rendered_html without the <br> right after a quote region: the region is a block
    (@quote, main.css), whose end already ends its line, so that <br> would leave an empty
    line under it (2026-10-31)."""
    if _QUOTE_CLASS not in rendered_html:
        return rendered_html
    kept: List[str] = []
    # For each open span, whether it is a quote's.
    open_spans: List[bool] = []
    drops_next_break = False
    for part in _HTML_TAG_SPLIT_RE.split(rendered_html):
        if part == "":
            continue
        if drops_next_break and _LINE_BREAK_TAG_RE.fullmatch(part) is not None:
            drops_next_break = False
            continue
        drops_next_break = False
        span = _SPAN_TAG_RE.fullmatch(part)
        if span is not None and span.group("closing") == "" and not part.endswith(_SELF_CLOSING_TAG_END):
            open_spans.append(_QUOTE_CLASS in _span_classes(part))
        elif span is not None and span.group("closing") != "" and len(open_spans) > 0:
            drops_next_break = open_spans.pop()
        kept.append(part)
    return "".join(kept)


def _span_classes(span_tag: str) -> List[str]:
    found = _ANCHOR_CLASS_ATTR_RE.search(span_tag)
    if found is None:
        return []
    return found.group("value").split()


def _apply_scoped_meta_tags_to_plain_text(
    *,
    text: str,
    wrappers_to_consume: FrozenSet[Tuple[str, int]],
    scoped_tags: Mapping[Tuple[str, int], FrozenSet[str]],
    scoped_renderers: Mapping[Tuple[str, int], str],
    protect_from_markdown: bool,
) -> str:
    output: List[str] = []
    stack: List[_OpenFrame] = []
    _process_text_segment(
        text=text,
        output=output,
        stack=stack,
        wrappers_to_consume=wrappers_to_consume,
        scoped_tags=scoped_tags,
        scoped_renderers=scoped_renderers,
        escape_text=True,
        protect_from_markdown=protect_from_markdown,
    )
    _mask_open_password_region(output=output, stack=stack, protect_from_markdown=protect_from_markdown)
    for frame in stack:
        output[frame.placeholder_index] = frame.opener_text
    return "".join(output)


def _mask_open_password_region(*, output: List[str], stack: List[_OpenFrame], protect_from_markdown: bool) -> None:
    """A password region the text never closes (half typed, or a first line drawn alone while
    it closes on a later line) is a password to the end, as the AI's redaction takes it: its
    text drawn as the password, the HTML tags in it kept so the page stays whole. Inside a
    renderer's region nothing else opens, so an open password region is the innermost."""
    if not stack or stack[-1].render_tag != _SCOPED_PASSWORD:
        return
    frame = stack.pop()
    inner_parts = output[frame.placeholder_index + 1 :]
    kept_tags = [part for part in inner_parts if part.startswith("<")]
    formatting_tags: FrozenSet[str] = frozenset()
    if frame.formatting_tags is not None:
        formatting_tags = frame.formatting_tags
    rendered = _render_scoped_renderer(
        render_tag=_SCOPED_PASSWORD,
        content_html="".join(part for part in inner_parts if not part.startswith("<")),
        formatting_tags=formatting_tags, wrappers_to_consume=frozenset(), scoped_tags={}, scoped_renderers={},
        render_key=frame.render_key, protect_from_markdown=protect_from_markdown,
    )
    del output[frame.placeholder_index :]
    output.append(rendered)
    output.extend(kept_tags)


def _process_text_segment(
    *,
    text: str,
    output: List[str],
    stack: List[_OpenFrame],
    wrappers_to_consume: FrozenSet[Tuple[str, int]],
    scoped_tags: Mapping[Tuple[str, int], FrozenSet[str]],
    scoped_renderers: Mapping[Tuple[str, int], str],
    escape_text: bool,
    protect_from_markdown: bool,
) -> None:
    index = 0
    while index < len(text):
        char = text[index]
        active_renderer: _OpenFrame | None = None
        for frame in reversed(stack):
            if frame.render_tag is not None:
                active_renderer = frame
                break
        if active_renderer is not None:
            if active_renderer.render_tag == "latex":
                index = _process_active_latex_renderer_text(
                    text=text,
                    index=index,
                    output=output,
                    stack=stack,
                    active_renderer=active_renderer,
                    wrappers_to_consume=wrappers_to_consume,
                    scoped_tags=scoped_tags,
                    scoped_renderers=scoped_renderers,
                    escape_text=escape_text,
                    protect_from_markdown=protect_from_markdown,
                )
                continue
            run = 1
            if char in _OPEN_TO_CLOSE or char in _CLOSE_TO_OPEN:
                run = _count_run(text=text, index=index, char=char)
            if char in _CLOSE_TO_OPEN:
                if run <= MAX_DELIMITER_DEPTH:
                    if active_renderer.closer == char and active_renderer.depth == run:
                        _close_active_renderer(
                            output=output,
                            stack=stack,
                            active_renderer=active_renderer,
                            wrappers_to_consume=wrappers_to_consume,
                            scoped_tags=scoped_tags,
                            scoped_renderers=scoped_renderers,
                            protect_from_markdown=protect_from_markdown,
                        )
                        index += run
                        continue
            segment = text[index : index + run]
            _append_output_segment(
                output=output,
                segment=segment,
                escape_text=escape_text,
            )
            index += run
            continue
        if char in _OPEN_TO_CLOSE:
            run = _count_run(text=text, index=index, char=char)
            if run <= MAX_DELIMITER_DEPTH and (char, run) in wrappers_to_consume:
                key = (char, run)
                open_html = ""
                block_open_html = ""
                close_html = ""
                render_tag = None
                formatting_tags = None
                render_key = None
                if key in scoped_renderers:
                    render_tag = scoped_renderers[key]
                    if key in scoped_tags:
                        formatting_tags = scoped_tags[key]
                    else:
                        formatting_tags = frozenset()
                    render_key = key
                if key in scoped_tags:
                    formatting_tags = scoped_tags[key]
                    classes = _meta_classes_for_tag_names(scoped_tags[key])
                    assert classes, "Scoped meta tags must resolve to at least one CSS class"
                    size_style_attr = _meta_size_style_attr(scoped_tags[key])
                    class_names = ["meta-scope"]
                    if _should_use_box_wrapper(scoped_tags[key]):
                        class_names.append("meta-box-inline")
                    class_names.append(classes)
                    class_attr = " ".join(class_names)
                    scope_attr = ""
                    if "footnote" in formatting_tags:
                        scope_attr = f' data-footnote-scope="{len(output)}"'
                    open_html = f'<span class="meta-scope {classes}"{size_style_attr}{scope_attr}>'
                    block_open_html = f'<span class="{class_attr}"{size_style_attr}{scope_attr}>'
                    close_html = "</span>"
                opener_text = text[index : index + run]
                placeholder_index = len(output)
                output.append("")
                stack.append(
                    _OpenFrame(
                        opener=char,
                        closer=_OPEN_TO_CLOSE[char],
                        depth=run,
                        placeholder_index=placeholder_index,
                        opener_text=opener_text,
                        open_html=open_html,
                        block_open_html=block_open_html,
                        close_html=close_html,
                        render_tag=render_tag,
                        formatting_tags=formatting_tags,
                        render_key=render_key,
                        renderer_nested_delimiter_depth=0,
                        was_crossed=False,
                        block_close_placeholder_indices=[],
                        block_open_placeholder_indices=[],
                        inline_elements_open_inside=0,
                    )
                )
                index += run
                continue
            segment = text[index : index + run]
            _append_output_segment(
                output=output,
                segment=segment,
                escape_text=escape_text,
            )
            index += run
            continue

        if char in _CLOSE_TO_OPEN:
            run = _count_run(text=text, index=index, char=char)
            if run <= MAX_DELIMITER_DEPTH and stack:
                matching_index = None
                for stack_index in range(len(stack) - 1, -1, -1):
                    candidate = stack[stack_index]
                    if candidate.closer == char and candidate.depth == run:
                        matching_index = stack_index
                        break
                if matching_index is not None and matching_index < len(stack) - 1:
                    crossing_frames = stack[matching_index + 1 :]
                    matching_frame = stack[matching_index]
                    crossing_has_renderer = any(
                        frame.render_tag is not None
                        for frame in stack[matching_index:]
                    )
                    if not crossing_has_renderer:
                        for frame in reversed(crossing_frames):
                            frame.was_crossed = True
                            _materialize_frame_html(output=output, frame=frame)
                            output.append(frame.close_html)
                        _materialize_frame_html(output=output, frame=matching_frame)
                        output.append(matching_frame.close_html)
                        for frame in crossing_frames:
                            output.append(frame.open_html)
                        del stack[matching_index]
                        index += run
                        continue
                if matching_index == len(stack) - 1:
                    top = stack[-1]
                    stack.pop()
                    if (
                        top.render_tag is None
                        and top.formatting_tags is not None
                        and not top.was_crossed
                        and not top.block_close_placeholder_indices
                        and "footnote" not in top.formatting_tags
                        and _should_use_box_wrapper(top.formatting_tags)
                    ):
                        inner_parts = output[top.placeholder_index + 1 :]
                        inner_html = "".join(inner_parts)
                        if (
                            not _html_contains_block_elements(inner_html)
                            or _requires_layout_box(top.formatting_tags)
                        ):
                            rendered = _wrap_meta_html(
                                inner_html=inner_html,
                                tag_names=top.formatting_tags,
                                wrapper_class="meta-scope",
                                copy_attr="",
                                allow_block_wrapper=_requires_layout_box(top.formatting_tags),
                            )
                            del output[top.placeholder_index :]
                            output.append(rendered)
                            index += run
                            continue
                    _materialize_frame_html(output=output, frame=top)
                    output.append(top.close_html)
                    index += run
                    continue
            segment = text[index : index + run]
            _append_output_segment(
                output=output,
                segment=segment,
                escape_text=escape_text,
            )
            index += run
            continue

        _append_output_segment(
            output=output,
            segment=char,
            escape_text=escape_text,
        )
        index += 1


def _materialize_frame_html(*, output: List[str], frame: _OpenFrame) -> None:
    if not isinstance(output, list):
        raise TypeError("output must be a list")
    if not isinstance(frame, _OpenFrame):
        raise TypeError("frame must be an _OpenFrame")
    initial_open_html = frame.open_html
    if frame.block_close_placeholder_indices:
        initial_open_html = frame.block_open_html
    output[frame.placeholder_index] = initial_open_html
    for placeholder_index in frame.block_close_placeholder_indices:
        output[placeholder_index] = frame.close_html
    for placeholder_index in frame.block_open_placeholder_indices:
        output[placeholder_index] = frame.block_open_html


def _process_active_latex_renderer_text(
    *,
    text: str,
    index: int,
    output: List[str],
    stack: List[_OpenFrame],
    active_renderer: _OpenFrame,
    wrappers_to_consume: FrozenSet[Tuple[str, int]],
    scoped_tags: Mapping[Tuple[str, int], FrozenSet[str]],
    scoped_renderers: Mapping[Tuple[str, int], str],
    escape_text: bool,
    protect_from_markdown: bool,
) -> int:
    if not isinstance(text, str):
        raise TypeError("text must be a string")
    if not isinstance(index, int):
        raise TypeError("index must be an int")

    char = text[index]
    if char == active_renderer.opener:
        active_renderer.renderer_nested_delimiter_depth += 1
        _append_output_segment(
            output=output,
            segment=char,
            escape_text=escape_text,
        )
        return index + 1

    if char == active_renderer.closer:
        if active_renderer.renderer_nested_delimiter_depth > 0:
            active_renderer.renderer_nested_delimiter_depth -= 1
            _append_output_segment(
                output=output,
                segment=char,
                escape_text=escape_text,
            )
            return index + 1
        if text.startswith(active_renderer.closer * active_renderer.depth, index):
            _close_active_renderer(
                output=output,
                stack=stack,
                active_renderer=active_renderer,
                wrappers_to_consume=wrappers_to_consume,
                scoped_tags=scoped_tags,
                scoped_renderers=scoped_renderers,
                protect_from_markdown=protect_from_markdown,
            )
            return index + active_renderer.depth
        _append_output_segment(
            output=output,
            segment=char,
            escape_text=escape_text,
        )
        return index + 1

    _append_output_segment(
        output=output,
        segment=char,
        escape_text=escape_text,
    )
    return index + 1


def _close_active_renderer(
    *,
    output: List[str],
    stack: List[_OpenFrame],
    active_renderer: _OpenFrame,
    wrappers_to_consume: FrozenSet[Tuple[str, int]],
    scoped_tags: Mapping[Tuple[str, int], FrozenSet[str]],
    scoped_renderers: Mapping[Tuple[str, int], str],
    protect_from_markdown: bool,
) -> None:
    stack.pop()
    inner_parts = output[active_renderer.placeholder_index + 1 :]
    inner_html = "".join(inner_parts)
    formatting_tags = active_renderer.formatting_tags
    if formatting_tags is None:
        formatting_tags = frozenset()
    rendered = _render_scoped_renderer(
        render_tag=active_renderer.render_tag,
        content_html=inner_html,
        formatting_tags=formatting_tags,
        wrappers_to_consume=wrappers_to_consume,
        scoped_tags=scoped_tags,
        scoped_renderers=scoped_renderers,
        render_key=active_renderer.render_key,
        protect_from_markdown=protect_from_markdown,
    )
    del output[active_renderer.placeholder_index :]
    output.append(rendered)


def _append_output_segment(
    *,
    output: List[str],
    segment: str,
    escape_text: bool,
) -> None:
    if not isinstance(segment, str):
        raise TypeError("segment must be a string")
    if escape_text:
        output.append(html.escape(segment, quote=False))
        return
    output.append(segment)


def _count_run(*, text: str, index: int, char: str) -> int:
    run = 1
    while index + run < len(text) and text[index + run] == char:
        run += 1
    return run


def _extract_wrapper_placeholders(
    *,
    text: str,
    wrappers_to_consume: FrozenSet[Tuple[str, int]],
) -> tuple[str, Dict[str, str]]:
    if not isinstance(text, str):
        raise TypeError("text must be a string")

    if not wrappers_to_consume:
        return text, {}

    output: List[str] = []
    placeholders: Dict[str, str] = {}
    stack: List[Dict[str, object]] = []
    index = 0
    placeholder_index = 0

    while index < len(text):
        char = text[index]

        if char in _OPEN_TO_CLOSE:
            run = _count_run(text=text, index=index, char=char)
            key = (char, run)
            if run <= MAX_DELIMITER_DEPTH and key in wrappers_to_consume:
                stack.append({
                    "opener": char,
                    "closer": _OPEN_TO_CLOSE[char],
                    "depth": run,
                    "content": [],
                })
                index += run
                continue

        if char in _CLOSE_TO_OPEN:
            run = _count_run(text=text, index=index, char=char)
            if run <= MAX_DELIMITER_DEPTH and stack:
                top = stack[-1]
                if top["closer"] == char and top["depth"] == run:
                    stack.pop()
                    inner = "".join(top["content"])
                    opener_text = str(top["opener"]) * int(top["depth"])
                    closer_text = char * run
                    original = f"{opener_text}{inner}{closer_text}"
                    placeholder = f"@@CSV_WRAPPER_{placeholder_index}@@"
                    placeholder_index += 1
                    placeholders[placeholder] = original
                    if stack:
                        stack[-1]["content"].append(placeholder)
                    else:
                        output.append(placeholder)
                    index += run
                    continue

        if stack:
            target = stack[-1]["content"]
        else:
            target = output
        target.append(char)
        index += 1

    if stack:
        return text, {}

    return "".join(output), placeholders


def _restore_wrapper_placeholders(text: str, placeholders: Dict[str, str]) -> str:
    if not placeholders:
        return text

    output = text
    replaced = True
    while replaced:
        replaced = False
        for key, value in placeholders.items():
            if key in output:
                output = output.replace(key, value)
                replaced = True
    return output


def _meta_classes_for_tag_names(tag_names: Set[str] | FrozenSet[str]) -> str:
    classes: List[str] = []
    for name in sorted(tag_names):
        size_factor = _parse_size_factor(name)
        if size_factor is not None:
            classes.append("meta-size")
            continue
        if name not in _META_TAG_TO_CLASS:
            raise KeyError(f"Unknown meta tag name: {name}")
        css_class = _META_TAG_TO_CLASS[name]
        classes.append(css_class)
    return " ".join(classes)


def _meta_size_style_attr(tag_names: Set[str] | FrozenSet[str]) -> str:
    size_factors: List[Decimal] = []
    for tag_name in tag_names:
        size_factor = _parse_size_factor(tag_name)
        if size_factor is not None:
            size_factors.append(size_factor)
    if not size_factors:
        return ""
    effective_size_factor = max(size_factors)
    factor_text = _format_size_factor(effective_size_factor)
    return f' style="--meta-size-factor:{factor_text}"'


def _render_latex_container(
    *,
    raw_text: str,
    formatting_tags: FrozenSet[str],
    wrapper_tag: str,
) -> str:
    if not isinstance(raw_text, str):
        raise TypeError("raw_text must be a string")
    if not isinstance(wrapper_tag, str) or wrapper_tag == "":
        raise TypeError("wrapper_tag must be a non-empty string")

    copy_attr = _copyable_attr(formatting_tags, raw_text)
    render_result = render_latex_to_html(raw_text)

    class_names = ["meta-latex"]
    if render_result.has_error:
        class_names.append("meta-latex-error")
    elif wrapper_tag == "span" and 'display="block"' not in render_result.html:
        class_names.append("meta-latex-inline")
    else:
        class_names.append("meta-latex-display")

    if formatting_tags:
        class_names.append(_meta_classes_for_tag_names(formatting_tags))

    class_attr = " ".join(class_names)
    size_style_attr = _meta_size_style_attr(formatting_tags)
    source_attr = f' data-latex-source="{html.escape(raw_text, quote=True)}"'
    return (
        f'<{wrapper_tag} class="{class_attr}"{size_style_attr}{copy_attr}{source_attr}>'
        f"{render_result.html}</{wrapper_tag}>"
    )


def _render_json_meta(*, content_html: str, formatting_tags: FrozenSet[str]) -> str:
    def render() -> str:
        return render_json(content_html=content_html, formatting_tags=formatting_tags,
            extra_classes=_meta_classes_for_tag_names(formatting_tags),
            size_style_attr=_meta_size_style_attr(formatting_tags))

    if _found_region(kind=REGION_JSON, source_html=content_html, render=render):
        return ""
    return render()


def _render_diff_meta(*, content_html: str, formatting_tags: FrozenSet[str]) -> str:
    return render_diff_meta(content_html=content_html, formatting_tags=formatting_tags,
        extra_classes=_meta_classes_for_tag_names(formatting_tags))


def _render_code_meta(*, content_html: str, language: str, formatting_tags: FrozenSet[str]) -> str:
    return render_code_meta(content_html=content_html, language=language, formatting_tags=formatting_tags,
        extra_classes=_meta_classes_for_tag_names(formatting_tags))


def _render_chess_meta(*, content_html: str, formatting_tags: FrozenSet[str]) -> str:
    return render_chess_meta(content_html=content_html, formatting_tags=formatting_tags,
        extra_classes=_meta_classes_for_tag_names(formatting_tags))


def _render_csv_meta(*, content_html: str, formatting_tags: FrozenSet[str], inline: bool,
                     cell_wrappers: FrozenSet[Tuple[str, int]], cell_scoped_tags: Mapping[Tuple[str, int], FrozenSet[str]],
                     cell_scoped_renderers: Mapping[Tuple[str, int], str]) -> str:
    def render() -> str:
        return render_csv(content_html=content_html, formatting_tags=formatting_tags, inline=inline,
            cell_wrappers=cell_wrappers, cell_scoped_tags=cell_scoped_tags, cell_scoped_renderers=cell_scoped_renderers,
            extra_classes=_meta_classes_for_tag_names(formatting_tags),
            size_style_attr=_meta_size_style_attr(formatting_tags),
            scoped_formatting=CsvScopeFormatting(extract=_extract_wrapper_placeholders,
                restore=_restore_wrapper_placeholders, render=_apply_scoped_meta_tags_to_plain_text))

    if _found_region(kind=REGION_CSV, source_html=content_html, render=render):
        return ""
    return render()
