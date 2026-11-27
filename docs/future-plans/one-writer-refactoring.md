# Making the page easier to keep right: one owner for the search contexts, and what follows from it

Proposals from 2026-11-16, after two days of getting `main` green and releasing 0.30.1, written down at the maintainer's request and revised after a second pass through the code.

**Where it stands (2026-11-25): all six ideas are built.** Ideas 1 to 4 are released; ideas 5 and 6 are on the branch `feature/suites-wait-on-idle`. Two further ideas (one active view at a time, and a stream from the server in place of polling) were dropped: see "Considered, and not done". What is still only a proposal is the last part, "More logic that could move to the server".

## Why these ideas

As things were on 2026-11-16. Between 2026-10-09 and 2026-11-15, GitHub's release gate on `main` failed 39 times in 79 runs, and the "Browser suites" run passed once in 38. Most of that was not broken features. Reading the failures one by one showed three causes behind nearly all of them.

1. **Two owners for the same thing, and many actors with no order between them.** The search contexts live both in the page and on the server (see "What the second pass found"). Around them, commands, server answers, changes from other views, scroll saving and once-a-second checks all act on their own schedule and coordinate through flags and timers: in `mode-manager` there are 47 `setTimeout` calls, 7 intervals, 14 observers and about 53 flag-like fields. Twenty-six commits in five weeks each fixed one meeting of two of them.
2. **The riskiest browser code cannot be run by a unit test.** 155 of 339 modules are never imported by one, among them `keyboard-events.js` (4,735 lines), `mouse-events.js` (3,133) and the command palette controller (3,298), the three most changed files. Only browser suites cover them, and those are slow and sensitive to timing.
3. **The checks run after the merge, on machines unlike the maintainer's Mac.** Windows, Linux and Firefox first see a change on `main`.

### What the two days showed

Each of these was a real bug, found only because a browser suite happened to hit the timing:

