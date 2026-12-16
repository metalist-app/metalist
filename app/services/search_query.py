from __future__ import annotations

import re
from dataclasses import dataclass
from functools import lru_cache
from typing import FrozenSet, Iterable, List, Optional, Set, Tuple
from app.services.input_errors import InputRejected
from app.services.note_date_terms import is_note_date_term, parse_note_date_term
from app.services.quoted_values import token_end
from app.services.tag_characters import normalize_text
from app.services.tag_properties import (
    PropertyCondition, is_property_term, is_stats_term, is_tagless_property_term, parse_property_term,
    parse_stats_term, parse_tagless_property_term,
)


@dataclass(frozen=True, slots=True)
class SearchClause:
    required_tags: FrozenSet[str]
    forbidden_tags: FrozenSet[str]
    required_text: Tuple[str, ...]
    forbidden_text: Tuple[str, ...]
    # Property terms (docs/design/tag-properties.md): jogging:miles>2, -jogging:miles?.
    required_properties: Tuple[PropertyCondition, ...]
    forbidden_properties: Tuple[PropertyCondition, ...]

    @property
    def has_extreme_terms(self) -> bool:
        """jogging:miles=MAX or =MIN, decided across the notes the clause finds."""
        return any(condition.is_extreme for condition in self.required_properties + self.forbidden_properties)

    def requiring(self, condition: PropertyCondition) -> SearchClause:
        """This clause with an excluded property term required instead: the notes the
        exclusion removes (for -jogging:miles=MAX, the longest among those found)."""
        if condition not in self.forbidden_properties:
            raise ValueError("Only an excluded property term can be required instead")
        return SearchClause(
            required_tags=self.required_tags, forbidden_tags=self.forbidden_tags,
            required_text=self.required_text, forbidden_text=self.forbidden_text,
            required_properties=self.required_properties + (condition,),
            forbidden_properties=tuple(other for other in self.forbidden_properties if other != condition),
        )

    @property
    def has_property_terms(self) -> bool:
        if self.required_properties:
            return True
        return len(self.forbidden_properties) > 0

    @property
    def has_stats_terms(self) -> bool:
        """@sum:calories>2000: a figure read from each note's subtree (subtree_stats.py)."""
        return any(condition.is_stats for condition in self.required_properties + self.forbidden_properties)

    @property
    def has_value_terms(self) -> bool:
        """jogging:miles>2: about values notes inherit, read from the note tree."""
        return any(condition.reads_values for condition in self.required_properties + self.forbidden_properties)

    def without_value_terms(self) -> SearchClause:
        """This clause without the terms about values (it keeps missing ones, jogging:miles?,
        and stats terms)."""
        return SearchClause(
            required_tags=self.required_tags, forbidden_tags=self.forbidden_tags,
            required_text=self.required_text, forbidden_text=self.forbidden_text,
            required_properties=tuple(condition for condition in self.required_properties if not condition.reads_values),
            forbidden_properties=tuple(condition for condition in self.forbidden_properties if not condition.reads_values),
        )

    @property
    def has_date_terms(self) -> bool:
        """@created>=2016, @datetime<2026-12-13: a date each note has (note_date_terms.py),
        which the note tree holds."""
        return any(condition.is_note_date for condition in self.required_properties + self.forbidden_properties)

    @property
    def reads_note_tree(self) -> bool:
        """Whether the search index cannot answer this clause alone: a term reads values
        notes inherit, a stats figure or a note's dates, all held by the note tree."""
        return any((self.has_stats_terms, self.has_value_terms, self.has_date_terms))

    def without_date_terms(self) -> SearchClause:
        """This clause with its date terms left out."""
        return SearchClause(
            required_tags=self.required_tags, forbidden_tags=self.forbidden_tags,
            required_text=self.required_text, forbidden_text=self.forbidden_text,
            required_properties=tuple(condition for condition in self.required_properties if not condition.is_note_date),
            forbidden_properties=tuple(condition for condition in self.forbidden_properties if not condition.is_note_date),
        )

    def without_stats_terms(self) -> SearchClause:
        """This clause with its stats terms left out: what the search index answers alone."""
        return SearchClause(
            required_tags=self.required_tags, forbidden_tags=self.forbidden_tags,
            required_text=self.required_text, forbidden_text=self.forbidden_text,
            required_properties=tuple(condition for condition in self.required_properties if not condition.is_stats),
            forbidden_properties=tuple(condition for condition in self.forbidden_properties if not condition.is_stats),
        )


