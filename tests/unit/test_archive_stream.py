"""A .tar.gz made as it is sent (app/services/archive_stream.py): every archive made here is read
back with tarfile, as a restore reads a backup."""

from __future__ import annotations

import gzip
import io
from pathlib import Path
import tarfile

import pytest

from app.services.archive_stream import member_from_file, member_holding, tar_gz_pieces, tar_pieces

MODIFIED_AT = 1_796_299_200
BLOCK = 512
RECORD = 10_240
# Longer than the 100 characters a tar header holds: the name goes in an extended header.
LONG_NAME = "files/blobs/ab/" + "c" * 120 + ".mlb"


def _read_back(pieces: list[bytes]) -> dict[str, bytes]:
    with tarfile.open(fileobj=io.BytesIO(b"".join(pieces)), mode="r:gz") as archive:
        return {member.name: archive.extractfile(member).read() for member in archive.getmembers()}


def test_every_member_reads_back_as_it_was_given(tmp_path: Path) -> None:
    # Sizes around a block's edge, and one read in several pieces.
    contents = {"empty": b"", "one-block": b"x" * BLOCK, "odd": b"y" * (BLOCK + 1), LONG_NAME: bytes(range(256)) * 9_000}
    for index, content in enumerate(contents.values()):
        (tmp_path / str(index)).write_bytes(content)
    members = [member_holding(name="manifest.json", payload=b'{"files": []}')]
    members += [member_from_file(name=name, path=tmp_path / str(index)) for index, name in enumerate(contents)]

    pieces = list(tar_gz_pieces(members, modified_at=MODIFIED_AT))

    assert _read_back(pieces) == {"manifest.json": b'{"files": []}', **contents}
    # In the order given: a restore reads the manifest first.
    with tarfile.open(fileobj=io.BytesIO(b"".join(pieces)), mode="r:gz") as archive:
        described = archive.getmembers()
    assert [member.name for member in described] == ["manifest.json", *contents]
    assert all(member.isfile() and member.mtime == MODIFIED_AT and member.mode == 0o600 for member in described)


def test_the_archive_is_one_gzip_stream_of_whole_tar_records(tmp_path: Path) -> None:
    (tmp_path / "note").write_bytes(b"z" * 700)
    pieces = list(tar_gz_pieces([member_from_file(name="note", path=tmp_path / "note")], modified_at=MODIFIED_AT))

    assert b"" not in pieces
    unpacked = gzip.decompress(b"".join(pieces))
    assert len(unpacked) % RECORD == 0
    assert unpacked.endswith(b"\0" * (2 * BLOCK))


def test_nothing_is_read_before_it_is_asked_for(tmp_path: Path) -> None:
    (tmp_path / "large").write_bytes(b"q" * (3 * 1024 * 1024))
    pieces = tar_pieces([member_from_file(name="large", path=tmp_path / "large")], modified_at=MODIFIED_AT)

    header = next(pieces)
    first = next(pieces)

    # A file is sent a piece at a time, never held whole.
    assert len(header) == BLOCK and len(first) == 1024 * 1024


def test_a_file_that_changed_size_stops_the_archive(tmp_path: Path) -> None:
    path = tmp_path / "growing"
    path.write_bytes(b"a" * 10)
    member = member_from_file(name="growing", path=path)
    path.write_bytes(b"a" * 11)

    with pytest.raises(RuntimeError, match="growing is 11 bytes, not the 10 its archive header says"):
        list(tar_pieces([member], modified_at=MODIFIED_AT))
