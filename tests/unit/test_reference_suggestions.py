"""Typing `[[` in a note suggests notes to reference (docs/ui/references.md, "Suggestions";
agreed 2026-10-26). Four tiers, strictly in order:
an exact match on the first line, a fuzzy one (a small typo or a partial word), an exact match
in the content, a fuzzy one; ties go to the most recently edited note. Any note can be suggested,
child notes too, but not the one being edited. An @password note is never found or shown by the
password it holds: it is suggested by its parent's first line, shown masked."""

from __future__ import annotations

import threading
import tracemalloc
from datetime import datetime, timedelta, timezone

import pytest

import app.usecases.create_note as create_note_module
import app.usecases.update_content as update_content_module
from app.security.sensitive_cache import disable_and_clear_sensitive_caches, enable_sensitive_caches
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required
from app.services import auth_service, content_cache
from app.services.auth_cache_state import mark_cache_ready, page_is_ready
from app.services.content_cache import clear_cache, get_cached_text, kept_copy_of_text
from app.services.content_formatting import CREDENTIAL_MASK
from app.services.file_registry import file_registry
from app.services.note_store import store
from app.services.ontology_rules_store import bootstrap_ontology_rules_store
from app.services.reference_suggestions import (
    REFERENCE_SUGGESTION_LIMIT,
    _catalog,
    build_catalog_in_background,
    suggest_references,
)
from app.services.search_index import search_index
from app.usecases.create_note import apply_insert_note

_START = datetime(2026, 10, 1, 8, 0, tzinfo=timezone.utc)
# Time enough for a deletion nothing holds back.
_LONGER_THAN_A_DELETION_SECONDS = 0.2
_WORDS_IN_A_PARAGRAPH = 380
_PARAGRAPH_NOTES = 200


class _Clock:
    """Each note is made (and so last edited) a day after the one before."""

    def __init__(self) -> None:
        self.made = 0

    def now(self, zone):  # noqa: ARG002 - the same signature as datetime.now
        self.made += 1
        return _START + timedelta(days=self.made)


@pytest.fixture
def notes(tmp_path, monkeypatch):
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "fixture.metalist.db")
    monkeypatch.setattr(SafeSession, "_use_memory", False)
    clock = _Clock()
    monkeypatch.setattr(create_note_module, "datetime", clock)
    monkeypatch.setattr(update_content_module, "datetime", clock)
    clear_encryption_key()
    set_encryption_required(False)
    enable_sensitive_caches()
    clear_cache()
    store.reset()
    file_registry.reset()
    session = SafeSession()
    auth_service.AuthService(session).initialize_settings()
    bootstrap_ontology_rules_store(connection=session.connection())
    store.load_from_db(None, prefetched_rows=[])
    yield session
    session.close()
    store.reset()
    clear_cache()
    file_registry.reset()
    clear_encryption_key()
    set_encryption_required(False)


def _note(note_id: str, lines: list[str]) -> None:
    _note_under(note_id, lines, tags="", parent_id=None)


def _note_under(note_id: str, lines: list[str], *, tags: str, parent_id: str | None) -> None:
    content = "".join(f"<div>{line}</div>" for line in lines)
    apply_insert_note(note_id, parent_id, None, None, "", content=content, tags=tags, proposed_tags="")


def _suggest_in(query: str, *, copied: frozenset[str], shown: frozenset[str]) -> list:
    return suggest_references(
        query=query, editing_note_id="editing", copied_note_ids=copied,
        view=("test view", shown), view_note_ids=lambda: shown,
    )


def _suggest(query: str) -> list:
    # Nothing copied, and a view showing every note: it ranks none above another.
    return _suggest_in(query, copied=frozenset(), shown=frozenset(store.snapshot()))


def _ids(query: str) -> list[str]:
    return [suggestion.note_id for suggestion in _suggest(query)]


def _ids_in(query: str, *, copied: frozenset[str], shown: frozenset[str]) -> list[str]:
    return [suggestion.note_id for suggestion in _suggest_in(query, copied=copied, shown=shown)]


