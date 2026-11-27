from __future__ import annotations

import threading
import time
from collections import Counter
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime, timezone
from app.services.tag_ontology import TagOntology
from typing import Callable, Dict, FrozenSet, Iterable, Iterator, List, Optional, Sequence, Tuple

from app.config import TAG_SUGGESTION_CONNECTORS
from app.config import TAG_SUGGESTION_SUPPRESS_REDUNDANT_CONTENT_VARIANTS
from app.services.note_datetime import DATETIME_TAG, datetime_tag_in_text, is_datetime_tag_term, may_be_datetime_tag
from app.services.note_datetime import suggested_datetime_tag
from app.utils.text_utils import strip_html
from app.services.note_store import store as note_store
from app.services.embedded_references import collect_active_reference_tokens
from app.services.file_registry import file_registry
from app.services.file_storage import get_file_reference_record
from app.services.note_gallery import GALLERY_TAG, gallery_kinds_found
from app.services.ontology_rules_store import extract_ontology_tags
from app.services.ontology_rules_store import get_ontology
from app.services.ontology_rules_store import get_ontology_if_ready
from app.security.sensitive_cache import SensitiveMemo
from app.services.resource_limits import SENSITIVE_MEMO_BYTES
from app.services import safe_log
from app.utils.time_units import MS_PER_SECOND
from app.services.search_index import own_value_token, search_index, tag_family_of
from app.services.tag_properties import tag_part_of_token
from app.services.tag_plural_variants import PluralSpellings, plural_spellings
from app.services.tag_suggestion_reasons import ContextOverlap
from app.services.tag_suggestion_reasons import ReasonWriter
from app.services.tag_suggestion_reasons import SuggestionEvidence
from app.services.tag_suggestion_reasons import TagSuggestion
from app.services.tag_suggestion_reasons import meta_tag_reasons
from app.services.tag_suggestion_reasons import quoted
from app.services.tag_term_matching import NormalizedContentMatchContext
from app.services.tag_term_matching import TagContentMatch
from app.services.tag_term_matching import build_normalized_content_match_context
from app.services.tag_term_matching import list_significant_content_match_segments
from app.services.tag_term_matching import match_tag_term_in_content_match_context
from app.services.tag_term_matching import normalize_tag_match_text
from app.services.tag_term_matching import note_text_for_tag_matching
from app.services.tag_term_matching import note_text_with_site_names
from app.services.tag_term_matching import split_tag_term_segments
from app.services.tag_term_matching import tag_term_matches_prefix
from app.services.tag_term_matching import with_link_titles
from app.services.tag_words_in_note import tags_from_words
from app.services.link_titles import link_title_store
from app.services.search_query import tags_excluded_by_search
from app.services.search_text import link_titles_in_html

_UNMATCHED_SEGMENT_PENALTY = 10
_PHRASE_MATCH_BONUS = 1000
_PARTIAL_PHRASE_MATCH_BONUS = 750
_MATCHED_SEGMENT_BONUS = 100
# A match at the start of the text earns this much; each later position earns one less, down to none.
_EARLY_POSITION_BONUS = 100
# Every term named in the note's own text starts from this score.
_NOTE_TEXT_MATCH_BASE_SCORE = 20000
_MIN_DIRECT_LITERAL_TERM_LENGTH = 2
# A term of at least this many segments, one of them a number, needs only one matched segment.
# A suggestion reason quotes at most this many sets of shared tags (ContextOverlap).
_MAX_SHARED_TAG_SETS = 2

_PASSWORD_TAG_CASEFOLD = "@password"


def _preferred_display_term_sort_key(
    *,
    term: str,
    exact_tag_counts: Dict[str, int],
) -> Tuple[int, int, str]:
    return (
        -_lookup_count(exact_tag_counts, term),
        *_suggestion_tiebreak(term),
    )


def _choose_preferred_display_term(
    *,
    terms: Iterable[str],
    exact_tag_counts: Dict[str, int],
) -> str:
    preferred_term = ""
    for term in terms:
        if preferred_term == "":
            preferred_term = term
            continue
        if _preferred_display_term_sort_key(
            term=term,
            exact_tag_counts=exact_tag_counts,
        ) < _preferred_display_term_sort_key(
            term=preferred_term,
            exact_tag_counts=exact_tag_counts,
        ):
            preferred_term = term
    if preferred_term == "":
        raise ValueError("terms must contain at least one tag")
    return preferred_term


def _select_preferred_case_variants(*, terms: Iterable[str], exact_tag_counts: Dict[str, int]) -> List[str]:
    by_casefold: Dict[str, List[str]] = {}
    for term in terms:
        term_casefold = term.casefold()
        if term_casefold in by_casefold:
            if term in by_casefold[term_casefold]:
                continue
            by_casefold[term_casefold].append(term)
            continue
        by_casefold[term_casefold] = [term]
    return [
        _choose_preferred_display_term(
            terms=variants,
            exact_tag_counts=exact_tag_counts,
        )
        for variants in by_casefold.values()
    ]


def _equivalent_suggestion_group_key(*, term: str, ontology) -> Tuple[str, ...]:
    if not isinstance(term, str) or not term:
        raise TypeError("term must be a non-empty string")

    scc_members_by_tag = ontology.scc_members_by_tag
    equivalent_terms = scc_members_by_tag.get(term)
    if not equivalent_terms:
        return (term.casefold(),)

    normalized_members = tuple(sorted({member.casefold() for member in equivalent_terms}))
    if not normalized_members:
        return (term.casefold(),)
    return normalized_members


def _build_equivalent_term_representatives(
    *,
    terms: Iterable[str],
    exact_tag_counts: Dict[str, int],
    ontology,
) -> Dict[str, str]:
    grouped_terms: Dict[Tuple[str, ...], List[str]] = {}
    for term in terms:
        group_key = _equivalent_suggestion_group_key(term=term, ontology=ontology)
        if group_key not in grouped_terms:
            grouped_terms[group_key] = []
        group_terms = grouped_terms[group_key]
        if term in group_terms:
            continue
        group_terms.append(term)

    representatives: Dict[str, str] = {}
    for group_terms in grouped_terms.values():
        representative = _choose_preferred_display_term(
            terms=group_terms,
            exact_tag_counts=exact_tag_counts,
        )
        for term in group_terms:
            representatives[term] = representative
    return representatives


def _collapse_equivalent_suggestions(
    *,
    suggestions: Iterable[str],
    representative_by_term: Dict[str, str],
    preserve_duplicate_terms: FrozenSet[str],
) -> Tuple[List[str], Dict[str, List[str]]]:
    """The suggestions with equivalent tags shown once, and the ranked terms each stands for."""
    collapsed: List[str] = []
    sources: Dict[str, List[str]] = {}
    shown_by_casefold: Dict[str, str] = {}
    for term in suggestions:
        if term.casefold() in preserve_duplicate_terms:
            term_casefold = term.casefold()
            if term_casefold in shown_by_casefold:
                continue
            shown_by_casefold[term_casefold] = term
            collapsed.append(term)
            sources[term] = [term]
            continue
        # A term in no equivalence group stands for itself.
        representative = term
        if term in representative_by_term:
            representative = representative_by_term[term]
        representative_casefold = representative.casefold()
        if representative_casefold in shown_by_casefold:
            shown = shown_by_casefold[representative_casefold]
            if term not in sources[shown]:
                sources[shown].append(term)
            continue
        shown_by_casefold[representative_casefold] = representative
        collapsed.append(representative)
        sources[representative] = [term]
    return collapsed, sources


def _sanitize_tag_terms(*, tags: Iterable[str], field_name: str) -> List[str]:
    if tags is None:
        raise TypeError(f"{field_name} must be provided")

    cleaned: List[str] = []
    for tag in tags:
        if not isinstance(tag, str):
            raise TypeError(f"{field_name} must be strings")
        if tag:
            cleaned.append(tag)
    return cleaned


def _build_search_query_for_suggestions(*, anchors: Iterable[str], prefix: str) -> str:
    if not isinstance(prefix, str):
        raise TypeError("prefix must be a string")

    parts: List[str] = []
    for anchor in anchors:
        if not isinstance(anchor, str):
            raise TypeError("anchors must be strings")
        if anchor:
            parts.append(anchor)

    if prefix != "":
        parts.append(prefix)
        return " ".join(parts)

    if parts:
        return " ".join(parts) + " "

    return ""


def _build_cooccurrence_query_anchors(
    *,
    explicit_anchors: Iterable[str],
    inherited_non_meta: Iterable[str],
) -> List[str]:
    merged: List[str] = []
    seen_casefold: set[str] = set()

    for tag in explicit_anchors:
        # Built-in tags never anchor co-occurrence: the ranking (suggest_tag_completions)
        # and its explanation (describe_tag_cooccurrence) both leave them out, so a note
        # whose only tags are built in has no "goes with" suggestions.
        if tag.startswith("@"):
            continue
        tag_casefold = tag.casefold()
        if tag_casefold in seen_casefold:
            continue
        seen_casefold.add(tag_casefold)
        merged.append(tag)

    for tag in sorted(inherited_non_meta, key=lambda value: (value.casefold(), value)):
        if tag.startswith("@"):
            continue
        tag_casefold = tag.casefold()
        if tag_casefold in seen_casefold:
            continue
        seen_casefold.add(tag_casefold)
        merged.append(tag)

    return merged


def _collect_cooccurrence_candidates(
    *,
    all_terms: Sequence[str],
    candidate_terms: List[str],
    explicit_anchors: Iterable[str],
    inherited_non_meta: FrozenSet[str],
) -> tuple[List[str], Dict[str, int], FrozenSet[str], List[str]]:
    """Candidates ranked by co-occurrence with the note's tags, their ranks, the
    candidates that do co-occur, and the note's tags used as anchors."""
    if not candidate_terms:
        return [], {}, frozenset(), []

    query_anchors = _build_cooccurrence_query_anchors(
        explicit_anchors=explicit_anchors,
        inherited_non_meta=inherited_non_meta,
    )
    if not query_anchors:
        return [], {}, frozenset(), query_anchors

    query = _build_search_query_for_suggestions(
        anchors=query_anchors,
        prefix="",
    )
    ranked_terms = search_index.suggest_tag_completions(
        query=query,
        limit=max(1, len(all_terms)),
        by_family=True,
    )
    candidate_by_casefold = {term.casefold(): term for term in candidate_terms}

    filtered: List[str] = []
    seen_casefold: set[str] = set()
    for term in ranked_terms:
        if term.casefold() not in candidate_by_casefold:
            continue
        canonical_term = candidate_by_casefold[term.casefold()]
        canonical_casefold = canonical_term.casefold()
        if canonical_casefold in seen_casefold:
            continue
        seen_casefold.add(canonical_casefold)
        filtered.append(canonical_term)

    return filtered, {term: index for index, term in enumerate(filtered)}, frozenset(filtered), query_anchors


