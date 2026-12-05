"""Importing a browser's bookmarks export (docs/design/bookmark-import.md): each
website bookmark one root note after the list's last one, in the file's order, one line, its
title linked to its address; its folders as folder tags under the import's folder; created
when it was bookmarked.

Importing the same bookmarks again (the maintainer, 2026-11-27: a second import silently added
every bookmark again): bookmarks an earlier bookmarks import put in the import's folder, by
their address, are skipped, and the walkthrough says so before and after. Nothing earlier is
changed or removed, and no bookmark is added to a folder a second time."""

from __future__ import annotations

import html
import re
import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Dict, List, Tuple

from app.services.bookmark_import import Bookmark, BookmarksFile, read_bookmarks
from app.services.input_errors import InputRejected
from app.services.storage_limits import require_room_for_notes
from app.services.note_store import store as note_store
from app.services.obsidian_import.notes import (
    SOURCE_TAG_FORMAT, folder_tag_of_names, import_folder_prefix, source_tag_for, tag_of_name,
)
from app.services.obsidian_import.tree import NoteNode
from app.usecases.base import QueryCommand
from app.usecases.delete_subtree import apply_restore_records
from app.usecases.import_obsidian_vault import WrittenRoot, first_root_id, is_new_import_folder, root_records

# The source tag's value: `imported:source=bookmarks:at=…`.
BOOKMARKS_SOURCE = "bookmarks"
_LINK_FORMAT = '<a href="{address}">{title}</a>'
# The tag every note of a bookmarks import carries, up to its time: `imported:source=bookmarks:at=`.
_BOOKMARKS_TAG_START = SOURCE_TAG_FORMAT.format(source=BOOKMARKS_SOURCE, at="")
# A note's link, as the import wrote it (or the person kept it).
_LINK_ADDRESS_RE = re.compile(r'<a\s[^>]*href="([^"]*)"', re.IGNORECASE)
_TAG_RE = re.compile(r"<[^>]+>")


@dataclass(frozen=True)
class _EarlierBookmarks:
    """The bookmarks already imported into a folder: their addresses, and when the latest of
    those imports was made ('' for none)."""

    addresses: frozenset[str]
    latest_import: str


def _note_address(content: str) -> str:
    """The address a bookmark's note holds: its link's, or its text when it is a bare address."""
    linked = _LINK_ADDRESS_RE.search(content)
    if linked is not None:
        return html.unescape(linked.group(1)).strip()
    return html.unescape(_TAG_RE.sub("", content)).strip()


def _earlier_bookmarks(folder_prefix: str) -> _EarlierBookmarks:
    """The notes of earlier bookmarks imports in the folder (or in none, for no folder)."""
    prefix = folder_prefix.casefold()
    addresses: set[str] = set()
    moments: list[str] = []
    for note_id in note_store.list_note_ids():
        tags = note_store.get_note(note_id).tags.split()
        imports = [tag for tag in tags if tag.casefold().startswith(_BOOKMARKS_TAG_START)]
        if not imports:
            continue
        if prefix != "" and not any(tag.casefold().startswith(prefix) for tag in tags):
            continue
        addresses.add(_note_address(note_store.get_note(note_id).content))
        moments.extend(tag[len(_BOOKMARKS_TAG_START):] for tag in imports)
    latest = ""
    if moments:
        latest = max(moments)
    return _EarlierBookmarks(addresses=frozenset(addresses), latest_import=latest)


_ALL_ALREADY_THERE = "Every bookmark in this file is already in {folder}: there is nothing new to import."


@dataclass(frozen=True)
class _BookmarkPlan:
    bookmarks_file: BookmarksFile
    folder_prefix: str
    source_tag: str


def _plan(*, file_text: str, folder_prefix: str, imported_at: datetime) -> _BookmarkPlan:
    bookmarks_file = read_bookmarks(file_text)
    if len(bookmarks_file.bookmarks) == 0:
        raise InputRejected("That file holds no website bookmarks. Choose another export.")
    return _BookmarkPlan(
        bookmarks_file=bookmarks_file, folder_prefix=import_folder_prefix(folder_prefix),
        source_tag=source_tag_for(imported_at, BOOKMARKS_SOURCE),
    )


def _folder_tags(bookmark: Bookmark, folder_prefix: str) -> List[str]:
    """The folder tags of every folder holding the bookmark ('' left out: the top without a prefix)."""
    return [tag for tag in (folder_tag_of_names(folder, folder_prefix) for folder in bookmark.folders) if tag != ""]


