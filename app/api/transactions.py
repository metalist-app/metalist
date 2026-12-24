from __future__ import annotations

from http import HTTPStatus
from functools import wraps
from contextlib import asynccontextmanager, nullcontext, contextmanager
import inspect
from datetime import datetime, timezone
import time
from typing import Any, Awaitable, Callable, ParamSpec, TypeVar, cast, get_type_hints, overload

import anyio.to_thread
from fastapi import FastAPI, HTTPException
from app.services.bulk_operation import bulk_operation_guard
from fastapi.routing import APIRoute, iter_route_contexts

from app.db.session import begin_request_transaction, note_change_refused, request_changed_rows
from app.services import applied_changes
from app.services.input_errors import InputRejected
from app.services.request_recovery import register_runtime_recovery
from app.services.maintenance_mode import maintenance_service
from app.services.request_history import RequestStep, add_wait, measuring, record_step
from app.services.vault_access import refuse_change_when_read_only


P = ParamSpec("P")
R = TypeVar("R")
_TRANSACTIONAL_ROUTE_MARKER = "__transactional_route__"
_READ_ONLY_ROUTE_MARKER = "__read_only_route__"
_SERIALIZED_READ_ROUTE_MARKER = "__serialized_read_route__"
_ONE_STEP_READ_ROUTE_MARKER = "__one_step_read_route__"
_WORKS_IN_READ_ONLY_VAULT_MARKER = "__works_in_read_only_vault__"
_READ_METHODS = frozenset({"GET", "HEAD"})
_MUTATION_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
_STORAGE_TRANSITIONS = frozenset({"create_password", "remove_password", "restore_from_backup", "restore_backup", "import_backup"})


@contextmanager
def _mutation_slot():
    """A sync request's turn to change the vault: it waits for the change running, if any."""
    started = time.perf_counter()
    with bulk_operation_guard.track_mutation():
        elapsed = time.perf_counter() - started
        record_step(RequestStep.SLOT_WAIT, elapsed)
        add_wait(elapsed)
        yield


@contextmanager
def _measured_lock():
    started = time.perf_counter()
    with bulk_operation_guard.lock:
        elapsed = time.perf_counter() - started
        record_step(RequestStep.LOCK_WAIT, elapsed)
        add_wait(elapsed)
        with measuring(RequestStep.LOCK_HELD):
            yield


@asynccontextmanager
async def _async_mutation_slot():
    """An async request's turn, waited for in a worker thread. The wait is shielded from
    cancellation (anyio's default), so a request cancelled while waiting still gets its turn
    and gives it back: the slot is never left held."""
    waiting_since = time.perf_counter()
    await anyio.to_thread.run_sync(bulk_operation_guard.claim_mutation_slot)
    # How long it waited for its turn, for a problem report (app/services/request_history.py).
    add_wait(time.perf_counter() - waiting_since)
    try:
        yield
    finally:
        bulk_operation_guard.release_mutation_slot()


def _resolved_signature(func: Callable[..., Any]) -> inspect.Signature:
    signature = inspect.signature(func)
    resolved_hints = get_type_hints(
        func,
        globalns=func.__globals__,
        localns=None,
        include_extras=True,
    )

    # get_type_hints leaves out what has no annotation; those keep the signature's own.
    parameters = []
    for parameter in signature.parameters.values():
        if parameter.name in resolved_hints:
            parameter = parameter.replace(annotation=resolved_hints[parameter.name])
        parameters.append(parameter)
    return_annotation = signature.return_annotation
    if "return" in resolved_hints:
        return_annotation = resolved_hints["return"]
    return signature.replace(
        parameters=parameters,
        return_annotation=return_annotation,
    )


def works_in_read_only_vault(func: Callable[P, R]) -> Callable[P, R]:
    """Written under transactional_route, on a route a read-only vault still answers
    (app/services/vault_access.py): one that reads, keeps what a view shows (its search, its
    folds), signs in or out, changes the password or a setting, or asks the AI. Every other
    transactional route is refused there before it starts, so a new route changes nothing in a
    read-only vault until someone decides it may (tests/unit/test_read_only_vault.py lists them)."""
    setattr(func, _WORKS_IN_READ_ONLY_VAULT_MARKER, True)
    return func


def is_open_in_read_only_vault(route: Callable[..., Any]) -> bool:
    """Whether a route's change is one a read-only vault still takes (works_in_read_only_vault)."""
    return _is_marked(route, _WORKS_IN_READ_ONLY_VAULT_MARKER)


def _mark_refused() -> None:
    """A change refused as rejected input (a paste the search leaves out, a note another view
    edits): when it changed nothing, its failure reloads nothing (request_recovery.py). The
    maintainer, 2026-12-05: a refusal must never reload the whole vault."""
    note_change_refused()


