"""Shrinking an imported image (docs/design/folder-import-and-file-previews.md, Images
compressed): at most the chosen size on its longest side, saved again at a high quality,
turned upright, without its photo data (location, camera). Only reads the bytes it is given."""

from __future__ import annotations

import warnings
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path, PurePosixPath
from threading import Condition, Lock
from typing import Callable, Dict, List, Tuple

from PIL import Image, ImageOps, UnidentifiedImageError

from app.deployment_profile import runs_on_the_persons_computer
from app.process_memory import release_freed_memory
from app.services.exception_capture import CapturedExceptionContext
from app.utils.byte_sizes import MIB
from app.utils.sampling import spread_sample

# The longest sides a compressed image may keep (the maintainer, 2026-11-01: chosen by size,
# each shown with what it comes to; 2560, sharp full-screen, at first).
HD_SIDE_PX = 1280
FULL_HD_SIDE_PX = 1920
SHARP_FULL_SCREEN_SIDE_PX = 2560
ULTRA_HD_SIDE_PX = 3840
IMAGE_LONGEST_SIDES = (HD_SIDE_PX, FULL_HD_SIDE_PX, SHARP_FULL_SCREEN_SIDE_PX, ULTRA_HD_SIDE_PX)
JPEG_QUALITY = 82
WEBP_QUALITY = 82
# The images compression shrinks: GIF, SVG, HEIC and AVIF come in unchanged.
COMPRESSIBLE_SUFFIXES = frozenset({".jpg", ".jpeg", ".png", ".webp", ".tif", ".tiff", ".bmp"})
# How many images an estimate compresses (at each size): spread from the smallest to the largest.
ESTIMATE_SAMPLE_COUNT = 8
# Images compressed at once, as far as their memory allows (compressed_when_memory_allows).
COMPRESSING_THREADS = 4

# The memory the pictures being compressed may take together, whoever asked for them. On a server
# it is little: a hosted vault has 1 GiB for everything, and four phone photos at once ended the
# process of a new, empty one (2027-01-01). A picture needing more than all of it stays as it is.
_SERVER_PICTURE_MEMORY_MIB = 256
# On the person's own computer, room for the largest picture Pillow opens.
_OWN_COMPUTER_PICTURE_MEMORY_MIB = 5120
# A picture that took this much hands its memory back to the system before the next one counts on
# it: glibc keeps what a thread freed for that thread, and each of the threads would keep its own.
_WORTH_HANDING_BACK_MIB = 64
# Pillow holds a colour picture at 4 bytes a pixel, whether or not it has transparency.
_BYTES_PER_DECODED_PIXEL = 4
# A progressive JPEG is read whole before it is drawn, at full size: 2 bytes for each colour.
_BYTES_PER_PROGRESSIVE_COLOUR = 2
# Pillow's WebP reader keeps its own four pictures beside the one it gives.
_WEBP_READER_PICTURES = 4
# Resizing with transparency works on a copy of the picture; so does changing how its colours are held.
_CONVERTED_PICTURES = 1
# What the format libraries take besides the pictures.
_FORMAT_LIBRARY_MIB = 40

_JPEG = "JPEG"
_PNG = "PNG"
_WEBP = "WEBP"
_KEPT_FORMATS = frozenset({_JPEG, _PNG, _WEBP})
# TIFF and BMP come in as JPEG, or PNG when they have transparency.
_CONVERTED_FORMATS = frozenset({"TIFF", "BMP"})
_CONVERTED_SUFFIXES = frozenset({".tif", ".tiff", ".bmp"})
_SUFFIX_OF_FORMAT = {_JPEG: ".jpg", _PNG: ".png"}
_MIME_OF_FORMAT = {_JPEG: "image/jpeg", _PNG: "image/png", _WEBP: "image/webp"}
_ALPHA_MODES = frozenset({"RGBA", "LA", "PA", "RGBa", "La"})
_TRANSPARENCY = "transparency"
_ICC_PROFILE = "icc_profile"
_CMYK = "CMYK"
_GREY = "L"
_SINGLE_FRAME = 1
_PROGRESSIVE = "progressive"
# Saved as they are held: any other mode is converted first.
_HELD_AS_SAVED_MODES = frozenset({"RGB", "L"})


