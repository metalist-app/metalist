"""Whether this vault's server is up, for whatever runs it (a container's health check, a load
balancer, a script): no session, no vault read, and nothing about the vault in the answer. The
page's own status poll (`/auth/status`) says much more, to a page.

On the hosted service the answer also says whether hourly snapshots are being taken
(`hourly_snapshots`: running, stopped while the uploader is behind, or failed;
app/services/hosted_snapshot.py), and when the person last used the vault (`last_interaction_at`,
UTC ISO 8601, or null before the first interaction since start; app/services/last_interaction.py)."""
from __future__ import annotations

from fastapi import APIRouter, Request
from starlette.responses import JSONResponse

from app.api.transactions import one_step_read_route
from app.services.last_interaction import last_interaction
from app.version import __version__


router = APIRouter(tags=["health"])


@router.get("/health")
@one_step_read_route
def health(request: Request) -> JSONResponse:
    answer: dict[str, str | None] = {"status": "ok", "version": __version__}
    hosted_snapshots = request.app.state.hosted_snapshots
    if hosted_snapshots is not None:
        answer["hourly_snapshots"] = hosted_snapshots.hourly_state()
        answer["last_interaction_at"] = last_interaction.as_iso()
    return JSONResponse(content=answer, headers={"Cache-Control": "no-store"})