def _score_content_match(match: TagContentMatch) -> int:
    if not isinstance(match, TagContentMatch):
        raise TypeError("match must be a TagContentMatch")

    unmatched_segment_count = match.segment_count - match.matched_segment_count
    assert unmatched_segment_count >= 0

    score = 0
    if match.phrase_match:
        score += _PHRASE_MATCH_BONUS
    if match.raw_partial_phrase_match:
        score += _PARTIAL_PHRASE_MATCH_BONUS
    score += match.matched_segment_count * _MATCHED_SEGMENT_BONUS
    score -= unmatched_segment_count * _UNMATCHED_SEGMENT_PENALTY
    score += max(0, _EARLY_POSITION_BONUS - min(match.first_position, _EARLY_POSITION_BONUS))
    score += match.normalized_length
    return score


def _get_note_record_or_none(note_id: str):
    if not note_store.has_note(note_id):
        return None
    return note_store.get_note(note_id)


def _list_saved_note_ids() -> List[str]:
    note_ids = note_store.list_note_ids()
    if not isinstance(note_ids, list):
        raise TypeError("note_store.list_note_ids() must return a list")
    return note_ids


def _suggestion_tiebreak(term: str) -> Tuple[int, str]:
    lower_case_penalty = 1
    if term == term.casefold():
        lower_case_penalty = 0
    return (lower_case_penalty, term)


def _lookup_count(counts: Dict[str, int], term: str) -> int:
    if term in counts:  # shockharness: ignore[DEF002] reason="a term with no uses counts 0"
        return counts[term]
    return 0


def _lookup_rank_after_ranked_terms(ranks: Dict[str, int], term: str) -> int:
    if term in ranks:  # shockharness: ignore[DEF002] reason="an unranked term ranks after every ranked one"
        return ranks[term]
    return len(ranks)


def _list_content_match_terms_for_candidate(*, term: str, ontology) -> Tuple[str, ...]:
    if not isinstance(term, str) or not term:
        raise TypeError("term must be a non-empty string")

    scc_members_by_tag = ontology.scc_members_by_tag
    if not hasattr(scc_members_by_tag, "get"):
        raise TypeError("ontology.scc_members_by_tag must support get()")

    equivalent_terms = scc_members_by_tag.get(term)
    if not equivalent_terms:
        return (term,)

    content_match_terms = [term]
    seen_casefold = {term.casefold()}
    for equivalent_term in sorted(equivalent_terms, key=lambda value: (value.casefold(), value)):
        if not isinstance(equivalent_term, str) or not equivalent_term:
            raise TypeError("ontology equivalent terms must be non-empty strings")
        equivalent_casefold = equivalent_term.casefold()
        if equivalent_casefold in seen_casefold:
            continue
        seen_casefold.add(equivalent_casefold)
        content_match_terms.append(equivalent_term)
    return tuple(content_match_terms)


def _collect_explicit_tag_statistics() -> Tuple[List[str], Dict[str, int]]:
    # By tag family: jogging=3 and jogging=5 are jogging, offered with last time's values
    # (_with_last_values), never each on its own.
    exact_tag_counts = search_index.list_explicit_tag_family_frequencies()
    if exact_tag_counts and note_store.loaded:
        preferred_terms = _select_preferred_case_variants(
            terms=exact_tag_counts.keys(),
            exact_tag_counts=exact_tag_counts,
        )
        representative_by_casefold = {term.casefold(): term for term in preferred_terms}
        representative_counts: Counter[str] = Counter()
        for term, count in exact_tag_counts.items():
            representative = representative_by_casefold[term.casefold()]
            representative_counts[representative] += count

        all_terms = list(representative_counts.keys())
        all_terms.sort(
            key=lambda term: (
                -representative_counts[term],
                *_suggestion_tiebreak(term),
            )
        )
        return all_terms, dict(representative_counts)

    # No index statistics yet: count the saved notes' tags.
    saved_tag_counts: Counter[str] = Counter()
    for note_id in _list_saved_note_ids():
        record = note_store.get_note(note_id)
        for family in {tag_family_of(tag) for tag in record.non_meta_tag_terms}:
            if family:
                saved_tag_counts[family] += 1

    preferred_terms = _select_preferred_case_variants(
        terms=saved_tag_counts.keys(),
        exact_tag_counts=dict(saved_tag_counts),
    )
    representative_by_casefold = {term.casefold(): term for term in preferred_terms}
    saved_representative_counts: Counter[str] = Counter()
    for term, count in saved_tag_counts.items():
        representative = representative_by_casefold[term.casefold()]
        saved_representative_counts[representative] += count

    all_terms = list(saved_representative_counts.keys())
    all_terms.sort(
        key=lambda term: (
            -saved_representative_counts[term],
            *_suggestion_tiebreak(term),
        )
    )
    return all_terms, dict(saved_representative_counts)


def _merge_ontology_tag_terms(
    *,
    explicit_terms: List[str],
    exact_tag_counts: Dict[str, int],
    ontology,
) -> tuple[List[str], FrozenSet[str]]:
    ontology_terms = {
        term for term in extract_ontology_tags(ontology)
        if not term.startswith("@")
    }
    explicit_casefold = {term.casefold() for term in explicit_terms}
    ontology_only_casefold = frozenset(
        term.casefold()
        for term in ontology_terms
        if term.casefold() not in explicit_casefold
    )

    merged_terms = _select_preferred_case_variants(
        terms=list(explicit_terms) + sorted(ontology_terms),
        exact_tag_counts=exact_tag_counts,
    )
    merged_terms.sort(
        key=lambda term: (
            -_lookup_count(exact_tag_counts, term),
            *_suggestion_tiebreak(term),
        )
    )
    return merged_terms, ontology_only_casefold


# Where a request's time goes, by step, logged for a request slower than _STAGES_LOGGED_FROM_MS:
# numbers only, so a slow list in a real vault can be read from its log without its notes (a
# made-up vault of the same size did not show where a real one spent 0.9 s, 2026-11-26).
_VOCABULARY_STAGE = "vocabulary_ms"
_TEXT_STAGE = "text_ms"
_GOES_WITH_STAGE = "goes_with_ms"
_SAVED_TEXT_STAGE = "saved_text_ms"
_SHARED_TAGS_STAGE = "shared_tags_ms"
_SPELLINGS_STAGE = "spellings_ms"
_REASONS_STAGE = "reasons_ms"
_LAST_VALUES_STAGE = "last_values_ms"
_TYPED_STAGE = "typed_ms"
# Measuring what is kept for the next request, before keeping it (sensitive_cache.py).
_KEPT_STAGE = "kept_ms"
_STAGES = (
    _VOCABULARY_STAGE, _TEXT_STAGE, _GOES_WITH_STAGE, _SAVED_TEXT_STAGE, _SHARED_TAGS_STAGE, _SPELLINGS_STAGE,
    _REASONS_STAGE, _LAST_VALUES_STAGE, _TYPED_STAGE, _KEPT_STAGE,
)
_STAGES_LOGGED_FROM_MS = 100.0
_stage_times: ContextVar[Dict[str, float] | None] = ContextVar("tag_suggestion_stage_times", default=None)


@contextmanager
def _timed(stage: str) -> Iterator[None]:
    """Counts the time inside toward one step of the request being timed, when one is."""
    times = _stage_times.get()
    if times is None:
        yield
        return
    began = time.perf_counter()
    try:
        yield
    finally:
        times[stage] += (time.perf_counter() - began) * MS_PER_SECOND


def _log_stages(*, times: Dict[str, float], total_ms: float, has_prefix: bool) -> None:
    if total_ms < _STAGES_LOGGED_FROM_MS:
        return
    safe_log.log_event(
        "INFO", "tag_suggestions.stages",
        total_ms=total_ms, other_ms=total_ms - sum(times.values()), typed=int(has_prefix),
        tags=len(search_index.list_explicit_tag_family_frequencies()), **times,
    )


class _SharedRules:
    """The compiled rules an entry was worked out from, held without being counted as its own.

    A memo measures each entry before keeping it and refuses one over its limit
    (sensitive_cache.py). The rules are compiled once and shared by everything, yet counted into
    each entry they made most of its size: 11.5 of the 16 MiB allowed with 8,000 simple rules. In
    a vault with more, no entry was ever kept, silently, so every first list and every letter
    typed was worked out from scratch (found 2026-11-26 from a real vault's step timings). Being
    neither a container nor a dataclass, this is measured as one small object."""

    __slots__ = ("rules",)

    def __init__(self, rules: TagOntology) -> None:
        self.rules = rules


@dataclass(frozen=True)
class _Vocabulary:
    """Every tag a note can be offered, with its uses: the same for every note, so it is worked
    out once and kept while the tags in use and the rules stay the same (choosing each tag's
    spelling and order took about a quarter of every first list of suggestions, measured
    2026-11-26 on 10,000 tags). Saving a note's text changes neither, so it is kept across it."""

    # What it was worked out from: how many notes hold each tag, and the rules (by identity).
    family_counts: Dict[str, int]
    shared: _SharedRules
    exact_tag_counts: Dict[str, int]
    all_terms: Tuple[str, ...]
    ontology_only_casefold: FrozenSet[str]
    # For each meaningful word, the tags it can name: those holding it, or with a synonym holding
    # it. A note's text names a tag only through one of its own words, so the tags to test against
    # a note are looked up by its words: every tag was tested against every note before (about a
    # quarter of each first list).
    terms_by_word: Dict[str, FrozenSet[str]]
    # For each word as written in a tag (small words and numbers too), the tags written with it:
    # a tag spelled out whole in the text is spelled with words the text has.
    terms_by_written_word: Dict[str, FrozenSet[str]]

    def named_by(self, words: Iterable[str]) -> set[str]:
        """The tags one of these words can name. Every other tag is named by none of them."""
        return _terms_under(self.terms_by_word, words)

    def written_with(self, words: Iterable[str]) -> set[str]:
        """The tags written with one of these words."""
        return _terms_under(self.terms_by_written_word, words)


