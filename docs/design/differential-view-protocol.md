# Differential View Protocol

Agreed, not built (2026-10-26): several views on one vault at once, each signed in, with editing locked per root note (`docs/design/multi-view-editing.md`). Moves and saves from other views reach a view live, and the edited root keeps its place on its editor's screen, as `keep_edited_root_in_place` does for sorted tabs.

## Overview
- `POST /api2/notes/view` now serves two flows:
  - **Bootstrap**: the server returns a compact `structure` chunk for initial load.
  - **Incremental**: after bootstrap, the server diffs against the tab’s warm view and returns `diffOps` (insert/move/remove instructions) plus sparse payloads.
- The server keeps a **warm view** per `(clientId, tabId)`: the last view it sent that tab (hierarchy, per-note hashes, locks). The browser therefore sends no hashes or structure, only which roots it can currently see.
- The loaded roots form a **band** around the visible roots, so the DOM, the warm view, and per-request render work stay bounded however far the user scrolls.
- Legacy `/api/*` routes remain blocked.

## Changes and their view in one request

Everything one action changes, and the list after it, travel in one request:
`POST /api2/notes/changes-view` (`app/api/routes/note_changes.py`, built 2026-12-23).
Before, leaving a note, ticking a box or undoing sent a save, a change, its
search credit and the list one after the other, each waiting for the one before:
up to four times the connection's delay on a hosted MetaList.

The body is the view request below plus:

| Field | Meaning |
| --- | --- |
| `changes` | One to eight `{ kind, noteId, fields }`, run in the order sent. `noteId` is empty for a change about no single note. |
| `editsAnsweredNote` | The view opens the note a change made or pasted, whatever `editingNoteId` names. |
| `viewport` | Where the changes' undo steps go back to. |

A change's `fields` are those of its own route without `clientId`,
`undoContext` and `viewport`, which the request carries once. Each is checked
against that route's model before any change runs, and then runs that route's
own code. The plain routes stay for callers that need no list.

| Kinds | Sent for |
| --- | --- |
| `save` | The edited note's text and tags, always first. |
| `collapse`, `expand`, `collapse-many`, `collapse-subtree`, `collapse-view` | Fold arrows, an edited folded note left open, the fold commands. |
| `move`, `move-to-top`, `move-to-bottom`, `indent`, `outdent` | Moving, by key, by command or dragged. |
| `new-top`, `new-sibling`, `new-child`, `new-with-text`, `split`, `paste-sibling`, `paste-child` | Making notes. `new-with-text`: a note made with its text and tags in it, and not opened: a password, and an AI answer kept as a note on the phone. Its tags go beside the search's, and one undo takes it back. |
| `delete`, `undo`, `redo` | |
| `toggle-todo`, `toggle-task`, `toggle-callout`, `toggle-fold`, `tag-from-text`, `unformat`, `convert-file`, `resize-image` | Changes inside a note. |
| `accept-tag`, `reject-tag`, `propose-tags`, `open-proposals`, `resolve-proposals` | The AI's tag suggestions. |
| `prioritize`, `alphabetize`, `reset-updated`, `delete-view`, `tag-view`, `replace-text` | Commands on every shown note, or the whole vault. |
| `credit` | Search credit (`interactionType`) for the change before it. An empty `noteId` is the note that change made. A move earns it only when the note moved. |

**What it answers.** `snapshot` and `updateUUID` as for a view, plus
`outcomes` (one per change: what its own route answers, and its `kind`) and
`beforeChangeRevision`, the notes revision just before the first change.

- A done undo or redo also answers `endsEditing` (it removed the note being
  edited) and `shownRootId` (the top-level note to show it at), and the view is
  built for both.
- When a change had nothing to do (nothing to undo, nothing copied, the list in
  that order already, no suggestion left), there are only `outcomes`: the page
  says so and leaves its list and caret as they are.
- Everything runs in one transaction. A first change that is refused fails the
  request, as at its own route. One refused later leaves those before it
  standing and answers `refusedAt` with no view: the page sends the rest by
  itself and is told why. So text saved first is never lost to a paste that is
  refused. Any other failure undoes them all.
- A request carrying `searchInput` is refused before anything is written.
- The log has one `notes.change` line per change, with its kind and time.

**On the page.** Every action that changes notes and then shows the list goes
through `change-actions.js`:

