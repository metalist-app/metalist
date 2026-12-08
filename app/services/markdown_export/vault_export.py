"""The Markdown export of the vault's notes (docs/design/markdown-export.md): what an export
would hold, a sample of it for the walkthrough's previews, and the export itself, one `.md`
file or a `.zip` with the files beside it.

Nothing is written to disk: the document is built in memory and the files are read from the
encrypted store a piece at a time, straight into the response.
"""

from __future__ import annotations

import base64
import hashlib
import io
import re
import zipfile
from collections.abc import Iterator
from dataclasses import dataclass, replace
from datetime import datetime

from app.services.content_formatting import find_list_style, holds_password
from app.services.credential_display import CredentialDisplay
from app.services.embedded_references import (
    EmbedRenderContext, collect_active_reference_tokens, render_note_content_with_embeds,
)
from app.services.file_registry import file_registry
from app.services.file_storage import find_file_preview, get_file_reference_record, open_file_range
from app.services.html_export import note_first_line_title, resolve_export_scope
from app.services.markdown_export.document import (
    ExportedDocument, ExportedFile, ExportHeader, ExportOptions, build_document, safe_file_name,
)
from app.services.markdown_export.note_markdown import AttachedFile
from app.services.markdown_export.tag_rules import RULES_FILE_NAME, rule_lines_about, rules_section
from app.services.note_store import store as note_store
from app.services.ontology_rules_store import list_rule_lines
from app.services.root_date_filter import RootDateFilter
from app.services.search_index import own_tag_tokens, search_index
from app.utils.file_names import split_extension

ATTACHMENTS_FOLDER = "attachments"
_MARKDOWN_MEDIA_TYPE = "text/markdown; charset=utf-8"
_ZIP_MEDIA_TYPE = "application/zip"
_MARKDOWN_EXTENSION = ".md"
_HEADER_FENCE = "---\n"
_ZIP_EXTENSION = ".zip"
_DEFAULT_NAME = "MetaList"
_FIRST_COPY_NUMBER = 2
_LINE_END = "\n"
_INLINE_IMAGE_RE = re.compile(r'src="data:image/', re.IGNORECASE)
_DATA_URL_RE = re.compile(r"^data:(?P<mime>[\w/+.-]+);base64,(?P<data>.*)$", re.DOTALL)
_IMAGE_EXTENSIONS = {
    "image/png": ".png", "image/jpeg": ".jpg", "image/gif": ".gif", "image/webp": ".webp",
    "image/svg+xml": ".svg", "image/bmp": ".bmp", "image/avif": ".avif",
}
_UNKNOWN_IMAGE_EXTENSION = ".img"
_BASE64_RE = re.compile(r"[A-Za-z0-9+/]*")
_BASE64_PADDING = "="
# Base64 writes three bytes as four letters.
_BASE64_GROUP = 4
_PICTURE_KIND = "image"
_EMPTY_PICTURE_ADDRESS = "data:,"
_DRAWING_KIND = "excalidraw"
_DRAWING_PICTURE_EXTENSION = ".svg"
_DRAWING_PREVIEW_VARIANT = "light"
# A preview shows this many notes of the export, and this many lines of them.
PREVIEW_NOTE_LIMIT = 12
PREVIEW_LINE_LIMIT = 40
# What a preview is about: it starts at the first note that has it.
FOCUS_ANY = "any"
FOCUS_CHILDREN = "children"
FOCUS_TAGS = "tags"
FOCUS_EMBEDS = "embeds"
FOCUS_FILES = "files"
FOCUS_PASSWORDS = "passwords"
PREVIEW_FOCUSES = (FOCUS_ANY, FOCUS_CHILDREN, FOCUS_TAGS, FOCUS_EMBEDS, FOCUS_FILES, FOCUS_PASSWORDS)


@dataclass(frozen=True, slots=True)
class ExportScope:
    """What is exported: a note with its children, or the view as a tab shows it."""

    search: str | None
    sort_mode: str
    date_filter: RootDateFilter | None
    file_filter: str | None
    is_untagged_view: bool
    root_note_id: str | None

    def resolve(self) -> tuple[list[str], set[str] | None]:
        return resolve_export_scope(
            search=self.search, sort_mode=self.sort_mode, date_filter=self.date_filter,
            file_filter=self.file_filter, is_untagged_view=self.is_untagged_view, root_note_id=self.root_note_id,
        )

    def described(self) -> str:
        """Where the export came from, for its header."""
        if self.root_note_id is not None:
            return "one note and the notes under it"
        if self.is_untagged_view:
            return "untagged notes"
        if self.search is None or self.search.strip() == "":
            return "all notes"
        return f"search: {self.search.strip()}"


