"""The two reads overlapping the hosted search stall must not open the notes database."""

from concurrent.futures import ThreadPoolExecutor
from contextvars import Context
from threading import Event
import json
import sqlite3

import pytest
from fastapi import FastAPI, Request
from fastapi.testclient import TestClient

from app.api.routes import auth, notes, virtual_folders
from app.db import live_recovery
from app.db.file_session import FileSession
from app.db.session import connect_reader
from app.deployment_profile import DEPLOYMENT_VARIABLE_NAME
from app.models.database import SafeSession
from app.services import applied_changes, request_history, safe_log, search_history
from app.services.ai_chat import AiChatSessionStore
from app.services.edit_locks import edit_locks
from app.services.tab_state import TabStateStore
from app.services.vault_access import ACCESS_VARIABLE_NAME, ACCOUNT_ADDRESS_VARIABLE_NAME

VIEW = "10000000-0000-4000-8000-0000000000e1"
CHANGE = "6f1c2a7e-4b1d-4c8a-9e2f-0a1b2c3d4e5f"
POLL = {"X-Metalist-Tab-Id": VIEW, "X-Metalist-Editing": ""}


@pytest.fixture
def vault(tmp_path, monkeypatch):
    monkeypatch.setattr(SafeSession, "_db_path", tmp_path / "notes.db")
    monkeypatch.setattr(SafeSession, "_use_memory", False)
    session = SafeSession()
    session.close()
    edit_locks.reset()
    monkeypatch.setattr(auth, "keep_tag_list_current", lambda: None)
    monkeypatch.setattr(auth, "load_client_preferences", lambda *, token: {})
    monkeypatch.setattr(auth.token_service, "verify_token", lambda token: token == "signed-in")
    yield
    edit_locks.reset()


def _folders():
    request = Request({"type": "http", "headers": [(b"authorization", b"Bearer signed-in")]})
    context = applied_changes.enter_request(CHANGE)
    try:
        return virtual_folders.list_virtual_folders(request, {"search": "", "isUntaggedView": False, "tabId": VIEW})
    finally:
        applied_changes.leave_request(context)


def test_an_open_stuck_in_the_recovery_check_cannot_stall_folder_and_poll_reads(vault, monkeypatch):
    # A full status request opens SQLite. Pause it where the recovery directory
    # is checked under the process lock, so any second open has to queue.
    checking = Event()
    release = Event()
    directory = live_recovery._directory

    def held_directory(path):
        checking.set()
        assert release.wait(10)
        return directory(path)

    monkeypatch.setattr(live_recovery, "_directory", held_directory)
    app = FastAPI()
    app.include_router(auth.router)
    signed = {"Authorization": "Bearer signed-in", "X-Metalist-Tab-Id": VIEW}
    with TestClient(app) as client, ThreadPoolExecutor(max_workers=3) as workers:
        full = workers.submit(client.get, "/auth/status", headers=signed)
        try:
            assert checking.wait(5)
            folder = workers.submit(_folders)
            poll = workers.submit(client.get, "/auth/status", headers={**signed, **POLL})
            assert folder.result(timeout=3)["chosenKind"] == "top"
            assert poll.result(timeout=3).json()["authenticated"]
            assert not full.done()
        finally:
            release.set()
        assert full.result().json()["authenticated"]


def test_folder_read_with_a_change_id_leaves_the_writer_for_scroll_and_switch(vault, monkeypatch):
    tabs = TabStateStore()
    monkeypatch.setattr(notes, "tab_state_store", tabs)
    first = tabs.snapshot(view_id=VIEW)["activeTabId"]
    second = tabs.create_tab(view_id=VIEW, copy_from_tab_id=first, copies_view=False, is_page=False)["newTabId"]
    tabs.show_tab(view_id=VIEW, tab_id=first)
    version = tabs.snapshot(view_id=VIEW)["version"]

    def unexpected_open():
        pytest.fail("read-only folder refresh opened SQLite")

    with monkeypatch.context() as patch:
        patch.setattr(SafeSession, "_create_connection", staticmethod(unexpected_open))
        assert _folders()["chosenKind"] == "top"
    saved = notes.update_tab_scroll({
        "tabId": first, "scrollY": 480, "anchorRootId": None, "scrollAnchor": None, "version": version,
    }, VIEW)
    assert saved["changed"]
    assert notes.show_tab({"tabId": second}, VIEW)["activeTabId"] == second
    assert notes.show_tab({"tabId": first}, VIEW)["tabs"][first]["scrollY"] == 480


