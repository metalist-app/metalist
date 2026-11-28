"""One note written as standard Markdown (docs/design/markdown-export.md, "What each thing
becomes"). The HTML here is what MetaList's renderer draws; the last tests draw real notes."""
from __future__ import annotations

from types import SimpleNamespace

import pytest
from markdown_it import MarkdownIt

from app.services.credential_display import CredentialDisplay
from app.services.embedded_references import EmbedRenderContext, render_note_content_with_embeds
from app.services.markdown_export.note_markdown import (
    LOSS_COLOR, LOSS_FILE_LEFT_OUT, LOSS_IMAGE_LEFT_OUT, LOSS_NOT_CONVERTED, LOSS_LINK_OUTSIDE, LOSS_MISSING_NOTE, LOSS_SIZE, TASK_DONE, TASK_NONE,
    TASK_OPEN, AttachedFile, Conversion, Losses, NoteMarkdown, escape_line_start, escape_text, fenced_code, list_item,
    note_to_markdown,
)

INSIDE = "11111111-1111-1111-1111-111111111111"
OUTSIDE = "22222222-2222-2222-2222-222222222222"


def _conversion(*, copies_embeds: bool, keeps_files: bool, losses: Losses) -> Conversion:
    return Conversion(
        link_to_note=lambda note_id: "#note-1" if note_id == INSIDE else None,
        copies_embeds=copies_embeds,
        image_path=lambda source, alt: "attachments/image-1.png" if keeps_files else None,
        attached_file=lambda file_id: AttachedFile(path=f"attachments/{file_id}", is_picture=file_id.startswith("pic")) if keeps_files else None,
        footnote_label=lambda number: f"7-{number}",
        losses=losses,
    )


def _note(html: str) -> NoteMarkdown:
    return note_to_markdown(html, _conversion(copies_embeds=False, keeps_files=True, losses=Losses()))


def _text(html: str) -> str:
    return "\n\n".join(_note(html).texts())


def test_typed_lines_stay_lines_and_an_empty_line_starts_a_paragraph() -> None:
    assert _text("<div>first line</div><div>second line</div><div><br></div><div>after blank</div>") == (
        "first line\\\nsecond line\n\nafter blank")
    assert _text("<p>one</p><p>two<br>three</p>") == "one\n\ntwo\\\nthree"
    assert _note("").texts() == ()
    assert _note("<div><br></div>").texts() == ()


def test_basic_formatting_becomes_standard_marks() -> None:
    assert _text('<p>Plain <b>bold</b> <i>italic</i> <s>struck</s> <u>under</u> <code>co`de</code> x<sup>2</sup></p>') == (
        "Plain **bold** *italic* ~~struck~~ <u>under</u> ``co`de`` x<sup>2</sup>")
    # Marks hug their text, and nested ones nest.
    assert _text("<p>a<b> bold </b>b and <b>x <i>y</i> z</b></p>") == "a **bold** b and **x *y* z**"
    assert _text("<p><b></b>nothing bold</p>") == "nothing bold"


def test_styles_from_meta_tags() -> None:
    assert _text('<p>Some <span class="meta-scope meta-bold">bold words</span> and '
                 '<span class="meta-scope meta-box-inline meta-highlighter">marked</span> '
                 '<span class="meta-scope meta-italic meta-strikethrough">both</span></p>') == (
        "Some **bold words** and <mark>marked</mark> *~~both~~*")
    # A whole note's style marks each of its lines and paragraphs.
    assert _text('<span class="meta-global meta-bold"><p>one</p><div>two</div><div>three</div></span>') == (
        "**one**\n\n**two**\\\n**three**")
    assert _text('<p>run <span class="meta-scope meta-monospace">a_b * c</span></p>') == "run `a_b * c`"
    assert _text('<span class="meta-global meta-monospace"><div>x = 1</div><div>y = 2</div></span>') == "```\nx = 1\ny = 2\n```"
    assert _text('<span class="meta-global meta-quote"><p>A quoted note</p><p>more</p></span>') == "> A quoted note\n>\n> more"


