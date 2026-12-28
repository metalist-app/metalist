# State Handling in MetaList3

Terminology: what this document calls "tabs" (MetaList's own: a search plus its view options) are "search contexts" in the interface, help and user docs since 2026-10-29 (`docs/ui/controls.md`). The code keeps `tab` in its identifiers (`tab_state.py`, `tabId`, `tabOrder`, `pref.show_tab_ui`), and so does this document; browser tabs are always called browser tabs.

Several views on one vault at once (`docs/design/multi-view-editing.md`): built 2026-11-14, each signed in (step 1), each with its own place in the shared search contexts (step 2, `tab_state.py`), and each showing the others' changes live (step 3, `live-changes-service.js`; `docs/design/differential-view-protocol.md`, "Changes From Other Views"). Editing is locked per root note (step 4, `edit_locks.py`), and the one AI conversation is live in every view (step 5, `ai_chat_live.py`).

## Enforced client-state and exception contract

- Browser session identity: `Auth.init()` initializes `session-auth.js` once before authentication. Login, hydration, and workspace requests read the same `ApplicationState`-owned tab ID. `sessionStorage` is read/written only during initialization to preserve identity across reloads; clearing or changing it during an active page cannot rotate the authenticated identity or crash later requests. Requests before initialization still fail explicitly. Regression coverage includes the actual login handler with storage removed during hydration.

- AI chat preserves the current edit session across mouse, context-menu, and keyboard interactions. Send captures the current note ID, saves through `CommandGate` without deselecting, and then sends the required `selected_note_id` (empty when none). Failed saves prevent submission. Explicit reference navigation still follows the normal save/navigation flow. The server validates selection against the authoritative visible view, then freezes its entire containing top-level tree with per-node tags, parent links, and an edited-node marker. Authoritative search membership and privacy filtering apply to every node; UI reveal/edit state cannot override either restriction. Browser-supplied note content is not trusted.

`app/static/js/modules/application-state.js` exports the single `ApplicationState` owner. `ModeContext`, modal controllers, preferences, usage, reminders, request caches, timers, and module-level UI records register their state there. Controller properties are getter/setter accessors into owned records; they are not independent backing stores. DOM nodes, promises, callbacks, and other platform resources remain opaque references.

Preferences change before they are saved: `PreferencesStore` answers reads with the latest value asked for and saves changes one at a time, in order, so a second click that lands while the first click's save is still on its way works from the first click's value (a toggle pressed twice toggles back) instead of repeating it. A UI toggle updates its own state before saving for the same reason.

- `createFields` and `own` install strict property and collection setters. Equal scalar or structurally equal record writes throw. Duplicate map/set insertion, absent deletion, and empty clears throw. Controller schemas cannot acquire undeclared fields after construction.
- `createScope` supplies immutable snapshots and strict replacement. It copies incoming records and nested collections so retaining the caller's input cannot mutate stored state. Modal scopes require initialization and are disposed on close; there is no implicit empty-state fallback.
- Public snapshot getters return immutable values or detached copies. Internally, controlled collection handles route mutations through the same state owner. No code may write `ModeContext` backing fields directly.
- Explicit transitions remain strict. Repeated browser observations and server hydration may reconcile a snapshot before requesting an actual change. `JS_STATE_OBSERVATION_BOUNDARIES` lists the reviewed callers of the reconciliation APIs. Do not put a generic equality guard around every setter. For example, an arrow repeat at a list boundary requests no selection transition; a second `setLoading(true)` is an error.
- Edit-session resets establish a new session generation; marking that session edited or its expansion persisted is a strict one-time transition. Event handlers mark only the first qualifying event in that session.
- Writing assistants: document mouse-down and click handlers leave events alone whose composed path includes a Grammarly element: any `grammarly-*` element (`grammarly-extension`, `grammarly-desktop-integration`, `grammarly-popups`...) or a host marked `data-grammarly-shadow-root`, including retargeted shadow-root events. Grammarly renames its elements between versions; matching only two names let a card in another element end editing at the press, before the correction was applied, so it was lost (reported 2026-10, see `docs/BUGS.md` history). This prevents premature save/deselect and click consumption before a suggestion is applied. A press outside the note that does end editing logs the pressed elements (`pressed` in "Mouse down outside any note - exiting edit mode") so a renamed assistant element shows up in a console log. Save actions compare the sanitized editor DOM with the last observed content snapshot before skipping a clean note; an external correction without an `input` event is recorded before collapse persistence. This safety check runs at save time, not as a DOM observer or a separate autosave timer. Repeated unchanged observations do not call strict setters or create duplicate saves.
- Composite transitions (such as total/search root counts) reject an unchanged pair but update only the components that changed. Tab switching rejects the already-active tab even with `force`; that option only permits switching during a command's loading interval. Saved query and browser scroll observations may remain unchanged across distinct tabs.
- `CommandGate` owns loading for the entire command. Its unconditional cleanup detects commands that clear gate-owned loading prematurely.
- Mouse state belongs to a gesture. New left-button presses, pointer cancellation, and window blur end stale drag/click state; a matching click consumes the one pending mousedown-action record before target-specific handlers. Do not maintain a second per-element suppression collection or assume every press produces a click. Held release remains part of the gesture; keyboard activation is independent.
- Editor-to-tags focus transfers publish one selection record (note ID, cloned Range, cursor offset). Returning consumes it once; a new transfer expires an unconsumed record. Restore only into its original note, using the offset if its DOM Range was detached. Palette focus/scroll restoration likewise belongs to one open/close cycle.
- Bulk completion uses a pending completion record: `null` means no completion, while `{changed: false}` is a completed operation with no changes. Cleanup consumes that record once. Chat final snapshots and rendered deltas can match earlier server observations; stopping thinking feedback releases only an active timer.
- Ontology typing/dismissal consumes pending navigation flags; cache invalidation clears only an existing cache. Repeated arrow keys at a boundary request no transition. Image request completion must still own its pending cache entry before publishing a blob URL; page cleanup cancels ownership, and request cleanup must preserve the original rejection.

Python `CapturedExceptionContext` requires a literal boundary selected in `app/exception_boundaries.py`; both runtime and startup validation check the selected types. Expected request rejection uses domain-specific errors (`InputRejected`, `ResourceNotFound`, `NamespaceInputRejected`), so internal `TypeError`, `KeyError`, and unrelated `RuntimeError` failures propagate. Reporting workers have explicit report-and-reraise boundaries. Existing selected `try/except` policies remain in `startup_sanity_config.py` and documented source annotations.

Rejected user input is expected, never a defect: input that fails validation (for example a search that does not parse) raises `InputRejected`, which `app/main.py` answers as `400 {"detail": <message>, "inputRejected": true}` from any route, never a 500. The browser API client turns that response into `ServerInputRejectedError`, and the global error overlay shows its message as a polite banner (`rejectedInputWarning`) instead of the error card ("Something went wrong.", `docs/ui/floating-messages.md`). The startup sanity checker lets a `try` whose handlers catch only `InputRejected` handle it without re-raising or an external call. Messages are written for the user and say how to fix the input. All other failures still fail fast: unexpected server errors stay 500s, and unexpected client errors still reach the red overlay. Two browser notes are not MetaList's failures and stay off it: the ResizeObserver loop note (`isBrowserResizeObserverNote`), and a muted error, the bare "Script error." with no error, file or line that a script not the page's own produces (`isMutedForeignScriptError`, 2026-12-04: Safari's Share button runs Safari's script in the page, and an iPhone showed it as fatal). The page's script policy allows only MetaList's own origin, and a browser never mutes errors from those.

JavaScript `expected-errors.js` defines selected request, user-input, transport, permission, and cancellation failures. A handler that recovers must reject unknown errors with the imported guard. Error names or vague message substrings alone are insufficient to classify a programming error as a network failure. Cleanup belongs in `.finally()` or an unconditional rethrow path, so unknown failures cannot leave requests marked pending. Promise `.catch()` and `.then(success, failure)` handlers are checked along with `catch` clauses. The maintenance page uses a scanned module rather than unchecked inline error handling.

Startup gates reject new unowned module records/controllers, direct state writes, unselected reconciliation calls, aliased exception suppression, and suppressing custom context managers. These checks complement behavioral tests; they are not a proof of arbitrary JavaScript/Python control flow. Run both `npm test` and `.venv/bin/pytest`, plus `npm run test:browser` for lifecycle changes.

## ModeManager Architecture

The ModeManager is a modular state management system designed to replace the complex state machine previously used in MetaList3. Instead of exclusive states, it uses boolean flags (modes) that can be active simultaneously.

### Key Components

1. **ModeContext**: State facade for modes and notes, backed by `ApplicationState`
2. **Actions**: Centralized operations that affect state, make server calls, and trigger UI updates
3. **Event Handlers**: Map DOM events to appropriate actions
4. **Logger**: Categorized logging for debugging and monitoring

## Core Principles

### Editor ownership

ModeContext owns the active editing pass. A note's **saved revision and saved tags travel together**. The server sends `editingNoteTags` alongside `editingNoteRevision` even when the list reuses an unchanged node. A floating window takes both from the note it draws. A refresh that retains the editor leaves both untouched. Changing notes or leaving edit mode clears them. Restarting the undo history on the same note preserves them.

| Event | What ModeManager does |
| --- | --- |
| Type, paste, dictate or edit tags | Observe the actual editor at save time. The tag input can contain unsent changes even when the text is clean. Tab and blur only normalize what is displayed. |
| Save on idle, hide, reconnect or leave | Every save uses `beginEditorSave`: alone (`actionSaveNote`, `actionSaveNoteOnIdle`) or as the first change of an action's one request (`actionSaveNoteWith`, called by `change-actions.js`; [protocol](../design/differential-view-protocol.md#changes-and-their-view-in-one-request)). The immutable request identifies the note, pass, revision, submitted text and tags. Idle still requires a text change. Explicit saves also send tag-only changes. |
| Server accepts a save | Acknowledge only that pending request. Text or tags entered meanwhile stay in the editor for the next save. |
| A tag command completes | Apply the returned tags and revision only to the pass that requested them and the revision the command changed. An image resize supplies a replacement copy. |
| Save fails or conflicts | Release the pending request on success or failure. A conflict keeps its request identity until handled, superseded or the pass ends. A queued refusal cannot close a reopened note. |
| Take over a root | Track which root is being acquired and enter only that root. End the takeover even on failure. |

`ApplicationState` checks writes to the registered owners. `CommandGate` orders their work. Neither by itself can tell whether two values belong to the same draft. The list and window renderers report what they drew. The DOM supplies live input, selections, focus and layout. The rendered `data-note-tags` is useful for display and folder placement, never for deciding what the server acknowledged.

The edit-lock service still mirrors server lock lists for other views. The editing surface owns references to the window and its callbacks. Type-ahead buffers keys for one operation. The slow-save notice times its own display. These services have no authority to advance a note's saved revision. File and diagram revisions belong to their separate save protocols.

Tests exercise the real transitions in `mode_context_strict_state.test.mjs`, `external_editor_save.test.mjs` and `ui_actions_filtered_refresh_selection.test.mjs`. The `leaving` browser suite checks the stored tags after Tab and Escape. The `connection-drop` and `live-changes` suites force conflicting writes. The [JS008 startup check](../testing/harness.md#required-compatibility-gates) guards the code paths.

### Separation of Concerns

- **Event Handlers** detect user interaction and delegate to actions
- **Actions** encapsulate complex operations including state changes, server calls, and UI updates
- **ModeContext** manages the actual state and validates invariants
- **CommandGate** is the single “busy” boundary for all user-initiated server calls

This separation creates a flow that is more complex than a simple linear progression:

```
User Interaction → Event Handler → Action 
                                    ↓
                           ┌────────┼────────┐
                           ↓        ↓        ↓
                     State Change  API Call  UI Update
                           ↓        ↓
                           └───→ Response Handler
                                    ↓
                           ┌────────┼────────┐
                           ↓        ↓        ↓
                     State Change  API Call  UI Update
```

### Event-Action-State Pattern

1. **Events**: 
   - Handle raw DOM events (clicks, keypress, input)
   - Determine what action to take based on context
   - Perform basic filtering to avoid unnecessary actions
   - Can chain multiple actions together for complex interactions
   - For server-bound actions: call `CommandGate.run(...)` and do not touch loading state

2. **Actions**:
   - Encapsulate complex operations that may include:
     - State changes (via ModeContext)
     - API calls to the server
     - Handling API responses
     - Triggering UI updates
   - Validate inputs before proceeding
   - Maintain state consistency
   - Throw errors for invalid operations
   - Can be composed together for more complex operations

3. **State (ModeContext)**:
   - Store the application state
   - Provide getters and setters for state fields
   - Validate state invariants
   - Notify listeners of changes
   - Reject same-value writes in setters so redundant state transitions fail loudly

### Validation Strategy

The system follows a "fail-fast" approach to error handling at multiple levels:

1. **Input Validation**: Actions validate their inputs before proceeding
2. **State Invariants**: The ModeContext enforces state consistency rules
3. **Redundancy Checks**: State setters fail on redundant state changes
4. **Error Propagation**: Errors are thrown and logged immediately when detected

Key invariants and validation rules include:
- If editing mode is active, a currentNoteId must be set
- If editing mode is not active, no currentNoteId should be set
- Setting any ModeContext state property to its current value is considered a programming error
- Expected duplicate inputs must be checked before calling the setter, with an inline comment explaining why the duplicate can happen

#### Redundancy Checks vs. NOOP Pattern

The ModeManager implements two distinct approaches to handle potentially redundant operations:

1. **Redundancy Checks (in ModeContext)**: 
   ```javascript
   // Inside setEditing() method
   if (this._editing === value) {
     throw new Error(`Redundant state change: editing is already ${value}`);
   }
   ```
   These catch programming errors where code accidentally tries to set state to its current value. This applies to scalar fields, tab scroll state, root anchors, clipboard state, connection state, and modal stack mutations.

2. **NOOP Pattern (in event handlers)**:
   ```javascript
   // In handleClick()
   if (ModeContext.isEditing && ModeContext.currentNoteId === noteId) {
     Logger.logNoop('Click in already selected note - no action needed');
     return; // Prevent redundant action call
   }
   ```
   This handles expected user behaviors like clicking the same note twice.

   When a caller checks before setting, the comment next to that check should explain the specific legitimate duplicate path, such as repeated browser input events, polling that observes an unchanged scroll position, or a server response that echoes the current version.

This dual approach ensures:
- Programming errors fail fast and visibly (with errors)
- Expected user behaviors are handled gracefully (with NOOP logs)

### API Failure Boundaries

- An HTTP response proves that the server connection is working. `4xx` and `5xx` responses show an application/request error but do not set `ModeContext.isConnected` to false or tear down edit mode.
- `401` responses retain the dedicated authentication/logout path.
- A note being edited saves 10 s after typing stops (`inactivity-events.js`; 60 s before 2026-10-31). Nothing is read again for that save (`recordAutosave`, live-changes-service.js, 2026-12-24): the editor already holds the text, and an embedded copy or a folder's count follows with the next view, at the latest the one that closes the note. While a save runs MetaList ignores keys, as during any command; letters, digits, symbols and spaces typed then are kept and typed in at the caret once it has finished, as ordinary typing (`type-ahead-service.js`, as while a clicked note opens), also those typed while the save still waits for a list refresh ([command gate](command-gate.md#core-rule)); Backspace, Enter, arrows and shortcuts are still ignored. Text that arrives without a key press while a save runs (dictation, autocorrect) lands in the note unrecorded; after each save the editor is compared with what was sent, and the note stays changed if it holds more, so the next autosave sends it. Tests: `tests/unit/autosave_type_ahead.test.mjs`, `tests/unit/external_editor_save.test.mjs`.
- Leaving the page saves the edited note, and closing it with unsaved typing asks first: "Leaving the page" below.
- Planned (ready to build, agreed 2026-10-24): nothing shown as Saved is ever lost. Built: the 10-second autosave, the save when the page is hidden, the warning before closing with unsaved typing, and (2026-11-28) the note kept through a lost connection or a restart, change IDs, revisions and "Saving…" for a slow save. Still to build: the server's side (durability on hosted, draining, the graceful stop): `docs/ready-to-build/commit-and-shutdown-protocol.md`.
- Only transport failures such as a rejected `fetch`, an answer cut off halfway (each browser's wording is listed in `api-failure-classification-service.js`) or request timeout, and the hosted service's proxy answering for a restarting vault (below), enter disconnected mode and show the lasting soft-amber "Not saved, reconnecting…" card (`docs/ui/floating-messages.md`). The note being edited stays open and editable; the other notes' text is disabled ("A lost connection or a server restart" below). Their expected promise rejections are kept out of the fatal red stack overlay; unexpected client exceptions still surface there and fail loudly.
- Unexpected client exceptions are rethrown instead of being relabeled as network failures.
- Note selection sets `isEditing` and `currentNoteId` before awaiting the initial content refresh, so `currentContent` can legitimately still be `null` during that transition.
- A refresh can remove the edited note from the DOM and clear `currentContent` before deselection completes. Deselect cleanup therefore checks `currentContent` before clearing it while still requiring the editing and note-selection transitions.

### A session that ends

Built 2026-12-27, after the hosted service found two faults on 0.39.1: an untouched page kept its notes on screen after the idle timeout until a click, and text the server never got (typed offline, or just before the computer slept) was lost when the page came back after the timeout.

- **The page locks by itself.** The status check (about once a second while the page is in view, at once when it comes back into view) finds the sign-in gone and calls `Auth.forceLogout`. Nobody has to click. This holds for a timeout and for a Lock or Sign Out elsewhere. The check itself never extends the session.
- **Timed out with nothing unsaved,** the page goes to Session locked.
- **Timed out with unsaved text,** the page keeps the note being edited and takes everything else off: the other notes, the lists kept for other search contexts, the other floating windows and the AI chat (`timed-out-page-service.js`, `keepOnlyUnsavedNote`). The notes above the edited one stay as empty elements, so the editor never moves. The login screen comes over the page. After the login the text is saved, the other notes come back around it, and the caret and the note's place on screen are as they were (`showNotesAgain`, asked again at each status check until it works).
- **The editor stays the one record of the text,** with the tags and the revision it was typed over. If the note was changed elsewhere meanwhile, that change stays, and the text waits on the "Not saved: changed elsewhere" card with Copy.
- **How the page knows:** the status answer says `sign_in_timed_out` for a sign-in the idle timeout ended (`TokenService.has_timed_out`; the page's rule is `hasSignInTimedOut` in `lost-sign-in.js`). A Lock, a Sign Out, a password change and a restore don't count, so those pages lock without keeping text. A restore made on this server while such a page waits forgets its timed-out sign-ins (`forget_timed_out`); a page already behind its login screen is then held back only by the revision its text was typed over.
- **Limits:** the text is only in that tab's memory. Closing the tab loses it (the browser asks first). Unsaved changes in a diagram, and text typed in a dialog, are not kept. The search text and the names of the search contexts stay in the page, hidden.

Tests: `tests/unit/session_timeout_page.test.mjs`, `tests/unit/test_tokens.py`, and the browser suite `session-timeout`, which waits out a real one-minute timeout.

### A lost connection or a server restart

Built 2026-11-28 (saves that survive a bad connection, steps 1 and 2; `docs/ready-to-build/commit-and-shutdown-protocol.md` §3.2). Before, a lost connection closed the note being edited, and the text typed since its last save stayed on screen but was never sent; after a restart the page went to Session locked at its next save, and the text was gone.

- **The note stays open** (`error-handler.js`, `disableEditingUI`): its text stays, typing goes on, and the amber card says it isn't saved. The other notes' text is disabled, and changes that need the server are refused as before (`needsServer`, the disconnected click and drag policies).
- **Leaving the note waits for the connection:** Escape, a click elsewhere or switching notes leaves the note open, with nothing on screen changed (`selection-actions.js`, `refuseLeavingWhileDisconnected`, which throws `KeptWhileDisconnected`, an expected failure kept off the error overlay).
- **Nothing is sent meanwhile:** the autosave, the save on hiding the page, the formula preview and the `[[` and tag suggestions wait. Closing the page still asks first.
- **Reconnected** (`reconnect-save-service.js`): once the status check answers, signed in, the note sends what the server lacks, in edit mode; "Reconnected" shows, and the caret, the focus and the scroll position stay.
- **After a server restart** (an update, a crash) the page's sign-in is gone with the old process. The status check names the server's run (`server_run_id`, `app/services/tokens.py`); a page signed out under a new run signs back in where it stands (`auth.js`, `signBackInAfterRestart`; the rule in `lost-sign-in.js`). Without a password at once; with one, the login screen comes over the page (`docs/ui/login-screen.md`, "After a server restart"). Then the text is sent as on a reconnect. A page signed out under the same run (a Lock, a timeout, Sign Out elsewhere) goes to Session locked, except one that timed out holding unsaved text ("A session that ends" below). A restore re-executes the server but keeps its run (`environ_for_restart`, `continue_run_after_restore`), so a page it signs out goes to Session locked too, rather than sending text typed before the restore over the restored notes.
- **Connection warning at login** (2026-12-22). Before recording focus for the return to the page, `Auth.signBackInAfterRestart` clears the warning through `clearConnectionWarningForLogin`. ModeContext clears only the banner flag. FloatingMessages removes the connection card and cancels its timer or closes its dialog. While the login form covers the page, late failures cannot show it again. Only successful sign-in restores disconnected editing and retries unsent text.
- **Requests refused while the login screen is over the page** are expected, not defects: a notice that asks the server on a key press (the trim, backup and password-audit reminders) gets a `401` while the password is being typed, and `shouldSuppressFatalOverlay` keeps such an `HttpRequestError` off the error overlay (`error-overlay.js`, `isRefusedWhileLoginIsOverPage`; built 2026-12-03 after the overlay covered the login screen). The same holds **from the moment a request finds the page signed out**: `Auth.forceLogout` marks the page at once (`setPageFoundSignedOut`), before its status check answers or the login screen shows, and the mark clears once the page is signed in again (2026-12-04, an iPhone after a restart: a reminder check's `401` reached the overlay first, the page stopped, and Log In did nothing; browser suite `connection-drop`, both restart cases). And for **any** refused request, whatever made it (the AI chat's own requests never tell `Auth`): before an `HttpRequestError` is shown red, the overlay asks `/auth/status` whether this page is still signed in; signed out, it is expected and the status check brings the login screen; signed in, or the check failing, it is thrown again and shown (`throwRefusalUnlessSignedOut`, 2026-12-04).
- **A hosted vault that restarted with another access** (built 2026-12-03): the status check carries `vault_access`, and the page follows it without a reload. A vault that came back read-only takes no save: a note being edited leaves edit mode unsaved, and its typing waits on a "Not saved: this vault is read-only" card with Copy. One that came back with full access loses its read-only card and takes edits again (`docs/future-plans/hosted-account-states.md` §3.1, "Across a restart").
- **A vault restarting behind the hosted service's proxy** (built 2026-12-02; the maintainer's decision of that day): while a hosted vault's container is stopped or starting, the proxy answers `503` with the JSON body `{"restarting": true}`. The page takes that as no answer at all (`restarting-answer.js`, wrapped around `fetch` in `main.js` before anything is requested), so it is a lost connection in every respect above: no error shows. Any other 502 or 503 is the error it was. Since 2026-12-27 a hosted MetaList gives the same answer itself for a request its storage failed (`handle_storage_error`, `app/main.py`), once it has read the vault again: the change is sent again and saved. Off the hosted service it never sends it. Tests: `tests/unit/restarting_answer.test.mjs`, and the last case of the `connection-drop` suite.
- **A change sent again applies once** (step 3, database version 22): a change whose request or answer is lost is sent again with its change ID after 1 s, 2 s and 5 s, before the amber card shows. The server applies a change ID once; a repeat is answered "already applied", the command ends quietly, and the view shows the change as it shows one made elsewhere (`commit-and-shutdown-protocol.md` §3.3).
- **Not after a day** (2026-12-25). A suspended tab ends its pause when it wakes, which can be long after the server has forgotten the ID (7 days): sent again then, one ⌘Enter made two notes. A change whose first request is over a day old is not sent again (`change-resend.js`, `isSafeToSendAgain`). It fails as an unreachable server's does: the amber card shows, the note being edited keeps its text, and the next status check reads what the server has. A clock set back meanwhile counts as too old. Requests without a change ID, such as the editor's own save, repeat safely at any age.
- **"Saving…" only when slow** (step 5, decided 2026-11-28): a quick save shows nothing. One that takes over a second shows a "Saving…" card until it ends (`slow-save-notice.js`). There is no pending list: other changes are refused while disconnected, and the one in flight is sent again with its change ID.
- **One editing pass is one undo step** (step 6): the saves of one pass (autosaves, the save on hiding the page, the save on leaving) are taken back by one undo (`record_edit_pass_update`).
- **A save from an older revision is refused** (step 4, database version 23): another view changed the note since this page opened it (its edit lock had lapsed, say during a long outage). Edit mode ends without saving, the note shows as it is, and the typing waits on a lasting "Not saved: changed elsewhere" card with Copy, as when editing is taken over too late to save.
  The save's base revision belongs to the draft. Opening a note, drawing a replacement from the server, or receiving the editor's own successful save sets that revision. A refresh that keeps the editor's text keeps its revision too, even if the server reports a newer one. Otherwise the next save can silently overwrite the other view's work.
- Tests: `scripts/browser-connection-drop-regressions.mjs` (suite `connection-drop`: a drop while typing, a lost request, a lost answer, a stale save, Escape while disconnected, the reconnect, a restart without and with a password; the smoke restarts its own server for it), `tests/unit/lost_sign_in.test.mjs`, `tests/unit/autosave_type_ahead.test.mjs`, `tests/unit/leaving_save.test.mjs`.

### Leaving the page

Built 2026-11-27 (`events/leaving-events.js`; `docs/ready-to-build/commit-and-shutdown-protocol.md` §3.1 and §3.5). Before, a note typed in and then hidden or closed within the autosave's 10 s was not saved, and closing lost the typing without a word.

- **Hidden** (`visibilitychange` to hidden, and `pagehide` for browsers that hide a closing page without saying so): the note being edited is saved at once, as a command (`save on leaving`). It waits for a command that is running (`CommandGate.runWhenFree`) and is skipped if that command left edit mode, which saved the note. The note stays in edit mode: the caret, the focus and the scroll position do not change (principle 2: only the user's action changes the screen). Letters typed on coming back while the save runs are kept, as during the autosave (`type-ahead-service.js`).
- **Closing an editor** (2026-12-22). A non-persisted `pagehide` sends a keepalive release for the document. Firefox can interrupt a listener during teardown. The leaving handler listens in both phases and remembers only which events it already dispatched, so the second listener can cover an interruption without repeating a save. The server releases its pencil after its last pending save succeeds, whichever arrives first. Hiding or putting a page in the back/forward cache keeps the edit. Until the editor has its initial content there is no draft to save. See [multi-view editing](../design/multi-view-editing.md).
- **Closed or reloaded with unsaved work** (`beforeunload`): the browser asks, in its own words, and the same save starts. Stay finds the typing saved, so leaving again does not ask. Leave still sends the save: every note save is marked to outlive its page (`keepalive`, `api-client.js`, `saveNote`), which a browser allows for a request body up to 64 KiB (`KEEPALIVE_BODY_LIMIT_BYTES`, `fitsKeepalive`). A larger save is sent as before and is cancelled when the page goes, which is what the question warned about.
- **Unsaved work** is asked of the editor itself, not of the dirty flag alone (`editedNoteHoldsUnsavedWork`, `content-actions.js`): the text differs from what was saved (text can arrive with no input recorded: dictation, autocorrect), or the tag bar differs from the saved tags. Asking records nothing. With nothing unsaved, nothing is sent and the browser does not ask, in edit mode too.
- **A list refresh records such text as a change** (2026-12-03): every command on an edited note ends with a refresh whose result the command takes as the note's recorded text. Text the editor kept through the refresh that no input recorded becomes the recorded text and the note counts as changed (`recordTextEditorKeptThroughRefresh`); before, text dictated during Move Note Down was recorded as unchanged and reverted at Escape (`docs/BUGS.md`).
- Only the edited note's own work asks. A command that is running does not: MetaList reloads the page itself inside some commands (a restore, a lock), and a question there would stop them.
- The drawing editor keeps its own warning (`docs/ui/excalidraw.md`); a note is never in edit mode while it is open, so the browser asks once.
- The browser suites answer the question Leave and count it (`scripts/browser-app-idle.mjs`, `answerLeaveBoxes`), since a reload in a suite means to leave.
- **Shown again, the page loads new code** (built 2026-12-04, the maintainer: "I need it to always load up new code", after an iPhone kept running code loaded an hour before). An open page runs the code it loaded; when it becomes visible again (`visibilitychange`, or `pageshow` from the back-forward cache) it fetches `/` and compares the code version in it (`/static/v/<version>/`, the import map in `base.html`) with its own module address; changed, it reloads. Never over unsaved typing in the edited note, a dialog or a running command (it waits up to 10 s for the work the page does on being shown, else tries the next time). Started on the login page already (`main.js`, `code-freshness.js`; the workspace hands it its busy check, `app-start.js`). **The same after a server restart:** the page signs back in as it was (below), sends its unsent text, then loads the new code if the restart brought any (`resumeAfterSigningBackIn`, `app-start.js`); before this, restarting the vault left an open iPhone on code from an hour before. Tests: the `leaving` suite (`shownAgainLoadsNewCode`, both browsers), the `connection-drop` suite (`restartWithNewCodeReloads`), `tests/unit/code_freshness.test.mjs`.
- Tests: `tests/unit/leaving_save.test.mjs`, `tests/unit/external_editor_save.test.mjs` (`editedNoteHoldsUnsavedWork`), and the `leaving` browser suite (`scripts/browser-leaving-regressions.mjs`: hidden with typed text, with a typed tag, with a note over the limit; reload answered Leave and Stay; nothing typed). The suite's one page is always in front, so the suite plays the hiding; a real tab switch and reload were tried by hand in Chrome on 2026-11-27.

## Boolean Flags vs. Traditional State Machines

The ModeManager's boolean flags approach differs fundamentally from traditional state machines in several important ways:

### Context Retention

A key advantage of the boolean flags approach is **contextual memory**:

```javascript
// In an action method:
void CommandGate.run('note.save', async () => {
  await NotesAPI.saveNote(noteId, contentHTML, tags)
  await actionRefreshAndMaybeSelect({ context: 'note.save' })
})
```

With a traditional state machine:
- Entering a "loading" state would typically EXIT the "editing" state
- You'd need to store what state to return to after loading
- Complex state machines need "history" mechanisms to track this
- Each combination of states becomes its own state (EditingAndLoading, IdleAndLoading, etc.)

### Parallel Concerns

The boolean flags approach naturally models parallel concerns:

```javascript
// These can all be true simultaneously
ModeContext.isEditing     // User is editing a note
ModeContext.isCallingApi  // An API request is in progress
ModeContext.isLoading     // UI is showing a loading indicator
ModeContext.isDirty       // Content has unsaved changes
```

With traditional state machines:
- Each combination becomes a distinct state
- The number of states explodes exponentially
- Transition rules become extremely complex
- Debugging becomes difficult ("why am I in EditingDirtyLoadingState instead of EditingDirtyState?")

### Simpler Validation

With boolean flags, validation rules are simple expressions:

```javascript
// Clear invariants
if (this._editing && !this._currentNoteId) {
  throw new Error('Invariant violation: editing mode is active but no currentNoteId is set');
}
```

With state machines:
- Validation is embedded in transition rules
- It's harder to express invariants that span multiple aspects of state
- Validating becomes more complex as the number of states grows

## Logging System

The ModeManager uses a categorized logging system to make debugging easier:

### Log Categories

- **[ACTION]**: High-level user actions (selectNote, deselectNote)
- **[STATE]**: Individual state changes (editing, currentNoteId)
- **[EVENT]**: Raw DOM events (click, keypress)
- **[NOOP]**: No-operation events (when an action is intentionally skipped)
- **[INIT]**: Component initialization
- **[ERROR]**: Errors and exceptions

All logs are prefixed with `+++ ModeManager` for easy filtering in the console.

### Logging Best Practices

1. Use `logAction()` for high-level operations that affect multiple states
2. Use `logState()` for individual state property changes
3. Use `logDebug()` with the EVENT category for raw DOM events
4. Use `logNoop()` when an event is processed but intentionally ignored
5. Use `logError()` for validation failures and exceptions

## Asynchronous Code Pattern

The ModeManager uses `async/await` for readability, but cleanup must be written in the project’s allowed style.

### Cleanup (No Leaked Busy State)

The startup JS sanity rules disallow `try { ... } finally { ... }` without a `catch` in JS, so cleanup should use `.finally(...)`:

```javascript
await somePromise.finally(() => {
  // cleanup
})
```

When you need a multi-step block with cleanup:

```javascript
await (async () => {
  // ...multiple awaits...
})().finally(() => {
  // cleanup
})
```

### Key Benefits

1. **Linear Code Flow**: Code executes top-to-bottom in a more readable and maintainable way
2. **Better Error Propagation**: Errors naturally propagate up the call stack when not caught
3. **Simplified Variable Scoping**: Variables are accessible throughout the entire function
4. **Reduced Nesting**: Eliminates the "pyramid of doom" from nested Promise chains
5. **Improved Debugging**: Error stack traces are more accurate and meaningful

### Implementation Guidelines

```javascript
// DO: Use async/await
export async function saveNote(noteId) {
  // Validation
  if (!noteId) {
    throw new Error('Cannot save note: noteId is required');
  }
  
  // Set loading state
  ModeContext.setLoading(true);
  
  // Call API and await result
  const response = await NotesAPI.saveNote(noteId, contentHTML);
  
  // Update state after API call
  ModeContext.setLastSavedContent(contentHTML);
  ModeContext.setDirty(false);
  
  // Clear loading state
  ModeContext.setLoading(false);
  
  return response;
}

// DON'T: Use Promise chains
export function saveNote(noteId) {
  // Validation
  if (!noteId) {
    throw new Error('Cannot save note: noteId is required');
  }
  
  // Set loading state
  ModeContext.setLoading(true);
  
  // Call API with Promise chain
  return NotesAPI.saveNote(noteId, contentHTML)
    .then(response => {
      // Update state in nested callback
      ModeContext.setLastSavedContent(contentHTML);
      ModeContext.setDirty(false);
      
      // Clear loading state
      ModeContext.setLoading(false);
      
      return response;
    });
}
```

### Rule of Thumb

* All asynchronous functions should be marked with `async` keyword
* Use `await` for all Promise-returning function calls
* Avoid `try/catch` blocks to maintain fail-fast behavior when errors occur
* Prefer `await` for linear work. Use `.finally()` for unconditional cleanup and selected rejection handlers only under the exception policy above.

This pattern works particularly well with our "Always Be Changin'" (ABC) validation approach, as the linear flow makes state transitions more explicit and easier to follow.

## Code Examples

### Event Handler (Processing but not "doing")

```javascript
function handleClick(event) {
   // Determine what was clicked
   const noteContent = event.target.closest('.note-content');

   if (noteContent) {
      const noteId = noteContent.closest('.note').dataset.noteId;

      // Only call the action if needed (avoid redundant operations)
      if (!ModeContext.isEditing || ModeContext.currentNoteId !== noteId) {
         // Map the event to an action (but don't modify state directly)
         actionSelectNote(noteId);
      } else {
         // Log intentionally ignored operations
         Logger.logNoop('Click in already selected note - no action needed', {noteId});
      }
   }
}
```

### Action Chaining

Some user interactions require multiple actions to execute in sequence. Event handlers can orchestrate this without directly handling state changes:

```javascript
function handleSearchClick(event) {
   // 1. Check if we need to deselect the current note first
   if (ModeContext.isEditing) {
      // Call the deselectNote action to properly exit editing mode
      actionDeselectNote();
   }

   // 2. Now focus the search field and enter search mode
   actionEnterSearchMode();

   // 3. Log the user's intention at a high level
   Logger.logDebug('User clicked search - chained deselectNote and enterSearchMode', {
      wasEditing: ModeContext.isEditing,
      searchQuery: ModeContext.searchQuery
   }, Logger.LogCategory.EVENT);
}
```

This approach:
- Keeps each action focused on a single responsibility
- Allows event handlers to orchestrate complex sequences
- Maintains proper logging of the intent and sequence
- Preserves the principle that only actions modify state

### Action (The "doing" part)

```javascript
export async function selectNote(noteId) {
  // Validation
  if (!noteId) {
    throw new Error('Cannot select note: noteId is required');
  }
  
  // Check if we're already calling the API
  if (ModeContext.isCallingApi) {
    Logger.logError('Cannot select note while API call is in progress');
    return;
  }
  
  // 1. Update state - mark that we're calling API
  ModeContext.setLoading(true);
  
  // 2. Make API call to load note content
  const response = await api.fetchNoteContent(noteId);
  
  // 3. Process API response
  
  // 4. Update state with note content and set editing mode
  ModeContext.setCurrentContent(response.content);
  ModeContext.setCurrentNoteId(noteId);
  ModeContext.setEditing(true);
  
  // 5. UI update - focus the editor
  document.querySelector(`[data-note-id="${noteId}"] .note-content`).focus();
  
  // 6. Final state change - mark API call as complete
  ModeContext.setLoading(false);
  
  // 7. Validate the resulting state
  ModeContext.validate();
  
  // 8. Log the action completion
  Logger.logAction('selectNote', { noteId, success: true });
}
```

The example above illustrates how an action can:
1. Validate inputs
2. Change state (multiple times)
3. Make API calls
4. Process responses
5. Update the UI
6. Handle errors
7. Validate state consistency

## Multi-Tab Extension

The ModeManager architecture naturally supports extending to multi-tab search contexts without breaking the core design principles.

### What a search context keeps, and what is shared

Decided 2026-11-02 (the maintainer): **anything that changes which notes you see, or the order you see them in, belongs to the search context**: the search, the sort, the date range, the Notes with Files filter, the view (All or Untagged), the virtual folders chosen in the tree (search text since 2026-11-11, `docs/design/folder-tags-in-search.md`). All of it is saved with the search context in tab state (`app/services/tab_state.py`), so a server restart keeps it (the folder since 2026-11-07). **How the screen is laid out is shared by every search context**: whether the folder tree shows, which virtual folders are open (▸/▾), the tree's and the chat's widths, whether the chat shows, the theme. Switching contexts changes what the list shows, never the shape of the screen around it (`docs/ui/interaction-principles.md`). Whether the tree shows is kept on the server for each view (each browser tab or device: `treeShown` in a view's place, `tab_state.py`, `POST /virtual-folders/tree-shown`; per view since 2026-11-14, `docs/design/multi-view-editing.md`), so a reload keeps it and another window keeps its own; the folders tab changes it and nothing else (since 2026-11-11, `docs/design/folders-tab-and-multiple-folders.md`: folder contexts, a kind of search context from 2026-11-07, became ordinary ones). A folder newly chosen opens the folders above it so it shows.

Duplicating a search context (its `+`) copies all of that: the search (its folders included), sort, date range, Files filter and Untagged view. A new search context, a reference view included, starts with none of it: no search, Normal order, every note (`TabStateStore.create_tab(copies_view=…)`, `copiesView` on `POST /notes/tab-state/new-tab`). The server keeps the Untagged views with the tabs (`untaggedViews`, `POST /notes/tab-state/untagged-view`), as it keeps the date ranges and Files filters, so a reload keeps them; the browser records them from every tab-state answer (`ModeContext.recordUntaggedViewsFromServer`). Saved states from before 2026-11-11 named folder contexts, their folders and the order the tabs were last shown in (`folderContexts`, `folderFilters`, `recentTabs`): they convert once on load, each folder context an ordinary one with its folder in front of its search, the tree shown when the context shown was one.

A new search ends the Untagged view, unlike a sort order, date range or Files filter (decided 2026-11-02, the maintainer): search is antithetical to the Untagged view, which shows the notes no search by tag would find, so the two never combine.

### Tab State Integration

Tabs add a **minimal layer** above the existing global ModeContext and the
server keeps that structure hot in memory, so browser restarts no longer lose
search contexts:

```javascript
// Existing global state (shared across tabs)
ModeContext = {
  // These remain global - never edit in background tabs
  editing: false,
  loading: false, 
  isDirty: false,
  currentNoteId: null,
  clipboardNoteId: '456',
  
  // New tab management
  activeTabId: 'tab-uuid-work',
  tabOrder: ['tab-uuid-work', 'tab-uuid-personal'],
  tabs: {
    'tab-uuid-work': { searchQuery: 'project alpha', scrollY: 150 },
    'tab-uuid-personal': { searchQuery: 'recipes', scrollY: 0 }
  }
}
```

- `tab-state-service.js` fetches `/api2/notes/tab-state` on startup and hydrates
  `ModeContext` so the UI mirrors whatever the previous window last displayed.
- Tab IDs are server-assigned UUIDs and a `tabOrder` array defines display order.
- The UI reorders tabs by dragging one tab row over another. A drop moves the dragged
  tab into the hovered tab's former slot, updates `tabOrder`, and asks the server for
  that move by name (`POST /api2/notes/tab-state/move`, `TabStateStore.move_tab`; the
  order in a saved snapshot is never taken, 2026-11-17). Hovering retains the normal pointer; the
  grabbing cursor starts only after the browser begins a drag.
- The `+` duplicates a tab: the new tab copies its search, scroll and everything it shows (above), then the search field is focused and its copied query text is fully selected so it can be replaced immediately. A blank new tab starts with nothing.
- If the source tab survives a server restart but its detached DOM cache does not, tab duplication still succeeds: the new tab keeps the duplicated tab-state metadata and the next `/notes/view` response bootstraps its DOM from the server.
- The server remains the source of truth: an action names what it does to the contexts and the server answers with the result. When the list changes with it (another context, a new one, a folder, a sort order, a filter, a reference opened or closed), both come in one request, `POST /api2/notes/contexts-view` ([protocol](../design/differential-view-protocol.md#search-contexts-and-their-view-in-one-request)). The single-purpose endpoints serve what needs no list.
- Scroll/search changes are throttled (≈1 Hz) and POSTed back so the cache stays
  aligned with the DOM without spamming requests. A scroll goes by name, one request for
  each tab whose scroll changed (`POST /api2/notes/tab-state/scroll`, `TabStateStore.set_scroll`;
  the scroll in a saved snapshot is never taken, 2026-11-17).
- Scroll polls never overlap a pending scroll save. Snapshot saves from scroll,
  search, and tab actions share one request at a time; waiting callers read fresh
  state after the preceding response updates the version/signature. Failure
  releases the pending request and still propagates. Scrolling or switching tabs
  during a save is picked up by the next poll, without duplicate completion writes.
- A scroll is measured before it is sent, so one measured before a sort order, date
  range or Files filter changes could reach the server after it (seen under parallel
  browser-suite load, 2026-10-25; since 2026-12-23 it goes in the same request, before the change). The scroll request carries the `version` the browser
  had; `TabStateStore.set_scroll` takes no scroll (`scrollY`, `scrollAnchor`,
  `anchorRootId`) for a tab whose scroll restarted at a later version, and only the
  sort-mode endpoint sets a tab's `sortMode`. Without
  that, the tab went back to the old order on the server, also after a reload.
- **Replacing search results** (2026-12-22). ModeContext owns the executed query, its rendered status and the diff base. A final quote can reuse an equivalent completed search. A paste runs after cleanup without waiting for more typing. A newer complete query supersedes the old answer and resets its diff base. The DOM cache service keeps outgoing rows visible and inert until the replacement arrives, then caches them under their original context or discards them for a fresh search. A populated cached context restores its rows and scroll immediately. The destination request can overlap recording the selected context after the outgoing state is saved. Only [a transition from visible notes to a confirmed empty search](interaction-principles.md) fades. The cache service animates an inert copy for 300 ms outside the command. New input, a restored context or an accepted view removes the copy immediately. An old animation cannot clear a later one.
- **Refreshes in flight.** A refresh asked for while another view request is in flight
- **A refresh that waited reads its tab after the wait** (2026-11-22). The tab shown, its search and the edited note are read once the request's turn comes, not when it was asked for: a tab change that went first left a waiting refresh asking for the old tab, and its response had nowhere to go ("notes.view response for tab A arrived after the active tab changed to B", GitHub's `reference-views` in Firefox). A tab change that asks the server before it switches (a reference page closed with its notes, search contexts changed elsewhere, a renamed tag) takes the server's tabs only with no view request in flight: one started while the server was asked lands first, then the tabs are read again (`reloadTabStateOnceViewRequestsLand`, tab-state-service.js). Holding view requests back while the server was asked was tried and dropped the same day: a refresh then waited on the server past its 5-second limit (`live-changes`).
  waits for it (`waitForViewRequestIdle`, failing loudly after 5 s), then runs:
  `actionRefreshAndMaybeSelect` never skips. The request in flight was built from the
  state before the caller's change, and many callers use what the refresh returns.
  Until 2026-10-26 a refresh was dropped unless the caller passed `requireExecution`
  (then only sort order, date range, Files filter and Untagged). That made switching
  notes crash ("Redundant state change: currentContent is already null"), left a
  moved note without its content, and left deleted notes, undos and old search
  results on screen. It was most likely right after a restart, while link titles
  and site icons arrive and each refreshes the view. Only the infinite-scroll poll
  skips a round while a request is in flight, by asking `isViewRequestInFlight` in
  the same task as its call: it comes again in 0.8 s, or 0.1 s after a scroll, and its "Infinite scroll
  blocked" check assumes its own request ran. A sort change that waited asks afresh
  from the top of the new order (`startAtListTop`, `resetViewCacheBeforeFetch`): the
  roots a poll tick recorded meanwhile, and the view the request in flight cached, belong
  to the old order, and until 2026-10-27 asking with them could open the sorted list
  partway down. Waiting cannot hang: the render after
  the fetch is synchronous. Browser regressions: `scripts/browser-refresh-in-flight-regressions.mjs`
  (switching notes, moving the edited note, deleting) and `scripts/browser-sorted-tab-regressions.mjs`
  (sort order); `tests/unit/refresh_in_flight.test.mjs` keeps the poll the only one that may skip.
- The server persists the tab-state snapshot per namespace in the main SQLite DB, so
  active tab/search/scroll context survives server restarts instead of only browser reloads.
  Nothing is stored until a tab first changes, so a new vault's first tab has the same fixed ID at
  every start (`_FIRST_TAB_ID`, 2026-12-26): with a new one each time, a page left open over a
  restart was refused on every request until it was reloaded.
- Command-palette preferences and usage history now follow the same namespace-scoped model:
  the browser loads them as it starts (`GET /api2/workspace-start`), persists updates back to the
  main SQLite DB, and only keeps `sessionStorage` for per-tab ephemeral ids.
- One `PreferencesStore` per page holds the preferences, the palette's. Each save sends all of
  them, so nothing else may read and rewrite the saved set: until 2026-12-23 the reminder stack
  did, and the next setting changed undid its fold.
- Session Idle Timeout… is also namespace-scoped, but it is server-owned auth state in
  `app_settings`, not client-state mirrored into the browser. It is disabled by default;
  when explicitly enabled, expiry invalidates authentication without purging the hydrated
  server cache. Explicit logout still purges decrypted runtime state.
- If password protection is enabled, that persisted tab-state payload is encrypted at rest;
  passwordless namespaces keep the same payload in plaintext.
- **Diff isolation**: the server keeps a warm view per tab (what that tab displays), so
  `/notes/view` diffs each tab against its own baseline and the browser sends only its
  visible roots. Each tab loads only a band of roots around its viewport, so no tab
  carries the roots you scrolled past in another.
- With a single interactive client, this namespace-scoped persisted snapshot keeps
  persistence simple: new browser windows and restarted servers immediately reuse
  the stored tabs.

### Event-Driven Tab Switching

The event → action → state pattern handles tabs naturally:

```javascript
function handleTabSwitch(newTabId) {
  // Event handler determines intent
  if (ModeContext.activeTabId === newTabId) {
    Logger.logNoop('Tab already active', {tabId: newTabId});
    return;
  }
  
  // Action orchestrates the complex operation
  actionSwitchToTab(newTabId);
}

async function actionSwitchToTab(newTabId) {
  // 1. Save current context
  saveCurrentTabContext();
  
  // 2. Clean up current state (no background editing)
  if (ModeContext.isEditing) {
    await actionSaveAndDeselect(); // tab switches should be single-click: save+exit, then switch
  }
  
  // 3. Switch tab context
  ModeContext.setActiveTab(newTabId);
  
  // 4. Restore new context  
  await actionRefreshView();
  restoreTabScrollPosition();
}
```

### Undo/Redo with Context Boundaries

Application undo/redo is **server-side** and scoped by a client-computed `undoContext` (`tabId + searchQuery + epoch`). The epoch creates an explicit boundary even when tab and search text stay the same.

- The client sends `undoContext` on every relevant request (including `POST /api2/notes/view`).
- When `undoContext` changes, the server **clears** the undo+redo stacks for that `clientId`.
- This guarantees `Cmd+Z`/`Cmd+Y` never crosses tab or search boundaries.

History contains supported saved mutations, not every operation that writes state:
- Selecting, switching between, and deselecting notes do not add history entries.
- Saving changed note content/tags adds an `update_content` entry.
- Structural and persisted presentation mutations (create, delete, move, collapse/expand, paste, split) add their corresponding entries.
- While a note editor has unsaved or previously saved local edits in its current session, `Cmd/Ctrl+Z` and `Cmd/Ctrl+Shift+Z` remain browser-native text-editing operations. MetaList maps `Cmd/Ctrl+Y` to the active editor's local redo command so macOS browsers do not open History; no server request is made. When the active editor has no local edit history, application Undo/Redo remains available for saved mutations such as creating that note.
- Application Undo/Redo started in view mode remains in view mode; `focusNoteId` scrolls the affected note into view without selecting it for editing.
- A collapsed note temporarily expanded for editing does not add a selection-related history entry.

### Bulk Operations Are Outside Ordinary Undo/Redo

Context-wide/global bulk operations are history boundaries, not ordinary undoable actions. Existing examples include root prioritization, root alphabetization, timestamp repair, and imports. A bulk operation that changed something also empties every other view's history (`reset_undo_after_bulk_change`, `empty_undo_after_import` in `app/services/undo_state.py`). An atomic transaction guarantees all-or-nothing application; it does not imply an undo entry.

This distinction concerns operation scope, not simply the number of records touched: an existing local action such as split, paste, or subtree deletion can retain its supported undo behavior. A bulk pass across potentially thousands of offscreen notes does not have a meaningful ordinary current-view Undo presentation.

For bulk AI proposal generation, acceptance, and rejection/removal, the contract is:

- After successful application, clear the pre-existing undo **and** redo stacks through the search-context boundary mechanism. Create no per-note or combined bulk undo entry and no bulk Undo affordance.
- On failure, cancellation, or decline, preserve existing history. No-change results preserve history as well.
- Keep individual proposal accept/reject controls undoable.
- Explicit bulk accept/remove commands name an action and scope; they are not a per-pass reversal system.

Opening the command palette no longer advances the undo epoch. Only successful bulk changes invalidate history; merely opening or dismissing their controls does not. See [command palette boundaries](command-palette.md#undoredo-boundary).

### Context Boundary Rules

- **Tab switches**: clear undo/redo stacks (new `undoContext`).
- **Search changes**: clear undo/redo stacks (new `undoContext`).
  - Search execution refreshes `/api2/notes/view` using the new query and resets scroll/root-window state.
- **App reload**: clears undo/redo stacks (fresh server state).

**Performance Note (Tab Switches):**
- The UI may cache/detach the rendered notes DOM per tab so switching back to a deeply-scrolled tab is instant; the next `/api2/notes/view` call reconciles any diffs.

**Edit Mode Integration:**
```javascript
// Enter edit mode
async function actionSelectNote(noteId) {
  ModeContext.setCurrentNoteId(noteId);
  ModeContext.setEditing(true);
  await actionRefreshView();
}


// Exit edit mode (Esc / click-outside): the save and the list in one request. Edit mode ends
// once the text is stored, or at once when there is nothing to store (change-actions.js).
async function actionDeselectNote() {
  await actionLeaveNoteAndChange({ leave: clearSelection, nextNoteId: null, listChanges: () => [] });
}
```

### Design Benefits Preserved

The tab extension **maintains all core ModeManager principles**:

1. **Single Global State**: ModeContext remains the single source of truth
2. **Fail-Fast Validation**: Tab switching triggers full state validation  
3. **Event-Driven Flow**: Tab operations follow event → action → state pattern
4. **Transparent Debugging**: All tab state visible in single object inspection
5. **Action Composition**: Complex tab operations compose existing actions

### Implementation Strategy

- **Phase 1**: Add tab properties to ModeContext, persist via `/api2/notes/tab-state`
- **Phase 2**: Implement tab switching actions using existing patterns
- **Phase 3**: Extend undo commands to capture tab snapshots  
- **Phase 4**: Add tab UI components and keyboard shortcuts

The event-driven architecture makes this extension **additive rather than disruptive** - existing code continues to work while new tab functionality layers on top.

## Future Considerations

1. **Action Composition**: Complex operations can be built by composing multiple actions
2. **Undo/Redo**: The action pattern makes it easier to implement history tracking
3. **Middleware**: Additional processing can be added between actions and state changes
4. **State Persistence**: The clean separation makes it easier to save/restore state

## Migration Path

The ModeManager is designed to run in parallel with the existing state machine during migration. By using the capture phase for event listeners, it can observe user interactions before the state machine processes them.

## Floating note windows

Floating windows belong to the current authenticated page, independently of ML3 tabs and search state. ApplicationState owns their note IDs, geometry, stacking order, refresh revisions, and active pointer gesture. The DOM stays outside the diff renderer and is isolated in shadow roots; there are no duplicate note IDs in the main editor DOM. Windows display saved note content and its entire subtree and never expand the AI disclosure scope. Their endpoints are authenticated read-only projections without tab/undo mutations.

### Editing in a floating window

Agreed 2026-11-21 (cases 1 to 8, with "Trip plan" in a window): a click in a note's text in a window edits it there with the list's editor; a note edited elsewhere is saved and left first; Escape or a click outside saves and leaves edit mode and the window stays, keeping the focus, so a second Escape closes it; the list's copy of the note shows the pencil of a note edited elsewhere, and a click in it moves the editing to the list; the caret stays in the window's own scrolling area, above the tag bar, and the page behind does not scroll; the window takes no refresh while a note in it is edited and shows the saved note after; a new note made from the window is edited there and one moved out from under the window's note is edited in the list; dragging inside a window came the next day ("Dragging in a floating window", below). No new note goes beside the window's own note (the maintainer, 2026-11-22): ⌘Enter on it and ⌘⌥Enter on a note right under it do nothing there (`isEditedWindowsOwnNote`, note-actions.js). Nor is the window's own note deleted or cut out from inside its window: ⌘⌫ (`deleteEditedNoteAskingIfReferenced`) and ⌘X do nothing on it, and its menu hides Delete Note and Add Sibling Note (`isWindowsOwnNote`, context-menu-registry.js), as it hides Add Note One Level Out for a note right under it. Agreed 2026-11-22 (with "Game idea: Medieval Autobattler"): a window draws its notes as the list does, read-only or while one is edited: a gallery shows its grid only, with its switch, the same saved choice as the list's; every note is folded as saved, with its arrow, and an arrow folds or unfolds the note everywhere (as an arrow inside an embed does).

- **One editor, two places.** The editor finds notes through `editing-surface.js` (`findNoteElement`, `DOMUtils.getNoteById`): the whole page normally, the edited window's tree while a note is edited there. The list's renderer (`differential-view-service.js`) and list-only services look in `#notes-container` alone (`findListNoteElement`), so a window's copy of a note never confuses the list.
- **The window's notes.** `GET /notes/{windowNoteId}/floating` answers the window's notes as the list draws them, folded as saved (`snapshot.build_window_state`), and `drawWindowNotes` (`floating-note-editing.js`) builds them with the list's own builder (`buildWindowNoteTree`, which leaves the list's note hashes alone), then the list's fold arrows (`collapse-affordance-service.js`) and gallery choice (`markGalleryNotesIn`). While nothing in it is edited, the window draws them in its shadow root, where no page lookup sees them. On a click, `floating-note-editing.js` asks `GET /notes/{windowNoteId}/floating/editing?editingNoteId=` for the same notes with the edited one as raw source and the notes above it open (status `outside` once the note has left the window), draws them into a `.floating-note-editing-tree` in the page, slotted into the window, and hides the read-only drawing. A fold arrow in the read-only drawing calls `collapseNote`/`expandNote`, and the gallery switch `toggleGalleryOutline`; in the edited notes the list's own handlers do. The window's event isolation lets events in that tree reach the editor.
- **The lock.** The view still holds the edited note's lock through `/notes/view`, which carries `editingInWindow`: the server holds the note as usual but builds the list without it edited (`editingNoteId` null) and names it in `windowEditingNoteId`, which puts the pencil on the list's copy.
- **A new note.** Outside a window its answer opens it, in one request ([protocol](../design/differential-view-protocol.md#changes-and-their-view-in-one-request)); made while a note is edited in a window, it is made first and then switched to, as below.
- **Switching and leaving.** `actionSwitchNotes` asks the window first (`switchesInWindow`): after a press in the window it edits the other note there, if the server finds it under the window's note; otherwise the window is left (`actionDeselectNote`, which calls `leaveEditingWindow`) and the note is edited in the list. A click on the list's copy of the edited note counts as a click on another note (`isCopyOfNoteEditedInWindow`).
- **Following changes.** Every list refresh while a note is edited in a window asks the window to follow: it draws its notes again only when their shape (ids, parents and folds) changed, around the edited note's own element, keeping its caret (`captureEditingFocus`/`restoreEditingFocus`); text changes elsewhere wait until editing leaves the window.
- **The caret.** `input-events.js` keeps the caret inside the window's scrolling area above the sticky tag bar (`keepCaretInWindow`); the area's `scroll-padding-bottom` does the same for the arrow keys. Tag suggestions open upward in a window. A click's caret spot is taken from the read-only drawing as a text anchor (`captureClickAnchorFor`, with `caretPositionFromPoint` looking into the windows' shadow roots), as in the list.

A window asks for its notes every half second, skipping its round while anything runs. A change made in a window (a fold arrow, a gallery's switch, a drag) doesn't wait for that: `showChangeInWindows` draws every window again in the turn right after the change's command (2026-12-26; before, the change showed up to a second later).

Unchanged revision checks avoid rendering; unrelated revisions with the same notes preserve existing DOM and scroll. Refreshes do not overlap, and closed window IDs reject late responses. Login/session teardown removes the windows and their timer/listeners. No window geometry or plaintext content is written to browser storage or persisted to disk.

### Dragging in a floating window

Agreed 2026-11-22 (cases 1 to 6, with a window on "Trip plan" holding "Tickets", "Train" under it, and "Packing"), following interaction principles 1 and 2: only the user's action changes the screen, and the dragged note stays under the pointer.

1. A note dragged up or down lands among the notes beside it, in the window and the list, with the list's ghost, landing line and cursor icons (the same preferences).
2. Dragged right it goes under the note above it; dragged left it comes out beside its parent.
3. Nothing is dragged out of the window: the window's own note does not drag, and a note right under it has no drag to the left (no landing line, as any move that is not possible).
4. A drag starts only while no note is edited, as in the list; a press and release without moving still edits the note.
5. Near the top or bottom edge of the window's scrolling area a drag scrolls the window; the page behind does not move.
6. Not included: dragging between the list and a window, or between windows.

- It is the list's own drag (`mouse-events.js`): a window keeps its presses to itself, so `floating-note-service.js` hands `mousedown`, `mousemove` and `mouseup` on its drawing to `beginMoveDragInWindow`, `continueMoveDragInWindow` and `finishMoveDragInWindow`, with the element really under the pointer (an event leaving the window's shadow root names only the window). During the drag, and until its move is made, the editor finds notes in that window's drawing (`editing-surface.js`, `startDraggingInWindow`).
- The move itself is leaner than the list's (`moveDroppedNoteInWindow`): the list's moves also hold the page where the note landed and scroll it into view, which a window must not do to the page behind it. The windows draw the move as soon as it is made (`showChange`).
- The window's scroll during a drag (its edge, or the wheel) shifts where the drag is measured from by the distance scrolled, so the ghost stays under the pointer (`followWindowScroll`).
- `BROWSER_TEST_SUITE=floating-drag`.

### Modal initialization and delayed responses

`BaseModal.open()` marks the modal open before `onOpen`, increments its open
generation, and returns the hook's initialization promise. Command-palette
openers await that promise where provided. Settings and namespace catalog loaders
capture the generation and ignore late external responses after close/reopen;
they must not write disposed or replacement state. This permits reliable agent
menu acknowledgments and avoids stale writes when a user closes a loading form.
The help browser suite exercises two pending credential loads across close/reopen.

The AI composer owns one height snapshot per pointer interaction. Release consumes
and clears it before checking for a resize; pointer cancellation/window blur clear
it without persisting a height. Repeated clicks and overlapping events must not
rewrite or reuse a completed interaction's snapshot. Strict state setters remain
enabled. Tests cover ordinary clicks, cancellation, blur, resize persistence and
returning to the composer after closing an agent-opened password generator.
