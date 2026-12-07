"""Importing a MetaList HTML export (the maintainer, 2026-12-07: "if I export all of my notes to
the HTML and then I import it to an entirely new vault, I want 100% of every detail of everything
to be preserved"; docs/design/metalist-html-exchange.md §2): exported, the notes deleted
and the file imported, every note comes back as it was, its files with it; the import's choices
(what to import, how tags are named, notes already here) do as the screen says."""

from __future__ import annotations

import sys
from collections.abc import Iterator
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from app.db.file_session import begin_file_writer
from app.db.notes_sql import insert_note
from app.models.database import SafeSession
from app.security import encryption
from app.services import content_cache, file_storage, import_uploads
from app.services import note_store as note_store_module
from app.services import search_index as search_index_module
from app.services.file_registry import file_registry
from app.services.ontology_rules_store import (
    bootstrap_ontology_rules_store, create_rule_line, delete_rule_line, list_rule_lines,
)
from app.services.search_index import SearchIndex
from app.services.exchange_import import decoded_lines, read_export
from app.services.input_errors import InputRejected
from app.services.note_store import NoteStore
from app.services.store import store
from app.usecases.delete_subtree import apply_delete_subtree, apply_restore_records
from app.usecases.update_content import apply_update_note_sources
from app.services.html_export import notes_export_chunks
from app.usecases.import_metalist_export import (
    AS_THEY_ARE, HELD_FILE_PATH, KEEP_BOTH, NOTES_AND_TAGS, NOTES_ONLY, NOTES_TAGS_AND_RULES, REPLACE,
    REPLACE_EDITED_TOO, WITH_PREFIX, WITH_SUFFIX,
    CmdImportMetalistExport, ImportChoices, Naming, import_tag, summarize, read_held_export,
)
from tests.unit.test_obsidian_import import TOKEN

WRITTEN = datetime(2026, 9, 1, 8, 0, tzinfo=timezone.utc)
EDITED = datetime(2026, 11, 20, 17, 45, tzinfo=timezone.utc)
IMPORTED_AT = datetime(2026, 12, 7, 15, 0, tzinfo=timezone.utc)
TRIP = "11111111-1111-4111-8111-111111111111"
DAY = "22222222-2222-4222-8222-222222222222"
LEASE_BYTES = b"%PDF-1.4 the lease " * 40
TRIP_TAGS = "travel kyoto:days=3 Travel/Japan/ @red"


@pytest.fixture
def note_store(monkeypatch: pytest.MonkeyPatch) -> Iterator[NoteStore]:
    """A vault in memory holding one note of its own, "mine": every module that holds MetaList's
    note store or search index is given this one, so the export and the import see the same vault."""
    SafeSession.use_memory_db()
    SafeSession.disable_read_guard()
    encryption.set_encryption_required(False)
    file_registry.reset()
    content_cache.clear_cache()
    with begin_file_writer() as connection:
        connection.execute("DELETE FROM files")
    index = SearchIndex()
    vault = NoteStore()
    vault._timing_enabled = False
    shared = {id(note_store_module.store): vault, id(search_index_module.search_index): index}
    for name, module in list(sys.modules.items()):
        if name.startswith("app.") and module is not None:
            for attribute, value in list(vars(module).items()):
                if id(value) in shared:
                    monkeypatch.setattr(module, attribute, shared[id(value)])
    session = SafeSession()
    bootstrap_ontology_rules_store(connection=session.connection())
    insert_note(
        session.connection(), note_id="mine", content="", encryption_nonce=None, encryption_tag=None,
        tags="", tags_encryption_nonce=None, tags_encryption_tag=None, proposed_tags="",
        proposed_tags_encryption_nonce=None, proposed_tags_encryption_tag=None,
        parent_id=None, prev_id=None, next_id=None, is_collapsed=False, created_at=WRITTEN, updated_at=WRITTEN,
    )
    session.commit()
    content_cache.cache_note("mine", "<div>My own note</div>")
    content_cache.cache_note_tags("mine", "")
    content_cache.cache_note_proposed_tags("mine", "")
    content_cache.cache_note_text("mine", "My own note")
    vault.load_from_db(session, prefetched_rows=None)
    yield vault
    session.close()
    file_registry.reset()
    content_cache.clear_cache()


