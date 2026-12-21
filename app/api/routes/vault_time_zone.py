"""The vault's own time zone (app/services/vault_time_zone.py): the zone its tag rules and its
searches count days in. The first browser to open the vault gives it its zone; Time Zone… changes it."""

from __future__ import annotations

from http import HTTPStatus

from fastapi import APIRouter, HTTPException

from app.api.transactions import one_step_read_route, transactional_route
from app.services.note_store import store as note_store
from app.services.ontology_rules_store import get_ontology
from app.services.vault_time_zone import NO_VAULT_ZONE, vault_time_zone_store
from app.services.viewer_time import viewer_zone_name

router = APIRouter(prefix="/vault-time-zone", tags=["vault-time-zone"])

# What `zone` holds for a vault no browser has opened yet (`is_set` is then false).
_NO_ZONE_NAME = ""
_ZONE_FIELD = "zone"


def _zone_payload() -> dict[str, object]:
    name = vault_time_zone_store.zone_name()
    if name is NO_VAULT_ZONE:
        return {"is_set": False, _ZONE_FIELD: _NO_ZONE_NAME}
    return {"is_set": True, _ZONE_FIELD: name}


@router.get("")
@one_step_read_route
def read_vault_time_zone() -> dict[str, object]:
    return _zone_payload()


@router.post("/first-browser")
@transactional_route
def take_first_browsers_zone() -> dict[str, object]:
    """The page says it has opened the vault: a vault with no zone yet takes this browser's
    (the X-Metalist-Time-Zone every request names). A vault that has one keeps it."""
    if vault_time_zone_store.set_if_unset(name=viewer_zone_name()):
        _decide_date_rule_tags_again()
    return _zone_payload()


@router.put("")
@transactional_route
def set_vault_time_zone(payload: dict[str, object]) -> dict[str, object]:
    if not isinstance(payload, dict) or set(payload) != {_ZONE_FIELD}:
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="Request body must be an object with a zone")
    name = payload[_ZONE_FIELD]
    if not isinstance(name, str):
        raise HTTPException(status_code=HTTPStatus.BAD_REQUEST, detail="zone must be a string")
    if vault_time_zone_store.set_zone(name=name):
        _decide_date_rule_tags_again()
    return _zone_payload()


def _decide_date_rule_tags_again() -> None:
    """The vault's days start elsewhere now: the tags of the rules reading @created or
    @updated are decided again, for every note, as when such a rule is saved."""
    if get_ontology().value_rules_read_dates:
        note_store.rebuild_search_index_tag_terms()
