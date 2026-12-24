"""Change IDs (saves that survive a bad connection, step 3; docs/ready-to-build/commit-and-shutdown-protocol.md
§3.3): a change sent again after its answer was lost applies once, its ID recorded in its own
transaction, and IDs are forgotten after CHANGE_ID_RETENTION_DAYS."""
from __future__ import annotations

from datetime import datetime, timedelta, timezone

import pytest
from fastapi import HTTPException
from starlette.responses import JSONResponse

from app.api.routes import notes as notes_route
from app.api.transactions import transactional_route
from app.db.applied_changes_sql import insert_applied_change
from app.db.session import begin_request_transaction, begin_writer
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required
from app.services import applied_changes, auth_service, undo_state
from app.services.content_cache import clear_cache
from app.services.file_registry import file_registry
from app.services.input_errors import InputRejected
from app.services.link_titles import link_title_store
from app.services.note_store import store
from app.services.ontology_rules_store import bootstrap_ontology_rules_store
from app.usecases.create_note import apply_insert_note

CHANGE = "6f1c2a7e-4b1d-4c8a-9e2f-0a1b2c3d4e5f"
OTHER_CHANGE = "0b7e9d21-5c3a-4f6e-8a1b-2c3d4e5f6a7b"
NEW_CHANGE = "3c2b1a09-8f7e-4d6c-a5b4-c3d2e1f0a9b8"


@pytest.fixture
def live_database(tmp_path, monkeypatch):
    monkeypatch.setattr(SafeSession, '_db_path', tmp_path / 'fixture.metalist.db')
    monkeypatch.setattr(SafeSession, '_use_memory', False)
    clear_encryption_key()
    set_encryption_required(False)
    clear_cache()
    store.reset()
    file_registry.reset()
    session = SafeSession()
    auth_service.AuthService(session).initialize_settings()
    bootstrap_ontology_rules_store(connection=session.connection())
    store.load_from_db(None, prefetched_rows=[])
    yield session
    session.close()
    store.reset()
    clear_cache()
    file_registry.reset()
    # Creating notes here starts the link title store; later tests expect it stopped.
    link_title_store.reset()


def _note_count(session: SafeSession) -> int:
    return session.connection().execute('SELECT count(*) FROM notes').fetchone()[0]


def _sent_with(change_id: str, route):
    token = applied_changes.enter_request(change_id)
    try:
        return route()
    finally:
        applied_changes.leave_request(token)


def test_a_change_sent_again_applies_once(live_database) -> None:
    created: list[str] = []

    @transactional_route
    def create_note():
        note_id = f'note-{len(created)}'
        apply_insert_note(note_id, None, None, None, '', content='Shopping', tags='', proposed_tags='')
        created.append(note_id)
        return {'id': note_id}

    assert _sent_with(CHANGE, create_note) == {'id': 'note-0'}
    repeat = _sent_with(CHANGE, create_note)

    assert isinstance(repeat, JSONResponse)
    assert repeat.body == b'{"alreadyApplied":true}'
    assert created == ['note-0']
    assert _note_count(live_database) == 1
    # Another change, or one sent with no ID, applies as usual.
    assert _sent_with(OTHER_CHANGE, create_note) == {'id': 'note-1'}
    assert _sent_with(applied_changes.NO_CHANGE_ID, create_note) == {'id': 'note-2'}
    assert _note_count(live_database) == 3


def test_a_change_that_failed_is_not_recorded_and_applies_when_sent_again(live_database) -> None:
    attempts: list[int] = []

    @transactional_route
    def create_note():
        attempts.append(len(attempts))
        apply_insert_note('note-0', None, None, None, '', content='Shopping', tags='', proposed_tags='')
        if len(attempts) == 1:
            raise OSError('injected failure after the change')
        return {'id': 'note-0'}

    with pytest.raises(OSError):
        _sent_with(CHANGE, create_note)
    assert _note_count(live_database) == 0
    assert _sent_with(CHANGE, create_note) == {'id': 'note-0'}
    assert _note_count(live_database) == 1


