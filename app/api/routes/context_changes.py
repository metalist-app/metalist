"""What a view makes of its search contexts, and the list after it, in one request (docs/design/
differential-view-protocol.md, "Search contexts and their view in one request").

Going to another context used to save the scroll of the one before, then ask for the next one's
list; a folder, a sort order or a filter was set first and its list asked for after; following a
reference took five requests. Here the page sends what it changes as a list. Each change runs the
same code as its own route, which stays for callers that need no list, in the order sent and in
the request's one transaction; then the view is built once, for the context as it is by then."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from http import HTTPStatus
import inspect
from typing import cast

from fastapi import APIRouter, HTTPException, Request
from pydantic import TypeAdapter

from app.api.note_requests import (
    ContextChange,
    ContextsViewRequest,
    CreateNewTabRequest,
    DeleteTabRequest,
    NewContextRequest,
    OpenReferenceRequest,
    SetReferencePageRequest,
    ShowTabRequest,
    TabSearchInteractionRequest,
    UpdateTabDateFilterRequest,
    UpdateTabFileFilterRequest,
    UpdateTabScrollRequest,
    UpdateTabSearchRequest,
    UpdateTabSortModeRequest,
    UpdateTabUntaggedViewRequest,
)
from app.api.routes import notes, virtual_folders
from app.api.routes.note_changes import checked_fields
from app.api.routes.notes import ViewId
from app.api.transactions import transactional_route, works_in_read_only_vault
from app.services.sync import get_current_sync_uuid

router = APIRouter()

TabState = dict[str, object]


@dataclass(frozen=True)
class _ContextChangeKind:
    """How one kind of change runs: its route's own code, and the model of the fields it takes."""

    run: Callable[[Request, Mapping[str, object], str], TabState]
    fields_model: TypeAdapter


def _own_route(route: Callable[..., TabState], model: type) -> _ContextChangeKind:
    """A route's code without its own transaction: its body, and the view asking."""
    run = inspect.unwrap(route)
    return _ContextChangeKind(
        run=lambda _request, fields, view_id: run(fields, view_id), fields_model=TypeAdapter(model),
    )


def _choose_folder(request: Request, fields: Mapping[str, object], _view_id: str) -> TabState:
    return inspect.unwrap(virtual_folders.choose_folder)(request, fields)


def _new_context(_request: Request, fields: Mapping[str, object], view_id: str) -> TabState:
    asked = cast(NewContextRequest, fields)
    made = inspect.unwrap(notes.create_new_tab)(CreateNewTabRequest(
        copyFromTabId=asked["copyFromTabId"], copiesView=False, isPage=False, clientId=asked["clientId"],
    ), view_id)
    # Asked beside a tab another view deleted a moment ago: nothing was made.
    if made["changed"] is False:
        return made
    new_tab_id = str(made["newTabId"])
    if asked["searchQuery"] != "":
        inspect.unwrap(notes.update_tab_search)(
            UpdateTabSearchRequest(tabId=new_tab_id, searchQuery=asked["searchQuery"]), view_id,
        )
    return inspect.unwrap(notes.show_tab)(ShowTabRequest(tabId=new_tab_id), view_id)


def _open_reference(_request: Request, fields: Mapping[str, object], view_id: str) -> TabState:
    asked = cast(OpenReferenceRequest, fields)
    made = inspect.unwrap(notes.create_new_tab)(CreateNewTabRequest(
        copyFromTabId=asked["fromTabId"], copiesView=False, isPage=True, clientId=asked["clientId"],
    ), view_id)
    if made["changed"] is False:
        return made
    page_tab_id = str(made["newTabId"])
    inspect.unwrap(notes.set_reference_page)(SetReferencePageRequest(
        tabId=page_tab_id, fromTabId=asked["fromTabId"], referenceQuery=asked["referenceQuery"],
        viewKind=asked["viewKind"], originScope=asked["originScope"],
    ), view_id)
    return inspect.unwrap(notes.show_tab)(ShowTabRequest(tabId=page_tab_id), view_id)


def _credit_search(request: Request, fields: Mapping[str, object], view_id: str) -> TabState:
    """A search context chosen by hand credits the tags in its search."""
    inspect.unwrap(notes.tab_search_interaction)(request, cast(TabSearchInteractionRequest, fields))
    return inspect.unwrap(notes.get_tab_state)(view_id)


