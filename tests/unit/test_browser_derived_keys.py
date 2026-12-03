"""The browser derives the vault key; the password never reaches the server
(docs/future-plans/browser-derives-vault-key.md). The server serves a vault's public key
settings before unlock, and unlocks, sets, changes and removes a password from what a browser
derives with them. A vault set either way opens either way, so a backup moves between a
MetaList that takes passwords and one that takes keys."""
from __future__ import annotations

from collections.abc import Iterator
from http import HTTPStatus
from pathlib import Path

import pytest
from argon2.low_level import Type, hash_secret_raw
from fastapi import HTTPException
from pydantic import SecretStr
from starlette.requests import Request
from starlette.responses import Response

import app.api.routes.auth as auth_route
from app.api.middleware.auth import AuthMiddleware
from app.config import (
    API_PREFIX, KDF_MEMORY_COST_KIB, KDF_PARALLELISM, KDF_TIME_COST, LOGIN_RATE_LIMIT_BLOCK_SECONDS,
    LOGIN_RATE_LIMIT_MAX_ATTEMPTS, LOGIN_RATE_LIMIT_WINDOW_SECONDS,
)
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, refuse_passwords_when_hosted, refuse_removing_the_password_on_a_server
from app.services.input_errors import InputRejected
from app.services.login_rate_limit import LoginRateLimiter
from app.db.file_session import FileSession
from app.models.database import SafeSession
from app.security.encryption import set_encryption_required
from app.services.auth_service import AuthService, DerivedPassword, KeySettings

PASSWORD = "aQ7!mZ2#vL9@xR4"
NEW_PASSWORD = "bW8?nY3$wK0%yS5"
KEY_BYTES = 32
ARGON2_VERSION = 19
SALT = bytes(range(32))
OTHER_SALT = bytes(range(32, 64))


def _argon2id(password: str, salt: bytes, *, time_cost: int, memory_cost_kib: int, parallelism: int) -> bytes:
    """Argon2id as a browser's own library computes it: not through MetaList's code."""
    return hash_secret_raw(
        secret=password.encode("utf-8"), salt=salt, time_cost=time_cost, memory_cost=memory_cost_kib,
        parallelism=parallelism, hash_len=KEY_BYTES, type=Type.ID, version=ARGON2_VERSION)


def _key_as_a_browser_derives_it(password: str, settings: KeySettings) -> bytes:
    assert settings.key_salt is not None and settings.key_time_cost is not None
    return _argon2id(password, settings.key_salt, time_cost=settings.key_time_cost,
                     memory_cost_kib=settings.memory_cost_kib, parallelism=settings.parallelism)


def _new_password_as_a_browser_derives_it(password: str, settings: KeySettings) -> DerivedPassword:
    costs = {"time_cost": settings.new_time_cost, "memory_cost_kib": settings.new_memory_cost_kib,
             "parallelism": settings.new_parallelism}
    return DerivedPassword(
        auth_verifier=_argon2id(password, SALT, **costs).hex(), auth_salt=SALT,
        key=_argon2id(password, OTHER_SALT, **costs), key_salt=OTHER_SALT, **costs)


