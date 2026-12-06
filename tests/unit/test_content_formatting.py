from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path
import random
import re
import sqlite3
import sys
import pytest

from app.services.credential_display import CredentialDisplay
from app.services.structured_note_renderers import _pretty_print_json
from app.db.link_titles_sql import insert_link_title_row
from app.db.schema import initialize_schema
from app.services import content_formatting as content_formatting_module
from app.services.link_titles import link_title_store
from app.services.markdown_rendering import strip_latex_source_attributes
from app.services.content_formatting import CREDENTIAL_MASK
from app.services.content_formatting import find_list_style
from app.services.content_formatting import list_known_meta_tag_terms
from app.services.content_formatting import extract_note_text_for_agent
from app.security.note_html import sanitize_note_html
from app.utils.text_utils import strip_html
from app.services.content_formatting import format_note_content_for_view as _format_note_content_for_view
from app.services.content_formatting import remove_added_style_tags
from app.services.content_formatting import remove_formatting_scope_delimiters
from app.services.tag_ontology import compile_rules, parse_rules_text


def format_note_content_for_view(*, content_html: str, tags: str) -> str:
    return _format_note_content_for_view(
        content_html=content_html,
        tags=tags,
        credentials=CredentialDisplay.DOTS,
    )


def test_remove_added_style_tags_preserves_comments_semantic_tags_and_remaining_scopes() -> None:
    updated_tags, wrappers_to_remove = remove_added_style_tags(
        "foo /* @red keep */ @red [[@bold @markdown]] {{@red project}} @todo"
    )

    assert updated_tags == "foo /* @red keep */ {{project}} @todo"
    assert wrappers_to_remove == frozenset({("[", 2)})


def test_remove_added_style_tags_removes_highlighter_style() -> None:
    updated_tags, wrappers_to_remove = remove_added_style_tags(
        "@todo @highlight {@highlight}"
    )

    assert updated_tags == "@todo"
    assert wrappers_to_remove == frozenset({("{", 1)})


def test_remove_formatting_scope_delimiters_handles_crossing_scopes_without_touching_html() -> None:
    content = '<a href="https://example.com/?q=[value]">blah [[blah {both]] italic}</a>'

    updated_content = remove_formatting_scope_delimiters(
        content,
        frozenset({("[", 2), ("{", 1)}),
    )

    assert updated_content == '<a href="https://example.com/?q=[value]">blah blah both italic</a>'


def test_format_note_content_for_view_no_matching_tag_keeps_delimiters() -> None:
    html = "<div>{{hello}}</div>"
    rendered = format_note_content_for_view(content_html=html, tags="")
    assert rendered == html


@pytest.mark.parametrize("tags", ["@", "topic @", "[@]", "{@ topic}", "{{@ "])
def test_view_preserves_note_with_bare_at_tag(tags: str) -> None:
    html = "<div>Note content</div>"

    assert format_note_content_for_view(content_html=html, tags=tags) == html


def test_view_preserves_note_when_ontology_implies_bare_at_tag(monkeypatch) -> None:
    rules = parse_rules_text(text="topic => @", filename="ontology_rules.txt")
    ontology = compile_rules(rules=rules, filename="ontology_rules.txt")
    monkeypatch.setattr(content_formatting_module, "get_ontology_if_ready", lambda: ontology)

    assert format_note_content_for_view(
        content_html="<div>Note content</div>", tags="topic",
    ) == "<div>Note content</div>"


def test_unformat_preserves_bare_at_tag() -> None:
    assert remove_added_style_tags("@ @red") == ("@", frozenset())


def test_tag_bar_known_meta_tags_match_server_renderer_catalog() -> None:
    source = (
        Path(__file__).resolve().parents[2]
        / "app/static/js/modules/mode-manager/services/tag-syntax-service.js"
    ).read_text(encoding="utf-8")
    catalog = source.split("const KNOWN_META_TAGS = new Set([", 1)[1].split("]);", 1)[0]
    browser_terms = set(re.findall(r"'(@[^']+)'", catalog))
    server_terms = {
        term.casefold() for term in list_known_meta_tag_terms()
        # Valued tags the tag bar accepts by pattern: @size=0.5, @sum=calories.
        if not term.casefold().startswith("@size=") and not term.endswith("=")
    }

    assert browser_terms == server_terms


def test_view_uses_first_of_conflicting_scoped_renderers() -> None:
    rendered = format_note_content_for_view(
        content_html='<div>{"name": "MetaList"}</div>',
        tags="{@json @csv}",
    )

    assert "meta-json" in rendered
    assert "meta-csv" not in rendered


def test_malformed_tag_bar_text_cannot_block_view_rendering() -> None:
    generator = random.Random(71)
    characters = "@[]{}()/*;=+-_abcdefghijklmnopqrstuvwxyz0123456789 \t"
    for _ in range(1000):
        tags = "".join(generator.choice(characters) for _ in range(generator.randrange(1, 50)))
        rendered = format_note_content_for_view(
            content_html="<div>Note content</div>", tags=tags,
        )
        assert "Note content" in rendered


def test_format_note_content_for_view_autolinks_plain_http_url() -> None:
    html = "<div>https://google.com</div>"
    rendered = format_note_content_for_view(content_html=html, tags="")
    assert (
        '<a href="https://google.com" target="_blank" rel="noopener noreferrer">https://google.com</a>'
        in rendered
    )


def test_format_note_content_for_view_autolinks_plain_http_url_without_trailing_punctuation() -> None:
    html = "<div>See https://google.com.</div>"
    rendered = format_note_content_for_view(content_html=html, tags="")
    assert (
        '<a href="https://google.com" target="_blank" rel="noopener noreferrer">https://google.com</a>.'
        in rendered
    )


def test_format_note_content_for_view_renders_cached_standalone_link_title() -> None:
    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    initialize_schema(connection)
    now = datetime.now(timezone.utc)
    insert_link_title_row(
        connection,
        url="https://www.youtube.com/watch?v=abc123",
        url_encryption_nonce=None,
        url_encryption_tag=None,
        title="A Useful Video",
        title_encryption_nonce=None,
        title_encryption_tag=None,
        status="ok",
        last_error_kind=None,
        last_checked_at=now,
        last_success_at=now,
        last_failure_at=None,
        next_check_after=None,
        failure_count=0,
        created_at=now,
        updated_at=now,
    )
    link_title_store.bootstrap(connection=connection)
    try:
        rendered = format_note_content_for_view(
            content_html="<div>https://www.youtube.com/watch?v=abc123</div>",
            tags="",
        )
    finally:
        link_title_store.reset()
        connection.close()

    assert 'class="link-title"' in rendered
    assert '<span class="link-title-text">A Useful Video</span>' in rendered
    assert '<span class="link-title-domain"> · youtube.com</span>' in rendered
    assert 'href="https://www.youtube.com/watch?v=abc123"' in rendered