def test_colors_fonts_and_sizes_are_left_out_and_counted() -> None:
    losses = Losses()
    note = note_to_markdown(
        '<span class="meta-global meta-monospace meta-red"><p>Red note</p></span>'
        '<div class="meta-global meta-box-block meta-size" style="--meta-size-factor:2"><p>Big</p></div>'
        '<p><span class="meta-scope meta-green">green</span></p>',
        _conversion(copies_embeds=False, keeps_files=True, losses=losses))
    assert note.texts() == ("`Red note`", "Big", "green")
    assert losses.counts == {LOSS_COLOR: 2, LOSS_SIZE: 1}


def test_text_that_markdown_would_read_as_marks_shows_as_typed() -> None:
    assert escape_text("2 * 3 = 6, a_b, _x_, [not a link](x), `tick`, $5, <b>, &amp;, ~~no~~, C:\\dir") == (
        "2 \\* 3 = 6, a_b, \\_x\\_, \\[not a link\\](x), \\`tick\\`, \\$5, \\<b>, \\&amp;, \\~\\~no\\~\\~, C:\\\\dir")
    assert escape_text("1 < 2 & 3 > 2") == "1 < 2 & 3 > 2"
    for typed, written in [
        ("1990. A great year", "1990\\. A great year"), ("1990) Another", "1990\\) Another"),
        ("# not a heading", "\\# not a heading"), ("###### six", "\\###### six"), ("#hashtag", "#hashtag"),
        ("> not a quote", "\\> not a quote"), (">tight", "\\>tight"),
        ("- not an item", "\\- not an item"), ("+ not an item", "\\+ not an item"), ("-5 degrees", "-5 degrees"),
        ("---", "\\---"), ("===", "\\==="), ("=", "\\="), ("ordinary", "ordinary"),
    ]:
        assert escape_line_start(typed) == written, typed
    assert _text("<div>Title</div><div>---</div><div>* starred</div><div>1. numbered</div>") == (
        "Title\\\n\\---\\\n\\* starred\\\n1\\. numbered")


def test_headings_rules_and_quotes() -> None:
    assert _text("<h2>Heading <b>two</b></h2><p>text</p><hr><blockquote>quoted<p>more</p></blockquote>") == (
        "## Heading **two**\n\ntext\n\n---\n\n> quoted\n>\n> more")


def test_links_and_pictures() -> None:
    assert _text('<p><a class="link-title" href="https://example.com/x" target="_blank">link text'
                 '<span class="link-title-domain"> · example.com</span></a> and '
                 '<a href="https://example.com/bare">https://example.com/bare</a> and '
                 '<a href="https://example.com/a b(c)">odd</a></p>') == (
        "[link text](https://example.com/x) and <https://example.com/bare> and [odd](https://example.com/a%20b%28c%29)")
    assert _text('<p>Pic <img src="data:image/png;base64,iVBORw0KGgo=" alt="tiny [1]"> and '
                 '<img src="https://example.com/a.png"></p>') == (
        "Pic ![tiny \\[1\\]](attachments/image-1.png) and ![](https://example.com/a.png)")
    assert _text('<div class="meta-email"><span class="meta-email-icon" role="img"><svg></svg></span>'
                 '<a class="meta-email-value" href="mailto:ada@example.com">ada@example.com</a></div>') == "<ada@example.com>"


def test_a_picture_is_left_out_and_counted_when_files_are_left_out() -> None:
    losses = Losses()
    note = note_to_markdown('<p>Pic <img src="data:image/png;base64,iVBORw0KGgo=" alt="tiny"> here</p>',
                            _conversion(copies_embeds=False, keeps_files=False, losses=losses))
    assert note.texts() == ("Pic here",)
    assert losses.counts == {LOSS_IMAGE_LEFT_OUT: 1}