def _tags(bookmark: Bookmark, *, folder_prefix: str, source_tag: str) -> Tuple[str, ...]:
    """Its folders' tags, its own tags (Firefox's), and the import's tag, each once."""
    own = [tag for tag in (tag_of_name(name) for name in bookmark.tags) if tag != ""]
    unique: Dict[str, str] = {}
    for tag in [*_folder_tags(bookmark, folder_prefix), *own, source_tag]:
        if tag.casefold() not in unique:
            unique[tag.casefold()] = tag
    return tuple(unique.values())


def _content(bookmark: Bookmark) -> str:
    """One line: the title linked to the address, which keeps the title as written and fetches
    none (docs/ui/content-formatting.md, Links In View Mode); without a title, the bare
    address, shown with its fetched title."""
    if bookmark.title == "":
        return html.escape(bookmark.address, quote=False)
    return _LINK_FORMAT.format(address=html.escape(bookmark.address), title=html.escape(bookmark.title, quote=False))


def _written(bookmark: Bookmark, *, plan: _BookmarkPlan, imported_at: datetime) -> WrittenRoot:
    """The bookmark's note, created when it was bookmarked (the import's time when the file
    doesn't say), updated when the browser last changed it."""
    created_at = imported_at
    if bookmark.added_at is not None:
        created_at = bookmark.added_at
    updated_at = created_at
    if bookmark.modified_at is not None and bookmark.modified_at > created_at:
        updated_at = bookmark.modified_at
    node = NoteNode(
        note_id=str(uuid.uuid4()), content_html=_content(bookmark),
        tags=_tags(bookmark, folder_prefix=plan.folder_prefix, source_tag=plan.source_tag), anchors=(), children=(),
        is_collapsed=False,
    )
    return WrittenRoot(node=node, created_at=created_at, updated_at=updated_at)


@dataclass
class CmdPreviewBookmarkImport(QueryCommand):
    """What importing the bookmarks would do, for the walkthrough's File and Summary screens;
    writes nothing."""

    file_text: str
    folder_prefix: str
    imported_at: datetime

    def execute(self) -> Dict[str, object]:
        plan = _plan(file_text=self.file_text, folder_prefix=self.folder_prefix, imported_at=self.imported_at)
        bookmarks = plan.bookmarks_file.bookmarks
        # Folders as the browser has them (the top, and its own folders, are none).
        folders = {folder for bookmark in bookmarks for folder in bookmark.folders if len(folder) > 0}
        folder_tags = {tag for bookmark in bookmarks for tag in _folder_tags(bookmark, plan.folder_prefix)}
        earlier = _earlier_bookmarks(plan.folder_prefix)
        return {
            "prefixFolder": plan.folder_prefix,
            "bookmarkCount": len(bookmarks),
            # How many of them an earlier import brought into this folder already, and when the
            # latest such import was made ('' when none was).
            "alreadyThereCount": sum(bookmark.address in earlier.addresses for bookmark in bookmarks),
            "importedBefore": earlier.latest_import,
            "folderCount": len(folders),
            "folderTagCount": len(folder_tags - {plan.folder_prefix}),
            # The ones that aren't website addresses, in the file's order: [title, why].
            "leftOut": [[left_out.title, left_out.kind] for left_out in plan.bookmarks_file.left_out],
        }


@dataclass
class CmdImportBookmarks(QueryCommand):
    """Import the bookmarks: every website bookmark a note after the list's last one, in the
    file's order, but for those already in the folder from an earlier import."""

    file_text: str
    folder_prefix: str
    token: str
    imported_at: datetime

    def execute(self) -> Dict[str, object]:
        plan = _plan(file_text=self.file_text, folder_prefix=self.folder_prefix, imported_at=self.imported_at)
        is_new_folder = is_new_import_folder(plan.folder_prefix)
        earlier = _earlier_bookmarks(plan.folder_prefix).addresses
        bookmarks = tuple(bookmark for bookmark in plan.bookmarks_file.bookmarks if bookmark.address not in earlier)
        skipped = len(plan.bookmarks_file.bookmarks) - len(bookmarks)
        if not bookmarks:
            where = plan.folder_prefix
            if where == "":
                where = "MetaList"
            raise InputRejected(_ALL_ALREADY_THERE.format(folder=where))
        roots = [_written(bookmark, plan=plan, imported_at=self.imported_at) for bookmark in bookmarks]
        records = root_records(roots)
        # Refused whole where the vault has a limit of notes (storage_limits.py).
        require_room_for_notes(len(records))
        apply_restore_records(records, self.token)
        return {"status": "success", "noteCount": len(roots), "skippedCount": skipped, "sourceTag": plan.source_tag,
                "firstRootId": first_root_id(roots), "prefixFolder": plan.folder_prefix, "isNewFolder": is_new_folder}
