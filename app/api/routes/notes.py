from __future__ import annotations

from http import HTTPStatus
import json
import urllib.parse
from collections.abc import Callable, Mapping
from datetime import datetime, timezone
from typing import Annotated, Dict, TypedDict

import httpx

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import Response, StreamingResponse
from pydantic import BaseModel

from app.api.note_requests import (
    CountNotesInViewRequest,
    CountReplaceTextRequest,
    CountTagNotesInViewRequest,
    PasswordAuditRequest,
    ReplacePasswordRequest,
    ReplaceTextRequest,
    TagNotesInViewRequest,
    TagNotesInViewSuggestionsRequest,
    DeleteNotesInViewRequest,
    ViewScope,
    ViewDiffRequest,
    ChangeViewRequest,
    ToggleViewRequest,
    MoveViewRequest,
    MoveToEdgeViewRequest,
    IndentViewRequest,
    OutdentViewRequest,
    DeleteViewRequest,
    NewNoteViewRequest,
    NewTopNoteViewRequest,
    FindFileSnippetRequest,
    FindInListRequest,
    UpdateTabDateFilterRequest,
    UpdateTabFileFilterRequest,
    UpdateTabUntaggedViewRequest,
    MoveTabRequest,
    SetReferencePageRequest,
    UpdateTabScrollRequest,
    ShowTabRequest,
    UpdateTabSearchRequest,
    UpdateTabSortModeRequest,
    CreateNewTabRequest,
    SearchContextForSearchRequest,
    TakeOverEditingRequest,
    DeleteTabRequest,
    SearchSuggestionsRequest,
    PrioritizeTagSuggestionsRequest,
    TagInteractionsRequest,
    SearchSuggestionInteractionRequest,
    TabSearchInteractionRequest,
    TagSuggestionsRequest,
    ReferenceLinesRequest,
    ReferenceSuggestionsRequest,
    TagDetailsRequest,
    EditPreviewRequest,
    FormatPreviewRequest,
    SearchTagDetailsRequest,
    DictationPasteRequest,
    CreateNoteTopRequest,
    CreateSiblingRequest,
    CreateChildRequest,
    SaveNoteRequest,
    AddSelectedTextTagRequest,
    AcceptTagProposalRequest,
    AddTagProposalsRequest,
    OpenToTagProposalsRequest,
    RejectTagProposalRequest,
    ResolveRobotProposalsRequest,
    SplitNoteRequest,
    ToggleTodoDoneRequest,
    ToggleMarkdownCalloutRequest,
    ToggleMarkdownFoldRequest,
    ToggleMarkdownTaskRequest,
    UnformatNoteContentRequest,
    ResizeNoteImageRequest,
    ConvertFileToNoteRequest,
    EditingImageSizesRequest,
    RunShellEndpointRequest,
    MoveNoteEndpointRequest,
    MoveNoteToBottomEndpointRequest,
    MoveNoteToTopEndpointRequest,
    IndentNoteEndpointRequest,
    OutdentNoteEndpointRequest,
    CollapseEndpointRequest,
    ExpandEndpointRequest,
    SetCollapsedBulkEndpointRequest,
    SetCollapsedInContextEndpointRequest,
    SetCollapsedSubtreeEndpointRequest,
    PrioritizeInViewEndpointRequest,
    AlphabetizeRootNotesEndpointRequest,
    ResetUpdatedAtToCreatedAtEndpointRequest,
    DeleteNoteRequest,
    CopyNoteEndpointRequest,
    PasteAtTopCheckRequest,
    PasteSiblingEndpointRequest,
    PasteChildEndpointRequest,
)
from app.api.transactions import one_step_read_route, read_only_route, serialized_read_route, transactional_route, works_in_read_only_vault
from app.services.sync import touch_client
from app.services.edit_previews import edit_preview_at_caret, format_preview_html
from app.services.file_filter_types import list_file_filter_kinds
from app.services.file_kinds import FILE_FILTER_NONE
from app.services.root_date_filter import DATE_RANGE_NONE
from app.services.tag_properties import PROPERTY_SUGGESTIONS_IN_SEARCH
from app.services.tag_properties import PROPERTY_SUGGESTIONS_IN_TAG_BAR
from app.services.tag_properties import PropertySuggestion
from app.services.tag_properties import has_property_syntax
from app.services.subtree_stats import STATS_STYLES, suggest_summary_properties, typed_summary_property
from app.services.quoted_values import token_end
from app.services.tag_properties import is_property_term, is_stats_term, is_tagless_property_term
from app.services.root_date_filter import RootDateFilter
from app.services.root_date_filter import make_root_date_filter
from app.services.snapshot import build_view_state
from app.services.snapshot import build_window_state
from app.services.snapshot import is_in_window
from app.services.snapshot import find_in_view
from app.services.snapshot import resolve_search_scope
from app.services.snapshot import ResolvedViewScope, resolve_view_scope_membership
from app.usecases.delete_notes_in_view import CmdDeleteNotesInView, notes_to_delete
from app.services.files_of_deleted_notes import files_of_notes_to_delete
from app.usecases.replace_text import CmdReplaceText, count_replacements, counted_changes, replacement_from_input
from app.usecases.tag_notes_in_view import ADD, CmdTagNotesInView, require_plain_tag, tag_changes_in_view, tags_to_remove_in_view
from app.usecases.password_audit import CmdReplacePassword, audit_passwords, count_passwords
from app.services.note_store import store as note_store
from app.services.exception_capture import CapturedExceptionContext
from app.usecases.create_note import CmdCreateNote
from app.usecases.base import QueryCommand
from app.usecases.create_sibling import CmdCreateSibling
from app.services.file_registry import file_registry
from app.services.file_text_snippets import file_text_snippet
from app.usecases.create_child import CmdCreateChild
from app.usecases.update_content import CmdUpdateContent, note_revision
from app.usecases.prefetch_link_titles import CmdPrefetchLinkTitles
from app.services.link_title_retry import (
    link_title_retry_snapshot,
    start_link_title_retry,
    stop_link_title_retry,
)
from app.usecases.add_selected_text_tag import CmdAddSelectedTextTag
from app.usecases.convert_file_to_note import CmdConvertFileToNote
from app.usecases.tag_proposals import (
    CmdAcceptTagProposal,
    CmdAddTagProposals,
    CmdOpenToTagProposals,
    CmdRejectTagProposal,
    CmdResolveRobotProposals,
)
from app.usecases.delete_subtree import CmdDeleteSubtree
from app.usecases.move import CmdMove
from app.usecases.move_to_top import CmdMoveToBottom, CmdMoveToTop
from app.usecases.prioritize import CmdPrioritize
from app.usecases.alphabetize_root_notes import CmdAlphabetizeRootNotes
from app.usecases.reset_updated_at import CmdResetUpdatedAtToCreatedAt
from app.usecases.indent import CmdIndent
from app.usecases.outdent import CmdOutdent
from app.usecases.collapse import CmdCollapse
from app.usecases.expand import CmdExpand
from app.usecases.set_collapse_bulk import CmdSetCollapseBulk
from app.usecases.set_collapse_in_context import (
    CmdSetCollapseInContext,
    CmdSetCollapseSubtree,
)
from app.usecases.copy_note import CmdCopyNote
from app.usecases.toggle_todo_done import CmdToggleTodoDone
from app.usecases.toggle_markdown_task import CmdToggleMarkdownCallout, CmdToggleMarkdownFold, CmdToggleMarkdownTask
from app.usecases.run_shell import CmdRunShellStart
from app.usecases.run_shell import CmdRunShellStatus
from app.usecases.paste_sibling import CmdPasteSibling, require_paste_at_top_shows_in_search
from app.usecases.paste_child import CmdPasteChild
from app.usecases.split_note import CmdSplitNote
from app.usecases.unformat_content import CmdUnformatContent
from app.usecases.resize_image import CmdResizeImage
from app.usecases.undo import CmdUndo
from app.usecases.redo import CmdRedo
from app.services.sync import get_current_sync_uuid
from app.config import MAX_SEARCH_SUGGESTIONS
from app.config import MAX_TAG_SUGGESTIONS
from app.config import ACTIVE_NAMESPACE
from app.config import VERSION
from app.services.view_cache import view_cache
from app.services.view_diff import generate_diff_ops
from app.services.tab_state import tab_state_store
from app.services.edit_locks import EDITOR_SAVE_HEADER, SearchLockedElsewhere, edit_locks, root_of
from app.services.backlinks import list_backlinks_for_note
from app.services.reference_lines import NO_NOTE, first_line_of, note_lines, note_named_by_id
from app.services.reference_suggestions import suggest_references
from app.services.client_state_service import copied_note_ids, remember_copied_note
from app.services.undo_state import maybe_reset_on_context
from app.services.search_history import (
    TagActivityWindowSelection,
    current_local_date,
    is_first_search_tag_suggestion_context,
    list_search_suggestion_statistics,
    list_recent_search_tag_selections_for_first_query,
    prioritize_first_search_tag_suggestions,
    record_note_interaction,
    record_search_suggestion_selection,
    record_tab_search_selection,
    reset_search_history,
    validate_tag_activity_windows,
)
from app.services.root_sorting import is_root_reorder_locked
from app.services.root_sorting import SORT_MODE_NORMAL, normalize_sort_mode
from app.services.search_query import parse_search_query
from app.services.html_export import EXPORT_PURPOSES
from app.services.html_export import build_notes_export_document
from app.services.html_export import default_export_title
from app.services.html_export import exported_choices
from app.services.html_export import exported_credential_counts
from app.services.html_export import exported_file_facts
from app.services.html_export import notes_export_chunks
from app.services.html_export import build_notes_export_filename
from app.services.markdown_export.document import LAYOUTS, METADATA_CHOICES, ExportOptions
from app.services.markdown_export.vault_export import (
    PREVIEW_FOCUSES, ExportScope, build_markdown_export, export_facts, preview_markdown,
)
from app.services.note_fullscreen import build_file_preview_markup, build_note_fullscreen_markup, build_note_preview_markup
from app.services.link_titles import link_title_store
from app.services.search_index import search_index
from app.services.dictation_cleanup import clean_dictated_paste
from app.services.tag_details import describe_search_tag
from app.services.tag_details import describe_tag_bar_tag
from app.services.tag_suggestion_reasons import search_suggestion_reasons
from app.services.tag_suggestions import suggest_tags_with_reasons_for_note
from app.services.undo_state import reset_undo_stack
from app.usecases.prioritize import list_prioritize_tag_suggestions
from app.services.selected_text_tag import SelectedTextTagValidationError
from app.api.request_auth import require_request_auth_token
from app.security.shell_execution import is_loopback_host
from app.services.input_errors import InputRejected, ResourceNotFound
from app.deployment_profile import refuse_servers_own_controls_when_hosted
from app.services.editing_image_sizes import editing_image_size_factors
from app.services.memory_breakdown import measure_memory_breakdown
from app.services.memory_usage import describe_memory_usage
from app.services.viewer_time import viewer_now, viewer_today




router = APIRouter()


class LinkTitlePrefetchRequest(BaseModel):
    content: str
    tags: str


@router.post("/notes/link-titles/prefetch")
@transactional_route
@works_in_read_only_vault
def prefetch_link_titles(request: Request, draft: LinkTitlePrefetchRequest) -> dict[str, str]:
    require_request_auth_token(request)
    return CmdPrefetchLinkTitles(content=draft.content, tags=draft.tags).execute()


@router.get("/notes/link-titles/retry")
@one_step_read_route
def link_title_retry_progress(request: Request) -> dict[str, object]:
    require_request_auth_token(request)
    return link_title_retry_snapshot()


@router.post("/notes/link-titles/retry")
@transactional_route
@works_in_read_only_vault
def start_link_title_retry_route(request: Request) -> dict[str, object]:
    require_request_auth_token(request)
    return start_link_title_retry()


@router.post("/notes/link-titles/retry/stop")
@transactional_route
@works_in_read_only_vault
def stop_link_title_retry_route(request: Request) -> dict[str, object]:
    require_request_auth_token(request)
    return stop_link_title_retry()


def _required_query_param(request: Request, name: str) -> str:
    """A query parameter the route needs: a request without it is rejected, never defaulted."""
    if name not in request.query_params:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{name} query parameter is required")
    return request.query_params[name]


def _optional_note_id_param(request: Request) -> str | None:
    """The note an export covers, with its children; absent means the whole view."""
    if "note_id" not in request.query_params:  # shockharness: ignore[DEF002] reason="an export without note_id covers the whole view"
        return None
    return request.query_params["note_id"]


def _require_note_present(note_id: str, *, context: str) -> None:
    if not isinstance(context, str) or not context:
        raise ValueError("context must be a non-empty string")
    if not isinstance(note_id, str) or not note_id:
        raise TypeError("note_id must be a non-empty string")

    if note_store.has_note(note_id):
        return

    raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail=f"Note not found: {note_id}")


def _require_loopback_shell_request(request: Request) -> None:
    if not isinstance(request, Request):
        raise TypeError("request must be a Request")
    if request.client is None or not is_loopback_host(host=request.client.host):
        raise HTTPException(
            status_code=HTTPStatus.FORBIDDEN,
            detail="Shell execution is restricted to loopback clients",
        )
    request_hostname = request.url.hostname
    if request_hostname is None or not is_loopback_host(host=request_hostname):
        raise HTTPException(
            status_code=HTTPStatus.FORBIDDEN,
            detail="Shell execution requires a loopback request host",
        )


