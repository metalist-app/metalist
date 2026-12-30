"""Uploads, notes, undo, cleanup, backups and stops in random order, on a real vault on disk
(models/FileCleanup.tla is the same rules as a design). Two views attach files, save, delete, undo
and paste; files no note uses are trimmed; notes are deleted in bulk with their files; backups and
the hosted service's snapshots are taken while all that goes on; requests fail and the server stops
and starts. After every step:

1. every file a saved note, undo, a copied note or a page's unsaved text names is there, whole;
2. a backup or an owner's copy has every file its own notes name, and is never short of one;
3. a finished snapshot's files stay until the uploader has taken them;
4. a trim leaves nothing that nobody needs, and a start leaves no bytes the catalog does not name.

The unit run plays the same orderings every time. To play more, different each time:

    FILE_CLEANUP_SIMULATION_EXAMPLES=1000 .venv/bin/python -m pytest tests/unit/test_file_cleanup_simulation.py

A failing ordering is printed shrunk to the shortest one that fails; keep it below as an ordinary
test before fixing it."""

from __future__ import annotations

from contextlib import closing
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import shutil
import sqlite3
import tarfile
import tempfile
from typing import Callable, Dict, List

from hypothesis import HealthCheck, settings
from hypothesis import strategies as st
from hypothesis.stateful import RuleBasedStateMachine, initialize, invariant, precondition, rule, run_state_machine_as_test
import pytest

import app.api.routes.files as files_route
from app.db.blob_store import blob_store_for_database
from app.db.file_session import begin_file_writer, connect_file_reader
from app.db.files_sql import fetch_all_blob_ids, fetch_blob_ids_of_files
from app.db.session import begin_request_transaction
from app.db.snapshot_area import SNAPSHOT_DIRECTORY_VARIABLE_NAME, stored_file_names_listed
from app.db.vault_claim import CLAIM_FILE_NAME, CLAIM_GENERATION_VARIABLE_NAME
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required
from app.services import auth_service, backup_service, file_storage, hosted_snapshot, sync, undo_state
from app.services import waiting_uploads as waiting_uploads_module
from app.services.content_cache import clear_cache, populate_cache_from_db
from app.services.edit_locks import edit_locks
from app.services.file_registry import file_registry
from app.services.input_errors import InputRejected
from app.services.link_titles import link_title_store
from app.services.note_store import store
from app.services.ontology_rules_store import bootstrap_ontology_rules_store
from app.services.request_recovery import register_runtime_recovery
from app.services.snapshot import ResolvedViewScope
from app.services.tab_state import tab_state_store
from app.services.storage_limits import FILE_BYTES_LIMIT_VARIABLE_NAME, NOTE_LIMIT_VARIABLE_NAME
from app.services.waiting_uploads import waiting_uploads
from app.usecases.copy_note import CmdCopyNote
from app.usecases.create_note import CmdCreateNote
from app.usecases.delete_notes_in_view import CmdDeleteNotesInView
from app.usecases.delete_subtree import CmdDeleteSubtree
from app.usecases.paste_sibling import CmdPasteSibling
from app.usecases.redo import CmdRedo
from app.usecases.undo import CmdUndo

VIEWS = ("mac", "phone")
# As when the disk is full or a rule refuses it: everything the request did is undone.
REFUSED_AT_ITS_END = "The last step of the request failed."
UNDO_CONTEXT = "tab:0|search:|epoch:0"
VIEWPORT = {"scrollY": 0, "scrollAnchor": None}
TOKEN = "token"
# Few contents, so the same file arrives twice.
CONTENTS = (b"a photo", b"a longer scan")
GENERATION = 7
EXAMPLES_IN_THE_UNIT_RUN = 200
STEPS_IN_THE_UNIT_RUN = 25
LONG_RUN_EXAMPLES_VARIABLE = "FILE_CLEANUP_SIMULATION_EXAMPLES"


