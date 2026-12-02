"""On the hosted service MetaList makes no safety backup before it upgrades a vault's database:
the service's snapshot before a deploy is the safety copy (decided 2026-12-02,
docs/ready-to-build/deployment-profiles.md §4). So a hosted vault upgrades only when the deploy
says that snapshot exists, in the container's environment, naming the release it was taken for.
Without it nothing sets up tables in the vault and the start stops: the vault stays at the
version the release before left it at, which can still open it. The check is made where every
opening of a vault sets up its tables (schema.initialize_schema), and before that at the start
of the vault's server, so the refusal comes early.

A hosted vault with no version yet is new: every hosted vault was created at a version this
MetaList knows, so none is at the version before versions were kept.

Elsewhere nothing here applies: a personal install keeps its own safety backups
(backup_service.py)."""

from __future__ import annotations

from collections.abc import Mapping
from pathlib import Path
import sqlite3

from app.db.version import CURRENT_DATABASE_VERSION, NO_DATABASE_VERSION
from app.db.version import database_version_of, database_version_on_disk, vault_name_of
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT, resolve_deployment_profile
from app.version import __version__

# The release the deploy took its snapshot for, e.g. METALIST_SNAPSHOT_TAKEN_FOR=0.36.0. A name
# of a release, not a yes: one left set from an earlier deploy allows nothing later.
SNAPSHOT_VARIABLE_NAME = "METALIST_SNAPSHOT_TAKEN_FOR"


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
        f"makes no safety backup, so it upgrades only when {SNAPSHOT_VARIABLE_NAME}={__version__} "
        f"says a snapshot was taken for this release; {found}. The vault was not upgraded."
    )


def require_snapshot_before_upgrade(*, database_path: Path, environ: Mapping[str, str]) -> None:
    """Stop a hosted start when the vault would upgrade and the deploy has not said a snapshot
    was taken for this release. Reads the vault without writing to it."""
    if makes_its_own_safety_backups(environ=environ):
        return
    _require_snapshot(vault=database_path.parent.name, database_version=database_version_on_disk(database_path), environ=environ)


def require_snapshot_before_setting_up_tables(connection: sqlite3.Connection, *, environ: Mapping[str, str]) -> None:
    """The same refusal for a vault already open, before its tables are set up: setting them up
    adds this release's tables and columns to an older vault, which is the upgrade's first step."""
    if makes_its_own_safety_backups(environ=environ):
        return
    _require_snapshot(vault=vault_name_of(connection), database_version=database_version_of(connection), environ=environ)


def _require_snapshot(*, vault: str, database_version: int, environ: Mapping[str, str]) -> None:
    if not waits_for_upgrade(database_version):
        return
    if SNAPSHOT_VARIABLE_NAME not in environ:
        raise RuntimeError(_refusal(vault=vault, database_version=database_version, found="it is not set"))
    taken_for = environ[SNAPSHOT_VARIABLE_NAME].strip()
    if taken_for != __version__:
        raise RuntimeError(_refusal(vault=vault, database_version=database_version, found=f"it names {taken_for!r}"))
