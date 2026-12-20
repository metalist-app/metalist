"""The requests about a vault's own time zone (app/api/routes/vault_time_zone.py): the page
reads it, says it has opened the vault (the first browser gives the zone), and Time Zone…
sets it. A change decides the tags of the date rules again, and only then."""
from __future__ import annotations

from http import HTTPStatus
from pathlib import Path
from types import SimpleNamespace
from zoneinfo import ZoneInfo

from fastapi import HTTPException
import pytest

from app.api.routes import vault_time_zone as routes
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required
from app.services import viewer_time
from app.services.client_state_service import ClientStateValidationError, _validate_client_preferences
from app.services.input_errors import InputRejected
from app.services.vault_time_zone import VaultTimeZoneStore

LOS_ANGELES = "America/Los_Angeles"
PARIS = "Europe/Paris"
KEPT_AGAINST = "pref.vault_time_zone_kept_against"
NO_ZONE = {"is_set": False, "zone": ""}


@pytest.fixture
def vault(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """A vault with no zone yet, and a count of how often the rules' tags were decided again."""
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    SafeSession.use_memory_db()
    set_encryption_required(False)
    store = VaultTimeZoneStore()
    session = SafeSession()
    try:
        with SafeSession.allow_reads("tests:vault_time_zone_routes"):
            store.bootstrap(connection=session.connection())
    finally:
        session.close()
    recomputes: list[str] = []
    rules = SimpleNamespace(value_rules_read_dates=True)
    monkeypatch.setattr(routes, "vault_time_zone_store", store)
    monkeypatch.setattr(routes, "get_ontology", lambda: rules)
    monkeypatch.setattr(routes, "note_store", SimpleNamespace(rebuild_search_index_tag_terms=lambda: recomputes.append("again")))
    try:
        yield SimpleNamespace(recomputes=recomputes, rules=rules)
    finally:
        clear_encryption_key()
        set_encryption_required(False)
        SafeSession.use_file_db()


@pytest.fixture
def browser_in_paris():
    token = viewer_time.enter_request(ZoneInfo(PARIS))
    yield
    viewer_time.leave_request(token)


def _read() -> dict[str, object]:
    return routes.read_vault_time_zone()


def _first_browser() -> dict[str, object]:
    return routes.take_first_browsers_zone.__wrapped__()


def _set(payload: object) -> dict[str, object]:
    return routes.set_vault_time_zone.__wrapped__(payload=payload)


def test_a_vault_no_browser_has_opened_says_it_has_no_zone(vault) -> None:
    assert _read() == NO_ZONE


def test_the_first_browser_gives_its_zone_and_the_rules_tags_are_decided_again(vault, browser_in_paris) -> None:
    assert _first_browser() == {"is_set": True, "zone": PARIS}
    assert _read() == {"is_set": True, "zone": PARIS}
    assert vault.recomputes == ["again"]


def test_a_later_browser_changes_nothing(vault, browser_in_paris) -> None:
    _set({"zone": LOS_ANGELES})
    vault.recomputes.clear()

    assert _first_browser() == {"is_set": True, "zone": LOS_ANGELES}
    assert vault.recomputes == []


def test_a_request_that_names_no_zone_gives_the_vault_none(vault) -> None:
    with pytest.raises(InputRejected, match="names no time zone"):
        _first_browser()
    assert _read() == NO_ZONE
    assert vault.recomputes == []


def test_the_setting_changes_the_zone_and_decides_the_rules_tags_again(vault) -> None:
    assert _set({"zone": LOS_ANGELES}) == {"is_set": True, "zone": LOS_ANGELES}
    assert _set({"zone": PARIS}) == {"is_set": True, "zone": PARIS}
    assert vault.recomputes == ["again", "again"]


def test_saving_the_zone_the_vault_has_decides_nothing_again(vault) -> None:
    _set({"zone": PARIS})
    vault.recomputes.clear()

    assert _set({"zone": PARIS}) == {"is_set": True, "zone": PARIS}
    assert vault.recomputes == []


def test_with_no_rule_reading_dates_no_tag_is_decided_again(vault) -> None:
    vault.rules.value_rules_read_dates = False

    assert _set({"zone": PARIS}) == {"is_set": True, "zone": PARIS}
    assert vault.recomputes == []


@pytest.mark.parametrize("payload", [{}, {"zone": PARIS, "other": 1}, {"name": PARIS}, {"zone": 7}, [PARIS]],
                         ids=["empty", "extra field", "wrong field", "not text", "not an object"])
def test_a_body_that_is_not_exactly_a_zone_is_refused(vault, payload: object) -> None:
    with pytest.raises(HTTPException) as refused:
        _set(payload)
    assert refused.value.status_code == HTTPStatus.BAD_REQUEST
    assert _read() == NO_ZONE
    assert vault.recomputes == []


def test_a_name_that_is_no_zone_is_refused_politely(vault) -> None:
    with pytest.raises(InputRejected, match="is not a time zone"):
        _set({"zone": "Mars/Olympus_Mons"})
    assert _read() == NO_ZONE
    assert vault.recomputes == []


# --- The browser zones the vault's zone was kept against -----------------------------------


@pytest.mark.parametrize("value", ["[]", f'["{PARIS}"]', f'["{PARIS}", "{LOS_ANGELES}", "UTC"]'])
def test_the_zones_kept_against_are_a_list_of_zone_names(value: str) -> None:
    assert _validate_client_preferences({KEPT_AGAINST: value}) == {KEPT_AGAINST: value}


@pytest.mark.parametrize("value", [
    "", PARIS, f'"{PARIS}"', '["Mars/Olympus_Mons"]', "[7]", f'[["{PARIS}"]]', f'{{"zone": "{PARIS}"}}',
    f'["{PARIS}", "{PARIS}"]',
], ids=["empty", "bare name", "one name", "no zone", "a number", "a nested list", "an object", "one zone twice"])
def test_anything_else_is_refused_as_the_zones_kept_against(value: str) -> None:
    with pytest.raises(ClientStateValidationError):
        _validate_client_preferences({KEPT_AGAINST: value})


def test_more_zones_than_the_page_keeps_are_refused() -> None:
    zones = sorted(viewer_time._zone_names())
    limit = 16  # vault-time-zone-service.js keeps this many, the oldest going first
    as_json = lambda names: "[" + ", ".join(f'"{name}"' for name in names) + "]"  # noqa: E731

    assert _validate_client_preferences({KEPT_AGAINST: as_json(zones[:limit])})
    with pytest.raises(ClientStateValidationError):
        _validate_client_preferences({KEPT_AGAINST: as_json(zones[:limit + 1])})
