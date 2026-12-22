"""One editor per root note (multi-view editing step 4; docs/design/multi-view-editing.md §3
and "Step 4's cases").

A view (a browser tab or the installed phone app, named by its X-Metalist-Tab-Id) editing any note
under a root note holds that root: every other view's change to it is refused, its content, tags,
collapse state and children at any depth, its deletion, and moving notes into or out of it. Moving
the root itself among the roots, and changing its neighbours, stay open. The note writes check it
(app/db/notes_sql.py, require_writable): the one place every change to a note passes.

A view says what it edits in each status check (every 2 seconds while shown, about once a minute
while hidden) and each view request; its lock lasts while it is heard from and lapses
LEASE_SECONDS after. Take Over hands a root to another view: the holder may still save for
HANDOVER_SECONDS (it is told at its next check and saves its typing), then the new view edits.

A search being typed locks its search context's search the same way (case 10), for
SEARCH_LOCK_SECONDS after the last change or until the box is left.

Work with no view (background work, startup) and rewrites that leave every note's text as it was
(storage_rewrite: a new password re-encrypting the notes) are not checked.
"""

from __future__ import annotations

import hashlib
import re
from contextlib import contextmanager
from contextvars import ContextVar, Token
from dataclasses import dataclass
from threading import RLock
from time import monotonic
from typing import Dict, Iterator, Optional, Protocol

from app.db.session import note_change_refused
from app.services.input_errors import InputRejected

NO_VIEW = ""
EDITOR_PAGE_HEADER = "x-metalist-page"
EDITOR_SAVE_HEADER = "x-metalist-editor-save"
# A lock outlasts about three missed checks of a hidden tab (browsers slow its timers to once a minute).
LEASE_SECONDS = 180
# How long the view a root was taken from may still save it.
HANDOVER_SECONDS = 5
# Told it was taken over this close to the end of its handover, a view keeps its typing for copying
# rather than save it too late.
SAVE_MARGIN_SECONDS = 1
SEARCH_LOCK_SECONDS = 5

IN_ANOTHER_TAB = "in another tab"
ON_YOUR_PHONE = "on your phone"
ON_ANOTHER_COMPUTER = "on another computer"
_PHONE_AGENT = re.compile(r"iPhone|iPad|Android|Mobile", re.IGNORECASE)


class SearchLockedElsewhere(InputRejected):
    """A search typed while another view types that context's search."""


class ComposerLockedElsewhere(InputRejected):
    """A question typed for the AI while another view types one (step 5, case 11)."""


class NoteLockedElsewhere(InputRejected):
    """A change to a root another view is editing: answered as rejected input (main.py), naming the
    root so the browser opens its marker."""

    def __init__(self, *, root_id: str, where: str) -> None:
        super().__init__(f"This note is being edited {where}. Try again once editing ends there.")
        self.root_id = root_id
        self.where = where


@dataclass
class _View:
    browser: str
    is_phone: bool
    heard_at: float


@dataclass
class _Lock:
    view_id: str
    # Taken over: the view it was taken from, which may save until the handover ends.
    handing_over_from: str
    handover_until: float


@dataclass(frozen=True)
class _TakenFrom:
    # Where the root went, and whether it was taken for a change there (a fold, a tick) rather
    # than to edit it: the view it was taken from says "Editing ended" then, not "moved".
    where: str
    is_for_change: bool


@dataclass
class _SearchLock:
    view_id: str
    until: float


@dataclass
class _ComposerLock:
    view_id: str
    text: str


@dataclass(frozen=True)
class _RequestView:
    view_id: str
    page_id: str


@dataclass
class _EditorPage:
    page_id: str
    last_save: str
    leaving_after: str


_request_view: ContextVar[_RequestView] = ContextVar("edit_locks_request_view", default=_RequestView(view_id=NO_VIEW, page_id=""))
_rewriting_storage: ContextVar[bool] = ContextVar("edit_locks_rewriting_storage", default=False)


def browser_of(token: str) -> str:
    """The sign-in a view uses, as a digest: views of one browser share it."""
    assert isinstance(token, str) and token, "a view is signed in"
    return hashlib.sha256(token.encode()).hexdigest()


class _NoteRecord(Protocol):
    @property
    def id(self) -> str: ...

    @property
    def parent_id(self) -> Optional[str]: ...


class _NoteTree(Protocol):
    def get_note(self, note_id: str) -> _NoteRecord: ...

    def has_note(self, note_id: str) -> bool: ...


class _Notes:
    """The note tree the locks read. The note store hands itself over when it loads
    (note_store.py): it imports the note writes, which check here, so this module cannot import it."""

    tree: Optional[_NoteTree] = None


