"""On the hosted service a vault has a limit of notes and of bytes of files, from its
container's environment (docs/ready-to-build/deployment-profiles.md §4)."""

from http import HTTPStatus
from pathlib import Path
from types import SimpleNamespace

from fastapi import HTTPException
import pytest

from app.api.routes import storage as storage_route

from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME
from app.services import client_state_service, storage_limits
from app.usecases import create_child, create_note, create_sibling, paste_child, paste_sibling, split_note
from app.services.input_errors import InputRejected
from app.services.storage_limits import (
    FILE_BYTES_LIMIT_VARIABLE_NAME,
    NOTE_LIMIT_VARIABLE_NAME,
    StorageLimits,
    StorageUse,
    file_bytes_refusal,
    notes_refusal,
    readable_size,
    resolve_storage_limits,
)
from app.utils.byte_sizes import GIB, MIB

HOSTED = {DEPLOYMENT_VARIABLE_NAME: "hosted", NOTE_LIMIT_VARIABLE_NAME: "50000", FILE_BYTES_LIMIT_VARIABLE_NAME: str(5 * GIB)}
LIMITS = StorageLimits(note_limit=50000, file_bytes_limit=5 * GIB)


@pytest.mark.parametrize("profile", [{}, {DEPLOYMENT_VARIABLE_NAME: "personal"}, {DEPLOYMENT_VARIABLE_NAME: "self-hosted"}])
def test_off_hosted_a_vault_has_no_limits_whatever_the_variables_say(profile: dict[str, str]) -> None:
    assert resolve_storage_limits(environ=profile) is None
    assert resolve_storage_limits(environ={**profile, NOTE_LIMIT_VARIABLE_NAME: "5", FILE_BYTES_LIMIT_VARIABLE_NAME: "x"}) is None


def test_a_hosted_vault_reads_both_limits_from_its_environment() -> None:
    assert resolve_storage_limits(environ=HOSTED) == LIMITS


@pytest.mark.parametrize("name", [NOTE_LIMIT_VARIABLE_NAME, FILE_BYTES_LIMIT_VARIABLE_NAME])
def test_a_hosted_start_without_a_limit_or_with_a_wrong_one_stops(name: str) -> None:
    missing = {key: value for key, value in HOSTED.items() if key != name}
    with pytest.raises(RuntimeError, match=f"hosted needs {name}"):
        resolve_storage_limits(environ=missing)
    for wrong in ("", "0", "-5", "5 GB", "1.5", "unlimited"):
        with pytest.raises(RuntimeError, match=f"{name} must be a whole number"):
            resolve_storage_limits(environ={**HOSTED, name: wrong})


def test_notes_fit_up_to_the_limit_and_not_one_past_it() -> None:
    assert notes_refusal(limits=LIMITS, note_count=49999, new_note_count=1) is None
    assert notes_refusal(limits=LIMITS, note_count=49990, new_note_count=10) is None
    assert notes_refusal(limits=LIMITS, note_count=50000, new_note_count=0) is None
    # A vault already over (its plan was lowered, or an Undo brought notes back) takes none.
    assert notes_refusal(limits=LIMITS, note_count=50100, new_note_count=0) is None


def test_a_refusal_says_how_many_notes_it_needs_and_how_many_are_left() -> None:
    assert notes_refusal(limits=LIMITS, note_count=49998, new_note_count=12) == (
        "This would add 12 notes, and this vault has room for 2 more (its limit is 50,000 notes). "
        "Delete notes you no longer need, or upgrade or add storage, to make room.")
    assert notes_refusal(limits=LIMITS, note_count=50000, new_note_count=1).startswith(
        "This would add 1 note, and this vault has room for 0 more (its limit is 50,000 notes).")
    assert "room for 0 more" in notes_refusal(limits=LIMITS, note_count=50100, new_note_count=1)


def test_files_fit_up_to_the_limit_and_a_refusal_says_the_sizes() -> None:
    assert file_bytes_refusal(limits=LIMITS, file_bytes=5 * GIB - 10, new_file_bytes=10) is None
    assert file_bytes_refusal(limits=LIMITS, file_bytes=5 * GIB - 4 * MIB, new_file_bytes=12 * MIB) == (
        "This would add 12.0 MB of files, and this vault has room for 4.0 MB more (its limit is 5.0 GB of files). "
        "Trim unused files or delete some, or upgrade or add storage, to make room.")
    assert "room for 0 KB more" in file_bytes_refusal(limits=LIMITS, file_bytes=6 * GIB, new_file_bytes=1)


