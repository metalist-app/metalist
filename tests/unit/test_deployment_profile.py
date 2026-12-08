"""Where the server runs (docs/ready-to-build/deployment-profiles.md §1 and §2)."""

from __future__ import annotations

import json
from datetime import datetime, timezone
from pathlib import Path

from types import SimpleNamespace

import pytest

import app.api.routes.app_updates as app_updates_route
import app.api.routes.auth as auth_route
import app.api.routes.backups as backups_route
import app.api.routes.notes as notes_route
import app.server_runtime as server_runtime
import app.services.import_uploads as import_uploads
import app.services.namespace_switcher as namespace_switcher
import app.usecases.import_obsidian_vault as import_usecase
from app.api.middleware.auth import AuthMiddleware
from app.api.routes.health import health
from app.config import API_PREFIX
from app.version import __version__
from app.deployment_profile import (
    DEPLOYMENT_VARIABLE_NAME,
    backup_reminder_default,
    refuse_backup_folders_when_hosted,
    asks_setup_code_for_first_password,
    refuse_opening_a_vault_without_a_password_on_a_server,
    refuse_opening_another_vault_before_sign_in_on_a_server,
    refuse_servers_own_controls_when_hosted,
    refuse_test_mode_when_hosted,
    sets_first_password_at_sign_in,
    resolve_deployment_profile,
)
from app.server_runtime import save_namespace_launch_profile
from app.security.shell_execution import (
    SHELL_EXECUTION_ENV_NAME,
    enable_shell_execution_for_launch,
    is_shell_execution_enabled_for_environ,
    refuse_shell_on_a_server,
)
from app.services.input_errors import InputRejected
from app.services.obsidian_import.tree import CONTENT_RICH, SPLIT_NONE
from app.services.native_folder_picker import pick_file, pick_folder
from app.services.synced_folders import SuggestedFolder
from app.startup_console import make_startup_console, print_environment


def test_unset_is_personal_and_each_profile_is_read_as_given() -> None:
    assert resolve_deployment_profile(environ={}) == "personal"
    for profile in ("personal", "self-hosted", "hosted"):
        assert resolve_deployment_profile(environ={DEPLOYMENT_VARIABLE_NAME: profile}) == profile
    # As METALIST_ENVIRONMENT: case and spaces around it do not matter.
    assert resolve_deployment_profile(environ={DEPLOYMENT_VARIABLE_NAME: " Hosted "}) == "hosted"


@pytest.mark.parametrize("unknown", ["cloud", "", "selfhosted", "self_hosted"])
def test_an_unknown_profile_refuses_to_start_and_names_the_allowed_ones(unknown: str) -> None:
    with pytest.raises(RuntimeError, match="METALIST_DEPLOYMENT must be one of: personal, self-hosted, hosted"):
        resolve_deployment_profile(environ={DEPLOYMENT_VARIABLE_NAME: unknown})


def test_the_startup_line_names_the_profile_beside_the_environment(capsys: pytest.CaptureFixture[str]) -> None:
    console = make_startup_console(environ={})
    print_environment(console, version="9.9.9", environment="production", deployment="hosted")
    assert "MetaList 9.9.9 · production · hosted" in capsys.readouterr().out


# For launch @shell runs only on the person's own computer (the maintainer, 2026-12-02;
# deployment-profiles.md §2.1): a server refuses the flag and the variable, and its routes refuse.
@pytest.mark.parametrize("profile", ["self-hosted", "hosted"])
def test_a_server_refuses_enable_shell_at_startup_and_sets_nothing(profile: str) -> None:
    environ = {DEPLOYMENT_VARIABLE_NAME: profile}
    with pytest.raises(RuntimeError, match="@shell runs only on a person's own computer"):
        enable_shell_execution_for_launch(environ=environ)
    assert SHELL_EXECUTION_ENV_NAME not in environ


@pytest.mark.parametrize("profile", ["self-hosted", "hosted"])
def test_a_server_refuses_the_shell_variable_at_startup_and_its_routes_refuse(profile: str) -> None:
    environ = {DEPLOYMENT_VARIABLE_NAME: profile, SHELL_EXECUTION_ENV_NAME: "1"}
    with pytest.raises(RuntimeError, match="@shell runs only on a person's own computer"):
        refuse_shell_on_a_server(environ=environ)
    assert is_shell_execution_enabled_for_environ(environ=environ) is False


