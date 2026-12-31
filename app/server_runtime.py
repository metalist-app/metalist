from __future__ import annotations

from app.db.upgrade_snapshot import require_snapshot_before_upgrade
from app.db.vault_claim import require_claim_held
from app.db.version import require_database_not_newer
from app.utils.tcp_ports import PORT_RANGE_TEXT, is_tcp_port
import argparse
from collections.abc import Iterator, Mapping, MutableMapping, Sequence
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
import ipaddress
import os
import sys
from pathlib import Path
import re
import socket
import sqlite3
from urllib.parse import urlsplit

from cryptography import x509
from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.hazmat.primitives.asymmetric.types import PrivateKeyTypes
from app.data_directory import resolve_data_directory
from app.deployment_profile import HOSTED_DEPLOYMENT, resolve_deployment_profile
from app.db.schema import NAMESPACE_LAUNCH_PROFILE_TABLE
from app.db.schema import SHARED_ON_NETWORK_COLUMN
from app.db.schema import initialize_schema
from app.db.live_recovery import recover_pending_change
from app.services.hosted_snapshot import snapshot_at_start_if_vault_changed, this_process_starts
from app.db.settings_sql import insert_default_settings
from app.services.exception_capture import CapturedExceptionContext
from app.security.trusted_proxies import NO_TRUSTED_PROXIES, TrustedProxies, read_trusted_proxies
from app.security.shell_execution import enable_shell_execution_for_launch
from app.security.shell_execution import SHELL_EXECUTION_ENV_NAME
from app.services.input_errors import NamespaceInputRejected
from app.security.own_addresses import multicast_dns_name, own_host_names
from app.security.local_certificate_authority import IssuedPair, ROOT_CERT_FILE_NAME, ROOT_KEY_FILE_NAME
from app.security.local_certificate_authority import certificate_pem, is_permitted_address, key_matches, make_root, make_server_certificate
from app.security.local_certificate_authority import private_key_pem, root_replace_reason, server_names, server_replace_reason

if sys.platform == "win32":
    import msvcrt
else:
    import fcntl


_DEFAULT_API_PREFIX = "/api2"
_DEFAULT_V1_API_PREFIX = "/api"
_DEFAULT_DATABASE_DIRECTORY = resolve_data_directory(environ=os.environ)
_DEFAULT_CERT_PATH = _DEFAULT_DATABASE_DIRECTORY / "certs" / "metalist-cert.pem"
_DEFAULT_KEY_PATH = _DEFAULT_DATABASE_DIRECTORY / "certs" / "metalist-key.pem"
# The status of vault delete and rename jobs, in the data folder: never a shared temporary folder,
# which on Linux every user of the computer can create first (deployment-profiles.md §6).
_DEFAULT_RUNTIME_DIRECTORY = _DEFAULT_DATABASE_DIRECTORY / "runtime"
_DEFAULT_NAMESPACES_DIRECTORY_NAME = "namespaces"
_DEFAULT_NAMESPACE_DELETE_JOBS_DIRECTORY_NAME = "namespace-delete-jobs"
_DEFAULT_NAMESPACE_RENAME_JOBS_DIRECTORY_NAME = "namespace-rename-jobs"
_DEFAULT_LOGS_DIRECTORY_NAME = "logs"
_DEFAULT_NAMESPACE = "default"
_DEFAULT_HTTP_PORT = 8000
_DEFAULT_HTTPS_PORT = 8443
# A vault's server listens on this computer only, or on the network too when the vault is shared
# (Manage Vault Ports). Nothing overrides that choice: METALIST_HOST, which once did, is retired.
LOOPBACK_BIND_HOST = "127.0.0.1"
RETIRED_HOST_ENV_NAME = "METALIST_HOST"
NETWORK_BIND_HOST = "0.0.0.0"
# The address a vault's server chose when it started, told to the app it imports (app/main.py).
# Every start chooses again, so a restart after the vault's sharing changed listens anew.
CHOSEN_BIND_HOST_ENV_NAME = "METALIST_CHOSEN_BIND_HOST"
# Ports are 16-bit, so valid ones run from 1 to one below this.
# Connecting a UDP socket here sends nothing; it only makes the OS pick the outgoing address.
_LAN_PROBE_HOST = "8.8.8.8"
_LAN_PROBE_PORT = 80
# Where a phone downloads MetaList's root, on a shared vault's plain HTTP port (docs/ui/phone.md).
ROOT_CERTIFICATE_DOWNLOAD_PATH = "/metalist-root.cer"
_TLS_RENEW_LOCK_FILE_NAME = "renew.lock"
# The byte msvcrt locks: a lock file needs one to lock.
_TLS_RENEW_LOCK_WINDOWS_BYTES = 1
_TLS_CERT_FILE_MODE = 0o644
_TLS_KEY_FILE_MODE = 0o600
_DEFAULT_TEST_DATABASE_URL = "sqlite:///./test.db"
_DEFAULT_TEST_DATABASE_PATH = Path("./test.db")
_NAMESPACE_ENV_NAME = "METALIST_NAMESPACE"
_NAMESPACE_PATTERN = re.compile(r"^[a-z0-9]+(?:-[a-z0-9]+)*$")


@dataclass(frozen=True)
class MainServerConfig:
    host: str
    port: int
    https_port: int | None
    proxy_headers: bool
    forwarded_allow_ips: str
    ssl_certfile: str | None
    ssl_keyfile: str | None


@dataclass(frozen=True)
class DatabaseRuntimeConfig:
    database_path: Path
    database_url: str
    namespace: str | None
    test_mode: bool


@dataclass(frozen=True)
class MainCliArgs:
    namespace: str | None
    port: int | None
    https_port: int | None
    test_mode: bool
    namespace_requested: bool
    shell_enabled: bool


@dataclass(frozen=True)
class NamespaceLaunchProfile:
    namespace: str
    port: int | None
    https_port: int | None
    mcp_port: int | None


def _parse_port_argument(raw_value: str) -> int:
    value = raw_value.strip()
    if value == "":
        raise argparse.ArgumentTypeError("port must not be empty")
    if not value.isdigit():
        raise argparse.ArgumentTypeError(f"port must be numeric, got: {raw_value!r}")
    parsed = int(value)
    if not is_tcp_port(parsed):
        raise argparse.ArgumentTypeError(f"port must be {PORT_RANGE_TEXT}, got: {parsed}")
    return parsed


def _parse_namespace_argument(raw_value: str) -> str:
    namespace_capture = CapturedExceptionContext(NamespaceInputRejected, boundary='app/server_runtime.py:_parse_namespace_argument:namespace_capture')
    normalized_namespace: str | None = None
    with namespace_capture:
        normalized_namespace = validate_namespace(namespace=raw_value)
    if namespace_capture.captured_exception is not None:
        exc = namespace_capture.captured_exception
        raise argparse.ArgumentTypeError(str(exc)) from exc
    if normalized_namespace is None:
        raise RuntimeError("Namespace argument parser did not return a namespace")
    return normalized_namespace


