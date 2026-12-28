"""Editing one note from several views in random order (models/EditLocks.tla is the same rules as a
design; this plays the real locks). Pages act as theirs do: a click takes a root over and asks again
until it may start, a status check says what the page edits, a page told that its root was taken
saves and leaves. After every step:

1. while a view holds a root, one view at most can save in it;
2. the view a root was taken from can still save until it has left or HANDOVER_SECONDS have passed;
3. a view is made to stop editing only a root it has lost;
4. every click that waits is served, and a root nobody edits does not stay locked.

The unit run plays the same orderings every time. To play more, different each time:

    EDIT_LOCKS_SIMULATION_EXAMPLES=5000 .venv/bin/python -m pytest tests/unit/test_edit_locks_simulation.py

A failing ordering is printed shrunk to the shortest one that fails; keep it in test_edit_locks.py
as an ordinary test before fixing it."""

from __future__ import annotations

import os
from dataclasses import dataclass
from typing import Dict, List, Optional

import pytest
from hypothesis import HealthCheck, settings
from hypothesis import strategies as st
from hypothesis.stateful import RuleBasedStateMachine, invariant, rule, run_state_machine_as_test

import app.services.edit_locks as edit_locks_module
from app.services.edit_locks import HANDOVER_SECONDS, LEASE_SECONDS, EditLocks
from app.services.input_errors import InputRejected

MAC = "view-mac"
PHONE = "view-phone"
LAPTOP = "view-laptop"
VIEWS = (MAC, PHONE, LAPTOP)
ROOTS = ("root-r", "root-s")
IDLE, EDITING, WAITING = "idle", "editing", "waiting"
ASK_AGAIN_SECONDS = 0.15
STATUS_CHECK_SECONDS = 2.0
# Each view's turn: the outgoing one's time and a status check, and a little for asking again.
TURN_SECONDS = 2 * (HANDOVER_SECONDS + STATUS_CHECK_SECONDS)
PAUSES = (ASK_AGAIN_SECONDS, STATUS_CHECK_SECONDS, HANDOVER_SECONDS, LEASE_SECONDS)
EXAMPLES_IN_THE_UNIT_RUN = 300
STEPS_IN_THE_UNIT_RUN = 30
LONG_RUN_EXAMPLES_VARIABLE = "EDIT_LOCKS_SIMULATION_EXAMPLES"


@dataclass
class _Record:
    id: str
    parent_id: Optional[str]


class _Tree:
    """Two roots, each with a child: a page edits the child, which holds the root."""

    def __init__(self) -> None:
        self.notes = {root: _Record(root, None) for root in ROOTS}
        self.notes.update({f"child-of-{root}": _Record(f"child-of-{root}", root) for root in ROOTS})

    def get_note(self, note_id: str) -> _Record:
        return self.notes[note_id]

    def has_note(self, note_id: str) -> bool:
        return note_id in self.notes


class _Clock:
    now = 1000.0

    def __call__(self) -> float:
        return self.now


CLOCK = _Clock()


@dataclass
class _Page:
    does: str = IDLE
    root: str = ""


@dataclass
class _Promise:
    view: str
    until: float