@dataclass(frozen=True)
class ImageChoice:
    """How an import's images come in: compressed or as they are, and the longest side a
    compressed one keeps (chosen even when not compressing: the screen keeps it)."""

    compresses: bool
    longest_side_px: int

    def __post_init__(self) -> None:
        if self.longest_side_px not in IMAGE_LONGEST_SIDES:
            raise ValueError(f"longest_side_px must be one of {IMAGE_LONGEST_SIDES}: {self.longest_side_px}")


@dataclass(frozen=True)
class CompressedImage:
    content: bytes
    # The file's name, its ending changed when its format was (TIFF and BMP).
    filename: str
    mime_type: str


@dataclass(frozen=True)
class _Shrunk:
    # None when the image is not one compression shrinks (its format, or animated).
    content: bytes | None
    image_format: str


_NOT_SHRUNK = _Shrunk(content=None, image_format="")
# What an image compression leaves alone needs: nothing beyond its file.
_NO_MEMORY = 0


class _SharedMemory:
    """An amount of memory shared by the pictures compressed at once in this process.

    One picture at a time is let in: its file is counted, then read, then the picture itself is
    counted, each once there is room. Only the one being let in ever waits, and those already in
    only give back, so they never wait for each other."""

    def __init__(self) -> None:
        self._entrance = Lock()
        self._changed = Condition()
        self._taken_bytes = 0

    def _take(self, size_bytes: int, *, total_bytes: int) -> None:
        assert 0 <= size_bytes <= total_bytes, "more than all of the memory is never waited for"
        with self._changed:
            self._changed.wait_for(lambda: self._taken_bytes + size_bytes <= total_bytes)
            self._taken_bytes += size_bytes

    def _give_back(self, size_bytes: int) -> None:
        with self._changed:
            self._taken_bytes -= size_bytes
            assert self._taken_bytes >= 0, "a picture gives back what it took"
            self._changed.notify_all()

    @contextmanager
    def admitted(
        self, *, file_bytes: int, read: Callable[[], bytes], memory_needed: Callable[[bytes], int], total_bytes: int,
    ) -> Iterator[bytes | None]:
        """The file's content, its memory and its picture's taken until the block ends; None when
        the two would take more than all there is."""
        if file_bytes > total_bytes:
            yield None
            return
        taken_bytes = 0
        try:
            content: bytes | None = None
            with self._entrance:
                self._take(file_bytes, total_bytes=total_bytes)
                taken_bytes = file_bytes
                content = read()
                picture_bytes = memory_needed(content)
                if file_bytes + picture_bytes <= total_bytes:
                    self._take(picture_bytes, total_bytes=total_bytes)
                    taken_bytes += picture_bytes
                else:
                    content = None
            yield content
        finally:
            if taken_bytes >= _WORTH_HANDING_BACK_MIB * MIB:
                release_freed_memory()
            self._give_back(taken_bytes)


_shared_memory = _SharedMemory()


def picture_memory_bytes() -> int:
    """How much memory the pictures being compressed may take together here."""
    if runs_on_the_persons_computer():
        return _OWN_COMPUTER_PICTURE_MEMORY_MIB * MIB
    return _SERVER_PICTURE_MEMORY_MIB * MIB


def compressed_when_memory_allows(
    path: PurePosixPath, *, size_bytes: int, read_bytes: Callable[[PurePosixPath], bytes], longest_side_px: int,
) -> CompressedImage | None:
    """compressed_image for the file at path, once there is memory for it beside the pictures
    compressed already. None, so the original is kept, for one that needs more than there ever is."""
    if path.suffix.casefold() not in COMPRESSIBLE_SUFFIXES:
        return None
    with _shared_memory.admitted(
        file_bytes=size_bytes, read=lambda: read_bytes(path),
        memory_needed=lambda content: memory_to_compress(content, longest_side_px=longest_side_px),
        total_bytes=picture_memory_bytes(),
    ) as content:
        if content is None:
            return None
        return compressed_image(content, path.name, longest_side_px=longest_side_px)


