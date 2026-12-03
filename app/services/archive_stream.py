"""A `.tar.gz` made as it is sent: nothing of it is ever a file on this side.

A download of a whole vault can be many gigabytes (docs/future-plans/hosted-own-copy.md), so
it is never held in memory or written to disk first: each member is read a piece at a time,
framed as tar and compressed as gzip on its way out. `tarfile` writes an archive only to a file
it holds until the whole member is in, so the framing is done here, from its own header
(`TarInfo.tobuf`) and the format's block sizes; what comes out is read back by `tarfile` like
any other archive (the tests read every archive made here with it).
"""

from __future__ import annotations

from collections.abc import Callable, Generator, Iterable, Iterator
from dataclasses import dataclass
import hashlib
from pathlib import Path
import tarfile
import zlib

from app.utils.byte_sizes import MIB

# zlib writes a gzip header and trailer when 16 is added to the window size (zlib's manual, deflateInit2).
_GZIP_CONTAINER = 16
_GZIP_WINDOW = zlib.MAX_WBITS + _GZIP_CONTAINER
# Only the account that saved the archive reads what is unpacked from it.
_OWNER_READS_AND_WRITES = 0o600
# A tar archive ends with two blocks of zeros (POSIX pax, "ustar interchange format").
_END_OF_ARCHIVE_BLOCKS = 2


@dataclass(frozen=True)
class ArchiveMember:
    """One file of the archive: its name inside it, its size, and where its bytes are (given
    whole, or a file read as it is sent)."""

    name: str
    size: int
    source: bytes | Path


@dataclass(frozen=True)
class SentMember:
    """A member that has gone out whole: what a manifest says of it."""

    name: str
    size: int
    sha256: str
    # What it took in the archive: its header, its bytes and the zeros that fill its last block.
    archive_bytes: int


def member_holding(*, name: str, payload: bytes) -> ArchiveMember:
    return ArchiveMember(name=name, size=len(payload), source=payload)


def member_from_file(*, name: str, path: Path) -> ArchiveMember:
    return ArchiveMember(name=name, size=path.stat().st_size, source=path)


def _pieces_of(member: ArchiveMember) -> Iterator[bytes]:
    if isinstance(member.source, bytes):
        yield member.source
        return
    with member.source.open("rb") as handle:
        yield from iter(lambda: handle.read(MIB), b"")


def _header(member: ArchiveMember, *, modified_at: int) -> bytes:
    described = tarfile.TarInfo(name=member.name)
    described.size = member.size
    described.mtime = modified_at
    described.mode = _OWNER_READS_AND_WRITES
    return described.tobuf(format=tarfile.PAX_FORMAT, encoding=tarfile.ENCODING, errors="surrogateescape")


def _zeros_up_to_a_multiple_of(unit: int, *, written: int) -> bytes:
    return tarfile.NUL * (-written % unit)


def _member_pieces(member: ArchiveMember, *, modified_at: int) -> Generator[bytes, None, SentMember]:
    """One member as tar frames it; what went out of it is returned once it is all out. A file
    that is not the size it had when its member was described stops the archive there: its
    header already says the size."""
    header = _header(member, modified_at=modified_at)
    yield header
    digest = hashlib.sha256()
    sent = 0
    for piece in _pieces_of(member):
        digest.update(piece)
        yield piece
        sent += len(piece)
    if sent != member.size:
        raise RuntimeError(f"{member.name} is {sent} bytes, not the {member.size} its archive header says")
    padding = _zeros_up_to_a_multiple_of(tarfile.BLOCKSIZE, written=sent)
    yield padding
    return SentMember(
        name=member.name, size=sent, sha256=digest.hexdigest(), archive_bytes=len(header) + sent + len(padding),
    )


def _members_pieces(members: Iterable[ArchiveMember], *, modified_at: int) -> Generator[bytes, None, tuple[SentMember, ...]]:
    """The members in the order given, each asked for only when the one before is all out."""
    sent: list[SentMember] = []
    for member in members:
        sent.append((yield from _member_pieces(member, modified_at=modified_at)))
    return tuple(sent)


def _end_pieces(sent: Iterable[SentMember]) -> Iterator[bytes]:
    ending = tarfile.NUL * (tarfile.BLOCKSIZE * _END_OF_ARCHIVE_BLOCKS)
    yield ending
    # As tarfile closes an archive: filled up to a whole record.
    written = sum(member.archive_bytes for member in sent) + len(ending)
    yield _zeros_up_to_a_multiple_of(tarfile.RECORDSIZE, written=written)


def tar_pieces(members: Iterable[ArchiveMember], *, modified_at: int) -> Iterator[bytes]:
    """The members as one tar archive, in the order given."""
    sent = yield from _members_pieces(members, modified_at=modified_at)
    yield from _end_pieces(sent)


def tar_pieces_closing_with(
    members: Iterable[ArchiveMember], *, modified_at: int, closing_member: Callable[[tuple[SentMember, ...]], ArchiveMember],
) -> Iterator[bytes]:
    """The members as one tar archive, then one more made from what went out of them: each
    one's size and checksum, taken as it was sent. So an archive whose manifest says every
    member's checksum starts at once and reads no member twice; the manifest is its last
    member (a reader finds members by name, wherever they are)."""
    sent = yield from _members_pieces(members, modified_at=modified_at)
    closing = yield from _members_pieces([closing_member(sent)], modified_at=modified_at)
    yield from _end_pieces((*sent, *closing))


def gzipped(pieces: Iterable[bytes]) -> Iterator[bytes]:
    """The same bytes as one gzip stream. Fastest compression: a vault's archive is mostly
    encrypted files, which no setting makes smaller."""
    compressor = zlib.compressobj(zlib.Z_BEST_SPEED, zlib.DEFLATED, _GZIP_WINDOW)
    for piece in pieces:
        compressed = compressor.compress(piece)
        if compressed != b"":
            yield compressed
    yield compressor.flush()


def tar_gz_pieces(members: Iterable[ArchiveMember], *, modified_at: int) -> Iterator[bytes]:
    return gzipped(tar_pieces(members, modified_at=modified_at))


def tar_gz_pieces_closing_with(
    members: Iterable[ArchiveMember], *, modified_at: int, closing_member: Callable[[tuple[SentMember, ...]], ArchiveMember],
) -> Iterator[bytes]:
    return gzipped(tar_pieces_closing_with(members, modified_at=modified_at, closing_member=closing_member))