def _resolve_tab_sort_mode(tab_id: object) -> str:
    if not isinstance(tab_id, str) or tab_id == "":
        raise TypeError("tabId must be a non-empty string")

    capture = CapturedExceptionContext(InputRejected, boundary='app/api/routes/notes.py:_resolve_tab_sort_mode:capture')
    sort_mode: str | None = None
    with capture:
        sort_mode = tab_state_store.get_sort_mode(tab_id=tab_id)
    if capture.captured_exception is not None:
        exc = capture.captured_exception
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    if sort_mode is None:
        raise RuntimeError("tab_state_store.get_sort_mode returned no value")
    return sort_mode




def _resolve_tab_file_filter(tab_id: str) -> str | None:
    """The tab's Files filter kind (None: every note)."""
    if not isinstance(tab_id, str) or tab_id == "":
        raise TypeError("tabId must be a non-empty string")
    return tab_state_store.get_file_filter(tab_id=tab_id)


def _resolve_tab_date_filter(tab_id: str) -> RootDateFilter | None:
    """The tab's date range filter (None: every date), as its sort order is resolved."""
    if not isinstance(tab_id, str) or tab_id == "":
        raise TypeError("tabId must be a non-empty string")
    return tab_state_store.get_date_filter(tab_id=tab_id)


def _block_root_reorder_when_sorted(note_id: str, *, tab_id: object, new_parent_id: object) -> None:
    sort_mode = _resolve_tab_sort_mode(tab_id)
    if not is_root_reorder_locked(sort_mode):
        return

    record = note_store.get_note(note_id)
    if record.parent_id is not None:
        return
    if new_parent_id is not None:
        return

    raise HTTPException(
        status_code=HTTPStatus.CONFLICT,
        detail=(
            "Root-note reordering is unavailable while sort order is "
            f"{normalize_sort_mode(sort_mode)!r}"
        ),
    )


def _block_root_prioritization_when_sorted(*, tab_id: object) -> None:
    sort_mode = _resolve_tab_sort_mode(tab_id)
    if not is_root_reorder_locked(sort_mode):
        return
    raise HTTPException(
        status_code=HTTPStatus.CONFLICT,
        detail=(
            "Root-note reordering is unavailable while sort order is "
            f"{normalize_sort_mode(sort_mode)!r}"
        ),
    )


def _revision_of_edited(note_id: str | None) -> int | None:
    """The revision of the note this view edits; None when it edits none in the list."""
    if note_id is None:
        return None
    return note_revision(note_id)


@router.post("/notes/view")
@transactional_route
@works_in_read_only_vault
def view_diff(payload: ViewDiffRequest):
    return _view_snapshot(payload)


def _view_snapshot(payload: ViewDiffRequest) -> dict[str, object]:
    # Strict: require keys, let FastAPI raise if invalid
    client_id = payload["clientId"]
    touch_client(client_id)
    editing_note_id = payload["editingNoteId"]
    find_reveal_note_id = payload["findRevealNoteId"]
    tab_id = payload["tabId"]
    search = payload["search"]
    # A folder chosen in the tree is in the search itself (`Projects/`, folder-tags-in-search.md §2).
    visible_search = search
    undo_context = payload["undoContext"]
    tab_view_empty = payload["tabViewEmpty"]
    visible_top_root_id = payload["visibleTopRootId"]
    visible_bottom_root_id = payload["visibleBottomRootId"]
    is_untagged_view = payload["isUntaggedView"]
    if not isinstance(is_untagged_view, bool):
        raise TypeError("isUntaggedView must be a boolean")
    editing_in_window = payload["editingInWindow"]
    if not isinstance(editing_in_window, bool):
        raise TypeError("editingInWindow must be a boolean")
    # Go to Bottom: load the band that ends at the view's last root.
    start_at_list_end = payload["startAtListEnd"]
    if not isinstance(start_at_list_end, bool):
        raise TypeError("startAtListEnd must be a boolean")
    if not isinstance(tab_view_empty, bool):
        raise TypeError("tabViewEmpty must be a boolean")

    # A reference page the server closed with its deleted notes, asked for before the browser heard
    # so: its view is empty, as its notes are gone, and carries pagesClosedAtVersion, on which the
    # browser takes its tabs again and shows the search the page was opened from.
    is_closed_page = tab_state_store.was_closed_with_its_notes(tab_id=tab_id)
    # Its notes are gone: no order or filter is left to apply.
    if is_closed_page:
        sort_mode = SORT_MODE_NORMAL
    else:
        sort_mode = _resolve_tab_sort_mode(tab_id)
    normalized_search = search
    if isinstance(normalized_search, str) and normalized_search == "":
        normalized_search = None
    if normalized_search is not None:
        if not isinstance(normalized_search, str):
            raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="search must be a string or null")
        # Validated before anything changes; a search that does not parse is
        # answered as rejected input (main.py), shown as a polite warning.
        parse_search_query(normalized_search)

    view_id = edit_locks.request_view_id()
    first_search = "searchInput" in payload
    if "searchInput" in payload:
        if not tab_view_empty or start_at_list_end or visible_top_root_id is not None or visible_bottom_root_id is not None:
            raise InputRejected("A new search must start at the top with a fresh view.")
        tab_state = tab_state_store.search_at_top(view_id=view_id, tab_id=tab_id, search_query=payload["searchInput"])

    maybe_reset_on_context(client_id, undo_context)

    normalized_editing_note_id = editing_note_id
    if isinstance(normalized_editing_note_id, str) and normalized_editing_note_id == "":
        normalized_editing_note_id = None

    # The client can send a stale editingNoteId (e.g. after a delete/undo or a tab clone).
    # Treat it as "not editing" so /notes/view doesn't 500.
    if normalized_editing_note_id is not None:
        if not isinstance(normalized_editing_note_id, str):
            raise TypeError("editingNoteId must be a string or null")
        if not note_store.has_note(normalized_editing_note_id):
            normalized_editing_note_id = None

    # The view holds the root of the note it edits (multi-view step 4); another view holding it
    # refuses the edit, which the browser leaves at once, opening that root's marker.
    held_note_id = ""
    if normalized_editing_note_id is not None:
        held_note_id = normalized_editing_note_id
    edit_lock = edit_locks.sync_editing(
        view_id=view_id, note_id=held_note_id, tells_taken=False, page_id=edit_locks.request_page_id(),
    )
    if "lockedWhere" in edit_lock:
        normalized_editing_note_id = None
    # A note edited in a floating window: held as above, drawn in the list as any note another
    # view edits, and the window gets it to edit (/notes/{id}/floating/editing).
    window_editing_note_id: str | None = None
    list_editing_note_id = normalized_editing_note_id
    if editing_in_window and normalized_editing_note_id is not None:
        window_editing_note_id = normalized_editing_note_id
        list_editing_note_id = None

    # Like editingNoteId, the note find opened can be gone by now (deleted, undone).
    if find_reveal_note_id is not None and not note_store.has_note(find_reveal_note_id):
        find_reveal_note_id = None

    # The server keeps each tab's warm view (what that browser tab displays),
    # so the browser sends only where it is. A tab with no warm view, or one
    # whose browser shows nothing for it, gets its initial window.
    warm_view = view_cache.get(client_id=client_id, tab_id=tab_id)
    if tab_view_empty:
        warm_view = None
    client_known_note_ids: set[str] = set()
    # The tab's previous root order: a sorted tab keeps the edited note's root there.
    previous_root_ids: list[str] = []
    if warm_view is not None:
        client_known_note_ids = set(warm_view.hash_by_id)
        if None in warm_view.children_by_parent:
            previous_root_ids = warm_view.children_by_parent[None]

    date_filter: RootDateFilter | None = None
    file_filter: str | None = None
    if not is_closed_page:
        date_filter = _resolve_tab_date_filter(tab_id)
        file_filter = _resolve_tab_file_filter(tab_id)
    # Read before the view is built, so a change landing meanwhile is never taken as shown: the
    # browser asks again when the status it polls reports a later one (multi-view step 3).
    notes_revision_shown = note_store.revision
    state = build_view_state(
        editing_note_id=list_editing_note_id,
        find_reveal_note_id=find_reveal_note_id,
        search=normalized_search,
        sort_mode=sort_mode,
        date_filter=date_filter,
        file_filter=file_filter,
        client_known_note_ids=client_known_note_ids,
        previous_root_ids=previous_root_ids,
        visible_top_root_id=visible_top_root_id,
        visible_bottom_root_id=visible_bottom_root_id,
        is_untagged_view=is_untagged_view,
        start_at_list_end=start_at_list_end,
        first_search=first_search,
    )
    update_uuid = get_current_sync_uuid()
    # An empty view has no root entry.
    root_ids: list[str] = []
    if None in state.children_by_parent:
        root_ids = list(state.children_by_parent[None])
    view_cache.set(client_id=client_id, tab_id=tab_id, state=state)
    response_snapshot = {
        "notes": {},
        "locks": state.locks,
        "rootIds": root_ids,
        "updateUUID": update_uuid,
        "version": VERSION,
        "currentClientId": client_id,
        "searchQuery": visible_search,
        "searchHighlightPhrases": state.metadata["searchHighlightPhrases"],
        "sortMode": sort_mode,
        "isUntaggedView": is_untagged_view,
        "rootCountTotal": state.metadata["rootCountTotal"],
        "searchRootCountTotal": state.metadata["searchRootCountTotal"],
        "rootSortBuckets": state.metadata["rootSortBuckets"],
        "fileSizes": state.metadata["fileSizes"],
        "rootWindowStart": state.metadata["rootWindowStart"],
        "rootBandMargin": state.metadata["rootBandMargin"],
        "rootSortKeyBeforeWindow": state.metadata["rootSortKeyBeforeWindow"],
        "editingNoteId": list_editing_note_id,
        # The edited note's revision, which its saves start from (commit-and-shutdown-protocol.md §3.3).
        "editingNoteRevision": _revision_of_edited(list_editing_note_id),
        # Opening an unchanged note can send an empty diff. Give the editor its
        # saved tags alongside the revision even when it reuses the rendered node.
        "editingNoteTags": (
            state.payloads[list_editing_note_id]["tags"]
            if list_editing_note_id is not None and list_editing_note_id in state.payloads else None
        ),
        "windowEditingNoteId": window_editing_note_id,
        # Reference pages closed with their deleted notes: the browser takes the tabs again.
        "pagesClosedAtVersion": tab_state_store.pages_closed_at_version(),
        # The notes as of this revision at least: a later one in the status means another view
        # changed them (live-changes-service.js).
        "notesRevision": notes_revision_shown,
        # The roots other views edit, with where; an edit this view was refused (multi-view step 4).
        "lockedRoots": edit_locks.locked_roots_for(view_id=view_id),
        "editLockRefused": edit_lock,
        "editedRootMovedElsewhere": normalized_editing_note_id is not None and edit_locks.was_moved_elsewhere(
            root_id=root_of(normalized_editing_note_id),
        ),
    }
    if warm_view is None:
        response_snapshot["structure"] = state.structure
        response_snapshot["notes"] = dict(state.payloads)
        if first_search:
            return {"snapshot": response_snapshot, "updateUUID": update_uuid, "tabState": tab_state}
        return {"snapshot": response_snapshot, "updateUUID": update_uuid}

    response_snapshot["diffOps"] = generate_diff_ops(warm_view, state)
    response_snapshot["notes"] = {
        note_id: note_payload
        for note_id, note_payload in state.payloads.items()
        if note_id not in warm_view.hash_by_id or warm_view.hash_by_id[note_id] != note_payload["hash"]
    }
    response_snapshot["lockDiffs"] = _compute_lock_diff(warm_view.locks, state.locks)
    return {"snapshot": response_snapshot, "updateUUID": update_uuid}


# The view asking (a browser tab, the installed phone app): its place in the shared search contexts
# (multi-view editing step 2; app/services/tab_state.py).
ViewId = Annotated[str, Header(alias="X-Metalist-Tab-Id")]


@router.get("/notes/tab-state")
@one_step_read_route
def get_tab_state(view_id: ViewId) -> Dict[str, object]:
    return tab_state_store.snapshot(view_id=view_id)


@router.post("/notes/tab-state/search-lock/release")
@read_only_route
def release_search_lock(view_id: ViewId) -> Dict[str, object]:
    """This view left its search box: the other views may type the search again."""
    edit_locks.release_search(view_id=view_id)
    return {"released": True}


@router.post("/notes/edit-lock/release")
@read_only_route
def release_editing(request: Request, view_id: ViewId) -> Dict[str, object]:
    """A document going away releases only its own root, after any final save."""
    after_save = ""
    if EDITOR_SAVE_HEADER in request.headers:
        after_save = request.headers[EDITOR_SAVE_HEADER]
    edit_locks.depart(view_id=view_id, page_id=edit_locks.request_page_id(), after_save=after_save)
    return {"status": "ok"}