def memory_to_compress(content: bytes, *, longest_side_px: int) -> int:
    """The most memory compressing the image takes besides its file, from its header alone; 0 for
    one compression leaves as it is. tests/unit/test_image_compression_memory.py measures it."""
    header_capture = CapturedExceptionContext(
        Image.DecompressionBombError,
        OSError,
        SyntaxError,
        UnidentifiedImageError,
        ValueError,
    boundary='app/services/image_compression.py:memory_to_compress:header_capture')
    needed = _NO_MEMORY
    with header_capture:
        needed = _memory_from_header(content, longest_side_px)
    return needed


def _memory_from_header(content: bytes, longest_side_px: int) -> int:
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", Image.DecompressionBombWarning)
        with Image.open(BytesIO(content)) as image:
            if not _is_shrinkable(image):
                return _NO_MEMORY
            whole_pixels = image.width * image.height
            reading_bytes = 0
            if image.format == _JPEG:
                if _PROGRESSIVE in image.info:
                    reading_bytes = whole_pixels * len(image.getbands()) * _BYTES_PER_PROGRESSIVE_COLOUR
                image.draft(image.mode, _fitted_size(image.size, longest_side_px))
            # As drawn upright: the picture, resized across, then down.
            width, height = image.size
            final_width, final_height = _fitted_size(image.size, longest_side_px)
            picture_bytes = width * height * _BYTES_PER_DECODED_PIXEL
            across_bytes = max(final_width * height, width * final_height) * _BYTES_PER_DECODED_PIXEL
            final_bytes = final_width * final_height * _BYTES_PER_DECODED_PIXEL
            kept_bytes = 0
            if image.format == _WEBP:
                kept_bytes = _WEBP_READER_PICTURES * picture_bytes
            if image.mode not in _HELD_AS_SAVED_MODES or _has_alpha(image):
                kept_bytes += _CONVERTED_PICTURES * picture_bytes
            # Turned upright, the picture is beside the one it was turned from.
            drawing_bytes = picture_bytes + max(picture_bytes, across_bytes + final_bytes)
            return _FORMAT_LIBRARY_MIB * MIB + kept_bytes + max(picture_bytes + reading_bytes, drawing_bytes)


def compressed_image(content: bytes, filename: str, *, longest_side_px: int) -> CompressedImage | None:
    """The image in content compressed to at most longest_side_px on its longest side, or
    None to keep the original: not an image this shrinks, one it can't read, or one no
    smaller compressed."""
    if not isinstance(content, bytes):
        raise TypeError("content must be bytes")
    if longest_side_px not in IMAGE_LONGEST_SIDES:
        raise ValueError(f"longest_side_px must be one of {IMAGE_LONGEST_SIDES}: {longest_side_px}")
    name = PurePosixPath(filename)
    if name.suffix.casefold() not in COMPRESSIBLE_SUFFIXES:
        return None
    # The user's files: one that isn't a readable image comes in as it is.
    image_capture = CapturedExceptionContext(
        Image.DecompressionBombError,
        OSError,
        SyntaxError,
        UnidentifiedImageError,
        ValueError,
    boundary='app/services/image_compression.py:compressed_image:image_capture')
    shrunk: _Shrunk | None = None
    with image_capture:
        shrunk = _shrunk(content, longest_side_px)
    if image_capture.captured_exception is not None:
        return None
    if shrunk is None:
        raise RuntimeError("Image compression returned without a result or exception")
    if shrunk.content is None or len(shrunk.content) >= len(content):
        return None
    if shrunk.image_format in _SUFFIX_OF_FORMAT and name.suffix.casefold() in _CONVERTED_SUFFIXES:
        name = name.with_suffix(_SUFFIX_OF_FORMAT[shrunk.image_format])
    return CompressedImage(content=shrunk.content, filename=name.name, mime_type=_MIME_OF_FORMAT[shrunk.image_format])