def export_page(*, root_note_id: str, token: str, include_rules: bool) -> str:
    """The note exported as a download with its files and MetaList's data."""
    return b"".join(notes_export_chunks(
        search=None, sort_mode="normal", date_filter=None, file_filter=None, is_untagged_view=False, theme="light",
        stats_style="strip", token=token, root_note_id=root_note_id, purpose="download", title="Kyoto trip",
        include_credentials=True, editing_note_id=None, include_files=True, include_data=True, include_rules=include_rules,
        include_linked_notes=False,
    )).decode("utf-8")


def _tampered(page: str) -> str:
    """The page with one character of its carried file changed, as a hand edit would."""
    lines = page.split("\n")
    start = next(index for index, line in enumerate(lines) if 'data-export-file-data="file-' in line)
    data = lines[start + 1]
    middle = len(data) // 2
    lines[start + 1] = data[:middle] + ("B" if data[middle] != "B" else "C") + data[middle + 1:]
    return "\n".join(lines)


def _seed() -> str:
    """Kyoto trip (folded, red, its lease on a card) with Day one under it: the lease's file id."""
    lease = file_storage.create_file(original_filename="lease.pdf", mime_type="application/pdf",
                                     content_bytes=LEASE_BYTES, token=TOKEN)
    apply_restore_records([
        SimpleNamespace(id=TRIP, parent_id=None, prev_id="mine", next_id=None, is_collapsed=True,
                        content=f"<div>Kyoto trip</div><div>Lease: [[{lease.id}]] and [[search:kyoto -done]]</div>",
                        tags=TRIP_TAGS, proposed_tags="temples", created_at=WRITTEN, updated_at=EDITED),
        SimpleNamespace(id=DAY, parent_id=TRIP, prev_id=None, next_id=None, is_collapsed=False,
                        content=f"<div>Day one, see [[{TRIP}]]</div>", tags="", proposed_tags="",
                        created_at=WRITTEN, updated_at=WRITTEN),
    ], TOKEN)
    return lease.id


def _held(page: str) -> str:
    upload_id, _folder = import_uploads.start_upload()
    with import_uploads.receive_file(upload_id) as incoming:
        incoming.open(str(HELD_FILE_PATH), IMPORTED_AT)
        incoming.write(page.encode("utf-8"))
    return upload_id


def _import(upload_id: str, *, level: str, naming: Naming, again: str) -> dict[str, object]:
    return CmdImportMetalistExport(
        upload_id=upload_id, choices=ImportChoices(level=level, naming=naming, again=again), token=TOKEN,
        imported_at=IMPORTED_AT,
    ).execute()


AS_IS = Naming(kind=AS_THEY_ARE, text="")


def test_exported_deleted_and_imported_every_note_comes_back_as_it_was(note_store: NoteStore) -> None:
    lease_id = _seed()
    page = export_page(root_note_id=TRIP, token=TOKEN, include_rules=False)
    apply_delete_subtree(TRIP)
    upload_id = _held(page)

    assert summarize(read_held_export(upload_id))["noteCount"] == 2
    result = _import(upload_id, level=NOTES_AND_TAGS, naming=AS_IS, again=KEEP_BOTH)

    assert result["importedNotes"] == 2 and result["files"] == 1
    trip = store.get(TRIP)
    stamp = import_tag(imported_at=IMPORTED_AT, title="Kyoto trip")
    assert trip.tags == f"{TRIP_TAGS} {stamp}" and trip.proposed_tags == "temples"
    assert trip.is_collapsed is True and trip.created_at == WRITTEN and trip.updated_at == EDITED
    assert store.children(TRIP) == [DAY] and store.get(DAY).content == f"<div>Day one, see [[{TRIP}]]</div>"
    # The lease came back as a file (the same bytes: stored once, the deleted note's copy kept).
    new_lease = trip.content.split("Lease: [[", 1)[1].split("]]", 1)[0]
    assert file_storage.download_file(new_lease, TOKEN).content_bytes == LEASE_BYTES
    assert trip.content == f"<div>Kyoto trip</div><div>Lease: [[{new_lease}]] and [[search:kyoto -done]]</div>"
    assert new_lease == lease_id, "the same contents is the file already stored"


def test_notes_only_keep_their_at_tags_and_leave_topics(note_store: NoteStore) -> None:
    _seed()
    upload_id = _held(export_page(root_note_id=TRIP, token=TOKEN, include_rules=False))
    apply_delete_subtree(TRIP)
    _import(upload_id, level=NOTES_ONLY, naming=AS_IS, again=KEEP_BOTH)
    trip = store.get(TRIP)
    assert trip.tags == f"@red {import_tag(imported_at=IMPORTED_AT, title='Kyoto trip')}" and trip.proposed_tags == ""