- `actionChangeNotes` sends the edited note's unsaved text, the action's changes
  and the credit, and draws the answer. `NotesAPI.saveChange`, `moveChange` and
  their neighbours build each change; `answered(outcome)` on one reads its own
  answer before the list is drawn.
- `actionLeaveNoteAndChange` also leaves the edited note. **With nothing to
  store it is left at once. With unsaved text it is left when the answer says the
  text is stored**, so a save that fails keeps the note open with its text.
- Text can reach a note while the request that leaves it is out (dictation sends
  it with no key press). The answer was built without it, so it is not drawn: the
  text goes in a further request first, and the action's changes are not repeated.
- `actionChangeAndOpenNote` (`selection-actions.js`) opens the note a change made
  or pasted, before the answer is drawn and in a new editing pass. Only the pass
  that asked can hand over.
- **A new editing pass starts in `receiveAnswer`, never in `answered` or
  `onApplied`.** Started there, the list in the same answer belongs to another
  pass and is thrown away, and the page goes on comparing with the list from
  before. Make Bigger did this (2026-12-24, found before release): the undo after
  it left the picture and its tag at the new size. `runBeforeListIsDrawn`
  (`ui-actions.js`) now stops with an error when one does.
- The request waits its turn in the view queue, and its answer passes the same
  tab, query and editing-pass checks as any view (`actionRefreshAndMaybeSelect`'s
  `change`, `ui-actions.js`).
- `withCredit` (`search-interaction-service.js`) decides whether credit is asked
  for. With "count each note once per search" on, one that was not credited stays
  eligible.
- A fold and a move among the same siblings change no folder totals
  (`keepsFolderTotals`), so the folder read is skipped when no text was saved with
  it and `beforeChangeRevision` matches the last view shown. Everything else reads
  the tree as before.

**A lost answer.** A batch retry carries the same change ID. While the server
retains the receipt (seven days), it skips the changes on a repeat. After
pruning, a missing receipt cannot tell us whether the changes happened, so the
page sends nothing again that it first sent over a day ago (`change-resend.js`).
See the [retry model and replay experiment](../../models/README.md).
The server answers what the first request did (`outcomes` or
`refusedAt`) while it remembers it, and the page acts on that: a new note opens
and takes the typing. After a server restart only `alreadyApplied` is known: the
page then sends its save again by itself with the original base revision. An
unchanged note returns its revision. A conflicting edit is refused. Either way the tab's diff base is cleared and a full view is
read. The changes are never sent again to recover a view.

**Still more than one request:**

- A deletion is preceded by `outside-referrers`: how many other notes refer to
  the note decides whether the user is asked first ([references](../ui/references.md)).
- A press on a folded note's robot count: the folded notes open, then the note
  with the suggestions is edited as by a click.
