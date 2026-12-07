"""MetaList's own data in an HTML export (docs/design/metalist-html-exchange.md §1;
app/services/exchange_export.py): each note as stored, once, after its parent; secrets the export
hides are hidden in the data too; the rules only when asked; nothing in it can close its block."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Optional

import pytest

import app.services.exchange_export as exchange
from app.services.content_formatting import CREDENTIAL_MASK

WRITTEN = datetime(2026, 11, 1, 9, 30, tzinfo=timezone.utc)
EDITED = datetime(2026, 12, 2, 18, 5, tzinfo=timezone.utc)
EXPORTED = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)


def _note(note_id: str, parent: Optional[str], content: str, tags: str, proposed: str) -> SimpleNamespace:
    return SimpleNamespace(id=note_id, parent_id=parent, is_collapsed=parent is None, content=content, tags=tags,
                           proposed_tags=proposed, created_at=WRITTEN, updated_at=EDITED)


class _Store:
    def __init__(self, notes: list[SimpleNamespace]) -> None:
        self._notes = {note.id: note for note in notes}

    def get_note(self, note_id: str) -> SimpleNamespace:
        return self._notes[note_id]

    def get_children(self, parent_id: Optional[str]) -> list[str]:
        return [note.id for note in self._notes.values() if note.parent_id == parent_id]


@pytest.fixture
def vault(monkeypatch: pytest.MonkeyPatch) -> None:
    # Kyoto trip (Day one under it), Hotel (a linked note), Wifi (a password), Map (embedded).
    monkeypatch.setattr(exchange, "note_store", _Store([
        _note("trip", None, "<div>Kyoto trip</div>", "travel kyoto @red", "temples"),
        _note("day", "trip", "<div>Day one</div>", "", ""),
        _note("hotel", None, "<div>Hotel</div>", "lodging", ""),
        _note("wifi", "trip", "<div>hunter2</div>", "@password", ""),
        _note("door", "trip", "<div>Door code ((1234)) at the back</div>", "((@password))", ""),
        _note("map", None, "<div>Map</div>", "", ""),
    ]))
    monkeypatch.setattr(exchange, "list_rule_lines", lambda: [
        (1, "kyoto => japan"), (2, "temples => buddhism"), (3, "recipes => food"),
    ])


def _data(*, shows_credentials: bool, include_rules: bool, note_ids: list[str]) -> dict:
    return exchange.build_exchange_data(
        title="Kyoto trip", exported_at=EXPORTED, note_ids=note_ids, files=[], include_rules=include_rules,
        shows_credentials=shows_credentials,
    )


def test_the_notes_go_once_each_after_their_parent(vault: None) -> None:
    order = exchange.exchange_note_ids(
        root_ids=["trip"], allowed_note_ids=None, linked_note_ids=["hotel"], drawn_whole=["trip", "map", "day"],
    )
    assert order == ["trip", "day", "wifi", "door", "hotel", "map"]


def test_each_note_goes_as_stored(vault: None) -> None:
    data = _data(shows_credentials=True, include_rules=False, note_ids=["trip", "day", "hotel"])
    trip, day, hotel = data["notes"]
    assert trip == {
        "id": "trip", "parent": None, "collapsed": True, "content": "<div>Kyoto trip</div>",
        "tags": "travel kyoto @red", "proposedTags": "temples",
        "createdAt": WRITTEN.isoformat(), "updatedAt": EDITED.isoformat(),
        "fingerprint": exchange.note_fingerprint(content="<div>Kyoto trip</div>", tags="travel kyoto @red", proposed_tags="temples"),
        "secretLeftOut": False,
    }
    # Its parent is in the data: it goes under it. Hotel's place is its own.
    assert day["parent"] == "trip" and hotel["parent"] is None
    assert data["format"] == exchange.EXCHANGE_FORMAT and data["exportedAt"] == EXPORTED.isoformat()


def test_a_note_whose_parent_stays_out_comes_in_at_the_top(vault: None) -> None:
    assert _data(shows_credentials=True, include_rules=False, note_ids=["day"])["notes"][0]["parent"] is None


def test_secrets_the_export_hides_are_hidden_in_the_data(vault: None) -> None:
    hidden = {note["id"]: note for note in _data(shows_credentials=False, include_rules=False, note_ids=["wifi", "door", "day"])["notes"]}
    assert hidden["wifi"]["content"] == f"<div>{CREDENTIAL_MASK}</div>" and hidden["wifi"]["secretLeftOut"] is True
    assert "1234" not in hidden["door"]["content"] and "Door code" in hidden["door"]["content"]
    assert hidden["door"]["secretLeftOut"] is True
    assert hidden["day"]["secretLeftOut"] is False
    shown = {note["id"]: note for note in _data(shows_credentials=True, include_rules=False, note_ids=["wifi", "door"])["notes"]}
    assert shown["wifi"]["content"] == "<div>hunter2</div>" and "1234" in shown["door"]["content"]


def test_the_rules_go_only_when_asked_and_only_those_about_the_notes(vault: None) -> None:
    assert _data(shows_credentials=True, include_rules=False, note_ids=["trip"])["rules"] == []
    # Kyoto is the trip's tag, temples its AI-proposed one; recipes is no tag of it.
    assert _data(shows_credentials=True, include_rules=True, note_ids=["trip"])["rules"] == [
        "kyoto => japan", "temples => buddhism",
    ]


def test_nothing_in_the_data_can_close_its_block() -> None:
    script = exchange.exchange_data_script({"notes": [{"content": "</script><script>alert(1)</script>"}]})
    assert script.count("</script>") == 1 and script.endswith("</script>")
    inner = script.split(">", 1)[1].rsplit("<", 1)[0]
    assert json.loads(inner)["notes"][0]["content"] == "</script><script>alert(1)</script>"


def test_a_file_in_the_page_has_a_checksum_and_one_left_out_has_none() -> None:
    exchange.ExchangeFile(file_id="f", name="a.pdf", mime_type="application/pdf", size_bytes=3, sha256="", place="")
    with pytest.raises(AssertionError):
        exchange.ExchangeFile(file_id="f", name="a.pdf", mime_type="application/pdf", size_bytes=3, sha256="", place="file-1")
