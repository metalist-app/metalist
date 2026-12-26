# Command Gate (Client Busy/Loading Model)

## Goal
Prevent UI lockups and request interleaving by centralizing “busy” handling.

## Core Rule
All **user-initiated server-bound actions** should run through `CommandGate.run(name, asyncFn)`.

Exception:
- Live `@shell` sessions do not use `CommandGate` because the shell runner must keep accepting input and polling output while the rest of the UI remains usable.

`CommandGate` responsibilities:
- Set/clear `ModeContext.isLoading` (the only place allowed to call `ModeContext.setLoading(...)`).
- Drop inputs while busy (no queueing/coalescing/replay). One exception: a command that opens a note or saves the one being edited names it, `{ typingGoesTo: noteId }`, and the gate keeps the letters, digits, symbols and spaces typed until the command has finished, then types them into that note if it is the one being edited (`type-ahead-service.js`). The gate does this, not the command: keys are refused from the moment the command is accepted, but its own work starts only when background work has finished (Turns, below). Until 2026-12-25 each command started keeping letters in its own work, so letters typed while a save waited for a list refresh, one request long, were lost; reconnecting does exactly that, a refresh and then the save. Tests: `tests/unit/command_gate_typing.test.mjs` (the real gate, turns and type-ahead), and `connection-drop` in the browser.
- Maintain a watchdog timer that throws if a command never finishes (15 s by default). It counts only the time the page is awake (`awake-timer.js`): a tab suspended during a command (a phone showing another app, a laptop asleep) wakes with every timer due, and one timer for the whole time put "Something went wrong." over a command that was fine (2026-12-25).

Long commands pass options to `run`: `{ timeoutMs }` when they have a known bound (export, print, paste and drop, backup), `{ disableWatchdog: true }` when their length grows with the user's data and they show their own progress (the import wizard's import, bulk AI proposals). A whole folder import passed 15 s in 0.26.0 and the watchdog called it stuck while it ran on.

