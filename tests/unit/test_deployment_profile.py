"""Where the server runs (docs/ready-to-build/deployment-profiles.md §1 and §2)."""

from __future__ import annotations

from pathlib import Path

import pytest

import app.api.routes.backups as backups_route
from app.deployment_profile import (
    DEPLOYMENT_VARIABLE_NAME,
    backup_reminder_default,
    refuse_backup_folders_when_hosted,
    resolve_deployment_profile,
)
from app.security.shell_execution import (
    SHELL_EXECUTION_ENV_NAME,
    enable_shell_execution_for_launch,
    is_shell_execution_enabled_for_environ,
    refuse_shell_on_hosted,
)
from app.services.input_errors import InputRejected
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


def test_hosted_refuses_enable_shell_at_startup_and_sets_nothing() -> None:
    environ = {DEPLOYMENT_VARIABLE_NAME: "hosted"}
    with pytest.raises(RuntimeError, match="@shell never runs on the hosted service"):
        enable_shell_execution_for_launch(environ=environ)
    assert SHELL_EXECUTION_ENV_NAME not in environ


def test_hosted_refuses_the_shell_variable_at_startup_and_its_routes_refuse() -> None:
    environ = {DEPLOYMENT_VARIABLE_NAME: "hosted", SHELL_EXECUTION_ENV_NAME: "1"}
    with pytest.raises(RuntimeError, match="@shell never runs on the hosted service"):
        refuse_shell_on_hosted(environ=environ)
    assert is_shell_execution_enabled_for_environ(environ=environ) is False


@pytest.mark.parametrize("profile", ["personal", "self-hosted"])
def test_shell_stays_opt_in_elsewhere(profile: str) -> None:
    environ = {DEPLOYMENT_VARIABLE_NAME: profile}
    refuse_shell_on_hosted(environ=environ)
    assert is_shell_execution_enabled_for_environ(environ=environ) is False
    enable_shell_execution_for_launch(environ=environ)
    refuse_shell_on_hosted(environ=environ)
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
