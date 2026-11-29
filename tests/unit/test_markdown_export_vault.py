"""The Markdown export of real notes (docs/design/markdown-export.md): one `.md` file, or a
`.zip` with the files beside it; passwords hidden unless included; what an export would hold;
the walkthrough's previews; nothing written to disk."""
from __future__ import annotations

import base64
import io
import json
import zipfile
from dataclasses import dataclass
from datetime import datetime, timezone
from types import SimpleNamespace
from typing import Optional

import pytest
from starlette.requests import Request

import app.api.routes.notes as notes_route
import app.services.html_export as html_export_module
import app.services.markdown_export.vault_export as vault_export
from app.services.markdown_export.document import LAYOUT_OUTLINE, METADATA_DATES_AND_TAGS, METADATA_NONE, ExportOptions
from app.services.markdown_export.note_markdown import LOSS_FILE_LEFT_OUT, LOSS_IMAGE_LEFT_OUT
from app.services.markdown_export.vault_export import (
    FOCUS_ANY, FOCUS_EMBEDS, FOCUS_PASSWORDS, FOCUS_TAGS, ExportScope, build_markdown_export, export_facts,
    preview_markdown,
)

EXPORTED_AT = datetime(2026, 11, 27, 14, 5, tzinfo=timezone.utc)
CREATED = datetime(2026, 11, 1, 9, 30, tzinfo=timezone.utc)
PDF = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb"
PHOTO = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa"
DRAWING = "cccccccc-cccc-cccc-cccc-cccccccccccc"
EMBEDDED = "11111111-1111-1111-1111-111111111111"
PIXEL = base64.b64encode(b"\x89PNG tiny").decode("ascii")
FILES = {
    PDF: ("report.pdf", "application/pdf", "pdf", b"%PDF report bytes"),
    PHOTO: ("photo.png", "image/png", "image", b"\x89PNG photo bytes"),
    DRAWING: ("plan.excalidraw", "application/json", "excalidraw", b'{"elements": []}'),
}


@dataclass(frozen=True)
class _Note:
    id: str
    parent_id: Optional[str]
    content: str
    tags: str
    is_collapsed: bool = False
    created_at: datetime = CREATED
    updated_at: datetime = CREATED


class _Store:
    def __init__(self, notes: list[_Note]) -> None:
        self._notes = {note.id: note for note in notes}

    def has_note(self, note_id: str) -> bool:
        return note_id in self._notes

    def get_note(self, note_id: str) -> _Note:
        return self._notes[note_id]

    def get_children(self, parent_id: Optional[str]) -> list[str]:
        return [note.id for note in self._notes.values() if note.parent_id == parent_id]


NOTES = [
    _Note("trip", None, "<p>Trip to Lisbon</p>", "trips"),
    _Note("picture", "trip", f'<p>A snap <img src="data:image/png;base64,{PIXEL}" alt="tiny"> and again '
                             f'<img src="data:image/png;base64,{PIXEL}"></p>', ""),
    _Note("files", "trip", f"<p>Read [[{PDF}]], see ![[{PHOTO}]] and ![[{DRAWING}]]</p>", ""),
    _Note("login", "trip", "<p>hunter2</p>", "@password"),
    _Note("holder", "trip", f"<p>As planned: ![[{EMBEDDED}]]</p>", ""),
    _Note(EMBEDDED, None, "<p>The plan</p>", "plans"),
    _Note("second", None, "<p>Second root</p>", ""),
]


