"""The tag list every note is offered from is worked out once and kept (2026-11-26: a first list
of suggestions took most of a second in a vault of 10,000 tags, because every request chose each
tag's spelling and order again and tested every tag against the note's text).

Kept while the tags in use and the rules stay the same; the tags to test against a note's text
are looked up by the text's words. Both must give exactly what working everything out gives."""

from __future__ import annotations

import random
import time

import pytest

import app.services.tag_suggestions as tag_suggestions_module
from app.security.sensitive_cache import Uncounted
from app.services.resource_limits import retained_bytes
from app.services.search_index import SearchIndex, SearchRecord, extract_tags_for_search
from app.services.tag_ontology import TagOntology, compile_rules, parse_rules_text
from app.services.tag_suggestions import (
    _collect_content_match_scores,
    _collect_direct_standalone_literal_terms,
    _collect_exact_synonym_content_hits,
    _score_content_candidates,
    _vocabulary,
)
from app.services.tag_term_matching import build_normalized_content_match_context, normalize_tag_match_text

_SEED = 29
_PROGRESS_INTERVAL = 1000
_WORDS = ("cosmic", "breakfast", "burrito", "kefir", "tide", "pool", "of", "the", "6", "v", "harbor", "FOMO")
_TEXT_COUNT = 300
_MANY_RULES = 400
_RULES_OUTWEIGH_THE_REST = 2
_ONE_SMALL_OBJECT_BYTES = 200
_KEEPER_FINISHES_WITHIN_SECONDS = 5.0
_KEEPER_POLL_SECONDS = 0.005


class _LoadedStore:
    loaded = True
    revision = 0


def _index(tag_rows: list[tuple[str, str]]) -> SearchIndex:
    index = SearchIndex()
    records = [
        SearchRecord(note_id=note_id, content_text="", tags=tags, tag_terms=extract_tags_for_search(tags))
        for note_id, tags in tag_rows
    ]
    index.rebuild(
        records, raw_tag_terms_by_id={record.note_id: record.tag_terms for record in records},
        progress_update=lambda _count: None, progress_interval=_PROGRESS_INTERVAL,
    )
    return index


def _rules(text: str) -> TagOntology:
    return compile_rules(rules=parse_rules_text(text=text, filename="test"), filename="test")


def _use(monkeypatch: pytest.MonkeyPatch, index: SearchIndex) -> None:
    monkeypatch.setattr(tag_suggestions_module, "note_store", _LoadedStore())
    monkeypatch.setattr(tag_suggestions_module, "search_index", index)


def test_the_tag_list_is_kept_while_tags_and_rules_stay_the_same(monkeypatch: pytest.MonkeyPatch) -> None:
    index = _index([("n1", "cosmic-breakfast-burrito"), ("n2", "kefir")])
    _use(monkeypatch, index)
    rules = _rules("kefir => dairy\n")

    first = _vocabulary(ontology=rules)

    assert _vocabulary(ontology=rules) is first
    assert set(first.all_terms) == {"cosmic-breakfast-burrito", "kefir", "dairy"}


def test_saving_a_notes_text_keeps_the_tag_list(monkeypatch: pytest.MonkeyPatch) -> None:
    index = _index([("n1", "kefir")])
    _use(monkeypatch, index)
    rules = _rules("")
    first = _vocabulary(ontology=rules)
    revision_before = index.revision

    index.upsert(
        note_id="n1", content_text="new words", tags="kefir",
        raw_tag_terms=extract_tags_for_search("kefir"), tag_terms=extract_tags_for_search("kefir"),
    )

    assert index.revision > revision_before, "the index did change"
    assert _vocabulary(ontology=rules) is first


def test_a_new_tag_is_in_the_next_tag_list(monkeypatch: pytest.MonkeyPatch) -> None:
    index = _index([("n1", "kefir")])
    _use(monkeypatch, index)
    rules = _rules("")
    first = _vocabulary(ontology=rules)

    index.upsert(
        note_id="n2", content_text="", tags="tide-pool",
        raw_tag_terms=extract_tags_for_search("tide-pool"), tag_terms=extract_tags_for_search("tide-pool"),
    )
    second = _vocabulary(ontology=rules)

    assert second is not first
    assert "tide-pool" in second.all_terms
    assert second.named_by(["pool"]) == {"tide-pool"}


