"""What a view makes of its search contexts, and the list after it, in one request
(app/api/routes/context_changes.py; docs/design/differential-view-protocol.md, "Search contexts
and their view in one request")."""
from __future__ import annotations

import pytest
from fastapi import HTTPException
from fastapi.exceptions import RequestValidationError

from app.api.routes import context_changes, notes as notes_route
from app.db.session import begin_request_transaction
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required
from app.services import auth_service, undo_state, vault_access
from app.services.content_cache import clear_cache
from app.services.edit_locks import edit_locks
from app.services.file_registry import file_registry
from app.services.input_errors import InputRejected
from app.services.link_titles import link_title_store
from app.services.note_store import store
from app.services.ontology_rules_store import bootstrap_ontology_rules_store
from app.services.tab_state import tab_state_store
from app.usecases.create_note import apply_insert_note

VIEW = "10000000-0000-4000-8000-0000000000ee"
OTHER_VIEW = "10000000-0000-4000-8000-0000000000ff"
UNDO_CONTEXT = "tab:0|search:|epoch:0"
NOTE = "20000000-0000-4000-8000-000000000001"
OTHER_NOTE = "20000000-0000-4000-8000-000000000002"


@pytest.fixture
def context(tmp_path, monkeypatch):
    """A vault of two roots, one in the folder Projects/, and the one context it starts with."""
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
    tab_state_store.reset()
    tab_state_store.bootstrap(connection=session.connection())
    undo_state.reset_undo_stack('client', UNDO_CONTEXT)
    with begin_request_transaction():
        apply_insert_note(NOTE, None, None, None, '', content='Plan', tags='Projects/', proposed_tags='')
        apply_insert_note(OTHER_NOTE, None, NOTE, None, '', content='Shopping', tags='', proposed_tags='')
    monkeypatch.setattr(context_changes.virtual_folders, 'require_request_auth_token', lambda request: 'test')
    yield tab_state_store.snapshot(view_id=VIEW)['activeTabId']
    session.close()
    store.reset()
    tab_state_store.reset()
    clear_cache()
    file_registry.reset()
    # Creating notes here starts the link title store; later tests expect it stopped.
    link_title_store.reset()


class _Request:
    headers = {'x-metalist-tab-id': VIEW}


def _change(change_kind: str, /, **fields) -> dict:
    return {'kind': change_kind, 'fields': fields}


def _body(tab_id: str, *changes: dict, **asked) -> dict:
    return {
        'clientId': 'client', 'undoContext': UNDO_CONTEXT, 'tabId': tab_id, 'editingNoteId': None,
        'findRevealNoteId': None, 'search': '', 'tabViewEmpty': True, 'visibleTopRootId': None,
        'visibleBottomRootId': None, 'isUntaggedView': False, 'startAtListEnd': False,
        'editingInWindow': False, 'contextChanges': list(changes), **asked,
    }


def _send(tab_id: str, *changes: dict, **asked) -> dict:
    entered = edit_locks.enter_request(view_id=VIEW, token='sign-in', user_agent='Macintosh', page_id='')
    try:
        return context_changes.contexts_view(_Request(), _body(tab_id, *changes, **asked), VIEW)
    finally:
        edit_locks.leave_request(entered)


def _scroll(tab_id: str, scroll_y: int) -> dict:
    version = tab_state_store.snapshot(view_id=VIEW)['version']
    return _change('scroll', tabId=tab_id, scrollY=scroll_y, anchorRootId=NOTE, scrollAnchor=None, version=version)


def _second_context(context: str) -> str:
    return tab_state_store.create_tab(view_id=VIEW, copy_from_tab_id=context, copies_view=False, is_page=False)['newTabId']


def test_going_to_another_context_saves_the_place_left_and_reads_the_next_ones_list(context) -> None:
    other = _second_context(context)
    tab_state_store.set_search(view_id=VIEW, tab_id=other, search_query='"shopping"')

    answer = _send(other, _change('shown', tabId=other), _scroll(context, 340), search='"shopping"')

    assert answer['tabState']['activeTabId'] == other
    assert answer['tabState']['tabs'][context]['scrollY'] == 340
    assert answer['snapshot']['rootIds'] == [OTHER_NOTE]