def test_change_ids_are_forgotten_after_their_retention(live_database) -> None:
    now = datetime(2026, 11, 28, 12, tzinfo=timezone.utc)
    retention = timedelta(days=applied_changes.CHANGE_ID_RETENTION_DAYS)
    with begin_writer() as connection:
        insert_applied_change(connection, change_id=OTHER_CHANGE, applied_at=now - retention - timedelta(seconds=1))
        insert_applied_change(connection, change_id=CHANGE, applied_at=now - retention + timedelta(seconds=1))

    token = applied_changes.enter_request(NEW_CHANGE)
    try:
        with begin_request_transaction():
            applied_changes.record_applied(now=now)
    finally:
        applied_changes.leave_request(token)

    kept = {row[0] for row in live_database.connection().execute('SELECT change_id FROM applied_changes')}
    assert kept == {CHANGE, NEW_CHANGE}


def test_a_change_id_must_be_a_random_uuid() -> None:
    assert applied_changes.is_change_id(CHANGE)
    for malformed in ('', 'note-1', CHANGE.upper(), f'{CHANGE}0', "'; DROP TABLE notes; --"):
        assert not applied_changes.is_change_id(malformed)
    with pytest.raises(ValueError):
        applied_changes.enter_request('note-1')


def test_fold_and_credit_apply_once_before_the_view_even_if_the_reply_is_lost(live_database, monkeypatch) -> None:
    with begin_request_transaction():
        apply_insert_note('fold', None, None, None, '', content='First<br>Second', tags='', proposed_tags='')

    calls = []
    monkeypatch.setattr(notes_route, '_require_bearer_token', lambda request: 'test')
    monkeypatch.setattr(notes_route, 'record_note_interaction', lambda **kw: calls.append(kw['interaction_type']) is None)
    monkeypatch.setattr(undo_state, 'record_collapse', lambda *args, **kw: calls.append(('undo', kw['after'])))

    def view(body):
        calls.append(('view', store.get_note('fold').is_collapsed))
        return {'snapshot': {'tabId': body['tabId']}, 'updateUUID': notes_route.get_current_sync_uuid()}

    monkeypatch.setattr(notes_route, '_view_snapshot', view)
    body = dict(clientId='client', undoContext='tab:0|search:|epoch:0', tabId='0',
                viewport={'scrollY': 0, 'scrollAnchor': None}, collapsed=True, recordInteraction=True)

    def toggle():
        return notes_route.toggle_view(None, 'fold', body)

    with pytest.raises(InputRejected, match='search'):
        _sent_with(NEW_CHANGE, lambda: notes_route.toggle_view(None, 'fold', {**body, 'searchInput': 'other'}))
    assert calls == []
    assert not store.get_note('fold').is_collapsed

    assert _sent_with(CHANGE, toggle)['credited'] is False
    assert calls == [('undo', True), ('view', True)]
    body['collapsed'] = False
    before = store.revision
    answer = _sent_with(OTHER_CHANGE, toggle)
    assert answer['beforeChangeRevision'] == before
    assert answer['credited'] is True
    assert answer['snapshot'] == {'tabId': '0'}
    assert _sent_with(OTHER_CHANGE, toggle).body == b'{"alreadyApplied":true}'
    assert calls == [('undo', True), ('view', True), ('undo', False), 'expand', ('view', False)]


def _view_request() -> dict:
    return dict(clientId='client', undoContext='tab:0|search:|epoch:0', tabId='0',
                viewport={'scrollY': 0, 'scrollAnchor': None}, recordInteraction=True)


def _three_roots() -> None:
    with begin_request_transaction():
        apply_insert_note('first', None, None, None, '', content='First', tags='', proposed_tags='')
        apply_insert_note('second', None, 'first', None, '', content='Second', tags='', proposed_tags='')
        apply_insert_note('third', None, 'second', None, '', content='Third', tags='', proposed_tags='')


def _root_order() -> list[str]:
    return list(store.get_children(None))


def _watch_credit_and_view(monkeypatch) -> list:
    """What a combined change records, in order: each credit asked for and the roots each view reads."""
    calls: list = []
    monkeypatch.setattr(notes_route, '_require_bearer_token', lambda request: 'test')
    monkeypatch.setattr(notes_route, 'record_note_interaction', lambda **kw: calls.append(kw['interaction_type']) is None)
    # The tab shows its notes in their own order, so its roots may be moved.
    monkeypatch.setattr(notes_route.tab_state_store, 'get_sort_mode', lambda *, tab_id: 'normal')

    def view(body):
        calls.append(('view', _root_order()))
        return {'snapshot': {'tabId': body['tabId']}, 'updateUUID': notes_route.get_current_sync_uuid()}

    monkeypatch.setattr(notes_route, '_view_snapshot', view)
    return calls


