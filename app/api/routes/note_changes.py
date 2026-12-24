"""Everything one action changes, and the list after it, in one request (docs/design/
differential-view-protocol.md, "Changes and their view in one request").

Leaving a note, ticking a box or undoing used to send a save, a change, its search credit and the
list one after the other, each waiting for the one before: four times the connection's delay on a
hosted MetaList. Here the page sends what it changes as a list. Each change runs the same code as
its own route in notes.py, which stays for callers that need no list, in the order sent and in the
request's one transaction; then the originating tab's next view is built once."""

from __future__ import annotations

from collections.abc import Callable, Mapping
from dataclasses import dataclass
from http import HTTPStatus
import inspect
import time
import uuid

from fastapi import APIRouter, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from pydantic import TypeAdapter, ValidationError

from app.api.note_requests import (
    ChangesViewRequest,
    CreateNoteTopRequest,
    CreditRequest,
    HistoryStepRequest,
    NewNoteWithTextRequest,
    NoteChange,
    SaveNoteRequest,
    TagInteractionsRequest,
)
from app.api.routes import notes
from app.api.transactions import is_open_in_read_only_vault, transactional_route, works_in_read_only_vault
from app.db.session import request_progress
from app.services import applied_changes, safe_log
from app.services.exception_capture import CapturedExceptionContext
from app.services.input_errors import InputRejected
from app.services.note_store import store as note_store
from app.services.sync import get_current_sync_uuid
from app.services.vault_access import refuse_change_when_read_only
from app.utils.time_units import MS_PER_SECOND

router = APIRouter()

# What a move, indent or outdent answers (app/usecases/move.py and its neighbours), and the
# credits given only for one that moved the note.
_STATUS_MOVED = "moved"
_CREDITS_FOR_MOVING = frozenset({"move", "indent", "outdent"})
_HISTORY_STEP_DONE = "success"
# An undone note is gone, and so is one whose deletion is done again: the page stops editing.
_REMOVES_WHAT_IS_EDITED = {
    "undo": frozenset({"create_note", "paste_subtree"}),
    "redo": frozenset({"delete_subtree"}),
}
# What these answer when there was nothing for them to do: nothing to undo, nothing copied, no
# formatting left to remove, the list in that order already, no tag suggestion left.
_NOTHING_TO_DO = {
    "undo": "noop",
    "redo": "noop",
    "unformat": "noop",
    "paste-sibling": "clipboard_empty",
    "paste-child": "clipboard_empty",
    "prioritize": "noop",
    "alphabetize": "noop",
    "reset-updated": "noop",
    "open-proposals": "unchanged",
    "propose-tags": "unchanged",
    "resolve-proposals": "unchanged",
}

Outcome = dict[str, object]


@dataclass(frozen=True)
class _ChangeKind:
    """How one kind of change runs: its route's own code, and the model of the fields it takes."""

    run: Callable[..., Mapping[str, object]]
    body_parameter: str
    note_parameter: str
    takes_request: bool
    fields_model: TypeAdapter
    works_read_only: bool


def _change_kind(route: Callable[..., Mapping[str, object]]) -> _ChangeKind:
    """A route's code without its own transaction: a request (or none), the note it is about (or
    none) and its body, told apart by their types."""
    run = inspect.unwrap(route)
    if inspect.iscoroutinefunction(run):
        raise TypeError(f"{route.__name__} waits for something, so it cannot run among other changes")
    note_parameters: list[str] = []
    bodies: list[tuple[str, object]] = []
    takes_request = False
    for parameter in inspect.signature(route, eval_str=True).parameters.values():
        if parameter.annotation is Request:
            takes_request = True
        elif parameter.annotation is str:
            note_parameters.append(parameter.name)
        else:
            bodies.append((parameter.name, parameter.annotation))
    if len(bodies) != 1 or len(note_parameters) > 1:
        raise TypeError(f"{route.__name__} must take one body and at most one note id")
    note_parameter = ""
    if note_parameters:
        note_parameter = note_parameters[0]
    body_parameter, body_type = bodies[0]
    return _ChangeKind(
        run=run,
        body_parameter=body_parameter,
        note_parameter=note_parameter,
        takes_request=takes_request,
        fields_model=TypeAdapter(body_type),
        works_read_only=is_open_in_read_only_vault(route),
    )