def attach_note_tree(tree: _NoteTree) -> None:
    assert _Notes.tree is None, "the note store attaches once"
    _Notes.tree = tree


def _tree() -> _NoteTree:
    assert _Notes.tree is not None, "the note store attaches itself when it loads"
    return _Notes.tree


def root_of(note_id: str) -> str:
    current = _tree().get_note(note_id)
    while current.parent_id is not None:
        current = _tree().get_note(current.parent_id)
    return current.id


class EditLocks:
    def __init__(self) -> None:
        self._lock = RLock()
        self._views: Dict[str, _View] = {}
        self._roots: Dict[str, _Lock] = {}
        # Reloads reuse the tab ID. A departure belongs only to one document.
        self._pages: dict[str, _EditorPage] = {}
        self._departed: dict[tuple[str, str], float] = {}
        self._searches: Dict[str, _SearchLock] = {}
        # The AI message box: the view typing a question, and its text, shown in the others.
        self._composer: Optional[_ComposerLock] = None
        # Views whose root was taken over, with where it went: told once, at their next check.
        self._taken_from: Dict[str, _TakenFrom] = {}
        # Roots another view moved while they were edited: kept in place on the editor's screen.
        self._moved_elsewhere: set[str] = set()
        self._revision = 0
        # Of those changes, the ones to each view's own lock alone (taken free, released, lapsed):
        # they change no marker that view shows, so they are left out of the revision it is told.
        self._own_changes: Dict[str, int] = {}

    # --- Who asks ----------------------------------------------------------------------------

    def enter_request(self, *, view_id: str, token: str, user_agent: str, page_id: str) -> Token:
        """A signed-in view's request: it is heard from, and its writes are checked as its own."""
        self.heard_from(view_id=view_id, token=token, user_agent=user_agent)
        return _request_view.set(_RequestView(view_id=view_id, page_id=page_id))

    def heard_from(self, *, view_id: str, token: str, user_agent: str) -> None:
        """Any request of a signed-in view, its status checks included: its locks last."""
        if not isinstance(view_id, str) or not view_id:
            raise ValueError("a view's request names the view")
        with self._lock:
            self._views[view_id] = _View(
                browser=browser_of(token), is_phone=_PHONE_AGENT.search(user_agent) is not None, heard_at=monotonic(),
            )

    @staticmethod
    def leave_request(token: Token) -> None:
        _request_view.reset(token)

    @staticmethod
    def request_view_id() -> str:
        return _request_view.get().view_id

    @staticmethod
    @contextmanager
    def storage_rewrite() -> Iterator[None]:
        """Writes that leave every note as the user sees it (re-encryption): not checked."""
        token = _rewriting_storage.set(True)
        try:
            yield
        finally:
            _rewriting_storage.reset(token)

    def _where_locked(self, view_id: str, holder_id: str) -> str:
        holder = self._views[holder_id]
        if view_id in self._views and self._views[view_id].browser == holder.browser:
            return IN_ANOTHER_TAB
        if holder.is_phone:
            return ON_YOUR_PHONE
        return ON_ANOTHER_COMPUTER

    def _is_heard_locked(self, view_id: str, now: float) -> bool:
        return view_id in self._views and now - self._views[view_id].heard_at < LEASE_SECONDS

    def _live_lock_locked(self, root_id: str, now: float) -> Optional[_Lock]:
        if root_id not in self._roots:
            return None
        lock = self._roots[root_id]
        if self._is_heard_locked(lock.view_id, now):
            return lock
        self._release_root_locked(root_id)
        return None

    def _release_root_locked(self, root_id: str) -> None:
        holder_id = self._roots[root_id].view_id
        del self._roots[root_id]
        self._moved_elsewhere.discard(root_id)
        self._count_own_change_locked(holder_id)

    def _take_free_root_locked(self, root_id: str, view_id: str) -> None:
        self._roots[root_id] = _Lock(view_id=view_id, handing_over_from=NO_VIEW, handover_until=0.0)
        self._count_own_change_locked(view_id)

    def _count_own_change_locked(self, view_id: str) -> None:
        """A change to this view's own lock and nobody else's: news for every other view."""
        self._revision += 1
        if view_id not in self._own_changes:
            self._own_changes[view_id] = 0
        self._own_changes[view_id] += 1

    # --- Editing -----------------------------------------------------------------------------

    @staticmethod
    def request_page_id() -> str:
        return _request_view.get().page_id

    def _retire_page_locked(self, view_id: str, page_id: str) -> None:
        now = monotonic()
        self._departed = {key: end for key, end in self._departed.items() if end > now}
        self._departed[view_id, page_id] = now + LEASE_SECONDS

    def _accept_page_locked(self, view_id: str, page_id: str) -> bool:
        if not page_id:
            return True  # Clients loaded before page IDs still use the lease.
        identity = (view_id, page_id)
        if identity in self._departed and self._departed[identity] > monotonic():
            return False
        if view_id in self._pages:
            current = self._pages[view_id]
            if current.page_id == page_id:
                return not current.leaving_after
            self._retire_page_locked(view_id, current.page_id)
        self._pages[view_id] = _EditorPage(page_id=page_id, last_save="", leaving_after="")
        return True

    def depart(self, *, view_id: str, page_id: str, after_save: str) -> None:
        """A close and its last keepalive save can arrive in either order."""
        with self._lock:
            if not page_id:
                return
            if view_id not in self._pages or self._pages[view_id].page_id != page_id:
                self._retire_page_locked(view_id, page_id)
                return
            page = self._pages[view_id]
            if after_save and after_save != page.last_save:
                page.leaving_after = after_save
                return
            self._retire_page_locked(view_id, page_id)
            del self._pages[view_id]
            for root in [key for key, lock in self._roots.items() if lock.view_id == view_id]:
                self._release_root_locked(root)

    def saved(self, *, view_id: str, page_id: str, save_id: str) -> None:
        with self._lock:
            if view_id not in self._pages or self._pages[view_id].page_id != page_id:
                return
            page = self._pages[view_id]
            page.last_save = save_id
            if save_id and save_id == page.leaving_after:
                self.depart(view_id=view_id, page_id=page_id, after_save="")

    def sync_editing(self, *, view_id: str, note_id: str, tells_taken: bool, page_id: str) -> Dict[str, object]:
        """What the view edits now ("" for nothing): it holds that note's root, or is told why not.
        Answers {} when it holds it (or edits nothing); {"rootId", "lockedWhere"} when another view
        holds it; with tells_taken (its status check), {"rootId", "takenWhere", "maySave",
        "isForChange"} once when it was taken over from this view (maySave: its typing can still be
        saved; isForChange: taken for a change there, not to edit)."""
        with self._lock:
            now = monotonic()
            if not self._accept_page_locked(view_id, page_id):
                return {}
            held = [root_id for root_id, lock in self._roots.items() if lock.view_id == view_id]
            if view_id in self._taken_from and not tells_taken:
                return {}
            if view_id in self._taken_from:
                taken_from = self._taken_from.pop(view_id)
                told = {"takenWhere": taken_from.where, "isForChange": taken_from.is_for_change}
                for root_id, taken in self._roots.items():
                    if taken.handing_over_from == view_id:
                        may_save = now + SAVE_MARGIN_SECONDS < taken.handover_until
                        return {"rootId": root_id, "maySave": may_save, **told}
                return {"rootId": "", "maySave": False, **told}
            # Taken over from this view, which has now left that root: the handover is done.
            for root_id, handed_over in self._roots.items():
                if handed_over.handing_over_from == view_id and (note_id == "" or root_of(note_id) != root_id):
                    handed_over.handing_over_from = NO_VIEW
            if note_id == "" or not _tree().has_note(note_id):
                for root_id in held:
                    self._release_root_locked(root_id)
                return {}
            root_id = root_of(note_id)
            lock = self._live_lock_locked(root_id, now)
            if lock is not None and lock.view_id != view_id:
                # The poll that delivered the takeover may also start a refresh.
                # The outgoing editor still owns its draft until it saves and leaves.
                if lock.handing_over_from == view_id and now < lock.handover_until:
                    return {}
                return {"rootId": root_id, "lockedWhere": self._where_locked(view_id, lock.view_id)}
            for other in held:
                if other != root_id:
                    self._release_root_locked(other)
            if lock is None:
                self._take_free_root_locked(root_id, view_id)
            return {}

    def take_over(self, *, view_id: str, note_id: str, is_for_change: bool) -> bool:
        """Take the root of note_id for this view, to edit it or (is_for_change) to make a change
        there. True once the view it was taken from has let it go (saved and left, or its handover
        time passed)."""
        with self._lock:
            now = monotonic()
            root_id = root_of(note_id)
            lock = self._live_lock_locked(root_id, now)
            if lock is None:
                self._take_free_root_locked(root_id, view_id)
                return True
            if lock.view_id != view_id:
                where = self._where_locked(lock.view_id, view_id)
                self._taken_from[lock.view_id] = _TakenFrom(where=where, is_for_change=is_for_change)
                self._roots[root_id] = _Lock(
                    view_id=view_id, handing_over_from=lock.view_id, handover_until=now + HANDOVER_SECONDS,
                )
                self._moved_elsewhere.discard(root_id)
                self._revision += 1
                return False
            if lock.handing_over_from != NO_VIEW and now >= lock.handover_until:
                lock.handing_over_from = NO_VIEW
            return lock.handing_over_from == NO_VIEW

    def locked_roots_for(self, *, view_id: str) -> Dict[str, str]:
        """The roots other views edit, with where, as this view shows them."""
        with self._lock:
            now = monotonic()
            shown: Dict[str, str] = {}
            for root_id in list(self._roots):
                lock = self._live_lock_locked(root_id, now)
                if lock is not None and lock.view_id != view_id:
                    shown[root_id] = self._where_locked(view_id, lock.view_id)
            return shown

    def was_moved_elsewhere(self, *, root_id: str) -> bool:
        with self._lock:
            return root_id in self._moved_elsewhere

    def revision(self, *, view_id: str) -> int:
        """Rises, for this view, when another view's lock on a root is taken, released, lapses or
        is taken over: the view shows the markers again, and refreshes its notes for it. Its own
        start and end of editing change no marker it shows and are left out: a view alone drew its
        whole list again a second after every edit it started or left, and a click in that moment
        was ignored (2026-11-26). A search or an AI question being typed reaches the other views by
        their own revisions (the shared search contexts', the AI chat's live state), not this one:
        a view alone refreshed its whole list for its own search typing (2026-11-15)."""
        with self._lock:
            now = monotonic()
            for root_id in list(self._roots):
                self._live_lock_locked(root_id, now)
            for tab_id in list(self._searches):
                self._live_search_lock_locked(tab_id, now)
            if view_id not in self._own_changes:
                return self._revision
            return self._revision - self._own_changes[view_id]

    # --- Writes ------------------------------------------------------------------------------

    def _require_root_writable_locked(self, root_id: str, view_id: str, now: float) -> None:
        lock = self._live_lock_locked(root_id, now)
        if lock is None or lock.view_id == view_id:
            return
        if lock.handing_over_from == view_id and now < lock.handover_until:
            return
        note_change_refused()
        raise NoteLockedElsewhere(root_id=root_id, where=self._where_locked(view_id, lock.view_id))

    def require_writable(self, *, note_id: str) -> None:
        """A change to this note's text, tags, collapse state, or its place under its parent."""
        view_id = self.request_view_id()
        if view_id == NO_VIEW or _rewriting_storage.get() or not _tree().has_note(note_id):
            return
        with self._lock:
            self._require_root_writable_locked(root_of(note_id), view_id, monotonic())

    def require_parent_writable(self, *, parent_id: Optional[str]) -> None:
        """A note added under parent_id, or moved there."""
        if parent_id is not None:
            self.require_writable(note_id=parent_id)

    def require_links_writable(self, *, note_id: str, changes: Dict[str, object]) -> None:
        """A note's place changing (parent, neighbours) or its collapse state. A root's neighbours
        changing is no change to it: moving a root that is being edited stays open."""
        view_id = self.request_view_id()
        if view_id == NO_VIEW or _rewriting_storage.get() or not _tree().has_note(note_id):
            return
        record = _tree().get_note(note_id)
        is_root_staying_root = record.parent_id is None and (
            "parent_id" not in changes or changes["parent_id"] is None
        )
        if is_root_staying_root and "is_collapsed" not in changes:
            with self._lock:
                lock = self._live_lock_locked(note_id, monotonic())
                # Moved itself (its own write names its parent, app/usecases/move.py): kept in place
                # for its editor. A neighbour's move changes only its prev or next, and shows.
                if lock is not None and lock.view_id != view_id and "parent_id" in changes:
                    self._moved_elsewhere.add(note_id)
            return
        self.require_writable(note_id=note_id)
        if "parent_id" in changes:
            parent_id = changes["parent_id"]
            assert parent_id is None or isinstance(parent_id, str), "a parent is a note id or none"
            self.require_parent_writable(parent_id=parent_id)

    # --- Search lock -------------------------------------------------------------------------

    def _live_search_lock_locked(self, tab_id: str, now: float) -> Optional[_SearchLock]:
        if tab_id not in self._searches:
            return None
        lock = self._searches[tab_id]
        if now < lock.until and self._is_heard_locked(lock.view_id, now):
            return lock
        del self._searches[tab_id]
        return None

    def note_search_typed(self, *, view_id: str, tab_id: str) -> None:
        """This view changed the search of tab_id: refused while another view types it, else locked
        for SEARCH_LOCK_SECONDS more."""
        with self._lock:
            now = monotonic()
            lock = self._live_search_lock_locked(tab_id, now)
            if lock is not None and lock.view_id != view_id:
                raise SearchLockedElsewhere(f"This search is being typed {self._where_locked(view_id, lock.view_id)}.")
            self._searches[tab_id] = _SearchLock(view_id=view_id, until=now + SEARCH_LOCK_SECONDS)

    def release_search(self, *, view_id: str) -> None:
        """The view left its search box."""
        with self._lock:
            for tab_id in [tab_id for tab_id, lock in self._searches.items() if lock.view_id == view_id]:
                del self._searches[tab_id]

    def searches_locked(self) -> list[str]:
        """The search contexts whose search a view is typing, by id."""
        with self._lock:
            now = monotonic()
            return sorted(tab_id for tab_id in list(self._searches) if self._live_search_lock_locked(tab_id, now) is not None)

    def search_locks_for(self, *, view_id: str) -> Dict[str, str]:
        with self._lock:
            now = monotonic()
            shown: Dict[str, str] = {}
            for tab_id in list(self._searches):
                lock = self._live_search_lock_locked(tab_id, now)
                if lock is not None and lock.view_id != view_id:
                    shown[tab_id] = self._where_locked(view_id, lock.view_id)
            return shown

    # --- AI message box ----------------------------------------------------------------------

    def _live_composer_locked(self, now: float) -> Optional[_ComposerLock]:
        composer = self._composer
        if composer is None:
            return None
        if self._is_heard_locked(composer.view_id, now):
            return composer
        self._composer = None
        return None

    def note_composer_typed(self, *, view_id: str, text: str) -> None:
        """This view types a question for the AI: refused while another view types one, else the
        box is this view's, its text shown in the others, until it is left or sent (case 11)."""
        if not isinstance(text, str):
            raise InputRejected("The question must be text.")
        with self._lock:
            composer = self._live_composer_locked(monotonic())
            if composer is not None and composer.view_id != view_id:
                raise ComposerLockedElsewhere(
                    f"A question is being typed {self._where_locked(view_id, composer.view_id)}.")
            self._composer = _ComposerLock(view_id=view_id, text=text)

    def release_composer(self, *, view_id: str) -> None:
        """The view left its message box, or sent the question."""
        with self._lock:
            if self._composer is not None and self._composer.view_id == view_id:
                self._composer = None

    def composer_for(self, *, view_id: str) -> Dict[str, str]:
        """Another view's question being typed, with where, as this view shows it; {} for none."""
        with self._lock:
            composer = self._live_composer_locked(monotonic())
            if composer is None or composer.view_id == view_id:
                return {}
            return {"where": self._where_locked(view_id, composer.view_id), "text": composer.text}

    # --- Ending ------------------------------------------------------------------------------

    def forget_browsers(self, *, tokens: list[str]) -> None:
        """Signed out: every view of these sign-ins lets go of what it edits."""
        browsers = {browser_of(token) for token in tokens}
        with self._lock:
            gone = {view_id for view_id, view in self._views.items() if view.browser in browsers}
            self._forget_views_locked(gone)

    def forget_all_but(self, *, token: str) -> None:
        """Every sign-in but this one ended (a new password)."""
        kept = browser_of(token)
        with self._lock:
            self._forget_views_locked({view_id for view_id, view in self._views.items() if view.browser != kept})

    def reset(self) -> None:
        """The vault locked, or its runtime started again."""
        with self._lock:
            self._forget_views_locked(set(self._views))

    def _forget_views_locked(self, gone: set[str]) -> None:
        for root_id in [root_id for root_id, lock in self._roots.items() if lock.view_id in gone]:
            self._release_root_locked(root_id)
        for tab_id in [tab_id for tab_id, lock in self._searches.items() if lock.view_id in gone]:
            del self._searches[tab_id]
        if self._composer is not None and self._composer.view_id in gone:
            self._composer = None
        self._departed = {key: end for key, end in self._departed.items() if key[0] not in gone}
        for view_id in gone:
            if view_id in self._pages:
                del self._pages[view_id]
            del self._views[view_id]
            if view_id in self._taken_from:
                del self._taken_from[view_id]
            # A view that comes back is told every change again: one more refresh, nothing missed.
            if view_id in self._own_changes:
                del self._own_changes[view_id]


edit_locks = EditLocks()