@router.post("/notes/edit-lock/take-over")
@read_only_route
def take_over_editing(payload: TakeOverEditingRequest, view_id: ViewId) -> Dict[str, object]:
    """Take over the root of the note tapped from the view editing it (multi-view step 4, case 5).
    Asked again until ready: the other view saves its typing and leaves the note first."""
    note_id = payload["noteId"]
    if not note_store.has_note(note_id):
        raise InputRejected("That note is gone.")
    return {"ready": edit_locks.take_over(view_id=view_id, note_id=note_id, is_for_change=payload["isForChange"])}


@router.post("/notes/tab-state/search")
@transactional_route
@works_in_read_only_vault
def update_tab_search(payload: UpdateTabSearchRequest, view_id: ViewId) -> Dict[str, object]:
    """The search of a tab is now this, as its view typed or chose it. While another view types
    that search it is refused, said calmly as rejected input (multi-view step 4)."""
    return tab_state_store.set_search(view_id=view_id, tab_id=payload["tabId"], search_query=payload["searchQuery"])


@router.post("/notes/tab-state/shown")
@transactional_route
@works_in_read_only_vault
def show_tab(payload: ShowTabRequest, view_id: ViewId) -> Dict[str, object]:
    """This view now shows this tab, as it switched to or opened it."""
    return tab_state_store.show_tab(view_id=view_id, tab_id=payload["tabId"])


@router.post("/notes/tab-state/move")
@transactional_route
@works_in_read_only_vault
def move_tab(payload: MoveTabRequest, view_id: ViewId) -> Dict[str, object]:
    """This tab now sits where the other was, as its view dragged it."""
    return tab_state_store.move_tab(view_id=view_id, tab_id=payload["tabId"], to_tab_id=payload["toTabId"])


@router.post("/notes/tab-state/reference-page")
@transactional_route
@works_in_read_only_vault
def set_reference_page(payload: SetReferencePageRequest, view_id: ViewId) -> Dict[str, object]:
    """This tab of the view is a reference page showing this, opened from that tab."""
    return tab_state_store.set_reference_page(
        view_id=view_id, tab_id=payload["tabId"], from_tab_id=payload["fromTabId"],
        reference_query=payload["referenceQuery"], view_kind=payload["viewKind"],
        origin_scope=payload["originScope"],
    )


@router.post("/notes/tab-state/scroll")
@transactional_route
@works_in_read_only_vault
def update_tab_scroll(payload: UpdateTabScrollRequest, view_id: ViewId) -> Dict[str, object]:
    """This view's scroll in a tab is now this, as it scrolled there."""
    scroll: Dict[str, object] = {"scrollY": payload["scrollY"], "anchorRootId": payload["anchorRootId"], "scrollAnchor": payload["scrollAnchor"]}
    return tab_state_store.set_scroll(
        view_id=view_id, tab_id=payload["tabId"], scroll=scroll, read_at_version=payload["version"],
    )


@router.post("/notes/tab-state/sort-mode")
@transactional_route
@works_in_read_only_vault
def update_tab_sort_mode(payload: UpdateTabSortModeRequest, view_id: ViewId) -> Dict[str, object]:
    if "tabId" not in payload:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="tabId is required")
    if "sortMode" not in payload:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="sortMode is required")

    tab_id = payload["tabId"]
    sort_mode = payload["sortMode"]
    client_id = payload["clientId"]
    undo_context = payload["undoContext"]

    capture = CapturedExceptionContext(InputRejected, boundary='app/api/routes/notes.py:update_tab_sort_mode:capture')
    response: Dict[str, object] | None = None
    with capture:
        response = tab_state_store.set_sort_mode(view_id=view_id, tab_id=tab_id, sort_mode=sort_mode)
    if capture.captured_exception is not None:
        exc = capture.captured_exception
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    if response is None:
        raise RuntimeError("tab_state_store.set_sort_mode returned no value")
    if response["changed"] is True:
        reset_undo_stack(client_id, undo_context)
    return response


@router.post("/notes/tab-state/date-filter")
@transactional_route
@works_in_read_only_vault
def update_tab_date_filter(payload: UpdateTabDateFilterRequest, view_id: ViewId) -> Dict[str, object]:
    """Set or clear a tab's date range filter (root_date_filter.py). A range that is
    not one (its start after its end, say) is answered as rejected input."""
    date_filter: RootDateFilter | None = None
    if payload["rangeKind"] != DATE_RANGE_NONE:
        date_filter = make_root_date_filter(
            field=payload["field"], range_kind=payload["rangeKind"],
            from_date=payload["fromDate"], to_date=payload["toDate"],
        )
    response = tab_state_store.set_date_filter(view_id=view_id, tab_id=payload["tabId"], date_filter=date_filter)
    if response["changed"] is True:
        reset_undo_stack(payload["clientId"], payload["undoContext"])
    return response


@router.post("/notes/tab-state/file-filter")
@transactional_route
@works_in_read_only_vault
def update_tab_file_filter(payload: UpdateTabFileFilterRequest, view_id: ViewId) -> Dict[str, object]:
    """Set or clear a tab's Files filter (file_kinds.py)."""
    file_filter: str | None = None
    if payload["kind"] != FILE_FILTER_NONE:
        file_filter = payload["kind"]
    response = tab_state_store.set_file_filter(view_id=view_id, tab_id=payload["tabId"], file_filter=file_filter)
    if response["changed"] is True:
        reset_undo_stack(payload["clientId"], payload["undoContext"])
    return response


@router.post("/notes/tab-state/untagged-view")
@transactional_route
@works_in_read_only_vault
def update_tab_untagged_view(payload: UpdateTabUntaggedViewRequest, view_id: ViewId) -> Dict[str, object]:
    """Show a tab's untagged notes, or its search again."""
    response = tab_state_store.set_untagged_view(view_id=view_id, tab_id=payload["tabId"], is_untagged_view=payload["isUntaggedView"])
    if response["changed"] is True:
        reset_undo_stack(payload["clientId"], payload["undoContext"])
    return response


@router.post("/notes/tab-state/search-context-for-search")
@transactional_route
@works_in_read_only_vault
def search_context_for_search(payload: SearchContextForSearchRequest, view_id: ViewId) -> Dict[str, object]:
    """The search context a search link switches to: the one with the same terms, else none
    (found false), and the browser opens a new one (docs/design/search-links.md §3)."""
    tab_id = tab_state_store.search_context_with_search(view_id=view_id, search=payload["search"])
    return {"tabId": tab_id, "found": tab_id != ""}


@router.post("/notes/tab-state/new-tab")
@transactional_route
@works_in_read_only_vault
def create_new_tab(payload: CreateNewTabRequest, view_id: ViewId) -> Dict[str, object]:
    if "copyFromTabId" not in payload:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="copyFromTabId is required")
    copy_from_tab_id = payload["copyFromTabId"]
    capture = CapturedExceptionContext(InputRejected, boundary='app/api/routes/notes.py:create_new_tab:capture')
    with capture:
        response = tab_state_store.create_tab(
            view_id=view_id, copy_from_tab_id=copy_from_tab_id, copies_view=payload["copiesView"], is_page=payload["isPage"],
        )
    if capture.captured_exception is not None:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="Invalid or stale tab state") from capture.captured_exception
    # Asked beside a tab another view deleted a moment ago: nothing was made (tab_state.py).
    if response["changed"] is False:
        return response
    new_tab_id = response["newTabId"]
    assert isinstance(new_tab_id, str), "a tab made is answered with its id"
    # The browser clones the source tab's DOM into the new tab, so the new tab
    # starts from the source tab's warm view.
    view_cache.copy_tab(
        client_id=payload["clientId"], source_tab_id=copy_from_tab_id, target_tab_id=new_tab_id,
    )
    return response


@router.post("/notes/tab-state/delete-tab")
@transactional_route
@works_in_read_only_vault
def delete_tab(payload: DeleteTabRequest, view_id: ViewId) -> Dict[str, object]:
    if "tabId" not in payload:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="tabId is required")
    tab_id = payload["tabId"]
    capture = CapturedExceptionContext(InputRejected, boundary='app/api/routes/notes.py:delete_tab:capture')
    with capture:
        response = tab_state_store.delete_tab(view_id=view_id, tab_id=tab_id)
    if capture.captured_exception is not None:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="Invalid or stale tab state") from capture.captured_exception
    view_cache.discard_tab(tab_id)
    return response


# Read beside changes, never in the write turn: they changed nothing, yet each keystroke's
# suggestions queued behind the last, and the list's view behind them all (a problem report,
# 2026-11-14: a page waited a minute for its notes). They read the search index and the search
# history, each consistent under its own lock; the tree, for terms about values, in one turn of
# the note store, leaving out a note deleted meanwhile.
@router.post("/notes/search-suggestions")
@read_only_route
def search_suggestions(request: Request, payload: SearchSuggestionsRequest) -> Dict[str, object]:
    query = payload["query"]
    raw_window_days = payload["windowDays"]
    if not isinstance(query, str):
        raise TypeError("query must be a string")
    if not isinstance(raw_window_days, list):
        raise TypeError("windowDays must be a list")
    if len(raw_window_days) > MAX_SEARCH_SUGGESTIONS:
        raise ValueError(
            f"windowDays cannot contain more than {MAX_SEARCH_SUGGESTIONS} slots"
        )
    window_days = tuple(raw_window_days)
    validate_tag_activity_windows(window_days)
    # Typing a stats term (@sum:ca): the properties notes carry that stats tag for.
    typed_term = _typed_property_term(query)
    if typed_term is not None and is_stats_term(typed_term):
        return _property_suggestions_response(
            search_index.suggest_stats_completions(typed=typed_term, limit=MAX_SEARCH_SUGGESTIONS),
            personalized=True,
        )
    # Typing a property term (exercise:mi, drug:dosage>5): its names or units.
    if typed_term is not None:
        return _property_suggestions_response(
            search_index.suggest_property_completions(
                typed=typed_term, place=PROPERTY_SUGGESTIONS_IN_SEARCH, limit=MAX_SEARCH_SUGGESTIONS,
            ),
            personalized=True,
        )
    all_suggestions = search_index.suggest_all_tag_completions(query=query)
    suggestions = all_suggestions[:MAX_SEARCH_SUGGESTIONS]
    personalized_selections: list[TagActivityWindowSelection] = []
    if is_first_search_tag_suggestion_context(query):
        token = _require_bearer_token(request)
        personalized_selections = list_recent_search_tag_selections_for_first_query(
            query=query,
            candidate_tags=all_suggestions,
            window_days=window_days,
            token=token,
            today=current_local_date(),
        )
        suggestions = prioritize_first_search_tag_suggestions(
            query=query,
            base_suggestions=suggestions,
            recent_tags=[selection.tag for selection in personalized_selections],
            priority_slots=len(window_days),
        )
        suggestions = suggestions[:MAX_SEARCH_SUGGESTIONS]
    personalized_suggestions = [
        {"tag": selection.tag, "windowDays": selection.window_days}
        for selection in personalized_selections
        if selection.tag in suggestions
    ]
    # Why each is suggested, shown when it is right-clicked (docs/ui/controls.md).
    facts = search_index.describe_search_suggestions(query=query, terms=suggestions)
    recent_activity = {
        selection.tag.casefold(): (selection.window_days, selection.activity_count)
        for selection in personalized_selections
        if selection.tag in suggestions
    }
    return {
        "suggestions": suggestions,
        "personalizedSuggestions": personalized_suggestions,
        "reasons": {
            tag: list(search_suggestion_reasons(facts=facts, term=tag, recent_activity=recent_activity))
            for tag in suggestions
        },
        "labels": {tag: tag for tag in suggestions},
    }


def _typed_property_term(query: str) -> str | None:
    """The property term being typed at the end of a search, without its - or +. A quoted
    value it ends in may still be open, spaces and all (:author="Ursula Le)."""
    term_start = _last_term_start(query)
    if term_start is None:
        return None
    term = query[term_start:].lstrip("+-")
    if term.startswith(("\"", "'")):
        return None
    if not is_property_term(term) and not is_stats_term(term) and not is_tagless_property_term(term):
        return None
    return term


def _last_term_start(query: str) -> int | None:
    """Where the search's last term starts when the query ends inside it, else None (it
    ends in a space after the term)."""
    index = 0
    term_start = None
    while index < len(query):
        if query[index].isspace():
            index += 1
            term_start = None
            continue
        term_start = index
        index = token_end(query, index)
    return term_start


def _property_suggestions_response(suggestions: list[PropertySuggestion], *, personalized: bool) -> Dict[str, object]:
    """Property names or units as the suggestion lists take them: the full replacement,
    the part the list shows (miles= for jogging:miles=) and why."""
    response: Dict[str, object] = {
        "suggestions": [suggestion.replacement for suggestion in suggestions],
        "reasons": {suggestion.replacement: list(suggestion.reasons) for suggestion in suggestions},
        "labels": {suggestion.replacement: suggestion.label for suggestion in suggestions},
    }
    if personalized:
        response["personalizedSuggestions"] = []
    return response


@router.post("/notes/prioritize-tag-suggestions")
@transactional_route
@works_in_read_only_vault
def prioritize_tag_suggestions(payload: PrioritizeTagSuggestionsRequest) -> Dict[str, object]:
    query = payload["query"]
    search_query = payload["search_query"]

    if not isinstance(query, str):
        raise TypeError("query must be a string")
    normalized_search: str | None = search_query
    if isinstance(normalized_search, str) and normalized_search == "":
        normalized_search = None
    if normalized_search is not None and not isinstance(normalized_search, str):
        raise TypeError("search_query must be a string or null")

    suggestions = list_prioritize_tag_suggestions(
        search_query=normalized_search,
        query=query,
        limit=MAX_TAG_SUGGESTIONS,
    )
    return {"suggestions": suggestions}


