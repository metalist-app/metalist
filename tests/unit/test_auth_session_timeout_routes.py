from __future__ import annotations

from types import SimpleNamespace

from starlette.requests import Request

import app.api.routes.auth as auth_route
import pytest

from app.services.tokens import RESTORED_RUN_VARIABLE, TokenService, environ_for_restart



def _status_request() -> Request:
    """A status check from the login page: it names no note being edited."""
    return Request({
        "type": "http", "method": "GET", "scheme": "http", "path": "/api2/auth/status", "raw_path": b"/api2/auth/status",
        "query_string": b"", "headers": [(b"x-metalist-tab-id", b"10000000-0000-4000-8000-0000000000ee")],
        "client": ("127.0.0.1", 1234), "server": ("127.0.0.1", 8000),
    })

class _FakeUserVersionCursor:
    def __init__(self, version: int) -> None:
        self._version = version

    def fetchone(self):
        return (self._version,)


class _FakeConnection:
    def __init__(self, version: int) -> None:
        self._version = version

    def execute(self, statement: str):
        assert statement == "PRAGMA user_version"
        return _FakeUserVersionCursor(self._version)


class _FakeDb:
    def __init__(self, version: int) -> None:
        self._version = version

    def connection(self):
        return _FakeConnection(self._version)


def test_get_session_timeout_settings_returns_current_timeout(
    monkeypatch,
) -> None:
    monkeypatch.setattr(auth_route, "get_session_timeout_minutes", lambda: 55)

    response = auth_route.get_session_timeout_settings(token="token")

    assert response.idle_timeout_minutes == 55


def test_put_session_timeout_settings_saves_timeout_and_refreshes_active_tokens(
    monkeypatch,
) -> None:
    captured: dict[str, object] = {}

    def _save_session_timeout_minutes(*, timeout_minutes: int) -> int:
        captured["timeout_minutes"] = timeout_minutes
        return timeout_minutes

    def _refresh_active_tokens_for_current_timeout() -> None:
        captured["refreshed"] = True

    monkeypatch.setattr(auth_route, "save_session_timeout_minutes", _save_session_timeout_minutes)
    monkeypatch.setattr(
        auth_route.token_service,
        "refresh_active_tokens_for_current_timeout",
        _refresh_active_tokens_for_current_timeout,
    )

    payload = auth_route.SessionTimeoutUpdateRequest(idle_timeout_minutes=75)
    response = auth_route.put_session_timeout_settings(payload=payload, token="token")

    assert captured == {
        "timeout_minutes": 75,
        "refreshed": True,
    }
    assert response.idle_timeout_minutes == 75


def test_put_session_timeout_settings_allows_disabling_timeout(
    monkeypatch,
) -> None:
    captured: dict[str, object] = {}

    def _save_session_timeout_minutes(*, timeout_minutes: int) -> int:
        captured["timeout_minutes"] = timeout_minutes
        return timeout_minutes

    monkeypatch.setattr(auth_route, "save_session_timeout_minutes", _save_session_timeout_minutes)
    monkeypatch.setattr(
        auth_route.token_service,
        "refresh_active_tokens_for_current_timeout",
        lambda: captured.__setitem__("refreshed", True),
    )

    payload = auth_route.SessionTimeoutUpdateRequest(idle_timeout_minutes=0)
    response = auth_route.put_session_timeout_settings(payload=payload, token="token")

    assert captured == {
        "timeout_minutes": 0,
        "refreshed": True,
    }
    assert response.idle_timeout_minutes == 0


def test_auth_status_reports_app_and_database_versions(monkeypatch) -> None:
    class FakeAuthService:
        def __init__(self, db):
            assert isinstance(db, _FakeDb)

        def get_settings(self):
            return SimpleNamespace(
                encryption_enabled=False,
                encryption_algorithm=None,
                vault_version=None,
                kdf_algorithm=None,
                kdf_memory_cost_kib=None,
                kdf_parallelism=None,
            )

        def has_password(self):
            return False

    monkeypatch.setattr(auth_route, "AuthService", FakeAuthService)
    monkeypatch.setattr(auth_route.auth_cache_state, "cache_refresh_needed", lambda: False)
    monkeypatch.setattr(auth_route, "load_client_preferences", lambda *, token: {})

    payload = auth_route.auth_status(request=_status_request(), db=_FakeDb(42), token="token")

    assert payload["version"] == auth_route.VERSION
    assert payload["database_user_version"] == 42
    assert payload["database_upgrade_pending"] is False
    assert payload["authenticated"] is True
    assert payload["namespace"] == auth_route.ACTIVE_NAMESPACE


def test_auth_status_says_when_the_next_login_upgrades_the_database(monkeypatch) -> None:
    monkeypatch.setattr(auth_route, "AuthService", lambda db: SimpleNamespace(get_settings=lambda: None))
    monkeypatch.setattr(auth_route.auth_cache_state, "cache_refresh_needed", lambda: False)
    monkeypatch.setattr(auth_route, "load_client_preferences", lambda *, token: {})

    older = auth_route.auth_status(request=_status_request(), db=_FakeDb(auth_route.CURRENT_DATABASE_VERSION - 1), token=None)
    current = auth_route.auth_status(request=_status_request(), db=_FakeDb(auth_route.CURRENT_DATABASE_VERSION), token=None)

    assert older["database_upgrade_pending"] is True
    assert current["database_upgrade_pending"] is False