@pytest.mark.parametrize(("naming", "expected_tags", "expected_search"), [
    (Naming(kind=WITH_PREFIX, text="alex."), "alex.travel alex.kyoto:days=3 alex.Travel/Japan/ @red", "alex.kyoto -alex.done"),
    (Naming(kind=WITH_SUFFIX, text=".alex"), "travel.alex kyoto.alex:days=3 Travel/Japan.alex/ @red", "kyoto.alex -done.alex"),
])
def test_a_prefix_or_suffix_names_every_incoming_tag_but_at_tags(
    note_store: NoteStore, naming: Naming, expected_tags: str, expected_search: str,
) -> None:
    _seed()
    upload_id = _held(export_page(root_note_id=TRIP, token=TOKEN, include_rules=False))
    apply_delete_subtree(TRIP)
    _import(upload_id, level=NOTES_AND_TAGS, naming=naming, again=KEEP_BOTH)
    trip = store.get(TRIP)
    assert trip.tags.startswith(expected_tags + " imported:")
    assert trip.proposed_tags == naming.renamed("temples")
    assert f"[[search:{expected_search}]]" in trip.content


def test_keep_both_brings_notes_already_here_in_as_copies(note_store: NoteStore) -> None:
    _seed()
    upload_id = _held(export_page(root_note_id=TRIP, token=TOKEN, include_rules=False))
    summary = summarize(read_held_export(upload_id))
    assert (summary["alreadyHere"], summary["changedHere"]) == (2, 0)
    result = _import(upload_id, level=NOTES_AND_TAGS, naming=AS_IS, again=KEEP_BOTH)
    assert result["importedNotes"] == 2
    copies = [root for root in store.children(None) if root not in ("mine", TRIP)]
    assert len(copies) == 1 and store.get(copies[0]).content.startswith("<div>Kyoto trip</div>")
    copy_day = store.children(copies[0])[0]
    # Its link to the trip goes to the copy of the trip, which came in with it.
    assert store.get(copy_day).content == f"<div>Day one, see [[{copies[0]}]]</div>"


def test_replace_leaves_unchanged_notes_and_takes_changed_ones_in_place(note_store: NoteStore) -> None:
    _seed()
    page = export_page(root_note_id=TRIP, token=TOKEN, include_rules=False)
    upload_id = _held(page)
    result = _import(upload_id, level=NOTES_AND_TAGS, naming=AS_IS, again=REPLACE)
    # Nothing changed since the export: nothing written, nothing copied.
    assert (result["importedNotes"], result["replacedNotes"], result["unchangedNotes"]) == (0, 0, 2)
    assert store.children(None) == ["mine", TRIP]


def test_a_file_that_is_not_an_export_is_refused_plainly() -> None:
    with pytest.raises(InputRejected, match="isn't a MetaList export"):
        read_export(decoded_lines([b"<!DOCTYPE html>\n<html></html>"]))
    with pytest.raises(InputRejected, match="newer MetaList"):
        read_export(decoded_lines([b"<!-- MetaList export, format 99 -->\n"]))


def test_a_changed_file_is_refused_and_nothing_is_kept(note_store: NoteStore) -> None:
    _seed()
    page = export_page(root_note_id=TRIP, token=TOKEN, include_rules=False)
    apply_delete_subtree(TRIP)
    # A byte of the carried lease changed by hand: its checksum no longer holds.
    tampered = _tampered(page)
    assert tampered != page
    with pytest.raises(InputRejected, match="isn't what was exported"):
        _import(_held(tampered), level=NOTES_AND_TAGS, naming=AS_IS, again=KEEP_BOTH)
    assert not store.contains(TRIP)


def test_rules_come_in_named_as_chosen_when_asked_for(note_store: NoteStore) -> None:
    _seed()
    rule_id, rule = create_rule_line(text="kyoto => japan", token=TOKEN)
    page = export_page(root_note_id=TRIP, token=TOKEN, include_rules=True)
    apply_delete_subtree(TRIP)
    delete_rule_line(rule_id=rule_id)
    upload_id = _held(page)
    assert summarize(read_held_export(upload_id))["ruleCount"] == 1

    _import(upload_id, level=NOTES_AND_TAGS, naming=AS_IS, again=KEEP_BOTH)
    assert list_rule_lines() == [], "Notes and tags leave the rules out"
    apply_delete_subtree(TRIP)
    result = _import(_held(page), level=NOTES_TAGS_AND_RULES, naming=Naming(kind=WITH_PREFIX, text="alex."), again=KEEP_BOTH)
    assert result["rules"] == 1
    assert [line for _id, line in list_rule_lines()] == ["alex.kyoto => alex.japan"]
    assert rule == "kyoto => japan"