class FileCleanupSimulation(RuleBasedStateMachine):
    def __init__(self) -> None:
        super().__init__()
        self.folder = Path(tempfile.mkdtemp(prefix="metalist-file-cleanup-"))
        self.database_path = self.folder / "vault" / "vault.metalist.db"
        self.database_path.parent.mkdir()
        self.area = self.folder / "snapshots"
        self.area.mkdir()
        (self.database_path.parent / CLAIM_FILE_NAME).write_text(f"{GENERATION}\n", encoding="ascii")
        # The fixture puts the environment back.
        os.environ[SNAPSHOT_DIRECTORY_VARIABLE_NAME] = str(self.area)
        SafeSession._db_path = self.database_path
        self.blobs = blob_store_for_database(self.database_path)
        self.given_out: set[str] = set()
        # View -> the file its unsaved text names.
        self.drafts: Dict[str, str] = {}
        # Owner's copies being downloaded: their files are pinned until they are sent.
        self.downloads: List[tuple[Path, backup_service.VaultCopiedForArchive]] = []
        self._forget_everything_in_memory()
        self.session = SafeSession()
        auth_service.AuthService(self.session).initialize_settings()
        bootstrap_ontology_rules_store(connection=self.session.connection())
        store.load_from_db(self.session, prefetched_rows=None)

    @staticmethod
    def _forget_everything_in_memory() -> None:
        store.reset()
        clear_cache()
        file_registry.reset()
        undo_state.reset_all_undo_state()
        sync.reset_state()
        waiting_uploads.forget_all()

    # --- Requests -----------------------------------------------------------------------------

    @staticmethod
    def _run(change: Callable[[], object], fails: bool) -> object:
        with begin_request_transaction():
            register_runtime_recovery()
            answer = change()
            if fails:
                raise InputRejected(REFUSED_AT_ITS_END)
            return answer

    def _request(self, view: str, change: Callable[[], object], *, fails: bool) -> object:
        """One change as a route runs it. One that fails is undone, and the notes are read again."""
        entered = edit_locks.enter_request(view_id=view, token=TOKEN, user_agent="", page_id="")
        answer = None
        refusals: List[InputRejected] = []
        # Boundary (declared in .shockharness.toml): the one request.
        try:
            answer = self._run(change, fails)
        except InputRejected as refusal:
            refusals.append(refusal)
        finally:
            edit_locks.leave_request(entered)
        assert len(refusals) == int(fails), f"only a request made to fail does: {refusals}"
        return answer

    def _views_with_unsaved_text(self) -> List[str]:
        return sorted(self.drafts)

    def _views_done_editing(self) -> List[str]:
        """A page saves its text, or throws it away, before any other command."""
        return [view for view in VIEWS if view not in self.drafts]

    def _note(self, index: int) -> str:
        # By place, not by id: ids are random, and an ordering must play the same again.
        notes = store.get_children(None)
        return notes[index % len(notes)]

    def _has_notes(self) -> bool:
        return store.note_count() > 0

    # --- Files and notes ----------------------------------------------------------------------

    @rule(view=st.sampled_from(VIEWS), content=st.sampled_from(CONTENTS))
    def attach_a_file(self, view: str, content: bytes) -> None:
        """The upload's answer: the page puts the file in its text, not saved yet."""
        def upload_it() -> str:
            with file_storage.open_file_upload(token=TOKEN) as upload:
                upload.write(content)
                return upload.finish_for_a_page(original_filename="file.bin", mime_type="application/octet-stream").id

        given_id = self._request(view, upload_it, fails=False)
        self.given_out.add(given_id)
        self.drafts[view] = given_id

    @initialize(views=st.lists(st.sampled_from(VIEWS), max_size=2))
    def start_with_notes_that_have_files(self, views: List[str]) -> None:
        for content, view in zip(CONTENTS, views):
            self.attach_a_file(view, content)
            self._save(view, fails=False)

    @precondition(lambda self: self.drafts)
    @rule(data=st.data(), fails=st.booleans())
    def save(self, data: st.DataObject, fails: bool) -> None:
        self._save(data.draw(st.sampled_from(self._views_with_unsaved_text())), fails=fails)

    def _save(self, view: str, *, fails: bool) -> None:
        self._request(view, lambda: CmdCreateNote(
            first_visible_note_id=None, search_query=None, content=f"![[{self.drafts[view]}]]", tags="",
            token=TOKEN, client_id=view, undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
        ).execute(), fails=fails)
        if not fails:
            del self.drafts[view]

    @precondition(lambda self: self._views_done_editing())
    @rule(data=st.data(), content=st.sampled_from(CONTENTS))
    def add_a_note_with_a_file(self, data: st.DataObject, content: bytes) -> None:
        view = data.draw(st.sampled_from(self._views_done_editing()))
        self.attach_a_file(view, content)
        self._save(view, fails=False)

    @precondition(lambda self: self.drafts)
    @rule(data=st.data())
    def throw_the_text_away(self, data: st.DataObject) -> None:
        del self.drafts[data.draw(st.sampled_from(self._views_with_unsaved_text()))]

    @precondition(lambda self: self._has_notes() and self._views_done_editing())
    @rule(data=st.data(), index=st.integers(0, 5), fails=st.booleans())
    def delete_a_note(self, data: st.DataObject, index: int, fails: bool) -> None:
        view = data.draw(st.sampled_from(self._views_done_editing()))
        self._request(view, lambda: CmdDeleteSubtree(
            note_id=self._note(index), client_id=view, undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
        ).execute(), fails=fails)

    @precondition(lambda self: self._views_done_editing())
    @rule(data=st.data(), command=st.sampled_from((CmdUndo, CmdRedo)))
    def undo_or_redo(self, data: st.DataObject, command: Callable[..., CmdUndo]) -> None:
        view = data.draw(st.sampled_from(self._views_done_editing()))
        self._request(view, lambda: command(client_id=view, token=TOKEN, undo_context=UNDO_CONTEXT).execute(), fails=False)

    @precondition(lambda self: self._has_notes() and self._views_done_editing())
    @rule(data=st.data(), index=st.integers(0, 5))
    def copy_a_note(self, data: st.DataObject, index: int) -> None:
        view = data.draw(st.sampled_from(self._views_done_editing()))
        self._request(view, lambda: CmdCopyNote(note_id=self._note(index), client_id=view).execute(), fails=False)

    @precondition(lambda self: self._has_notes() and self._views_done_editing() and sync.all_clipboards())
    @rule(data=st.data(), index=st.integers(0, 5))
    def paste_a_note(self, data: st.DataObject, index: int) -> None:
        view = data.draw(st.sampled_from(self._views_done_editing()))
        if sync.get_clipboard(view):
            self._request(view, lambda: CmdPasteSibling(
                target_note_id=self._note(index), search_query="", token=TOKEN, client_id=view,
                undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
            ).execute(), fails=False)

    @rule(view=st.sampled_from(VIEWS))
    def close_a_view(self, view: str) -> None:
        undo_state.reset_undo_stack(view, UNDO_CONTEXT)
        sync._clipboards.pop(view, None)
        self.drafts.pop(view, None)

    # --- Cleanup ------------------------------------------------------------------------------

    @rule()
    def trim(self) -> None:
        self._request(VIEWS[0], files_route.trim_unused_and_unrestorable_files, fails=False)
        assert files_route.unused_files().count == 0, "a trim leaves nothing that nobody needs"

    @precondition(lambda self: self._has_notes() and self._views_done_editing())
    @rule(data=st.data(), index=st.integers(0, 5), fails=st.booleans())
    def delete_notes_with_their_files(self, data: st.DataObject, index: int, fails: bool) -> None:
        self._delete_in_bulk(data.draw(st.sampled_from(self._views_done_editing())), self._note(index), fails=fails)

    def _delete_in_bulk(self, view: str, note_id: str, *, fails: bool) -> None:
        found = frozenset({note_id})
        scope = ResolvedViewScope(
            filter_active=True, allowed_note_ids=found, matched_note_ids=found, ordered_root_ids=(), total_root_count=0,
        )
        self._request(view, lambda: CmdDeleteNotesInView(
            scope=scope, expected_note_count=1, client_id=view, undo_context=UNDO_CONTEXT,
        ).execute(), fails=fails)

    # --- Copies -------------------------------------------------------------------------------

    @staticmethod
    def _files_named_by_notes(notes_copy: Path) -> set[str]:
        with closing(sqlite3.connect(notes_copy)) as connection:
            texts = [str(row[0]) for row in connection.execute("SELECT content FROM notes")]
        return {file_id for text in texts for file_id in re.findall(r"!\[\[([0-9a-f-]+)\]\]", text)}

    @staticmethod
    def _files_listed(catalog_copy: Path) -> Dict[str, str]:
        with closing(sqlite3.connect(catalog_copy)) as connection:
            return {str(file_id): str(blob_id) for file_id, blob_id in connection.execute("SELECT id, blob_id FROM files")}

    def _check_copy(self, folder: Path, names: set[str]) -> None:
        listed = self._files_listed(next(folder.rglob("catalog.db")))
        needed = self._files_named_by_notes(next(folder.rglob("*.metalist.db")))
        assert needed <= set(listed), "a copy's notes name a file its catalog does not"
        for file_id in listed:
            assert any(listed[file_id] in name for name in names), f"the copy is without the file {file_id}"

    # One step for all of them, or they would crowd out the changes they must survive.
    @rule(data=st.data())
    def take_or_finish_a_copy(self, data: st.DataObject) -> None:
        steps = [self.back_up, self.start_downloading_a_copy, self.take_a_snapshot, self.the_uploader_takes_the_snapshots]
        if self.downloads:
            steps.append(self.finish_downloading_a_copy)
        data.draw(st.sampled_from(steps))()

    def back_up(self) -> None:
        backups = self.folder / "backups"
        for earlier in backups.glob("*"):
            earlier.unlink()
        archive = backups / backup_service.create_timestamped_backup_for_paths(self.database_path, backups).filename
        unpacked = self.folder / "unpacked"
        with tarfile.open(archive, "r:gz") as handle:
            names = set(handle.getnames())
            handle.extractall(unpacked, filter="data")
        self._check_copy(unpacked, names)
        shutil.rmtree(unpacked)

    def start_downloading_a_copy(self) -> None:
        directory = Path(tempfile.mkdtemp(dir=self.folder))
        self.downloads.append((directory, backup_service.copy_vault_for_archive(
            database_path=self.database_path, directory=directory,
        )))

    def finish_downloading_a_copy(self) -> None:
        directory, copied = self.downloads.pop(0)
        assert copied.missing_files == (), "a copy is short of a file"
        for _role, name, path in copied.entries:
            assert path.exists(), f"{name} went before it was sent"
        folder = next(path for _role, name, path in copied.entries if name.endswith(".metalist.db")).parent
        catalog = next(path for role, _name, path in copied.entries if role == "catalog")
        needed = self._files_named_by_notes(next(folder.glob("*.metalist.db")))
        assert needed <= set(self._files_listed(catalog)), "a copy's notes name a file its catalog does not"
        backup_service.unpin_vault_copied_for_archive(database_path=self.database_path, copied=copied)
        shutil.rmtree(directory)

    def take_a_snapshot(self) -> None:
        hosted_snapshot.take_snapshot(
            database_path=self.database_path, directory=self.area, reason=hosted_snapshot.HOURLY, request_id=None,
            now=datetime.now(timezone.utc), is_serving=False, once_copied=lambda: None,
        )

    def the_uploader_takes_the_snapshots(self) -> None:
        self._check_snapshots()
        for folder in self.area.iterdir():
            shutil.rmtree(folder)

    def _check_snapshots(self) -> None:
        for folder in self.area.iterdir():
            manifest = json.loads((folder / "manifest.json").read_text())
            assert manifest["missing"] == [], "a snapshot was taken without a file"
            for named in manifest["stored_files"]:
                assert (self.database_path.parent / named).exists(), "a snapshot's file went before it was taken"

    # --- Stops --------------------------------------------------------------------------------

    @rule()
    def stop_and_start(self) -> None:
        """Memory goes. A page keeps its text, and saves it later."""
        for directory, copied in self.downloads:
            backup_service.unpin_vault_copied_for_archive(database_path=self.database_path, copied=copied)
            shutil.rmtree(directory)
        self.downloads.clear()
        self._forget_everything_in_memory()
        file_storage.bootstrap_file_registry()
        store.load_from_db(None, prefetched_rows=populate_cache_from_db(self.session, saved_searches=tab_state_store))
        file_storage.sweep_blob_leftovers()
        file_storage.wait_for_uploads_from_before_the_start()
        with connect_file_reader() as connection:
            named = set(fetch_all_blob_ids(connection))
        named |= {Path(name).stem for name in stored_file_names_listed(self.area)}
        assert {path.stem for path in self.blobs.directory.rglob("*.mlb")} <= named, "a start left bytes nothing names"

    # --- The rules ----------------------------------------------------------------------------

    @invariant()
    def every_file_needed_is_there(self) -> None:
        kept_for_later = json.dumps([undo_state.undo_history_operations(), sync.all_clipboards()], default=repr)
        needed = {
            "a note": store.referenced_target_ids() & self.given_out,
            "undo or a paste": {file_id for file_id in self.given_out if file_id in kept_for_later},
            "unsaved text": set(self.drafts.values()),
        }
        with connect_file_reader() as connection:
            for who, file_ids in needed.items():
                for file_id in file_ids:
                    assert file_registry.has_file(file_id), f"{who} names the file {file_id}, which was deleted"
                    [blob_id] = fetch_blob_ids_of_files(connection, [file_id])
                    assert self.blobs.contains(blob_id), f"{who} names a file whose contents are gone"

    @invariant()
    def snapshots_keep_their_files(self) -> None:
        self._check_snapshots()

    def teardown(self) -> None:
        for _directory, copied in self.downloads:
            backup_service.unpin_vault_copied_for_archive(database_path=self.database_path, copied=copied)
        self.session.close()
        self._forget_everything_in_memory()
        shutil.rmtree(self.folder)