def test_the_four_tiers_in_order(notes) -> None:
    # Made newest last, so recency alone would put them in the opposite order.
    _note("exact-first-line", ["Bayes factor", "a note"])
    _note("fuzzy-first-line", ["Bayse factors", "with a typo"])
    _note("exact-content", ["Statistics", "the bayes factor compares two models"])
    _note("fuzzy-content", ["Odds", "a baye factr, misspelt"])
    _note("editing", ["The note being edited"])

    assert _ids("bayes factor") == ["exact-first-line", "fuzzy-first-line", "exact-content", "fuzzy-content"]


def test_a_partial_word_is_a_fuzzy_match(notes) -> None:
    _note("partial", ["Hyperparameter tuning"])
    _note("editing", ["The note being edited"])

    assert _ids("hyper tun") == ["partial"]


def test_ties_go_to_the_most_recently_edited(notes) -> None:
    _note("older", ["Trip plan for Japan"])
    _note("newer", ["Trip plan for Iceland"])
    _note("editing", ["The note being edited"])

    assert _ids("trip plan") == ["newer", "older"]


def test_a_content_match_shows_a_snippet_and_a_first_line_match_does_not(notes) -> None:
    _note("first", ["Bayes factor"])
    _note("content", ["Statistics", "Here the Bayes factor compares two models of the data"])
    _note("editing", ["The note being edited"])

    first, content = _suggest("bayes factor")

    assert (first.first_line, first.snippet) == ("Bayes factor", "")
    assert content.first_line == "Statistics"
    assert content.snippet[content.highlight_start:content.highlight_end] == "Bayes factor"
    assert content.snippet.startswith("…") or content.snippet.startswith("Statistics")


def test_child_notes_are_suggested_and_the_edited_note_is_not(notes) -> None:
    _note("parent", ["Garden"])
    _note_under("child", ["Garden tomatoes"], tags="", parent_id="parent")
    _note("editing", ["Garden beds"])

    assert _ids("garden") == ["child", "parent"]


def test_a_password_is_found_by_its_parent_and_shown_masked(notes) -> None:
    _note("bank", ["Bank login"])
    _note_under("secret", ["hunter2-correct-horse"], tags="@password", parent_id="bank")
    _note("editing", ["The note being edited"])

    suggestions = _suggest("bank")

    assert [(s.note_id, s.first_line, s.credential) for s in suggestions] == [
        ("bank", "Bank login", ""),
        ("secret", CREDENTIAL_MASK, "password"),
    ]
    assert suggestions[1].context == "Bank login"
    assert all("hunter2" not in s.snippet for s in suggestions)


def test_typing_a_password_never_finds_it(notes) -> None:
    _note("bank", ["Bank login"])
    _note_under("secret", ["hunter2-correct-horse"], tags="@password", parent_id="bank")
    _note("editing", ["The note being edited"])

    assert _ids("hunter2") == []
    assert _ids("correct horse") == []


def test_a_username_is_found_by_its_value(notes) -> None:
    _note("bank", ["Bank login"])
    _note_under("user", ["tom@example.org"], tags="@username", parent_id="bank")
    _note("editing", ["The note being edited"])

    (suggestion,) = _suggest("tom@example")

    assert (suggestion.note_id, suggestion.first_line, suggestion.credential) == ("user", "tom@example.org", "username")


def test_no_match_suggests_nothing(notes) -> None:
    _note("one", ["Something else"])
    _note("editing", ["The note being edited"])

    assert _ids("zebra crossing") == []


def test_html_in_a_first_line_is_plain_text(notes) -> None:
    _note("markup", ["&lt;b&gt;bold&lt;/b&gt; idea"])
    _note("editing", ["The note being edited"])

    (suggestion,) = _suggest("bold")

    assert suggestion.first_line == "<b>bold</b> idea"


def test_at_most_the_limit_and_nothing_on_an_empty_query_but_the_latest(notes) -> None:
    for index in range(REFERENCE_SUGGESTION_LIMIT + 3):
        _note(f"note-{index}", [f"Recipe {index}"])
    _note("editing", ["The note being edited"])

    assert len(_ids("recipe")) == REFERENCE_SUGGESTION_LIMIT
    latest = [f"note-{index}" for index in range(REFERENCE_SUGGESTION_LIMIT + 2, 2, -1)]
    assert _ids("") == latest[:REFERENCE_SUGGESTION_LIMIT]


