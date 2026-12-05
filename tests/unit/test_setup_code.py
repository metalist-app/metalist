"""The one-time setup code a person's own server asks for with a vault's first password
(docs/ready-to-build/deployment-profiles.md §3 item 1; app/security/setup_code.py)."""

from __future__ import annotations

import inspect
from pathlib import Path
import stat
import sys

import pytest
from starlette.requests import Request

import app.api.routes.auth as auth_route
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME
from app.models.database import SafeSession
from app.security.setup_code import (
    SETUP_CODE_FILE_NAME,
    SETUP_CODE_HEADER,
    ensure_setup_code,
    forget_setup_code,
    new_setup_code,
    pending_setup_code,
    screen_asks_setup_code,
    setup_code_announcement,
    setup_code_at_start,
    setup_code_matches,
    setup_code_path,
)
from app.services.input_errors import InputRejected

_CODE_LENGTH_WITH_DASHES = 23
_CODES_COMPARED = 50


def _request_with(headers: dict[str, str]) -> Request:
    return Request({
        "type": "http",
        "headers": [(name.lower().encode("latin-1"), value.encode("latin-1")) for name, value in headers.items()],
    })


def test_a_code_is_four_groups_nobody_misreads_and_no_two_are_alike() -> None:
    codes = {new_setup_code() for _ in range(_CODES_COMPARED)}
    assert len(codes) == _CODES_COMPARED
    for code in codes:
        assert len(code) == _CODE_LENGTH_WITH_DASHES
        groups = code.split("-")
        assert [len(group) for group in groups] == [5, 5, 5, 5]
        assert not set("".join(groups)) & set("01OILU"), code
        assert code == code.upper()


def test_the_code_is_a_file_in_the_vaults_folder_that_only_its_account_reads(tmp_path: Path) -> None:
    assert pending_setup_code(tmp_path) is None
    code = ensure_setup_code(tmp_path)
    path = setup_code_path(tmp_path)
    assert path == tmp_path / SETUP_CODE_FILE_NAME
    assert path.read_text(encoding="utf-8") == f"{code}\n"
    if sys.platform != "win32":
        assert stat.S_IMODE(path.stat().st_mode) == stat.S_IRUSR | stat.S_IWUSR
    # The same code until it is used: a restart, or a second look at the screen, changes nothing.
    assert ensure_setup_code(tmp_path) == code
    assert pending_setup_code(tmp_path) == code


def test_a_code_matches_however_it_is_typed_and_nothing_else_does(tmp_path: Path) -> None:
    code = ensure_setup_code(tmp_path)
    assert setup_code_matches(vault_folder=tmp_path, typed=code)
    assert setup_code_matches(vault_folder=tmp_path, typed=f"  {code.lower().replace('-', ' ')} ")
    assert setup_code_matches(vault_folder=tmp_path, typed=code.replace("-", ""))
    assert not setup_code_matches(vault_folder=tmp_path, typed="")
    assert not setup_code_matches(vault_folder=tmp_path, typed=code[:-1])
    assert not setup_code_matches(vault_folder=tmp_path, typed=new_setup_code())


def test_checking_a_code_writes_one_when_none_waits(tmp_path: Path) -> None:
    """A vault that lost its password while running has no code yet: the first try is refused
    and leaves the code where whoever runs the server can read it."""
    assert not setup_code_matches(vault_folder=tmp_path, typed="AAAAA-AAAAA-AAAAA-AAAAA")
    waiting = pending_setup_code(tmp_path)
    assert waiting is not None
    assert setup_code_matches(vault_folder=tmp_path, typed=waiting)


def test_once_forgotten_the_old_code_opens_nothing(tmp_path: Path) -> None:
    code = ensure_setup_code(tmp_path)
    forget_setup_code(tmp_path)
    assert not setup_code_path(tmp_path).exists()
    forget_setup_code(tmp_path)
    assert not setup_code_matches(vault_folder=tmp_path, typed=code)


def test_an_emptied_file_is_an_error_that_says_what_to_do(tmp_path: Path) -> None:
    setup_code_path(tmp_path).write_text(" \n", encoding="utf-8")
    with pytest.raises(RuntimeError, match="holds no setup code; delete it"):
        pending_setup_code(tmp_path)


