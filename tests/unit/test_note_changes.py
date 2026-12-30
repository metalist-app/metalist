"""Several changes and the list after them in one request (app/api/routes/note_changes.py;
docs/design/differential-view-protocol.md, "Changes and their view in one request")."""
from __future__ import annotations

import json

import pytest
from fastapi import HTTPException
from fastapi.exceptions import RequestValidationError

from app.api.routes import note_changes, notes as notes_route
from app.db.session import begin_request_transaction
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required
from app.services import applied_changes, auth_service, request_recovery, safe_log, undo_state, vault_access
from app.services.content_cache import clear_cache
from app.services.file_registry import file_registry
from app.services.input_errors import InputRejected
from app.services.link_titles import link_title_store
from app.services.note_store import store
from app.services.ontology_rules_store import bootstrap_ontology_rules_store
from app.services.vault_access import VaultReadOnly
from app.services.view_cache import view_cache
from app.services.view_state import ViewState
from app.usecases import create_note
from app.usecases.create_note import apply_insert_note
from app.usecases.update_content import NoteChangedElsewhere, note_revision

# As the app builds it; the fixture below puts a stand-in in its place.
VIEW_SNAPSHOT = notes_route.view_snapshot
CHANGE = "6f1c2a7e-4b1d-4c8a-9e2f-0a1b2c3d4e5f"
OTHER_CHANGE = "0b7e9d21-5c3a-4f6e-8a1b-2c3d4e5f6a7b"
NEW_CHANGE = "3c2b1a09-8f7e-4d6c-a5b4-c3d2e1f0a9b8"
UNDO_CONTEXT = "tab:0|search:|epoch:0"


@pytest.fixture
def vault(tmp_path, monkeypatch):
    """Three roots, with every view and credit the route asks for noted down in order."""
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
    undo_state.reset_undo_stack('client', UNDO_CONTEXT)
    # What earlier requests answered is kept in memory: none may reach another test's repeat.
    applied_changes._remembered_answers.clear()
    with begin_request_transaction():
        apply_insert_note('first', None, None, None, '', content='First', tags='', proposed_tags='')
        apply_insert_note('second', None, 'first', None, '', content='Second', tags='', proposed_tags='')
        apply_insert_note('third', None, 'second', None, '', content='Third', tags='', proposed_tags='')

    seen: list = []
    monkeypatch.setattr(notes_route, '_require_bearer_token', lambda request: 'test')
    monkeypatch.setattr(
        notes_route, 'record_note_interaction',
        lambda **kw: seen.append(('credit', kw['interaction_type'], kw['note_id'])) is None,
    )
    # The tab shows its notes in their own order, so its roots may be moved.
    monkeypatch.setattr(notes_route.tab_state_store, 'get_sort_mode', lambda *, tab_id: 'normal')

    def view(body):
        seen.append(('view', body['editingNoteId'], _roots()))
        return {
            'snapshot': {'top': body['visibleTopRootId'], 'bottom': body['visibleBottomRootId']},
            'updateUUID': notes_route.get_current_sync_uuid(),
        }

    monkeypatch.setattr(notes_route, 'view_snapshot', view)
    yield seen
    applied_changes._remembered_answers.clear()
    session.close()
    store.reset()
    clear_cache()
    file_registry.reset()
    # Creating notes here starts the link title store; later tests expect it stopped.
    link_title_store.reset()


def _roots() -> list[str]:
    return list(store.get_children(None))


def _change(kind: str, note_id: str, **fields) -> dict:
    return {'kind': kind, 'noteId': note_id, 'fields': fields}


def _save(note_id: str, text: str, revision: int) -> dict:
    return _change('save', note_id, content=text, tags='', baseRevision=revision, editPass='pass')


