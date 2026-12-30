"""A password put in a note being edited is hidden by the note closing right after, so the page
must know which text the server draws as dots (password-insert-plan.js; docs/ui/content-
formatting.md, "A password in a note's text"). The page's own reading of a note's password regions
is checked against the same cases in password_insert_plan.test.mjs."""

from __future__ import annotations

import html
import json
from pathlib import Path
import re

import pytest

from app.services.content_formatting import (
    CREDENTIAL_MASK, CredentialDisplay, format_note_content_for_view, list_known_meta_tag_terms, scoped_password_regions,
)

_ROOT = Path(__file__).parents[2]
_CASES = json.loads((_ROOT / "tests/fixtures/password_regions.json").read_text(encoding="utf-8"))
_PLAN_MODULE = _ROOT / "app/static/js/modules/mode-manager/services/password-insert-plan.js"
_ONE_PIECE_RE = re.compile(r"DRAWN_AS_ONE_PIECE = Object\.freeze\(\[(?P<tags>[^\]]*)\]\)")
_COPY_VALUE_RE = re.compile(r'data-copy-value="([^"]*)"')
_PASSWORD = "hunter2xyz"


def _drawn(text: str, tags: str) -> str:
    return format_note_content_for_view(
        content_html=html.escape(text, quote=False), tags=tags, credentials=CredentialDisplay.DOTS,
    )


@pytest.mark.parametrize("case", _CASES, ids=lambda case: case["text"])
def test_a_password_region_is_drawn_as_dots_and_copies_its_password(case) -> None:
    assert [region.value for region in scoped_password_regions(case["text"], case["tags"])] == case["passwords"]
    drawn = _drawn(case["text"], case["tags"])
    assert [html.unescape(value) for value in _COPY_VALUE_RE.findall(drawn)] == case["passwords"]
    assert drawn.count(CREDENTIAL_MASK) == len(case["passwords"])


def test_the_page_refuses_a_password_inside_every_format_that_would_show_it() -> None:
    """A format drawn as one piece leaves the brackets inside it as text. The page's list of those
    formats is exactly the server's: one missing there would show a password on closing the note."""
    match = _ONE_PIECE_RE.search(_PLAN_MODULE.read_text(encoding="utf-8"))
    assert match is not None
    listed = set(re.findall(r"'([^']+)'", match.group("tags")))
    showing = {
        tag.casefold() for tag in list_known_meta_tag_terms()
        if tag.casefold() != "@password" and _PASSWORD in _drawn(f"x [a {{{_PASSWORD}}} b] y", f"[{tag}] {{@password}}").replace(f'"{_PASSWORD}"', "")
    }
    assert showing == listed


def test_every_format_of_a_whole_note_hides_a_password_region_in_it() -> None:
    for tag in list_known_meta_tag_terms():
        drawn = _drawn(f"x {{{_PASSWORD}}} y", f"{tag} {{@password}}")
        assert _PASSWORD not in re.sub(r"<[^>]*>", "", drawn), tag