def test_a_notes_own_lists_use_star_and_paren_so_they_never_read_as_notes() -> None:
    assert _text("<ul><li>one<ul><li>nested</li></ul></li><li>two</li></ul><ol><li>first</li><li>second</li></ol>") == (
        "* one\n    * nested\n* two\n\n1) first\n2) second")
    assert _text('<ol start="3"><li>three</li></ol>') == "3) three"
    assert _text("<ul><li><p>para one</p><p>para two</p></li></ul>") == "* para one\n\n    para two"
    assert list_item("100.", [("a hundred", False), ("* inside", True), ("after", False)]) == (
        "100. a hundred\n     * inside\n\n     after")


def test_tasks_in_a_markdown_note_and_task_notes() -> None:
    box = '<span class="meta-markdown-task-toggle" role="checkbox" aria-checked="{checked}" data-task-index="0"><svg></svg></span>'
    assert _text(f'<ul><li class="meta-markdown-task">{box.format(checked="false")}todo item</li>'
                 f'<li class="meta-markdown-task">{box.format(checked="true")}done item</li></ul>') == (
        "* [ ] todo item\n* [x] done item")
    todo = _note('<div class="meta-status meta-status-todo"><span class="meta-status-toggle" data-status="todo"><svg></svg></span>'
                 '<div class="meta-status-text"><p>Buy milk</p></div></div>')
    assert (todo.texts(), todo.task) == (("Buy milk",), TASK_OPEN)
    done = _note('<div class="meta-status meta-status-done"><span class="meta-status-toggle" data-status="done"><svg></svg></span>'
                 '<div class="meta-status-text"><p>Bought milk</p></div></div>')
    assert (done.texts(), done.task) == (("Bought milk",), TASK_DONE)
    assert _note("<p>plain</p>").task == TASK_NONE


def test_a_heading_note_says_so_and_a_heading_region_is_bold() -> None:
    note = _note('<span class="meta-global meta-heading"><p>A heading note</p></span>')
    assert (note.texts(), note.is_heading) == (("A heading note",), True)
    region = _note('<p>See <span class="meta-scope meta-heading">this</span></p>')
    assert (region.texts(), region.is_heading) == (("See **this**",), False)


def test_tables() -> None:
    assert _text("<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>x | y</td></tr><tr><td>only</td></tr></table>") == (
        "| A | B |\n| --- | --- |\n| 1 | x \\| y |\n| only |  |")
    assert _text('<div class="meta-csv"><div class="meta-csv-table-wrap"><table class="meta-csv-table"><tbody>'
                 "<tr><td>name</td><td>role</td></tr><tr><td>Ada</td><td>line one<br>line two</td></tr></tbody></table></div></div>") == (
        "| name | role |\n| --- | --- |\n| Ada | line one<br>line two |")


def test_code_json_shell_diff_and_mermaid_become_fences() -> None:
    assert _text('<div class="meta-code"><span class="meta-code-language">python</span><pre class="meta-code-pre">'
                 '<code class="meta-code-code"><span class="tok-k">def</span> f():\n    <span class="tok-k">return</span> 1</code></pre></div>') == (
        "```python\ndef f():\n    return 1\n```")
    assert _text('<div class="meta-json"><span class="meta-code-language">JSON</span><pre class="meta-json-pre">'
                 '<code class="meta-json-code"><span class="json-punct">{</span>\n  <span class="json-key">"a"</span>: 1\n}</code></pre></div>') == (
        '```json\n{\n  "a": 1\n}\n```')
    assert _text('<div class="meta-shell"><pre class="meta-shell-script"><code class="meta-shell-code">ls -la</code></pre>'
                 '<div class="meta-shell-output" aria-live="polite">old output</div></div>') == "```shell\nls -la\n```"
    assert _text('<div class="meta-diff"><pre class="meta-diff-pre"><code class="meta-diff-code">'
                 '<span class="meta-diff-line meta-diff-remove">- old\n</span><span class="meta-diff-line meta-diff-add">+ new\n</span></code></pre></div>') == (
        "```diff\n- old\n+ new\n```")
    assert _text('<div class="meta-mermaid"><pre class="meta-mermaid-source"><code class="language-mermaid">graph TD\n  A --&gt; B</code></pre></div>') == (
        "```mermaid\ngraph TD\n  A --> B\n```")
    assert _text("<pre>pre block\n  indented</pre>") == "```\npre block\n  indented\n```"
    # A fence is longer than any run of backticks in its code.
    assert fenced_code("md", "```\ninner\n```") == "````md\n```\ninner\n```\n````"


