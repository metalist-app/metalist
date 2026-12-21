"""Date terms (app/services/note_date_terms.py): @datetime, @created and @updated compared
with a date, in a search and on the left of a tag rule. The maintainer, 2026-12-13: the rule
`apartment @datetime<2026-12-13 @datetime>2016 => Ghallager` was refused, and nothing could
read when a note was typed or last saved."""

from __future__ import annotations

from datetime import datetime, timezone
from zoneinfo import ZoneInfo

import pytest

import app.api.routes.ontology as ontology_route
import app.api.routes.vault_time_zone as vault_time_zone_route
import app.services.note_store as note_store_module
from app.services import viewer_time
from app.services.input_errors import InputRejected
from app.services.note_date_terms import (
    NO_NOTE_DATES, NoteDates, is_note_date_term, note_date_meets, note_dates, parse_note_date_term,
)
from app.services.note_datetime import note_date_of_tags
from app.services.note_store import NoteStore
from app.services.search_index import SearchIndex, tag_bar_values
from app.services.search_query import parse_search_query
from app.services.tag_ontology import OntologyParseError, TagOntology, compile_rules, parse_rules_text
from app.services.tag_properties import VALUE_TEMPORAL, VALUE_TEXT, parse_property_value
from app.services.vault_time_zone import vault_time_zone_store

BOILER = "11111111-1111-4111-8111-111111111111"
BOILER_CHILD = "22222222-2222-4222-8222-222222222222"
NEW_PLACE = "33333333-3333-4333-8333-333333333333"
OLD_FLAT = "44444444-4444-4444-8444-444444444444"
DENTIST = "55555555-5555-4555-8555-555555555555"


def _utc(text: str) -> datetime:
    return datetime.fromisoformat(text).replace(tzinfo=timezone.utc)


# (parent, text, tags, created, updated)
NOTES = {
    BOILER: (None, "Boiler broke again", "apartment", _utc("2019-03-04T12:00"), _utc("2019-03-05T12:00")),
    BOILER_CHILD: (BOILER, "Plumber's number", "", _utc("2026-12-20T12:00"), _utc("2026-12-20T12:00")),
    NEW_PLACE: (None, "New place, first night", "apartment", _utc("2026-12-20T12:00"), _utc("2026-12-21T12:00")),
    OLD_FLAT: (None, "Student flat", "apartment", _utc("2015-06-01T12:00"), _utc("2015-06-01T12:00")),
    DENTIST: (None, "Dentist", "health @datetime=2030-01-03T16:30", _utc("2026-12-01T12:00"), _utc("2026-12-01T12:00")),
}
RULES = """apartment @created<2026-12-13 @created>2016 => Ghallager
@datetime>=2030 => far-off
@updated>=2026-12-21 => fresh
"""


def _ontology(rules: str) -> TagOntology:
    return compile_rules(rules=parse_rules_text(text=rules, filename="test"), filename="test")


_STORE: dict[str, NoteStore] = {}


def _load(monkeypatch: pytest.MonkeyPatch, *, rules: str, vault_zone: str) -> SearchIndex:
    """The notes above in a store of their own, with these rules, the vault's clock in
    vault_zone."""
    ontology = _ontology(rules)
    rows = [
        dict(id=note_id, parent_id=parent, is_collapsed=False, created_at=created, updated_at=updated,
             prev_id=None, next_id=None)
        for note_id, (parent, _text, _tags, created, updated) in NOTES.items()
    ]
    roots = [row for row in rows if row["parent_id"] is None]
    for before, after in zip(roots, roots[1:]):
        before["next_id"] = after["id"]
        after["prev_id"] = before["id"]
    index = SearchIndex()
    monkeypatch.setattr(note_store_module, "search_index", index)
    monkeypatch.setattr(note_store_module, "get_ontology", lambda: _ONTOLOGY["now"])
    monkeypatch.setattr(note_store_module, "get_ontology_if_ready", lambda: _ONTOLOGY["now"])
    monkeypatch.setattr(vault_time_zone_store, "_zone_name", vault_zone)
    monkeypatch.setattr(note_store_module, "get_cached_content", lambda note_id: NOTES[note_id][1])
    monkeypatch.setattr(note_store_module, "get_cached_text", lambda note_id: NOTES[note_id][1])
    monkeypatch.setattr(note_store_module, "get_cached_tags", lambda note_id: NOTES[note_id][2])
    monkeypatch.setattr(note_store_module, "get_cached_proposed_tags", lambda note_id: "")
    _ONTOLOGY["now"] = ontology
    store = NoteStore()
    store._timing_enabled = False
    store.load_from_db(None, prefetched_rows=rows)
    _STORE["store"] = store
    return index