def test_sizes_read_in_the_unit_that_fits() -> None:
    assert [readable_size(size) for size in (0, 2048, 3 * MIB + MIB // 2, 50 * GIB)] == ["0 KB", "2 KB", "3.5 MB", "50.0 GB"]


class _Counted:
    def __init__(self, *, note_count: int, file_bytes: int) -> None:
        self._note_count = note_count
        self._file_bytes = file_bytes

    def note_count(self) -> int:
        return self._note_count

    def total_size_bytes(self) -> int:
        return self._file_bytes


def _vault(monkeypatch: pytest.MonkeyPatch, *, environ: dict[str, str], note_count: int, file_bytes: int) -> None:
    for name in (DEPLOYMENT_VARIABLE_NAME, NOTE_LIMIT_VARIABLE_NAME, FILE_BYTES_LIMIT_VARIABLE_NAME):
        monkeypatch.delenv(name, raising=False)
    for name, value in environ.items():
        monkeypatch.setenv(name, value)
    counted = _Counted(note_count=note_count, file_bytes=file_bytes)
    monkeypatch.setattr(storage_limits, "store", counted)
    monkeypatch.setattr(storage_limits, "file_registry", counted)


def test_a_hosted_vault_refuses_what_would_pass_a_limit_and_takes_what_fits(monkeypatch: pytest.MonkeyPatch) -> None:
    _vault(monkeypatch, environ=HOSTED, note_count=49999, file_bytes=5 * GIB - MIB)
    storage_limits.require_room_for_notes(1)
    storage_limits.require_room_for_file_bytes(MIB)
    with pytest.raises(InputRejected, match="This would add 2 notes, and this vault has room for 1 more"):
        storage_limits.require_room_for_notes(2)
    with pytest.raises(InputRejected, match="room for 1.0 MB more"):
        storage_limits.require_room_for_file_bytes(MIB + 1)
    assert storage_limits.storage_use() == StorageUse(
        note_count=49999, note_limit=50000, file_bytes=5 * GIB - MIB, file_bytes_limit=5 * GIB)


def test_off_hosted_nothing_is_counted_or_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    _vault(monkeypatch, environ={}, note_count=10**9, file_bytes=10**15)
    storage_limits.require_room_for_notes(10**6)
    storage_limits.require_room_for_file_bytes(10**12)
    assert storage_limits.storage_use() is None


# --- Every way of adding notes or files asks first, and is refused whole ---

APP = Path(__file__).resolve().parents[2] / "app"
# Undo and Redo put notes back whatever the limit; create_note.py and delete_subtree.py hold
# the two functions that write notes. Replace Password keeps the old password in one new note,
# and changing a password is never refused (decided 2026-12-02).
NEVER_REFUSED = {
    "services/undo_state.py", "usecases/create_note.py", "usecases/delete_subtree.py", "usecases/password_audit.py",
}
ASKS_FOR_ROOM = ("require_room_for_notes(", "require_room_to_paste_below(", "_require_room_for_import(")


def test_every_file_that_writes_new_notes_asks_for_room_first() -> None:
    """Notes are written by two functions alone. Whatever calls one, other than Undo, asks."""
    writers = []
    for path in sorted(APP.rglob("*.py")):
        source = path.read_text(encoding="utf-8")
        if "apply_insert_note(" in source or "apply_restore_records(" in source:
            writers.append((path.relative_to(APP).as_posix(), source))
    assert {name for name, _source in writers} - NEVER_REFUSED == {
        "usecases/create_child.py", "usecases/create_sibling.py", "usecases/import_bookmarks.py", "usecases/import_metalist_export.py",
        "usecases/import_obsidian_vault.py", "usecases/paste_sibling.py",
        "usecases/split_note.py",
    }
    for name, source in writers:
        if name not in NEVER_REFUSED:
            assert any(ask in source for ask in ASKS_FOR_ROOM), name
    assert "require_room_for_notes(NEW_NOTE)" in (APP / "usecases/create_note.py").read_text(encoding="utf-8")
    assert "require_room_for_notes(len(snapshot))" in (APP / "usecases/paste_child.py").read_text(encoding="utf-8")
    assert "require_room" not in (APP / "usecases/password_audit.py").read_text(encoding="utf-8")
    # The notes table is written in one place, called by those two functions alone.
    inserters = [path.relative_to(APP).as_posix() for path in sorted(APP.rglob("*.py")) if "db_insert_note(" in path.read_text(encoding="utf-8")]
    assert inserters == ["usecases/create_note.py", "usecases/delete_subtree.py"]


def test_every_new_file_is_listed_in_one_place_which_asks_for_room() -> None:
    source = (APP / "services/file_storage.py").read_text(encoding="utf-8")
    assert source.count("insert_file(") == 1 and source.count("_list_new_file(") == len(["its definition", "FileUpload.finish"])
    finish = source[source.index("    def finish("):source.index("@contextmanager\ndef open_file_upload")]
    assert finish.index("require_room_for_file_bytes(self._size_bytes)") < finish.index("self._writer.finish()")


class _Untouched:
    """A store nothing may read or change: a refusal comes before any work."""

    def __getattr__(self, name: str) -> object:
        raise AssertionError(f"the vault was touched ({name}) before the limit was checked")


def _at_the_note_limit(monkeypatch: pytest.MonkeyPatch, *, room: int) -> None:
    _vault(monkeypatch, environ=HOSTED, note_count=LIMITS.note_limit - room, file_bytes=0)


COMMAND_FIELDS = {"token": "token", "client_id": "client", "undo_context": "tab:1|search:|epoch:0", "viewport": {"scrollY": 0, "scrollAnchor": None}}


def test_each_add_command_is_refused_at_the_limit_before_it_touches_the_vault(monkeypatch: pytest.MonkeyPatch) -> None:
    _at_the_note_limit(monkeypatch, room=0)
    for module in (create_note, create_sibling, create_child, split_note):
        monkeypatch.setattr(module, "store", _Untouched())
    commands = [
        create_note.CmdCreateNote(first_visible_note_id=None, search_query=None, content="", tags="", **COMMAND_FIELDS),
        create_sibling.CmdCreateSibling(reference_note_id="note-1", search_query=None, **COMMAND_FIELDS),
        create_child.CmdCreateChild(parent_note_id="note-1", search_query=None, **COMMAND_FIELDS),
        split_note.CmdSplitNote(note_id="note-1", segments=["one", "two", "three"], tags="", **COMMAND_FIELDS),
    ]
    for command in commands[:3]:
        with pytest.raises(InputRejected, match="This would add 1 note, and this vault has room for 0 more"):
            command.execute()
    with pytest.raises(InputRejected, match="This would add 2 notes, and this vault has room for 0 more"):
        commands[3].execute()


def test_a_split_that_fits_is_not_refused_by_the_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    _at_the_note_limit(monkeypatch, room=2)
    monkeypatch.setattr(split_note, "store", _Untouched())
    command = split_note.CmdSplitNote(note_id="note-1", segments=["one", "two", "three"], tags="", **COMMAND_FIELDS)
    # It gets as far as the vault: the limit let it through.
    with pytest.raises(AssertionError, match="the vault was touched"):
        command.execute()


def test_a_paste_is_refused_whole_by_how_many_notes_it_adds(monkeypatch: pytest.MonkeyPatch) -> None:
    _at_the_note_limit(monkeypatch, room=2)
    three_notes = [{"id": "a"}, {"id": "b"}, {"id": "c"}]
    with pytest.raises(InputRejected, match="This would add 3 notes, and this vault has room for 2 more"):
        paste_child.paste_snapshot_as_child(
            snapshot=three_notes, target_note_id="note-1", search_query=None, **COMMAND_FIELDS)
    # Below a note with text, every pasted note is new; into an empty note, the first fills it.
    monkeypatch.setattr(paste_sibling, "store", SimpleNamespace(get=lambda note_id: note_id))
    monkeypatch.setattr(paste_sibling, "_is_empty_target_note", lambda target: target == "empty-note")
    with pytest.raises(InputRejected, match="This would add 3 notes"):
        paste_sibling.require_room_to_paste_below(three_notes, "note-with-text")
    paste_sibling.require_room_to_paste_below(three_notes, "empty-note")


def test_the_storage_route_says_what_a_hosted_vault_holds_and_is_not_found_elsewhere(monkeypatch: pytest.MonkeyPatch) -> None:
    _vault(monkeypatch, environ=HOSTED, note_count=1240, file_bytes=800 * MIB)
    assert storage_route.storage() == {"noteCount": 1240, "noteLimit": 50000, "fileBytes": 800 * MIB, "fileBytesLimit": 5 * GIB}
    _vault(monkeypatch, environ={}, note_count=1240, file_bytes=800 * MIB)
    with pytest.raises(HTTPException) as refused:
        storage_route.storage()
    assert refused.value.status_code == HTTPStatus.NOT_FOUND


def test_the_marks_the_page_remembers_are_ones_the_server_keeps() -> None:
    """Found in a browser, 2026-12-01: the page remembered a mark under a name the server did not
    know, and the save failed. The page's marks and the server's are the same three."""
    page = (APP / "static/js/modules/storage/storage-use.js").read_text(encoding="utf-8")
    assert "const NEARING_MARK = 80;\nconst NEARLY_FULL_MARK = 95;\nexport const STORAGE_MARKS = Object.freeze([NEARING_MARK, NEARLY_FULL_MARK]);" in page
    assert "export const STORAGE_MARKS_PREFERENCE = 'pref.storage.marks_shown';" in page
    for notes in (0, 80, 95):
        for files in (0, 80, 95):
            written = {"pref.storage.marks_shown": f"notes:{notes},files:{files}"}
            assert client_state_service._validate_client_preferences(written) == written
    for wrong in ("notes:50,files:0", "notes:80", "95", ""):
        with pytest.raises(client_state_service.ClientStateValidationError, match="pref.storage.marks_shown"):
            client_state_service._validate_client_preferences({"pref.storage.marks_shown": wrong})