@pytest.fixture
def auth(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[AuthService]:
    set_encryption_required(False)
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    # The in-memory files store outlives a test: dropped here, while the notes are not yet in
    # memory, so no earlier test's files (sealed with its key) are in this vault.
    FileSession._sync_mode_with_notes_db()
    SafeSession.use_memory_db()
    session = SafeSession()
    try:
        yield AuthService(session)
    finally:
        session.close()
        set_encryption_required(False)
        SafeSession.use_file_db()


def test_a_vault_without_a_password_serves_only_what_a_new_password_must_use(auth: AuthService) -> None:
    settings = auth.key_settings()
    assert (settings.has_password, settings.key_salt, settings.key_time_cost) == (False, None, None)
    assert (settings.algorithm, settings.key_bytes) == ("ARGON2ID", KEY_BYTES)
    assert (settings.new_time_cost, settings.new_memory_cost_kib, settings.new_parallelism, settings.new_salt_bytes) == (
        KDF_TIME_COST, KDF_MEMORY_COST_KIB, KDF_PARALLELISM, len(SALT))


def test_a_password_the_server_set_is_unlocked_by_the_key_a_browser_derives(auth: AuthService) -> None:
    success, message = auth.set_password(PASSWORD, KDF_TIME_COST)
    assert success, message
    settings = auth.key_settings()
    assert settings.has_password and settings.key_salt is not None and len(settings.key_salt) == len(SALT)
    assert (settings.key_time_cost, settings.memory_cost_kib, settings.parallelism) == (
        KDF_TIME_COST, KDF_MEMORY_COST_KIB, KDF_PARALLELISM)

    dek = auth.unwrap_dek_for_key(_key_as_a_browser_derives_it(PASSWORD, settings))
    assert dek is not None and dek == auth.unwrap_dek_for_password(PASSWORD)
    # A wrong password's key opens nothing, and says so without raising.
    assert auth.unwrap_dek_for_key(_key_as_a_browser_derives_it(NEW_PASSWORD, settings)) is None
    assert auth.unwrap_dek_for_key(b"\x00" * KEY_BYTES) is None


def test_a_password_set_from_a_browser_opens_with_the_password_too(auth: AuthService) -> None:
    derived = _new_password_as_a_browser_derives_it(PASSWORD, auth.key_settings())
    success, message = auth.set_derived_password(derived)
    assert success, message

    assert auth.unwrap_dek_for_key(derived.key) is not None
    # The same vault on a MetaList that takes the password: its verifier and key both hold.
    assert auth.verify_password(PASSWORD) is True and auth.verify_password(NEW_PASSWORD) is False
    assert auth.unwrap_dek_for_password(PASSWORD) == auth.unwrap_dek_for_key(derived.key)
    settings = auth.key_settings()
    assert (settings.key_salt, settings.key_time_cost) == (OTHER_SALT, KDF_TIME_COST)
    # A second password is a change, not a new one.
    assert auth.set_derived_password(derived) == (False, "Password already exists. Use change_password instead.")


def test_changing_with_keys_keeps_the_data_key_and_ends_the_old_password(auth: AuthService) -> None:
    success, message = auth.set_password(PASSWORD, KDF_TIME_COST)
    assert success, message
    before = auth.key_settings()
    current_key = _key_as_a_browser_derives_it(PASSWORD, before)
    dek = auth.unwrap_dek_for_key(current_key)
    new = _new_password_as_a_browser_derives_it(NEW_PASSWORD, before)

    assert auth.change_derived_password(current_key=b"\x01" * KEY_BYTES, new=new) == (False, "Current password is incorrect")
    success, message = auth.change_derived_password(current_key=current_key, new=new)
    assert success, message

    assert auth.unwrap_dek_for_key(current_key) is None
    assert auth.unwrap_dek_for_key(new.key) == dek
    assert auth.verify_password(NEW_PASSWORD) is True and auth.verify_password(PASSWORD) is False


def test_removing_with_a_key_needs_the_right_one(auth: AuthService) -> None:
    success, message = auth.set_password(PASSWORD, KDF_TIME_COST)
    assert success, message
    key = _key_as_a_browser_derives_it(PASSWORD, auth.key_settings())

    assert auth.remove_password_with_key(b"\x02" * KEY_BYTES) == (False, "Password is incorrect")
    assert auth.has_password()
    success, message = auth.remove_password_with_key(key)
    assert success, message
    assert not auth.has_password() and auth.key_settings().has_password is False


@pytest.mark.parametrize(("change", "refusal"), [
    ({"auth_salt": SALT[:16]}, "A new password's salts must be 32 bytes"),
    ({"key_salt": b""}, "A new password's salts must be 32 bytes"),
    ({"key": b"\x03" * 16}, "A new password's key must be 32 bytes"),
    ({"auth_verifier": "abc"}, "A new password's verifier must be 64 hexadecimal characters"),
    ({"auth_verifier": "g" * 64}, "A new password's verifier must be 64 hexadecimal characters"),
    ({"time_cost": 1}, "A new password must be derived with this MetaList's key settings"),
    ({"memory_cost_kib": 8192}, "A new password must be derived with this MetaList's key settings"),
    ({"parallelism": 1}, "A new password must be derived with this MetaList's key settings"),
    ({"key_salt": SALT}, "A new password's two salts must differ"),
])
def test_what_a_browser_sends_for_a_new_password_is_checked(auth: AuthService, change: dict, refusal: str) -> None:
    """The server cannot see the password, so it checks everything it can: the shapes, and that
    the settings are its own, never weaker ones a page chose."""
    derived = _new_password_as_a_browser_derives_it(PASSWORD, auth.key_settings())
    fields = {name: getattr(derived, name) for name in DerivedPassword.__dataclass_fields__}
    assert auth.set_derived_password(DerivedPassword(**{**fields, **change})) == (False, refusal)
    assert not auth.has_password()


# --- The routes -------------------------------------------------------------------------------

def test_the_key_settings_are_served_before_unlock_and_hold_nothing_secret(auth: AuthService) -> None:
    assert AuthMiddleware.is_public_path(path=f"{API_PREFIX}/auth/key-settings") is True
    assert AuthMiddleware.is_public_path(path=f"{API_PREFIX}/auth/login/key") is True
    new_password = {"time_cost": KDF_TIME_COST, "memory_cost_kib": KDF_MEMORY_COST_KIB, "parallelism": KDF_PARALLELISM,
                    "salt_bytes": len(SALT)}
    assert auth_route.key_settings(db=auth.db) == {
        "has_password": False, "algorithm": "ARGON2ID", "key_bytes": KEY_BYTES, "key_salt": None, "key_time_cost": None,
        "memory_cost_kib": KDF_MEMORY_COST_KIB, "parallelism": KDF_PARALLELISM, "new_password": new_password}

    success, message = auth.set_derived_password(_new_password_as_a_browser_derives_it(PASSWORD, auth.key_settings()))
    assert success, message
    served = auth_route.key_settings(db=auth.db)
    assert served == {
        "has_password": True, "algorithm": "ARGON2ID", "key_bytes": KEY_BYTES, "key_salt": OTHER_SALT.hex(),
        "key_time_cost": KDF_TIME_COST, "memory_cost_kib": KDF_MEMORY_COST_KIB, "parallelism": KDF_PARALLELISM,
        "new_password": new_password}
    # Not the verifier, its salt, or anything of the wrapped data key.
    assert SALT.hex() not in str(served)


def _key_login_request(client_host: str) -> Request:
    return Request({
        "type": "http", "method": "POST", "scheme": "http", "path": "/api2/auth/login/key",
        "raw_path": b"/api2/auth/login/key", "query_string": b"", "headers": [],
        "client": (client_host, 1234), "server": ("127.0.0.1", 8000),
    })


def test_a_wrong_key_is_a_wrong_password_and_counts_towards_the_lock_out(monkeypatch: pytest.MonkeyPatch) -> None:
    tried: list[bytes] = []
    right = b"\x07" * KEY_BYTES

    class _AuthService:
        def has_password(self) -> bool:
            return True

        def unwrap_dek_for_key(self, key: bytes) -> bytes | None:
            tried.append(key)
            return None

    monkeypatch.setattr(auth_route, "AuthService", lambda db: _AuthService())
    monkeypatch.setattr(auth_route, "login_rate_limiter", LoginRateLimiter(
        max_attempts=LOGIN_RATE_LIMIT_MAX_ATTEMPTS, window_seconds=LOGIN_RATE_LIMIT_WINDOW_SECONDS,
        block_seconds=LOGIN_RATE_LIMIT_BLOCK_SECONDS))

    def attempt(key: str, client_host: str) -> HTTPException:
        with pytest.raises(HTTPException) as refused:
            auth_route.login_with_key.__wrapped__(
                request=_key_login_request(client_host), response=Response(),
                payload=auth_route.KeyLoginRequest(key=key), db=object())
        return refused.value

    for _ in range(LOGIN_RATE_LIMIT_MAX_ATTEMPTS):
        wrong = attempt(right.hex(), "198.51.100.20")
        assert (wrong.status_code, wrong.detail) == (HTTPStatus.UNAUTHORIZED, "Invalid password")
    assert tried == [right] * LOGIN_RATE_LIMIT_MAX_ATTEMPTS
    assert attempt(right.hex(), "198.51.100.20").status_code == HTTPStatus.TOO_MANY_REQUESTS
    assert len(tried) == LOGIN_RATE_LIMIT_MAX_ATTEMPTS
    # What is not lowercase hexadecimal is refused before any vault is asked, and not echoed.
    for malformed in ("XYZ", "abc", "AB" * KEY_BYTES):
        refused = attempt(malformed, "203.0.113.45")
        assert (refused.status_code, refused.detail) == (HTTPStatus.BAD_REQUEST, "key must be lowercase hexadecimal")
    assert len(tried) == LOGIN_RATE_LIMIT_MAX_ATTEMPTS


def test_on_hosted_every_route_that_takes_a_password_refuses_and_the_key_routes_do_not(monkeypatch: pytest.MonkeyPatch) -> None:
    takes_password = {"/auth/login", "/auth/settings/password/create", "/auth/settings/password/change", "/auth/settings/password/remove"}
    takes_keys = {f"{path}/key" for path in takes_password}
    guarded = {
        route.path for route in auth_route.router.routes
        if refuse_passwords_when_hosted in [dependency.call for dependency in route.dependant.dependencies]
    }
    assert guarded == takes_password
    assert takes_keys <= {route.path for route in auth_route.router.routes}
    refuse_passwords_when_hosted()
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "hosted")
    with pytest.raises(InputRejected, match="takes a vault's key, never its password"):
        refuse_passwords_when_hosted()