def _terms_under(terms_by_word: Dict[str, FrozenSet[str]], words: Iterable[str]) -> set[str]:
    terms: set[str] = set()
    for word in words:
        if word in terms_by_word:
            terms.update(terms_by_word[word])
    return terms


def _terms_by_their_words(*, terms: Iterable[str], ontology: TagOntology) -> Tuple[Dict[str, FrozenSet[str]], Dict[str, FrozenSet[str]]]:
    by_word: Dict[str, set[str]] = {}
    by_written_word: Dict[str, set[str]] = {}
    for term in terms:
        for spelling in _list_content_match_terms_for_candidate(term=term, ontology=ontology):
            for word in list_significant_content_match_segments(spelling):
                if word not in by_word:
                    by_word[word] = set()
                by_word[word].add(term)
        for word in split_tag_term_segments(term):
            if word not in by_written_word:
                by_written_word[word] = set()
            by_written_word[word].add(term)
    return (
        {word: frozenset(named) for word, named in by_word.items()},
        {word: frozenset(written) for word, written in by_written_word.items()},
    )


# Tag names are private: the memo is cleared on lock, as the typing memo is.
_ONE_VAULT = 1
_VOCABULARY_KEY = "vocabulary"
_vocabularies = SensitiveMemo(maxsize=_ONE_VAULT, max_bytes=SENSITIVE_MEMO_BYTES)


# One at a time: a tag bar asking while the list is being worked out ahead of it
# (_TagListKeeper) waits for that list instead of working out its own.
_vocabulary_lock = threading.Lock()


def _vocabulary(*, ontology: TagOntology) -> _Vocabulary:
    with _vocabulary_lock:
        return _vocabulary_locked(ontology=ontology)


def _vocabulary_locked(*, ontology: TagOntology) -> _Vocabulary:
    # Asked every time: a few thousand numbers, against choosing and sorting every spelling.
    family_counts = search_index.list_explicit_tag_family_frequencies()
    is_from_index = bool(family_counts) and note_store.loaded
    if is_from_index:
        found, kept = _vocabularies.lookup(_VOCABULARY_KEY)
        if found and kept.shared.rules is ontology and kept.family_counts == family_counts:
            return kept
    explicit_terms, exact_tag_counts = _collect_explicit_tag_statistics()
    all_terms, ontology_only_casefold = _merge_ontology_tag_terms(
        explicit_terms=explicit_terms, exact_tag_counts=exact_tag_counts, ontology=ontology,
    )
    terms_by_word, terms_by_written_word = _terms_by_their_words(terms=all_terms, ontology=ontology)
    vocabulary = _Vocabulary(
        family_counts=family_counts, shared=_SharedRules(ontology), exact_tag_counts=exact_tag_counts,
        all_terms=tuple(all_terms), ontology_only_casefold=ontology_only_casefold,
        terms_by_word=terms_by_word, terms_by_written_word=terms_by_written_word,
    )
    # Counted from the saved notes themselves (no index yet): nothing to compare it by, not kept.
    if is_from_index:
        _vocabularies.store(_VOCABULARY_KEY, vocabulary)
    return vocabulary


class _TagListKeeper:
    """Works the tag list out before a tag bar asks for it (the maintainer, 2026-11-26: "build it
    ahead of time so the very first click would not be slow").

    Asked at every status check of an open view, about once a second: when the notes' index or
    the rules changed since it last looked, the list is worked out again in the background,
    unless the tags in use and the rules turn out the same (_vocabulary keeps it then). So the
    list is ready a second or two after the vault opens, a new tag is written or a rule changes,
    and no tag bar pays for it. Looking costs two comparisons while nothing changed."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._is_working = False
        # What the list was last worked out from, compared by identity and revision.
        self._seen_index: object = None
        self._seen_revision = _NOTHING_SEEN
        self._seen_rules: object = None

    def keep_current(self) -> None:
        ontology = get_ontology_if_ready()
        if ontology is None or not note_store.loaded:
            return
        index, revision = search_index, search_index.revision
        with self._lock:
            is_seen = self._seen_index is index and self._seen_revision == revision and self._seen_rules is ontology
            if self._is_working or is_seen:
                return
            self._is_working = True
        threading.Thread(
            target=self._work_out, kwargs={"index": index, "revision": revision, "ontology": ontology},
            name="tag-list-ahead-of-the-tag-bar", daemon=True,
        ).start()

    def _work_out(self, *, index: object, revision: int, ontology: TagOntology) -> None:
        try:
            _vocabulary(ontology=ontology)
        finally:
            # Also when it failed: the failure is logged once (the thread hook), not every second.
            with self._lock:
                self._seen_index, self._seen_revision, self._seen_rules = index, revision, ontology
                self._is_working = False

    def is_working(self) -> bool:
        with self._lock:
            return self._is_working


_NOTHING_SEEN = -1
_tag_list_keeper = _TagListKeeper()


def keep_tag_list_current() -> None:
    """Called at each status check of an open view (auth.py): see _TagListKeeper."""
    _tag_list_keeper.keep_current()


def _build_saved_note_context_non_meta_tags(
    *,
    note_id: str,
) -> FrozenSet[str]:
    record = note_store.get_note(note_id)
    inherited_non_meta = note_store.get_inherited_non_meta_tag_terms(note_id)
    base_tags = frozenset(record.non_meta_tag_terms | inherited_non_meta)
    return frozenset(tag for tag in base_tags if not tag.startswith("@"))


def _collect_content_match_scores(
    *,
    candidate_terms: Iterable[str],
    context: NormalizedContentMatchContext,
    ontology,
) -> Dict[str, TagContentMatch]:
    if not context.tokens:
        return {}

    content_token_set = frozenset(context.token_positions.keys())
    matches: Dict[str, TagContentMatch] = {}
    for term in candidate_terms:
        strongest_match = None
        for content_match_term in _list_content_match_terms_for_candidate(
            term=term,
            ontology=ontology,
        ):
            if not _term_has_required_content_overlap(
                term=content_match_term,
                content_token_set=content_token_set,
            ):
                continue
            match = match_tag_term_in_content_match_context(term=content_match_term, context=context)
            if match is None:
                continue
            if strongest_match is None or match.sort_key() > strongest_match.sort_key():
                strongest_match = match
        if strongest_match is not None:
            matches[term] = strongest_match
    return matches


def _collect_direct_standalone_literal_terms(
    *,
    candidate_terms: Iterable[str],
    context: NormalizedContentMatchContext,
    ontology,
) -> FrozenSet[str]:
    if not context.tokens:
        return frozenset()

    direct_terms: set[str] = set()
    for term in candidate_terms:
        if len(normalize_tag_match_text(term)) < _MIN_DIRECT_LITERAL_TERM_LENGTH:
            continue
        # A tag no rule names has no equivalents.
        if term in ontology.scc_members_by_tag:
            equivalent_casefolds = {equivalent.casefold() for equivalent in ontology.scc_members_by_tag[term]}
            if len(equivalent_casefolds) > 1:
                continue
        raw_segments = split_tag_term_segments(term)
        if not raw_segments:
            continue
        if context.find_first_phrase_index(raw_segments) >= 0:
            direct_terms.add(term)
    return frozenset(direct_terms)


def _collect_exact_synonym_content_hits(
    *,
    candidate_terms: Iterable[str],
    context: NormalizedContentMatchContext,
    ontology,
    suppressed_casefold: set[str],
) -> Dict[str, List[TagContentMatch]]:
    if not context.tokens:
        return {}

    content_token_set = frozenset(context.token_positions.keys())
    aliases_by_representative: Dict[str, List[TagContentMatch]] = {}
    for term in candidate_terms:
        alias_matches: List[tuple[str, TagContentMatch]] = []
        for content_match_term in _list_content_match_terms_for_candidate(
            term=term,
            ontology=ontology,
        ):
            if content_match_term.casefold() == term.casefold():
                continue
            if content_match_term.casefold() in suppressed_casefold:
                continue
            if not _term_has_required_content_overlap(
                term=content_match_term,
                content_token_set=content_token_set,
            ):
                continue
            match = match_tag_term_in_content_match_context(term=content_match_term, context=context)
            if match is None:
                continue
            if not match.raw_phrase_match and not match.phrase_match:
                continue
            alias_matches.append((content_match_term, match))
        if not alias_matches:
            continue
        alias_matches.sort(
            key=lambda alias_match: (
                alias_match[1].sort_key(),
                alias_match[0],
            ),
            reverse=True,
        )
        aliases_by_representative[term] = [match for _alias, match in alias_matches]
    return aliases_by_representative


def _term_has_required_content_overlap(*, term: str, content_token_set: FrozenSet[str]) -> bool:
    """Whether the note's text holds one of the tag's meaningful words: one is enough, whatever
    the tag's length (the maintainer, 2026-11-26: a note reading "cosmic" is offered
    cosmic-breakfast-burrito). Small words (of, the) and numbers are not meaningful words."""
    return any(segment in content_token_set for segment in list_significant_content_match_segments(term))


def _rank_terms_by_local_context(
    *,
    note_id: str,
    candidate_terms: List[str],
    exact_tag_counts: Dict[str, int],
    cooccurrence_rank: Dict[str, int],
    ontology,
    vocabulary: _Vocabulary,
) -> Tuple[List[str], Dict[str, TagContentMatch]]:
    """Terms named in the note's saved text, strongest first, with their matches."""
    current_record = _get_note_record_or_none(note_id)
    if current_record is None:
        return [], {}

    local_scores: Counter[str] = Counter()

    saved_text = build_normalized_content_match_context(
        normalized_content=_note_text_with_link_titles(current_record.content),
    )
    named = vocabulary.named_by(saved_text.token_positions)
    current_note_content_matches = _collect_content_match_scores(
        candidate_terms=[term for term in candidate_terms if term in named],
        context=saved_text,
        ontology=ontology,
    )
    for term, match in current_note_content_matches.items():
        local_scores[term] += _NOTE_TEXT_MATCH_BASE_SCORE + _score_content_match(match)

    # Only this note's own text counts. Tags used, or words written, on its
    # children, siblings or ancestors get no boost: a tag on two of three
    # children does not belong on the parent, and a sibling naming Kyoto says
    # nothing about this note. Those tags compete like any other tag
    # (docs/ui/tag-bar.md).
    ranked_terms = [term for term in candidate_terms if local_scores[term] > 0]
    ranked_terms.sort(
        key=lambda term: (
            -local_scores[term],
            -_lookup_count(exact_tag_counts, term),
            _lookup_rank_after_ranked_terms(cooccurrence_rank, term),
            term,
        )
    )
    return ranked_terms, current_note_content_matches