def _body(*changes: dict, **asked) -> dict:
    return {
        'clientId': 'client', 'undoContext': UNDO_CONTEXT, 'tabId': '0', 'editingNoteId': None,
        'visibleTopRootId': 'first', 'visibleBottomRootId': 'third', 'editsAnsweredNote': False,
        'viewport': {'scrollY': 0, 'scrollAnchor': None}, 'changes': list(changes), **asked,
    }


def _send(body: dict):
    return _send_as(body, applied_changes.NO_CHANGE_ID)


def _send_as(body: dict, change_id: str):
    token = applied_changes.enter_request(change_id)
    try:
        return note_changes.changes_view(None, body)
    finally:
        applied_changes.leave_request(token)


def _repeated(body: dict, change_id: str) -> dict:
    return json.loads(_send_as(body, change_id).body)


def test_leaving_an_edited_note_saves_unfolds_and_reads_the_list_in_one_request(vault) -> None:
    with begin_request_transaction():
        note_changes.notes.CmdCollapse(
            note_id='second', client_id='client', undo_context=UNDO_CONTEXT, viewport={'scrollY': 0, 'scrollAnchor': None},
        ).execute()
    before = store.revision

    answer = _send(_body(_save('second', 'Second, edited', note_revision('second')), _change('expand', 'second')))

    assert store.get_note('second').content == 'Second, edited'
    assert store.get_note('second').is_collapsed is False
    assert [outcome['kind'] for outcome in answer['outcomes']] == ['save', 'expand']
    assert answer['outcomes'][0]['revision'] == note_revision('second')
    assert answer['beforeChangeRevision'] == before
    assert vault == [('view', None, ['first', 'second', 'third'])]


def test_the_credit_and_the_view_follow_the_change(vault) -> None:
    move = _change('move', 'third', sibling_id='first', position='BEFORE', new_parent_id=None, tab_id='0')

    answer = _send(_body(move, _change('credit', 'third', interactionType='move'), editingNoteId='third'))

    assert [outcome['kind'] for outcome in answer['outcomes']] == ['move', 'credit']
    assert answer['outcomes'][0]['status'] == 'moved'
    assert answer['outcomes'][1] == {'kind': 'credit', 'credited': True, 'noteId': 'third'}
    assert vault == [('credit', 'move', 'third'), ('view', 'third', ['third', 'first', 'second'])]


def test_a_note_that_did_not_move_earns_no_credit(vault) -> None:
    # Already directly before 'second': nothing to move.
    move = _change('move', 'first', sibling_id='second', position='BEFORE', new_parent_id=None, tab_id='0')

    answer = _send(_body(move, _change('credit', 'first', interactionType='move')))

    assert (answer['outcomes'][0]['status'], answer['outcomes'][1]['credited']) == ('noop', False)
    assert vault == [('view', None, ['first', 'second', 'third'])]


def test_indent_outdent_and_moves_to_an_edge_run_as_at_their_own_routes(vault) -> None:
    _send(_body(_change('indent', 'second', visible_prev_id='first')))
    assert store.get_note('second').parent_id == 'first'
    _send(_body(_change('outdent', 'second', search_query=None)))
    assert store.get_note('second').parent_id is None
    _send(_body(_change('move-to-top', 'third', search_query=None, tab_id='0')))
    assert _roots() == ['third', 'first', 'second']
    _send(_body(_change('move-to-bottom', 'third', search_query=None, tab_id='0')))
    assert _roots() == ['first', 'second', 'third']


def test_a_new_note_is_credited_and_opened_by_the_view_that_shows_it(vault) -> None:
    changes = [
        _save('second', 'Second, edited', note_revision('second')),
        _change('new-sibling', 'second', search_query=None, tabId='0'),
        _change('credit', '', interactionType='edit'),
    ]

    answer = _send(_body(*changes, editingNoteId='second', editsAnsweredNote=True))

    made = answer['outcomes'][1]['id']
    assert vault == [('credit', 'edit', made), ('view', made, ['first', 'second', made, 'third'])]
    child = _send(_body(_change('new-child', 'second', search_query=None, tabId='0'), editsAnsweredNote=True))
    assert store.get_children('second') == [child['outcomes'][0]['id']]
    top = _send(_body(_change('new-top', '', search_query=None, tabId='0', first_visible_note_id='first'), editsAnsweredNote=True))
    assert _roots()[0] == top['outcomes'][0]['id']


