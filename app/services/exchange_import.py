"""Reading a MetaList HTML export to import it (docs/design/metalist-html-exchange.md §2).

A file is a MetaList export when its first line is the mark and it holds a MetaList data block
(exchange_export.py). The import reads only that block, never the page: the page can be edited by
hand or made to look harmless. The block is untrusted input, checked strictly here, and the notes'
text is cleaned as any note's is when written. The files the data names are read from where it
says they are in the page (a carried block, or a picture's place), and each must match the
checksum the data gives it.

The file is read twice from where the upload holds it: once for the data block (at its end), then
for the files' bytes, stored a piece at a time."""

from __future__ import annotations

import base64
import binascii
import codecs
import hashlib
import itertools
import json
import re
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime
from typing import Callable, Iterable, Mapping

from app.services.exchange_export import (
    CARRIED_PLACE_PREFIX, DATA_BLOCK_ID, EXCHANGE_FORMAT, PICTURE_PLACE_PREFIX, note_fingerprint,
)
from app.services.hierarchy import MAX_HIERARCHY_DEPTH
from app.services.input_errors import InputRejected

_MARK_RE = re.compile(r"^<!-- MetaList export, format (\d+) -->\r?$")
_DATA_START = f'<script type="application/json" id="{DATA_BLOCK_ID}">'
_SCRIPT_END = "</script>"
_CARRIED_START_RE = re.compile(r'^<script type="application/octet-stream" data-export-file-data="(file-\d+)"')
_IMG_TAG_RE = re.compile(r"<img\b[^>]*>")
_IMG_PLACE_RE = re.compile(r'\sdata-export-image="(image-\d+)"')
_IMG_DATA_RE = re.compile(r'\ssrc="data:[^;"]+;base64,([A-Za-z0-9+/=]+)"')
_ID_RE = re.compile(r"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")
_SHA256_RE = re.compile(r"^[0-9a-f]{64}$")
_PLACE_RE = re.compile(rf"^(?:{re.escape(CARRIED_PLACE_PREFIX)}|{re.escape(PICTURE_PLACE_PREFIX)})\d+$")
# The most one note's text may be (note_requests.MAX_NOTE_CONTENT_CHARS) and the most one name or
# address the data may hold.
_MAX_NOTE_TEXT_CHARS = 16_777_216
_MAX_NAME_CHARS = 4096
_NOTE_KEYS = frozenset({
    "id", "parent", "collapsed", "content", "tags", "proposedTags", "createdAt", "updatedAt", "fingerprint",
    "secretLeftOut",
})
_FILE_KEYS = frozenset({"id", "name", "type", "size", "sha256", "place"})
_DATA_KEYS = frozenset({"format", "title", "exportedAt", "notes", "files", "linkTitles", "linkIcons", "rules"})
_NOT_AN_EXPORT = "This file isn't a MetaList export."
_DAMAGED = "This MetaList export is damaged: {what}. Export it again."
# A damaged export names this many of the files it lacks, so the message stays one line.
_MISSING_NAMES_SHOWN = 3


@dataclass(frozen=True, slots=True)
class IncomingNote:
    id: str
    # The note it goes under in the file, or None: at the top.
    parent: str | None
    collapsed: bool
    content: str
    tags: str
    proposed_tags: str
    created_at: datetime
    updated_at: datetime
    fingerprint: str
    secret_left_out: bool


@dataclass(frozen=True, slots=True)
class IncomingFile:
    id: str
    name: str
    mime_type: str
    size_bytes: int
    sha256: str
    # Where its bytes are in the page; '' when the export left it out.
    place: str


@dataclass(frozen=True, slots=True)
class IncomingExport:
    title: str
    exported_at: datetime
    notes: tuple[IncomingNote, ...]
    files: tuple[IncomingFile, ...]
    link_titles: Mapping[str, str]
    link_icons: Mapping[str, str]
    rules: tuple[str, ...]


def is_metalist_export_start(first_line: str) -> bool:
    """Whether a file's first line is a MetaList export's mark."""
    return _MARK_RE.match(first_line) is not None


def decoded_lines(pieces: Iterable[bytes]) -> Iterator[str]:
    """The file's lines as text, read a piece at a time (a line may be a long one: a picture)."""
    decoder = codecs.getincrementaldecoder("utf-8")()
    waiting = ""
    for piece in pieces:
        waiting += _utf8_text(decoder, piece, is_last=False)
        *whole, waiting = waiting.split("\n")
        yield from whole
    waiting += _utf8_text(decoder, b"", is_last=True)
    if waiting != "":
        yield waiting


def _utf8_text(decoder: codecs.IncrementalDecoder, piece: bytes, *, is_last: bool) -> str:
    # lint: allow-PY001 rationale="the uploaded file is untrusted: text that isn't UTF-8 is refused with a message"
    try:
        return decoder.decode(piece, final=is_last)
    # lint: allow-PY001 rationale="the uploaded file is untrusted: text that isn't UTF-8 is refused with a message"
    except UnicodeDecodeError as error:
        raise InputRejected(_NOT_AN_EXPORT) from error


