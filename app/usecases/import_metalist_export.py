"""Importing a MetaList HTML export (docs/design/metalist-html-exchange.md §2).

What the import screen shows (summarize), and the import itself with its choices:
- what to import: the notes alone (with every @ tag, which says how a note looks and behaves), the
  notes and their tags, or the notes, their tags and the tag rules;
- how incoming tags are named: as they are, or with a prefix or suffix typed by the person, which
  renames the tags, the AI-proposed tags, the rules, the searches in search links and folder tags,
  never an @ tag, values kept;
- notes already in the vault (by id, compared by fingerprint): Keep both (they come in as copies),
  or Replace the old notes (a note changed in the file takes its old place under the same id; one
  edited here since it was last imported is kept and the incoming one comes in beside it, unless
  that is ticked too).
Every imported note gets the import tag `imported:source=metalist:at=…:from="<title>"`; notes come
in after the list's last root note, as every import's do. No ⌘Z: an import is far over the undo
history's size; Replace offers Back Up First on screen instead."""

from __future__ import annotations

import re
import uuid
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime
from pathlib import PurePosixPath
from types import SimpleNamespace
from typing import Callable

from app.services import import_uploads
from app.services.exchange_export import note_fingerprint
from app.services.exchange_import import (
    IncomingExport, IncomingFile, IncomingNote, decoded_lines, read_export, read_files,
)
from app.services.file_storage import open_file_upload
from app.services.import_origins import RecordedNote, record_metalist_import, recorded_metalist_notes
from app.services.input_errors import InputRejected
from app.services.link_icons import LinkIconFetchResult, icon_origin_for_url, link_icon_store
from app.services.link_titles import link_title_store
from app.services.note_store import store as note_store
from app.services.obsidian_import.notes import is_source_tag, source_tag_for
from app.services.ontology_rules_store import create_rule_line, list_rule_lines, rename_tags_in_rule_line
from app.services.ontology_rules_store import tags_named_in_rule_line
from app.services.quoted_values import VALUE_QUOTE
from app.services.search_index import own_tag_tokens, search_index
from app.services.search_links import rewrite_searches_in_search_links, rewrite_search_terms
from app.services.disk_space import full_disk_is_rejected, require_room_for_files
from app.services.storage_limits import require_room_for_notes
from app.services.store import store
from app.services.tag_ontology import is_valid_tag_token, rule_text_has_plain_groups, rule_text_tests_values
from app.services.tag_properties import tag_part_of_token
from app.services.tag_rename import delete_tag_from_tag_bar, rename_tag_in_tag_bar
from app.usecases.delete_subtree import apply_restore_records
from app.usecases.update_content import apply_update_note_sources

# What to import (metalist-html-exchange.md §2.3).
NOTES_ONLY = "notes"
NOTES_AND_TAGS = "tags"
NOTES_TAGS_AND_RULES = "rules"
LEVELS = (NOTES_ONLY, NOTES_AND_TAGS, NOTES_TAGS_AND_RULES)
# How incoming tags are named.
AS_THEY_ARE = "as-is"
WITH_PREFIX = "prefix"
WITH_SUFFIX = "suffix"
NAMINGS = (AS_THEY_ARE, WITH_PREFIX, WITH_SUFFIX)
# Notes already in the vault.
KEEP_BOTH = "keep"
REPLACE = "replace"
REPLACE_EDITED_TOO = "replace-edited"
AGAIN_CHOICES = (KEEP_BOTH, REPLACE, REPLACE_EDITED_TOO)

IMPORT_SOURCE = "metalist"
# The path the export file is held under in its upload (import-wizard: the file is sent as it is).
HELD_FILE_PATH = PurePosixPath("export.html")
_TOP_LEVEL = None
_REFERENCE_RE = re.compile(r"(?P<opening>!?\[\[)(?P<target>[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})(?=[\]|#])")
_FOLDER_END = "/"
# A title as a tag value: its quote marks would end the value.
_QUOTE_IN_VALUE = "'"
# The most of a vault's tags the summary lists as already there.
_MAX_OVERLAP_LISTED = 12