def test_a_deletion_takes_the_notes_under_it_and_can_be_undone(vault) -> None:
    with begin_request_transaction():
        apply_insert_note('child', 'second', None, None, '', content='Child', tags='', proposed_tags='')

    _send(_body(_change('delete', 'second')))
    assert vault == [('view', None, ['first', 'third'])]

    answer = _send(_body(_change('undo', ''), editingNoteId='first'))
    assert _roots() == ['first', 'second', 'third']
    assert store.get_children('second') == ['child']
    # The deletion's undo keeps the edited note, and the list opens where the note came back.
    assert answer['outcomes'][0]['endsEditing'] is False
    assert vault[-1] == ('view', 'first', ['first', 'second', 'third'])
    assert answer['snapshot'] == {'top': 'second', 'bottom': 'second'}

    answer = _send(_body(_change('redo', ''), editingNoteId='first'))
    assert answer['outcomes'][0]['endsEditing'] is True
    assert vault[-1] == ('view', None, ['first', 'third'])


def test_a_saved_note_reaches_the_next_view_though_undo_brings_it_back_unchanged(vault) -> None:
    # Tags leave "last updated" alone, so an undone tag gives the note the very hash the page's
    # views hold; the page's editor, though, shows the tag.
    held = ViewState(
        structure=[], payloads={}, locks={}, metadata={},
        children_by_parent={None: ['first', 'second']}, hash_by_id={'first': 'hash-1', 'second': 'hash-2'},
    )
    for client_id, tab_id in (('client', '0'), ('client', '1'), ('other', '0')):
        view_cache.set(client_id=client_id, tab_id=tab_id, state=held)
    save = _change('save', 'second', content='Second', tags='typed', baseRevision=note_revision('second'), editPass='pass')

    _send(_body(save, _change('undo', ''), editingNoteId='second'))

    assert store.get_note('second').tags == ''
    for tab_id in ('0', '1'):
        shown = view_cache.get(client_id='client', tab_id=tab_id)
        assert shown.hash_by_id == {'first': 'hash-1', 'second': ''}
        assert shown.children_by_parent == held.children_by_parent
    # Another window's editor holds nothing of it, and no view of it changed.
    assert view_cache.get(client_id='other', tab_id='0').hash_by_id == held.hash_by_id
    view_cache.clear()


def test_an_autosave_answers_the_revisions_around_it(vault) -> None:
    before = store.revision
    body = {
        'clientId': 'client', 'content': 'Second, autosaved', 'tags': '', 'baseRevision': note_revision('second'),
        'editPass': 'pass', 'undoContext': UNDO_CONTEXT, 'viewport': {'scrollY': 0, 'scrollAnchor': None},
    }

    first = notes_route.save_note(None, 'second', body)
    assert first['notesRevision'] == {'before': before, 'after': store.revision}
    assert first['notesRevision']['after'] > before
    # Sent again after its answer was lost: nothing changes.
    again = notes_route.save_note(None, 'second', body)
    assert again['notesRevision'] == {'before': store.revision, 'after': store.revision}


def test_an_undo_first_saves_the_text_it_then_undoes(vault) -> None:
    save = _save('second', 'Second, edited', note_revision('second'))

    answer = _send(_body(save, _change('undo', ''), editingNoteId='second'))

    assert store.get_note('second').content == 'Second'
    assert [outcome['kind'] for outcome in answer['outcomes']] == ['save', 'undo']
    assert vault == [('view', 'second', ['first', 'second', 'third'])]
    _send(_body(_change('redo', ''), editingNoteId='second'))
    assert store.get_note('second').content == 'Second, edited'


