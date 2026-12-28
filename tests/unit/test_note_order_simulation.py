"""Moves, new notes, deletions, pastes, undo and redo in random order, on a real vault
(models/NoteOrder.tla is the same rules as a design). Two views each work from the list as they
last saw it, which may be old; requests fail; the server stops and starts. The list is kept a
second time as plain nested lists, and after every step:

1. the vault holds exactly those notes, in exactly that order, each once and under a root;
2. every note's links to its neighbors agree with each other, in memory and in the database;
3. a request made from an old list lands where it says, or is refused in plain words and changes
   nothing. It never stops on an internal error;
4. undo and redo put back the whole list as it was.

The unit run plays the same orderings every time. To play more, different each time:

    NOTE_ORDER_SIMULATION_EXAMPLES=2000 .venv/bin/python -m pytest tests/unit/test_note_order_simulation.py

A failing ordering is printed shrunk to the shortest one that fails; keep it below as an ordinary
test before fixing it."""

from __future__ import annotations

from contextlib import closing
from copy import deepcopy
import os
from pathlib import Path
import shutil
import sqlite3
import tempfile
from typing import Callable, Dict, List, Optional

from hypothesis import HealthCheck, settings
from hypothesis import strategies as st
from hypothesis.stateful import RuleBasedStateMachine, invariant, precondition, rule, run_state_machine_as_test
import pytest

from app.db.session import begin_request_transaction
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required
from app.services import auth_service, sync, undo_state
from app.services.content_cache import clear_cache, populate_cache_from_db
from app.services.input_errors import InputRejected
from app.services.link_titles import link_title_store
from app.services.note_store import store
from app.services.ontology_rules_store import bootstrap_ontology_rules_store
from app.services.request_recovery import register_runtime_recovery
from app.services.snapshot import ResolvedViewScope
from app.services.tab_state import tab_state_store
from app.usecases.copy_note import CmdCopyNote
from app.usecases.create_child import CmdCreateChild
from app.usecases.create_note import CmdCreateNote
from app.usecases.create_sibling import CmdCreateSibling
from app.usecases.delete_notes_in_view import CmdDeleteNotesInView
from app.usecases.delete_subtree import CmdDeleteSubtree
from app.usecases.indent import CmdIndent
from app.usecases.move import CmdMove
from app.usecases.move_to_top import CmdMoveToBottom, CmdMoveToTop
from app.usecases.outdent import CmdOutdent
from app.usecases.paste_child import CmdPasteChild
from app.usecases.paste_sibling import CmdPasteSibling
from app.usecases.redo import CmdRedo
from app.usecases.undo import CmdUndo

VIEWS = ("mac", "phone")
# As when the disk is full or a rule refuses it: everything the request did is undone.
REFUSED_AT_ITS_END = "The last step of the request failed."
UNDO_CONTEXT = "tab:0|search:|epoch:0"
VIEWPORT = {"scrollY": 0, "scrollAnchor": None}
TOKEN = "token"
MOST_NOTES = 14
EXAMPLES_IN_THE_UNIT_RUN = 200
STEPS_IN_THE_UNIT_RUN = 30
LONG_RUN_EXAMPLES_VARIABLE = "NOTE_ORDER_SIMULATION_EXAMPLES"

# The list: each note's children in order, the root notes under None.
Outline = Dict[Optional[str], List[str]]


def _parent_in(outline: Outline, note_id: str) -> Optional[str]:
    [parent_id] = [parent for parent, children in outline.items() if note_id in children]
    return parent_id


def _subtree_in(outline: Outline, note_id: str) -> List[str]:
    return [note_id, *(below for child in outline[note_id] for below in _subtree_in(outline, child))]


def _moved(outline: Outline, note_id: str, parent_id: Optional[str], *, after: Optional[str]) -> Outline:
    """The list with the note right after another one there, or first."""
    changed = deepcopy(outline)
    changed[_parent_in(outline, note_id)].remove(note_id)
    place = 0
    if after is not None:
        place = changed[parent_id].index(after) + 1
    changed[parent_id].insert(place, note_id)
    return changed


def _without(outline: Outline, note_id: str) -> Outline:
    gone = _subtree_in(outline, note_id)
    return {parent: [child for child in children if child != note_id] for parent, children in outline.items() if parent not in gone}


