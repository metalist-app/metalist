# First: the launch clock starts before every other import (app/launch_clock.py).
from app.launch_clock import seconds_since_launch
from functools import partial
import uvicorn
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass, replace
from datetime import datetime, timezone
import logging
import errno
import os
import signal
import shutil
import subprocess
import sys
import threading
import time
import ssl
from http.server import BaseHTTPRequestHandler
from http.server import ThreadingHTTPServer
from pathlib import Path
from socketserver import TCPServer

from app.https_proxy import BoundedProxyServer, make_proxy_handler
from app.security.trusted_proxies import TrustedProxies, is_trusted_proxy
from app.server_runtime import apply_main_cli_args_to_environ
from app.server_runtime import https_listener_trusted_proxies
from app.server_runtime import plain_listener_forwarded_allow_ips
from app.server_runtime import plain_listener_host
from app.server_runtime import CHOSEN_BIND_HOST_ENV_NAME
from app.server_runtime import current_network_address
from app.server_runtime import ensure_default_tls_pair
from app.server_runtime import is_vault_shared_on_network
from app.server_runtime import MainCliArgs
from app.server_runtime import prepare_database_runtime_path
from app.server_runtime import refuse_retired_host_setting
from app.server_runtime import resolve_backend_connect_host
from app.server_runtime import resolve_database_runtime_config
from app.server_runtime import resolve_local_browser_host
from app.server_runtime import resolve_main_server_config
from app.server_runtime import resolve_namespace_directory
from app.server_runtime import resolve_namespaces_directory
from app.server_runtime import resolve_vault_bind_host
from app.server_runtime import LOOPBACK_BIND_HOST
from app.server_runtime import resolve_test_mode
from app.server_runtime import save_namespace_launch_profile
from app.db.live_recovery import recover_pending_namespaces, vault_databases_in
from app.db.vault_lock import this_process_holds, wait_until_vault_is_free
from app.encryption_audit import audit_all_namespaces
from app.encryption_audit import EncryptionAuditReport
from app.startup_console import make_startup_console
from app.startup_console import print_audit_namespaces
from app.startup_console import print_check_passed
from app.startup_console import print_environment
from app.deployment_profile import HOSTED_DEPLOYMENT, PERSONAL_DEPLOYMENT, SELF_HOSTED_DEPLOYMENT, resolve_deployment_profile
from app.services.key_exchange_status import key_exchange_status, listener_uses_post_quantum, shared_vault_warning
from app.security.own_addresses import multicast_dns_name
from app.security.setup_code import pending_setup_code, setup_code_announcement
from app.startup_console import print_namespace_table
from app.startup_console import print_ready_in
from app.startup_console import print_report
from app.startup_console import print_shell_enabled
from app.startup_console import run_check
from app.startup_console import vault_urls
from app.startup_console import working
from app.startup_js_sanity import assert_startup_js_sanity
from app.startup_js_sanity import collect_startup_js_sanity_violations
from app.startup_js_sanity import discover_typescript_source_paths
from app.startup_sanity import assert_startup_sanity
from app.startup_sanity import collect_startup_sanity_violations
from app.startup_shockharness import shockharness_report_lines
from app.startup_environment import DEVELOPMENT_ENVIRONMENT
from app.startup_environment import resolve_startup_environment
from app.services.exception_capture import CapturedExceptionContext
from app.services.namespace_switcher import build_namespace_catalog
from app.services.namespace_switcher import NamespaceOpenResult
from app.services.namespace_switcher import ORCHESTRATED_CHILD_ENV_NAME
from app.db.upgrade_snapshot import EXIT_UPGRADE_NEEDS_SNAPSHOT, UpgradeNeedsSnapshot
from app.services.hosted_snapshot import drain_seconds, snapshot_before_upgrade
from app.db.version import (
    EXIT_VAULT_NEEDS_NEWER_METALIST, VaultNeedsNewerMetaList,
)
from app.services.namespace_switcher import open_or_launch_all_namespaces
from app.services.self_update import TRIM_SAFETY_BACKUPS_COMMAND
from app.services.self_update import schedule_self_update
from app.services.update_backups import namespace_database_paths
from app.version import __version__
from app.network_settings import retire_network_settings_file
from app.security.shell_execution import enable_shell_execution_for_launch
from app.security.shell_execution import is_shell_execution_enabled
from app.services.windows_process_control import find_listening_pids_for_port as find_windows_listening_pids_for_port
from app.services.windows_process_control import is_process_running as is_windows_process_running
from app.services.windows_process_control import stop_process as stop_windows_process

# A socket address starts with host and port; IPv6 adds flowinfo and scope_id after them.
_SOCKET_ADDRESS_HOST_AND_PORT_COUNT = 2


class _HttpsProxyServer(BoundedProxyServer):
    def server_bind(self) -> None:
        # The proxy needs its bound address, not a potentially blocking reverse DNS lookup.
        TCPServer.server_bind(self)
        self.server_name, self.server_port = self.server_address[:_SOCKET_ADDRESS_HOST_AND_PORT_COUNT]