_ONTOLOGY: dict[str, TagOntology] = {}


@pytest.fixture()
def viewer_in_utc():
    token = viewer_time.enter_request(ZoneInfo("UTC"))
    yield
    viewer_time.leave_request(token)


# --- The term ---------------------------------------------------------------------------


@pytest.mark.parametrize("token", [
    "@created>=2016", "@created<2026-12-13", "@updated<=2026-01", "@updated>2026-12-13T10:30",
    "@datetime<2026-12-13", "@datetime>2016", "@Created>=2016", "@created=2026-12-13",
    # Tried, and refused with how to write it.
    "@created", "@updated", "@created:on>2016", "@created?",
])
def test_a_date_term_is_recognised(token: str) -> None:
    assert is_note_date_term(token)


@pytest.mark.parametrize("token", [
    # The tag, as it has always been.
    "@datetime", "@datetime=2026-10-24", "@datetime=2026-10-24T08:30",
    "@created-by", "@updatedx>3", "@sum:calories>2000", "created>=2016", "date>=2024-01", "@todo",
])
def test_other_terms_are_not_date_terms(token: str) -> None:
    assert not is_note_date_term(token)


def test_a_date_term_parses_to_its_date_operator_and_value() -> None:
    condition = parse_note_date_term("@Created>=2016-01")
    assert (condition.tag, condition.operator, condition.value_text) == ("@created", ">=", "2016-01")
    assert condition.is_note_date
    # A note's dates are its own: nothing is read from the notes above it.
    assert not condition.reads_values
    assert not condition.is_stats
    assert condition.format() == "@created>=2016-01"
    assert parse_note_date_term("@updated=2026-12-13").format() == "@updated=2026-12-13"


@pytest.mark.parametrize(("token", "message"), [
    ("@created", "Compare @created with a date (for example @created>=2026-01)"),
    ("@updated>", "Compare @updated with a date (for example @updated>=2026-01)"),
    ("@created>soon", "Compare @created with a date"),
    ("@created>10:30", "Compare @created with a date"),
    ("@created>2026-13", "Compare @created with a date"),
    ("@created>0000", "Compare @created with a date"),
    ("@created:on>2016", "Compare @created with a date"),
    ("@datetime<3", "Compare @datetime with a date (for example @datetime>=2026-01)"),
    ("@created=2026-12", "After =, write one whole day (for example @created=2026-12-13)"),
    ("@updated=2026", "After =, write one whole day"),
    ("@updated=2026-12-13T10:30", "After =, write one whole day"),
])
def test_a_malformed_date_term_says_how_to_write_it(token: str, message: str) -> None:
    with pytest.raises(InputRejected) as rejected:
        parse_note_date_term(token)
    assert message in str(rejected.value)


_TYPED = NoteDates(written=None, created=datetime(2026, 12, 13, 15, 0), updated=datetime(2026, 12, 14, 9, 30))


@pytest.mark.parametrize(("term", "holds"), [
    # Against a date with no time, the note counts by its day: typed on the 13th at 15:00.
    ("@created<2026-12-13", False),
    ("@created<=2026-12-13", True),
    ("@created=2026-12-13", True),
    ("@created>=2026-12-13", True),
    ("@created>2026-12-13", False),
    ("@created=2026-12-14", False),
    # A month or a year alone is its first day.
    ("@created>2016", True),
    ("@created>=2026-12", True),
    ("@created<2026-12", False),
    ("@created<=2027", True),
    ("@created>2027", False),
    # Against a time, the moment itself.
    ("@created>2026-12-13T14:59", True),
    ("@created<2026-12-13T15:00", False),
    ("@created<=2026-12-13T15:00", True),
    ("@updated>2026-12-14T09:00", True),
    ("@updated<2026-12-14", False),
    # No @datetime on the note: no @datetime term holds, either way.
    ("@datetime<2030", False),
    ("@datetime>=2000", False),
])
def test_a_notes_date_meets_a_term(term: str, holds: bool) -> None:
    assert note_date_meets(parse_note_date_term(term), _TYPED) is holds


