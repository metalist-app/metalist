"""scripts/full_checks.py tests the Python versions the release matrix does."""

from __future__ import annotations

import ast
import subprocess
import tomllib
from pathlib import Path

import yaml

_SCRIPTS = Path(__file__).resolve().parents[2] / "scripts"


def _supported_pythons(script: str) -> tuple[str, ...]:
    tree = ast.parse((_SCRIPTS / script).read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and [target.id for target in node.targets if isinstance(target, ast.Name)] == ["SUPPORTED_PYTHONS"]:
            return ast.literal_eval(node.value)
    raise AssertionError(f"{script} defines no SUPPORTED_PYTHONS")


def test_the_full_checks_run_the_release_matrix_pythons() -> None:
    assert _supported_pythons("full_checks.py") == _supported_pythons("release.py") == ("3.14",)


def test_python_version_is_consistent_from_development_through_publication() -> None:
    root = _SCRIPTS.parent
    project = tomllib.loads((root / "pyproject.toml").read_text(encoding="utf-8"))
    assert project["project"]["requires-python"] == ">=3.14,<3.15"
    assert project["tool"]["mypy"]["python_version"] == "3.14"
    assert (root / ".python-version").read_text().strip() == "3.14"
    assert "FROM python:3.14-" in (_SCRIPTS / "linux-ci/Dockerfile").read_text()
    workflows = root / ".github/workflows"
    for workflow in (*workflows.glob("*.yml"), *workflows.glob("*.yaml")):
        for job in yaml.safe_load(workflow.read_text(encoding="utf-8"))["jobs"].values():
            for step in job["steps"]:
                if "uses" in step and step["uses"].startswith("actions/setup-python@"):
                    assert step["with"]["python-version"] == "3.14", workflow


def _string_constant(script: str, name: str) -> str:
    tree = ast.parse((_SCRIPTS / script).read_text(encoding="utf-8"))
    for node in tree.body:
        if isinstance(node, ast.Assign) and [target.id for target in node.targets if isinstance(target, ast.Name)] == [name]:
            return ast.literal_eval(node.value)
    raise AssertionError(f"{script} defines no {name}")


def test_notes_dropped_in_the_inbox_do_not_count_as_uncommitted(tmp_path: Path) -> None:
    # The maintainer drops design notes into inbox/ at any time; they stopped the full
    # checks and the 0.25.0 release (2026-10-28). Anything else uncommitted still counts.
    pathspec = _string_constant("full_checks.py", "INBOX_PATHSPEC")
    assert pathspec == _string_constant("release.py", "INBOX_PATHSPEC")
    run = lambda *arguments: subprocess.run(("git", *arguments), cwd=tmp_path, capture_output=True, encoding="utf-8", check=True).stdout  # noqa: E731
    run("init", "-q")
    (tmp_path / "inbox").mkdir(parents=True)
    (tmp_path / "inbox" / "2026-10-28-note.md").write_text("# A note\n", encoding="utf-8")
    assert run("status", "--porcelain", "--", ".", pathspec) == ""
    (tmp_path / "stray.py").write_text("x = 1\n", encoding="utf-8")
    assert run("status", "--porcelain", "--", ".", pathspec) == "?? stray.py\n"