def _rank_terms_by_context_overlap(
    *,
    note_id: str,
    candidate_terms: List[str],
    current_context_tags: FrozenSet[str],
    exact_tag_counts: Dict[str, int],
) -> Tuple[List[str], Dict[str, ContextOverlap]]:
    """Terms written on other notes that share this note's tags, most shared first."""
    if not current_context_tags:
        return [], {}

    current_context_casefold = {tag.casefold() for tag in current_context_tags}
    candidate_by_casefold = {term.casefold(): term for term in candidate_terms}
    overlap_max_by_term: Dict[str, int] = {}
    overlap_support_by_term: Counter[str] = Counter()
    # The shared tags at the maximum; two distinct sets are enough to know they differ.
    overlap_shared_by_term: Dict[str, List[FrozenSet[str]]] = {}

    # Every tagged note is looked at, and few share a tag with this one: each tag is casefolded
    # once for the whole walk, and a note's context is put together only when it shares one.
    casefolded: Dict[str, str] = {}

    def shared_with(tags: Iterable[str]) -> List[str]:
        shared = []
        for tag in tags:
            if tag not in casefolded:
                casefolded[tag] = tag.casefold()
            if casefolded[tag] in current_context_casefold and not tag.startswith("@"):
                shared.append(casefolded[tag])
        return shared

    # A note sharing one of this note's tags has that tag applying to it, so the index knows it:
    # only those are looked at (every tagged note was, about 125 ms of each first list in a vault
    # of 100,000 notes, measured 2026-11-26). In the store's order, which decides the reasons shown.
    may_share = search_index.note_ids_with_any_tag(current_context_casefold)
    for other_note_id in _list_saved_note_ids():
        if other_note_id == note_id or other_note_id not in may_share:
            continue
        record = note_store.get_note(other_note_id)
        if not record.non_meta_tag_terms:
            continue
        shared_casefold = frozenset(
            shared_with(record.non_meta_tag_terms)
            + shared_with(note_store.get_inherited_non_meta_tag_terms(other_note_id))
        )
        overlap_count = len(shared_casefold)
        if overlap_count <= 0:
            continue

        for explicit_tag in record.non_meta_tag_terms:
            if explicit_tag.casefold() not in candidate_by_casefold:
                continue
            canonical_term = candidate_by_casefold[explicit_tag.casefold()]
            previous_max = 0
            if canonical_term in overlap_max_by_term:
                previous_max = overlap_max_by_term[canonical_term]
            if overlap_count > previous_max:
                overlap_max_by_term[canonical_term] = overlap_count
                overlap_support_by_term[canonical_term] = 1
                overlap_shared_by_term[canonical_term] = [shared_casefold]
                continue
            if overlap_count == previous_max:
                overlap_support_by_term[canonical_term] += 1
                shared_sets = overlap_shared_by_term[canonical_term]
                if shared_casefold not in shared_sets and len(shared_sets) < _MAX_SHARED_TAG_SETS:
                    shared_sets.append(shared_casefold)

    ranked_terms = list(overlap_max_by_term.keys())
    ranked_terms.sort(
        key=lambda term: (
            -overlap_max_by_term[term],
            -overlap_support_by_term[term],
            -_lookup_count(exact_tag_counts, term),
            *_suggestion_tiebreak(term),
        )
    )
    overlaps = {
        term: ContextOverlap(
            shared_count=overlap_max_by_term[term],
            note_count=overlap_support_by_term[term],
            shared_casefold_sets=tuple(overlap_shared_by_term[term]),
        )
        for term in ranked_terms
    }
    return ranked_terms, overlaps


def _content_match_sort_key(
    *,
    term: str,
    content_match_scores: Dict[str, TagContentMatch],
    direct_standalone_literal_terms: FrozenSet[str],
    exact_tag_counts: Dict[str, int],
    cooccurrence_rank: Dict[str, int],
) -> tuple[object, ...]:
    match = content_match_scores[term]
    unmatched_segment_count = match.segment_count - match.matched_segment_count
    assert unmatched_segment_count >= 0
    tag_frequency = _lookup_count(exact_tag_counts, term)
    structured_term_penalty = 1
    if term != term.casefold():
        structured_term_penalty = 0
    elif any(char.isdigit() for char in term):
        structured_term_penalty = 0
    elif any(char in TAG_SUGGESTION_CONNECTORS for char in term.strip(TAG_SUGGESTION_CONNECTORS)):
        # Connectors that join words (`empty-note`), not ones around a single word: `__file__`
        # is no more specific than `bug` (the maintainer, 2026-11-19).
        structured_term_penalty = 0
    return (
        -(1 if match.raw_phrase_match else 0),
        -(1 if match.raw_partial_phrase_match else 0),
        -match.raw_partial_phrase_segment_count,
        -match.raw_segment_count
        if match.raw_phrase_match or match.raw_partial_phrase_match
        else match.raw_segment_count,
        -(1 if match.phrase_match else 0),
        -match.matched_segment_count,
        unmatched_segment_count,
        structured_term_penalty,
        -(1 if term in direct_standalone_literal_terms else 0),
        -tag_frequency,
        match.first_matched_raw_segment_index,
        match.first_position,
        match.raw_phrase_position
        if match.raw_phrase_match
        else match.raw_partial_phrase_position
        if match.raw_partial_phrase_match
        else len(term),
        match.raw_segment_count,
        -match.normalized_length,
        _lookup_rank_after_ranked_terms(cooccurrence_rank, term),
        *_suggestion_tiebreak(term),
    )


def _collect_active_content_match_segments(
    *,
    explicit_tags: Iterable[str],
    inherited_non_meta: FrozenSet[str],
) -> FrozenSet[str]:
    active_segments: set[str] = set()
    for tag in explicit_tags:
        if tag.startswith("@"):
            continue
        active_segments.update(list_significant_content_match_segments(tag))
    for tag in inherited_non_meta:
        if tag.startswith("@"):
            continue
        active_segments.update(list_significant_content_match_segments(tag))
    return frozenset(active_segments)


def _suppress_redundant_content_variant_candidates(
    *,
    candidate_terms: List[str],
    content_match_scores: Dict[str, TagContentMatch],
    active_segments: FrozenSet[str],
) -> List[str]:
    if not active_segments:
        return candidate_terms

    filtered_terms: List[str] = []
    for term in candidate_terms:
        if term not in content_match_scores:
            filtered_terms.append(term)
            continue
        match = content_match_scores[term]
        if len(match.matched_segments) == 0:
            filtered_terms.append(term)
            continue
        if set(match.matched_segments).issubset(active_segments):
            continue
        filtered_terms.append(term)
    return filtered_terms


def _interleave_ranked_terms(
    *,
    primary_terms: List[str],
    secondary_terms: List[str],
) -> List[str]:
    interleaved: List[str] = []
    primary_index = 0
    secondary_index = 0
    while primary_index < len(primary_terms) or secondary_index < len(secondary_terms):
        if primary_index < len(primary_terms):
            interleaved.append(primary_terms[primary_index])
            primary_index += 1
        if secondary_index < len(secondary_terms):
            interleaved.append(secondary_terms[secondary_index])
            secondary_index += 1
    return interleaved


@dataclass(frozen=True)
class _ContentCandidates:
    terms: List[str]
    scores: Dict[str, TagContentMatch]
    literal_terms: FrozenSet[str]
    # Representative -> the synonyms the content names exactly, strongest first.
    exact_synonyms: Dict[str, List[TagContentMatch]]


def _score_content_candidates(
    *, candidate_terms: List[str], normalized_content: str, ontology: TagOntology, vocabulary: _Vocabulary,
    suppressed_casefold: set[str], explicit_tag_list: List[str], inherited_non_meta: FrozenSet[str],
) -> _ContentCandidates:
    context = build_normalized_content_match_context(normalized_content=normalized_content)
    # In the candidates' order, which the rankings below keep.
    named = vocabulary.named_by(context.token_positions)
    named_candidates = [term for term in candidate_terms if term in named]
    written = vocabulary.written_with(context.segment_match_indexes)
    content_match_scores = _collect_content_match_scores(
        candidate_terms=named_candidates,
        context=context,
        ontology=ontology,
    )
    direct_standalone_literal_terms = _collect_direct_standalone_literal_terms(
        candidate_terms=[term for term in candidate_terms if term in written],
        context=context,
        ontology=ontology,
    )
    exact_synonym_content_hits = _collect_exact_synonym_content_hits(
        candidate_terms=named_candidates,
        context=context,
        ontology=ontology,
        suppressed_casefold=suppressed_casefold,
    )

    if TAG_SUGGESTION_SUPPRESS_REDUNDANT_CONTENT_VARIANTS:
        active_content_segments = _collect_active_content_match_segments(
            explicit_tags=explicit_tag_list,
            inherited_non_meta=inherited_non_meta,
        )
        candidate_terms = _suppress_redundant_content_variant_candidates(
            candidate_terms=candidate_terms,
            content_match_scores=content_match_scores,
            active_segments=active_content_segments,
        )
        candidate_term_set = set(candidate_terms)
        content_match_scores = {
            term: match
            for term, match in content_match_scores.items()
            if term in candidate_term_set
        }

    return _ContentCandidates(
        candidate_terms, content_match_scores, direct_standalone_literal_terms,
        exact_synonym_content_hits,
    )


def _expand_exact_synonyms(
    content_first: List[str], exact_synonym_content_hits: Dict[str, List[TagContentMatch]],
) -> List[str]:
    content_first_with_exact_synonyms: List[str] = []
    seen_content_first_casefold: set[str] = set()
    for term in content_first:
        term_casefold = term.casefold()
        if term_casefold not in seen_content_first_casefold:
            content_first_with_exact_synonyms.append(term)
            seen_content_first_casefold.add(term_casefold)
        if term not in exact_synonym_content_hits:
            continue
        for synonym_match in exact_synonym_content_hits[term]:
            synonym = synonym_match.term
            synonym_casefold = synonym.casefold()
            if synonym_casefold in seen_content_first_casefold:
                continue
            content_first_with_exact_synonyms.append(synonym)
            seen_content_first_casefold.add(synonym_casefold)
    return content_first_with_exact_synonyms


