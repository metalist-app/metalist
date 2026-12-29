# Hosted MetaList 0.38.0 — stalls expanding a note and switching searches

On 2026-12-22 the first sign-in after a successful test restore included a 13-second pause choosing a saved search. Later selections felt immediate. After a reload the same symptom returned twice, during note expansion and a search change.

**0.38.1 test follow-up below.** Filed from `inbox/incident.md`. The code paths below were checked at `v0.38.0` (`9873fd4a`). Concurrent database opens on EFS reproduced the stalls without a restore or any notes. The original server did not time individual SQLite operations.

## Evidence

All requests below succeeded. Times are UTC. The server records end times, total time and time waiting to enter the mutation slot and lock. Different operations overlap. Do not add their durations.

| Finished | Operation | Total | Recorded wait |
|---|---|---:|---:|
| 05:31:04.016 | Status poll | 15,361 ms | 0 ms |
| 05:31:04.022 | List virtual folders | 15,262 ms | 0.02 ms |
| 05:31:04.027 | Second status poll | 14,484 ms | 0 ms |
| 05:31:04.050 | Record search selection | 13,586 ms | 13,552 ms |
| 05:31:04.111 | Persist scroll position | 13,478 ms | 13,413 ms |
| 05:31:04.305 | Show tab | 95 ms | unreported |
| 05:31:04.473 | Refresh results | 87 ms | unreported |

The search index finished rebuilding at 05:30:35.303. Six earlier folder requests took 34–55 ms. The next six selection records took 27–78 ms. No further requests of one second or more appeared through 05:36 UTC. EC2 showed CPU credits available, no failed status checks and no sustained CPU saturation. EFS PercentIOLimit peaked at 0.05% across the two affected minute buckets. These metrics cannot exclude individual slow I/O operations.

The slow folder response and all six earlier ones were 95 bytes each. A small answer can still take work to count. Fourteen in-memory chat polls took about 3–4 ms each during the stall, so the server kept answering other requests. The first status poll started about 105 ms before the folder request. The three slow reads finished within 12 ms of one another.

### Two more stalls after a reload

The page loaded at 06:30:06.178. Each pair below started within 5 ms of one another. Both writes acquired their turn in 0.02 ms. Neither waited for a folder refresh.

| Finished | Operation | Total |
|---|---|---:|
| 06:30:34.817 | Status poll | 25,402 ms |
| 06:30:34.862 | Credit the expanded note's tags | 25,451 ms |
| 06:31:00.006 | Status poll | 11,004 ms |
| 06:31:00.040 | Save scroll position | 11,038 ms |

The actual expand took 144 ms. In `actions/note-actions.js`, `setNoteCollapse` then waits for `recordNoteInteractionIfNew` before refreshing the view. Saving the new search took 85 ms, then the page waited for the old scroll position to be saved. In both cases the view appeared after the write. The next folder lists each took about 57 ms.

## Why a folder refresh could hold up a search in 0.38.0

The refresh began **before the click**. A collapse finished at 05:30:48.560, the notes view at 05:30:48.674, and the folder request started around 05:30:48.760. In `actions/ui-actions.js`, each view refresh starts `updateVirtualFolders()` in the background. Outside a reference view it asks for the tree even when hidden. A collapse advances `note_store.revision`, invalidating both count caches.

1. The folder tree reads the in-memory index and note store. But `api-client.js` sent a change ID because the view was posted in the body. In `app/api/routes/virtual_folders.py`, `list_virtual_folders` took the single writer's turn and the bulk lock via `transactional_route`. Then `applied_changes.has_been_applied` opened SQLite to check for a duplicate change **before counting any folders**. The 0.02 ms measured only the wait to get in.
2. The status polls took no writer slot. Each opened the same database for settings and the version even when the page only needed revisions and an edit heartbeat. Each file-backed open in `SafeSession` checks for pending recovery under a shared lock. Both routes also consult the index revision under its own lock, through `keep_tag_list_current` and the folder count caches. The old logs timed neither resource.
3. The selection counter runs independently in `chooseSearchContext`. But `switchToTabContext` in `events/keyboard-events.js` waits for `persistCurrentTabState` before changing tabs. In `services/tab-state-service.js`, the snapshot writer waits for pending saves and changed scrolls. The scroll request spent 13,413 of 13,478 ms waiting for its turn. The new results themselves took 87 ms.

## What differs on hosted

On the test host the vault directory is on Amazon EFS. A file-backed session resolves the database path, checks for a recovery directory, opens SQLite, sets the journal mode and checks the database file identity. On a laptop with a local vault those operations stay on local storage. Hosted also waits for durable commits and checks the vault claim before writes. Those two write safeguards do not explain why the first status read was already slow.

No host restart or NFS timeout appeared in the available console evidence. The NFS flow timestamped 05:31:04 belonged to a different mount target from the vault's. [Flow timestamps](https://docs.aws.amazon.com/vpc/latest/userguide/flow-log-records.html) can also be off by up to a minute. The records do not establish a reconnect. [PercentIOLimit](https://docs.aws.amazon.com/efs/latest/ug/efs-metrics.html) measures proximity to an I/O limit, so a low value cannot rule out a slow individual operation.

