"""A note pasted under a search shows there (docs/ui/search-semantics.md, Pasting Under a
Search; interaction principle 4: the user's work stays visible). The search's excluded tags
come off the pasted note; anything else the search leaves out that the note would still have
(its text, a comment, a value, a tag it would inherit or a rule infers from its text) refuses
the paste before anything is written. The cases agreed with the maintainer on 2026-12-05."""

from __future__ import annotations

import pytest

from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required
from app.security.sensitive_cache import enable_sensitive_caches
from app.services import auth_service
from app.services.content_cache import clear_cache
from app.services.file_registry import file_registry
from app.services.input_errors import InputRejected
from app.services.note_store import store
from app.services.ontology_rules_store import bootstrap_ontology_rules_store, create_rule_line
from app.services.search_index import search_index
from app.services.store import store as notes
from app.usecases.copy_note import CmdCopyNote
from app.usecases.create_note import apply_insert_note
from app.usecases.paste_child import CmdPasteChild
from app.usecases.paste_sibling import CmdPasteSibling, require_paste_at_top_shows_in_search

CLIENT = "client-1"


@pytest.fixture
def vault(tmp_path, monkeypatch):
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "fixture.metalist.db")
    monkeypatch.setattr(SafeSession, "_use_memory", False)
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


def _outline(*outline: tuple[str, str | None, str, str]) -> None:
    """Adds the notes (name, parent, text, tags) in order, each after the previous one under
    the same parent."""
    last_child: dict[str | None, str] = {}
    for name, parent, text, tags in outline:
        previous = None
        if parent in last_child:
            previous = last_child[parent]
        apply_insert_note(name, parent, previous, None, "test-token", content=f"<div>{text}</div>", tags=tags, proposed_tags="")
        last_child[parent] = name


def _copy(name: str) -> None:
    CmdCopyNote(note_id=name, client_id=CLIENT).execute()


def _paste_below(target: str, search: str) -> str:
    result = CmdPasteSibling(
        target_note_id=target, search_query=search, token="test-token", client_id=CLIENT,
        undo_context="undo-1", viewport={"scrollY": 0, "scrollAnchor": None},
    ).execute()
    assert result["status"] == "pasted", result
    return result["id"]


def _paste_under(target: str, search: str) -> str:
    result = CmdPasteChild(
        target_note_id=target, search_query=search, token="test-token", client_id=CLIENT,
        undo_context="undo-1", viewport={"scrollY": 0, "scrollAnchor": None},
    ).execute()
    assert result["status"] == "pasted", result
    return result["id"]


def _note_count() -> int:
    return len(search_index.query_note_ids(""))


# --- 1-5: the excluded tags come off ---------------------------------------------------------


def test_1_an_excluded_tag_comes_off_and_the_note_shows(vault) -> None:
    _outline(("Copied", None, "foo bar baz", "foo trip"), ("Work", None, "work", "work"))
    _copy("Copied")

    pasted = _paste_below("Work", "work -foo")

    assert notes.get(pasted).tags == "trip work"
    assert pasted in search_index.query_note_ids("work -foo")


def test_2_a_tag_with_a_value_comes_off_with_its_family(vault) -> None:
    _outline(("Copied", None, "plan", "foo=high trip"), ("Other", None, "other", ""))
    _copy("Copied")

    pasted = _paste_below("Other", "-foo")

    assert notes.get(pasted).tags == "trip"
    assert pasted in search_index.query_note_ids("-foo")


def test_3_a_folder_below_an_excluded_folder_comes_off(vault) -> None:
    _outline(("Copied", None, "plan", "Projects/Client-A/ trip"), ("Other", None, "other", ""))
    _copy("Copied")

    pasted = _paste_below("Other", "-Projects/")

    assert notes.get(pasted).tags == "trip"
    assert pasted in search_index.query_note_ids("-Projects/")


def test_4_a_tag_an_excluded_wildcard_stands_for_comes_off(vault) -> None:
    _outline(("Copied", None, "lunch", "cheeseburger trip"), ("Other", None, "other", ""))
    _copy("Copied")

    pasted = _paste_below("Other", "-*burger*")

    assert notes.get(pasted).tags == "trip"
    assert pasted in search_index.query_note_ids("-*burger*")


def test_5_a_tag_a_rule_says_is_an_excluded_tag_comes_off(vault) -> None:
    create_rule_line(text="ramen => food", token="")
    _outline(("Copied", None, "lunch", "ramen trip"), ("Other", None, "other", ""))
    _copy("Copied")

    pasted = _paste_below("Other", "-food")

    assert notes.get(pasted).tags == "trip"
    assert pasted in search_index.query_note_ids("-food")


# --- 6-7: what can't come off refuses the paste, before anything is written ------------------