@pytest.fixture
def played(hosted_vault: None):
    """The simulation, for an ordering played by hand."""
    simulation = FileCleanupSimulation()
    yield simulation
    simulation.every_file_needed_is_there()
    simulation.snapshots_keep_their_files()
    simulation.teardown()


@pytest.fixture
def hosted_vault(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(SafeSession, "_db_path", SafeSession._db_path)
    monkeypatch.setattr(SafeSession, "_use_memory", False)
    # What a stop left is swept at once, not after its grace period.
    monkeypatch.setattr(file_storage, "_CRASH_LEFTOVER_GRACE_SECONDS", 0)
    # The hosted service's vault: the one kind that also has snapshots.
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT)
    monkeypatch.setenv(CLAIM_GENERATION_VARIABLE_NAME, str(GENERATION))
    monkeypatch.setenv(SNAPSHOT_DIRECTORY_VARIABLE_NAME, "")
    for limit in (NOTE_LIMIT_VARIABLE_NAME, FILE_BYTES_LIMIT_VARIABLE_NAME):
        monkeypatch.setenv(limit, "1000000")
    clear_encryption_key()
    set_encryption_required(False)
    yield
    link_title_store.reset()


def test_no_order_of_uploads_and_cleanups_loses_a_file(hosted_vault: None) -> None:
    is_long_run = LONG_RUN_EXAMPLES_VARIABLE in os.environ
    examples = EXAMPLES_IN_THE_UNIT_RUN
    if is_long_run:
        examples = int(os.environ[LONG_RUN_EXAMPLES_VARIABLE])
    run_state_machine_as_test(FileCleanupSimulation, settings=settings(
        max_examples=examples, stateful_step_count=STEPS_IN_THE_UNIT_RUN, deadline=None, derandomize=not is_long_run,
        database=None, suppress_health_check=list(HealthCheck),
    ))