The loading state immediately blocks overlapping input, but the visible full-screen loading overlay is delayed by `CONFIG.LOADING.SPINNER_DELAY` so fast commands do not flash a pause indicator. The busy pointer comes with the overlay, over the whole window ([controls](controls.md#busy-pointer)).

## Why
- Keyboard/mouse handlers globally ignore input when `ModeContext.isLoading` is true.
- Before `CommandGate`, multiple async paths flipped `isLoading` manually; any missed `setLoading(false)` could hard-freeze the UI.
- Background loops (polling/infinite-scroll/tab-state) can interleave with user commands unless explicitly blocked.

## Implementation
- `CommandGate`: `app/static/js/modules/mode-manager/services/command-gate-service.js`

## Turns

Built 2026-11-22 (`docs/future-plans/one-writer-refactoring.md`, idea 4, its first step). One thing at a time changes the notes and the tabs shown: a command, a piece of background work, or something the server sent each take a turn, and turns run in the order they were asked for (`turns.js`, which knows nothing of the page and is unit-tested as it is: `tests/unit/turns.test.mjs`, with a run of 200 random orderings).

Before, only commands took turns among themselves. Background work looked whether a command ran when it started, then ran beside whatever started after it, and the two agreed through a flag read every few milliseconds, so which went next was the order of timers. A list refresh that woke after a tab change asked for the tab shown before: "notes.view response for tab A arrived after the active tab changed to B" (GitHub's `reference-views` in Firefox, 2026-11-22).

- **A command** (`CommandGate.run`) takes a turn. With background work in progress its work starts when that has finished; the gate is busy from the call on, so input meanwhile is dropped as during the command.
- **Background work that may be skipped** asks `CommandGate.isTurnTaken()` and skips its round when one is, then runs through `CommandGate.runBackground(name, work)` in the same task: the infinite scroll moving its band, a change made in another view (`liveChanges.apply`), the list refresh for link titles that arrived, the scroll saver, and the floating windows' refresh. `runBackground` throws when a turn is taken: asking first is the caller's part.
- **Background work that must not be skipped** goes through `CommandGate.queueBackground(name, work)` and runs when its turn comes: a reference page the server closed.
- **Every list refresh runs in a turn.** `actionRefreshAndMaybeSelect` asked for with no turn taken takes one of its own (`queueBackground`), and the gate notes what asked (`CommandGate.refreshesOutsideTurns()`).
- A turn's work must not await a turn it asks for itself: that one waits for this one. A command stuck that way is named by the watchdog.
- No turn: the once-a-second status check. It only reads, and hands what it finds to `liveChanges.apply`.

**View changes are commands, whoever asks** (built 2026-11-22, cases 1 to 5 agreed with the maintainer; `BROWSER_TEST_SUITE=view-commands`). A sort order, the Untagged view, a date range and a file or link filter (`CommandPalette.setSortMode`, `setIsUntaggedView`, `setDateFilter`, `setFileFilter`) go through `CommandGate.asCommand`: called from inside a command they are part of it; called with the gate free they become one. Before, the command palette's entries and the × of the sort and Untagged chips ran them beside whatever else was running.

1. The × of the sort chip or the Untagged chip, while background work has the turn: the change waits for it, then is made.
2. A view entry chosen in the palette while background work has the turn: the same.
3. A palette entry chosen while another command runs (an autosave, a search started by a timer): it waits for that command, then runs (`CommandGate.whenFree()` before the entry). The one place where a choice waits and is not dropped: it was typed and chosen on purpose.
4. The × clicked twice quickly: the second click is dropped, and the server is asked once. The two × are commands at their click, as the date and file chips' × were.
5. Everything else is as before: a click during a command is ignored.

A click during a command stays ignored (decided with the maintainer 2026-11-23). A click is aimed at a place on screen: one that waited would land after the running command has redrawn the list, possibly on another note. An ignored click costs one more click. A palette entry is chosen by name and means the same a moment later, which is why it waits. A place where clicks are dropped often is answered by making that command faster, not by queueing clicks.

`asCommand` takes "a command is running" to mean "this was called by it". That holds because nothing else starts one meanwhile: input is dropped during a command, background work waits its turn, and the palette waits for the gate.

Commands already, before this: the fold arrow, deleting a note, the right-click menus' view entries, the phone sheet, a tab click. Still outside the gate: suites that call internal functions directly, which is where most entries of `refreshesOutsideTurns()` come from.

**The command palette's entries, audited 2026-11-22** (all 81 in `endpoint-registry.js`, each followed to what it runs). None changes the notes or the tabs outside a command:

- 20 view entries (sort orders, Reverse, All notes and Untagged, date field and ranges, file and link filters): commands through `asCommand`, above.
- About 35 that open a dialog: `_prepareForModalOpen` leaves edit mode in a command (`<name>.exitEditing`), then the dialog opens. What a dialog's own controls do is audited below.
- Those that change the list take the gate themselves: Expand and Collapse All (four), Reset view filters, Prioritize tag (two), Alphabetize (two), Reset updated dates, Tag and Delete notes in view, Trim unused files, Attach file, Insert format, Add diagram, Remove all tag suggestions, Create backup, Export, Print, and the two problem-report entries.
- 9 preference switches and Reset all preferences: they save a preference and restyle the page; no list request and no tab change.
- Link to and Embed type an opener into the note being edited; Summarize sends the AI chat an event; Find opens the find bar; the Folders entry goes through `runWhenFree`.

**The dialogs' own controls, audited 2026-11-23** (the 35 files of `modules/modals/`, the wizards, the AI proposals dialog, the three drop-choice dialogs, the password audit panel; each control followed to what it runs). Most dialogs only hand their opener a choice, and the opener acts in a command. Four places changed notes or tabs outside one. Each asked correctly outside a command (a command cannot wait for the user) and then acted there too; each now acts in a command that waits for one still running (`runWhenFree`), checked in the suites by `scripts/browser-in-command.mjs`, which notes whether a turn was taken as each request was sent:

- **Rename Folder, and Merge after a rename or a folder drag** (`virtual-folders-service.js`, `renameFolder`, `moveFolder`): the server write, then `adoptRenamedSearches` (keyboard-events.js), which takes the tabs from the server and redraws the search box and the list of search contexts. Only its last step, the refresh, takes a turn. A folder dragged with no name clash runs the same path with no dialog.
- **Delete Folder** (`deleteFolder`): the server write that untags or deletes the folder's notes. The refresh after it takes its own turn.
- **Rename a tag in Tag Relationships** (`ontology-modal.js`, `_renameFocusedTag`): the rename is a command, but `adoptRenamedSearches` runs after that command has ended.
- **Password Audit, Replace…, Save** (`password-audit-panel.js`): `NotesAPI.replacePassword` rewrites a note with no command. The panel is not modal, so Save can be pressed while a note is edited.

One more thing it found: the import wizard's Import ran in `CommandGate.run`, which drops a command asked for while another runs. The wizard would then have closed having imported nothing, with no message. It took a command started by a timer at that moment; Import now waits (`runWhenFree`). No suite covers that wait. A folder dragged onto another is checked in the folder context suite.

Left as they are: restoring a backup and deleting a vault write from their dialogs and then load the page anew; the Excalidraw editor saves a file's content while its overlay covers the list; an image pasted inline after the embed-or-attach question is typed into the note being edited, as any paste is.

**Tab changes outside a turn fail the suites** (built 2026-11-23). In every browser suite the harness looks at each change the page sends to its tabs (the `tab-state` addresses and the folders tab's two) as it is sent, and the run fails when one goes with no command and no background turn taken (`scripts/browser-app-idle.mjs`, `noteTabChange`; `scripts/browser-smoke.mjs`, `tabChangesOutsideTurns`). Run over all 99 suites, it found no control of the page's that does.

- Left out: releasing a typed search's lock when the search box loses focus (it changes no tab and takes no answer), and a suite that calls one of MetaList's functions itself, told by the suite's own frame in the stack.
- Chrome only. Firefox's stack stops at the first `await`, so it cannot tell a suite's own call from a control. The page's code is the same in both.
- A suite that calls such a function must `await` it inside its `page.evaluate`: returned without `await`, the suite's frame is not on the stack and the call is reported.
- Judged when the request is sent. A change kept back behind an unanswered one is judged then, not when it was asked for.
- The check is itself checked (`view-commands`, its last case): a change sent from a timer is reported, the same change in a command or sent by the suite is not.

Since 0.35.0 the palette waits for the gate before it runs an entry (`whenFree`), so an entry's own `CommandGate.run` is no longer dropped when something else happened to be running.

What a slow server now means: a command asked for while background work waits on the server waits with it, where before it ran beside it. On the same computer that is milliseconds.

## Background Traffic Policy
Background loops must not generate traffic while a user command is in-flight, and what they change takes a turn (above).
Pattern:
- Add `if (CommandGate.isTurnTaken()) return;` at the top of the poller, then do the work in `CommandGate.runBackground(...)`. A poller that changes nothing on the page (a status check) asks `CommandGate.isBusy()` as before.

## Adding a New User Action
1. Wrap the action:
   - `void CommandGate.run('some.action', async () => { ... })`
2. Do not call `ModeContext.setLoading(true/false)` directly.
3. If it opens a note, or saves the edited note and leaves it open, pass `{ typingGoesTo: noteId }`.
4. If you need refresh, call `actionRefreshAndMaybeSelect(...)` inside the gate.
5. A control of the page with its own click listener (not a note, not in a dialog): its click also reaches the page's click handler, which leaves edit mode for a click outside any note, and that leaving saves the note as a command. A command the control then asks for with `CommandGate.run` is dropped while that save runs. Such a control waits instead: `await CommandGate.whenFree()` before it looks at what is being edited, and `CommandGate.runWhenFree(...)` for its own command. The list's arrows did not (found 2026-11-26: pressed while editing, an arrow left edit mode and did not scroll whenever the save outlasted the click); the folder rows, the filter chips, the menu and the chat button were checked then and are right. `scripts/browser-click-while-editing-regressions.mjs` clicks each of them once while a save is made slow, and fails on a dropped command or unsaved typing; add a new control there.

For a live `@shell`-style interaction:
- Manage a dedicated per-widget running state instead of `ModeContext.isLoading`.
- Poll only that widget's session endpoint and keep the rest of the UI interactive.