def _undo(request: Request, body: HistoryStepRequest) -> Mapping[str, object]:
    return inspect.unwrap(notes.undo_endpoint)(request, body["clientId"], body["undoContext"])


def _redo(request: Request, body: HistoryStepRequest) -> Mapping[str, object]:
    return inspect.unwrap(notes.redo_endpoint)(request, body["clientId"], body["undoContext"])


def _new_with_text(request: Request, body: NewNoteWithTextRequest) -> Mapping[str, object]:
    made = inspect.unwrap(notes.create_note_top)(request, CreateNoteTopRequest(
        first_visible_note_id=None, search_query=body["search_query"], tabId=body["tabId"],
        clientId=body["clientId"], undoContext=body["undoContext"], viewport=body["viewport"],
    ))
    note_id = str(made["id"])
    tags = " ".join(part for part in (note_store.get_note(note_id).tags, body["tags"]) if part.strip() != "")
    saved = inspect.unwrap(notes.save_note)(request, note_id, SaveNoteRequest(
        content=body["content"], tags=tags, baseRevision=made["revision"], editPass=str(uuid.uuid4()),
        clientId=body["clientId"], undoContext=body["undoContext"], viewport=body["viewport"],
    ))
    return {**made, "revision": saved["revision"]}


CREDIT = "credit"

_CHANGE_KINDS: dict[str, _ChangeKind] = {
    "save": _change_kind(notes.save_note),
    "collapse": _change_kind(notes.collapse_endpoint),
    "expand": _change_kind(notes.expand_endpoint),
    "collapse-many": _change_kind(notes.set_collapsed_bulk_endpoint),
    "collapse-view": _change_kind(notes.set_collapsed_in_context_endpoint),
    "collapse-subtree": _change_kind(notes.set_collapsed_subtree_endpoint),
    "move": _change_kind(notes.move_note_endpoint),
    "move-to-top": _change_kind(notes.move_note_to_top_endpoint),
    "move-to-bottom": _change_kind(notes.move_note_to_bottom_endpoint),
    "indent": _change_kind(notes.indent_note_endpoint),
    "outdent": _change_kind(notes.outdent_note_endpoint),
    "new-top": _change_kind(notes.create_note_top),
    "new-with-text": _change_kind(_new_with_text),
    "new-sibling": _change_kind(notes.create_sibling),
    "new-child": _change_kind(notes.create_child),
    "delete": _change_kind(notes.delete_note),
    "undo": _change_kind(_undo),
    "redo": _change_kind(_redo),
    "toggle-todo": _change_kind(notes.toggle_todo_done),
    "toggle-task": _change_kind(notes.toggle_markdown_task),
    "toggle-callout": _change_kind(notes.toggle_markdown_callout),
    "toggle-fold": _change_kind(notes.toggle_markdown_fold),
    "tag-from-text": _change_kind(notes.add_selected_text_tag),
    "accept-tag": _change_kind(notes.accept_tag_proposal),
    "reject-tag": _change_kind(notes.reject_tag_proposal),
    "propose-tags": _change_kind(notes.add_tag_proposals),
    "open-proposals": _change_kind(notes.open_to_tag_proposals),
    "resolve-proposals": _change_kind(notes.resolve_robot_tag_proposals),
    "split": _change_kind(notes.split_note),
    "unformat": _change_kind(notes.unformat_note_content),
    "convert-file": _change_kind(notes.convert_file_to_note),
    "resize-image": _change_kind(notes.resize_note_image),
    "paste-sibling": _change_kind(notes.paste_sibling_endpoint),
    "paste-child": _change_kind(notes.paste_child_endpoint),
    "prioritize": _change_kind(notes.prioritize_in_view_endpoint),
    "alphabetize": _change_kind(notes.alphabetize_root_notes_endpoint),
    "reset-updated": _change_kind(notes.reset_updated_at_to_created_at_endpoint),
    "delete-view": _change_kind(notes.delete_notes_in_view),
    "tag-view": _change_kind(notes.tag_notes_in_view),
    "replace-text": _change_kind(notes.replace_text),
}
_CREDIT_FIELDS: TypeAdapter[CreditRequest] = TypeAdapter(CreditRequest)
_credit_note = inspect.unwrap(notes.tag_interactions)

