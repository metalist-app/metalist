"""On the hosted service MetaList makes no safety backup before it upgrades a vault's database:
the service's snapshot before a deploy is the safety copy (decided 2026-12-02,
docs/ready-to-build/deployment-profiles.md §4). So a hosted vault upgrades only when the deploy
says, in the container's environment, that a snapshot is confirmed, naming the database version
that snapshot holds (the name and the value agreed with the hosted service, 2026-12-02).
Without it nothing sets up tables in the vault and the start stops, with a status of its own
that the hosted service reads: the vault stays at the version the release before left it at,
which can still open it. The check is made where every opening of a vault sets up its tables
(schema.initialize_schema), and before that in the launcher and at the start of the vault's
server, so the refusal comes early.

A hosted vault with no version yet is new: every hosted vault was created at a version this
MetaList knows, so none is at the version before versions were kept.

Elsewhere nothing here applies: a personal install keeps its own safety backups
(backup_service.py)."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
import sqlite3

from app.db.version import CURRENT_DATABASE_VERSION, NO_DATABASE_VERSION
from app.db.version import database_file_of, database_version_of, database_version_on_disk
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT, resolve_deployment_profile
from app.version import __version__

# The database version the confirmed snapshot holds, e.g. METALIST_UPGRADE_SNAPSHOT_CONFIRMED=22.
# A version, not a yes: one left set from an earlier upgrade allows nothing later.
SNAPSHOT_VARIABLE_NAME = "METALIST_UPGRADE_SNAPSHOT_CONFIRMED"
# The exit status of a hosted start that found its vault waiting for a confirmed snapshot: not
# a failure, and told apart from one by the hosted service (main.py).
EXIT_UPGRADE_NEEDS_SNAPSHOT = 4


class UpgradeNeedsSnapshot(Exception):
    """A hosted vault that would upgrade, with no confirmed snapshot of it: an expected refusal,
    its message for the hosted service. It names the vault's database, so the start that stops
    here can write that snapshot (hosted_snapshot.snapshot_before_upgrade); None for a database
    in memory."""

    def __init__(self, message: str, *, database_path: Path | None) -> None:
        super().__init__(message)
        self.database_path = database_path


def makes_its_own_safety_backups(*, environ: Mapping[str, str]) -> bool:
    """Whether MetaList copies a vault before upgrading it: everywhere but the hosted service."""
    return resolve_deployment_profile(environ=environ) != HOSTED_DEPLOYMENT


def waits_for_upgrade(database_version: int) -> bool:
    """Whether a vault saved at this version is one this MetaList would upgrade. A vault with
    no database yet is new, not older."""
    return NO_DATABASE_VERSION < database_version < CURRENT_DATABASE_VERSION


def _refusal(*, vault: str, database_version: int, found: str) -> str:
    return (
        f"Vault {vault} is at database version {database_version}, and MetaList {__version__} would "
        f"upgrade it to {CURRENT_DATABASE_VERSION}. With {DEPLOYMENT_VARIABLE_NAME}=hosted MetaList "
        f"makes no safety backup, so it upgrades only when {SNAPSHOT_VARIABLE_NAME}={database_version} "
        f"says a snapshot of the vault at that version is confirmed; {found}. The vault was not upgraded."
    )


def require_snapshot_before_upgrade(*, database_path: Path, environ: Mapping[str, str]) -> None:
    """Stop a hosted start when the vault would upgrade and the deploy has not said a snapshot
    of it at its version is confirmed. Reads the vault without writing to it."""
    if makes_its_own_safety_backups(environ=environ):
        return
    _require_snapshot(database_path=database_path, database_version=database_version_on_disk(database_path), environ=environ)


def require_snapshot_before_setting_up_tables(connection: sqlite3.Connection, *, environ: Mapping[str, str]) -> None:
    """The same refusal for a vault already open, before its tables are set up: setting them up
    adds this release's tables and columns to an older vault, which is the upgrade's first step."""
    if makes_its_own_safety_backups(environ=environ):
        return
    _require_snapshot(database_path=database_file_of(connection), database_version=database_version_of(connection), environ=environ)


def _require_snapshot(*, database_path: Path | None, database_version: int, environ: Mapping[str, str]) -> None:
    if not waits_for_upgrade(database_version):
        return
    vault = ""
    if database_path is not None:
        vault = database_path.parent.name
    if SNAPSHOT_VARIABLE_NAME not in environ:
        raise UpgradeNeedsSnapshot(
            _refusal(vault=vault, database_version=database_version, found="it is not set"), database_path=database_path,
        )
    confirmed = environ[SNAPSHOT_VARIABLE_NAME].strip()
    if confirmed != str(database_version):
        raise UpgradeNeedsSnapshot(
            _refusal(vault=vault, database_version=database_version, found=f"it says {confirmed!r}"), database_path=database_path,
        )