def _combine_candidate_rankings(
    *, content_terms: List[str], cooccurrence: List[str], local_terms: List[str],
    overlap_terms: List[str], candidate_terms: List[str], has_direct_anchor_context: bool,
    ontology_only_casefold: FrozenSet[str],
    include_unranked: bool,
) -> List[str]:
    seen_terms = set(content_terms)
    cooccurrence_only = []
    if has_direct_anchor_context:
        cooccurrence_only = [term for term in cooccurrence if term not in seen_terms]
        seen_terms.update(cooccurrence_only)
    saved_text_only = [term for term in local_terms if term not in seen_terms]
    seen_terms.update(saved_text_only)
    overlap_only = [term for term in overlap_terms if term not in seen_terms]
    seen_terms.update(overlap_only)
    remaining = []
    for term in cooccurrence:
        if term not in seen_terms:
            remaining.append(term)
            seen_terms.add(term)
    # Every other candidate, with no evidence for this note (the generic tail).
    unranked_terms: List[str] = []
    if include_unranked:
        unranked_terms = candidate_terms
    for term in unranked_terms:
        if term in seen_terms:
            continue
        if term.casefold() in ontology_only_casefold:
            continue
        remaining.append(term)
        seen_terms.add(term)
    return _interleave_ranked_terms(
        primary_terms=content_terms, secondary_terms=cooccurrence_only,
    ) + saved_text_only + overlap_only + remaining


@dataclass(frozen=True)
class _RankedSuggestions:
    """Tags in suggestion order, and how to say why each one is suggested."""

    tags: List[str]
    explain: Callable[[str], Tuple[str, ...]]

    def with_reasons(self) -> List[TagSuggestion]:
        return [TagSuggestion(tag=tag, reasons=self.explain(tag)) for tag in self.tags]


def _note_text_with_link_titles(content_html: str) -> str:
    """The note's own text and its own links' fetched titles, as tags are matched against
    them (docs/ui/tag-bar.md): a title not fetched yet adds nothing."""
    return with_link_titles(note_text_for_tag_matching(content_html), link_titles_in_html(content_html))


def match_tag_in_note_text(*, term: str, content_html: str, ontology) -> TagContentMatch | None:
    """How the note's text names the tag or one of its synonyms, matched as suggestions are."""
    if not isinstance(term, str) or term == "":
        raise TypeError("term must be a non-empty string")
    context = build_normalized_content_match_context(
        normalized_content=note_text_for_tag_matching(content_html),
    )
    matches = _collect_content_match_scores(candidate_terms=[term], context=context, ontology=ontology)
    if term not in matches:  # shockharness: ignore[DEF002] reason="a note whose text does not name the tag has no match"
        return None
    return matches[term]


def suggest_tags_for_note(
    *,
    note_id: str,
    anchors: Iterable[str],
    explicit_tags: Iterable[str],
    prefix: str,
    content_html: str,
    limit: int,
) -> List[str]:
    """Tags to suggest for a note's tag bar. Tags that already apply through a parent or
    the rules are left out until typed (docs/ui/tag-bar.md, "Tag Suggestions")."""
    return _rank_tag_suggestions(
        note_id=note_id, anchors=anchors, explicit_tags=explicit_tags, prefix=prefix,
        content_html=content_html, limit=limit, excluded_by_search=_NO_SEARCH,
    ).tags


def suggest_tags_with_reasons_for_note(
    *,
    note_id: str,
    anchors: Iterable[str],
    explicit_tags: Iterable[str],
    prefix: str,
    content_html: str,
    limit: int,
    search: str,
) -> List[TagSuggestion]:
    """What the tag bar shows: the same suggestions, a tag used with values preceded by
    last time's values, each with why it is suggested (shown on right-click). `search` is the
    search of the list the note is edited in: with nothing typed, a tag it excludes is not offered."""
    explicit_list = list(explicit_tags)
    times = {stage: 0.0 for stage in _STAGES}
    timing = _stage_times.set(times)
    began = time.perf_counter()
    try:
        ranked = _rank_tag_suggestions(
            note_id=note_id, anchors=anchors, explicit_tags=explicit_list, prefix=prefix,
            content_html=content_html, limit=limit, excluded_by_search=tags_excluded_by_search(search),
        )
        if prefix.startswith("@"):
            with _timed(_REASONS_STAGE):
                return ranked.with_reasons()
        with _timed(_LAST_VALUES_STAGE):
            with_values = _with_last_values(
                shown=ranked.tags, explain=ranked.explain, prefix=prefix,
                written=_written_besides_typed(explicit_tags=explicit_list, prefix=prefix), note_id=note_id, limit=limit,
            )
        with _timed(_REASONS_STAGE):
            return with_values.with_reasons()
    finally:
        _stage_times.reset(timing)
        _log_stages(times=times, total_ms=(time.perf_counter() - began) * MS_PER_SECOND, has_prefix=prefix != "")


def _written_besides_typed(*, explicit_tags: List[str], prefix: str) -> List[str]:
    """The tag bar's tags without the one being typed, which it sends as its last token."""
    written = list(explicit_tags)
    for index in range(len(written) - 1, -1, -1):
        if prefix != "" and written[index] == prefix:
            del written[index]
            break
    return written


def _rank_tag_suggestions(
    *,
    note_id: str,
    anchors: Iterable[str],
    explicit_tags: Iterable[str],
    prefix: str,
    content_html: str,
    limit: int,
    excluded_by_search: FrozenSet[str],
) -> _RankedSuggestions:
    if not isinstance(prefix, str):
        raise TypeError("prefix must be a string")
    explicit_list = list(explicit_tags)
    anchor_list = list(anchors)
    ranked = _rank_by_what_is_typed(
        note_id=note_id, anchors=anchor_list, explicit_tags=explicit_list, prefix=prefix,
        content_html=content_html, limit=limit, excluded_by_search=excluded_by_search,
    )
    text_datetime = _datetime_named_in_text(
        note_id=note_id, explicit_tags=explicit_list, prefix=prefix, content_html=content_html,
    )
    if text_datetime is not None:
        return _with_first(ranked, term=text_datetime, reasons=("A date in the note's text",), limit=limit)
    if ranked.tags or prefix == "" or prefix.startswith("@"):
        return ranked
    written = _written_besides_typed(explicit_tags=explicit_list, prefix=prefix)
    basis = _typing_basis(note_id=note_id, anchors=anchor_list, empty_bar_explicit=written, content_html=content_html)
    # A tag typed in full is left out of the list, yet it matches: Enter must not replace it.
    if any(term.casefold() == prefix.casefold() for term in basis.all_terms_by_use):
        return ranked
    return _new_tags_from_note_words(written=written, prefix=prefix, content_html=content_html, limit=limit)


def _new_tags_from_note_words(*, written: List[str], prefix: str, content_html: str, limit: int) -> _RankedSuggestions:
    """What is typed matches no tag: words of the note's text it can complete to, as a new
    tag (tag_words_in_note.py). Its own text first, then the titles of its links."""
    left_out = {tag.casefold() for tag in written} | _synonyms_of_written_tags(tags=written, ontology=get_ontology())
    link_titles = ("the title of a link in this note", "\n".join(link_titles_in_html(content_html)))
    places: Tuple[Tuple[str, str], ...] = (("this note", note_text_with_site_names(content_html)), link_titles)
    # A note with a password, whole (@password) or in its text (((@password)), which reaches
    # here unwrapped), offers no word of its text: a tag taken from it would show the password.
    if _PASSWORD_TAG_CASEFOLD in left_out:
        places = (link_titles,)
    shown: Dict[str, str] = {}
    reasons: Dict[str, Tuple[str, ...]] = {}
    for where, text in places:
        for tag in tags_from_words(typed=prefix, text=text, limit=limit):
            folded = tag.casefold()
            if folded in left_out or folded in shown:
                continue
            shown[folded] = tag
            reasons[folded] = (f"Named in {where}: {quoted(tag)}", "Not a tag yet")
    return _RankedSuggestions(tags=list(shown.values())[:limit], explain=lambda term: reasons[term.casefold()])


def _year_last_updated(note_id: str) -> int:
    """The year a date written without one is in: the year the note was last updated. A
    note not saved yet is being written now."""
    record = _get_note_record_or_none(note_id)
    if record is None:
        return datetime.now().year
    return record.updated_at.astimezone().year


def _datetime_named_in_text(
    *, note_id: str, explicit_tags: List[str], prefix: str, content_html: str,
) -> str | None:
    """The `@datetime` of the first date the note's text names, when the note has none yet
    and what is typed (nothing, `d`, `@dat`) can lead to it; else None."""
    written = _written_besides_typed(explicit_tags=explicit_tags, prefix=prefix)
    if any(tag.startswith("@") and is_datetime_tag_term(tag) for tag in written):
        return None
    typed = prefix
    if not typed.startswith("@"):
        typed = f"@{prefix}"
    if not may_be_datetime_tag(typed):
        return None
    text = strip_html(content_html)
    # Most notes name no date: the note's record is read only for one that does.
    if datetime_tag_in_text(text, year_if_missing=datetime.now().year) is None:
        return None
    term = datetime_tag_in_text(text, year_if_missing=_year_last_updated(note_id))
    if term is None or not term.casefold().startswith(typed.casefold()):
        return None
    return term


def _with_first(ranked: _RankedSuggestions, *, term: str, reasons: Tuple[str, ...], limit: int) -> _RankedSuggestions:
    """The suggestions with term first, once."""
    rest = [tag for tag in ranked.tags if tag.casefold() != term.casefold()]

    def explain(shown: str) -> Tuple[str, ...]:
        if shown.casefold() == term.casefold():
            return reasons
        return ranked.explain(shown)

    return _RankedSuggestions(tags=[term, *rest][:limit], explain=explain)


