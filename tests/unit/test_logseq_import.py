"""The Logseq import, developer version (docs/ready-to-build/import-export-launch.md §3, build
order step 6): a graph's pages and journal days each a root note, its blocks notes under it in
order and nesting; tags and properties as tags; `[[Page]]`, `((block))` and `{{embed …}}` as
MetaList's references; task markers, dates and queries kept as text; logseq/ never read."""

from __future__ import annotations

import re
from datetime import date, datetime, timezone
from pathlib import Path, PurePosixPath

import pytest

from app.services.input_errors import InputRejected
from app.services.logseq_import.journals import DEFAULT_TITLE_FORMAT, JournalFormats, journal_day, journal_formats, journal_title
from app.services.logseq_import.outline import parse_page
from app.services.logseq_import.page_notes import plan_page
from app.services.note_store import NoteStore
from app.services.obsidian_import.notes import source_tag_for
from app.services.obsidian_import.tree import CONTENT_MARKDOWN, CONTENT_RICH, SPLIT_PARAGRAPHS, NoteNode
from app.services.obsidian_import.vault import VaultFile
from app.services.structured_note_renderers import extract_plain_text_from_note_html
from app.usecases.import_obsidian_vault import CmdImportObsidianVault, CmdPreviewImport
from test_obsidian_import import KEEP_ORIGINALS, TOKEN, folder_fingerprint, note_store  # noqa: F401 (a fixture)

IMPORTED_AT = datetime(2026, 11, 29, 17, 0, tzinfo=timezone.utc)
SOURCE_TAG = source_tag_for(IMPORTED_AT, "logseq")
FILE_TIME = datetime(2025, 3, 4, 5, 6, tzinfo=timezone.utc)
DEFAULTS = JournalFormats(title_format=DEFAULT_TITLE_FORMAT, file_name_format="yyyy_MM_dd")
BLOCK_ID = "6571a1b2-0000-4000-8000-00000000abcd"


# --- The outline -----------------------------------------------------------------------------

def test_blocks_nest_by_their_indent_and_keep_their_lines_and_properties() -> None:
    page = parse_page(
        "title:: My Page\nalias:: Other\n\n"
        "- first\n  second line\n  id:: " + BLOCK_ID + "\n"
        "\t- child\n\t  collapsed:: true\n\t\t- grandchild\n"
        "- ```python\n  - not a block\n  ```\n"
        "-\n"
    )
    assert page.properties == (("title", "My Page"), ("alias", "Other"))
    first, code, empty = page.blocks
    assert first.text == "first\nsecond line"
    assert first.properties == (("id", BLOCK_ID),)
    assert [child.text for child in first.children] == ["child"]
    assert first.children[0].properties == (("collapsed", "true"),)
    assert first.children[0].children[0].text == "grandchild"
    assert code.text == "```python\n- not a block\n```"
    assert empty.text == ""


def test_a_first_block_of_properties_alone_is_the_pages() -> None:
    page = parse_page("- tags:: book, [[science fiction]]\n- Dune\n")
    assert page.properties == (("tags", "book, [[science fiction]]"),)
    assert [block.text for block in page.blocks] == ["Dune"]


def test_spaces_indent_as_tabs_do() -> None:
    page = parse_page("- a\n  - b\n    - c\n  - d\n- e\n")
    assert [(block.text, [child.text for child in block.children]) for block in page.blocks] == [("a", ["b", "d"]), ("e", [])]
    assert page.blocks[0].children[0].children[0].text == "c"


# --- Journal days ----------------------------------------------------------------------------

@pytest.mark.parametrize(("day", "title"), [
    (date(2024, 1, 1), "Jan 1st, 2024"), (date(2024, 1, 2), "Jan 2nd, 2024"), (date(2024, 1, 3), "Jan 3rd, 2024"),
    (date(2024, 1, 11), "Jan 11th, 2024"), (date(2024, 1, 22), "Jan 22nd, 2024"), (date(2024, 2, 29), "Feb 29th, 2024"),
])
def test_a_day_is_titled_as_logseq_titles_it(day: date, title: str) -> None:
    assert journal_title(day, DEFAULTS) == title