For a repeat, compare step times with host-side filesystem operation latency and retry counts. An alert can use the five `request.slow` warnings at 05:31:00–02 and five corresponding `request.busy` completions at 05:31:04 as one test incident. All returned 200.

## What the replay establishes

As a check on the cost of recounting, a synthetic vault had 4,987 notes, 626 distinct tags, no named folders, 123 roots and a simple tag search matching 11 roots. The last three choices are illustrative. The reply was 95 bytes. Alternating collapse and expand forced 100 recounts. The local handler including JSON encoding took a median 1.14 ms and a maximum 14.47 ms. The exact hosted search and tree are unknown.

With a temporary database, pause the first full status request inside the recovery lock in `app/db/live_recovery.py`. Start a folder refresh with a change ID, another full status request and a changed scroll. Hold the check for 1.1 seconds after all have started, then release it.

| Measurement in one local replay | 0.38.0 | With the change |
|---|---:|---:|
| Folder request, total | 1,108.89 ms | 0.92 ms |
| Scroll request, wait for the writer and lock | 1,108.13 ms | 0.03 ms |

This reproduces a way to get the recorded pattern. The injected delay is artificial. A real scroll write still has to reach storage and in this replay waited there until the full status check was released. The incident data cannot distinguish storage, recovery, index contention or another shared wait.

## Isolated comparison on AWS

The same released container ran a synthetic SQLite workload first on temporary local storage, then on a new EFS access point on the test filesystem. Python 3.14.10, SQLite 3.46.1. One row, WAL, FULL synchronous commits, a read-only connection watching `data_version`, a claim file and no vault data. A barrier launched two workers with offsets of 0–5 ms in either direction. One read settings and the version, the other looked up a change, then wrote. This first probe used separate connections for lookup and write. The application reuses the transaction's connection.

| Trial | Over one second | Maximum |
|---|---:|---:|
| Local storage, paired | 0/80 | 5.89 ms |
| EFS, one worker before and after paired run | 0/55 | 113.65 ms |
| EFS, paired | 6/39 | 30,210 ms |
| EFS, paired, connection setup serialized | 0/350 | 128.42 ms |
| EFS, two readers, connection setup serialized | 0/150 | 70.41 ms |

The original paired run stopped at its time budget. The six pauses ranged from 4.7 to 30.2 seconds. Both workers were executing `PRAGMA journal_mode=WAL`. Linux exposed `nfs_iocounter_wait` for one thread and `futex_wait_queue` for the other. Either worker could be first. The operation and overlap explain the symptom without a fixed 15-second timeout. The samples do not establish the kernel's reason for waking when it did. Only setup was serialized in the comparison. Sessions still overlapped, and the final count matched the committed writes in both runs.

### Verification with the application session code

In a third scratch task the released `SafeSession` and the modified class each initialized a fresh notes database with the application schema, a synthetic counter, the hosted claim check and FULL synchronous commits. Two threads opened sessions together. One read the counter and version, the other looked up a missing row and updated the counter in the same session. A separate read-only connection watched `data_version`. Each batch ended by reopening the database, checking the counter against the number of writes and running `PRAGMA integrity_check`. All four checks passed.

| Session code and storage | Over one second | Median | Maximum |
|---|---:|---:|---:|
| 0.38.0, temporary local storage | 0/75 | 2.80 ms | 7.79 ms |
| 0.38.0, EFS | 2/32 | 103.59 ms | 31,092 ms |
| Patched, temporary local storage | 0/300 | 2.51 ms | 6.74 ms |
| Patched, EFS | 0/300 | 79.61 ms | 122 ms |

The 0.38.0 EFS batch hit its time budget. Both slow pairs spent at least 29.9 seconds opening their connections. This exercised the connection fix without relying on the change that takes workspace polls off SQLite. It did not exercise a deployed browser session.

