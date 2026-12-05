"""Dates a person sees follow the person's time zone, not the server's (viewer_time.py;
docs/ready-to-build/deployment-profiles.md §3 item 5): the zone the page names, with each date's own
daylight-saving offset."""
from __future__ import annotations

from datetime import date, datetime, timezone

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.middleware import auth as auth_middleware
from app.services import tokens, viewer_time
from app.services.input_errors import InputRejected


def _as_viewer_in(name: str, action):
    token = viewer_time.enter_request(viewer_time.zone_named(name))
    try:
        return action()
    finally:
        viewer_time.leave_request(token)


def test_a_stored_time_reads_as_the_viewers_clock_did_then() -> None:
    # 03:30 UTC on 2 November: 22:30 the evening before in New York (EST), and in summer 23:30 (EDT).
    winter = datetime(2026, 11, 2, 3, 30, tzinfo=timezone.utc)
    summer = datetime(2026, 7, 2, 3, 30, tzinfo=timezone.utc)
    assert _as_viewer_in('America/New_York', lambda: viewer_time.in_viewer_zone(winter)).replace(tzinfo=None) == datetime(2026, 11, 1, 22, 30)
    assert _as_viewer_in('America/New_York', lambda: viewer_time.in_viewer_zone(summer)).replace(tzinfo=None) == datetime(2026, 7, 1, 23, 30)
    assert _as_viewer_in('Europe/Paris', lambda: viewer_time.in_viewer_zone(winter)).date() == date(2026, 11, 2)


def test_today_is_the_viewers_day() -> None:
    # Exactly 24 hours apart, neither with daylight saving: a day apart at every moment.
    kiritimati = _as_viewer_in('Pacific/Kiritimati', viewer_time.viewer_today)
    honolulu = _as_viewer_in('Pacific/Honolulu', viewer_time.viewer_today)
    assert (kiritimati - honolulu).days == 1


def test_a_day_starts_at_midnight_on_the_viewers_clock() -> None:
    start = _as_viewer_in('America/New_York', lambda: viewer_time.start_of_viewer_day(date(2026, 11, 1)))
    assert start == datetime(2026, 11, 1, 4, 0, tzinfo=timezone.utc)


def test_with_no_viewer_the_servers_zone_on_that_date() -> None:
    winter = datetime(2026, 11, 2, 3, 30, tzinfo=timezone.utc)
    assert viewer_time.in_viewer_zone(winter) == winter.astimezone()
    assert viewer_time.in_viewer_zone(winter).utcoffset() == winter.astimezone().utcoffset()


@pytest.mark.parametrize("name", ['America/New_York', 'UTC', 'Asia/Kolkata', 'America/Argentina/Buenos_Aires'])
def test_an_iana_zone_is_a_zone(name: str) -> None:
    assert viewer_time.is_zone_name(name)


@pytest.mark.parametrize("name", ['', 'Mars/Olympus_Mons', '../../etc/passwd', 'EST5EDT,M3.2.0', 'x' * 80])
def test_anything_else_is_refused(name: str) -> None:
    assert not viewer_time.is_zone_name(name)
    with pytest.raises(InputRejected):
        viewer_time.zone_named(name)


def test_a_stored_time_without_a_zone_fails_loudly() -> None:
    with pytest.raises(ValueError):
        viewer_time.in_viewer_zone(datetime(2026, 11, 2, 3, 30))


def _app_reporting_the_viewers_day(monkeypatch) -> tuple[TestClient, dict[str, str]]:
    monkeypatch.setattr(tokens, 'get_session_timeout_minutes', lambda: 0)
    service = tokens.TokenService()
    monkeypatch.setattr(auth_middleware, 'token_service', service)
    app = FastAPI()
    app.add_middleware(auth_middleware.AuthMiddleware)

    @app.get('/api2/fixture')
    def endpoint():
        return {'today': viewer_time.viewer_today().isoformat()}

    headers = {'Authorization': 'Bearer ' + service.create_token('fixture', dek=None), 'X-Metalist-Tab-Id': 'fixture-tab'}
    return TestClient(app), headers


def test_the_zone_a_page_names_holds_for_its_request(monkeypatch) -> None:
    client, headers = _app_reporting_the_viewers_day(monkeypatch)
    east = client.get('/api2/fixture', headers={**headers, 'X-Metalist-Time-Zone': 'Pacific/Kiritimati'}).json()['today']
    west = client.get('/api2/fixture', headers={**headers, 'X-Metalist-Time-Zone': 'Pacific/Honolulu'}).json()['today']
    assert (date.fromisoformat(east) - date.fromisoformat(west)).days == 1
    # The request is over: what follows has no viewer.
    assert viewer_time.in_viewer_zone(datetime(2026, 1, 1, tzinfo=timezone.utc)).utcoffset() == datetime(2026, 1, 1, tzinfo=timezone.utc).astimezone().utcoffset()


def test_a_page_naming_no_zone_is_refused(monkeypatch) -> None:
    client, headers = _app_reporting_the_viewers_day(monkeypatch)
    response = client.get('/api2/fixture', headers={**headers, 'X-Metalist-Time-Zone': 'Mars/Olympus_Mons'})
    assert response.status_code == 400
    assert response.json() == {'detail': 'X-Metalist-Time-Zone must name an IANA time zone'}
