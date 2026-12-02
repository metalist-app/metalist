"""What a hosted vault holds against its plan's limits, for the Storage dialog and the warnings
(docs/ready-to-build/deployment-profiles.md §4). Elsewhere a vault has no limits, and there is
nothing to say."""
from __future__ import annotations

from http import HTTPStatus

from fastapi import APIRouter, HTTPException

from app.api.transactions import one_step_read_route
from app.services.storage_limits import storage_use


router = APIRouter(tags=["storage"])


@router.get("/storage")
@one_step_read_route
def storage() -> dict[str, int]:
    use = storage_use()
    if use is None:
        raise HTTPException(status_code=HTTPStatus.NOT_FOUND, detail="This vault has no storage limits")
    return {
        "noteCount": use.note_count, "noteLimit": use.note_limit,
        "fileBytes": use.file_bytes, "fileBytesLimit": use.file_bytes_limit,
    }