def validate_namespace(*, namespace: str) -> str:
    if not isinstance(namespace, str):
        raise TypeError(f"namespace must be a string, got {type(namespace)}")
    normalized = namespace.strip()
    if normalized == "":
        raise NamespaceInputRejected("Namespace must not be empty")
    if normalized != normalized.casefold():
        raise NamespaceInputRejected("Namespace must contain only lowercase letters, digits, and '-'")
    if _NAMESPACE_PATTERN.fullmatch(normalized) is None:
        raise NamespaceInputRejected("Namespace must contain only lowercase letters, digits, and '-'")
    return normalized


def resolve_namespaces_directory() -> Path:
    return _DEFAULT_DATABASE_DIRECTORY / _DEFAULT_NAMESPACES_DIRECTORY_NAME


def resolve_namespace_delete_jobs_directory() -> Path:
    return _DEFAULT_RUNTIME_DIRECTORY / _DEFAULT_NAMESPACE_DELETE_JOBS_DIRECTORY_NAME


def resolve_namespace_rename_jobs_directory() -> Path:
    return _DEFAULT_RUNTIME_DIRECTORY / _DEFAULT_NAMESPACE_RENAME_JOBS_DIRECTORY_NAME


def resolve_runtime_logs_directory() -> Path:
    return _DEFAULT_DATABASE_DIRECTORY / _DEFAULT_LOGS_DIRECTORY_NAME


def resolve_namespace_directory(*, namespace: str) -> Path:
    normalized = validate_namespace(namespace=namespace)
    return resolve_namespaces_directory() / normalized


def resolve_default_database_path() -> Path:
    return resolve_namespaced_database_path(namespace=_DEFAULT_NAMESPACE)


def resolve_namespaced_database_path(*, namespace: str) -> Path:
    normalized = validate_namespace(namespace=namespace)
    return resolve_namespace_directory(namespace=normalized) / f"{normalized}.metalist.db"


def prepare_database_runtime_path(*, database_path: Path) -> None:
    if not isinstance(database_path, Path):
        raise TypeError(f"database_path must be a Path, got {type(database_path)}")
    _DEFAULT_DATABASE_DIRECTORY.mkdir(parents=True, exist_ok=True)
    resolve_namespaces_directory().mkdir(parents=True, exist_ok=True)
    database_path.parent.mkdir(parents=True, exist_ok=True)


def _validate_optional_port(*, name: str, value: int | None) -> int | None:
    if value is None:
        return None
    if not isinstance(value, int):
        raise TypeError(f"{name} must be an int or None, got {type(value)}")
    if not is_tcp_port(value):
        raise ValueError(f"{name} must be {PORT_RANGE_TEXT}, got: {value}")
    return value


def _coerce_optional_db_port(*, value: object) -> int | None:
    if value is None:
        return None
    return int(value)


def _utc_timestamp() -> str:
    return datetime.now(timezone.utc).isoformat()


def _connect_namespace_database(
    *,
    namespace: str,
    create_if_missing: bool,
) -> sqlite3.Connection | None:
    database_path = resolve_namespaced_database_path(namespace=namespace)
    # On hosted, first of all: a process the control plane has already replaced opens nothing.
    require_claim_held(database_path.parent)
    # Before anything writes to it: an older MetaList would set up its own tables in a newer vault.
    require_database_not_newer(database_path)
    # Nor, on the hosted service, in an older vault the deploy took no snapshot of.
    require_snapshot_before_upgrade(database_path=database_path, environ=os.environ)
    recover_pending_change(database_path)
    # On hosted, before this start's first write: a vault changed since its last snapshot was
    # stopped without one, so one is taken now (hosted_snapshot.py).
    snapshot_at_start_if_vault_changed(
        database_path=database_path, environ=os.environ, now=datetime.now(timezone.utc), starts=this_process_starts,
    )
    database_was_missing = not database_path.exists()
    if database_was_missing:
        if not create_if_missing:
            return None
        prepare_database_runtime_path(database_path=database_path)
    elif not database_path.is_file():
        raise RuntimeError(f"Namespace database path is not a file: {database_path}")
    connection = sqlite3.connect(str(database_path), check_same_thread=False)
    initialize_schema(connection)
    if database_was_missing:
        insert_default_settings(connection)
    connection.commit()
    return connection


def _fetch_launch_profile_from_connection(
    *,
    connection: sqlite3.Connection,
    namespace: str,
) -> NamespaceLaunchProfile | None:
    row = connection.execute(
        f"""
        SELECT namespace, port, https_port, mcp_port
        FROM {NAMESPACE_LAUNCH_PROFILE_TABLE}
        WHERE namespace = ?
        """,
        (namespace,),
    ).fetchone()
    if row is None:
        return None
    namespace_value, port_value, https_port_value, mcp_port_value = row
    stored_namespace = str(namespace_value)
    if stored_namespace != namespace:
        raise RuntimeError(
            f"Launch profile namespace mismatch in {namespace}: found {stored_namespace}"
        )
    return NamespaceLaunchProfile(
        namespace=stored_namespace,
        port=_coerce_optional_db_port(value=port_value),
        https_port=_coerce_optional_db_port(value=https_port_value),
        mcp_port=_coerce_optional_db_port(value=mcp_port_value),
    )


def _assert_launch_profile_rows_belong_to_namespace(
    *,
    connection: sqlite3.Connection,
    namespace: str,
) -> None:
    rows = connection.execute(
        f"""
        SELECT namespace
        FROM {NAMESPACE_LAUNCH_PROFILE_TABLE}
        ORDER BY namespace ASC
        """
    ).fetchall()
    for row in rows:
        stored_namespace = str(row[0])
        if stored_namespace == namespace:
            continue
        raise RuntimeError(
            f"Namespace DB for {namespace} contains launch profile for {stored_namespace}"
        )


def _missing_launch_profile_message(*, namespace: str) -> str:
    return (
        f"Vault {namespace} has no launch profile. "
        "Run this vault once with an explicit --port value"
        " plus --https-port when TLS is enabled, or configure its ports from Manage vault ports."
    )


