"""A copy that lacks a lost file (docs/future-plans/hosted-own-copy.md, "A copy that lacks a
lost file"; the maintainer, 2026-12-03): a person whose hosted vault lost a stored file gets a
copy without it, not a refusal. The copy says which files it lacks, the restore says how many
before it starts, and a copy with a gap it does not declare is still refused."""

from __future__ import annotations

from contextlib import closing
from datetime import datetime, timezone
import hashlib
import io
import json
from pathlib import Path
import sqlite3
import tarfile

import pytest
from starlette.requests import Request

from app.api.routes import backups as backups_route
from app.db.blob_store import StoredBlob, blob_store_for_database, resolve_file_catalog_path
from app.db.file_schema import initialize_file_schema
from app.db.schema import initialize_schema
from app.services import backup_service, own_copy
from app.services.archive_stream import SentMember, tar_gz_pieces_closing_with
from app.services.backup_service import (
    _check_archive_would_restore,
    _validate_archive_manifest,
    archive_filename_for_vault,
    archive_manifest_member,
    archive_members_of,
    copy_vault_for_archive,
    create_timestamped_backup_for_paths,
    lost_file_count_of_backup,
    restore_backup_to_paths,
    unpin_vault_copied_for_archive,
    vault_archive_size_bytes,
)
from app.services.input_errors import InputRejected
from app.services.own_copy import own_copy_pieces
from app.services.update_backups import backup_all_namespaces_for_update

NOON = datetime(2026, 12, 3, 12, 0, 0, tzinfo=timezone.utc)
SIGNED_IN = "the session that asked"
INCOMPLETE_FORMAT = 3
WHOLE_FORMAT = 2


def _vault(tmp_path: Path, contents: dict[str, bytes]) -> tuple[Path, dict[str, StoredBlob]]:
    """Dana's hosted vault: its notes, files/catalog.db and one stored file per file."""
    database_path = tmp_path / "vaults" / "dana" / "dana.metalist.db"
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


def _add_text_of(database_path: Path, file_id: str, text: bytes) -> StoredBlob:
    """The file's text for search: a stored file of its own, made again when it is not there."""
    blob = blob_store_for_database(database_path).write(text, is_encrypted=False)
    with closing(sqlite3.connect(resolve_file_catalog_path(database_path))) as connection:
        connection.execute(
            "INSERT INTO file_texts (file_id, blob_id, blob_seal, filter_data, is_cut, content_revision, "
            "reader_version, filter_version, updated_at) VALUES (?, ?, ?, x'00', 0, 1, 1, 1, 'now')",
            (file_id, blob.blob_id, blob.seal.to_bytes()),
        )
        connection.commit()
    return blob


def _lose(database_path: Path, blob: StoredBlob) -> str:
    """The stored file is gone from the service's storage. Its name in an archive."""
    blob_store_for_database(database_path).path_of(blob.blob_id).unlink()
    return f"files/blobs/{blob.blob_id[:2]}/{blob.blob_id}.mlb"


def _own_copy(database_path: Path, tmp_path: Path) -> Path:
    """The vault's own copy as the browser saves it."""
    downloads = tmp_path / "Dana's Downloads"
    downloads.mkdir(exist_ok=True)
    saved = downloads / archive_filename_for_vault(database_path, now_utc=NOON)
    work = tmp_path / "work"
    work.mkdir()
    copied = copy_vault_for_archive(database_path=database_path, directory=work)
    try:
        def manifest_of(sent: tuple[SentMember, ...]):
            return archive_manifest_member(copied, now_utc=NOON, sent=sent)

        saved.write_bytes(b"".join(tar_gz_pieces_closing_with(
            archive_members_of(copied), modified_at=int(NOON.timestamp()), closing_member=manifest_of,
        )))
    finally:
        unpin_vault_copied_for_archive(database_path=database_path, copied=copied)
    return saved