def test_format_note_content_for_view_titles_inline_link() -> None:
    # Every web link looks the same, inside a sentence too (agreed 2026-10-26).
    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    initialize_schema(connection)
    now = datetime.now(timezone.utc)
    insert_link_title_row(
        connection,
        url="https://example.com/article",
        url_encryption_nonce=None,
        url_encryption_tag=None,
        title="Article Title",
        title_encryption_nonce=None,
        title_encryption_tag=None,
        status="ok",
        last_error_kind=None,
        last_checked_at=now,
        last_success_at=now,
        last_failure_at=None,
        next_check_after=None,
        failure_count=0,
        created_at=now,
        updated_at=now,
    )
    link_title_store.bootstrap(connection=connection)
    try:
        rendered = format_note_content_for_view(
            content_html="<div>Read https://example.com/article later</div>",
            tags="",
        )
    finally:
        link_title_store.reset()
        connection.close()

    assert (
        'Read <a class="link-title" href="https://example.com/article" title="https://example.com/article" '
        'target="_blank" rel="noopener noreferrer"><span class="link-title-text">Article Title</span>'
        '<span class="link-title-domain"> · example.com</span></a> later'
        in rendered
    )


def test_format_note_content_for_view_explains_failed_standalone_link_title() -> None:
    connection = sqlite3.connect(":memory:")
    connection.row_factory = sqlite3.Row
    initialize_schema(connection)
    now = datetime.now(timezone.utc) + timedelta(days=1)
    insert_link_title_row(
        connection,
        url="https://www.youtube.com/watch?v=abc123",
        url_encryption_nonce=None,
        url_encryption_tag=None,
        title=None,
        title_encryption_nonce=None,
        title_encryption_tag=None,
        status="failed",
        last_error_kind="timeout",
        last_checked_at=now,
        last_success_at=None,
        last_failure_at=now,
        next_check_after=now + timedelta(days=7),
        failure_count=1,
        created_at=now,
        updated_at=now,
    )
    link_title_store.bootstrap(connection=connection)
    try:
        rendered = format_note_content_for_view(
            content_html="<div>https://www.youtube.com/watch?v=abc123</div>",
            tags="",
        )
    finally:
        link_title_store.reset()
        connection.close()

    assert "A Useful Video" not in rendered
    assert 'title="Link title lookup failed: timeout; retry after ' in rendered
    assert (
        '<a href="https://www.youtube.com/watch?v=abc123"'
        in rendered
    )


def test_format_note_content_for_view_normalizes_existing_anchor_to_new_tab() -> None:
    # A link with its own text opens in a new tab and, as every web link, ends with its domain.
    html = '<div><a href="https://example.com">Example</a></div>'
    rendered = format_note_content_for_view(content_html=html, tags="")
    assert (
        '<a class="link-title" href="https://example.com" target="_blank" rel="noopener noreferrer">'
        'Example<span class="link-title-domain"> · example.com</span></a>'
        in rendered
    )


def test_format_note_content_for_view_leaves_hash_anchor_unchanged() -> None:
    html = '<div><a href="#note-123">Example</a></div>'
    rendered = format_note_content_for_view(content_html=html, tags="")
    assert '<a href="#note-123">Example</a>' in rendered
    assert 'target="_blank"' not in rendered


def test_format_note_content_for_view_scoped_monospace_consumes_delimiters() -> None:
    html = "<div>{{hello}}</div>"
    rendered = format_note_content_for_view(content_html=html, tags="{{@monospace}}")
    assert rendered == '<div><span class="meta-scope meta-monospace">hello</span></div>'


def test_format_note_content_for_view_scoped_size_uses_layout_wrapper() -> None:
    html = '<div>{<img src="example.png">}</div>'

    rendered = format_note_content_for_view(content_html=html, tags="{@size=2.0}")

    assert rendered == (
        '<div><span class="meta-scope meta-box-inline meta-size" '
        'style="--meta-size-factor:2">'
        '<img src="example.png"></span></div>'
    )


def test_format_note_content_for_view_scoped_size_parses_equivalent_numbers() -> None:
    for tag in ("{{@size=2}}", "{{@size=2.0}}", "{{@size=2.00}}"):
        rendered = format_note_content_for_view(
            content_html="<div>{{hello}}</div>",
            tags=tag,
        )

        assert rendered == (
            '<div><span class="meta-scope meta-box-inline meta-size" '
            'style="--meta-size-factor:2">'
            "hello</span></div>"
        )


def test_format_note_content_for_view_global_size_parses_equivalent_numbers() -> None:
    for tag in ("@size=2", "@size=2.0", "@size=2.00"):
        rendered = format_note_content_for_view(
            content_html="<div>hello</div>",
            tags=tag,
        )

        assert rendered == (
            '<div class="meta-global meta-box-block meta-size" '
            'style="--meta-size-factor:2">'
            "<div>hello</div></div>"
        )


def test_format_note_content_for_view_scoped_size_accepts_arbitrary_positive_decimal() -> None:
    rendered = format_note_content_for_view(
        content_html="<div>{{hello}}</div>",
        tags="{{@size=0.4}}",
    )

    assert rendered == (
        '<div><span class="meta-scope meta-box-inline meta-size" '
        'style="--meta-size-factor:0.4">hello</span></div>'
    )


def test_format_note_content_for_view_global_size_accepts_arbitrary_positive_decimal() -> None:
    rendered = format_note_content_for_view(
        content_html="<div>hello</div>",
        tags="@size=0.4",
    )

    assert rendered == (
        '<div class="meta-global meta-box-block meta-size" '
        'style="--meta-size-factor:0.4"><div>hello</div></div>'
    )


def test_format_note_content_for_view_scoped_multiple_meta_tags_apply_union() -> None:
    html = "<div>{{hello}}</div>"
    rendered = format_note_content_for_view(content_html=html, tags="{{@red @monospace}}")
    assert rendered == '<div><span class="meta-scope meta-monospace meta-red">hello</span></div>'