def _outline_of_the_vault() -> Outline:
    outline: Outline = {None: list(store.get_children(None))}
    for note_id in store.snapshot():
        outline[note_id] = list(store.get_children(note_id))
    return outline


class NoteOrderSimulation(RuleBasedStateMachine):
    def __init__(self) -> None:
        super().__init__()
        self.refusals: List[str] = []
        self.folder = Path(tempfile.mkdtemp(prefix="metalist-note-order-"))
        self.database_path = self.folder / "vault.metalist.db"
        SafeSession._db_path = self.database_path
        self._forget_everything_in_memory()
        self.session = SafeSession()
        auth_service.AuthService(self.session).initialize_settings()
        bootstrap_ontology_rules_store(connection=self.session.connection())
        store.load_from_db(self.session, prefetched_rows=None)
        self.outline: Outline = {None: []}
        # Whole lists to go back and forward to. Another view's change empties a view's undo.
        self.undo: Dict[str, List[Outline]] = {view: [] for view in VIEWS}
        self.redo: Dict[str, List[Outline]] = {view: [] for view in VIEWS}
        for _ in range(3):
            self._create(VIEWS[0], lambda view: CmdCreateNote(
                first_visible_note_id=None, search_query=None, content="Note", tags="", token=TOKEN, client_id=view,
                undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
            ), parent_id=None, after=None)
        for _ in range(2):
            top = self.outline[None][0]
            self._create(VIEWS[0], lambda view: CmdCreateChild(
                parent_note_id=top, search_query=None, token=TOKEN, client_id=view, undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
            ), parent_id=top, after=None)
        # The list each view shows.
        self.seen: Dict[str, Outline] = {view: deepcopy(self.outline) for view in VIEWS}

    @staticmethod
    def _forget_everything_in_memory() -> None:
        store.reset()
        clear_cache()
        undo_state.reset_all_undo_state()
        sync.reset_state()

    # --- Requests -----------------------------------------------------------------------------

    @staticmethod
    def _run(change: Callable[[], Dict[str, object]], fails: bool) -> Dict[str, object]:
        with begin_request_transaction():
            register_runtime_recovery()
            answer = change()
            if fails:
                raise InputRejected(REFUSED_AT_ITS_END)
            return answer

    def _request(self, change: Callable[[], Dict[str, object]], *, fails: bool) -> Optional[Dict[str, object]]:
        """A change as a route runs it; None when it failed or was refused in plain words."""
        answer = None
        # Boundary (declared in .shockharness.toml): the one request.
        try:
            answer = self._run(change, fails)
        except InputRejected as refusal:
            self.refusals.append(str(refusal))
        return answer

    def _changed(self, view: str, outline: Outline) -> None:
        self.undo[view].append(self.outline)
        self.redo[view].clear()
        for other in VIEWS:
            if other != view:
                self.undo[other].clear()
                self.redo[other].clear()
        self.outline = outline

    def _create(self, view: str, command: Callable[[str], object], *, parent_id: Optional[str], after: Optional[str]) -> None:
        answer = self._request(lambda: command(view).execute(), fails=False)
        assert answer is not None
        outline = deepcopy(self.outline)
        place = 0
        if after is not None:
            place = outline[parent_id].index(after) + 1
        outline[parent_id].insert(place, answer["id"])
        outline[answer["id"]] = []
        self._changed(view, outline)

    def _named(self, data: st.DataObject, view: str) -> Optional[str]:
        """A note the view shows; None when it is gone since (the routes answer that it is)."""
        # By place, not by id: ids are random, and an ordering must play the same again.
        shown = [note_id for root_id in self.seen[view][None] for note_id in _subtree_in(self.seen[view], root_id)]
        if not shown:
            return None
        note_id = data.draw(st.sampled_from(shown))
        if note_id not in self.outline:
            return None
        return note_id

    # --- What the views do --------------------------------------------------------------------

    @rule(view=st.sampled_from(VIEWS))
    def the_list_is_read_again(self, view: str) -> None:
        self.seen[view] = deepcopy(self.outline)

    @rule(data=st.data(), view=st.sampled_from(VIEWS), position=st.sampled_from(("BEFORE", "AFTER")), fails=st.booleans())
    def drag(self, data: st.DataObject, view: str, position: str, fails: bool) -> None:
        note_id, sibling_id = self._named(data, view), self._named(data, view)
        if note_id is None or sibling_id is None or sibling_id in _subtree_in(self.seen[view], note_id):
            return
        shown_parent = _parent_in(self.seen[view], sibling_id)
        if shown_parent is not None and shown_parent not in self.outline:
            return
        answer = self._request(lambda: CmdMove(
            note_id=note_id, sibling_id=sibling_id, position=position, new_parent_id=shown_parent, client_id=view,
            undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
        ).execute(), fails=fails)
        if sibling_id in _subtree_in(self.outline, note_id):
            assert answer is None, "a note went inside itself"
        if answer is None:
            return
        parent_id = _parent_in(self.outline, sibling_id)
        others = [child for child in self.outline[parent_id] if child != note_id]
        place = others.index(sibling_id)
        after: Optional[str] = sibling_id
        if position == "BEFORE":
            after = None
            if place > 0:
                after = others[place - 1]
        self._take_move(view, _moved(self.outline, note_id, parent_id, after=after), answer)

    def _take_move(self, view: str, outline: Outline, answer: Dict[str, object]) -> None:
        if answer["status"] == "noop":
            assert outline == self.outline, "a move that would change the list did nothing"
            return
        self._changed(view, outline)

    @rule(data=st.data(), view=st.sampled_from(VIEWS), fails=st.booleans())
    def indent(self, data: st.DataObject, view: str, fails: bool) -> None:
        note_id = self._named(data, view)
        if note_id is None:
            return
        shown = self.seen[view][_parent_in(self.seen[view], note_id)]
        place = shown.index(note_id)
        if place == 0:
            return
        above = shown[place - 1]
        answer = self._request(lambda: CmdIndent(
            note_id=note_id, visible_prev_id=above, client_id=view, undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
        ).execute(), fails=fails)
        if answer is None or answer["status"] == "noop":
            return
        after = None
        if self.outline[above]:
            after = self.outline[above][-1]
        self._changed(view, _moved(self.outline, note_id, above, after=after))

    @rule(data=st.data(), view=st.sampled_from(VIEWS), fails=st.booleans())
    def outdent(self, data: st.DataObject, view: str, fails: bool) -> None:
        note_id = self._named(data, view)
        if note_id is None:
            return
        answer = self._request(lambda: CmdOutdent(
            note_id=note_id, search_query=None, token=TOKEN, client_id=view, undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
        ).execute(), fails=fails)
        parent_id = _parent_in(self.outline, note_id)
        if answer is None or parent_id is None:
            return
        self._take_move(view, _moved(self.outline, note_id, _parent_in(self.outline, parent_id), after=parent_id), answer)

    @rule(data=st.data(), view=st.sampled_from(VIEWS), command=st.sampled_from((CmdMoveToTop, CmdMoveToBottom)), fails=st.booleans())
    def move_to_an_end(self, data: st.DataObject, view: str, command: Callable[..., CmdMoveToTop], fails: bool) -> None:
        note_id = self._named(data, view)
        if note_id is None:
            return
        answer = self._request(lambda: command(
            note_id=note_id, search_query=None, client_id=view, undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
        ).execute(), fails=fails)
        if answer is None:
            return
        parent_id = _parent_in(self.outline, note_id)
        others = [child for child in self.outline[parent_id] if child != note_id]
        after = None
        if command is CmdMoveToBottom and others:
            after = others[-1]
        self._take_move(view, _moved(self.outline, note_id, parent_id, after=after), answer)

    @precondition(lambda self: len(self.outline) <= MOST_NOTES)
    @rule(data=st.data(), view=st.sampled_from(VIEWS), as_child=st.booleans())
    def create(self, data: st.DataObject, view: str, as_child: bool) -> None:
        note_id = self._named(data, view)
        if note_id is None:
            return
        if as_child:
            self._create(view, lambda view: CmdCreateChild(
                parent_note_id=note_id, search_query=None, token=TOKEN, client_id=view, undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
            ), parent_id=note_id, after=None)
            return
        self._create(view, lambda view: CmdCreateSibling(
            reference_note_id=note_id, search_query=None, token=TOKEN, client_id=view, undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
        ), parent_id=_parent_in(self.outline, note_id), after=note_id)

    @rule(data=st.data(), view=st.sampled_from(VIEWS), fails=st.booleans())
    def delete(self, data: st.DataObject, view: str, fails: bool) -> None:
        note_id = self._named(data, view)
        if note_id is None:
            return
        answer = self._request(lambda: CmdDeleteSubtree(
            note_id=note_id, client_id=view, undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
        ).execute(), fails=fails)
        if answer is not None:
            self._changed(view, _without(self.outline, note_id))

    @rule(data=st.data(), view=st.sampled_from(VIEWS), fails=st.booleans())
    def delete_in_bulk(self, data: st.DataObject, view: str, fails: bool) -> None:
        note_id = self._named(data, view)
        if note_id is None:
            return
        found = frozenset({note_id})
        answer = self._request(lambda: CmdDeleteNotesInView(
            scope=ResolvedViewScope(
                filter_active=True, allowed_note_ids=found, matched_note_ids=found, ordered_root_ids=(), total_root_count=0,
            ),
            expected_note_count=len(_subtree_in(self.outline, note_id)), client_id=view, undo_context=UNDO_CONTEXT,
        ).execute(), fails=fails)
        if answer is not None:
            self._changed(view, _without(self.outline, note_id))
            self.undo[view].clear()

    @rule(data=st.data(), view=st.sampled_from(VIEWS))
    def copy(self, data: st.DataObject, view: str) -> None:
        note_id = self._named(data, view)
        if note_id is not None:
            self._request(lambda: CmdCopyNote(note_id=note_id, client_id=view).execute(), fails=False)

    @precondition(lambda self: len(self.outline) <= MOST_NOTES and sync.all_clipboards())
    @rule(data=st.data(), view=st.sampled_from(VIEWS), command=st.sampled_from((CmdPasteSibling, CmdPasteChild)), fails=st.booleans())
    def paste(self, data: st.DataObject, view: str, command: Callable[..., CmdPasteSibling], fails: bool) -> None:
        note_id = self._named(data, view)
        copied = sync.get_clipboard(view)
        if note_id is None or not copied:
            return
        target_was_empty = store.get_note(note_id).content == "" and not self.outline[note_id]
        answer = self._request(lambda: command(
            target_note_id=note_id, search_query=None, token=TOKEN, client_id=view, undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
        ).execute(), fails=fails)
        if answer is None:
            return
        pasted = _outline_of_the_vault()
        new_ids = set(pasted) - set(self.outline)
        assert len(new_ids) == len(copied) - int(target_was_empty and command is CmdPasteSibling), "a paste adds what was copied"
        kept = {parent: [child for child in children if child not in new_ids] for parent, children in pasted.items() if parent not in new_ids}
        assert kept == self.outline, "a paste moved a note that was there"
        self._changed(view, pasted)

    @rule(view=st.sampled_from(VIEWS), fails=st.booleans())
    def step_back(self, view: str, fails: bool) -> None:
        self._step(view, CmdUndo, self.undo[view], self.redo[view], fails=fails)

    @rule(view=st.sampled_from(VIEWS), fails=st.booleans())
    def step_forward(self, view: str, fails: bool) -> None:
        self._step(view, CmdRedo, self.redo[view], self.undo[view], fails=fails)

    def _step(self, view: str, command: Callable[..., CmdUndo], steps: List[Outline], back: List[Outline], *, fails: bool) -> None:
        answer = self._request(lambda: command(client_id=view, token=TOKEN, undo_context=UNDO_CONTEXT).execute(), fails=fails)
        if fails:
            return
        assert answer is not None, "undo was refused"
        assert (answer["status"] == "noop") == (not steps), f"undo answered {answer} with {len(steps)} steps to take"
        if steps:
            back.append(self.outline)
            self.outline = steps.pop()

    @rule()
    def stop_and_start(self) -> None:
        self._forget_everything_in_memory()
        store.load_from_db(None, prefetched_rows=populate_cache_from_db(self.session, saved_searches=tab_state_store))
        for view in VIEWS:
            self.undo[view].clear()
            self.redo[view].clear()

    # --- The rules ----------------------------------------------------------------------------

    @invariant()
    def the_list_is_as_it_should_be(self) -> None:
        assert _outline_of_the_vault() == self.outline
        assert sorted(below for root_id in self.outline[None] for below in _subtree_in(self.outline, root_id)) == sorted(
            note_id for note_id in self.outline if note_id is not None
        ), "a note is under no root"

    @invariant()
    def every_link_agrees(self) -> None:
        expected = {}
        for parent_id, children in self.outline.items():
            for place, note_id in enumerate(children):
                previous = [None, *children][place]
                following = [*children, None][place + 1]
                expected[note_id] = (parent_id, previous, following)
        in_memory = {note_id: (note.parent_id, note.prev_id, note.next_id) for note_id, note in store.snapshot().items()}
        assert in_memory == expected, "memory"
        with closing(sqlite3.connect(self.database_path)) as connection:
            stored = {row[0]: row[1:] for row in connection.execute("SELECT id, parent_id, prev_id, next_id FROM notes")}
        assert stored == expected, "the database"

    def teardown(self) -> None:
        self.session.close()
        self._forget_everything_in_memory()
        shutil.rmtree(self.folder)


