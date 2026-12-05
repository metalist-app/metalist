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

NO_IDLE_TIMEOUT_MINUTES = 0
_MINUTES_IN_A_DAY = 1_440
# The longest timeout the Session Idle Timeout… dialog takes (session_timeout_service.py).
SERVER_IDLE_TIMEOUT_MINUTES = _MINUTES_IN_A_DAY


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


def idle_timeout_default_minutes() -> int:
    """A vault's idle timeout until its owner chooses one (§3 item 7, decided 2026-12-02): none
    on the person's own computer; a day on a server, where a vault should not stay open for
    ever on a lost or shared device. The owner's saved choice, off included, wins
    (session_timeout_service.py)."""
    if runs_on_the_persons_computer():
        return NO_IDLE_TIMEOUT_MINUTES
    return SERVER_IDLE_TIMEOUT_MINUTES


def backup_reminder_default() -> str:
    if is_hosted():
        return OFF_BACKUP_REMINDER
    return WEEKLY_BACKUP_REMINDER


def refuse_native_dialog_off_the_persons_computer() -> None:
    """The folder and file dialogs open on the server's screen, which outside personal is
    nobody's (§2): refused, as the browser hides them."""
    if not runs_on_the_persons_computer():
        raise InputRejected("This MetaList runs on a server, not on your computer, so it cannot open a folder dialog")


def refuse_servers_own_controls_when_hosted() -> None:
    """On the hosted service the server is the operator's (§4): which ports a vault has, updating
    MetaList, and a memory measurement that holds every write for seconds are not a user's to
    run. Nor is a vault as a process: a container runs one vault, and MetaList never opens,
    creates, renames or deletes one there. Each such route refuses; the page leaves their
    commands out."""
    if is_hosted():
        raise InputRejected("The hosted service looks after this, so it is not available here")


def derives_keys_in_the_browser() -> bool:
    """Whether the page derives the vault's key itself and sends that, never the password: on
    the hosted service (deployment-profile.js, derivesVaultKey, decides the same on the page)."""
    return is_hosted()


def refuse_passwords_when_hosted() -> None:
    """On the hosted service a vault's password never leaves the person's device
    (docs/future-plans/browser-derives-vault-key.md): the browser derives the vault's key and
    sends that. Every route that takes a password refuses there."""
    if is_hosted():
        raise InputRejected("This MetaList takes a vault's key, never its password; reload the page and try again")


def refuse_removing_the_password_on_a_server() -> None:
    """A vault on a server always has a password: on the hosted service (the maintainer,
    2026-11-29), and on a person's own server since a vault without one serves nothing there
    (§3 item 2, 2026-12-02), so removing it would shut its owner out. Remove Password refuses,
    and the page leaves the command out (canRemovePassword)."""
    if not runs_on_the_persons_computer():
        raise InputRejected("A vault on a server always has a password, so it cannot be removed")


def sets_first_password_at_sign_in() -> bool:
    """On a server a vault without a password shows nothing but the screen that sets one (hosted:
    the maintainer, 2026-11-29; a person's own server: §3 item 2, 2026-12-02). On the hosted
    service the account's first sign-in creates it, through the key route; on a person's own
    server whoever holds the setup code does (asks_setup_code_for_first_password). On the
    person's own computer such a vault simply opens."""
    return not runs_on_the_persons_computer()


def asks_setup_code_for_first_password() -> bool:
    """On a person's own server anyone who reaches it sees the screen that creates a vault's
    first password, so creating it also takes the one-time code MetaList printed where it
    started (§3 item 1, 2026-12-02; app/security/setup_code.py). The hosted service has its
    account sign-in in front; a person's own computer has the person."""
    return deployment_profile() == SELF_HOSTED_DEPLOYMENT


def refuse_opening_a_vault_without_a_password_on_a_server() -> None:
    """The session a vault without a password hands out is refused on a server, so nothing of
    the vault is served until its password is set."""
    if not runs_on_the_persons_computer():
        raise InputRejected("Create this vault's password first; reload the page to do so")


def refuse_opening_another_vault_before_sign_in_on_a_server() -> None:
    """On a server the sign-in screen knows one vault, the one whose address was opened (§3
    item 3, 2026-12-02): it starts no other. Someone signed in switches from inside the vault
    (the routes under /auth/namespaces, which need the sign-in)."""
    if not runs_on_the_persons_computer():
        raise InputRejected("Sign in to this vault first; another vault opens from inside it")


def refuse_test_mode_when_hosted(*, is_test_mode: bool, environ: Mapping[str, str]) -> None:
    """A hosted server never starts in TEST_MODE (§4), which mounts routes that need no sign-in."""
    if is_test_mode and resolve_deployment_profile(environ=environ) == HOSTED_DEPLOYMENT:
        raise RuntimeError(
            f"{DEPLOYMENT_VARIABLE_NAME}=hosted refuses to start in TEST_MODE: TEST_MODE opens routes that reset "
            "the vault without a sign-in"
        )


def refuse_own_copy_off_hosted() -> None:
    """A vault's own copy is sent to the browser only on the hosted service
    (hosted-own-copy.md): anywhere else a vault is backed up to a folder beside it."""
    if not is_hosted():
        raise InputRejected("Downloading your own copy is for the hosted service; here, use Back Up Now…")


def refuse_backup_folders_when_hosted() -> None:
    """The hosted service never writes a backup to, or reads one from, a path a user gives
    (hosted-own-copy.md, invariant 1): every folder backup route refuses."""
    if is_hosted():
        raise InputRejected("Backups to a folder are not available on the hosted service")