def test_the_view_after_an_undo_holds_the_edited_note_though_its_text_was_sent_before(vault, monkeypatch) -> None:
    monkeypatch.setattr(notes_route, 'view_snapshot', VIEW_SNAPSHOT)
    monkeypatch.setattr(notes_route, '_resolve_tab_date_filter', lambda tab_id: None)
    monkeypatch.setattr(notes_route, '_resolve_tab_file_filter', lambda tab_id: None)
    asked = {
        'editing': 'second', 'search': None, 'findRevealNoteId': None, 'isUntaggedView': False, 'tabViewEmpty': False,
        'startAtListEnd': False, 'editingInWindow': False,
    }
    # The tab was sent the note as it is, opened for editing.
    notes_route.view_snapshot({**_body(_change('credit', 'second'), **asked), 'tabViewEmpty': True})
    base = note_revision('second')

    answer = _send(_body(_save('second', 'Second typed', base), _change('undo', ''), **asked))

    # Its editor shows the typing: the view compares when it was changed too, so it is sent again.
    assert answer['snapshot']['notes']['second']['content'] == 'Second'


def test_undoing_a_new_note_ends_editing_and_nothing_to_undo_keeps_it(vault) -> None:
    made = _send(_body(_change('new-sibling', 'first', search_query=None, tabId='0'), editsAnsweredNote=True))
    made_id = made['outcomes'][0]['id']

    undone = _send(_body(_change('undo', ''), editingNoteId=made_id))
    assert undone['outcomes'][0]['endsEditing'] is True
    assert vault[-1] == ('view', None, ['first', 'second', 'third'])

    nothing = _send(_body(_change('undo', ''), editingNoteId='first'))
    assert nothing['outcomes'][0]['status'] == 'noop'
    # Nothing changed, so the page keeps its list and caret as they are.
    assert 'snapshot' not in nothing
    assert len(vault) == 1 + 1


def test_a_command_with_nothing_to_do_leaves_the_list_and_undo_alone(vault, monkeypatch) -> None:
    monkeypatch.setattr(notes_route, '_view_note_ids', lambda body: frozenset(_roots()))
    _send(_body(_change('delete', 'third')))
    vault.clear()
    for change in (
        _change('resolve-proposals', 'first', action='accept', includesHiddenChildren=False,
                search='', tabId='0', isUntaggedView=False),
        _change('prioritize', '', tag='nosuchtag', direction='front', search_query=None, tab_id='0'),
        _change('reset-updated', '', search_query='nosuchtag', tab_id='0'),
    ):
        answer = _send(_body(change))
        assert answer['outcomes'][0]['status'] in {'noop', 'unchanged'}
        assert 'snapshot' not in answer
    assert vault == [], 'no list is read'
    _send(_body(_change('undo', '')))
    assert _roots() == ['first', 'second', 'third']


def test_a_new_note_with_a_text_keeps_the_tags_of_its_search(vault) -> None:
    answer = _send(_body(_change(
        'new-with-text', '', content='<p>An answer</p>', tags='@markdown @ai', first_visible_note_id=None,
        search_query='travel', tabId='0',
    )))
    note_id = answer['outcomes'][0]['id']
    made = store.get_note(note_id)
    assert (made.content, made.tags) == ('<p>An answer</p>', 'travel @markdown @ai')
    assert answer['outcomes'][0]['revision'] == note_revision(note_id)
    assert _roots() == [note_id, 'first', 'second', 'third']


def test_a_new_note_with_a_text_is_one_undo_step(vault) -> None:
    """Made empty and then saved, it took two: the first undo left an empty note behind."""
    note_id = _send(_body(_change(
        'new-with-text', '', content='s3cret&lt;', tags='@password', first_visible_note_id=None,
        search_query=None, tabId='0',
    )))['outcomes'][0]['id']

    _send(_body(_change('undo', '')))
    assert _roots() == ['first', 'second', 'third']

    _send(_body(_change('redo', '')))
    assert _roots() == [note_id, 'first', 'second', 'third']
    assert (store.get_note(note_id).content, store.get_note(note_id).tags) == ('s3cret&lt;', '@password')