@pytest.mark.parametrize("environ", [{}, {DEPLOYMENT_VARIABLE_NAME: "personal"}])
def test_shell_stays_opt_in_on_the_persons_own_computer(environ: dict[str, str]) -> None:
    refuse_shell_on_a_server(environ=environ)
    assert is_shell_execution_enabled_for_environ(environ=environ) is False
    enable_shell_execution_for_launch(environ=environ)
    refuse_shell_on_a_server(environ=environ)
    assert is_shell_execution_enabled_for_environ(environ=environ) is True


@pytest.mark.parametrize(("profile", "expected"), [("personal", "weekly"), ("self-hosted", "weekly"), ("hosted", "off")])
def test_the_backup_reminder_default_comes_from_the_profile(
    monkeypatch: pytest.MonkeyPatch, profile: str, expected: str,
) -> None:
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, profile)
    assert backup_reminder_default() == expected


@pytest.mark.parametrize("profile", ["self-hosted", "hosted"])
def test_the_folder_and_file_dialogs_are_refused_on_a_server(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, profile: str,
) -> None:
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, profile)
    # Even a test server's answered dialog is refused: the profile decides first.
    monkeypatch.setenv("METALIST_TEST_PICK_FOLDER", str(tmp_path))
    monkeypatch.setenv("METALIST_TEST_PICK_FILE", str(tmp_path / "backup.tar.gz"))
    with pytest.raises(InputRejected, match="cannot open a folder dialog"):
        pick_folder(prompt="Choose a folder")
    with pytest.raises(InputRejected, match="cannot open a folder dialog"):
        pick_file(prompt="Choose a file")


def test_personal_still_opens_the_dialogs(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> None:
    monkeypatch.delenv(DEPLOYMENT_VARIABLE_NAME, raising=False)
    monkeypatch.setenv("METALIST_TEST_PICK_FOLDER", str(tmp_path))
    assert pick_folder(prompt="Choose a folder") == str(tmp_path)


def test_every_backup_route_refuses_on_hosted(monkeypatch: pytest.MonkeyPatch) -> None:
    for route in backups_route.router.routes:
        calls = [dependency.call for dependency in route.dependant.dependencies]
        assert refuse_backup_folders_when_hosted in calls, route.path
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "hosted")
    with pytest.raises(InputRejected, match="Backups to a folder are not available on the hosted service"):
        refuse_backup_folders_when_hosted()
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "self-hosted")
    refuse_backup_folders_when_hosted()


def test_no_suggested_folders_on_a_server(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "self-hosted")
    monkeypatch.setattr(backups_route, "list_available_namespaces", lambda: ["default"])
    monkeypatch.setattr(backups_route, "ACTIVE_NAMESPACE", "default")
    monkeypatch.setattr(backups_route, "suggested_backup_folders", lambda home: [
        SuggestedFolder(label="Downloads", path=Path("/home/Downloads")),
    ])
    response = backups_route._serialize_settings_response(
        {"folder_path": "/srv/backups", "unchecked_namespaces": [], "retention_count": 30}
    )
    assert response.suggested_folders == []


# --- Hosted: what the operator owns (deployment-profiles.md §4; built 2026-11-29) ----------------

def test_a_hosted_vault_listens_beyond_its_container_whatever_its_own_choice(tmp_path, monkeypatch) -> None:
    monkeypatch.setattr(server_runtime, "_DEFAULT_DATABASE_DIRECTORY", tmp_path)
    hosted = {DEPLOYMENT_VARIABLE_NAME: "hosted"}
    # From its first start: before the vault has a database, and so before anyone could share it.
    assert server_runtime.resolve_vault_bind_host(environ=hosted, namespace="work") == "0.0.0.0"
    save_namespace_launch_profile(namespace="work", port=9100, https_port=None, mcp_port=None)
    assert server_runtime.load_namespace_network_sharing(namespace="work") is False
    assert server_runtime.resolve_vault_bind_host(environ=hosted, namespace="work") == "0.0.0.0"
    assert server_runtime.is_vault_shared_on_network(environ=hosted, namespace="work") is True
    # Elsewhere the vault's own choice decides, as before.
    for elsewhere in ({}, {DEPLOYMENT_VARIABLE_NAME: "self-hosted"}):
        assert server_runtime.resolve_vault_bind_host(environ=elsewhere, namespace="work") == "127.0.0.1"
        assert server_runtime.is_vault_shared_on_network(environ=elsewhere, namespace="work") is False


