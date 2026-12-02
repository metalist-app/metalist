"""The tags written in Markdown text as `#tag` (docs/ready-to-build/obsidian-mapping.md, G1
to G6), as Obsidian reads them."""

from __future__ import annotations

import pytest

from app.services.markdown_inline_tags import inline_tag_names


@pytest.mark.parametrize(
    ("markdown", "names"),
    [
        ("Talked to Ada #meeting about the trip.", ["meeting"]),
        ("#meeting at the start", ["meeting"]),
        ("Two here: #one and #two", ["one", "two"]),
        ("Ends a sentence #meeting. And #budget, too", ["meeting", "budget"]),
        ("Nested #inbox/to-read stays whole", ["inbox/to-read"]),
        ("A year is no tag #1984 but #y1984 and #2024-plan are", ["y1984", "2024-plan"]),
        ("Other scripts and emoji: #café #日本語 #🔥", ["café", "日本語", "🔥"]),
        ("The same tag twice #Meeting then #meeting", ["Meeting"]),
        ("A trailing slash goes: #inbox/ next", ["inbox"]),
        ("# A heading is no tag", []),
        ("## A heading with #one tag", ["one"]),
        ("Inside a word a#b, a URL https://example.com/#top or [a link](#section)", []),
        ("Escaped \\#no and a lone # sign", []),
        ("In a span `#code` only #real counts", ["real"]),
        ("```\n#in-a-fence\n```\n#after", ["after"]),
        ("- item\n    ```python\n    #a comment\n    ```\n- #listed", ["listed"]),
        ("~~~\n#tilde\n~~~", []),
        ("$$\n#math\n$$\n$$ #one-line $$\n#after", ["after"]),
        ("Line one #a\nLine two #b", ["a", "b"]),
        ("A tab\t#tabbed", ["tabbed"]),
    ],
    ids=[
        "in-a-sentence", "at-the-start", "two", "before-punctuation", "nested", "digits", "unicode", "case", "trailing-slash",
        "heading", "heading-with-a-tag", "inside-a-word-or-link", "escaped", "code-span", "fence", "indented-fence", "tilde-fence",
        "math", "lines", "after-a-tab",
    ],
)
def test_the_tags_written_in_markdown(markdown: str, names: list[str]) -> None:
    assert inline_tag_names(markdown) == names
