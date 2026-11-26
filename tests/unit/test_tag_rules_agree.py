"""The server reads a note's saved tag text the way the browser does.

A note's tag text is read twice: in the browser (tag-syntax-service.js), which decides what is
saved and draws its pieces, and here (content_formatting.py, tag_properties.py), for search and
drawing. How the browser reads each text is written in fixtures/tag-rule-cases.json by
tests/unit/tag_rules_agree.test.mjs, which also fails when the browser stops reading it so.
"""

import json
from pathlib import Path

from app.services.content_formatting import (
    _tokenize_tag_bar,
    _tokenize_tag_bar_preserving_comments,
    _unwrap_tag_token,
)
from app.services.tag_properties import tag_part_of_token

CASES_PATH = Path(__file__).resolve().parent / "fixtures" / "tag-rule-cases.json"
CASES = json.loads(CASES_PATH.read_text(encoding="utf-8"))


def test_the_cases_are_the_browsers_readings() -> None:
    assert len(CASES) > 0
    for case in CASES:
        assert set(case) == {"typed", "saved", "pieces"}


def test_the_server_splits_saved_tag_text_into_the_browsers_pieces() -> None:
    for case in CASES:
        texts = [piece["text"] for piece in case["pieces"]]
        assert _tokenize_tag_bar_preserving_comments(case["saved"]) == texts, case["typed"]


def test_the_server_leaves_out_the_pieces_the_browser_calls_comments() -> None:
    for case in CASES:
        texts = [piece["text"] for piece in case["pieces"] if piece["kind"] != "comment"]
        assert _tokenize_tag_bar(case["saved"]) == texts, case["typed"]


def test_the_server_calls_a_piece_a_scope_where_the_browser_does() -> None:
    for case in CASES:
        for piece in case["pieces"]:
            _, wrapper = _unwrap_tag_token(piece["text"])
            assert (wrapper is not None) == (piece["kind"] == "scope"), (case["typed"], piece["text"])


def test_the_server_names_the_tag_the_browser_names() -> None:
    """jogging:miles=3 is jogging, on both sides."""
    for case in CASES:
        for piece in case["pieces"]:
            if piece["kind"] == "tag":
                assert tag_part_of_token(piece["text"]) == piece["tag"], (case["typed"], piece["text"])
