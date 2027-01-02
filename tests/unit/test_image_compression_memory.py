"""The pictures being compressed share an amount of memory, small on a server
(docs/design/folder-import-and-file-previews.md, Images compressed): four phone photos at once
ended the process of a new hosted vault, which has 1 GiB for everything (2027-01-01)."""

from __future__ import annotations

from collections.abc import Callable
from io import BytesIO
import json
import os
from pathlib import Path, PurePosixPath
import struct
import subprocess
import sys
import threading
import zlib

from PIL import Image
import pytest

import app.services.image_compression as image_compression
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME
from app.services.image_compression import (
    COMPRESSING_THREADS, IMAGE_LONGEST_SIDES, compressed_when_memory_allows, estimated_compressed_bytes,
    memory_to_compress, picture_memory_bytes,
)
from app.upload_limits import MAX_IN_MEMORY_FILE_BYTES
from app.utils.byte_sizes import MIB

_REPOSITORY = Path(__file__).resolve().parents[2]
_ULTRA_HD = IMAGE_LONGEST_SIDES[-1]
# A phone's usual photo, and its largest at full detail.
_PHOTO_12_MEGAPIXELS = (4032, 3024)
_PHOTO_24_MEGAPIXELS = (5712, 4284)
_PHOTO_48_MEGAPIXELS = (8064, 6048)
# Pillow refuses a picture of more pixels (twice its MAX_IMAGE_PIXELS).
_LARGEST_OPENED = (13376, 13376)
_TIMEOUT_SECONDS = 120
# What Python's threads and the system's own bookkeeping hold beside the pictures.
_KEPT_BETWEEN_PICTURES_MIB = 64
_WAIT_SECONDS = 20


def _flat(size: tuple[int, int], image_format: str, *, mode: str, **options: object) -> bytes:
    """A picture of one colour."""
    out = BytesIO()
    Image.new(mode, size).save(out, image_format, **options)
    return out.getvalue()


def _header_of(size: tuple[int, int], image_format: str, **options: object) -> bytes:
    """A small picture whose header says it has this size: what memory it needs is read from the
    header alone, and making one that large took this process 2 GB."""
    content = bytearray(_flat((16, 16), image_format, mode="RGB", **options))
    width, height = size
    if image_format == "JPEG":
        # The frame's marker, its length and its precision come before the height and width.
        frame = next(at for at in range(len(content)) if content[at:at + 2] in (b"\xff\xc0", b"\xff\xc2"))
        content[frame + 5:frame + 9] = struct.pack(">HH", height, width)
    elif image_format == "PNG":
        # Length, name, then width and height; the chunk's checksum after its 13 bytes.
        content[16:24] = struct.pack(">II", width, height)
        content[29:33] = struct.pack(">I", zlib.crc32(content[12:29]))
    else:
        assert image_format == "WEBP" and content[12:16] == b"VP8L", "saved lossless"
        # After the signature byte: 14 bits of width less one, 14 of height less one.
        bits = struct.unpack("<I", content[21:25])[0] & ~((1 << 28) - 1)
        content[21:25] = struct.pack("<I", bits | (height - 1) << 14 | (width - 1))
    return bytes(content)


@pytest.fixture
def on_a_server(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "hosted")


def test_a_server_has_a_little_memory_for_pictures_and_the_persons_computer_enough_for_any(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    for profile in ("hosted", "self-hosted"):
        monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, profile)
        assert picture_memory_bytes() == 256 * MIB
    monkeypatch.delenv(DEPLOYMENT_VARIABLE_NAME)
    assert _LARGEST_OPENED[0] * _LARGEST_OPENED[1] <= 2 * Image.MAX_IMAGE_PIXELS
    for content in (_header_of(_LARGEST_OPENED, "WEBP", lossless=True), _header_of(_LARGEST_OPENED, "JPEG", progressive=True)):
        needed = memory_to_compress(content, longest_side_px=_ULTRA_HD)
        # With the largest file compression reads whole.
        assert 1024 * MIB < needed <= picture_memory_bytes() - MAX_IN_MEMORY_FILE_BYTES