def test_on_a_server_a_vault_keeps_its_password(monkeypatch: pytest.MonkeyPatch) -> None:
    """A server never has a vault without a password (a vault without one serves nothing there,
    so removing it would shut its owner out): neither way of removing one is open."""
    guarded = {
        route.path for route in auth_route.router.routes
        if refuse_removing_the_password_on_a_server in [dependency.call for dependency in route.dependant.dependencies]
    }
    assert guarded == {"/auth/settings/password/remove/key", "/auth/settings/password/remove"}
    refuse_removing_the_password_on_a_server()
    for server in ("self-hosted", "hosted"):
        monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, server)
        with pytest.raises(InputRejected, match="A vault on a server always has a password"):
            refuse_removing_the_password_on_a_server()
    # The route that takes the password itself refuses there too, as every password route does.
    with pytest.raises(InputRejected):
        refuse_passwords_when_hosted()


def test_what_a_browser_sends_is_never_rendered() -> None:
    canary = "ab" * KEY_BYTES
    derived = auth_route.DerivedPasswordRequest(
        auth_verifier=canary, auth_salt=SALT.hex(), key=canary, key_salt=OTHER_SALT.hex(),
        time_cost=KDF_TIME_COST, memory_cost_kib=KDF_MEMORY_COST_KIB, parallelism=KDF_PARALLELISM)
    for sent in (
        auth_route.KeyLoginRequest(key=canary), derived,
        auth_route.KeyPasswordCreateRequest(new_password=derived, keeps_window_logged_in=False),
        auth_route.KeyPasswordChangeRequest(current_key=canary, new_password=derived),
        auth_route.KeyPasswordRemoveRequest(current_key=canary),
    ):
        assert canary not in repr(sent) and canary not in sent.model_dump_json()
    assert isinstance(derived.key, SecretStr) and isinstance(derived.auth_verifier, SecretStr)