@dataclass(frozen=True)
class _StartedHttpsProxy:
    server: _HttpsProxyServer
    thread: threading.Thread


_WAIT_POLL_INTERVAL_SECONDS = 0.25
_TERMINATE_GRACE_SECONDS = 5.0
_KILL_GRACE_SECONDS = 5.0
# A port of a process stopped just before (a namespace restart) is released by
# the OS a moment later: how long the HTTPS proxy waits for it before failing.
_PORT_RELEASE_WAIT_SECONDS = 10.0
_HIGHEST_PORT = 65535
_AUDIT_WARNING_BORDER_WIDTH = 96
_EXPLICIT_NAMESPACE_LAUNCH_ENV_NAMES = (
    "METALIST_NAMESPACE",
    "METALIST_PORT",
    "METALIST_HTTPS_PORT",
)
_FORWARDED_FOR = "x-forwarded-for"
_FORWARDED_PROTO = "x-forwarded-proto"
_HTTPS_SCHEME = "https"
_HTTPS_PROXY_STRIPPED_REQUEST_HEADERS = frozenset(
    {
        "connection",
        "forwarded",
        "keep-alive",
        "proxy-authenticate",
        "proxy-authorization",
        "te",
        "trailers",
        "transfer-encoding",
        "upgrade",
        "x-forwarded-for",
        "x-forwarded-host",
        "x-forwarded-proto",
    }
)


def _print_shell_execution_enabled_banner() -> None:
    print_shell_enabled(make_startup_console(environ=os.environ))


def _python_sanity_detail(repo_root: Path) -> str:
    paths, violations = collect_startup_sanity_violations(repo_root)
    if violations:
        # Prints the findings and raises (fail fast, as at any other startup).
        assert_startup_sanity(repo_root)
        raise RuntimeError("Python sanity checks found violations but did not fail")
    return f"{len(paths)} Python files"


def _js_sanity_detail(repo_root: Path) -> str:
    typescript_paths = discover_typescript_source_paths(repo_root)
    paths, violations = collect_startup_js_sanity_violations(repo_root)
    if typescript_paths or violations:
        assert_startup_js_sanity(repo_root)
        raise RuntimeError("JS sanity checks found violations but did not fail")
    return f"{len(paths)} JS/JSX files"


def _run_startup_sanity_gates(*, repo_root: Path) -> None:
    startup_environment = resolve_startup_environment(
        repo_root=repo_root,
        environ=os.environ,
    )
    console = make_startup_console(environ=os.environ)
    print_environment(
        console, version=__version__, environment=startup_environment,
        deployment=resolve_deployment_profile(environ=os.environ),
    )
    if startup_environment != DEVELOPMENT_ENVIRONMENT:
        return

    run_check(console, label="Python sanity checks", check=lambda: _python_sanity_detail(repo_root))
    run_check(console, label="JS sanity checks", check=lambda: _js_sanity_detail(repo_root))
    # ShockHarness: an overview of its strict policy's findings, never a gate (docs/testing/harness.md).
    with working(console, "ShockHarness report"):
        headline, lines = shockharness_report_lines(repo_root)
    print_report(console, label="ShockHarness report", detail=headline, lines=lines)


def _prepare_namespaces_for_startup(*, namespaces_directory: Path, repo_root: Path) -> None:
    """Finish any namespace operation a crash interrupted, then, in development only,
    audit the encrypted storage. A production install runs a version the release matrix
    already tested, so its restarts skip the audit (scripts/audit_encrypted_namespaces.py
    and metalist-audit-encryption still run it on demand)."""
    # On hosted, before anything here opens the vault: a vanished machine's lock may still be on it.
    for database_path in vault_databases_in(namespaces_directory):
        wait_until_vault_is_free(database_path, environ=os.environ)
    recover_pending_namespaces(namespaces_directory)
    startup_environment = resolve_startup_environment(repo_root=repo_root, environ=os.environ)
    if startup_environment == DEVELOPMENT_ENVIRONMENT:
        _run_startup_encryption_audit(namespaces_directory=namespaces_directory)


