"""A form whose files have to be held whole in memory to be used: an edited drawing's content
and its previews (docs/design/file-storage.md). It is read as it arrives, by MetaList's own
reader (streaming_upload.py). The web framework's form parser would write a file over 1 MiB to
a temporary file, where a vault with a password would have it unencrypted (docs/BUGS.md,
2026-12-02), so no route declares a form field or file for it to parse
(tests/unit/test_held_upload.py holds that).

A route takes the form as a dependency, so it is read before the route's transaction opens:
a slow upload holds up nobody else's change."""

from __future__ import annotations

from collections.abc import Awaitable, Callable, Mapping
from dataclasses import dataclass
from http import HTTPStatus

from fastapi import HTTPException, Request

from app.api.streaming_upload import FilePart, receive_uploads
from app.upload_limits import MAX_IN_MEMORY_FILE_BYTES


@dataclass(frozen=True, slots=True)
class HeldUpload:
    """The form's files by field name, each whole, and its one number."""

    files: Mapping[str, bytes]
    number: int


class _HeldFile:
    def __init__(self) -> None:
        self._pieces: list[bytes] = []
        self._size = 0

    def write(self, content: bytes) -> None:
        self._size += len(content)
        if self._size > MAX_IN_MEMORY_FILE_BYTES:
            raise HTTPException(status_code=HTTPStatus.REQUEST_ENTITY_TOO_LARGE, detail="Attachment exceeds the configured size limit")
        self._pieces.append(content)

    def content(self) -> bytes:
        content = b"".join(self._pieces)
        assert len(content) == self._size
        return content


def _refused(detail: str) -> HTTPException:
    return HTTPException(status_code=HTTPStatus.UNPROCESSABLE_ENTITY, detail=detail)


def _number(fields: Mapping[str, str], name: str) -> int:
    if name not in fields:
        raise _refused(f"The form must include {name}")
    sent = fields[name].strip()
    if not sent.isascii() or not sent.isdigit():
        raise _refused(f"{name} must be a whole number")
    return int(sent)


def held_upload_reader(*, file_fields: frozenset[str], number_field: str) -> Callable[[Request], Awaitable[HeldUpload]]:
    """A route's dependency that reads its form: one file for each of file_fields, held whole,
    and the number sent as number_field. Any other file, or one sent twice, is refused before
    it is held."""
    assert file_fields and number_field not in file_fields

    async def read(request: Request) -> HeldUpload:
        held: dict[str, _HeldFile] = {}

        def hold(part: FilePart, _fields: Mapping[str, str]) -> _HeldFile:
            if part.field_name not in file_fields or part.field_name in held:
                raise _refused(f"The form takes one file for each of: {', '.join(sorted(file_fields))}")
            held[part.field_name] = _HeldFile()
            return held[part.field_name]

        fields = await receive_uploads(request, open_sink=hold)
        if set(held) != file_fields:
            raise _refused(f"The form must include a file for each of: {', '.join(sorted(file_fields))}")
        return HeldUpload(files={name: file.content() for name, file in held.items()}, number=_number(fields, number_field))

    return read
