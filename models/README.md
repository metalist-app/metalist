# What if the server saves the note but the reply never arrives?

[BatchRetry](BatchRetry.tla) models one request that saves **A** and creates a
sibling. The editor can receive newer text **B** while it waits. Another view
can commit **C**. The tab can sleep for longer than the server remembers the
request. Creating the sibling makes a replay visible even if saving the same
text twice has no effect.

## What the pilot found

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

[BatchRetry.links.toml](BatchRetry.links.toml) names the production functions,
tests, assumptions and evidence gaps for each rule. Paths start at the repository
root. The checker validates the configuration against the property entries and
runs TLC. ShockHarness checks the links in every `check` and `gate` (since
0.39.0): a name that is not in the code fails (`LINK001`), a property with neither
a test nor a `gap`, or whose tests reach none of its code, is a warning
(`LINK002`), and linked code that changed while its model did not is flagged for
review (`LINK003`, only in `gate --base`).
For a `LINK003`, read the property against the new code. If the model no longer
describes it, change the model and run the checker again; never touch the entry
just to clear the finding. Whether the code really enforces the rule and
the meaning of assertions still require review.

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

## Run locally

Use Java 21 and a local [TLA+ tools 1.8.0 jar](https://github.com/tlaplus/tlaplus/releases/tag/v1.8.0).
The runner verifies the pinned SHA-256 before invoking Java. It downloads
nothing, runs one worker in a fresh temporary directory per case and requires
the exact property name, TLC exit status and a counterexample for every fault.

```sh
export JAVA_BIN=/absolute/path/to/java
export TLA2TOOLS_JAR=/absolute/path/to/tla2tools.jar
.venv/bin/python models/check_retry.py
.venv/bin/python -m pytest -q tests/unit/test_applied_changes.py tests/unit/test_note_changes.py
node --test tests/unit/change_resend.test.mjs tests/unit/external_editor_save.test.mjs tests/unit/mode_context_strict_state.test.mjs tests/unit/ui_actions_filtered_refresh_selection.test.mjs
BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=connection-drop node scripts/browser-smoke.mjs
BROWSER_TEST_BROWSER=firefox BROWSER_TEST_SUITE=connection-drop node scripts/browser-smoke.mjs
```

Keep the model, links and implementation tests together when changing the
[batch protocol](../docs/design/differential-view-protocol.md#changes-and-their-view-in-one-request).
TLC is opt-in. Running it does not run the application tests.
