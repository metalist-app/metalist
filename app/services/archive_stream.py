"""A `.tar.gz` made as it is sent: nothing of it is ever a file on this side.

A download of a whole vault can be many gigabytes (docs/future-plans/hosted-own-copy.md), so
it is never held in memory or written to disk first: each member is read a piece at a time,
framed as tar and compressed as gzip on its way out. `tarfile` writes an archive only to a file
it holds until the whole member is in, so the framing is done here, from its own header
(`TarInfo.tobuf`) and the format's block sizes; what comes out is read back by `tarfile` like
any other archive (the tests read every archive made here with it).
"""

from __future__ import annotations

from collections.abc import Iterable, Iterator
from dataclasses import dataclass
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


def tar_pieces(members: Iterable[ArchiveMember], *, modified_at: int) -> Iterator[bytes]:
    """The members as one tar archive, in the order given. A file that is not the size it had
    when its member was described stops the archive there: its header already says the size."""
    written = 0
    for member in members:
        header = _header(member, modified_at=modified_at)
        yield header
        sent = 0
        for piece in _pieces_of(member):
            yield piece
            sent += len(piece)
        if sent != member.size:
            raise RuntimeError(f"{member.name} is {sent} bytes, not the {member.size} its archive header says")
        padding = _zeros_up_to_a_multiple_of(tarfile.BLOCKSIZE, written=sent)
        yield padding
        written += len(header) + sent + len(padding)
    ending = tarfile.NUL * (tarfile.BLOCKSIZE * _END_OF_ARCHIVE_BLOCKS)
    yield ending
    # As tarfile closes an archive: filled up to a whole record.
    yield _zeros_up_to_a_multiple_of(tarfile.RECORDSIZE, written=written + len(ending))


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
