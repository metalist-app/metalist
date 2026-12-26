"""The kill drill (scripts/kill_drill.py): its rules report each way a change can be lost, doubled
or half there, and a few real kills of each profile. Longer runs are by hand (docs/testing/harness.md)."""

from __future__ import annotations

from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
import random
import subprocess
import sys
import threading

import pytest

from scripts.kill_drill import DrillFailure, Progress, Tally, _wait_for_the_moment, run_round
from scripts.kill_drill_model import (
    AFTER, BEFORE, NEW_NOTE, StoredNote, Tree, children_in_order, moved, named, outline, removed, saved,
    settle, with_new_child, with_new_sibling,
)

ROOT = Path(__file__).resolve().parents[2]
# Four kills take 10 s here; a slow GitHub machine gets time, a drill that hangs does not get the job's.
DRILL_TIMEOUT_SECONDS = 300

# root > (shelf 1 > (a > a1, b)), shelf 2 > c
TREE = Tree(
    root="root",
    children={"root": ("s1", "s2"), "s1": ("a", "b"), "s2": ("c",), "a": ("a1",), "a1": (), "b": (), "c": ()},
    texts={note_id: note_id for note_id in ("root", "s1", "s2", "a", "a1", "b", "c")},
    revisions={note_id: 1 for note_id in ("root", "s1", "s2", "a", "a1", "b", "c")},
)


def _texts(tree: Tree):
    return outline(tree.root, children=tree.children, detail=tree.texts, known=TREE.texts)


def _settle(found, *, after, was_answered, has_receipt):
    return settle(
        found=found, before=_texts(TREE), after=after, was_answered=was_answered, has_receipt=has_receipt, what="a change",
    )


def test_the_changes_a_page_expects_of_its_notes() -> None:
    assert saved(TREE, note_id="a", text="new").texts["a"] == "new"
    assert saved(TREE, note_id="a", text="new").revisions["a"] == 2
    assert with_new_child(TREE, parent="s1").children["s1"] == (NEW_NOTE, "a", "b")
    assert with_new_sibling(TREE, after="a").children["s1"] == ("a", NEW_NOTE, "b")
    assert moved(TREE, note_id="a", sibling="c", position=BEFORE).children["s2"] == ("a", "c")
    assert moved(TREE, note_id="a", sibling="c", position=AFTER).children["s1"] == ("b",)
    assert moved(TREE, note_id="a", sibling="b", position=AFTER).children["s1"] == ("b", "a")
    assert set(removed(TREE, note_id="a").texts) == {"root", "s1", "s2", "b", "c"}
    assert named(with_new_child(TREE, parent="b"), new_note_id="n").children["b"] == ("n",)


def test_a_change_on_its_way_is_there_whole_or_not_at_all() -> None:
    after = with_new_sibling(saved(TREE, note_id="a", text="new"), after="a")

    assert _settle(_texts(after), after=_texts(after), was_answered=False, has_receipt=True).is_stored is True
    assert _settle(_texts(TREE), after=_texts(after), was_answered=False, has_receipt=False).is_stored is False
    for half in (saved(TREE, note_id="a", text="new"), with_new_sibling(TREE, after="a")):
        with pytest.raises(DrillFailure, match="neither as the page was told"):
            _settle(_texts(half), after=_texts(after), was_answered=False, has_receipt=True)


def test_a_lost_or_doubled_change_is_reported() -> None:
    once = with_new_child(TREE, parent="b")
    twice = Tree(
        root="root", children={**TREE.children, "b": ("n1", "n2"), "n1": (), "n2": ()},
        texts={**TREE.texts, "n1": "", "n2": ""}, revisions={**TREE.revisions, "n1": 1, "n2": 1},
    )
    with pytest.raises(DrillFailure, match="neither as the page was told"):
        _settle(_texts(twice), after=_texts(once), was_answered=False, has_receipt=True)
    with pytest.raises(DrillFailure, match="had answered this change, and it is not there"):
        _settle(_texts(TREE), after=_texts(once), was_answered=True, has_receipt=False)
    with pytest.raises(DrillFailure, match="not as the page was told"):
        _settle(_texts(removed(TREE, note_id="c")), after=None, was_answered=False, has_receipt=None)


def test_a_change_id_recorded_without_its_change_or_the_other_way_is_reported() -> None:
    after = _texts(with_new_child(TREE, parent="b"))
    for found, has_receipt in ((after, False), (_texts(TREE), True)):
        with pytest.raises(DrillFailure, match="its change ID is recorded"):
            _settle(found, after=after, was_answered=False, has_receipt=has_receipt)


