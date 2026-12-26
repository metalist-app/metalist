"""Kills a real MetaList server at random moments while several pages change its vault, starts it
again, and checks the promise "anything MetaList shows as saved survives"
(docs/ready-to-build/commit-and-shutdown-protocol.md §0 and §5).

Each page has a root note of its own and sends one change after another: saves, new notes, the save
and new note of one ⌘Enter, moves, deletions, files and drawings. The server is killed the way an
out-of-memory kill does it (SIGKILL; on Windows TerminateProcess), with a change of nearly every
page on its way. After every kill:

- every change a page had an answer to is there, once;
- a change whose answer was lost is there whole or not at all, and there exactly when its change ID
  is recorded;
- sent again, it is there once; so is an answered change sent again;
- both databases pass their integrity check, every list of notes is whole, and every stored file
  the catalog names is on disk with the content that was sent.

    .venv/bin/python scripts/kill_drill.py --profile personal --rounds 100 --seed 1 --folder /tmp/drill

--profile hosted runs a vault as the hosted service does: encrypted, one process holding the
database (POSIX only). The seed gives the same changes in the same order; when each kill lands
also depends on the computer. The folder must be new or empty; it keeps the vault, the server's
log and a copy of the databases as each kill left them. It checks a killed process, not a computer
that lost its power: the operating system still writes what the process had handed to it.

The unit suite runs a few rounds of each profile (tests/unit/test_kill_drill.py)."""

from __future__ import annotations

import argparse
from collections import Counter
from collections.abc import Callable, Iterable, Mapping
from concurrent.futures import Future, ThreadPoolExecutor, wait
from contextlib import closing
from dataclasses import dataclass
import hashlib
import http.client
from http import HTTPStatus
import json
import os
from pathlib import Path
import random
import shutil
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import uuid

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.db.file_schema import BLOB_TABLES
from scripts.kill_drill_model import (
    AFTER, BEFORE, FIRST_REVISION, NEW_NOTE, DrillFailure, Outline, StoredNote, Tree, children_in_order, moved, named,
    outline, removed, saved, settle, with_new_child, with_new_sibling,
)

PERSONAL = "personal"
HOSTED = "hosted"
HOST = "127.0.0.1"
NAMESPACE = "default"
NOTES_DATABASE = f"{NAMESPACE}.metalist.db"
FILES_CATALOG = Path("files") / "catalog.db"
PAGES = 3
SHELVES_PER_PAGE = 2
# Enough notes for moves and deletions to have something to choose from, few enough to read often.
MOST_NOTES_PER_PAGE = 30
# The kill comes after this many answers, picked at random for each round.
FEWEST_ANSWERS_BEFORE_KILL = 3
MOST_ANSWERS_BEFORE_KILL = 45
ANSWERED_CHANGES_SENT_AGAIN = 3
# Files sent in earlier rounds that are read again after each kill; every file is read at the end.
OLDER_FILES_READ = 5
# The share of kills aimed at a change being written, between its commit and its answer: a kill at
# any moment seldom lands there, and it is where a change can be stored and the page not know.
KILLS_AT_A_WRITE = 0.5
# A note's text in characters: a line, a paragraph, and one that fills several database pages.
SHORT_TEXT = 20
PARAGRAPH = 400
LONG_TEXT = 20_000
NOTE_LENGTHS = (SHORT_TEXT, PARAGRAPH, LONG_TEXT)
# A file's bytes: the large one takes long enough to arrive for a kill to meet it halfway.
SMALL_FILE = 1_000
MIDDLING_FILE = 100_000
LARGE_FILE = 3_000_000
FILE_LENGTHS = (SMALL_FILE, MIDDLING_FILE, LARGE_FILE)
WORDS = ("tide", "pool", "heron", "reef", "salt", "drift", "kelp", "harbor")
# Ports the system never hands out by itself: another program's connection could take a freed one
# between a kill and the next start.
PORT_FIRST = 20_000
PORT_LIMIT = 30_000
START_TIMEOUT_SECONDS = 90
START_POLL_SECONDS = 0.02
# Between two looks at whether a database was written to: short, because the answer follows the
# commit closely.
WRITE_POLL_SECONDS = 0.0001
ONE_WATCHER = 1
REQUEST_TIMEOUT_SECONDS = 60
PAGES_STOP_TIMEOUT_SECONDS = 90
LOG_TAIL_CHARACTERS = 4_000
BODY_PREVIEW_CHARACTERS = 400
SHA256_BYTES = 32
UUID_BYTES = 16
RANDOM_UUID_VERSION = 4  # RFC 9562 section 5.4
CLAIM_GENERATION = "1"
# A hosted vault has a limit of notes and of file bytes; no drill comes near this one.
HOSTED_LIMIT = "1000000000000"
NO_CHANGE_ID = ""
NO_COOKIE = ""
FORM_BOUNDARY = "metalist-kill-drill"
JSON_TYPE = "application/json"
FORM_TYPE = f"multipart/form-data; boundary={FORM_BOUNDARY}"

# What a page does next is picked from these, so one named twice comes up twice as often.
CHANGE_KINDS = (
    "save", "save", "save and new sibling", "save and new sibling", "save and new sibling", "move", "move",
    "new child", "new sibling", "delete", "upload", "drawing",
)


@dataclass(frozen=True)
class Answer:
    status: int
    body: bytes
    cookie: str
    file_revision: str | None

    def fields(self) -> dict[str, object]:
        answered = json.loads(self.body)
        assert isinstance(answered, dict), answered
        return answered