@dataclass(frozen=True, slots=True)
class ExportFacts:
    """What an export would hold, so the walkthrough asks only what applies."""

    root_count: int
    note_count: int
    notes_with_children: int
    tagged_notes: int
    embed_count: int
    password_count: int
    file_count: int
    file_bytes: int
    inline_image_count: int


@dataclass(frozen=True, slots=True)
class _Attachment:
    path: str
    # A file of the vault, read from its store when the archive is written; or bytes held here.
    file_id: str | None
    content: bytes | None
    size_bytes: int


@dataclass(frozen=True, slots=True)
class _DrawnFile:
    """What the renderer needs of a file to draw its reference: its name and kind."""

    id: str
    title: str
    original_filename: str
    mime_type: str
    size_bytes: int
    thumbnail_kind: str
    export_data_url: str
    first_page_revision: int | None
    # A Markdown export's files go beside the document, never inside a card, and it carries no
    # MetaList data naming its pictures (metalist-html-exchange.md).
    export_block_id: str
    export_image_id: str


def _scope_notes(root_ids: list[str], allowed_note_ids: set[str] | None) -> list[str]:
    """Every note of the export, in the order it is written."""
    found = []
    pending = list(reversed(root_ids))
    while pending:
        note_id = pending.pop()
        found.append(note_id)
        pending.extend(reversed(_children(note_id, allowed_note_ids)))
    return found


def _children(note_id: str, allowed_note_ids: set[str] | None) -> list[str]:
    return [child for child in note_store.get_children(note_id)
            if allowed_note_ids is None or child in allowed_note_ids]


def _referenced_ids(content: str) -> tuple[list[str], list[str]]:
    """(notes embedded, files linked or shown) in a note's text."""
    embeds = []
    files = []
    for reference in collect_active_reference_tokens(content):
        if file_registry.has_file(reference.note_id):
            files.append(reference.note_id)
        elif reference.is_embed and note_store.has_note(reference.note_id):
            embeds.append(reference.note_id)
    return embeds, files


def export_facts(scope: ExportScope, *, token: str) -> ExportFacts:
    root_ids, allowed_note_ids = scope.resolve()
    note_ids = _scope_notes(root_ids, allowed_note_ids)
    file_ids: set[str] = set()
    counts = {"children": 0, "tagged": 0, "embeds": 0, "passwords": 0, "images": 0}
    for note_id in note_ids:
        record = note_store.get_note(note_id)
        embeds, files = _referenced_ids(record.content)
        file_ids.update(files)
        counts["embeds"] += len(embeds)
        counts["images"] += len(_INLINE_IMAGE_RE.findall(record.content))
        counts["children"] += int(bool(_children(note_id, allowed_note_ids)))
        counts["tagged"] += int(bool(own_tag_tokens(record.tags)))
        counts["passwords"] += int(holds_password(record.tags))
    file_bytes = sum(get_file_reference_record(file_id, token).size_bytes for file_id in file_ids)
    return ExportFacts(
        root_count=len(root_ids), note_count=len(note_ids), notes_with_children=counts["children"],
        tagged_notes=counts["tagged"], embed_count=counts["embeds"], password_count=counts["passwords"],
        file_count=len(file_ids), file_bytes=file_bytes, inline_image_count=counts["images"],
    )