def test_format_note_content_for_view_scoped_highlighter_uses_inline_box_wrapper() -> None:
    rendered = format_note_content_for_view(
        content_html="<div>{highlighted text}</div>",
        tags="{@highlight}",
    )

    assert rendered == (
        '<div><span class="meta-scope meta-box-inline meta-highlighter">'
        "highlighted text</span></div>"
    )


def test_format_note_content_for_view_scoped_style_spans_multiple_blocks() -> None:
    content_html = "<div>{first line</div><div>second line}</div>"

    red_rendered = format_note_content_for_view(
        content_html=content_html,
        tags="{@red}",
    )
    highlighter_rendered = format_note_content_for_view(
        content_html=content_html,
        tags="{@highlight}",
    )

    assert red_rendered == (
        '<div><span class="meta-scope meta-red">first line</span></div>'
        '<div><span class="meta-scope meta-red">second line</span></div>'
    )
    assert highlighter_rendered == (
        '<div><span class="meta-scope meta-box-inline meta-highlighter">'
        "first line</span></div>"
        '<div><span class="meta-scope meta-box-inline meta-highlighter">'
        "second line</span></div>"
    )


def test_format_note_content_for_view_scoped_size_spans_multiple_blocks() -> None:
    rendered = format_note_content_for_view(
        content_html="<div>{first line</div><div>second line}</div>",
        tags="{@size=2}",
    )

    assert rendered == (
        '<div><span class="meta-scope meta-box-inline meta-size" '
        'style="--meta-size-factor:2">first line</span></div>'
        '<div><span class="meta-scope meta-box-inline meta-size" '
        'style="--meta-size-factor:2">second line</span></div>'
    )


def test_format_note_content_for_view_unclosed_multi_block_scope_stays_literal() -> None:
    content_html = "<div>{first line</div><div>second line</div>"

    rendered = format_note_content_for_view(
        content_html=content_html,
        tags="{@highlight}",
    )

    assert rendered == content_html


def test_format_note_content_for_view_global_highlighter_wraps_block_content() -> None:
    rendered = format_note_content_for_view(
        content_html="<div>highlighted text</div>",
        tags="@highlight",
    )

    assert rendered == (
        '<div class="meta-global meta-box-block meta-highlighter">'
        "<div>highlighted text</div></div>"
    )


def test_format_note_content_for_view_depth_mismatch_does_not_match_subdepth() -> None:
    html = "<div>{{{hello}}}</div>"
    rendered = format_note_content_for_view(content_html=html, tags="{{@monospace}}")
    assert rendered == html


def test_format_note_content_for_view_nested_scopes() -> None:
    html = "<div>{{a [[b]]}}</div>"
    rendered = format_note_content_for_view(
        content_html=html,
        tags="{{@monospace}} [[@red]]",
    )
    assert (
        rendered
        == '<div><span class="meta-scope meta-monospace">a <span class="meta-scope meta-red">b</span></span></div>'
    )


def test_format_note_content_for_view_crossing_scopes_split_overlapping_styles() -> None:
    html = "<div>start [[bold {both]] italic}</div>"
    rendered = format_note_content_for_view(
        content_html=html,
        tags="[[@bold]] {@italic}",
    )
    assert rendered == (
        '<div>start <span class="meta-scope meta-bold">bold '
        '<span class="meta-scope meta-italic">both</span></span>'
        '<span class="meta-scope meta-italic"> italic</span></div>'
    )


def test_format_note_content_for_view_crossing_strikethrough_keeps_both_ranges() -> None:
    html = "<div>[[bold {both]] struck}</div>"
    rendered = format_note_content_for_view(
        content_html=html,
        tags="[[@bold]] {@strikethrough}",
    )
    assert rendered == (
        '<div><span class="meta-scope meta-bold">bold '
        '<span class="meta-scope meta-strikethrough">both</span></span>'
        '<span class="meta-scope meta-strikethrough"> struck</span></div>'
    )


def test_format_note_content_for_view_wrapper_spanning_tags() -> None:
    html = "<div>{{hello <b>world</b>}}</div>"
    rendered = format_note_content_for_view(content_html=html, tags="{{@red}}")
    assert rendered == '<div><span class="meta-scope meta-red">hello <b>world</b></span></div>'


def test_format_note_content_for_view_unclosed_wrapper_keeps_literal() -> None:
    html = "<div>{{hello</div>"
    rendered = format_note_content_for_view(content_html=html, tags="{{@red}}")
    assert rendered == html


def test_format_note_content_for_view_regular_scoped_tag_consumes_delimiters() -> None:
    html = "<div>[hello]</div>"
    rendered = format_note_content_for_view(content_html=html, tags="[foo]")
    assert rendered == "<div>hello</div>"


def test_format_note_content_for_view_global_applies_entire_note() -> None:
    html = "<div>hello</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@red")
    assert rendered == '<span class="meta-global meta-red"><div>hello</div></span>'


def test_format_note_content_for_view_basic_meta_tags_apply_classes() -> None:
    html = "<div>hello</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@bold @italic @heading @serif")
    assert 'meta-bold' in rendered
    assert 'meta-italic' in rendered
    assert 'meta-heading' in rendered
    assert 'meta-serif' in rendered


def test_quote_makes_the_whole_note_a_quote() -> None:
    rendered = format_note_content_for_view(content_html="<div>To be.</div><div>Or not.</div>", tags="@quote")
    assert rendered == '<span class="meta-global meta-quote"><div>To be.</div><div>Or not.</div></span>'


def test_a_scoped_quote_is_a_quote_block_even_mid_line() -> None:
    # The region is its own block (main.css: .meta-quote is display: block), so the text
    # before and after it sits on lines of its own.
    rendered = format_note_content_for_view(content_html="<div>He said ((it's done)) and left</div>", tags="((@quote))")
    assert rendered == "<div>He said <span class=\"meta-scope meta-quote\">it's done</span> and left</div>"
    # Over several lines, each line's part is a block; one under another, they draw one bar.
    rendered = format_note_content_for_view(content_html="<div>a ((one</div><div>two)) b</div>", tags="((@quote))")
    assert rendered == (
        '<div>a <span class="meta-scope meta-quote">one</span></div>'
        '<div><span class="meta-scope meta-quote">two</span> b</div>'
    )