def _refused(paste, target: str, search: str, shown: str) -> None:
    before = _note_count()
    with pytest.raises(InputRejected) as refusal:
        paste(target, search)
    assert shown in str(refusal.value)
    assert _note_count() == before


def test_6_excluded_text_in_the_note_refuses_the_paste(vault) -> None:
    _outline(("Copied", None, "foo bar baz", "trip"), ("Other", None, "other", ""))
    _copy("Copied")

    _refused(_paste_below, "Other", '-"foo"', '-"foo"')


def test_6_excluded_text_refuses_pasting_into_an_empty_note_too(vault) -> None:
    # Paste Note at Top: the browser makes an empty note, then pastes into it.
    _outline(("Copied", None, "foo bar baz", "trip"), ("Empty", None, "", ""))
    _copy("Copied")

    _refused(_paste_below, "Empty", '-"foo"', '-"foo"')
    assert notes.get("Empty").content == "<div></div>"


def test_7_an_excluded_comment_refuses_the_paste(vault) -> None:
    _outline(("Copied", None, "plan", "trip /*draft for later*/"), ("Other", None, "other", ""))
    _copy("Copied")

    _refused(_paste_below, "Other", "-/*draft*/", "-/*draft*/")


def test_7_a_tag_a_rule_infers_from_the_text_refuses_the_paste(vault) -> None:
    create_rule_line(text='"noodles" => food', token="")
    _outline(("Copied", None, "noodles for lunch", "trip"), ("Other", None, "other", ""))
    _copy("Copied")

    _refused(_paste_below, "Other", "-food", "-food")


def test_7_an_excluded_value_refuses_the_paste(vault) -> None:
    _outline(("Copied", None, "run", "jogging:miles=5"), ("Other", None, "other", ""))
    _copy("Copied")

    _refused(_paste_below, "Other", "-jogging:miles>3", "-jogging:miles>3")


def test_7_a_value_the_exclusion_does_not_meet_pastes(vault) -> None:
    _outline(("Copied", None, "run", "jogging:miles=2"), ("Other", None, "other", ""))
    _copy("Copied")

    pasted = _paste_below("Other", "-jogging:miles>3")

    assert notes.get(pasted).tags == "jogging:miles=2"
    assert pasted in search_index.query_note_ids("-jogging:miles>3")


def test_7_landing_under_a_note_with_the_excluded_tag_refuses_the_paste(vault) -> None:
    _outline(("Copied", None, "plan", "trip"), ("Parent", None, "parent", "foo"), ("Child", "Parent", "child", "trip"))
    _copy("Copied")

    _refused(_paste_under, "Parent", "trip -foo", "-foo")


# --- 8-11 ------------------------------------------------------------------------------------


def test_8_pasted_under_a_note_that_matches_the_excluded_tag_comes_off_too(vault) -> None:
    _outline(("Copied", None, "plan", "foo"), ("Work", None, "work", "work"))
    _copy("Copied")

    pasted = _paste_under("Work", "work -foo")

    assert notes.get(pasted).tags == ""
    assert pasted in search_index.query_note_ids("work -foo")


def test_9_the_pasted_notes_children_keep_their_tags(vault) -> None:
    _outline(("Copied", None, "plan", "trip"), ("Inside", "Copied", "inside", "foo"), ("Other", None, "other", ""))
    _copy("Copied")

    pasted = _paste_below("Other", "-foo")

    child = notes.children(pasted)[0]
    assert notes.get(child).tags == "foo"
    assert pasted in search_index.query_note_ids("-foo")


def test_10_the_first_part_of_an_or_search_decides(vault) -> None:
    _outline(("Copied", None, "plan", "foo"), ("Other", None, "other", ""))
    _copy("Copied")

    pasted = _paste_below("Other", "work -foo OR home")

    assert notes.get(pasted).tags == "work"
    assert pasted in search_index.query_note_ids("work -foo OR home")


@pytest.mark.parametrize("search", ["", "trip", '"foo"'])
def test_11_a_search_without_exclusions_changes_nothing(vault, search: str) -> None:
    _outline(("Copied", None, "foo bar baz", "foo trip"), ("Other", None, "other", ""))
    _copy("Copied")

    pasted = _paste_below("Other", search)

    assert "foo trip" in notes.get(pasted).tags


def test_paste_note_at_top_is_refused_before_its_empty_note_is_made(vault) -> None:
    # The browser asks this first (POST /notes/paste-check-top), then makes the note it fills.
    _outline(("Copied", None, "foo bar baz", "foo trip"))
    _copy("Copied")

    with pytest.raises(InputRejected):
        require_paste_at_top_shows_in_search(client_id=CLIENT, search_query='-"foo"')
    require_paste_at_top_shows_in_search(client_id=CLIENT, search_query="-foo")
    require_paste_at_top_shows_in_search(client_id=CLIENT, search_query=None)