def test_changed_rules_give_a_new_tag_list(monkeypatch: pytest.MonkeyPatch) -> None:
    index = _index([("n1", "kefir")])
    _use(monkeypatch, index)
    first = _vocabulary(ontology=_rules("kefir => dairy\n"))

    second = _vocabulary(ontology=_rules("kefir => drinks\n"))

    assert second is not first
    assert "drinks" in second.all_terms and "dairy" not in second.all_terms


def test_a_tag_is_found_by_its_words_and_by_its_synonyms_words(monkeypatch: pytest.MonkeyPatch) -> None:
    index = _index([("n1", "cosmic-breakfast-burrito"), ("n2", "Tree-of-Thoughts"), ("n3", "gpt-6-astra")])
    _use(monkeypatch, index)
    vocabulary = _vocabulary(ontology=_rules("gpt-6-astra = newest-model\n"))

    assert vocabulary.named_by(["cosmic"]) == {"cosmic-breakfast-burrito"}
    assert vocabulary.named_by(["of", "6"]) == set(), "small words and numbers name nothing"
    assert "gpt-6-astra" in vocabulary.named_by(["newest"]), "a synonym's word names the tag"
    assert vocabulary.written_with(["of"]) == {"Tree-of-Thoughts"}, "a tag is written with its small words too"


def _random_tags(generator: random.Random) -> list[str]:
    tags = set()
    while len(tags) < 60:
        tags.add("-".join(generator.sample(_WORDS, generator.randint(1, 3))))
    return sorted(tags)


def test_looking_tags_up_by_the_texts_words_gives_what_testing_every_tag_gives(monkeypatch: pytest.MonkeyPatch) -> None:
    generator = random.Random(_SEED)
    tags = _random_tags(generator)
    index = _index([(f"n{place}", tag) for place, tag in enumerate(tags)])
    _use(monkeypatch, index)
    rules = _rules(f"{tags[0]} = {tags[1]}\n{tags[2]} = {tags[3]}\n{tags[4]} => {tags[5]}\n")
    vocabulary = _vocabulary(ontology=rules)
    candidates = list(vocabulary.all_terms)
    named_count = literal_count = synonym_count = 0

    for _ in range(_TEXT_COUNT):
        words = [generator.choice(_WORDS) for _ in range(generator.randint(0, 6))]
        text = normalize_tag_match_text(" ".join(words) + generator.choice(["", "'s", " (kefir?)"]))
        context = build_normalized_content_match_context(normalized_content=text)

        looked_up = _score_content_candidates(
            candidate_terms=candidates, normalized_content=text, ontology=rules, vocabulary=vocabulary,
            suppressed_casefold=set(), explicit_tag_list=[], inherited_non_meta=frozenset(),
        )

        every_tag_scores = _collect_content_match_scores(candidate_terms=candidates, context=context, ontology=rules)
        assert list(looked_up.scores.items()) == list(every_tag_scores.items()), text
        assert looked_up.literal_terms == _collect_direct_standalone_literal_terms(
            candidate_terms=candidates, context=context, ontology=rules,
        ), text
        assert looked_up.exact_synonyms == _collect_exact_synonym_content_hits(
            candidate_terms=candidates, context=context, ontology=rules, suppressed_casefold=set(),
        ), text
        named_count += len(looked_up.scores)
        literal_count += len(looked_up.literal_terms)
        synonym_count += len(looked_up.exact_synonyms)

    assert named_count > 0 and literal_count > 0 and synonym_count > 0, "the texts name tags in each way"


def test_the_shared_rules_are_not_counted_into_what_is_kept(monkeypatch: pytest.MonkeyPatch) -> None:
    """A memo refuses an entry over its limit, silently. The compiled rules, shared by everything,
    were counted into every entry: in a vault with many rules nothing was ever kept, and every
    list was worked out from scratch (found 2026-11-26 from a real vault's step timings)."""
    index = _index([("n1", "kefir")])
    _use(monkeypatch, index)
    rules = _rules("".join(f"tag-{number} => group-{number % 7}\n" for number in range(_MANY_RULES)))

    vocabulary = _vocabulary(ontology=rules)

    with_few_rules = retained_bytes(_vocabulary(ontology=_rules("kefir => dairy\n")))
    assert retained_bytes(rules) > _RULES_OUTWEIGH_THE_REST * with_few_rules, "the rules are the larger part"
    assert retained_bytes(vocabulary) < retained_bytes(rules), "and are not counted into the entry"
    assert vocabulary.shared.value is rules