@router.post("/notes/tag-interactions")
@transactional_route
@works_in_read_only_vault
def tag_interactions(request: Request, payload: TagInteractionsRequest) -> Dict[str, object]:
    token = _require_bearer_token(request)
    note_id = payload["noteId"]
    interaction_type = payload["interactionType"]
    if not isinstance(note_id, str) or note_id == "":
        raise TypeError("noteId must be a non-empty string")
    if not isinstance(interaction_type, str):
        raise TypeError("interactionType must be a string")
    _require_note_present(note_id, context="notes.tag-interactions")
    credited = record_note_interaction(
        note_id=note_id,
        interaction_type=interaction_type,
        token=token,
        interacted_on=current_local_date(),
    )
    return {"credited": credited}


@router.post("/notes/tag-interactions/search-suggestion")
@transactional_route
@works_in_read_only_vault
def search_suggestion_interaction(request: Request, payload: SearchSuggestionInteractionRequest) -> Dict[str, object]:
    token = _require_bearer_token(request)
    tag = payload["tag"]
    if not isinstance(tag, str) or tag == "":
        raise TypeError("tag must be a non-empty string")
    credited = record_search_suggestion_selection(
        tag=tag,
        token=token,
        interacted_on=current_local_date(),
    )
    return {"credited": credited}


@router.post("/notes/tag-interactions/tab-selection")
@transactional_route
@works_in_read_only_vault
def tab_search_interaction(request: Request, payload: TabSearchInteractionRequest) -> Dict[str, object]:
    token = _require_bearer_token(request)
    search_query = payload["searchQuery"]
    if not isinstance(search_query, str):
        raise TypeError("searchQuery must be a string")
    credited = record_tab_search_selection(
        search_query=search_query,
        token=token,
        interacted_on=current_local_date(),
    )
    return {"credited": credited}


@router.get("/notes/tag-interactions")
@one_step_read_route
def get_tag_interactions(request: Request) -> Dict[str, object]:
    token = _require_bearer_token(request)
    return list_search_suggestion_statistics(token=token)


@router.get("/notes/file-filter-kinds")
@transactional_route
@works_in_read_only_vault
def file_filter_kinds() -> Dict[str, object]:
    """The kinds the Notes with Files menu lists, asked each time the menu opens."""
    return {"kinds": list_file_filter_kinds()}


@router.get("/notes/memory-usage")
@one_step_read_route
def get_memory_usage(request: Request) -> Dict[str, object]:
    """The Memory Usage dialog: this namespace server process's memory and the notes it holds."""
    _require_bearer_token(request)
    return describe_memory_usage()


@router.post("/notes/find")
@transactional_route
@works_in_read_only_vault
def find_in_list(payload: FindInListRequest) -> Dict[str, object]:
    """One step of find through the list a tab shows (docs/ui/find.md): the notes the
    text occurs in, in list order, from a root position forward or before it backward."""
    search = payload["search"]
    if search is None or search.strip() == "":
        search = ""
    else:
        # A search that does not parse is answered as rejected input, as the view does.
        parse_search_query(search)
    if payload["text"].strip() == "":
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="text must hold more than spaces")
    window = find_in_view(
        find_text=payload["text"], search=search, sort_mode=_resolve_tab_sort_mode(payload["tabId"]),
        date_filter=_resolve_tab_date_filter(payload["tabId"]),
        file_filter=_resolve_tab_file_filter(payload["tabId"]),
        is_untagged_view=payload["isUntaggedView"], from_root_index=payload["fromRootIndex"],
        direction=payload["direction"],
    )
    return {
        "matches": [
            {
                "noteId": match.note_id, "rootId": match.root_id, "rootIndex": match.root_index,
                "contentCount": match.content_count,
                "previewCount": match.preview_count, "isUnderFoldedNote": match.is_under_folded_note,
                "fileIds": list(match.file_ids),
            }
            for match in window.matches
        ],
        "firstRootIndex": window.first_root_index,
        "endRootIndex": window.end_root_index,
        "rootCount": window.root_count,
    }


@router.post("/notes/find/file-snippet")
@transactional_route
@works_in_read_only_vault
def find_file_snippet(payload: FindFileSnippetRequest) -> Dict[str, object]:
    """The snippet find shows under a file's card when it stops on the file: a line of its
    text around the first place the find text is (docs/ui/find.md). Empty when it isn't there."""
    if payload["text"].strip() == "":
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="text must hold more than spaces")
    if not file_registry.has_file(payload["fileId"]):
        raise ResourceNotFound(f"There is no file {payload['fileId']}.")
    return {"snippet": file_text_snippet(payload["fileId"], (payload["text"],))}


# Not on the hosted service: it holds every write for seconds (deployment-profiles.md §4).
@router.get("/notes/memory-usage/breakdown", dependencies=[Depends(refuse_servers_own_controls_when_hosted)])
@serialized_read_route
def get_memory_breakdown(request: Request) -> Dict[str, object]:
    """What holds the server's memory, part by part (sizes only, never content). It takes
    seconds, so the dialog asks for it on its own; no write lands while it measures."""
    _require_bearer_token(request)
    return measure_memory_breakdown()


@router.delete("/notes/tag-interactions")
@transactional_route
@works_in_read_only_vault
def delete_tag_interactions(request: Request) -> Dict[str, object]:
    token = _require_bearer_token(request)
    deleted_count = reset_search_history(token=token)
    return {"deletedCount": deleted_count}


@router.post("/notes/dictation-paste")
@transactional_route
@works_in_read_only_vault
def dictation_paste(payload: DictationPasteRequest) -> Dict[str, object]:
    """Read-only: the cleaned-up text to insert for a paste (docs/ui/dictation-paste.md)."""
    text = clean_dictated_paste(
        text=payload["text"],
        target=payload["target"],
        existing_tag_frequencies=search_index.list_explicit_tag_frequencies(),
        current_value=payload["current_value"],
        quote_open=payload["quote_open"],
        quote_close=payload["quote_close"],
        negate_phrase=payload["negate_phrase"],
    )
    return {"text": text}


@router.post("/notes/reference-suggestions")
@transactional_route
@works_in_read_only_vault
def reference_suggestions(request: Request, payload: ReferenceSuggestionsRequest) -> Dict[str, object]:
    """Notes to reference, for the list `[[` opens in a note (docs/ui/references.md)."""
    token = _require_bearer_token(request)
    editing_note_id = payload["editing_note_id"]
    _require_note_present(editing_note_id, context="notes.reference-suggestions")
    tab_id = payload["tabId"]
    view = (
        payload["search"], payload["isUntaggedView"], _resolve_tab_sort_mode(tab_id),
        _resolve_tab_date_filter(tab_id), _resolve_tab_file_filter(tab_id),
    )
    suggestions = suggest_references(
        query=payload["query"],
        editing_note_id=editing_note_id,
        copied_note_ids=copied_note_ids(token=token),
        view=view,
        view_note_ids=lambda: _view_note_ids(payload),
    )
    return {
        "suggestions": [
            {
                "noteId": suggestion.note_id,
                "firstLine": suggestion.first_line,
                "context": suggestion.context,
                "snippet": suggestion.snippet,
                "highlightStart": suggestion.highlight_start,
                "highlightEnd": suggestion.highlight_end,
                "credential": suggestion.credential,
            }
            for suggestion in suggestions
        ],
    }


@router.post("/notes/reference-lines")
@transactional_route
@works_in_read_only_vault
def reference_lines(request: Request, payload: ReferenceLinesRequest) -> Dict[str, object]:
    """The lines of a note, for the list `[[` opens once a `#` is typed (docs/ui/references.md,
    "Links to a place in a note"): the note is the one the text before the `#` names, its id or
    the first note the list would offer for it; noteId is '' when it names none."""
    token = _require_bearer_token(request)
    editing_note_id = payload["editing_note_id"]
    _require_note_present(editing_note_id, context="notes.reference-lines")
    note_query = payload["note_query"].strip()
    note_id, first_line = note_named_by_id(note_query), ""
    if note_id != NO_NOTE:
        first_line = first_line_of(note_id)
    else:
        tab_id = payload["tabId"]
        view = (
            payload["search"], payload["isUntaggedView"], _resolve_tab_sort_mode(tab_id),
            _resolve_tab_date_filter(tab_id), _resolve_tab_file_filter(tab_id),
        )
        offered = suggest_references(
            query=note_query, editing_note_id=editing_note_id, copied_note_ids=copied_note_ids(token=token),
            view=view, view_note_ids=lambda: _view_note_ids(payload),
        )
        # A password or username note has no lines to offer.
        named = [suggestion for suggestion in offered if suggestion.credential == ""]
        if named:
            note_id, first_line = named[0].note_id, named[0].first_line
    if note_id == NO_NOTE:
        return {"noteId": NO_NOTE, "firstLine": "", "lines": []}
    found = note_lines(note_id=note_id, first_line=first_line, line_query=payload["line_query"])
    return {
        "noteId": found.note_id, "firstLine": found.first_line,
        "lines": [{"text": line.text, "isHeading": line.is_heading} for line in found.lines],
    }


@router.post("/notes/tag-suggestions")
@transactional_route
@works_in_read_only_vault
def tag_suggestions(payload: TagSuggestionsRequest) -> Dict[str, object]:
    note_id = payload["note_id"]
    anchors = payload["anchors"]
    explicit_tags = payload["explicit_tags"]
    prefix = payload["prefix"]
    content_html = payload["content_html"]

    if not isinstance(note_id, str) or not note_id:
        raise TypeError("note_id must be a non-empty string")
    if not isinstance(anchors, list):
        raise TypeError("anchors must be a list")
    if not isinstance(explicit_tags, list):
        raise TypeError("explicit_tags must be a list")
    if not isinstance(prefix, str):
        raise TypeError("prefix must be a string")
    if not isinstance(content_html, str):
        raise TypeError("content_html must be a string")

    _require_note_present(note_id, context="notes.tag-suggestions")

    # Typing a summary tag's property (@sum=cal): the property names used under the note.
    typed_summary = typed_summary_property(prefix)
    if typed_summary is not None:
        return _property_suggestions_response(
            suggest_summary_properties(
                note_id=note_id, typed_tag=typed_summary[0], typed_property=typed_summary[1],
                context=note_store, limit=MAX_TAG_SUGGESTIONS,
            ),
            personalized=False,
        )

    # Typing after a tag's colon (jogging:mi, drug:dosage=10m): property names or units.
    if has_property_syntax(prefix):
        return _property_suggestions_response(
            search_index.suggest_property_completions(
                typed=prefix, place=PROPERTY_SUGGESTIONS_IN_TAG_BAR, limit=MAX_TAG_SUGGESTIONS,
            ),
            personalized=False,
        )

    suggestions = suggest_tags_with_reasons_for_note(
        note_id=note_id,
        anchors=anchors,
        explicit_tags=explicit_tags,
        prefix=prefix,
        content_html=content_html,
        limit=MAX_TAG_SUGGESTIONS,
        search=payload["search"],
    )
    # Why each is suggested, shown when it is right-clicked (docs/ui/tag-bar.md).
    return {
        "suggestions": [suggestion.tag for suggestion in suggestions],
        "reasons": {suggestion.tag: list(suggestion.reasons) for suggestion in suggestions},
        "labels": {suggestion.tag: suggestion.tag for suggestion in suggestions},
    }


@router.post("/notes/tag-details")
@transactional_route
@works_in_read_only_vault
def tag_details(payload: TagDetailsRequest) -> Dict[str, object]:
    """About a tag in a note's tag bar, shown when it is right-clicked (docs/ui/tag-bar.md)."""
    note_id = payload["note_id"]
    _require_note_present(note_id, context="notes.tag-details")
    lines = describe_tag_bar_tag(
        note_id=note_id, tag=payload["tag"], tags_text=payload["tags_text"], content_html=payload["content_html"],
    )
    return {"lines": list(lines)}


@router.post("/notes/edit-preview")
@read_only_route
def edit_preview(payload: EditPreviewRequest) -> Dict[str, object]:
    """Read-only: the formula, CSV table or Mermaid diagram under the caret while editing (docs/ui/content-formatting.md, "Previews while editing")."""
    preview = edit_preview_at_caret(marked_content_html=payload["marked_content_html"], tags=payload["tags_text"])
    return {
        "kind": preview.kind, "html": preview.html, "error": preview.error,
        "hasUnknownCommand": preview.has_unknown_command, "caretRow": preview.caret_row,
        "diagramSource": preview.diagram_source,
    }


@router.post("/notes/format-preview")
@transactional_route
@works_in_read_only_vault
def format_preview(payload: FormatPreviewRequest) -> Dict[str, object]:
    """Read-only: pasted text drawn in the format the "Apply as …" card offers (docs/ui/content-formatting.md)."""
    return {"html": format_preview_html(text=payload["text"], tags=payload["tags_text"])}


