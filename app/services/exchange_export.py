"""MetaList's own data in an HTML export (docs/design/metalist-html-exchange.md §1).

An export with Include MetaList Data ticked carries, out of sight, what another MetaList needs to
rebuild its notes exactly: each note as stored (its text and its tag bar as written), its place,
its dates, a fingerprint, its AI-proposed tags, the titles and icons fetched for its links, the
files it shows (where in the page each one's bytes are, and a checksum), and, with Include Tag
Rules ticked, the rules about its tags. The page itself is the notes as MetaList draws them, which
can't be turned back into what they are (an @red note is red text, an embed the other note's text).

The data never holds more than the page shows: the notes are those the page draws (its own, its
linked notes when included, and the notes embedded in them), and a password or username the
export leaves hidden is left out of the data as well."""

from __future__ import annotations

import hashlib
import html
import json
import re
from dataclasses import dataclass
from datetime import datetime
from typing import Iterable, Sequence

from app.services.content_formatting import (
    CREDENTIAL_MASK, holds_password, is_password_note, is_username_note, text_shown_without_passwords, urls_linked_in,
)
from app.services.link_icons import icon_origin_for_url, link_icon_store
from app.services.link_titles import link_title_store
from app.services.markdown_export.tag_rules import rule_lines_about
from app.services.note_store import store as note_store
from app.services.ontology_rules_store import list_rule_lines
from app.services.search_index import own_tag_tokens

# The exchange format: a MetaList reading a file whose format is newer refuses it.
EXCHANGE_FORMAT = 1
# The file's first line: anyone reading its source sees what it is, and MetaList recognises it.
EXPORT_MARK = f"<!-- MetaList export, format {EXCHANGE_FORMAT} -->"
DATA_BLOCK_ID = "metalist-data"
# Where a file's bytes are in the page: a carried block (file-N) or a picture drawn in it (image-N).
CARRIED_PLACE_PREFIX = "file-"
PICTURE_PLACE_PREFIX = "image-"
# A note whose secret the export left hidden: its text as the page shows it.
_HIDDEN_SECRET_HTML = f"<div>{CREDENTIAL_MASK}</div>"
_HTML_TAG_SPLIT_RE = re.compile(r"(<[^>]*>)")
# "<" inside the block would let note text close the script element ("</script>").
_SCRIPT_UNSAFE = "<"
_SCRIPT_SAFE = "\\u003c"


@dataclass(frozen=True, slots=True)
class ExchangeFile:
    """A file the exported notes show. place is where its bytes are in the page, or '' when the
    export left it out (its files unticked); sha256 is '' then too."""

    file_id: str
    name: str
    mime_type: str
    size_bytes: int
    sha256: str
    place: str

    def __post_init__(self) -> None:
        assert self.place == "" or self.place.startswith((CARRIED_PLACE_PREFIX, PICTURE_PLACE_PREFIX)), self.place
        assert (self.place == "") == (self.sha256 == ""), "a file in the page has a checksum, one left out has none"


def exchange_note_ids(
    *, root_ids: Sequence[str], allowed_note_ids: set[str] | None, linked_note_ids: Sequence[str],
    drawn_whole: Iterable[str],
) -> list[str]:
    """The notes the data holds, each once, so that every note comes after its parent and siblings
    keep their order: the page's own notes, then its linked notes with everything under them, then
    the notes embedded in any of them (drawn_whole: every note the page draws) with theirs."""
    ordered: dict[str, None] = {}

    def walk(top_id: str, allowed: set[str] | None) -> None:
        pending = [top_id]
        while pending:
            note_id = pending.pop()
            if note_id in ordered:
                continue
            ordered[note_id] = None
            children = [child for child in note_store.get_children(note_id) if allowed is None or child in allowed]
            pending.extend(reversed(children))

    for root_id in root_ids:
        walk(root_id, allowed_note_ids)
    for linked_id in linked_note_ids:
        walk(linked_id, None)
    for note_id in drawn_whole:
        walk(note_id, None)
    return list(ordered)


def note_fingerprint(*, content: str, tags: str, proposed_tags: str) -> str:
    """A checksum of a note as stored: whether a note met again is unchanged."""
    return hashlib.sha256(json.dumps([content, tags, proposed_tags]).encode("utf-8")).hexdigest()