@dataclass(frozen=True)
class _CheckedChange:
    """One change of the request, its fields already checked."""

    kind: str
    note_id: str
    fields: Mapping[str, object]


def checked_fields(model: TypeAdapter, fields: Mapping[str, object]) -> Mapping[str, object]:
    """One change's fields, refused as a malformed request to that change's own route is (422)."""
    invalid = CapturedExceptionContext(ValidationError, boundary='app/api/routes/note_changes.py:checked_fields:invalid')
    checked: Mapping[str, object] = {}
    with invalid:
        checked = model.validate_python(fields)
    if isinstance(invalid.captured_exception, ValidationError):
        raise RequestValidationError(invalid.captured_exception.errors())
    return checked


def _checked_change(body: ChangesViewRequest, change: NoteChange) -> _CheckedChange:
    kind = change["kind"]
    if kind == CREDIT:
        model: TypeAdapter = _CREDIT_FIELDS
    elif kind in _CHANGE_KINDS:
        model = _CHANGE_KINDS[kind].fields_model
        if (change["noteId"] != "") != (_CHANGE_KINDS[kind].note_parameter != ""):
            raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail=f"{kind}: a note id was missing or not expected")
    else:
        # As for a route this server does not have: the page is newer than the server.
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="Unknown kind of change")
    fields = checked_fields(model, {
        **change["fields"],
        "clientId": body["clientId"],
        "undoContext": body["undoContext"],
        "viewport": body["viewport"],
    })
    return _CheckedChange(kind=kind, note_id=change["noteId"], fields=fields)


def _run(request: Request, change: _CheckedChange, before: list[Outcome]) -> Mapping[str, object]:
    if change.kind == CREDIT:
        return _credit(request, change, before)
    kind = _CHANGE_KINDS[change.kind]
    if not kind.works_read_only:
        refuse_change_when_read_only()
    arguments: dict[str, object] = {kind.body_parameter: change.fields}
    if kind.note_parameter != "":
        arguments[kind.note_parameter] = change.note_id
    if kind.takes_request:
        arguments["request"] = request
    return kind.run(**arguments)


def _credit(request: Request, change: _CheckedChange, before: list[Outcome]) -> Mapping[str, object]:
    """Search credit for the change before it: none for a note that did not move."""
    interaction_type = _CREDIT_FIELDS.validate_python(change.fields)["interactionType"]
    if interaction_type in _CREDITS_FOR_MOVING:
        if not before or "status" not in before[-1]:
            raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="A move's credit follows the move")
        if before[-1]["status"] != _STATUS_MOVED:
            return {"credited": False}
    note_id = change.note_id
    if note_id == "":
        if not before:
            raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="Credit without a note follows the change that made one")
        if "id" not in before[-1]:
            # A paste with nothing copied made none.
            return {"credited": False}
        note_id = str(before[-1]["id"])
    credited = _credit_note(request, TagInteractionsRequest(noteId=note_id, interactionType=interaction_type))
    return {**credited, "noteId": note_id}


def _root_to_show(restored: Mapping[str, object]) -> str:
    """The top-level note an undo or redo is shown at, or '' to stay where the page is."""
    if restored["viewAnchorRootId"]:
        return str(restored["viewAnchorRootId"])
    anchor = restored["scrollAnchor"]
    if anchor is None:
        return ""
    assert isinstance(anchor, dict), "a scroll anchor names the note it holds"
    return str(anchor["anchorId"])


