"""Whether this vault's server is up, for whatever runs it (a container's health check, a load
balancer, a script): no session, no vault read, and nothing about the vault in the answer. The
page's own status poll (`/auth/status`) says much more, to a page."""
from __future__ import annotations

from fastapi import APIRouter
from starlette.responses import JSONResponse

from app.api.transactions import one_step_read_route
from app.version import __version__


router = APIRouter(tags=["health"])


@router.get("/health")
@one_step_read_route
def health() -> JSONResponse:
    return JSONResponse(content={"status": "ok", "version": __version__}, headers={"Cache-Control": "no-store"})
