from __future__ import annotations

from datetime import date
from types import SimpleNamespace

import pytest

import app.services.undo_state as undo_state_module
import app.usecases.update_content as update_content_module


def test_update_content_saves_and_records_previous_tags(monkeypatch) -> None:
    undo_calls: list[dict[str, object]] = []
    activity_calls: list[dict[str, object]] = []
    record = SimpleNamespace(content="before", tags="old-tag")

    monkeypatch.setattr(update_content_module.store, "get", lambda note_id: record)
    monkeypatch.setattr(update_content_module, "sanitize_note_html", lambda content: content)
    monkeypatch.setattr(update_content_module, "apply_update_content", lambda *args: None)
    monkeypatch.setattr(undo_state_module, "record_edit_pass_update", lambda *args, **kwargs: undo_calls.append(kwargs))
    monkeypatch.setattr(update_content_module, "generate_new_uuid", lambda: "update-1")
    monkeypatch.setattr(update_content_module, "current_local_date", lambda: date(2026, 8, 21))
    monkeypatch.setattr(update_content_module, "note_revision", lambda note_id: 4)
    monkeypatch.setattr(
        update_content_module,
        "record_explicit_tag_additions",
        lambda **kwargs: activity_calls.append(kwargs) or True,
    )

    result = update_content_module.CmdUpdateContent(
        note_id="note-1",
        content="after",
        tags="new-tag",
        base_revision=4,
        edit_pass="pass-1",
        token="token",
        client_id="client-1",
        undo_context="tab-1",
        viewport={},
    ).execute()

    assert result == {"status": "success", "updateUUID": "update-1", "revision": 4}
    assert len(undo_calls) == 1
    assert undo_calls[0]["before_tags"] == "old-tag"
    assert undo_calls[0]["after_tags"] == "new-tag"
    assert activity_calls == [
        {
            "before_tags": "old-tag",
            "after_tags": "new-tag",
            "token": "token",
            "interacted_on": date(2026, 8, 21),
        }
    ]


def _save(monkeypatch, *, saved_content: str, sent_content: str, current_revision: int, base_revision: int) -> list[str]:
    """Saves sent_content over a note holding saved_content at current_revision; what was applied."""
    applied: list[str] = []
    monkeypatch.setattr(update_content_module.store, "get", lambda note_id: SimpleNamespace(content=saved_content, tags="shopping"))
    monkeypatch.setattr(update_content_module, "sanitize_note_html", lambda content: content)
    monkeypatch.setattr(update_content_module, "apply_update_content", lambda note_id, content, tags, token: applied.append(content))
    monkeypatch.setattr(undo_state_module, "record_edit_pass_update", lambda *args, **kwargs: None)
    monkeypatch.setattr(update_content_module, "record_explicit_tag_additions", lambda **kwargs: True)
    monkeypatch.setattr(update_content_module, "generate_new_uuid", lambda: "update-1")
    monkeypatch.setattr(update_content_module, "current_local_date", lambda: date(2026, 11, 28))
    monkeypatch.setattr(update_content_module, "note_revision", lambda note_id: current_revision)
    update_content_module.CmdUpdateContent(
        note_id="note-1", content=sent_content, tags="shopping", base_revision=base_revision, edit_pass="pass-1",
        token="token", client_id="client-1", undo_context="tab-1", viewport={},
    ).execute()
    return applied


# Step 4 (commit-and-shutdown-protocol.md §3.3–3.4): a save made from an older revision would
# overwrite what another view saved since, so it is refused.
def test_a_save_from_an_older_revision_is_refused(monkeypatch) -> None:
    with pytest.raises(update_content_module.NoteChangedElsewhere):
        _save(monkeypatch, saved_content="Changed elsewhere", sent_content="Typed here", current_revision=5, base_revision=4)


def test_a_save_from_the_current_revision_applies(monkeypatch) -> None:
    assert _save(monkeypatch, saved_content="Before", sent_content="Typed here", current_revision=5, base_revision=5) == ["Typed here"]


# A save sent again after its answer was lost arrives with the revision it started from; it
# changes nothing, so it is answered as saved rather than refused.
def test_a_save_that_changes_nothing_is_answered_whatever_its_revision(monkeypatch) -> None:
    assert _save(monkeypatch, saved_content="Typed here", sent_content="Typed here", current_revision=6, base_revision=5) == ["Typed here"]
