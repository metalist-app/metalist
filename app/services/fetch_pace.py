"""On the hosted service a vault looks up at most so many link titles and site icons a minute, and
the rest wait their turn (docs/ready-to-build/deployment-profiles.md §4). Elsewhere nothing waits:
the server is the person's own."""

from collections import deque
from collections.abc import Callable
from threading import Condition
import time

from app.deployment_profile import is_hosted

HOSTED_FETCHES_PER_MINUTE = 60
_MINUTE_SECONDS = 60.0


class FetchPace:
    """At most `fetches_per_window` fetches start in any `window_seconds`; a further one waits
    until the oldest of them is that long ago."""

    def __init__(
        self, *, fetches_per_window: int, window_seconds: float, clock: Callable[[], float],
        wait: Callable[[Condition, float], object],
    ) -> None:
        if fetches_per_window < 1 or window_seconds <= 0:
            raise ValueError(f"not a pace: {fetches_per_window} fetches in {window_seconds} seconds")
        self._fetches_per_window = fetches_per_window
        self._window_seconds = window_seconds
        self._clock = clock
        self._wait = wait
        self._changed = Condition()
        self._started: deque[float] = deque()
        self._is_stopping = False

    def take_turn(self) -> bool:
        """Wait until a fetch may start. False once the server is stopping: the fetch is dropped,
        so nothing that waits holds up the stop."""
        with self._changed:
            while not self._is_stopping:
                now = self._clock()
                while self._started and self._started[0] + self._window_seconds <= now:
                    self._started.popleft()
                if len(self._started) < self._fetches_per_window:
                    self._started.append(now)
                    return True
                self._wait(self._changed, self._started[0] + self._window_seconds - now)
            return False

    def stop(self) -> None:
        with self._changed:
            self._is_stopping = True
            self._changed.notify_all()


def _wait_for_change(changed: Condition, seconds: float) -> object:
    return changed.wait(timeout=seconds)


_hosted_pace = FetchPace(
    fetches_per_window=HOSTED_FETCHES_PER_MINUTE, window_seconds=_MINUTE_SECONDS, clock=time.monotonic, wait=_wait_for_change,
)


def take_fetch_turn() -> bool:
    """Whether a link's title or a site's icon may be fetched now, after waiting where it must."""
    if not is_hosted():
        return True
    return _hosted_pace.take_turn()


def stop_waiting_fetches() -> None:
    _hosted_pace.stop()
