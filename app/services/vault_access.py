"""Whether a hosted vault takes changes (docs/future-plans/hosted-account-states.md §3; the
maintainer, 2026-12-03).

MetaList knows two conditions only: everything, or read-only. The hosted service decides which
from the account's state (a lapsed account's vault is read-only) and says so in the container's
environment; it restarts the container when that changes, as for the plan's limits. MetaList
never decides it, and a hosted start that is not told stops.

In a read-only vault the owner reads, searches, exports, downloads their own copy, locks and
unlocks, and changes the password. Nothing that changes the notes, their files, the tag rules or
the reminders is taken: no edits, uploads, imports or restores. The refusal is the server's
(app/api/transactions.py), not the page's.

The service also gives the address of its account pages, which the read-only card's Subscribe
button opens.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
import os
from urllib.parse import urlsplit

from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT, resolve_deployment_profile
from app.services.input_errors import InputRejected

ACCESS_VARIABLE_NAME = "METALIST_VAULT_ACCESS"
FULL_ACCESS = "full"
READ_ONLY_ACCESS = "read-only"
VAULT_ACCESSES = (FULL_ACCESS, READ_ONLY_ACCESS)
ACCOUNT_ADDRESS_VARIABLE_NAME = "METALIST_ACCOUNT_URL"
_ACCOUNT_ADDRESS_SCHEMES = ("https", "http")
# Off the hosted service: a vault there is its owner's own, with no account behind it.
NO_ACCOUNT_ADDRESS = ""


READ_ONLY_REFUSAL = "This vault is read-only. Subscribe to make changes."


class VaultReadOnly(InputRejected):
    """A change asked of a read-only vault: refused before anything happens, in words."""

    def __init__(self) -> None:
        super().__init__(READ_ONLY_REFUSAL)


@dataclass(frozen=True, slots=True)
class VaultAccess:
    # One of VAULT_ACCESSES; the page is told it in the same word.
    access: str
    # Where the account pages are; NO_ACCOUNT_ADDRESS off the hosted service.
    account_address: str

    @property
    def is_read_only(self) -> bool:
        return self.access == READ_ONLY_ACCESS


def _access_written(environ: Mapping[str, str]) -> str:
    if ACCESS_VARIABLE_NAME not in environ:
        raise RuntimeError(
            f"{DEPLOYMENT_VARIABLE_NAME}=hosted needs {ACCESS_VARIABLE_NAME} ({' or '.join(VAULT_ACCESSES)}): "
            "a hosted vault never runs without knowing whether it takes changes"
        )
    written = environ[ACCESS_VARIABLE_NAME]
    if written not in VAULT_ACCESSES:
        raise RuntimeError(f"{ACCESS_VARIABLE_NAME} must be one of: {', '.join(VAULT_ACCESSES)}; got {written!r}")
    return written


def _account_address_written(environ: Mapping[str, str]) -> str:
    if ACCOUNT_ADDRESS_VARIABLE_NAME not in environ:
        raise RuntimeError(
            f"{DEPLOYMENT_VARIABLE_NAME}=hosted needs {ACCOUNT_ADDRESS_VARIABLE_NAME}: "
            "the address of the account pages, where a vault's owner subscribes"
        )
    written = environ[ACCOUNT_ADDRESS_VARIABLE_NAME]
    parts = urlsplit(written)
    if parts.scheme not in _ACCOUNT_ADDRESS_SCHEMES or parts.hostname is None or written != written.strip():
        raise RuntimeError(
            f"{ACCOUNT_ADDRESS_VARIABLE_NAME} must be a web address (https://…), got: {written!r}"
        )
    return written


def resolve_vault_access(*, environ: Mapping[str, str]) -> VaultAccess:
    """What the environment says. Off the hosted service a vault takes every change, whatever
    the two variables say, as for the plan's limits (storage_limits.py)."""
    if resolve_deployment_profile(environ=environ) != HOSTED_DEPLOYMENT:
        return VaultAccess(access=FULL_ACCESS, account_address=NO_ACCOUNT_ADDRESS)
    return VaultAccess(access=_access_written(environ), account_address=_account_address_written(environ))


def vault_access() -> VaultAccess:
    return resolve_vault_access(environ=os.environ)


def is_vault_read_only() -> bool:
    return vault_access().is_read_only


def refuse_change_when_read_only() -> None:
    """Called before anything that changes the notes, their files, the tag rules or the
    reminders: by every route that changes the vault (app/api/transactions.py) and by the work
    that changes it outside a route's own transaction (an AI tagging run)."""
    if is_vault_read_only():
        raise VaultReadOnly()