def test_an_edited_note_is_found_by_its_new_text_and_comes_first(notes) -> None:
    _note("older", ["Packing list"])
    _note("edited", ["Shopping list"])
    _note("newer", ["Reading list"])
    _note("editing", ["The note being edited"])
    assert _ids("shopping") == ["edited"]

    update_content_module.apply_update_content("edited", "<div>Grocery list</div>", "", "")

    assert _ids("shopping") == []
    assert _ids("grocery") == ["edited"]
    assert _ids("list") == ["edited", "newer", "older"]


def test_a_typo_is_found_in_the_text_too(notes) -> None:
    _note("typo", ["Holiday", "we hired a canoe on the lake"])
    _note("editing", ["The note being edited"])

    (suggestion,) = _suggest("cnaoe")

    assert suggestion.snippet[suggestion.highlight_start:suggestion.highlight_end] == "canoe"


def test_locking_empties_the_catalog_of_the_notes_text(notes) -> None:
    _note("one", ["Bank login"])
    _note("editing", ["The note being edited"])
    assert _ids("bank") == ["one"]

    disable_and_clear_sensitive_caches()
    try:
        assert _catalog.refreshed() == ({}, [])
        assert _ids("bank") == []
    finally:
        enable_sensitive_caches()
    assert _ids("bank") == ["one"]


def test_the_catalog_holds_no_second_copy_of_the_notes_text(notes) -> None:
    """The text of a vault is most of the memory it takes: a second copy of it, and of its
    casefolded form, for the catalog alone took a hosted vault past its limit (2026-12-25)."""
    _note("plain", ["Garden Plan", "Water the Roses on Monday"])
    # Its indexed text also holds the link's title once known, so the index keeps the text without it too.
    _note("linked", ["Seeds from https://example.com/Seeds"])

    entries, _order = _catalog.refreshed()

    for note_id in ("plain", "linked"):
        assert entries[note_id].text is get_cached_text(note_id)
        indexed = search_index.kept_copy_of_casefolded_text(note_id, entries[note_id].text.casefold())
        assert entries[note_id].text_casefold is indexed
    assert entries["plain"].text_casefold == "garden plan water the roses on monday"
    assert _ids("Roses") == ["plain"]


def test_a_note_of_one_line_holds_its_text_once(notes) -> None:
    _note("line", ["Water the Roses on Monday"])

    entries, _order = _catalog.refreshed()

    assert entries["line"].first_line is entries["line"].text
    assert entries["line"].first_line_casefold is entries["line"].text_casefold


def test_a_long_first_line_costs_the_catalog_no_more_than_a_short_one(notes) -> None:
    """Each word of a first line was held three times over, so notes of one paragraph took more
    than ten times their text: a hosted vault of them was killed at each opening (2026-12-26)."""
    words = [f"word{number}" for number in range(_WORDS_IN_A_PARAGRAPH)]
    for number in range(_PARAGRAPH_NOTES):
        _note(f"paragraph-{number}", [" ".join(words[number:] + words[:number])])
    text_bytes = _PARAGRAPH_NOTES * len(" ".join(words))

    tracemalloc.start()
    try:
        _catalog.refreshed()
        kept_bytes, _peak = tracemalloc.get_traced_memory()
    finally:
        tracemalloc.stop()

    assert kept_bytes < text_bytes / 2, f"{kept_bytes:,} bytes kept for {text_bytes:,} bytes of text"
    assert _ids("word7")[0] == f"paragraph-{_PARAGRAPH_NOTES - 1}"


def test_an_edited_note_leaves_no_copy_of_its_old_text_in_the_catalog(notes) -> None:
    _note("n", ["Garden Plan"])
    _catalog.refreshed()

    update_content_module.apply_update_content("n", "<div>Kitchen Plan</div>", "", "")
    entries, _order = _catalog.refreshed()

    assert entries["n"].text == "Kitchen Plan"
    assert entries["n"].text is get_cached_text("n")