# --- Orderings that lost a file, or would without one of the rules -----------------------------

MAC, PHONE = VIEWS
PHOTO = CONTENTS[0]


def test_a_trim_leaves_an_upload_whose_text_is_not_saved_yet(played: FileCleanupSimulation) -> None:
    played.attach_a_file(MAC, PHOTO)
    played.trim()
    assert played.drafts[MAC] in file_registry.list_ids()


def test_a_bulk_deletion_that_fails_keeps_the_files(played: FileCleanupSimulation) -> None:
    """The disk is full, or the computer stops, after the files went and before the notes did."""
    played.attach_a_file(MAC, PHOTO)
    played._save(MAC, fails=False)
    played._delete_in_bulk(MAC, played._note(0), fails=True)
    assert store.referenced_target_ids() <= file_registry.list_ids()


def test_a_stored_file_given_out_again_outlives_the_note_that_had_it(played: FileCleanupSimulation) -> None:
    played.attach_a_file(MAC, PHOTO)
    played._save(MAC, fails=False)
    # The same photo again, in text the phone has not saved.
    played.attach_a_file(PHONE, PHOTO)
    played._delete_in_bulk(MAC, played._note(0), fails=False)
    assert played.drafts[PHONE] in file_registry.list_ids()


def test_one_view_saving_the_file_does_not_end_the_wait_of_another(played: FileCleanupSimulation) -> None:
    played.attach_a_file(MAC, PHOTO)
    played.attach_a_file(PHONE, PHOTO)
    played._save(MAC, fails=False)
    played._delete_in_bulk(MAC, played._note(0), fails=False)
    assert played.drafts[PHONE] in file_registry.list_ids()


