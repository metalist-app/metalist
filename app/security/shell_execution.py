from __future__ import annotations

from collections.abc import Mapping, MutableMapping
import os

from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME, PERSONAL_DEPLOYMENT, resolve_deployment_profile


SHELL_EXECUTION_ENV_NAME = "METALIST_SHELL_ENABLED"


def is_loopback_host(*, host: str) -> bool:
    if not isinstance(host, str) or host.strip() == "":
        raise TypeError("host must be a non-empty string")
    normalized_host = host.strip().casefold()
    if normalized_host.startswith("[") and normalized_host.endswith("]"):
        normalized_host = normalized_host[1:-1]
    return normalized_host in {"127.0.0.1", "::1", "localhost"}


def _refusal(*, what_to_remove: str) -> RuntimeError:
    return RuntimeError(
        f"@shell runs only on a person's own computer: remove {what_to_remove}, "
        f"or leave {DEPLOYMENT_VARIABLE_NAME} unset"
    )


def refuse_shell_on_a_server(*, environ: Mapping[str, str]) -> None:
    """Off the person's own computer @shell never runs (docs/ready-to-build/deployment-profiles.md
    §2 and §2.1; self-hosted since 2026-12-02, for launch): asking for it there is a startup
    error, by flag or by variable."""
    if resolve_deployment_profile(environ=environ) == PERSONAL_DEPLOYMENT:
        return
    if SHELL_EXECUTION_ENV_NAME in environ:
        raise _refusal(what_to_remove=f"--enable-shell or {SHELL_EXECUTION_ENV_NAME}")


def enable_shell_execution_for_launch(*, environ: MutableMapping[str, str]) -> None:
    # Where each vault listens is its own choice (app/server_runtime.resolve_vault_bind_host);
    # shell routes answer only loopback clients asking a loopback host either way.
    if resolve_deployment_profile(environ=environ) != PERSONAL_DEPLOYMENT:
        raise _refusal(what_to_remove="--enable-shell")
    environ[SHELL_EXECUTION_ENV_NAME] = "1"


def is_shell_execution_enabled_for_environ(
    *,
    environ: Mapping[str, str],
) -> bool:
    # On a server the routes refuse even if the variable got past startup.
    if resolve_deployment_profile(environ=environ) != PERSONAL_DEPLOYMENT:
        return False
    if SHELL_EXECUTION_ENV_NAME not in environ:
        return False
    raw_value = environ[SHELL_EXECUTION_ENV_NAME]
    if raw_value != "1":
        raise RuntimeError(f"{SHELL_EXECUTION_ENV_NAME} must be '1' when set")
    return True


def is_shell_execution_enabled() -> bool:
    return is_shell_execution_enabled_for_environ(environ=os.environ)