def test_text_the_vault_holds_differently_stays_the_catalogs_own(notes) -> None:
    """A masked password is not the note's text, and a note deleted during a build has none."""
    _note("masked", ["Router ((hunter2))"])
    assert kept_copy_of_text("masked", "Router ••••") == "Router ••••"
    assert kept_copy_of_text("deleted", "Gone") == "Gone"
    assert search_index.kept_copy_of_casefolded_text("masked", "router ••••") == "router ••••"
    assert search_index.kept_copy_of_casefolded_text("deleted", "gone") == "gone"


def test_a_note_deleted_while_its_text_is_looked_up_waits_for_the_lookup(notes, monkeypatch) -> None:
    """The catalog is built beside the requests: a deletion between finding a note and reading its
    text would end the build with a KeyError."""
    _note("n", ["Garden Plan"])
    deleting = threading.Thread(target=content_cache.forget_notes, args=(["n"],))

    class DeletedOnceFound(dict):
        def __contains__(self, note_id: object) -> bool:
            is_kept = super().__contains__(note_id)
            if is_kept and not deleting.is_alive() and deleting.ident is None:
                deleting.start()
                deleting.join(_LONGER_THAN_A_DELETION_SECONDS)
            return is_kept

    monkeypatch.setattr(content_cache, "_text_cache", DeletedOnceFound({"n": "Garden Plan"}))
    assert kept_copy_of_text("n", "Garden Plan") == "Garden Plan"
    deleting.join()
    assert kept_copy_of_text("n", "Gone") == "Gone"


def test_the_copied_note_comes_first_whenever_it_matches(notes) -> None:
    _note("copied", ["Holiday", "the bayes factor of the trip"])
    _note("first-line", ["Bayes factor"])
    _note("editing", ["The note being edited"])
    copied = frozenset({"copied"})
    everything = frozenset(store.snapshot())

    # From the content tier, above a first-line match.
    assert _ids_in("bayes", copied=copied, shown=everything) == ["copied", "first-line"]
    # With nothing typed.
    assert _ids_in("", copied=copied, shown=everything)[0] == "copied"
    # Not at all when it doesn't match.
    assert _ids_in("factor of", copied=frozenset({"first-line"}), shown=everything) == ["copied"]
    assert _ids_in("zebra", copied=copied, shown=everything) == []


def test_a_deleted_copied_note_is_not_suggested(notes) -> None:
    _note("one", ["Bayes factor"])
    _note("editing", ["The note being edited"])

    assert _ids_in("bayes", copied=frozenset({"deleted-note"}), shown=frozenset(store.snapshot())) == ["one"]


def test_the_view_ranks_within_a_tier_and_never_filters(notes) -> None:
    _note("shown-older", ["Trip plan for Japan"])
    _note("content-shown", ["Notes", "a trip plan with friends"])
    _note("hidden-newer", ["Trip plan for Iceland"])
    _note("editing", ["The note being edited"])
    shown = frozenset({"shown-older", "content-shown", "editing"})

    # In the view first within the first-line tier, then the rest of it; the tiers still come first.
    assert _ids_in("trip plan", copied=frozenset(), shown=shown) == ["shown-older", "hidden-newer", "content-shown"]
    # With nothing typed, the view's notes come first too.
    assert _ids_in("", copied=frozenset(), shown=shown) == ["content-shown", "shown-older", "hidden-newer"]


def test_a_note_that_is_only_a_reference_reads_as_its_source(notes) -> None:
    source, secret = "11111111-1111-1111-1111-111111111111", "22222222-2222-2222-2222-222222222222"
    _note(source, ["Garden plan"])
    _note("holder", [f"![[{source}]]"])
    _note("bank", ["Bank"])
    _note_under(secret, ["hunter2-correct-horse"], tags="@password", parent_id="bank")
    _note("password-link", [f"[[{secret}]]"])
    _note("blank", [""])
    _note("editing", ["The note being edited"])

    suggestions = {suggestion.note_id: suggestion for suggestion in _suggest("")}
    lines = {note_id: suggestion.first_line for note_id, suggestion in suggestions.items()}

    assert lines["holder"] == "Garden plan"
    assert lines["password-link"] == CREDENTIAL_MASK
    # A note with nothing to read isn't suggested.
    assert "blank" not in lines