def test_a_move_its_credit_and_the_view_apply_once_in_one_request(live_database, monkeypatch) -> None:
    _three_roots()
    calls = _watch_credit_and_view(monkeypatch)
    body = dict(_view_request(), sibling_id='first', position='BEFORE', new_parent_id=None)

    def move():
        return notes_route.move_view(None, 'third', body)

    with pytest.raises(InputRejected, match='search'):
        _sent_with(NEW_CHANGE, lambda: notes_route.move_view(None, 'third', {**body, 'searchInput': 'other'}))
    assert calls == []
    assert _root_order() == ['first', 'second', 'third']

    before = store.revision
    answer = _sent_with(CHANGE, move)
    assert answer['status'] == 'moved'
    assert answer['credited'] is True
    assert answer['beforeChangeRevision'] == before
    assert answer['snapshot'] == {'tabId': '0'}
    # The credit and the view both follow the move: the view shows the note where it went.
    assert calls == ['move', ('view', ['third', 'first', 'second'])]
    assert _sent_with(CHANGE, move).body == b'{"alreadyApplied":true}'
    assert len(calls) == 2


def test_a_move_that_moves_nothing_earns_no_credit_and_still_answers_the_view(live_database, monkeypatch) -> None:
    _three_roots()
    calls = _watch_credit_and_view(monkeypatch)
    # Already directly before 'second': nothing to move.
    body = dict(_view_request(), sibling_id='second', position='BEFORE', new_parent_id=None)

    answer = _sent_with(CHANGE, lambda: notes_route.move_view(None, 'first', body))

    assert answer['status'] == 'noop'
    assert answer['credited'] is False
    assert calls == [('view', ['first', 'second', 'third'])]


def test_a_root_move_refused_in_a_sorted_tab_changes_nothing_and_builds_no_view(live_database, monkeypatch) -> None:
    _three_roots()
    calls = _watch_credit_and_view(monkeypatch)
    monkeypatch.setattr(notes_route.tab_state_store, 'get_sort_mode', lambda *, tab_id: 'created')
    body = dict(_view_request(), sibling_id='first', position='BEFORE', new_parent_id=None)

    with pytest.raises(HTTPException, match='sort order'):
        _sent_with(CHANGE, lambda: notes_route.move_view(None, 'third', body))

    assert calls == []
    assert _root_order() == ['first', 'second', 'third']


def test_indent_outdent_and_moves_to_an_edge_each_answer_the_view_after_the_change(live_database, monkeypatch) -> None:
    _three_roots()
    calls = _watch_credit_and_view(monkeypatch)
    request = _view_request()

    indented = _sent_with(CHANGE, lambda: notes_route.indent_view(None, 'second', dict(request, visible_prev_id='first')))
    assert (indented['status'], indented['credited']) == ('moved', True)
    assert store.get_note('second').parent_id == 'first'
    assert calls == ['indent', ('view', ['first', 'third'])]

    outdented = _sent_with(OTHER_CHANGE, lambda: notes_route.outdent_view(None, 'second', dict(request, search_query=None)))
    assert (outdented['status'], outdented['credited']) == ('moved', True)
    assert store.get_note('second').parent_id is None
    assert calls[2:] == ['outdent', ('view', ['first', 'second', 'third'])]

    top = _sent_with(NEW_CHANGE, lambda: notes_route.move_to_top_view(None, 'third', dict(request, search_query=None)))
    assert (top['status'], top['credited']) == ('moved', True)
    assert calls[4:] == ['move', ('view', ['third', 'first', 'second'])]

    bottom = notes_route.move_to_bottom_view(None, 'third', dict(request, search_query=None, recordInteraction=False))
    assert (bottom['status'], bottom['credited']) == ('moved', False)
    assert calls[6:] == [('view', ['first', 'second', 'third'])]


def _root_with_a_child() -> None:
    _three_roots()
    with begin_request_transaction():
        apply_insert_note('child', 'second', None, None, '', content='Child', tags='', proposed_tags='')


