"""The hosted service's snapshot area, as MetaList reads it
(docs/ready-to-build/commit-and-shutdown-protocol.md §4.1).

On the hosted service a vault's snapshots go to a folder of their own, named by
METALIST_SNAPSHOT_DIR, where the service's uploader takes them from. A snapshot is a folder
`<snapshot id>/`; it is finished once it holds `manifest.json`, which is written last. The
uploader removes a finished snapshot when its upload is confirmed. MetaList writes snapshots
there (app/services/hosted_snapshot.py) and deletes one thing: a folder with no manifest is a
snapshot a stop interrupted, and a start that will serve the vault removes it
(delete_unfinished_snapshot_folders; the maintainer, 2026-12-02). A finished snapshot, a request
file and anything not named as a snapshot is are never removed here.

A request for a snapshot is a file `.request-<request id>` the uploader leaves; it is served
once a finished snapshot names it.

Here is the reading (which snapshots are finished, what they name, which requests wait) and
that one deletion. It needs no key and opens no database, so the stored-file store
(blob_store.py) can ask it which stored files a snapshot still needs.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from functools import lru_cache
import json
import os
from pathlib import Path
import re

from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT, resolve_deployment_profile
from app.services.exception_capture import CapturedExceptionContext

SNAPSHOT_DIRECTORY_VARIABLE_NAME = "METALIST_SNAPSHOT_DIR"
MANIFEST_FILE_NAME = "manifest.json"
MANIFEST_FORMAT = 1
REQUEST_FILE_PREFIX = ".request-"
# A snapshot's id, as hosted_snapshot.new_snapshot_id makes it: its time in UTC and a random
# ending. Only a folder named so is MetaList's to remove.
_SNAPSHOT_ID = re.compile(r"\d{8}T\d{6}Z-[0-9a-f]{8}")
# The hosted service's request ids: letters, digits and dashes (agreed 2026-12-02).
_REQUEST_ID = re.compile(r"[A-Za-z0-9-]+")
# With this many finished snapshots waiting for the uploader, MetaList takes no hourly one
# (agreed 2026-12-02); the others are still taken.
HOURLY_STOPS_AT_FINISHED_SNAPSHOTS = 6
# Manifests never change once written, so each is read once. More than the area holds while
# the uploader works.
_REMEMBERED_MANIFESTS = 32


@dataclass(frozen=True)
class FinishedSnapshot:
    """What a finished snapshot's manifest says, as far as MetaList reads it again."""

    snapshot_id: str
    reason: str
    database_version: int
    # The request an `on_request` snapshot answers; None for every other reason.
    request_id: str | None
    # The stored files its catalog names, by file name (`<blob id>.mlb`; the ids are random,
    # so a name is one file).
    stored_file_names: frozenset[str]


def snapshot_directory(*, environ: Mapping[str, str]) -> Path | None:
    """Where this vault's snapshots go: on the hosted service, the folder the container names,
    which must exist; anywhere else none, whatever the environment says."""
    if resolve_deployment_profile(environ=environ) != HOSTED_DEPLOYMENT:
        return None
    if SNAPSHOT_DIRECTORY_VARIABLE_NAME not in environ:
        raise RuntimeError(
            f"With {DEPLOYMENT_VARIABLE_NAME}=hosted, {SNAPSHOT_DIRECTORY_VARIABLE_NAME} must name the "
            "folder the vault's snapshots go to; it is not set."
        )
    directory = Path(environ[SNAPSHOT_DIRECTORY_VARIABLE_NAME])
    if not directory.is_absolute() or not directory.is_dir():
        raise RuntimeError(
            f"{SNAPSHOT_DIRECTORY_VARIABLE_NAME} must be the full path of a folder that exists, "
            f"got: {environ[SNAPSHOT_DIRECTORY_VARIABLE_NAME]!r}"
        )
    return directory


@lru_cache(maxsize=_REMEMBERED_MANIFESTS)
def _manifest_record(manifest_path: str) -> FinishedSnapshot:
    with open(manifest_path, encoding="utf-8") as handle:
        manifest = json.load(handle)
    if manifest["format"] != MANIFEST_FORMAT:
        raise RuntimeError(f"Snapshot manifest {manifest_path} has format {manifest['format']!r}, not {MANIFEST_FORMAT}")
    return FinishedSnapshot(
        snapshot_id=str(manifest["id"]),
        reason=str(manifest["reason"]),
        database_version=int(manifest["database_version"]),
        request_id=manifest["request"],
        stored_file_names=frozenset(Path(path).name for path in manifest["stored_files"]),
    )


