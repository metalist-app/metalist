"""When the person last used this vault, for the hosted service's health answer
(docs/ready-to-build/deployment-profiles.md, "last_interaction_at"; asked by the hosted service
2026-12-04, agreed by the maintainer 2026-12-07). The control plane reads it for its 14-day
dormancy clock and to pick a quiet moment for a deploy.

A request counts when it is signed in and its page says the person pressed, typed, scrolled or
resized it within the last few seconds (`PERSON_ACTIVE_HEADER`, set by person-activity.js): what
they open, search, load, change or scroll is sent then. The page's own polls, and a hidden tab's,
come later and don't say so. Kept in memory only: null after a start until the person comes back."""

from __future__ import annotations

import threading
from datetime import datetime, timezone

PERSON_ACTIVE_HEADER = "x-metalist-person-active"
PERSON_ACTIVE_VALUE = "1"


class LastInteraction:
    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._at: datetime | None = None

    def record(self, *, at: datetime) -> None:
        assert at.tzinfo is not None, "an interaction time is in UTC"
        with self._lock:
            # Requests finish out of order; the latest time stays.
            if self._at is None or at > self._at:
                self._at = at

    def as_iso(self) -> str | None:
        """UTC ISO 8601 to the second, or None before the first interaction since start."""
        with self._lock:
            at = self._at
        if at is None:
            return None
        return at.astimezone(timezone.utc).isoformat(timespec="seconds")

    def forget(self) -> None:
        """For tests: as after a start."""
        with self._lock:
            self._at = None


last_interaction = LastInteraction()