def test_a_vault_not_read_yet_tells_nothing_of_its_chat(vault, monkeypatch):
    # Signed in, an older vault still upgrading: its conversation is read once it has.
    unread = AiChatSessionStore()
    unread.reset()
    monkeypatch.setattr(auth, "ai_chat_store", unread)
    app = FastAPI()
    app.include_router(auth.router)
    with TestClient(app) as client:
        poll = client.get("/auth/status", headers={"Authorization": "Bearer signed-in", **POLL})
    assert poll.status_code == 200
    assert "ai_chat" not in poll.json() and poll.json()["background_work"] == []


def test_only_signed_in_revision_polls_skip_database_open(vault, monkeypatch):
    app = FastAPI()
    app.include_router(auth.router)
    opened = []
    real_open = SafeSession._create_connection

    def record_open():
        opened.append("open")
        return real_open()

    monkeypatch.setattr(auth, "ai_chat_store", AiChatSessionStore())
    monkeypatch.setattr(SafeSession, "_create_connection", staticmethod(record_open))
    with TestClient(app) as client:
        signed = {"Authorization": "Bearer signed-in", "X-Metalist-Tab-Id": VIEW}
        poll = client.get("/auth/status", headers={**signed, **POLL})
        assert poll.status_code == 200
        assert opened == []
        full = client.get("/auth/status", headers=signed).json()
        assert opened == ["open"]
        keys = {"authenticated", "server_run_id", "vault_access", "link_title_revision", "first_page_revision",
                "notes_revision", "search_contexts_revision", "edit_locks_revision", "edit_lock", "sign_in_timed_out"}
        # The poll alone carries what an open view follows beside the notes; the login page's check doesn't.
        assert set(poll.json()) - keys == {"background_work", "ai_chat"}
        assert set(full) & {"background_work", "ai_chat"} == set()
        assert {key: poll.json()[key] for key in keys} == {key: full[key] for key in keys}
        assert full["authenticated"] and "database_user_version" in full
        expired = client.get("/auth/status", headers={**POLL, "Authorization": "Bearer expired"}).json()
        assert not expired["authenticated"] and "has_password" in expired
        assert set(expired) & {"background_work", "ai_chat"} == set(), "nothing of the vault's without a sign-in"
        assert opened == ["open", "open"]


