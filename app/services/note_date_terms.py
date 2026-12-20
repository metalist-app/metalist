"""Date terms (docs/ui/search-semantics.md, Date Terms): a note's dates compared with a date,
in a search and on the left of a tag rule (docs/design/ontology-rules-v1.md).

    @datetime<2026-12-13   the date written on the note (note_datetime.py)
    @created>=2016         when the note was typed
    @updated<2026-01       when it was last saved

A note has its created and updated dates without any tag; one with no `@datetime` never
meets an `@datetime` term. Compared with a date that names no time, a note counts by its
day: `@created<=2026-12-13` keeps everything typed on the 13th. A month or a year alone is
its first day, as a tag's date value is (`2016` is 2016-01-01, so `>2016` starts on
2 January 2016). `=` takes one whole day. `@datetime=2026-10-24` stays the tag it has
always been: only `<`, `>`, `<=` and `>=` compare the written date.
"""

from __future__ import annotations

import operator as comparisons
import re
from dataclasses import dataclass
from datetime import date, datetime
from functools import lru_cache
from typing import Callable

from app.services.input_errors import InputRejected
from app.services.note_datetime import note_moment_of_tags
from app.services.tag_properties import (
    COMPARISON_OPERATORS, CREATED_TERM_TAG, DATETIME_TERM_TAG, IMPLICIT_PROPERTY, UPDATED_TERM_TAG,
    VALUE_TEMPORAL, PropertyCondition, parse_property_value,
)

_TERM_START_RE = re.compile(r"^(?P<tag>@(?:datetime|created|updated))(?P<rest>.*)$", re.IGNORECASE | re.DOTALL)
# What follows @created or @updated in a term, right or wrong (@created:on, @created?); a
# longer word (@created-by) is another tag.
_TERM_MARKS = frozenset("<>=:?")
# @datetime alone and @datetime=2026-10-24 are the tag; only < and > start a comparison.
_WRITTEN_DATE_TERM_MARKS = frozenset("<>")
_YEAR_RE = re.compile(r"^\d{4}$")
_ONE_DAY_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
# What separates a date from its time: 2026-12-13T10:30.
_TIME_MARK = "T"
_FIRST_MONTH = 1
_FIRST_DAY = 1
_EQUALS = "="
# The dates a search or a set of rules compares with: few, and each read many times.
_COMPARED_DATES_KEPT = 256
# A moment is compared with a moment, or a day with a day (a datetime is a date).
_COMPARISONS: dict[str, Callable[[date, date], bool]] = {
    ">=": comparisons.ge, "<=": comparisons.le, ">": comparisons.gt, "<": comparisons.lt, _EQUALS: comparisons.eq,
}
assert set(_COMPARISONS) == set(COMPARISON_OPERATORS), "every comparison a term can write"


@dataclass(frozen=True, slots=True)
class NoteDates:
    """One note's dates, each as a clock showed it (no zone): the viewer's for a search, the
    vault's for a rule. None for a date the note does not have."""

    # Its own @datetime; a date alone is the start of its day.
    written: datetime | None
    created: datetime | None
    updated: datetime | None


NO_NOTE_DATES = NoteDates(written=None, created=None, updated=None)
_DATE_OF_TERM: dict[str, Callable[[NoteDates], datetime | None]] = {
    DATETIME_TERM_TAG: lambda dates: dates.written,
    CREATED_TERM_TAG: lambda dates: dates.created,
    UPDATED_TERM_TAG: lambda dates: dates.updated,
}


@dataclass(frozen=True, slots=True)
class _ComparedDate:
    moment: datetime
    # 2026-12-13T10:30: compared to the moment; without a time, day against day.
    has_time: bool
    # 2026-12-13, not 2026-12 or 2026: what = takes.
    is_one_day: bool


def note_dates(
    *, tags: str, created_at: datetime | None, updated_at: datetime | None, on_clock: Callable[[datetime], datetime],
) -> NoteDates:
    """A note's dates from what is stored of it; on_clock places a stored time in a zone
    (viewer_time.in_viewer_zone for a search, vault_time_zone.in_vault_zone for a rule)."""
    return NoteDates(
        written=note_moment_of_tags(tags),
        created=_clock_reading(created_at, on_clock),
        updated=_clock_reading(updated_at, on_clock),
    )


