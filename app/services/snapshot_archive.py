"""A hosted vault's snapshot, packed as the archive a person's own MetaList restores
(docs/future-plans/hosted-own-copy.md, "Decided 2026-12-03", item 6).

A closed account's vault does not run, so it cannot send its own copy (own_copy.py). The hosted
service still holds the vault's snapshots (hosted_snapshot.py), and the promise is that the own
copy can be downloaded in every account state. So the service runs this on one of them:

    metalist-pack-snapshot --snapshot <folder> --stored-files <folder> > <the download>
    metalist-pack-snapshot --snapshot <folder> --stored-files <folder> --name

- `--snapshot` is a finished snapshot as MetaList wrote it: `manifest.json` and the two databases.
- `--stored-files` is the folder under which the manifest's `stored_files` paths are found
  (`files/blobs/ab/abcd….mlb`): the vault's own folder, or wherever the service put them back.
- The archive goes to standard output as it is made, each member's checksum taken on the way
  and the manifest last, exactly as a running vault sends its own copy. Nothing is written
  anywhere else, and nothing in either folder is changed: no key is needed, and none is read.
- `--name` writes nothing but the name to save the archive under, as a backup's, with the
  moment the snapshot was taken.
- A snapshot taken with stored files missing (its manifest's `missing`) is packed without
  them, and the archive's manifest says which it lacks (the maintainer, 2026-12-03: the person
  gets a copy without the lost file, not a refusal). The restore tells the person how many
  before it starts.
- A stored file the snapshot names that is not under `--stored-files` when packing starts is
  packed the same way: left out and named in the archive's manifest (the maintainer's company,
  2026-12-03: the command finds missing files itself). Each such file is reported on standard
  error, one line each, before the archive starts:

      missing stored file: files/blobs/ab/abcd….mlb

  so the service can raise the alarm. Files the snapshot already listed as missing are not
  reported again: the service listed them.

What it answers with:
- 0: the archive was written whole: every file it holds, and a manifest naming any it lacks.
- 3: this snapshot cannot be packed; why is on standard error, and nothing was written.
- anything else: it failed on the way (a file gone or changed after packing started). What
  was written is not an archive: it has no manifest, and a restore refuses it.
"""

from __future__ import annotations

import argparse
from collections.abc import Iterator
from dataclasses import dataclass
from datetime import datetime, timezone
import json
from pathlib import Path
import sys
from typing import BinaryIO, TextIO

from app.db.blob_store import (
    BLOB_FILE_SUFFIX,
    BLOBS_DIRECTORY_NAME,
    CATALOG_FILE_NAME,
    FILES_DIRECTORY_NAME,
    BlobStore,
)
from app.db.snapshot_area import MANIFEST_FILE_NAME, MANIFEST_FORMAT
from app.services.archive_stream import ArchiveMember, SentMember, tar_gz_pieces_closing_with
from app.services.backup_service import (
    archive_filename_of,
    archive_manifest_member,
    archive_members_of,
    hosted_snapshot_for_archive,
)

EXIT_PACKED = 0
EXIT_SNAPSHOT_CANNOT_BE_PACKED = 3
# How each stored file found missing while packing is reported on standard error, before its path.
MISSING_STORED_FILE_REPORT = "missing stored file: "

_CATALOG_PATH = f"{FILES_DIRECTORY_NAME}/{CATALOG_FILE_NAME}"
_TAKEN_AT_FORMAT = "%Y-%m-%dT%H:%M:%SZ"
# What a snapshot's manifest must say to be packed (hosted_snapshot.take_snapshot writes all of it).
_MANIFEST_KEYS = ("format", "vault", "taken_at", "files", "stored_files", "missing")
_DATABASES_IN_A_SNAPSHOT = 2


_NOT_TWO_DATABASES = f"The snapshot's manifest does not list one notes database and {_CATALOG_PATH}."


class SnapshotManifestNotRead(RuntimeError):
    """A manifest that is not one MetaList wrote: read from outside, so said, not asserted."""


@dataclass(frozen=True)
class _SnapshotDatabase:
    """One of a snapshot's two databases, as its manifest lists it."""

    path: str
    size: int
    sha256: str


@dataclass(frozen=True)
class _Snapshot:
    vault: str
    taken_at: datetime
    notes: _SnapshotDatabase
    catalog: _SnapshotDatabase
    stored_files: tuple[str, ...]
    missing: tuple[str, ...]