def test_on_hosted_a_container_shows_its_one_vault_to_everyone(tmp_path, monkeypatch) -> None:
    """One vault per container (the maintainer, 2026-11-29): another vault's folder in the data
    directory, shared or not, is in no list, even for a request from inside the container."""
    monkeypatch.setattr(server_runtime, "_DEFAULT_DATABASE_DIRECTORY", tmp_path)
    for name, port in (("home", 9100), ("work", 9200)):
        save_namespace_launch_profile(namespace=name, port=port, https_port=None, mcp_port=None)
    server_runtime.save_namespace_network_sharing(namespace="work", shared=True)
    monkeypatch.setattr(auth_route, "ACTIVE_NAMESPACE", "home")
    from_this_computer = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"), headers={})
    assert namespace_switcher.namespaces_shown_to_other_computers(current_namespace="home") == frozenset({"home", "work"})
    assert auth_route.namespaces_shown_to_requester(from_this_computer) is None
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "hosted")
    assert namespace_switcher.namespaces_shown_to_other_computers(current_namespace="home") == frozenset({"home"})
    assert auth_route.namespaces_shown_to_requester(from_this_computer) == frozenset({"home"})
    # The sign-in page's list is that vault, without a look at what else the data folder holds.
    (server_runtime.resolve_namespaces_directory() / "left-behind").mkdir(parents=True)
    assert namespace_switcher.build_login_namespace_catalog(current_namespace="home") == {
        "current_namespace": "home", "namespaces": ["home"]}


def test_the_servers_own_controls_refuse_on_hosted(monkeypatch: pytest.MonkeyPatch) -> None:
    """Vault ports, an update from the browser and the memory breakdown are the operator's. So is
    every vault as a process: a container runs one vault, and MetaList never starts, stops,
    renames or deletes one there (the maintainer, 2026-11-29)."""
    guarded = [
        (auth_route.router, "/auth/namespaces/ports"), (app_updates_route.router, "/auth/app-update"),
        (notes_route.router, "/notes/memory-usage/breakdown"),
        (auth_route.router, "/auth/namespaces/open"), (auth_route.router, "/auth/login-namespaces/open"),
        (auth_route.router, "/auth/namespaces/delete/preflight"), (auth_route.router, "/auth/namespaces/delete"),
        (auth_route.router, "/auth/namespaces/delete-current"), (auth_route.router, "/auth/namespaces/rename-current"),
        (auth_route.router, "/auth/namespaces"),
        # A backup in the vault's own folder, and a restore from one, which restarts the server
        # (found 2026-12-01: the folder backup routes refused, these two older ones did not).
        (auth_route.router, "/auth/backup/create"), (auth_route.router, "/auth/backup/restore"),
    ]
    # Every route that changes or starts a vault is among them: the two lists are left to read.
    changing = {route.path for route in auth_route.router.routes if "namespaces" in route.path and "POST" in route.methods}
    backups = {route.path for route in auth_route.router.routes if "/backup/" in route.path}
    assert changing | backups | {"/auth/namespaces"} == {path for router, path in guarded if router is auth_route.router}
    for router, path in guarded:
        routes = [route for route in router.routes if route.path == path]
        assert routes, path
        for route in routes:
            assert refuse_servers_own_controls_when_hosted in [dependency.call for dependency in route.dependant.dependencies], path
    refuse_servers_own_controls_when_hosted()
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "hosted")
    with pytest.raises(InputRejected, match="The hosted service looks after this"):
        refuse_servers_own_controls_when_hosted()