class _Attachments:
    """The files that go beside the document, each under a name of its own."""

    def __init__(self, *, includes_files: bool, token: str) -> None:
        self._includes_files = includes_files
        self._token = token
        self.by_path: dict[str, _Attachment] = {}
        self._taken: set[str] = set()
        self._path_of_file: dict[str, AttachedFile] = {}
        self._path_of_image: dict[str, str] = {}

    def _unique_path(self, name: str) -> str:
        stem, extension = split_extension(safe_file_name(name))
        if stem == "":
            stem = "file"
        candidate = f"{stem}{extension}"
        copy = _FIRST_COPY_NUMBER
        while candidate.casefold() in self._taken:
            candidate = f"{stem} ({copy}){extension}"
            copy += 1
        self._taken.add(candidate.casefold())
        return f"{ATTACHMENTS_FOLDER}/{candidate}"

    def image_path(self, data_url: str, alt: str) -> str | None:
        """A picture held in a note's own text, written as a file of the export."""
        if not self._includes_files:
            return None
        key = hashlib.sha256(data_url.encode("utf-8")).hexdigest()
        if key in self._path_of_image:
            return self._path_of_image[key]
        match = _DATA_URL_RE.match(data_url)
        if match is None:
            return None
        content = _decoded(match.group("data"))
        if content is None:
            return None
        extension = _UNKNOWN_IMAGE_EXTENSION
        if match.group("mime").lower() in _IMAGE_EXTENSIONS:
            extension = _IMAGE_EXTENSIONS[match.group("mime").lower()]
        path = self._unique_path(f"image-{len(self._path_of_image) + 1}{extension}")
        self.by_path[path] = _Attachment(path=path, file_id=None, content=content, size_bytes=len(content))
        self._path_of_image[key] = path
        return path

    def attached_file(self, file_id: str) -> AttachedFile | None:
        if not self._includes_files:
            return None
        if file_id in self._path_of_file:
            return self._path_of_file[file_id]
        record = get_file_reference_record(file_id, self._token)
        path = self._unique_path(record.original_filename)
        self.by_path[path] = _Attachment(path=path, file_id=file_id, content=None, size_bytes=record.size_bytes)
        attached = AttachedFile(path=path, is_picture=record.thumbnail_kind == _PICTURE_KIND)
        if record.thumbnail_kind == _DRAWING_KIND:
            # A drawing goes out as its scene file and, beside it, the picture MetaList shows.
            preview = find_file_preview(file_id=file_id, variant=_DRAWING_PREVIEW_VARIANT, token=self._token)
            if preview is not None:
                stem, _extension = split_extension(record.original_filename)
                picture = self._unique_path(f"{stem}{_DRAWING_PICTURE_EXTENSION}")
                self.by_path[picture] = _Attachment(path=picture, file_id=None, content=preview.content_bytes,
                                                    size_bytes=len(preview.content_bytes))
                attached = AttachedFile(path=picture, is_picture=True)
        self._path_of_file[file_id] = attached
        return attached

    def pieces(self, attachment: _Attachment) -> Iterator[bytes]:
        if attachment.content is not None:
            yield attachment.content
            return
        assert attachment.file_id is not None, "an attachment is bytes or a file of the vault"
        stored = open_file_range(file_id=attachment.file_id, token=self._token, start=0, length=attachment.size_bytes)
        yield from stored.pieces


def _decoded(data: str) -> bytes | None:
    """The bytes of a picture's data address; None when it is not base64 after all."""
    letters = "".join(data.split()).rstrip(_BASE64_PADDING)
    if _BASE64_RE.fullmatch(letters) is None or len(letters) % _BASE64_GROUP == 1:
        return None
    return base64.b64decode(letters + _BASE64_PADDING * (-len(letters) % _BASE64_GROUP))


class _VaultSource:
    """The notes of the export, as the vault has them and as MetaList draws them."""

    def __init__(self, *, allowed_note_ids: set[str] | None, includes_passwords: bool, token: str) -> None:
        self._allowed = allowed_note_ids
        self._credentials = CredentialDisplay.HIDDEN
        if includes_passwords:
            self._credentials = CredentialDisplay.SHOWN
        self._token = token
        self._files: dict[str, _DrawnFile] = {}
        self._context = EmbedRenderContext(
            has_note=note_store.has_note, get_note=note_store.get_note, get_children=note_store.get_children,
            has_file=file_registry.has_file, get_file=self._drawn_file,
            is_property_used=search_index.is_property_name_used,
            is_shown_in_gallery=lambda gallery_note_id, note_id: True, static_collapse_arrows=False,
        )

    def _drawn_file(self, file_id: str) -> _DrawnFile:
        if file_id not in self._files:
            record = get_file_reference_record(file_id, self._token)
            # No picture is read here: the export links the file itself. The renderer wants an
            # address for a shown image, so it gets an empty one, which the export never writes.
            address = ""
            if record.thumbnail_kind == _PICTURE_KIND:
                address = _EMPTY_PICTURE_ADDRESS
            self._files[file_id] = _DrawnFile(
                id=record.id, title=record.title, original_filename=record.original_filename,
                mime_type=record.mime_type, size_bytes=record.size_bytes, thumbnail_kind=record.thumbnail_kind,
                export_data_url=address, first_page_revision=record.first_page_revision, export_block_id="", export_image_id="",
            )
        return self._files[file_id]

    def children(self, note_id: str) -> list[str]:
        return _children(note_id, self._allowed)

    def rendered(self, note_id: str) -> str:
        record = note_store.get_note(note_id)
        return render_note_content_with_embeds(
            note_id=note_id, content_html=record.content, tags=record.tags, context=self._context,
            static_export=True, credentials=self._credentials,
        )

    def tags(self, note_id: str) -> str:
        return note_store.get_note(note_id).tags

    def list_style(self, note_id: str) -> str | None:
        return find_list_style(note_store.get_note(note_id).tags)

    def created_at(self, note_id: str) -> datetime | None:
        return note_store.get_note(note_id).created_at

    def updated_at(self, note_id: str) -> datetime | None:
        return note_store.get_note(note_id).updated_at

    def title(self, note_id: str) -> str:
        return note_first_line_title(note_id)