def _run_startup_encryption_audit(
    *,
    namespaces_directory: Path,
) -> EncryptionAuditReport:
    console = make_startup_console(environ=os.environ)
    with working(console, "Encrypted vault audit"):
        report = audit_all_namespaces(namespaces_directory=namespaces_directory)
    if report.passed:
        # Nothing was checked without an encrypted namespace: no line at all.
        if report.encrypted_namespace_count == 0:
            return report
        print_check_passed(
            console,
            label="Encrypted vault audit",
            detail=f"{report.checked_payload_count:,} payloads checked",
        )
        print_audit_namespaces(console, statuses=report.namespace_statuses())
        return report

    rendered_report = report.render_text()

    warning_border = "!" * _AUDIT_WARNING_BORDER_WIDTH
    if report.startup_allowed:
        print(warning_border, file=sys.stderr, flush=True)
        print(
            "!!! ENCRYPTION AUDIT: AUTHENTICATED DATABASE MIGRATION REQUIRED !!!",
            file=sys.stderr,
            flush=True,
        )
        print(
            "MetaList will continue only so the known password-dependent migration can run.",
            file=sys.stderr,
            flush=True,
        )
        print(rendered_report, file=sys.stderr, flush=True)
        print(warning_border, file=sys.stderr, flush=True)
        return report

    print(warning_border, file=sys.stderr, flush=True)
    print(
        "!!! ENCRYPTION AUDIT FATAL: PLAINTEXT OR INVALID ENCRYPTION STORAGE DETECTED !!!",
        file=sys.stderr,
        flush=True,
    )
    print(
        "MetaList refuses to start because the findings are not an allowlisted migration state.",
        file=sys.stderr,
        flush=True,
    )
    print(rendered_report, file=sys.stderr, flush=True)
    print(warning_border, file=sys.stderr, flush=True)
    raise RuntimeError(f"Encrypted vault audit failed:\n{rendered_report}")


class FilterCheckUpdates(logging.Filter):
    NOISY_PATTERNS = (
        'POST /api/notes/acquire-lock',
        'POST /api2/notes/acquire-lock',
        'POST /api2/notes/release-lock',
        'GET /api/auth/sessions',
        'GET /api2/auth/status',
    )

    def filter(self, record):
        message = record.getMessage()
        return not any(pattern in message for pattern in self.NOISY_PATTERNS)


def _resolve_current_entrypoint() -> str | None:
    raw_value = sys.argv[0].strip()
    if raw_value == "":
        return None
    if os.path.sep in raw_value:
        return os.path.abspath(raw_value)
    if os.path.altsep is not None and os.path.altsep in raw_value:
        return os.path.abspath(raw_value)
    resolved = shutil.which(raw_value)
    if resolved is None:
        return None
    return resolved


def _record_self_executable_for_namespace_launch() -> None:
    entrypoint = _resolve_current_entrypoint()
    if entrypoint is None:
        return
    os.environ["METALIST_SELF_EXECUTABLE"] = entrypoint


def _is_source_main_entrypoint() -> bool:
    entrypoint = _resolve_current_entrypoint()
    if entrypoint is None:
        return False
    return os.path.basename(entrypoint) == "main.py"


def _should_open_or_launch_all_namespaces(
    *,
    original_environ: dict[str, str],
    cli_args: MainCliArgs,
) -> bool:
    if cli_args.test_mode:
        return False
    if cli_args.namespace_requested:
        return False
    if cli_args.port is not None or cli_args.https_port is not None:
        return False
    if not _is_source_main_entrypoint():
        return False
    return not any(name in original_environ for name in _EXPLICIT_NAMESPACE_LAUNCH_ENV_NAMES)


def _should_bootstrap_all_namespaces_without_cli_parse(
    *,
    argv: list[str],
    original_environ: dict[str, str],
) -> bool:
    if argv not in ([], ["--enable-shell"]):
        return False
    if "TEST_MODE" in original_environ and original_environ["TEST_MODE"] == "1":
        return False
    return not any(name in original_environ for name in _EXPLICIT_NAMESPACE_LAUNCH_ENV_NAMES)


def _read_prompted_port(*, namespace: str, service: str, suggested_port: object) -> int:
    if not isinstance(suggested_port, int):
        raise RuntimeError(f"Namespace {namespace} missing suggested {service} port")
    raw_value = input(f"{namespace} {service} port [{suggested_port}]: ")
    value = raw_value.strip()
    if value == "":
        return suggested_port
    if not value.isdigit():
        raise RuntimeError(f"{namespace} {service} port must be numeric, got: {value!r}")
    port = int(value)
    if not 0 < port <= _HIGHEST_PORT:
        raise RuntimeError(f"{namespace} {service} port must be between 1 and 65535, got: {port}")
    return port


def _read_prompted_https_port(*, namespace: str, suggested_port: object) -> int | None:
    if suggested_port is None:
        return None
    return _read_prompted_port(
        namespace=namespace,
        service="HTTPS",
        suggested_port=suggested_port,
    )


def _prompt_for_missing_namespace_launch_profile(*, entry: dict[str, object]) -> None:
    namespace = entry["namespace"]
    if not isinstance(namespace, str) or namespace == "":
        raise RuntimeError("Namespace catalog entry missing namespace")
    raw_profile = entry["default_profile"]
    if not isinstance(raw_profile, dict):
        raise RuntimeError(f"Namespace {namespace} missing default profile")
    print(f"Vault {namespace} has no saved launch profile. Enter ports or press Return for suggestions.")
    port = _read_prompted_port(
        namespace=namespace,
        service="HTTP",
        suggested_port=raw_profile["port"],
    )
    https_port = _read_prompted_https_port(
        namespace=namespace,
        suggested_port=raw_profile["https_port"],
    )
    save_namespace_launch_profile(
        namespace=namespace,
        port=port,
        https_port=https_port,
        mcp_port=None,
    )