def _read_profile_from_explicit_environment(
    *,
    namespace: str,
    environ: Mapping[str, str],
) -> NamespaceLaunchProfile | None:
    env_port = _read_optional_int(environ=environ, name="METALIST_PORT")
    env_https_port = _read_optional_int(environ=environ, name="METALIST_HTTPS_PORT")
    if env_port is None and env_https_port is None:
        return None
    ssl_certfile, _ = _resolve_tls_pair(environ=environ)
    if env_port is None:
        raise RuntimeError(_missing_launch_profile_message(namespace=namespace))
    if ssl_certfile is not None and env_https_port is None:
        raise RuntimeError(_missing_launch_profile_message(namespace=namespace))
    return NamespaceLaunchProfile(
        namespace=namespace,
        port=env_port,
        https_port=env_https_port,
        mcp_port=None,
    )


def load_namespace_launch_profile(*, namespace: str) -> NamespaceLaunchProfile | None:
    normalized_namespace = validate_namespace(namespace=namespace)
    connection = _connect_namespace_database(
        namespace=normalized_namespace,
        create_if_missing=False,
    )
    if connection is None:
        return None
    try:
        _assert_launch_profile_rows_belong_to_namespace(
            connection=connection,
            namespace=normalized_namespace,
        )
        profile = _fetch_launch_profile_from_connection(
            connection=connection,
            namespace=normalized_namespace,
        )
    finally:
        connection.close()
    return profile


def load_namespace_network_sharing(*, namespace: str) -> bool:
    """Whether the vault is shared on the network. Readable while the vault is locked."""
    normalized_namespace = validate_namespace(namespace=namespace)
    connection = _connect_namespace_database(namespace=normalized_namespace, create_if_missing=False)
    if connection is None:
        raise RuntimeError(f"Vault {normalized_namespace} has no database")
    try:
        row = connection.execute(
            f"SELECT {SHARED_ON_NETWORK_COLUMN} FROM {NAMESPACE_LAUNCH_PROFILE_TABLE} WHERE namespace = ?",
            (normalized_namespace,),
        ).fetchone()
    finally:
        connection.close()
    if row is None:
        raise RuntimeError(_missing_launch_profile_message(namespace=normalized_namespace))
    if row[0] not in (0, 1):
        raise RuntimeError(f"Vault {normalized_namespace} has an invalid {SHARED_ON_NETWORK_COLUMN}: {row[0]!r}")
    return row[0] == 1


def save_namespace_network_sharing(*, namespace: str, shared: bool) -> None:
    if not isinstance(shared, bool):
        raise TypeError(f"shared must be a bool, got {type(shared)}")
    normalized_namespace = validate_namespace(namespace=namespace)
    connection = _connect_namespace_database(namespace=normalized_namespace, create_if_missing=False)
    if connection is None:
        raise RuntimeError(f"Vault {normalized_namespace} has no database")
    try:
        cursor = connection.execute(
            f"UPDATE {NAMESPACE_LAUNCH_PROFILE_TABLE} SET {SHARED_ON_NETWORK_COLUMN} = ?, updated_at = ? WHERE namespace = ?",
            (int(shared), _utc_timestamp(), normalized_namespace),
        )
        if cursor.rowcount != 1:
            raise RuntimeError(_missing_launch_profile_message(namespace=normalized_namespace))
        connection.commit()
    finally:
        connection.close()


def refuse_retired_host_setting(*, environ: Mapping[str, str]) -> None:
    """METALIST_HOST once said where every vault listened, overriding each vault's own choice
    unseen (it shared a vault the user had just unshared, 2026-11-13). It is retired: a start
    that finds it stops and says to remove it, rather than ignore a setting someone relies on."""
    if RETIRED_HOST_ENV_NAME in environ:
        raise RuntimeError(
            f"{RETIRED_HOST_ENV_NAME} is no longer read: each vault says whether it is shared on the "
            f"network (Manage Vault Ports). Remove {RETIRED_HOST_ENV_NAME} from the environment that "
            f"starts MetaList."
        )


def is_vault_shared_on_network(*, environ: Mapping[str, str], namespace: str) -> bool:
    """Whether the vault is reached from beyond this computer. On the hosted service every vault
    is, and its user cannot change that (deployment-profiles.md §4; the maintainer, 2026-11-13):
    the operator's proxy is the only way in, so the profile decides, from the vault's first
    start, before it has a database to hold a choice. Elsewhere the vault's own choice decides."""
    if resolve_deployment_profile(environ=environ) == HOSTED_DEPLOYMENT:
        return True
    return load_namespace_network_sharing(namespace=namespace)


def plain_listener_host(*, environ: Mapping[str, str], bind_host: str, https_port: int | None) -> str:
    """Where the plain HTTP listener listens. On the hosted service with a certificate, on this
    computer alone: the container then serves HTTPS only on its own address, and MetaList's HTTPS
    listener reaches the plain one from inside (the maintainer, 2026-12-01). Everywhere else,
    where the vault's server listens."""
    if https_port is not None and resolve_deployment_profile(environ=environ) == HOSTED_DEPLOYMENT:
        return LOOPBACK_BIND_HOST
    return bind_host


_FORWARDED_ALLOW_IPS_NAME = "METALIST_FORWARDED_ALLOW_IPS"
_TRUST_EVERY_PROXY = "*"
_THIS_COMPUTER = "127.0.0.1,::1"


def https_listener_trusted_proxies(*, environ: Mapping[str, str]) -> TrustedProxies:
    """The proxies MetaList's HTTPS listener believes about the real client: those the setting
    names outright. Unset it believes nobody (the plain listener's unset trust in this computer
    is for a proxy on the same machine), so a person's own computer behaves as it always has."""
    written = _read_optional_text(environ=environ, name=_FORWARDED_ALLOW_IPS_NAME)
    if written is None:
        return NO_TRUSTED_PROXIES
    return read_trusted_proxies(written)


def plain_listener_forwarded_allow_ips(*, configured: str, has_https_listener: bool) -> str:
    """Whose forwarded headers the plain listener believes. Behind MetaList's own HTTPS listener
    it must believe that listener, which hands requests on from this computer: with named proxies
    alone it did not, and every client looked like this computer itself."""
    if not has_https_listener or configured.strip() == _TRUST_EVERY_PROXY:
        return configured
    return f"{configured},{_THIS_COMPUTER}"


def resolve_vault_bind_host(*, environ: Mapping[str, str], namespace: str | None) -> str:
    """Where a vault's server listens: the network when the vault is shared, this computer only
    when it is not (or when no vault is chosen, as in tests)."""
    refuse_retired_host_setting(environ=environ)
    if namespace is None:
        return LOOPBACK_BIND_HOST
    if is_vault_shared_on_network(environ=environ, namespace=namespace):
        return NETWORK_BIND_HOST
    return LOOPBACK_BIND_HOST


def chosen_bind_host(*, environ: Mapping[str, str]) -> str:
    """The address this vault's server chose when it started (main.py); tests set it themselves."""
    if CHOSEN_BIND_HOST_ENV_NAME not in environ:
        raise RuntimeError(f"{CHOSEN_BIND_HOST_ENV_NAME} is set by the vault's server before it imports the app")
    chosen_host = environ[CHOSEN_BIND_HOST_ENV_NAME]
    if chosen_host.strip() == "":
        raise RuntimeError(f"{CHOSEN_BIND_HOST_ENV_NAME} must not be empty")
    return chosen_host


