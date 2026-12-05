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
- before every commit that writes the notes database or the files catalog;
- before a recoverable change copies the vault for its journal (live_recovery.py), and before a
  snapshot is taken or published (hosted_snapshot.py).

Each read is under the one writer. When the file names another number, or none, the process
commits nothing more: it logs `vault.claim_lost` and exits at once with EXIT_CLAIM_LOST, which
the control plane never restarts. What it had not committed is lost with it, as at a SIGKILL;
the page keeps the person's change and sends it again to the new process.

What this can't do: a process paused between its read and its commit still commits once it
resumes. That window is closed by the control plane, which starts the new process only after
the old one is stopped or its host confirmed gone.

Off the hosted service a vault's process is its owner's own: the variable is refused there, and
nothing is read.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import os
from pathlib import Path
from typing import NoReturn

from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT, resolve_deployment_profile
from app.services import safe_log

CLAIM_GENERATION_VARIABLE_NAME = "METALIST_CLAIM_GENERATION"
CLAIM_FILE_NAME = ".claim-generation"
# This process lost its vault's claim: never restart it (agreed with the hosted service 2026-12-03).
EXIT_CLAIM_LOST = 5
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
    path = vault_folder / CLAIM_FILE_NAME
    if not path.exists():
        return _ClaimFileRead(state=CLAIM_FILE_MISSING, generation=_NO_NUMBER_FOUND)
    written = path.read_text(encoding="ascii", errors="replace").strip()
    if not written.isascii() or not written.isdigit():
        return _ClaimFileRead(state=CLAIM_FILE_UNREADABLE, generation=_NO_NUMBER_FOUND)
    return _ClaimFileRead(state=CLAIM_FILE_NAMES_ANOTHER, generation=int(written))


def _leave(status: int) -> NoReturn:
    """Ends the process at once: nothing more is committed, no cleanup runs, no page hears more."""
    os._exit(status)


def require_claim_held(vault_folder: Path) -> None:
    """Returns only while this process still holds the vault's claim (always, off the hosted
    service). Otherwise it logs and exits with EXIT_CLAIM_LOST, committing nothing."""
    claim = resolve_vault_claim(environ=os.environ)
    if claim is None:
        return
    found = _read_claim_file(vault_folder)
    if found.state == CLAIM_FILE_NAMES_ANOTHER and found.generation == claim.generation:
        return
    safe_log.log_event(
        "ERROR", "vault.claim_lost", generation=claim.generation, found=found.generation, file=found.state,
    )
    _leave(EXIT_CLAIM_LOST)