def estimated_compressed_bytes(
    files: List[Tuple[PurePosixPath, int]], read_bytes: Callable[[PurePosixPath], bytes],
) -> Dict[int, int]:
    """About how many bytes the images at files ((path, size) pairs) take compressed, at each
    of IMAGE_LONGEST_SIDES: a few of them compressed, from the smallest to the largest, and
    the rest taken to shrink alike. Exact when there are no more than ESTIMATE_SAMPLE_COUNT."""
    if not files:
        return {side: 0 for side in IMAGE_LONGEST_SIDES}
    by_size = sorted(files, key=lambda pair: pair[1])
    sample = spread_sample(by_size, ESTIMATE_SAMPLE_COUNT)
    before = sum(size for _path, size in sample)
    total = sum(size for _path, size in by_size)
    jobs = [(path, size, side) for side in IMAGE_LONGEST_SIDES for path, size in sample]
    def compressed_size_of(job: tuple[PurePosixPath, int, int]) -> int:
        path, size, side = job
        return _compressed_size(path, size, side, read_bytes)

    with ThreadPoolExecutor(max_workers=COMPRESSING_THREADS) as executor:
        sizes = list(executor.map(compressed_size_of, jobs))
    after_by_side = {side: 0 for side in IMAGE_LONGEST_SIDES}
    for (_path, _size, side), compressed_size in zip(jobs, sizes):
        after_by_side[side] += compressed_size
    if before == 0:
        return {side: total for side in IMAGE_LONGEST_SIDES}
    return {side: round(total * after / before) for side, after in after_by_side.items()}


def _compressed_size(path: PurePosixPath, size: int, longest_side_px: int, read_bytes: Callable[[PurePosixPath], bytes]) -> int:
    compressed = compressed_when_memory_allows(path, size_bytes=size, read_bytes=read_bytes, longest_side_px=longest_side_px)
    if compressed is None:
        return size
    return len(compressed.content)


def _is_shrinkable(image: Image.Image) -> bool:
    """Whether compression shrinks this kind of image: one of its formats, and not animated."""
    if image.format not in _KEPT_FORMATS | _CONVERTED_FORMATS:
        return False
    return not (hasattr(image, "n_frames") and image.n_frames > _SINGLE_FRAME)


def _has_alpha(image: Image.Image) -> bool:
    return any((image.mode in _ALPHA_MODES, _TRANSPARENCY in image.info))


def _shrunk(content: bytes, longest_side_px: int) -> _Shrunk:
    with warnings.catch_warnings():
        # Pillow's own limit still refuses an image too large to open (DecompressionBombError).
        warnings.simplefilter("ignore", Image.DecompressionBombWarning)
        with Image.open(BytesIO(content)) as image:
            if not _is_shrinkable(image):
                return _NOT_SHRUNK
            source_format = image.format
            assert source_format is not None, "an image compression shrinks has a format"
            if source_format == _JPEG:
                # Decoded at a smaller scale when it is far larger than needed: much faster.
                image.draft(image.mode, _fitted_size(image.size, longest_side_px))
            # In place, here and below: a decoded picture is held once, never beside a copy of it.
            ImageOps.exif_transpose(image, in_place=True)
            upright: Image.Image = image
    has_alpha = _has_alpha(upright)
    output_format = source_format
    if source_format in _CONVERTED_FORMATS:
        output_format = _JPEG
        if has_alpha:
            output_format = _PNG
    mode = "RGB"
    if has_alpha:
        mode = "RGBA"
    elif upright.mode == _GREY:
        mode = _GREY
    working = upright
    if upright.mode != mode:
        working = upright.convert(mode)
    working.thumbnail((longest_side_px, longest_side_px), Image.Resampling.LANCZOS)
    # Only what draws the picture is saved: no photo data (location, camera, XMP).
    options: dict[str, object] = {}
    if _ICC_PROFILE in upright.info and upright.mode != _CMYK:
        options[_ICC_PROFILE] = upright.info[_ICC_PROFILE]
    if output_format == _JPEG:
        options.update(quality=JPEG_QUALITY, optimize=True, progressive=True)
    elif output_format == _WEBP:
        options.update(quality=WEBP_QUALITY)
    else:
        options.update(optimize=True)
    out = BytesIO()
    working.save(out, output_format, **options)
    return _Shrunk(content=out.getvalue(), image_format=output_format)


def _fitted_size(size: Tuple[int, int], longest_side_px: int) -> Tuple[int, int]:
    """size made to fit longest_side_px on its longest side (never larger)."""
    width, height = size
    longest = max(width, height)
    if longest <= longest_side_px:
        return size
    return (max(1, width * longest_side_px // longest), max(1, height * longest_side_px // longest))
