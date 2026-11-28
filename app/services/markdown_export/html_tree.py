"""A note as MetaList draws it, read into a small tree: elements with their attributes and
children, text as strings. The drawing is the server's own, already sanitized, so the tree
follows its tags as written (no browser repair rules)."""

from __future__ import annotations

from dataclasses import dataclass
from html.parser import HTMLParser

# Elements that never have content, so never a closing tag.
_VOID_TAGS = frozenset({"area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "wbr"})
ROOT_TAG = "#root"
_CLASS_ATTRIBUTE = "class"


@dataclass(slots=True)
class Element:
    tag: str
    attrs: dict[str, str]
    children: list[Element | str]

    def classes(self) -> frozenset[str]:
        if _CLASS_ATTRIBUTE not in self.attrs:
            return frozenset()
        return frozenset(self.attrs[_CLASS_ATTRIBUTE].split())

    def has_class(self, name: str) -> bool:
        return name in self.classes()

    def elements(self) -> list[Element]:
        return [child for child in self.children if isinstance(child, Element)]

    def text(self) -> str:
        """All the text inside, as written."""
        parts = []
        for child in self.children:
            if isinstance(child, Element):
                parts.append(child.text())
            else:
                parts.append(child)
        return "".join(parts)

    def find(self, class_name: str) -> Element | None:
        """The first element inside with the class, in document order."""
        for child in self.elements():
            if child.has_class(class_name):
                return child
            found = child.find(class_name)
            if found is not None:
                return found
        return None


class _TreeBuilder(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.root = Element(tag=ROOT_TAG, attrs={}, children=[])
        self._open = [self.root]

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        element = self._add(tag, attrs)
        if element.tag not in _VOID_TAGS:
            self._open.append(element)

    def handle_startendtag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        self._add(tag, attrs)

    def handle_endtag(self, tag: str) -> None:
        name = tag.lower()
        # A closing tag with no open element of its name is ignored.
        for index in range(len(self._open) - 1, 0, -1):
            if self._open[index].tag == name:
                del self._open[index:]
                return

    def handle_data(self, data: str) -> None:
        if data != "":
            self._open[-1].children.append(data)

    def _add(self, tag: str, attrs: list[tuple[str, str | None]]) -> Element:
        values = {}
        for name, value in attrs:
            # An attribute without a value (hidden, disabled) is present, with no text.
            text = ""
            if value is not None:
                text = value
            if name not in values:
                values[name] = text
        element = Element(tag=tag.lower(), attrs=values, children=[])
        self._open[-1].children.append(element)
        return element


def parse_html(markup: str) -> Element:
    if not isinstance(markup, str):
        raise TypeError("HTML to read is a string")
    builder = _TreeBuilder()
    builder.feed(markup)
    builder.close()
    return builder.root
