"""A hosted vault's snapshot packed as the archive a person's own MetaList restores
(app/services/snapshot_archive.py; docs/future-plans/hosted-own-copy.md, "Decided 2026-12-03",
item 6): how a closed account, whose vault doesn't run, still gets its own copy."""

from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import shutil
import sqlite3
import tarfile

import pytest

from app.db.blob_store import StoredBlob, blob_store_for_database, resolve_file_catalog_path
from app.db.file_schema import initialize_file_schema
from app.db.schema import initialize_schema
from app.db.snapshot_area import MANIFEST_FILE_NAME
from app.services import hosted_snapshot
from app.services.backup_service import _check_archive_would_restore, lost_file_count_of_backup, restore_backup_to_paths
from app.services.hosted_snapshot import GRACEFUL_STOP, take_snapshot
from app.services.input_errors import InputRejected
from app.services.snapshot_archive import (
    EXIT_PACKED,
    EXIT_SNAPSHOT_CANNOT_BE_PACKED,
    archive_name_of_snapshot,
    main,
    packed_snapshot_pieces,
    stored_files_missing_now,
    MISSING_STORED_FILE_REPORT,
    problems_before_packing,
)

TAKEN_AT = datetime(2026, 12, 3, 9, 30, 15, tzinfo=timezone.utc)
PHOTO = b"photo bytes" * 100_000
# An archive that says it lacks stored files (backup_service.py).
INCOMPLETE_FORMAT = 3


def _vault(tmp_path: Path, contents: dict[str, bytes]) -> tuple[Path, dict[str, StoredBlob]]:
    """A vault as MetaList keeps one: its notes, files/catalog.db and one stored file per file."""
    database_path = tmp_path / "vaults" / "fixture" / "fixture.metalist.db"
    database_path.parent.mkdir(parents=True)
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        initialize_schema(connection)
        connection.execute("CREATE TABLE marker (text TEXT)")
        connection.execute("INSERT INTO marker VALUES ('Morning run')")
        connection.commit()
    catalog_path = resolve_file_catalog_path(database_path)
    catalog_path.parent.mkdir()
    store = blob_store_for_database(database_path)
    stored = {file_id: store.write(content, is_encrypted=False) for file_id, content in contents.items()}
    with closing(sqlite3.connect(catalog_path)) as connection:
        connection.execute("PRAGMA journal_mode=WAL")
        initialize_file_schema(connection)
        for file_id, blob in stored.items():
            connection.execute(
                "INSERT INTO files (id, title, metadata_json, blob_id, blob_seal, created_at, updated_at) "
                "VALUES (?, 't', '{}', ?, ?, 'now', 'now')",
                (file_id, blob.blob_id, blob.seal.to_bytes()),
            )
        connection.commit()
    return database_path, stored


def _snapshot_of(database_path: Path, tmp_path: Path) -> Path:
    """A snapshot as a stop writes one, in the vault's snapshot area."""
    area = tmp_path / "snapshots"
    area.mkdir(exist_ok=True)
    taken = take_snapshot(
        database_path=database_path, directory=area, reason=GRACEFUL_STOP, request_id=None, now=TAKEN_AT,
        is_serving=False, once_copied=hosted_snapshot._nothing_to_remember,
    )
    return area / taken.snapshot_id


def _every_file(folder: Path) -> dict[str, bytes]:
    return {path.relative_to(folder).as_posix(): path.read_bytes() for path in sorted(folder.rglob("*")) if path.is_file()}


def _markers(database_path: Path) -> list[str]:
    with closing(sqlite3.connect(database_path)) as connection:
        return [row[0] for row in connection.execute("SELECT text FROM marker ORDER BY rowid")]


def _add_marker(database_path: Path, text: str) -> None:
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("INSERT INTO marker VALUES (?)", (text,))
        connection.commit()


def _rewrite_manifest(snapshot: Path, change: dict[str, object]) -> None:
    manifest_path = snapshot / MANIFEST_FILE_NAME
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    manifest_path.unlink()
    kept = {key: value for key, value in {**manifest, **change}.items() if value is not ...}
    manifest_path.write_text(json.dumps(kept), encoding="utf-8")


def _packed(snapshot: Path, stored_files: Path, tmp_path: Path) -> Path:
    saved = tmp_path / archive_name_of_snapshot(snapshot)
    saved.write_bytes(b"".join(packed_snapshot_pieces(snapshot_folder=snapshot, stored_files_folder=stored_files, missing_now=())))
    return saved


# --- The archive ---


