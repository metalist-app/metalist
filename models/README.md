# Models of what must never go wrong

Each model describes one protocol step by step. [TLC](https://github.com/tlaplus/tlaplus)
tries every order of its steps, within the bounds its links file states.

| Model | Question | States (distinct) | Rules, faults |
| --- | --- | --- | --- |
| [BatchRetry](BatchRetry.tla) | What if the server saves the note but the reply never arrives? | 214 (99) | 7, 9 |
| [FileCleanup](FileCleanup.tla) | Can a cleanup delete a file that a note, ⌘Z, a paste, unsaved text, a backup or a snapshot needs? | 9,140 (1,508) | 8, 14 |
| [EditLocks](EditLocks.tla) | Can two views edit one note, or a take-over cut the other one's saving short? | 3,006,997 (209,694) | 3, 6 |
| [EditLocksWaits](EditLocksWaits.tla) | Does waiting for a note end, and is every lock let go? (EditLocks with one root.) | 18,205 (1,472) | 2, 2 |
| [NoteOrder](NoteOrder.tla) | Can a move, deletion or undo lose a note or make a loop? | 365,081 (11,161) | 3, 5 |

TLC found no violation in any of them on 2026-12-27, and each deliberate fault broke
exactly the rule it was meant to.

**A model checks the design, not the code.** `<Model>.links.toml` names, for every rule,
the production functions, the tests, the assumptions and what is not covered. ShockHarness
checks those links ([below](#links-to-the-code)). Three of the protocols also have a test
that plays random orders of the same steps against the real code and checks the same rules:

| Test | Longer runs |
| --- | --- |
| [test_file_cleanup_simulation.py](../tests/unit/test_file_cleanup_simulation.py) | `FILE_CLEANUP_SIMULATION_EXAMPLES=1200` |
| [test_edit_locks_simulation.py](../tests/unit/test_edit_locks_simulation.py) | `EDIT_LOCKS_SIMULATION_EXAMPLES=8000` |
| [test_note_order_simulation.py](../tests/unit/test_note_order_simulation.py) | `NOTE_ORDER_SIMULATION_EXAMPLES=2500` |

They play the same orders in every unit run and new ones with the variable set.

## What the three models of 2026-12-27 found

All fixed the same day. Each has a test that failed on the code before.

| What happened | Rule |
| --- | --- |
| Trim Unused Files, or a bulk deletion, could delete a file just uploaded whose text was not saved yet. | FileCleanup `UnsavedKeepsFile` |
| Delete Folder and Delete Notes deleted the files before the notes' deletion was saved. A failure in between left notes without their files. | FileCleanup `NoteKeepsFile` |
| The waiting view's status check ended the other view's five seconds to save. | EditLocks `PromisedTime` |
| Both views could write during a take-over. | EditLocks `OneEditor` |
| A view that took its note back, or went on to another note, was still told to stop editing. | EditLocks `StopsOnlyWhenTaken` |
| Two views waiting for one note held each other up for good. | EditLocksWaits `WaitEnds` |
| ⌘Z after another view's bulk change, or after an import, stopped on an internal error or undid the wrong thing. | NoteOrder `OneLine` |
| A drag or indent from an outdated list stopped on an internal error. It is refused with a message now. | NoteOrder `LandsWhereAsked` |

No order of steps lost a note: the note order itself was sound.

Two gaps the models left open were closed the same evening, and are in FileCleanup now:

| What could happen | What prevents it |
| --- | --- |
| After a restart, Trim Unused Files could take a file whose text was still unsaved in a page. | A start waits a day for every file given out in the day before it (`stopForgets`). |
| A backup of a vault another MetaList was running could be short of a file deleted there meanwhile, or hold a note without its file. | A lock beside the vault keeps its files during the copy, and both databases are read as of one moment (`ignoreHold`, `copyTorn`). |

What is still outside each model is in its links file.

## BatchRetry: the server saves the note but the reply never arrives

[BatchRetry](BatchRetry.tla) models one request that saves **A** and creates a
sibling. The editor can receive newer text **B** while it waits. Another view
can commit **C**. The tab can sleep for longer than the server remembers the
request. Creating the sibling makes a replay visible even if saving the same
text twice has no effect.

### What the pilot found

The pilot found one bug, fixed the same day: a tab that woke days after losing
a reply sent its change again, and one ⌘Enter made two notes ([below](#a-tab-that-sleeps-for-days)).

On 2026-12-25, with the fix modeled, TLC generated 214 states, explored 99
distinct states and found no violation of the [seven configured
properties](BatchRetry.cfg). Each of nine deliberate faults broke the expected
property.

| Rule | What must hold | Change that broke it |
| --- | --- | --- |
| Once | At most one sibling exists for the batch. | Retry with a fresh ID (`newId`), or after the server may have forgotten the ID (`resendOld`, the bug). |
| Paired | The receipt and the successful change commit together. | Commit just the change (`split`). |
| PeerSafe | A stale draft cannot overwrite C. | Take C’s revision on refresh (`refreshBase`) or on fallback (`rebase`). |
| DraftSafe | Acknowledging A leaves B unsaved. | Clear the dirty flag unconditionally (`clearDraft`). |
| RevisionKnown | Acknowledging A requires its outcome or the successful fallback response. | Accept a receipt with no outcome (`assume`). |
| HeldUnsaved | A batch too old to send again leaves its draft unsaved. | Take it for saved (`heldAsSaved`). |
| Settles | With delivery restored, the request eventually succeeds with one sibling, reports a conflict or is held as too old. | Abandon a request lost before commit (`abandon`). |

### Implementation evidence

Before the fix, the focused run passed 31 Python and 54 JavaScript tests. Chrome and Firefox
passed the existing connection-drop suite. Six new cases cover rollback after
receipt insertion, a lost cached outcome with a peer writing before or after the
duplicate lookup or no peer, typing B during the batch, and a retained draft
during refresh. The Python and JavaScript tests exercise separate parts of this
sequence. The browser suite tests a lost reply on child creation, a lost reply
after days asleep, stale saves and restarts separately. A browser going through
a real host replacement with all three edits remains untested.

Two historical fixes supplied the behavior for the following experiments.
We reconstructed each mistake independently in a disposable copy of today's
editor modules. The unchanged copy passed all 27 tests in
`external_editor_save.test.mjs`.

| Historical fix | TLC counterexample with the old behavior | Corresponding code experiment |
| --- | --- | --- |
| `3cb92228` | Send A → type B → commit A → acknowledge A clears B | Forcing `hasUnsentText` false in `sendEditorSave` failed four tests including the new uncached duplicate case. |
| `5d99f913` | Peer commits C → refresh keeps local text but adopts C's revision → send A → overwrite C | Removing the retained-editor guard from `receiveEditorView` failed the new batch test. It submitted revision 4 instead of 3. |

These are retrospective reproductions of two selected mistakes. The model
does not measure how often modeling would have predicted bugs before a fix.

### Where the guarantee ends

The transport retries a batch with the same change ID. After a committed save
loses its reply, the receipt can survive without the cached answer. In that
case the editor sends A alone against its **original** revision. This PUT has
no batch receipt. It can confirm identical content or reject a competing edit.
It never needs to create a second sibling.

The server keeps a receipt for seven days (`CHANGE_ID_RETENTION_DAYS`). The page
sends a change again only within one day of its first request
(`isSafeToSendAgain` in `change-resend.js`, for `fetchChange` and for `fetchImport`,
which also asks again when a proxy gave up waiting). The six days between them cover a
page's clock that runs slow over a sleep and a request the browser has already
sent but not yet delivered. A page's clock set back past the first request counts
as too old.

**Not covered: a replay by anything else.** The guard is the page's. In an
isolated SQLite experiment we dated the first receipt seven days and one second in
the past, committed an unrelated edit to trigger pruning, cleared the cached
answer and replayed the identical batch by hand. The original three roots became
four and then five. A script that stores a request and sends it again after a week
can still do that. It needs a signed-in session.

### A tab that sleeps for days

The retry pauses are 1, 2 and 5 seconds, but a suspended tab ends its pause when
it wakes. On 2026-12-25 we reproduced the bug in Chrome with a disposable vault:
the server saved, the reply was dropped, Chrome froze the tab, the server's clock
moved on, a second tab wrote and the first tab resumed.

| Simulated elapsed time | Another change before the retry | Before the fix | With the fix |
| --- | --- | --- | --- |
| None | Yes | 1 new note | 1, sent again |
| 12 hours | Yes | not run | 1, sent again |
| Six days | Yes | 1 | not run (over a day: held) |
| Seven days plus one second | No | 1 | not run (over a day: held) |
| Seven days plus one second | Yes | **2** | not run (over a day: held) |
| Eight days | Yes | **2** | 1, held |

The runs before the fix called `NotesAPI.createChild`, except the eight-day one.
That one and the runs with the fix pressed ⌘Enter in a note with unsaved typing.
For the eight-day run without the fix, the page's own clock was left alone, so its
age check saw no time pass. When a change is held, the page shows "Not saved,
reconnecting…", then "Reconnected" and the one note the server made, and the typing
stays. The freeze was real and brief. Only the clocks moved.

The [regression](../scripts/browser-connection-drop-regressions.mjs) in Chrome and
Firefox (`lostAnswerAfterDaysIsNotSentAgain`) lets the server make the change,
replaces its reply with the hosted proxy's "restarting" answer and moves the page's
clock. It does not freeze the tab or age the server's receipt.

The same probe found that a tab suspended for over 15 seconds during a command woke
to "Something went wrong." over a command that was fine. The command gate's
watchdog now counts only the time the page is awake (`awake-timer.js`).

The model assumes at most one transport loss followed by successful delivery,
one sleep, one editing pass, one peer write, an authorized request, and a valid
sibling operation. It ends when a batch is held. It abstracts a rollback as no commit and a restart as cache loss.
It excludes partial batch refusal, storage failures, lock handoff, session
replacement and sending the current draft on a later reconnect. The progress
property assumes weak fairness of Next and implies no time limit.

## Links to the code

Paths in a links file start at the repository root. The checker validates each
configuration against the property entries and runs TLC. ShockHarness checks the
links in every `check` and `gate` (since 0.39.0): a name that is not in the code
fails (`LINK001`), a property with neither a test nor a `gap`, or whose tests reach
none of its code, is a warning (`LINK002`), and linked code that changed while its
model did not is flagged for review (`LINK003`, only in `gate --base`). It pairs one
configuration with one links file, so rules checked at another size are a model of
their own (EditLocksWaits).
For a `LINK003`, read the property against the new code. If the model no longer
describes it, change the model and run the checker again; never touch the entry
just to clear the finding. Whether the code really enforces the rule and
the meaning of assertions still require review.

## Run locally

Use Java 21 and a local [TLA+ tools 1.8.0 jar](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0).
The runner verifies the pinned SHA-256 before invoking Java. It downloads
nothing, runs four cases at once, each with one worker in a fresh temporary
directory, and requires the exact property name, TLC exit status and a
counterexample for every fault.

```sh
export JAVA_BIN=/absolute/path/to/java
export TLA2TOOLS_JAR=/absolute/path/to/tla2tools.jar
.venv/bin/python models/check_models.py              # all, about 40 seconds
.venv/bin/python models/check_models.py EditLocks    # one
.venv/bin/python -m pytest -q tests/unit/test_file_cleanup_simulation.py tests/unit/test_edit_locks_simulation.py tests/unit/test_note_order_simulation.py
.venv/bin/python -m pytest -q tests/unit/test_applied_changes.py tests/unit/test_note_changes.py
node --test tests/unit/change_resend.test.mjs tests/unit/external_editor_save.test.mjs tests/unit/mode_context_strict_state.test.mjs tests/unit/ui_actions_filtered_refresh_selection.test.mjs
BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=connection-drop node scripts/browser-smoke.mjs
BROWSER_TEST_BROWSER=firefox BROWSER_TEST_SUITE=connection-drop node scripts/browser-smoke.mjs
```

Keep the model, links and implementation tests together when changing the
[batch protocol](../docs/design/differential-view-protocol.md#changes-and-their-view-in-one-request).
TLC is opt-in. Running it does not run the application tests.
