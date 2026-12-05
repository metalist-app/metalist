"""Saving a drawing or its previews holds each file whole in memory, read as it arrives
(app/api/held_upload.py): nothing of it is written to a temporary file, where a vault with a
password would have it unencrypted (docs/BUGS.md, found 2026-12-02). The web framework's own
form parser does that to a file over 1 MiB, so no route may use it."""

from __future__ import annotations

import ast
from collections import namedtuple
from http import HTTPStatus
import json
import os
from pathlib import Path
import tempfile

from fastapi import FastAPI
from fastapi.responses import JSONResponse
from fastapi.testclient import TestClient
import pytest
from starlette import formparsers

from app.api import held_upload, upload_limits
from app.api.routes.files import router as files_router
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required, set_session_dek
from app.services import disk_space
from app.services.file_registry import file_registry
from app.services.input_errors import InputRejected

_HEADERS = {"Authorization": "Bearer fixture"}
_BOUNDARY = "testboundary"
_EXCALIDRAW = "application/vnd.excalidraw+json"
_SVG = "image/svg+xml"
_Usage = namedtuple("_Usage", "total used free")
# Over the 1 MiB at which the web framework's form parser moves a file to the temp folder.
_OVER_THE_SPOOL = 3_000_000
_FIRST_REVISION = "1"
_SMALL_LIMIT = 64
_APP = Path(__file__).resolve().parents[2] / "app"
_WEB_FRAMEWORKS = {"fastapi", "starlette"}
# What makes the web framework parse a form: a declared file or form field.
_FORM_PARSER_NAMES = {"UploadFile", "File", "Form"}


def _scene(padding: int) -> bytes:
    scene = {"type": "excalidraw", "version": 2, "elements": [], "appState": {}, "files": {"pasted": "a" * padding}}
    return json.dumps(scene).encode()


def _preview(padding: int) -> bytes:
    return b'<svg xmlns="http://www.w3.org/2000/svg"><!--' + b"a" * padding + b"--></svg>"


@pytest.fixture(params=[False, True], ids=["no-password", "password"])
def vault(request, tmp_path: Path, monkeypatch):
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    SafeSession.use_memory_db()
    set_encryption_required(request.param)
    if request.param:
        set_session_dek(os.urandom(32))
    file_registry.reset()
    monkeypatch.setattr(disk_space.shutil, "disk_usage", lambda _path: _Usage(10**13, 0, 10**13))
    app = FastAPI()
    app.add_middleware(upload_limits.UploadLimitMiddleware)
    app.include_router(files_router)

    @app.exception_handler(InputRejected)
    async def rejected(_request, exc):
        return JSONResponse({"detail": str(exc)}, status_code=HTTPStatus.BAD_REQUEST)

    yield TestClient(app, raise_server_exceptions=False)
    file_registry.reset()
    clear_encryption_key()
    set_encryption_required(False)


@pytest.fixture
def drawing(vault) -> str:
    created = vault.post("/files/upload", headers=_HEADERS, files={"file": ("Map.excalidraw", _scene(0), _EXCALIDRAW)})
    assert created.status_code == HTTPStatus.OK, created.text
    return created.json()["file_id"]


@pytest.fixture
def no_temporary_files(monkeypatch):
    """Any temporary file made from here on fails the test."""
    def refuse(*_args, **_kwargs):
        raise AssertionError("a temporary file was made while a drawing was saved")

    monkeypatch.setattr(formparsers, "SpooledTemporaryFile", refuse)
    for maker in ("SpooledTemporaryFile", "TemporaryFile", "NamedTemporaryFile", "mkstemp"):
        monkeypatch.setattr(tempfile, maker, refuse)


def _save(vault, file_id: str, content: bytes, *, revision: str):
    return vault.put(
        f"/files/{file_id}/content", headers=_HEADERS,
        files={"file": ("Map.excalidraw", content, _EXCALIDRAW)}, data={"expected_revision": revision},
    )


def _save_previews(vault, file_id: str, *, light: bytes, dark: bytes, revision: str):
    return vault.put(
        f"/files/{file_id}/previews", headers=_HEADERS,
        files={"light": ("light.svg", light, _SVG), "dark": ("dark.svg", dark, _SVG)}, data={"content_revision": revision},
    )


def test_a_large_drawing_is_saved_without_a_temporary_file(vault, drawing, no_temporary_files) -> None:
    content = _scene(_OVER_THE_SPOOL)

    saved = _save(vault, drawing, content, revision=_FIRST_REVISION)

    assert saved.status_code == HTTPStatus.OK, saved.text
    assert saved.json() == {"file_id": drawing, "content_revision": 2, "size_bytes": len(content)}
    assert vault.get(f"/files/{drawing}/download", headers=_HEADERS).content == content


