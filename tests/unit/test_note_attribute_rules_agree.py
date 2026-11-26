"""The server keeps of each attribute's value what the browser keeps.

What a note's HTML may hold is one list (app/static/note-html-policy.json), but the check of each
value is written twice: in the browser (note-html-sanitizer.js) and here
(app/security/note_html.py). What the browser keeps of each value is written in
fixtures/note-attribute-cases.json by tests/unit/note_attribute_rules_agree.test.mjs, which also
fails when the browser stops keeping it. Here each value goes through the whole server cleaning,
nh3 included, in an element of its tag.
"""

import json
from html import escape
from html.parser import HTMLParser
from pathlib import Path

from app.security.note_html import load_note_html_policy, sanitize_note_html

CASES_PATH = Path(__file__).resolve().parent / "fixtures" / "note-attribute-cases.json"
CASES = json.loads(CASES_PATH.read_text(encoding="utf-8"))

_VOID_TAGS = frozenset({"img"})
_TABLE_CELLS = frozenset({"td", "th"})
_STYLE = "style"
_MISSING_TAG = "the element itself was removed"


def _is_formula_part(tag: str) -> bool:
    return tag.startswith("m") and tag != "math" and tag in load_note_html_policy()["allowed_attributes"]


def _element(tag: str, attribute: str, value: str) -> str:
    """The value on an element of its tag, inside the parents the tag needs to survive parsing."""
    opening = f'<{tag} {attribute}="{escape(value, quote=True)}">'
    element = f"{opening}x</{tag}>"
    if tag in _VOID_TAGS:
        element = opening
    if tag in _TABLE_CELLS:
        return f"<table><tbody><tr>{element}</tr></tbody></table>"
    if tag == "li":
        return f"<ol>{element}</ol>"
    if tag == "summary":
        return f"<details>{element}</details>"
    if _is_formula_part(tag):
        return f"<math>{element}</math>"
    return element


class _FirstElement(HTMLParser):
    def __init__(self, tag: str, attribute: str) -> None:
        super().__init__()
        self._tag = tag
        self._attribute = attribute
        self.is_found = False
        self.value: str | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        if tag != self._tag or self.is_found:
            return
        self.is_found = True
        for name, value in attrs:
            if name == self._attribute:
                self.value = value


def _kept_by_server(tag: str, attribute: str, value: str) -> str | None:
    reader = _FirstElement(tag, attribute)
    reader.feed(sanitize_note_html(_element(tag, attribute, value)))
    if not reader.is_found:
        return _MISSING_TAG
    return reader.value


def _declarations(style: str) -> list[str]:
    """A style's declarations without their spacing: nh3 writes font-weight:bold."""
    return [part.replace(" ", "") for part in style.strip().strip(";").split(";")]


def test_the_cases_cover_every_attribute_a_note_may_hold() -> None:
    covered = {(tag, attribute) for tag, attribute, _value, _kept in CASES}
    for tag, attributes in load_note_html_policy()["allowed_attributes"].items():
        if tag == "*":
            continue
        for attribute in attributes:
            assert (tag, attribute) in covered, (tag, attribute)
    assert any(attribute == _STYLE for _tag, attribute in covered)


def test_the_server_keeps_what_the_browser_keeps() -> None:
    for tag, attribute, value, kept_by_browser in CASES:
        kept = _kept_by_server(tag, attribute, value)
        if attribute == _STYLE and kept is not None and kept_by_browser is not None:
            assert _declarations(kept) == _declarations(kept_by_browser), (tag, value)
            continue
        assert kept == kept_by_browser, (tag, attribute, value)
