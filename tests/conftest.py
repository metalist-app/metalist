"""Isolate application imports and subprocesses from personal namespace storage, and keep
tests away from the user's running MetaList servers."""

from collections import Counter
import os
import sys
import subprocess
from pathlib import Path
from tempfile import TemporaryDirectory

import pytest

for _key in tuple(os.environ):
    if _key.startswith('METALIST_') or _key in {'TEST_MODE', 'API_PREFIX', 'V1_API_PREFIX'}:
        del os.environ[_key]

_test_data = TemporaryDirectory(prefix='metalist-pytest-')
os.environ['METALIST_DATA_DIRECTORY'] = _test_data.name
# A vault's server tells the app where it listens (main.py); the tests' app listens on this computer.
os.environ['METALIST_CHOSEN_BIND_HOST'] = '127.0.0.1'

# The scripts that start a MetaList server. A test may start one only through a stand-in.
_METALIST_SERVER_SCRIPTS = frozenset({'main.py', 'serve_namespace.py'})
# Signal 0 only asks whether a process exists.
_EXISTENCE_PROBE = 0
_REAL_POPEN = subprocess.Popen
_REAL_KILL = os.kill
# Process groups are POSIX only: Windows has no os.killpg to guard (or to call).
_HAS_PROCESS_GROUPS = sys.platform != 'win32'


def pytest_unconfigure(config):
    _test_data.cleanup()


# Presentation only. Keep the original outcome for JUnit and other consumers.
_NOT_APPLICABLE = "not applicable"
_PLATFORM_REQUIREMENTS = frozenset({
    "Requires PowerShell", "Windows only", "Requires a Windows console",
    "Linux ARM64 only", "All platforms except Linux ARM64", "POSIX only",
})


def _requirement(report):
    _, _, reason = report.longrepr
    return reason.removeprefix("Skipped: ")


@pytest.hookimpl(tryfirst=True)
def pytest_report_teststatus(report):
    if not report.skipped or hasattr(report, "wasxfail") or not isinstance(report.longrepr, tuple):
        return None
    if _requirement(report) in _PLATFORM_REQUIREMENTS:
        return _NOT_APPLICABLE, "-", ("N/A", {"cyan": True})
    return None


def pytest_terminal_summary(terminalreporter):
    if _NOT_APPLICABLE in terminalreporter.stats:
        reasons = Counter(_requirement(report) for report in terminalreporter.stats[_NOT_APPLICABLE])
        breakdown = " · ".join(f"{reason} ({count})" for reason, count in sorted(reasons.items()))
        terminalreporter.write_line(f"Not applicable here — {breakdown}")


# Loaded only once a test has imported the app: importing it here would do so before a test
# sets what it needs first.
_SENSITIVE_CACHE_MODULE = 'app.security.sensitive_cache'


@pytest.fixture(autouse=True)
def _sensitive_caches_start_on():
    """Every test starts with the sensitive caches on, as a started MetaList has them. A
    lock, a logout or a failed request switches them off for the whole process
    (disable_and_clear_sensitive_caches), and a test that ends there left them off for the
    next one: test_sensitive_memo_refusals passed only when the tests before it happened to
    switch them back on (found 2026-12-13, running the suite in parallel)."""
    if _SENSITIVE_CACHE_MODULE in sys.modules:
        sys.modules[_SENSITIVE_CACHE_MODULE].enable_sensitive_caches()
    yield


@pytest.fixture(autouse=True)
def _no_real_metalist_servers(monkeypatch):
    """A test that forgets to stub process control must fail, not reach a real server:
    on 2026-10-19 the launch-all tests, left without their stubs by a refactor, stopped
    the user's running servers on ports 8000 and 8001 and started new ones. A test may
    signal only processes it started, and may not start a MetaList server. A test that
    stubs os.kill or subprocess.Popen itself replaces these guards. Real servers run only under
    a script of their own, with their own data folder and ports (scripts/kill_drill.py)."""
    started: set[int] = set()
    if _HAS_PROCESS_GROUPS:
        real_killpg = os.killpg

    class _GuardedPopen(_REAL_POPEN):
        def __init__(self, args, *popen_args, **popen_kwargs):
            words = [args]
            if isinstance(args, (list, tuple)):
                words = list(args)
            if any(Path(str(word)).name in _METALIST_SERVER_SCRIPTS for word in words):
                raise AssertionError(f'A unit test tried to start a MetaList server ({args}): stub the launch')
            super().__init__(args, *popen_args, **popen_kwargs)
            started.add(self.pid)

    def _guarded_kill(pid, signal_number):
        if signal_number != _EXISTENCE_PROBE and pid not in started:
            raise AssertionError(
                f'A unit test tried to signal process {pid}, which it did not start: stub the process '
                'control (a real MetaList server may be listening there)'
            )
        return _REAL_KILL(pid, signal_number)

    def _guarded_killpg(process_group, signal_number):
        if signal_number != _EXISTENCE_PROBE and process_group not in started:
            raise AssertionError(f'A unit test tried to signal process group {process_group}, which it did not start')
        return real_killpg(process_group, signal_number)

    monkeypatch.setattr(subprocess, 'Popen', _GuardedPopen)
    monkeypatch.setattr(os, 'kill', _guarded_kill)
    if _HAS_PROCESS_GROUPS:
        monkeypatch.setattr(os, 'killpg', _guarded_killpg)