@pytest.mark.parametrize("size", [_PHOTO_12_MEGAPIXELS, _PHOTO_24_MEGAPIXELS, _PHOTO_48_MEGAPIXELS])
def test_a_phones_photos_are_compressed_on_a_server_at_every_size(size: tuple[int, int], on_a_server: None) -> None:
    content = _header_of(size, "JPEG")
    assert memory_to_compress(content, longest_side_px=_ULTRA_HD) > 100 * MIB
    # As large as such a photo's file is.
    file_bytes = size[0] * size[1] // 2
    for side in IMAGE_LONGEST_SIDES:
        assert file_bytes + memory_to_compress(content, longest_side_px=side) <= picture_memory_bytes(), side


def test_a_picture_needing_more_than_a_server_has_comes_in_as_it_is_and_is_counted_so(
    monkeypatch: pytest.MonkeyPatch, on_a_server: None,
) -> None:
    monkeypatch.setattr(image_compression, "compressed_image", lambda *_arguments, **_options: pytest.fail("it was opened"))
    path = PurePosixPath("Poster.png")
    content = _header_of((10000, 8000), "PNG")
    assert memory_to_compress(content, longest_side_px=_ULTRA_HD) > picture_memory_bytes()

    assert compressed_when_memory_allows(
        path, size_bytes=len(content), read_bytes=lambda _path: content, longest_side_px=_ULTRA_HD,
    ) is None
    assert estimated_compressed_bytes([(path, len(content))], lambda _path: content) == {
        side: len(content) for side in IMAGE_LONGEST_SIDES
    }


def test_a_file_larger_than_all_the_memory_is_not_read(on_a_server: None) -> None:
    def never_read(path: PurePosixPath) -> bytes:
        raise AssertionError(f"{path} was read")

    assert compressed_when_memory_allows(
        PurePosixPath("Scan.tif"), size_bytes=picture_memory_bytes() + 1, read_bytes=never_read, longest_side_px=_ULTRA_HD,
    ) is None


def test_what_compression_leaves_alone_needs_no_memory() -> None:
    assert memory_to_compress(b"not a picture", longest_side_px=_ULTRA_HD) == 0
    assert memory_to_compress(_flat((400, 300), "GIF", mode="P"), longest_side_px=_ULTRA_HD) == 0
    assert compressed_when_memory_allows(
        PurePosixPath("Notes.md"), size_bytes=1, read_bytes=lambda path: pytest.fail(f"{path} was read"), longest_side_px=_ULTRA_HD,
    ) is None


class _Compressions:
    """Stands in for compressing: each picture's work lasts until the test lets it end."""

    def __init__(self, *, needs: dict[str, int]) -> None:
        self._needs = needs
        self._changed = threading.Condition()
        self._may_end: set[str] = set()
        self.running: set[str] = set()
        self.most_bytes_at_once = 0

    def memory(self, content: bytes, *, longest_side_px: int) -> int:
        return self._needs[content.decode()]

    def compress(self, content: bytes, filename: str, *, longest_side_px: int) -> None:
        name = content.decode()
        with self._changed:
            self.running.add(name)
            self.most_bytes_at_once = max(self.most_bytes_at_once, sum(self._needs[each] for each in self.running))
            self._changed.notify_all()
            assert self._changed.wait_for(lambda: name in self._may_end, timeout=_WAIT_SECONDS), f"{name} never ended"
            self.running.remove(name)
            self._changed.notify_all()

    def end(self, name: str) -> None:
        with self._changed:
            self._may_end.add(name)
            self._changed.notify_all()

    def wait_until(self, is_so: Callable[[set[str]], bool]) -> None:
        with self._changed:
            assert self._changed.wait_for(lambda: is_so(self.running), timeout=_WAIT_SECONDS), self.running


def _start(name: str) -> threading.Thread:
    content = name.encode()
    thread = threading.Thread(target=compressed_when_memory_allows, args=(PurePosixPath(f"{name}.jpg"),), kwargs={
        "size_bytes": len(content), "read_bytes": lambda _path: content, "longest_side_px": _ULTRA_HD,
    }, daemon=True)
    thread.start()
    return thread