def test_a_folder_chosen_is_what_the_list_shows_whatever_the_page_searched(context) -> None:
    answer = _send(context, _change('folder', tabId=context, folder='Projects/', adds=False), search='shopping')

    assert answer['tabState']['tabs'][context]['searchQuery'] == 'Projects/'
    assert answer['snapshot']['searchQuery'] == 'Projects/'
    assert answer['snapshot']['rootIds'] == [NOTE]


def test_a_sort_order_a_filter_and_the_untagged_view_come_with_their_list(context) -> None:
    sorted_list = _send(context, _change('sort-mode', tabId=context, sortMode='alphabetical'))
    assert sorted_list['snapshot']['sortMode'] == 'alphabetical'

    filtered = _send(context, _change('file-filter', tabId=context, kind='any'))
    assert filtered['snapshot']['rootIds'] == []
    _send(context, _change('file-filter', tabId=context, kind='none'))

    dated = _send(context, _change(
        'date-filter', tabId=context, field='created', rangeKind='custom', fromDate='', toDate='2001-01-01'))
    assert dated['snapshot']['rootIds'] == []
    _send(context, _change(
        'date-filter', tabId=context, field='created', rangeKind='none', fromDate='', toDate=''))

    # The page still says the view it had: what the context is by then decides.
    untagged = _send(context, _change('untagged-view', tabId=context, isUntaggedView=True), isUntaggedView=False)
    assert untagged['snapshot']['isUntaggedView'] is True
    assert untagged['snapshot']['rootIds'] == [OTHER_NOTE]


def test_a_search_typed_in_the_untagged_view_ends_it_in_the_same_request(context) -> None:
    tab_state_store.set_untagged_view(view_id=VIEW, tab_id=context, is_untagged_view=True)

    answer = _send(
        context, _change('untagged-view', tabId=context, isUntaggedView=False),
        search='"plan"', searchInput='"plan"', isUntaggedView=True,
    )

    assert answer['snapshot']['rootIds'] == [NOTE]
    assert answer['tabState']['tabs'][context]['searchQuery'] == '"plan"'
    assert answer['tabState']['untaggedViews'] == []


def test_the_answer_names_the_contexts_as_the_whole_request_found_them(context) -> None:
    """The page takes no change of its own for another view's (live-changes-service.js): it had seen
    the revision before the request, not one between two of its changes."""
    found_at = tab_state_store.shared_revision(view_id=VIEW)
    answer = _send(
        context, _change('search', tabId=context, searchQuery='"plan"'),
        _change('sort-mode', tabId=context, sortMode='alphabetical'),
    )

    assert answer['tabState']['searchContextsRevision'] == {
        'before': found_at, 'after': tab_state_store.shared_revision(view_id=VIEW),
    }
    assert tab_state_store.shared_revision(view_id=VIEW) > found_at
    made = _send(context, _change('new-context', copyFromTabId=context, searchQuery='"shopping"'))
    assert made['tabState']['searchContextsRevision']['before'] == answer['tabState']['searchContextsRevision']['after']


def test_a_context_chosen_by_hand_credits_its_search_with_its_list(context, monkeypatch) -> None:
    credited = []
    monkeypatch.setattr(
        notes_route, 'record_tab_search_selection', lambda **selection: credited.append(selection['search_query']) or True,
    )
    monkeypatch.setattr(notes_route, '_require_bearer_token', lambda request: 'test')

    answer = _send(context, _change('credit-search', searchQuery='Projects/'))

    assert credited == ['Projects/']
    assert answer['snapshot']['rootIds'] == [NOTE, OTHER_NOTE]


def test_a_new_context_opens_with_its_search(context) -> None:
    answer = _send(context, _change('new-context', copyFromTabId=context, searchQuery='"shopping"'))

    made = answer['tabState']['activeTabId']
    assert answer['tabState']['tabs'][made]['searchQuery'] == '"shopping"'
    assert answer['tabState']['tabs'][context]['searchQuery'] == ''
    assert answer['snapshot']['rootIds'] == [OTHER_NOTE]


def test_a_new_context_is_shown_blank(context) -> None:
    tab_state_store.set_search(view_id=VIEW, tab_id=context, search_query='plan')

    answer = _send(context, _change('new-context', copyFromTabId=context, searchQuery=''), search='plan')

    made = answer['tabState']['activeTabId']
    assert made != context
    assert answer['tabState']['tabs'][made]['searchQuery'] == ''
    assert answer['snapshot']['rootIds'] == [NOTE, OTHER_NOTE]