@dataclass(frozen=True, slots=True)
class MarkdownExport:
    """The export, ready to send: its file's name and kind, its bytes in pieces, and what it
    holds and left out, for the walkthrough's last screen."""

    file_name: str
    media_type: str
    chunks: Iterator[bytes]
    summary: dict[str, object]


def _built(
    *, root_ids: list[str], allowed_note_ids: set[str] | None, options: ExportOptions, title: str, source: str,
    vault: str, exported_at: datetime, includes_files: bool, includes_passwords: bool, token: str,
) -> tuple[ExportedDocument, _Attachments, str]:
    attachments = _Attachments(includes_files=includes_files, token=token)
    name = safe_file_name(title)
    if name == "":
        name = _DEFAULT_NAME
    document = build_document(
        root_ids=root_ids,
        source=_VaultSource(allowed_note_ids=allowed_note_ids, includes_passwords=includes_passwords, token=token),
        options=options,
        header=ExportHeader(title=title.strip(), source=source, exported_at=exported_at, vault=vault),
        file_name=name + _MARKDOWN_EXTENSION, image_path=attachments.image_path, attached_file=attachments.attached_file,
    )
    return document, attachments, name


def build_markdown_export(
    *, scope: ExportScope, options: ExportOptions, title: str, vault: str, exported_at: datetime,
    includes_files: bool, includes_passwords: bool, token: str,
) -> MarkdownExport:
    if not isinstance(token, str) or token == "":
        raise TypeError("token must be a non-empty string")
    root_ids, allowed_note_ids = scope.resolve()
    document, attachments, name = _built(
        root_ids=root_ids, allowed_note_ids=allowed_note_ids, options=options, title=title,
        source=scope.described(), vault=vault, exported_at=exported_at, includes_files=includes_files,
        includes_passwords=includes_passwords, token=token,
    )
    rules = rule_lines_about([line for _rule_id, line in list_rule_lines()], document.tags_written)
    summary: dict[str, object] = {
        "note_count": document.note_count,
        "document_count": len(document.files),
        "file_count": len(attachments.by_path),
        "file_bytes": sum(attachment.size_bytes for attachment in attachments.by_path.values()),
        "left_out": document.losses,
        "tags_not_standard": list(document.tags_not_standard),
        "rule_count": len(rules),
    }
    if len(document.files) == 1 and not attachments.by_path:
        text = _with_rules_at_the_end(document.files[0].text, rules).encode("utf-8")
        return MarkdownExport(file_name=document.files[0].name, media_type=_MARKDOWN_MEDIA_TYPE,
                              chunks=iter([text]), summary=summary)
    return MarkdownExport(file_name=name + _ZIP_EXTENSION, media_type=_ZIP_MEDIA_TYPE,
                          chunks=_zipped(_with_rules_file(document, rules), attachments), summary=summary)


def _with_rules_at_the_end(text: str, rules: tuple[str, ...]) -> str:
    """One document carries the rules about its tags after its notes."""
    if not rules:
        return text
    return f"{text.rstrip(_LINE_END)}{_LINE_END}{_LINE_END}{rules_section(rules)}"