def _save_suggested_launch_profile(*, entry: dict[str, object]) -> None:
    namespace = entry["namespace"]
    if not isinstance(namespace, str) or namespace == "":
        raise RuntimeError("Namespace catalog entry missing namespace")
    raw_profile = entry["default_profile"]
    if not isinstance(raw_profile, dict):
        raise RuntimeError(f"Namespace {namespace} missing default profile")
    port = raw_profile["port"]
    https_port = raw_profile["https_port"]
    if not isinstance(port, int):
        raise RuntimeError(f"Namespace {namespace} missing suggested HTTP port")
    if https_port is not None and not isinstance(https_port, int):
        raise RuntimeError(f"Namespace {namespace} has invalid suggested HTTPS port")
    print(f"Vault {namespace} has no saved launch profile. Saving suggested default ports.")
    save_namespace_launch_profile(
        namespace=namespace,
        port=port,
        https_port=https_port,
        mcp_port=None,
    )


def _prompt_for_missing_namespace_launch_profiles(*, environ: dict[str, str]) -> None:
    while True:
        catalog = build_namespace_catalog(environ=environ, current_namespace=None)
        raw_namespaces = catalog["namespaces"]
        if not isinstance(raw_namespaces, list):
            raise RuntimeError("Namespace catalog missing namespaces")
        missing_entry: dict[str, object] | None = None
        for raw_entry in raw_namespaces:
            if not isinstance(raw_entry, dict):
                raise RuntimeError("Namespace catalog entry must be an object")
            has_launch_profile = raw_entry["has_launch_profile"]
            if has_launch_profile is True:
                continue
            missing_entry = raw_entry
            break
        if missing_entry is None:
            return
        raw_namespace = missing_entry["namespace"]
        # A server outside `personal` may have no terminal (systemd, Docker): it never asks, it
        # saves the suggested ports (deployment-profiles.md §3 item 4), as for `default` anywhere.
        if raw_namespace == "default" or resolve_deployment_profile(environ=environ) != PERSONAL_DEPLOYMENT:
            _save_suggested_launch_profile(entry=missing_entry)
            continue
        _prompt_for_missing_namespace_launch_profile(entry=missing_entry)


def _bootstrap_default_namespace_if_empty(*, environ: dict[str, str]) -> None:
    ensure_default_tls_pair(environ=environ)
    catalog = build_namespace_catalog(environ=environ, current_namespace=None)
    raw_namespaces = catalog["namespaces"]
    if not isinstance(raw_namespaces, list):
        raise RuntimeError("Namespace catalog missing namespaces")
    if len(raw_namespaces) > 0:
        return
    raw_profile = catalog["new_namespace_profile"]
    if not isinstance(raw_profile, dict):
        raise RuntimeError("Empty namespace catalog missing suggested launch profile")
    port = raw_profile["port"]
    https_port = raw_profile["https_port"]
    if not isinstance(port, int):
        raise RuntimeError("Suggested default namespace profile missing HTTP port")
    if https_port is not None and not isinstance(https_port, int):
        raise RuntimeError("Suggested default namespace profile has invalid HTTPS port")
    print("No vaults found. Creating a fresh default vault.")
    save_namespace_launch_profile(
        namespace="default",
        port=port,
        https_port=https_port,
        mcp_port=None,
    )


def _print_namespace_bootstrap_results(
    *,
    environ: dict[str, str],
    launch_results: list[NamespaceOpenResult],
) -> None:
    main_server_config = resolve_main_server_config(environ=environ)
    browser_host = resolve_local_browser_host(host=main_server_config.host)
    # Where other devices open a shared vault: the computer's .local name, which stays the same
    # when the router hands out a new address, and its address now.
    network_name = multicast_dns_name()
    network_address = current_network_address(environ=environ)
    rows = []
    for result in launch_results:
        port = result.saved_profile.port
        assert port is not None, "a vault that was opened has a port"
        rows.append((
            result.namespace,
            result.action,
            vault_urls(
                local_host=browser_host, port=port, https_port=result.saved_profile.https_port,
                is_shared=is_vault_shared_on_network(environ=environ, namespace=result.namespace), network_name=network_name,
                network_address=network_address,
            ),
        ))
    console = make_startup_console(environ=os.environ)
    print_namespace_table(console, rows=rows)
    _print_waiting_setup_codes(environ=environ, namespaces=[result.namespace for result in launch_results])
    print_ready_in(console, seconds=seconds_since_launch())


def _print_waiting_setup_codes(*, environ: Mapping[str, str], namespaces: list[str]) -> None:
    """On a person's own server a vault without a password is given one only with its setup code
    (app/security/setup_code.py). Each vault's server wrote its code when it started, into its
    log; here it is printed where whoever started MetaList reads it."""
    if resolve_deployment_profile(environ=environ) != SELF_HOSTED_DEPLOYMENT:
        return
    for namespace in namespaces:
        vault_folder = resolve_namespace_directory(namespace=namespace)
        code = pending_setup_code(vault_folder)
        if code is not None:
            print(setup_code_announcement(vault_folder=vault_folder, code=code), flush=True)