@router.post("/notes/search-tag-details")
@transactional_route
@works_in_read_only_vault
def search_tag_details(request: Request, payload: SearchTagDetailsRequest) -> Dict[str, object]:
    """About a tag in the search box, shown when it is right-clicked (docs/ui/controls.md)."""
    window_days = tuple(payload["windowDays"])
    validate_tag_activity_windows(window_days)
    lines = describe_search_tag(
        query=payload["query"], tag=payload["tag"], start=payload["start"], end=payload["end"],
        is_excluded=payload["excluded"], window_days=window_days,
        token=_require_bearer_token(request), today=current_local_date(),
    )
    return {"lines": list(lines)}


@router.get("/notes/export-summary")
@serialized_read_route
def export_summary(request: Request) -> Dict[str, object]:
    """What an export or print of a note (with its children) or of the view holds,
    for its dialog: the title it starts with, how many passwords and usernames it shows, the files
    a download would carry, how many tag rules are about its notes (metalist-html-exchange.md §1),
    and how many notes its links go to that are not in it. `with_linked_notes` says the same of the page with those notes
    included (docs/ui/controls.md, "Linked notes in an HTML export")."""
    token = _require_bearer_token(request)
    search_query = _required_query_param(request, "search_query")
    tab_id = _required_query_param(request, "tab_id")
    is_untagged_view = _required_query_param(request, "is_untagged_view")
    if tab_id == "" or is_untagged_view not in {"true", "false"}:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="search_query, tab_id and is_untagged_view are required")
    note_id = _optional_note_id_param(request)
    if note_id is not None:
        _require_note_present(note_id, context="notes.export-summary")
    normalized_search = search_query
    if normalized_search == "":
        normalized_search = None
    scope: _ExportScope = {
        "search": normalized_search, "sort_mode": _resolve_tab_sort_mode(tab_id),
        "date_filter": _resolve_tab_date_filter(tab_id), "file_filter": _resolve_tab_file_filter(tab_id),
        "is_untagged_view": is_untagged_view == "true", "root_note_id": note_id,
    }
    choices = exported_choices(**scope)
    held = _export_holdings(scope=scope, token=token, include_linked_notes=False, rules=choices.rules)
    with_linked_notes = held
    if choices.linked_note_count > 0:
        with_linked_notes = _export_holdings(
            scope=scope, token=token, include_linked_notes=True, rules=choices.rules_with_linked_notes,
        )
    return {
        "title": default_export_title(
            search=search_query, is_untagged_view=is_untagged_view == "true", root_note_id=note_id,
        ),
        **held,
        "linked_note_count": choices.linked_note_count,
        "with_linked_notes": with_linked_notes,
    }


class _ExportScope(TypedDict):
    """What is exported: the view as its tab shows it, or one note with the notes under it."""

    search: str | None
    sort_mode: str
    date_filter: RootDateFilter | None
    file_filter: str | None
    is_untagged_view: bool
    root_note_id: str | None


def _export_holdings(*, scope: _ExportScope, token: str, include_linked_notes: bool, rules: tuple[str, ...]) -> Dict[str, object]:
    """What an export holds that its dialog offers a choice about: its passwords and usernames,
    the files a download would carry inside its page, and the tag rules about its notes."""
    counts = exported_credential_counts(**scope, include_linked_notes=include_linked_notes)
    files = exported_file_facts(**scope, token=token, include_linked_notes=include_linked_notes)
    return {
        "password_count": counts.passwords,
        "username_count": counts.usernames,
        "file_count": files.file_count,
        "file_bytes": files.file_bytes,
        "rules": list(rules),
    }


@router.get("/notes/export-html")
@serialized_read_route
def export_notes_html(request: Request) -> Response:
    token = _require_bearer_token(request)
    search_query = _required_query_param(request, "search_query")
    theme = _required_query_param(request, "theme")

    normalized_search = search_query
    if normalized_search == "":
        normalized_search = None
    note_id = _optional_note_id_param(request)
    if note_id is not None:
        if note_id == "":
            raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="note_id query parameter must be non-empty")
        _require_note_present(note_id, context="notes.export-html")

    normalized_theme = theme.strip().lower()
    if normalized_theme not in {"dark", "light"}:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="theme must be 'light' or 'dark'")
    # The totals look as MetaList shows them (Stats Style).
    stats_style = _required_query_param(request, "stats_style")
    if stats_style not in STATS_STYLES:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="stats_style must be 'strip', 'tiles' or 'ledger'")
    # The view as the tab shows it: its sort order and kind (All or Untagged notes).
    tab_id = _required_query_param(request, "tab_id")
    if tab_id == "":
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="tab_id query parameter is required")
    is_untagged_view = _required_query_param(request, "is_untagged_view")
    if is_untagged_view not in {"true", "false"}:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="is_untagged_view query parameter must be 'true' or 'false'")

    # Both carry the user's title; a download collapses and expands, a print is always light.
    purpose = _required_query_param(request, "purpose")
    if purpose not in EXPORT_PURPOSES:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="purpose query parameter must be 'download' or 'print'")
    title = _required_query_param(request, "title")
    if purpose == "print":
        normalized_theme = "light"
    # Passwords and usernames show only when the user chose to include them in this export.
    include_credentials = _required_query_param(request, "include_credentials")
    if include_credentials not in {"true", "false"}:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="include_credentials query parameter must be 'true' or 'false'")
    # A download starts as MetaList shows it, the note being edited open ("" when none is).
    editing_note_id: str | None = _required_query_param(request, "editing_note_id")
    if editing_note_id == "":
        editing_note_id = None
    else:
        _require_note_present(editing_note_id, context="notes.export-html")

    # A download carries its files inside the page unless the user left them out; a print has none.
    include_files = _required_query_param(request, "include_files")
    if include_files not in {"true", "false"}:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="include_files query parameter must be 'true' or 'false'")
    if include_files == "true" and purpose != "download":
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="include_files is for a download: a print carries no files")
    # MetaList's own data out of sight, and the tag rules with it (metalist-html-exchange.md §1);
    # the notes its links go to, at the end.
    include_data = _required_query_param(request, "include_data")
    include_rules = _required_query_param(request, "include_rules")
    include_linked_notes = _required_query_param(request, "include_linked_notes")
    if any(flag not in {"true", "false"} for flag in (include_data, include_rules, include_linked_notes)):
        raise HTTPException(
            status_code=HTTPStatus.BAD_REQUEST,
            detail="include_data, include_rules and include_linked_notes query parameters must be 'true' or 'false'",
        )
    if (include_data == "true" or include_rules == "true") and purpose != "download":
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="include_data is for a download: a print carries none")
    if include_rules == "true" and include_data != "true":
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="include_rules goes with include_data")
    filename = build_notes_export_filename(title)
    headers = {
        "Content-Disposition": f"attachment; filename*=UTF-8''{urllib.parse.quote(filename)}",
        "X-MetaList-Export": "notes-html-v1",
    }
    if include_files == "true":
        # Sent as it is made: the files are read from the store a piece at a time.
        chunks = notes_export_chunks(
            search=normalized_search,
            sort_mode=_resolve_tab_sort_mode(tab_id),
            date_filter=_resolve_tab_date_filter(tab_id),
            file_filter=_resolve_tab_file_filter(tab_id),
            is_untagged_view=is_untagged_view == "true",
            theme=normalized_theme,
            stats_style=stats_style,
            token=token,
            root_note_id=note_id,
            purpose=purpose,
            title=title,
            include_credentials=include_credentials == "true",
            editing_note_id=editing_note_id,
            include_files=True,
            include_data=include_data == "true",
            include_rules=include_rules == "true",
            include_linked_notes=include_linked_notes == "true",
        )
        return StreamingResponse(chunks, media_type="text/html", headers={**headers, "Cache-Control": "no-store"})
    document = build_notes_export_document(
        search=normalized_search,
        sort_mode=_resolve_tab_sort_mode(tab_id),
        date_filter=_resolve_tab_date_filter(tab_id),
        file_filter=_resolve_tab_file_filter(tab_id),
        is_untagged_view=is_untagged_view == "true",
        theme=normalized_theme,
        stats_style=stats_style,
        token=token,
        root_note_id=note_id,
        purpose=purpose,
        title=title,
        include_credentials=include_credentials == "true",
        editing_note_id=editing_note_id,
        include_data=include_data == "true",
        include_rules=include_rules == "true",
        include_linked_notes=include_linked_notes == "true",
    )
    return Response(content=document, media_type="text/html", headers=headers)


# --- The Markdown export (docs/design/markdown-export.md) --------------------------------------

_TRUE_OR_FALSE = {"true": True, "false": False}


def _flag_param(request: Request, name: str) -> bool:
    value = _required_query_param(request, name)
    if value not in _TRUE_OR_FALSE:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{name} query parameter must be 'true' or 'false'")
    return _TRUE_OR_FALSE[value]


def _choice_param(request: Request, name: str, choices: tuple[str, ...]) -> str:
    value = _required_query_param(request, name)
    if value not in choices:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{name} query parameter must be one of {list(choices)}")
    return value


def _markdown_export_scope(request: Request, *, context: str) -> ExportScope:
    """The note with its children, or the view as its tab shows it (search, sort order, kind)."""
    search_query = _required_query_param(request, "search_query")
    tab_id = _required_query_param(request, "tab_id")
    if tab_id == "":
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="tab_id query parameter is required")
    note_id = _optional_note_id_param(request)
    if note_id is not None:
        _require_note_present(note_id, context=context)
    normalized_search: str | None = search_query
    if search_query == "":
        normalized_search = None
    return ExportScope(
        search=normalized_search, sort_mode=_resolve_tab_sort_mode(tab_id),
        date_filter=_resolve_tab_date_filter(tab_id), file_filter=_resolve_tab_file_filter(tab_id),
        is_untagged_view=_flag_param(request, "is_untagged_view"), root_note_id=note_id,
    )


def _markdown_export_options(request: Request) -> ExportOptions:
    return ExportOptions(
        layout=_choice_param(request, "layout", LAYOUTS),
        shows_tags=_flag_param(request, "shows_tags"),
        hidden_metadata=_choice_param(request, "hidden_metadata", METADATA_CHOICES),
        copies_embeds=_flag_param(request, "copies_embeds"),
        one_file_per_root=_flag_param(request, "one_file_per_root"),
    )


@router.get("/notes/export-markdown-facts")
@serialized_read_route
def export_markdown_facts(request: Request) -> Dict[str, object]:
    """What a Markdown export of a note or of the view would hold, so its walkthrough asks
    only what applies: no embeds, no question about embeds."""
    token = _require_bearer_token(request)
    scope = _markdown_export_scope(request, context="notes.export-markdown-facts")
    facts = export_facts(scope, token=token)
    search_text = ""
    if scope.search is not None:
        search_text = scope.search
    return {
        "title": default_export_title(search=search_text, is_untagged_view=scope.is_untagged_view,
                                      root_note_id=scope.root_note_id),
        "root_count": facts.root_count, "note_count": facts.note_count,
        "notes_with_children": facts.notes_with_children, "tagged_notes": facts.tagged_notes,
        "embed_count": facts.embed_count, "password_count": facts.password_count,
        "file_count": facts.file_count, "file_bytes": facts.file_bytes,
        "inline_image_count": facts.inline_image_count,
    }


@router.get("/notes/export-markdown-preview")
@serialized_read_route
def export_markdown_preview(request: Request) -> Dict[str, object]:
    """A few of the export's own notes as the chosen options would write them, beside a
    choice of the walkthrough."""
    token = _require_bearer_token(request)
    scope = _markdown_export_scope(request, context="notes.export-markdown-preview")
    markdown = preview_markdown(
        scope=scope, options=_markdown_export_options(request),
        focus=_choice_param(request, "focus", PREVIEW_FOCUSES),
        includes_files=_flag_param(request, "includes_files"),
        includes_passwords=_flag_param(request, "includes_passwords"),
        token=token, exported_at=viewer_now(),
    )
    return {"markdown": markdown}


@router.get("/notes/export-markdown")
@serialized_read_route
def export_notes_markdown(request: Request) -> StreamingResponse:
    """The export: one `.md` file, or a `.zip` when it has files beside it or one file per root
    note. Its summary (what it holds and what it left out) rides in a header, for the
    walkthrough's last screen."""
    token = _require_bearer_token(request)
    scope = _markdown_export_scope(request, context="notes.export-markdown")
    # A MetaList run without a named vault says nothing about one in the file.
    vault_name = ""
    if ACTIVE_NAMESPACE is not None:
        vault_name = ACTIVE_NAMESPACE
    export = build_markdown_export(
        scope=scope, options=_markdown_export_options(request), title=_required_query_param(request, "title"),
        vault=vault_name, exported_at=viewer_now(),
        includes_files=_flag_param(request, "includes_files"),
        includes_passwords=_flag_param(request, "includes_passwords"), token=token,
    )
    return StreamingResponse(
        export.chunks,
        media_type=export.media_type,
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{urllib.parse.quote(export.file_name)}",
            "X-MetaList-Export": "notes-markdown-v1",
            # ASCII only: a header cannot hold a tag's own letters.
            "X-MetaList-Export-Summary": json.dumps(export.summary, ensure_ascii=True),
            "Cache-Control": "no-store",
        },
    )


# These read a note after checking it is there: one at a time with the writes, so a delete cannot
# land in between (2026-11-14; tests/unit/test_reads_beside_writes.py).
@router.get("/notes/{note_id}/fullscreen")
@serialized_read_route
def note_fullscreen(note_id: str) -> Dict[str, str]:
    _require_note_present(note_id, context="notes.fullscreen")
    return {"html": build_note_fullscreen_markup(note_id)}


