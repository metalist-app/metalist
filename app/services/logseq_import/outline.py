"""A Logseq page's outline (docs/ready-to-build/import-export-launch.md §3): its page
properties, then its blocks, each a bullet (`- `) with its text, its own `key:: value`
properties and the blocks indented under it, in order. A block's further lines are indented
past its bullet; a fenced code block in a block is its text, bullets inside it included."""

from __future__ import annotations

import re
from dataclasses import dataclass
from typing import List, Tuple

# A bullet: the block's indent, then "-" and its first line (empty for a block with none).
_BULLET_RE = re.compile(r"^(?P<indent>[\t ]*)-(?:[ \t](?P<text>.*))?$")
# A property line: `key:: value` (the key in Logseq's letters; the value may be empty).
_PROPERTY_RE = re.compile(r"^\s*(?P<key>[A-Za-z0-9_][A-Za-z0-9_\-.]*)::(?:[ \t]+(?P<value>.*?))?\s*$")
_FENCE_RE = re.compile(r"^\s*(?P<fence>`{3,}|~{3,})")
# A tab counts as this many spaces when two indents are compared.
_TAB_WIDTH = 4
# The text after a bullet starts this many columns past its dash ("- ").
_BULLET_WIDTH = 2


@dataclass(frozen=True)
class OutlineBlock:
    """One block: its text (lines joined, properties taken out), its properties in order, and
    its children."""

    text: str
    properties: Tuple[Tuple[str, str], ...]
    children: Tuple["OutlineBlock", ...]


@dataclass(frozen=True)
class PageOutline:
    properties: Tuple[Tuple[str, str], ...]
    blocks: Tuple[OutlineBlock, ...]


class _OpenBlock:
    def __init__(self, *, width: int, content_indent: str, first_line: str):
        self.width = width
        self.content_indent = content_indent
        self.lines: List[str] = [first_line]
        self.children: List[_OpenBlock] = []
        self.fence = ""

    def closed(self) -> OutlineBlock:
        text_lines, properties = _without_properties(self.lines)
        return OutlineBlock(
            text="\n".join(text_lines).strip("\n"), properties=tuple(properties),
            children=tuple(child.closed() for child in self.children),
        )


def parse_page(text: str) -> PageOutline:
    """text, a Logseq Markdown page, as its outline. Lines before the first bullet are the
    page's properties (and any text there, which comes in as a block of its own); a first block
    holding only properties is the page's properties too, as Logseq writes them."""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    preamble: List[str] = []
    top: List[_OpenBlock] = []
    stack: List[_OpenBlock] = []
    for line in lines:
        current_fence = ""
        if stack:
            current_fence = stack[-1].fence
        bullet = _BULLET_RE.match(line)
        if bullet is not None and current_fence == "":
            block = _OpenBlock(
                width=_width(bullet.group("indent")), content_indent=bullet.group("indent") + " " * _BULLET_WIDTH,
                first_line=_text_of(bullet.group("text")),
            )
            while stack and stack[-1].width >= block.width:
                stack.pop()
            if stack:
                stack[-1].children.append(block)
            else:
                top.append(block)
            stack.append(block)
            _follow_fence(block, block.lines[0])
            continue
        if not stack:
            preamble.append(line)
            continue
        block = stack[-1]
        continued = _without_indent(line, block.content_indent)
        block.lines.append(continued)
        _follow_fence(block, continued)
    preamble_lines, page_properties = _without_properties(preamble)
    blocks = [block.closed() for block in top]
    if not page_properties and blocks and blocks[0].text == "" and blocks[0].properties and not blocks[0].children:
        page_properties = list(blocks[0].properties)
        blocks = blocks[1:]
    preamble_text = "\n".join(preamble_lines).strip("\n")
    if preamble_text.strip() != "":
        blocks.insert(0, OutlineBlock(text=preamble_text, properties=(), children=()))
    return PageOutline(properties=tuple(page_properties), blocks=tuple(blocks))


def _text_of(text: str | None) -> str:
    if text is None:
        return ""
    return text


def _width(indent: str) -> int:
    return len(indent.expandtabs(_TAB_WIDTH))


def _without_indent(line: str, indent: str) -> str:
    """line without its block's indent; a line indented less keeps what is past its own indent."""
    if line.startswith(indent):
        return line[len(indent):]
    return line.lstrip(" \t")


def _follow_fence(block: _OpenBlock, line: str) -> None:
    """Whether block is inside a fenced code block after line: a fence opens one and the same
    fence closes it."""
    fence = _FENCE_RE.match(line)
    if fence is None:
        return
    mark = fence.group("fence")
    if block.fence == "":
        block.fence = mark[0] * len(mark)
        return
    if mark.startswith(block.fence):
        block.fence = ""


def _without_properties(lines: List[str]) -> Tuple[List[str], List[Tuple[str, str]]]:
    """lines without their `key:: value` lines (none inside a fence), and those properties."""
    kept: List[str] = []
    properties: List[Tuple[str, str]] = []
    fence = ""
    for line in lines:
        opened = _FENCE_RE.match(line)
        if opened is not None:
            mark = opened.group("fence")
            if fence == "":
                fence = mark[0] * len(mark)
            elif mark.startswith(fence):
                fence = ""
            kept.append(line)
            continue
        found = _PROPERTY_RE.match(line)
        if found is not None and fence == "":
            value = found.group("value")
            if value is None:
                value = ""
            properties.append((found.group("key").casefold(), value))
            continue
        kept.append(line)
    return kept, properties