def test_a_reference_opens_as_a_page_of_this_view(context) -> None:
    scope = {'scopeTabId': context, 'searchQuery': 'plan', 'sortMode': 'normal', 'isUntaggedView': False}

    answer = _send(context, _change(
        'open-reference', fromTabId=context, referenceQuery=OTHER_NOTE, viewKind='source', originScope=scope,
    ), search='plan')

    page = answer['tabState']['activeTabId']
    assert answer['tabState']['pageTabIds'] == [page]
    assert answer['tabState']['referenceViews'][page]['fromTabId'] == context
    assert answer['snapshot']['rootIds'] == [OTHER_NOTE]
    # Another view has no such tab.
    assert page not in tab_state_store.snapshot(view_id=OTHER_VIEW)['tabs']


def test_closing_a_page_goes_back_to_the_context_it_was_opened_from(context) -> None:
    scope = {'scopeTabId': context, 'searchQuery': '', 'sortMode': 'normal', 'isUntaggedView': False}
    page = _send(context, _change(
        'open-reference', fromTabId=context, referenceQuery=OTHER_NOTE, viewKind='source', originScope=scope,
    ))['tabState']['activeTabId']

    answer = _send(context, _change('shown', tabId=context), _change('delete-tab', tabId=page))

    assert answer['tabState']['activeTabId'] == context
    assert list(answer['tabState']['tabs']) == [context]
    assert answer['snapshot']['rootIds'] == [NOTE, OTHER_NOTE]


@pytest.mark.parametrize('kind, fields', [
    ('sort-mode', {'sortMode': 'alphabetical'}),
    ('folder', {'folder': 'Projects/', 'adds': False}),
    ('shown', {}),
])
def test_a_context_another_view_deleted_a_moment_ago_has_no_list(context, kind, fields) -> None:
    gone = _second_context(context)
    tab_state_store.delete_tab(view_id=OTHER_VIEW, tab_id=gone)

    answer = _send(gone, _change(kind, tabId=gone, **fields))

    assert 'snapshot' not in answer
    assert answer['tabState']['activeTabId'] == context


def test_a_reference_from_a_context_deleted_a_moment_ago_opens_nothing(context) -> None:
    gone = _second_context(context)
    tab_state_store.delete_tab(view_id=OTHER_VIEW, tab_id=gone)
    scope = {'scopeTabId': gone, 'searchQuery': '', 'sortMode': 'normal', 'isUntaggedView': False}

    answer = _send(gone, _change(
        'open-reference', fromTabId=gone, referenceQuery=OTHER_NOTE, viewKind='source', originScope=scope))

    assert 'snapshot' not in answer
    assert list(answer['tabState']['tabs']) == [context]


def test_every_change_is_checked_before_any_runs(context) -> None:
    sort = _change('sort-mode', tabId=context, sortMode='alphabetical')
    with pytest.raises(HTTPException) as unknown:
        _send(context, sort, _change('later-kind', tabId=context))
    assert unknown.value.status_code == 404
    with pytest.raises(RequestValidationError):
        _send(context, sort, _change('untagged-view', tabId=context, isUntaggedView='yes'))

    assert tab_state_store.get_sort_mode(tab_id=context) == 'normal'


def test_a_change_refused_leaves_none_of_them_standing(context) -> None:
    tab_state_store.set_search(view_id=VIEW, tab_id=context, search_query='"plan"')
    with pytest.raises(InputRejected, match='not a folder'):
        _send(
            context, _change('sort-mode', tabId=context, sortMode='alphabetical'),
            _change('folder', tabId=context, folder='Projects', adds=False),
        )
    # The stored state is what the next request reads (request_recovery.py).
    session = SafeSession()
    with SafeSession.allow_reads('tests:context_changes'):
        tab_state_store.bootstrap(connection=session.connection())
    session.close()
    assert tab_state_store.get_sort_mode(tab_id=context) == 'normal'


def test_contexts_change_in_a_read_only_vault_too(context, monkeypatch) -> None:
    monkeypatch.setattr(vault_access, 'is_vault_read_only', lambda: True)

    answer = _send(context, _change('folder', tabId=context, folder='Projects/', adds=False))

    assert answer['snapshot']['rootIds'] == [NOTE]
    assert notes_route.tab_state_store.get_search_query(tab_id=context) == 'Projects/'
