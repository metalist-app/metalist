"""On hosted a vault fetches at most 60 link titles and site icons a minute, the rest waiting
(docs/ready-to-build/deployment-profiles.md §4)."""

from threading import Condition

import pytest

from app import deployment_profile
from app.services import fetch_pace, link_icons, link_titles
from app.services.fetch_pace import FetchPace


class _Clock:
    def __init__(self) -> None:
        self.now = 1000.0
        self.waits: list[float] = []

    def __call__(self) -> float:
        return self.now

    def wait(self, _changed: Condition, seconds: float) -> None:
        self.waits.append(seconds)
        self.now += seconds


def _pace(clock: _Clock, *, fetches: int) -> FetchPace:
    return FetchPace(fetches_per_window=fetches, window_seconds=60.0, clock=clock, wait=clock.wait)


def test_the_first_fetches_of_a_minute_start_at_once_and_the_next_waits_out_the_oldest():
    clock = _Clock()
    pace = _pace(clock, fetches=3)
    assert [pace.take_turn(), pace.take_turn()] == [True, True]
    clock.now += 10.0
    assert pace.take_turn() is True
    assert clock.waits == []
    assert pace.take_turn() is True
    # The fourth waited until the first was a minute ago: 50 seconds, not a whole minute.
    assert clock.waits == [50.0]
    assert pace.take_turn() is True
    assert clock.waits == [50.0], "the second fetch is a minute ago by then too"
    assert pace.take_turn() is True
    assert clock.waits == [50.0, 10.0]


def test_never_more_than_the_limit_in_any_minute():
    clock = _Clock()
    pace = _pace(clock, fetches=60)
    started = []
    for _ in range(200):
        assert pace.take_turn() is True
        started.append(clock.now)
    for index, moment in enumerate(started):
        in_the_minute_from_here = [other for other in started[index:] if other < moment + 60.0]
        assert len(in_the_minute_from_here) <= 60


def test_a_fetch_that_waits_is_dropped_when_the_server_stops():
    clock = _Clock()
    pace = FetchPace(fetches_per_window=1, window_seconds=60.0, clock=clock, wait=lambda _changed, _seconds: pace.stop())
    assert pace.take_turn() is True
    assert pace.take_turn() is False
    assert pace.take_turn() is False


def test_a_pace_must_allow_something():
    clock = _Clock()
    with pytest.raises(ValueError):
        _pace(clock, fetches=0)


def test_the_limit_is_60_a_minute():
    assert fetch_pace.HOSTED_FETCHES_PER_MINUTE == 60


def _hosted(monkeypatch, pace: FetchPace) -> None:
    monkeypatch.setenv(deployment_profile.DEPLOYMENT_VARIABLE_NAME, deployment_profile.HOSTED_DEPLOYMENT)
    monkeypatch.setattr(fetch_pace, "_hosted_pace", pace)


class _Inline:
    """The lookup workers, run in place."""

    def submit(self, job, *args):
        job(*args)


def test_titles_and_icons_take_their_turns_from_the_same_minute_on_hosted(monkeypatch):
    clock = _Clock()
    _hosted(monkeypatch, _pace(clock, fetches=2))
    monkeypatch.setattr(link_titles, "_FETCHER_EXECUTOR", _Inline())
    fetched = []
    monkeypatch.setattr(link_titles, "_run_fetch_job", lambda url, _generation: fetched.append(url))
    fetcher = link_titles.LinkTitleFetcher()
    fetcher.submit("https://example.com/a", 1)
    # A site's icon goes through the same workers (link_icons._submit_fetch).
    fetcher.submit_job(lambda origin, _generation: fetched.append(origin), "https://example.com", 1)
    assert clock.waits == []
    fetcher.submit("https://example.com/b", 1)
    assert clock.waits == [60.0]
    assert fetched == ["https://example.com/a", "https://example.com", "https://example.com/b"]
    assert link_icons.link_title_fetcher.submit_job.__func__ is link_titles.LinkTitleFetcher.submit_job


def test_a_fetch_dropped_at_the_stop_is_never_made(monkeypatch):
    clock = _Clock()
    pace = _pace(clock, fetches=1)
    _hosted(monkeypatch, pace)
    monkeypatch.setattr(link_titles, "_FETCHER_EXECUTOR", _Inline())
    fetched = []
    pace.stop()
    link_titles.LinkTitleFetcher().submit_job(fetched.append, "https://example.com")
    assert fetched == []


@pytest.mark.parametrize("profile", [deployment_profile.PERSONAL_DEPLOYMENT, deployment_profile.SELF_HOSTED_DEPLOYMENT])
def test_on_the_persons_own_server_nothing_waits(monkeypatch, profile):
    monkeypatch.setenv(deployment_profile.DEPLOYMENT_VARIABLE_NAME, profile)
    clock = _Clock()
    monkeypatch.setattr(fetch_pace, "_hosted_pace", _pace(clock, fetches=1))
    assert [fetch_pace.take_fetch_turn() for _ in range(5)] == [True] * 5
    assert clock.waits == []
