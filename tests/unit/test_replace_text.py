"""Replace Text (Global)… (the maintainer, 2026-12-07; app/usecases/replace_text.py,
app/services/text_replace.py): every match in the text of every note in the vault; the HTML, link
addresses, references and passwords untouched; the match's case kept; one undo step; done only
if the count the dialog showed holds."""

from __future__ import annotations

from datetime import datetime, timezone

import pytest

from app.db.notes_sql import insert_note
from app.models.database import SafeSession
from app.security import encryption
from app.services import note_store as note_store_module
from app.services import store as store_module
from app.services import undo_state
from app.services.content_cache import cache_note, cache_note_tags, cache_note_text, clear_cache
from app.utils.text_utils import strip_html
from app.services.input_errors import InputRejected
from app.services.note_store import NoteStore
from app.services.search_index import SearchIndex
from app.services.tag_ontology import TagOntology
from app.services.text_replace import TextReplacement, replace_in_note_html, replacement_in_case_of
from app.services.undo_state import reset_all_undo_state
from app.usecases import replace_text as replace_text_module
from app.usecases.replace_text import CmdReplaceText, content_changes, replacement_from_input

NOW = datetime(2026, 12, 7, tzinfo=timezone.utc)
VIEWPORT = {"scrollY": 0, "scrollAnchor": None}
CAPPUCCINO = TextReplacement(find_text="cappucino", replace_with="cappuccino")
# Breakfast (Café list under it), Wifi, Errands, as (id, parent, prev, next, tags, content).
TREE = [
    ("breakfast", None, None, "wifi", "food", "<div>Cappucino and toast</div><div>one cappucino, two CAPPUCINOS</div>"),
    ("cafes", "breakfast", None, None, "", "<div>The cappucino at <b>Mo's</b> &amp; Co</div>"),
    ("wifi", None, "breakfast", "errands", "@password", "<div>cappucino123</div>"),
    ("errands", None, "wifi", "lunch", "food", "<div>Buy cappucino beans</div>"),
    ("lunch", None, "errands", None, "", "<div>Lunch at noon</div>"),
]
@pytest.fixture
def note_store(monkeypatch: pytest.MonkeyPatch) -> NoteStore:
    # The store fills the index the replace reads.
    index = SearchIndex()
    monkeypatch.setattr(note_store_module, "search_index", index)
    monkeypatch.setattr(replace_text_module, "search_index", index)
    monkeypatch.setattr(note_store_module, "get_cached_proposed_tags", lambda note_id: "")
    monkeypatch.setattr(note_store_module, "get_ontology", TagOntology.empty)
    SafeSession.use_memory_db()
    SafeSession.disable_read_guard()
    encryption.set_encryption_required(False)
    store = NoteStore()
    store._timing_enabled = False
    monkeypatch.setattr(store_module, "_note_store", store)
    clear_cache()
    session = SafeSession()
    for note_id, parent_id, prev_id, next_id, tags, content in TREE:
        cache_note(note_id, content)
        cache_note_text(note_id, strip_html(content))
        cache_note_tags(note_id, tags)
        insert_note(
            session.connection(), note_id=note_id, content=content, encryption_nonce=None, encryption_tag=None,
            tags=tags, tags_encryption_nonce=None, tags_encryption_tag=None, proposed_tags="",
            proposed_tags_encryption_nonce=None, proposed_tags_encryption_tag=None,
            parent_id=parent_id, prev_id=prev_id, next_id=next_id, is_collapsed=False, created_at=NOW, updated_at=NOW,
        )
    session.commit()
    store.load_from_db(session, prefetched_rows=None)
    reset_all_undo_state()
    yield store
    reset_all_undo_state()
    session.close()
    clear_cache()


def _contents(note_store: NoteStore) -> dict[str, str]:
    return {note_id: note_store.get_note(note_id).content for note_id, *_ in TREE}


def _run(replacement: TextReplacement, *, expected: int) -> dict[str, object]:
    return CmdReplaceText(
        replacement=replacement, expected_note_count=expected, token="",
        client_id="client", undo_context="context", viewport=VIEWPORT,
    ).execute()


def _replaced(note_html: str, find_text: str, replace_with: str) -> str:
    return replace_in_note_html(note_html, TextReplacement(find_text=find_text, replace_with=replace_with)).html


def test_every_match_in_every_note_is_replaced_keeping_its_case(note_store: NoteStore) -> None:
    result = _run(CAPPUCCINO, expected=3)

    assert (result["changedCount"], result["matchCount"]) == (3, 5)
    assert _contents(note_store) == {
        "breakfast": "<div>Cappuccino and toast</div><div>one cappuccino, two CAPPUCCINOS</div>",
        "cafes": "<div>The cappuccino at <b>Mo's</b> &amp; Co</div>",
        "wifi": "<div>cappucino123</div>",
        "errands": "<div>Buy cappuccino beans</div>",
        "lunch": "<div>Lunch at noon</div>",
    }