def test_a_written_date_alone_is_the_start_of_its_day_and_a_written_time_is_kept() -> None:
    whole_day = note_dates(tags="trip @datetime=2026-10-24", created_at=None, updated_at=None, on_clock=viewer_time.in_viewer_zone)
    assert whole_day == NoteDates(written=datetime(2026, 10, 24), created=None, updated=None)
    assert note_date_meets(parse_note_date_term("@datetime<=2026-10-24"), whole_day)
    assert not note_date_meets(parse_note_date_term("@datetime>2026-10-24"), whole_day)
    timed = note_dates(tags="@datetime=2026-10-24T08:30", created_at=None, updated_at=None, on_clock=viewer_time.in_viewer_zone)
    assert note_date_meets(parse_note_date_term("@datetime>2026-10-24T08:00"), timed)
    assert not note_date_meets(parse_note_date_term("@datetime>2026-10-24T09:00"), timed)
    assert not note_date_meets(parse_note_date_term("@created>2000"), NO_NOTE_DATES)


def test_a_stored_time_is_read_on_the_clock_given() -> None:
    # 23:30 on 12 December in Los Angeles is 07:30 on the 13th in UTC.
    typed = _utc("2026-12-13T07:30")
    in_los_angeles = note_dates(
        tags="", created_at=typed, updated_at=typed, on_clock=lambda moment: moment.astimezone(ZoneInfo("America/Los_Angeles")),
    )
    in_utc = note_dates(tags="", created_at=typed, updated_at=typed, on_clock=lambda moment: moment.astimezone(timezone.utc))
    before_the_13th = parse_note_date_term("@created<2026-12-13")
    assert note_date_meets(before_the_13th, in_los_angeles)
    assert not note_date_meets(before_the_13th, in_utc)


# --- In a search --------------------------------------------------------------------------


def test_a_search_reads_a_date_term_as_a_condition() -> None:
    clause = parse_search_query("apartment @created>=2016 -@updated<2020").first_clause
    assert clause.required_tags == frozenset({"apartment"})
    assert [condition.format() for condition in clause.required_properties] == ["@created>=2016"]
    assert [condition.format() for condition in clause.forbidden_properties] == ["@updated<2020"]
    assert clause.has_date_terms
    assert not clause.without_date_terms().has_property_terms
    # The tag stays a tag.
    assert parse_search_query("@datetime").first_clause.required_tags == frozenset({"@datetime"})
    with pytest.raises(InputRejected, match="Compare @created with a date"):
        parse_search_query("apartment @created")


def test_a_search_finds_notes_by_when_they_were_typed_and_saved(monkeypatch, viewer_in_utc) -> None:
    index = _load(monkeypatch, rules="", vault_zone="UTC")
    assert index.query_note_ids("@created<2016") == {OLD_FLAT}
    assert index.query_note_ids("@created>=2026-12-20") == {BOILER_CHILD, NEW_PLACE}
    assert index.query_note_ids("@created=2026-12-20") == {BOILER_CHILD, NEW_PLACE}
    assert index.query_note_ids("apartment @created>2016 @created<2026-12-13") == {BOILER}
    assert index.query_note_ids("@updated>=2026-12-21") == {NEW_PLACE}
    assert index.query_note_ids("apartment -@created>=2016") == {OLD_FLAT}
    assert index.query_note_ids("@created<2016 OR @updated>=2026-12-21") == {OLD_FLAT, NEW_PLACE}
    # A note's dates are its own: the child typed in 2026 is not found through its 2019 parent.
    assert index.query_note_ids("@created<2020") == {BOILER, OLD_FLAT}


def test_a_search_compares_the_date_written_on_a_note(monkeypatch, viewer_in_utc) -> None:
    index = _load(monkeypatch, rules="", vault_zone="UTC")
    assert index.query_note_ids("@datetime>=2030") == {DENTIST}
    assert index.query_note_ids("@datetime<2031 @datetime>2030-01-03T16:00") == {DENTIST}
    assert index.query_note_ids("@datetime<2030") == set()
    # Only notes with a written date can be left out by one.
    assert index.query_note_ids("health -@datetime<2030") == {DENTIST}
    assert index.query_note_ids("apartment -@datetime>=2030") == {BOILER, BOILER_CHILD, NEW_PLACE, OLD_FLAT}