def test_a_packed_snapshot_restores_the_vault_as_it_was_when_the_snapshot_was_taken(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": PHOTO})
    snapshot = _snapshot_of(database_path, tmp_path)
    _add_marker(database_path, "Written after the snapshot")

    saved = _packed(snapshot, database_path.parent, tmp_path)

    # Named as a backup of the vault, with the moment the snapshot was taken.
    assert saved.name == "fixture-20261203-093015-000000.metalist-backup.tar.gz"
    _check_archive_would_restore(saved, namespace="fixture")
    # What a person's own MetaList does with it.
    store = blob_store_for_database(database_path)
    store.path_of(stored["photo"].blob_id).unlink()
    restore_backup_to_paths(saved, database_path, accepts_missing_files=False)
    assert _markers(database_path) == ["Morning run"]
    assert store.read_all(stored["photo"].blob_id, stored["photo"].seal) == PHOTO
    assert store.read_all(stored["report"].blob_id, stored["report"].seal) == b"report bytes"


def test_the_archive_is_made_as_a_running_vault_sends_its_own_copy(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})
    snapshot = _snapshot_of(database_path, tmp_path)

    saved = _packed(snapshot, database_path.parent, tmp_path)

    with tarfile.open(saved, mode="r:gz") as archive:
        names = [member.name for member in archive.getmembers()]
        contents = {name: archive.extractfile(name).read() for name in names}
    # The databases, the stored files, and the manifest last, with what was sent of each.
    assert names[0] == "fixture.metalist.db" and names[1] == "files/catalog.db" and names[-1] == "manifest.json"
    manifest = json.loads(contents["manifest.json"])
    assert manifest["namespace"] == "fixture" and manifest["created_at"] == TAKEN_AT.isoformat()
    assert [entry["archive_name"] for entry in manifest["files"]] == names[:-1]
    for entry in manifest["files"]:
        sent = contents[entry["archive_name"]]
        assert entry["size_bytes"] == len(sent) and entry["sha256"] == hashlib.sha256(sent).hexdigest()
    assert [entry["database_role"] for entry in manifest["files"]] == ["notes", "catalog", "blob"]
    assert contents["fixture.metalist.db"] == (snapshot / "fixture.metalist.db").read_bytes()


def test_packing_changes_nothing_in_the_snapshot_or_among_the_stored_files(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})
    snapshot = _snapshot_of(database_path, tmp_path)
    snapshot_before, vault_before = _every_file(snapshot), _every_file(database_path.parent)

    list(packed_snapshot_pieces(snapshot_folder=snapshot, stored_files_folder=database_path.parent, missing_now=()))

    # No file beside a database it read, none changed, none gone.
    assert _every_file(snapshot) == snapshot_before
    assert _every_file(database_path.parent) == vault_before


def test_the_stored_files_can_be_anywhere_the_service_put_them_back(tmp_path: Path) -> None:
    # A closed account's vault folder may be gone: the service lays the files out again as the manifest names them.
    database_path, stored = _vault(tmp_path, {"report": b"report bytes"})
    snapshot = _snapshot_of(database_path, tmp_path)
    put_back = tmp_path / "put back"
    shutil.copytree(database_path.parent / "files" / "blobs", put_back / "files" / "blobs")
    shutil.rmtree(database_path.parent)

    saved = _packed(snapshot, put_back, tmp_path)

    _check_archive_would_restore(saved, namespace="fixture")
    with tarfile.open(saved, mode="r:gz") as archive:
        blob_id = stored["report"].blob_id
        assert archive.extractfile(f"files/blobs/{blob_id[:2]}/{blob_id}.mlb").read() == (
            put_back / "files" / "blobs" / blob_id[:2] / f"{blob_id}.mlb"
        ).read_bytes()


# --- A snapshot that cannot be packed is refused before anything is written ---


def test_a_snapshot_that_can_be_packed_has_no_problems(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})
    snapshot = _snapshot_of(database_path, tmp_path)
    assert problems_before_packing(snapshot_folder=snapshot, stored_files_folder=database_path.parent) == ()


