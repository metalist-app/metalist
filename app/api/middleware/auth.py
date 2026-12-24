"""Authentication middleware for API requests."""

import asyncio
import time
from datetime import datetime, timezone
from http import HTTPStatus
from fastapi import Request
from fastapi.responses import JSONResponse, RedirectResponse
from starlette.middleware.base import BaseHTTPMiddleware

from app.api.phone_client import PHONE_HEADER, PHONE_REFUSAL, refuses_phone
from app.services import applied_changes, viewer_time
from app.services.edit_locks import EDITOR_PAGE_HEADER, EDITOR_SAVE_HEADER, edit_locks
from app.services.last_interaction import PERSON_ACTIVE_HEADER, PERSON_ACTIVE_VALUE, last_interaction
from app.api.request_auth import read_request_auth_token
from app.services.tokens import token_service
from app.services.maintenance_mode import maintenance_service
from app.security.encryption import is_encryption_required
from app.config import API_PREFIX, TEST_MODE

# An API request that arrives during maintenance waits this long for it to end, checking
# this often. Setting a password re-encrypts every note, so the wait is generous.
_MAINTENANCE_WAIT_SECONDS = 120.0
_MAINTENANCE_POLL_SECONDS = 0.05
_STATIC_PREFIX = "/static/"


async def _maintenance_ended_within(*, seconds: float) -> bool:
    assert seconds > 0, seconds
    deadline = time.monotonic() + seconds
    while maintenance_service.is_active():
        if time.monotonic() >= deadline:
            return False
        await asyncio.sleep(_MAINTENANCE_POLL_SECONDS)
    return True


# Setting a vault's first password needs no sign-in: there is nothing to sign in with yet.
_FIRST_PASSWORD_PATHS = frozenset({
    f"{API_PREFIX}/auth/settings/password/create",
    f"{API_PREFIX}/auth/settings/password/create/key",
})