@dataclass(frozen=True)
class Change:
    """One change a page sends. What it makes of the page's notes, or of its files, is known before
    it is sent."""

    kind: str
    method: str
    path: str
    payload: bytes
    content_type: str
    change_id: str
    tree_after: Tree | None
    file_digest: str | None


@dataclass
class Tally:
    rounds: int
    answered: Counter[str]
    on_their_way_stored: Counter[str]
    on_their_way_not_stored: Counter[str]

    def lines(self) -> list[str]:
        stored = sum(self.on_their_way_stored.values())
        not_stored = sum(self.on_their_way_not_stored.values())
        return [
            f"{self.rounds} kills; {sum(self.answered.values())} answered changes, all there once: {_counted(self.answered)}",
            f"{stored + not_stored} changes on their way at a kill, each there whole or not at all: "
            f"{stored} there ({_counted(self.on_their_way_stored)}), {not_stored} not ({_counted(self.on_their_way_not_stored)})",
        ]


def _counted(kinds: Counter[str]) -> str:
    return ", ".join(f"{kind} {count}" for kind, count in sorted(kinds.items()))


def _random_uuid(rng: random.Random) -> str:
    return str(uuid.UUID(bytes=rng.randbytes(UUID_BYTES), version=RANDOM_UUID_VERSION))


def _digest(content: bytes) -> str:
    return hashlib.sha256(content).hexdigest()


def _free_port() -> int:
    """Not from the drill's seed: two drills of one seed, run at once, would meet on one port."""
    for port in random.SystemRandom().sample(range(PORT_FIRST, PORT_LIMIT), PORT_LIMIT - PORT_FIRST):
        if not _answers(port):
            return port
    raise RuntimeError(f"no free port between {PORT_FIRST} and {PORT_LIMIT}")