# A view signed out by a server restart signs back in and keeps its unsent text; one signed out by
# a Lock or a timeout goes to Session locked. The status names the server's run to tell them apart.
def test_auth_status_names_the_server_run_which_ending_sign_ins_keeps(monkeypatch) -> None:
    monkeypatch.setattr(auth_route, "AuthService", lambda db: SimpleNamespace(get_settings=lambda: None))
    monkeypatch.setattr(auth_route.auth_cache_state, "cache_refresh_needed", lambda: False)
    monkeypatch.setattr(auth_route, "load_client_preferences", lambda *, token: {})

    before = auth_route.auth_status(request=_status_request(), db=_FakeDb(auth_route.CURRENT_DATABASE_VERSION), token=None)
    auth_route.token_service.reset()
    after = auth_route.auth_status(request=_status_request(), db=_FakeDb(auth_route.CURRENT_DATABASE_VERSION), token=None)

    assert isinstance(before["server_run_id"], str) and before["server_run_id"] != ""
    assert after["server_run_id"] == before["server_run_id"]
    assert TokenService().run_id != before["server_run_id"]


# A page signed out by the idle timeout keeps its unsaved text for the login; one signed out by a
# Lock, a Sign Out or a restore goes to Session locked without it (auth.js).
def test_auth_status_says_whether_the_sign_in_timed_out(monkeypatch) -> None:
    monkeypatch.setattr(auth_route, "AuthService", lambda db: SimpleNamespace(get_settings=lambda: None))
    monkeypatch.setattr(auth_route.auth_cache_state, "cache_refresh_needed", lambda: False)
    monkeypatch.setattr(auth_route, "load_client_preferences", lambda *, token: {})
    tokens = TokenService()
    monkeypatch.setattr(auth_route, "token_service", tokens)

    def timed_out(sent: str) -> object:
        request = _status_request()
        request.scope["headers"].append((b"authorization", f"Bearer {sent}".encode()))
        database = _FakeDb(auth_route.CURRENT_DATABASE_VERSION)
        return auth_route.auth_status(request=request, db=database, token=None)["sign_in_timed_out"]

    idle = tokens.create_token("idle", dek=None)
    ended = tokens.create_token("ended", dek=None)
    tokens.revoke_token(ended)
    info = tokens.tokens[tokens._hash_token(idle)]
    info["expires_at"] = info["created_at"]

    assert timed_out(idle) is True
    assert timed_out(ended) is False
    without_a_sign_in = auth_route.auth_status(
        request=_status_request(), db=_FakeDb(auth_route.CURRENT_DATABASE_VERSION), token=None)
    assert without_a_sign_in["sign_in_timed_out"] is False


# A page open across a restart hears whether the vault takes changes from its status check: the
# hosted service restarts a vault when its account's state changes (hosted-account-states.md §3.1).
def test_auth_status_says_whether_the_vault_takes_changes(monkeypatch) -> None:
    monkeypatch.setattr(auth_route, "AuthService", lambda db: SimpleNamespace(get_settings=lambda: None))
    monkeypatch.setattr(auth_route.auth_cache_state, "cache_refresh_needed", lambda: False)
    monkeypatch.setattr(auth_route, "load_client_preferences", lambda *, token: {})

    def status() -> dict[str, object]:
        return auth_route.auth_status(request=_status_request(), db=_FakeDb(auth_route.CURRENT_DATABASE_VERSION), token=None)

    monkeypatch.delenv("METALIST_DEPLOYMENT", raising=False)
    assert status()["vault_access"] == "full"
    monkeypatch.setenv("METALIST_DEPLOYMENT", "hosted")
    monkeypatch.setenv("METALIST_ACCOUNT_URL", "https://account.example")
    monkeypatch.setenv("METALIST_VAULT_ACCESS", "read-only")
    assert status()["vault_access"] == "read-only"
    monkeypatch.setenv("METALIST_VAULT_ACCESS", "full")
    assert status()["vault_access"] == "full"


# A restore re-executes the server. The views it signs out must go to Session locked, as after a
# Lock, not sign back in and send text typed before the restore over the restored notes; any
# other restart (an update, new ports) starts a new run.
def test_a_restore_restart_keeps_the_run_and_another_restart_starts_a_new_one() -> None:
    restored = environ_for_restart(environ={"PATH": "/bin"}, keeps_run="ab" * 16)
    assert restored == {"PATH": "/bin", RESTORED_RUN_VARIABLE: "ab" * 16}
    after_restore = TokenService()
    after_restore.continue_run_after_restore(environ=restored)
    assert after_restore.run_id == "ab" * 16

    # A later restart of that process (new ports) drops it again.
    ports = environ_for_restart(environ=restored, keeps_run=None)
    assert ports == {"PATH": "/bin"}
    after_ports = TokenService()
    after_ports.continue_run_after_restore(environ=ports)
    assert after_ports.run_id != "ab" * 16


def test_a_malformed_continued_run_fails_loudly() -> None:
    with pytest.raises(ValueError):
        TokenService().continue_run_after_restore(environ={RESTORED_RUN_VARIABLE: "not-a-run"})


def test_the_restore_restart_carries_the_run_it_ends(monkeypatch) -> None:
    scheduled: dict[str, object] = {}
    monkeypatch.setattr(auth_route, "_schedule_server_restart", lambda **arguments: scheduled.update(arguments))
    auth_route._schedule_server_restart_after_restore(delay_seconds=0.0)
    assert scheduled["keeps_run"] == auth_route.token_service.run_id
