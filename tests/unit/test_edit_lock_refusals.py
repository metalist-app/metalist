"""A change refused because another view edits the root (multi-view editing step 4) is answered at
once: the request changed nothing, so nothing is reloaded. Found 2026-11-15 (the maintainer's problem
report): a refused collapse took 7.8 s, and both tabs waited behind it, because every failed
request that had opened a writer reloaded the whole vault from disk."""

from __future__ import annotations

import uuid

import pytest

from app.api.transactions import transactional_route
from app.services import applied_changes, request_recovery
from app.db.session import begin_writer
from app.services.input_errors import InputRejected
from app.services.edit_locks import NoteLockedElsewhere, edit_locks
from app.usecases.collapse import apply_set_collapse
from app.usecases.create_note import apply_insert_note
from app.usecases.update_content import apply_update_content
from tests.unit.test_phase_one_integrity import live_database  # noqa: F401  (the fixture)

MAC = "view-mac"
PHONE = "view-phone"


@pytest.fixture
def phone_edits_the_root(live_database):  # noqa: F811  (the fixture above)
    edit_locks.reset()
    apply_insert_note("locked-root", None, None, None, "", content="the root", tags="", proposed_tags="")
    apply_insert_note("other-root", None, "locked-root", None, "", content="another", tags="", proposed_tags="")
    edit_locks.heard_from(view_id=PHONE, token="phone-sign-in", user_agent="iPhone")
    assert edit_locks.sync_editing(view_id=PHONE, note_id="locked-root", tells_taken=True, page_id="") == {}
    yield
    edit_locks.reset()


@pytest.fixture
def reloads(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    seen: list[str] = []
    monkeypatch.setattr(request_recovery, "reload_runtime_from_database", lambda **kwargs: seen.append("reload"))
    return seen


def _as_mac():
    return edit_locks.enter_request(view_id=MAC, token="mac-sign-in", user_agent="Macintosh", page_id="")


def test_a_change_refused_before_any_write_reloads_nothing(phone_edits_the_root, reloads) -> None:
    @transactional_route
    def collapse_the_locked_root():
        apply_set_collapse("locked-root", True)

    entered = _as_mac()
    try:
        with pytest.raises(NoteLockedElsewhere):
            collapse_the_locked_root()
    finally:
        edit_locks.leave_request(entered)

    assert reloads == []


def test_a_change_refused_after_another_write_still_reloads(phone_edits_the_root, reloads) -> None:
    @transactional_route
    def change_another_then_the_locked_root():
        apply_update_content("other-root", "changed", "", "")
        apply_set_collapse("locked-root", True)

    entered = _as_mac()
    try:
        with pytest.raises(NoteLockedElsewhere):
            change_another_then_the_locked_root()
    finally:
        edit_locks.leave_request(entered)

    assert reloads == ["reload"]


def test_input_refused_before_any_write_reloads_nothing_with_a_change_id(live_database, reloads) -> None:  # noqa: F811
    # 2026-12-05 (the maintainer): a paste refused under a search took 7.3 s. Every change the
    # browser sends carries a change ID, and looking it up opened a writer, so the refusal
    # reloaded all 110,131 notes from disk.
    @transactional_route
    def refuse_the_input():
        raise InputRejected("the note matches -\"abc\", which this search leaves out.")

    entered = applied_changes.enter_request(str(uuid.uuid4()))
    try:
        with pytest.raises(InputRejected):
            refuse_the_input()
    finally:
        applied_changes.leave_request(entered)

    assert reloads == []


def test_any_input_refused_before_a_change_reloads_nothing(live_database, reloads) -> None:  # noqa: F811
    # The maintainer, 2026-12-05: a refusal must never reload the vault. A change that opened the
    # database to write, then refused the input before changing a row, changed nothing.
    @transactional_route
    def open_a_writer_then_refuse():
        with begin_writer():
            pass
        raise InputRejected("that input is refused before anything changes.")

    with pytest.raises(InputRejected):
        open_a_writer_then_refuse()

    assert reloads == []


def test_input_refused_after_a_change_still_reloads(live_database, reloads) -> None:  # noqa: F811
    # What changed must be undone: the reload stays for a change refused after it wrote.
    @transactional_route
    def change_then_refuse():
        apply_insert_note("written", None, None, None, "", content="written", tags="", proposed_tags="")
        raise InputRejected("that input is refused after a change.")

    with pytest.raises(InputRejected):
        change_then_refuse()

    assert reloads == ["reload"]