def test_a_quote_region_takes_the_line_break_after_it() -> None:
    # Pasted text keeps its lines as <br>. The region is a block, so the <br> after it
    # would start an empty line (2026-10-31): the block's own end ends that line.
    rendered = format_note_content_for_view(
        content_html="Before the quote<br>((First quoted line<br>Second quoted line))<br>After the quote<br>Last",
        tags="((@quote))",
    )
    assert rendered == (
        'Before the quote<br><span class="meta-scope meta-quote">First quoted line<br>Second quoted line</span>'
        "After the quote<br>Last"
    )
    # Only the break right after it: text after the region keeps its own line breaks.
    rendered = format_note_content_for_view(content_html="He said ((done)) and left<br>Next", tags="((@quote))")
    assert rendered == 'He said <span class="meta-scope meta-quote">done</span> and left<br>Next'


def test_format_note_content_for_view_dark_theme_meta_is_ignored() -> None:
    html = "<div>hello</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@dark-theme")
    assert rendered == html


def test_format_note_content_for_view_scoped_meta_tags_do_not_apply_globally() -> None:
    html = "<div>foo [bar]</div>"
    rendered = format_note_content_for_view(content_html=html, tags="[@red]")
    assert 'meta-global meta-red' not in rendered
    assert '<span class="meta-scope meta-red">bar</span>' in rendered


def test_implied_meta_style_preserves_semantic_tag_capture_scope(monkeypatch) -> None:
    rules = parse_rules_text(
        text="blue => @blue\nquestion => blue",
        filename="ontology_rules.txt",
    )
    ontology = compile_rules(rules=rules, filename="ontology_rules.txt")
    monkeypatch.setattr(
        content_formatting_module,
        "get_ontology_if_ready",
        lambda: ontology,
    )

    direct_style = format_note_content_for_view(
        content_html="<div>this is a statement. {this is blue}</div>",
        tags="{blue}",
    )
    implied_style = format_note_content_for_view(
        content_html="<div>this is a statement. {this is a question}</div>",
        tags="{question}",
    )
    empty_capture = format_note_content_for_view(
        content_html="<div>this is a question</div>",
        tags="{question}",
    )

    assert direct_style == (
        '<div>this is a statement. '
        '<span class="meta-scope meta-blue">this is blue</span></div>'
    )
    assert implied_style == (
        '<div>this is a statement. '
        '<span class="meta-scope meta-blue">this is a question</span></div>'
    )
    assert empty_capture == "<div>this is a question</div>"


def test_format_note_content_for_view_scoped_strikethrough_uses_inline_box_wrapper() -> None:
    html = "<div>{hello}</div>"
    rendered = format_note_content_for_view(content_html=html, tags="{@strikethrough}")
    assert rendered == '<div><span class="meta-scope meta-box-inline meta-strikethrough">hello</span></div>'


def test_format_note_content_for_view_global_strikethrough_wraps_block_content() -> None:
    html = "<div>hello</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@strikethrough")
    assert rendered == '<div class="meta-global meta-box-block meta-strikethrough"><div>hello</div></div>'


def test_format_note_content_for_view_username_meta_renders_credential_row() -> None:
    html = "<div><b>tomlahore1</b></div>"
    rendered = format_note_content_for_view(content_html=html, tags="@username")
    assert 'meta-credential-username' in rendered
    # The icon names the value on hover; no label before it.
    assert '<span class="meta-credential-icon" role="img" title="Username" aria-label="Username">' in rendered
    assert 'Username:' not in rendered
    assert 'data-copy-value="tomlahore1"' in rendered
    assert ">tomlahore1<" in rendered


def test_format_note_content_for_view_password_meta_renders_copyable_value() -> None:
    html = "<div>sekret</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@password")
    assert 'meta-credential-password' in rendered
    assert 'title="Password"' in rendered and 'Password:' not in rendered
    assert 'data-copy-value="sekret"' in rendered
    # Shown as dots, the value only copied (2026-11-03).
    assert ">\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022<" in rendered
    assert ">sekret<" not in rendered


def test_format_note_content_for_view_password_meta_applies_other_global_classes() -> None:
    html = "<div>sekret</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@password @red")
    assert 'meta-credential-value meta-red' in rendered


def test_format_note_content_for_view_password_meta_redacts_underlying_value() -> None:
    html = "<div>sekret</div>"
    rendered = _format_note_content_for_view(
        content_html=html,
        tags="@password",
        credentials=CredentialDisplay.HIDDEN,
    )
    # A fixed mask: the length stays hidden too.
    assert 'data-redacted="true" data-copy-value="\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022"' in rendered
    assert ">\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022<" in rendered
    assert "sekret" not in rendered


def test_extract_note_text_for_agent_withholds_password_even_with_renderer_tag() -> None:
    content_text, is_redacted = extract_note_text_for_agent(
        content_html="<div>sekret</div>",
        tags="@password @markdown",
    )

    assert content_text == "[REDACTED: @password]"
    assert is_redacted is True
    assert "sekret" not in content_text


def test_agent_text_shows_the_url_a_link_label_hides(monkeypatch) -> None:
    # A link pasted from a web page shows the video title and hides its URL.
    monkeypatch.setattr(link_title_store, "get_ok_title", lambda url: None)
    text, redacted = extract_note_text_for_agent(
        content_html='<div><a href="https://www.youtube.com/watch?v=abc123">Attention, explained</a></div>'
                     '<div><a href="https://example.test/a">https://example.test/a</a></div>',
        tags="",
    )
    assert not redacted
    assert text == "Attention, explained (https://www.youtube.com/watch?v=abc123) https://example.test/a"


@pytest.mark.parametrize("content", [
    '<p>https://example.test/paper?a=1&amp;b=2</p>',
    '<a href="https://example.test/paper?a=1&amp;b=2">Read the paper</a>',
    '<A HREF=https://example.test/paper?a=1&amp;b=2>https://example.test/paper?a=1&amp;b=2</A>',
    '<p>[Paper](https://example.test/paper?a=1&amp;b=2)</p>',
])
def test_agent_text_includes_cached_url_title_without_fetching(monkeypatch, content):
    lookups = []
    def cached_title(url):
        lookups.append(url)
        assert url == "https://example.test/paper?a=1&b=2"
        return "Do Transformers Need Three Projections?"
    monkeypatch.setattr(link_title_store, "get_ok_title", cached_title)
    monkeypatch.setattr(link_title_store, "maybe_enqueue_fetch", lambda url: pytest.fail("Agent extraction must not fetch"))
    text, redacted = extract_note_text_for_agent(content_html=content, tags="")
    assert not redacted
    assert text.count("Do Transformers Need Three Projections?") == 1
    assert "https://example.test/paper?a=1&b=2" in text
    assert lookups == ["https://example.test/paper?a=1&b=2"]


