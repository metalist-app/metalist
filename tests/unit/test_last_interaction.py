"""When the person last used the vault, in the hosted service's health answer
(docs/ready-to-build/deployment-profiles.md, "last_interaction_at"): a signed-in request whose
page says the person was just active sets it; the page's polls, a request nobody signed in for and
a start leave it as it was."""

from __future__ import annotations

import asyncio
import json
from datetime import datetime, timedelta, timezone
from http import HTTPStatus
from types import SimpleNamespace

import pytest
from starlette.requests import Request
from starlette.responses import Response

import app.api.middleware.auth as auth_middleware
from app.api.middleware.auth import AuthMiddleware
from app.api.routes.health import health
from app.services.last_interaction import PERSON_ACTIVE_HEADER, LastInteraction, last_interaction
from app.version import __version__

NOTES_PATH = "/api2/notes/search"
TAB_ID = "tab-1"


@pytest.fixture(autouse=True)
def fresh_start(monkeypatch: pytest.MonkeyPatch):
    last_interaction.forget()
    monkeypatch.setattr(auth_middleware.token_service, "verify_token", lambda token: token == "good")
    monkeypatch.setattr(auth_middleware.token_service, "refresh_token", lambda token: token)
    yield
    last_interaction.forget()


def _request(*, token: str, person_active: bool) -> Request:
    headers = [(b"authorization", f"Bearer {token}".encode()), (b"x-metalist-tab-id", TAB_ID.encode())]
    if person_active:
        headers.append((PERSON_ACTIVE_HEADER.encode(), b"1"))
    return Request({
        "type": "http", "method": "GET", "scheme": "http", "path": NOTES_PATH, "raw_path": NOTES_PATH.encode(),
        "query_string": b"", "headers": headers, "client": ("127.0.0.1", 1234), "server": ("127.0.0.1", 8000),
    })


def _send(request: Request) -> int:
    async def answered(_request: Request) -> Response:
        return Response(status_code=HTTPStatus.OK)
    return asyncio.run(AuthMiddleware(lambda scope, receive, send: None).dispatch(request, answered)).status_code


def _hosted_health() -> dict:
    request = SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(
        hosted_snapshots=SimpleNamespace(hourly_state=lambda: "running"))))
    return json.loads(health(request).body)


def test_after_a_start_the_health_answer_says_null() -> None:
    assert _hosted_health() == {
        "status": "ok", "version": __version__, "hourly_snapshots": "running", "last_interaction_at": None,
    }


def test_a_request_the_person_caused_sets_the_time() -> None:
    before = datetime.now(timezone.utc).replace(microsecond=0)
    assert _send(_request(token="good", person_active=True)) == HTTPStatus.OK
    after = datetime.now(timezone.utc)
    at = datetime.fromisoformat(_hosted_health()["last_interaction_at"])
    assert at.tzinfo == timezone.utc and before <= at <= after


def test_the_pages_own_polls_leave_it_as_it_was() -> None:
    assert _send(_request(token="good", person_active=False)) == HTTPStatus.OK
    assert _hosted_health()["last_interaction_at"] is None


def test_a_request_nobody_signed_in_for_leaves_it_as_it_was() -> None:
    assert _send(_request(token="stranger", person_active=True)) == HTTPStatus.UNAUTHORIZED
    assert _hosted_health()["last_interaction_at"] is None


def test_the_latest_time_stays_when_requests_finish_out_of_order() -> None:
    clock = LastInteraction()
    later = datetime(2026, 12, 7, 12, 0, 30, tzinfo=timezone.utc)
    clock.record(at=later)
    clock.record(at=later - timedelta(seconds=10))
    assert clock.as_iso() == "2026-12-07T12:00:30+00:00"


def test_off_the_hosted_service_the_answer_says_nothing_of_the_person() -> None:
    _send(_request(token="good", person_active=True))
    answer = health(SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(hosted_snapshots=None))))
    assert json.loads(answer.body) == {"status": "ok", "version": __version__}