def _read_process_state(*, pid: int) -> str | None:
    completed = subprocess.run(
        ["ps", "-o", "stat=", "-p", str(pid)],
        capture_output=True,
        check=False,
        text=True,
    )
    if completed.returncode != 0:
        return None
    process_state = completed.stdout.strip()
    if process_state == "":
        return None
    return process_state


def _is_process_running(*, pid: int) -> bool:
    if not isinstance(pid, int):
        raise TypeError(f"pid must be an int, got {type(pid)}")
    if pid <= 0:
        raise ValueError(f"pid must be positive, got: {pid}")
    if sys.platform == "win32":
        return is_windows_process_running(pid=pid)
    kill_capture = CapturedExceptionContext(ProcessLookupError, PermissionError, boundary='main.py:_is_process_running:kill_capture')
    with kill_capture:
        os.kill(pid, 0)
    if kill_capture.captured_exception is not None:
        if isinstance(kill_capture.captured_exception, ProcessLookupError):
            return False
        if isinstance(kill_capture.captured_exception, PermissionError):
            return True
        raise RuntimeError("Unexpected process-probe exception type")
    process_state = _read_process_state(pid=pid)
    if process_state is None:
        return True
    if process_state.startswith("Z"):
        return False
    return True


def _wait_for_process_exit(*, pid: int, timeout_seconds: float) -> bool:
    if not isinstance(timeout_seconds, float):
        raise TypeError(f"timeout_seconds must be a float, got {type(timeout_seconds)}")
    if timeout_seconds < 0.0:
        raise ValueError(f"timeout_seconds must be >= 0.0, got {timeout_seconds}")

    deadline = time.monotonic() + timeout_seconds
    while time.monotonic() < deadline:
        if not _is_process_running(pid=pid):
            return True
        time.sleep(_WAIT_POLL_INTERVAL_SECONDS)
    return not _is_process_running(pid=pid)


def _send_signal_if_running(*, pid: int, signal_number: int) -> None:
    if not _is_process_running(pid=pid):
        return
    signal_capture = CapturedExceptionContext(ProcessLookupError, boundary='main.py:_send_signal_if_running:signal_capture')
    with signal_capture:
        os.kill(pid, signal_number)
    if signal_capture.captured_exception is not None:
        return


def _stop_process(*, pid: int) -> None:
    if sys.platform == "win32":
        stop_windows_process(pid=pid)
        return
    if not _is_process_running(pid=pid):
        return

    _send_signal_if_running(pid=pid, signal_number=signal.SIGTERM)
    if _wait_for_process_exit(pid=pid, timeout_seconds=_TERMINATE_GRACE_SECONDS):
        return

    _send_signal_if_running(pid=pid, signal_number=signal.SIGKILL)
    if _wait_for_process_exit(pid=pid, timeout_seconds=_KILL_GRACE_SECONDS):
        return

    raise RuntimeError(f"Timed out waiting for process {pid} to exit")


def _find_listening_pids_for_port(*, port: int) -> list[int]:
    if not isinstance(port, int):
        raise TypeError(f"port must be an int, got {type(port)}")
    if port <= 0 or port > _HIGHEST_PORT:
        raise ValueError(f"port must be between 1 and 65535, got: {port}")
    if sys.platform == "win32":
        return find_windows_listening_pids_for_port(port=port)

    lsof_path = shutil.which("lsof")
    if lsof_path is None:
        raise RuntimeError("`lsof` is required to evict listeners from occupied ports")

    completed = subprocess.run(
        [lsof_path, "-nP", "-ti", f"tcp:{port}", "-sTCP:LISTEN"],
        capture_output=True,
        check=False,
        text=True,
    )
    if completed.returncode not in {0, 1}:
        error_text = completed.stderr.strip()
        raise RuntimeError(
            f"`lsof` failed while checking port {port}: exit={completed.returncode} stderr={error_text!r}"
        )
    stdout = completed.stdout.strip()
    if stdout == "":
        return []

    ordered_pids: list[int] = []
    seen_pids: set[int] = set()
    for raw_line in stdout.splitlines():
        raw_pid = raw_line.strip()
        if raw_pid == "":
            continue
        if not raw_pid.isdigit():
            raise RuntimeError(f"`lsof` returned a non-numeric pid for port {port}: {raw_pid!r}")
        pid = int(raw_pid)
        if pid <= 0:
            raise RuntimeError(f"`lsof` returned invalid pid for port {port}: {pid}")
        if pid in seen_pids:
            continue
        seen_pids.add(pid)
        ordered_pids.append(pid)
    return ordered_pids


