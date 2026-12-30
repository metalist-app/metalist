"""A picture file's size, read from the start of the file when a note draws it, so the page can
keep its space free and fetch it only once it is near (docs/design/hosted-search-stall.md,
"Pictures load as they come near")."""

from __future__ import annotations

import io
import re
from pathlib import Path
from types import SimpleNamespace

import pytest
from PIL import Image

from app.db.file_session import connect_file_reader, live_blob_store
from app.db.files_sql import fetch_file
from app.models.database import SafeSession
from app.security.encryption import clear_encryption_key, set_encryption_required, set_session_dek
from app.security.rendered_html import sanitize_rendered_html
from app.services import file_storage
from app.services.credential_display import CredentialDisplay
from app.services.embedded_references import EmbedRenderContext, render_note_content_with_embeds
from app.services.file_registry import file_registry
from app.services.file_storage import create_file
from app.services.inline_image_dimensions import image_size_from_header

_TOKEN = "token"
_DEK = b"k" * 32
_EXIF_ORIENTATION_TAG = 0x0112
_PHOTO = (400, 300)
_TURNED = (300, 400)


@pytest.fixture(params=["encrypted", "no password"])
def vault(request: pytest.FixtureRequest, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    SafeSession.use_memory_db()
    file_registry.reset()
    is_encrypted = request.param == "encrypted"
    set_encryption_required(is_encrypted)
    clear_encryption_key()
    if is_encrypted:
        set_session_dek(_DEK)
    yield tmp_path
    file_registry.reset()
    clear_encryption_key()
    set_encryption_required(False)
    SafeSession.use_file_db()


def _picture_bytes(fmt: str, size: tuple[int, int], *, orientation: int) -> bytes:
    image = Image.effect_noise(size, 90).convert("RGB")
    exif = Image.Exif()
    exif[_EXIF_ORIENTATION_TAG] = orientation
    buffer = io.BytesIO()
    image.save(buffer, format=fmt, exif=exif)
    return buffer.getvalue()


def _stored(content: bytes, *, name: str, mime_type: str) -> str:
    return create_file(original_filename=name, mime_type=mime_type, content_bytes=content, token=_TOKEN).id


def _photo() -> str:
    return _stored(_picture_bytes("JPEG", _PHOTO, orientation=1), name="photo.jpg", mime_type="image/jpeg")


@pytest.mark.parametrize("orientation", range(1, 9))
def test_a_jpeg_has_the_size_a_browser_shows_it_at(orientation: int) -> None:
    # Orientations 5 to 8 turn a photo on its side, as a phone held upright writes them.
    expected = _PHOTO
    if orientation >= 5:
        expected = _TURNED
    assert image_size_from_header(_picture_bytes("JPEG", _PHOTO, orientation=orientation)) == expected


@pytest.mark.parametrize("cut", range(0, 60, 3))
def test_a_damaged_orientation_leaves_the_size_as_written(cut: int) -> None:
    whole = _picture_bytes("JPEG", _PHOTO, orientation=6)
    start = whole.index(b"Exif\x00\x00") + len(b"Exif\x00\x00")
    end = whole.index(b"\xff\xdb")
    kept = min(start + cut, end)
    damaged = whole[:kept] + b"\xff" * (end - kept) + whole[end:]
    assert image_size_from_header(damaged) in {_PHOTO, _TURNED}


def test_a_stored_picture_tells_its_size(vault: Path) -> None:
    assert file_registry.picture_size_of(_photo()) == _PHOTO


def test_a_picture_larger_than_what_is_read_of_it_tells_its_size(vault: Path) -> None:
    large = (1600, 1200)
    content = _picture_bytes("JPEG", large, orientation=6)
    assert len(content) > file_storage.PICTURE_START_BYTES
    file_id = _stored(content, name="large.jpg", mime_type="image/jpeg")
    assert file_registry.picture_size_of(file_id) == (1200, 1600)


def test_a_picture_is_read_once_and_only_its_start(vault: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    file_id = _stored(_picture_bytes("PNG", (1600, 1200), orientation=1), name="large.png", mime_type="image/png")
    store_class = type(live_blob_store())
    read_range = store_class.read_range
    asked: list[int] = []

    def counted(self, blob_id, seal, *, start, length):
        asked.append(length)
        return read_range(self, blob_id, seal, start=start, length=length)

    monkeypatch.setattr(store_class, "read_range", counted)
    assert [file_registry.picture_size_of(file_id) for _ in range(3)] == [(1600, 1200)] * 3
    assert asked == [file_storage.PICTURE_START_BYTES]


def test_a_picture_whose_start_does_not_say_has_no_size_and_is_not_read_again(
    vault: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    file_id = _stored(b'<svg xmlns="http://www.w3.org/2000/svg"/>', name="drawn.svg", mime_type="image/svg+xml")
    assert file_registry.picture_size_of(file_id) is None
    monkeypatch.setattr(type(live_blob_store()), "read_range", lambda *_args, **_kwargs: pytest.fail("read again"))
    assert file_registry.picture_size_of(file_id) is None


def _blob_path(file_id: str) -> Path:
    with connect_file_reader() as connection:
        row = fetch_file(connection, file_id)
    assert row is not None
    return live_blob_store().path_of(str(row["blob_id"]))


@pytest.mark.parametrize("damage", ["gone", "cut off", "scrambled"])
def test_a_damaged_file_has_no_size_and_its_note_still_draws(vault: Path, damage: str) -> None:
    file_id = _photo()
    path = _blob_path(file_id)
    stored = path.read_bytes()
    path.chmod(0o600)
    if damage == "gone":
        path.unlink()
    elif damage == "cut off":
        path.write_bytes(stored[:10])
    else:
        path.write_bytes(b"\x00" * len(stored))
    assert file_registry.picture_size_of(file_id) is None


def test_a_note_or_a_deleted_file_has_no_picture_size(vault: Path) -> None:
    file_id = _photo()
    assert file_registry.picture_size_of(file_id) == _PHOTO
    file_registry.remove_many({file_id})
    assert file_registry.picture_size_of(file_id) is None
    assert file_registry.picture_size_of("0f0f0f0f-0000-4000-8000-000000000000") is None


def test_locking_the_vault_forgets_picture_sizes(vault: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    file_id = _photo()
    assert file_registry.picture_size_of(file_id) == _PHOTO
    file_registry.reset()
    file_storage.bootstrap_file_registry()
    reads: list[str] = []
    monkeypatch.setattr(file_registry, "_picture_size_reader", lambda asked: reads.append(asked) or (1, 1))
    assert file_registry.picture_size_of(file_id) == (1, 1)
    assert reads == [file_id]


def _drawn(file_id: str, *, tags: str) -> str:
    note = SimpleNamespace(content=f"<div>![[{file_id}]]</div>", tags=tags)
    context = EmbedRenderContext(
        has_note=lambda _note_id: False,
        get_note=lambda note_id: {"holiday": note}[note_id],
        get_children=lambda _note_id: [],
        has_file=file_registry.has_file,
        get_file=lambda asked: file_storage.get_file_reference_record(asked, None),
        is_property_used=lambda _name: False,
        is_shown_in_gallery=lambda _gallery_note_id, _note_id: True,
        static_collapse_arrows=False,
    )
    return sanitize_rendered_html(render_note_content_with_embeds(
        note_id="holiday", content_html=note.content, tags=tags, context=context,
        static_export=False, credentials=CredentialDisplay.DOTS,
    ))


def test_a_drawn_picture_carries_its_size(vault: Path) -> None:
    file_id = _photo()
    assert f'data-file-ref-id="{file_id}" data-picture-size="400/300" data-preview-state="idle"' in _drawn(file_id, tags="")


def test_a_drawn_picture_whose_size_is_unknown_carries_none(vault: Path) -> None:
    file_id = _stored(b'<svg xmlns="http://www.w3.org/2000/svg"/>', name="drawn.svg", mime_type="image/svg+xml")
    drawn = _drawn(file_id, tags="")
    assert "note-file-image-embed" in drawn and "data-picture-size" not in drawn


def test_a_gallerys_tiles_carry_no_size_as_they_have_their_own(vault: Path) -> None:
    file_id = _photo()
    grid = _drawn(file_id, tags="@gallery").partition("meta-gallery-tile")[2]
    assert f'class="note-file-image-embed" data-file-ref-id="{file_id}" data-preview-state="idle"' in grid
    assert "data-picture-size" not in grid


@pytest.mark.parametrize("value, is_kept", [
    ("400/300", True), ("0/300", False), ("400/0", False), ("400", False), ("400/300/2", False),
    ("4000000/1", False), ("400/300;x", False), ("url(x)/1", False),
])
def test_only_a_plain_size_passes_the_rendered_html_check(value: str, is_kept: bool, unchecked_rendered_html_pass) -> None:
    drawn = sanitize_rendered_html(f'<div class="note-file-image-embed" data-picture-size="{value}">x</div>')
    assert (re.search("data-picture-size", drawn) is not None) == is_kept
