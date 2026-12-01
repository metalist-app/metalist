"""A password namespace's page opens straight on the login screen when a login is
certain, so there is no white page before the browser checks its session."""

from pathlib import Path

from starlette.requests import Request

from app.api.request_auth import AUTH_COOKIE_NAME
from app.presentation.login_page import login_is_certainly_needed
from app.presentation.templates import get_templates
from app.services.tokens import token_service

TEMPLATES = get_templates(template_directory=Path(__file__).resolve().parents[2] / "app" / "templates")


def _request(*, query: str, cookie: str) -> Request:
    headers = []
    if cookie:
        headers.append((b"cookie", cookie.encode()))
    return Request({"type": "http", "method": "GET", "path": "/", "query_string": query.encode(), "headers": headers})


def test_without_a_session_cookie_the_login_screen_shows_at_once() -> None:
    assert login_is_certainly_needed(_request(query="", cookie="")) is True


def test_go_to_login_from_the_locked_page_shows_the_login_screen_at_once() -> None:
    request = _request(query="force_reauth=1", cookie=f"{AUTH_COOKIE_NAME}=still-the-other-tab")
    assert login_is_certainly_needed(request) is True


def test_a_browser_with_a_session_waits_for_its_check_instead() -> None:
    # It may be logged in already (a reload), so the app is not hidden behind a dark screen.
    token_service.reset()
    token = token_service.create_token("browser", None)
    request = _request(query="", cookie=f"{AUTH_COOKIE_NAME}={token}")
    assert login_is_certainly_needed(request) is False
    token_service.reset()


def test_a_cookie_whose_session_has_ended_shows_the_login_screen_at_once() -> None:
    # Sessions live in the server's memory: after a restart, a password change or a
    # logout elsewhere the browser still sends the old cookie. Waiting for its check
    # showed a white page before the login screen (switching namespace from login).
    token_service.reset()
    request = _request(query="", cookie=f"{AUTH_COOKIE_NAME}=a-session-the-server-no-longer-has")
    assert login_is_certainly_needed(request) is True


def test_an_empty_session_cookie_shows_the_login_screen_at_once() -> None:
    request = _request(query="", cookie=f"{AUTH_COOKIE_NAME}=")
    assert login_is_certainly_needed(request) is True


def test_the_page_renders_each_way() -> None:
    template = TEMPLATES.get_template("index.html")
    shared = {"version": "0", "asset_version": "0", "page_title": "MetaList", "needs_auth": True, "vault_name": "thomas",
              "deployment": "personal", "backup_reminder_default": "weekly", "creates_first_password": False}

    request = _request(query="", cookie="")
    request.state.csp_nonce = "n" * 32
    at_once = template.render(request=request, shows_login_at_once=True, **shared)
    later = template.render(request=request, shows_login_at_once=False, **shared)
    assert 'id="login-page" class="login-page" style="display: flex;"' in at_once
    assert '<div id="main-app" style="display: none;">' in at_once
    assert 'id="login-page" class="login-page" style="display: none;"' in later
    assert '<div id="main-app" style="display: block;">' in later


def test_the_login_form_names_the_vault_so_a_phone_can_save_its_password() -> None:
    # iOS saves a password only with a username: the vault's name, in a field that is
    # never seen, keeps one saved password per vault (docs/ui/phone.md).
    template = TEMPLATES.get_template("index.html")
    request = _request(query="", cookie="")
    request.state.csp_nonce = "n" * 32
    page = template.render(request=request, version="0", asset_version="0", page_title="MetaList", needs_auth=True,
                           shows_login_at_once=True, vault_name="thomas&co",
                           deployment="personal", backup_reminder_default="weekly", creates_first_password=False)
    username = page.index('autocomplete="username"')
    assert page.index('id="login-form"') < username < page.index('id="login-password"')
    field = page[page.rindex("<input", 0, username):page.index(">", username)]
    assert 'value="thomas&amp;co"' in field
    assert 'class="login-username"' in field
    assert "readonly" in field and 'tabindex="-1"' in field


def _login_form(*, creates_first_password: bool, deployment: str) -> str:
    request = _request(query="", cookie="")
    request.state.csp_nonce = "n" * 32
    page = TEMPLATES.get_template("index.html").render(
        request=request, version="0", asset_version="0", page_title="MetaList", needs_auth=not creates_first_password,
        shows_login_at_once=True, vault_name="notes", deployment=deployment, backup_reminder_default="off",
        creates_first_password=creates_first_password)
    start = page.index('<form id="login-form"')
    return page[start:page.index("</form>", start)]


def test_a_hosted_vault_without_a_password_opens_on_the_form_that_creates_one() -> None:
    """The account's first sign-in sets the vault's password before anything else is shown
    (the maintainer, 2026-11-29): the sign-in form, with a second field and what to know."""
    form = _login_form(creates_first_password=True, deployment="hosted")
    assert 'data-first-password="true"' in form
    assert "MetaList can't recover a forgotten password." in form
    assert 'id="login-password" placeholder="New password" autocomplete="new-password"' in form
    assert 'id="login-password-confirm" placeholder="Confirm password" autocomplete="new-password"' in form
    assert '<button type="submit" id="login-submit">Create Password</button>' in form
    assert form.index('id="login-password"') < form.index('id="login-password-confirm"') < form.index('id="login-submit"')


def test_every_other_page_has_the_sign_in_form_alone() -> None:
    """No second password field, shown or hidden: a password manager must see a sign-in form."""
    form = _login_form(creates_first_password=False, deployment="personal")
    assert 'data-first-password="false"' in form
    assert form.count('type="password"') == 1
    assert 'id="login-password" placeholder="Password" autocomplete="current-password"' in form
    assert "login-password-confirm" not in form and "login-first-password-note" not in form
    assert '<button type="submit" id="login-submit">Log In</button>' in form