def test_formulas_keep_their_latex() -> None:
    assert _text('<p>Math <span class="meta-latex meta-latex-inline" data-latex-source="x^2"><math><mi>x</mi></math></span> '
                 'and <span class="meta-latex meta-latex-display" data-latex-source="a^2"><math></math></span></p>') == (
        "Math $x^2$ and $$a^2$$")
    assert _text('<div class="meta-latex meta-latex-display" data-latex-source="e^{i\\pi}+1=0"><math></math></div>') == (
        "$$\ne^{i\\pi}+1=0\n$$")


def test_footnotes_get_labels_of_their_own_and_go_to_the_documents_end() -> None:
    note = _note(
        '<div class="meta-footnotes-note"><p>Some text<sup class="ai-chat-citation-marker meta-footnote-marker">'
        '<button type="button" class="meta-footnote-link" data-footnote-number="1">[1]</button></sup>.</p>'
        '<section class="ai-chat-references meta-footnote-references"><div class="ai-chat-references-heading">References:</div>'
        '<ol><li data-footnote-reference="1" tabindex="-1"><span class="ai-chat-reference-number">[1]:</span>'
        '<div class="meta-footnote-body">The <b>note</b>.</div></li></ol></section></div>')
    assert note.texts() == ("Some text[^7-1].",)
    assert note.footnotes == (("7-1", ("The **note**.",)),)


def test_passwords_are_hidden_as_metalist_hides_them_unless_included() -> None:
    hidden = ('<div class="meta-credential meta-credential-password"><span class="meta-credential-icon" role="img"><svg></svg></span>'
              '<span class="meta-credential-value" data-redacted="true" data-copy-value="••••••••">••••••••</span></div>')
    assert _text(hidden) == "••••••••"
    shown = ('<p>The code is <span class="meta-credential meta-credential-password meta-credential-scoped">'
             '<span class="meta-credential-icon" role="img"><svg></svg></span>'
             '<span class="meta-credential-value" data-copy-value="s3*cret">s3*cret</span></span> ok</p>')
    assert _text(shown) == "The code is `s3*cret` ok"


def _link(note_id: str, text: str) -> str:
    return (f'<div class="note-reference-block note-reference-link-mode note-reference-note" data-ref-note-id="{note_id}" '
            f'data-ref-mode="link"><div class="note-reference-content"><span class="note-reference-link note-reference-link-static">{text}</span></div></div>')


EMBED = (f'<div class="note-reference-block note-reference-embed note-embed-block note-reference-note" data-ref-note-id="{INSIDE}" data-ref-mode="embed">'
         '<div class="note-reference-content"><div class="note-embed-node note-embed-root"><div class="note-embed-body">'
         '<div class="note-embed-content"><p>Target note first line</p><p>second</p></div><div class="note-embed-children">'
         '<div class="note-embed-node"><div class="note-embed-body"><div class="note-embed-content"><p>Child of target</p></div></div></div>'
         '</div></div></div></div></div>')


def test_a_link_to_a_note_in_the_export_jumps_to_it_and_one_outside_is_text() -> None:
    losses = Losses()
    note = note_to_markdown(
        f'<p>See {_link(INSIDE, "Target note")} and {_link(OUTSIDE, "Elsewhere")} and '
        '<div class="note-reference-block note-reference-link-mode" data-ref-note-id="x" data-ref-mode="link"><div class="note-reference-content">'
        '<div class="note-reference-marker note-embed-missing"><span class="note-embed-marker-text">Missing reference: x</span></div></div></div></p>',
        _conversion(copies_embeds=False, keeps_files=True, losses=losses))
    assert note.texts() == ("See [Target note](#note-1) and Elsewhere and (missing note)",)
    assert losses.counts == {LOSS_LINK_OUTSIDE: 1, LOSS_MISSING_NOTE: 1}