def test_a_search_counts_days_on_the_vaults_clock_whoever_looks(monkeypatch) -> None:
    index = _load(monkeypatch, rules="", vault_zone="UTC")
    # Noon UTC on 20 December is already the 21st in Kiritimati (UTC+14).
    token = viewer_time.enter_request(ZoneInfo("Pacific/Kiritimati"))
    try:
        # The viewer's 21st is still the vault's 20th: the same words find the same notes.
        assert index.query_note_ids("@created=2026-12-20") == {BOILER_CHILD, NEW_PLACE}
        assert index.query_note_ids("@created=2026-12-21") == set()
    finally:
        viewer_time.leave_request(token)


def test_a_searchs_day_starts_at_the_vaults_midnight_not_at_midnight_utc(monkeypatch, viewer_in_utc) -> None:
    index = _load(monkeypatch, rules="", vault_zone="Pacific/Kiritimati")
    assert index.query_note_ids("@created=2026-12-21") == {BOILER_CHILD, NEW_PLACE}
    assert index.query_note_ids("@created=2026-12-20") == set()


def test_a_search_and_a_rule_agree_about_a_notes_day_whoever_looks(monkeypatch) -> None:
    index = _load(monkeypatch, rules="@created=2026-12-21 => that-day\n", vault_zone="Pacific/Kiritimati")
    token = viewer_time.enter_request(ZoneInfo("America/Los_Angeles"))
    try:
        assert index.query_note_ids("@created=2026-12-21") == index.query_note_ids("that-day") == {BOILER_CHILD, NEW_PLACE}
    finally:
        viewer_time.leave_request(token)


# --- In a rule ----------------------------------------------------------------------------


def test_a_rule_takes_date_terms_on_its_left() -> None:
    ontology = _ontology(RULES)
    assert [rule.rhs for rule in ontology.value_rules] == ["Ghallager", "far-off", "fresh"]
    assert ontology.value_rules_read_dates
    assert ontology.value_rules_read_updated
    assert not _ontology("jogging:miles>10 => long-run\n").value_rules_read_dates
    assert not _ontology("@created>2016 => old\n").value_rules_read_updated
    # The maintainer's rule, as typed.
    [rule] = parse_rules_text(text="apartment @datetime<2026-12-13 @datetime>2016 => Ghallager\n", filename="test")
    assert [atom.condition.format() for atom in rule.lhs[1:]] == ["@datetime<2026-12-13", "@datetime>2016"]


@pytest.mark.parametrize(("line", "message"), [
    ("@created => old", "Compare @created with a date"),
    ("apartment @datetime<soon => Ghallager", "Compare @datetime with a date"),
    ("@updated=2026 => this-year", "After =, write one whole day"),
])
def test_a_malformed_date_term_in_a_rule_says_how_to_write_it(line: str, message: str) -> None:
    with pytest.raises(OntologyParseError, match=message):
        parse_rules_text(text=f"{line}\n", filename="test")


def test_a_rule_gives_its_tag_by_when_a_note_was_typed(monkeypatch, viewer_in_utc) -> None:
    index = _load(monkeypatch, rules=RULES, vault_zone="UTC")
    # The 2019 apartment note, and its child, which inherits the tag as any tag a rule gives.
    assert index.query_note_ids("Ghallager") == {BOILER, BOILER_CHILD}
    assert index.query_note_ids("far-off") == {DENTIST}
    assert index.query_note_ids("fresh") == {NEW_PLACE}


def test_saving_a_notes_text_gives_it_the_tag_of_a_rule_on_its_updated_date(monkeypatch, viewer_in_utc) -> None:
    index = _load(monkeypatch, rules=RULES, vault_zone="UTC")
    store = _STORE["store"]
    assert BOILER not in index.query_note_ids("fresh")
    store.update_note_content(
        note_id=BOILER, plaintext="Boiler broke again, twice", tags="apartment", proposed_tags="",
        updated_at=_utc("2026-12-22T08:00"),
    )
    assert index.query_note_ids("fresh") == {BOILER, BOILER_CHILD, NEW_PLACE}


