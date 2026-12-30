"""A read-only vault (a lapsed hosted account's) refuses every change at the server
(docs/future-plans/hosted-account-states.md §3, invariant 3)."""

from __future__ import annotations

import asyncio
import os
from pathlib import Path
import subprocess
import sys

import pytest

from app.api.transactions import transactional_route, works_in_read_only_vault
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME
from app.models.database import SafeSession
from app.services.agent.inference import InferenceProviderError
from app.services.agent.tagging_run import TaggingRun
from app.services.input_errors import InputRejected
from app.services.vault_access import (
    ACCESS_VARIABLE_NAME,
    ACCOUNT_ADDRESS_VARIABLE_NAME,
    READ_ONLY_REFUSAL,
    VaultReadOnly,
    refuse_change_when_read_only,
)
from app.usecases.bulk_tag_proposals import apply_bulk_proposals

# The transactional routes a read-only vault still answers. Every other one is refused. Adding
# a route here is deciding it changes nothing a lapsed account may not change: it reads, keeps
# what a view shows, signs in or out, changes the password or a setting, or asks the AI.
OPEN_IN_A_READ_ONLY_VAULT = sorted([
    # Signing in and out, the password, settings.
    "POST /api2/auth/login", "POST /api2/auth/login/key", "POST /api2/auth/logout", "POST /api2/auth/session",
    "POST /api2/auth/hydrate",
    "POST /api2/auth/settings/password/create", "POST /api2/auth/settings/password/create/key",
    "PUT /api2/auth/settings/password/change", "PUT /api2/auth/settings/password/change/key",
    "PUT /api2/auth/settings/session-timeout",
    "PUT /api2/auth/client-state/preferences", "PUT /api2/auth/client-state/command-palette-usage",
    # Reading: the view, searching, suggestions, previews.
    "POST /api2/notes/view", "POST /api2/notes/find", "POST /api2/notes/find/file-snippet",
    "GET /api2/notes/file-filter-kinds", "POST /api2/notes/dictation-paste",
    "POST /api2/notes/reference-suggestions", "POST /api2/notes/reference-lines",
    "POST /api2/notes/tag-suggestions", "POST /api2/notes/tag-details", "POST /api2/notes/search-tag-details",
    "POST /api2/notes/format-preview", "POST /api2/notes/prioritize-tag-suggestions",
    "POST /api2/notes/{note_id}/copy", "POST /api2/remote-images/registrations",
    # What a view shows: its search contexts, their search, order and filters, and the folds.
    "POST /api2/notes/tab-state/search", "POST /api2/notes/tab-state/shown", "POST /api2/notes/tab-state/move",
    "POST /api2/notes/tab-state/reference-page", "POST /api2/notes/tab-state/scroll",
    "POST /api2/notes/tab-state/sort-mode", "POST /api2/notes/tab-state/date-filter",
    "POST /api2/notes/tab-state/file-filter", "POST /api2/notes/tab-state/untagged-view",
    "POST /api2/notes/tab-state/search-context-for-search", "POST /api2/notes/tab-state/new-tab",
    "POST /api2/notes/tab-state/delete-tab",
    # Each change in it is refused inside unless its own route is listed here (test_note_changes.py).
    "POST /api2/notes/changes-view",
    # Every change it can carry has its own route in this list (context_changes.py).
    "POST /api2/notes/contexts-view",
    "POST /api2/notes/{note_id}/collapse", "POST /api2/notes/{note_id}/expand",
    "POST /api2/notes/set-collapsed-bulk", "POST /api2/notes/set-collapsed-in-context",
    "POST /api2/notes/{note_id}/set-collapsed-subtree",
    "POST /api2/virtual-folders/tree-shown", "POST /api2/virtual-folders/folder-context",
    # What MetaList keeps about use, and the titles and icons it fetches for links: no note changes.
    "POST /api2/notes/tag-interactions", "POST /api2/notes/tag-interactions/search-suggestion",
    "POST /api2/notes/tag-interactions/tab-selection", "DELETE /api2/notes/tag-interactions",
    "POST /api2/notes/link-titles/prefetch", "POST /api2/notes/link-titles/retry", "POST /api2/notes/link-titles/retry/stop",
    # The AI answers (the maintainer, 2026-12-03); what would change a note is refused inside.
    "POST /api2/ai/chat", "DELETE /api2/ai/session", "PUT /api2/ai/debug",
    "POST /api2/ai/messages/{message_id}/copy", "POST /api2/ai/menu-result", "POST /api2/ai/proposals/answer",
    "POST /api2/ai/cloud-privacy/preview", "POST /api2/ai/openai/cost/reset",
    "PUT /api2/ai/{provider}/credential", "POST /api2/ai/{provider}/credential/check", "DELETE /api2/ai/{provider}/credential",
    "POST /api2/ai/notes/{note_id}/tag-suggestions/availability",
    "POST /api2/ai/export-title", "POST /api2/ai/export-title/availability",
])