@dataclass(frozen=True, slots=True)
class Naming:
    kind: str
    text: str

    def __post_init__(self) -> None:
        if self.kind not in NAMINGS:
            raise ValueError(f"Unknown tag naming: {self.kind}")
        if self.kind == AS_THEY_ARE:
            if self.text != "":
                raise ValueError("Tags kept as they are take no prefix or suffix")
            return
        if self.text.strip() == "" or any(character.isspace() for character in self.text) or VALUE_QUOTE in self.text:
            raise InputRejected("Type a prefix or suffix without spaces or quotes.")
        if not is_valid_tag_token(self.renamed("tag")):
            raise InputRejected(f"{self.text} can't be part of a tag.")

    def renamed(self, tag: str) -> str:
        """A tag's new name: a folder tag keeps its last slash at its end."""
        if self.kind == AS_THEY_ARE:
            return tag
        if self.kind == WITH_PREFIX:
            return self.text + tag
        if tag.endswith(_FOLDER_END):
            return tag[:-len(_FOLDER_END)] + self.text + _FOLDER_END
        return tag + self.text


def held_lines(upload_id: str) -> Iterator[str]:
    """The export file the upload holds, as lines."""
    folder = import_uploads.held_folder(upload_id)
    if not folder.is_plain_file(HELD_FILE_PATH):
        raise InputRejected("That upload holds no export. Choose the file again.")
    return decoded_lines(folder.pieces(HELD_FILE_PATH))


def read_held_export(upload_id: str) -> IncomingExport:
    return read_export(held_lines(upload_id))


# --- What the import screen shows -----------------------------------------------------------


def _own_tag_names(note: IncomingNote) -> set[str]:
    return {name for tag_bar in (note.tags, note.proposed_tags) for name, _written in own_tag_tokens(tag_bar)}


def incoming_tag_names(incoming: IncomingExport) -> list[str]:
    """The topic tags the notes carry, accepted or AI-proposed, by name: what a prefix renames."""
    return sorted({name for note in incoming.notes for name in _own_tag_names(note)}, key=str.casefold)


def _without_import_tags(tags: str) -> str:
    """A tag bar without the tags that say which import a note came from: they record where a note
    came from, not what it says, so a note imported again unchanged still counts as unchanged."""
    kept = tags
    for _name, written in own_tag_tokens(tags):
        if is_source_tag(written):
            kept = kept.replace(written, "", 1)
    return " ".join(kept.split())


def _compared(*, content: str, tags: str, proposed_tags: str) -> str:
    """What two notes compare by: their text and tags, the import tags left out."""
    return note_fingerprint(content=content, tags=_without_import_tags(tags), proposed_tags=proposed_tags)


def _vault_fingerprint(note_id: str) -> str:
    record = store.get(note_id)
    return _compared(content=record.content, tags=record.tags, proposed_tags=record.proposed_tags)


def _file_fingerprint(note: IncomingNote) -> str:
    return _compared(content=note.content, tags=note.tags, proposed_tags=note.proposed_tags)


@dataclass(frozen=True, slots=True)
class AlreadyHere:
    """The file's notes this vault has (by id): changed since (their text or tags differ), and of
    those, edited here since they were last imported (or never imported: kept on the safe side)."""

    count: int
    changed: frozenset[str]
    edited_here: frozenset[str]


def notes_already_here(incoming: IncomingExport) -> AlreadyHere:
    """A note an earlier MetaList import wrote is compared with what that import recorded: the file
    changed it since, or not (its tags may have come in renamed, so the note here is no measure of
    the file); edited here since, or not. Any other note the vault has is compared with the file's
    as it is, and when they differ there is no telling which side changed it."""
    recorded = recorded_metalist_notes()
    here = [note for note in incoming.notes if store.contains(note.id)]
    changed: set[str] = set()
    edited: set[str] = set()
    for note in here:
        current = _vault_fingerprint(note.id)
        in_file = _file_fingerprint(note)
        if note.id in recorded:
            if in_file == recorded[note.id].file:
                continue
            changed.add(note.id)
            if current != recorded[note.id].here:
                edited.add(note.id)
            continue
        if current == in_file:
            continue
        changed.add(note.id)
        edited.add(note.id)
    return AlreadyHere(count=len(here), changed=frozenset(changed), edited_here=frozenset(edited))