# Overloads keep each route's own type: a union parameter leaves mypy unable to tell an
# async route from a sync one returning an awaitable.
@overload
def transactional_route(func: Callable[P, Awaitable[R]]) -> Callable[P, Awaitable[R]]: ...


@overload
def transactional_route(func: Callable[P, R]) -> Callable[P, R]: ...


def transactional_route(func: Callable[..., Any]) -> Callable[..., Any]:
    resolved_signature = _resolved_signature(func)
    works_read_only = _is_marked(func, _WORKS_IN_READ_ONLY_VAULT_MARKER)

    if inspect.iscoroutinefunction(func):
        async_func = cast(Callable[..., Awaitable[Any]], func)

        @wraps(async_func)
        async def async_wrapper(*args: Any, **kwargs: Any) -> Any:
            if not works_read_only:
                refuse_change_when_read_only()
            async with _async_mutation_slot():
                _check_bulk_guard(func.__name__)
                with begin_request_transaction():
                    register_runtime_recovery()
                    # A change sent again after its answer was lost applies once (applied_changes.py).
                    if applied_changes.has_been_applied():
                        return applied_changes.already_applied_answer()
                    try:
                        result = await async_func(*args, **kwargs)
                    except InputRejected:
                        _mark_refused()
                        raise
                    # Only a request that changed something is a change to apply once.
                    if request_changed_rows():
                        applied_changes.record_applied(now=datetime.now(timezone.utc))
                    return result

        setattr(async_wrapper, "__signature__", resolved_signature)
        setattr(async_wrapper, _TRANSACTIONAL_ROUTE_MARKER, True)
        setattr(async_wrapper, _WORKS_IN_READ_ONLY_VAULT_MARKER, works_read_only)
        return async_wrapper

    sync_func = func

    @wraps(sync_func)
    def sync_wrapper(*args: Any, **kwargs: Any) -> Any:
        if not works_read_only:
            refuse_change_when_read_only()
        # The slot first, holding nothing while it waits: an async change holding it may need
        # the lock (a bulk operation starting on the event loop takes it).
        with _mutation_slot():
            with _measured_lock():
                _check_bulk_guard(func.__name__)
                maintenance = nullcontext()
                if func.__name__ in _STORAGE_TRANSITIONS:
                    maintenance = maintenance_service.hold_for_transaction("Updating vault storage")
                with maintenance:
                    with begin_request_transaction():
                        with measuring(RequestStep.TRANSACTION_SETUP):
                            register_runtime_recovery()
                        # A change sent again after its answer was lost applies once (applied_changes.py).
                        with measuring(RequestStep.CHANGE_LOOKUP):
                            repeated = applied_changes.has_been_applied()
                        if repeated:
                            return applied_changes.already_applied_answer()
                        try:
                            result = sync_func(*args, **kwargs)
                        except InputRejected:
                            _mark_refused()
                            raise
                        # Only a request that changed something is a change to apply once.
                        if request_changed_rows():
                            applied_changes.record_applied(now=datetime.now(timezone.utc))
                        return result

    setattr(sync_wrapper, "__signature__", resolved_signature)
    setattr(sync_wrapper, _TRANSACTIONAL_ROUTE_MARKER, True)
    setattr(sync_wrapper, _WORKS_IN_READ_ONLY_VAULT_MARKER, works_read_only)
    return sync_wrapper


def serialized_read_route(func: Callable[P, R]) -> Callable[P, R]:
    """A read that walks the note tree in several steps (an export, backlinks):
    it holds the lock synchronous writes hold, so no write lands between its steps."""
    if inspect.iscoroutinefunction(func):
        raise TypeError(f"serialized_read_route needs a synchronous route: {func.__name__}")
    resolved_signature = _resolved_signature(cast(Callable[..., Any], func))

    @wraps(func)
    def serialized_wrapper(*args: P.args, **kwargs: P.kwargs) -> R:
        with _measured_lock():
            return func(*args, **kwargs)

    # FastAPI reads the route's parameters from its signature.
    setattr(serialized_wrapper, "__signature__", resolved_signature)
    setattr(serialized_wrapper, _SERIALIZED_READ_ROUTE_MARKER, True)
    return serialized_wrapper


def one_step_read_route(func: Callable[P, R]) -> Callable[P, R]:
    """A read that reads the notes at most once: not at all, or in one consistent reading (one
    snapshot, one count, one store call). A change landing beside it cannot catch it between two
    steps, so it runs beside the changes. One that checks a note is there and then reads it, or
    walks the tree in several steps, takes serialized_read_route (2026-11-14: the Password Audit,
    the preview card and full screen failed when a note was deleted between their steps)."""
    setattr(func, _ONE_STEP_READ_ROUTE_MARKER, True)
    return func