def _content_without_hidden_secrets(content: str, tags: str) -> str:
    """The note's text with what the export hides as the page shows it: a password or username
    note as the mask; in any other note each password region as the mask (a region running past
    a piece of text is masked to its end: more hidden than shown is the safe side)."""
    if is_password_note(tags) or is_username_note(tags):
        return _HIDDEN_SECRET_HTML
    pieces = _HTML_TAG_SPLIT_RE.split(content)
    masked = []
    for piece in pieces:
        if piece.startswith("<") or piece == "":
            masked.append(piece)
            continue
        shown = text_shown_without_passwords(html.unescape(piece), tags)
        if shown == html.unescape(piece):
            masked.append(piece)
        else:
            masked.append(html.escape(shown, quote=False))
    return "".join(masked)


def _has_hidden_secret(tags: str) -> bool:
    if holds_password(tags):
        return True
    return is_username_note(tags)


def _iso(moment: datetime | None) -> str:
    if moment is None:
        raise ValueError("an exported note has its created and updated times")
    return moment.isoformat()


def _note_entry(note_id: str, *, in_data: set[str], shows_credentials: bool) -> dict[str, object]:
    record = note_store.get_note(note_id)
    content = record.content
    secret_left_out = not shows_credentials and _has_hidden_secret(record.tags)
    if secret_left_out:
        content = _content_without_hidden_secrets(content, record.tags)
    # Its parent, when that is in the data too; at the top otherwise.
    parent_id = None
    if record.parent_id in in_data:
        parent_id = record.parent_id
    return {
        "id": note_id,
        "parent": parent_id,
        "collapsed": bool(record.is_collapsed),
        "content": content,
        "tags": record.tags,
        "proposedTags": record.proposed_tags,
        "createdAt": _iso(record.created_at),
        "updatedAt": _iso(record.updated_at),
        "fingerprint": note_fingerprint(content=content, tags=record.tags, proposed_tags=record.proposed_tags),
        "secretLeftOut": secret_left_out,
    }


def tags_named_in(note_ids: Sequence[str]) -> frozenset[str]:
    """The tags the notes carry themselves, accepted or AI-proposed, by name (folder tags keep their
    `/`): what the rules about them are found by."""
    names: set[str] = set()
    for note_id in note_ids:
        record = note_store.get_note(note_id)
        for tag_bar in (record.tags, record.proposed_tags):
            names.update(name for name, _written in own_tag_tokens(tag_bar))
    return frozenset(names)


def rules_about(note_ids: Sequence[str]) -> tuple[str, ...]:
    """The vault's tag rules about the notes' tags (as the Markdown export finds them)."""
    return rule_lines_about([line for _id, line in list_rule_lines()], tags_named_in(note_ids))


def _link_facts(note_ids: Sequence[str]) -> tuple[dict[str, str], dict[str, str]]:
    """The titles fetched for the notes' links, by address, and the sites' icons, by site."""
    titles: dict[str, str] = {}
    icons: dict[str, str] = {}
    for note_id in note_ids:
        for url in sorted(urls_linked_in(note_store.get_note(note_id).content)):
            title = link_title_store.get_ok_title(url)
            if title is not None:
                titles[url] = title
            origin = icon_origin_for_url(url)
            icon = link_icon_store.get_icon_base64(url)
            if origin is not None and icon is not None:
                icons[origin] = icon
    return titles, icons


def build_exchange_data(
    *, title: str, exported_at: datetime, note_ids: Sequence[str], files: Sequence[ExchangeFile],
    include_rules: bool, shows_credentials: bool,
) -> dict[str, object]:
    """The data block's contents."""
    if exported_at.tzinfo is None:
        raise ValueError("exported_at must be timezone-aware")
    in_data = set(note_ids)
    assert len(in_data) == len(note_ids), "each note goes in the data once"
    titles, icons = _link_facts(note_ids)
    data: dict[str, object] = {
        "format": EXCHANGE_FORMAT,
        "title": title,
        "exportedAt": exported_at.isoformat(),
        "notes": [_note_entry(note_id, in_data=in_data, shows_credentials=shows_credentials) for note_id in note_ids],
        "files": [
            {"id": file.file_id, "name": file.name, "type": file.mime_type, "size": file.size_bytes,
             "sha256": file.sha256, "place": file.place}
            for file in files
        ],
        "linkTitles": titles,
        "linkIcons": icons,
        "rules": list(rules_about(note_ids)) if include_rules else [],
    }
    return data


def exchange_data_script(data: dict[str, object]) -> str:
    """The block as it goes in the page: JSON browsers never show or run."""
    text = json.dumps(data, ensure_ascii=False, separators=(",", ":")).replace(_SCRIPT_UNSAFE, _SCRIPT_SAFE)
    return f'<script type="application/json" id="{DATA_BLOCK_ID}">{text}</script>'