def _clock_reading(moment: datetime | None, on_clock: Callable[[datetime], datetime]) -> datetime | None:
    if moment is None:
        return None
    return on_clock(moment).replace(tzinfo=None)


def is_note_date_term(token: str) -> bool:
    """Whether a search term or a rule's atom is about a date of the note, or tries to be
    (`@created`, refused by parse_note_date_term with how to write it)."""
    if not isinstance(token, str):
        raise TypeError(f"token must be a string, got {type(token)}")
    match = _TERM_START_RE.match(token)
    if match is None:
        return False
    rest = match["rest"]
    if match["tag"].casefold() == DATETIME_TERM_TAG:
        return rest != "" and rest[0] in _WRITTEN_DATE_TERM_MARKS
    # @created alone is a term too: one to finish.
    if rest == "":
        return True
    return rest[0] in _TERM_MARKS


def note_date_term_problem(token: str) -> str:
    """What is wrong with a date term, said so the user can fix it; "" for nothing."""
    match = _TERM_START_RE.match(token)
    if match is None or not is_note_date_term(token):
        raise ValueError(f"{token} is not a date term")
    tag = match["tag"].casefold()
    operator, value_text = _operator_and_value(match["rest"])
    wanted = None
    if operator != "":
        wanted = _compared_date(value_text)
    if wanted is None:
        return f"Compare {tag} with a date (for example {tag}>=2026-01)"
    if operator == _EQUALS and not wanted.is_one_day:
        return f"After =, write one whole day (for example {tag}=2026-12-13)"
    return ""


def parse_note_date_term(token: str) -> PropertyCondition:
    """`@created>=2016`, `@datetime<2026-12-13`, `@updated=2026-12-13`, or InputRejected
    saying how to write one."""
    problem = note_date_term_problem(token)
    if problem != "":
        raise InputRejected(problem)
    match = _TERM_START_RE.match(token)
    assert match is not None, "a date term starts with its tag"
    operator, value_text = _operator_and_value(match["rest"])
    return PropertyCondition(
        tag=match["tag"].casefold(), name=IMPLICIT_PROPERTY, operator=operator, value_text=value_text, chained=(),
    )


def _operator_and_value(rest: str) -> tuple[str, str]:
    """The comparison a term's tag is followed by and the date after it; ("", "") for none."""
    for operator in COMPARISON_OPERATORS:
        if rest.startswith(operator):
            return operator, rest[len(operator):]
    return "", ""


@lru_cache(maxsize=_COMPARED_DATES_KEPT)
def _compared_date(text: str) -> _ComparedDate | None:
    """The date a term compares with: 2016, 2016-01, 2016-01-05 or 2016-01-05T10:30; None
    for anything else."""
    if _YEAR_RE.match(text):
        year = int(text)
        if year < datetime.min.year:
            return None
        return _ComparedDate(moment=datetime(year, _FIRST_MONTH, _FIRST_DAY), has_time=False, is_one_day=False)
    if text == "":
        return None
    value = parse_property_value(text)
    if value.kind != VALUE_TEMPORAL:
        return None
    return _ComparedDate(
        moment=value.sort_key, has_time=_TIME_MARK in text, is_one_day=_ONE_DAY_RE.match(text) is not None,
    )


def note_date_meets(condition: PropertyCondition, dates: NoteDates) -> bool:
    """Whether one note's date meets a date term. A note without that date never does."""
    if not condition.is_note_date:
        raise ValueError(f"{condition.format()} is not a date term")
    moment = _DATE_OF_TERM[condition.key[0]](dates)
    if moment is None:
        return False
    wanted = _compared_date(condition.value_text)
    assert wanted is not None, "a parsed date term compares with a date"
    compare = _COMPARISONS[condition.operator]
    if wanted.has_time:
        return compare(moment, wanted.moment)
    return compare(moment.date(), wanted.moment.date())