def _read_namespace_launch_profile(
    *,
    database_path: Path,
    namespace: str,
) -> NamespaceLaunchProfile | None:
    database_uri = f"{database_path.resolve().as_uri()}?mode=ro"
    connection = sqlite3.connect(database_uri, uri=True, check_same_thread=False)
    try:
        connection.execute("PRAGMA query_only = ON")
        profile_table = connection.execute(
            "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
            (NAMESPACE_LAUNCH_PROFILE_TABLE,),
        ).fetchone()
        if profile_table is None:
            return None
        _assert_launch_profile_rows_belong_to_namespace(
            connection=connection,
            namespace=namespace,
        )
        return _fetch_launch_profile_from_connection(
            connection=connection,
            namespace=namespace,
        )
    finally:
        connection.close()


def _load_all_namespace_launch_profiles(*, read_only: bool) -> list[NamespaceLaunchProfile]:
    namespaces_directory = resolve_namespaces_directory()
    if not namespaces_directory.exists():
        return []
    if not namespaces_directory.is_dir():
        raise RuntimeError(f"Namespaces path is not a directory: {namespaces_directory}")

    profiles: list[NamespaceLaunchProfile] = []
    for child in sorted(namespaces_directory.iterdir(), key=lambda path: path.name):
        if not child.is_dir():
            continue
        validate_capture = CapturedExceptionContext(NamespaceInputRejected, boundary='app/server_runtime.py:_load_all_namespace_launch_profiles:validate_capture')
        normalized_namespace: str | None = None
        with validate_capture:
            normalized_namespace = validate_namespace(namespace=child.name)
        if validate_capture.captured_exception is not None:
            continue
        if normalized_namespace is None:
            raise RuntimeError("Namespace validation did not return a namespace")
        database_path = resolve_namespaced_database_path(namespace=normalized_namespace)
        if not database_path.is_file():
            raise RuntimeError(
                f"Namespace {normalized_namespace} directory exists but database is missing: "
                f"{database_path}"
            )
        if read_only:
            profile = _read_namespace_launch_profile(
                database_path=database_path,
                namespace=normalized_namespace,
            )
        else:
            profile = load_namespace_launch_profile(namespace=normalized_namespace)
        if profile is None:
            continue
        profiles.append(profile)
    return profiles


def load_all_namespace_launch_profiles() -> list[NamespaceLaunchProfile]:
    return _load_all_namespace_launch_profiles(read_only=False)


def load_all_namespace_launch_profiles_read_only() -> list[NamespaceLaunchProfile]:
    return _load_all_namespace_launch_profiles(read_only=True)


def save_namespace_launch_profile(
    *,
    namespace: str,
    port: int | None,
    https_port: int | None,
    mcp_port: int | None,
) -> NamespaceLaunchProfile:
    normalized_namespace = validate_namespace(namespace=namespace)
    normalized_port = _validate_optional_port(name="port", value=port)
    normalized_https_port = _validate_optional_port(name="https_port", value=https_port)
    normalized_mcp_port = _validate_optional_port(name="mcp_port", value=mcp_port)
    connection = _connect_namespace_database(
        namespace=normalized_namespace,
        create_if_missing=True,
    )
    if connection is None:
        raise RuntimeError("Namespace DB connection was not created")
    try:
        now = _utc_timestamp()
        connection.execute(
            f"""
            INSERT INTO {NAMESPACE_LAUNCH_PROFILE_TABLE} (
                namespace,
                port,
                https_port,
                mcp_port,
                created_at,
                updated_at
            ) VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(namespace) DO UPDATE SET
                port = excluded.port,
                https_port = excluded.https_port,
                mcp_port = excluded.mcp_port,
                updated_at = excluded.updated_at
            """,
            (
                normalized_namespace,
                normalized_port,
                normalized_https_port,
                normalized_mcp_port,
                now,
                now,
            ),
        )
        connection.commit()
    finally:
        connection.close()
    return NamespaceLaunchProfile(
        namespace=normalized_namespace,
        port=normalized_port,
        https_port=normalized_https_port,
        mcp_port=normalized_mcp_port,
    )


def resolve_namespace_launch_defaults(
    *,
    namespace: str,
    environ: Mapping[str, str],
) -> NamespaceLaunchProfile:
    normalized_namespace = validate_namespace(namespace=namespace)
    stored_profile = load_namespace_launch_profile(namespace=normalized_namespace)
    env_port = _read_optional_int(environ=environ, name="METALIST_PORT")
    env_https_port = _read_optional_int(environ=environ, name="METALIST_HTTPS_PORT")
    ssl_certfile, _ = _resolve_tls_pair(environ=environ)

    if stored_profile is not None and stored_profile.port is not None:
        port = stored_profile.port
    else:
        port = _DEFAULT_HTTP_PORT
    if env_port is not None:
        port = env_port

    if (
        stored_profile is not None
        and stored_profile.https_port is not None
        and ssl_certfile is not None
    ):
        https_port = stored_profile.https_port
    elif ssl_certfile is not None:
        https_port = _DEFAULT_HTTPS_PORT
    else:
        https_port = None
    if env_https_port is not None:
        https_port = env_https_port

    if stored_profile is None:
        legacy_mcp_port = None
    else:
        legacy_mcp_port = stored_profile.mcp_port

    return NamespaceLaunchProfile(
        namespace=normalized_namespace,
        port=port,
        https_port=https_port,
        mcp_port=legacy_mcp_port,
    )


def _apply_namespace_profile_to_environ(
    *,
    environ: MutableMapping[str, str],
    profile: NamespaceLaunchProfile | None,
    cli_port: int | None,
    cli_https_port: int | None,
) -> None:
    ssl_certfile, _ = _resolve_tls_pair(environ=environ)
    if cli_port is None and "METALIST_PORT" not in environ and profile is not None and profile.port is not None:
        environ["METALIST_PORT"] = str(profile.port)
    if (
        cli_https_port is None
        and "METALIST_HTTPS_PORT" not in environ
        and profile is not None
        and profile.https_port is not None
        and ssl_certfile is not None
    ):
        environ["METALIST_HTTPS_PORT"] = str(profile.https_port)


def resolve_api_prefix(*, environ: Mapping[str, str]) -> str:
    if "API_PREFIX" in environ:
        return environ["API_PREFIX"].rstrip("/")
    return _DEFAULT_API_PREFIX