def _answers(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        return probe.connect_ex((HOST, port)) == 0


class Server:
    """One vault's server, as MetaList starts it (serve_namespace.py), in a folder of its own."""

    def __init__(self, *, folder: Path, profile: str, port: int, https_port: int) -> None:
        self.port = port
        self.vault = folder / "data" / "namespaces" / NAMESPACE
        self.log_path = folder / "server.log"
        self._process: subprocess.Popen[bytes] | None = None
        self._environment = {
            name: value for name, value in os.environ.items()
            if not name.startswith("METALIST_") and name != "TEST_MODE"
        }
        self._environment.update(
            METALIST_DATA_DIRECTORY=str(folder / "data"), METALIST_ENVIRONMENT="production", METALIST_PORT=str(port),
            API_PREFIX="/api2", V1_API_PREFIX="/api", PYTHONUTF8="1",
        )
        self.vault.mkdir(parents=True)
        if profile == HOSTED:
            (self.vault / ".claim-generation").write_text(CLAIM_GENERATION + "\n", encoding="ascii")
            (folder / "snapshots").mkdir()
            self._environment.update(
                METALIST_DEPLOYMENT=HOSTED, METALIST_CLAIM_GENERATION=CLAIM_GENERATION,
                METALIST_SNAPSHOT_DIR=str(folder / "snapshots"), METALIST_NOTE_LIMIT=HOSTED_LIMIT,
                METALIST_FILE_BYTES_LIMIT=HOSTED_LIMIT, METALIST_VAULT_ACCESS="full",
                METALIST_ACCOUNT_URL="https://account.example",
            )
        else:
            self._environment["METALIST_HTTPS_PORT"] = str(https_port)

    def start(self) -> None:
        if self._process is not None:
            raise RuntimeError("the server is already running")
        with self.log_path.open("ab") as log:
            self._process = subprocess.Popen(
                [sys.executable, "serve_namespace.py", "--namespace", NAMESPACE, "--port", str(self.port)],
                cwd=ROOT, env=self._environment, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT,
            )
        deadline = time.monotonic() + START_TIMEOUT_SECONDS
        while not _answers(self.port):
            if self._process.poll() is not None:
                raise DrillFailure(f"the server ended with {self._process.returncode} instead of starting:\n{self.log_tail()}")
            if time.monotonic() > deadline:
                raise DrillFailure(f"the server did not start in {START_TIMEOUT_SECONDS} s:\n{self.log_tail()}")
            time.sleep(START_POLL_SECONDS)

    def kill(self) -> None:
        """As an out-of-memory kill does: nothing in the process runs any more."""
        assert self._process is not None, "the server is not running"
        assert self._process.poll() is None, f"the server ended by itself:\n{self.log_tail()}"
        self._process.kill()
        self._process.wait()
        self._process = None

    def stop_if_running(self) -> None:
        if self._process is not None and self._process.poll() is None:
            self._process.kill()
            self._process.wait()

    def wait_for_write(self) -> None:
        """Returns as a change is written to either database, before the page has its answer. Ends
        with that look's error when SQLite removes a log during it."""
        logs = [Path(f"{database}-wal") for database in (self.vault / NOTES_DATABASE, self.vault / FILES_CATALOG)]
        seen = _write_marks(logs)
        deadline = time.monotonic() + REQUEST_TIMEOUT_SECONDS
        while _write_marks(logs) == seen:
            if time.monotonic() > deadline:
                raise DrillFailure(f"no change was written in {REQUEST_TIMEOUT_SECONDS} s:\n{self.log_tail()}")
            time.sleep(WRITE_POLL_SECONDS)

    def log_tail(self) -> str:
        return self.log_path.read_text(encoding="utf-8", errors="replace")[-LOG_TAIL_CHARACTERS:]


def _write_marks(logs: list[Path]) -> list[tuple[int, int]]:
    """Each write-ahead log's time and size; a log not there yet has none."""
    marks = []
    for log in logs:
        if log.exists():
            status = log.stat()
            marks.append((status.st_mtime_ns, status.st_size))
    return marks


class Progress:
    """How many changes were answered, for the kill to come at a moment picked beforehand."""

    def __init__(self) -> None:
        self._condition = threading.Condition()
        self._answered = 0
        self._latest_seconds = 0.0
        self._has_page_stopped = False

    def answered(self, *, seconds: float) -> None:
        with self._condition:
            self._answered += 1
            self._latest_seconds = seconds
            self._condition.notify_all()

    def page_stopped(self, _work: Future[None]) -> None:
        with self._condition:
            self._has_page_stopped = True
            self._condition.notify_all()

    def wait_for(self, count: int) -> float:
        """Returns once `count` changes were answered, or a page stopped by itself: how long the
        latest answer took."""
        with self._condition:
            is_reached = self._condition.wait_for(
                lambda: self._answered >= count or self._has_page_stopped, timeout=PAGES_STOP_TIMEOUT_SECONDS,
            )
            if not is_reached:
                raise DrillFailure(f"{self._answered} of {count} changes answered in {PAGES_STOP_TIMEOUT_SECONDS} s")
            return self._latest_seconds


class Account:
    """The person's sign-in, which every page shares and a new server asks for again."""

    def __init__(self, *, profile: str, rng: random.Random) -> None:
        self._profile = profile
        self._rng = rng
        self._key = rng.randbytes(SHA256_BYTES).hex()
        self.cookie = NO_COOKIE

    def set_up(self, page: "Page") -> None:
        if self._profile == HOSTED:
            settings = page.read("/api2/auth/key-settings").fields()["new_password"]
            assert isinstance(settings, dict)
            salt_bytes = settings["salt_bytes"]
            # What a browser would derive from a password; the server never sees one.
            self._sign_in(page, "/api2/auth/settings/password/create/key", {
                "keeps_window_logged_in": True,
                "new_password": {
                    "auth_verifier": self._rng.randbytes(SHA256_BYTES).hex(), "auth_salt": self._rng.randbytes(salt_bytes).hex(),
                    "key": self._key, "key_salt": self._rng.randbytes(salt_bytes).hex(), "time_cost": settings["time_cost"],
                    "memory_cost_kib": settings["memory_cost_kib"], "parallelism": settings["parallelism"],
                },
            })
            self._load_vault(page)
        else:
            self._sign_in(page, "/api2/auth/session", {})

    def sign_in_again(self, page: "Page") -> None:
        self.cookie = NO_COOKIE
        if self._profile == HOSTED:
            self._sign_in(page, "/api2/auth/login/key", {"key": self._key})
            self._load_vault(page)
        else:
            self._sign_in(page, "/api2/auth/session", {})

    def _sign_in(self, page: "Page", path: str, body: Mapping[str, object]) -> None:
        answer = page.request("POST", path, payload=json.dumps(body).encode(), content_type=JSON_TYPE, change_id=NO_CHANGE_ID)
        _require_ok(answer, path)
        assert answer.cookie != NO_COOKIE, f"{path} signed nobody in"
        self.cookie = answer.cookie

    @staticmethod
    def _load_vault(page: "Page") -> None:
        """An encrypted vault is read once its key is there."""
        _require_ok(page.request("POST", "/api2/auth/hydrate", payload=b"", content_type=JSON_TYPE, change_id=NO_CHANGE_ID), "hydrate")
        deadline = time.monotonic() + START_TIMEOUT_SECONDS
        while True:
            status = page.read("/api2/auth/hydration-status").fields()
            if status["status"] == "ready":
                return
            if status["status"] == "error" or time.monotonic() > deadline:
                raise DrillFailure(f"the vault did not load: {status}")
            time.sleep(START_POLL_SECONDS)


def _require_ok(answer: Answer, what: str) -> None:
    if answer.status != HTTPStatus.OK:
        raise DrillFailure(f"{what} was answered {answer.status}: {answer.body[:BODY_PREVIEW_CHARACTERS]!r}")


class Page:
    """One page with a root note of its own. It sends a change, waits for the answer, and only then
    takes the change for saved, as MetaList's page does."""

    def __init__(self, *, name: str, server: Server, account: Account, rng: random.Random) -> None:
        self.name = name
        self._port = server.port
        self._account = account
        self._rng = rng
        self._view = _random_uuid(rng)
        self._tab = ""
        self._texts_written = 0
        self.tree = Tree(root="", children={}, texts={}, revisions={})
        # Each file's content as sent, by its hash; and the files sent since the last kill.
        self.files: dict[str, str] = {}
        self._files_this_round: set[str] = set()
        self.drawing = ""
        self.drawing_revision = FIRST_REVISION
        # The change on its way, and whether its answer had begun to arrive.
        self.unanswered: Change | None = None
        self.is_answer_begun = False
        self.answered_this_round: list[Change] = []

    # --- Requests ---

    def request(self, method: str, path: str, *, payload: bytes, content_type: str, change_id: str) -> Answer:
        return self._exchange(
            method, path, payload=payload, content_type=content_type, change_id=change_id, answer_began=lambda _status: None,
        )

    def _exchange(
        self, method: str, path: str, *, payload: bytes, content_type: str, change_id: str,
        answer_began: Callable[[int], None],
    ) -> Answer:
        headers = {"X-Metalist-Tab-Id": self._view, "Origin": f"http://{HOST}:{self._port}", "Content-Type": content_type}
        if self._account.cookie != NO_COOKIE:
            headers["Cookie"] = self._account.cookie
        if change_id != NO_CHANGE_ID:
            headers["X-Metalist-Change-Id"] = change_id
        with closing(http.client.HTTPConnection(HOST, self._port, timeout=REQUEST_TIMEOUT_SECONDS)) as connection:
            connection.request(method, path, body=payload, headers=headers)
            response = connection.getresponse()
            answer_began(response.status)
            body = response.read()
            cookies = [value.split(";")[0] for name, value in response.getheaders() if name.lower() == "set-cookie"]
            return Answer(
                status=response.status, body=body, cookie="; ".join(cookies),
                file_revision=response.getheader("X-Metalist-File-Revision"),
            )

    def read(self, path: str) -> Answer:
        answer = self.request("GET", path, payload=b"", content_type=JSON_TYPE, change_id=NO_CHANGE_ID)
        _require_ok(answer, path)
        return answer

    def _send(self, change: Change) -> Answer:
        return self.request(
            change.method, change.path, payload=change.payload, content_type=change.content_type, change_id=change.change_id,
        )

    def _send_while_working(self, change: Change) -> Answer:
        """The first time a change is sent. The page has it from here on, whatever becomes of the
        answer; a kill can cut an answer off after its status."""
        self.is_answer_begun = False
        self.unanswered = change

        def answer_began(status: int) -> None:
            self.is_answer_begun = status == HTTPStatus.OK

        return self._exchange(
            change.method, change.path, payload=change.payload, content_type=change.content_type, change_id=change.change_id,
            answer_began=answer_began,
        )

    def _view_fields(self) -> dict[str, object]:
        return {
            "clientId": self._view, "undoContext": f"tab:{self._tab}|search:|epoch:0",
            "viewport": {"scrollY": 0, "scrollAnchor": None},
        }

    # --- Setting up ---

    def set_up(self) -> None:
        self._tab = str(self.read("/api2/notes/tab-state").fields()["activeTabId"])
        root = self._made(self._note_change(
            "new root", "POST", "/api2/notes/new",
            {"first_visible_note_id": None, "search_query": None, "tabId": self._tab}, tree_after=None,
        ))
        self.tree = Tree(root=root, children={root: ()}, texts={root: ""}, revisions={root: FIRST_REVISION})
        for _ in range(SHELVES_PER_PAGE):
            change = self._new_child_of(root)
            self._take(change, self._send(change))
        content = self._drawing_content()
        answer = self._send(self._file_change("drawing", "POST", "/api2/files/upload", fields={}, name="drill.excalidraw", content=content))
        _require_ok(answer, "the drawing's upload")
        self.drawing = str(answer.fields()["file_id"])
        self._remember_file(self.drawing, _digest(content))

    def _remember_file(self, file_id: str, digest: str) -> None:
        self.files[file_id] = digest
        self._files_this_round.add(file_id)

    def _made(self, change: Change) -> str:
        answer = self._send(change)
        _require_ok(answer, change.kind)
        return str(answer.fields()["id"])

    # --- Working until the server is gone ---

    def work(self, progress: Progress) -> None:
        """Ends only with the error a request to a killed server ends with."""
        while True:
            change = self._next_change()
            started = time.monotonic()
            answer = self._send_while_working(change)
            self._take(change, answer)
            self.unanswered = None
            self.answered_this_round.append(change)
            progress.answered(seconds=time.monotonic() - started)

    def _take(self, change: Change, answer: Answer) -> None:
        """The answered change is saved, as far as the page knows."""
        _require_ok(answer, f"{self.name}: {change.kind}")
        answered = answer.fields()
        if change.tree_after is not None:
            tree = change.tree_after
            if NEW_NOTE in tree.texts:
                tree = named(tree, new_note_id=_new_note_id(answered))
            self.tree = tree
        elif change.kind == "upload":
            assert change.file_digest is not None
            self._remember_file(str(answered["file_id"]), change.file_digest)
        else:
            assert change.kind == "drawing" and change.file_digest is not None, change.kind
            self._remember_file(self.drawing, change.file_digest)
            self.drawing_revision += 1
            if answered["content_revision"] != self.drawing_revision:
                raise DrillFailure(f"{self.name}: the drawing is at {answered['content_revision']}, not {self.drawing_revision}")

    # --- Choosing a change ---

    def _next_change(self) -> Change:
        notes = [note_id for note_id in self.tree.texts if note_id != self.tree.root and note_id not in self.tree.children[self.tree.root]]
        if not notes:
            return self._new_child_of(self._rng.choice(self.tree.children[self.tree.root]))
        if len(notes) >= MOST_NOTES_PER_PAGE:
            return self._deletion_of(self._rng.choice(notes))
        note_id = self._rng.choice(notes)
        makers: dict[str, Callable[[], Change]] = {
            "save": lambda: self._save_of(note_id),
            "save and new sibling": lambda: self._save_and_new_sibling_of(note_id),
            "move": lambda: self._move_or_save_of(note_id, notes=notes),
            "new child": lambda: self._new_child_of(note_id),
            "new sibling": lambda: self._new_sibling_of(note_id),
            "delete": lambda: self._deletion_of(note_id),
            "upload": self._upload,
            "drawing": self._drawing_change,
        }
        return makers[self._rng.choice(CHANGE_KINDS)]()

    def _move_or_save_of(self, note_id: str, *, notes: list[str]) -> Change:
        """A move, or a save where there is nowhere else to go."""
        others = [each for each in notes if each not in self.tree.with_descendants(note_id)]
        if others:
            move = self._move_of(note_id, beside=self._rng.choice(others), position=self._rng.choice((BEFORE, AFTER)))
            if move.tree_after != self.tree:
                return move
        return self._save_of(note_id)

    def _new_text(self) -> str:
        self._texts_written += 1
        length = self._rng.choice(NOTE_LENGTHS)
        words = [f"{self.name} text {self._texts_written}"]
        while sum(len(word) + 1 for word in words) < length:
            words.append(" ".join(self._rng.choices(WORDS, k=len(WORDS))))
        return f"<div>{' '.join(words)}</div>"

    def _note_change(
        self, kind: str, method: str, path: str, fields: Mapping[str, object], *, tree_after: Tree | None,
    ) -> Change:
        return Change(
            kind=kind, method=method, path=path, payload=json.dumps({**fields, **self._view_fields()}).encode(),
            content_type=JSON_TYPE, change_id=_random_uuid(self._rng), tree_after=tree_after, file_digest=None,
        )

    def _save_of(self, note_id: str) -> Change:
        """The editor's save. It has no change ID, as the page sends it: the note's revision says
        whether it was applied."""
        text = self._new_text()
        change = self._note_change("save", "PUT", f"/api2/notes/{note_id}/save", {
            "content": text, "tags": "", "baseRevision": self.tree.revisions[note_id], "editPass": _random_uuid(self._rng),
        }, tree_after=saved(self.tree, note_id=note_id, text=text))
        return Change(**{**vars(change), "change_id": NO_CHANGE_ID})

    def _save_and_new_sibling_of(self, note_id: str) -> Change:
        """⌘Enter: the note is saved and one is made below it, in one request."""
        text = self._new_text()
        return self._note_change("save and new sibling", "POST", "/api2/notes/changes-view", {
            "editingNoteId": None, "findRevealNoteId": None, "search": None, "tabId": self._tab, "tabViewEmpty": False,
            "visibleTopRootId": None, "visibleBottomRootId": None, "isUntaggedView": False, "startAtListEnd": False,
            "editingInWindow": False, "editsAnsweredNote": True,
            "changes": [
                {"kind": "save", "noteId": note_id, "fields": {
                    "content": text, "tags": "", "baseRevision": self.tree.revisions[note_id], "editPass": _random_uuid(self._rng),
                }},
                {"kind": "new-sibling", "noteId": note_id, "fields": {"search_query": None, "tabId": self._tab}},
            ],
        }, tree_after=with_new_sibling(saved(self.tree, note_id=note_id, text=text), after=note_id))

    def _new_child_of(self, note_id: str) -> Change:
        return self._note_change(
            "new child", "POST", f"/api2/notes/new-child/{note_id}", {"search_query": None, "tabId": self._tab},
            tree_after=with_new_child(self.tree, parent=note_id),
        )

    def _new_sibling_of(self, note_id: str) -> Change:
        return self._note_change(
            "new sibling", "POST", f"/api2/notes/new-sibling/{note_id}", {"search_query": None, "tabId": self._tab},
            tree_after=with_new_sibling(self.tree, after=note_id),
        )

    def _move_of(self, note_id: str, *, beside: str, position: str) -> Change:
        return self._note_change("move", "POST", f"/api2/notes/{note_id}/move", {
            "tab_id": self._tab, "new_parent_id": self.tree.parent_of(beside), "sibling_id": beside, "position": position,
        }, tree_after=moved(self.tree, note_id=note_id, sibling=beside, position=position))

    def _deletion_of(self, note_id: str) -> Change:
        return self._note_change(
            "delete", "DELETE", f"/api2/notes/{note_id}", {}, tree_after=removed(self.tree, note_id=note_id),
        )

    def _drawing_content(self) -> bytes:
        filler = self._rng.randbytes(self._rng.choice(FILE_LENGTHS)).hex()
        return json.dumps({"type": "excalidraw", "elements": [], "filler": filler}).encode()

    @staticmethod
    def _file_change(kind: str, method: str, path: str, *, fields: Mapping[str, str], name: str, content: bytes) -> Change:
        parts = [
            f'--{FORM_BOUNDARY}\r\nContent-Disposition: form-data; name="{field_name}"\r\n\r\n{value}\r\n'.encode()
            for field_name, value in fields.items()
        ]
        parts.append((
            f'--{FORM_BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="{name}"\r\n'
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode())
        return Change(
            kind=kind, method=method, path=path, payload=b"".join([*parts, content, f"\r\n--{FORM_BOUNDARY}--\r\n".encode()]),
            content_type=FORM_TYPE, change_id=NO_CHANGE_ID, tree_after=None, file_digest=_digest(content),
        )

    def _upload(self) -> Change:
        return self._file_change(
            "upload", "POST", "/api2/files/upload", fields={}, name="drill.bin",
            content=self._rng.randbytes(self._rng.choice(FILE_LENGTHS)),
        )

    def _drawing_change(self) -> Change:
        return self._file_change(
            "drawing", "PUT", f"/api2/files/{self.drawing}/content", fields={"expected_revision": str(self.drawing_revision)},
            name="drill.excalidraw", content=self._drawing_content(),
        )

    # --- After a kill ---

    def check(self, disk: "VaultOnDisk", tally: Tally) -> None:
        """What the page was told, against the vault as the kill left it and as the new server
        serves it; then the unanswered change once more."""
        change = self.unanswered
        for answered in self.answered_this_round:
            tally.answered[answered.kind] += 1
            if answered.change_id != NO_CHANGE_ID and answered.change_id not in disk.change_ids:
                raise DrillFailure(f"{self.name}: an answered change ({answered.kind}) left no change ID")
        self._check_files(disk, except_drawing=change is not None and change.kind == "drawing")
        if change is None:
            self._check_notes(disk, change=None)
        elif change.tree_after is not None:
            self._settle_notes(disk, change, tally)
        elif change.kind == "drawing":
            self._settle_drawing(disk, change, tally)
        else:
            self._check_notes(disk, change=None)
            self._settle_upload(disk, change, tally)
        for answered in self._rng.sample(
            [each for each in self.answered_this_round if each.change_id != NO_CHANGE_ID],
            k=min(ANSWERED_CHANGES_SENT_AGAIN, sum(each.change_id != NO_CHANGE_ID for each in self.answered_this_round)),
        ):
            self._send_applied_change_again(answered)
        self._require_served("after sending answered changes again")
        self.unanswered = None
        self.answered_this_round = []
        self._files_this_round = set()

    def _served(self) -> Outline:
        """The page's notes as the server serves them, in order and with their text."""
        served = self.read(f"/api2/notes/{self.tree.root}/floating?revision=none").fields()
        assert served["status"] == "ready", served["status"]
        structure, notes = served["structure"], served["notes"]
        assert isinstance(structure, list) and isinstance(notes, dict)
        children = children_in_order(
            StoredNote(
                note_id=note["id"], parent=note["parentId"], previous=note["prevId"], following=note["nextId"], revision=FIRST_REVISION,
            ) for note in structure
        )
        return outline(
            self.tree.root, children={parent: found for parent, found in children.items() if parent is not None},
            detail={note_id: note["content"] for note_id, note in notes.items()}, known=self.tree.texts,
        )

    def _told(self, tree: Tree, detail: Mapping[str, object]) -> Outline:
        return outline(tree.root, children=tree.children, detail=detail, known=self.tree.texts)

    def _require_served(self, when: str) -> None:
        settle(
            found=self._served(), before=self._told(self.tree, self.tree.texts), after=None, was_answered=False,
            has_receipt=None, what=f"{self.name}, {when}",
        )

    def _check_notes(self, disk: "VaultOnDisk", *, change: Change | None) -> bool:
        """The rows, then what the server serves, and that both say the same of the change on its
        way. Returns whether it is there."""
        verdicts = []
        after = None
        has_receipt = None
        what = f"{self.name}, nothing on its way"
        if change is not None:
            after = change.tree_after
            assert after is not None
            what = f"{self.name}, {change.kind} on its way"
            if change.change_id != NO_CHANGE_ID:
                has_receipt = change.change_id in disk.change_ids
        for where, found, detail_of in (
            ("stored", disk.outline_of(self.tree), lambda tree: tree.revisions),
            ("served", self._served(), lambda tree: tree.texts),
        ):
            after_outline = None
            if after is not None:
                after_outline = self._told(after, detail_of(after))
            verdicts.append(settle(
                found=found, before=self._told(self.tree, detail_of(self.tree)), after=after_outline, was_answered=self.is_answer_begun, has_receipt=has_receipt, what=f"{what}, as {where}",
            ).is_stored)
        if verdicts[0] != verdicts[1]:
            raise DrillFailure(f"{what}: stored {verdicts[0]}, served {verdicts[1]}")
        return verdicts[0]

    def _settle_notes(self, disk: "VaultOnDisk", change: Change, tally: Tally) -> None:
        assert change.tree_after is not None
        is_stored = self._check_notes(disk, change=change)
        _count(tally, change, is_stored=is_stored)
        answer = self._send(change)
        _require_ok(answer, f"{self.name}: {change.kind}, sent again")
        if change.change_id != NO_CHANGE_ID:
            is_repeat = _was_taken_for_a_repeat(answer)
            if is_repeat != is_stored:
                raise DrillFailure(f"{self.name}: {change.kind} was there: {is_stored}; sent again, taken for a repeat: {is_repeat}")
        tree = change.tree_after
        if NEW_NOTE in tree.texts:
            tree = named(tree, new_note_id=self._note_never_heard_of())
        self.tree = tree
        self._require_served(f"after sending {change.kind} again")

    def _note_never_heard_of(self) -> str:
        served = self.read(f"/api2/notes/{self.tree.root}/floating?revision=none").fields()["notes"]
        assert isinstance(served, dict)
        new_notes = [note_id for note_id in served if note_id not in self.tree.texts]
        if len(new_notes) != 1:
            raise DrillFailure(f"{self.name}: {len(new_notes)} new notes from one change")
        return str(new_notes[0])

    def _send_applied_change_again(self, change: Change) -> None:
        answer = self._send(change)
        _require_ok(answer, f"{self.name}: an answered {change.kind}, sent again")
        if not _was_taken_for_a_repeat(answer):
            raise DrillFailure(f"{self.name}: an answered {change.kind} was applied a second time")

    # --- Files ---

    def _downloaded(self, file_id: str) -> tuple[str, int]:
        answer = self.read(f"/api2/files/{file_id}/download")
        assert answer.file_revision is not None, "a download says the file's revision"
        return _digest(answer.body), int(answer.file_revision)

    def _check_files(self, disk: "VaultOnDisk", *, except_drawing: bool) -> None:
        """Every file is in the catalog; this round's, and a few of the others, as they were sent."""
        missing = sorted(set(self.files) - set(disk.file_revisions))
        if missing:
            raise DrillFailure(f"{self.name}: {len(missing)} uploaded files are not in the catalog: {missing}")
        older = sorted(set(self.files) - self._files_this_round)
        chosen = {*self._files_this_round, *self._rng.sample(older, k=min(OLDER_FILES_READ, len(older)))}
        if except_drawing:
            chosen.discard(self.drawing)
        self._read_files_back(chosen)

    def _read_files_back(self, file_ids: Iterable[str]) -> None:
        for file_id in sorted(file_ids):
            if self._downloaded(file_id)[0] != self.files[file_id]:
                raise DrillFailure(f"{self.name}: file {file_id} is not as it was sent")

    def check_everything(self) -> None:
        self._require_served("at the end")
        self._read_files_back(self.files)

    def _settle_drawing(self, disk: "VaultOnDisk", change: Change, tally: Tally) -> None:
        """The drawing is as it was or as it was sent; the revision says which."""
        self._check_notes(disk, change=None)
        assert change.file_digest is not None
        found = self._downloaded(self.drawing)
        before = (self.files[self.drawing], self.drawing_revision)
        after = (change.file_digest, self.drawing_revision + 1)
        if found not in (before, after):
            raise DrillFailure(f"{self.name}: the drawing is neither as it was nor as it was sent: {found}, not {before} or {after}")
        is_stored = found == after
        if self.is_answer_begun and not is_stored:
            raise DrillFailure(f"{self.name}: the server had answered the drawing's save, and it is not there")
        _count(tally, change, is_stored=is_stored)
        answer = self._send(change)
        expected_status = HTTPStatus.OK
        if is_stored:
            expected_status = HTTPStatus.CONFLICT
        if answer.status != expected_status:
            raise DrillFailure(f"{self.name}: the drawing's save, sent again, was answered {answer.status}, not {expected_status}")
        if self._downloaded(self.drawing) != after:
            raise DrillFailure(f"{self.name}: the drawing is not as it was sent")
        self._remember_file(self.drawing, change.file_digest)
        self.drawing_revision += 1

    def _settle_upload(self, disk: "VaultOnDisk", change: Change, tally: Tally) -> None:
        """An upload is not sent again: the page says it failed. It is there whole, or not there."""
        assert change.file_digest is not None
        found = [file_id for file_id in disk.files_never_heard_of if self._downloaded(file_id)[0] == change.file_digest]
        if len(found) > 1:
            raise DrillFailure(f"{self.name}: one upload made {len(found)} files")
        if self.is_answer_begun and not found:
            raise DrillFailure(f"{self.name}: the server had answered the upload, and the file is not there")
        _count(tally, change, is_stored=bool(found))
        for file_id in found:
            self._remember_file(file_id, change.file_digest)


def _was_taken_for_a_repeat(answer: Answer) -> bool:
    return "alreadyApplied" in answer.fields()


def _count(tally: Tally, change: Change, *, is_stored: bool) -> None:
    counted = tally.on_their_way_not_stored
    if is_stored:
        counted = tally.on_their_way_stored
    counted[change.kind] += 1


def _new_note_id(answered: Mapping[str, object]) -> str:
    if "id" in answered:
        return str(answered["id"])
    outcomes = answered["outcomes"]
    assert isinstance(outcomes, list)
    made = [outcome["id"] for outcome in outcomes if "id" in outcome]
    assert len(made) == 1, outcomes
    return str(made[0])


@dataclass(frozen=True)
class VaultOnDisk:
    """The vault as the kill left it, read from a copy: opening the databases themselves would
    already repair what the next start must."""

    children: Mapping[str | None, tuple[str, ...]]
    revisions: Mapping[str, int]
    change_ids: frozenset[str]
    file_revisions: Mapping[str, int]
    files_never_heard_of: tuple[str, ...]

    def outline_of(self, tree: Tree) -> Outline:
        if tree.root not in self.revisions:
            raise DrillFailure(f"the root note {tree.root} is gone")
        return outline(
            tree.root, children={parent: notes for parent, notes in self.children.items() if parent is not None},
            detail=self.revisions, known=tree.texts,
        )


def _copy_as_killed(database: Path, target: Path) -> sqlite3.Connection:
    """The database and its write-ahead log, copied; opened as SQLite opens one after a crash."""
    target.mkdir(parents=True)
    for name in (database.name, f"{database.name}-wal"):
        if (database.parent / name).exists():
            shutil.copyfile(database.parent / name, target / name)
    connection = sqlite3.connect(target / database.name)
    connection.row_factory = sqlite3.Row
    verdict = [row[0] for row in connection.execute("PRAGMA integrity_check")]
    if verdict != ["ok"]:
        raise DrillFailure(f"{database.name} is damaged: {verdict}")
    return connection


def read_vault_as_killed(vault: Path, *, copies: Path, pages: list[Page]) -> VaultOnDisk:
    with closing(_copy_as_killed(vault / NOTES_DATABASE, copies / "notes")) as notes_copy:
        rows = [
            StoredNote(
                note_id=row["id"], parent=row["parent_id"], previous=row["prev_id"], following=row["next_id"], revision=row["revision"],
            ) for row in notes_copy.execute("SELECT id, parent_id, prev_id, next_id, revision FROM notes")
        ]
        change_ids = frozenset(row["change_id"] for row in notes_copy.execute("SELECT change_id FROM applied_changes"))
    with closing(_copy_as_killed(vault / FILES_CATALOG, copies / "files")) as catalog_copy:
        file_revisions = {row["id"]: row["content_revision"] for row in catalog_copy.execute("SELECT id, content_revision FROM files")}
        blob_ids = [row["blob_id"] for table in BLOB_TABLES for row in catalog_copy.execute(f"SELECT blob_id FROM {table}")]
    on_disk = {path.stem for path in (vault / "files" / "blobs").glob("*/*.mlb")}
    lost = sorted(set(blob_ids) - on_disk)
    if lost:
        raise DrillFailure(f"the catalog names {len(lost)} stored files that are not on disk: {lost}")
    known_files = {file_id for page in pages for file_id in page.files}
    never_heard_of = tuple(sorted(set(file_revisions) - known_files))
    uploads_on_their_way = sum(page.unanswered is not None and page.unanswered.kind == "upload" for page in pages)
    if len(never_heard_of) > uploads_on_their_way:
        raise DrillFailure(f"{len(never_heard_of)} unknown files, with {uploads_on_their_way} uploads on their way")
    return VaultOnDisk(
        children=children_in_order(rows), revisions={row.note_id: row.revision for row in rows}, change_ids=change_ids,
        file_revisions=file_revisions, files_never_heard_of=never_heard_of,
    )


def _require_only_the_killed_server_ended_it(works: list[Future[None]], server: Server) -> None:
    """A page stops with the error of a connection that broke; any other says what went wrong."""
    for work in works:
        error = work.exception()
        assert error is not None, "a page works until its server is gone"
        if not isinstance(error, (ConnectionError, http.client.HTTPException)):
            raise DrillFailure(f"a page stopped before the kill:\n{server.log_tail()}") from error


def _wait_for_the_moment(server: Server, progress: Progress, rng: random.Random, pool: ThreadPoolExecutor) -> None:
    latest_seconds = progress.wait_for(rng.randint(FEWEST_ANSWERS_BEFORE_KILL, MOST_ANSWERS_BEFORE_KILL))
    if rng.random() < KILLS_AT_A_WRITE:
        error = pool.submit(server.wait_for_write).exception()
        # A log goes with the last connection to it, once its change is written: that is the moment.
        # On Windows a file on its way out refuses a look.
        if error is not None and not isinstance(error, (FileNotFoundError, PermissionError)):
            raise error
    else:
        # Anywhere within the next change, on a slow computer too.
        time.sleep(rng.uniform(0, latest_seconds))


def run_round(*, server: Server, account: Account, pages: list[Page], rng: random.Random, copies: Path, tally: Tally) -> None:
    progress = Progress()
    with ThreadPoolExecutor(max_workers=len(pages) + ONE_WATCHER) as pool:
        works = [pool.submit(page.work, progress) for page in pages]
        for work in works:
            work.add_done_callback(progress.page_stopped)
        try:
            _wait_for_the_moment(server, progress, rng, pool)
        finally:
            # The pages stop only when their server is gone, whatever happened here.
            server.kill()
        wait(works, timeout=PAGES_STOP_TIMEOUT_SECONDS)
    _require_only_the_killed_server_ended_it(works, server)
    disk = read_vault_as_killed(server.vault, copies=copies, pages=pages)
    server.start()
    account.sign_in_again(pages[0])
    for page in pages:
        page.check(disk, tally)
    tally.rounds += 1


def run_drill(*, profile: str, rounds: int, seed: int, folder: Path) -> Tally:
    if rounds < 1:
        raise RuntimeError("a drill has at least one kill")
    if folder.exists() and any(folder.iterdir()):
        raise RuntimeError(f"{folder} is not empty: name a new folder")
    rng = random.Random(seed)
    server = Server(folder=folder, profile=profile, port=_free_port(), https_port=_free_port())
    account = Account(profile=profile, rng=random.Random(rng.random()))
    pages = [
        Page(name=f"page {number}", server=server, account=account, rng=random.Random(rng.random()))
        for number in range(1, PAGES + 1)
    ]
    tally = Tally(rounds=0, answered=Counter(), on_their_way_stored=Counter(), on_their_way_not_stored=Counter())
    try:
        server.start()
        account.set_up(pages[0])
        for page in pages:
            page.set_up()
        for number in range(1, rounds + 1):
            run_round(server=server, account=account, pages=pages, rng=rng, copies=folder / f"as-killed-{number}", tally=tally)
        for page in pages:
            page.check_everything()
    finally:
        server.stop_if_running()
    if not tally.on_their_way_stored and not tally.on_their_way_not_stored:
        raise DrillFailure("no kill met a change on its way, so nothing was tried")
    return tally


def main(argv: list[str]) -> None:
    parser = argparse.ArgumentParser(description="Kill a MetaList server at random moments and check that nothing saved is lost")
    parser.add_argument("--profile", choices=(PERSONAL, HOSTED), required=True)
    parser.add_argument("--rounds", type=int, required=True)
    parser.add_argument("--seed", type=int, required=True)
    parser.add_argument("--folder", type=Path, required=True)
    chosen = parser.parse_args(argv)
    tally = run_drill(profile=chosen.profile, rounds=chosen.rounds, seed=chosen.seed, folder=chosen.folder.resolve())
    print("\n".join(tally.lines()))


if __name__ == "__main__":
    main(sys.argv[1:])