def test_on_a_server_a_vault_without_a_password_serves_nothing_but_the_way_to_set_one(monkeypatch: pytest.MonkeyPatch) -> None:
    """Every vault route needs a session, and the one a vault without a password hands out is
    refused on a server (hosted since 2026-11-29, a person's own server since 2026-12-02): until
    the password is set, only the routes that set it answer."""
    sessions = [route for route in auth_route.router.routes if route.path == "/auth/session" and "POST" in route.methods]
    assert len(sessions) == 1
    assert refuse_opening_a_vault_without_a_password_on_a_server in [
        dependency.call for dependency in sessions[0].dependant.dependencies]
    assert AuthMiddleware.is_public_path(path=f"{API_PREFIX}/auth/session")
    assert not AuthMiddleware.is_public_path(path=f"{API_PREFIX}/notes/view")
    refuse_opening_a_vault_without_a_password_on_a_server()
    assert sets_first_password_at_sign_in() is False
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "personal")
    refuse_opening_a_vault_without_a_password_on_a_server()
    assert sets_first_password_at_sign_in() is False
    for server in ("self-hosted", "hosted"):
        monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, server)
        assert sets_first_password_at_sign_in() is True
        with pytest.raises(InputRejected, match="Create this vault's password first"):
            refuse_opening_a_vault_without_a_password_on_a_server()


def test_only_a_persons_own_server_asks_for_a_setup_code(monkeypatch: pytest.MonkeyPatch) -> None:
    """The hosted service has its account sign-in in front; a person's own computer has the person."""
    assert asks_setup_code_for_first_password() is False
    for profile, asks in (("personal", False), ("self-hosted", True), ("hosted", False)):
        monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, profile)
        assert asks_setup_code_for_first_password() is asks


def test_on_a_server_the_sign_in_screen_knows_one_vault_and_starts_no_other(monkeypatch: pytest.MonkeyPatch) -> None:
    """Vault names and starting a stopped vault are for someone signed in (deployment-profiles.md
    §3 item 3): before that a visitor sees the vault whose address they opened, even from the
    server's own address, where a proxy that names no client makes every visitor look local."""
    monkeypatch.setattr(auth_route, "ACTIVE_NAMESPACE", "home")
    monkeypatch.setattr(auth_route, "build_login_namespace_catalog", lambda *, current_namespace: {
        "current_namespace": "home", "namespaces": ["archive", "home", "work"],
    })
    from_the_server_itself = SimpleNamespace(client=SimpleNamespace(host="127.0.0.1"))
    assert auth_route.login_namespace_catalog(request=from_the_server_itself).namespaces == ["archive", "home", "work"]
    refuse_opening_another_vault_before_sign_in_on_a_server()
    opens = [route for route in auth_route.router.routes if route.path == "/auth/login-namespaces/open"]
    assert len(opens) == 1
    assert refuse_opening_another_vault_before_sign_in_on_a_server in [
        dependency.call for dependency in opens[0].dependant.dependencies]
    for server in ("self-hosted", "hosted"):
        monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, server)
        assert auth_route.login_namespace_catalog(request=from_the_server_itself).namespaces == ["home"]
        with pytest.raises(InputRejected, match="Sign in to this vault first"):
            refuse_opening_another_vault_before_sign_in_on_a_server()
    # Someone signed in still lists and opens vaults from inside one: those routes need the sign-in.
    for path in ("/auth/namespaces", "/auth/namespaces/open"):
        assert not AuthMiddleware.is_public_path(path=f"{API_PREFIX}{path}")


def test_hosted_answers_the_update_check_itself_and_never_asks_pypi(monkeypatch: pytest.MonkeyPatch) -> None:
    def asked_pypi() -> str:
        raise AssertionError("the hosted service must not ask PyPI")

    monkeypatch.setattr(app_updates_route.app_updates, "_fetch_latest_pypi_version", asked_pypi)
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "hosted")
    status = app_updates_route.app_updates.check_for_update()
    assert (status["supported"], status["update_available"]) == (False, False)
    assert status["target_version"] == status["current_version"]
    assert status["message"] == "The hosted service keeps MetaList up to date."


def test_hosted_refuses_to_start_in_test_mode() -> None:
    hosted = {DEPLOYMENT_VARIABLE_NAME: "hosted"}
    with pytest.raises(RuntimeError, match="TEST_MODE opens routes that reset the vault"):
        refuse_test_mode_when_hosted(is_test_mode=True, environ=hosted)
    refuse_test_mode_when_hosted(is_test_mode=False, environ=hosted)
    refuse_test_mode_when_hosted(is_test_mode=True, environ={})