@pytest.fixture
def vault(monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store(NOTES)
    registry = SimpleNamespace(has_file=lambda file_id: file_id in FILES)
    for module in (vault_export, html_export_module):
        monkeypatch.setattr(module, "note_store", store)
        monkeypatch.setattr(module, "file_registry", registry)

    def record(file_id: str, token: Optional[str]) -> SimpleNamespace:
        name, mime_type, kind, content = FILES[file_id]
        return SimpleNamespace(id=file_id, title=name, original_filename=name, mime_type=mime_type,
                               size_bytes=len(content), thumbnail_kind=kind, first_page_revision=None)

    monkeypatch.setattr(vault_export, "get_file_reference_record", record)
    monkeypatch.setattr(vault_export, "find_file_preview", lambda *, file_id, variant, token: SimpleNamespace(
        mime_type="image/svg+xml", content_bytes=b"<svg>plan</svg>"))
    monkeypatch.setattr(vault_export, "open_file_range", lambda *, file_id, token, start, length: SimpleNamespace(
        pieces=iter([FILES[file_id][3][:5], FILES[file_id][3][5:]])))
    monkeypatch.setattr(vault_export, "search_index", SimpleNamespace(is_property_name_used=lambda name: False))
    def resolve(**scope) -> tuple[list[str], None]:
        # A note with the notes under it; or the view with no search: both roots, everything under them.
        if scope["root_note_id"] is not None:
            return [scope["root_note_id"]], None
        return ["trip", "second"], None

    monkeypatch.setattr(vault_export, "resolve_export_scope", resolve)
    # The vault's tag rules: one about a tag these notes carry, and what it leads to; one about none.
    monkeypatch.setattr(vault_export, "list_rule_lines", lambda: [
        (1, "trips => travel"), (2, "travel => leisure"), (3, "cooking => home")])


def _scope(root: str | None) -> ExportScope:
    return ExportScope(search=None, sort_mode="normal", date_filter=None, file_filter=None,
                       is_untagged_view=False, root_note_id=root)


def _options(**changes) -> ExportOptions:
    choices = {"layout": LAYOUT_OUTLINE, "shows_tags": True, "hidden_metadata": METADATA_NONE,
               "copies_embeds": False, "one_file_per_root": False}
    return ExportOptions(**{**choices, **changes})


def _export(root: str | None, *, includes_files: bool, includes_passwords: bool, **changes):
    return build_markdown_export(
        scope=_scope(root), options=_options(**changes), title="Lisbon: the plan", vault="default",
        exported_at=EXPORTED_AT, includes_files=includes_files, includes_passwords=includes_passwords, token="token")


def _archive(export) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(b"".join(export.chunks))) as archive:
        assert archive.testzip() is None
        return {name: archive.read(name) for name in archive.namelist()}


def test_an_export_without_files_is_one_markdown_file(vault) -> None:
    export = _export("second", includes_files=True, includes_passwords=False)
    assert (export.file_name, export.media_type) == ("Lisbon the plan.md", "text/markdown; charset=utf-8")
    text = b"".join(export.chunks).decode("utf-8")
    assert text == ('---\ntitle: "Lisbon: the plan"\nsource: "one note and the notes under it"\n'
                    'exported: "2026-11-27T14:05:00+00:00"\nvault: "default"\n---\n\n- Second root\n')
    assert export.summary == {"note_count": 1, "document_count": 1, "file_count": 0, "file_bytes": 0,
                              "left_out": {}, "tags_not_standard": [], "rule_count": 0}


RULES_SECTION = ("## MetaList tag rules\n\nMetaList adds the tag on the right to every note the left side matches.\n\n"
                 "```\ntrips => travel\ntravel => leisure\n```\n")


def test_one_file_ends_with_the_rules_about_its_tags(vault) -> None:
    export = _export("trip", includes_files=False, includes_passwords=False)
    text = b"".join(export.chunks).decode("utf-8")
    assert text.endswith("\n\n" + RULES_SECTION)
    assert "cooking" not in text
    assert export.summary["rule_count"] == 2


def test_a_zip_holds_the_rules_as_a_file_of_their_own(vault) -> None:
    files = _archive(_export("trip", includes_files=True, includes_passwords=False))
    assert files["MetaList rules.md"].decode("utf-8") == RULES_SECTION
    assert "MetaList tag rules" not in files["Lisbon the plan.md"].decode("utf-8")


def test_an_export_that_writes_no_tags_writes_no_rules(vault) -> None:
    export = _export("trip", includes_files=False, includes_passwords=False, shows_tags=False)
    assert "MetaList tag rules" not in b"".join(export.chunks).decode("utf-8")
    assert export.summary["rule_count"] == 0
    hidden = _export("trip", includes_files=False, includes_passwords=False, shows_tags=False,
                     hidden_metadata=METADATA_DATES_AND_TAGS)
    assert hidden.summary["rule_count"] == 2


def test_a_note_named_like_the_rules_file_keeps_its_name(vault, monkeypatch: pytest.MonkeyPatch) -> None:
    store = _Store([_Note("rules", None, "<p>MetaList rules</p>", "trips"), _Note("other", None, "<p>Other</p>", "")])
    monkeypatch.setattr(vault_export, "note_store", store)
    monkeypatch.setattr(html_export_module, "note_store", store)
    monkeypatch.setattr(vault_export, "resolve_export_scope", lambda **scope: (["rules", "other"], None))
    files = _archive(_export(None, includes_files=False, includes_passwords=False, one_file_per_root=True))
    assert sorted(files) == ["MetaList rules (2).md", "MetaList rules.md", "Other.md"]
    assert files["MetaList rules (2).md"].decode("utf-8").startswith("## MetaList tag rules\n")