def test_an_embedded_note_that_starts_with_a_table_is_linked_by_a_plain_name() -> None:
    table = EMBED.replace("<p>Target note first line</p><p>second</p>", "<table><tr><th>Name</th></tr><tr><td>Ada</td></tr></table>")
    assert _text(f"<p>{table}</p>") == "[embedded note](#note-1)"


def test_an_embedded_note_is_a_link_or_a_copy_as_chosen() -> None:
    assert _text(f"<p>Before</p><p>{EMBED}</p><p>After</p>") == "Before\n\n[Target note first line](#note-1)\n\nAfter"
    copied = note_to_markdown(f"<p>Before</p><p>{EMBED}</p><p>After</p>",
                              _conversion(copies_embeds=True, keeps_files=True, losses=Losses()))
    assert copied.texts() == ("Before", "Target note first line", "second", "* Child of target", "After")


def _file(file_id: str, *, mode: str, inner: str) -> str:
    return (f'<div class="note-reference-block note-reference-file" data-ref-note-id="{file_id}" data-ref-mode="{mode}">'
            f'<div class="note-reference-content">{inner}</div></div>')


CARD = ('<div class="note-file-reference-link note-file-reference-link-static"><span class="note-file-reference-header">'
        '<span class="note-file-reference-badge">.PDF</span><span class="note-file-reference-title">report [v2].pdf</span></span></div>')
PICTURE = ('<div class="note-file-image-embed note-file-image-static"><div class="note-file-image-preview-frame">'
           '<img class="note-file-image-preview" src="data:image/png;base64,AAAA" alt="photo.png" /></div></div>')


def test_files_are_linked_by_name_and_pictures_shown() -> None:
    assert _text(f'<p>Read {_file("report.pdf", mode="link", inner=CARD)} and {_file("report.pdf", mode="embed", inner=CARD)}</p>') == (
        "Read [report \\[v2\\].pdf](attachments/report.pdf) and [report \\[v2\\].pdf](attachments/report.pdf)")
    assert _text(f'<p>{_file("pic.png", mode="embed", inner=PICTURE)}</p>') == "![photo.png](attachments/pic.png)"
    # A link to a picture stays a link.
    assert _text(f'<p>{_file("pic.png", mode="link", inner=CARD)}</p>') == "[report \\[v2\\].pdf](attachments/pic.png)"
    losses = Losses()
    left_out = note_to_markdown(f'<p>Read {_file("report.pdf", mode="link", inner=CARD)}</p>',
                                _conversion(copies_embeds=False, keeps_files=False, losses=losses))
    assert left_out.texts() == ("Read report \\[v2\\].pdf",)
    assert losses.counts == {LOSS_FILE_LEFT_OUT: 1}


def test_a_search_link_is_its_text_then_its_search() -> None:
    assert _text("<p>Current [[search:work -archive|Current work]] and [[search:recipes]] and ![[search:a `b`]]</p>") == (
        "Current Current work (search: `work -archive`) and recipes (search: `recipes`) and a \\`b\\` (search: `` a `b` ``)")
    # Not a search link: a blank search stays as typed.
    assert _text("<p>[[search:]]</p>") == "\\[\\[search:\\]\\]"


def test_a_chess_board_is_described_and_counted_as_not_converted() -> None:
    losses = Losses()
    note = note_to_markdown('<span class="meta-chess"><span class="meta-chess-board" title="Chess position, Black to move">'
                            '<span class="meta-chess-square"><span class="meta-chess-piece">♜</span></span></span></span>',
                            _conversion(copies_embeds=False, keeps_files=True, losses=losses))
    assert note.texts() == ("Chess position, Black to move",)
    assert losses.counts == {LOSS_NOT_CONVERTED: 1}


# --- Real notes, drawn by the renderer ---------------------------------------------------------