[SQLite's WAL guidance](https://www.sqlite.org/wal.html) cautions against network filesystems. This test covers contention inside one process. It does not settle [host loss and safe handover](../ready-to-build/commit-and-shutdown-protocol.md) between processes.

## Changes and remaining check

- `SafeSession` takes the schema lock after recovery and before connecting. `FileSession` uses its own catalog lock. Each releases its lock after setup, before handing out the connection. This also protects requests that genuinely need to open the same database.
- The tree is a repeatable POST read. It keeps the bulk lock for one consistent set of counts, tags and totals. It neither claims the mutation slot nor checks a change ID, even if an older page sends one. A slow count could still hold the bulk lock.
- A verified workspace poll carrying `X-Metalist-Editing` (including the empty value sent by 0.38.0 while browsing) keeps its edit heartbeat, server run, access mode and revisions without opening the status database. Ordinary status calls and lost sessions still get the full answer needed at startup or reconnect. Save order and database recovery are unchanged.
- [Slow request logging](../ready-to-build/error-reports.md#6a-how-busy-the-computer-was-on-each-slow-request) now splits the wait, lock hold, database, index and count times. See `tests/unit/test_search_switch_reads.py` for the controlled hold, both overlapping writes with retry and readback, and exclusive WAL setup for both databases, and `tests/unit/test_safe_log.py` for the actual HTTP logs.

## Hosted test follow-up, 2026-12-22

Hosted reported ten switches on 0.38.1 without a request taking a second. The saved text matched in both views and scroll returned. The first search after reload still felt slow. Its 584,105-byte view took 674 ms at the application, including 606 ms building view state. The subsequent 1.16 s gap before a folder request cannot establish when results appeared. The test did not establish overlap with a pending edit or a tree refresh.

The updated page keeps the latest local browser Performance measure per path. `metalist.search.cold` is the first uncached switch, `metalist.search.restored` the cached rows appearing, `metalist.search.cached` their server refresh and `metalist.search.input` a field search. The request measures separate time before fetch, response headers, body and JSON decoding, preparation, DOM application and the following frame. Two animation frames estimate a paint opportunity. These numbers contain no query or note text. The input path starts at the input event after any paste cleanup.

**Open with Hosted.** Repeat the [hosted check](../testing/before-release.md#switching-searches-after-a-hosted-restore) after the follow-up is released. Compare cold and repeated searches, check folder totals and correlate slow samples with request steps. MetaList Hosted owns infrastructure and deployment. Hosted reported an end-to-end AWS test on 2026-12-22. Synthetic watchdog and slow HTTP 200 completion entries at 17:00 and 17:01 UTC produced one signal each. Exclude both from real incidents. The alarm entered ALARM at 17:01:32 and recovered at 17:12:32 UTC. No notification actions or parent alarms were configured.

## Warm field searches, 2026-12-23

Hosted saw the page save the search and scroll separately before asking for
the view. Two 425,373-byte views finished at the proxy in 109 and 53 ms,
then 4.03 and 3.43 seconds passed before the next folder request. A folder
request is not a paint measurement. Browser delivery can account for a gap
of this size, but these logs cannot establish the cause on the Hosted device.

The [view protocol](differential-view-protocol.md#notes) now takes the
pending search and the jump to the top together with a fresh view. The first
window contains whole trees, limited by root count and an estimate of how much
expanded text the browser needs. The next window comes from normal scrolling.
The 300 ms fade still applies only when a user search replaces visible results
with a confirmed empty list.

A local Chrome check used an isolated Linux vault, two disjoint quoted searches
with 76 long synthetic notes each, 100 ms simulated latency and a 1 Mbps download
limit. With the same 300 ms typing pause, the two searches went from 4.33–4.38 s
to 0.595–0.602 s to the next paint opportunity. The compressed view dropped
from about 443 KB to 18 KB. These are controlled comparisons, not a Hosted
service latency estimate. For a real switch, record the browser measure above,
the encoded size of the first view and the number of matching roots. Keep the
query and note content out of the report.

## Ordinary arrow clicks and other actions

On 2026-12-22 Hosted measured 16 expansions and 16 collapses on 0.38.2. From the
start of the change request through the following view response the medians were
366 ms and 196 ms. Fourteen expansions included a separate tag request. The first
five views took 484–503 ms each, including on collapse. These server intervals
exclude the final render. The early view cost still needs profiling on Hosted.

### One request per ordinary arrow click

Compared 0.38.2 (`c25d6559`) with the [combined request](differential-view-protocol.md#changes-and-their-view-in-one-request)
in a local, disposable vault. Chrome emulated 100 ms latency. Click the same
collapsed, tagged three-line note five times each way in one search. Measure
from pointer down until the first animation frame with the requested fold
state, before any remaining animation. This estimates when painting can begin.
The repeat column uses the median of clicks 2–5 in each direction.

| Action | First, before → after | Repeated, before → after | Requests before the result |
| --- | ---: | ---: | --- |
| Expand | 336 → 118 ms | 223 → 117.5 ms | 3 → 1 first, 2 → 1 repeated |
| Collapse | 213 → 112 ms | 229 → 115.5 ms | 2 → 1 |

The old first expansion sent `expand`, `tag-interactions`, then `view`.
A separate background tree read followed all ten original clicks and none
of the ten combined clicks. Independent status polls and scroll checkpoints
are excluded. The browser regression checks the actual requests and exact
arrow coordinates and scroll position. Repeat in Hosted test on the same
vault before inferring an AWS improvement. Include a concurrent edit in a
second tab, a cold view, a warm view and a dirty editor that must save.

### Other actions, ranked for follow-up

The same Chrome latency setting, about 190 synthetic notes, two folder tags
and two search contexts. Times start immediately before the scripted gesture
and end at a frame showing the requested DOM change. They include automation
overhead. Counts describe this exercise. There is no production frequency
sample. Priority weighs how often the action recurs in an editing or browsing
session, how much time was spent waiting and how safely it can be removed.

| Priority | Action and observations | Sequence and next experiment |
| --- | --- | --- |
| 1 | Open or reopen, 248–256 ms when requesting credit (3/4), 132 ms on an already credited note (1/4). Save and close, 235–236 ms (2/2). | Both opens of an untagged note and the first open of a tagged one waited for `tag-interactions → view`. Reopening the tagged note took just `view`, as did two unchanged closes (117 ms each). Include eligible activity with the view that confirms the edit lock. Preserve the original search and grant edit access only after the lock succeeds. Both closes used `save → view`. A successful save could return the refreshed view. Keep conflict rejection, lock release, the draft revision and acknowledgement tied to the same edit pass. |
| 2 | Type a search, 540 ms (1). Paste, 232–267 ms (2). | Typing included a deliberate 300 ms debounce. Search persistence began at 315 ms, the view at 422 ms. Check whether these can overlap, or commit the query and return its view together. Preserve ordering and ignore late replies. Both pastes ran `dictation-paste` before `view`. Keep cleanup first where it can change the query. Suggestions can run separately. Keep the empty-result fade unchanged. |
| 3 | Scroll within loaded notes, 30 ms (1). Jump to the lower edge, 754 and 1,648 ms (2). | Local scrolling needed no view. At the edge a single view started after 619 and 1,469 ms respectively. The 800 ms poll skips busy turns. Trigger an earlier check near the edge, retaining one pending load, the tab and query guards, and scroll anchoring. Keep the poll as a fallback. A second view request would add work. |
| 4 | Move down, 343 ms (1). Create, 231 ms (1). | `move → tag-interactions → view`, or `new → view`. Return the view from the command, credit only actual moves and preserve the generated ID, undo viewport, selection and sort order. Finish any required save before changing notes. |
| 5 | Choose a folder, 248 and 353 ms (2). Open the tree, 136 ms to show the panel (1). | Both choices ran `folder-context → view`, one after a scroll checkpoint. Return the authoritative search and view together. Order the previous tab's pending writes before changing its context. Opening ran `tree-shown → virtual-folders`, with counts arriving at 232 ms. Keep potentially expensive counts off the list's critical path. |
| 6 | Switch searches, 164 ms uncached (1), 43–148 ms cached (6). | All six cached swaps showed rows before the refreshed view completed. Tab-selection activity, shown-tab persistence and view reads overlapped. Three cached switches first waited for the old scroll checkpoint and took 147–148 ms. The three without that request took 43–97 ms. Preserve the immediate cache swap and the independent server check for changed notes and locks. Verify cold behavior with Hosted's much larger view. |

The general view path still schedules `virtual-folders` after a view even when
only the loaded band moved. This can cost server time after the list is usable.
Consider coalescing reads with identical folder inputs and revision, while
invalidating on notes, filters and folder changes. Keep background status,
editor heartbeats, preview rendering and scroll persistence independent.
No other action was changed by this audit.

## Network audit, 2026-12-23

Measured in Chrome on a made-up vault of 5,000 notes (1,867 roots) with 100 ms
added to every request, HTTP/1.1 and six connections. The hosted test service's
own figures are marked "hosted". "Code only" was read, not timed. The order is
the order of work the maintainer approved on 2026-12-23.

| # | Delay | Evidence | State |
| --- | --- | --- | --- |
| 1 | Replies from the HTTPS listener stall about 40 ms when requests come close together: a reply leaves in pieces (head, chunk, end) and Nagle's algorithm held each later piece for the client's delayed acknowledgement. | Hosted: 60 of 60 stalled at 5 ms apart (median 43.6 ms), about 5% of real requests. macOS loopback: 0 of 40. | Fixed 2026-12-23: `disable_nagle_algorithm` on the handler (`app/https_proxy.py`; `test_https_keepalive.py` reads the option from the accepted connection). Not yet measured on the hosted service. |
| 2 | Switching search context or choosing a folder loads 76 roots; a typed search loads 16 (the 0.38.3 first window covers only typed and pasted searches). | 440–509 KB and the page busy 1.1–2.0 s after the reply (layout measurement and diagram drawing, not the network); typed: 67 KB, 0.14 s. | Built 2026-12-24: every list started at its top opens with the [first window](differential-view-protocol.md#the-first-window). In a generated vault of 5,000 notes with 100 ms added, a new context showed in 0.17 s instead of 0.22–0.38 s, and with the processor slowed four times in 0.39 s instead of 1.15 s, 39 KB instead of 162. The first scroll then loads more, in pieces that hold the page about 0.13 s (0.65 s slowed), where the 75 roots at once took 0.3 s (0.83 s). Not timed on the hosted service. |
| 3 | After the page's own save that no view follows (the idle autosave, a file attached while editing), the status check reports a notes revision the page has not drawn, and the list and folder tree load again as if another view had changed the note. | Autosave followed by `view`, `virtual-folders`, `edit-preview`. | Built 2026-12-24 for the autosave ([protocol](differential-view-protocol.md#changes-from-other-views-built-2026-11-14)): nothing is read again until the note is left. A file attached while editing still refreshes. |
| 4 | At start the notes stay hidden until the command palette and the AI chat have loaded (`startWorkspace`, `app-start.js`). | Reload: 2.9 s, 1.4 s of it in 13 serial requests after the first view; `auth/client-state` and `ai/session` fetched twice. Hosted: 1.4 and 2.6 s. | Built 2026-12-23: two requests ([below](#starting-the-page)). Not timed on the hosted service. `codex/faster-vault-unlock` covers the hidden chat only and is not merged. A reload (already signed in) shows the notes at once, and what the palette applied from the saved preferences arrived after them: with 100 ms added, the notes were on screen at 0.63 s, the note layout and theme at 1.1 s, and the AI chat's saved width at 1.2 s, so the notes changed size, font or place. These come with the sign-in status since 2026-12-23 (`saved-look.js`), and the notes have their final look in the first frame. |
| 5 | A change, its tag credit and the view are separate requests. | New note 3, indent 3, delete 3, move 2, outdent 2, undo and redo 2, save and close 2. Code only: another note clicked while editing up to 4; task boxes, callouts and an embedded note's arrow 3. Hosted: 257–290 ms for three against 118 ms for one. | Built 2026-12-23: one request each, the edited note's save included ([protocol](differential-view-protocol.md#changes-and-their-view-in-one-request), which also lists the few actions still sending more). A deletion is still preceded by the read that counts the notes referring to it. Checked in a real browser, not timed on Hosted. |
| 6 | Switching searches waits for the old context's scroll to be saved; a new context makes 4 writes before its view. | About 470 ms of writes. Code only: a reference or search link makes 5–6 requests and loads one view that is replaced at once. | Built 2026-12-23: one request each, going back and View's choices included ([protocol](differential-view-protocol.md#search-contexts-and-their-view-in-one-request)). Not timed on the hosted service. |
| 7 | Menus wait for the network. | A menu command waits for the usage-counter write (116 ms). Code only: the right-click menu waits for `notes/file-filter-kinds`, a tag's menu for its details, a setting for its write. Found while building: the edited note's menu waits for whether the AI may suggest tags. | Built 2026-12-24 ([below](#menus-and-settings)). Each checked in a browser with the server's answer held back (`BROWSER_TEST_SUITE=slow-answers`). Not timed on the hosted service. |
| 8 | About 400 files on the first load after each release. | 406 files, 2.5 MB on the wire, 11.8 s to ready (5.9 s at 30 ms). Hosted: 6.5–7.9 s. | Built 2026-12-24 ([below](#the-pages-scripts-in-two-files)): 8.7 s became 1.6 s at 100 ms on the same Mac and browser, 3.3 s became 0.7 s at 30 ms, and 1.0 s became 0.4 s with none added. Not timed on the hosted service. |
| 9 | The database is opened again for every request. | Hosted only (network storage). On simulated network storage (NFS, 1 ms there and back, no lent locks) a read took 50 ms and a write 97 ms, 19 and 63 with connections kept open. | Decided 2026-12-24: left as is ([why](#the-database-connection-left-as-is)). |
| 10 | Three status requests a second when idle; `virtual-folders` after every view with the tree hidden, and again when the tree opens. | Counted in the page. With the tree shown, a reload also moved the notes sideways when the tree arrived (0.62 s, then 0.78 s with 100 ms added). | Built 2026-12-24: one request a second when idle ([below](#one-status-check-a-second)), and the tree is read only while it shows and has its place before the first notes ([below](#the-folder-tree)). Counted in the page again; not timed on the hosted service. |
| 11 | More notes load only when an 800 ms check finds the edge of the band. | 619 and 1,469 ms before the request began (above). | Built 2026-12-24: also looked at 0.1 s after a scroll. Scrolling at 1,500, 4,000 and 9,000 px a second never stood at the end of the loaded notes, slowed four times included. Notes can now arrive while the page still glides to a found match: the place kept is where the glide ends (`finishActiveScroll`), not half way, which left a match 2.45 px short on GitHub. |
| 12 | Every picture in a loaded note downloads at full size, off-screen and collapsed notes included. | A reload showing 2 photos fetched all 32 of the loaded notes: 39 MB over 13 s at 25 Mbps with 100 ms added. | Built 2026-12-24 ([below](#pictures-load-as-they-come-near)): 5 photos, 6 MB, and the 2 on screen ready in 1.4 s instead of 2.2 s. Still at full size. Not timed on the hosted service. |

### The page's scripts in two files

A browser asks for six files at a time over HTTP/1.1, and learns what a module
imports only once it has the module. Asking for all 400 ahead would still take 67
rounds. So the server joins them (2026-12-24, `app/services/combined_scripts.py`):
`combined/sign-in.js` holds `main.js` and the 54 modules it imports,
`combined/workspace.js` the other 339. The page asks for the first with the page
itself and for the second as before, once the login page shows its vaults or at once
when signed in.

- **No build step.** The source stays one module per file. The server joins them as it
  starts (0.7 s on the maintainer's Mac) and again when a script changes, reading only
  the changed one. The checkout, the tests and an installed MetaList run the same files.
- **Each module means what it did.** It becomes one function with its own names, run by
  `combined-modules.js` in the browser's order, circles included. A module's own
  address answers the same single instance, which is how the browser suites reach it.
- **Lines stay.** Line n of a module is line n plus a constant of the joined file. A
  problem report names the module and its own line (`joined-places.js`), and so do the
  browser suites' printed stacks (`scripts/browser-joined-scripts.mjs`). The browser's
  developer tools show the joined file; its `scripts.define("…")` lines name each module.
- **What a module may use:** named and namespace imports, exported functions, classes
  and constants, and export lists. A default export, `export *`, an exported `let` or
  an `await` outside functions stops the page from loading, and
  `tests/unit/test_combined_scripts.py` names the module and the line first.

### Menus and settings

A click shows what the page knows at once, and the server's answer fills in the rest
(2026-12-24). A row that shows already stays where it is (interaction principles 1 and 2).

| What | Before the answer | After it |
| --- | --- | --- |
| A command chosen in the menu | It runs. The count of its use is saved beside it, one save at a time so an older count can't land last (`usage-store.js`). Signing out waits for that save, which would be refused afterwards. | Nothing changes: the counts order the menu the next time it opens. |
| A setting | It shows on screen and in its row. | Nothing changes. |
| Right-click beside the notes, or past the text in the search box | The whole menu. `Notes with Files` waits with its submenu, so it never lists the wrong kinds. | The submenu opens if the pointer is still on it. |
| Right-click a tag in the tag bar or the search box | `Edit Tag Relationships…` | **About this tag** below it. |
| Right-click the edited note | The whole menu, with `Suggest Tags with AI` if the server allowed it last time. Without the row, the menu leaves room for it at the window's bottom. | The row is added below `Add Excalidraw Diagram`, or dims where it is. The next menu starts with the new answer. |
| Right-click past the tags in the tag bar | `Suggest Tags with AI`, if allowed last time. | It opens if allowed after all, or closes. |

`showContextMenu` answers which menu it opened, and `updateContextMenu` gives that menu
its newer items (`context-menu-service.js`). Rows that look the same stay the same
elements, so a press that began before the answer still counts. A menu closed or
replaced meanwhile is left alone.

### The database connection, left as is

Keeping the hosted vault's connections open between requests was built, measured and
taken out again (2026-12-24, never committed). The maintainer: saving 30 ms per
action is not worth extra risk to the database.

- **What it saved:** about 30 ms per open, on simulated storage only. A change opens
  the database once, a reload four to seven times, an idle page never. Never measured
  on EFS.
- **The risk:** when the storage server restarted and did not give the file locks
  back, the next request on a kept connection ended the process with a bus error. A
  session that opens its own connection recovered from the same outage by itself.
- **Found on the way:** the hosted snapshot schedule already keeps two connections
  open (`SnapshotSchedule._watching`), and they matter both ways (next section).

### When the network storage restarts

Looked into 2026-12-24 with the real server in hosted mode, on simulated network
storage (NFS 4.1, 1 ms there and back, no lent locks), one page reading and saving. The
storage server was restarted and did not give the file locks back. Never seen on the
hosted service. The snapshot schedule was left as it is.

- **Today the server stops, and nothing acknowledged is lost.** 6 of 6 runs, within about
  15 seconds of the restart. In 4 a request ended the process at once (a bus error,
  exit 135 in a container). In 2 the check every 5 seconds that the vault is still there
  (`namespace_runtime_guard.py`) got a disk error and stopped the server (exit 143); in
  one of those, requests failed for 11 seconds first. Started again, it was up in 5 to
  6 seconds. The database passed its integrity check every time, and the last acknowledged
  save was there in all 3 runs that read it back.
- **Why:** connections in one process share SQLite's locks and its map of the write-ahead
  log. While the schedule's two are open, every new connection gets the lost ones.
- **Not keeping them open isn't the answer.** The server then went through the same outage
  without stopping (3 of 3), but ordinary use got worse: with no connection open, each
  request's close removes the write-ahead log and the next open makes it again.

  | 45 seconds of ordinary use, two runs each | Read, median | Save, median | Requests waiting over 1 s |
  |---|---:|---:|---|
  | As it is | 58 ms | 80 ms | 2 of 577, both 15 s (one overlap) |
  | No connection kept | 151 and 155 ms | 227 and 225 ms | 7 of 192, up to 30 s, where the test gave up |

- **The hosted service starts such a server again** (its statement of 2026-12-24, from its
  code and a test with a stand-in for AWS): any exit it didn't ask for, whatever the code,
  except 4 and 5. Not yet covered there, and its own to fix: a replacement that ends before
  it is ready isn't started again. How long a person waits isn't measured.
- **A break of 25 seconds in which the storage kept the locks** did no harm either way.

### A lock the storage took away

Fixed 2026-12-29 (`app/services/storage_watch.py`; how it works:
[the shutdown protocol, §2.2](../ready-to-build/commit-and-shutdown-protocol.md#22-durability-in-hosted)).
The hosted service saw it on 2026-12-28 on real EFS with 0.39.1: an idle vault's locks lapsed,
the kernel logged "NFS: lost 2 locks", and 15 hours later the first save that reached the
database's own file failed. The 5-second check stopped the server, and its replacement answered
35 seconds after the failed save. Nothing confirmed was lost.

Tried with the real server on simulated network storage (NFS 4.1), whose storage was started
again and refused to give the locks back, so the loss is the kernel's own:

| | 0.39.3 | Now |
|---|---|---|
| The save fails before the 5-second check looks (made certain by a check every 12 seconds) | Still trying after 85 seconds when the test ended it (2 of 2); its limit is 5 minutes | Ended 2.8 and 3.3 seconds after the loss (2 of 2) |
| The check looks first, or the times fall as they may | Stopped at the check's first look (5 of 5) | Ended 2.7 to 3.4 seconds after the loss (5 of 5) |

After each run that ended, a new process opened the vault, both databases passed their
integrity check and the last acknowledged save was there. Not yet tried on EFS, where nobody
can lose a lock on purpose so far.

### The 5-second check takes its turn

Fixed 2026-12-24. The check that the vault is still there (`namespace_runtime_guard.py`,
every 5 seconds) opens the notes database itself. It did so outside the lock that lets one
connection be set up at a time (`SafeSession._schema_lock`, 0.38.1), so it could still cause
the long waits that lock was made to end. It now takes the same lock
(`SafeSession.turn_to_open`), for one read. A request that is setting up its connection
holds the check back; an open session doesn't
(`tests/unit/test_namespace_runtime_guard.py`).

Measured on the same simulated storage with the check run 20 times as often, to see it
sooner, 45 to 50 seconds a run:

| | Collisions with a request | Longest |
|---|---|---:|
| Before | 8 in 5 runs | 14.8 s |
| With its turn | 0 in 7 runs (3 with a trial version, 4 with the code as built) | none |

At its real pace a request met the check rarely: an estimate from these runs is one long
wait in a few thousand requests. Never measured on EFS.

### Why an open and a save can wait on each other, and the index in memory

Found and built 2026-12-24 on the maintainer's yes (`app/db/vault_lock.py`,
`tests/unit/test_vault_lock.py`), for the hosted profile only. Everything measured here is a
simulation. **Not yet tried on EFS: that comes before any customer's vault runs it.**

- **The cause.** SQLite keeps a small index of the write-ahead log in a file beside the
  database (`-shm`), which every connection maps into memory, changes and locks. On NFS,
  Linux holds back the release of a lock on a file until earlier changes to that file have
  reached storage. When one connection changes the index just as another releases a lock on
  it, the release waits until Linux next writes the change out, up to 30 seconds. The stuck
  thread stood in `nfs_iocounter_wait`, under `do_unlk`. The first of those was also recorded
  on EFS (above).
- **The locks built before each closed one way in:** two setups (0.38.1) and the 5-second
  check. A save's commit and an open were another. SQLite's documentation doesn't support
  this file on network storage at all.
- **Now there is no such file.** A hosted start opens one connection to the notes database and
  one to the files catalog with SQLite's `unix-excl` VFS and keeps them until the process
  ends. They lock the database and make the index in the process's own memory. Every other
  connection of the process shares both, however it is opened, so the sessions, the 5-second
  check and the snapshots are unchanged.
- **Another process can't open a served vault's databases** ("database is locked"): a second
  server, but also a script or `sqlite3` run beside the server.
- **A start puts the write-ahead log in a new file** once it has the lock (2026-12-28), since the
  lock is not on the log: a process it replaced can finish a save late, and holds only the old file
  ([the protocol](../ready-to-build/commit-and-shutdown-protocol.md), section 2.2).
- **A start waits for the lock** when another process still has it, a vanished machine's
  included: up to 10 minutes, looking at the vault's claim every second, before it opens the
  vault for anything. It logs `vault.lock_waiting`, then `vault.lock_taken` with the time, or
  `vault.lock_not_given` and ends. Health doesn't answer while it waits.

Two things lose the lock without an error, so the code keeps clear of them:

- **Opening the database's file outside SQLite.** Unix drops all of a process's locks on a file
  when the process closes any descriptor of it. The undo copy behind a password change did so
  to flush the file (`live_recovery.py`); on hosted it no longer does, since every commit there
  has waited for storage already. A trap on every file the server opened, from a start through
  a new password and a restart, found no other.
- **A database not in write-ahead-log mode**, as a new vault's is at first: an ordinary
  connection then gives the lock back. The first connection puts it in that mode.

| Simulated, 0.5 ms each way | Before | Index in memory |
|---|---:|---:|
| One saving and three reading without pause, 40 s, two runs: collisions | 5 | 0 |
| Real server, ordinary use, side by side: a read, median | 48 ms | 29 ms |
| Real server, ordinary use, side by side: a save, median | 71 ms | 46 ms |

Having each commit take the lock that opens take also ended the collisions, but closes only that
way in, leaves opens as slow, and could deadlock with an open that sets up the tables.

With the code as built:

- **Killed in the middle of saving, 7 times:** every acknowledged save was there after the
  start, and the database passed its integrity check.
- **The storage restarted without giving the lock back, 3 times:** the 5-second check stopped
  the server within 15 seconds. Started again it was up in about 4, with the last acknowledged
  save there and the database whole.
- **A machine that lost its network, and its replacement:** the replacement waited 10 seconds,
  as long as this storage keeps a lost machine's locks, then started and found the last
  acknowledged save. Its network back, the first machine saved nothing more and ended with
  status 5 (its claim was gone). The database passed its integrity check.
- **SQLite 3.40.1 and 3.46.1** (the hosted container's) behaved alike.

**On EFS, a lost machine's lock** (measured by the hosted service, reported 2026-12-25, two runs on
synthetic vaults): the replacement got the lock 80 and 86 seconds after the machine was ended, having
waited 65 and 57 of them itself. The first new save went through after 88 and 95 seconds. Every
acknowledged edit was there. **Not known:** a machine cut off from the storage while its server
keeps running, and an hour of ordinary use with two views.

### One status check a second

An idle page asked three things every second: whether another view changed something
(`GET /auth/status`), what the server is doing beside the user's work
(`GET /background-work`) and how the AI conversation stands (`GET /ai/chat/live`).
Since 2026-12-24 the first one's answer carries the other two (`background_work`,
`ai_chat`), for a signed-in view that says what it edits (`X-Metalist-Editing`). The
login page's check carries neither. It still opens no database.

- **The chat** (`ai-chat-live.js`) shows what the check brings and asks by itself only
  every half second while an answer is written, a question waits or is typed, or the AI
  asks one; at once when another tab of the browser says something changed; once at a
  start; and after three checks brought nothing about it.
- **The work cards** (`background-work-cards.js`) ask by themselves every half second
  while there is work, and right after the user started some.
- **Order:** an answer asked for before the one shown last is dropped, so a slow check
  never brings back a finished card or an older state of the chat.
- **Another version of the server** (updated, not restarted yet) sends neither. The page
  then asks for both as before.
- **A vault being unlocked** has no conversation to read yet
  (`AiChatSessionStore.can_be_read`): the check leaves the chat out and still answers.

Tests: `ai_chat_follows_status_check.test.mjs`, `status_check_brings_the_rest.test.mjs`,
`test_search_switch_reads.py`, `test_workspace_start.py`; the idle page's requests in the
`action-requests` browser suite.

### The folder tree

Every view was followed by `POST /virtual-folders`, whether the tree showed or not.
Since 2026-12-24 (`virtual-folders-service.js`):

- **Hidden, it is not read.** An action sends its one request.
- **Opening it** asks for the folders and saves that it shows at the same time, one wait
  instead of two. If a view changed while it was hidden, it opens empty until its folders
  arrive, never with an earlier search's counts.
- **Shown,** it is read after each view, as before. Only the latest read is drawn.
- **A reference page** keeps the folders of the search it was opened from. With none
  here (a reload there, or the tree opened there first) it reads that search's. Before,
  the tree was empty after a reload on a reference page.
- **At a reload** it takes its place and width once the search contexts are known, before
  the first notes are drawn (interaction principles: only the user's action changes the
  screen). Before, it came with the command palette and moved the notes sideways.

Tests: `hidden_folder_tree.test.mjs`, the `folder-context` browser suite, and the reload
with the tree shown in `theme-fade`.

### Pictures load as they come near

The list fetches a picture once it is within two windows of what shows (2026-12-24,
`file-image-preview-service.js`, `hydratePicturesAsTheyComeNear`). Those on screen come
first and have the connection to themselves; then the nearest, a few at a time, chosen anew
as each one arrives. One passed quickly and left behind is not fetched.

- **Nothing moves when a picture comes** ([keep the user's point of attention
  still](../ui/interaction-principles.md)). Its frame is exactly as large as the picture
  will make it, for every shape, `@size` and window width, until the browser can draw it.
- **The server says the size.** The first time a note draws a picture, the server reads its
  width and height from the first 256 KB of its file (PNG, GIF, JPEG, WebP), a photo turned
  on its side as the browser shows it. 0.2 ms for each picture, once per run. It is kept in
  memory with the file's other details, dropped at lock, and written nowhere: not in the
  database, not in the browser.
- **A picture whose size is unknown** (SVG, AVIF, HEIC, a damaged file) is fetched at once,
  as all were before. Moving the notes later would be worse.
- **Places with a size of their own** (a folded note's row, a file link's thumbnail, a
  gallery tile) wait too, and need no size read. A folded note that shows only its text
  fetches nothing.
- **All at once, as before:** floating windows, full screen, preview cards, prints and
  exports.
- **What it costs.** After a jump far down the list the pictures there arrive as they load,
  into their kept space. Before, they had often been fetched already. Scrolling 6,000 px in
  1.5 s, the last ones came 1.2 s later on the connection above.

Tests: `tests/unit/pictures_as_they_come_near.test.mjs`,
`tests/unit/test_picture_file_sizes.py` and `BROWSER_TEST_SUITE=image-sizes`
(`scripts/browser-picture-loading-regressions.mjs`), which holds every download back and
compares each frame before and after.

### Starting the page

After the first list the page asked for thirteen things one after the other, two of
them twice, and after a sign-in the notes stayed hidden for the first six. Since
2026-12-23 it asks twice (`app/api/routes/workspace_start.py`; the page's half is
`client-state-api.js`, called by `app-start.js`):

- `GET /api2/workspace-start`, before the workspace is shown: the saved settings and
  command counts, the unsent problem reports, the agent's debug view and the AI chat.
  The chat comes with its mark and its text counts, so the first live check does not
  load it again.
- `GET /api2/workspace-start/reminders`, once the notes are shown: due reminders,
  unused files, the password count, the vault's time zone, and the backup times (on
  the hosted service the own copy's times and the storage in use).

Each part is what its own address answers, by that route's code. The page asks those
addresses again later, for example when a tab is shown again. Two decisions:

- **Not all at once in parallel.** Each request opens the database, and on the
  hosted service's network storage opening it several times together is what caused
  the long stalls above.
- **Two, not one.** Listing a backup folder can take a while, and the notes wait for
  the first answer.

The page's fixed files (the note format rules, the palette's keywords, the menu
catalogue, the problem report rules) are read from the versioned address its scripts
use (`static-file-address.js`). The browser keeps them until MetaList's files change,
so a reload asks for none of them.

Measured on this Mac, a small throwaway vault, a reload with 100 ms added to every
request: ready at 2,179 ms before (one run), 882 and 892 ms after (two runs). Not yet
timed on the hosted service.

A command asked for while another runs is dropped (`CommandGate.run`), so each
request removed from a chain also shortens the time in which a click or key is lost.