_REAL_APP_TIMEOUT_SECONDS = 60


@pytest.fixture
def read_only(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "hosted")
    monkeypatch.setenv(ACCESS_VARIABLE_NAME, "read-only")
    monkeypatch.setenv(ACCOUNT_ADDRESS_VARIABLE_NAME, "https://account.example/")


@pytest.fixture
def takes_changes(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "hosted")
    monkeypatch.setenv(ACCESS_VARIABLE_NAME, "full")
    monkeypatch.setenv(ACCOUNT_ADDRESS_VARIABLE_NAME, "https://account.example/")


def test_the_refusal_is_a_polite_one_in_words(read_only: None) -> None:
    with pytest.raises(VaultReadOnly, match="read-only") as refused:
        refuse_change_when_read_only()
    assert isinstance(refused.value, InputRejected)
    assert str(refused.value) == READ_ONLY_REFUSAL


def test_a_vault_that_takes_changes_refuses_nothing(takes_changes: None) -> None:
    refuse_change_when_read_only()


def test_off_the_hosted_service_nothing_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv(DEPLOYMENT_VARIABLE_NAME, raising=False)
    monkeypatch.setenv(ACCESS_VARIABLE_NAME, "read-only")
    refuse_change_when_read_only()


def test_a_changing_route_is_refused_before_it_starts(read_only: None) -> None:
    ran: list[str] = []

    @transactional_route
    def change() -> None:
        ran.append("sync")

    @transactional_route
    async def change_later() -> None:
        ran.append("async")

    with pytest.raises(VaultReadOnly):
        change()
    with pytest.raises(VaultReadOnly):
        asyncio.run(change_later())
    assert ran == []


def test_a_route_marked_for_it_still_runs(read_only: None, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ran: list[str] = []

    @transactional_route
    @works_in_read_only_vault
    def keep_the_view() -> None:
        ran.append("sync")

    @transactional_route
    @works_in_read_only_vault
    async def keep_the_view_later() -> None:
        ran.append("async")

    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    SafeSession.use_memory_db()
    try:
        keep_the_view()
        asyncio.run(keep_the_view_later())
    finally:
        SafeSession.use_file_db()
    assert ran == ["sync", "async"]


def test_an_ai_tagging_run_is_refused_before_any_model_is_asked(read_only: None) -> None:
    run = TaggingRun.__new__(TaggingRun)
    with pytest.raises(InferenceProviderError, match="read-only"):
        run.validate_current()


def test_tag_proposals_are_not_applied_outside_a_route_either(read_only: None) -> None:
    with pytest.raises(VaultReadOnly):
        apply_bulk_proposals(changes={"a-note": ("tag", "")}, token="no-session")


def test_the_real_app_answers_exactly_these_changing_routes_when_read_only(tmp_path: Path) -> None:
    # The real app starts in its own process, as in test_route_transaction_audit.py.
    script = (
        "from app.api.transactions import changing_routes_open_in_read_only_vault\n"
        "from app.main import app\n"
        "print('\\n'.join(changing_routes_open_in_read_only_vault(app)))\n"
    )
    environment = dict(os.environ, METALIST_DATA_DIRECTORY=str(tmp_path), METALIST_ENVIRONMENT="production")
    result = subprocess.run(
        [sys.executable, "-c", script], env=environment, capture_output=True, encoding="utf-8",
        timeout=_REAL_APP_TIMEOUT_SECONDS,
    )
    assert result.returncode == 0, result.stderr[-3000:]
    still_open = [line for line in result.stdout.splitlines() if line.startswith(("GET ", "POST ", "PUT ", "DELETE ", "PATCH "))]
    assert still_open == OPEN_IN_A_READ_ONLY_VAULT