def test_what_is_held_uncounted_measures_as_one_small_object() -> None:
    assert retained_bytes(Uncounted(_rules("kefir => dairy\n"))) < _ONE_SMALL_OBJECT_BYTES


def _wait_for_the_keeper() -> None:
    deadline = time.monotonic() + _KEEPER_FINISHES_WITHIN_SECONDS
    while tag_suggestions_module._tag_list_keeper.is_working():
        assert time.monotonic() < deadline, "the tag list was not worked out in time"
        time.sleep(_KEEPER_POLL_SECONDS)


def _use_rules(monkeypatch: pytest.MonkeyPatch, rules: TagOntology) -> None:
    monkeypatch.setattr(tag_suggestions_module, "get_ontology_if_ready", lambda: rules)


def test_the_tag_list_is_worked_out_before_a_tag_bar_asks(monkeypatch: pytest.MonkeyPatch) -> None:
    """The maintainer, 2026-11-26: the first click on a tag bar should not pay for the list."""
    index = _index([("n1", "cosmic-breakfast-burrito"), ("n2", "kefir")])
    _use(monkeypatch, index)
    rules = _rules("kefir => dairy\n")
    _use_rules(monkeypatch, rules)
    monkeypatch.setattr(tag_suggestions_module, "_tag_list_keeper", tag_suggestions_module._TagListKeeper())

    tag_suggestions_module.keep_tag_list_current()
    _wait_for_the_keeper()

    found, kept = tag_suggestions_module._vocabularies.lookup(tag_suggestions_module._VOCABULARY_KEY)
    assert found and kept.shared.value is rules
    assert _vocabulary(ontology=rules) is kept, "the tag bar finds it ready"


def test_a_new_tag_or_changed_rules_are_worked_out_ahead_too(monkeypatch: pytest.MonkeyPatch) -> None:
    index = _index([("n1", "kefir")])
    _use(monkeypatch, index)
    rules = _rules("")
    _use_rules(monkeypatch, rules)
    monkeypatch.setattr(tag_suggestions_module, "_tag_list_keeper", tag_suggestions_module._TagListKeeper())
    tag_suggestions_module.keep_tag_list_current()
    _wait_for_the_keeper()

    index.upsert(
        note_id="n2", content_text="", tags="tide-pool",
        raw_tag_terms=extract_tags_for_search("tide-pool"), tag_terms=extract_tags_for_search("tide-pool"),
    )
    tag_suggestions_module.keep_tag_list_current()
    _wait_for_the_keeper()
    _found, with_new_tag = tag_suggestions_module._vocabularies.lookup(tag_suggestions_module._VOCABULARY_KEY)
    assert "tide-pool" in with_new_tag.all_terms

    new_rules = _rules("kefir => drinks\n")
    _use_rules(monkeypatch, new_rules)
    tag_suggestions_module.keep_tag_list_current()
    _wait_for_the_keeper()
    _found, with_new_rules = tag_suggestions_module._vocabularies.lookup(tag_suggestions_module._VOCABULARY_KEY)
    assert with_new_rules.shared.value is new_rules and "drinks" in with_new_rules.all_terms


def test_nothing_is_worked_out_while_nothing_changed_or_the_vault_is_locked(monkeypatch: pytest.MonkeyPatch) -> None:
    index = _index([("n1", "kefir")])
    _use(monkeypatch, index)
    rules = _rules("")
    _use_rules(monkeypatch, rules)
    keeper = tag_suggestions_module._TagListKeeper()
    monkeypatch.setattr(tag_suggestions_module, "_tag_list_keeper", keeper)
    worked_out: list[object] = []
    work_out = tag_suggestions_module._vocabulary

    def counted(*, ontology: object) -> object:
        worked_out.append(ontology)
        return work_out(ontology=ontology)

    monkeypatch.setattr(tag_suggestions_module, "_vocabulary", counted)

    tag_suggestions_module.keep_tag_list_current()
    _wait_for_the_keeper()
    tag_suggestions_module.keep_tag_list_current()
    _wait_for_the_keeper()
    assert len(worked_out) == 1, "the second check found nothing changed"

    _use_rules(monkeypatch, None)
    tag_suggestions_module.keep_tag_list_current()
    _wait_for_the_keeper()
    assert len(worked_out) == 1, "a locked vault has no rules ready: nothing is asked of it"
