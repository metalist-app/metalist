"""The server agrees with the browser about every search.

The search rules exist twice: in the browser (search-syntax-service.js), which decides as each
key is typed what the box holds and what runs, and here (app/services/search_query.py). The
browser's verdict on each search is written in fixtures/search-rule-cases.json by
tests/unit/search_rules_agree.test.mjs, which also fails when the browser stops giving it.
"""

import json
from pathlib import Path

from app.services.search_query import parse_search_query

CASES_PATH = Path(__file__).resolve().parent / "fixtures" / "search-rule-cases.json"
CASES = json.loads(CASES_PATH.read_text(encoding="utf-8"))


def test_the_cases_are_the_browsers_verdicts() -> None:
    assert len(CASES) > 0
    for case in CASES:
        assert set(case) == {"typed", "complete", "closed", "runs", "warns"}


def test_the_server_accepts_what_the_browser_runs() -> None:
    """What runs while a search is typed (its finished terms) is a search the server parses."""
    for case in CASES:
        parse_search_query(case["runs"])


def test_the_server_accepts_a_search_the_browser_calls_complete() -> None:
    """A complete search runs with its open last quote closed, and means what its terms mean."""
    for case in CASES:
        if not case["complete"]:
            continue
        assert parse_search_query(case["closed"]) == parse_search_query(case["runs"]), case["typed"]