def test_the_graphs_own_formats_are_followed() -> None:
    formats = journal_formats('{:journal/page-title-format "EEEE, dd.MM.yyyy"\n :journal/file-name-format "yyyy-MM-dd"}')
    assert journal_day("2024-03-05", formats) == date(2024, 3, 5)
    assert journal_title(date(2024, 3, 5), formats) == "Tuesday, 05.03.2024"
    assert journal_formats("") == DEFAULTS


@pytest.mark.parametrize("stem", ["2024_02_30", "2024_13_01", "notes", "2024_1_5"])
def test_a_file_name_that_is_no_day_is_none(stem: str) -> None:
    assert journal_day(stem, DEFAULTS) is None


# --- A page's notes --------------------------------------------------------------------------

def plan(path: str, text: str, *, content_format: str):
    vault_file = VaultFile(path=PurePosixPath(path), text=text, created_at=FILE_TIME, modified_at=FILE_TIME)
    return plan_page(vault_file, formats=DEFAULTS, source_tag=SOURCE_TAG, content_format=content_format, folder_prefix="Graph/")


def text(node: NoteNode) -> str:
    return extract_plain_text_from_note_html(node.content_html)


def test_a_page_is_its_title_over_its_blocks_with_its_tags() -> None:
    planned = plan("pages/Books.md", "tags:: reading\nauthor:: Ursula Le Guin\n\n- The Dispossessed\n\t- Anarres\n- Notes #favorite\n", content_format=CONTENT_RICH)
    root = planned.root
    assert text(root) == "Books"
    assert root.tags == ("@heading", "Graph/", "reading", 'author="Ursula Le Guin"', SOURCE_TAG)
    assert [text(child) for child in root.children] == ["The Dispossessed", "Notes #favorite"]
    assert text(root.children[0].children[0]) == "Anarres"
    assert root.children[1].tags == ("favorite",)
    assert planned.aliases == ["Books"]


def test_a_namespaced_pages_file_name_is_its_name() -> None:
    assert text(plan("pages/Projects___Alpha.md", "- a\n", content_format=CONTENT_RICH).root) == "Projects/Alpha"
    assert text(plan("pages/Projects%2FBeta.md", "- a\n", content_format=CONTENT_RICH).root) == "Projects/Beta"
    assert text(plan("pages/x.md", "title:: Real Name\n- a\n", content_format=CONTENT_RICH).root) == "Real Name"


def test_a_journal_day_is_titled_and_dated_by_its_day() -> None:
    planned = plan("journals/2024_01_15.md", "- met Sam\n", content_format=CONTENT_RICH)
    assert text(planned.root) == "Jan 15th, 2024"
    assert "Graph/journals/" in planned.root.tags
    assert planned.created_at.astimezone().date() == date(2024, 1, 15)


def test_block_properties_shape_the_note() -> None:
    planned = plan("pages/p.md", (
        "- parent\n  collapsed:: true\n  id:: " + BLOCK_ID + "\n"
        "\t- one\n\t  logseq.order-list-type:: number\n\t- two\n\t  logseq.order-list-type:: number\n"
        "- Big\n  heading:: true\n"
        "- # Title\n"
        "- card\n  card-ease-factor:: 2.5\n"
    ), content_format=CONTENT_RICH)
    parent, big, title, card = planned.root.children
    assert parent.is_collapsed
    assert parent.anchors == ("^" + BLOCK_ID,)
    assert "@numbered" in parent.tags
    assert "@heading" in big.tags and text(big) == "Big"
    assert "@heading" in title.tags and text(title) == "Title"
    assert card.tags == ()
    assert planned.findings.unread_keys == ["card-ease-factor"]


