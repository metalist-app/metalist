"""A hosted vault's own copy, downloaded through the browser
(docs/future-plans/hosted-own-copy.md; app/services/own_copy.py). Only on the hosted service:
elsewhere a vault is backed up to a folder (app/api/routes/backups.py)."""
from __future__ import annotations

from datetime import datetime, timezone
from http import HTTPStatus
import time
from typing import Annotated
import urllib.parse

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import StreamingResponse
from pydantic import BaseModel

from app.api.request_auth import get_request_auth_token
from app.api.transactions import one_step_read_route, read_only_route
from app.deployment_profile import refuse_own_copy_off_hosted
from app.services.backup_service import (
    archive_filename_for_vault,
    resolve_live_database_path,
    vault_archive_size_bytes,
)
from app.services.client_state_service import own_copy_downloaded_times
from app.services.own_copy import own_copy_pieces, own_copy_tickets
from app.services.tokens import token_service


router = APIRouter(prefix="/own-copy", tags=["own-copy"], dependencies=[Depends(refuse_own_copy_off_hosted)])


class OwnCopyTimesResponse(BaseModel):
    # When the vault's own copy was last sent whole: one moment, or none before the first.
    downloaded_times: list[str]


class OwnCopyTicketResponse(BaseModel):
    # About what the download holds, said before it starts.
    size_bytes: int
    ticket: str


def _require_signed_in(token: str | None) -> str:
    if token is None or not token_service.verify_token(token):
        raise HTTPException(status_code=HTTPStatus.UNAUTHORIZED, detail="Authentication required")
    return token


def _require_auth(request: Request) -> str:
    return _require_signed_in(get_request_auth_token(request))


@router.get("/times", response_model=OwnCopyTimesResponse)
@one_step_read_route
def own_copy_times(token: Annotated[str, Depends(_require_auth)]):
    """The clock of the hosted reminder (Remind me to keep my own copy)."""
    return OwnCopyTimesResponse(downloaded_times=list(own_copy_downloaded_times(token=token)))


@router.post("/ticket", response_model=OwnCopyTicketResponse)
@read_only_route
def own_copy_ticket(token: Annotated[str, Depends(_require_auth)]):
    """What the dialog shows before a download, and the ticket its link carries."""
    return OwnCopyTicketResponse(
        size_bytes=vault_archive_size_bytes(resolve_live_database_path()),
        ticket=own_copy_tickets.issue(token=token, now_seconds=time.monotonic()),
    )


@router.get("/download")
@one_step_read_route
def download_own_copy(ticket: str) -> StreamingResponse:
    """The vault as one archive, sent as it is made. A link starts it, which carries no header:
    the ticket says whose download it is."""
    token = _require_signed_in(own_copy_tickets.redeem(ticket=ticket, now_seconds=time.monotonic()))
    database_path = resolve_live_database_path()
    now_utc = datetime.now(timezone.utc)
    filename = archive_filename_for_vault(database_path, now_utc=now_utc)
    return StreamingResponse(
        own_copy_pieces(database_path=database_path, now_utc=now_utc, token=token),
        media_type="application/gzip",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{urllib.parse.quote(filename)}",
            "Cache-Control": "no-store",
        },
    )
