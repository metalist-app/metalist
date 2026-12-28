"""A hosted vault's claim: the one process that may write it (docs/ready-to-build/
commit-and-shutdown-protocol.md, section 2.2, "Two processes never write one database"; agreed
with the hosted service 2026-12-03).

The hosted control plane gives each start of a vault's process the next generation number of
that vault's claim, which only increases, and says it in `METALIST_CLAIM_GENERATION`. Before the
new process starts, it writes the vault's current generation into `.claim-generation` in the
vault's folder: one line, the number, replaced whole (write and rename).

A process whose number the file no longer names has been replaced. It may still be running: on
a host the control plane can't reach, or paused and resumed. So MetaList reads the file afresh:

- at start, before the vault is opened;
- before every commit that writes the notes database or the files catalog, and again after it,
  before anybody hears that the change is saved;
- before a recoverable change copies the vault for its journal (live_recovery.py), and before a
  snapshot is taken or published (hosted_snapshot.py).

Each of these reads is under the one writer. When the file names another number, or none, the
process commits nothing more: it logs `vault.claim_lost` and exits at once with EXIT_CLAIM_LOST,
which the control plane never restarts. What it had not committed is lost with it, as at a
SIGKILL; the page keeps the person's change and sends it again to the new process.

A process nobody uses commits nothing, and would hold the vault's lock while its replacement
waits for it. So ClaimWatch also looks every CLAIM_WATCH_INTERVAL_SECONDS, holding nothing. It
ends the process only when the file names another number (the hosted service, 2026-12-27).

An error from the storage is no answer: the claim is neither held nor lost (2026-12-27; before,
it read as a file that is not there, and ended the process for good). A start fails with it, a
save waits and reads again (require_claim_held_to_commit), and the watch looks again later.

What this can't do: a process paused between its read and its commit still commits once it
resumes. Its commit then goes to a log file the new process no longer uses (vault_lock.py), and
the read after it ends the process with no answer, so the page sends the change to the new one
(2026-12-28). The control plane still starts the new process only after the old one is stopped
or its host confirmed gone: a start paused just as it puts its own log in place is not caught.

Off the hosted service a vault's process is its owner's own: the variable is refused there, and
nothing is read.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import os
from pathlib import Path
import threading
import time
from typing import NoReturn

from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT, resolve_deployment_profile
from app.services import safe_log
from app.services.exception_capture import CapturedExceptionContext

CLAIM_GENERATION_VARIABLE_NAME = "METALIST_CLAIM_GENERATION"
CLAIM_FILE_NAME = ".claim-generation"
# This process lost its vault's claim: never restart it (agreed with the hosted service 2026-12-03).
EXIT_CLAIM_LOST = 5
# The storage gave errors for too long: start this process again.
EXIT_CLAIM_NOT_READ = 1
# A save waits this long for a storage that answers with errors, reading once a second. Above the 4
# minutes without storage the hosted service has seen a process outlive.
CLAIM_WAIT_LIMIT_SECONDS = 300
_SECONDS_BETWEEN_READS = 1
# Well under the 2 minutes the hosted service gives a replacement waiting for the vault's lock.
CLAIM_WATCH_INTERVAL_SECONDS = 30.0
# The first generation the control plane gives; numbers only increase from there.
_FIRST_GENERATION = 1
# What the log says the file held: a number (another's, when the claim is lost), none, or not a number.
CLAIM_FILE_NAMES_ANOTHER = "another"
CLAIM_FILE_MISSING = "missing"
CLAIM_FILE_UNREADABLE = "unreadable"
assert safe_log.CLAIM_FILE_STATES == {CLAIM_FILE_NAMES_ANOTHER, CLAIM_FILE_MISSING, CLAIM_FILE_UNREADABLE}
# Logged as the number found when the file names none.
_NO_NUMBER_FOUND = 0


@dataclass(frozen=True, slots=True)
class VaultClaim:
    generation: int


@dataclass(frozen=True, slots=True)
class _ClaimFileRead:
    """What `.claim-generation` held: one of safe_log.CLAIM_FILE_STATES, with the number when it named one."""

    state: str
    generation: int


def _generation_written(written: str, *, name: str) -> int:
    if not written.isascii() or not written.isdigit() or int(written) < _FIRST_GENERATION:
        raise RuntimeError(f"{name} must be a whole number from {_FIRST_GENERATION} up, got {written!r}")
    return int(written)


def resolve_vault_claim(*, environ: Mapping[str, str]) -> VaultClaim | None:
    """The claim this process was started with: on the hosted service it must be given; off it,
    it must not be (a vault there has no control plane, and a claim nobody checks misleads)."""
    is_hosted = resolve_deployment_profile(environ=environ) == HOSTED_DEPLOYMENT
    if not is_hosted:
        if CLAIM_GENERATION_VARIABLE_NAME in environ:
            raise RuntimeError(
                f"{CLAIM_GENERATION_VARIABLE_NAME} is for {DEPLOYMENT_VARIABLE_NAME}=hosted only: "
                "off the hosted service no control plane gives a vault's claim"
            )
        return None
    if CLAIM_GENERATION_VARIABLE_NAME not in environ:
        raise RuntimeError(
            f"{DEPLOYMENT_VARIABLE_NAME}=hosted needs {CLAIM_GENERATION_VARIABLE_NAME}: a hosted vault's process "
            "never writes without knowing which claim it holds"
        )
    return VaultClaim(generation=_generation_written(environ[CLAIM_GENERATION_VARIABLE_NAME], name=CLAIM_GENERATION_VARIABLE_NAME))


def _read_claim_file(vault_folder: Path) -> _ClaimFileRead:
    """The file as it is now, opened afresh: on network storage a fresh open sees another host's
    rename (close-to-open consistency), where a file kept open might not."""
    # Read, never asked whether it is there: Python's exists() says no when the storage fails.
    missing = CapturedExceptionContext(FileNotFoundError, boundary="app/db/vault_claim.py:_read_claim_file:missing")
    written = ""
    with missing:
        written = (vault_folder / CLAIM_FILE_NAME).read_text(encoding="ascii", errors="replace")
    if missing.captured_exception is not None:
        return _ClaimFileRead(state=CLAIM_FILE_MISSING, generation=_NO_NUMBER_FOUND)
    written = written.strip()
    if not written.isascii() or not written.isdigit():
        return _ClaimFileRead(state=CLAIM_FILE_UNREADABLE, generation=_NO_NUMBER_FOUND)
    return _ClaimFileRead(state=CLAIM_FILE_NAMES_ANOTHER, generation=int(written))


def _try_to_read_claim_file(vault_folder: Path) -> tuple[_ClaimFileRead | None, BaseException | None]:
    """What the file held, or the error the storage gave instead."""
    storage_away = CapturedExceptionContext(OSError, boundary="app/db/vault_claim.py:_try_to_read_claim_file:storage_away")
    found = None
    with storage_away:
        found = _read_claim_file(vault_folder)
    return found, storage_away.captured_exception


def is_claim_file_readable(vault_folder: Path) -> bool:
    """Whether the vault's storage answers just now. A file that is not there is an answer."""
    _found, error = _try_to_read_claim_file(vault_folder)
    return error is None