@router.get("/notes/{note_id}/floating")
@serialized_read_route
def note_floating_window(note_id: str, revision: str) -> dict[str, object]:
    """A floating window's notes as the list draws them, folded as saved (build_window_state)."""
    current_revision = f"{get_current_sync_uuid()}:{link_title_store.get_revision()}"
    if not note_store.has_note(note_id):
        return {"revision": current_revision, "status": "deleted", "structure": [], "notes": {}}
    if revision == current_revision:
        return {"revision": current_revision, "status": "unchanged", "structure": [], "notes": {}}
    state = build_window_state(window_note_id=note_id, editing_note_id=None)
    return {"revision": current_revision, "status": "ready", "structure": state.structure, "notes": state.payloads}


# A floating window while a note in it is edited (docs/ui/state-handling.md, "Floating note
# windows"): its notes as /floating draws them, the edited one drawn for editing. The view holds the edited note's lock through /notes/view (editingInWindow).
@router.get("/notes/{note_id}/floating/editing")
@serialized_read_route
def note_floating_window_editing(note_id: str, editingNoteId: str) -> dict[str, object]:
    _require_note_present(note_id, context="notes.floating.editing")
    _require_note_present(editingNoteId, context="notes.floating.editing")
    # Moved out from under the window's note meanwhile (another view, or this one): the window
    # no longer shows it.
    if not is_in_window(window_note_id=note_id, note_id=editingNoteId):
        return {"status": "outside", "structure": [], "notes": {}, "editingNoteId": editingNoteId}
    state = build_window_state(window_note_id=note_id, editing_note_id=editingNoteId)
    return {
        "status": "ready", "structure": state.structure, "notes": state.payloads, "editingNoteId": editingNoteId,
        # The edited note's revision, which its saves start from (commit-and-shutdown-protocol.md §3.3).
        "editingNoteRevision": note_revision(editingNoteId),
    }


# A note's revision (commit-and-shutdown-protocol.md §3.3), for a change made without an editor
# (NotesAPI.saveNoteAtCurrentRevision).
@router.get("/notes/{note_id}/revision")
@serialized_read_route
def note_revision_now(note_id: str) -> dict[str, int]:
    _require_note_present(note_id, context="notes.revision")
    return {"revision": note_revision(note_id)}


@router.get("/notes/{note_id}/preview")
@serialized_read_route
def note_preview(note_id: str) -> dict[str, str]:
    """A reference's preview card: the top of the note as the list draws it, a file as
    an embed of it draws it, or nothing for a reference to neither (deleted)."""
    if note_store.has_note(note_id):
        return {"status": "ready", "html": build_note_preview_markup(note_id)}
    if file_registry.has_file(note_id):
        return {"status": "ready", "html": build_file_preview_markup(note_id)}
    return {"status": "deleted", "html": ""}


@router.get("/notes/{note_id}/backlinks")
@serialized_read_route
def backlinks(request: Request, note_id: str) -> Dict[str, object]:
    _require_note_present(note_id, context="notes.backlinks")

    normalized_search = None
    if "search" in request.query_params:
        raw_search = request.query_params["search"]
        if not isinstance(raw_search, str):
            raise TypeError("search query parameter must be a string")
        normalized_search = raw_search
    if normalized_search == "":
        normalized_search = None

    source_note_ids = None
    if normalized_search is not None:
        search_scope = resolve_search_scope(
            search=normalized_search,
            editing_note_id=None,
            sort_mode="normal",
            date_filter=None,
            ordered_root_ids=None,
        )
        source_note_ids = search_scope.allowed_note_ids

    backlinks = list_backlinks_for_note(note_id, source_note_ids=source_note_ids)
    return {
        "targetNoteId": note_id,
        "backlinks": backlinks,
    }


@router.get("/notes/{note_id}/outside-referrers")
@serialized_read_route
def outside_referrers(note_id: str) -> Dict[str, object]:
    """How many notes outside this note's subtree reference it or a note in it:
    the references deleting (or cutting) the subtree would break."""
    _require_note_present(note_id, context="notes.outside-referrers")
    return {"noteId": note_id, "count": len(note_store.get_outside_referrer_ids(note_id))}


def _compute_lock_diff(previous: Dict[str, str], current: Dict[str, str]) -> Dict[str, str]:
    diff: Dict[str, str] = {}
    for note_id, owner in current.items():
        if note_id not in previous or previous[note_id] != owner:
            diff[note_id] = owner
    for note_id in previous:
        if note_id not in current:
            diff[note_id] = ""
    return diff


@router.post("/notes/new")
@transactional_route
def create_note_top(request: Request, body: CreateNoteTopRequest):
    return _create_note_top(request, body)