def test_agent_text_does_not_lookup_password_or_hidden_html_urls(monkeypatch):
    monkeypatch.setattr(link_title_store, "get_ok_title", lambda url: pytest.fail("Hidden URL must not reach title cache"))
    assert extract_note_text_for_agent(content_html='<p>https://secret.test</p>', tags="@password")[1]
    content = '<script>https://secret.test</script><style>https://style.test</style><p data-url="https://attribute.test">Visible text</p>'
    assert extract_note_text_for_agent(content_html=content, tags="") == ("Visible text", False)


def test_agent_text_keeps_unknown_url_without_fetching(monkeypatch):
    monkeypatch.setattr(link_title_store, "get_ok_title", lambda url: None)
    monkeypatch.setattr(link_title_store, "maybe_enqueue_fetch", lambda url: pytest.fail("No network work"))
    assert extract_note_text_for_agent(content_html='<p>https://unknown.test</p>', tags="") == ("https://unknown.test", False)


def test_format_note_content_for_view_email_meta_renders_mailto_link() -> None:
    html = "<div>hello@example.com</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@email")
    assert 'meta-email' in rendered
    assert '<span class="meta-email-icon" role="img" title="Email" aria-label="Email">' in rendered
    assert 'Email:' not in rendered
    assert 'href="mailto:hello@example.com"' in rendered
    assert 'target="_blank"' in rendered
    assert 'rel="noopener noreferrer"' in rendered
    assert ">hello@example.com<" in rendered


def test_format_note_content_for_view_todo_meta_renders_status_row() -> None:
    html = "<div>stuff to do</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@todo")
    assert 'meta-status-todo' in rendered
    assert 'meta-status-toggle' in rendered
    assert '<div class="meta-status-text">' in rendered
    assert html in rendered


def test_format_note_content_for_view_done_meta_renders_status_row() -> None:
    html = "<div>stuff done</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@done")
    assert 'meta-status-done' in rendered
    assert 'meta-status-toggle' in rendered
    assert '<div class="meta-status-text">' in rendered
    assert html in rendered


def test_format_note_content_for_view_status_meta_applies_other_global_classes() -> None:
    html = "<div>stuff</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@done @red")
    assert 'meta-status-text meta-red' in rendered


def test_format_note_content_for_view_status_meta_strikethrough_wraps_inner_content() -> None:
    html = "<div>stuff</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@done @strikethrough")
    assert '<div class="meta-status-text"><div class="meta-status-format meta-box-block meta-strikethrough"><div>stuff</div></div></div>' in rendered


def test_format_note_content_for_view_markdown_meta_renders_server_side_html() -> None:
    html = (
        "<div># Title</div>"
        "<div>Paragraph with [link](https://example.com)</div>"
        "<div>- one</div>"
        "<div>- two</div>"
    )
    rendered = format_note_content_for_view(content_html=html, tags="@markdown")
    assert 'class="meta-markdown"' in rendered
    assert 'data-markdown-rendered="true"' in rendered
    assert "<h1>Title</h1>" in rendered
    assert (
        '<a class="link-title" href="https://example.com" target="_blank" rel="noopener noreferrer">'
        'link<span class="link-title-domain"> · example.com</span></a>'
        in rendered
    )
    assert "<ul><li>one</li><li>two</li></ul>" in rendered
    assert "# Title" not in rendered
    assert "<div># Title</div>" not in rendered


def test_format_note_content_for_view_markdown_auto_renders_latex_delimiters() -> None:
    html = (
        "<div>The core operational target is:</div>"
        "<div></div>"
        "<div>\\[</div>"
        "<div>\\text{maximize actionable coverage}</div>"
        "<div>\\]</div>"
        "<div></div>"
        "<div>Inline threshold: \\(p \\geq \\pi_+\\).</div>"
        "<div>Dollar math: $q \\leq \\pi_-$.</div>"
        "<div>Display dollar math: $$r = 1 - q$$.</div>"
    )

    rendered = format_note_content_for_view(content_html=html, tags="@markdown")

    assert rendered.count('<math xmlns="http://www.w3.org/1998/Math/MathML"') == 4
    assert rendered.count('display="block"') == 2
    assert rendered.count('display="inline"') == 2
    assert "<mtext>maximize" in rendered
    assert "\\[" not in rendered
    assert "\\]" not in rendered
    assert "\\(" not in rendered
    assert "\\)" not in rendered
    assert "$q" not in rendered
    assert "$$r" not in rendered


def test_format_note_content_for_view_markdown_keeps_non_math_dollars_literal() -> None:
    html = (
        "<div>Budget: $5 and $10.</div>"
        "<div>Escaped example: \\$x\\$.</div>"
        "<div>Unclosed example: \\(x + 1.</div>"
    )

    rendered = format_note_content_for_view(content_html=html, tags="@markdown")

    assert "Budget: $5 and $10." in rendered
    # Backslash escapes show the character (standard Markdown, 2026-10-31); still no formula.
    assert "Escaped example: $x$." in rendered
    assert "Unclosed example: (x + 1." in rendered
    assert "<math" not in rendered


def test_format_note_content_for_view_markdown_does_not_render_latex_in_code() -> None:
    html = (
        "<div>Inline code: `\\(x^2\\)`</div>"
        "<div></div>"
        "<div>```text</div>"
        "<div>\\[y^2\\]</div>"
        "<div>```</div>"
    )

    rendered = format_note_content_for_view(content_html=html, tags="@markdown")

    assert "<code>\\(x^2\\)</code>" in rendered
    assert "<pre><code" in rendered
    assert "\\[y^2\\]" in rendered
    assert "<math" not in rendered


def test_format_note_content_for_view_marks_mermaid_fence_for_browser_rendering() -> None:
    html = (
        "<div>```mermaid</div>"
        "<div>flowchart TD</div>"
        "<div>A[Source&lt;br/&gt;table_a] --&gt; B[Target]</div>"
        "<div>```</div>"
    )

    rendered = format_note_content_for_view(content_html=html, tags="@markdown")

    assert '<pre class="meta-mermaid-source">' in rendered
    assert '<code class="language-mermaid">' in rendered
    assert "flowchart TD" in rendered
    assert "A[Source&lt;br/&gt;table_a] --&gt; B[Target]" in rendered