def _rank_by_what_is_typed(
    *,
    note_id: str,
    anchors: Iterable[str],
    explicit_tags: List[str],
    prefix: str,
    content_html: str,
    limit: int,
    excluded_by_search: FrozenSet[str],
) -> _RankedSuggestions:
    if prefix == "":
        empty_bar = _suggest_tags(
            note_id=note_id, anchors=anchors, explicit_tags=explicit_tags, content_html=content_html,
            limit=limit, include_unranked=True, excluded_by_search=excluded_by_search,
        )
        return _with_datetime_dated(empty_bar, note_id=note_id, content_html=content_html)
    if prefix.startswith("@"):
        return _suggest_meta_tags(note_id=note_id, prefix=prefix, content_html=content_html, limit=limit)
    typed = _with_datetime_dated(
        _suggest_while_typing(
            note_id=note_id, anchors=list(anchors), explicit_tags=list(explicit_tags), prefix=prefix,
            content_html=content_html, limit=limit,
        ),
        note_id=note_id, content_html=content_html,
    )
    return _with_meta_tags_after(typed, note_id=note_id, prefix=prefix, content_html=content_html, limit=limit)


def _with_datetime_dated(ranked: _RankedSuggestions, *, note_id: str, content_html: str) -> _RankedSuggestions:
    """`@datetime`, where the ranking put it for going with the note's tags, as the date the
    tag bar offers (suggested_datetime_tag: the text's first date, else now), never bare and
    never an earlier note's date."""
    if DATETIME_TAG not in ranked.tags:
        return ranked
    dated = suggested_datetime_tag(
        text=strip_html(content_html), now=datetime.now(), year_if_missing=_year_last_updated(note_id),
    )
    tags = [dated if tag == DATETIME_TAG else tag for tag in ranked.tags]

    def explain(shown: str) -> Tuple[str, ...]:
        if shown == dated:
            return ranked.explain(DATETIME_TAG)
        return ranked.explain(shown)

    return _RankedSuggestions(tags=tags, explain=explain)


def _datetime_goes_with_written_tags(*, note_id: str, written: List[str]) -> bool:
    """Whether notes carrying the note's own tags carry `@datetime` (journal entries are
    dated) while the note has none. Inherited tags don't count: a note under a journal
    entry is part of that entry, dated with it."""
    if any(tag.startswith("@") and is_datetime_tag_term(tag) for tag in written):
        return False
    own = [tag for tag in written if not tag.startswith("@")]
    if not own:
        return False
    return DATETIME_TAG in search_index.describe_tag_cooccurrence(
        anchors=own, terms=[DATETIME_TAG], excluded_note_ids=frozenset({note_id}), by_family=True,
    )


def _with_meta_tags_after(
    typed: _RankedSuggestions, *, note_id: str, prefix: str, content_html: str, limit: int,
) -> _RankedSuggestions:
    """The tags typing offers, then the built-in tags the same letters start once an @ is
    put before them (`bo` → `@bold`), so the @ need not be typed first."""
    if len(typed.tags) >= limit:
        return typed
    meta = _suggest_meta_tags(
        note_id=note_id, prefix=f"@{prefix}", content_html=content_html, limit=limit - len(typed.tags),
    )
    typed_casefolds = {tag.casefold() for tag in typed.tags}
    meta_tags = [tag for tag in meta.tags if tag.casefold() not in typed_casefolds]
    meta_casefolds = {tag.casefold() for tag in meta_tags}

    def explain(term: str) -> Tuple[str, ...]:
        if term.casefold() in meta_casefolds:
            return meta.explain(term)
        return typed.explain(term)

    return _RankedSuggestions(tags=[*typed.tags, *meta_tags], explain=explain)


def _synonyms_of_written_tags(*, tags: Iterable[str], ontology: TagOntology) -> FrozenSet[str]:
    """Casefolded synonyms of the tags written in a tag bar (the tags themselves included):
    writing one adds nothing, so they are never suggested."""
    synonyms: set[str] = set()
    for tag in tags:
        if not tag.startswith("@") and tag in ontology.scc_members_by_tag:
            synonyms.update(member.casefold() for member in ontology.scc_members_by_tag[tag])
    return frozenset(synonyms)


def _suggest_meta_tags(*, note_id: str, prefix: str, content_html: str, limit: int) -> _RankedSuggestions:
    """Built-in tags starting with what is typed (`@foot`), most used first; `@datetime`
    with the first date the note's text names, or now; `@gallery=` with the kinds of picture
    under the note, right after `@gallery`."""
    assert prefix.startswith("@"), prefix
    datetime_term: str | None = None
    if may_be_datetime_tag(prefix):
        datetime_term = suggested_datetime_tag(
            text=strip_html(content_html), now=datetime.now(), year_if_missing=_year_last_updated(note_id),
        )
    tags = search_index.suggest_meta_tag_completions(prefix=prefix, limit=limit, datetime_term=datetime_term)
    gallery_values = _gallery_values(note_id=note_id, prefix=prefix)
    offered_values: FrozenSet[str] = frozenset()
    if gallery_values is not None:
        tags = _with_gallery_values(tags, gallery_values=gallery_values, limit=limit)
        offered_values = frozenset(gallery_values)

    def explain(term: str) -> Tuple[str, ...]:
        if term in offered_values:
            return ("Pictures of this kind are in this note or under it",)
        return meta_tag_reasons(index=search_index, term=term, prefix=prefix)

    return _RankedSuggestions(tags=tags, explain=explain)


_GALLERY_VALUE_PREFIX = f"{GALLERY_TAG}="
# Typed this far, an @ tag may become a gallery: its values are offered from here on.
_GALLERY_VALUES_FROM = "@gal"


@dataclass(frozen=True)
class _SavedNotesTree:
    """The saved notes and files, as a gallery reads them (note_gallery.GalleryTree)."""

    has_file: Callable[[str], bool]
    get_file: Callable[[str], object]
    get_note: Callable[[str], object]
    get_children: Callable[[Optional[str]], List[str]]
    is_shown_in_gallery: Callable[[str, str], bool]


def _gallery_values(*, note_id: str, prefix: str) -> List[str] | None:
    """`@gallery=` with each kind of picture in the note and under it, the most first and without
    counts (docs/future-plans/gallery.md, decision 4); None while what is typed cannot lead there."""
    typed = prefix.casefold()
    if not typed.startswith(_GALLERY_VALUES_FROM):
        return None
    if not (_GALLERY_VALUE_PREFIX.startswith(typed) or typed.startswith(_GALLERY_VALUE_PREFIX)):
        return None
    if not note_store.has_note(note_id):
        return []
    tree = _SavedNotesTree(
        has_file=file_registry.has_file,
        get_file=lambda file_id: get_file_reference_record(file_id, token=None),
        get_note=note_store.get_note,
        get_children=note_store.get_children,
        # The kinds under the note, whatever a search shows.
        is_shown_in_gallery=lambda gallery_note_id, note_id: True,
    )
    kinds = gallery_kinds_found(
        note_id=note_id, context=tree,
        file_ids_in=lambda content_html: [(token.start, token.note_id) for token in collect_active_reference_tokens(content_html)],
    )
    values = [f"{_GALLERY_VALUE_PREFIX}{kind}" for kind in kinds]
    return [value for value in values if value.casefold().startswith(typed) and value.casefold() != typed]


def _with_gallery_values(tags: List[str], *, gallery_values: List[str], limit: int) -> List[str]:
    """The gallery's own kinds right after `@gallery`, in place of kinds other notes use."""
    others = [tag for tag in tags if not tag.casefold().startswith(_GALLERY_VALUE_PREFIX)]
    after = 0
    for index, tag in enumerate(others):
        if tag.casefold() == GALLERY_TAG:
            after = index + 1
            break
    return [*others[:after], *gallery_values, *others[after:]][:limit]


@dataclass(frozen=True)
class _TypingBasis:
    """What typing a tag narrows: the empty-bar ranking's tags with evidence, the tags
    that already apply and every tag, each in its order. It stays the same until the
    tag is finished or something it was ranked from changes, so each further letter
    only filters it (docs/ui/tag-bar.md, "Tag Suggestions")."""

    store_revision: int
    index_revision: int
    # A link's title arriving changes what the note's text names.
    link_title_revision: int
    # Compared by identity: editing the rules compiles a new ontology.
    shared: _SharedRules
    evidence: _RankedSuggestions
    already_applying_by_use: Tuple[str, ...]
    all_terms_by_use: Tuple[str, ...]
    exact_tag_counts: Dict[str, int]
    ontology_only_casefold: FrozenSet[str]

    def is_current(self, *, ontology: TagOntology) -> bool:
        return (self.store_revision == note_store.revision and self.index_revision == search_index.revision
                and self.link_title_revision == link_title_store.get_revision() and self.shared.rules is ontology)


# The empty-bar ranking is kept this deep for typing to narrow (measured in
# docs/design/tag-suggestion-learnings.md; deeper evidence is rarely matched).
_TYPING_EVIDENCE_DEPTH = 500
# Asked for without a list's search (the AI's vocabulary, the letters typed): nothing is excluded.
_NO_SEARCH: FrozenSet[str] = frozenset()
# No kept suggestion is the other spelling (_place_of_other_spelling).
_NO_PLACE = -1
# A few notes' tag bars at once (several tabs or windows); tag names are private, so the
# memo is cleared on lock.
_TYPING_BASIS_MEMO_ENTRIES = 4
_typing_bases = SensitiveMemo(maxsize=_TYPING_BASIS_MEMO_ENTRIES, max_bytes=SENSITIVE_MEMO_BYTES)


