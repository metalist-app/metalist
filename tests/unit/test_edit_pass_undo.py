"""One editing pass is one undo step, however many autosaves it took
(docs/ready-to-build/commit-and-shutdown-protocol.md §3.1, gap 5)."""
from __future__ import annotations

import pytest

from app.services import undo_state

VIEWPORT = {'scrollY': 0, 'scrollAnchor': None}


@pytest.fixture(autouse=True)
def fresh_undo():
    undo_state.reset_all_undo_state()
    yield
    undo_state.reset_all_undo_state()


def _save(note_id: str, edit_pass: str, before: str, after: str) -> None:
    undo_state.record_edit_pass_update(
        'client', 'context', note_id, edit_pass=edit_pass,
        before=before, after=after, before_tags='', after_tags='', viewport=VIEWPORT,
    )


def _steps() -> list[tuple[str, str, str]]:
    return [(op['note_id'], op['before'], op['after']) for op in undo_state._clients['client'].history]


def test_the_autosaves_of_one_pass_are_one_step() -> None:
    _save('shopping', 'pass-1', 'Shopping', 'Shopping milk')
    _save('shopping', 'pass-1', 'Shopping milk', 'Shopping milk eggs')
    _save('shopping', 'pass-1', 'Shopping milk eggs', 'Shopping milk eggs bread')
    assert _steps() == [('shopping', 'Shopping', 'Shopping milk eggs bread')]


def test_a_new_pass_is_a_new_step() -> None:
    _save('shopping', 'pass-1', 'Shopping', 'Shopping milk')
    _save('shopping', 'pass-2', 'Shopping milk', 'Shopping milk eggs')
    assert _steps() == [('shopping', 'Shopping', 'Shopping milk'), ('shopping', 'Shopping milk', 'Shopping milk eggs')]


def test_another_note_or_a_step_between_ends_the_join() -> None:
    _save('shopping', 'pass-1', 'Shopping', 'Shopping milk')
    _save('recipes', 'pass-1', 'Recipes', 'Recipes soup')
    _save('shopping', 'pass-1', 'Shopping milk', 'Shopping milk eggs')
    assert len(_steps()) == 3
    undo_state.record_update('client', 'context', 'shopping', before='Shopping milk eggs', after='Shopping milk eggs [x]',
                             before_tags='', after_tags='', viewport=VIEWPORT)
    _save('shopping', 'pass-1', 'Shopping milk eggs [x]', 'Shopping milk eggs [x] bread')
    assert len(_steps()) == 5


def test_a_save_names_its_pass() -> None:
    with pytest.raises(ValueError):
        _save('shopping', '', 'Shopping', 'Shopping milk')