def test_a_new_note_with_a_text_goes_above_the_first_note_shown(vault) -> None:
    """As an empty new note does: under a search the first note shown is not the vault's first."""
    note_id = _send(_body(_change(
        'new-with-text', '', content='s3cret', tags='@password', first_visible_note_id='second',
        search_query=None, tabId='0',
    )))['outcomes'][0]['id']
    assert _roots() == ['first', note_id, 'second', 'third']


def test_the_tags_given_to_a_new_note_with_a_text_count_as_used(vault, monkeypatch) -> None:
    """Those its search gave it do not: the person did not choose them for this note."""
    counted = []
    monkeypatch.setattr(create_note, 'record_explicit_tag_additions', lambda **kw: counted.append((kw['before_tags'], kw['after_tags'])))
    _send(_body(_change(
        'new-with-text', '', content='s3cret', tags='@password', first_visible_note_id=None,
        search_query='travel', tabId='0',
    )))
    assert counted == [('travel', 'travel @password')]
    _send(_body(_change('new-top', '', first_visible_note_id=None, search_query='travel', tabId='0')))
    assert len(counted) == 1


def test_a_request_sent_again_changes_nothing_and_says_what_the_first_one_did(vault) -> None:
    body = _body(
        _save('second', 'Second, edited', note_revision('second')),
        _change('new-sibling', 'second', search_query=None, tabId='0'), editsAnsweredNote=True,
    )
    first = _send_as(body, CHANGE)
    looked = len(vault)

    repeat = _repeated(body, CHANGE)

    assert repeat == {'alreadyApplied': True, 'outcomes': first['outcomes']}
    assert len(_roots()) == 4
    assert len(vault) == looked


@pytest.mark.parametrize('peer', ['before_retry', 'before_fallback', 'absent'])
def test_uncached_retry_keeps_one_sibling_and_respects_a_peer_edit(vault, peer) -> None:
    base = note_revision('second')
    save = _save('second', 'Draft A', base)
    body = _body(save, _change('new-sibling', 'second', search_query=None, tabId='0'), editsAnsweredNote=True)
    first = _send_as(body, CHANGE)
    made = first['outcomes'][1]['id']
    committed = note_revision('second')
    # Lose only the volatile outcomes. The database must still have the receipt.
    applied_changes._remembered_answers.clear()
    if peer == 'before_retry':
        _send(_body(_save('second', 'Peer C', committed)))
    assert _repeated(body, CHANGE) == {'alreadyApplied': True}
    if peer == 'before_fallback':
        _send(_body(_save('second', 'Peer C', committed)))
    before_fallback = note_revision('second')
    put = {
        **save['fields'], 'clientId': 'client', 'undoContext': UNDO_CONTEXT, 'viewport': body['viewport'],
    }
    if peer == 'absent':
        assert notes_route.save_note(None, 'second', put)['revision'] == committed
        assert store.get_note('second').content == 'Draft A'
    else:
        with pytest.raises(NoteChangedElsewhere):
            notes_route.save_note(None, 'second', put)
        assert store.get_note('second').content == 'Peer C'
    assert note_revision('second') == before_fallback
    assert _roots() == ['first', 'second', made, 'third']


def test_a_refusal_of_the_first_change_fails_the_request(vault, monkeypatch) -> None:
    monkeypatch.setattr(notes_route.tab_state_store, 'get_sort_mode', lambda *, tab_id: 'created')
    move = _change('move', 'third', sibling_id='first', position='BEFORE', new_parent_id=None, tab_id='0')
    with pytest.raises(HTTPException, match='sort order'):
        _send_as(_body(move), CHANGE)
    with pytest.raises(HTTPException, match='Note not found'):
        _send_as(_body(_change('delete', 'gone')), OTHER_CHANGE)
    with pytest.raises(NoteChangedElsewhere):
        _send_as(_body(_save('second', 'Old text', 9), _change('undo', '')), NEW_CHANGE)
    assert vault == []
    assert _roots() == ['first', 'second', 'third']