def test_a_folder_with_no_manifest_is_not_a_finished_snapshot(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    snapshot = _snapshot_of(database_path, tmp_path)
    (snapshot / MANIFEST_FILE_NAME).unlink()

    problems = problems_before_packing(snapshot_folder=snapshot, stored_files_folder=database_path.parent)

    assert problems == (f"{snapshot} is not a finished snapshot: it has no manifest.json.",)


@pytest.mark.parametrize(
    ("change", "said"),
    [
        ({"format": 2}, "The snapshot's manifest has format 2; this MetaList packs format 1."),
        ({"missing": ..., "taken_at": ...}, "The snapshot's manifest does not say: taken_at, missing."),
        ({"files": []}, "The snapshot's manifest does not list one notes database and files/catalog.db."),
    ],
)
def test_a_manifest_this_metalist_does_not_read_is_refused(tmp_path: Path, change: dict[str, object], said: str) -> None:
    database_path, _ = _vault(tmp_path, {})
    snapshot = _snapshot_of(database_path, tmp_path)
    _rewrite_manifest(snapshot, change)

    assert problems_before_packing(snapshot_folder=snapshot, stored_files_folder=database_path.parent) == (said,)


def test_a_snapshot_taken_with_a_stored_file_missing_is_packed_without_it_and_says_so(tmp_path: Path) -> None:
    # The maintainer, 2026-12-03: the person gets a copy without the lost file, not a refusal.
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": PHOTO})
    blob_id = stored["photo"].blob_id
    blob_store_for_database(database_path).path_of(blob_id).unlink()
    snapshot = _snapshot_of(database_path, tmp_path)

    assert problems_before_packing(snapshot_folder=snapshot, stored_files_folder=database_path.parent) == ()
    saved = _packed(snapshot, database_path.parent, tmp_path)

    with tarfile.open(saved, "r:gz") as archive:
        manifest = json.loads(archive.extractfile("manifest.json").read())
    assert manifest["backup_format_version"] == INCOMPLETE_FORMAT
    assert manifest["missing_files"] == [f"files/blobs/{blob_id[:2]}/{blob_id}.mlb"]
    assert lost_file_count_of_backup(saved) == 1
    # What the person's own MetaList does with it: it says so first, then restores the rest.
    restored = tmp_path / "home" / "fixture" / "fixture.metalist.db"
    with pytest.raises(InputRejected, match=r"^This copy is missing 1 file\. "):
        restore_backup_to_paths(saved, restored, accepts_missing_files=False)
    restore_backup_to_paths(saved, restored, accepts_missing_files=True)
    assert _markers(restored) == ["Morning run"]
    with closing(sqlite3.connect(resolve_file_catalog_path(restored))) as connection:
        assert [row[0] for row in connection.execute("SELECT id FROM files")] == ["report"]
    store = blob_store_for_database(restored)
    assert store.read_all(stored["report"].blob_id, stored["report"].seal) == b"report bytes"


def test_a_snapshot_that_says_a_file_is_missing_it_does_not_list_is_refused(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})
    snapshot = _snapshot_of(database_path, tmp_path)
    unlisted = "files/blobs/ab/ab000000000000000000000000000000.mlb"
    _rewrite_manifest(snapshot, {"missing": [unlisted]})

    problems = problems_before_packing(snapshot_folder=snapshot, stored_files_folder=database_path.parent)

    assert problems == (
        f"The snapshot's manifest says 1 file(s) are missing that are not among its stored files (the first: {unlisted}).",
    )


def test_a_stored_file_missing_when_packing_is_packed_as_missing_and_reported(tmp_path: Path) -> None:
    # The maintainer's company, 2026-12-03: the command finds missing files itself; a file the
    # snapshot names that is not there is left out, declared in the copy and reported.
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": PHOTO, "lease": b"lease bytes"})
    snapshot = _snapshot_of(database_path, tmp_path)
    store = blob_store_for_database(database_path)
    lost_at_snapshot, lost_since = stored["lease"].blob_id, stored["photo"].blob_id
    path_of = lambda blob_id: f"files/blobs/{blob_id[:2]}/{blob_id}.mlb"  # noqa: E731
    # The lease was already missing when the snapshot was taken; the photo went afterwards.
    _rewrite_manifest(snapshot, {"missing": [path_of(lost_at_snapshot)]})
    store.path_of(lost_at_snapshot).unlink()
    store.path_of(lost_since).unlink()

    assert problems_before_packing(snapshot_folder=snapshot, stored_files_folder=database_path.parent) == ()
    assert stored_files_missing_now(snapshot_folder=snapshot, stored_files_folder=database_path.parent) == (path_of(lost_since),)
    status, written, said = _run(["--snapshot", str(snapshot), "--stored-files", str(database_path.parent)])

    assert status == EXIT_PACKED
    # Only the file found missing while packing: the service listed the other itself.
    assert said == f"{MISSING_STORED_FILE_REPORT}{path_of(lost_since)}\n"
    saved = tmp_path / archive_name_of_snapshot(snapshot)
    saved.write_bytes(written)
    with tarfile.open(saved, "r:gz") as archive:
        manifest = json.loads(archive.extractfile("manifest.json").read())
    assert manifest["missing_files"] == sorted([path_of(lost_at_snapshot), path_of(lost_since)])
    assert lost_file_count_of_backup(saved) == 2
    _check_archive_would_restore(saved, namespace="fixture")