def test_only_the_notes_the_search_index_names_are_read(note_store: NoteStore, monkeypatch: pytest.MonkeyPatch) -> None:
    # Reading every note's text took about two seconds per count in a large vault (2026-12-07).
    read: list[str] = []
    real_replace = replace_text_module.replace_in_note_html

    def reading(note_html: str, replacement: TextReplacement) -> object:
        read.append(note_html)
        return real_replace(note_html, replacement)

    monkeypatch.setattr(replace_text_module, "replace_in_note_html", reading)
    content_changes(CAPPUCCINO)

    assert "<div>Lunch at noon</div>" not in read
    assert len(read) == 3


def test_a_note_that_is_or_holds_a_password_is_left_as_it_is(note_store: NoteStore) -> None:
    assert [change.note_id for change in content_changes(CAPPUCCINO)] == ["breakfast", "cafes", "errands"]


def test_one_undo_takes_it_all_back_and_redo_does_it_again(note_store: NoteStore) -> None:
    before = _contents(note_store)
    _run(CAPPUCCINO, expected=3)
    after = _contents(note_store)

    assert undo_state.undo("client", "") is not None
    assert _contents(note_store) == before
    assert undo_state.redo("client", "") is not None
    assert _contents(note_store) == after


def test_nothing_changes_if_the_view_changed_since_the_count(note_store: NoteStore) -> None:
    before = _contents(note_store)

    with pytest.raises(InputRejected, match="changed while the dialog was open"):
        _run(CAPPUCCINO, expected=2)

    assert _contents(note_store) == before


def test_blank_text_to_replace_is_refused() -> None:
    with pytest.raises(InputRejected, match="Enter the text to replace"):
        replacement_from_input(find_text="  ", replace_with="x")


def test_only_the_text_changes_never_tags_attributes_addresses_or_references() -> None:
    note_html = (
        '<div class="cappucino"><a href="https://cappucino.example/menu">cappucino menu</a> '
        "https://cappucino.example ![[cappucino-file]] [[cappucino]] cappucino</div>"
    )

    assert _replaced(note_html, "cappucino", "cappuccino") == (
        '<div class="cappucino"><a href="https://cappucino.example/menu">cappuccino menu</a> '
        "https://cappucino.example ![[cappucino-file]] [[cappucino]] cappuccino</div>"
    )


def test_escaped_characters_match_as_shown_and_stay_escaped() -> None:
    assert _replaced("<div>R&amp;D&nbsp;team &lt;b&gt;</div>", "R&D", "Research") == (
        "<div>Research&nbsp;team &lt;b&gt;</div>"
    )


def test_a_space_at_an_edge_limits_the_match_to_a_word_edge_as_find_does() -> None:
    assert _replaced("<div>cat catalog bobcat</div>", " cat ", "dog") == "<div>dog catalog bobcat</div>"
    assert _replaced("<div>cat catalog bobcat</div>", "cat", "dog") == "<div>dog dogalog bobdog</div>"


def test_matches_never_overlap() -> None:
    assert replace_in_note_html("<div>aaaa</div>", TextReplacement(find_text="aa", replace_with="b")).match_count == 2


def test_an_empty_replacement_removes_the_matches() -> None:
    assert _replaced("<div>goodbye</div>", "bye", "") == "<div>good</div>"


def test_html_with_no_match_is_kept_character_for_character() -> None:
    note_html = "<div>caf&eacute; &#39;quoted&#39;</div>"
    assert _replaced(note_html, "cappucino", "cappuccino") == note_html


@pytest.mark.parametrize(("found", "typed", "replace_with", "expected"), [
    ("cappucino", "cappucino", "cappuccino", "cappuccino"),
    ("Cappucino", "cappucino", "cappuccino", "Cappuccino"),
    ("CAPPUCINO", "cappucino", "cappuccino", "CAPPUCCINO"),
    ("iphone", "iphone", "iPhone", "iPhone"),
    ("colour", "Colour", "Color", "color"),
    ("Colour", "Colour", "Color", "Color"),
    ("cAPPUCINO", "cappucino", "cappuccino", "cappuccino"),
])
def test_the_replacement_keeps_the_case_the_match_is_in(found: str, typed: str, replace_with: str, expected: str) -> None:
    assert replacement_in_case_of(found=found, typed=typed, replace_with=replace_with) == expected