def resolve_v1_api_prefix(*, environ: Mapping[str, str]) -> str:
    if "V1_API_PREFIX" in environ:
        return environ["V1_API_PREFIX"].rstrip("/")
    return _DEFAULT_V1_API_PREFIX


def resolve_test_mode(*, environ: Mapping[str, str], argv: Sequence[str]) -> bool:
    if "--test" in argv:
        return True
    if "TEST_MODE" in environ:
        return environ["TEST_MODE"] == "1"
    return False


def resolve_database_runtime_config(
    *,
    environ: Mapping[str, str],
    argv: Sequence[str],
) -> DatabaseRuntimeConfig:
    test_mode = resolve_test_mode(environ=environ, argv=argv)
    namespace_value = _read_optional_text(environ=environ, name=_NAMESPACE_ENV_NAME)
    namespace = _DEFAULT_NAMESPACE
    if namespace_value is not None:
        namespace = validate_namespace(namespace=namespace_value)

    if test_mode:
        if namespace_value is not None:
            raise RuntimeError("Namespace selection cannot be combined with TEST_MODE or --test")
        return DatabaseRuntimeConfig(
            database_path=_DEFAULT_TEST_DATABASE_PATH,
            database_url=_DEFAULT_TEST_DATABASE_URL,
            namespace=None,
            test_mode=True,
        )

    database_path = resolve_namespaced_database_path(namespace=namespace)

    return DatabaseRuntimeConfig(
        database_path=database_path,
        database_url=f"sqlite:///{database_path.expanduser()}",
        namespace=namespace,
        test_mode=False,
    )


def apply_main_cli_args_to_environ(
    *,
    argv: Sequence[str],
    environ: MutableMapping[str, str],
) -> MainCliArgs:
    parser = argparse.ArgumentParser(description="Run the MetaList server")
    parser.add_argument(
        "--namespace",
        "--vault",
        dest="namespace",
        type=_parse_namespace_argument,
        help="Vault to run. Defaults to 'default' when omitted.",
    )
    parser.add_argument(
        "namespace_shorthand",
        nargs="?",
        type=_parse_namespace_argument,
        help="Vault shorthand, e.g. `python main.py cla`.",
    )
    parser.add_argument(
        "--port",
        type=_parse_port_argument,
        help="HTTP port for this launch and remembered vault profile.",
    )
    parser.add_argument(
        "--https-port",
        type=_parse_port_argument,
        help="HTTPS port for this launch and remembered vault profile.",
    )
    parser.add_argument(
        "--enable-shell",
        action="store_true",
        help="Enable @shell execution for authenticated loopback requests.",
    )
    parser.add_argument(
        "--share",
        action="store_true",
        help="Share the named vault on the network: sets its Shared setting, as Manage Vault Ports does.",
    )
    parser.add_argument("--test", action="store_true", help="Run against the temporary test database.")
    parsed_args = parser.parse_args(list(argv))

    if parsed_args.enable_shell:
        enable_shell_execution_for_launch(environ=environ)
    elif SHELL_EXECUTION_ENV_NAME in environ:
        del environ[SHELL_EXECUTION_ENV_NAME]

    if parsed_args.namespace is not None and parsed_args.namespace_shorthand is not None:
        raise RuntimeError("Specify the vault either positionally or with --vault, not both")

    namespace_requested = False
    if parsed_args.namespace is not None:
        namespace_requested = True
    if parsed_args.namespace_shorthand is not None:
        namespace_requested = True
    namespace = parsed_args.namespace
    if namespace is None:
        namespace = parsed_args.namespace_shorthand

    if namespace is not None and parsed_args.test:
        raise RuntimeError("Namespace selection cannot be combined with TEST_MODE or --test")
    if parsed_args.share and not namespace_requested:
        raise RuntimeError("--share sets one vault's Shared setting: name the vault, as in --vault notes --share")

    if parsed_args.test:
        resolved_namespace = None
    elif namespace is not None:
        resolved_namespace = namespace
    elif _NAMESPACE_ENV_NAME in environ:
        resolved_namespace = validate_namespace(namespace=environ[_NAMESPACE_ENV_NAME])
    else:
        resolved_namespace = _DEFAULT_NAMESPACE
    if resolved_namespace is not None:
        environ[_NAMESPACE_ENV_NAME] = resolved_namespace
        stored_profile = load_namespace_launch_profile(namespace=resolved_namespace)
    else:
        stored_profile = None

    if parsed_args.port is not None:
        environ["METALIST_PORT"] = str(parsed_args.port)
    if parsed_args.https_port is not None:
        environ["METALIST_HTTPS_PORT"] = str(parsed_args.https_port)
    if resolved_namespace is not None:
        if stored_profile is None:
            explicit_profile = _read_profile_from_explicit_environment(
                namespace=resolved_namespace,
                environ=environ,
            )
            if explicit_profile is None:
                raise RuntimeError(_missing_launch_profile_message(namespace=resolved_namespace))
            stored_profile = save_namespace_launch_profile(
                namespace=explicit_profile.namespace,
                port=explicit_profile.port,
                https_port=explicit_profile.https_port,
                mcp_port=explicit_profile.mcp_port,
            )
        _apply_namespace_profile_to_environ(
            environ=environ,
            profile=stored_profile,
            cli_port=parsed_args.port,
            cli_https_port=parsed_args.https_port,
        )
        if (
            parsed_args.port is not None
            or parsed_args.https_port is not None
        ):
            stored_port = None
            stored_https_port = None
            stored_mcp_port = None
            if stored_profile is not None:
                stored_port = stored_profile.port
                stored_https_port = stored_profile.https_port
                stored_mcp_port = stored_profile.mcp_port
            resolved_port = stored_port
            if parsed_args.port is not None:
                resolved_port = parsed_args.port
            resolved_https_port = stored_https_port
            if parsed_args.https_port is not None:
                resolved_https_port = parsed_args.https_port
            save_namespace_launch_profile(
                namespace=resolved_namespace,
                port=resolved_port,
                https_port=resolved_https_port,
                mcp_port=stored_mcp_port,
            )

    if parsed_args.share:
        # --share: the vault's own Shared setting is switched on and kept, so it shows in Manage
        # Vault Ports like one shared there, and is unshared there (deployment-profiles.md §3
        # item 10, decided 2026-12-02). For a server nobody can reach to share its first vault
        # from the page: a container must listen beyond itself before anyone opens Manage Vault
        # Ports. It shares the vault the start names (checked above), never whichever would start.
        assert resolved_namespace is not None, "a start that names a vault runs that vault"
        save_namespace_network_sharing(namespace=resolved_namespace, shared=True)

    return MainCliArgs(
        namespace=resolved_namespace,
        port=parsed_args.port,
        https_port=parsed_args.https_port,
        test_mode=parsed_args.test,
        namespace_requested=namespace_requested,
        shell_enabled=parsed_args.enable_shell,
    )