def test_replace_keeps_a_note_edited_here_unless_asked(note_store: NoteStore) -> None:
    _seed()
    page = export_page(root_note_id=TRIP, token=TOKEN, include_rules=False)
    # Day one edited here after the export.
    apply_update_note_sources(note_id=DAY, content="<div>Day one, rained</div>", tags="", proposed_tags="", token=TOKEN)
    summary = summarize(read_held_export(_held(page)))
    assert (summary["changedHere"], summary["editedHere"]) == (1, 1)

    kept = _import(_held(page), level=NOTES_AND_TAGS, naming=AS_IS, again=REPLACE)
    assert store.get(DAY).content == "<div>Day one, rained</div>"
    assert (kept["importedNotes"], kept["replacedNotes"], kept["unchangedNotes"]) == (1, 0, 1)
    copy = [child for child in store.children(TRIP) if child != DAY]
    assert len(copy) == 1 and store.get(copy[0]).content == f"<div>Day one, see [[{TRIP}]]</div>"

    replaced = _import(_held(page), level=NOTES_AND_TAGS, naming=AS_IS, again=REPLACE_EDITED_TOO)
    assert replaced["replacedNotes"] == 1
    assert store.get(DAY).content == f"<div>Day one, see [[{TRIP}]]</div>"


@pytest.mark.parametrize("naming", [AS_IS, Naming(kind=WITH_PREFIX, text="alex.")])
def test_a_note_imported_again_unchanged_counts_as_unchanged(note_store: NoteStore, naming: Naming) -> None:
    _seed()
    page = export_page(root_note_id=TRIP, token=TOKEN, include_rules=False)
    apply_delete_subtree(TRIP)
    _import(_held(page), level=NOTES_AND_TAGS, naming=naming, again=KEEP_BOTH)
    # The notes now carry the import's tag, and their tags as named then; the same file again
    # changes nothing.
    summary = summarize(read_held_export(_held(page)))
    assert (summary["alreadyHere"], summary["changedHere"]) == (2, 0)
    again = _import(_held(page), level=NOTES_AND_TAGS, naming=naming, again=REPLACE)
    assert (again["importedNotes"], again["replacedNotes"], again["unchangedNotes"]) == (0, 0, 2)


def test_after_an_import_a_change_in_the_file_replaces_and_an_edit_here_stays(note_store: NoteStore) -> None:
    _seed()
    first = export_page(root_note_id=TRIP, token=TOKEN, include_rules=False)
    # The trip changed where it came from, after the first export.
    apply_update_note_sources(note_id=TRIP, content="<div>Kyoto trip, booked</div>", tags=TRIP_TAGS,
                              proposed_tags="temples", token=TOKEN)
    second = export_page(root_note_id=TRIP, token=TOKEN, include_rules=False)
    apply_delete_subtree(TRIP)
    _import(_held(first), level=NOTES_AND_TAGS, naming=AS_IS, again=KEEP_BOTH)
    # Day one edited here since that import; the trip not.
    apply_update_note_sources(note_id=DAY, content="<div>Day one, rained</div>", tags="", proposed_tags="", token=TOKEN)
    summary = summarize(read_held_export(_held(second)))
    # Only the trip is different in the file; Day one's edit here is not a change in the file.
    assert (summary["changedHere"], summary["editedHere"]) == (1, 0)
    result = _import(_held(second), level=NOTES_AND_TAGS, naming=AS_IS, again=REPLACE)
    assert (result["replacedNotes"], result["unchangedNotes"]) == (1, 1)
    assert store.get(TRIP).content == "<div>Kyoto trip, booked</div>"
    assert store.get(DAY).content == "<div>Day one, rained</div>"


def test_a_changed_note_in_the_data_is_refused(note_store: NoteStore) -> None:
    _seed()
    page = export_page(root_note_id=TRIP, token=TOKEN, include_rules=False)
    # The data block comes last in the page: its copy of Day one changed by hand.
    before, after = page.rsplit("Day one, see", 1)
    assert 'id="metalist-data"' in before.rsplit("\n", 1)[-1]
    tampered = f"{before}Day two, see{after}"
    with pytest.raises(InputRejected, match="a note isn't what was exported"):
        read_held_export(_held(tampered))