def _manifest_of(snapshot_folder: Path) -> dict[str, object]:
    with (snapshot_folder / MANIFEST_FILE_NAME).open(encoding="utf-8") as handle:
        manifest = json.load(handle)
    if not isinstance(manifest, dict):
        raise SnapshotManifestNotRead(f"{snapshot_folder / MANIFEST_FILE_NAME} is not a JSON object")
    return manifest


def _listed(manifest: dict[str, object], key: str) -> list:
    """A list the hosted service's manifest holds under key; anything else is no snapshot."""
    listed = manifest[key]
    if not isinstance(listed, list):
        raise SnapshotManifestNotRead(f"The snapshot's manifest has no list under {key!r}")
    return listed


def _snapshot_in(snapshot_folder: Path) -> _Snapshot:
    manifest = _manifest_of(snapshot_folder)
    databases = [
        _SnapshotDatabase(path=str(entry["path"]), size=int(entry["size"]), sha256=str(entry["sha256"]))
        for entry in _listed(manifest, "files")
    ]
    catalogs = [database for database in databases if database.path == _CATALOG_PATH]
    others = [database for database in databases if database.path != _CATALOG_PATH]
    if len(catalogs) != 1 or len(others) != 1:
        raise SnapshotManifestNotRead(_NOT_TWO_DATABASES)
    taken_at = datetime.strptime(str(manifest["taken_at"]), _TAKEN_AT_FORMAT).replace(tzinfo=timezone.utc)
    return _Snapshot(
        vault=str(manifest["vault"]),
        taken_at=taken_at,
        notes=others[0],
        catalog=catalogs[0],
        stored_files=tuple(str(path) for path in _listed(manifest, "stored_files")),
        missing=tuple(str(path) for path in _listed(manifest, "missing")),
    )


def _stored_files_taken(snapshot: _Snapshot) -> tuple[str, ...]:
    """The stored files the snapshot was taken with: all it names, less those it found missing."""
    return tuple(path for path in snapshot.stored_files if path not in snapshot.missing)


def _store_under(stored_files_folder: Path) -> BlobStore:
    return BlobStore(stored_files_folder / FILES_DIRECTORY_NAME / BLOBS_DIRECTORY_NAME, copying_lock_folder=stored_files_folder)


def stored_files_missing_now(*, snapshot_folder: Path, stored_files_folder: Path) -> tuple[str, ...]:
    """The stored files the snapshot was taken with that are not under stored_files_folder now,
    by the paths its manifest gives: packed as missing too. Found with one listing per folder."""
    taken = _stored_files_taken(_snapshot_in(snapshot_folder))
    absent = set(_store_under(stored_files_folder).absent([_blob_id_of(path) for path in taken]))
    return tuple(path for path in taken if _blob_id_of(path) in absent)


def _blob_id_of(stored_file_path: str) -> str:
    return Path(stored_file_path).name.removesuffix(BLOB_FILE_SUFFIX)


def _manifest_problems(snapshot_folder: Path) -> tuple[str, ...]:
    if not (snapshot_folder / MANIFEST_FILE_NAME).is_file():
        return (f"{snapshot_folder} is not a finished snapshot: it has no {MANIFEST_FILE_NAME}.",)
    manifest = _manifest_of(snapshot_folder)
    absent_keys = [key for key in _MANIFEST_KEYS if key not in manifest]
    if absent_keys:
        return (f"The snapshot's manifest does not say: {', '.join(absent_keys)}.",)
    if manifest["format"] != MANIFEST_FORMAT:
        return (f"The snapshot's manifest has format {manifest['format']!r}; this MetaList packs format {MANIFEST_FORMAT}.",)
    listed = manifest["files"]
    if not isinstance(listed, list) or [entry["path"] == _CATALOG_PATH for entry in listed].count(True) != 1 or len(listed) != _DATABASES_IN_A_SNAPSHOT:
        return (_NOT_TWO_DATABASES,)
    return ()


def problems_before_packing(*, snapshot_folder: Path, stored_files_folder: Path) -> tuple[str, ...]:
    """Why this snapshot cannot be packed, each in a sentence; empty when it can. Looked at
    before anything is written, so a refusal leaves no half archive. Cheap on a large vault:
    the stored files are found with one listing per folder, and nothing is read."""
    problems = _manifest_problems(snapshot_folder)
    if problems:
        return problems
    snapshot = _snapshot_in(snapshot_folder)
    found: list[str] = []
    for database in (snapshot.notes, snapshot.catalog):
        path = snapshot_folder / database.path
        if not path.is_file():
            found.append(f"The snapshot's {database.path} is not in {snapshot_folder}.")
        elif path.stat().st_size != database.size:
            found.append(
                f"The snapshot's {database.path} is {path.stat().st_size} bytes, not the {database.size} its manifest says."
            )
    not_listed = [path for path in snapshot.missing if path not in snapshot.stored_files]
    if not_listed:
        found.append(
            f"The snapshot's manifest says {len(not_listed)} file(s) are missing that are not among its "
            f"stored files (the first: {not_listed[0]})."
        )
    # A stored file not there is no refusal: it is packed as missing (stored_files_missing_now).
    return tuple(found)