| Bug | What met what |
| --- | --- |
| A search typed after an AI answer was thrown away | The user's typing and a re-read of the contexts already under way |
| The page redrew itself a second after a click into or out of the search box | The view's own search lock, counted as a change made elsewhere |
| "tab ids mismatch", refused by the server (ended 2026-11-17: a copy that leaves a tab out keeps it) | A whole-copy save read before the view made a new tab |
| The Untagged view turned itself off (`tab-switching`; fixed 2026-11-17, idea 4's first part) | A setting just changed and a re-read of the contexts begun before it |
| A tap on a sort option did nothing | A command arriving while another ran is dropped |
| The first characters typed after a click in the tag bar were lost | Typing and a tidy-up scheduled by the click |

The first four are the same fault: the page's copy of the contexts and the server's disagreeing. Every fix until then was one guard for one meeting. Idea 1 removed the second copy, and with it the class.

## What the second pass found

On 2026-11-16 the server and the page shared ownership of the search contexts, half one way and half the other.

- **The notes list has one owner already, the server.** It keeps the last view it sent each tab (the warm view, `docs/design/differential-view-protocol.md`) and sends only differences. The page holds no copy that can disagree. This part has been stable.
- **The newer context settings have one owner too.** Sort, date range, file filter, Untagged view, new tab and delete tab each have their own request (`/notes/tab-state/sort-mode` and its siblings): the page says what the user did, and the server answers with the result.
- **The older ones had two.** The search text, which tab is active, the tab order, scroll positions and reference pages were kept in the page (`mode-context.js`). The page sent the server its whole copy (`persistTabStateSnapshot`, 15 call sites, 13 of them in `keyboard-events.js`), the server merged it in an 89-line function that compared versions (`TabStateStore.update`), and the page read the whole thing back (`reloadTabStateFromServer` and `hydrateTabState`, 15 call sites).

So the code was midway through a move it had already started, and the unmoved half was where the bugs were. Idea 1 finished the move.

## The ideas, as built

None was a rewrite. Each was done in pieces while MetaList kept shipping.

### 1. The server owns the search contexts

**Built 2026-11-17 and 18.** For each thing once saved as part of the whole copy, the page sends one small request naming what the user did, and gets back exactly what changed:

- set this context's search (**built 2026-11-17**: `POST /notes/tab-state/search`, `TabStateStore.set_search`; the whole-copy save no longer takes a search, and the record of "what each view was last told" is gone; tests in `tests/unit/test_search_text_request.py`);
- show this context in this view (**built 2026-11-17**: `POST /notes/tab-state/shown`, `TabStateStore.show_tab`; the whole-copy save no longer takes the tab shown; tests in `tests/unit/test_shown_context_request.py`);
- move this context in the order (**built 2026-11-17**: `POST /notes/tab-state/move`, `TabStateStore.move_tab`; the whole-copy save no longer takes an order, so a copy saved before a view heard of another view's move cannot undo it; tests in `tests/unit/test_move_context_request.py`);
- this context is scrolled to here (per view) (**built 2026-11-17**: `POST /notes/tab-state/scroll`, `TabStateStore.set_scroll`, one request for each tab whose scroll changed, naming the version the page holds so a scroll measured before the tab's notes changed is not taken; the whole-copy save no longer takes a scroll and now carries only the reference pages; tests in `tests/unit/test_scroll_request.py`);
- open, go back from and close a reference page (**built 2026-11-18**: `POST /notes/tab-state/reference-page`, `TabStateStore.set_reference_page`, for a page opened, a page showing something else and a tab of note IDs the view takes as a page; it sets the page's search with its record. Closing is the tab's deletion, and another search in a page ends it on the server. The page now sends no whole copy at all (`persistTabStateSnapshot` sends only requests by name); tests in `tests/unit/test_reference_page_request.py`).

**Removed 2026-11-18:** the server's side of the whole-copy save (`TabStateStore.update`, `POST /notes/tab-state`, its request type). Tests save a view's place as the page does (`tests/unit/tab_place_saving.py`). A released page (0.30) left open after the update, which still posts a copy, gets a 405 and a brief error banner until it is reloaded. The whole-copy re-read stays.

Why this came first:

- **It removes the conflict instead of refereeing it.** With one owner there is no second copy to overwrite the user's.
- **It is in Python,** where there are 5,500 tests and one lock that already makes changes take turns (`track_mutation`). The browser is where testing is weakest.
- **Half of it was built** and had been the reliable half, so the pattern was known.
- **A change from another view becomes a small fact** ("view B set context X's search to Y") that a view applies to what its user has not touched. A view's own change never comes back to it as news, because each change names its author. The per-view revision added on 2026-11-15 (`tab_state.py`, `shared_revision(view_id)`) is a patch on the present design, and this removes the need for it.

### 2. Test the server's state by simulation

With the contexts owned in one place, a unit test throws thousands of random orderings of requests from two or three views at `TabStateStore`, and check rules that must always hold:

- a view's own change is never undone by an older request of its own;
- what a view is told always matches what the server holds;
- a change one view makes reaches every other view, once;
- no ordering of requests is refused that a person could cause by clicking.

`hypothesis` shrinks a failing ordering to the shortest one that still fails. This would have found the "tab ids mismatch" refusal, the typed-search bug and the self-redraw without a browser.

**Built 2026-11-18:** `tests/unit/test_tab_state_simulation.py`, a `hypothesis` state machine. Three views (the third opens part-way) each act on the tabs they were last told of, so stale requests come up by themselves: a tab made, deleted, shown, moved, scrolled, searched, sorted, filtered, made a reference page, the search box left, a re-read, a server restart. After every request it checks eight rules: only calm refusals; a view's own change holds; a request changes only what it names, in every view; the answer matches the server; each view's shared revision rises exactly when what it shares changed; the version rises with every visible change; the state is well formed; a restart loses nothing. The unit run plays 200 fixed orderings of 30 requests in about 3 seconds; `TAB_STATE_SIMULATION_EXAMPLES=N` on the same test plays more, of 50 requests and different each time (20,000 orderings of 50 requests passed on 2026-11-18). The test was checked against five deliberately broken stores (a move that changes the tab shown, a stale scroll taken, a change that keeps the version, a search not saved, a search that resets the sort order): it catches each.

**Found by it, 2026-11-18: three fixed, one left as a known limit.**

1. **Left as a known limit (the maintainer, 2026-11-18): a vault's first tabs are not saved until their first change.** A server restarted before any change makes a new first tab with a new id, and a page still open asks about the old one and is refused once; a reload shows the new one. Only a new vault, before its first search, new tab or scroll. Saving them when first read would put a write in the request that loads the page, which also runs before a protected vault is unlocked, when nothing can be saved. The simulation restarts the server only after a first change: the one thing it leaves out.
2. **Fixed 2026-11-18: a search context never becomes a reference page.** `set_reference_page` took a search context of note ids as the view's page, even while pages were opened from it: those pages were then opened from a page, and in another view from a tab that view no longer saw (`adoptOrphanReferenceTabs` asked for this by itself on load). Now only a tab made as a page is one: the request is refused for a search context, every answer names the view's own pages (`pageTabIds`), and the page takes back only those. A context whose search is a note id is a search like any other. Cases in `tests/unit/test_reference_page_request.py`; the simulation asks for it and expects the refusal.
3. **Fixed 2026-11-18: every reference page leads back to a search.** `set_reference_page` took a page whose search context was a page, or the page itself, and two pages each opened from the other, so going back would never reach a search. The page never sends these; anything else that posts could. Both are refused now (`_tabs_gone_back_through`), after the rule for a tab deleted a moment ago; tabs already saved that way load as they are. Cases in `tests/unit/test_reference_page_request.py`; the simulation sends them and expects the refusal, and checks that no page's way back comes round.
4. **Fixed 2026-11-18: a request about a tab deleted a moment ago changes nothing and is no error, whatever it asks.** Search, tab shown, move, scroll and reference page were answered "no change"; sort order, date range, Files filter, Untagged view, a folder chosen, a delete and a new tab made from it were refused, which showed an error for a context the user no longer had. All now answer "no change" (`tab_state.py`, `_is_deleted_meanwhile_locked`; a new tab is not made and the answer has no `newTabId`), the page does nothing more (`wasTabDeletedElsewhere`, `keyboard-events.js`) and takes the list as it hears of any delete. A tab the server never had is still refused, and so is another view's reference page, whose sort and filters a view could change until now. The server forgets which tabs are gone when it restarts, and then refuses: left as it is. Cases in `tests/unit/test_requests_on_a_deleted_tab.py` and the `live-changes` browser suite; the simulation holds every request to the one rule.

### 3. Check before merging

**Adopted 2026-11-18** (the maintainer, after 0.31.0's push to main went red in two suites the changes had not touched): COMMIT FEATURE pushes the branch and runs both workflows on it (`scripts/check_branch.py`); "Publish to PyPI" runs its matrix by hand on any branch and still publishes only for a version tag. At COMMIT FEATURE, not at each checkpoint. Rules in `AGENTS.md`, "Check Before Merging".

### 4. In the browser: apply the server's answers in order

What is left for the page once the server owns the contexts is a thin rule: answers are applied in the order the server made them, and a re-read that is older than what the page already shows is dropped. Commands, background work and what the server sends take turns; a click that arrives while a command runs is ignored, since it was meant for a list that has since changed.

**Built 2026-11-17, for the re-read of the tabs:** a re-read (`reloadTabStateFromServer`) that a change of the page's own overtook, or that is older than an answer the page took meanwhile, is not applied; the tabs are read again once the page's changes are answered (`tab-state-service.js`, `fetchTabStateNotOvertaken`). The server's side of it: every change a view can see raises the version (`tests/unit/test_tab_state_version_rises.py`). Checked in `tests/unit/tab_state_service.test.mjs` and, with the re-read's answer held back, in the `live-changes` browser suite (Untagged, sort order, a context opened, a context deleted). The answers to the page's own actions followed on 2026-11-23, below.

**Built 2026-11-23, for the answers to the page's own changes:** they go one at a time. Each change to the tabs is sent once the one before is answered (`tab-state-service.js`, `callTabStateApiAt`), so the server's answers come back in the order it made them, and the save of a typed search takes a turn of its own instead of starting from its timer beside a command. Before, a command's request did not wait for a save on its way: with the save's answer arriving last, the page took the older tabs after the newer ones. Shown in a test before the fix: a search typed, the Untagged view chosen while its save was unanswered, and the save's answer turned Untagged off again and set the version back. Checked in `tests/unit/tab_state_service.test.mjs` and the `view-commands` browser suite (case 6). Not dropped by version, as a re-read is: a restored backup's version is older and must be taken. Looked for 2026-11-23, and none found: every browser suite in Chrome now fails when the page changes its tabs with no command and no background turn (`scripts/browser-app-idle.mjs` notes each such request as it is sent, `browser-smoke.mjs` reads them; `docs/ui/command-gate.md`, "Tab changes outside a turn"). Across all 99 suites no control of the page's did. It covers what the suites click, not every control.

**Built 2026-11-22, its first step: turns.** Commands, background work (the infinite scroll, a change made elsewhere, link titles, the scroll saver, the floating windows) and what the server sends (a reference page it closed) take turns in the order asked, and every list refresh runs in one (`turns.js`, `CommandGate.runBackground` and `queueBackground`; `docs/ui/command-gate.md`, "Turns"). It was left unbuilt from 2026-11-18, when the whole-copy save went and this became possible, until a race of exactly this kind failed the 0.35.0 branch check. Since built: the palette's view entries and two chips became commands the same day (`command-gate.md`, "View changes are commands"), and idea 5. A click during a command stays ignored (decided 2026-11-23, `command-gate.md`); palette entries and what a dialog's answer changes wait.

### 5. Let the app say when it has finished

Browser suites used to guess that MetaList was done by waiting for 300 ms of quiet (598 calls) or by sleeping a fixed time (393 calls). With answers applied in order, "nothing is waiting to be applied and no request is in flight" is a fact, and every suite waits on that one thing.

**Built 2026-11-22, in the suites' harness (`scripts/browser-app-idle.mjs`), not in the app.** MetaList has finished when all of this holds, and still holds once the browser has drawn two more frames:

- no command or background work has the turn (`turns.js`), and nothing is loading;
- no request is in flight;
- MetaList has put off no work: the harness counts every timer of at most 750 ms and every animation frame the page asks for, by wrapping `setTimeout` and `requestAnimationFrame` before any page script runs, so a timer added later is counted without registering itself;
- no change made elsewhere is about to be shown (`isChangeAboutToBeShown`, live-changes-service.js, the one addition to the app);
- no image, font or stylesheet is loading.

No time is waited on top: the suites once passed a number of quiet milliseconds, a guess at how long late work takes to start. It went with their fixed pauses (stage 3 below).

What it took to get there, each found by a suite that then never became idle or failed:

- **A suite's own watcher is not MetaList's work.** Several suites run a frame loop in the page to sample positions. Only work put off by MetaList's own modules counts, told by where the call came from (`/static/` in its stack).
- **Work that waits for the user is not about to happen.** A change made elsewhere retries every 250 ms for as long as a dialog, a menu or the find bar is open. That timer is not counted; the app says whether a change is about to be shown.
- **A resized window is no work of MetaList's.** The layout follows in the next frames, hence the two drawn frames.
- **The harness must not watch with the page's timers.** `page.waitForFunction` does, and would count itself: the harness asks from outside, every 50 ms.
- **Measure on a quiet machine.** Two whole-suite runs were made while the Mac rendered something else (load above 100): the server stalled and eight suites failed for that alone. A run's failures mean nothing until the load has been looked at.

**Stage 1 of the fixed pauses, 2026-11-22** (branch `feature/suites-wait-on-idle`): the 98 settle pauses that directly followed an idle wait are gone, in 34 suite files; the whole Chrome run went from 939 to about 805 seconds. Two things they had hidden:

- **A transition still running.** Idle now also means no transition or animation that runs to an end is still running (`document.getAnimations()`; one that never ends, a spinner, is not waited for). A chip was measured mid-slide.
- **A bug in the app.** Typing in a tall note in a floating window scrolled the page behind (683px in the suite): a change shown in the list held the edited note's caret still, but that caret was in the window (`live-changes-service.js`, `captureWhatStaysStill`). The suite read the scroll position before the jump came. Released in 0.35.0, fixed with this stage.

**Stage 2, 2026-11-23:** the 241 settle pauses (300 to 500 ms) that followed an action with no idle wait now call `waitForAppFinished(page)`. Three stay, each with a named length and its reason: the test holds a command or a request on purpose there, so the page cannot be finished (`find-in-files`, `live-changes`). It found no bug in the app and needed no change to the idle fact.

**Stage 3, 2026-11-23:** the unread number is gone. `waitForAppQuiet(page, ms)` and its 138 calls became `waitForAppFinished(page)`, the one wait with everything put off done; `waitForAppQuietWithin` became `waitForAppFinishedWithin(page, timeoutMs)`; the constants that only fed the number are deleted.

About 127 pauses are deliberate timings (a drag's steps, a hover's delay, "long enough that it would have asked") and stay. GitHub ran every suite in both browsers on the branch on 2026-11-24 and passed.

**Every click of a suite waits until MetaList can take it (2026-11-26).** A click MetaList gets while a command or background work has the turn is ignored, so a suite that clicks then has clicked nothing and fails a step later with no sign of why. One branch needed six checks on GitHub that day, and four of the five failures were that, each in a different suite (a list drawn again after an edit, a save still running, a dialog's closing refresh). The wait is now in one place, `installRequestMonitor` in `scripts/browser-app-idle.mjs`: the page's click and the mouse's click and press first wait until nothing is loading, no command or background work has the turn and no change made elsewhere is about to be shown. A step that clicks on purpose while MetaList is busy says so with `whileBusy(page, ...)`; seven steps in five suites do (a click while an answer is held back, a second click during a command). Keys are not held back: typing is taken while a search runs. What is left: work that starts in the few milliseconds between the look and the click.

### 6. Move decisions out of the big event files

The event files mixed "what key was pressed" with "what should happen". The second part now lives in small modules a test can import, so the most changed code is under unit tests.

**Built 2026-11-23 to 25** (branch `feature/suites-wait-on-idle`, 21 checkpoints). Each decision is a pure function in `app/static/js/modules/mode-manager/services/*-policy-service.js`: it takes facts (all booleans, refused otherwise), returns an action, and has a unit test listing every case as a table. The handler in the event file reads the page, asks, and carries out.

| Event file | Decided in |
| --- | --- |
| `mouse-events.js` | `note-shell-press-policy-service.js` (a press or click on a note), `page-press-policy-service.js` (the search box, outside any note, the robot, trash, +, filter chips, clicks refused while disconnected), `control-click-policy-service.js` (gallery switch, view chip, embed arrow, shell Run, proposed tags), `fold-arrow-policy-service.js`, `note-drag-policy-service.js`, and the earlier ones for file buttons, note links, view links, task boxes, fold titles and copyable values |
| `keyboard-events.js` | `key-shortcut-policy-service.js` (which shortcut a key names, keys that need the server, keys a text box keeps, Escape, Enter, Tab), `paste-policy-service.js`, `file-drop-policy-service.js` |
| `context-menu-events.js` | `context-menu-policy-service.js` (which menu a right-click opens) |

Two bugs came out of writing the tables, both a click going ahead while disconnected: on a note's bullet row, and on a proposed tag's ✓ or ✕. Both are refused now.

**The text-reading tests on the event files, 2026-11-25.** Six tests only matched patterns in the three event files' source and ran none of it. A case table covers a decision; those tests checked wiring (which selector is read, which function is called, in what order), so each was replaced by a test that runs the handler on stand-in elements: `view_indicator_edit_exit`, `reference_click_handlers`, `keyboard_handler_wiring` and `context_menu_handler_wiring` (`tests/unit/`), with `source_slices.mjs` cutting the function out of the file and `fake_elements.mjs` standing in for the page. Three more sat among tests that otherwise run code, and were replaced the same way: two in `context_menu_registry` (the dates a note's menu is given, the background menu's settings) and one in `tab_drag_service` (the tab list's rows, and a drop on a row). No test matches patterns in the event files' text now; `tab_switch_view_response` and `note_paste_history` cut functions out of them and run them. Outside the event files, 27 test files read CSS, templates and dialogs as text and run nothing; those need a browser to test properly and are a separate job.

## The AI chat's Yes, traced (2026-11-26)

The one writer not traced when the others were: what the server does when Yes is pressed on a confirmation card in the AI chat. Read, not yet run.

What happens, for accepting or removing tag proposals asked for in the chat (`TaggingRun.stream_review`, `app/services/agent/tagging_run.py`):

1. The operation takes the bulk guard (`bulk_operation_guard.acquire`, `app/services/bulk_operation.py`), refused if another operation or any change is running, and checks that the notes are those the chat read (`validate_current`).
2. It works out the change, and with none ends there. Otherwise it asks its question (`question()`), sent to the page as a `bulk_question` of kind `change_confirmation`, and waits.
3. While it waits it still holds the guard: every other changing request is refused with a 409, "A bulk operation is running. Wait or cancel it before changing the app." (`_check_bulk_guard`, `app/api/transactions.py`; only the answer itself, the privacy preview, the debug details and saved preferences are let through).
4. Yes arrives at `POST /ai/proposals/answer`, which hands the answer to the waiting operation. No, a stopped chat or a closed stream end it with nothing changed.
5. On Yes the notes are checked again, the change is worked out again and written in one transaction under the guard's lock (`apply_bulk_proposals`, `app/usecases/bulk_tag_proposals.py`); the store and the caches follow with no await between; the undo history is cleared (a bulk change is a history boundary, `docs/ui/state-handling.md`).
6. The page hears `bulk_complete`, and shows the change as it shows one made elsewhere (the notes' revision moved).

On the server this is one writer: nothing else can change the notes between the question and the write, and a change that slipped in before the question fails the second check. A confirmation that changes nothing (opening web addresses, a summary) uses `ask()`, which holds no guard.

**Found and fixed: the page did not hold the user back while such a card waited.** Generating tag proposals freezes the rest of the app while it runs (everything outside the chat is inert, and the command gate is taken). The Yes/No card for accepting or removing proposals did not, so with the card waiting a note could be folded, edited or deleted in the page, and that request was the one the server refuses in step 3: one click on a fold arrow gave the red fatal error, "API call failed: 409 Conflict" (reproduced 2026-11-26 with the scripted AI). Now the question says whether the server refuses other changes while it waits (`blocks_changes` on the `bulk_question`: true for a change of the notes, false for opening web addresses), and a card for one that does holds the rest of the app exactly as tag generation does, from the moment it shows until the operation has ended (`holdAppForChangeQuestion` and `releaseChangeQuestionHold` in `bulk-proposal-ui.js`; a view that only shows a question asked in another view is held while its card shows). Checked in the core browser suite (`browser-state-regressions.mjs`) and by `confirmation_question.test.mjs`.

Not done, a possible later improvement: letting the user go on working while the card waits (to look at the proposals before answering), with the server checking on Yes whether the notes changed since it asked and asking again if so. Today the answer is Cancel, look, and ask again.

## More logic that could move to the server

A proposal, not agreed or scheduled. Asked by the maintainer on 2026-11-16: Python is far quicker to test than several browsers on several systems, so what else that the page decides today could the server decide? Surveyed by size and by each module's opening comments, not read line by line; the sizes are lines of browser code.

The rule this suggests: **the browser does what needs eyes and hands (pixels, the caret, the pointer, the clipboard, focus, animation); the server does everything that is a decision about text or state.**

| What | In the browser today | Why it could move |
| --- | --- | --- |
| Is this search well-formed, and what does it mean | `search-syntax-service.js` (891) | Python has its own parser (`search_query.py`, 388), so the rules exist twice. Searching and suggestions already ask the server. |
| Is this tag string valid, and how is it tidied | `tag-syntax-service.js` (1,164), `tag-bar-service.js` (577) | The same rules twice again; a test exists only to check the browser lowercases as Python does. |
| Cleaning pasted HTML | `html-paste-sanitizer-service.js` (1,876), `note-html-sanitizer.js` (314) | The server already cleans every save with its own sanitizer. A paste could be sent, cleaned and returned in one request. |
| Guessing a paste's format (CSV, Markdown, code) | `paste-format-detection-service.js` (463), `paste-format-guess-service.js` (409) | A decision about text. The server already draws the preview of the guess (`/notes/format-preview`). |
| Removing formatting from a note or a selection | `selected-formatting-removal-service.js` (667), `remove-formatting-service.js` (502) | A rewrite of note HTML. The edit preview already sends the note with a mark at the caret; a selection can be marked the same way. |
| Which reminders are due and what to show | `reminder-surface-service.js` (1,290) | The server already holds the reminders and their schedule; the page keeps a mirror to decide when to show them. |
| The list of commands, and when each applies | `command-palette-controller.js` (3,298), `endpoint-registry.js` (818) | The AI's help keeps a second catalog of the same commands. One list on the server would serve both. Filtering as you type can stay in the page. |
| The list of AI models | `ai-providers.js` | Written as a copy of `ai_catalog.py`. |

What stays in the browser, because it needs the page itself: holding the view still (`viewport-hold-service.js`), applying the server's differences to the list (`differential-view-service.js`), the caret and selection, dragging, typing in a note, animation, the clipboard.

Costs to weigh:

- **A request per decision.** A few milliseconds on the same computer, tens on the home network. If MetaList is ever hosted, decisions made at every keystroke (is this search well-formed) would lag, so those would need to stay local or be asked once typing pauses, as suggestions already are.
- **Typing must never wait.** Anything moved must leave what the user types on screen at once; the server's answer may then tidy or mark it. The tag bar fix of 2026-11-16 is the rule: an answer never rewrites text typed since it was asked for.
- **Each move deletes a second copy of some rules,** and with it the tests that only check the two copies agree.

Order, if this is taken up: the two with rules already on the server first (search and tag syntax), because they remove duplication; then paste cleaning and format guessing; then formatting removal. Reminders and the command list are independent and can go at any time.

### What was done instead, for the rules written twice (2026-11-26)

Looked at first for search syntax: most of the browser's module works on each keystroke (it rewrites the box, keeps the caret, closes an open quote), so only about 200 of its 909 lines could leave, at the price of a request per pause in typing and an answer arriving late into the search box. Nothing moved. The risk the move was meant to remove, the two copies drifting apart, is now a failing test:

- The browser's verdict on a list of inputs is written into a file by a JavaScript test, which fails when the browser stops giving it; a Python test checks the server against every line. A change to either copy that the other does not follow fails one of the two. After an intended change, the JavaScript test's header says how to write the file again.
- Search: `search_rules_agree.test.mjs`, `test_search_rules_agree.py` (the server accepts every search the browser would send). It found three the server refused: a quote holding only spaces, a quoted value holding only spaces, and a page load with `tag OR *`.
- Tag text: `tag_rules_agree.test.mjs`, `test_tag_rules_agree.py` (the server splits saved tag text into the browser's pieces, scopes and tag names). No disagreement; a comment pasted inside a scope lost the scope (`docs/ui/tag-bar.md`, Comments).
- Note attribute values: `note_attribute_rules_agree.test.mjs`, `test_note_attribute_rules_agree.py` (the server keeps of each value what the browser keeps). Five kinds differed (`docs/security/README.md`).

The rest of the table is not two copies of rules that can disagree about one input: the model list and the command list are copied lists, and format guessing, formatting removal and reminders exist only in the browser.

## Considered, and not done

- **One active view at a time** (the first version's opening proposal): another view opened meanwhile would show "MetaList is in use on your Mac" and be read-only until it took over, which would have removed edit locks and live merging. Dropped 2026-11-25 (the maintainer): it was a way out of the two-views bugs of early November, and idea 1 fixed their cause. Several views editing at once works, and this would only take it away.
- **A stream from the server in place of polling** (server-sent events, for the status, the chat's live state and background work the page asks about every second). Dropped with it, 2026-11-25: new machinery that fixes no known problem.
- **A library to replace the list-update code** (the differences the server sends and how the page applies them). It is tied to the scroll-holding and animation rules in `docs/ui/interaction-principles.md`; swapping it would be a rewrite for no gain.
- **Having the server drive the whole page.** Editing a note has to stay in the browser, so server ownership stops at the contexts and the list.

## Related

- The review these came from is in the session of 2026-11-15 (not kept as a file).
- `docs/design/differential-view-protocol.md`: how the server already owns the notes list.
- `docs/design/multi-view-editing.md`: what multi-view does today.
- `docs/ui/command-gate.md`: one command at a time, as built.
- `docs/ui/interaction-principles.md`: the rules any of this must keep.
- `docs/future-plans/model-checking-protocols.md`: checking the commit and shutdown protocols with TLA+; related in spirit to idea 2, a different thing.