@pytest.mark.parametrize("operation", ["expand-credit", "search-scroll"])
def test_existing_page_heartbeat_cannot_open_sqlite_beside_a_write(vault, monkeypatch, operation):
    # The 0.38 page already marks every workspace poll with the editing header.
    # Start it while the other request is opening its change-ID reader. A second
    # database open would contend for the same filesystem and recovery lock.
    tabs = TabStateStore()
    monkeypatch.setattr(notes, "tab_state_store", tabs)
    monkeypatch.setattr(auth, "tab_state_store", tabs)
    state = tabs.snapshot(view_id=VIEW)
    monkeypatch.setattr(notes.note_store, "has_note", lambda key: key == "example")
    monkeypatch.setattr(search_history.search_index, "list_raw_tag_terms_for_note", lambda key: {"example"})
    monkeypatch.setattr(search_history, "search_history_store", search_history.SearchHistoryStore())
    opening, resume = Event(), Event()
    original = live_recovery._directory

    def on_open(path):
        opening.set()
        assert resume.wait(10)
        return original(path)

    def save():
        context = applied_changes.enter_request(CHANGE)
        try:
            if operation == "expand-credit":
                request = Request({"type": "http", "headers": [(b"authorization", b"Bearer signed-in")]})
                return notes.tag_interactions(request, {"noteId": "example", "interactionType": "expand"})
            return notes.update_tab_scroll({
                "tabId": state["activeTabId"], "scrollY": 480, "anchorRootId": None,
                "scrollAnchor": None, "version": state["version"],
            }, VIEW)
        finally:
            applied_changes.leave_request(context)

    app = FastAPI()
    app.include_router(auth.router)
    headers = {"Authorization": "Bearer signed-in", "X-Metalist-Tab-Id": VIEW, "X-Metalist-Editing": ""}
    monkeypatch.setattr(live_recovery, "_directory", on_open)
    with TestClient(app) as client, ThreadPoolExecutor(max_workers=2) as workers:
        change = workers.submit(save)
        try:
            assert opening.wait(5)
            check = workers.submit(client.get, "/auth/status", headers=headers)
            assert check.result(timeout=3).json()["authenticated"]
            assert not change.done()
        finally:
            resume.set()
        assert change.result()["credited" if operation == "expand-credit" else "changed"] is True
    # Read back from disk. Replaying the same request must not double-credit it.
    assert json.loads(save().body) == {"alreadyApplied": True}
    with connect_reader("verify persisted edit") as connection:
        if operation == "expand-credit":
            restored = search_history.SearchHistoryStore()
            restored.bootstrap(connection=connection)
            assert list(restored.copy_daily_counts(token="signed-in").values()) == [{"example": 1}]
        else:
            restored = TabStateStore()
            restored.bootstrap(connection=connection)
            assert restored.snapshot(view_id=VIEW)["tabs"][state["activeTabId"]]["scrollY"] == 480


def test_folder_steps_are_timed_without_query_or_token(vault):
    def capture():
        wait = request_history.begin_request_wait()
        _folders()
        return wait

    wait = Context().run(capture)
    steps = {step.value for step in wait.steps}
    assert {"lock_wait", "lock_held", "folder_counts", "folder_totals", "folder_tags"} <= steps
    assert "database_open" not in steps
    for step, seconds in wait.steps.items():
        assert seconds >= 0
        safe_log.render_event("request.step", {"request_id": "12345678", "step": step.value, "duration_ms": seconds * 1000})
    with pytest.raises(safe_log.UnsafeLogRecord):
        safe_log.render_event("request.step", {"request_id": "12345678", "step": "secret", "duration_ms": 0})


def test_folder_listing_stays_available_in_a_read_only_vault(vault, monkeypatch):
    monkeypatch.setenv(DEPLOYMENT_VARIABLE_NAME, "hosted")
    monkeypatch.setenv(ACCESS_VARIABLE_NAME, "read-only")
    monkeypatch.setenv(ACCOUNT_ADDRESS_VARIABLE_NAME, "https://account.example/")
    assert _folders()["chosenKind"] == "top"


@pytest.mark.parametrize("session_type", [SafeSession, FileSession], ids=["notes", "files"])
def test_wal_setup_is_exclusive_but_an_open_session_does_not_block_another(vault, monkeypatch, session_type):
    session_type().close()
    inside, resume, started, overlapped = Event(), Event(), Event(), Event()
    connect = sqlite3.connect

    class ObservedConnection(sqlite3.Connection):
        def execute(self, statement, *args):
            if statement == "PRAGMA journal_mode=WAL":
                if inside.is_set():
                    overlapped.set()
                else:
                    inside.set()
                    assert resume.wait(10)
            return super().execute(statement, *args)

    def observe(*args, **kwargs):
        return connect(*args, factory=ObservedConnection, **kwargs)

    def second_open():
        started.set()
        return session_type()

    monkeypatch.setattr(sqlite3, "connect", observe)
    with ThreadPoolExecutor(max_workers=2) as workers:
        first = workers.submit(session_type)
        try:
            assert inside.wait(5)
            second = workers.submit(second_open)
            assert started.wait(5)
            during_setup = overlapped.wait(0.25)
        finally:
            resume.set()
        one = first.result(timeout=5)
        try:
            two = second.result(timeout=5)
            two.close()
        finally:
            one.close()
        assert overlapped.is_set()
        assert not during_setup