def summarize(incoming: IncomingExport) -> dict[str, object]:
    """What the import screen says and offers (it reads nothing more than the file)."""
    tags = incoming_tag_names(incoming)
    overlapping = [tag for tag in tags if search_index.is_tag_on_any_note(tag)]
    here = notes_already_here(incoming)
    in_page = [file for file in incoming.files if file.place != ""]
    levels = [NOTES_ONLY]
    if tags:
        levels.append(NOTES_AND_TAGS)
    if incoming.rules:
        levels.append(NOTES_TAGS_AND_RULES)
    return {
        "title": incoming.title,
        "exportedAt": incoming.exported_at.isoformat(),
        "noteCount": len(incoming.notes),
        "fileCount": len(in_page),
        "filesLeftOut": len(incoming.files) - len(in_page),
        "secretsLeftOut": sum(1 for note in incoming.notes if note.secret_left_out),
        "ruleCount": len(incoming.rules),
        "tagCount": len(tags),
        "exampleTag": tags[0] if tags else "",
        "overlappingTags": overlapping[:_MAX_OVERLAP_LISTED],
        "overlappingTagCount": len(overlapping),
        "levels": levels,
        "alreadyHere": here.count,
        "changedHere": len(here.changed),
        "editedHere": len(here.edited_here),
    }


def overlapping_after_naming(incoming: IncomingExport, naming: Naming) -> dict[str, object]:
    """The overlap as the screen shows it once a prefix or suffix is typed."""
    renamed = [naming.renamed(tag) for tag in incoming_tag_names(incoming)]
    overlapping = [tag for tag in renamed if search_index.is_tag_on_any_note(tag)]
    return {"overlappingTags": overlapping[:_MAX_OVERLAP_LISTED], "overlappingTagCount": len(overlapping)}


# --- The tags as they come in ---------------------------------------------------------------


def import_tag(*, imported_at: datetime, title: str) -> str:
    """`imported:source=metalist:at=…:from="<title>"`: which import a note came from."""
    name = title.replace(VALUE_QUOTE, _QUOTE_IN_VALUE).strip()
    tag = source_tag_for(imported_at, IMPORT_SOURCE)
    if name == "":
        return tag
    return f"{tag}:from={VALUE_QUOTE}{name}{VALUE_QUOTE}"


def tags_coming_in(tags: str, *, level: str, naming: Naming) -> str:
    """A tag bar as it comes in: without its topic tags when the notes come alone (its @ tags
    stay: they say how the note looks and behaves), else with each topic tag named as chosen."""
    if level == NOTES_ONLY:
        kept = tags
        for name, _written in own_tag_tokens(tags):
            kept, _changed = delete_tag_from_tag_bar(tags=kept, tag=name)
        return " ".join(kept.split())
    renamed = tags
    # Longest first, so renaming `kyoto` never touches what `kyoto-trip` was renamed to.
    for name in sorted({name for name, _written in own_tag_tokens(tags)}, key=len, reverse=True):
        new_name = naming.renamed(name)
        if new_name != name:
            renamed, _changed = rename_tag_in_tag_bar(tags=renamed, old=name, new=new_name)
    return renamed


def _search_term_renamed(term: str, naming: Naming) -> str:
    """A search term with its tag named as chosen: never an @ tag, values kept."""
    if term == "" or term.startswith("@"):
        return term
    tag = tag_part_of_token(term)
    if tag == "":
        return term
    return naming.renamed(tag) + term[len(tag):]


def content_coming_in(content: str, *, naming: Naming, note_ids: dict[str, str], file_ids: dict[str, str]) -> str:
    """A note's text as it comes in: its references to notes and files of the export going to
    their new ids, and the searches in its search links naming the tags as chosen."""
    def to_new(match: re.Match[str]) -> str:
        target = match.group("target")
        if target in note_ids:
            return match.group("opening") + note_ids[target]
        if target in file_ids:
            return match.group("opening") + file_ids[target]
        return match.group(0)

    moved = _REFERENCE_RE.sub(to_new, content)
    if naming.kind == AS_THEY_ARE:
        return moved
    return rewrite_searches_in_search_links(moved, lambda search: rewrite_search_terms(search, lambda term: _search_term_renamed(term, naming)))