def test_tasks_are_metalist_tasks_and_dates_and_queries_stay_as_text() -> None:
    planned = plan("pages/p.md", (
        "- TODO call [#A]\n  SCHEDULED: <2024-01-15 Mon>\n- DONE ship\n- LATER read\n- NOW\n"
        "- CANCELED trip\n- TODOS are words\n- {{query (todo now)}}\n"
    ), content_format=CONTENT_RICH)
    call, ship, read, now, trip, words, query = planned.root.children
    assert call.content_html == "call [#A]<br>\nSCHEDULED: &lt;2024-01-15 Mon&gt;"
    assert call.tags == ("@todo",)
    assert (text(ship), ship.tags) == ("ship", ("@done",))
    assert (text(read), read.tags) == ("read", ("@todo",))
    assert now.tags == ("@todo",)
    assert (text(trip), trip.tags) == ("CANCELED trip", ())
    assert (text(words), words.tags) == ("TODOS are words", ())
    assert text(query) == "{{query (todo now)}}"
    assert (planned.findings.task_marker_count, planned.findings.query_count) == (1, 1)


def test_a_tag_in_brackets_is_written_as_the_tag() -> None:
    planned = plan("pages/p.md", "- read #[[science fiction]] soon `#not-a-tag`\n", content_format=CONTENT_RICH)
    block = planned.root.children[0]
    assert text(block) == "read #science-fiction soon #not-a-tag"
    assert block.tags == ("science-fiction",)


def test_a_block_that_is_code_alone_is_a_code_note() -> None:
    planned = plan("pages/p.md", "- ```python\n  print('- not a block')\n  ```\n- ```mermaid\n  graph TD; A-->B\n  ```\n", content_format=CONTENT_RICH)
    code, diagram = planned.root.children
    assert code.tags == ("@code=python",)
    assert text(code) == "print('- not a block')"
    assert diagram.tags == ("@mermaid",)


def test_as_markdown_each_block_keeps_its_markdown() -> None:
    planned = plan("pages/p.md", "- **bold** line\n  next\n", content_format=CONTENT_MARKDOWN)
    assert planned.root.tags[:2] == ("@markdown", "@heading")
    block = planned.root.children[0]
    assert block.tags == ("@markdown",)
    assert text(block) == "**bold** line\\\nnext"


# --- Importing a graph -----------------------------------------------------------------------

