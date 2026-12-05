"""The tags written in Markdown text as `#tag`, read as Obsidian reads them
(docs/ready-to-build/obsidian-mapping.md, G1 to G6): a `#` at the start of a line or after a
space, then letters, digits, `_`, `-`, `/` and any other character that is not punctuation or
a space, with at least one that is not a digit. Not in code (a fence, a code span) or `$$`
math, not a heading's marks (`# Title`), not inside a word or a URL (`a#b`, `page/#top`), and
not escaped (`\\#no`).

The import uses it to tag a note with what its text says (obsidian_import), and the Markdown
export to write such a tag once (markdown_export/document.py)."""

from __future__ import annotations

import re
from typing import List

_FENCE_RE = re.compile(r"^\s*(?P<mark>```|~~~)")
_MATH_FENCE = "$$"
_CODE_SPAN_RE = re.compile(r"(`+)(.+?)\1")
# What ends a tag: a space, ASCII punctuation other than _ - /, and Unicode's punctuation blocks.
_TAG_RE = re.compile(r"(?:(?<=\s)|^)#(?P<name>[^\s -⁯⸀-⹿'!\"#$%&()*+,.:;<=>?@^`{|}~\[\]\\]+)")
_NESTING = "/"


def inline_tag_names(markdown: str) -> List[str]:
    """The names of the tags written in markdown, in order, each as written and once (case
    aside)."""
    names: List[str] = []
    seen = set()
    for line in _lines_outside_blocks(markdown.split("\n")):
        for name in _names_in(_CODE_SPAN_RE.sub(" ", line)):
            if name.casefold() not in seen:
                seen.add(name.casefold())
                names.append(name)
    return names


def _lines_outside_blocks(lines: List[str]) -> List[str]:
    """lines without the ones inside a code fence or a `$$` math block."""
    outside: List[str] = []
    fence = ""
    for line in lines:
        stripped = line.strip()
        if fence != "":
            if stripped.startswith(fence):
                fence = ""
            continue
        opened = _FENCE_RE.match(line)
        if opened is not None:
            fence = opened.group("mark")
            continue
        if stripped.startswith(_MATH_FENCE):
            # `$$` alone opens a block that the next `$$` closes; `$$ … $$` is one line of math.
            if stripped == _MATH_FENCE:
                fence = _MATH_FENCE
            continue
        outside.append(line)
    return outside


def _names_in(text: str) -> List[str]:
    names: List[str] = []
    for found in _TAG_RE.finditer(text):
        name = found.group("name").rstrip(_NESTING)
        if name != "" and not all(character.isdigit() for character in name):
            names.append(name)
    return names