def _evict_processes_listening_on_port(*, port: int) -> None:
    listener_pids = _find_listening_pids_for_port(port=port)
    if len(listener_pids) == 0:
        return

    current_pid = os.getpid()
    foreign_listener_pids: list[int] = []
    for pid in listener_pids:
        if pid == current_pid:
            raise RuntimeError(
                f"Port {port} is already held by the current MetaList process (pid {current_pid})"
            )
        foreign_listener_pids.append(pid)

    for pid in foreign_listener_pids:
        print(f"Port {port} is in use; terminating pid {pid}")
        _stop_process(pid=pid)


def _run_main_listener(
    *,
    app_object,
    host: str,
    port: int,
    proxy_headers: bool,
    forwarded_allow_ips: str,
    ssl_certfile: str | None,
    ssl_keyfile: str | None,
) -> None:
    _evict_processes_listening_on_port(port=port)
    uvicorn.run(
        app_object,
        host=host,
        port=port,
        reload=False,  # Disable auto-reload
        workers=1,  # Limit to a single worker
        proxy_headers=proxy_headers,
        forwarded_allow_ips=forwarded_allow_ips,
        ssl_certfile=ssl_certfile,
        ssl_keyfile=ssl_keyfile,
        access_log=False,
        # uvicorn's own handlers would print its records as they are: they reach the safe log instead.
        log_config=None,
        # Asked to stop, uvicorn takes no new request and waits for the ones running: on the hosted
        # service only so long, so the last snapshot is taken before the container is killed.
        timeout_graceful_shutdown=drain_seconds(environ=os.environ),
    )


def _build_https_proxy_forward_headers(
    *,
    incoming_headers: Iterable[tuple[str, str]],
    client_ip: str,
    trusted_proxies: TrustedProxies,
) -> dict[str, str]:
    """The request's headers as the plain listener gets them. What the caller says about where
    the request came from is dropped and written anew, naming the caller. A trusted proxy
    (app/security/trusted_proxies.py) is believed about the client before it: its
    X-Forwarded-For is kept, with the proxy's own address added after it, and its
    X-Forwarded-Proto is kept. So the web server, reading from the right past every trusted
    address, finds the real client."""
    if not isinstance(client_ip, str) or client_ip.strip() == "":
        raise TypeError("client_ip must be a non-empty string")

    is_trusted = is_trusted_proxy(trusted_proxies, client_ip)
    forwarded_headers: dict[str, str] = {}
    clients_before: list[str] = []
    scheme = _HTTPS_SCHEME
    for key, value in incoming_headers:
        if not isinstance(key, str) or key.strip() == "":
            raise TypeError("Incoming proxy header names must be non-empty strings")
        if not isinstance(value, str):
            raise TypeError("Incoming proxy header values must be strings")
        if is_trusted and key.casefold() == _FORWARDED_FOR and value.strip() != "":
            clients_before.append(value.strip())
        if is_trusted and key.casefold() == _FORWARDED_PROTO and value.strip() != "":
            scheme = value.strip()
        if key.casefold() in _HTTPS_PROXY_STRIPPED_REQUEST_HEADERS:
            continue
        forwarded_headers[key] = value

    forwarded_headers["X-Forwarded-For"] = ", ".join([*clients_before, client_ip])
    forwarded_headers["X-Forwarded-Proto"] = scheme
    return forwarded_headers


def _bind_https_proxy_server(*, host: str, https_port: int, handler_class):
    """Bind the proxy, waiting (bounded) for a port the OS has not released yet.

    Evicting a listener does not free its port the same instant: a namespace
    restart binds the port its old process held a moment ago. Any other bind
    failure, and the port still held at the deadline, fail at once.
    """
    deadline = time.monotonic() + _PORT_RELEASE_WAIT_SECONDS
    while True:
        bind_capture = CapturedExceptionContext(OSError, boundary='main.py:_bind_https_proxy_server:bind_capture')
        with bind_capture:
            return _HttpsProxyServer((host, https_port), handler_class)
        captured = bind_capture.captured_exception
        assert isinstance(captured, OSError)
        if captured.errno != errno.EADDRINUSE or time.monotonic() >= deadline:
            raise captured
        time.sleep(_WAIT_POLL_INTERVAL_SECONDS)


def _say_when_a_shared_vault_cannot_use_post_quantum(*, host: str, listener_context: ssl.SSLContext) -> None:
    """One line at start when other computers can reach this vault and its listener can't use
    post-quantum key exchange (post-quantum-key-exchange.md, section 3). Never a refusal. Not for
    a vault on this computer only, and not on the hosted service, whose proxy ends TLS."""
    if host == LOOPBACK_BIND_HOST or resolve_deployment_profile(environ=os.environ) == HOSTED_DEPLOYMENT:
        return
    if not listener_uses_post_quantum(listener_context):
        print(shared_vault_warning(key_exchange_status().openssl_version), flush=True)


