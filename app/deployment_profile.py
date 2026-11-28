"""Where this server runs (docs/ready-to-build/deployment-profiles.md §1): the person's own
computer, their own server on the internet, or the hosted service. Set by whoever installs
the server, in the process environment; never a user setting, and never inferred from the
network (a laptop serving its phone over Wi-Fi is still personal). Independent of
METALIST_ENVIRONMENT: a hosted test environment is hosted + development."""

from __future__ import annotations

from collections.abc import Mapping
import os

from app.services.input_errors import InputRejected


DEPLOYMENT_VARIABLE_NAME = "METALIST_DEPLOYMENT"
PERSONAL_DEPLOYMENT = "personal"
SELF_HOSTED_DEPLOYMENT = "self-hosted"
HOSTED_DEPLOYMENT = "hosted"
DEPLOYMENT_PROFILES = (PERSONAL_DEPLOYMENT, SELF_HOSTED_DEPLOYMENT, HOSTED_DEPLOYMENT)

# The Backup Reminder's default on each profile (§2): the hosted service keeps its own
# snapshots, so a reminder there is optional and off (docs/future-plans/hosted-own-copy.md §3).
WEEKLY_BACKUP_REMINDER = "weekly"
OFF_BACKUP_REMINDER = "off"


def resolve_deployment_profile(*, environ: Mapping[str, str]) -> str:
    """The profile environ names; personal when it names none. An unknown value is a
    startup error, as for METALIST_ENVIRONMENT."""
    if DEPLOYMENT_VARIABLE_NAME not in environ:
        return PERSONAL_DEPLOYMENT
    profile = environ[DEPLOYMENT_VARIABLE_NAME].strip().lower()
    if profile not in DEPLOYMENT_PROFILES:
        raise RuntimeError(
            f"{DEPLOYMENT_VARIABLE_NAME} must be one of: {', '.join(DEPLOYMENT_PROFILES)}; "
            f"got {environ[DEPLOYMENT_VARIABLE_NAME]!r}"
        )
    return profile


def deployment_profile() -> str:
    return resolve_deployment_profile(environ=os.environ)


def is_hosted() -> bool:
    return deployment_profile() == HOSTED_DEPLOYMENT


def runs_on_the_persons_computer() -> bool:
    """Whether the server's own screen is the person's: only then can it open the operating
    system's folder dialog or look for the person's synced folders."""
    return deployment_profile() == PERSONAL_DEPLOYMENT


def backup_reminder_default() -> str:
    if is_hosted():
        return OFF_BACKUP_REMINDER
    return WEEKLY_BACKUP_REMINDER


def refuse_native_dialog_off_the_persons_computer() -> None:
    """The folder and file dialogs open on the server's screen, which outside personal is
    nobody's (§2): refused, as the browser hides them."""
    if not runs_on_the_persons_computer():
        raise InputRejected("This MetaList runs on a server, not on your computer, so it cannot open a folder dialog")


def refuse_backup_folders_when_hosted() -> None:
    """The hosted service never writes a backup to, or reads one from, a path a user gives
    (hosted-own-copy.md, invariant 1): every folder backup route refuses."""
    if is_hosted():
        raise InputRejected("Backups to a folder are not available on the hosted service")