def test_small_pictures_go_together_and_large_ones_take_turns(monkeypatch: pytest.MonkeyPatch, on_a_server: None) -> None:
    """Every request shares the memory: here each picture comes from a thread of its own."""
    work = _Compressions(needs={"small 1": 40 * MIB, "small 2": 40 * MIB, "large 1": 230 * MIB, "large 2": 230 * MIB})
    monkeypatch.setattr(image_compression, "memory_to_compress", work.memory)
    monkeypatch.setattr(image_compression, "compressed_image", work.compress)

    threads = [_start("small 1"), _start("small 2")]
    work.wait_until(lambda running: running == {"small 1", "small 2"})
    threads += [_start("large 1")]
    work.end("small 1")
    work.wait_until(lambda running: "small 1" not in running)
    assert work.running == {"small 2"}, "a large picture waits for the room it needs"
    work.end("small 2")
    work.wait_until(lambda running: running == {"large 1"})
    threads += [_start("large 2")]
    work.end("large 1")
    work.wait_until(lambda running: running == {"large 2"})
    work.end("large 2")
    for thread in threads:
        thread.join(timeout=_WAIT_SECONDS)
        assert not thread.is_alive()
    assert work.most_bytes_at_once <= picture_memory_bytes()


def test_a_picture_that_fails_gives_its_memory_back(monkeypatch: pytest.MonkeyPatch, on_a_server: None) -> None:
    content = _flat(_PHOTO_12_MEGAPIXELS, "JPEG", mode="RGB")

    def gone(_path: PurePosixPath) -> bytes:
        raise FileNotFoundError("the folder was unplugged")

    # More of them than would fit together, had each kept what it took.
    for _attempt in range(COMPRESSING_THREADS):
        with pytest.raises(FileNotFoundError):
            compressed_when_memory_allows(
                PurePosixPath("Lake.jpg"), size_bytes=picture_memory_bytes(), read_bytes=gone, longest_side_px=_ULTRA_HD,
            )
    assert compressed_when_memory_allows(
        PurePosixPath("Lake.jpg"), size_bytes=len(content), read_bytes=lambda _path: content, longest_side_px=_ULTRA_HD,
    ) is not None


# In a process of its own, whose memory nothing else has used: an estimate, which compresses
# eight photos at each of the four sizes, and how far the process grew for it at most.
_ESTIMATE_SCRIPT = """
import json, sys
from io import BytesIO
from pathlib import PurePosixPath
from PIL import Image
from app.process_memory import peak_process_memory_bytes, process_memory_bytes, release_freed_memory
from app.services.image_compression import compressed_image, estimated_compressed_bytes
width, height, turned = int(sys.argv[1]), int(sys.argv[2]), int(sys.argv[3])
out = BytesIO()
exif = Image.Exif()
exif[0x0112] = turned
# Noise stretched wide: blocks that do not line up with JPEG's own, so the file is as large as a photo's.
picture = Image.effect_noise((width // 5, height // 5), 40).resize((width, height), Image.Resampling.NEAREST).convert("RGB")
picture.save(out, "JPEG", quality=90, exif=exif)
del picture
release_freed_memory()
content = out.getvalue()
files = [(PurePosixPath(f"Photo {number}.jpg"), len(content)) for number in range(8)]
# What the first compression loads (Pillow's libraries) is not counted.
small = BytesIO()
Image.new("RGB", (64, 64)).save(small, "JPEG")
compressed_image(small.getvalue(), "small.jpg", longest_side_px=1280)
before = process_memory_bytes()
sizes = estimated_compressed_bytes(files, lambda _path: bytes(bytearray(content)))
print(json.dumps({"grew": peak_process_memory_bytes() - before, "before": before, "sizes": sizes, "file": len(content)}))
"""


@pytest.mark.parametrize(("size", "turned"), [(_PHOTO_12_MEGAPIXELS, 1), (_PHOTO_24_MEGAPIXELS, 1), (_PHOTO_24_MEGAPIXELS, 6)])
def test_an_estimate_on_a_server_stays_within_the_memory_pictures_may_take(size: tuple[int, int], turned: int) -> None:
    result = subprocess.run(
        [sys.executable, "-c", _ESTIMATE_SCRIPT, str(size[0]), str(size[1]), str(turned)], cwd=_REPOSITORY,
        env={**os.environ, DEPLOYMENT_VARIABLE_NAME: "hosted"}, capture_output=True, encoding="utf-8", timeout=_TIMEOUT_SECONDS,
    )
    assert result.returncode == 0, result.stderr[-3000:]
    measured = json.loads(result.stdout.strip().splitlines()[-1])
    assert all(compressed < 8 * measured["file"] for compressed in measured["sizes"].values()), measured
    # Four at a time, as before, took 900 MiB and more for the larger photos.
    assert measured["grew"] <= (256 + _KEPT_BETWEEN_PICTURES_MIB) * MIB, measured