def test_files_and_pictures_go_in_a_zip_beside_the_document(vault) -> None:
    export = _export("trip", includes_files=True, includes_passwords=False)
    assert (export.file_name, export.media_type) == ("Lisbon the plan.zip", "application/zip")
    files = _archive(export)
    assert sorted(files) == [
        "Lisbon the plan.md", "MetaList rules.md", "attachments/image-1.png", "attachments/photo.png", "attachments/plan.excalidraw",
        "attachments/plan.svg", "attachments/report.pdf"]
    document = files["Lisbon the plan.md"].decode("utf-8")
    # The same picture twice is one file; a drawing is its scene file and the picture shown.
    assert "    - A snap ![tiny](attachments/image-1.png) and again ![](attachments/image-1.png)\n" in document
    assert ("    - Read [report.pdf](attachments/report.pdf), see ![photo.png](attachments/photo.png) "
            "and ![plan.excalidraw](attachments/plan.svg)\n") in document
    assert files["attachments/image-1.png"] == b"\x89PNG tiny"
    assert files["attachments/report.pdf"] == b"%PDF report bytes"
    assert files["attachments/plan.excalidraw"] == b'{"elements": []}'
    assert files["attachments/plan.svg"] == b"<svg>plan</svg>"
    assert export.summary["file_count"] == 5 and export.summary["note_count"] == 5


def test_notes_only_leaves_files_out_and_says_how_many(vault) -> None:
    export = _export("trip", includes_files=False, includes_passwords=False)
    assert export.file_name == "Lisbon the plan.md"
    text = b"".join(export.chunks).decode("utf-8")
    assert "    - A snap and again\n" in text
    assert "    - Read report.pdf, see photo.png and plan.excalidraw\n" in text
    assert export.summary["left_out"] == {LOSS_IMAGE_LEFT_OUT: 2, LOSS_FILE_LEFT_OUT: 3, "link_outside": 1}
    assert export.summary["file_count"] == 0


def test_passwords_are_hidden_unless_included(vault) -> None:
    hidden = b"".join(_export("trip", includes_files=False, includes_passwords=False).chunks).decode("utf-8")
    assert "hunter2" not in hidden and "    - ••••••••\n" in hidden
    shown = b"".join(_export("trip", includes_files=False, includes_passwords=True).chunks).decode("utf-8")
    assert "    - `hunter2`\n" in shown


def test_an_embedded_note_is_a_link_or_a_copy(vault) -> None:
    linked = b"".join(_export("trip", includes_files=False, includes_passwords=False).chunks).decode("utf-8")
    # The embedded note is not in this export, so the link is its text.
    assert "    - As planned: The plan\n" in linked
    copied = b"".join(_export("trip", includes_files=False, includes_passwords=False, copies_embeds=True).chunks).decode("utf-8")
    assert "    - As planned:\n\n        The plan\n" in copied


def test_one_file_per_root_note_is_a_zip_of_them(vault) -> None:
    export = _export(None, includes_files=False, includes_passwords=False, one_file_per_root=True)
    assert export.file_name == "Lisbon the plan.zip"
    files = _archive(export)
    assert sorted(files) == ["MetaList rules.md", "Second root.md", "Trip to Lisbon.md"]
    assert files["Second root.md"].decode("utf-8").endswith("- Second root\n")
    assert export.summary["document_count"] == 2


def test_what_an_export_would_hold(vault) -> None:
    facts = export_facts(_scope("trip"), token="token")
    assert (facts.root_count, facts.note_count, facts.notes_with_children, facts.tagged_notes) == (1, 5, 1, 1)
    assert (facts.embed_count, facts.password_count, facts.inline_image_count) == (1, 1, 2)
    assert (facts.file_count, facts.file_bytes) == (3, sum(len(content) for _name, _mime, _kind, content in FILES.values()))
    nothing = export_facts(_scope("second"), token="token")
    assert (nothing.embed_count, nothing.password_count, nothing.file_count, nothing.tagged_notes) == (0, 0, 0, 0)