def test_large_previews_are_saved_without_a_temporary_file(vault, drawing, no_temporary_files) -> None:
    light, dark = _preview(_OVER_THE_SPOOL), _preview(_OVER_THE_SPOOL + 1)

    saved = _save_previews(vault, drawing, light=light, dark=dark, revision=_FIRST_REVISION)

    assert saved.status_code == HTTPStatus.OK, saved.text
    assert vault.get(f"/files/{drawing}/previews/light", headers=_HEADERS).content == light
    assert vault.get(f"/files/{drawing}/previews/dark", headers=_HEADERS).content == dark


@pytest.mark.parametrize("over_by", [0, 1])
def test_a_file_is_held_up_to_the_limit_and_refused_over_it(vault, drawing, monkeypatch, over_by: int) -> None:
    monkeypatch.setattr(held_upload, "MAX_IN_MEMORY_FILE_BYTES", _SMALL_LIMIT)
    light = _preview(0)
    dark = light + b" " * (_SMALL_LIMIT + over_by - len(light))

    saved = _save_previews(vault, drawing, light=light, dark=dark, revision=_FIRST_REVISION)

    if over_by:
        assert saved.status_code == HTTPStatus.REQUEST_ENTITY_TOO_LARGE
        assert vault.get(f"/files/{drawing}/previews/light", headers=_HEADERS).status_code != HTTPStatus.OK
    else:
        assert saved.status_code == HTTPStatus.OK, saved.text


def _part(name: str, content: bytes) -> bytes:
    header = f'--{_BOUNDARY}\r\nContent-Disposition: form-data; name="{name}"; filename="{name}.svg"\r\nContent-Type: {_SVG}\r\n\r\n'
    return header.encode() + content + b"\r\n"


def _number(name: str, value: str) -> bytes:
    return f'--{_BOUNDARY}\r\nContent-Disposition: form-data; name="{name}"\r\n\r\n{value}\r\n'.encode()


def _form(*parts: bytes) -> bytes:
    return b"".join(parts) + f"--{_BOUNDARY}--\r\n".encode()


@pytest.mark.parametrize(
    "body",
    [
        _form(_part("light", _preview(0)), _number("content_revision", _FIRST_REVISION)),
        _form(_part("light", _preview(0)), _part("dark", _preview(0))),
        _form(_part("light", _preview(0)), _part("dark", _preview(0)), _number("content_revision", "two")),
        _form(_part("light", _preview(0)), _part("dark", _preview(0)), _part("sepia", _preview(0)), _number("content_revision", _FIRST_REVISION)),
        _form(_part("light", _preview(0)), _part("light", _preview(0)), _part("dark", _preview(0)), _number("content_revision", _FIRST_REVISION)),
    ],
    ids=["a-file-missing", "no-revision", "revision-not-a-number", "a-file-nobody-asked-for", "a-file-sent-twice"],
)
def test_a_form_that_is_not_what_the_page_sends_is_refused(vault, drawing, body: bytes) -> None:
    refused = vault.put(
        f"/files/{drawing}/previews", content=body,
        headers={**_HEADERS, "Content-Type": f"multipart/form-data; boundary={_BOUNDARY}"},
    )

    assert refused.status_code == HTTPStatus.UNPROCESSABLE_ENTITY, refused.text
    assert vault.get(f"/files/{drawing}/previews/light", headers=_HEADERS).status_code != HTTPStatus.OK


def test_a_form_larger_than_it_said_is_refused_plainly(vault, drawing, monkeypatch, no_temporary_files) -> None:
    """A request that doesn't say its size is counted as it arrives (upload_limits.py)."""
    monkeypatch.setattr(upload_limits, "MAX_IN_MEMORY_REQUEST_BYTES", _SMALL_LIMIT)
    body = _form(_part("light", _preview(_SMALL_LIMIT)), _part("dark", _preview(_SMALL_LIMIT)), _number("content_revision", _FIRST_REVISION))

    def pieces():
        yield body[:_SMALL_LIMIT]
        yield body[_SMALL_LIMIT:]

    refused = vault.put(
        f"/files/{drawing}/previews", content=pieces(),
        headers={**_HEADERS, "Content-Type": f"multipart/form-data; boundary={_BOUNDARY}"},
    )

    assert refused.status_code == HTTPStatus.REQUEST_ENTITY_TOO_LARGE
    assert refused.json() == {"detail": "Upload exceeds the configured size limit"}


def test_no_route_reads_its_body_with_the_frameworks_form_parser() -> None:
    """A form field or file declared in a route's signature, or request.form(), is parsed by
    the web framework, which writes a file over 1 MiB to the temp folder. A form is read with
    streaming_upload.py (a file of any size) or held_upload.py (files held whole)."""
    found = []
    for path in sorted(_APP.rglob("*.py")):
        tree = ast.parse(path.read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if isinstance(node, ast.ImportFrom) and node.module is not None and node.module.split(".")[0] in _WEB_FRAMEWORKS:
                found += [f"{path.relative_to(_APP)}: imports {alias.name}" for alias in node.names if alias.name in _FORM_PARSER_NAMES]
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute) and node.func.attr == "form":
                found.append(f"{path.relative_to(_APP)}:{node.lineno}: calls .form()")

    assert found == []
