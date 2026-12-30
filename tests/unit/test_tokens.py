from __future__ import annotations

from datetime import timedelta

import pytest

import app.services.tokens as tokens_module
from app.services.tokens import TokenService


@pytest.fixture(autouse=True)
def reset_timeout_provider(monkeypatch: pytest.MonkeyPatch):
    timeout_minutes = {"value": 30}
    monkeypatch.setattr(
        tokens_module,
        "get_session_timeout_minutes",
        lambda: timeout_minutes["value"],
    )
    return timeout_minutes


def test_create_token_uses_configured_idle_timeout(reset_timeout_provider) -> None:
    reset_timeout_provider["value"] = 45
    service = TokenService()

    token = service.create_token(
        client_info="test-client",
        dek=None,
    )

    token_info = service.get_token_info(token)

    assert token_info is not None
    assert token_info["expires_at"] - token_info["created_at"] == timedelta(minutes=45)


def test_refresh_token_uses_latest_configured_idle_timeout(reset_timeout_provider) -> None:
    reset_timeout_provider["value"] = 15
    service = TokenService()
    token = service.create_token(
        client_info="test-client",
        dek=None,
    )

    reset_timeout_provider["value"] = 90
    refreshed = service.refresh_token(token)
    token_info = service.get_token_info(token)

    assert refreshed == token
    assert token_info is not None
    assert token_info["expires_at"] - token_info["last_activity"] == timedelta(minutes=90)


def test_refresh_active_tokens_for_current_timeout_rebases_existing_session(
    reset_timeout_provider,
) -> None:
    reset_timeout_provider["value"] = 20
    service = TokenService()
    token = service.create_token(
        client_info="test-client",
        dek=None,
    )

    reset_timeout_provider["value"] = 120
    service.refresh_active_tokens_for_current_timeout()
    token_info = service.get_token_info(token)

    assert token_info is not None
    assert token_info["expires_at"] - token_info["last_activity"] == timedelta(minutes=120)


def test_create_token_with_disabled_timeout_has_no_expiry(reset_timeout_provider) -> None:
    reset_timeout_provider["value"] = 0
    service = TokenService()

    token = service.create_token(
        client_info="test-client",
        dek=None,
    )
    token_info = service.get_token_info(token)

    assert token_info is not None
    assert token_info["expires_at"] is None
    assert service.verify_token(token) is True


def test_list_active_sessions_marks_disabled_timeout(reset_timeout_provider) -> None:
    reset_timeout_provider["value"] = 0
    service = TokenService()
    service.create_token(
        client_info="test-client",
        dek=None,
    )

    sessions = service.list_active_sessions()

    assert len(sessions) == 1
    assert sessions[0]["timeout_disabled"] is True
    assert sessions[0]["expires_in_minutes"] is None


def test_session_key_is_stable_and_unavailable_after_revocation(reset_timeout_provider) -> None:
    service = TokenService()
    token = service.create_token(
        client_info="test-client",
        dek=None,
    )

    other_device = service.create_token(client_info="phone", dek=None)

    session_key = service.get_session_key(token)

    # The AI's working state is the vault's, one for every sign-in (multi-view editing step 5).
    assert session_key != token
    assert service.get_session_key(token) == session_key
    assert service.get_session_key(other_device) == session_key
    assert service.revoke_token(token) is True
    with pytest.raises(RuntimeError, match="valid authentication token"):
        service.get_session_key(token)


def _expire(service: TokenService, token: str) -> None:
    info = service.tokens[service._hash_token(token)]
    info["expires_at"] = info["created_at"] - timedelta(minutes=1)


@pytest.mark.parametrize("found_by", ["verify_token", "has_active_tokens", "has_timed_out"])
def test_a_sign_in_the_idle_timeout_ended_is_known_as_timed_out(found_by: str) -> None:
    service = TokenService()
    token = service.create_token(client_info="test-client", dek=None)
    assert not service.has_timed_out(token)
    _expire(service, token)

    if found_by == "verify_token":
        assert not service.verify_token(token)
    elif found_by == "has_active_tokens":
        assert not service.has_active_tokens()

    assert service.has_timed_out(token)
    assert not service.has_timed_out("never-issued")


def test_a_sign_in_ended_on_purpose_has_not_timed_out() -> None:
    service = TokenService()
    signed_out = service.create_token(client_info="signed-out", dek=None)
    service.revoke_token(signed_out)
    locked = service.create_token(client_info="locked", dek=None)
    service.revoke_all_tokens()

    assert not service.has_timed_out(signed_out)
    assert not service.has_timed_out(locked)


def test_signing_out_elsewhere_later_leaves_a_timed_out_page_its_text() -> None:
    service = TokenService()
    token = service.create_token(client_info="asleep", dek=None)
    _expire(service, token)
    assert not service.verify_token(token)
    service.revoke_all_tokens()

    assert service.has_timed_out(token)


def test_a_restore_forgets_the_sign_ins_that_timed_out() -> None:
    service = TokenService()
    token = service.create_token(client_info="before-the-restore", dek=None)
    _expire(service, token)
    assert service.has_timed_out(token)

    service.forget_timed_out()

    assert not service.has_timed_out(token)