def test_format_note_content_for_view_markdown_auto_latex_preserves_scoped_latex() -> None:
    html = (
        "<div>Automatic: \\(x^2\\)</div>"
        "<div>Explicit: (((\\frac{1}{2})))</div>"
    )

    rendered = format_note_content_for_view(
        content_html=html,
        tags="@markdown (((@LaTeX)))",
    )

    assert rendered.count('<math xmlns="http://www.w3.org/1998/Math/MathML"') == 2
    assert rendered.count("<msup>") == 1
    assert rendered.count("<mfrac>") == 1
    assert "(((" not in rendered
    assert ")))" not in rendered
    assert "@@MLLATEX[" not in rendered


def test_format_note_content_for_view_latex_meta_renders_server_side_mathml() -> None:
    html = "<div>\\frac{1}{2}</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@latex")
    assert 'class="meta-latex meta-latex-display"' in rendered
    assert '<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">' in rendered
    assert "<mfrac>" in rendered
    assert "<div>\\frac{1}{2}</div>" not in rendered


def test_format_note_content_for_view_latex_meta_invalid_input_shows_error() -> None:
    html = "<div>\\begin{matrix}1&amp;2</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@latex")
    assert 'class="meta-latex meta-latex-error"' in rendered
    assert "Invalid LaTeX" in rendered
    assert "\\begin{matrix}1&amp;2" in rendered


def test_format_note_content_for_view_markdown_with_scoped_latex_renders_server_side() -> None:
    html = (
        "<div># Math Test</div>"
        "<div></div>"
        "<div>Inline math inside markdown: {{$E = mc^2$}}</div>"
        "<div></div>"
        "<div>Display math inside markdown:</div>"
        "<div>{{$$</div>"
        "<div>\\int_0^\\infty e^{-x^2}\\,dx=\\frac{\\sqrt{\\pi}}{2}</div>"
        "<div>$$}}</div>"
    )
    rendered = format_note_content_for_view(
        content_html=html,
        tags="@markdown {{@LaTeX}}",
    )
    assert "<h1>Math Test</h1>" in rendered
    # Formulas carry their TeX source (as written) for mapping clicks to the source.
    assert 'Inline math inside markdown: <span class="meta-latex meta-latex-inline" data-latex-source="$E = mc^2$">' in rendered
    # One Return joins the lines, as in standard Markdown (2026-10-31).
    assert "Display math inside markdown:\n" in rendered
    assert '<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">' in rendered
    assert "<mfrac>" in rendered
    assert "@@MLLATEX[" not in rendered
    assert "{{$$" not in rendered
    assert "$$}}" not in rendered


def test_format_note_content_for_view_markdown_list_scoped_latex_stays_inline() -> None:
    html = (
        "<div>Where:</div>"
        "<div>- [[$r$]] = interest rate</div>"
        "<div>- [[$\\delta$]] = depreciation/maintenance</div>"
    )
    rendered = format_note_content_for_view(
        content_html=html,
        tags="@markdown [[@LaTeX]]",
    )
    assert "<ul>" in rendered
    assert '<span class="meta-latex meta-latex-inline" data-latex-source="$r$">' in rendered
    assert '<math xmlns="http://www.w3.org/1998/Math/MathML" display="inline">' in rendered
    assert "[[$r$]]" not in rendered
    assert "[[$\\delta$]]" not in rendered


def test_format_note_content_for_view_scoped_latex_renders_server_side_without_markdown() -> None:
    html = "<div>Standalone expression: {{\\frac{\\text{done}}{\\text{total}}}}</div>"
    rendered = format_note_content_for_view(
        content_html=html,
        tags="{{@LaTeX}}",
    )
    assert (
        'Standalone expression: <span class="meta-latex meta-latex-display" '
        'data-latex-source="\\frac{\\text{done}}{\\text{total}}">'
    ) in rendered
    assert '<math xmlns="http://www.w3.org/1998/Math/MathML" display="block">' in rendered
    assert "<mfrac>" in rendered
    assert "{{\\frac{\\text{done}}{\\text{total}}}}" not in rendered


def test_format_note_content_for_view_shell_meta_renders_script_block() -> None:
    html = "<div>echo hello</div><div>echo world</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@shell")
    assert 'class="meta-shell"' in rendered
    assert 'class="meta-shell-script"' in rendered
    assert "echo hello" in rendered
    assert "echo world" in rendered


def test_format_note_content_for_view_json_meta_formats_and_highlights() -> None:
    html = '<div>{"name": "MetaList", "count": 2}</div>'
    rendered = format_note_content_for_view(content_html=html, tags="@json")
    assert 'meta-json' in rendered
    assert '<span class="json-key">"name"</span>' in rendered
    assert '<span class="json-string">"MetaList"</span>' in rendered
    assert '<span class="json-number">2</span>' in rendered


def test_format_note_content_for_view_json_meta_invalid_shows_error_badge() -> None:
    html = "<div>{invalid}</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@json")
    assert 'meta-json-error' in rendered
    assert "Invalid JSON" in rendered
    assert "{invalid}" in rendered


def test_format_note_content_for_view_csv_meta_renders_table() -> None:
    html = "<div>a,b</div><div>1,2</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@csv")
    assert 'meta-csv' in rendered
    assert "<table" in rendered
    assert "<td>a</td>" in rendered
    assert "<td>b</td>" in rendered
    assert "<td>1</td>" in rendered
    assert "<td>2</td>" in rendered


def test_format_note_content_for_view_scoped_csv_meta_renders_table() -> None:
    html = "<div>((a,b,c</div><div>1,2,3))</div>"
    rendered = format_note_content_for_view(content_html=html, tags="((@csv))")
    assert 'meta-csv' in rendered
    assert 'meta-csv-inline' in rendered
    assert "<table" in rendered
    assert "<td>a</td>" in rendered
    assert "<td>b</td>" in rendered
    assert "<td>c</td>" in rendered
    assert "<td>1</td>" in rendered
    assert "<td>2</td>" in rendered
    assert "<td>3</td>" in rendered


def test_format_note_content_for_view_scoped_markdown_meta_renders_selection() -> None:
    html = "<div>{{**bold**}}</div>"
    rendered = format_note_content_for_view(content_html=html, tags="{{@markdown}}")
    assert 'class="meta-markdown"' in rendered
    assert "<strong>bold</strong>" in rendered
    assert "{{" not in rendered



JSON_LABEL = '<span class="meta-code-language">JSON</span>'


def test_json_note_is_labelled_above_the_value() -> None:
    rendered = format_note_content_for_view(content_html='<div>{"name": "MetaList"}</div>', tags="@json")
    assert rendered.index(JSON_LABEL) < rendered.index('class="meta-json-pre"')