# --- The import -----------------------------------------------------------------------------


@dataclass(frozen=True, slots=True)
class ImportChoices:
    level: str
    naming: Naming
    again: str

    def __post_init__(self) -> None:
        if self.level not in LEVELS:
            raise ValueError(f"Unknown import level: {self.level}")
        if self.again not in AGAIN_CHOICES:
            raise ValueError(f"Unknown choice for notes already here: {self.again}")


@dataclass(frozen=True, slots=True)
class _Plan:
    """Which incoming notes are written new (old id to the id they get), which replace the note
    of the same id in place, and which are left as they are."""

    new_ids: dict[str, str]
    replaced: frozenset[str]
    left: frozenset[str]


def _plan(incoming: IncomingExport, again: str) -> _Plan:
    here = notes_already_here(incoming)
    new_ids: dict[str, str] = {}
    replaced: set[str] = set()
    left: set[str] = set()
    for note in incoming.notes:
        if not store.contains(note.id):
            new_ids[note.id] = note.id
            continue
        if again == KEEP_BOTH:
            new_ids[note.id] = str(uuid.uuid4())
        elif note.id not in here.changed:
            left.add(note.id)
        elif note.id in here.edited_here and again != REPLACE_EDITED_TOO:
            new_ids[note.id] = str(uuid.uuid4())
        else:
            replaced.add(note.id)
    return _Plan(new_ids=new_ids, replaced=frozenset(replaced), left=frozenset(left))


def _records(incoming: IncomingExport, plan: _Plan, *, tags_of: Callable[[IncomingNote], tuple[str, str]],
             content_of: Callable[[IncomingNote], str]) -> list[SimpleNamespace]:
    """The new notes as records for apply_restore_records, each after its parent: under its
    parent's new note, or under the vault's note it goes on being (one left or replaced in place),
    after the notes already there; at the top after the last root note otherwise."""
    last_child: dict[str | None, str | None] = {}

    def after_whom(parent_id: str | None) -> str | None:
        if parent_id in last_child:
            return last_child[parent_id]
        # A parent coming in with the file has no notes under it yet.
        last_child[parent_id] = None
        if parent_id is _TOP_LEVEL or store.contains(parent_id):
            existing = store.children(parent_id)
            if existing:
                last_child[parent_id] = existing[-1]
        return last_child[parent_id]

    records: list[SimpleNamespace] = []
    for note in incoming.notes:
        if note.id not in plan.new_ids:
            continue
        new_id = plan.new_ids[note.id]
        parent_id = _TOP_LEVEL
        if note.parent in plan.new_ids:
            parent_id = plan.new_ids[note.parent]
        elif note.parent is not None:
            # Its parent is the vault's note of that id, left or replaced in place.
            parent_id = note.parent
        tags, proposed_tags = tags_of(note)
        records.append(SimpleNamespace(
            id=new_id, parent_id=parent_id, prev_id=after_whom(parent_id), next_id=None,
            is_collapsed=note.collapsed, content=content_of(note), tags=tags, proposed_tags=proposed_tags,
            created_at=note.created_at, updated_at=note.updated_at,
        ))
        last_child[parent_id] = new_id
    return records