def _finished_snapshot_in(folder: Path) -> FinishedSnapshot | None:
    """The snapshot a folder holds, or None for one with no manifest: unfinished, or removed by
    the uploader a moment ago."""
    no_manifest = CapturedExceptionContext(
        FileNotFoundError, NotADirectoryError, boundary="app/db/snapshot_area.py:_finished_snapshot_in:no_manifest",
    )
    manifest_path = str(folder / MANIFEST_FILE_NAME)
    with no_manifest:
        return _manifest_record(manifest_path)
    return None


def finished_snapshots(directory: Path) -> tuple[FinishedSnapshot, ...]:
    """Every finished snapshot in the area, oldest first (an id starts with its time)."""
    found = []
    for folder in sorted(directory.iterdir()):
        if folder.name.startswith(REQUEST_FILE_PREFIX):
            continue
        snapshot = _finished_snapshot_in(folder)
        if snapshot is not None:
            found.append(snapshot)
    return tuple(found)


def is_snapshot_id(text: str) -> bool:
    return _SNAPSHOT_ID.fullmatch(text) is not None


def unfinished_snapshot_folders(directory: Path) -> tuple[Path, ...]:
    """The folders a stop left in the middle of a snapshot: named as a snapshot is, a folder
    itself, and holding nothing named `manifest.json`."""
    return tuple(
        entry for entry in sorted(directory.iterdir())
        if is_snapshot_id(entry.name) and entry.is_dir() and not entry.is_symlink()
        and not os.path.lexists(entry / MANIFEST_FILE_NAME)
    )


def delete_unfinished_snapshot_folders(directory: Path) -> tuple[str, ...]:
    """The one deletion MetaList makes in the snapshot area (the maintainer, 2026-12-02; the
    BKP001 gate allows it here and nowhere else): the folders a stop left with no manifest,
    each with everything in it. Only a start that will serve the vault calls it, before any
    snapshot of its own can be in the middle of being written. Returns their names.

    The uploader may be removing the same folder (a confirmed snapshot whose manifest it took
    first), so a file or folder already gone is no error."""
    already_gone = CapturedExceptionContext(
        FileNotFoundError, boundary="app/db/snapshot_area.py:delete_unfinished_snapshot_folders:already_gone",
    )
    deleted = []
    for folder in unfinished_snapshot_folders(directory):
        walked = tuple(os.walk(folder, topdown=False))
        for file_path in (Path(parent, name) for parent, _, names in walked for name in names):
            assert file_path.name != MANIFEST_FILE_NAME, f"a manifest is never removed here: {file_path}"
            file_path.unlink(missing_ok=True)
        # Deepest first, the folder itself last.
        for parent, _, _ in walked:
            with already_gone:
                os.rmdir(parent)
        deleted.append(folder.name)
    return tuple(deleted)


def stored_file_names_listed(directory: Path) -> frozenset[str]:
    """Every stored file a finished snapshot in the area names: the uploader has not confirmed
    them yet, so the vault keeps them."""
    names: set[str] = set()
    for snapshot in finished_snapshots(directory):
        names |= snapshot.stored_file_names
    return frozenset(names)


def stored_file_names_snapshots_need(*, environ: Mapping[str, str]) -> frozenset[str]:
    """The same, for the vault this process serves; none where there is no snapshot area."""
    directory = snapshot_directory(environ=environ)
    if directory is None:
        return frozenset()
    return stored_file_names_listed(directory)


def is_request_id(text: str) -> bool:
    return _REQUEST_ID.fullmatch(text) is not None


def request_file_ids(directory: Path) -> tuple[str, ...]:
    """What every request file in the area is named after its prefix, in name order: a request
    id, or something that is none (the caller says so in the log)."""
    return tuple(
        entry.name.removeprefix(REQUEST_FILE_PREFIX)
        for entry in sorted(directory.iterdir())
        if entry.name.startswith(REQUEST_FILE_PREFIX)
    )


def waiting_request_ids(directory: Path) -> tuple[str, ...]:
    """The requests no finished snapshot answers yet, oldest name first."""
    served = {snapshot.request_id for snapshot in finished_snapshots(directory)}
    return tuple(
        request_id for request_id in request_file_ids(directory)
        if is_request_id(request_id) and request_id not in served
    )