def _typing_basis(
    *, note_id: str, anchors: List[str], empty_bar_explicit: List[str], content_html: str,
) -> _TypingBasis:
    ontology = get_ontology()
    key = (note_id, tuple(anchors), tuple(empty_bar_explicit), content_html)
    found, basis = _typing_bases.lookup(key)
    if found and basis.is_current(ontology=ontology):
        return basis
    # Read before ranking, so a change made meanwhile makes the next letter rank again.
    store_revision = note_store.revision
    index_revision = search_index.revision
    link_title_revision = link_title_store.get_revision()
    evidence = _suggest_tags(
        note_id=note_id, anchors=anchors, explicit_tags=empty_bar_explicit, content_html=content_html,
        # Typed letters offer a tag the search excludes like any other.
        limit=_TYPING_EVIDENCE_DEPTH, include_unranked=False, excluded_by_search=_NO_SEARCH,
    )
    with _timed(_TYPED_STAGE):
        raw_tag_counts = search_index.list_raw_tag_family_frequencies_by_casefold()
        vocabulary = _vocabulary(ontology=ontology)
        exact_tag_counts, all_terms = vocabulary.exact_tag_counts, vocabulary.all_terms
        ontology_only_casefold = vocabulary.ontology_only_casefold
        explicit_casefold = {tag.casefold() for tag in empty_bar_explicit if not tag.startswith("@")}
        already_applying = _select_preferred_case_variants(
            terms=_inherited_or_implied_tags(note_id=note_id, anchors=anchors, explicit_casefold=explicit_casefold),
            exact_tag_counts=exact_tag_counts,
        )
        basis = _TypingBasis(
            store_revision=store_revision, index_revision=index_revision, link_title_revision=link_title_revision,
            shared=_SharedRules(ontology), evidence=evidence,
            already_applying_by_use=tuple(sorted(
                already_applying, key=lambda term: (-_lookup_count(raw_tag_counts, term.casefold()), term.casefold()),
            )),
            # Raw usage: explicit plus inherited, not implied.
            all_terms_by_use=tuple(sorted(
                all_terms, key=lambda term: (-_lookup_count(raw_tag_counts, term.casefold()), *_suggestion_tiebreak(term)),
            )),
            exact_tag_counts=exact_tag_counts, ontology_only_casefold=ontology_only_casefold,
        )
    with _timed(_KEPT_STAGE):
        _typing_bases.store(key, basis)
    return basis


def _suggest_while_typing(
    *, note_id: str, anchors: List[str], explicit_tags: List[str], prefix: str, content_html: str, limit: int,
) -> _RankedSuggestions:
    """The tags that match what is typed, the most used first (the maintainer, 2026-11-18).

    Tags whose name starts with what is typed, and tags the note's text names, come before
    tags where only a later part matches (`q`: `question` before `security-questions`). In each
    group: the tags the note's text names, in the empty bar's order (a note about Yellowstone
    wants `yellowstone` however rarely it is used); then the tags that already apply through a
    note above or the rules, the most used first (2026-10-21: a note under a `question` note
    is often tagged `question` itself); then every other tag, the most used first. Tags used
    equally often keep the empty bar's order.

    Before, typing only narrowed the empty-bar list (2026-10-21), which ranks by evidence and
    puts a tag that already applies after every tag with evidence: `qu` on a note under a
    `question` note offered `qualia` and `QuantConnect` before `question`, the tag used most
    by far. The empty bar is unchanged. Not measured on the experiment's namespace
    (docs/design/tag-suggestion-learnings.md).
    """
    assert prefix != "" and not prefix.startswith("@"), prefix
    # What is typed is the last token the tag bar sends; the empty bar has no such token.
    empty_bar_explicit = list(explicit_tags)
    for index in range(len(empty_bar_explicit) - 1, -1, -1):
        if empty_bar_explicit[index] == prefix:
            del empty_bar_explicit[index]
            break
    basis = _typing_basis(
        note_id=note_id, anchors=anchors, empty_bar_explicit=empty_bar_explicit, content_html=content_html,
    )
    inherited_non_meta = note_store.get_inherited_non_meta_tag_terms(note_id)
    writer = ReasonWriter.build(
        exact_tag_counts=basis.exact_tag_counts, ontology_only_casefold=basis.ontology_only_casefold,
        inherited_non_meta=inherited_non_meta,
        base_tags=frozenset({tag for tag in anchors if not tag.startswith("@")} | inherited_non_meta),
        ontology=basis.shared.rules, prefix=prefix, content_html=content_html,
    )
    # Each candidate with how to explain it (the empty-bar ranking's evidence, or none) and
    # whether it has that evidence.
    ordered: Iterable[Tuple[str, Callable[[str], Tuple[str, ...]], bool]] = (
        *((term, basis.evidence.explain, True) for term in basis.evidence.tags),
        *((term, writer.without_evidence, False) for term in basis.already_applying_by_use),
        *((term, writer.without_evidence, False) for term in basis.all_terms_by_use),
    )
    # The tag being typed is not written yet: its synonyms are still offered (`avocado` → `avocados`).
    left_out = {tag.casefold() for tag in explicit_tags if not tag.startswith("@")} | _synonyms_of_written_tags(
        tags=empty_bar_explicit, ontology=basis.shared.rules,
    )
    already_applying = frozenset(basis.already_applying_by_use)
    starting: List[str] = []
    later_part: List[str] = []
    named_in_text: set[str] = set()
    explain_by_term: Dict[str, Callable[[str], Tuple[str, ...]]] = {}
    for term, explain, has_evidence in ordered:
        if term.casefold() in explain_by_term or term.casefold() in left_out:
            continue
        if not _typed_leads_to(term=term, prefix=prefix):
            continue
        if has_evidence and match_tag_in_note_text(term=term, content_html=content_html, ontology=basis.shared.rules) is not None:
            named_in_text.add(term)
        if _keeps_its_place(term=term, prefix=prefix, has_evidence=has_evidence, content_html=content_html, ontology=basis.shared.rules):
            starting.append(term)
        else:
            later_part.append(term)
        explain_by_term[term.casefold()] = explain

    def most_used_first(terms: List[str]) -> List[str]:
        """The tags the note's text names as they are, then those that already apply, then the
        rest, each by use (stable sorts: equally used tags keep the empty bar's order)."""
        def by_use(group: List[str]) -> List[str]:
            return sorted(group, key=lambda term: _lookup_count(basis.exact_tag_counts, term), reverse=True)

        named = [term for term in terms if term in named_in_text]
        applying = [term for term in terms if term not in named_in_text and term in already_applying]
        others = [term for term in terms if term not in named_in_text and term not in already_applying]
        return named + by_use(applying) + by_use(others)

    shown = (most_used_first(starting) + most_used_first(later_part))[:limit]
    return _RankedSuggestions(tags=shown, explain=lambda term: explain_by_term[term.casefold()](term))


def _keeps_its_place(*, term: str, prefix: str, has_evidence: bool, content_html: str, ontology) -> bool:
    """Whether typing leaves the tag where the empty bar ranked it: its name starts with what is
    typed, or the note's text names it (the strongest evidence there is)."""
    if _name_starts_with(term=term, prefix=prefix):
        return True
    if not has_evidence:
        return False
    return match_tag_in_note_text(term=term, content_html=content_html, ontology=ontology) is not None


def _name_starts_with(*, term: str, prefix: str) -> bool:
    """Whether the tag's whole name starts with what is typed, not only a later part of it;
    a built-in tag's name is the part after its @."""
    return term.removeprefix("@").casefold().startswith(prefix.casefold())


def _typed_leads_to(*, term: str, prefix: str) -> bool:
    """Whether typing prefix offers term; `@datetime` (offered for going with the note's
    tags) as built-in tags are, without the @ (`d` → `@datetime`)."""
    if term == DATETIME_TAG:
        return may_be_datetime_tag(f"@{prefix}")
    return tag_term_matches_prefix(term=term, prefix=prefix)


@dataclass(frozen=True)
class _LastValues:
    """A tag's values the last time it had any: the token as written on that note, and when
    the note was created (None when unknown)."""

    token: str
    created_at: datetime | None

    def reasons(self) -> Tuple[str, ...]:
        tag = tag_part_of_token(self.token)
        if self.created_at is None:
            return (f"Values from the last note tagged {tag}",)
        created = self.created_at
        return (f"Values from the last note tagged {tag} ({created:%b} {created.day}, {created.year})",)


# A note with no creation date counts as the oldest.
_OLDEST = datetime.min.replace(tzinfo=timezone.utc)


def _aware(moment: datetime | None) -> datetime:
    if moment is None:
        return _OLDEST
    if moment.tzinfo is None:
        return moment.replace(tzinfo=timezone.utc)
    return moment


def _last_values(*, tag_casefold: str, note_id: str) -> _LastValues | None:
    """The values written on the tag by the most recently created note other than the one
    being edited (docs/design/tag-properties.md, Suggestions), or None when no such note
    gives it any."""
    newest_key: Tuple[datetime, str] | None = None
    newest_tags = ""
    newest_created: datetime | None = None
    for holder in search_index.notes_with_own_values(tag_casefold):
        if holder == note_id:
            continue
        record = note_store.get_note(holder)
        key = (_aware(record.created_at), holder)
        if newest_key is None or key > newest_key:
            newest_key, newest_tags, newest_created = key, record.tags, record.created_at
    if newest_key is None:
        return None
    token = own_value_token(newest_tags, tag_casefold)
    assert token != "", f"the search index found values for {tag_casefold} that the tag line does not have"
    return _LastValues(token=token, created_at=newest_created)


def _with_last_values(
    *,
    shown: List[str],
    explain: Callable[[str], Tuple[str, ...]],
    prefix: str,
    written: List[str],
    note_id: str,
    limit: int,
) -> _RankedSuggestions:
    """A tag used with values is offered twice in a row, on the empty bar and while typing:
    first whole, with the values from the last note that wrote any
    (breakfast-burrito:calories=800:fat=10g), then bare. Once its whole name is typed (or a
    suggestion put it there), the bare tag is what is already there: only the values are
    offered."""
    # Why each entry is suggested: a token's own reason, a tag's from the ranking.
    reasons_by_entry: Dict[str, Tuple[str, ...]] = {}
    paired: List[str] = []
    typed_casefold = prefix.casefold()
    written_casefold = {tag.casefold() for tag in written}
    shown_casefold = {term.casefold() for term in shown}
    if typed_casefold != "" and typed_casefold not in shown_casefold and typed_casefold not in written_casefold:
        typed_values = _last_values(tag_casefold=typed_casefold, note_id=note_id)
        if typed_values is not None:
            reasons_by_entry[typed_values.token.casefold()] = typed_values.reasons()
            paired.append(typed_values.token)
    for term in shown:
        term_values = _last_values(tag_casefold=term.casefold(), note_id=note_id)
        if term_values is not None:
            reasons_by_entry[term_values.token.casefold()] = term_values.reasons()
            paired.append(term_values.token)
        reasons_by_entry[term.casefold()] = explain(term)
        paired.append(term)
    return _RankedSuggestions(tags=paired[:limit], explain=lambda entry: reasons_by_entry[entry.casefold()])