def read_only_route(func: Callable[P, R]) -> Callable[P, R]:
    """A POST that changes nothing: it works only from what it is sent (a body too large or too
    private for a URL), or reads state protected by its own locks. It never takes the mutation
    slot. A POST reading the note tree in several steps also takes serialized_read_route so a
    synchronous write cannot land between those steps."""
    if inspect.iscoroutinefunction(func):
        raise TypeError(f"read_only_route needs a synchronous route: {func.__name__}")
    setattr(func, _READ_ONLY_ROUTE_MARKER, True)
    return func


def _is_marked(endpoint: Callable[..., Any], marker: str) -> bool:
    return marker in vars(endpoint) and vars(endpoint)[marker] is True


def _api_routes(app: FastAPI) -> list[tuple[str, APIRoute]]:
    """Every API route with the path it answers at, inside included routers too: FastAPI 0.141
    keeps an included router as one entry, and the audits saw none of MetaList's API (2026-11-14)."""
    found: list[tuple[str, APIRoute]] = []
    for context in iter_route_contexts(app.routes):
        route = context.original_route
        if not isinstance(route, APIRoute):
            continue
        path = context.path
        assert isinstance(path, str), "an API route answers at a path"
        found.append((path, route))
    return found


def changing_routes_open_in_read_only_vault(app: FastAPI) -> list[str]:
    """Every transactional route a read-only vault still answers, as "METHOD path": the ones
    marked works_in_read_only_vault. Every other transactional route is refused there."""
    still_open: list[str] = []
    for path, route in _api_routes(app):
        if route.methods is None:
            continue
        endpoint = route.endpoint
        if not _is_marked(endpoint, _TRANSACTIONAL_ROUTE_MARKER) or not _is_marked(endpoint, _WORKS_IN_READ_ONLY_VAULT_MARKER):
            continue
        still_open.extend(f"{method} {path}" for method in sorted(route.methods))
    return sorted(still_open)


def assert_mutation_routes_wrapped(app: FastAPI) -> None:
    violations: list[str] = []

    for path, route in _api_routes(app):
        if route.methods is None:
            continue

        mutation_methods = sorted(method for method in route.methods if method in _MUTATION_METHODS)
        if len(mutation_methods) == 0:
            continue

        endpoint = route.endpoint
        # The transactional wrapper marks the routes it wraps, read_only_route those that change
        # nothing; unwrapped ones have no mark.
        if _is_marked(endpoint, _TRANSACTIONAL_ROUTE_MARKER) or _is_marked(endpoint, _READ_ONLY_ROUTE_MARKER):
            continue

        violations.append(
            f"{','.join(mutation_methods)} {path} -> {endpoint.__module__}.{endpoint.__qualname__}",
        )

    if len(violations) == 0:
        return

    message_lines = ["Mutation routes missing @transactional_route:"]
    for violation in violations:
        message_lines.append(f"- {violation}")
    raise RuntimeError("\n".join(message_lines))


def assert_read_routes_declared(app: FastAPI) -> None:
    """Every read says how it reads the notes, so none reads them in several steps beside the
    changes unnoticed: transactional_route, serialized_read_route, read_only_route (from what it is
    sent) or one_step_read_route. A new route that says nothing fails this."""
    violations: list[str] = []
    for path, route in _api_routes(app):
        if route.methods is None:
            continue
        read_methods = sorted(method for method in route.methods if method in _READ_METHODS)
        if len(read_methods) == 0:
            continue
        endpoint = route.endpoint
        if any(_is_marked(endpoint, marker) for marker in (
            _TRANSACTIONAL_ROUTE_MARKER, _SERIALIZED_READ_ROUTE_MARKER, _READ_ONLY_ROUTE_MARKER, _ONE_STEP_READ_ROUTE_MARKER,
        )):
            continue
        violations.append(f"{','.join(read_methods)} {path} -> {endpoint.__module__}.{endpoint.__qualname__}")
    if len(violations) == 0:
        return
    message_lines = ["Read routes that don't say how they read the notes (serialized_read_route or one_step_read_route):"]
    for violation in violations:
        message_lines.append(f"- {violation}")
    raise RuntimeError("\n".join(message_lines))


def _check_bulk_guard(endpoint_name: str) -> None:
    # Changes run one at a time: a storage change never runs beside another request's.
    if endpoint_name in _STORAGE_TRANSITIONS:
        assert bulk_operation_guard.active_mutations == 1, bulk_operation_guard.active_mutations
    # Preferences never touch notes, and every operation reads them once when it
    # starts, so saving them (e.g. the chat panel width) cannot disturb it.
    permitted = {"answer_bulk_question", "preview_cloud_privacy", "put_ai_debug_details", "put_client_preferences"}
    if bulk_operation_guard.operation_id and endpoint_name not in permitted:
        raise HTTPException(status_code=HTTPStatus.CONFLICT, detail="A bulk operation is running. Wait or cancel it before changing the app.")