@dataclass(frozen=True, slots=True)
class ParsedSearchQuery:
    clauses: Tuple[SearchClause, ...]

    @property
    def first_clause(self) -> SearchClause:
        if len(self.clauses) == 0:
            raise RuntimeError("ParsedSearchQuery must contain at least one clause")
        return self.clauses[0]


def _build_clause(
    *,
    required_tags: Set[str],
    forbidden_tags: Set[str],
    required_text: List[str],
    forbidden_text: List[str],
    required_properties: List[PropertyCondition],
    forbidden_properties: List[PropertyCondition],
) -> SearchClause:
    return SearchClause(
        required_tags=frozenset(required_tags),
        forbidden_tags=frozenset(forbidden_tags),
        required_text=tuple(required_text),
        forbidden_text=tuple(forbidden_text),
        required_properties=tuple(required_properties),
        forbidden_properties=tuple(forbidden_properties),
    )


def parse_search_query(normalized_text: str) -> ParsedSearchQuery:
    if not isinstance(normalized_text, str):
        raise TypeError(f"search query must be a string, got {type(normalized_text)}")

    # One Unicode form, as tags and note text are (app/services/tag_characters.py).
    text = normalize_text(normalized_text).strip()
    if text == "":
        return ParsedSearchQuery(
            clauses=(
                SearchClause(
                    required_tags=frozenset(),
                    forbidden_tags=frozenset(),
                    required_text=(),
                    forbidden_text=(),
                    required_properties=(),
                    forbidden_properties=(),
                ),
            ),
        )

    clauses: List[SearchClause] = []
    required_tags: Set[str] = set()
    forbidden_tags: Set[str] = set()
    required_text: List[str] = []
    forbidden_text: List[str] = []
    required_properties: List[PropertyCondition] = []
    forbidden_properties: List[PropertyCondition] = []
    clause_term_count = 0

    index = 0
    while index < len(text):
        while index < len(text) and text[index].isspace():
            index += 1
        if index >= len(text):
            break

        prefix: Optional[str] = None
        if text[index] in ("+", "-"):
            prefix = text[index]
            index += 1
            if index >= len(text) or text[index].isspace():
                # Shown to the user: say how to fix it. ("- tag" stays invalid.)
                raise InputRejected(
                    "In a search, + or - must be directly followed by the tag or quoted text, "
                    "with no space (for example -tag)"
                )

        # `/*help*/`: a tag bar's comment (no tag starts with /), its spaces kept; one not yet
        # closed searches as typed, closed (docs/ui/search-semantics.md, Comment Terms).
        if text.startswith(COMMENT_TERM_OPEN, index):
            if prefix == "+":
                prefix = None
            inner_start = index + len(COMMENT_TERM_OPEN)
            inner_end = text.find(COMMENT_TERM_CLOSE, inner_start)
            comment_end = inner_end + len(COMMENT_TERM_CLOSE)
            if inner_end == NOT_FOUND:
                inner_end = len(text)
                comment_end = len(text)
            words = _WHITESPACE_RE.sub(" ", text[inner_start:inner_end]).strip()
            if words == "":
                raise InputRejected("Put the comment's words between /* and */ (for example /*help*/)")
            if prefix == "-":
                forbidden_text.append(comment_term(words))
            else:
                required_text.append(comment_term(words))
            clause_term_count += 1
            index = comment_end
            continue

        if text[index] in ('"', "'"):
            quote_char = text[index]
            if prefix == "+":
                prefix = None
            if prefix not in (None, "-"):
                raise InputRejected(f"Invalid prefix {prefix!r} for quoted term")
            index += 1

            normalized_inner, next_index = _read_quoted_inner(text, index, quote_char)
            if next_index is None:
                raise InputRejected(f"Unclosed quote {quote_char!r} in search query")
            if normalized_inner == "":
                raise InputRejected("Empty quoted text term in search query")

            phrase = _normalize_phrase(_unescape_quoted_inner(normalized_inner, quote_char))
            if phrase == "":
                raise InputRejected("Empty quoted text term in search query")
            if prefix == "-":
                forbidden_text.append(phrase)
            else:
                required_text.append(phrase)
            clause_term_count += 1
            index = next_index
            continue

        start = index
        # A quoted value (author="Ursula Le Guin") keeps its spaces.
        index = token_end(text, index)
        token = text[start:index]
        if token == "":
            raise InputRejected("Empty tag term in search query")

        if token == "OR":
            if prefix is not None:
                raise InputRejected("OR is reserved and cannot be used as a tag")
            if clause_term_count == 0:
                raise InputRejected("OR requires a term before it")
            clauses.append(
                _build_clause(
                    required_tags=required_tags,
                    forbidden_tags=forbidden_tags,
                    required_text=required_text,
                    forbidden_text=forbidden_text,
                    required_properties=required_properties,
                    forbidden_properties=forbidden_properties,
                )
            )
            required_tags = set()
            forbidden_tags = set()
            required_text = []
            forbidden_text = []
            required_properties = []
            forbidden_properties = []
            clause_term_count = 0
            continue

        if is_note_date_term(token) or is_stats_term(token) or is_property_term(token) or is_tagless_property_term(token):
            if is_note_date_term(token):
                condition = parse_note_date_term(token)
            elif is_stats_term(token):
                condition = parse_stats_term(token)
            elif is_tagless_property_term(token):
                condition = parse_tagless_property_term(token)
            else:
                condition = parse_property_term(token)
            if prefix == "-":
                forbidden_properties.append(condition)
            else:
                required_properties.append(condition)
            clause_term_count += 1
            continue

        if is_wildcard_term(token) and token.strip(WILDCARD) == "":
            raise InputRejected("Put letters with the * (for example *burger*): a * alone would find every tag")
        if prefix == "-":
            forbidden_tags.add(token)
        else:
            required_tags.add(token)
        clause_term_count += 1

    if clause_term_count == 0:
        raise InputRejected("OR requires a term after it")
    clauses.append(
        _build_clause(
            required_tags=required_tags,
            forbidden_tags=forbidden_tags,
            required_text=required_text,
            forbidden_text=forbidden_text,
            required_properties=required_properties,
            forbidden_properties=forbidden_properties,
        )
    )
    return ParsedSearchQuery(clauses=tuple(clauses))