def test_a_deletion_and_the_view_after_it_apply_once_in_one_request(live_database, monkeypatch) -> None:
    _root_with_a_child()
    calls = _watch_credit_and_view(monkeypatch)
    body = _view_request()
    del body['recordInteraction']

    def delete():
        return notes_route.delete_view('second', body)

    with pytest.raises(InputRejected, match='search'):
        _sent_with(NEW_CHANGE, lambda: notes_route.delete_view('second', {**body, 'searchInput': 'other'}))
    assert calls == []
    assert _root_order() == ['first', 'second', 'third']

    before = store.revision
    answer = _sent_with(CHANGE, delete)
    assert answer['beforeChangeRevision'] == before
    assert answer['snapshot'] == {'tabId': '0'}
    # The view is read after the deletion, which took the note under it too and earned no credit.
    assert calls == [('view', ['first', 'third'])]
    assert _note_count(live_database) == 2
    assert _sent_with(CHANGE, delete).body == b'{"alreadyApplied":true}'
    assert len(calls) == 1

    undo_state.undo('client', token='')
    assert _root_order() == ['first', 'second', 'third']
    assert store.get_children('second') == ['child']


def test_deleting_a_note_that_is_gone_is_refused_and_builds_no_view(live_database, monkeypatch) -> None:
    _three_roots()
    calls = _watch_credit_and_view(monkeypatch)
    body = _view_request()
    del body['recordInteraction']

    with pytest.raises(HTTPException) as refusal:
        _sent_with(CHANGE, lambda: notes_route.delete_view('gone', body))

    assert refusal.value.status_code == 404
    assert calls == []
    assert _root_order() == ['first', 'second', 'third']


def _watch_opened_note(monkeypatch) -> list:
    """What making a note records, in order: each credit, and the note each view opens with the
    top-level notes it reads."""
    calls = _watch_credit_and_view(monkeypatch)

    def view(body):
        calls.append(('view', body['editingNoteId'], _root_order()))
        return {'snapshot': {'tabId': body['tabId']}, 'updateUUID': notes_route.get_current_sync_uuid()}

    monkeypatch.setattr(notes_route, '_view_snapshot', view)
    return calls


def test_a_new_note_its_credit_and_the_view_that_opens_it_apply_once_in_one_request(live_database, monkeypatch) -> None:
    _three_roots()
    calls = _watch_opened_note(monkeypatch)
    # Made from 'second', the note being edited when the request was sent.
    body = dict(_view_request(), editingNoteId='second', search_query=None)

    def create():
        return notes_route.new_sibling_view(None, 'second', body)

    with pytest.raises(InputRejected, match='search'):
        _sent_with(NEW_CHANGE, lambda: notes_route.new_sibling_view(None, 'second', {**body, 'searchInput': 'other'}))
    assert calls == []
    assert _root_order() == ['first', 'second', 'third']

    before = store.revision
    answer = _sent_with(CHANGE, create)
    made = answer['id']
    assert answer['beforeChangeRevision'] == before
    assert answer['credited'] is True
    assert answer['snapshot'] == {'tabId': '0'}
    # The view opens the new note, not the one it was made from.
    assert calls == ['edit', ('view', made, ['first', 'second', made, 'third'])]
    assert body['editingNoteId'] == 'second'
    assert _sent_with(CHANGE, create).body == b'{"alreadyApplied":true}'
    assert len(calls) == 2
    assert _note_count(live_database) == 4


def test_a_new_child_and_a_new_top_note_each_answer_the_view_that_opens_them(live_database, monkeypatch) -> None:
    _three_roots()
    calls = _watch_opened_note(monkeypatch)
    body = dict(_view_request(), editingNoteId='second', search_query=None)

    child = _sent_with(CHANGE, lambda: notes_route.new_child_view(None, 'second', body))
    assert store.get_children('second') == [child['id']]
    assert calls == ['edit', ('view', child['id'], ['first', 'second', 'third'])]

    # With no note being edited, opening the new one earns no credit.
    body = dict(_view_request(), editingNoteId=None, search_query=None, first_visible_note_id='first', recordInteraction=False)
    top = _sent_with(OTHER_CHANGE, lambda: notes_route.new_top_view(None, body))
    assert top['credited'] is False
    assert calls[2:] == [('view', top['id'], [top['id'], 'first', 'second', 'third'])]


def test_a_note_made_beside_one_that_is_gone_is_refused_and_builds_no_view(live_database, monkeypatch) -> None:
    _three_roots()
    calls = _watch_opened_note(monkeypatch)
    body = dict(_view_request(), editingNoteId=None, search_query=None)

    for create in (notes_route.new_sibling_view, notes_route.new_child_view):
        with pytest.raises(HTTPException) as refusal:
            _sent_with(CHANGE, lambda create=create: create(None, 'gone', body))
        assert refusal.value.status_code == 404
    assert calls == []
    assert _note_count(live_database) == 3