def _outcome(kind: str, answered: Mapping[str, object]) -> Outcome:
    """What a change answered. A done undo or redo also says how the list is shown after it:
    whether it removed the note being edited, and at which top-level note."""
    outcome: Outcome = {**answered, "kind": kind}
    if kind not in _REMOVES_WHAT_IS_EDITED or outcome["status"] != _HISTORY_STEP_DONE:
        return outcome
    restored = outcome["scrollRestore"]
    assert isinstance(restored, dict), "a done undo or redo says where to scroll"
    return {
        **outcome,
        "endsEditing": restored["opType"] in _REMOVES_WHAT_IS_EDITED[kind],
        "shownRootId": _root_to_show(restored),
    }


def _changed_nothing(outcomes: list[Outcome]) -> bool:
    return any(
        str(outcome["kind"]) in _NOTHING_TO_DO and outcome["status"] == _NOTHING_TO_DO[str(outcome["kind"])]
        for outcome in outcomes
    )


def _view_after(body: ChangesViewRequest, outcomes: list[Outcome]) -> ChangesViewRequest:
    """The view the page asked for, as the changes left it: an undone or redone change is shown
    where it was made, and a new note opens."""
    view = body.copy()
    for outcome in outcomes:
        if "endsEditing" not in outcome:
            continue
        if outcome["endsEditing"]:
            view["editingNoteId"] = None
        if outcome["shownRootId"] != "":
            view["visibleTopRootId"] = str(outcome["shownRootId"])
            view["visibleBottomRootId"] = str(outcome["shownRootId"])
    # A paste with nothing copied makes no note.
    made = [str(outcome["id"]) for outcome in outcomes if "id" in outcome]
    if body["editsAnsweredNote"] and made:
        view["editingNoteId"] = made[-1]
    return view


@router.post("/notes/changes-view")
@transactional_route
@works_in_read_only_vault
def changes_view(request: Request, body: ChangesViewRequest) -> dict[str, object]:
    """Run the changes in order, then build the originating tab's next view.

    A change refused as the first one fails the request, as at its own route. One refused later
    leaves those before it standing, as when each was its own request, and answers `refusedAt`
    without a view: the page sends the rest by itself and is told why. The text saved first is so
    never lost to a paste the search leaves out. With nothing to undo, paste or unformat there is
    no view either."""
    if "searchInput" in body:
        raise InputRejected("A change cannot also change the search.")
    changes = [_checked_change(body, change) for change in body["changes"]]
    revision_before = note_store.revision
    outcomes: list[Outcome] = []
    for change in changes:
        started = time.perf_counter()
        progress = (request_progress(), note_store.revision)
        refusal = CapturedExceptionContext(
            InputRejected, HTTPException, boundary='app/api/routes/note_changes.py:changes_view:refusal',
        )
        answered: Mapping[str, object] = {}
        with refusal:
            answered = _run(request, change, outcomes)
        if refusal.captured_exception is not None:
            if not outcomes or (request_progress(), note_store.revision) != progress:
                raise refusal.captured_exception
            answer: dict[str, object] = {
                "outcomes": outcomes, "refusedAt": len(outcomes), "updateUUID": get_current_sync_uuid(),
            }
            applied_changes.remember_answer(answer)
            return answer
        outcomes.append(_outcome(change.kind, answered))
        safe_log.log_event(
            "INFO", "notes.change", kind=change.kind, elapsed_ms=(time.perf_counter() - started) * MS_PER_SECOND,
        )
    if _changed_nothing(outcomes):
        # The page says so and leaves its list, and the caret in it, as they are.
        return {"outcomes": outcomes, "updateUUID": get_current_sync_uuid()}
    applied_changes.remember_answer({"outcomes": outcomes})
    view = notes.view_snapshot(_view_after(body, outcomes))
    return {**view, "outcomes": outcomes, "beforeChangeRevision": revision_before}