def _manifest_of(archive: Path) -> dict[str, object]:
    with tarfile.open(archive, "r:gz") as handle:
        return json.loads(handle.extractfile("manifest.json").read())


def _names_in(archive: Path) -> set[str]:
    with tarfile.open(archive, "r:gz") as handle:
        return set(handle.getnames())


def _home(tmp_path: Path) -> Path:
    """Where Dana's own MetaList restores the copy: a vault of the same name, new."""
    return tmp_path / "home" / "dana" / "dana.metalist.db"


# The column that names the file in each of the catalog's tables these tests read.
_FILE_COLUMN = {"files": "id", "file_texts": "file_id"}


def _catalog_rows(database_path: Path, table: str) -> set[str]:
    with closing(sqlite3.connect(resolve_file_catalog_path(database_path))) as connection:
        return {row[0] for row in connection.execute(f"SELECT {_FILE_COLUMN[table]} FROM {table}")}


def _markers(database_path: Path) -> list[str]:
    with closing(sqlite3.connect(database_path)) as connection:
        return [row[0] for row in connection.execute("SELECT text FROM marker ORDER BY rowid")]


def _archive_without(archive: Path, tmp_path: Path, *, dropped: str, change: dict[str, object]) -> Path:
    """A new archive beside the first: one member and its manifest entry left out, and the
    manifest changed. The first archive is not touched."""
    damaged_folder = tmp_path / "damaged"
    damaged_folder.mkdir()
    damaged = damaged_folder / archive.name
    manifest = _manifest_of(archive)
    manifest["files"] = [entry for entry in manifest["files"] if entry["archive_name"] != dropped]
    manifest.update(change)
    with tarfile.open(archive, "r:gz") as source, tarfile.open(damaged, "x:gz") as target:
        for member in source.getmembers():
            if member.name in (dropped, "manifest.json"):
                continue
            target.addfile(member, source.extractfile(member))
        payload = json.dumps(manifest).encode("utf-8")
        manifest_member = tarfile.TarInfo("manifest.json")
        manifest_member.size = len(payload)
        target.addfile(manifest_member, io.BytesIO(payload))
    return damaged


# --- The copy says which files it lacks ---


def test_an_own_copy_of_a_vault_that_lost_a_file_goes_out_without_it_and_says_so(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    photo = _lose(database_path, stored["photo"])

    saved = _own_copy(database_path, tmp_path)

    manifest = _manifest_of(saved)
    assert manifest["backup_format_version"] == INCOMPLETE_FORMAT
    assert manifest["missing_files"] == [photo]
    assert photo not in _names_in(saved)
    assert photo not in [entry["archive_name"] for entry in manifest["files"]]
    assert lost_file_count_of_backup(saved) == 1


def test_an_own_copy_of_a_whole_vault_is_the_format_every_metalist_restores(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})

    saved = _own_copy(database_path, tmp_path)

    manifest = _manifest_of(saved)
    assert manifest["backup_format_version"] == WHOLE_FORMAT
    assert "missing_files" not in manifest
    assert lost_file_count_of_backup(saved) == 0


def test_the_hosted_service_hears_that_an_own_copy_went_out_without_files(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    _lose(database_path, stored["photo"])
    logged: list[tuple[str, str, dict[str, object]]] = []
    monkeypatch.setattr(own_copy.token_service, "verify_token", lambda token: token == SIGNED_IN)
    monkeypatch.setattr(own_copy, "remember_own_copy_downloaded", lambda *, moment, token: None)
    monkeypatch.setattr(own_copy.safe_log, "log_event", lambda level, event, **fields: logged.append((level, event, fields)))

    sent = b"".join(own_copy_pieces(database_path=database_path, now_utc=NOON, token=SIGNED_IN))

    assert sent != b""
    assert ("ERROR", "own_copy.stored_files_missing", {"count": 1}) in logged


def test_the_size_said_before_a_download_leaves_out_a_lost_file(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"r" * 5_000, "photo": b"p" * 70_000})
    store = blob_store_for_database(database_path)
    _lose(database_path, stored["photo"])

    expected = database_path.stat().st_size + resolve_file_catalog_path(database_path).stat().st_size
    expected += store.stored_size(stored["report"].blob_id)

    assert vault_archive_size_bytes(database_path) == expected