def write_graph(folder: Path) -> None:
    files = {
        "pages/Books.md": "tags:: reading\n\n- [[Dune]] is on [[Jan 15th, 2024]]\n- quote ((" + BLOCK_ID + "))\n",
        "pages/Dune.md": "alias:: Arrakis\n\n- The spice\n  id:: " + BLOCK_ID + "\n- ![cover](../assets/cover.png){:height 100, :width 80}\n",
        "pages/Embeds.md": "- {{embed [[Arrakis]]}}\n- {{embed ((" + BLOCK_ID + "))}}\n- [[Nowhere]]\n",
        "journals/2024_01_15.md": "- TODO read [[dune]]\n",
        "logseq/config.edn": "{:journal/page-title-format \"MMM do, yyyy\"}\n",
        "logseq/bak/pages/Books/2024.md": "- an old copy\n",
        "logseq/custom.css": "body {}\n",
        "notes-elsewhere.md": "- not a page\n",
    }
    for path, content in files.items():
        (folder / path).parent.mkdir(parents=True, exist_ok=True)
        (folder / path).write_text(content)
    (folder / "assets").mkdir()
    (folder / "assets" / "cover.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (folder / "assets" / "unused.pdf").write_bytes(b"%PDF-1.4")


def import_graph(folder: Path, *, content_format: str) -> dict:
    return CmdImportObsidianVault(
        source="logseq", folder_path=str(folder), split_mode=SPLIT_PARAGRAPHS, content_format=content_format,
        folder_prefix="Graph", images=KEEP_ORIGINALS, token=TOKEN, imported_at=IMPORTED_AT, folder_name="graph",
        changed_since="", earlier_notes="keep",
    ).execute()


def notes_by_text(store: NoteStore) -> dict[str, str]:
    """Each imported note's id by its plain text (the first one wins)."""
    ids: dict[str, str] = {}
    stack = [note_id for note_id in reversed(store.get_children(None)) if note_id != "mine"]
    while stack:
        note_id = stack.pop()
        line = extract_plain_text_from_note_html(store.get_note(note_id).content)
        if line not in ids:
            ids[line] = note_id
        stack.extend(reversed(store.get_children(note_id)))
    return ids


def test_a_graph_comes_in_page_by_page_and_its_references_lead_to_their_notes(tmp_path: Path, note_store: NoteStore) -> None:
    write_graph(tmp_path)
    before = folder_fingerprint(tmp_path)
    result = import_graph(tmp_path, content_format=CONTENT_RICH)
    roots = [note_id for note_id in note_store.get_children(None) if note_id != "mine"]
    titles = [extract_plain_text_from_note_html(note_store.get_note(note_id).content) for note_id in roots]
    # journals/ then pages/, each A to Z; nothing from logseq/ or outside pages/ and journals/.
    assert titles == ["Jan 15th, 2024", "Books", "Dune", "Embeds"]
    assert result["noteCount"] == 4 + 1 + 2 + 2 + 3
    ids = notes_by_text(note_store)
    spice = ids["The spice"]

    def content(title: str) -> str:
        return note_store.get_note(ids[title]).content

    books_first = note_store.get_children(ids["Books"])[0]
    assert f"[[{ids['Dune']}]]" in note_store.get_note(books_first).content
    assert f"[[{ids['Jan 15th, 2024']}]]" in note_store.get_note(books_first).content
    assert f"[[{spice}]]" in note_store.get_note(note_store.get_children(ids["Books"])[1]).content
    # A page's alias and its name in any case lead to it; an embed shows the note.
    embeds = note_store.get_children(ids["Embeds"])
    assert f"![[{ids['Dune']}]]" in note_store.get_note(embeds[0]).content
    assert f"![[{spice}]]" in note_store.get_note(embeds[1]).content
    # A page Logseq made only by linking to it is no note here: the link stays as written.
    assert "[[Nowhere]]" in note_store.get_note(embeds[2]).content
    journal_task = note_store.get_children(ids["Jan 15th, 2024"])[0]
    assert f"[[{ids['Dune']}]]" in note_store.get_note(journal_task).content
    # The image is stored and shown; its size marks are gone.
    cover = note_store.get_note(note_store.get_children(ids["Dune"])[1]).content
    assert re.search(r"!\[\[[0-9a-f-]{36}\]\]", cover) is not None and "{:height" not in cover
    assert "reading" in note_store.get_note(ids["Books"]).tags
    assert SOURCE_TAG in note_store.get_note(ids["Books"]).tags
    assert content("Embeds") != ""
    assert folder_fingerprint(tmp_path) == before


def test_the_summary_counts_what_the_import_writes(tmp_path: Path, note_store: NoteStore) -> None:
    write_graph(tmp_path)
    preview = CmdPreviewImport(
        source="logseq", folder_path=str(tmp_path), split_mode=SPLIT_PARAGRAPHS, content_format=CONTENT_RICH,
        folder_prefix="Graph", imported_at=IMPORTED_AT, folder_name="graph", changed_since="", earlier_notes="keep",
    ).execute()
    before = len(note_store.list_note_ids())
    import_graph(tmp_path, content_format=CONTENT_RICH)
    assert len(note_store.list_note_ids()) - before == preview["noteCount"]
    assert (preview["fileCount"], preview["taskMarkerCount"], preview["missingLinkCount"]) == (4, 0, 1)
    assert (preview["attachmentCount"], preview["unusedAttachmentCount"]) == (1, 1)


def test_a_folder_without_pages_is_refused(tmp_path: Path, note_store: NoteStore) -> None:
    (tmp_path / "notes.md").write_text("- a\n")
    with pytest.raises(InputRejected, match="holds no Logseq pages"):
        import_graph(tmp_path, content_format=CONTENT_RICH)


def test_collapsed_blocks_are_written_folded(tmp_path: Path, note_store: NoteStore) -> None:
    (tmp_path / "pages").mkdir()
    (tmp_path / "pages" / "p.md").write_text("- folded\n  collapsed:: true\n\t- inside\n")
    import_graph(tmp_path, content_format=CONTENT_RICH)
    ids = notes_by_text(note_store)
    assert note_store.get_note(ids["folded"]).is_collapsed
    assert not note_store.get_note(ids["inside"]).is_collapsed
