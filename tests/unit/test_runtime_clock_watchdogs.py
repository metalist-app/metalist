"""Deterministic zero-wait virtual clock tests for Python watchdogs and timers."""

from __future__ import annotations

import os
import sys

import pytest

from app.services import namespace_runtime_guard, shell_session_service
from app.services.runtime_clock import VirtualRuntimeClock


def test_virtual_runtime_clock_orders_due_callbacks_and_skips_cancelled() -> None:
    clock = VirtualRuntimeClock(start_monotonic=100.0)
    fired: list[tuple[str, float]] = []

    clock.schedule(delay_seconds=5.0, callback=lambda: fired.append(("late", clock.monotonic())), daemon=True)
    cancelled = clock.schedule(delay_seconds=2.0, callback=lambda: fired.append(("cancelled", clock.monotonic())), daemon=True)
    clock.schedule(delay_seconds=1.0, callback=lambda: fired.append(("early", clock.monotonic())), daemon=True)
    cancelled.cancel()

    assert clock.advance(3.0) == 1
    assert fired == [("early", 101.0)]
    assert clock.monotonic() == 103.0

    assert clock.advance(2.0) == 1
    assert fired == [("early", 101.0), ("late", 105.0)]
    assert clock.pending_count() == 0


def test_namespace_runtime_guard_with_virtual_clock_detects_disappearance_at_boundary(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    clock = VirtualRuntimeClock(start_monotonic=0.0)
    checks: list[float] = []
    outcomes = iter([True, True, False])

    def fake_inspect(*, namespace: str) -> namespace_runtime_guard.NamespaceRuntimeLegitimacy:
        del namespace
        checks.append(clock.monotonic())
        legitimate = next(outcomes)
        reason = ""
        if not legitimate:
            reason = "Vault disappeared"
        return namespace_runtime_guard.NamespaceRuntimeLegitimacy(
            is_legitimate=legitimate,
            failure_reason=reason,
        )

    terminated: list[float] = []
    monkeypatch.setattr(namespace_runtime_guard, "inspect_namespace_runtime_legitimacy", fake_inspect)

    passed = namespace_runtime_guard.run_watchdog_with_clock(
        namespace="work",
        interval_seconds=5.0,
        clock=clock,
        on_failure=lambda: terminated.append(clock.monotonic()),
        max_checks=10,
    )

    assert passed is False
    assert checks == [5.0, 10.0, 15.0]
    assert terminated == [15.0]


@pytest.mark.skipif(os.name == "nt", reason="POSIX subprocess shell session lifecycle")
def test_shell_session_expiration_and_duration_under_virtual_clock(monkeypatch: pytest.MonkeyPatch) -> None:
    clock = VirtualRuntimeClock(start_monotonic=1000.0)
    monkeypatch.setattr(
        shell_session_service,
        "_resolve_shell_command",
        lambda **kwargs: [sys.executable, "-c", "print('virtual output')"],
    )
    service = shell_session_service.ShellSessionService.with_clock(clock)
    try:
        started = service.start_run(note_id="note", script_text="fixture", timeout_seconds=5)
        run_id = str(started["runId"])
        record = service._runs[run_id]
        assert record.monitor_thread is not None
        record.monitor_thread.join(timeout=3)

        assert clock.advance(shell_session_service._COMPLETED_RETENTION_SECONDS - 1.0) == 0
        assert service.get_snapshot(note_id="note", run_id=run_id)["status"] == "success"

        assert clock.advance(1.0) == 1
        with pytest.raises(shell_session_service.ShellRunNotFound):
            service.get_snapshot(note_id="note", run_id=run_id)
    finally:
        service.reset()