def test_on_hosted_the_proxy_ends_tls_so_the_vault_makes_no_certificate_and_redirects_nothing(tmp_path, monkeypatch) -> None:
    cert, key = tmp_path / "certs" / "metalist-cert.pem", tmp_path / "certs" / "metalist-key.pem"
    monkeypatch.setattr(server_runtime, "_DEFAULT_CERT_PATH", cert)
    monkeypatch.setattr(server_runtime, "_DEFAULT_KEY_PATH", key)
    hosted = {DEPLOYMENT_VARIABLE_NAME: "hosted"}

    assert server_runtime.ensure_default_tls_pair(environ=hosted) is None
    assert not cert.exists() and not key.exists()
    # A pair left in the data folder by an earlier personal run is not picked up either.
    cert.parent.mkdir(parents=True)
    cert.write_text("cert")
    key.write_text("key")
    config = server_runtime.resolve_main_server_config(environ=hosted)
    assert (config.https_port, config.ssl_certfile, config.ssl_keyfile) == (None, None, None)
    # So a request the proxy passes on in plain HTTP, under the public name, is answered, not
    # sent to an HTTPS port nobody can reach.
    assert server_runtime.resolve_https_redirect_url(
        environ=hosted, request_scheme="http", request_host="notes.example.com", request_path="/", request_query="") is None
    assert server_runtime.resolve_https_redirect_url(
        environ={}, request_scheme="http", request_host="notes.example.com", request_path="/", request_query="",
    ) == "https://notes.example.com:8443/"


def test_the_health_path_answers_without_a_session_and_says_nothing_of_the_vault() -> None:
    assert AuthMiddleware.is_public_path(path=f"{API_PREFIX}/health") is True
    answer = health(_request_to(hosted_snapshots=None))
    assert json.loads(answer.body) == {"status": "ok", "version": __version__}
    assert answer.headers["cache-control"] == "no-store"


def _request_to(*, hosted_snapshots: object) -> SimpleNamespace:
    """A request as far as the health route reads it: the app's note of its hosted snapshots."""
    return SimpleNamespace(app=SimpleNamespace(state=SimpleNamespace(hosted_snapshots=hosted_snapshots)))


def test_on_the_hosted_service_the_health_answer_says_whether_hourly_snapshots_are_taken() -> None:
    answer = health(_request_to(hosted_snapshots=SimpleNamespace(hourly_state=lambda: "stopped")))
    assert json.loads(answer.body) == {
        "status": "ok", "version": __version__, "hourly_snapshots": "stopped", "last_interaction_at": None,
    }


IMPORTED_AT = datetime(2026, 11, 29, 12, 0, tzinfo=timezone.utc)


# --- On a server an import reads only what the browser sent (deployment-profiles.md, Status; the
# maintainer, 2026-11-28). Found 2026-11-29: the routes still read any folder on the server's disk.

@pytest.mark.parametrize("profile", ["self-hosted", "hosted"])
def test_on_a_server_an_import_never_reads_a_folder_of_the_servers_disk(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, profile: str,
) -> None:
    (tmp_path / "secrets.txt").write_text("the operator's own")
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, profile)
    refusal = "imports only what you choose from your own computer"

    with pytest.raises(InputRejected, match=refusal):
        import_uploads.open_import_folder(tmp_path)
    # Nor does the refusal say whether the path exists: the same answer for one that does not.
    for folder in (tmp_path, tmp_path / "missing"):
        with pytest.raises(InputRejected, match=refusal):
            import_usecase.CmdPreviewImport(
                source="markdown", folder_path=str(folder), split_mode=SPLIT_NONE, content_format=CONTENT_RICH,
                folder_prefix="", imported_at=IMPORTED_AT, folder_name="notes", changed_since="", earlier_notes="",
            ).execute()


def test_on_the_persons_own_computer_an_import_reads_the_folder_they_chose(tmp_path: Path) -> None:
    (tmp_path / "note.txt").write_text("mine")
    assert isinstance(import_uploads.open_import_folder(tmp_path), import_uploads.DiskFolder)
