"""Dates a person sees follow the person's time zone, not the server's
(docs/ready-to-build/deployment-profiles.md §3 item 5, §8 invariant 4): "Today", the date ranges,
the day groups, the days of search history, export names and times, and the year a date written
without one is in. A cloud server runs in UTC; a personal one may not be where its user is.

The page names its IANA zone on every request (X-Metalist-Time-Zone, session-auth.js), and the
auth middleware holds it for the request. Work no page asked for (startup, background work) has
no viewer, and uses the server's own zone. Every zone is looked up in the IANA database: the
system's, or the tzdata package's where the system has none (Windows).
"""

from __future__ import annotations

from contextvars import ContextVar, Token
from datetime import date, datetime, time, timezone, tzinfo
from functools import lru_cache
from zoneinfo import ZoneInfo, available_timezones

from app.services.input_errors import InputRejected

VIEWER_TIME_ZONE_HEADER = "x-metalist-time-zone"
# A request no page made, or work outside any request: the server's zone.
NO_VIEWER_ZONE = None
# IANA zone names are short: "America/Argentina/ComodRivadavia" is among the longest.
_MAX_ZONE_NAME_LENGTH = 64

_viewer_zone: ContextVar[tzinfo | None] = ContextVar("viewer_time_zone", default=NO_VIEWER_ZONE)


def is_zone_name(name: str) -> bool:
    """Whether a page named an IANA zone (the middleware answers anything else with 400)."""
    return isinstance(name, str) and 0 < len(name) <= _MAX_ZONE_NAME_LENGTH and name in _zone_names()


def zone_named(name: str) -> tzinfo:
    """The IANA zone a page named."""
    if not is_zone_name(name):
        raise InputRejected(f"{name} is not a time zone")
    return ZoneInfo(name)


@lru_cache(maxsize=1)
def _zone_names() -> frozenset[str]:
    """Every zone the IANA database holds, read once."""
    return frozenset(available_timezones())


def enter_request(zone: tzinfo | None) -> Token[tzinfo | None]:
    return _viewer_zone.set(zone)


def leave_request(token: Token[tzinfo | None]) -> None:
    _viewer_zone.reset(token)


def viewer_zone_name() -> str:
    """The IANA name of the zone the page named, for the vault to take as its own
    (vault_time_zone.py). A request that named none cannot give it one."""
    zone = _viewer_zone.get()
    if zone is NO_VIEWER_ZONE:
        raise InputRejected("This request names no time zone")
    if not isinstance(zone, ZoneInfo):
        raise TypeError("A viewer's zone is an IANA zone")
    return zone.key


def in_viewer_zone(moment: datetime) -> datetime:
    """A stored time as the viewer's clock read it then. With no viewer, the server's zone as it
    stood on that date (its own daylight-saving offset, not today's)."""
    if moment.tzinfo is None:
        raise ValueError("A stored time carries its zone")
    zone = _viewer_zone.get()
    if zone is NO_VIEWER_ZONE:
        return moment.astimezone()
    return moment.astimezone(zone)


def in_server_zone(moment: datetime) -> datetime:
    """A stored time on the server's own clock, whoever is looking: what @created and @updated
    read, in a rule and in a search, in a vault no browser has opened yet
    (vault_time_zone.in_vault_zone)."""
    if moment.tzinfo is None:
        raise ValueError("A stored time carries its zone")
    return moment.astimezone()


def viewer_now() -> datetime:
    """Now, in the viewer's zone (aware)."""
    return in_viewer_zone(datetime.now(timezone.utc))


def viewer_wall_clock() -> datetime:
    """Now as the viewer's clock reads it, without a zone: where code compares wall-clock times."""
    return viewer_now().replace(tzinfo=None)


def viewer_today() -> date:
    return viewer_now().date()


def start_of_viewer_day(day: date) -> datetime:
    """Midnight of that day on the viewer's clock (aware)."""
    midnight = datetime.combine(day, time.min)
    zone = _viewer_zone.get()
    if zone is NO_VIEWER_ZONE:
        return midnight.astimezone()
    return midnight.replace(tzinfo=zone)
