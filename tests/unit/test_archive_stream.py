"""A .tar.gz made as it is sent (app/services/archive_stream.py): every archive made here is read
back with tarfile, as a restore reads a backup."""

from __future__ import annotations

import gzip
import hashlib
import io
import json
from pathlib import Path
import tarfile

import pytest

from app.services.archive_stream import (
    ArchiveMember,
    SentMember,
    member_from_file,
    member_holding,
    tar_gz_pieces,
    tar_gz_pieces_closing_with,
    tar_pieces,
    tar_pieces_closing_with,
)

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
    # In the order given.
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


# --- An archive closed by a member made from what was sent (the own copy's manifest) ---


def _manifest_of(sent: tuple[SentMember, ...]) -> ArchiveMember:
    listed = [{"name": member.name, "size": member.size, "sha256": member.sha256} for member in sent]
    return member_holding(name="manifest.json", payload=json.dumps(listed).encode("utf-8"))


def test_the_closing_member_says_what_went_out_of_each_member(tmp_path: Path) -> None:
    contents = {"notes.db": b"n" * (BLOCK + 7), "empty": b"", LONG_NAME: bytes(range(256)) * 9_000}
    for index, content in enumerate(contents.values()):
        (tmp_path / str(index)).write_bytes(content)
    members = [member_from_file(name=name, path=tmp_path / str(index)) for index, name in enumerate(contents)]

    pieces = list(tar_gz_pieces_closing_with(members, modified_at=MODIFIED_AT, closing_member=_manifest_of))

    read_back = _read_back(pieces)
    assert {name: read_back[name] for name in contents} == contents
    assert json.loads(read_back["manifest.json"]) == [
        {"name": name, "size": len(content), "sha256": hashlib.sha256(content).hexdigest()} for name, content in contents.items()
    ]
    # The last member, and the archive still ends on a whole record.
    with tarfile.open(fileobj=io.BytesIO(b"".join(pieces)), mode="r:gz") as archive:
        assert [member.name for member in archive.getmembers()] == [*contents, "manifest.json"]
    assert len(gzip.decompress(b"".join(pieces))) % RECORD == 0


def test_the_archive_starts_before_any_later_member_is_looked_at(tmp_path: Path) -> None:
    # The hosted service, 2026-12-03: a download that reads a large vault before its first
    # byte is silent for minutes, and a silent connection gets cut.
    (tmp_path / "first").write_bytes(b"f" * (3 * 1024 * 1024))
    looked_at: list[str] = []

    def members():
        for name in ("first", "second"):
            looked_at.append(name)
            # The second is not there at all yet: it is only looked at when its turn comes.
            yield member_from_file(name=name, path=tmp_path / name)

    made: list[tuple[SentMember, ...]] = []

    def closing(sent: tuple[SentMember, ...]) -> ArchiveMember:
        made.append(sent)
        return _manifest_of(sent)

    pieces = tar_pieces_closing_with(members(), modified_at=MODIFIED_AT, closing_member=closing)

    header = next(pieces)
    first = next(pieces)
    assert len(header) == BLOCK and len(first) == 1024 * 1024
    assert looked_at == ["first"] and made == []

    (tmp_path / "second").write_bytes(b"s" * 10)
    rest = list(pieces)
    assert looked_at == ["first", "second"]
    assert [member.name for member in made[0]] == ["first", "second"]
    with tarfile.open(fileobj=io.BytesIO(header + first + b"".join(rest)), mode="r:") as archive:
        assert [member.name for member in archive.getmembers()] == ["first", "second", "manifest.json"]


def test_a_member_that_fails_leaves_an_archive_with_no_closing_member(tmp_path: Path) -> None:
    (tmp_path / "there").write_bytes(b"t" * 10)
    members = (member_from_file(name=name, path=tmp_path / name) for name in ("there", "gone"))
    sent_so_far: list[bytes] = []

    with pytest.raises(FileNotFoundError):
        for piece in tar_pieces_closing_with(members, modified_at=MODIFIED_AT, closing_member=_manifest_of):
            sent_so_far.append(piece)

    assert b"manifest.json" not in b"".join(sent_so_far)