def test_a_save_that_fails_leaves_the_file_waiting(played: FileCleanupSimulation) -> None:
    played.attach_a_file(MAC, PHOTO)
    played._save(MAC, fails=True)
    played.trim()
    assert played.drafts[MAC] in file_registry.list_ids()


def test_a_bulk_deletion_takes_a_file_uploaded_and_saved_just_before(played: FileCleanupSimulation) -> None:
    played.attach_a_file(MAC, PHOTO)
    played._save(MAC, fails=False)
    played._delete_in_bulk(MAC, played._note(0), fails=False)
    assert file_registry.list_ids() == set()


def test_an_upload_survives_a_restart_before_its_text_is_saved(played: FileCleanupSimulation) -> None:
    # 2026-12-27: what waits was in memory only, so a trim after a restart took the file.
    played.attach_a_file(MAC, PHOTO)
    played.stop_and_start()
    played.trim()
    assert played.drafts[MAC] in file_registry.list_ids()


def test_an_old_file_given_out_again_survives_a_restart_too(played: FileCleanupSimulation) -> None:
    played.attach_a_file(MAC, PHOTO)
    played._save(MAC, fails=False)
    with begin_file_writer() as connection:
        connection.execute("UPDATE files SET updated_at = '2020-01-01T00:00:00+00:00'")
    played.attach_a_file(PHONE, PHOTO)
    played.stop_and_start()
    played._delete_in_bulk(MAC, played._note(0), fails=False)
    assert played.drafts[PHONE] in file_registry.list_ids()


def test_after_a_restart_an_upload_nobody_saved_is_unused_a_day_after_it_came(played: FileCleanupSimulation) -> None:
    played.attach_a_file(MAC, PHOTO)
    with begin_file_writer() as connection:
        connection.execute("UPDATE files SET updated_at = ?", ((datetime.now(timezone.utc) - timedelta(days=1)).isoformat(),))
    played.drafts.clear()
    played.stop_and_start()
    assert files_route.unused_files().count == 1


def test_an_upload_nobody_saved_is_unused_after_a_day(played: FileCleanupSimulation, monkeypatch: pytest.MonkeyPatch) -> None:
    played.attach_a_file(MAC, PHOTO)
    played.drafts.clear()
    assert files_route.unused_files().count == 0
    a_day_later = waiting_uploads_module.monotonic() + waiting_uploads_module.WAIT_SECONDS
    monkeypatch.setattr(waiting_uploads_module, "monotonic", lambda: a_day_later)
    assert files_route.unused_files().count == 1