def test_a_later_refusal_keeps_what_was_saved_before_it_and_reloads_nothing(vault, monkeypatch) -> None:
    monkeypatch.setattr(notes_route.tab_state_store, 'get_sort_mode', lambda *, tab_id: 'created')

    def reload(**kw):
        raise AssertionError('a refused change must not reload the vault')

    monkeypatch.setattr(request_recovery, 'reload_runtime_from_database', reload)
    move = _change('move', 'second', sibling_id='first', position='BEFORE', new_parent_id=None, tab_id='0')
    body = _body(_save('second', 'Second, edited', note_revision('second')), move, editingNoteId='second')

    answer = _send_as(body, CHANGE)

    assert store.get_note('second').content == 'Second, edited'
    assert answer['refusedAt'] == 1
    assert [outcome['kind'] for outcome in answer['outcomes']] == ['save']
    assert 'snapshot' not in answer
    assert vault == []
    repeat = _repeated(body, CHANGE)
    assert (repeat['alreadyApplied'], repeat['refusedAt']) == (True, 1)


def test_a_failure_part_way_undoes_everything_before_it(vault, monkeypatch) -> None:
    revision = note_revision('second')

    def fail(self):
        raise OSError('injected failure after the save')

    monkeypatch.setattr(notes_route.CmdExpand, 'execute', fail)
    body = _body(_save('second', 'Second, edited', revision), _change('expand', 'second'))
    with pytest.raises(OSError):
        _send_as(body, CHANGE)
    assert store.get_note('second').content == 'Second'
    assert note_revision('second') == revision
    assert vault == []


def test_malformed_changes_are_refused_before_any_of_them_runs(vault) -> None:
    save = _save('second', 'Second, edited', note_revision('second'))
    with pytest.raises(RequestValidationError):
        _send(_body(save, _change('move', 'third', sibling_id='first', position='BESIDE', new_parent_id=None, tab_id='0')))
    with pytest.raises(HTTPException) as unknown:
        _send(_body(save, _change('no-such-change', 'third')))
    # As a route an older server lacks, so the page says MetaList was updated.
    assert unknown.value.status_code == 404
    with pytest.raises(HTTPException, match='note id'):
        _send(_body(save, _change('expand', '')))
    with pytest.raises(InputRejected, match='search'):
        _send(_body(save, searchInput='other'))
    assert store.get_note('second').content == 'Second'
    assert vault == []


def test_a_read_only_vault_folds_and_refuses_every_other_change(vault, monkeypatch) -> None:
    monkeypatch.setattr(vault_access, 'is_vault_read_only', lambda: True)
    _send(_body(_change('collapse', 'second'), _change('credit', 'second', interactionType='expand')))
    assert store.get_note('second').is_collapsed is True
    open_kinds = {name for name, kind in note_changes._CHANGE_KINDS.items() if kind.works_read_only}
    assert open_kinds == {'collapse', 'expand', 'collapse-many', 'collapse-view', 'collapse-subtree'}
    for change in (
        _save('second', 'Second, edited', note_revision('second')), _change('undo', ''), _change('delete', 'second'),
        _change('new-child', 'second', search_query=None, tabId='0'),
    ):
        with pytest.raises(VaultReadOnly):
            _send(_body(change))
    assert store.get_note('second').content == 'Second'


def test_the_log_names_every_kind_of_change() -> None:
    assert safe_log.NOTE_CHANGE_KINDS == {*note_changes._CHANGE_KINDS, note_changes.CREDIT}