def _leave(status: int) -> NoReturn:
    """Ends the process at once: nothing more is committed, no cleanup runs, no page hears more."""
    os._exit(status)


def _pause(seconds: float) -> None:
    time.sleep(seconds)


def _now() -> float:
    return time.monotonic()


def require_claim_held(vault_folder: Path) -> None:
    """Returns only while this process still holds the vault's claim (always, off the hosted
    service). Otherwise it logs and exits with EXIT_CLAIM_LOST, committing nothing. An error from
    the storage is raised."""
    claim = resolve_vault_claim(environ=os.environ)
    if claim is None:
        return
    _leave_unless_named(claim, _read_claim_file(vault_folder))


def require_claim_held_to_commit(vault_folder: Path) -> None:
    """As require_claim_held, for a change about to be committed, or just committed and about to be
    called saved: while the storage answers with errors it waits, as it would on a storage that does
    not answer. Failing the change instead would have the vault read again from that same storage
    (request_recovery.py)."""
    claim = resolve_vault_claim(environ=os.environ)
    if claim is None:
        return
    began = _now()
    is_waiting = False
    while True:
        found, error = _try_to_read_claim_file(vault_folder)
        if found is not None:
            break
        assert isinstance(error, OSError), "a read gives what the file held or the storage's error"
        if not is_waiting:
            is_waiting = True
            safe_log.log_event("WARNING", "vault.claim_unreadable", error_type=type(error).__name__)
        if _now() - began >= CLAIM_WAIT_LIMIT_SECONDS:
            safe_log.log_event("ERROR", "vault.claim_not_read", seconds=_now() - began)
            _leave(EXIT_CLAIM_NOT_READ)
        _pause(_SECONDS_BETWEEN_READS)
    if is_waiting:
        safe_log.log_event("INFO", "vault.claim_read_again", seconds=_now() - began)
    _leave_unless_named(claim, found)


def _leave_unless_named(claim: VaultClaim, found: _ClaimFileRead) -> None:
    if found.state == CLAIM_FILE_NAMES_ANOTHER and found.generation == claim.generation:
        return
    safe_log.log_event(
        "ERROR", "vault.claim_lost", generation=claim.generation, found=found.generation, file=found.state,
    )
    _leave(EXIT_CLAIM_LOST)


class ClaimWatch:
    """Reads the claim file now and then while a vault is served, on a thread of its own that holds
    nothing: a read that never returns holds up no save, no snapshot and no stop."""

    def __init__(self, *, vault_folder: Path, claim: VaultClaim) -> None:
        self._vault_folder = vault_folder
        self._claim = claim
        self._stopping = threading.Event()
        self._thread = threading.Thread(target=self._run, name="metalist-claim-watch", daemon=True)

    @classmethod
    def of_vault(cls, vault_folder: Path) -> ClaimWatch | None:
        """None off the hosted service, where no vault has a claim."""
        claim = resolve_vault_claim(environ=os.environ)
        if claim is None:
            return None
        return cls(vault_folder=vault_folder, claim=claim)

    def look(self) -> None:
        """Ends the process when another holds the claim. An error, no file or no number says
        nothing for sure, and nothing is being committed: the next look asks again."""
        found, _error = _try_to_read_claim_file(self._vault_folder)
        if found is not None and found.state == CLAIM_FILE_NAMES_ANOTHER:
            _leave_unless_named(self._claim, found)

    def _run(self) -> None:
        while not self._stopping.wait(CLAIM_WATCH_INTERVAL_SECONDS):
            self.look()

    def start(self) -> None:
        self._thread.start()

    def stop(self) -> None:
        """No more looks. Not waited for: one may be stuck in a storage that does not answer."""
        self._stopping.set()