def test_a_start_makes_a_code_only_for_a_vault_without_a_password_on_a_persons_own_server(tmp_path: Path) -> None:
    for profile in ("personal", "hosted"):
        assert setup_code_at_start(
            vault_folder=tmp_path, has_password=False, environ={DEPLOYMENT_VARIABLE_NAME: profile}) is None
        assert not setup_code_path(tmp_path).exists()
    assert setup_code_at_start(vault_folder=tmp_path, has_password=False, environ={}) is None
    self_hosted = {DEPLOYMENT_VARIABLE_NAME: "self-hosted"}
    code = setup_code_at_start(vault_folder=tmp_path, has_password=False, environ=self_hosted)
    assert code is not None and pending_setup_code(tmp_path) == code
    # The next start prints the same one.
    assert setup_code_at_start(vault_folder=tmp_path, has_password=False, environ=self_hosted) == code
    # A vault with a password keeps none: a code a stop left behind is removed.
    assert setup_code_at_start(vault_folder=tmp_path, has_password=True, environ=self_hosted) is None
    assert not setup_code_path(tmp_path).exists()


def test_the_startup_line_names_the_vault_the_code_and_the_file(tmp_path: Path) -> None:
    folder = tmp_path / "notes"
    folder.mkdir()
    code = ensure_setup_code(folder)
    assert setup_code_announcement(vault_folder=folder, code=code) == (
        f"Vault notes has no password yet. Setup code to create it: {code} (also in {folder / 'setup-code.txt'})"
    )


def test_the_first_password_takes_the_code_on_a_persons_own_server_alone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.metalist.db")
    # A person's own computer and the hosted service ask for none, and write none.
    for profile in ("personal", "hosted"):
        monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, profile)
        auth_route._require_setup_code(_request_with({}))
        assert not setup_code_path(tmp_path).exists()
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "self-hosted")
    with pytest.raises(InputRejected, match="Enter the setup code MetaList printed when it started"):
        auth_route._require_setup_code(_request_with({}))
    with pytest.raises(InputRejected, match="That setup code doesn't match") as refusal:
        auth_route._require_setup_code(_request_with({SETUP_CODE_HEADER: "AAAAAAAAAAAAAAAAAAAA"}))
    # The refusal names the file, never where the server keeps it.
    assert "setup-code.txt in the vault's folder" in str(refusal.value)
    assert str(tmp_path) not in str(refusal.value)
    code = pending_setup_code(tmp_path)
    assert code is not None
    auth_route._require_setup_code(_request_with({SETUP_CODE_HEADER: code.replace("-", "")}))


def test_both_ways_of_creating_the_password_ask_for_the_code_and_it_is_gone_once_set() -> None:
    """Asked after finding no password (a vault that has one never gets a code written for it),
    before the password is set; removed when it is."""
    for create in (auth_route.create_password, auth_route.create_password_from_browser):
        source = inspect.getsource(create)
        assert source.index("auth.has_password()") < source.index("_require_setup_code(request)") < source.index("auth.set_")
    created = inspect.getsource(auth_route._password_created)
    assert created.index("if not success:") < created.index("forget_setup_code(_vault_folder())")


def test_the_screen_that_asks_for_the_code_leaves_it_in_the_vaults_folder(tmp_path: Path) -> None:
    """Also for a vault that lost its password since the start, so the code the screen asks for
    is always one whoever runs the server can read."""
    for profile in ("personal", "hosted"):
        assert screen_asks_setup_code(vault_folder=tmp_path, environ={DEPLOYMENT_VARIABLE_NAME: profile}) is False
        assert not setup_code_path(tmp_path).exists()
    assert screen_asks_setup_code(vault_folder=tmp_path, environ={DEPLOYMENT_VARIABLE_NAME: "self-hosted"}) is True
    assert pending_setup_code(tmp_path) is not None
    # The page that creates the password is rendered with it; the sign-in page never asks.
    page = (Path(__file__).resolve().parents[2] / "app" / "main.py").read_text(encoding="utf-8")
    assert "asks_setup_code=screen_asks_setup_code(vault_folder=SafeSession._db_path.parent, environ=os.environ)," in page
    assert page.count("asks_setup_code=False,") == 1
    # A start prints the code of a vault without a password.
    assert page.index("set_encryption_required(encryption_enabled)") < page.index("setup_code_at_start(")
