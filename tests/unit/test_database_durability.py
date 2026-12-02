"""A commit on the hosted service waits for storage, so an acknowledged save survives losing
the host (docs/ready-to-build/commit-and-shutdown-protocol.md §2.2, app/db/durability.py)."""

from __future__ import annotations

from pathlib import Path

import pytest

from app.db.durability import synchronous_pragma
from app.deployment_profile import DEPLOYMENT_PROFILES, DEPLOYMENT_VARIABLE_NAME, HOSTED_DEPLOYMENT

APP = Path(__file__).resolve().parents[2] / "app"


@pytest.mark.parametrize("profile", [name for name in DEPLOYMENT_PROFILES if name != HOSTED_DEPLOYMENT])
def test_away_from_the_hosted_service_commits_wait_as_they_always_did(profile: str) -> None:
    assert synchronous_pragma(environ={}) == "PRAGMA synchronous=NORMAL"
    assert synchronous_pragma(environ={DEPLOYMENT_VARIABLE_NAME: profile}) == "PRAGMA synchronous=NORMAL"


def test_on_the_hosted_service_every_commit_waits_for_storage() -> None:
    assert synchronous_pragma(environ={DEPLOYMENT_VARIABLE_NAME: HOSTED_DEPLOYMENT}) == "PRAGMA synchronous=FULL"


def test_every_notes_connection_asks_the_profile_how_long_to_wait() -> None:
    source = (APP / "models" / "database.py").read_text(encoding="utf-8")
    assert "conn.execute(synchronous_pragma(environ=os.environ))" in source
    assert "PRAGMA synchronous=NORMAL" not in source