- A note edited in a floating window: the window draws its own notes.
- Renaming a file, and running an `@shell` note.
- With the folder tree shown, its folders and counts are read after each view
  ([The folder tree](hosted-search-stall.md#the-folder-tree)). Nothing waits for them.

See the [latency measurements](hosted-search-stall.md#ordinary-arrow-clicks-and-other-actions).

## Search contexts and their view in one request

What an action makes of the search contexts, and the list after it, travel in one
request too: `POST /api2/notes/contexts-view`
(`app/api/routes/context_changes.py`, built 2026-12-23). Before, going to
another context sent the scroll of the one left, the tab shown and the list; a
new context took four requests; following a reference took five or six and loaded
a list that was replaced at once.

The body is the view request below plus `contextChanges`: `{ kind, fields }`, run
in the order sent, in one transaction, each through its own route's code and with
that route's fields (`clientId` and `undoContext` are the request's). All are
checked before any runs, and one that is refused fails the request with nothing
changed. Changing contexts changes no note, so a read-only vault takes them.

| Kinds | Sent for |
| --- | --- |
| `search`, `shown`, `scroll`, `reference-page` | What the server was not told of yet: a search typed, the tab shown, the scroll in each tab, what a reference page shows. They go first. |
| `credit-search` | A context chosen by hand: its search's tags are credited. |
| `folder`, `sort-mode`, `date-filter`, `file-filter`, `untagged-view` | A folder chosen in the tree, and View's choices. |
| `new-context` | A new context (`searchQuery` `""` lists every note), made and shown. |
| `open-reference` | A reference page opened from `fromTabId`, made and shown. |
| `delete-tab` | A context closed, or the pages gone back from. |

**What it answers.** `tabState`, as any tab-state request, then `snapshot` and
`updateUUID` as for a view.

- The view is of the context as the changes left it: its Untagged view always, and
  after `folder`, `new-context` and `open-reference` its search, which only the
  server knows. After the last two it is of the tab just made
  (`tabState.activeTabId`).
- With no `snapshot`, the context asked about is gone: another view deleted it a
  moment ago. The page changes nothing and hears of it with the contexts.
- `searchInput` may travel along (typing over the Untagged view ends it and runs
  the search).
- `searchContextsRevision.before` is the revision as the whole request found it, so
  the page takes none of its own changes for another view's.

**On the page.** `actionRefreshAndMaybeSelect` takes the changes as
`contextChange` and asks through `fetchContextsView`
(`tab-state-service.js`), the one writer of the contexts:

- It waits for a save on its way, collects what the server was not told of as the
  request leaves, and marks it as sent once it is answered. A request that fails
  leaves all of it to be sent again.
- `receive(tabState)` takes the tabs before the list is drawn. Text typed in a
  search box since the request left stays that tab's search.
- A switch shows the other context's rows at once, as they were left, and asks
  after (`switchToTabContext`). The tabs that close with it (`closes`) go in the
  same request. A new context or reference page is shown when its answer arrives.
- With the answer lost, the retry applies nothing twice (its change ID). The page
  then reads the tabs and the list again.

**Still more than one request:**

- Duplicating a context: the copy is made, then switched to.
- Text typed in a note is saved before the context changes: its undo step belongs to
  the context left.
- Closing a context that is not shown, moving one and showing or hiding the tree
  need no list: each is one plain request.
- A search link asks first whether a context with its search is open.

## Request Shape
```json
{
  "clientId": "client-uuid",
  "editingNoteId": null,
  "undoContext": "tab:tab-uuid|search:optional query",
  "search": "optional query",
  "tabId": "tab-uuid",
  "tabViewEmpty": false,
  "visibleTopRootId": "root-uuid-13",
  "visibleBottomRootId": "root-uuid-15",
  "isUntaggedView": false
}
```

### Notes
- Keys above are required.
- A fresh search from typing or pasting can also send `searchInput`, the text as typed. The `search` field is the executed query, so an open final quote can run closed without changing what the person typed. This request starts at the top with `tabViewEmpty` and no viewport anchors. It carries a change ID. The server checks the search lock, saves the shared search and resets only the requesting view's scroll in one write. The response includes the authoritative `tabState` beside `snapshot`. A repeat answered as already applied reads the state and the fresh view again without repeating the write.
- The tab-state service orders this change with other tab writes and consumes only the matching pending input. ModeContext still owns the executed query and the scroll position. A newer search can supersede the reply without losing its own pending write. Incomplete input, tab navigation and measured scroll changes keep their independent save paths.
- `visibleTopRootId` / `visibleBottomRootId`: the first and last root notes the browser can see (`null` when unknown, e.g. on first load). The server builds the band from them:
  - The band spans `ROOT_BAND_MARGIN` (75, `app/services/snapshot.py`) roots beyond each visible root.
  - <a id="the-first-window"></a>**The first window.** A list started at its top opens with 16 complete root trees, or more of them until they draw 32 notes, so one-line notes still fill a tall window. That covers a typed or pasted search, a folder, a sort order, a filter, Untagged, a new or duplicated context, a context not shown since the page loaded and the page itself, whenever `tabViewEmpty` comes with no place in the list (until 2026-12-24 only typed and pasted searches; the others loaded 76 roots). A list of up to 32 roots stays together. Once the expanded roots reach about 12,000 source characters the window can end earlier, keeping at least three roots when available. This estimates size without splitting a tree or truncating a note. When limited, the reported margin is the number sent. The total still counts all matches. Editing, find-reveal, Go to Bottom, cached switches and saved-position restoration keep the usual window. A context is restored to its saved root only when it was left scrolled down (`ModeContext.getTabOpeningRootId`): a root is recorded at the top as well.
  - **Loading more.** The browser looks at the edges 0.1 s after a scroll and every 0.8 s (`infinite-scroll-service.js`), and asks when fewer than half the margin of roots are left beyond the window. An edge moves out by at most 25 roots a request (`_BAND_STEP_ROOTS`), so the page is never held still for long; the next look asks for more until the margin is reached. The folder tree is read again only when notes changed since the last view.
  - An existing band edge stays put while it lies between half and twice the margin from the visible roots, so ordinary scrolling changes nothing and roots load or unload far from the viewport.
  - With no viewport report (a refresh after an action) the band is kept; a note being edited always lies inside it (if it is outside, the band is re-centred on it).
  - Folding or unfolding a note or embed in a loaded view omits the viewport anchors. The arrow can then animate its own tree without animating unrelated roots out of the list. The scroll poll can move the band without animations after the command. A cold view still reports the viewport.
  - **Sorted tabs freeze the edited root.** While a note is edited in a non-normal sort, `keep_edited_root_in_place` puts its root right after the nearest earlier root of the tab's previous view (the warm view's root order), or right before the nearest later one, instead of its new sorted place; in date-bucketed sorts it takes that neighbour's timestamp for `rootSortBuckets`. A root the tab never showed keeps its sorted place. So saving never moves the edited note far away and never re-centres the band away from the screen. This, and the client's limits on new root notes in sorted tabs (`rootNoteCreationBlockMessage`), prevent the band being re-centred on a far-away note: that left the viewport at a band edge whose band-move requests the server kept re-centring, failing `Infinite scroll blocked`.
  - Leaving edit mode in a sorted tab holds a `sorted` viewport reference (`captureSortedExitAnchor`): the caret/reading-line anchor while the edited root keeps its neighbours, otherwise the root that was below it (or above it, at the end), so the surrounding notes stay on screen while the note moves to its sorted place.
  - The response's `rootWindowStart` and `rootBandMargin` tell the client where the band starts, for scroll metrics.
- `tabViewEmpty`: `true` when the browser holds nothing for this tab (a fresh tab, or one reset locally). The server then ignores its warm view and bootstraps.
- `isUntaggedView`: restricts the view to notes without tags.
- The warm view is kept for the tab's lifetime. It is dropped only when the tab is deleted or the vault's runtime state starts again (the first sign-in onto a closed vault, the last sign-in's logout, Sign out every device, restore; a sign-in beside other devices keeps every warm view); a duplicated tab starts from a copy of its source's warm view.
- `search` and `editingNoteId` are passed through for server-side rendering/flagging.
- `undoContext`: a client-computed context boundary (currently tab+search). When this changes, the server clears the undo/redo stack for that client so `Cmd+Z` never crosses tab/search contexts.
- `tabId`: client-maintained active tab UUID; the server keeps one warm view per `(clientId, tabId)`. Search, sort, and untagged changes simply diff against it.
- A companion `/api2/notes/tab-state` + tab create/delete endpoints keep each tab's search + scroll metadata in the namespace SQLite DB so reconnects and server restarts can hydrate the same contexts before the next `/notes/view` call.
- When the namespace is password-protected, the persisted tab-state payload is encrypted at rest with the active DEK; passwordless namespaces keep the same row in plaintext.

## Response Shape (Bootstrap)
```json
{
  "snapshot": {
    "structure": [
      {
        "id": "note-uuid-1",
        "parentId": null,
        "prevId": null,
        "nextId": "note-uuid-2",
        "hash": "expandedHashWithFlags"
      }
    ],
    "notes": {
      "note-uuid-2": {
        "content": "<div>rendered html</div>",
        "tags": "tag1 tag2",
        "proposedTags": "suggested-tag",
        "flags": {
          "isEditing": false,
          "isCollapsed": false,
          "proposalCount": 1
        },
        "hash": "expandedHashWithFlags"
      }
    },
    "locks": {
      "note-uuid-1": "client-uuid"
    },
    "rootIds": ["root-uuid-1", "root-uuid-2"],
    "updateUUID": "sync-token",
    "version": "app-version",
    "currentClientId": "client-uuid",
    "searchQuery": "optional query",
    "editingNoteId": null
  },
  "updateUUID": "sync-token"
}
```

### Notes
- `snapshot.structure` includes every visible node in the current band. This path is only used when the server has no warm view for `(clientId, tabId)` or the request sets `tabViewEmpty`.
- `snapshot.notes` holds every note in the band on bootstrap; incremental responses are sparse (see below).
- Each note payload includes:
  - `content`: HTML that is **rendered for view mode** unless the note is actively being edited by the current client.
    - When `flags.isEditing` is true (and the lock owner is the current client), the server sends **raw editable HTML** so wrapper delimiters like `{{...}}` remain visible.
    - Otherwise the server may apply view-only transforms (e.g. meta-tag formatting that consumes matching wrapper delimiters).
    - Embedded references (`![[UUID]]`) are resolved in this view-only content rendering path; hashes include the rendered embed output so host notes can update when embedded targets change.
  - `tags`: tag-bar string: whitespace-separated tokens outside `/* ... */` comments.
  - `proposedTags`: the note's direct unresolved proposal tokens; inherited and ontology-derived terms are not duplicated here.
  - `flags.proposalCount`: direct proposal count for an expanded note, or the current visible branch's rolled-up count for a collapsed note.
  - `hash`: covers `content` + `tags` + `proposedTags` + flags + structural pointers.
- The client sanitizes invalid/incomplete tokens (e.g. unclosed wrappers/comments) before saving.
- `rootIds` lists the visible root ordering so the client can refresh infinite-scroll metrics without the full structure.
- `updateUUID` mirrors `snapshot.updateUUID` for convenience.

## Response Shape (Incremental)
```json
{
  "snapshot": {
    "diffOps": [
      {"type": "remove", "noteId": "a", "parentId": null, "fromIndex": 0},
      {"type": "insert", "noteId": "b", "parentId": null, "toIndex": 0},
      {"type": "move", "noteId": "c", "parentId": "a", "fromIndex": 2, "toIndex": 0}
    ],
    "notes": {
      "b": {"content": "<div>rendered html</div>", "tags": "tag1 tag2", "proposedTags": "", "flags": {"isCollapsed": false, "proposalCount": 0}, "hash": "..."}
    },
    "locks": {"c": "client-uuid"},
    "lockDiffs": {"c": "client-uuid", "d": ""},
    "rootIds": ["root-uuid-1", "root-uuid-2"],
    "updateUUID": "sync-token",
    "currentClientId": "client-uuid",
    "editingNoteId": null,
    "version": "app-version"
  },
  "updateUUID": "sync-token"
}
```

### Notes
- `diffOps` is an ordered list of DOM operations generated by diffing the warm view with the latest store state:
  - `remove`: delete the note (and its subtree) at `fromIndex` under `parentId`.
  - `insert`: create a new note at `toIndex` under `parentId` (payload supplied via `snapshot.notes`).
  - `move`: reparent/reorder an existing note under `parentId`.
- `notes` remains sparse: only notes whose hash differs from the warm view, plus newly inserted notes.
- Roots leaving the band arrive as ordinary `remove` ops and roots entering it as `insert` ops.
- `lockDiffs` only lists locks that changed since the warm view. `locks` still contains the full visible lock map for reference.
- `rootIds` keeps infinite-scroll metrics in sync without re-sending the full structure array.
- Every response becomes the tab's new warm view, so it must be applied: the client never discards a view response, and tab switches wait for an in-flight view request.

## Changes From Other Views (built 2026-11-14)
- Every view response carries `notesRevision`: the notes' revision read before the view was built, so the view shows that revision at least.
- The status every visible view polls (`/api2/auth/status`; every second in a desktop browser, every 2 seconds on a phone, `status-check-interval.js`; a tab of the same browser that changed something tells the others to check at once, `views-in-this-browser.js`) carries `notes_revision` (any change, from any view) and `search_contexts_revision` (the search contexts every view shares: their list, order, searches, sorts and filters; not a view's scroll or place).
- **The page's own autosave is no news** (2026-12-24). `PUT /notes/{id}/save` answers `notesRevision` (`{before, after}`, the vault's revision around the save). When the view had everything before it, that revision is not taken for another view's change while the same editing pass lasts (`recordAutosave`): neither the list nor the folder tree is read. `notesShownAt` stays what the list was drawn at, so the next view, for whatever reason, brings the folder tree up to date too. A change made elsewhere before or after the autosave still refreshes. The save drops the note's hash from this browser window's warm views (`view_cache.forget_note`), so the next view sends the note even when an undo has brought it back exactly. Only the autosave of a note edited in the list counts: a file attached while editing, Insert Format and a note edited in a floating window are followed by a refresh as before.
- **A status answered around the page's own change is no news either** (2026-12-26). The page asks for the status every second, also just before a command starts, so its answer can come first or last. First: it names the change before the command's own answer does, and that answer then settles it (`recordNotesShown`, `noticeOwnContextsChange`). Last: it can have been worked out before the change, and a revision older than what the page has says nothing when an answer of the page's own came meanwhile (`ownAnswersSoFar`, `isOvertaken`); a lower one with no such answer is a restarted server's. A later revision is always taken. Until then the page took its own change for another view's and read the list or the contexts again, more often the slower the connection. Tests: `tests/unit/live_changes_service.test.mjs`, and `context-requests`, which puts the status answer before and after a sort order and a saved note.
- A later `notes_revision` than the view shows: the view refreshes as usual, holding the note at the window's top still (or, while editing, the caret), with no animation. A moved `search_contexts_revision`: the view loads the tab state again; the context it shows deleted, it moves to the neighbour the server chose; its search, sort or filters changed, it runs them from the top.
- Both wait while the user is busy (a command, a dialog, a menu, Find, a drag, a search being typed, scrolling). Cases and reasons: `docs/design/multi-view-editing.md`, "Step 3's cases"; client: `live-changes-service.js`.

## Edit Locks (built 2026-11-14)
- Every view response also carries `lockedRoots` (root id → where another view edits it: "in another tab", "on your phone", "on another computer"), `editLockRefused` (`{}`, or `{rootId, lockedWhere}` when the edit this request asked for belongs to another view: the response is built for viewing and the browser leaves edit mode and opens the root's marker) and `editedRootMovedElsewhere` (another view moved the edited root: it is kept in place, `keep_edited_root_in_place`, until editing ends).
- The status check sends `X-Metalist-Editing` (the note being edited, or empty) and answers `edit_locks_revision` (another view's lock taken, released, lapsed or taken over: views refresh their markers; the asking view's own start and end of editing are left out since 2026-11-26, because they change no marker it shows and made it draw its whole list again a second after every edit, `EditLocks.revision(view_id=...)`) and `edit_lock` (`{rootId, takenWhere, maySave}` once, when another view took this view's root over).
- Rules and cases: `docs/design/multi-view-editing.md`, "Step 4's cases"; server `app/services/edit_locks.py`, browser `edit-lock-service.js`.

## Reconciliation Efficiency
- Snapshot construction uses a request-local traversal cache for note records, ordered child lists, ancestor paths, and descendant counts. A hierarchy branch is read once even though rendering and per-note metadata both need it.
- Rendered view HTML is cached per note for notes without references, and for link/reference notes keyed on what they reference, so an unchanged band re-renders almost nothing. Notes with remote images are never cached because their proxy tokens are random and expire.
- If the cached and current `children_by_parent` maps are identical, the server skips branch-by-branch structural diffing and only computes sparse note/lock updates.
- An incremental response with no structural, note, or lock changes returns from client reconciliation immediately. Lock-only and structure-only responses also skip media hydration unless note content was actually replaced.

## Client Reconciliation
- Tab switch optimization: clients may detach/cache the `#notes-container` subtree per tab and restore it instantly on return, then call `/notes/view` to reconcile diffs.
- If a persisted tab is restored after a server restart but its detached DOM cache is gone, the tab reports `tabViewEmpty` and the next `/notes/view` round-trip bootstraps it from server state.
- Bootstrap path: diff against `snapshot.structure`, update the DOM and the tab's note-id tracking, reset root tracking.
- Incremental path:
  - Apply `diffOps` in order (remove/move/insert) directly to the DOM.
  - Removed notes animate through an identity-free placeholder clone: the live note node is removed from `[data-note-id]` lookup and the tab's note tracking immediately, while the clone collapses out of the layout before being discarded.
  - For each affected note id present in `snapshot.notes`, refresh the DOM content and flags.
  - When roots enter or leave the band above the viewport, the client keeps the top visible root at the same screen position (`viewport-hold-service.js`), re-checking briefly while images and diagrams settle, and stops as soon as the user scrolls.
  - **Principle:** whatever the user is interacting with stays where it is on screen when a note changes mode; a fallback never moves the view.
  - A hold ends on user input, on a user scroll, and when the app scrolls on purpose: `scrollWindowToYFastAnimated` announces `DELIBERATE_SCROLL_EVENT` first (e.g. scrolling up to a new top note), so a hold never scrolls back against it.
  - Entering edit mode by clicking holds a click anchor (`captureClickAnchor`, taken at the click before anything changes): the clicked text, re-found by exact surrounding-text match in the editable source, stays under the pointer and the caret is placed there (`placeCaretAtClickAnchor`, no scrolling); text matching falls back to the longest run of text right after, then right before, the click when the source adds markup (list markers, heading marks). Mermaid diagrams use their structure instead of text hit-testing (unreliable inside SVG): a click on a box is a `source` anchor for its label in the source (`[label]`, `{label}`, …), whose line goes under the pointer; elsewhere in a diagram it is the diagram's ```` ```mermaid ```` line, held at the diagram's top. Text positions carry an affinity, because line breaks add no text and the end of one line equals the start of the next: a click at a line's start keeps that line, a caret left at a line's end keeps that end. Rendered formulas carry their TeX source as `data-latex-source` (exactly as written: the inner source of `$$…$$`, or the whole scoped region); a click on one is a `source` anchor for that text (counting repeats of the same source), and an exit anchor whose caret lies inside a formula's source (found in `editText`, the text as edited) holds that formula where the source line was. The attribute exists only in the live view: clipboard and HTML export remove it (`strip_latex_source_attributes`), and saving drops it as an unknown attribute. Any other click not on text holds the note's top and puts the caret under the pointer.
  - Leaving edit mode holds the user's place instead (`captureNoteAnchor` → `viewportHold` on the refresh): a text anchor at the caret when it is on screen, otherwise at the reading line (a third down the usable viewport), otherwise the note's top. After re-rendering, the anchored text is found again by its surrounding text (falling back to the same proportion of the note's text) and kept at the same screen height. A collapsed note that was edited is saved expanded when edit mode ends (`persistExpandedEditSessionIfNeeded`, called only on exit, never by saves, so it does not unfold mid-edit) and is held like any expanded note; one left unchanged shows collapsed again and keeps its first line of text where its first line was while editing (exit anchors record `contentTop`; the collapsed row is a server preview, so its text is not matched), just below the sticky search controls if that line had scrolled above them. Switching to another note holds the clicked note's top instead. Only an exact surrounding-text match places a text anchor; when the text did not survive rendering (Markdown syntax, Mermaid source) the proportional guess is not used and the note's top is held (Phase 3's source mapping will place these exactly). Nothing is highlighted on leaving edit mode (the former position cue was removed: the user knows where they are). Late content keeps its space so corrections are rare: the server stamps `width`/`height` on inline data-URI images (`inline_image_dimensions.py`, applied in `_render_note_view_html`), and the browser reuses per-session sizes for Mermaid diagrams (by source hash and width), image attachments (aspect ratio by file id) and Excalidraw previews.
  - Holds run as a session: corrections happen in a `ResizeObserver` callback (after layout, before paint, so no visible jump), the browser's own scroll anchoring is disabled while a hold is active, and the hold ends on any user input or scroll, after the layout has been still for 700 ms, or after 4 s.
  - Apply `lockDiffs` by toggling lock styling/editability without re-rendering content.
  - Update `ModeContext`’s root tracking via the provided `rootIds` array.
- Active editor preservation: when a note is being edited by the current client and the edit session has user edits, `/notes/view` refreshes may update flags, locks, collapse state, and the snapshot hash, but must not replace the note content DOM. The DOM content hash remains tied to the actual rendered editor content until the client intentionally saves or exits editing.
- The server's warm view, not the browser, is the diff baseline. Because it is tab-scoped, a tab switch needs no invalidation.

### Scroll State Note
- When caching/restoring the notes DOM during a tab switch, the browser can temporarily clamp `window.scrollY` if the page height changes. Scroll persistence should be suppressed during the switch so per-tab `scrollY` snapshots are not overwritten.
- Prefer storing a content-based `scrollAnchor` (anchor note + neighbor belt + intra-note offset) via `/api2/notes/tab-state` so restoration survives insertions/deletions/reorders across overlapping tab result sets.
- Undo/redo responses additionally return a `scrollRestore.focusNoteId` so the client can scroll the affected note into view (below the sticky search controls) even when the viewport anchor is root-based.
- Undo/redo scroll restoration identifies the affected saved mutation through `opType`, `focusNoteId`, and `viewAnchorRootId`; selection-only edit-mode transitions are not part of application history.

## Manual Verification Checklist
- CRUD sequences: create, edit, delete and confirm only changed nodes rerender.
- Structural mutations: move across parents/siblings and verify order updates without full redraw.
- Collapse/expand toggles: child containers + flags stay accurate.
- Undo/redo flows: structure diff realigns with no stale nodes.
- Search: query round-trips per tab and updates `undoContext` boundaries.
- Search filtering: server-side and banded by root notes (scrolling moves the band of matching roots).
- Lock acquisition/release: lock icons/styling update without full refresh.
