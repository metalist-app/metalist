"""Injectable monotonic clock and timer abstraction for deterministic testing."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
import heapq
import threading
import time
from typing import Protocol


class ScheduledTask(Protocol):
    """Handle to a scheduled timer callback."""

    def cancel(self) -> None: ...

    def join(self, timeout: float) -> None: ...


class RuntimeClock(Protocol):
    """Clock and delayed-callback abstraction used by watchdogs and expiration timers."""

    def monotonic(self) -> float: ...

    def sleep(self, seconds: float) -> None: ...

    def schedule(
        self,
        *,
        delay_seconds: float,
        callback: Callable[[], None],
        daemon: bool,
    ) -> ScheduledTask: ...


class _SystemScheduledTask:
    def __init__(self, timer: threading.Timer) -> None:
        self._timer = timer

    def cancel(self) -> None:
        self._timer.cancel()

    def join(self, timeout: float) -> None:
        self._timer.join(timeout=timeout)


class SystemRuntimeClock:
    """Production runtime clock backed by ``time`` and ``threading.Timer``."""

    def monotonic(self) -> float:
        return time.monotonic()

    def sleep(self, seconds: float) -> None:
        time.sleep(seconds)

    def schedule(
        self,
        *,
        delay_seconds: float,
        callback: Callable[[], None],
        daemon: bool,
    ) -> ScheduledTask:
        timer = threading.Timer(delay_seconds, callback)
        timer.daemon = daemon
        timer.start()
        return _SystemScheduledTask(timer)


@dataclass(slots=True)
class _VirtualEntry:
    due_at: float
    sequence: int
    callback: Callable[[], None]
    cancelled: bool
    done_event: threading.Event


class VirtualScheduledTask:
    """Handle for a timer registered against ``VirtualRuntimeClock``."""

    def __init__(self, entry: _VirtualEntry) -> None:
        self._entry = entry

    def cancel(self) -> None:
        self._entry.cancelled = True

    def join(self, timeout: float) -> None:
        self._entry.done_event.wait(timeout=timeout)


class VirtualRuntimeClock:
    """Deterministic zero-wait virtual clock for testing watchdogs and timers."""

    def __init__(self, *, start_monotonic: float) -> None:
        if start_monotonic < 0:
            raise ValueError("start_monotonic must be non-negative")
        self._lock = threading.RLock()
        self._now = float(start_monotonic)
        self._sequence = 0
        self._heap: list[tuple[float, int, _VirtualEntry]] = []

    def monotonic(self) -> float:
        with self._lock:
            return self._now

    def sleep(self, seconds: float) -> None:
        if seconds < 0:
            raise ValueError("seconds must be non-negative")
        self.advance(seconds)

    def schedule(
        self,
        *,
        delay_seconds: float,
        callback: Callable[[], None],
        daemon: bool,
    ) -> ScheduledTask:
        del daemon
        if delay_seconds < 0:
            raise ValueError("delay_seconds must be non-negative")
        with self._lock:
            due_at = self._now + delay_seconds
            self._sequence += 1
            entry = _VirtualEntry(
                due_at=due_at,
                sequence=self._sequence,
                callback=callback,
                cancelled=False,
                done_event=threading.Event(),
            )
            heapq.heappush(self._heap, (due_at, self._sequence, entry))
            return VirtualScheduledTask(entry)

    def pending_count(self) -> int:
        with self._lock:
            return sum(1 for _, _, entry in self._heap if not entry.cancelled)

    def advance(self, seconds: float) -> int:
        """Advance virtual time by ``seconds`` and execute due uncancelled callbacks in order."""
        if seconds < 0:
            raise ValueError("seconds must be non-negative")
        with self._lock:
            target = self._now + seconds
        fired = 0
        while True:
            next_entry: _VirtualEntry | None = None
            with self._lock:
                while self._heap:
                    due_at, _, candidate = self._heap[0]
                    if candidate.cancelled:
                        heapq.heappop(self._heap)
                        continue
                    if due_at > target:
                        break
                    heapq.heappop(self._heap)
                    if due_at > self._now:
                        self._now = due_at
                    next_entry = candidate
                    break
                if next_entry is None:
                    self._now = target
                    break
            next_entry.callback()
            next_entry.done_event.set()
            fired += 1
        return fired