def resolve_backend_connect_host(*, host: str) -> str:
    stripped_host = host.strip()
    if stripped_host == "":
        raise RuntimeError("host must not be empty")
    if stripped_host in {"0.0.0.0", "127.0.0.1", "localhost"}:
        return "127.0.0.1"
    if stripped_host == "::":
        return "::1"
    return stripped_host


def resolve_local_browser_host(*, host: str) -> str:
    stripped_host = host.strip()
    if stripped_host == "":
        raise RuntimeError("host must not be empty")
    if stripped_host in {"0.0.0.0", "127.0.0.1", "localhost"}:
        return "127.0.0.1"
    if stripped_host in {"::", "::1"}:
        return "[::1]"
    return stripped_host


def resolve_request_host_for_https_redirect(
    *,
    host_header: str | None,
    fallback_host: str | None,
) -> str | None:
    if host_header is not None and host_header.strip() != "":
        candidate_header = host_header.strip()
    else:
        candidate_header = None

    if candidate_header is None:
        return fallback_host

    parsed = urlsplit(f"//{candidate_header}")
    if parsed.hostname is None or parsed.hostname.strip() == "":
        raise RuntimeError(f"Could not parse request host header: {candidate_header!r}")
    return parsed.hostname


def _read_text(*, environ: Mapping[str, str], name: str, fallback: str) -> str:
    if name in environ:
        value = environ[name]
    else:
        value = fallback
    stripped = value.strip()
    if stripped == "":
        raise RuntimeError(f"{name} must not be empty")
    return stripped


def _read_optional_text(*, environ: Mapping[str, str], name: str) -> str | None:
    if name not in environ:
        return None
    stripped = environ[name].strip()
    if stripped == "":
        raise RuntimeError(f"{name} must not be empty")
    return stripped


def _read_int(*, environ: Mapping[str, str], name: str, fallback: int) -> int:
    if name in environ:
        raw_value = environ[name]
    else:
        raw_value = str(fallback)
    value = raw_value.strip()
    if value == "":
        raise RuntimeError(f"{name} must not be empty")
    if not value.isdigit():
        raise RuntimeError(f"{name} must be numeric, got: {value!r}")
    parsed = int(value)
    if not is_tcp_port(parsed):
        raise RuntimeError(f"{name} must be {PORT_RANGE_TEXT}, got: {parsed}")
    return parsed


def _read_optional_int(*, environ: Mapping[str, str], name: str) -> int | None:
    raw_value = _read_optional_text(environ=environ, name=name)
    if raw_value is None:
        return None
    if not raw_value.isdigit():
        raise RuntimeError(f"{name} must be numeric, got: {raw_value!r}")
    parsed = int(raw_value)
    if not is_tcp_port(parsed):
        raise RuntimeError(f"{name} must be {PORT_RANGE_TEXT}, got: {parsed}")
    return parsed


def _read_flag(*, environ: Mapping[str, str], name: str, fallback: bool) -> bool:
    if name in environ:
        raw_value = environ[name]
    else:
        raw_value = "0"
        if fallback:
            raw_value = "1"
    value = raw_value.strip().lower()
    if value == "":
        raise RuntimeError(f"{name} must not be empty")
    if value in {"1", "true", "yes", "on"}:
        return True
    if value in {"0", "false", "no", "off"}:
        return False
    raise RuntimeError(f"Invalid boolean env flag {name}={value!r}")


def _resolve_existing_file(*, path_text: str, env_name: str) -> str:
    path = Path(path_text).expanduser()
    if not path.is_file():
        raise FileNotFoundError(f"{env_name} file not found: {path}")
    return str(path)


def _format_host_for_url(*, host: str) -> str:
    if ":" in host and not host.startswith("[") and not host.endswith("]"):
        return f"[{host}]"
    return host


def _is_loopback_host(*, host: str) -> bool:
    normalized = host.strip().casefold()
    if normalized == "":
        return False
    if normalized == "localhost":
        return True
    parse_capture = CapturedExceptionContext(ValueError, boundary='app/server_runtime.py:_is_loopback_host:parse_capture')
    parsed_ip: ipaddress._BaseAddress | None = None
    with parse_capture:
        parsed_ip = ipaddress.ip_address(normalized)
    if parse_capture.captured_exception is not None:
        return False
    if parsed_ip is None:
        raise RuntimeError("Loopback-host parser did not return an IP address")
    return parsed_ip.is_loopback


def _resolve_tls_hostname() -> str:
    hostname = socket.gethostname().strip()
    if hostname == "":
        return "localhost"
    return hostname


def _probe_lan_ip() -> str:
    """The address the OS would send internet traffic from (a UDP socket is connected, nothing is sent)."""
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as probe_socket:
        probe_socket.connect((_LAN_PROBE_HOST, _LAN_PROBE_PORT))
        return probe_socket.getsockname()[0]


def current_network_address(*, environ: Mapping[str, str]) -> str | None:
    """This computer's address on its home network now, as a URL's host, or None without one. A public address is
    left out: MetaList's certificate never names it (local_certificate_authority.server_names)."""
    address = _detect_lan_ip(environ=environ)
    if address is None or not is_permitted_address(address):
        return None
    return _format_host_for_url(host=address)


def _detect_lan_ip(*, environ: Mapping[str, str]) -> str | None:
    configured_lan_ip = _read_optional_text(environ=environ, name="METALIST_LAN_IP")
    if configured_lan_ip is not None:
        configured_ip_capture = CapturedExceptionContext(ValueError, boundary='app/server_runtime.py:_detect_lan_ip:configured_ip_capture')
        with configured_ip_capture:
            ipaddress.ip_address(configured_lan_ip)
        if configured_ip_capture.captured_exception is not None:
            exc = configured_ip_capture.captured_exception
            raise RuntimeError(f"METALIST_LAN_IP must be a valid IP address: {configured_lan_ip!r}") from exc
        return configured_lan_ip

    probe_capture = CapturedExceptionContext(OSError, boundary='app/server_runtime.py:_detect_lan_ip:probe_capture')
    candidate_ip: str | None = None
    with probe_capture:
        candidate_ip = _probe_lan_ip()
    if probe_capture.captured_exception is None:
        if candidate_ip is None:
            raise RuntimeError("LAN-IP probe did not return an address")
        if not _is_loopback_host(host=candidate_ip):
            return candidate_ip

    hostname = _resolve_tls_hostname()
    resolve_capture = CapturedExceptionContext(OSError, boundary='app/server_runtime.py:_detect_lan_ip:resolve_capture')
    resolution: tuple[str, list[str], list[str]] | None = None
    with resolve_capture:
        resolution = socket.gethostbyname_ex(hostname)
    if resolve_capture.captured_exception is not None:
        return None
    if resolution is None:
        raise RuntimeError("Hostname resolution did not return an IP list")
    _hostname, _aliases, resolved_ips = resolution
    for candidate_ip in resolved_ips:
        parsed_ip_capture = CapturedExceptionContext(ValueError, boundary='app/server_runtime.py:_detect_lan_ip:parsed_ip_capture')
        parsed_ip: ipaddress._BaseAddress | None = None
        with parsed_ip_capture:
            parsed_ip = ipaddress.ip_address(candidate_ip)
        if parsed_ip_capture.captured_exception is not None:
            continue
        if parsed_ip is None:
            raise RuntimeError("Resolved IP parser did not return an IP address")
        if parsed_ip.is_loopback:
            continue
        return candidate_ip

    return None