@pytest.fixture
def plain_vault(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(SafeSession, "_db_path", SafeSession._db_path)
    monkeypatch.setattr(SafeSession, "_use_memory", False)
    clear_encryption_key()
    set_encryption_required(False)
    yield
    link_title_store.reset()


def test_no_order_of_moves_and_deletions_loses_a_note(plain_vault: None) -> None:
    is_long_run = LONG_RUN_EXAMPLES_VARIABLE in os.environ
    examples = EXAMPLES_IN_THE_UNIT_RUN
    if is_long_run:
        examples = int(os.environ[LONG_RUN_EXAMPLES_VARIABLE])
    run_state_machine_as_test(NoteOrderSimulation, settings=settings(
        max_examples=examples, stateful_step_count=STEPS_IN_THE_UNIT_RUN, deadline=None, derandomize=not is_long_run,
        database=None, suppress_health_check=list(HealthCheck),
    ))


# --- Orderings that stopped on an internal error ----------------------------------------------

MAC, PHONE = VIEWS


@pytest.fixture
def three_notes(plain_vault: None):
    simulation = NoteOrderSimulation()
    yield simulation.outline[None]
    simulation.teardown()


def _move(note_id: str, sibling_id: str, parent_id: Optional[str]) -> CmdMove:
    return CmdMove(
        note_id=note_id, sibling_id=sibling_id, position="BEFORE", new_parent_id=parent_id, client_id=MAC,
        undo_context=UNDO_CONTEXT, viewport=VIEWPORT,
    )


def _indent(note_id: str, above: str, view: str) -> CmdIndent:
    return CmdIndent(note_id=note_id, visible_prev_id=above, client_id=view, undo_context=UNDO_CONTEXT, viewport=VIEWPORT)


def _refused(command: CmdMove | CmdIndent) -> bool:
    before = _outline_of_the_vault()
    with pytest.raises(InputRejected, match="changed in another view"), begin_request_transaction():
        command.execute()
    return _outline_of_the_vault() == before


def test_a_drag_next_to_a_note_that_went_under_the_dragged_one_is_refused(three_notes: List[str]) -> None:
    first, second, _third = three_notes
    with begin_request_transaction():
        _indent(second, first, PHONE).execute()

    # The Mac still shows them side by side, then as they are.
    assert _refused(_move(first, second, None))
    assert _refused(_move(first, second, first))


def test_an_indent_under_a_note_moved_or_deleted_elsewhere_is_refused(three_notes: List[str]) -> None:
    first, second, third = three_notes
    with begin_request_transaction():
        _indent(second, first, PHONE).execute()
    assert _refused(_indent(third, second, MAC))
    with begin_request_transaction():
        CmdDeleteSubtree(note_id=second, client_id=PHONE, undo_context=UNDO_CONTEXT, viewport=VIEWPORT).execute()
    assert _refused(_indent(third, second, MAC))


def test_an_indented_note_lands_after_the_notes_already_there(three_notes: List[str]) -> None:
    first, second, _third = three_notes
    already_there = list(store.get_children(first))
    assert len(already_there) == 2
    with begin_request_transaction():
        _indent(second, first, MAC).execute()
    assert store.get_children(first) == [*already_there, second]
