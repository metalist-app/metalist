# Differential View Protocol

Agreed, not built (2026-10-26): several views on one vault at once, each signed in, with editing locked per root note (`docs/design/multi-view-editing.md`). Moves and saves from other views reach a view live, and the edited root keeps its place on its editor's screen, as `keep_edited_root_in_place` does for sorted tabs.

## Overview
- `POST /api2/notes/view` now serves two flows:
  - **Bootstrap**: the server returns a compact `structure` chunk for initial load.
  - **Incremental**: after bootstrap, the server diffs against the tab’s warm view and returns `diffOps` (insert/move/remove instructions) plus sparse payloads.
- The server keeps a **warm view** per `(clientId, tabId)`: the last view it sent that tab (hierarchy, per-note hashes, locks). The browser therefore sends no hashes or structure, only which roots it can currently see.
- The loaded roots form a **band** around the visible roots, so the DOM, the warm view, and per-request render work stay bounded however far the user scrolls.
- Legacy `/api/*` routes remain blocked.

## Ordinary note arrows

`POST /api2/notes/{note_id}/toggle-view` takes the view request plus the undo
`viewport`, the intended `collapsed` boolean and a `recordInteraction` boolean.
It uses the current search and keeps the loaded root window. Only a new
search through `/notes/view` may send `searchInput`. A toggle carrying that
field is rejected before the fold or its undo record is written.
The action specifies the target state even on retry. In one transaction the server
runs the existing fold command, records eligible expansion activity, then builds
the same snapshot as a view read. Alongside `snapshot` and `updateUUID` it returns
`credited` and the notes revision immediately before the change
(`beforeChangeRevision`). A fold alone cannot change folder totals. Only skip
the folder read when that revision matches the last view shown. A concurrent
notes change or a recovery view still refreshes the tree.

- ModeManager finishes any required save first. It runs the change inside the
  normal view queue, with the same tab, query and editor checks as any refresh.
  ModeContext only marks an expansion persisted for the same editing pass.
  The other browser tabs receive the normal change notification.
- The search interaction service reserves an attempt in the originating search.
  A previous credit suppresses only the bookkeeping. The view still runs.
  A normal uncredited reply leaves the note eligible, for example after adding tags.
- A transport retry uses the same change ID. A duplicate confirms commit without
  returning the original result. Keep that attempt reserved in its original
  search to prevent double counting, clear that tab's diff base, keep the root
  anchor and read a full view. Even if that read fails, the change stays applied.
  In this exceptional case an untagged note tagged later in the same search
  may miss credit until the next search.
- Embedded arrows and bulk commands retain their existing endpoints. The old
  single-note change endpoints remain available to callers that need no view.

