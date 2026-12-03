"""The one-time setup code a person's own server asks for before a vault's first password
(docs/ready-to-build/deployment-profiles.md §3 item 1; the maintainer, 2026-12-02).

On `self-hosted` a vault without a password serves only the screen that creates one, and
anyone who reaches the server sees that screen. The code shows that whoever creates the
password is whoever runs the server: MetaList prints it where it starts and keeps it in a file
in the vault's folder, and it is gone once the password is set.

The file is the code: a start, a look at the screen and an attempt to create the password each
make it when it is missing, so a vault that lost its password while running (a restored backup
that has none) has one too. Whoever runs the server may read it there at any time.
"""

from __future__ import annotations

from collections.abc import Mapping
import hmac
import os
from pathlib import Path
import secrets
import threading

from app.deployment_profile import SELF_HOSTED_DEPLOYMENT, resolve_deployment_profile

SETUP_CODE_FILE_NAME = "setup-code.txt"
# The page sends the code beside the new password (auth.js, _createFirstPassword).
SETUP_CODE_HEADER = "X-Metalist-Setup-Code"
# Letters and digits nobody mistakes for one another when copying from a terminal: no 0 or O,
# no 1, I or L, no U.
_ALPHABET = "ABCDEFGHJKMNPQRSTVWXYZ23456789"
# Four groups of five: about 98 bits, far beyond guessing, short enough to type.
_GROUP_COUNT = 4
_GROUP_LENGTH = 5
_GROUP_SEPARATOR = "-"
# Only the account that runs MetaList reads the file.
_OWNER_READS_AND_WRITES = 0o600
_one_at_a_time = threading.Lock()


def new_setup_code() -> str:
    return _GROUP_SEPARATOR.join(
        "".join(secrets.choice(_ALPHABET) for _ in range(_GROUP_LENGTH)) for _ in range(_GROUP_COUNT)
    )


def setup_code_path(vault_folder: Path) -> Path:
    return vault_folder / SETUP_CODE_FILE_NAME


def _as_typed(code: str) -> str:
    """A code as compared: its letters and digits, in capitals. Dashes, spaces and the case it
    was typed in do not matter."""
    return "".join(character for character in code.upper() if character.isalnum())


def pending_setup_code(vault_folder: Path) -> str | None:
    """The code waiting in the vault's folder, or None when there is none."""
    path = setup_code_path(vault_folder)
    if not path.exists():
        return None
    code = path.read_text(encoding="utf-8").strip()
    if _as_typed(code) == "":
        raise RuntimeError(f"{path} holds no setup code; delete it and MetaList writes a new one")
    return code


def ensure_setup_code(vault_folder: Path) -> str:
    """The vault's setup code: the one in its folder, or a new one written there."""
    with _one_at_a_time:
        waiting = pending_setup_code(vault_folder)
        if waiting is not None:
            return waiting
        code = new_setup_code()
        descriptor = os.open(
            setup_code_path(vault_folder), os.O_WRONLY | os.O_CREAT | os.O_EXCL, _OWNER_READS_AND_WRITES,
        )
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(f"{code}\n")
        return code


def setup_code_matches(*, vault_folder: Path, typed: str) -> bool:
    # Never empty: a new code has its letters, and a file without any is refused (pending_setup_code).
    expected = _as_typed(ensure_setup_code(vault_folder))
    return hmac.compare_digest(_as_typed(typed).encode("utf-8"), expected.encode("utf-8"))


def forget_setup_code(vault_folder: Path) -> None:
    """Once the vault has its password: the code has done its work."""
    with _one_at_a_time:
        setup_code_path(vault_folder).unlink(missing_ok=True)


def setup_code_at_start(*, vault_folder: Path, has_password: bool, environ: Mapping[str, str]) -> str | None:
    """What a vault's server does about the code when it starts: on a person's own server, a
    vault without a password gets one (returned, to print); a vault with one keeps none, so a
    code a stop left behind is removed. Every other profile has no setup code."""
    if resolve_deployment_profile(environ=environ) != SELF_HOSTED_DEPLOYMENT:
        return None
    if has_password:
        forget_setup_code(vault_folder)
        return None
    return ensure_setup_code(vault_folder)


def screen_asks_setup_code(*, vault_folder: Path, environ: Mapping[str, str]) -> bool:
    """Whether the screen that creates the password asks for the setup code: on a person's own
    server. Whenever it does, the code is in the vault's folder for whoever runs the server, also
    for a vault that lost its password since the start (a restored backup that has none)."""
    if resolve_deployment_profile(environ=environ) != SELF_HOSTED_DEPLOYMENT:
        return False
    ensure_setup_code(vault_folder)
    return True


def setup_code_announcement(*, vault_folder: Path, code: str) -> str:
    """The line a start prints; a vault's folder is named as the vault is."""
    return (
        f"Vault {vault_folder.name} has no password yet. Setup code to create it: {code} "
        f"(also in {setup_code_path(vault_folder)})"
    )
