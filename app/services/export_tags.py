"""A note's own tags in an exported page (docs/ui/controls.md, "Tags in an HTML export"): after
its first line, in a muted colour. Where a note opens with something that is no line of text (a
code block, a table, an embedded note), they follow that block instead."""

from __future__ import annotations

import html
import re

from app.services.search_index import own_tag_tokens
from app.services.tag_ontology import FOLDER_TAG_END

# Named as the renderers name theirs (note-…): the export's last pass keeps it (rendered_html.py).
TAGS_CLASS = "note-own-tags"

_HTML_TOKEN_SPLIT_RE = re.compile(r"(<[^>]+>)")
_TAG_NAME_RE = re.compile(r"^<\s*(?P<closing>/?)\s*(?P<name>[a-zA-Z][a-zA-Z0-9:-]*)")
_CLASS_ATTRIBUTE_RE = re.compile(r'\bclass\s*=\s*"(?P<names>[^"]*)"')
# Characters that show nothing: spaces of every kind and the editor's zero-width marks.
_UNSEEN_TEXT_RE = re.compile(r"(?:\s|&nbsp;|&#160;|&#xa0;|[ ​-‍⁠﻿])+", re.IGNORECASE)
# Elements that never have content, so never close.
_VOID_ELEMENTS = frozenset({
    "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr",
})
# A void element that is something to see.
_SHOWN_VOID_ELEMENTS = frozenset({"embed", "hr", "img", "input"})
# Where one of these closes, or opens after something shown, a line ends.
_BLOCK_ELEMENTS = frozenset({
    "article", "aside", "blockquote", "dd", "details", "div", "dl", "dt", "figure", "footer", "h1", "h2", "h3", "h4",
    "h5", "h6", "header", "li", "main", "nav", "ol", "p", "pre", "section", "table", "ul",
})
# Never a line of text to write after: the tags follow the whole element.
_WHOLE_ELEMENTS = frozenset({
    "audio", "button", "canvas", "details", "figure", "iframe", "math", "object", "pre", "select", "svg", "table",
    "textarea", "video",
})
# Text flows through these whatever their class (a Markdown task is a list item with one).
_TEXT_ELEMENTS = frozenset({
    "a", "b", "blockquote", "code", "em", "h1", "h2", "h3", "h4", "h5", "h6", "i", "li", "mark", "ol", "p", "s",
    "strong", "sub", "sup", "u", "ul",
})
# The classes of wrappers that only style the text inside them (content_formatting.py). An
# element with any other class is drawn by its own renderer (a code block, an embed, a file
# card, a value to copy), and nothing is written inside it.
_TEXT_WRAPPER_CLASSES = frozenset({
    "meta-blue", "meta-bold", "meta-box-block", "meta-box-inline", "meta-credential", "meta-email", "meta-global",
    "meta-green", "meta-grey", "meta-heading", "meta-highlighter", "meta-italic", "meta-markdown", "meta-monospace",
    "meta-quote", "meta-red", "meta-scope", "meta-serif", "meta-size", "meta-status", "meta-status-format",
    "meta-status-text", "meta-strikethrough",
})
# A status note's state and a credential's kind, each a class of its wrapper (meta-status-todo).
_TEXT_WRAPPER_CLASS_PREFIXES = ("meta-status-", "meta-credential-")
# Inside a value that is copied on a click, nothing else may sit.
_NEVER_TEXT_WRAPPER_CLASSES = frozenset({"meta-credential-value"})
# The classes of a link to a note (embedded_references._render_reference_block).
_NOTE_LINK_CLASSES = frozenset({"note-reference-note", "note-reference-link-mode"})
# A mark beside a line's text (a status note's box, a password's lock): not the text itself, so
# the line has not begun with it.
_MARK_CLASS_SUFFIXES = ("-toggle", "-icon")


def own_tags_of(tags: str) -> tuple[str, ...]:
    """A tag bar's own tags as written, values included (`jogging:miles=3`), each once; a folder
    tag without its last `/`. No `@…` tag and nothing inherited (search_index.own_tag_tokens)."""
    written = []
    for _name, as_written in own_tag_tokens(tags):
        tag = as_written.removesuffix(FOLDER_TAG_END)
        if tag != "":
            written.append(tag)
    return tuple(dict.fromkeys(written))