def _one_spelling_of_each(suggestions: List[str], *, exact_tag_counts: Dict[str, int]) -> List[str]:
    """The suggestions with a singular and its plural (`tag`, `tags`) as one: the more used of the
    two, where the first of them stood (the maintainer, 2026-11-19: the empty bar offered both).
    Typing offers every spelling that matches (_suggest_while_typing)."""
    kept: List[str] = []
    place_by_key: Dict[str, int] = {}
    # Each kept tag's place, by each of its plural spellings.
    place_by_plural: Dict[str, int] = {}
    left_out: set[str] = set()
    for term in suggestions:
        key = term.casefold()
        if key in left_out:
            continue
        if key in place_by_key:
            # The same tag again (a synonym shown after its representative) keeps its places.
            kept.append(term)
            continue
        place = _place_of_other_spelling(key, place_by_key=place_by_key, place_by_plural=place_by_plural)
        if place == _NO_PLACE:
            place = len(kept)
            kept.append(term)
        elif _lookup_count(exact_tag_counts, term) > _lookup_count(exact_tag_counts, kept[place]):
            left_out.add(kept[place].casefold())
            del place_by_key[kept[place].casefold()]
            kept[place] = term
        else:
            left_out.add(key)
            continue
        place_by_key[key] = place
        for plural in plural_spellings(key):
            place_by_plural[plural] = place
    return kept


def _place_of_other_spelling(key: str, *, place_by_key: Dict[str, int], place_by_plural: Dict[str, int]) -> int:
    """Where a kept suggestion that is the singular or plural of `key` stands, or _NO_PLACE."""
    if not key.startswith("@"):
        if key in place_by_plural:
            return place_by_plural[key]
        for plural in plural_spellings(key):
            if plural in place_by_key:
                return place_by_key[plural]
    return _NO_PLACE


def _inherited_or_implied_tags(*, note_id: str, anchors: List[str], explicit_casefold: set[str]) -> set[str]:
    """Non-meta tags that already apply to the note without being written in its bar."""
    anchor_set = {tag for tag in anchors if not tag.startswith("@")}
    base_tags = frozenset(anchor_set | note_store.get_inherited_non_meta_tag_terms(note_id))
    # With no rules too: a folder tag implies the folders above it (tag_ontology.parent_folder_tags).
    context_tags = get_ontology().infer_implication_only(base_tags=base_tags)
    return {tag for tag in context_tags if not tag.startswith("@") and tag.casefold() not in explicit_casefold}


def _suggest_tags(
    *,
    note_id: str,
    anchors: Iterable[str],
    explicit_tags: Iterable[str],
    content_html: str,
    limit: int,
    include_unranked: bool,
    excluded_by_search: FrozenSet[str],
) -> _RankedSuggestions:
    """The empty-bar ranking; typing narrows it (_suggest_while_typing)."""
    if not isinstance(note_id, str) or not note_id:
        raise TypeError("note_id must be a non-empty string")
    if not isinstance(content_html, str):
        raise TypeError("content_html must be a string")
    if not isinstance(limit, int) or limit <= 0:
        raise TypeError("limit must be a positive integer")

    anchor_list = _sanitize_tag_terms(tags=anchors, field_name="anchors")
    explicit_tag_list = _sanitize_tag_terms(tags=explicit_tags, field_name="explicit_tags")
    anchor_set = {tag for tag in anchor_list if not tag.startswith("@")}
    explicit_tag_casefold_set = {tag.casefold() for tag in explicit_tag_list if not tag.startswith("@")}

    inherited_non_meta = note_store.get_inherited_non_meta_tag_terms(note_id)
    base_tags = frozenset(anchor_set | inherited_non_meta)

    ontology = get_ontology()
    # With no rules too: a folder tag implies the folders above it (tag_ontology.parent_folder_tags).
    context_tags = ontology.infer_implication_only(base_tags=base_tags)
    inherited_or_implied_tags = {
        tag for tag in context_tags
        if not tag.startswith("@") and tag.casefold() not in explicit_tag_casefold_set
    }
    # Tags that already apply (a parent's, what the rules imply, synonyms of the bar's
    # tags) are hidden; typing offers them after the tags with evidence.
    suppressed_casefold = set(explicit_tag_casefold_set)
    suppressed_casefold.update(tag.casefold() for tag in inherited_or_implied_tags)
    suppressed_casefold.update(_synonyms_of_written_tags(tags=explicit_tag_list, ontology=ontology))

    with _timed(_VOCABULARY_STAGE):
        vocabulary = _vocabulary(ontology=ontology)
    exact_tag_counts, all_terms = vocabulary.exact_tag_counts, vocabulary.all_terms
    ontology_only_casefold = vocabulary.ontology_only_casefold
    normalized_content = _note_text_with_link_titles(content_html)
    candidate_terms: List[str] = []
    for term in all_terms:
        # A tag the list's search excludes would take the note out of the list: not offered
        # unasked (the maintainer, 2026-11-19); typing its letters offers it (_typing_basis).
        if term.casefold() in suppressed_casefold or term.casefold() in excluded_by_search:
            continue
        candidate_terms.append(term)

    with _timed(_TEXT_STAGE):
        content_candidates = _score_content_candidates(
            candidate_terms=candidate_terms, normalized_content=normalized_content, ontology=ontology,
            vocabulary=vocabulary,
            suppressed_casefold=suppressed_casefold,
            explicit_tag_list=explicit_tag_list, inherited_non_meta=inherited_non_meta,
        )
    candidate_terms = content_candidates.terms
    content_match_scores = content_candidates.scores
    direct_standalone_literal_terms = content_candidates.literal_terms
    exact_synonym_content_hits = content_candidates.exact_synonyms

    # Of the built-in tags, only @datetime is offered for going with the note's tags.
    cooccurrence_vocabulary: Sequence[str] = all_terms
    cooccurrence_candidates = candidate_terms
    reason_counts = exact_tag_counts
    if _datetime_goes_with_written_tags(note_id=note_id, written=explicit_tag_list):
        cooccurrence_vocabulary = [*all_terms, DATETIME_TAG]
        cooccurrence_candidates = [*candidate_terms, DATETIME_TAG]
        reason_counts = {**exact_tag_counts, DATETIME_TAG: search_index.count_notes_in_tag_family(DATETIME_TAG)}
    with _timed(_GOES_WITH_STAGE):
        cooccurrence, cooccurrence_rank, cooccurrence_hit_terms, cooccurrence_anchors = _collect_cooccurrence_candidates(
            all_terms=cooccurrence_vocabulary,
            candidate_terms=cooccurrence_candidates,
            explicit_anchors=anchor_list,
            inherited_non_meta=inherited_non_meta,
        )

    content_first = list(content_match_scores.keys())
    content_first.sort(
        key=lambda term: _content_match_sort_key(
            term=term,
            content_match_scores=content_match_scores,
            direct_standalone_literal_terms=direct_standalone_literal_terms,
            exact_tag_counts=exact_tag_counts,
            cooccurrence_rank=cooccurrence_rank,
        )
    )
    content_first_with_exact_synonyms = _expand_exact_synonyms(content_first, exact_synonym_content_hits)
    with _timed(_SAVED_TEXT_STAGE):
        local_first, saved_text_matches = _rank_terms_by_local_context(
            note_id=note_id,
            candidate_terms=candidate_terms,
            exact_tag_counts=exact_tag_counts,
            cooccurrence_rank=cooccurrence_rank,
            ontology=ontology,
            vocabulary=vocabulary,
        )
    current_context_tags = frozenset(tag for tag in base_tags if not tag.startswith("@"))
    with _timed(_SHARED_TAGS_STAGE):
        overlap_first, overlaps = _rank_terms_by_context_overlap(
            note_id=note_id,
            candidate_terms=candidate_terms,
            current_context_tags=current_context_tags,
            exact_tag_counts=exact_tag_counts,
        )

    suggestions = _combine_candidate_rankings(
        content_terms=content_first_with_exact_synonyms, cooccurrence=cooccurrence,
        local_terms=local_first, overlap_terms=overlap_first, candidate_terms=candidate_terms,
        has_direct_anchor_context=bool(anchor_set),
        ontology_only_casefold=ontology_only_casefold, include_unranked=include_unranked,
    )

    # Another spelling of a tag the note has (eggs beside egg) says nothing new here;
    # typing offers every spelling that matches (_suggest_while_typing adds them by use).
    applying = PluralSpellings([*explicit_tag_list, *inherited_or_implied_tags])
    with _timed(_SPELLINGS_STAGE):
        suggestions = _one_spelling_of_each(
            [term for term in suggestions if not applying.covers(term)], exact_tag_counts=exact_tag_counts,
        )
        representative_by_term = _build_equivalent_term_representatives(
            terms=list(candidate_terms) + suggestions,
            exact_tag_counts=exact_tag_counts,
            ontology=ontology,
        )
        collapsed_suggestions, sources = _collapse_equivalent_suggestions(
            suggestions=suggestions,
            representative_by_term=representative_by_term,
            preserve_duplicate_terms=frozenset(
                synonym_match.term.casefold()
                for synonym_matches in exact_synonym_content_hits.values()
                for synonym_match in synonym_matches
            ),
        )
    shown = collapsed_suggestions[:limit]
    # Without anchors the co-occurrence query ranks every tag by use: nothing co-occurs.
    if not cooccurrence_anchors:
        cooccurrence_hit_terms = frozenset()
    evidence = SuggestionEvidence(
        index=search_index,
        writer=ReasonWriter.build(
            exact_tag_counts=reason_counts, ontology_only_casefold=ontology_only_casefold,
            inherited_non_meta=inherited_non_meta, base_tags=base_tags, ontology=ontology,
            prefix="", content_html=content_html,
        ),
        content_matches=content_match_scores,
        synonym_matches={
            synonym_match.term: (representative, synonym_match)
            for representative, synonym_matches in exact_synonym_content_hits.items()
            for synonym_match in synonym_matches
        },
        cooccurrence_terms=frozenset(cooccurrence_hit_terms),
        cooccurrence_anchors=tuple(cooccurrence_anchors),
        saved_text_matches=saved_text_matches,
        overlaps=overlaps,
        context_tags=current_context_tags,
        sources={tag: tuple(sources[tag]) for tag in shown},
    )
    return _RankedSuggestions(tags=shown, explain=evidence.reasons_for)


__all__ = [
    "TagSuggestion", "keep_tag_list_current", "match_tag_in_note_text", "suggest_tags_for_note",
    "suggest_tags_with_reasons_for_note",
]