def _note(note_id: str, parent: str | None, previous: str | None, following: str | None) -> StoredNote:
    return StoredNote(note_id=note_id, parent=parent, previous=previous, following=following, revision=1)


def test_a_broken_list_of_notes_is_reported() -> None:
    whole = [_note("a", None, None, "b"), _note("b", None, "a", None), _note("c", "a", None, None)]
    assert children_in_order(whole) == {None: ("a", "b"), "a": ("c",), "b": (), "c": ()}

    for broken, words in (
        ([_note("a", None, None, "b")], "breaks after a"),
        ([_note("a", None, None, "b"), _note("b", None, None, None)], "2 first notes"),
        ([_note("a", None, None, "b"), _note("b", None, "c", None)], "breaks after a"),
        ([_note("a", None, None, None), _note("b", None, "c", "c"), _note("c", None, "b", "b")], "outside its list"),
        ([_note("a", "gone", None, None)], "which is not there"),
    ):
        with pytest.raises(DrillFailure, match=words):
            children_in_order(broken)


class _PageOfServer:
    """Works until its server is killed, as a drill's page does."""

    def __init__(self, killed: threading.Event) -> None:
        self._killed = killed

    def work(self, progress: Progress) -> None:
        while not self._killed.wait(timeout=0.001):
            progress.answered(seconds=0.001)
        raise ConnectionResetError


class _ServerThatCannotBeWatched:
    def __init__(self, error: OSError) -> None:
        self.killed = threading.Event()
        self._error = error

    def wait_for_write(self) -> None:
        raise self._error

    def kill(self) -> None:
        self.killed.set()


class _AlwaysAimsAtAWrite(random.Random):
    def random(self) -> float:
        return 0.0


def test_an_error_before_the_kill_ends_the_drill(tmp_path: Path) -> None:
    """The pages stop only with their server: left running, they changed its vault for hours
    (2026-12-26, a drill whose look at the log failed)."""
    server = _ServerThatCannotBeWatched(OSError("the log cannot be read"))
    tally = Tally(rounds=0, answered=Counter(), on_their_way_stored=Counter(), on_their_way_not_stored=Counter())
    # Without the fix the round never returns; this ends it, and the test fails.
    rescue = threading.Timer(20, server.killed.set)
    rescue.start()
    try:
        with pytest.raises(OSError, match="the log cannot be read"):
            run_round(
                server=server, account=None, pages=[_PageOfServer(server.killed)], rng=_AlwaysAimsAtAWrite(1),
                copies=tmp_path, tally=tally,
            )
        assert rescue.is_alive(), "only the rescue ended the round"
    finally:
        rescue.cancel()


@pytest.mark.parametrize("error", [FileNotFoundError(), PermissionError()], ids=["gone", "on its way out"])
def test_a_log_removed_during_a_look_is_the_moment_to_kill(error: OSError) -> None:
    """SQLite removes the write-ahead log with the last connection to it."""
    progress = Progress()
    for _ in range(100):
        progress.answered(seconds=0.001)
    with ThreadPoolExecutor(max_workers=1) as pool:
        _wait_for_the_moment(_ServerThatCannotBeWatched(error), progress, _AlwaysAimsAtAWrite(1), pool)


@pytest.mark.parametrize("profile", [
    "personal",
    # One process holds a hosted vault's database, which only POSIX can do (vault_lock.py).
    pytest.param("hosted", marks=pytest.mark.skipif(sys.platform == "win32", reason="POSIX only")),
])
def test_nothing_the_page_was_told_is_lost_when_the_server_is_killed(profile: str, tmp_path: Path) -> None:
    """The drill runs in a process of its own: the servers it kills are the ones it started, in a
    folder and on ports of their own (tests/conftest.py refuses a server started here)."""
    drill = subprocess.run(
        [
            sys.executable, str(ROOT / "scripts" / "kill_drill.py"), "--profile", profile, "--rounds", "4", "--seed", "7",
            "--folder", str(tmp_path / "drill"),
        ],
        cwd=ROOT, capture_output=True, text=True, encoding="utf-8", check=False, timeout=DRILL_TIMEOUT_SECONDS,
    )
    assert drill.returncode == 0, drill.stdout + drill.stderr
    assert "4 kills" in drill.stdout