def test_a_database_that_is_gone_or_another_size_is_refused(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    snapshot = _snapshot_of(database_path, tmp_path)
    notes_copy = snapshot / "fixture.metalist.db"
    listed = len(notes_copy.read_bytes())
    notes_copy.write_bytes(notes_copy.read_bytes() + b"more")
    (snapshot / "files" / "catalog.db").unlink()

    problems = problems_before_packing(snapshot_folder=snapshot, stored_files_folder=database_path.parent)

    assert problems == (
        f"The snapshot's fixture.metalist.db is {listed + 4} bytes, not the {listed} its manifest says.",
        f"The snapshot's files/catalog.db is not in {snapshot}.",
    )


def test_a_database_changed_since_the_snapshot_stops_the_archive_before_its_manifest(tmp_path: Path) -> None:
    # The same size, so only its checksum tells: found as it is sent, and what came out is no archive.
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})
    snapshot = _snapshot_of(database_path, tmp_path)
    catalog_copy = snapshot / "files" / "catalog.db"
    changed = bytearray(catalog_copy.read_bytes())
    changed[-1] ^= 0xFF
    catalog_copy.write_bytes(bytes(changed))
    sent: list[bytes] = []

    with pytest.raises(RuntimeError, match="files/catalog.db is not the file its manifest lists"):
        for piece in packed_snapshot_pieces(snapshot_folder=snapshot, stored_files_folder=database_path.parent, missing_now=()):
            sent.append(piece)

    assert sent != []
    with pytest.raises((tarfile.ReadError, EOFError)):
        with tarfile.open(fileobj=io.BytesIO(b"".join(sent)), mode="r:gz") as archive:
            archive.getmembers()


def test_a_manifest_naming_a_path_that_is_no_stored_file_is_refused(tmp_path: Path) -> None:
    # Members are read from the paths a manifest gives: one that leaves the stored files' folder is never read.
    database_path, _ = _vault(tmp_path, {})
    snapshot = _snapshot_of(database_path, tmp_path)
    (tmp_path / "secret").write_bytes(b"not the vault's")
    _rewrite_manifest(snapshot, {"stored_files": ["../../secret"]})

    with pytest.raises(ValueError, match="Not a blob ID"):
        stored_files_missing_now(snapshot_folder=snapshot, stored_files_folder=database_path.parent)
    with pytest.raises(RuntimeError, match="manifest blob name is not a blob's path"):
        list(packed_snapshot_pieces(snapshot_folder=snapshot, stored_files_folder=database_path.parent, missing_now=()))


# --- The command ---


def _run(arguments: list[str]) -> tuple[int, bytes, str]:
    output, messages = io.BytesIO(), io.StringIO()
    status = main(arguments, output=output, messages=messages)
    return status, output.getvalue(), messages.getvalue()


def test_the_command_writes_the_archive_to_standard_output(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})
    snapshot = _snapshot_of(database_path, tmp_path)

    status, written, said = _run(["--snapshot", str(snapshot), "--stored-files", str(database_path.parent)])

    assert status == EXIT_PACKED and said == ""
    saved = tmp_path / "saved.metalist-backup.tar.gz"
    saved.write_bytes(written)
    _check_archive_would_restore(saved, namespace="fixture")


def test_the_command_says_the_name_to_save_it_under(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    snapshot = _snapshot_of(database_path, tmp_path)

    status, written, said = _run(["--snapshot", str(snapshot), "--stored-files", str(database_path.parent), "--name"])

    assert (status, written, said) == (EXIT_PACKED, b"fixture-20261203-093015-000000.metalist-backup.tar.gz\n", "")


def test_the_command_refuses_a_snapshot_it_cannot_pack_and_writes_nothing(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {})
    snapshot = _snapshot_of(database_path, tmp_path)
    (snapshot / MANIFEST_FILE_NAME).unlink()

    for arguments in (["--snapshot", str(snapshot), "--stored-files", str(database_path.parent)],
                      ["--snapshot", str(snapshot), "--stored-files", str(database_path.parent), "--name"]):
        status, written, said = _run(arguments)
        assert status == EXIT_SNAPSHOT_CANNOT_BE_PACKED == 3
        assert written == b""
        assert said == f"{snapshot} is not a finished snapshot: it has no manifest.json.\n"


def test_the_command_is_installed_under_its_own_name() -> None:
    # Not a `metalist` subcommand: `metalist` loads the whole app and its data folder first,
    # and the hosted service runs this where no vault is served.
    pyproject = (Path(__file__).resolve().parents[2] / "pyproject.toml").read_text(encoding="utf-8")
    assert 'metalist-pack-snapshot = "app.services.snapshot_archive:cli"' in pyproject