def test_scoped_json_region_is_labelled() -> None:
    rendered = format_note_content_for_view(content_html='<div>[{"name":"scarlet"}]</div>', tags="[@json]")
    assert JSON_LABEL in rendered


def test_invalid_json_keeps_only_its_error_badge() -> None:
    rendered = format_note_content_for_view(content_html="<div>{not json</div>", tags="@json")
    assert "Invalid JSON" in rendered
    assert JSON_LABEL not in rendered


def test_json_is_laid_out_two_spaces_a_level_as_json_tool_wrote_it() -> None:
    # Python's json.tool, which drew JSON notes until 2026-11-29: four spaces halved, keys in
    # their order, the last of a repeated key, letters beyond ASCII escaped.
    assert _pretty_print_json('{"b": [1, {"c": null}], "a": {}, "a": "é"}') == (
        True, '{\n  "b": [\n    1,\n    {\n      "c": null\n    }\n  ],\n  "a": "\\u00e9"\n}', "")
    assert _pretty_print_json("[NaN, 1e400]") == (True, "[\n  NaN,\n  Infinity\n]", "")


def test_json_that_is_not_says_why_as_json_tool_did() -> None:
    assert _pretty_print_json('{"a" 1}') == (False, "", "Expecting ':' delimiter: line 1 column 6 (char 5)")
    assert _pretty_print_json("") == (False, "", "Expecting value: line 1 column 1 (char 0)")


def test_json_nested_too_deeply_is_invalid_on_every_python() -> None:
    # 200 levels is laid out; 201 is not, whatever Python's own limit is (3.14 parses 20,000
    # levels, which would be 800 MB of indentation).
    assert _pretty_print_json("[" * 200 + "]" * 200)[0] is True
    assert _pretty_print_json('{"a":' * 200 + "1" + "}" * 200)[0] is True
    assert _pretty_print_json("[" * 201 + "]" * 201) == (False, "", "Nested too deeply to read")
    for depth in (3_000, 200_000):
        rendered = format_note_content_for_view(content_html=f"<div>{'[' * depth}{']' * depth}</div>", tags="@json")
        assert "Invalid JSON" in rendered
        assert 'title="Nested too deeply to read"' in rendered


def test_format_note_content_for_view_scoped_json_meta_renders_selection() -> None:
    html = '<div>[{"name":"scarlet"}]</div>'
    rendered = format_note_content_for_view(content_html=html, tags="[@json]")
    assert 'class="meta-json"' in rendered
    assert 'json-key' in rendered
    assert "scarlet" in rendered


def test_format_note_content_for_view_scoped_shell_meta_renders_selection() -> None:
    html = "<div>{echo scarlet}</div>"
    rendered = format_note_content_for_view(content_html=html, tags="{@shell}")
    assert 'class="meta-shell"' in rendered
    assert "echo scarlet" in rendered


def test_format_note_content_for_view_scoped_csv_meta_applies_scoped_formatting() -> None:
    html = "<div>((a,b,c</div><div>1,2,[3]))</div>"
    rendered = format_note_content_for_view(content_html=html, tags="((@csv)) [@red]")
    assert '<span class="meta-scope meta-red">3</span>' in rendered


def test_format_note_content_for_view_scoped_csv_meta_supports_nested_csv() -> None:
    html = "<div>((a,b,c</div><div>1,2,[x,y</div><div>3,4]</div><div>))</div>"
    rendered = format_note_content_for_view(content_html=html, tags="((@csv)) [@csv]")
    assert 'meta-csv-error' not in rendered
    assert rendered.count("<table") >= 2


def test_format_note_content_for_view_scoped_csv_preserves_standalone_image_row() -> None:
    html = (
        "<div>[[{{a,b,c</div>"
        '<div><img src="dog.png" alt="Dog"></div>'
        "<div>1,2,3</div>"
        "<div>4,5,6}}]]</div>"
    )

    rendered = format_note_content_for_view(
        content_html=html,
        tags="scratchpad {{@csv}} [[@size=2]]",
    )

    assert 'class="meta-scope meta-box-block meta-size"' in rendered
    assert 'style="--meta-size-factor:2"' in rendered
    assert '<td class="meta-csv-media-cell" colspan="3">' in rendered
    assert '<img src="dog.png" alt="Dog">' in rendered
    assert "[[" not in rendered
    assert "{{" not in rendered


def test_format_note_content_for_view_csv_meta_invalid_shows_error_badge() -> None:
    html = "<div>a,b</div><div>1,2,3</div>"
    rendered = format_note_content_for_view(content_html=html, tags="@csv")
    assert 'meta-csv-error' in rendered
    assert "Invalid CSV" in rendered
    assert "a,b" in rendered


def test_find_list_style_returns_none_without_list_tags() -> None:
    assert find_list_style("@red foo") is None


def test_find_list_style_prefers_last_tag() -> None:
    assert find_list_style("@bullets @numbered") == "numbered"
    assert find_list_style("@numbered @bullets") == "bulleted"


def test_find_list_style_ignores_wrapped_tags() -> None:
    assert find_list_style("((@bullets))") is None
    assert find_list_style("[[@numbered]]") is None


def test_markdown_display_math_carries_its_tex_source() -> None:
    rendered = format_note_content_for_view(
        content_html="<div>Before.</div><div>$$\\frac{a_{15}}{b}$$</div>",
        tags="@markdown",
    )
    assert '<span class="meta-latex meta-latex-display" data-latex-source="\\frac{a_{15}}{b}">' in rendered


def test_strip_latex_source_attributes_keeps_only_rendered_math() -> None:
    html_text = '<p><span class="meta-latex meta-latex-inline" data-latex-source="a &lt; b"><math></math></span></p>'
    assert strip_latex_source_attributes(html_text) == '<p><span class="meta-latex meta-latex-inline"><math></math></span></p>'


def test_the_agent_never_reads_a_username_or_a_password() -> None:
    assert extract_note_text_for_agent(content_html="<div>evolvingstuff</div>", tags="@username") == ("[REDACTED: @username]", True)
    assert extract_note_text_for_agent(content_html="<div>sekret</div>", tags="@password @username") == ("[REDACTED: @password]", True)


