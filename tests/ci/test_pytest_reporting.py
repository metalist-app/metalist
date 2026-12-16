"""Only explicit platform requirements belong in the not-applicable count."""
from __future__ import annotations

import pytest


@pytest.mark.parametrize("reason, expected", [
    ("Requires PowerShell", "not applicable"),
    ("Windows only", "not applicable"),
    ("Requires a Windows console", "not applicable"),
    ("Linux ARM64 only", "not applicable"),
    ("All platforms except Linux ARM64", "not applicable"),
    ("POSIX only", "not applicable"),
    ("PowerShell command failed", "skipped"),
    ("Unrecognized reason", "skipped"),
])
def test_terminal_classification_preserves_the_underlying_result(pytestconfig, reason, expected):
    report = pytest.TestReport(
        nodeid="example.py::test_case", location=("example.py", 1, "test_case"),
        keywords={}, outcome="skipped", when="setup",
        longrepr=("example.py", 1, f"Skipped: {reason}"),
    )
    category, _, _ = pytestconfig.hook.pytest_report_teststatus(report=report, config=pytestconfig)
    assert category == expected
    assert report.skipped
    assert report.longrepr == ("example.py", 1, f"Skipped: {reason}")