def _start_https_proxy_server(
    *,
    host: str,
    https_port: int,
    backend_host: str,
    backend_port: int,
    ssl_certfile: str,
    ssl_keyfile: str,
    trusted_proxies: TrustedProxies,
) -> None:
    ProxyHandler = make_proxy_handler(
        backend_host=backend_host, backend_port=backend_port,
        forward_headers=partial(_build_https_proxy_forward_headers, trusted_proxies=trusted_proxies),
    )

    _evict_processes_listening_on_port(port=https_port)
    server = _bind_https_proxy_server(host=host, https_port=https_port, handler_class=ProxyHandler)
    server.daemon_threads = True
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain(certfile=ssl_certfile, keyfile=ssl_keyfile)
    server.socket = context.wrap_socket(server.socket, server_side=True, do_handshake_on_connect=False)
    _say_when_a_shared_vault_cannot_use_post_quantum(host=host, listener_context=context)

    def _run() -> None:
        server.serve_forever()

    link = f"https://{host}:{https_port}"
    print(f"MetaList HTTPS listener: {link}")
    thread = threading.Thread(target=_run, name="metalist-https-proxy", daemon=True)
    thread.start()
    return _StartedHttpsProxy(server=server, thread=thread)

def main(argv: list[str]) -> None:
    # Configure logging to filter noisy polling endpoints
    logging.getLogger("uvicorn.access").addFilter(FilterCheckUpdates())
    refuse_retired_host_setting(environ=os.environ)
    if not resolve_test_mode(environ=os.environ, argv=argv):
        retire_network_settings_file(environ=os.environ)
    _record_self_executable_for_namespace_launch()
    _run_startup_sanity_gates(repo_root=Path(__file__).resolve().parent)
    _prepare_namespaces_for_startup(
        namespaces_directory=resolve_namespaces_directory(), repo_root=Path(__file__).resolve().parent,
    )
    original_environ = dict(os.environ)
    if _should_bootstrap_all_namespaces_without_cli_parse(
        argv=argv,
        original_environ=original_environ,
    ):
        if argv == ["--enable-shell"]:
            enable_shell_execution_for_launch(environ=os.environ)
            _print_shell_execution_enabled_banner()
        _bootstrap_default_namespace_if_empty(environ=os.environ)
        _prompt_for_missing_namespace_launch_profiles(environ=os.environ)
        launch_results = open_or_launch_all_namespaces(environ=os.environ)
        _print_namespace_bootstrap_results(environ=os.environ, launch_results=launch_results)
        return
    cli_args = apply_main_cli_args_to_environ(argv=argv, environ=os.environ)
    if cli_args.shell_enabled:
        _print_shell_execution_enabled_banner()
    if _should_open_or_launch_all_namespaces(
        original_environ=original_environ,
        cli_args=cli_args,
    ):
        ensure_default_tls_pair(environ=os.environ)
        launch_results = open_or_launch_all_namespaces(environ=os.environ)
        _print_namespace_bootstrap_results(environ=os.environ, launch_results=launch_results)
        return
    _run_namespace_server_for_current_env(argv=argv)


def run_refusing_newer_vaults_plainly(run: Callable[[], None]) -> None:
    """Run an entry point (the `metalist` command, `python main.py`, a vault's server). A vault saved
    by a newer MetaList is an expected refusal: its message and its own exit status, which the
    launcher reports for a vault's server, not a traceback. So is a hosted vault that would
    upgrade with no confirmed snapshot of it (upgrade_snapshot.py): the hosted service reads its
    status."""
    needs_newer_capture = CapturedExceptionContext(VaultNeedsNewerMetaList, boundary='main.py:run_refusing_newer_vaults_plainly:needs_newer_capture')
    needs_snapshot_capture = CapturedExceptionContext(UpgradeNeedsSnapshot, boundary='main.py:run_refusing_newer_vaults_plainly:needs_snapshot_capture')
    with needs_newer_capture, needs_snapshot_capture:
        run()
    if needs_newer_capture.captured_exception is not None:
        print(needs_newer_capture.captured_exception, file=sys.stderr, flush=True)
        raise SystemExit(EXIT_VAULT_NEEDS_NEWER_METALIST)
    refusal = needs_snapshot_capture.captured_exception
    if refusal is not None:
        assert isinstance(refusal, UpgradeNeedsSnapshot)
        print(refusal, file=sys.stderr, flush=True)
        # This start writes the snapshot the hosted service waits for (hosted_snapshot.py).
        if refusal.database_path is not None:
            snapshot_id = snapshot_before_upgrade(
                database_path=refusal.database_path, environ=os.environ, now=datetime.now(timezone.utc),
            )
            print(f"Snapshot {snapshot_id} in the snapshot area holds the vault as it is.", file=sys.stderr, flush=True)
        raise SystemExit(EXIT_UPGRADE_NEEDS_SNAPSHOT)


def cli() -> None:
    """The `metalist` command."""
    run_refusing_newer_vaults_plainly(lambda: _run_command(sys.argv[1:]))