def test_a_hidden_username_shows_the_same_mask_as_a_password() -> None:
    rendered = _format_note_content_for_view(content_html="<div>evolvingstuff</div>", tags="@username", credentials=CredentialDisplay.HIDDEN)
    assert "evolvingstuff" not in rendered
    assert f'data-redacted="true" data-copy-value="{CREDENTIAL_MASK}">{CREDENTIAL_MASK}<' in rendered
    shown = _format_note_content_for_view(content_html="<div>evolvingstuff</div>", tags="@username", credentials=CredentialDisplay.DOTS)
    assert 'data-copy-value="evolvingstuff">evolvingstuff<' in shown, "MetaList itself shows it"


def _generated_vault_drafts(count: int) -> list:
    """The notes scripts/generate_large_vault.py writes, made in memory."""
    spec = importlib.util.spec_from_file_location(
        "generate_large_vault", Path(__file__).resolve().parents[2] / "scripts" / "generate_large_vault.py")
    assert spec is not None and spec.loader is not None
    generator = importlib.util.module_from_spec(spec)
    # Its dataclasses look their module up while being defined.
    sys.modules["generate_large_vault"] = generator
    spec.loader.exec_module(generator)
    return generator.plan_notes(count, random.Random(7))


_TITLED_PAGES = {"https://example.test/paper": "A Paper", "https://example.test/a?b=1&c=2": "Query Page"}
_KEPT_TEXT_NOTES = [
    "",
    "plain words",
    "<p>One</p><p>Two &amp; three &lt;four&gt;&nbsp;five</p>",
    "<div><b>bold</b> <i>italic</i> <code>code()</code></div><ul><li>one</li><li>two<ul><li>nested</li></ul></li></ul>",
    "<table><tr><th>Day</th><th>Place</th></tr><tr><td>1</td><td>Pier</td></tr></table>",
    "<p>See <a href=\"https://example.test/paper\">the paper</a> and <a href=\"https://example.test/paper\">again</a></p>",
    "<p><a href=\"https://example.test/a?b=1&amp;c=2\">query</a> <a href=\"https://example.test/shown\">https://example.test/shown</a></p>",
    "<p><a href=\"mailto:someone@example.test\">mail</a> <a>no address</a> <a href=\"\">empty</a></p>",
    "<p>A note that says href but links nothing, and https://example.test/paper written out.</p>",
    "<div>line one<br>line two</div><blockquote>quoted <a href=\"http://old.example.test\">old site</a></blockquote>",
]


@pytest.mark.parametrize("content", _KEPT_TEXT_NOTES)
@pytest.mark.parametrize("tags", ["", "reading", "@password"])
def test_the_ai_text_from_the_kept_text_is_the_parsed_text(content, tags) -> None:
    # The AI reads a stored note from the vault's kept text (strip_html of the sanitizer's
    # output) and the fast strippers, not Python's HTML parser: the text must be identical.
    sanitized = sanitize_note_html(content)
    lookup = _TITLED_PAGES.get
    parsed = content_formatting_module.extract_agent_note_text(content_html=sanitized, tags=tags, title_lookup=lookup)
    from_kept_text = content_formatting_module.agent_note_text_from_kept_text(
        content_html=sanitized, kept_text=strip_html(sanitized), tags=tags, title_lookup=lookup)
    assert from_kept_text == parsed


def test_the_ai_text_from_the_kept_text_matches_on_a_generated_vault() -> None:
    drafts = _generated_vault_drafts(2_000)
    rng = random.Random(11)
    for index, draft in enumerate(drafts):
        content = draft.content
        if rng.random() < 0.3:
            content = content.replace("<div>", f'<div><a href="https://example.test/page/{index}">a page</a> ', 1)
        sanitized = sanitize_note_html(content)
        parsed = content_formatting_module.extract_agent_note_text(
            content_html=sanitized, tags=draft.tags, title_lookup=_TITLED_PAGES.get)
        assert content_formatting_module.agent_note_text_from_kept_text(
            content_html=sanitized, kept_text=strip_html(sanitized), tags=draft.tags,
            title_lookup=_TITLED_PAGES.get) == parsed, draft.content


_HIGHLIGHT_OPEN = '<span class="meta-scope meta-box-inline meta-highlighter">'


@pytest.mark.parametrize(
    ("content_html", "expected"),
    [
        # The opening brace inside the bold text, the closing one after it: the highlight
        # stopped where the bold ended (a user's report, 2026-11-22).
        (
            "<li><b>{Wildcards:</b> Use <code>*</code> for any letters}for example</li>",
            f"<li><b>{_HIGHLIGHT_OPEN}Wildcards:</span></b>{_HIGHLIGHT_OPEN} Use <code>*</code> for any letters</span>for example</li>",
        ),
        # Two elements deep.
        (
            "<div><b><i>{one</i> two</b> three}</div>",
            f"<div><b><i>{_HIGHLIGHT_OPEN}one</span></i>{_HIGHLIGHT_OPEN} two</span></b>{_HIGHLIGHT_OPEN} three</span></div>",
        ),
        # An element that opens and closes inside the region is left alone.
        (
            "<div>{plain <b>bold</b> plain}after</div>",
            f"<div>{_HIGHLIGHT_OPEN}plain <b>bold</b> plain</span>after</div>",
        ),
        # A line break is no element to close.
        (
            "<div><b>{one<br>two</b> three}</div>",
            f"<div><b>{_HIGHLIGHT_OPEN}one<br>two</span></b>{_HIGHLIGHT_OPEN} three</span></div>",
        ),
    ],
)
def test_a_scoped_style_starting_inside_bold_text_goes_on_past_it(content_html: str, expected: str) -> None:
    assert format_note_content_for_view(content_html=content_html, tags="{@highlight}") == expected


# @secret: blurred in MetaList (main.css) behind an eye the page adds (value-buttons-service.js).

def test_secret_marks_the_whole_note_or_a_region_for_the_blur() -> None:
    def view(content: str, tags: str) -> str:
        return content_formatting_module.format_note_content_for_view(
            content_html=content, tags=tags, credentials=CredentialDisplay.DOTS)

    assert view("<div>PIN 4821</div>", "@secret") == '<span class="meta-global meta-secret"><div>PIN 4821</div></span>'
    assert view("Gate ((0420)) here", "((@secret))") == 'Gate <span class="meta-scope meta-secret">0420</span> here'
    assert 'class="meta-markdown meta-secret"' in view("<div># Plan</div>", "@secret @markdown")
    assert "@secret" in list_known_meta_tag_terms()


def test_removing_formatting_keeps_secret() -> None:
    assert content_formatting_module.remove_added_style_tags("@bold @secret ((@secret @red))") == (
        "@secret ((@secret))", frozenset())
