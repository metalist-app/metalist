"""A Logseq journal day (docs/ready-to-build/import-export-launch.md §3: "journals/ → root
notes titled and dated by day"): its day from its file's name, and its title as the graph shows
it, both in the formats the graph's `logseq/config.edn` sets (Logseq's defaults otherwise), so
links to a day (`[[Jan 15th, 2024]]`) find it."""

from __future__ import annotations

import re
from dataclasses import dataclass
from datetime import date
from typing import List, Tuple

# Logseq's defaults (config.edn's :journal/page-title-format and :journal/file-name-format).
DEFAULT_TITLE_FORMAT = "MMM do, yyyy"
DEFAULT_FILE_NAME_FORMAT = "yyyy_MM_dd"
_TITLE_FORMAT_KEY = ":journal/page-title-format"
_FILE_NAME_FORMAT_KEY = ":journal/file-name-format"
_EDN_STRING_AFTER = r"\s+\"(?P<value>[^\"]*)\""

_MONTH_NAMES = (
    "January", "February", "March", "April", "May", "June", "July", "August", "September", "October",
    "November", "December",
)
_WEEKDAY_NAMES = ("Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday")
_SHORT_NAME_LENGTH = 3
_TWO_DIGITS = 2
_CENTURY = 100
# A day's ordinal suffix by its last digit (1st, 2nd, 3rd, 4th…), and "th" for 10th to 19th.
_SUFFIX_BY_LAST_DIGIT = ("th", "st", "nd", "rd", "th", "th", "th", "th", "th", "th")
_TEENS_SUFFIX = "th"
_TENS_OF_TEENS = 1
_DECIMAL_BASE = 10
_QUOTE = "'"

# date-fns tokens, the longest first so `MMMM` is not read as `MM` twice.
_TOKENS = ("EEEE", "EEE", "EE", "E", "MMMM", "MMM", "MM", "M", "yyyy", "yy", "do", "dd", "d")
_TOKEN_RE = re.compile("|".join(_TOKENS))
# The tokens a file name holds: numbers only.
_NUMBER_PATTERNS = {"yyyy": r"(?P<year>\d{4})", "MM": r"(?P<month>\d{2})", "M": r"(?P<month>\d{1,2})",
                    "dd": r"(?P<day>\d{2})", "d": r"(?P<day>\d{1,2})"}


@dataclass(frozen=True)
class JournalFormats:
    title_format: str
    file_name_format: str


def journal_formats(config_text: str) -> JournalFormats:
    """The graph's formats from config.edn's text ('' when it has none), each Logseq's default
    when not set."""
    return JournalFormats(
        title_format=_edn_string(config_text, _TITLE_FORMAT_KEY, DEFAULT_TITLE_FORMAT),
        file_name_format=_edn_string(config_text, _FILE_NAME_FORMAT_KEY, DEFAULT_FILE_NAME_FORMAT),
    )


def _edn_string(config_text: str, key: str, default: str) -> str:
    found = re.search(re.escape(key) + _EDN_STRING_AFTER, config_text)
    if found is None or found.group("value").strip() == "":
        return default
    return found.group("value")


def journal_day(file_stem: str, formats: JournalFormats) -> date | None:
    """The day a journal file's name says, or None when it is no day in the graph's format."""
    pattern = _file_name_pattern(formats.file_name_format)
    if pattern is None:
        return None
    found = pattern.fullmatch(file_stem)
    if found is None:
        return None
    year, month, day = int(found.group("year")), int(found.group("month")), int(found.group("day"))
    if not 1 <= month <= len(_MONTH_NAMES):
        return None
    if not _is_day_of(year, month, day):
        return None
    return date(year, month, day)


def _is_day_of(year: int, month: int, day: int) -> bool:
    following = date(year + month // len(_MONTH_NAMES), month % len(_MONTH_NAMES) + 1, 1)
    days_in_month = (following - date(year, month, 1)).days
    return 1 <= day <= days_in_month


def _file_name_pattern(file_name_format: str) -> re.Pattern[str] | None:
    """A file name in file_name_format as a pattern; None for a format that is not a year,
    a month and a day in numbers."""
    parts: List[str] = []
    for kind, text in _format_parts(file_name_format):
        if kind == "literal":
            parts.append(re.escape(text))
            continue
        if text not in _NUMBER_PATTERNS:
            return None
        parts.append(_NUMBER_PATTERNS[text])
    pattern = "".join(parts)
    if any(f"(?P<{name}>" not in pattern for name in ("year", "month", "day")):
        return None
    return re.compile(pattern)


def journal_title(day: date, formats: JournalFormats) -> str:
    """day as the graph titles it ("Jan 15th, 2024" by default)."""
    return "".join(_formatted(kind, text, day) for kind, text in _format_parts(formats.title_format))


def _formatted(kind: str, text: str, day: date) -> str:
    if kind == "literal":
        return text
    month_name = _MONTH_NAMES[day.month - 1]
    weekday_name = _WEEKDAY_NAMES[day.weekday()]
    values = {
        "yyyy": f"{day.year:04d}", "yy": f"{day.year % _CENTURY:02d}",
        "MMMM": month_name, "MMM": month_name[:_SHORT_NAME_LENGTH],
        "MM": f"{day.month:0{_TWO_DIGITS}d}", "M": str(day.month),
        "dd": f"{day.day:0{_TWO_DIGITS}d}", "d": str(day.day), "do": _ordinal(day.day),
        "EEEE": weekday_name, "EEE": weekday_name[:_SHORT_NAME_LENGTH],
        "EE": weekday_name[:_SHORT_NAME_LENGTH], "E": weekday_name[:_SHORT_NAME_LENGTH],
    }
    return values[text]


def _ordinal(number: int) -> str:
    if (number // _DECIMAL_BASE) % _DECIMAL_BASE == _TENS_OF_TEENS:
        return f"{number}{_TEENS_SUFFIX}"
    return f"{number}{_SUFFIX_BY_LAST_DIGIT[number % _DECIMAL_BASE]}"


def _format_parts(date_format: str) -> List[Tuple[str, str]]:
    """date_format as its tokens and its literal text ('quoted' text is literal)."""
    parts: List[Tuple[str, str]] = []
    position = 0
    while position < len(date_format):
        if date_format[position] == _QUOTE:
            end = date_format.find(_QUOTE, position + 1)
            if end == -1:
                end = len(date_format)
            parts.append(("literal", date_format[position + 1:end]))
            position = end + 1
            continue
        token = _TOKEN_RE.match(date_format, position)
        if token is not None:
            parts.append(("token", token.group(0)))
            position = token.end()
            continue
        parts.append(("literal", date_format[position]))
        position += 1
    return parts
