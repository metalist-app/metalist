"""What a page knows of its own notes, and what must be true of them after its server was killed
(scripts/kill_drill.py). Nothing here touches a server or a file."""

from __future__ import annotations

from collections.abc import Collection, Iterable, Mapping
from dataclasses import dataclass, replace

# Stands for the note a change makes, until the server has said its id.
NEW_NOTE = "new note"
FIRST_REVISION = 1
BEFORE = "BEFORE"
AFTER = "AFTER"

# A note, what is known of it (its text, or its revision), and the notes under it in order.
Outline = tuple[str, object, tuple["Outline", ...]]


class DrillFailure(Exception):
    """The vault is not as the pages were told, or the server refused what it should take."""


@dataclass(frozen=True)
class Tree:
    """The notes under one root note, itself included. Every note has an entry in each mapping."""

    root: str
    children: Mapping[str, tuple[str, ...]]
    texts: Mapping[str, str]
    revisions: Mapping[str, int]

    def parent_of(self, note_id: str) -> str:
        parents = [parent for parent, notes in self.children.items() if note_id in notes]
        assert len(parents) == 1, f"{note_id} has {len(parents)} parents"
        return parents[0]

    def with_descendants(self, note_id: str) -> tuple[str, ...]:
        found = [note_id]
        for child in self.children[note_id]:
            found.extend(self.with_descendants(child))
        return tuple(found)


def saved(tree: Tree, *, note_id: str, text: str) -> Tree:
    assert tree.texts[note_id] != text, "a save here always changes the text"
    return replace(
        tree, texts={**tree.texts, note_id: text}, revisions={**tree.revisions, note_id: tree.revisions[note_id] + 1},
    )


def _with_new_note(tree: Tree, *, parent: str, index: int) -> Tree:
    assert NEW_NOTE not in tree.texts, "one new note at a time"
    siblings = tree.children[parent]
    return replace(
        tree,
        children={**tree.children, parent: (*siblings[:index], NEW_NOTE, *siblings[index:]), NEW_NOTE: ()},
        texts={**tree.texts, NEW_NOTE: ""},
        revisions={**tree.revisions, NEW_NOTE: FIRST_REVISION},
    )


def with_new_child(tree: Tree, *, parent: str) -> Tree:
    """A new child goes above the others."""
    return _with_new_note(tree, parent=parent, index=0)


def with_new_sibling(tree: Tree, *, after: str) -> Tree:
    parent = tree.parent_of(after)
    return _with_new_note(tree, parent=parent, index=tree.children[parent].index(after) + 1)


def moved(tree: Tree, *, note_id: str, sibling: str, position: str) -> Tree:
    assert position in (BEFORE, AFTER), position
    assert sibling not in tree.with_descendants(note_id), "a note cannot go beside itself or under itself"
    old_parent = tree.parent_of(note_id)
    children = {**tree.children, old_parent: tuple(child for child in tree.children[old_parent] if child != note_id)}
    new_parent = tree.parent_of(sibling)
    siblings = children[new_parent]
    index = siblings.index(sibling)
    if position == AFTER:
        index += 1
    children[new_parent] = (*siblings[:index], note_id, *siblings[index:])
    return replace(tree, children=children)


def removed(tree: Tree, *, note_id: str) -> Tree:
    parent = tree.parent_of(note_id)
    gone = tree.with_descendants(note_id)
    children = {kept: notes for kept, notes in tree.children.items() if kept not in gone}
    children[parent] = tuple(child for child in children[parent] if child != note_id)
    return Tree(
        root=tree.root, children=children,
        texts={kept: text for kept, text in tree.texts.items() if kept not in gone},
        revisions={kept: revision for kept, revision in tree.revisions.items() if kept not in gone},
    )


def named(tree: Tree, *, new_note_id: str) -> Tree:
    """The tree once the server has said the new note's id."""
    def name_of(note_id: str) -> str:
        if note_id == NEW_NOTE:
            return new_note_id
        return note_id

    return Tree(
        root=tree.root,
        children={name_of(parent): tuple(name_of(child) for child in notes) for parent, notes in tree.children.items()},
        texts={name_of(note_id): text for note_id, text in tree.texts.items()},
        revisions={name_of(note_id): revision for note_id, revision in tree.revisions.items()},
    )


def outline(
    note_id: str, *, children: Mapping[str, tuple[str, ...]], detail: Mapping[str, object], known: Collection[str],
) -> Outline:
    """The note and everything under it, to compare: a note the page never heard of is NEW_NOTE."""
    name = note_id
    if note_id not in known:
        name = NEW_NOTE
    return (name, detail[note_id], tuple(
        outline(child, children=children, detail=detail, known=known) for child in children[note_id]
    ))


@dataclass(frozen=True)
class StoredNote:
    """A note's row: where it is, and its revision."""

    note_id: str
    parent: str | None
    previous: str | None
    following: str | None
    revision: int


def children_in_order(notes: Iterable[StoredNote]) -> dict[str | None, tuple[str, ...]]:
    """Every parent's children by their links; None is the top of the vault. Refuses links that
    are not one whole list for each parent."""
    found = tuple(notes)
    by_parent: dict[str | None, dict[str, StoredNote]] = {None: {}}
    by_parent.update({note.note_id: {} for note in found})
    for note in found:
        if note.parent not in by_parent:
            raise DrillFailure(f"{note.note_id} is stored under {note.parent}, which is not there")
        by_parent[note.parent][note.note_id] = note
    return {parent: _linked(parent, siblings) for parent, siblings in by_parent.items()}


def _linked(parent: str | None, siblings: Mapping[str, StoredNote]) -> tuple[str, ...]:
    """Ends: each note's `previous` is checked, so none is met twice."""
    if not siblings:
        return ()
    first = [note for note in siblings.values() if note.previous is None]
    if len(first) != 1:
        raise DrillFailure(f"{len(first)} first notes under {parent}")
    ordered: list[str] = []
    note = first[0]
    while True:
        ordered.append(note.note_id)
        if note.following is None:
            break
        if note.following not in siblings or siblings[note.following].previous != note.note_id:
            raise DrillFailure(f"the list under {parent} breaks after {note.note_id}")
        note = siblings[note.following]
    if len(ordered) != len(siblings):
        raise DrillFailure(f"{len(siblings) - len(ordered)} notes under {parent} are outside its list")
    return tuple(ordered)


@dataclass(frozen=True)
class Verdict:
    """How the vault stands after the kill: with the unanswered change in it or without."""

    is_stored: bool


def settle(
    *, found: Outline, before: Outline, after: Outline | None, was_answered: bool, has_receipt: bool | None, what: str,
) -> Verdict:
    """Everything the page was told is there, and its unanswered change is there whole or not at
    all. `after` is None with no change on its way; `has_receipt` is None for a change that has no
    change ID. `was_answered`: the page had the answer's status, but not all of the answer."""
    if after is None:
        if found != before:
            raise DrillFailure(f"{what}: the notes are not as the page was told\n  told:  {before}\n  found: {found}")
        return Verdict(is_stored=False)
    assert before != after, "a change on its way changes something"
    if found not in (before, after):
        raise DrillFailure(
            f"{what}: neither as the page was told nor with its unanswered change\n"
            f"  told:  {before}\n  after: {after}\n  found: {found}"
        )
    is_stored = found == after
    if was_answered and not is_stored:
        raise DrillFailure(f"{what}: the server had answered this change, and it is not there")
    if has_receipt is not None and has_receipt != is_stored:
        raise DrillFailure(f"{what}: its change ID is recorded: {has_receipt}; the change is there: {is_stored}")
    return Verdict(is_stored=is_stored)
