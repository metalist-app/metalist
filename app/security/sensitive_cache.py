"""Caches whose live references must not survive encrypted namespace logout."""

from functools import wraps
from collections import OrderedDict, namedtuple
from typing import Generic, TypeVar
from app.services import safe_log
from app.services.resource_limits import retained_bytes
from threading import RLock

T = TypeVar("T")


_lock = RLock()
_enabled = True  # shockharness: ignore[STATE001] reason="every access holds the module _lock"
_clearers = []  # shockharness: ignore[STATE001] reason="appended and iterated only under the module _lock"


CacheInfo = namedtuple('CacheInfo', 'hits misses maxsize currsize')


class Uncounted(Generic[T]):
    """Something an entry refers to without owning it: held, and left out of the entry's size.

    A memo measures each entry before keeping it and refuses one over its limit. What everything
    shares (the compiled tag rules) was counted into each entry that referred to it, and made
    most of its size: 11.5 of the 16 MiB allowed with 8,000 simple rules. In a vault with more,
    no such entry was ever kept, so every list of tag suggestions was worked out from scratch
    (found 2026-11-26 from a real vault's step timings). Being neither a container nor a
    dataclass, this is measured as one small object (resource_limits.retained_bytes)."""

    __slots__ = ("value",)

    def __init__(self, value: T) -> None:
        self.value = value


class SensitiveMemo:
    """Bounded LRU whose entries are purged with every other sensitive cache.

    Nothing is stored while sensitive caches are disabled (locked namespace).
    Callers own validity: lookup() returns a stored value, and store()
    replaces it, so entries can be checked against current state before use.
    """

    def __init__(self, *, name: str, maxsize: int, max_bytes: int) -> None:
        if maxsize <= 0 or max_bytes <= 0:
            raise ValueError("maxsize and max_bytes must be positive")
        if name not in safe_log.SENSITIVE_MEMO_NAMES:
            raise ValueError(f"{name!r} is not a memo the log knows (safe_log.SENSITIVE_MEMO_NAMES)")
        # Named in the log when an entry is refused (store).
        self._name = name
        self._has_logged_refusal = False
        self._maxsize = maxsize
        self._max_bytes = max_bytes
        self._entries: OrderedDict = OrderedDict()
        self._sizes: dict = {}
        self._used = 0
        self._hits = 0
        self._misses = 0
        with _lock:
            _clearers.append(self.clear)

    def clear(self) -> None:
        with _lock:
            self._entries.clear()
            self._sizes.clear()
            self._used = self._hits = self._misses = 0

    def info(self) -> CacheInfo:
        with _lock:
            return CacheInfo(self._hits, self._misses, self._maxsize, len(self._entries))

    def lookup(self, key: object) -> tuple:
        """Return (True, value) for a stored key, else (False, None)."""
        with _lock:
            if _enabled and key in self._entries:
                self._hits += 1
                self._entries.move_to_end(key)
                return True, self._entries[key]
            if _enabled:
                self._misses += 1
            return False, None

    def store(self, key: object, value: object) -> None:
        with _lock:
            if not _enabled:
                return
            if key in self._entries:
                del self._entries[key]
                self._used -= self._sizes.pop(key)
            size = retained_bytes((key, value))
            if size > self._max_bytes:
                # Not kept, and worked out again at every request: said once, since it was
                # silent and hid that nothing was ever kept (2026-11-26).
                if not self._has_logged_refusal:
                    self._has_logged_refusal = True
                    safe_log.log_event(
                        "WARNING", "memo.entry_refused",
                        memo=self._name, entry_bytes=size, limit_bytes=self._max_bytes,
                    )
                return
            self._entries[key], self._sizes[key] = value, size
            self._used += size
            while len(self._entries) > self._maxsize or self._used > self._max_bytes:
                expired, _ = self._entries.popitem(last=False)
                self._used -= self._sizes.pop(expired)


def sensitive_lru_cache(*, name: str, maxsize: int, max_bytes: int):
    def decorate(function):
        memo = SensitiveMemo(name=name, maxsize=maxsize, max_bytes=max_bytes)

        @wraps(function)
        def guarded(*args, **kwargs):
            with _lock:
                if not _enabled:
                    return function(*args, **kwargs)
                key = (args, tuple(sorted(kwargs.items())))
                found, value = memo.lookup(key)
                if found:
                    return value
                value = function(*args, **kwargs)
                memo.store(key, value)
                return value

        guarded.cache_clear = memo.clear
        guarded.cache_info = memo.info
        return guarded
    return decorate


def disable_and_clear_sensitive_caches() -> None:
    global _enabled
    with _lock:
        _enabled = False
        for clear in _clearers:
            clear()


def enable_sensitive_caches() -> None:
    global _enabled
    with _lock:
        _enabled = True


def register_sensitive_cache(clear) -> None:
    """Clear a cache kept elsewhere along with every other sensitive cache. A cache that fills
    itself checks sensitive_caches_enabled() after filling, outside its own lock, and clears
    itself when they are disabled: clear() runs under this module's lock."""
    with _lock:
        _clearers.append(clear)


def sensitive_caches_enabled() -> bool:
    with _lock:
        return _enabled


def clear_sensitive_caches() -> None:
    with _lock:
        for clear in _clearers:
            clear()