def ensure_default_tls_pair_applies(*, environ: Mapping[str, str]) -> bool:
    """Whether the vaults use MetaList's own certificate: not with files the operator named, not
    with METALIST_AUTO_GENERATE_TLS=0, and not on the hosted service, whose proxy ends TLS."""
    explicit_certfile = _read_optional_text(environ=environ, name="METALIST_SSL_CERTFILE")
    explicit_keyfile = _read_optional_text(environ=environ, name="METALIST_SSL_KEYFILE")
    if explicit_certfile is None:
        explicit_certfile = _read_optional_text(environ=environ, name="METALIST_TLS_CERT")
    if explicit_keyfile is None:
        explicit_keyfile = _read_optional_text(environ=environ, name="METALIST_TLS_KEY")
    if explicit_certfile is not None or explicit_keyfile is not None:
        return False
    if not _read_flag(environ=environ, name="METALIST_AUTO_GENERATE_TLS", fallback=True):
        return False
    # On the hosted service the operator's proxy ends TLS (deployment-profiles.md §4): no
    # certificate is made, so the vault has no HTTPS port to redirect the proxy's requests to.
    return resolve_deployment_profile(environ=environ) != HOSTED_DEPLOYMENT


def ensure_default_tls_pair(*, environ: Mapping[str, str]) -> tuple[str, str] | None:
    """MetaList's own root and the vaults' certificate it signs, made or renewed as needed
    (app/security/local_certificate_authority.py), or None where they don't apply."""
    if not ensure_default_tls_pair_applies(environ=environ):
        return None
    _DEFAULT_CERT_PATH.parent.mkdir(parents=True, exist_ok=True)
    _DEFAULT_KEY_PATH.parent.mkdir(parents=True, exist_ok=True)
    # Vaults start as separate processes: one checks and replaces the files at a time,
    # so none reads a new certificate with the old key.
    with _default_tls_pair_lock():
        now = datetime.now(timezone.utc)
        root = _ensure_default_root(now=now)
        _ensure_default_server_certificate(environ=environ, root=root, now=now)
    return (str(_DEFAULT_CERT_PATH), str(_DEFAULT_KEY_PATH))


@contextmanager
def _default_tls_pair_lock() -> Iterator[None]:
    with (_DEFAULT_CERT_PATH.parent / _TLS_RENEW_LOCK_FILE_NAME).open("a+b") as handle:
        if sys.platform == "win32":
            handle.seek(0)
            msvcrt.locking(handle.fileno(), msvcrt.LK_LOCK, _TLS_RENEW_LOCK_WINDOWS_BYTES)
        else:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX)
        try:
            yield
        finally:
            if sys.platform == "win32":
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_UNLCK, _TLS_RENEW_LOCK_WINDOWS_BYTES)
            else:
                fcntl.flock(handle.fileno(), fcntl.LOCK_UN)


def _ensure_default_root(*, now: datetime) -> IssuedPair:
    """MetaList's root, made once. A phone trusts it once; replacing it means installing it on
    each phone again, so only a missing, unreadable or expiring one is replaced."""
    root_cert_path = _DEFAULT_CERT_PATH.parent / ROOT_CERT_FILE_NAME
    root_key_path = _DEFAULT_CERT_PATH.parent / ROOT_KEY_FILE_NAME
    loaded = _load_own_pair(cert_path=root_cert_path, key_path=root_key_path)
    reason: str | None
    if isinstance(loaded, str):
        reason = loaded
    else:
        reason = root_replace_reason(loaded, now=now)
    if reason is None:
        assert isinstance(loaded, IssuedPair)
        return loaded
    root = make_root(computer_name=multicast_dns_name().removesuffix(".local"), now=now)
    _write_own_pair(cert_path=root_cert_path, key_path=root_key_path, pair=root)
    print(
        f"Made MetaList's root certificate ({reason}), valid until {root.certificate.not_valid_after_utc:%Y-%m-%d}: "
        f"{root_cert_path}. A phone trusts it once (docs/ui/phone.md)."
    )
    return root


def _ensure_default_server_certificate(*, environ: Mapping[str, str], root: IssuedPair, now: datetime) -> None:
    """The vaults' certificate, signed by the root. Replacing it asks nothing of a phone that
    trusts the root, so it is made anew whenever it lacks a name or address this computer has."""
    wanted_names = server_names(host_names=own_host_names(), network_address=_detect_lan_ip(environ=environ))
    loaded = _load_own_pair(cert_path=_DEFAULT_CERT_PATH, key_path=_DEFAULT_KEY_PATH)
    reason: str | None
    if isinstance(loaded, str):
        reason = loaded
    else:
        reason = server_replace_reason(loaded, root=root.certificate, wanted_names=wanted_names, now=now)
    if reason is None:
        return
    server = make_server_certificate(root=root, names=wanted_names, now=now)
    _write_own_pair(cert_path=_DEFAULT_CERT_PATH, key_path=_DEFAULT_KEY_PATH, pair=server)
    print(
        f"Generated default TLS certificate ({reason}), valid until {server.certificate.not_valid_after_utc:%Y-%m-%d}: "
        f"cert={_DEFAULT_CERT_PATH} key={_DEFAULT_KEY_PATH}"
    )


def _load_own_pair(*, cert_path: Path, key_path: Path) -> IssuedPair | str:
    """A certificate and key MetaList made, or why they can't serve. MetaList made these files and
    nothing else uses them: an unreadable one is replaced."""
    if not cert_path.is_file() or not key_path.is_file():
        return "none yet"
    certificate_capture = CapturedExceptionContext(ValueError, boundary="app/server_runtime.py:_load_own_pair:certificate_capture")
    certificate_bytes = cert_path.read_bytes()
    certificate: x509.Certificate | None = None
    with certificate_capture:
        certificate = x509.load_pem_x509_certificate(certificate_bytes)
    if certificate_capture.captured_exception is not None:
        return "certificate unreadable"
    key_capture = CapturedExceptionContext(ValueError, boundary="app/server_runtime.py:_load_own_pair:key_capture")
    key_bytes = key_path.read_bytes()
    private_key: PrivateKeyTypes | None = None
    with key_capture:
        private_key = serialization.load_pem_private_key(key_bytes, password=None)
    if key_capture.captured_exception is not None:
        return "key unreadable"
    assert certificate is not None
    if not isinstance(private_key, rsa.RSAPrivateKey):
        return "key is not the RSA kind MetaList makes"
    if not key_matches(certificate, private_key):
        return "key does not match the certificate"
    return IssuedPair(certificate=certificate, private_key=private_key)