_FOLDER = "folder"
# These show a tab the page has no name for yet: the view is that tab's.
_MAKES_ITS_TAB = frozenset({"new-context", "open-reference"})
_CONTEXT_CHANGE_KINDS: Mapping[str, _ContextChangeKind] = {
    "search": _own_route(notes.update_tab_search, UpdateTabSearchRequest),
    "shown": _own_route(notes.show_tab, ShowTabRequest),
    "scroll": _own_route(notes.update_tab_scroll, UpdateTabScrollRequest),
    "reference-page": _own_route(notes.set_reference_page, SetReferencePageRequest),
    "sort-mode": _own_route(notes.update_tab_sort_mode, UpdateTabSortModeRequest),
    "date-filter": _own_route(notes.update_tab_date_filter, UpdateTabDateFilterRequest),
    "file-filter": _own_route(notes.update_tab_file_filter, UpdateTabFileFilterRequest),
    "untagged-view": _own_route(notes.update_tab_untagged_view, UpdateTabUntaggedViewRequest),
    "delete-tab": _own_route(notes.delete_tab, DeleteTabRequest),
    _FOLDER: _ContextChangeKind(run=_choose_folder, fields_model=TypeAdapter(virtual_folders.ChooseFolderRequest)),
    "credit-search": _ContextChangeKind(run=_credit_search, fields_model=TypeAdapter(TabSearchInteractionRequest)),
    "new-context": _ContextChangeKind(run=_new_context, fields_model=TypeAdapter(NewContextRequest)),
    "open-reference": _ContextChangeKind(run=_open_reference, fields_model=TypeAdapter(OpenReferenceRequest)),
}


def _checked_change(body: ContextsViewRequest, change: ContextChange) -> tuple[_ContextChangeKind, Mapping[str, object]]:
    if change["kind"] not in _CONTEXT_CHANGE_KINDS:
        # As for a route this server does not have: the page is newer than the server.
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="Unknown kind of change")
    kind = _CONTEXT_CHANGE_KINDS[change["kind"]]
    return kind, checked_fields(kind.fields_model, {
        **change["fields"], "clientId": body["clientId"], "undoContext": body["undoContext"],
    })


def _view_after(body: ContextsViewRequest, state: TabState) -> ContextsViewRequest | None:
    """The view the page asked for, of the context as the changes left it; None when another view
    deleted that context a moment ago."""
    kinds = {change["kind"] for change in body["contextChanges"]}
    tab_id = body["tabId"]
    if kinds & _MAKES_ITS_TAB:
        if state["changed"] is False:
            return None
        tab_id = str(state["activeTabId"])
    tabs = cast(Mapping[str, Mapping[str, object]], state["tabs"])
    if tab_id not in tabs:
        return None
    view = body.copy()
    view["tabId"] = tab_id
    view["isUntaggedView"] = tab_id in cast(list[str], state["untaggedViews"])
    # What it searches is decided here, not by the page.
    if _FOLDER in kinds or kinds & _MAKES_ITS_TAB:
        view["search"] = str(tabs[tab_id]["searchQuery"])
    return view


@router.post("/notes/contexts-view")
@transactional_route
@works_in_read_only_vault
def contexts_view(request: Request, body: ContextsViewRequest, view_id: ViewId) -> dict[str, object]:
    """Run the changes in order, then build the view. The tab state after them comes with it, and
    alone when the context asked about is gone: the page takes the contexts as they are."""
    changes = [_checked_change(body, change) for change in body["contextChanges"]]
    found_at = notes.tab_state_store.shared_revision(view_id=view_id)
    state: TabState = {}
    for kind, fields in changes:
        state = kind.run(request, fields, view_id)
    view = _view_after(body, state)
    if view is None:
        answer: dict[str, object] = {"tabState": state, "updateUUID": get_current_sync_uuid()}
    else:
        # A search typed with them (searchInput) answers the state after it.
        answer = {"tabState": state, **notes.view_snapshot(view)}
    answer["tabState"] = _changed_since(found_at, cast(TabState, answer["tabState"]))
    return answer


def _changed_since(found_at: int, state: TabState) -> TabState:
    """The state, with the shared contexts' revision as this whole request found it: the last change
    names the one before it alone, and the page would take its own earlier ones for another view's."""
    revision = cast(Mapping[str, int], state["searchContextsRevision"])
    return {**state, "searchContextsRevision": {"before": found_at, "after": revision["after"]}}
