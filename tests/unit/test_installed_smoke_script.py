from __future__ import annotations

import importlib.util
import json
from pathlib import Path
from types import SimpleNamespace

import pytest


_SCRIPT_PATH = Path(__file__).resolve().parents[2] / "scripts" / "smoke_installed_package.py"
_SCRIPT_SPEC = importlib.util.spec_from_file_location("installed_smoke_script", _SCRIPT_PATH)
assert _SCRIPT_SPEC is not None and _SCRIPT_SPEC.loader is not None
smoke = importlib.util.module_from_spec(_SCRIPT_SPEC)
_SCRIPT_SPEC.loader.exec_module(smoke)


@pytest.mark.parametrize("platform_name", ["posix", "nt"])
def test_smoke_cleanup_selects_only_exact_owned_namespace_processes(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    platform_name: str,
) -> None:
    executable = tmp_path / "Données environment" / "metalist"
    namespace = "release-smoke-random-first"
    commands = [
        (111, f'"{executable}" --namespace {namespace} --port 12345'),
        (222, f'"{tmp_path / "unrelated"}" --namespace {namespace} --port 12345'),
        (333, f'"{executable}" --namespace different --port 12345'),
        (444, f'"{executable}" --namespace {namespace}-other --port 12345'),
    ]
    if platform_name == "nt":
        output = json.dumps([{"ProcessId": pid, "CommandLine": command} for pid, command in commands])
    else:
        output = "\n".join(f"{pid} {command}" for pid, command in commands)
    monkeypatch.setattr(smoke, "os", SimpleNamespace(name=platform_name))
    monkeypatch.setattr(smoke.shutil, "which", lambda name: name)
    monkeypatch.setattr(smoke.subprocess, "run", lambda *args, **kwargs: SimpleNamespace(stdout=output))

    assert smoke._namespace_processes(executable=executable, profiles=[(namespace, 12345, 12346)]) == {111}


def test_smoke_cleanup_does_not_terminate_unowned_processes(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    probes = iter([{111}, set()])
    monkeypatch.setattr(smoke, "_namespace_processes", lambda **kwargs: next(probes))
    terminated = []
    monkeypatch.setattr(smoke.os, "kill", lambda pid, signal: terminated.append(pid))

    smoke._stop_namespace_children(executable=tmp_path / "metalist", profiles=[("unique-smoke", 12345, 12346)])

    assert terminated == [111]


def _refuse_termination(pid, signal):
    raise PermissionError(13, "Access is denied")


def test_smoke_cleanup_on_windows_accepts_a_process_already_exiting(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Seen on the Windows release run: the process was exiting after the update's restart.
    probes = iter([{111}, set()])
    monkeypatch.setattr(smoke, "_namespace_processes", lambda **kwargs: next(probes))
    monkeypatch.setattr(smoke.os, "name", "nt")
    monkeypatch.setattr(smoke.os, "kill", _refuse_termination)

    smoke._stop_namespace_children(executable=tmp_path / "metalist", profiles=[("unique-smoke", 12345, 12346)])


def test_smoke_cleanup_on_windows_still_fails_when_the_process_does_not_stop(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(smoke, "_namespace_processes", lambda **kwargs: {111})
    monkeypatch.setattr(smoke.os, "name", "nt")
    monkeypatch.setattr(smoke.os, "kill", _refuse_termination)
    clock = iter(range(0, 1000, 5))
    monkeypatch.setattr(smoke, "time", SimpleNamespace(monotonic=lambda: next(clock), sleep=lambda seconds: None))

    with pytest.raises(RuntimeError, match="did not stop"):
        smoke._stop_namespace_children(executable=tmp_path / "metalist", profiles=[("unique-smoke", 12345, 12346)])


def test_smoke_cleanup_elsewhere_does_not_hide_a_refused_termination(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(smoke, "_namespace_processes", lambda **kwargs: {111})
    monkeypatch.setattr(smoke.os, "name", "posix")
    monkeypatch.setattr(smoke.os, "kill", _refuse_termination)

    with pytest.raises(PermissionError):
        smoke._stop_namespace_children(executable=tmp_path / "metalist", profiles=[("unique-smoke", 12345, 12346)])


def test_failure_stack_dump_signals_only_owned_processes_with_registered_handler(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    logs_directory = tmp_path / "logs"
    logs_directory.mkdir()
    namespace = "unique-smoke"
    (logs_directory / f"{namespace}-server.log").write_text(
        "2026-11-11 10:00:00.000 | INFO     | pid=111 | diagnostics.enabled\n"
        "2026-11-11 10:00:00.000 | INFO     | pid=333 | diagnostics.enabled\n",
        encoding="utf-8",
    )
    fault_path = logs_directory / f"{namespace}-server.fault.log"
    fault_path.write_text("", encoding="utf-8")
    monkeypatch.setattr(smoke, "sys", SimpleNamespace(platform="darwin"))
    monkeypatch.setattr(smoke, "signal", SimpleNamespace(SIGUSR1=10))
    monkeypatch.setattr(smoke, "_namespace_processes", lambda **kwargs: {111, 222})
    signaled = []
    elapsed = [0.0]

    def advance_fault_writer(seconds: float) -> None:
        elapsed[0] += seconds
        if elapsed[0] >= 0.2:
            fault_path.write_text("blocked child stack\nCurrent thread: main startup", encoding="utf-8")

    monkeypatch.setattr(smoke, "time", SimpleNamespace(monotonic=lambda: elapsed[0], sleep=advance_fault_writer))

    def signal_owned_child(pid: int, signal_number: int) -> None:
        signaled.append((pid, signal_number))
        fault_path.write_text("blocked child stack", encoding="utf-8")

    monkeypatch.setattr(smoke.os, "kill", signal_owned_child)

    smoke._dump_failed_namespace_stacks(
        executable=tmp_path / "metalist", profiles=[(namespace, 12345, 12346)], data_directory=tmp_path,
    )

    assert signaled == [(111, 10)]
    assert "blocked child stack\nCurrent thread: main startup" in capsys.readouterr().out
    assert elapsed[0] >= 0.5


# The lowest port any supported system gives a socket that asked for none (Linux: 32768;
# Windows and macOS: 49152).
_LOWEST_PORT_A_SYSTEM_HANDS_OUT = 32768


def test_the_check_picks_ports_the_system_never_hands_out() -> None:
    """GitHub, Windows, 2026-11-29: the check took its ports from the system, which later gave one
    of them to another socket of MetaList's, and the vault meant to listen there could not start."""
    profiles = smoke._profiles_with_free_ports()

    ports = [port for _, http_port, https_port in profiles for port in (http_port, https_port)]
    assert len(set(ports)) == len(profiles) * smoke.PORTS_PER_PROFILE
    assert all(port < _LOWEST_PORT_A_SYSTEM_HANDS_OUT for port in ports), ports
    assert all(not smoke._answers_on(host="127.0.0.1", port=port) for port in ports)