def read_export(lines: Iterator[str]) -> IncomingExport:
    """The export's data block, checked: refused with a message saying what is wrong."""
    first_lines = list(itertools.islice(lines, 1))
    if not first_lines:
        raise InputRejected(_NOT_AN_EXPORT)
    mark = _MARK_RE.match(first_lines[0])
    if mark is None:
        raise InputRejected(_NOT_AN_EXPORT)
    if int(mark.group(1)) > EXCHANGE_FORMAT:
        raise InputRejected("This export was made by a newer MetaList. Update MetaList to import it.")
    for line in lines:
        stripped = line.rstrip("\r")
        if stripped.startswith(_DATA_START):
            if not stripped.endswith(_SCRIPT_END):
                raise InputRejected(_DAMAGED.format(what="its MetaList data is cut short"))
            return _checked(stripped[len(_DATA_START):-len(_SCRIPT_END)])
    raise InputRejected("This MetaList export has no MetaList data: it was exported without Include MetaList Data.")


def _checked(text: str) -> IncomingExport:
    try:
        data = json.loads(text)
    # lint: allow-PY001 rationale="the uploaded file is untrusted: data that isn't JSON is refused with a message"
    except json.JSONDecodeError as error:
        raise InputRejected(_DAMAGED.format(what="its MetaList data can't be read")) from error
    _require(isinstance(data, dict) and set(data) == _DATA_KEYS, "its MetaList data has the wrong parts")
    _require(isinstance(data["format"], int) and 0 < data["format"] <= EXCHANGE_FORMAT, "its format is unknown")
    _require(isinstance(data["title"], str) and len(data["title"]) <= _MAX_NAME_CHARS, "its title")
    notes = _checked_notes(data["notes"])
    files = _checked_files(data["files"])
    titles = data["linkTitles"]
    icons = data["linkIcons"]
    _require(isinstance(titles, dict) and all(_is_short_text(key) and _is_short_text(value) for key, value in titles.items()),
             "its link titles")
    _require_icons(icons)
    rules = data["rules"]
    _require(isinstance(rules, list) and all(_is_short_text(rule) for rule in rules), "its tag rules")
    return IncomingExport(
        title=data["title"], exported_at=_moment(data["exportedAt"]), notes=notes, files=files,
        link_titles=dict(titles), link_icons=dict(icons), rules=tuple(rules),
    )


def _checked_notes(entries: object) -> tuple[IncomingNote, ...]:
    _require(isinstance(entries, list), "its notes")
    assert isinstance(entries, list)
    seen: dict[str, int] = {}
    notes: list[IncomingNote] = []
    for entry in entries:
        _require(isinstance(entry, dict) and set(entry) == _NOTE_KEYS, "a note has the wrong parts")
        note_id = entry["id"]
        parent = entry["parent"]
        _require(isinstance(note_id, str) and _ID_RE.match(note_id) is not None and note_id not in seen, "a note's id")
        depth = 0
        if parent is not None:
            _require(isinstance(parent, str) and parent in seen, "a note comes before the note it is under")
            depth = seen[parent] + 1
        _require(depth < MAX_HIERARCHY_DEPTH, "its notes are nested too deep")
        for key in ("content", "tags", "proposedTags"):
            _require(isinstance(entry[key], str) and len(entry[key]) <= _MAX_NOTE_TEXT_CHARS, f"a note's {key}")
        _require(isinstance(entry["collapsed"], bool) and isinstance(entry["secretLeftOut"], bool), "a note's folding")
        _require(isinstance(entry["fingerprint"], str) and _SHA256_RE.match(entry["fingerprint"]) is not None, "a note's checksum")
        _require(entry["fingerprint"] == note_fingerprint(
            content=entry["content"], tags=entry["tags"], proposed_tags=entry["proposedTags"]), "a note isn't what was exported")
        seen[note_id] = depth
        notes.append(IncomingNote(
            id=note_id, parent=parent, collapsed=entry["collapsed"], content=entry["content"], tags=entry["tags"],
            proposed_tags=entry["proposedTags"], created_at=_moment(entry["createdAt"]), updated_at=_moment(entry["updatedAt"]),
            fingerprint=entry["fingerprint"], secret_left_out=entry["secretLeftOut"],
        ))
    _require(len(notes) > 0, "it holds no notes")
    return tuple(notes)


def _checked_files(entries: object) -> tuple[IncomingFile, ...]:
    _require(isinstance(entries, list), "its files")
    assert isinstance(entries, list)
    files: list[IncomingFile] = []
    ids: set[str] = set()
    places: set[str] = set()
    for entry in entries:
        _require(isinstance(entry, dict) and set(entry) == _FILE_KEYS, "a file has the wrong parts")
        _require(isinstance(entry["id"], str) and _ID_RE.match(entry["id"]) is not None and entry["id"] not in ids, "a file's id")
        _require(_is_short_text(entry["name"]) and entry["name"] != "" and _is_short_text(entry["type"]), "a file's name")
        _require(isinstance(entry["size"], int) and entry["size"] >= 0, "a file's size")
        place = entry["place"]
        sha256 = entry["sha256"]
        _require(isinstance(place, str) and (place == "" or _PLACE_RE.match(place) is not None) and place not in places,
                 "where a file is")
        _require(isinstance(sha256, str) and (sha256 == "") == (place == "")
                 and (sha256 == "" or _SHA256_RE.match(sha256) is not None), "a file's checksum")
        ids.add(entry["id"])
        if place != "":
            places.add(place)
        files.append(IncomingFile(id=entry["id"], name=entry["name"], mime_type=entry["type"], size_bytes=entry["size"],
                                  sha256=sha256, place=place))
    return tuple(files)


