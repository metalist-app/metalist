"""On the hosted service MetaList makes no safety backup before a database upgrade: the
service's snapshot before a deploy is the safety copy, and a vault upgrades only when the deploy
says one was taken for this release (docs/ready-to-build/deployment-profiles.md §4,
app/db/upgrade_snapshot.py). Elsewhere a vault is copied first, as before."""

from __future__ import annotations

from contextlib import closing
import hashlib
from pathlib import Path
import sqlite3
import sys

import pytest

import main as main_module

from app.db.schema import initialize_schema
from app.db.upgrade_snapshot import (
    EXIT_UPGRADE_NEEDS_SNAPSHOT,
    SNAPSHOT_VARIABLE_NAME,
    UpgradeNeedsSnapshot,
    makes_its_own_safety_backups,
    require_snapshot_before_setting_up_tables,
    require_snapshot_before_upgrade,
    waits_for_upgrade,
)
from app.db.version import CURRENT_DATABASE_VERSION, EXIT_VAULT_NEEDS_NEWER_METALIST, NO_DATABASE_VERSION
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, DEPLOYMENT_PROFILES, HOSTED_DEPLOYMENT
from app.models.database import SafeSession
from app.services import backup_service
from app.services.auth_service import AuthService
from app.version import __version__
from tests.unit.test_authenticated_database_migrations import _DatabaseHandle, _encrypted_legacy_connection

HOSTED = {DEPLOYMENT_VARIABLE_NAME: HOSTED_DEPLOYMENT}
OLDER = CURRENT_DATABASE_VERSION - 1
APP = Path(__file__).resolve().parents[2] / "app"


def _vault_at(tmp_path: Path, version: int) -> Path:
    database_path = tmp_path / "fixture" / "fixture.metalist.db"
    database_path.parent.mkdir()
    with closing(sqlite3.connect(database_path)) as connection:
        connection.execute("CREATE TABLE counter (value INTEGER)")
        connection.execute(f"PRAGMA user_version = {version}")
        connection.commit()
    return database_path


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_only_an_older_vault_waits_for_an_upgrade() -> None:
    assert waits_for_upgrade(OLDER)
    assert not waits_for_upgrade(NO_DATABASE_VERSION)
    assert not waits_for_upgrade(CURRENT_DATABASE_VERSION)


def test_every_profile_but_hosted_makes_its_own_safety_backups() -> None:
    for profile in DEPLOYMENT_PROFILES:
        assert makes_its_own_safety_backups(environ={DEPLOYMENT_VARIABLE_NAME: profile}) == (profile != HOSTED_DEPLOYMENT)
    assert makes_its_own_safety_backups(environ={})


def test_a_hosted_start_stops_when_no_snapshot_was_said_and_leaves_the_vault_as_it_was(tmp_path: Path) -> None:
    database_path = _vault_at(tmp_path, OLDER)
    before = _sha256(database_path)

    with pytest.raises(UpgradeNeedsSnapshot) as refusal:
        require_snapshot_before_upgrade(database_path=database_path, environ=HOSTED)

    message = str(refusal.value)
    assert f"Vault fixture is at database version {OLDER}, and MetaList {__version__} would upgrade it" in message
    assert f"{SNAPSHOT_VARIABLE_NAME}={OLDER} " in message
    assert "it is not set" in message
    assert _sha256(database_path) == before
    assert sorted(path.name for path in database_path.parent.iterdir()) == ["fixture.metalist.db"]


@pytest.mark.parametrize("written", [str(OLDER - 1), str(CURRENT_DATABASE_VERSION), "1", "true", "yes", __version__, ""])
def test_a_snapshot_of_the_vault_at_another_version_allows_nothing(tmp_path: Path, written: str) -> None:
    """One left set from an earlier upgrade, or a plain yes, upgrades nothing."""
    database_path = _vault_at(tmp_path, OLDER)

    with pytest.raises(UpgradeNeedsSnapshot, match=f"it says {written!r}"):
        require_snapshot_before_upgrade(database_path=database_path, environ={**HOSTED, SNAPSHOT_VARIABLE_NAME: written})


def test_a_confirmed_snapshot_of_the_vault_at_its_version_lets_it_upgrade(tmp_path: Path) -> None:
    database_path = _vault_at(tmp_path, OLDER)

    require_snapshot_before_upgrade(database_path=database_path, environ={**HOSTED, SNAPSHOT_VARIABLE_NAME: f" {OLDER}\n"})


def test_a_current_or_new_hosted_vault_starts_without_a_snapshot(tmp_path: Path) -> None:
    require_snapshot_before_upgrade(database_path=tmp_path / "new" / "new.metalist.db", environ=HOSTED)
    for version in (NO_DATABASE_VERSION, CURRENT_DATABASE_VERSION):
        (tmp_path / str(version)).mkdir()
        require_snapshot_before_upgrade(database_path=_vault_at(tmp_path / str(version), version), environ=HOSTED)


def test_off_hosted_no_snapshot_is_asked_for(tmp_path: Path) -> None:
    database_path = _vault_at(tmp_path, OLDER)

    require_snapshot_before_upgrade(database_path=database_path, environ={})
    require_snapshot_before_upgrade(database_path=database_path, environ={DEPLOYMENT_VARIABLE_NAME: "self-hosted"})