NOTES = {
    INSIDE: ("<p>Target note first line</p>", ""),
    "markdown": ("<div># Title</div><div><br></div><div>Some **bold** and a [link](https://example.com/a).</div><div><br></div>"
                 "<div>- [ ] todo item</div><div><br></div><div>| a | b |</div><div>| --- | --- |</div><div>| 1 | 2 |</div><div><br></div>"
                 "<div>```python</div><div>print(1)</div><div>```</div><div><br></div><div>Math $x^2$ and ==mark== and a footnote[^1].</div>"
                 "<div><br></div><div>[^1]: The note.</div>", "@markdown"),
    "scoped": ("<p>Some ((bold words)) and {{a footnote}} with x(((a^2)))</p>", "((@bold)) {{@footnote}} (((@LaTeX)))"),
    "links": (f"<p>See [[{INSIDE}]] and [[{INSIDE}|custom text]] and ![[{INSIDE}]]</p>", ""),
    "todo": ("<p>Buy milk</p>", "@todo"),
    "code": ("<div>def f():</div><div>    return 1</div>", "@code=python"),
    "password": ("<p>hunter2</p>", "@password"),
}


def _drawn(name: str, *, include_passwords: bool) -> NoteMarkdown:
    def get_note(note_id: str) -> SimpleNamespace:
        content, tags = NOTES[note_id]
        return SimpleNamespace(id=note_id, content=content, tags=tags, is_collapsed=False, parent_id=None)

    context = EmbedRenderContext(
        has_note=lambda note_id: note_id in NOTES, get_note=get_note, get_children=lambda note_id: [],
        has_file=lambda file_id: False, get_file=lambda file_id: None, is_property_used=lambda name: False,
        is_shown_in_gallery=lambda gallery_note_id, note_id: True, static_collapse_arrows=False,
    )
    content, tags = NOTES[name]
    credentials = CredentialDisplay.HIDDEN
    if include_passwords:
        credentials = CredentialDisplay.SHOWN
    rendered = render_note_content_with_embeds(note_id=name, content_html=content, tags=tags, context=context,
                                               static_export=True, credentials=credentials)
    return note_to_markdown(rendered, _conversion(copies_embeds=False, keeps_files=True, losses=Losses()))


def test_a_markdown_note_comes_out_as_markdown_again() -> None:
    note = _drawn("markdown", include_passwords=False)
    assert note.texts() == (
        "# Title", "Some **bold** and a [link](https://example.com/a).", "* [ ] todo item",
        "| a | b |\n| --- | --- |\n| 1 | 2 |", "```python\nprint(1)\n```",
        "Math $x^2$ and <mark>mark</mark> and a footnote[^7-1].",
    )
    assert note.footnotes == (("7-1", ("The note.",)),)


def test_scoped_regions_links_tasks_and_code_as_the_renderer_draws_them() -> None:
    scoped = _drawn("scoped", include_passwords=False)
    assert scoped.texts() == ("Some **bold words** and[^7-1] with x$$a^2$$",)
    assert scoped.footnotes == (("7-1", ("a footnote",)),)
    assert _drawn("links", include_passwords=False).texts() == (
        "See [Target note first line](#note-1) and [custom text](#note-1) and [Target note first line](#note-1)",)
    todo = _drawn("todo", include_passwords=False)
    assert (todo.texts(), todo.task) == (("Buy milk",), TASK_OPEN)
    assert _drawn("code", include_passwords=False).texts() == ("```python\ndef f():\n    return 1\n```",)


def test_a_password_note_shows_its_password_only_when_included() -> None:
    assert _drawn("password", include_passwords=False).texts() == ("••••••••",)
    assert _drawn("password", include_passwords=True).texts() == ("`hunter2`",)


@pytest.mark.parametrize("name", ["markdown", "scoped", "links", "code"])
def test_what_is_written_parses_as_commonmark_with_githubs_tables(name: str) -> None:
    note = _drawn(name, include_passwords=False)
    tokens = MarkdownIt("commonmark").enable("table").parse("\n\n".join(note.texts()))
    assert tokens, name
    assert all(token.type != "html_block" for token in tokens), name