def _create_note_top(request: Request, body: CreateNoteTopRequest) -> dict[str, str]:
    token = _require_bearer_token(request)
    viewport = _require_viewport(body)
    cmd = CmdCreateNote(
        first_visible_note_id=body["first_visible_note_id"],
        search_query=body["search_query"],
        token=token,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/new-sibling/{note_id}")
@transactional_route
def create_sibling(request: Request, note_id: str, body: CreateSiblingRequest):
    return _create_sibling(request, note_id, body)


def _create_sibling(request: Request, note_id: str, body: CreateSiblingRequest) -> dict[str, str]:
    token = _require_bearer_token(request)
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.new-sibling")
    cmd = CmdCreateSibling(
        reference_note_id=note_id,
        search_query=body["search_query"],
        token=token,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/new-child/{note_id}")
@transactional_route
def create_child(request: Request, note_id: str, body: CreateChildRequest):
    return _create_child(request, note_id, body)


def _create_child(request: Request, note_id: str, body: CreateChildRequest) -> dict[str, str]:
    token = _require_bearer_token(request)
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.new-child")
    cmd = CmdCreateChild(
        parent_note_id=note_id,
        search_query=body["search_query"],
        token=token,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


# A new note with the view that opens it for editing (docs/design/differential-view-protocol.md, "A
# change and its view in one request"). Each runs the same code as its own route above, which stays
# for callers that need no view.

@router.post("/notes/new-view")
@transactional_route
def new_top_view(request: Request, body: NewTopNoteViewRequest) -> dict[str, object]:
    note = CreateNoteTopRequest(
        first_visible_note_id=body["first_visible_note_id"],
        search_query=body["search_query"],
        tabId=body["tabId"],
        clientId=body["clientId"],
        undoContext=body["undoContext"],
        viewport=body["viewport"],
    )
    return _new_note_view(request, body, create=lambda: _create_note_top(request, note))


@router.post("/notes/{note_id}/new-sibling-view")
@transactional_route
def new_sibling_view(request: Request, note_id: str, body: NewNoteViewRequest) -> dict[str, object]:
    note = CreateSiblingRequest(
        search_query=body["search_query"],
        tabId=body["tabId"],
        clientId=body["clientId"],
        undoContext=body["undoContext"],
        viewport=body["viewport"],
    )
    return _new_note_view(request, body, create=lambda: _create_sibling(request, note_id, note))


@router.post("/notes/{note_id}/new-child-view")
@transactional_route
def new_child_view(request: Request, note_id: str, body: NewNoteViewRequest) -> dict[str, object]:
    note = CreateChildRequest(
        search_query=body["search_query"],
        tabId=body["tabId"],
        clientId=body["clientId"],
        undoContext=body["undoContext"],
        viewport=body["viewport"],
    )
    return _new_note_view(request, body, create=lambda: _create_child(request, note_id, note))


def _new_note_view(
    request: Request, body: NewNoteViewRequest, *, create: Callable[[], Mapping[str, str]],
) -> dict[str, object]:
    """Make a note, credit it when it was made from a note being edited, then build the originating
    tab's next view with the new note open for editing, all in the request's one transaction. The
    answer is the view's, with the new note's id."""
    if "searchInput" in body:
        raise InputRejected("Adding a note cannot change the search.")
    before = note_store.revision
    note_id = create()["id"]
    credited = False
    if body["recordInteraction"]:
        credited = record_note_interaction(
            note_id=note_id,
            interaction_type="edit",
            token=_require_bearer_token(request),
            interacted_on=current_local_date(),
        )
    opened = body.copy()
    opened["editingNoteId"] = note_id
    return {**_view_snapshot(opened), "id": note_id, "credited": credited, "beforeChangeRevision": before}


@router.put("/notes/{note_id}/save")
@transactional_route
def save_note(request: Request, note_id: str, body: SaveNoteRequest):
    client_id = body["clientId"]
    content = body["content"]
    tags = body["tags"]
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    _require_note_present(note_id, context="notes.save")
    cmd = CmdUpdateContent(
        note_id=note_id,
        content=content,
        tags=tags,
        base_revision=body["baseRevision"],
        edit_pass=body["editPass"],
        token=token,
        client_id=client_id,
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/add-selected-text-tag")
@transactional_route
def add_selected_text_tag(request: Request, note_id: str, body: AddSelectedTextTagRequest):
    selected_text = body["selectedText"]
    if not isinstance(selected_text, str):
        raise TypeError("selectedText must be a string")

    token = _require_bearer_token(request)
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.add-selected-text-tag")
    previous_revision = note_revision(note_id)
    command = CmdAddSelectedTextTag(
        note_id=note_id,
        selected_text=selected_text,
        token=token,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    capture = CapturedExceptionContext(SelectedTextTagValidationError, boundary='app/api/routes/notes.py:add_selected_text_tag:capture')
    response = None
    with capture:
        response = command.execute()
    if capture.captured_exception is not None:
        exc = capture.captured_exception
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=str(exc)) from exc
    if response is None:
        raise RuntimeError("CmdAddSelectedTextTag returned no response")
    return {**response, "previousRevision": previous_revision, "revision": note_revision(note_id)}


def _execute_tag_proposal_mutation(*, command: QueryCommand) -> Dict[str, object]:
    return command.execute()


@router.post("/notes/{note_id}/tag-proposals/accept")
@transactional_route
def accept_tag_proposal(request: Request, note_id: str, body: AcceptTagProposalRequest):
    proposal = body["proposal"]
    if not isinstance(proposal, str) or proposal == "":
        raise TypeError("proposal must be a non-empty string")
    token = _require_bearer_token(request)
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.tag-proposals.accept")
    previous_revision = note_revision(note_id)
    response = _execute_tag_proposal_mutation(
        command=CmdAcceptTagProposal(
            note_id=note_id,
            proposal=proposal,
            token=token,
            client_id=body["clientId"],
            undo_context=body["undoContext"],
            viewport=viewport,
        )
    )
    return {**response, "previousRevision": previous_revision, "revision": note_revision(note_id)}


@router.post("/notes/{note_id}/tag-proposals/add")
@transactional_route
def add_tag_proposals(request: Request, note_id: str, body: AddTagProposalsRequest):
    token = _require_bearer_token(request)
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.tag-proposals.add")
    return _execute_tag_proposal_mutation(
        command=CmdAddTagProposals(
            note_id=note_id,
            proposals={target_id: tuple(tags) for target_id, tags in body["proposals"].items()},
            token=token,
            client_id=body["clientId"],
            undo_context=body["undoContext"],
            viewport=viewport,
        )
    )


def _view_note_ids(body: ViewScope) -> frozenset[str]:
    """The notes a tab's view shows (as /notes/view resolves them): what a robot count counts, and
    what ranks first in the `[[` suggestions."""
    return _resolved_view(body).allowed_note_ids


def _resolved_view(body: ViewScope) -> ResolvedViewScope:
    return resolve_view_scope_membership(
        search=body["search"],
        sort_mode=_resolve_tab_sort_mode(body["tabId"]),
        date_filter=_resolve_tab_date_filter(body["tabId"]),
        file_filter=_resolve_tab_file_filter(body["tabId"]),
        is_untagged_view=body["isUntaggedView"],
    )


@router.post("/notes/view/delete-count")
@transactional_route
def count_notes_to_delete_in_view(body: CountNotesInViewRequest) -> dict[str, object]:
    deletion = notes_to_delete(_resolved_view(body))
    files = files_of_notes_to_delete(deletion.top_note_ids, client_id=body["clientId"])
    return {
        "noteCount": deletion.note_count, "isWholeVault": deletion.is_whole_vault,
        "fileCount": files.count, "fileBytes": files.size_bytes,
    }


@router.post("/notes/view/delete")
@transactional_route
def delete_notes_in_view(body: DeleteNotesInViewRequest) -> dict[str, object]:
    _require_viewport(body)
    return CmdDeleteNotesInView(
        scope=_resolved_view(body),
        expected_note_count=body["expectedNoteCount"],
        client_id=body["clientId"],
        undo_context=body["undoContext"],
    ).execute()


# Tag Notes in View… (app/usecases/tag_notes_in_view.py). Adding suggests the vault's tags, as
# the tag bar does; removing, the tags the notes it would touch carry.
# Both work out the view and then read its notes' tags: one at a time with the writes.
@router.post("/notes/view/tag-suggestions")
@read_only_route
@serialized_read_route
def tag_notes_in_view_suggestions(body: TagNotesInViewSuggestionsRequest) -> dict[str, object]:
    if body["action"] == ADD:
        suggestions = search_index.suggest_tag_completions(query=body["prefix"], limit=MAX_TAG_SUGGESTIONS, by_family=True)
        return {"suggestions": suggestions}
    return {"suggestions": tags_to_remove_in_view(_resolved_view(body), prefix=body["prefix"], limit=MAX_TAG_SUGGESTIONS)}


@router.post("/notes/view/tag-count")
@read_only_route
@serialized_read_route
def count_tag_notes_in_view(body: CountTagNotesInViewRequest) -> dict[str, object]:
    require_plain_tag(body["tag"])
    return {"noteCount": len(tag_changes_in_view(_resolved_view(body), action=body["action"], tag=body["tag"]))}


@router.post("/notes/view/tag")
@transactional_route
def tag_notes_in_view(request: Request, body: TagNotesInViewRequest) -> dict[str, object]:
    return CmdTagNotesInView(
        scope=_resolved_view(body), action=body["action"], tag=body["tag"],
        expected_note_count=body["expectedNoteCount"], token=_require_bearer_token(request),
        client_id=body["clientId"], undo_context=body["undoContext"], viewport=_require_viewport(body),
    ).execute()


# Replace Text (Global)… (app/usecases/replace_text.py): the count reads every note's text, one
# at a time with the writes.
@router.post("/notes/replace-text-count")
@read_only_route
@serialized_read_route
def count_replace_text(body: CountReplaceTextRequest) -> dict[str, object]:
    replacement = replacement_from_input(find_text=body["findText"], replace_with=body["replaceWith"])
    count = count_replacements(counted_changes(replacement))
    return {"noteCount": count.note_count, "matchCount": count.match_count}


@router.post("/notes/replace-text")
@transactional_route
def replace_text(request: Request, body: ReplaceTextRequest) -> dict[str, object]:
    return CmdReplaceText(
        replacement=replacement_from_input(find_text=body["findText"], replace_with=body["replaceWith"]),
        expected_note_count=body["expectedNoteCount"], token=_require_bearer_token(request),
        client_id=body["clientId"], undo_context=body["undoContext"], viewport=_require_viewport(body),
    ).execute()


# Password Audit (docs/ui/password-audit.md): every password checked; what it answers
# names notes, never a password. The leak check asks Have I Been Pwned with hash prefixes only.
@router.post("/notes/password-audit")
@read_only_route
def password_audit(body: PasswordAuditRequest) -> dict[str, object]:
    with httpx.Client() as client:
        return audit_passwords(weak_below=body["weakBelow"], check_leaks=body["checkLeaks"],
                               fresh=body["fresh"], now=datetime.now(timezone.utc), client=client)


# The audit reminder shows only when the vault holds a password.
@router.get("/notes/password-count")
@one_step_read_route
def password_count() -> dict[str, object]:
    return {"passwordCount": count_passwords()}


@router.post("/notes/{note_id}/password-replace")
@transactional_route
def replace_password(note_id: str, request: Request, body: ReplacePasswordRequest) -> dict[str, object]:
    _require_note_present(note_id, context="notes.password-replace")
    return CmdReplacePassword(
        note_id=note_id, kind=body["kind"], region_index=body["regionIndex"], fingerprint=body["fingerprint"],
        password_id=body["passwordId"], new_password=body["newPassword"], on=viewer_today(), token=_require_bearer_token(request),
        client_id=body["clientId"], undo_context=body["undoContext"], viewport=_require_viewport(body),
    ).execute()


@router.post("/notes/{note_id}/tag-proposals/open")
@transactional_route
def open_to_tag_proposals(note_id: str, body: OpenToTagProposalsRequest):
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.tag-proposals.open")
    return CmdOpenToTagProposals(
        note_id=note_id,
        scope_note_ids=_view_note_ids(body),
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    ).execute()


@router.post("/notes/{note_id}/tag-proposals/resolve-all")
@transactional_route
def resolve_robot_tag_proposals(request: Request, note_id: str, body: ResolveRobotProposalsRequest):
    token = _require_bearer_token(request)
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.tag-proposals.resolve-all")
    return _execute_tag_proposal_mutation(
        command=CmdResolveRobotProposals(
            note_id=note_id,
            action=body["action"],
            includes_hidden_children=body["includesHiddenChildren"],
            scope_note_ids=_view_note_ids(body),
            token=token,
            client_id=body["clientId"],
            undo_context=body["undoContext"],
            viewport=viewport,
        )
    )


@router.post("/notes/{note_id}/tag-proposals/reject")
@transactional_route
def reject_tag_proposal(request: Request, note_id: str, body: RejectTagProposalRequest):
    proposal = body["proposal"]
    if not isinstance(proposal, str) or proposal == "":
        raise TypeError("proposal must be a non-empty string")
    token = _require_bearer_token(request)
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.tag-proposals.reject")
    return _execute_tag_proposal_mutation(
        command=CmdRejectTagProposal(
            note_id=note_id,
            proposal=proposal,
            token=token,
            client_id=body["clientId"],
            undo_context=body["undoContext"],
            viewport=viewport,
        )
    )


@router.post("/notes/{note_id}/split")
@transactional_route
def split_note(request: Request, note_id: str, body: SplitNoteRequest):
    client_id = body["clientId"]
    segments = body["segments"]
    tags = body["tags"]
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    _require_note_present(note_id, context="notes.split")
    cmd = CmdSplitNote(
        note_id=note_id,
        segments=segments,
        tags=tags,
        token=token,
        client_id=client_id,
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/toggle-todo")
@transactional_route
def toggle_todo_done(request: Request, note_id: str, body: ToggleTodoDoneRequest):
    client_id = body["clientId"]
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    _require_note_present(note_id, context="notes.toggle-todo")
    cmd = CmdToggleTodoDone(
        note_id=note_id,
        token=token,
        client_id=client_id,
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/toggle-markdown-task")
@transactional_route
def toggle_markdown_task(request: Request, note_id: str, body: ToggleMarkdownTaskRequest):
    client_id = body["clientId"]
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    _require_note_present(note_id, context="notes.toggle-markdown-task")
    cmd = CmdToggleMarkdownTask(
        note_id=note_id,
        task_index=body["taskIndex"],
        is_ticked=body["isTicked"],
        token=token,
        client_id=client_id,
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/toggle-markdown-callout")
@transactional_route
def toggle_markdown_callout(request: Request, note_id: str, body: ToggleMarkdownCalloutRequest):
    client_id = body["clientId"]
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    _require_note_present(note_id, context="notes.toggle-markdown-callout")
    cmd = CmdToggleMarkdownCallout(
        note_id=note_id,
        callout_index=body["calloutIndex"],
        is_open=body["isOpen"],
        token=token,
        client_id=client_id,
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/toggle-markdown-fold")
@transactional_route
def toggle_markdown_fold(request: Request, note_id: str, body: ToggleMarkdownFoldRequest):
    client_id = body["clientId"]
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    _require_note_present(note_id, context="notes.toggle-markdown-fold")
    cmd = CmdToggleMarkdownFold(
        note_id=note_id,
        fold_index=body["foldIndex"],
        is_open=body["isOpen"],
        token=token,
        client_id=client_id,
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/unformat")
@transactional_route
def unformat_note_content(request: Request, note_id: str, body: UnformatNoteContentRequest):
    client_id = body["clientId"]
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    _require_note_present(note_id, context="notes.unformat")
    cmd = CmdUnformatContent(
        note_id=note_id,
        token=token,
        client_id=client_id,
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/convert-file-to-note")
@transactional_route
def convert_file_to_note(request: Request, note_id: str, body: ConvertFileToNoteRequest):
    """A text or Markdown file's card in this note becomes the file's text (Convert to Note)."""
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    _require_note_present(note_id, context="notes.convert-file-to-note")
    cmd = CmdConvertFileToNote(
        note_id=note_id,
        file_id=body["fileId"],
        occurrence_index=body["occurrenceIndex"],
        token=token,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/resize-image")
@transactional_route
def resize_note_image(request: Request, note_id: str, body: ResizeNoteImageRequest):
    client_id = body["clientId"]
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    _require_note_present(note_id, context="notes.resize-image")
    previous_revision = note_revision(note_id)
    cmd = CmdResizeImage(
        note_id=note_id,
        source_kind=body["sourceKind"],
        occurrence_index=body["occurrenceIndex"],
        action=body["action"],
        token=token,
        client_id=client_id,
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    response = cmd.execute()
    return {**response, "previousRevision": previous_revision, "revision": note_revision(note_id)}


# The size each inline image shows at in the editor, for unsaved text and tags:
# what the view would render (a display-only zoom; nothing is saved).
@router.post("/notes/{note_id}/editing-image-sizes")
@transactional_route
def editing_image_sizes(request: Request, note_id: str, body: EditingImageSizesRequest) -> Dict[str, object]:
    _require_bearer_token(request)
    _require_note_present(note_id, context="notes.editing-image-sizes")
    return {"factors": editing_image_size_factors(content_html=body["content"], tags=body["tags"])}


@router.post("/notes/{note_id}/run-shell")
@transactional_route
def run_shell_endpoint(request: Request, note_id: str, body: RunShellEndpointRequest) -> Dict[str, object]:
    _require_loopback_shell_request(request)
    _require_note_present(note_id, context="notes.run-shell")
    timeout_seconds = body["timeoutSeconds"]
    cmd = CmdRunShellStart(
        note_id=note_id,
        timeout_seconds=timeout_seconds,
    )
    return cmd.execute()


@router.get("/notes/{note_id}/run-shell/{run_id}")
@one_step_read_route
def run_shell_status_endpoint(request: Request, note_id: str, run_id: str) -> Dict[str, object]:
    _require_loopback_shell_request(request)
    cmd = CmdRunShellStatus(note_id=note_id, run_id=run_id)
    return cmd.execute()


@router.post("/notes/{note_id}/move")
@transactional_route
def move_note_endpoint(note_id: str, body: MoveNoteEndpointRequest):
    return _move_note(note_id, body)


def _move_note(note_id: str, body: MoveNoteEndpointRequest) -> dict[str, str]:
    """Move a note before or after a sibling, under the same parent or a new one."""
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.move")
    tab_id = body["tab_id"]
    _block_root_reorder_when_sorted(
        note_id,
        tab_id=tab_id,
        new_parent_id=body["new_parent_id"],
    )
    _require_note_present(body["sibling_id"], context="notes.move.sibling")
    if body["new_parent_id"] is not None:
        _require_note_present(body["new_parent_id"], context="notes.move.parent")
    cmd = CmdMove(
        note_id=note_id,
        sibling_id=body["sibling_id"],
        position=body["position"],
        new_parent_id=body["new_parent_id"],
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/move-to-top")
@transactional_route
def move_note_to_top_endpoint(note_id: str, body: MoveNoteToTopEndpointRequest):
    return _move_note_to_edge(note_id, body, command_class=CmdMoveToTop, context="notes.move-to-top")


@router.post("/notes/{note_id}/move-to-bottom")
@transactional_route
def move_note_to_bottom_endpoint(note_id: str, body: MoveNoteToBottomEndpointRequest):
    return _move_note_to_edge(note_id, body, command_class=CmdMoveToBottom, context="notes.move-to-bottom")


def _move_note_to_edge(note_id: str, body: MoveNoteToTopEndpointRequest, *, command_class: type, context: str):
    """Move a note to the top or bottom of its siblings (of the view's roots for a root)."""
    viewport = _require_viewport(body)
    _require_note_present(note_id, context=context)

    search_query = body["search_query"]
    normalized_search: str | None = search_query
    if isinstance(normalized_search, str) and normalized_search == "":
        normalized_search = None
    if normalized_search is not None and not isinstance(normalized_search, str):
        raise TypeError("search_query must be a string or null")

    tab_id = body["tab_id"]
    _block_root_reorder_when_sorted(
        note_id,
        tab_id=tab_id,
        new_parent_id=None,
    )

    cmd = command_class(
        note_id=note_id,
        search_query=normalized_search,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/indent")
@transactional_route
def indent_note_endpoint(note_id: str, body: IndentNoteEndpointRequest):
    return _indent_note(note_id, body)


def _indent_note(note_id: str, body: IndentNoteEndpointRequest) -> dict[str, str]:
    """Make a note the last child of the note shown above it."""
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.indent")
    visible_prev_id = body["visible_prev_id"]
    if visible_prev_id is None:
        raise TypeError("visible_prev_id must be a non-empty string")
    cmd = CmdIndent(
        note_id=note_id,
        visible_prev_id=visible_prev_id,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/outdent")
@transactional_route
def outdent_note_endpoint(request: Request, note_id: str, body: OutdentNoteEndpointRequest):
    return _outdent_note(request, note_id, body)


def _outdent_note(request: Request, note_id: str, body: OutdentNoteEndpointRequest) -> dict[str, str]:
    """Move a note out of its parent, to directly after it."""
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    _require_note_present(note_id, context="notes.outdent")
    cmd = CmdOutdent(
        note_id=note_id,
        search_query=body["search_query"],
        token=token,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/toggle-view")
@transactional_route
@works_in_read_only_vault
def toggle_view(request: Request, note_id: str, body: ToggleViewRequest) -> dict[str, object]:
    """Apply a specific fold state and build the originating tab's next view in the same turn."""
    if "searchInput" in body:
        raise InputRejected("Folding a note cannot change the search.")
    _require_note_present(note_id, context="notes.toggle-view")
    before = note_store.revision
    command: type[CmdCollapse] | type[CmdExpand]
    if body["collapsed"]:
        command = CmdCollapse
    else:
        command = CmdExpand
    command(
        note_id=note_id,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=_require_viewport(body),
    ).execute()
    credited = False
    if not body["collapsed"] and body["recordInteraction"]:
        credited = record_note_interaction(
            note_id=note_id,
            interaction_type="expand",
            token=_require_bearer_token(request),
            interacted_on=current_local_date(),
        )
    return {**_view_snapshot(body), "credited": credited, "beforeChangeRevision": before}


# What a move, indent or outdent answers (app/usecases/move.py and its neighbours).
_STATUS_MOVED = "moved"
_STRUCTURAL_CHANGE_STATUSES = frozenset({_STATUS_MOVED, "noop"})


# A move, indent or outdent with its view (docs/design/differential-view-protocol.md, "A change and
# its view in one request"). Each runs the same code as its own route above, which stays for callers
# that need no view.

@router.post("/notes/{note_id}/move-view")
@transactional_route
def move_view(request: Request, note_id: str, body: MoveViewRequest) -> dict[str, object]:
    move = MoveNoteEndpointRequest(
        tab_id=body["tabId"],
        new_parent_id=body["new_parent_id"],
        sibling_id=body["sibling_id"],
        position=body["position"],
        clientId=body["clientId"],
        undoContext=body["undoContext"],
        viewport=body["viewport"],
    )
    return _structural_change_view(request, note_id, body, interaction_type="move", change=lambda: _move_note(note_id, move))


@router.post("/notes/{note_id}/move-to-top-view")
@transactional_route
def move_to_top_view(request: Request, note_id: str, body: MoveToEdgeViewRequest) -> dict[str, object]:
    return _move_to_edge_view(request, note_id, body, command_class=CmdMoveToTop, context="notes.move-to-top-view")


@router.post("/notes/{note_id}/move-to-bottom-view")
@transactional_route
def move_to_bottom_view(request: Request, note_id: str, body: MoveToEdgeViewRequest) -> dict[str, object]:
    return _move_to_edge_view(request, note_id, body, command_class=CmdMoveToBottom, context="notes.move-to-bottom-view")


def _move_to_edge_view(
    request: Request, note_id: str, body: MoveToEdgeViewRequest, *, command_class: type, context: str,
) -> dict[str, object]:
    move = MoveNoteToTopEndpointRequest(
        search_query=body["search_query"],
        tab_id=body["tabId"],
        clientId=body["clientId"],
        undoContext=body["undoContext"],
        viewport=body["viewport"],
    )
    return _structural_change_view(
        request, note_id, body, interaction_type="move",
        change=lambda: _move_note_to_edge(note_id, move, command_class=command_class, context=context),
    )


@router.post("/notes/{note_id}/indent-view")
@transactional_route
def indent_view(request: Request, note_id: str, body: IndentViewRequest) -> dict[str, object]:
    indent = IndentNoteEndpointRequest(
        visible_prev_id=body["visible_prev_id"],
        clientId=body["clientId"],
        undoContext=body["undoContext"],
        viewport=body["viewport"],
    )
    return _structural_change_view(request, note_id, body, interaction_type="indent", change=lambda: _indent_note(note_id, indent))


@router.post("/notes/{note_id}/outdent-view")
@transactional_route
def outdent_view(request: Request, note_id: str, body: OutdentViewRequest) -> dict[str, object]:
    outdent = OutdentNoteEndpointRequest(
        search_query=body["search_query"],
        clientId=body["clientId"],
        undoContext=body["undoContext"],
        viewport=body["viewport"],
    )
    return _structural_change_view(
        request, note_id, body, interaction_type="outdent", change=lambda: _outdent_note(request, note_id, outdent),
    )


def _structural_change_view(
    request: Request,
    note_id: str,
    body: ChangeViewRequest,
    *,
    interaction_type: str,
    change: Callable[[], Mapping[str, object]],
) -> dict[str, object]:
    """Run a move, indent or outdent, credit it when it moved the note, then build the originating
    tab's next view, all in the request's one transaction. The answer is the view's, with the
    change's status ('moved' or 'noop'), whether it was credited, and the notes revision directly
    before the change."""
    if "searchInput" in body:
        raise InputRejected("Moving a note cannot change the search.")
    before = note_store.revision
    status = change()["status"]
    if status not in _STRUCTURAL_CHANGE_STATUSES:
        raise ValueError(f"Unknown structural change status: {status}")
    credited = False
    if status == _STATUS_MOVED and body["recordInteraction"]:
        credited = record_note_interaction(
            note_id=note_id,
            interaction_type=interaction_type,
            token=_require_bearer_token(request),
            interacted_on=current_local_date(),
        )
    return {**_view_snapshot(body), "status": status, "credited": credited, "beforeChangeRevision": before}


@router.post("/notes/{note_id}/collapse")
@transactional_route
@works_in_read_only_vault
def collapse_endpoint(note_id: str, body: CollapseEndpointRequest):
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.collapse")
    cmd = CmdCollapse(note_id=note_id, client_id=body["clientId"], undo_context=body["undoContext"], viewport=viewport)
    return cmd.execute()


@router.post("/notes/{note_id}/expand")
@transactional_route
@works_in_read_only_vault
def expand_endpoint(note_id: str, body: ExpandEndpointRequest):
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.expand")
    cmd = CmdExpand(note_id=note_id, client_id=body["clientId"], undo_context=body["undoContext"], viewport=viewport)
    return cmd.execute()


@router.post("/notes/set-collapsed-bulk")
@transactional_route
@works_in_read_only_vault
def set_collapsed_bulk_endpoint(body: SetCollapsedBulkEndpointRequest):
    viewport = _require_viewport(body)
    note_ids = body["note_ids"]
    collapsed = body["collapsed"]

    if not isinstance(note_ids, list) or len(note_ids) == 0:
        raise TypeError("note_ids must be a non-empty list")
    if not isinstance(collapsed, bool):
        raise TypeError("collapsed must be a bool")

    for note_id in note_ids:
        if not isinstance(note_id, str) or not note_id:
            raise TypeError("note_ids must be non-empty strings")
        _require_note_present(note_id, context="notes.set_collapsed_bulk")

    cmd = CmdSetCollapseBulk(
        note_ids=note_ids,
        collapsed=collapsed,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/set-collapsed-in-context")
@transactional_route
@works_in_read_only_vault
def set_collapsed_in_context_endpoint(body: SetCollapsedInContextEndpointRequest):
    viewport = _require_viewport(body)
    search_query = body["search_query"]
    collapsed = body["collapsed"]
    recursive = body["recursive"]

    if not isinstance(collapsed, bool):
        raise TypeError("collapsed must be a bool")
    if not isinstance(recursive, bool):
        raise TypeError("recursive must be a bool")

    normalized_search: str | None = search_query
    if isinstance(normalized_search, str) and normalized_search == "":
        normalized_search = None

    if normalized_search is not None and not isinstance(normalized_search, str):
        raise TypeError("search_query must be a string or null")

    cmd = CmdSetCollapseInContext(
        search_query=normalized_search,
        collapsed=collapsed,
        recursive=recursive,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/{note_id}/set-collapsed-subtree")
@transactional_route
@works_in_read_only_vault
def set_collapsed_subtree_endpoint(note_id: str, body: SetCollapsedSubtreeEndpointRequest):
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.set_collapsed_subtree")
    collapsed = body["collapsed"]
    if not isinstance(collapsed, bool):
        raise TypeError("collapsed must be a bool")
    cmd = CmdSetCollapseSubtree(
        note_id=note_id,
        collapsed=collapsed,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/prioritize")
@transactional_route
def prioritize_in_view_endpoint(body: PrioritizeInViewEndpointRequest):
    viewport = _require_viewport(body)
    tag = body["tag"]
    direction = body["direction"]
    search_query = body["search_query"]
    tab_id = body["tab_id"]

    if not isinstance(tag, str):
        raise TypeError("tag must be a string")
    if not isinstance(direction, str):
        raise TypeError("direction must be a string")

    normalized_search: str | None = search_query
    if isinstance(normalized_search, str) and normalized_search == "":
        normalized_search = None
    if normalized_search is not None and not isinstance(normalized_search, str):
        raise TypeError("search_query must be a string or null")
    _block_root_prioritization_when_sorted(tab_id=tab_id)

    cmd = CmdPrioritize(
        tag=tag,
        direction=direction,
        search_query=normalized_search,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/alphabetize-root-notes")
@transactional_route
def alphabetize_root_notes_endpoint(body: AlphabetizeRootNotesEndpointRequest):
    viewport = _require_viewport(body)
    direction = body["direction"]
    search_query = body["search_query"]
    tab_id = body["tab_id"]

    if not isinstance(direction, str):
        raise TypeError("direction must be a string")

    normalized_search: str | None = search_query
    if isinstance(normalized_search, str) and normalized_search == "":
        normalized_search = None
    if normalized_search is not None and not isinstance(normalized_search, str):
        raise TypeError("search_query must be a string or null")
    _block_root_prioritization_when_sorted(tab_id=tab_id)

    cmd = CmdAlphabetizeRootNotes(
        direction=direction,
        search_query=normalized_search,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/reset-updated-at-to-created-at")
@transactional_route
def reset_updated_at_to_created_at_endpoint(body: ResetUpdatedAtToCreatedAtEndpointRequest):
    viewport = _require_viewport(body)
    search_query = body["search_query"]

    normalized_search: str | None = search_query
    if isinstance(normalized_search, str) and normalized_search == "":
        normalized_search = None
    if normalized_search is not None and not isinstance(normalized_search, str):
        raise TypeError("search_query must be a string or null")

    cmd = CmdResetUpdatedAtToCreatedAt(
        search_query=normalized_search,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.delete("/notes/{note_id}")
@transactional_route
def delete_note(note_id: str, body: DeleteNoteRequest):
    return _delete_note(note_id, body)


@router.post("/notes/{note_id}/delete-view")
@transactional_route
def delete_view(note_id: str, body: DeleteViewRequest) -> dict[str, object]:
    """Delete a note with everything under it, then build the originating tab's next view, in the
    request's one transaction (docs/design/differential-view-protocol.md, "A change and its view in
    one request")."""
    if "searchInput" in body:
        raise InputRejected("Deleting a note cannot change the search.")
    before = note_store.revision
    _delete_note(note_id, DeleteNoteRequest(
        clientId=body["clientId"], undoContext=body["undoContext"], viewport=body["viewport"],
    ))
    return {**_view_snapshot(body), "beforeChangeRevision": before}


def _delete_note(note_id: str, body: DeleteNoteRequest) -> dict[str, str]:
    viewport = _require_viewport(body)
    _require_note_present(note_id, context="notes.delete")
    return CmdDeleteSubtree(
        note_id=note_id, client_id=body["clientId"], undo_context=body["undoContext"], viewport=viewport,
    ).execute()


@router.post("/notes/{note_id}/copy")
@transactional_route
@works_in_read_only_vault
def copy_note_endpoint(request: Request, note_id: str, body: CopyNoteEndpointRequest):
    token = _require_bearer_token(request)
    result = CmdCopyNote(note_id=note_id, client_id=body["clientId"]).execute()
    remember_copied_note(note_id=note_id, token=token)
    return result


@router.post("/notes/paste-sibling/{target_note_id}")
@transactional_route
def paste_sibling_endpoint(request: Request, target_note_id: str, body: PasteSiblingEndpointRequest):
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    search_query = body["search_query"]
    cmd = CmdPasteSibling(
        target_note_id=target_note_id,
        search_query=search_query,
        token=token,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


@router.post("/notes/paste-check-top")
@transactional_route
def paste_check_top_endpoint(body: PasteAtTopCheckRequest) -> Dict[str, str]:
    """Paste Note at Top makes an empty note at the top, then pastes into it: a paste the
    search would leave out is refused here first, so no empty note is left behind."""
    require_paste_at_top_shows_in_search(client_id=body["clientId"], search_query=body["search_query"])
    return {"status": "ok"}


@router.post("/notes/paste-child/{target_note_id}")
@transactional_route
def paste_child_endpoint(request: Request, target_note_id: str, body: PasteChildEndpointRequest):
    viewport = _require_viewport(body)
    token = _require_bearer_token(request)
    search_query = body["search_query"]
    cmd = CmdPasteChild(
        target_note_id=target_note_id,
        search_query=search_query,
        token=token,
        client_id=body["clientId"],
        undo_context=body["undoContext"],
        viewport=viewport,
    )
    return cmd.execute()


def _require_viewport(body: Mapping[str, object]) -> dict:
    viewport = body["viewport"]
    if not isinstance(viewport, dict):
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="viewport is required")
    return viewport


def _require_bearer_token(request: Request) -> str:
    return require_request_auth_token(request)


@router.post("/notes/undo")
@transactional_route
def undo_endpoint(request: Request, client_id: str, undoContext: str):
    token = _require_bearer_token(request)
    return CmdUndo(client_id=client_id, token=token, undo_context=undoContext).execute()


@router.post("/notes/redo")
@transactional_route
def redo_endpoint(request: Request, client_id: str, undoContext: str):
    token = _require_bearer_token(request)
    return CmdRedo(client_id=client_id, token=token, undo_context=undoContext).execute()