def _with_rules_file(document: ExportedDocument, rules: tuple[str, ...]) -> ExportedDocument:
    """In a .zip the rules are a file of their own beside the documents; a document already
    named as that file keeps its name, and the rules' file gets (2)."""
    if not rules:
        return document
    stem, extension = split_extension(RULES_FILE_NAME)
    taken = {file.name.casefold() for file in document.files}
    name = RULES_FILE_NAME
    copy = _FIRST_COPY_NUMBER
    while name.casefold() in taken:
        name = f"{stem} ({copy}){extension}"
        copy += 1
    return replace(document, files=(*document.files, ExportedFile(name=name, text=rules_section(rules))))


class _Sink(io.RawIOBase):
    """What the archive writes into: the bytes wait here until the response takes them. It
    cannot seek, so the archive is written front to back, as a stream must be."""

    def __init__(self) -> None:
        super().__init__()
        self._waiting: list[bytes] = []

    def writable(self) -> bool:
        return True

    def write(self, data) -> int:
        self._waiting.append(bytes(data))
        return len(data)

    def take(self) -> Iterator[bytes]:
        waiting, self._waiting = self._waiting, []
        yield from waiting


def _zipped(document: ExportedDocument, attachments: _Attachments) -> Iterator[bytes]:
    sink = _Sink()
    with zipfile.ZipFile(sink, mode="w", compression=zipfile.ZIP_DEFLATED) as archive:
        for file in document.files:
            archive.writestr(file.name, file.text.encode("utf-8"))
            yield from sink.take()
        for attachment in attachments.by_path.values():
            with archive.open(attachment.path, mode="w", force_zip64=True) as entry:
                for piece in attachments.pieces(attachment):
                    entry.write(piece)
                    yield from sink.take()
            yield from sink.take()
    yield from sink.take()


def preview_markdown(
    *, scope: ExportScope, options: ExportOptions, focus: str, includes_files: bool, includes_passwords: bool,
    token: str, exported_at: datetime,
) -> str:
    """A few of the export's own notes, as these choices would write them: what a choice in
    the walkthrough shows beside it. It starts at the first note that has what the choice is
    about, and shows no header."""
    if focus not in PREVIEW_FOCUSES:
        raise ValueError(f"focus must be one of {PREVIEW_FOCUSES}, got {focus!r}")
    root_ids, allowed_note_ids = scope.resolve()
    note_ids = _scope_notes(root_ids, allowed_note_ids)
    start = _first_note_with(focus, note_ids, allowed_note_ids)
    if start is None:
        return ""
    shown = set(_scope_notes([start], allowed_note_ids)[:PREVIEW_NOTE_LIMIT])
    document, _attachments, _name = _built(
        root_ids=[start], allowed_note_ids=shown, options=_one_file(options), title="", source="", vault="",
        exported_at=exported_at, includes_files=includes_files, includes_passwords=includes_passwords, token=token,
    )
    lines = _without_header(document.files[0].text).split("\n")
    if len(lines) > PREVIEW_LINE_LIMIT:
        lines = [*lines[:PREVIEW_LINE_LIMIT], "…"]
    return "\n".join(lines).strip("\n")


def _one_file(options: ExportOptions) -> ExportOptions:
    return ExportOptions(layout=options.layout, shows_tags=options.shows_tags, hidden_metadata=options.hidden_metadata,
                         copies_embeds=options.copies_embeds, one_file_per_root=False)


def _without_header(text: str) -> str:
    """The document after its YAML header (between its first two `---` lines)."""
    _opening, _separator, after_opening = text.partition(_HEADER_FENCE)
    _fields, _separator, body = after_opening.partition(_HEADER_FENCE)
    return body


def _first_note_with(focus: str, note_ids: list[str], allowed_note_ids: set[str] | None) -> str | None:
    """The first note that shows what a preview is about; the first note of all when none does."""
    if not note_ids:
        return None
    for note_id in note_ids:
        record = note_store.get_note(note_id)
        embeds, files = _referenced_ids(record.content)
        has = {
            FOCUS_ANY: True,
            FOCUS_CHILDREN: bool(_children(note_id, allowed_note_ids)),
            FOCUS_TAGS: bool(own_tag_tokens(record.tags)),
            FOCUS_EMBEDS: bool(embeds),
            FOCUS_FILES: bool(files) or _INLINE_IMAGE_RE.search(record.content) is not None,
            FOCUS_PASSWORDS: holds_password(record.tags),
        }
        if has[focus]:
            return note_id
    return note_ids[0]
