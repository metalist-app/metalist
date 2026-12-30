"""What the page reads as it starts, in two requests (docs/design/hosted-search-stall.md, "Starting
the page"). It asked for each part by itself, one after the other: eleven requests, each waiting
out the connection's delay, and after a sign-in the notes stayed hidden for the first six.

Each part is what its own route answers, by that route's own code, and each reads the notes in its
own step: nothing here needs two parts to be of the same moment. Two requests, not one: listing the
backup folder can take a while, and the notes wait for the first."""

from __future__ import annotations

from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response

from app.api.request_auth import require_request_auth_token
from app.api.routes import ai, auth, backups, files, notes, own_copy, problem_reports, reminders, storage, vault_time_zone
from app.api.transactions import one_step_read_route
from app.deployment_profile import is_hosted

router = APIRouter(prefix="/workspace-start", tags=["workspace-start"])

Token = Annotated[str, Depends(require_request_auth_token)]


@router.get("")
@one_step_read_route
def workspace_start(request: Request, response: Response, token: Token) -> dict[str, object]:
    """What the command palette and the AI chat need before the workspace is shown."""
    response.headers["Cache-Control"] = "no-store"
    return {
        "clientState": auth.get_client_state(token),
        "problemReports": problem_reports.list_problem_reports(request),
        "aiDebug": ai.get_ai_debug_snapshot(response, token),
        "aiSession": ai.get_ai_session(response, token),
    }


@router.get("/reminders")
@one_step_read_route
def workspace_start_reminders(request: Request, response: Response, token: Token) -> dict[str, object]:
    """What the reminders and warnings decide from once it is shown."""
    response.headers["Cache-Control"] = "no-store"
    answers: dict[str, object] = {
        "reminders": reminders.list_reminders(),
        "unusedFiles": files.list_unused_files(request),
        "passwordCount": notes.password_count(),
        "vaultTimeZone": vault_time_zone.read_vault_time_zone(),
    }
    # The hosted service has no backup folder, so there the clock is the last own copy's; and only
    # there has a vault limits to warn about.
    if is_hosted():
        return {**answers, "ownCopyTimes": own_copy.own_copy_times(token), "storage": storage.storage()}
    return {**answers, "backupTimes": backups.list_backup_times(token)}