See the [latency measurements](hosted-search-stall.md#ordinary-arrow-clicks-and-other-actions).

## A change and its view in one request

A move, an indent, an outdent and a deletion travel the same way as an arrow
click (built 2026-12-23): the change, its tag credit and the view after it are
one request instead of `move → tag-interactions → view` or `delete → view`.

| Route (`POST /api2/notes/{note_id}/…`) | Change, with its own fields |
| --- | --- |
| `move-view` | Before or after a sibling, under the same parent or a new one: `sibling_id`, `position`, `new_parent_id`. One step up or down, and a dragged note. |
| `move-to-top-view`, `move-to-bottom-view` | To an edge of its siblings, or of the view's roots for a root: `search_query`. |
| `indent-view` | Under the note shown above it: `visible_prev_id`. |
| `outdent-view` | Out of its parent: `search_query`. |
| `new-sibling-view`, `new-child-view` | Makes a note directly below this one, or under it: `search_query`. |
| `delete-view` | Deletes the note and every note under it. No fields of its own, and no `recordInteraction`: a deleted note earns no credit. |

`POST /api2/notes/new-view` makes a note at the top the same way:
`first_visible_note_id`, `search_query`.

Each takes the view request plus the undo `viewport` and, for all but a
deletion, `recordInteraction`; the tab is the view's `tabId`. In one transaction
the server runs the same code as the change's own route, credits the note only
when it moved, then builds the snapshot. Alongside `snapshot` and `updateUUID`
it answers `beforeChangeRevision` and, for all but a deletion, `status` (`moved`
or `noop`) and `credited`. A request carrying `searchInput` is rejected before
anything is written. A new note answers its `id` in place of `status`, and
its view has it open for editing, whatever `editingNoteId` the request named;
it is credited (`edit`) when it was made from a note being edited. A root move in a sorted tab and the deletion of a note
that is gone are refused as before, with no view built.

- The page sends every such change through `actionRefreshAndMaybeSelect`'s
  `change` option (`ui-actions.js`, `requestChangeView`), so it waits its turn in
  the view queue and its answer passes the same tab, query and editing-pass checks
  as any view. `NotesAPI.fetchChangeView` adds the change's fields to the view
  request, and `foldChange`, `moveChange`, `moveToEdgeChange`, `indentChange`,
  `outdentChange` and `deleteChange` build them.
- Where the note goes is read from the list when the key is pressed or the note
  dropped, as before. With no sibling on that side, one step up or down sends
  only the usual view.
- The credit bookkeeping is `withStructuralChangeCredit`
  (`search-interaction-service.js`): credit is asked for once per note and
  search, and a note that did not move stays eligible.
- A fold and a move among the same siblings change no folder totals
  (`keepsFolderTotals`), so the folder read is skipped when
  `beforeChangeRevision` matches the last view shown. An indent, an outdent, a
  dragged note and a deletion may change them, and the tree is read as before.
- A deletion is still preceded by one read, `outside-referrers`: how many other
  notes reference the note decides whether the user is asked first
  ([references](../ui/references.md)).
- The page forgets the deleted note when the answer lands and before the list is
  drawn (`deleteNoteAndRefresh`, `note-actions.js`): a view is drawn only while
  the page's current note is the one it was asked for.
- A lost reply is handled as for an arrow click: the same change ID confirms the
  commit, the change is never sent again, the tab's diff base is cleared and a
  full view is read.
- **A new note's answer opens it** (`actionCreateAndEditNote`,
  `selection-actions.js`). The note being left is saved first, in a request of its
  own when it holds unsaved work, and stays the edited note until the answer
  lands. Then, before anything is drawn, `openAnsweredNote` moves editing to the
  new note in a new editing pass, and the answer is applied for that pass. Only
  the pass that asked can hand over.
- Text can reach the note being left while the request is out (dictation sends it
  with no key press). The answer was built without it, so it is not drawn: the
  text is saved to the note it was put in, and the new note opens as a click on it
  would, with a view of its own.
- A new note whose answer was lost shows in the list and opens nothing: which one
  it is came only with that answer.
- In a floating window the window opens its own new notes, so there the plain
  routes are used, followed by the usual switch.
- The plain routes (`move`, `move-to-top`, `move-to-bottom`, `indent`, `outdent`,
  `new`, `new-sibling`, `new-child` and `DELETE /api2/notes/{note_id}`) stay for
  callers that need no view.

Not yet sent this way: undo and redo, save and close, task boxes and an embedded
note's arrow
([audit, row 5](hosted-search-stall.md#network-audit-2026-12-23)).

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
  - A fresh input search starts with up to 16 complete root trees when there are more than 32 matches. Smaller sets stay together when the notes are short. Once the expanded roots reach about 12,000 source characters the first window can end earlier, keeping at least three roots when available. This estimates size without splitting a tree or truncating a note. When limited, the reported margin is the number sent. The total still counts all matches. The normal viewport poll extends the window with a diff near its edge, using the usual 75-root margin. Editing, find-reveal, cached switches and saved-position restoration keep the usual window.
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