def test_resetting_updated_dates_takes_the_tag_away_again(monkeypatch, viewer_in_utc) -> None:
    index = _load(monkeypatch, rules=RULES, vault_zone="UTC")
    store = _STORE["store"]
    store.set_updated_ats({NEW_PLACE: _utc("2026-12-20T12:00")})
    assert index.query_note_ids("fresh") == set()


def test_saving_a_rule_with_a_date_term_retags_the_notes_it_concerns(monkeypatch, viewer_in_utc) -> None:
    index = _load(monkeypatch, rules="", vault_zone="UTC")
    store = _STORE["store"]
    assert index.query_note_ids("Ghallager") == set()
    _ONTOLOGY["now"] = _ontology(RULES)
    store.refresh_tags_for_value_rules(rule_texts=["apartment @created<2026-12-13 @created>2016 => Ghallager"])
    assert index.query_note_ids("Ghallager") == {BOILER, BOILER_CHILD}
    store.refresh_tags_for_value_rules(rule_texts=["@datetime>=2030 => far-off"])
    assert index.query_note_ids("far-off") == {DENTIST}


def test_a_rule_counts_days_on_the_vaults_clock_whoever_looks(monkeypatch) -> None:
    index = _load(monkeypatch, rules="@created=2026-12-20 => that-day\n", vault_zone="UTC")
    token = viewer_time.enter_request(ZoneInfo("Pacific/Kiritimati"))
    try:
        store = _STORE["store"]
        store.refresh_tags_for_value_rules(rule_texts=["@created=2026-12-20 => that-day"])
        # The viewer's 21st is still the vault's 20th: the tag does not follow the viewer.
        assert index.query_note_ids("that-day") == {BOILER_CHILD, NEW_PLACE}
    finally:
        viewer_time.leave_request(token)


def test_a_rules_day_starts_at_the_vaults_midnight_not_at_midnight_utc(monkeypatch, viewer_in_utc) -> None:
    # Noon UTC on 20 December is already the 21st in Kiritimati (UTC+14).
    index = _load(monkeypatch, rules="@created=2026-12-21 => that-day\n", vault_zone="Pacific/Kiritimati")
    assert index.query_note_ids("that-day") == {BOILER_CHILD, NEW_PLACE}


def test_changing_the_vaults_zone_decides_the_date_rules_tags_again(monkeypatch, viewer_in_utc) -> None:
    index = _load(monkeypatch, rules="@created=2026-12-21 => that-day\n", vault_zone="UTC")
    assert index.query_note_ids("that-day") == set()
    monkeypatch.setattr(vault_time_zone_route, "note_store", _STORE["store"])
    monkeypatch.setattr(vault_time_zone_route, "get_ontology", lambda: _ONTOLOGY["now"])
    monkeypatch.setattr(vault_time_zone_store, "_zone_name", "Pacific/Kiritimati")
    vault_time_zone_route._decide_date_rule_tags_again()
    assert index.query_note_ids("that-day") == {BOILER_CHILD, NEW_PLACE}
    # Back again: the same tags as before, nothing kept from the other zone.
    monkeypatch.setattr(vault_time_zone_store, "_zone_name", "UTC")
    vault_time_zone_route._decide_date_rule_tags_again()
    assert index.query_note_ids("that-day") == set()


def test_saving_a_rule_with_a_date_term_warns_of_no_missing_property() -> None:
    assert ontology_route._rule_warnings("apartment @created>2016 => Ghallager") == []


# --- A year no calendar has ------------------------------------------------------------------


def test_a_date_in_the_year_zero_is_text_not_a_crash() -> None:
    """Found 2026-12-13: `visit=0000-01-01` in a tag bar raised ValueError (year 0 is out of
    range) where the note's values are read, and so did the search `date>0000-01`."""
    from_tag_bar = tag_bar_values("visit=0000-01-01 trip:on=0000-05")[1]
    assert from_tag_bar[("visit", "value")].kind == VALUE_TEXT
    assert from_tag_bar[("trip", "on")].kind == VALUE_TEXT
    assert parse_search_query("date>0000-01").first_clause.required_properties[0].format() == "date>0000-01"
    assert parse_property_value("0001-01-01").kind == VALUE_TEMPORAL
    # Nor does it date a note.
    assert note_date_of_tags("@datetime=0000-01-01") is None