def _run_command(argv: list[str]) -> None:
    if ORCHESTRATED_CHILD_ENV_NAME in os.environ:
        orchestrated_child = os.environ[ORCHESTRATED_CHILD_ENV_NAME]
        if orchestrated_child != "1":
            raise RuntimeError(f"{ORCHESTRATED_CHILD_ENV_NAME} must be '1' when set")
        del os.environ[ORCHESTRATED_CHILD_ENV_NAME]
        run_orchestrated_namespace_server(argv)
        return
    if len(argv) != 0 and argv[0] == TRIM_SAFETY_BACKUPS_COMMAND:
        if argv != [TRIM_SAFETY_BACKUPS_COMMAND]:
            raise RuntimeError(f"Usage: metalist {TRIM_SAFETY_BACKUPS_COMMAND}")
        _trim_safety_backups_after_update(namespaces_directory=resolve_namespaces_directory())
        return
    if len(argv) != 0 and argv[0] == "update":
        if argv != ["update"]:
            raise RuntimeError("Usage: metalist update")
        metalist_executable = _resolve_current_entrypoint()
        if metalist_executable is None:
            raise RuntimeError("Could not resolve the installed MetaList executable")
        result = schedule_self_update(
            current_version=__version__,
            metalist_executable=metalist_executable,
            current_pid=os.getpid(),
            platform_name=sys.platform,
            environ=os.environ,
            expected_target_version=None,
        )
        print(result.message)
        return
    main(argv)


def _trim_safety_backups_after_update(*, namespaces_directory: Path) -> None:
    # Here, not at the top: the backup service reads app.config, which fixes the namespace.
    from app.services.backup_service import trim_safety_backups_for_database
    for database_path in namespace_database_paths(namespaces_directory.resolve()):
        removed = trim_safety_backups_for_database(database_path)
        if removed:
            print(f"Removed {len(removed)} older safety backup(s) of vault {database_path.parent.name}.", flush=True)


def run_orchestrated_namespace_server(argv: list[str]) -> None:
    logging.getLogger("uvicorn.access").addFilter(FilterCheckUpdates())
    apply_main_cli_args_to_environ(argv=argv, environ=os.environ)
    _run_namespace_server_for_current_env(argv=argv)


def _run_namespace_server_for_current_env(*, argv: list[str]) -> None:
    database_runtime_config = resolve_database_runtime_config(
        environ=os.environ,
        argv=argv,
    )
    if not database_runtime_config.test_mode:
        prepare_database_runtime_path(database_path=database_runtime_config.database_path)
        ensure_default_tls_pair(environ=os.environ)

    # Chosen at every start from the vault's own sharing choice, so a restart after it changed
    # listens anew; app.main reads it for its Host check.
    bind_host = resolve_vault_bind_host(environ=os.environ, namespace=database_runtime_config.namespace)
    os.environ[CHOSEN_BIND_HOST_ENV_NAME] = bind_host
    if not database_runtime_config.test_mode:
        # On hosted, before app.main starts the first thread that opens the vault (vault_lock.py).
        this_process_holds.hold(database_runtime_config.database_path, environ=os.environ)
    main_server_config = replace(resolve_main_server_config(environ=os.environ), host=bind_host)
    from app.main import app as metalist_app
    print(
        "MetaList resolved config: "
        f"namespace={database_runtime_config.namespace!r} "
        f"database={database_runtime_config.database_path.expanduser()} "
        f"host={main_server_config.host} "
        f"http_port={main_server_config.port} "
        f"https_port={main_server_config.https_port} "
        f"shell_enabled={is_shell_execution_enabled()} "
        f"ssl_certfile={main_server_config.ssl_certfile!r} "
        f"ssl_keyfile={main_server_config.ssl_keyfile!r}"
    )
    # On the hosted service with a certificate, on this computer alone (plain_listener_host).
    plain_host = plain_listener_host(
        environ=os.environ, bind_host=main_server_config.host, https_port=main_server_config.https_port,
    )
    if main_server_config.https_port is not None:
        assert main_server_config.ssl_certfile is not None
        assert main_server_config.ssl_keyfile is not None
        _start_https_proxy_server(
            host=main_server_config.host,
            https_port=main_server_config.https_port,
            backend_host=resolve_backend_connect_host(host=main_server_config.host),
            backend_port=main_server_config.port,
            ssl_certfile=main_server_config.ssl_certfile,
            ssl_keyfile=main_server_config.ssl_keyfile,
            trusted_proxies=https_listener_trusted_proxies(environ=os.environ),
        )
        print(
            f"MetaList HTTP listener: http://{plain_host}:{main_server_config.port}"
        )
    print(
        "MetaList local URL: "
        f"http://{resolve_local_browser_host(host=main_server_config.host)}:{main_server_config.port}"
    )
    _run_main_listener(
        app_object=metalist_app,
        host=plain_host,
        port=main_server_config.port,
        proxy_headers=main_server_config.proxy_headers,
        forwarded_allow_ips=plain_listener_forwarded_allow_ips(
            configured=main_server_config.forwarded_allow_ips, has_https_listener=main_server_config.https_port is not None,
        ),
        ssl_certfile=None,
        ssl_keyfile=None,
    )


if __name__ == "__main__":
    run_refusing_newer_vaults_plainly(lambda: main(sys.argv[1:]))