# In a tag term, any letters, none included (docs/ui/search-semantics.md, Wildcards): *burger*
# finds cheeseburger. No tag holds one, so a term with a star is never a tag itself: it stays
# among a clause's tag terms, and whatever gives a note a search's tags leaves it out.
WILDCARD = "*"
# A search holds a few wildcard terms, asked again at every keystroke and refresh.
_WILDCARD_PATTERNS_KEPT = 256


def is_wildcard_term(term: str) -> bool:
    return WILDCARD in term


@lru_cache(maxsize=_WILDCARD_PATTERNS_KEPT)
def _wildcard_pattern(term_casefold: str) -> re.Pattern[str]:
    return re.compile(".*".join(re.escape(part) for part in term_casefold.split(WILDCARD)))


def wildcard_matches(term: str, tag: str) -> bool:
    """Whether a tag (its value included, meal=hamburger) is one the wildcard term stands for,
    capitals ignored."""
    assert is_wildcard_term(term), "only a term with a star is matched this way"
    return _wildcard_pattern(term.casefold()).fullmatch(tag.casefold()) is not None


def tags_named(terms: Iterable[str]) -> List[str]:
    """The terms that name a tag: every one but the wildcards."""
    return [term for term in terms if not is_wildcard_term(term)]


def tags_excluded_by_search(search: str) -> FrozenSet[str]:
    """The tags (casefolded) a search leaves out whichever of its OR parts a note matches
    (`ML3 -journal` gives `journal`): a note given one of them leaves the search's list."""
    parsed = parse_search_query(search)
    excluded = {tag.casefold() for tag in tags_named(parsed.first_clause.forbidden_tags)}
    for clause in parsed.clauses:
        excluded &= {tag.casefold() for tag in tags_named(clause.forbidden_tags)}
    return frozenset(excluded)


def search_highlight_phrases(parsed: ParsedSearchQuery) -> Tuple[str, ...]:
    """The quoted phrases a matching note contains, from every OR clause, each once and
    as the search reads them (an edge space limits a match to a word edge there): what
    the notes list highlights. Excluded phrases and tags never show, so never appear."""
    phrases: List[str] = []
    for clause in parsed.clauses:
        for phrase in clause.required_text:
            # A comment term is found in the tag bar, never in the note's text.
            if is_comment_term(phrase):
                continue
            if phrase not in phrases:
                phrases.append(phrase)
    return tuple(phrases)