@dataclass
class CmdImportMetalistExport:
    upload_id: str
    choices: ImportChoices
    token: str
    imported_at: datetime

    def execute(self) -> dict[str, object]:
        if self.imported_at.tzinfo is None:
            raise ValueError("imported_at must be timezone-aware")
        incoming = read_held_export(self.upload_id)
        level = self.choices.level
        if level == NOTES_TAGS_AND_RULES and not incoming.rules:
            raise InputRejected("This export carries no tag rules. Choose notes and tags.")
        naming = self.choices.naming
        if level == NOTES_ONLY:
            # No tag comes in to be named.
            naming = Naming(kind=AS_THEY_ARE, text="")
        plan = _plan(incoming, self.choices.again)
        require_room_for_notes(len(plan.new_ids))
        wanted = {file.place: file for file in incoming.files if file.place != ""}
        require_room_for_files([file.size_bytes for file in wanted.values()])
        with full_disk_is_rejected():
            file_ids = read_files(held_lines(self.upload_id), wanted=wanted, store_file=self._store_file)

        rules_added = 0
        if level == NOTES_TAGS_AND_RULES:
            rules_added = _add_rules(incoming, naming, self.token)
        stamp = import_tag(imported_at=self.imported_at, title=incoming.title)

        def tags_of(note: IncomingNote) -> tuple[str, str]:
            tags = tags_coming_in(note.tags, level=level, naming=naming)
            if level == NOTES_ONLY:
                return f"{tags} {stamp}".strip(), ""
            return f"{tags} {stamp}".strip(), tags_coming_in(note.proposed_tags, level=level, naming=naming)

        def content_of(note: IncomingNote) -> str:
            return content_coming_in(note.content, naming=naming, note_ids=plan.new_ids, file_ids=file_ids)

        records = _records(incoming, plan, tags_of=tags_of, content_of=content_of)
        if records:
            apply_restore_records(records, self.token)
        for note in incoming.notes:
            if note.id in plan.replaced:
                tags, proposed = tags_of(note)
                apply_update_note_sources(note_id=note.id, content=content_of(note), tags=tags,
                                          proposed_tags=proposed, token=self.token)
        _adopt_link_facts(incoming)
        written = {plan.new_ids[note.id]: note for note in incoming.notes if note.id in plan.new_ids}
        written.update({note.id: note for note in incoming.notes if note.id in plan.replaced})
        record_metalist_import(
            title=incoming.title, imported_at=self.imported_at,
            notes={note_id: RecordedNote(here=_vault_fingerprint(note_id), file=_file_fingerprint(note))
                   for note_id, note in written.items()},
        )
        return {
            "importedNotes": len(records), "replacedNotes": len(plan.replaced), "unchangedNotes": len(plan.left),
            "files": len(file_ids), "rules": rules_added,
            # What the wizard searches to show them: every note this import wrote carries it.
            "sourceTag": source_tag_for(self.imported_at, IMPORT_SOURCE),
        }

    def _store_file(self, file: IncomingFile, pieces: Iterator[bytes]) -> str:
        with open_file_upload(token=self.token) as upload:
            for piece in pieces:
                upload.write(piece)
            return upload.finish(original_filename=file.name, mime_type=file.mime_type).id


def _add_rules(incoming: IncomingExport, naming: Naming, token: str) -> int:
    """The export's tag rules, named as chosen, that the vault doesn't have yet; the notes the
    rules give tags to (here before, or coming in) take them."""
    renamed = {name: naming.renamed(name) for rule in incoming.rules for name in tags_named_in_rule_line(rule)}
    existing = {line for _id, line in list_rule_lines()}
    added: list[str] = []
    for rule in incoming.rules:
        line = rename_tags_in_rule_line(rule, renamed)
        if line in existing:
            continue
        _rule_id, normalized = create_rule_line(text=line, token=token)
        existing.add(normalized)
        added.append(normalized)
    if added and note_store.loaded:
        if any(rule_text_tests_values(line) for line in added):
            note_store.refresh_tags_for_value_rules(rule_texts=[line for line in added if rule_text_tests_values(line)])
        if any(rule_text_has_plain_groups(line) for line in added):
            note_store.rebuild_search_index_tag_terms_for_notes(note_store.list_note_ids())
    return len(added)


def _adopt_link_facts(incoming: IncomingExport) -> None:
    """The titles and icons fetched for the notes' links, where this vault has none yet."""
    for url, title in incoming.link_titles.items():
        link_title_store.adopt_title(url, title)
    for origin, icon in incoming.link_icons.items():
        # Only a site's own address names its icon; anything else in the file is left out.
        if icon_origin_for_url(origin) == origin and link_icon_store.get_icon_base64(origin) is None:
            link_icon_store.apply_fetch_result(LinkIconFetchResult(origin=origin, icon_png_base64=icon, status="ok", last_error_kind=None))
