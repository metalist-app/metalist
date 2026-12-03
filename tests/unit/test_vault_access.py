"""A hosted vault is told by its container's environment whether it takes changes
(docs/future-plans/hosted-account-states.md §3)."""

import pytest

from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME
from app.services.vault_access import (
    ACCESS_VARIABLE_NAME,
    ACCOUNT_ADDRESS_VARIABLE_NAME,
    NO_ACCOUNT_ADDRESS,
    VaultAccess,
    resolve_vault_access,
)

ACCOUNT_PAGES = "https://account.example/vault"
HOSTED = {DEPLOYMENT_VARIABLE_NAME: "hosted", ACCESS_VARIABLE_NAME: "full", ACCOUNT_ADDRESS_VARIABLE_NAME: ACCOUNT_PAGES}


@pytest.mark.parametrize("profile", [{}, {DEPLOYMENT_VARIABLE_NAME: "personal"}, {DEPLOYMENT_VARIABLE_NAME: "self-hosted"}])
def test_off_hosted_a_vault_takes_every_change_whatever_the_variables_say(profile: dict[str, str]) -> None:
    everything = VaultAccess(access="full", account_address=NO_ACCOUNT_ADDRESS)
    assert resolve_vault_access(environ=profile) == everything
    assert resolve_vault_access(environ={**profile, ACCESS_VARIABLE_NAME: "read-only", ACCOUNT_ADDRESS_VARIABLE_NAME: "x"}) == everything


def test_a_hosted_vault_reads_its_access_and_the_account_pages_address() -> None:
    assert resolve_vault_access(environ=HOSTED) == VaultAccess(access="full", account_address=ACCOUNT_PAGES)
    assert resolve_vault_access(environ={**HOSTED, ACCESS_VARIABLE_NAME: "read-only"}) == VaultAccess(
        access="read-only", account_address=ACCOUNT_PAGES,
    )


@pytest.mark.parametrize("missing", [ACCESS_VARIABLE_NAME, ACCOUNT_ADDRESS_VARIABLE_NAME])
def test_a_hosted_start_that_is_not_told_stops(missing: str) -> None:
    told = {name: value for name, value in HOSTED.items() if name != missing}
    with pytest.raises(RuntimeError, match=missing):
        resolve_vault_access(environ=told)


@pytest.mark.parametrize("written", ["", "readonly", "Read-Only", "true", " full"])
def test_an_access_that_is_neither_of_the_two_stops_the_start(written: str) -> None:
    with pytest.raises(RuntimeError, match="must be one of: full, read-only"):
        resolve_vault_access(environ={**HOSTED, ACCESS_VARIABLE_NAME: written})


@pytest.mark.parametrize("written", ["", "account.example", "javascript:alert(1)", "https://", " https://account.example"])
def test_an_account_address_that_is_no_web_address_stops_the_start(written: str) -> None:
    with pytest.raises(RuntimeError, match="must be a web address"):
        resolve_vault_access(environ={**HOSTED, ACCOUNT_ADDRESS_VARIABLE_NAME: written})