def format_search_query(parsed: ParsedSearchQuery) -> str:
    """A search that parses back to `parsed`: each clause's required tags, then its
    excluded tags (-tag), then its quoted phrases, then its excluded phrases, with
    OR between clauses. Tags are sorted (a clause keeps them as a set)."""
    clauses_text = []
    for clause in parsed.clauses:
        terms = [format_search_term(tag, is_phrase=False, is_excluded=False) for tag in sorted(clause.required_tags)]
        terms += [format_search_term(tag, is_phrase=False, is_excluded=True) for tag in sorted(clause.forbidden_tags)]
        terms += [format_search_term(phrase, is_phrase=True, is_excluded=False) for phrase in clause.required_text]
        terms += [format_search_term(phrase, is_phrase=True, is_excluded=True) for phrase in clause.forbidden_text]
        terms += [condition.format() for condition in clause.required_properties]
        terms += [f"-{condition.format()}" for condition in clause.forbidden_properties]
        clauses_text.append(" ".join(terms))
    return " OR ".join(clauses_text)


def format_search_term(term: str, *, is_phrase: bool, is_excluded: bool) -> str:
    """One search term as typed: a tag as is, a phrase in double quotes with the
    backslash escapes the parser reads, and a leading - when it is excluded."""
    text = term
    if is_phrase and not is_comment_term(term):
        escaped = term.replace("\\", "\\\\").replace('"', '\\"')
        text = f'"{escaped}"'
    if is_excluded:
        return f"-{text}"
    return text


_WHITESPACE_RE = re.compile(r"\s+")
NOT_FOUND = -1
# A comment term, `/*help*/`: kept with the quoted phrases, matched only against the tag-bar
# comments of each note (search_index.SearchIndex._text_term_matches_locked).
COMMENT_TERM_OPEN = "/*"
COMMENT_TERM_CLOSE = "*/"


def comment_term(words: str) -> str:
    """The comment term for a comment's words (`help` gives `/*help*/`)."""
    if words == "" or words != words.strip():
        raise ValueError(f"a comment term needs words with no space around them: {words!r}")
    return f"{COMMENT_TERM_OPEN}{words}{COMMENT_TERM_CLOSE}"


def is_comment_term(phrase: str) -> bool:
    """Whether a clause's text term is a comment term rather than quoted text."""
    return phrase.startswith(COMMENT_TERM_OPEN) and phrase.endswith(COMMENT_TERM_CLOSE)


def comment_term_words(phrase: str) -> str:
    """A comment term's words (`/*help me*/` gives `help me`)."""
    assert is_comment_term(phrase), phrase
    return phrase[len(COMMENT_TERM_OPEN):-len(COMMENT_TERM_CLOSE)]


# A backslash and the character it escapes.
_ESCAPE_SEQUENCE_LENGTH = 2


def _normalize_phrase(text: str) -> str:
    """Runs of whitespace become one space. One space at an edge is kept: it marks
    a word boundary there ("fat " does not match "father")."""
    normalized = _WHITESPACE_RE.sub(" ", text)
    if normalized.strip() == "":
        return ""
    return normalized


def _read_quoted_inner(text: str, start_index: int, quote_char: str) -> tuple[str, Optional[int]]:
    index = start_index
    normalized_inner = ""
    while index < len(text):
        char = text[index]
        if char == quote_char:
            return normalized_inner, index + 1
        if char == "\\":
            if index + 1 < len(text):
                next_char = text[index + 1]
                if next_char == quote_char or next_char == "\\":
                    normalized_inner += f"\\{next_char}"
                    index += _ESCAPE_SEQUENCE_LENGTH
                    continue
            normalized_inner += char
            index += 1
            continue
        normalized_inner += char
        index += 1
    return normalized_inner, None


def _unescape_quoted_inner(normalized_inner: str, quote_char: str) -> str:
    output = ""
    index = 0
    while index < len(normalized_inner):
        char = normalized_inner[index]
        if char != "\\":
            output += char
            index += 1
            continue
        if index + 1 < len(normalized_inner):
            next_char = normalized_inner[index + 1]
            if next_char == quote_char or next_char == "\\":
                output += next_char
                index += _ESCAPE_SEQUENCE_LENGTH
                continue
        output += char
        index += 1
    return output