def own_tags_markup(tags: str) -> str:
    """What an exported note shows of its own tags, or '' when it has none."""
    own = own_tags_of(tags)
    if not own:
        return ""
    return f'<span class="{TAGS_CLASS}"> {html.escape(" ".join(own))}</span>'


def _classes_of(tag_html: str) -> list[str]:
    class_match = _CLASS_ATTRIBUTE_RE.search(tag_html)
    if class_match is None:
        return []
    return class_match.group("names").split()


def _is_text_wrapper_class(name: str) -> bool:
    if name in _NEVER_TEXT_WRAPPER_CLASSES or name.endswith(_MARK_CLASS_SUFFIXES):
        return False
    if name in _TEXT_WRAPPER_CLASSES:
        return True
    return name.startswith(_TEXT_WRAPPER_CLASS_PREFIXES)


def _is_drawn_whole(*, name: str, tag_html: str) -> bool:
    """Whether an element is one thing to the reader, with no line of text of the note's own."""
    if name in _WHOLE_ELEMENTS:
        return True
    if name in _TEXT_ELEMENTS:
        return False
    return not all(_is_text_wrapper_class(class_name) for class_name in _classes_of(tag_html))


def _is_note_link(tag_html: str) -> bool:
    """A link to a note is drawn in its line, whatever element holds it (main.css: "Links: link
    text with its arrow, in the line, no panel"). An embed, and a file's card, are blocks."""
    return _NOTE_LINK_CLASSES.issubset(_classes_of(tag_html))


def _is_mark(tag_html: str) -> bool:
    return any(class_name.endswith(_MARK_CLASS_SUFFIXES) for class_name in _classes_of(tag_html))


def _first_line_end(rendered_html: str) -> int:
    """Where a note's first line ends in its drawn HTML: before the line break or the block
    boundary that follows the first thing shown, or right after a block drawn whole that
    comes first. The end of the HTML when nothing ends the line."""
    offset = 0
    is_something_shown = False
    # Inside an element drawn whole: how deep, whether that element is a block, and whether it is
    # only a mark beside the text.
    whole_depth = 0
    is_whole_block = False
    is_whole_mark = False
    for part in _HTML_TOKEN_SPLIT_RE.split(rendered_html):
        tag_match = _TAG_NAME_RE.match(part)
        if tag_match is None:
            if whole_depth == 0 and _UNSEEN_TEXT_RE.sub("", part) != "":
                is_something_shown = True
            offset += len(part)
            continue
        is_closing = tag_match.group("closing") != ""
        name = tag_match.group("name").lower()
        is_childless = any((name in _VOID_ELEMENTS, part.endswith("/>")))
        if whole_depth > 0:
            if is_closing:
                whole_depth -= 1
                if whole_depth == 0 and not is_whole_mark:
                    is_something_shown = True
                    if is_whole_block:
                        return offset + len(part)
            elif not is_childless:
                whole_depth += 1
        elif is_closing:
            if is_something_shown and name in _BLOCK_ELEMENTS:
                return offset
        elif name == "br":
            if is_something_shown:
                return offset
        elif is_childless:
            if name in _SHOWN_VOID_ELEMENTS:
                is_something_shown = True
        else:
            is_block = name in _BLOCK_ELEMENTS and not _is_note_link(part)
            if is_something_shown and is_block:
                return offset
            if _is_drawn_whole(name=name, tag_html=part):
                whole_depth = 1
                is_whole_block = is_block
                is_whole_mark = _is_mark(part)
        offset += len(part)
    assert offset == len(rendered_html), "every piece of the HTML was walked"
    return offset


def with_tags_after_first_line(rendered_html: str, tags_markup: str) -> str:
    """A note's drawn HTML with its tags written where its first line ends."""
    if not isinstance(rendered_html, str) or not isinstance(tags_markup, str):
        raise TypeError("rendered_html and tags_markup must be strings")
    if tags_markup == "":
        return rendered_html
    end = _first_line_end(rendered_html)
    return rendered_html[:end] + tags_markup + rendered_html[end:]