def test_a_backup_of_a_vault_that_lost_a_file_goes_on_without_it_and_says_so(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # The maintainer's company, 2026-12-03: one lost file must not stop every backup or block updates.
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    photo = _lose(database_path, stored["photo"])
    logged: list[tuple[str, str, dict[str, object]]] = []
    monkeypatch.setattr(backup_service.safe_log, "log_event", lambda level, event, **fields: logged.append((level, event, fields)))
    backups = tmp_path / "backups"

    made = create_timestamped_backup_for_paths(database_path, backups)

    saved = backups / made.filename
    manifest = _manifest_of(saved)
    assert manifest["backup_format_version"] == INCOMPLETE_FORMAT
    assert manifest["missing_files"] == [photo]
    assert photo not in _names_in(saved)
    assert lost_file_count_of_backup(saved) == 1
    assert ("ERROR", "backup.stored_files_missing", {"count": 1}) in logged
    assert [path.name for path in backups.iterdir()] == [made.filename], "published, and no .partial left"


def test_a_backup_of_a_whole_vault_is_the_format_every_metalist_restores(tmp_path: Path) -> None:
    database_path, _ = _vault(tmp_path, {"report": b"report bytes"})
    backups = tmp_path / "backups"

    saved = backups / create_timestamped_backup_for_paths(database_path, backups).filename

    assert _manifest_of(saved)["backup_format_version"] == WHOLE_FORMAT
    assert "missing_files" not in _manifest_of(saved)


def test_the_backup_before_an_update_goes_on_without_a_lost_file(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    _lose(database_path, stored["photo"])

    # Read back as a restore reads it: the update goes ahead with it.
    saved = backup_service.create_verified_backup_for_update(database_path)

    assert lost_file_count_of_backup(saved) == 1


# --- The restore says so before it starts ---


def test_a_copy_that_lacks_a_file_is_not_restored_until_the_person_was_told(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    _lose(database_path, stored["photo"])
    saved = _own_copy(database_path, tmp_path)
    home = _home(tmp_path)

    with pytest.raises(InputRejected, match=r"^This copy is missing 1 file\. "):
        restore_backup_to_paths(saved, home, accepts_missing_files=False)

    assert not home.exists()
    assert not resolve_file_catalog_path(home).exists()


def test_the_person_is_told_how_many_files_not_how_many_stored_pieces(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes", "scan": b"scan bytes"})
    _lose(database_path, stored["photo"])
    _lose(database_path, stored["scan"])
    # The photo's text is lost with it: one file to the person, two stored pieces.
    _lose(database_path, _add_text_of(database_path, "photo", b"words in the photo"))
    saved = _own_copy(database_path, tmp_path)

    assert len(_manifest_of(saved)["missing_files"]) == 3
    assert lost_file_count_of_backup(saved) == 2
    with pytest.raises(InputRejected, match=r"^This copy is missing 2 files\. "):
        restore_backup_to_paths(saved, _home(tmp_path), accepts_missing_files=False)


def test_a_restored_copy_holds_every_file_but_the_lost_one(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    _lose(database_path, stored["photo"])
    saved = _own_copy(database_path, tmp_path)
    saved_hash = hashlib.sha256(saved.read_bytes()).digest()
    home = _home(tmp_path)

    restore_backup_to_paths(saved, home, accepts_missing_files=True)

    assert _markers(home) == ["Morning run"]
    # The lost file has no row, so a note that embeds it shows a missing reference; the catalog
    # names only files that are there.
    assert _catalog_rows(home, "files") == {"report"}
    store = blob_store_for_database(home)
    assert store.read_all(stored["report"].blob_id, stored["report"].seal) == b"report bytes"
    assert store.absent(sorted(backup_service._catalog_blob_ids(resolve_file_catalog_path(home)))) == []
    # The copy itself is never changed, and still says what it lacks.
    assert hashlib.sha256(saved.read_bytes()).digest() == saved_hash
    assert lost_file_count_of_backup(saved) == 1


def test_a_lost_file_takes_its_text_with_it(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    photo_text = _add_text_of(database_path, "photo", b"words in the photo")
    report_text = _add_text_of(database_path, "report", b"words in the report")
    _lose(database_path, stored["photo"])
    saved = _own_copy(database_path, tmp_path)
    home = _home(tmp_path)

    restore_backup_to_paths(saved, home, accepts_missing_files=True)

    assert _catalog_rows(home, "file_texts") == {"report"}
    store = blob_store_for_database(home)
    assert store.contains(report_text.blob_id)
    # The text of a file that is gone is of no use: it is not kept.
    assert not store.contains(photo_text.blob_id)


def test_a_copy_that_lacks_only_a_files_text_restores_without_asking(tmp_path: Path) -> None:
    # The file is there; MetaList reads its text again. Nothing of the person's is missing.
    database_path, stored = _vault(tmp_path, {"report": b"report bytes"})
    _lose(database_path, _add_text_of(database_path, "report", b"words in the report"))
    saved = _own_copy(database_path, tmp_path)
    home = _home(tmp_path)

    assert _manifest_of(saved)["backup_format_version"] == INCOMPLETE_FORMAT
    assert lost_file_count_of_backup(saved) == 0
    restore_backup_to_paths(saved, home, accepts_missing_files=False)

    assert _catalog_rows(home, "files") == {"report"}
    assert _catalog_rows(home, "file_texts") == set()
    assert blob_store_for_database(home).read_all(stored["report"].blob_id, stored["report"].seal) == b"report bytes"


def test_restoring_over_a_vault_that_has_the_file_leaves_the_copys_lost_file_lost(tmp_path: Path) -> None:
    # The restored vault is the copy's: what it lacks is not taken from the vault it replaces.
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    photo_path = blob_store_for_database(database_path).path_of(stored["photo"].blob_id)
    kept = photo_path.read_bytes()
    _lose(database_path, stored["photo"])
    saved = _own_copy(database_path, tmp_path)
    photo_path.write_bytes(kept)

    restore_backup_to_paths(saved, database_path, accepts_missing_files=True)

    assert _catalog_rows(database_path, "files") == {"report"}
    assert not blob_store_for_database(database_path).contains(stored["photo"].blob_id)


# --- A gap the copy does not declare is still refused ---


def test_a_copy_with_a_gap_it_does_not_declare_is_refused(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    whole = _own_copy(database_path, tmp_path)
    blob_id = stored["photo"].blob_id
    damaged = _archive_without(whole, tmp_path, dropped=f"files/blobs/{blob_id[:2]}/{blob_id}.mlb", change={})
    home = _home(tmp_path)

    for accepts_missing_files in (False, True):
        with pytest.raises(RuntimeError, match="lacks 1 stored file.s. its catalog names and does not say so"):
            restore_backup_to_paths(damaged, home, accepts_missing_files=accepts_missing_files)

    assert not home.exists()
    assert blob_store_for_database(home).absent([stored["report"].blob_id]) == [stored["report"].blob_id]
    with pytest.raises(RuntimeError, match="does not say so"):
        _check_archive_would_restore(damaged, namespace="dana")


def test_a_copy_that_declares_its_gap_passes_the_check_a_restore_makes(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    _lose(database_path, stored["photo"])

    _check_archive_would_restore(_own_copy(database_path, tmp_path), namespace="dana")


def _manifest(**change: object) -> dict[str, object]:
    held = "files/blobs/ab/ab000000000000000000000000000000.mlb"
    manifest: dict[str, object] = {
        "backup_format_version": INCOMPLETE_FORMAT,
        "manifest_schema_version": 1,
        "namespace": "dana",
        "created_at": NOON.isoformat(),
        "encryption_enabled": False,
        "files": [
            {"archive_name": "dana.metalist.db", "database_role": "notes", "size_bytes": 1, "sha256": "0" * 64},
            {"archive_name": "files/catalog.db", "database_role": "catalog", "size_bytes": 1, "sha256": "0" * 64},
            {"archive_name": held, "database_role": "blob", "size_bytes": 1, "sha256": "0" * 64},
        ],
        "missing_files": ["files/blobs/cd/cd000000000000000000000000000000.mlb"],
    }
    manifest.update(change)
    return {key: value for key, value in manifest.items() if value is not ...}


def test_a_manifest_that_names_missing_files_is_read() -> None:
    validated = _validate_archive_manifest(_manifest(), expected_namespace="dana")

    assert validated["missing_files"] == ["files/blobs/cd/cd000000000000000000000000000000.mlb"]


@pytest.mark.parametrize(
    ("change", "said"),
    [
        ({"backup_format_version": WHOLE_FORMAT}, "names missing files but is format 2"),
        ({"missing_files": ...}, "does not name them"),
        ({"missing_files": []}, "does not name them"),
        ({"missing_files": "files/blobs/cd/cd000000000000000000000000000000.mlb"}, "does not name them"),
        ({"missing_files": [7]}, "entries must be names"),
        ({"missing_files": ["../outside.mlb"]}, "outside.mlb"),
        ({"missing_files": ["dana.metalist.db"]}, "dana.metalist.db"),
        ({"missing_files": ["files/blobs/ab/ab000000000000000000000000000000.mlb"]}, "both holds and lacks"),
        ({"missing_files": ["files/blobs/cd/cd000000000000000000000000000000.mlb"] * 2}, "twice"),
    ],
)
def test_a_manifest_that_says_it_lacks_files_in_a_way_metalist_does_not_write_is_refused(
    change: dict[str, object], said: str,
) -> None:
    with pytest.raises(RuntimeError, match=said):
        _validate_archive_manifest(_manifest(**change), expected_namespace="dana")


def test_a_manifest_that_lacks_files_but_holds_no_catalog_is_refused() -> None:
    manifest = _manifest()
    manifest["files"] = [entry for entry in manifest["files"] if entry["database_role"] != "catalog"]

    with pytest.raises(RuntimeError, match="holds no catalog"):
        _validate_archive_manifest(manifest, expected_namespace="dana")


# --- The restore dialog's requests ---

THIS_COMPUTER = Request({"type": "http", "client": ("127.0.0.1", 50000), "headers": []})
HOME_PORT = 8010


@pytest.fixture
def home(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> dict[str, object]:
    """Dana's own MetaList, its backup folder holding the copy Dana downloaded: a vault that
    lost its photo. What the routes did besides restoring is in "events"."""
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    _lose(database_path, stored["photo"])
    saved = _own_copy(database_path, tmp_path)
    vaults = tmp_path / "home"
    events: list[str] = []
    monkeypatch.setattr(backups_route, "load_backup_settings", lambda *, token: {
        "folder_path": str(saved.parent), "selected_namespaces": ["dana"], "retention_count": 30,
    })
    monkeypatch.setattr(backups_route, "resolve_namespace_directory", lambda *, namespace: vaults / namespace)
    monkeypatch.setattr(
        backups_route, "resolve_namespaced_database_path", lambda *, namespace: vaults / namespace / f"{namespace}.metalist.db",
    )
    monkeypatch.setattr(backups_route, "load_all_namespace_launch_profiles", lambda: [])
    monkeypatch.setattr(backups_route, "load_namespace_launch_profile", lambda *, namespace: None)
    monkeypatch.setattr(backups_route, "save_namespace_launch_profile", lambda **kwargs: events.append("profile saved"))
    monkeypatch.setattr(backups_route, "save_namespace_network_sharing", lambda *, namespace, shared: None)
    monkeypatch.setattr(backups_route, "stop_namespace_for_restore", lambda *, namespace: events.append("vault stopped"))
    return {"saved": saved, "vaults": vaults, "events": events, "stored": stored}


def _chosen(saved: Path, *, target: str, **more: object) -> dict[str, object]:
    return {
        "backup_id": f"folder::dana::{saved.name}", "source": "folder", "backup_filename": saved.name,
        "backup_namespace": "dana", "target_namespace": target, **more,
    }


def test_the_restore_dialog_is_told_how_many_files_the_copy_lacks(home: dict[str, object]) -> None:
    payload = backups_route.BackupRestorePreflightRequest(**_chosen(home["saved"], target="dana"))

    response = backups_route.restore_backup_preflight(payload=payload, request=THIS_COMPUTER, token="token")

    assert response.missing_file_count == 1


def test_a_restore_the_person_was_not_told_about_is_refused_before_anything_is_stopped(home: dict[str, object]) -> None:
    payload = backups_route.BackupRestoreRequest(**_chosen(home["saved"], target="dana"), accepts_missing_files=False)

    with pytest.raises(InputRejected, match=r"^This copy is missing 1 file\. "):
        backups_route.restore_backup(payload=payload, request=THIS_COMPUTER, token="token")

    assert home["events"] == []
    assert not (home["vaults"] / "dana").exists()


def test_a_restore_the_person_went_on_with_brings_back_all_but_the_lost_file(home: dict[str, object]) -> None:
    payload = backups_route.BackupRestoreRequest(**_chosen(home["saved"], target="dana"), accepts_missing_files=True)

    backups_route.restore_backup(payload=payload, request=THIS_COMPUTER, token="token")

    restored = home["vaults"] / "dana" / "dana.metalist.db"
    assert _markers(restored) == ["Morning run"]
    assert _catalog_rows(restored, "files") == {"report"}
    assert home["events"] == ["vault stopped", "profile saved"]


def test_a_copy_restored_under_another_name_asks_the_same(home: dict[str, object]) -> None:
    def request(*, accepts_missing_files: bool) -> backups_route.BackupRestoreImportRequest:
        return backups_route.BackupRestoreImportRequest(
            **_chosen(home["saved"], target="dana-at-home"), overwrite_existing_target=False, target_password="",
            launch_profile=backups_route.BackupRestoreLaunchProfileRequest(port=HOME_PORT, https_port=None),
            accepts_missing_files=accepts_missing_files,
        )

    with pytest.raises(InputRejected, match=r"^This copy is missing 1 file\. "):
        backups_route.import_backup(payload=request(accepts_missing_files=False), request=THIS_COMPUTER, token="token")
    assert home["events"] == []

    backups_route.import_backup(payload=request(accepts_missing_files=True), request=THIS_COMPUTER, token="token")

    assert _catalog_rows(home["vaults"] / "dana-at-home" / "dana-at-home.metalist.db", "files") == {"report"}


def test_the_updater_says_which_vault_lost_files_and_goes_on(tmp_path: Path, capsys: pytest.CaptureFixture[str]) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    _lose(database_path, stored["photo"])

    archives = backup_all_namespaces_for_update(namespaces_directory=database_path.parent.parent)

    assert len(archives) == 1
    said = capsys.readouterr().out
    assert "Vault dana is missing 1 file(s): they were gone before this backup was made, so it lacks them too.\n" in said


def test_the_backup_result_says_which_vault_lost_files(tmp_path: Path) -> None:
    database_path, stored = _vault(tmp_path, {"report": b"report bytes", "photo": b"photo bytes"})
    _lose(database_path, stored["photo"])
    backups = tmp_path / "backups"
    made = create_timestamped_backup_for_paths(database_path, backups)

    # What the run route answers with for this vault (backups.py, run_backup).
    assert backups_route.lost_file_count_of_backup(backups / made.filename) == 1
    assert "missing_file_count" in backups_route.BackupRunDestinationResponse.model_fields
