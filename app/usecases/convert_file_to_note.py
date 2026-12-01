"""Convert to Note (docs/ready-to-build/files-shown-not-copied.md §6): one change to the card's
note, undone in one step. The file stays stored, as any file no note shows does, until Trim
Unused Files; so Undo, which puts the card back, finds it."""

from __future__ import annotations

from dataclasses import dataclass
from typing import Dict

from app.services import undo_state
from app.services.file_registry import file_registry
from app.services.file_storage import download_file, get_file_reference_record
from app.services.file_to_note import converts_to_note, note_with_file_text
from app.services.file_view import MAX_VIEW_TEXT_BYTES
from app.services.input_errors import InputRejected
from app.services.plain_text import file_text
from app.services.store import store
from app.services.sync import generate_new_uuid
from app.usecases.base import QueryCommand
from app.usecases.update_content import apply_update_content
from app.utils.byte_sizes import MIB


def _text_of_file(file_id: str, token: str) -> tuple[str, str]:
    """The file's name and text, or a refusal that says why it cannot become a note."""
    file_name = file_registry.title_of(file_id)
    if file_name is None:
        raise InputRejected("That file is no longer in this vault. Nothing was changed.")
    if not converts_to_note(file_name):
        raise InputRejected("Only text and Markdown files can become a note.")
    # The viewer shows a text file's first part only beyond this; a note holds all of it or nothing.
    if get_file_reference_record(file_id, token).size_bytes > MAX_VIEW_TEXT_BYTES:
        raise InputRejected(f"That file is over {MAX_VIEW_TEXT_BYTES // MIB} MB, too large for a note. It stays a file.")
    return file_name, file_text(download_file(file_id, token).content_bytes)


@dataclass
class CmdConvertFileToNote(QueryCommand):
    note_id: str
    file_id: str
    occurrence_index: int
    token: str
    client_id: str
    undo_context: str
    viewport: Dict[str, object]

    def execute(self) -> Dict[str, object]:
        record = store.get(self.note_id)
        if not isinstance(record.content, str):
            raise TypeError("note content must be a string")
        if not isinstance(record.tags, str):
            raise TypeError("note tags must be a string")
        file_name, text = _text_of_file(self.file_id, self.token)
        converted = note_with_file_text(
            content_html=record.content, tags=record.tags, file_id=self.file_id,
            occurrence_index=self.occurrence_index, file_name=file_name, text=text,
        )
        apply_update_content(self.note_id, converted.content_html, converted.tags, self.token)
        # What the save stored, cleaned as any save is.
        stored = store.get(self.note_id)
        undo_state.record_update(
            self.client_id,
            self.undo_context,
            self.note_id,
            before=record.content,
            after=stored.content,
            before_tags=record.tags,
            after_tags=stored.tags,
            viewport=self.viewport,
        )
        return {"status": "converted", "content": stored.content, "tags": stored.tags, "updateUUID": generate_new_uuid()}