class EditLocksSimulation(RuleBasedStateMachine):
    def __init__(self) -> None:
        super().__init__()
        self.locks = EditLocks()
        self.pages: Dict[str, _Page] = {view: _Page() for view in VIEWS}
        # Root -> the view its editing was taken from, and until when it may still save.
        self.promises: Dict[str, _Promise] = {}
        for view in VIEWS:
            self._hear(view)

    # --- What a page does ---------------------------------------------------------------------

    def _hear(self, view: str) -> None:
        self.locks.heard_from(view_id=view, token=f"sign-in-{view}", user_agent="a browser")

    def _holder(self, root: str) -> str:
        """The view the others are told edits this root, or none."""
        shown_to = [view for view in VIEWS if root in self.locks.locked_roots_for(view_id=view)]
        if not shown_to:
            return ""
        [holder] = set(VIEWS) - set(shown_to)
        return holder

    def _can_save(self, view: str, root: str) -> bool:
        request = self.locks.enter_request(view_id=view, token=f"sign-in-{view}", user_agent="a browser", page_id="")
        refusals: List[InputRejected] = []
        # Boundary (declared in .shockharness.toml): the one question.
        try:
            self.locks.require_writable(note_id=f"child-of-{root}")
        except InputRejected as refusal:
            refusals.append(refusal)
        finally:
            self.locks.leave_request(request)
        return not refusals

    def _ask(self, view: str, root: str) -> None:
        """Take Over, as the page asks it: from a click, or again while it waits."""
        self._hear(view)
        holder = self._holder(root)
        was_editing = holder not in ("", view) and self.pages[holder] == _Page(EDITING, root)
        is_ready = self.locks.take_over(view_id=view, note_id=root, is_for_change=False)
        if is_ready:
            assert root not in self.promises or self.promises[root].view == view or self.promises[root].until <= CLOCK.now, (
                f"{view} was let in while {self.promises[root].view} could still save"
            )
            self.pages[view] = _Page(EDITING, root)
            self._sync(view, tells_taken=False)
            return
        if was_editing and self._holder(root) == view:
            self.promises[root] = _Promise(view=holder, until=CLOCK.now + HANDOVER_SECONDS)
        self.pages[view] = _Page(WAITING, root)

    def _sync(self, view: str, *, tells_taken: bool) -> Dict[str, object]:
        page = self.pages[view]
        note_id = ""
        if page.does == EDITING:
            note_id = f"child-of-{page.root}"
        self._hear(view)
        # What it no longer edits, the server now knows.
        self.promises = {
            root: promise for root, promise in self.promises.items() if promise.view != view or page == _Page(EDITING, root)
        }
        return self.locks.sync_editing(view_id=view, note_id=note_id, tells_taken=tells_taken, page_id="")

    def _check(self, view: str) -> None:
        page = self.pages[view]
        is_holding = page.does == EDITING and self._holder(page.root) == view and self._can_save(view, page.root)
        answer = self._sync(view, tells_taken=True)
        if "takenWhere" not in answer or page.does != EDITING:
            return
        assert not is_holding, f"{view} was told to stop editing {page.root}, which it holds"
        self.pages[view] = _Page()

    # --- Steps --------------------------------------------------------------------------------

    @rule(view=st.sampled_from(VIEWS), root=st.sampled_from(ROOTS))
    def click_in_a_note(self, view: str, root: str) -> None:
        if self.pages[view].does == IDLE:
            self._ask(view, root)

    @rule(view=st.sampled_from(VIEWS))
    def ask_again(self, view: str) -> None:
        if self.pages[view].does == WAITING:
            self._ask(view, self.pages[view].root)

    @rule(view=st.sampled_from(VIEWS))
    def send_a_change(self, view: str) -> None:
        """A change refused in the note being edited takes the root back, the editor staying open."""
        page = self.pages[view]
        if page.does == EDITING and not self._can_save(view, page.root):
            self._ask(view, page.root)

    @rule(view=st.sampled_from(VIEWS))
    def status_check(self, view: str) -> None:
        self._check(view)

    @rule(view=st.sampled_from(VIEWS))
    def refresh_the_list(self, view: str) -> None:
        self._sync(view, tells_taken=False)

    @rule(view=st.sampled_from(VIEWS))
    def leave_the_note(self, view: str) -> None:
        if self.pages[view].does == EDITING:
            self.pages[view] = _Page()

    @rule(view=st.sampled_from(VIEWS))
    def the_take_over_request_fails(self, view: str) -> None:
        if self.pages[view].does == WAITING:
            self.pages[view] = _Page()

    @rule(view=st.sampled_from(VIEWS))
    def sign_out(self, view: str) -> None:
        self.locks.forget_browsers(tokens=[f"sign-in-{view}"])
        self.pages[view] = _Page()
        self.promises = {root: promise for root, promise in self.promises.items() if promise.view != view}
        self._hear(view)

    @rule(seconds=st.sampled_from(PAUSES))
    def time_passes(self, seconds: float) -> None:
        CLOCK.now += seconds
        self.promises = {root: promise for root, promise in self.promises.items() if promise.until > CLOCK.now}

    # --- The rules ----------------------------------------------------------------------------

    @invariant()
    def one_view_at_most_can_save(self) -> None:
        for root in ROOTS:
            if self._holder(root) != "":
                able: List[str] = [view for view in VIEWS if self._can_save(view, root)]
                assert len(able) <= 1, f"{able} can all save in {root}"

    @invariant()
    def the_outgoing_view_can_still_save(self) -> None:
        for root, promise in self.promises.items():
            assert self._can_save(promise.view, root), f"{promise.view} lost its time to save in {root}"

    def teardown(self) -> None:
        """Every page behaving and nobody clicking: the waits end, then the locks do."""
        waiting_since: Dict[str, float] = {view: CLOCK.now for view in VIEWS if self.pages[view].does == WAITING}
        limit = CLOCK.now + TURN_SECONDS * (len(waiting_since) + 1)
        next_check = CLOCK.now
        while any(self.pages[view].does == WAITING for view in VIEWS):
            waits = [view for view in VIEWS if self.pages[view].does == WAITING]
            assert CLOCK.now < limit, f"{waits} waited {CLOCK.now - min(waiting_since.values())} s and were not let in"
            CLOCK.now += ASK_AGAIN_SECONDS
            if CLOCK.now >= next_check:
                next_check += STATUS_CHECK_SECONDS
                for view in VIEWS:
                    self._check(view)
            for view in waits:
                self._ask(view, self.pages[view].root)
        for view in VIEWS:
            self.pages[view] = _Page()
        CLOCK.now += TURN_SECONDS
        for view in VIEWS:
            self._check(view)
        assert [self._holder(root) for root in ROOTS] == ["", ""], "a root nobody edits stayed locked"


def test_no_order_of_clicks_and_checks_breaks_a_rule(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(edit_locks_module._Notes, "tree", _Tree())
    monkeypatch.setattr(edit_locks_module, "monotonic", CLOCK)
    is_long_run = LONG_RUN_EXAMPLES_VARIABLE in os.environ
    examples = EXAMPLES_IN_THE_UNIT_RUN
    if is_long_run:
        examples = int(os.environ[LONG_RUN_EXAMPLES_VARIABLE])
    run_state_machine_as_test(EditLocksSimulation, settings=settings(
        max_examples=examples, stateful_step_count=STEPS_IN_THE_UNIT_RUN, deadline=None, derandomize=not is_long_run,
        database=None, suppress_health_check=list(HealthCheck),
    ))