def _require(is_met: bool, what: str) -> None:
    if not is_met:
        raise InputRejected(_DAMAGED.format(what=what))


def _is_short_text(value: object) -> bool:
    return isinstance(value, str) and len(value) <= _MAX_NAME_CHARS


def _require_icons(icons: object) -> None:
    _require(isinstance(icons, dict) and all(_is_short_text(key) and isinstance(value, str) for key, value in icons.items()),
             "its link icons")
    assert isinstance(icons, dict)
    for value in icons.values():
        # lint: allow-PY001 rationale="the uploaded file is untrusted: an icon that isn't base64 makes the file damaged"
        try:
            base64.b64decode(value, validate=True)
        # lint: allow-PY001 rationale="the uploaded file is untrusted: an icon that isn't base64 makes the file damaged"
        except binascii.Error as error:
            raise InputRejected(_DAMAGED.format(what="its link icons")) from error


def _moment(value: object) -> datetime:
    _require(isinstance(value, str), "a date")
    assert isinstance(value, str)
    # lint: allow-PY001 rationale="the uploaded file is untrusted: a date that isn't one makes the file damaged"
    try:
        moment = datetime.fromisoformat(value)
    # lint: allow-PY001 rationale="the uploaded file is untrusted: a date that isn't one makes the file damaged"
    except ValueError as error:
        raise InputRejected(_DAMAGED.format(what="a date")) from error
    _require(moment.tzinfo is not None, "a date without its time zone")
    return moment


# --- The files' bytes, read from where the data says they are --------------------------------


def read_files(
    lines: Iterator[str], *, wanted: Mapping[str, IncomingFile], store_file: Callable[[IncomingFile, Iterator[bytes]], str],
) -> dict[str, str]:
    """Each wanted file (by its place) stored as its bytes are read: the new file id store_file
    gave each, by the file's id in the export. store_file writes the pieces and finishes the file
    after the last one; the pieces raise before that when they don't match the data's checksum and
    size, so a file that doesn't match is never kept. A wanted place missing from the page refuses
    the import."""
    stored: dict[str, str] = {}
    lines = iter(lines)
    for line in lines:
        carried = _CARRIED_START_RE.match(line)
        if carried is not None:
            place = carried.group(1)
            block_lines = _block_lines(lines)
            if place in wanted and wanted[place].id not in stored:
                pieces: Iterator[bytes] = (_decoded(text) for text in block_lines)
                stored[wanted[place].id] = store_file(wanted[place], _checked_pieces(wanted[place], pieces))
            else:
                for _ignored in block_lines:
                    pass
            continue
        for tag in _IMG_TAG_RE.findall(line):
            place_match = _IMG_PLACE_RE.search(tag)
            data_match = _IMG_DATA_RE.search(tag)
            if place_match is None or data_match is None:
                continue
            place = place_match.group(1)
            if place in wanted and wanted[place].id not in stored:
                pieces = iter([_decoded(data_match.group(1))])
                stored[wanted[place].id] = store_file(wanted[place], _checked_pieces(wanted[place], pieces))
    missing = [file.name for file in wanted.values() if file.id not in stored]
    if missing:
        raise InputRejected(_DAMAGED.format(what=f"it names files it doesn't hold ({', '.join(sorted(missing)[:_MISSING_NAMES_SHOWN])})"))
    return stored


def _checked_pieces(file: IncomingFile, pieces: Iterator[bytes]) -> Iterator[bytes]:
    checksum = hashlib.sha256()
    size = 0
    for piece in pieces:
        checksum.update(piece)
        size += len(piece)
        yield piece
    if checksum.hexdigest() != file.sha256 or size != file.size_bytes:
        raise InputRejected(_DAMAGED.format(what=f"{file.name} in it isn't what was exported"))


def _block_lines(lines: Iterator[str]) -> Iterator[str]:
    for line in lines:
        text = line.rstrip("\r")
        if text == _SCRIPT_END:
            return
        if text != "":
            yield text
    raise InputRejected(_DAMAGED.format(what="a file in it is cut short"))


def _decoded(text: str) -> bytes:
    # lint: allow-PY001 rationale="the uploaded file is untrusted: bytes that aren't base64 make the file damaged"
    try:
        return base64.b64decode(text, validate=True)
    # lint: allow-PY001 rationale="the uploaded file is untrusted: bytes that aren't base64 make the file damaged"
    except binascii.Error as error:
        raise InputRejected(_DAMAGED.format(what="a file in it can't be read")) from error