# Built beside the requests once the notes are loaded (2026-11-01): built by the first request
# needing it, a whole vault's worth held up the save or note opening that came next.
def test_the_catalog_is_built_in_the_background_once_the_notes_are_loaded(notes) -> None:
    _note("one", ["Bank login"])
    assert _catalog._revision != store.revision

    mark_cache_ready()
    page_is_ready()
    for thread in threading.enumerate():
        if thread.name == "metalist-reference-catalog":
            thread.join()

    assert _catalog._revision == store.revision
    assert _ids("bank") == ["one"]


def test_imported_notes_join_the_catalog_in_the_background(notes) -> None:
    _note("one", ["Bank login"])
    build_catalog_in_background().join()
    assert _catalog._revision == store.revision


# Found 2026-11-15: an import ending while the build begun at the page's start still ran started
# a second job, and both worked through the same notes at once.
def test_a_build_asked_for_while_one_runs_starts_no_second_job(notes, monkeypatch) -> None:
    import app.services.reference_suggestions as reference_suggestions

    wait_seconds = 2.0
    _note("one", ["Bank login"])
    reached_its_first_step = threading.Event()
    may_go_on = threading.Event()

    def wait_for_the_test() -> None:
        reached_its_first_step.set()
        assert may_go_on.wait(wait_seconds)

    monkeypatch.setattr(reference_suggestions.requests_in_flight, "give_way", wait_for_the_test)

    first = build_catalog_in_background()
    assert reached_its_first_step.wait(wait_seconds)
    # A note arrives while the build runs (an import), and its build is asked for.
    _note("two", ["Bank statement"])
    second = build_catalog_in_background()
    jobs_running = [thread for thread in threading.enumerate() if thread.name == "metalist-reference-catalog"]
    may_go_on.set()
    first.join()
    second.join()

    assert second is first
    assert len(jobs_running) == 1
    assert _catalog._revision == store.revision
    assert sorted(_ids("bank")) == ["one", "two"]
    # The job is over: the next one asked for is a new one.
    third = build_catalog_in_background()
    third.join()
    assert third is not first


# The background build gives way to the requests before each step (requests_in_flight.py,
# 2026-11-13): a link clicked just after login paused while a whole vault was worked through.
def test_the_background_build_gives_way_to_the_requests_between_steps(notes, monkeypatch) -> None:
    import app.services.reference_suggestions as reference_suggestions

    for index in range(5):
        _note(f"note-{index}", [f"Bank login {index}"])
    monkeypatch.setattr(reference_suggestions, "_NOTES_PER_BACKGROUND_STEP", 2)
    steps: list[int] = []
    monkeypatch.setattr(reference_suggestions.requests_in_flight, "give_way",
                        lambda: steps.append(len(_catalog._entries)))

    build_catalog_in_background().join()

    # Before each step of at most two notes, and before the last check: never all at once.
    note_count = len(store.snapshot())
    assert len(steps) == -(-note_count // 2) + 1
    assert all(later - earlier <= 2 for earlier, later in zip(steps, steps[1:]))
    assert _catalog._revision == store.revision
    assert set(_catalog._entries) == set(store.snapshot())
    assert sorted(_ids("bank")) == [f"note-{index}" for index in range(5)]


def test_a_lock_meanwhile_stops_the_background_build(notes, monkeypatch) -> None:
    import app.services.reference_suggestions as reference_suggestions

    for index in range(5):
        _note(f"note-{index}", [f"Bank login {index}"])
    monkeypatch.setattr(reference_suggestions, "_NOTES_PER_BACKGROUND_STEP", 2)

    def lock_after_the_first_step() -> None:
        if len(_catalog._entries) > 0:
            _catalog.clear()

    monkeypatch.setattr(reference_suggestions.requests_in_flight, "give_way", lock_after_the_first_step)

    build_catalog_in_background().join()

    # Emptied by the lock, and nothing of the notes' text written back after it.
    assert _catalog._entries == {}