def _preview(focus: str, **changes) -> str:
    return preview_markdown(scope=_scope(None), options=_options(**changes), focus=focus, includes_files=False,
                            includes_passwords=False, token="token", exported_at=EXPORTED_AT)


def test_a_preview_shows_the_exports_own_notes_starting_at_what_the_choice_is_about(vault) -> None:
    assert _preview(FOCUS_ANY).split("\n")[0] == "- Trip to Lisbon #trips"
    assert _preview(FOCUS_TAGS, shows_tags=False).split("\n")[0] == "- Trip to Lisbon"
    assert _preview(FOCUS_EMBEDS) == "- As planned: The plan"
    assert _preview(FOCUS_EMBEDS, copies_embeds=True) == "- As planned:\n\n    The plan"
    assert _preview(FOCUS_PASSWORDS) == "- ••••••••"
    # No header, and one file whatever the choice.
    assert "---" not in _preview(FOCUS_ANY, one_file_per_root=True)
    with pytest.raises(ValueError):
        _preview("everything")


def test_a_preview_is_cut_to_a_few_notes_and_lines(vault, monkeypatch: pytest.MonkeyPatch) -> None:
    many = [_Note("top", None, "<p>Top</p>", "")] + [_Note(f"n{number}", "top", f"<p>child {number}</p>", "") for number in range(60)]
    store = _Store(many)
    monkeypatch.setattr(vault_export, "note_store", store)
    monkeypatch.setattr(html_export_module, "note_store", store)
    monkeypatch.setattr(vault_export, "resolve_export_scope", lambda **scope: (["top"], None))
    lines = _preview(FOCUS_ANY).split("\n")
    assert len(lines) == vault_export.PREVIEW_NOTE_LIMIT
    assert lines[-1] == "    - child 10"


def _request(**params: str) -> Request:
    query = "&".join(f"{name}={value}" for name, value in params.items())
    return Request({"type": "http", "method": "GET", "path": "/notes/export-markdown", "headers": [],
                    "query_string": query.encode("utf-8")})


PARAMS = {"search_query": "", "tab_id": "tab", "is_untagged_view": "false", "note_id": "second", "title": "Second",
          "layout": "outline", "shows_tags": "true", "hidden_metadata": "none", "copies_embeds": "false",
          "one_file_per_root": "false", "includes_files": "true", "includes_passwords": "false"}


@pytest.fixture
def route(vault, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(notes_route, "_require_bearer_token", lambda request: "token")
    monkeypatch.setattr(notes_route, "note_store", _Store(NOTES))
    monkeypatch.setattr(notes_route, "_resolve_tab_sort_mode", lambda tab_id: "normal")
    monkeypatch.setattr(notes_route, "_resolve_tab_date_filter", lambda tab_id: None)
    monkeypatch.setattr(notes_route, "_resolve_tab_file_filter", lambda tab_id: None)


def test_the_export_route_sends_the_file_with_its_summary(route) -> None:
    response = notes_route.export_notes_markdown(_request(**PARAMS))
    assert response.media_type == "text/markdown; charset=utf-8"
    assert response.headers["content-disposition"] == "attachment; filename*=UTF-8''Second.md"
    assert response.headers["x-metalist-export"] == "notes-markdown-v1"
    assert json.loads(response.headers["x-metalist-export-summary"])["note_count"] == 1


@pytest.mark.parametrize("name, value", [("layout", "folders"), ("shows_tags", "yes"), ("hidden_metadata", "all"),
                                         ("includes_files", ""), ("is_untagged_view", "maybe")])
def test_the_export_route_refuses_a_choice_it_does_not_have(route, name: str, value: str) -> None:
    with pytest.raises(notes_route.HTTPException) as refused:
        notes_route.export_notes_markdown(_request(**{**PARAMS, name: value}))
    assert refused.value.status_code == 400


def test_the_facts_and_preview_routes(route) -> None:
    scope = {name: PARAMS[name] for name in ("search_query", "tab_id", "is_untagged_view")}
    facts = notes_route.export_markdown_facts(_request(**scope, note_id="trip"))
    assert (facts["note_count"], facts["embed_count"], facts["password_count"], facts["file_count"]) == (5, 1, 1, 3)
    assert facts["title"] == "Trip to Lisbon"
    options = {name: value for name, value in PARAMS.items() if name != "title"}
    preview = notes_route.export_markdown_preview(_request(**options, focus="any"))
    assert preview == {"markdown": "- Second root"}
