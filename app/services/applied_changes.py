"""Change IDs: a change applies once, however often it is sent (saves that survive a bad
connection, step 3; docs/ready-to-build/commit-and-shutdown-protocol.md §3.3).

The browser gives each change it sends a random ID (the X-Metalist-Change-Id header) and sends it
again with the same ID when the answer is lost (api-client.js). The first time, the change is
applied and its ID recorded in the same transaction (transactional_route); a repeat is answered
"already applied" without applying anything again. The view then shows the change as it shows one
made elsewhere: the notes' revision has moved (live-changes-service.js). IDs are kept
CHANGE_ID_RETENTION_DAYS, far longer than any retry, and hold no content.
"""

from __future__ import annotations

from contextvars import ContextVar, Token
from datetime import datetime, timedelta
from http import HTTPStatus
import re

from fastapi.responses import JSONResponse

from app.db.applied_changes_sql import delete_applied_changes_before, has_applied_change, insert_applied_change
from app.db.session import begin_writer, connect_reader

CHANGE_ID_HEADER = "x-metalist-change-id"
# A request without a change ID (a background job, an older page): applied as before.
NO_CHANGE_ID = ""
CHANGE_ID_RETENTION_DAYS = 7
# crypto.randomUUID(): version 4, lower case.
_CHANGE_ID_PATTERN = re.compile(r"^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$")

_request_change_id: ContextVar[str] = ContextVar("applied_changes_request_change_id", default=NO_CHANGE_ID)


def is_change_id(value: str) -> bool:
    return _CHANGE_ID_PATTERN.fullmatch(value) is not None


def enter_request(change_id: str) -> Token[str]:
    """The request's change ID (NO_CHANGE_ID for none), checked by the auth middleware first."""
    if change_id != NO_CHANGE_ID and not is_change_id(change_id):
        raise ValueError("a change ID is a random UUID")
    return _request_change_id.set(change_id)


def leave_request(token: Token[str]) -> None:
    _request_change_id.reset(token)


def has_been_applied() -> bool:
    """Whether the request's change was applied before: its answer was lost, and it came again."""
    change_id = _request_change_id.get()
    if change_id == NO_CHANGE_ID:
        return False
    # A read: a writer here marked every change as having written, so one refused before it
    # changed anything (a paste the search leaves out) reloaded the whole vault (2026-12-05).
    with connect_reader("applied change lookup") as connection:
        return has_applied_change(connection, change_id=change_id)


def already_applied_answer() -> JSONResponse:
    return JSONResponse(status_code=HTTPStatus.OK, content={"alreadyApplied": True})


def record_applied(*, now: datetime) -> None:
    """In the change's own transaction: its ID is kept, and IDs past their retention go."""
    change_id = _request_change_id.get()
    if change_id == NO_CHANGE_ID:
        return
    with begin_writer() as connection:
        insert_applied_change(connection, change_id=change_id, applied_at=now)
        delete_applied_changes_before(connection, cutoff=now - timedelta(days=CHANGE_ID_RETENTION_DAYS))
