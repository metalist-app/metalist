"""Whether this vault's server is up, for whatever runs it (a container's health check, a load
balancer, a script): no session, no vault read, and nothing about the vault in the answer. The
page's own status poll (`/auth/status`) says much more, to a page.

On the hosted service the answer also says whether hourly snapshots are being taken
(`hourly_snapshots`: running, stopped while the uploader is behind, or failed;
app/services/hosted_snapshot.py)."""
from __future__ import annotations

from fastapi import APIRouter, Request
from starlette.responses import JSONResponse

from app.api.transactions import one_step_read_route
from app.version import __version__


router = APIRouter(tags=["health"])


@router.get("/health")
@one_step_read_route
def health(request: Request) -> JSONResponse:
    answer = {"status": "ok", "version": __version__}
    hosted_snapshots = request.app.state.hosted_snapshots
    if hosted_snapshots is not None:
        answer["hourly_snapshots"] = hosted_snapshots.hourly_state()
    return JSONResponse(content=answer, headers={"Cache-Control": "no-store"})