def _write_own_pair(*, cert_path: Path, key_path: Path, pair: IssuedPair) -> None:
    """The key is created readable by its owner only, before anything is written to it."""
    key_descriptor = os.open(key_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, _TLS_KEY_FILE_MODE)
    with os.fdopen(key_descriptor, "wb") as key_file:
        key_file.write(private_key_pem(pair.private_key))
    os.chmod(key_path, _TLS_KEY_FILE_MODE)
    cert_path.write_bytes(certificate_pem(pair.certificate))
    os.chmod(cert_path, _TLS_CERT_FILE_MODE)


def default_root_certificate_der(*, environ: Mapping[str, str]) -> bytes | None:
    """MetaList's root as a phone installs it (DER), or None where the vaults don't use MetaList's
    own certificate (files the operator named, a proxy that ends TLS, none made)."""
    if ensure_default_tls_pair_applies(environ=environ) is False:
        return None
    root_cert_path = _DEFAULT_CERT_PATH.parent / ROOT_CERT_FILE_NAME
    if not root_cert_path.is_file():
        return None
    return x509.load_pem_x509_certificate(root_cert_path.read_bytes()).public_bytes(serialization.Encoding.DER)


def _resolve_tls_pair(*, environ: Mapping[str, str]) -> tuple[str | None, str | None]:
    cert_env_value = _read_optional_text(environ=environ, name="METALIST_SSL_CERTFILE")
    key_env_value = _read_optional_text(environ=environ, name="METALIST_SSL_KEYFILE")
    if cert_env_value is None:
        cert_env_value = _read_optional_text(environ=environ, name="METALIST_TLS_CERT")
    if key_env_value is None:
        key_env_value = _read_optional_text(environ=environ, name="METALIST_TLS_KEY")

    if (cert_env_value is None) != (key_env_value is None):
        raise RuntimeError(
            "METALIST_SSL_CERTFILE/METALIST_TLS_CERT and "
            "METALIST_SSL_KEYFILE/METALIST_TLS_KEY must be set together",
        )

    if cert_env_value is not None and key_env_value is not None:
        return (
            _resolve_existing_file(
                path_text=cert_env_value,
                env_name="METALIST_SSL_CERTFILE/METALIST_TLS_CERT",
            ),
            _resolve_existing_file(
                path_text=key_env_value,
                env_name="METALIST_SSL_KEYFILE/METALIST_TLS_KEY",
            ),
        )

    # MetaList's own certificate is for a vault reached directly. Hosted, the proxy ends TLS, and
    # a pair left in the data folder is not used; a certificate the operator names above still is.
    is_hosted = resolve_deployment_profile(environ=environ) == HOSTED_DEPLOYMENT
    if not is_hosted and _DEFAULT_CERT_PATH.is_file() and _DEFAULT_KEY_PATH.is_file():
        return (str(_DEFAULT_CERT_PATH), str(_DEFAULT_KEY_PATH))
    return (None, None)


def _resolve_https_port(*, environ: Mapping[str, str], ssl_certfile: str | None) -> int | None:
    https_port = _read_optional_int(environ=environ, name="METALIST_HTTPS_PORT")
    if https_port is not None:
        return https_port
    if ssl_certfile is not None:
        return _DEFAULT_HTTPS_PORT
    return None


def resolve_main_server_config(*, environ: Mapping[str, str]) -> MainServerConfig:
    ssl_certfile, ssl_keyfile = _resolve_tls_pair(environ=environ)

    # The address that reaches a vault on this computer, whether or not it is shared; a vault's
    # server listens where resolve_vault_bind_host chose (main.py).
    host = LOOPBACK_BIND_HOST
    port = _read_int(environ=environ, name="METALIST_PORT", fallback=_DEFAULT_HTTP_PORT)
    https_port = _resolve_https_port(environ=environ, ssl_certfile=ssl_certfile)
    proxy_headers = _read_flag(environ=environ, name="METALIST_PROXY_HEADERS", fallback=True)
    forwarded_allow_ips = _read_text(
        environ=environ,
        name="METALIST_FORWARDED_ALLOW_IPS",
        fallback="127.0.0.1,::1",
    )
    if https_port is not None and ssl_certfile is None:
        raise RuntimeError(
            "METALIST_HTTPS_PORT requires TLS certs via "
            "METALIST_SSL_CERTFILE/METALIST_TLS_CERT or ~/MetaList/certs/metalist-cert.pem",
        )
    if https_port is not None and https_port == port:
        raise RuntimeError("METALIST_HTTPS_PORT must differ from METALIST_PORT")

    return MainServerConfig(
        host=host,
        port=port,
        https_port=https_port,
        proxy_headers=proxy_headers,
        forwarded_allow_ips=forwarded_allow_ips,
        ssl_certfile=ssl_certfile,
        ssl_keyfile=ssl_keyfile,
    )


def resolve_https_redirect_url(
    *,
    environ: Mapping[str, str],
    request_scheme: str,
    request_host: str | None,
    request_path: str,
    request_query: str,
) -> str | None:
    ssl_certfile, _ = _resolve_tls_pair(environ=environ)
    https_port = _resolve_https_port(environ=environ, ssl_certfile=ssl_certfile)
    if https_port is None:
        return None

    scheme = request_scheme.strip().lower()
    if scheme == "":
        raise RuntimeError("request_scheme must not be empty")
    if scheme not in {"http", "https"}:
        raise RuntimeError(f"Unsupported request scheme: {request_scheme!r}")
    if scheme != "http":
        return None
    if request_host is None or request_host.strip() == "":
        raise RuntimeError("request_host must not be empty when HTTPS redirect is enabled")
    if _is_loopback_host(host=request_host):
        return None
    # A phone fetches MetaList's root over plain HTTP: over HTTPS it would first be refused the
    # certificate the root is there to vouch for.
    if request_path == ROOT_CERTIFICATE_DOWNLOAD_PATH:
        return None

    formatted_host = _format_host_for_url(host=request_host.strip())
    query_suffix = ""
    if request_query != "":
        query_suffix = f"?{request_query}"
    return f"https://{formatted_host}:{https_port}{request_path}{query_suffix}"