class AuthMiddleware(BaseHTTPMiddleware):
    """Middleware to check authentication on protected routes."""

    PUBLIC_EXACT_PATHS = frozenset({
        "/",
        f"{API_PREFIX}/auth/login",
        # Signing in with the key the browser derived, and the vault's public settings it derives
        # it with (docs/future-plans/browser-derives-vault-key.md).
        f"{API_PREFIX}/auth/login/key",
        f"{API_PREFIX}/auth/key-settings",
        f"{API_PREFIX}/auth/login-namespaces",
        f"{API_PREFIX}/auth/login-namespaces/open",
        f"{API_PREFIX}/auth/status",
        # Whether the server is up, for whatever runs it; nothing about the vault (routes/health.py).
        f"{API_PREFIX}/health",
        f"{API_PREFIX}/auth/app-update/check",
        # Whether the server runs older code than its files (server_code.py): a yes or no.
        f"{API_PREFIX}/auth/app-update/server-code",
        f"{API_PREFIX}/auth/session",
        # A problem report from the login page: redacted and checked, kept nowhere, no vault read
        # (app/api/routes/problem_reports.py).
        f"{API_PREFIX}/problem-reports/unsaved",
        # A hosted vault's own copy: a link starts the download and can carry no header, so its
        # one-use ticket, issued to a signed-in session, is the sign-in (app/services/own_copy.py).
        f"{API_PREFIX}/own-copy/download",
        "/favicon.ico",
        # How long this device takes to derive a key: random input, nothing of the vault (main.py).
        "/key-timing",
        # MetaList's root, which a phone with no session installs (app/server_runtime.py).
        "/metalist-root.cer",
        "/locked",
        "/namespace-deleted",
        "/namespace-deleted/open",
        "/namespace-renamed",
        "/namespace-renamed/open",
    } | ({f"{API_PREFIX}/test/reset"} if TEST_MODE else set()))

    PUBLIC_PREFIX_PATHS = (
        f"{API_PREFIX}/auth/app-update/jobs/",  # Opaque job capability survives restart/logout.
        f"{API_PREFIX}/auth/namespaces/delete-jobs/",
        f"{API_PREFIX}/auth/namespaces/rename-jobs/",
        _STATIC_PREFIX,  # CSS/JS files needed for login page
    )
    assert all(path.endswith("/") for path in PUBLIC_PREFIX_PATHS)
    
    # Background/automated paths that should NOT refresh tokens (not user activity)
    NO_TOKEN_REFRESH_PATHS = [
        f"{API_PREFIX}/auth/status",  # Polling service pings this for connectivity
        f"{API_PREFIX}/reminders/evaluate",  # Reminder polling is not user-initiated activity
        f"{API_PREFIX}/notes/link-titles/retry",  # The retry dialog polls its progress
    ]
    
    # Note: /api/notes/* paths are NOT in this list - they require auth when password is set

    @classmethod
    def is_public_path(cls, *, path: str) -> bool:
        if not isinstance(path, str) or not path.startswith("/"):
            raise TypeError("path must be an absolute URL path")
        if path in cls.PUBLIC_EXACT_PATHS:
            return True
        return any(path.startswith(prefix) for prefix in cls.PUBLIC_PREFIX_PATHS)
    
    async def dispatch(self, request: Request, call_next):
        """Check authentication for protected routes."""
        path = request.url.path

        # Block any v1 API usage with an explicit 410 Gone (no DB access)
        if path.startswith('/api') and not (path.startswith(API_PREFIX) or path == API_PREFIX):
            return JSONResponse(status_code=HTTPStatus.GONE, content={"detail": "Use the current API version"})
        
        # API callers read JSON and module imports need JavaScript, so neither may get the HTML
        # maintenance page: an API request waits for maintenance to end, a static file is
        # served (it never touches the database), and only a page load is redirected.
        if maintenance_service.is_active():
            if path == "/maintenance" or path.startswith(_STATIC_PREFIX):
                return await call_next(request)
            if not path.startswith(API_PREFIX):
                return RedirectResponse(url="/maintenance", status_code=HTTPStatus.FOUND)
            if not await _maintenance_ended_within(seconds=_MAINTENANCE_WAIT_SECONDS):
                return JSONResponse(
                    status_code=HTTPStatus.SERVICE_UNAVAILABLE,
                    content={"detail": "MetaList is busy finishing an operation on your notes. Try again once it is done."},
                )

        if self.is_public_path(path=path):
            return await call_next(request)
        
        # Startup and recoverable password transitions publish this memory-owned flag.
        if path in _FIRST_PASSWORD_PATHS and not is_encryption_required():
            return await call_next(request)

        token, error_detail = read_request_auth_token(request)
        if error_detail is not None:
            return JSONResponse(status_code=HTTPStatus.UNAUTHORIZED, content={"detail": error_detail})

        if token is None:
            return JSONResponse(
                status_code=HTTPStatus.UNAUTHORIZED,
                content={"detail": "Authentication required"}
            )

        if "x-metalist-tab-id" not in request.headers or request.headers["x-metalist-tab-id"] == "":
            return JSONResponse(status_code=HTTPStatus.BAD_REQUEST, content={"detail": "X-Metalist-Tab-Id header required"})
        # Every tab of a browser shares its sign-in; none owns it (multi-view editing, 2026-11-14:
        # before, one tab claimed it and the others showed "Take Over Session").
        if not token_service.verify_token(token):
            return JSONResponse(
                status_code=HTTPStatus.UNAUTHORIZED,
                content={"detail": "Authentication required"}
            )

        # Refresh token on user-initiated paths only
        if not any(path.startswith(p) for p in self.NO_TOKEN_REFRESH_PATHS):
            token_service.refresh_token(token)
        # The person was at this page just now: the hosted service's health answer says when (last_interaction.py).
        if PERSON_ACTIVE_HEADER in request.headers and request.headers[PERSON_ACTIVE_HEADER] == PERSON_ACTIVE_VALUE:
            last_interaction.record(at=datetime.now(timezone.utc))

        # The view is heard from (its edit locks last), and its note writes are checked as its own.
        user_agent = ""
        if "user-agent" in request.headers:
            user_agent = request.headers["user-agent"]
        # What the phone is not offered (phone_client.py).
        if PHONE_HEADER in request.headers and path.startswith(API_PREFIX) and refuses_phone(
            method=request.method, route_path=path[len(API_PREFIX):],
        ):
            return JSONResponse(status_code=HTTPStatus.FORBIDDEN, content={"detail": PHONE_REFUSAL})

        # A change sent again after its answer was lost applies once (applied_changes.py).
        change_id = applied_changes.NO_CHANGE_ID
        if applied_changes.CHANGE_ID_HEADER in request.headers:
            change_id = request.headers[applied_changes.CHANGE_ID_HEADER]
            if not applied_changes.is_change_id(change_id):
                return JSONResponse(status_code=HTTPStatus.BAD_REQUEST, content={"detail": "X-Metalist-Change-Id must be a random UUID"})
        # Dates the person sees follow the zone their page names (viewer_time.py).
        zone = viewer_time.NO_VIEWER_ZONE
        if viewer_time.VIEWER_TIME_ZONE_HEADER in request.headers:
            zone_name = request.headers[viewer_time.VIEWER_TIME_ZONE_HEADER]
            if not viewer_time.is_zone_name(zone_name):
                return JSONResponse(status_code=HTTPStatus.BAD_REQUEST, content={"detail": "X-Metalist-Time-Zone must name an IANA time zone"})
            zone = viewer_time.zone_named(zone_name)
        page_id = ""
        if EDITOR_PAGE_HEADER in request.headers:
            page_id = request.headers[EDITOR_PAGE_HEADER]
        view_token = edit_locks.enter_request(
            view_id=request.headers["x-metalist-tab-id"], token=token, user_agent=user_agent, page_id=page_id,
        )
        change_token = applied_changes.enter_request(change_id)
        zone_token = viewer_time.enter_request(zone)
        try:
            response = await call_next(request)
            # Only a successful response from the committed save can finish a departure.
            # The header is on a save alone (/save) and on one that travels with other changes.
            is_save = request.method == "PUT" and path.endswith("/save")
            is_save_among_changes = request.method == "POST" and path.endswith("/notes/changes-view")
            if (response.status_code == HTTPStatus.OK and (is_save or is_save_among_changes)
                    and EDITOR_SAVE_HEADER in request.headers):
                edit_locks.saved(view_id=request.headers["x-metalist-tab-id"], page_id=page_id,
                                 save_id=request.headers[EDITOR_SAVE_HEADER])
            return response
        finally:
            viewer_time.leave_request(zone_token)
            applied_changes.leave_request(change_token)
            edit_locks.leave_request(view_token)