def _tables(database_path: Path) -> list[str]:
    with closing(sqlite3.connect(f"{database_path.as_uri()}?mode=ro", uri=True)) as connection:
        return [row[0] for row in connection.execute("SELECT name FROM sqlite_master ORDER BY name")]


def test_no_opening_of_an_older_hosted_vault_sets_up_this_releases_tables(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Setting up tables is the upgrade's first step, and the launcher does it before the vault's
    server starts: found 2026-12-02 by starting an older hosted vault for real."""
    database_path = _vault_at(tmp_path, OLDER)
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT)
    monkeypatch.delenv(SNAPSHOT_VARIABLE_NAME, raising=False)

    with closing(sqlite3.connect(database_path)) as connection:
        with pytest.raises(UpgradeNeedsSnapshot, match="The vault was not upgraded"):
            initialize_schema(connection)
    assert _tables(database_path) == ["counter"]

    monkeypatch.setenv(SNAPSHOT_VARIABLE_NAME, str(OLDER))
    with closing(sqlite3.connect(database_path)) as connection:
        initialize_schema(connection)
        connection.commit()
    assert "notes" in _tables(database_path)


def test_off_hosted_an_older_vaults_tables_are_set_up_as_ever(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path = _vault_at(tmp_path, OLDER)
    monkeypatch.delenv(DEPLOYMENT_VARIABLE_NAME, raising=False)

    with closing(sqlite3.connect(database_path)) as connection:
        require_snapshot_before_setting_up_tables(connection, environ={})
        initialize_schema(connection)
        connection.commit()
    assert "notes" in _tables(database_path)


def test_the_launcher_asks_for_the_snapshot_before_it_touches_the_vault() -> None:
    source = (APP / "server_runtime.py").read_text(encoding="utf-8")
    opening = source[source.index("def _connect_namespace_database("):]
    assert opening.index("require_snapshot_before_upgrade(database_path=database_path, environ=os.environ)") < opening.index("recover_pending_change(database_path)")
    assert opening.index("recover_pending_change(database_path)") < opening.index("sqlite3.connect(")


def test_a_hosted_vault_without_a_password_is_not_copied_before_it_upgrades(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    database_path = _vault_at(tmp_path, OLDER)
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT)

    assert backup_service.back_up_before_passwordless_upgrade(database_path) is False

    assert not (database_path.parent / "backups").exists()


def test_a_hosted_vault_is_not_copied_before_it_upgrades_at_unlock(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # The injected connection bypasses SafeSession setup. Point the claim check at
    # this fixture even when an earlier test used an in-memory vault.
    database_path = tmp_path / "namespace.db"
    monkeypatch.setattr(SafeSession, "_use_memory", False)
    monkeypatch.setattr(SafeSession, "_db_path", database_path)
    events: list[str] = []
    monkeypatch.setattr("app.services.auth_service.create_timestamped_backup", lambda: events.append("backup"))
    monkeypatch.setattr("app.services.auth_service.trim_safety_backups", lambda: events.append("trim"))
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT)
    # This process holds the vault's claim (vault_claim.py): checked before the upgrade commits.
    claims: list[Path] = []
    monkeypatch.setattr("app.services.auth_service.require_claim_held", claims.append)

    with closing(_encrypted_legacy_connection(database_path)) as connection:
        result = AuthService(_DatabaseHandle(connection)).run_authenticated_database_migrations(dek=b"d" * 32)
    assert claims == [tmp_path]

    assert result.final_version == CURRENT_DATABASE_VERSION
    assert events == ["trim"]


def test_the_start_asks_for_the_snapshot_before_anything_opens_the_vault_for_writing() -> None:
    source = (APP / "main.py").read_text(encoding="utf-8")
    newer_check = source.index("require_database_not_newer(SafeSession._db_path)")
    snapshot_check = source.index("require_snapshot_before_upgrade(database_path=SafeSession._db_path, environ=os.environ)")
    first_write = source.index("with begin_writer() as connection:")
    assert newer_check < snapshot_check < first_write
    assert snapshot_check < source.index("back_up_before_passwordless_upgrade(SafeSession._db_path)")


def test_the_command_says_it_plainly_and_stops_with_a_status_of_its_own(monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]) -> None:
    """The hosted service tells "waiting for a confirmed snapshot" from a failure by the status."""
    def refuse(argv: list[str]) -> None:
        raise UpgradeNeedsSnapshot("Vault default is at database version 22. The vault was not upgraded.", database_path=None)

    monkeypatch.setattr(main_module, "main", refuse)
    monkeypatch.setattr(sys, "argv", ["metalist"])
    monkeypatch.delenv("METALIST_ORCHESTRATED_CHILD", raising=False)

    with pytest.raises(SystemExit) as stopped:
        main_module.cli()

    assert stopped.value.code == EXIT_UPGRADE_NEEDS_SNAPSHOT
    assert EXIT_UPGRADE_NEEDS_SNAPSHOT not in (0, 1, EXIT_VAULT_NEEDS_NEWER_METALIST)
    assert capsys.readouterr().err.strip() == "Vault default is at database version 22. The vault was not upgraded."