def archive_name_of_snapshot(snapshot_folder: Path) -> str:
    """The name the archive is saved under: the vault's, with the moment the snapshot was taken."""
    snapshot = _snapshot_in(snapshot_folder)
    return archive_filename_of(namespace=snapshot.vault, taken_at=snapshot.taken_at)


def _require_databases_as_snapshotted(snapshot: _Snapshot, sent: tuple[SentMember, ...]) -> None:
    """The two databases went out first, in this order; each must be the file the snapshot took."""
    for database, member in zip((snapshot.notes, snapshot.catalog), sent, strict=False):
        if member.sha256 != database.sha256:
            raise RuntimeError(
                f"The snapshot's {database.path} is not the file its manifest lists "
                f"(sha256 {member.sha256}, not {database.sha256}): it changed after the snapshot was taken"
            )


def packed_snapshot_pieces(
    *, snapshot_folder: Path, stored_files_folder: Path, missing_now: tuple[str, ...],
) -> Iterator[bytes]:
    """The snapshot as one archive in the backup format, as it is made, without the stored files
    it was taken without and those missing_now (stored_files_missing_now), which its manifest
    names. A database that is not the one the snapshot took, or a stored file gone after packing
    started, stops it before its manifest: what came out by then is not an archive."""
    snapshot = _snapshot_in(snapshot_folder)
    taken = _stored_files_taken(snapshot)
    if not set(missing_now) <= set(taken):
        raise RuntimeError("only a file the snapshot was taken with can be missing now")
    source = hosted_snapshot_for_archive(
        namespace=snapshot.vault,
        notes_path=snapshot_folder / snapshot.notes.path,
        catalog_path=snapshot_folder / snapshot.catalog.path,
        stored_file_paths=tuple(path for path in taken if path not in missing_now),
        missing_file_paths=(*snapshot.missing, *missing_now),
        stored_files_folder=stored_files_folder,
    )

    def manifest_of(sent: tuple[SentMember, ...]) -> ArchiveMember:
        _require_databases_as_snapshotted(snapshot, sent)
        return archive_manifest_member(source, now_utc=snapshot.taken_at, sent=sent)

    yield from tar_gz_pieces_closing_with(
        archive_members_of(source), modified_at=int(snapshot.taken_at.timestamp()), closing_member=manifest_of,
    )


def _parse_args(argv: list[str]) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        prog="metalist-pack-snapshot",
        description="Pack a hosted vault's snapshot as the archive a person's own MetaList restores, on standard output.",
    )
    parser.add_argument("--snapshot", required=True, type=Path, help="a finished snapshot's folder (manifest.json and the two databases)")
    parser.add_argument(
        "--stored-files", required=True, type=Path,
        help="the folder under which the manifest's stored_files paths are found (the vault's own folder, or a copy)",
    )
    parser.add_argument("--name", action="store_true", help="write only the name to save the archive under")
    return parser.parse_args(argv)


def main(argv: list[str], *, output: BinaryIO, messages: TextIO) -> int:
    args = _parse_args(argv)
    problems = problems_before_packing(snapshot_folder=args.snapshot, stored_files_folder=args.stored_files)
    if problems:
        for problem in problems:
            print(problem, file=messages)
        return EXIT_SNAPSHOT_CANNOT_BE_PACKED
    if args.name:
        output.write(f"{archive_name_of_snapshot(args.snapshot)}\n".encode("utf-8"))
        output.flush()
        return EXIT_PACKED
    missing_now = stored_files_missing_now(snapshot_folder=args.snapshot, stored_files_folder=args.stored_files)
    # Said before the archive starts, so the service hears it even if packing fails later.
    for path in missing_now:
        print(f"{MISSING_STORED_FILE_REPORT}{path}", file=messages)
    messages.flush()
    for piece in packed_snapshot_pieces(
        snapshot_folder=args.snapshot, stored_files_folder=args.stored_files, missing_now=missing_now,
    ):
        output.write(piece)
    output.flush()
    return EXIT_PACKED


def cli() -> int:
    """The `metalist-pack-snapshot` command."""
    return main(sys.argv[1:], output=sys.stdout.buffer, messages=sys.stderr)


if __name__ == "__main__":
    raise SystemExit(cli())
