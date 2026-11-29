"""What a Logseq reference reaches (docs/ready-to-build/import-export-launch.md §3): a page
by its name or an `alias::` (case aside, as Logseq matches them), a block by its `id::` in any
page, or a file of the graph (an image in assets/) by its path from the linking page."""

from __future__ import annotations

import unicodedata
from pathlib import PurePosixPath
from typing import Dict, List

from app.services.obsidian_import.links import LinkReference
from app.services.obsidian_import.notes import PlannedNote
from app.services.obsidian_import.resolve import NoteTarget, VaultIndex
from app.services.obsidian_import.tree import BLOCK_ANCHOR_PREFIX, NoteNode, block_anchor


class GraphIndex:
    """The graph's pages by name and alias, its blocks by id, and its other files."""

    def __init__(self, planned: List[PlannedNote], other_files: List[PurePosixPath]):
        self._pages: Dict[str, PlannedNote] = {}
        for note in planned:
            # The page's own name first (aliases[0]), then its aliases; the first page has a name two share.
            for name in note.aliases:
                if _key(name) not in self._pages:
                    self._pages[_key(name)] = note
        self._blocks: Dict[str, NoteNode] = {}
        for note in planned:
            _index_blocks(note.root, self._blocks)
        self._files = VaultIndex([], other_files)

    def note(self, reference: LinkReference, *, from_path: str) -> NoteTarget | None:
        """The note reference reaches: a block's (`((id))`) or a page's (`[[name]]`); None when
        the graph has none, as for a page Logseq made only by linking to it."""
        if reference.target == "" and reference.block_id != "":
            anchor = block_anchor(reference.block_id)
            if anchor not in self._blocks:
                return None
            return NoteTarget(note=self._blocks[anchor], is_whole_note_for_part=False)
        if reference.is_markdown_link or reference.target == "":
            return None
        if _key(reference.target) not in self._pages:
            return None
        return NoteTarget(note=self._pages[_key(reference.target)].root, is_whole_note_for_part=False)

    def file(self, reference: LinkReference, *, from_path: str) -> PurePosixPath | None:
        return self._files.file(reference, from_path=from_path)


def _index_blocks(node: NoteNode, blocks: Dict[str, NoteNode]) -> None:
    for anchor in node.anchors:
        if anchor.startswith(BLOCK_ANCHOR_PREFIX) and anchor not in blocks:
            blocks[anchor] = node
    for child in node.children:
        _index_blocks(child, blocks)


def _key(name: str) -> str:
    return unicodedata.normalize("NFC", name.strip()).casefold()
