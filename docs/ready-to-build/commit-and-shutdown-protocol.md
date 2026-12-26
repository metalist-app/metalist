# Commit and shutdown protocol: nothing shown as Saved is ever lost (decided)

**Status:** Agreed with the maintainer 2026-10-24, brought up to date 2026-10-31 for multi-view editing (`docs/design/multi-view-editing.md`) and the phone that edits (`docs/design/phone-same-app.md`). **The client parts (§3) are built (2026-11-28):** keeping the note through a lost connection or a restart, change IDs, revisions, "Saving…" for a slow save, one undo step per editing pass; the pending list was dropped (§3.2). **The server's hosted parts (§2.2, §2.3, §4, §4.1) are built (2026-12-02):** commits that wait for storage, the snapshots for the hosted service's uploader, the snapshot at a stop, the one at a start after a stop that took none, and a start's removal of the snapshot folders a stop left unfinished. **The page takes the hosted proxy's `503` `{"restarting": true}` as a lost connection (§2.3, built 2026-12-02).** Left on MetaList's side: nothing agreed; the hosted service's own tests (§2.2, §4) may still turn something up.

Written from a read-only look at the repo; filed 2026-10-31 after checking the references (§10, Found when filed).

---

## 0. The rule

**Acknowledge a write only after it is durably committed; never "flush on shutdown."** Every stop (deploy, Lock, dormancy, crash, out-of-memory kill, SIGKILL, loss of the whole host) is assumed to be a SIGKILL. A graceful stop is a courtesy that takes the final snapshot and makes the next start faster. It is never what keeps data safe.

An edit is in one of three places when a process stops:

| Where | Risk | Made safe by |
|---|---|---|
| In the client, not yet acknowledged | Tab closed or crashed, phone app killed, network down | Short autosave, save when hidden, retry until acknowledged, honest status (§3) |
| Received by the server, in memory only | Process stops before writing | Doesn't exist: acknowledge only after a durable commit (§2) |
| Written to disk | Host fails before the OS flushes | `synchronous=FULL` in hosted (§2.2), plus regular snapshots |

**The promise, in user words:** *"Anything MetaList shows as Saved survives updates, Lock and restarts. If something isn't saved yet, MetaList says so."* Don't claim more.

## 1. Today (from the code)

**Already right:**
- Every write route commits before it responds (`@transactional_route`, `app/api/transactions.py`; commit in `app/db/session.py`), and a startup check refuses a mutation route without it.
- A note save sends the whole note (`PUT /notes/{id}/save`), so repeating it gives the same content.
- Drawings autosave 2 s after drawing stops, one save at a time, with an honest status and a warning before closing the tab (`docs/ui/excalidraw.md`, "Saving and Closing").
- Anything modal saves and closes the note first (`docs/ui/interaction-principles.md`, principle 6).
- A transport failure shows "Not saved, reconnecting…" (`docs/ui/state-handling.md`). **Since 2026-11-28** the note being edited stays open and sends its text on reconnecting, and a page signed out by a server restart signs back in where it stands, keeping that text (steps 1 and 2 below).
- Multi-view's Take Over already says the other view saves its typing and shows anything unsaved for copying.

**Gaps:**
1. **Notes autosave only after 60 s idle,** a value marked "for debugging" (`app/static/js/modules/mode-manager/events/inactivity-events.js:9`). **Changed to 10 s on 2026-10-31** (`CONTENT_INACTIVITY_THRESHOLD`), alone, as a trial: saves still run as before.
2. **Hiding or closing a tab doesn't save a note.** **Built 2026-11-27** (`events/leaving-events.js`; `docs/ui/state-handling.md`, "Leaving the page"): hiding saves at once, closing with unsaved typing asks and still sends the save. Before: the mode manager's `visibilitychange` handler only logs (`mode-manager-controller.js`, `_handleVisibilityChange`); there is no `beforeunload` for notes.
3. **A save can mark text typed during the request as saved** (fixed 2026-10-31, see §10). `actionSaveNoteOnIdle` captures the content, awaits the server, then calls `ModeContext.setDirty(false)` unconditionally (`content-actions.js:123`; also line 70). Keystrokes typed while the request was in flight are marked clean without being sent. **Fix this first; it applies today, not only to hosted.**
4. **No retry, no change IDs.** A failed save stays dirty; nothing resends after a reconnect, leaving edit mode or a restart. **Partly built 2026-11-28:** the note being edited resends after a reconnect or a restart (`reconnect-save-service.js`); retries with backoff and change IDs are still to build.
5. **Every save records an undo step** (`app/usecases/update_content.py:159`). At a 10-second autosave, one editing pass would still become many steps. **Fixed 2026-11-28** (§9, item 5).
6. **Saves claim the session** (`claimSession` → `X-Metalist-Claim`, `api-client.js`). With multi-view's several sign-ins this should go entirely: saving never claims anything. **Gone** with multi-view editing (§9, item 6).
7. **`synchronous=NORMAL`** (`app/models/database.py:90`, `app/db/file_session.py`): safe against a process kill in WAL mode, not against an OS crash or host loss. **Built 2026-12-02 for hosted** (§2.2).
8. **The shutdown hook only stops shell runs** (`app/main.py`, `stop_shell_runs`). No draining state, no final snapshot. **Built 2026-12-02 for hosted** (§2.3, §4).

## 2. Server

### 2.1 What "acknowledged" means
The server returns success only when:
- the transaction holding the write has committed, with the durability setting below;
- for files: the blob is written and fsynced before the catalog row, and the catalog row before the note's reference;
- the change ID (§3.3) is recorded **in the same transaction** as the change.

Keep today's structure: commit inside `@transactional_route`, then respond.

### 2.2 Durability in hosted
- **Hosted runs `PRAGMA synchronous=FULL`:** each commit waits for storage, so an acknowledged save survives losing the host. A few milliseconds per commit; a typing user saves every few seconds at most. Self-hosted and personal keep `NORMAL`. **Built 2026-12-02** (`app/db/durability.py`, read by every notes-database connection; the files catalog has always waited, everywhere). Test: `tests/unit/test_database_durability.py`.
- **WAL on network storage needs proving before launch.** [Overlapping SQLite opens on EFS](../design/hosted-search-stall.md) reproduced multi-second waits in December 2026. Each database now serializes connection setup inside the process. This addresses latency only. The host-loss test is still required. SQLite's documentation says WAL doesn't work over a network filesystem (the `-shm` index assumes one host). One process per vault on one host might be fine; don't assume it. **The WAL index is in process memory on hosted since 2026-12-24** (the maintainer's yes; `app/db/vault_lock.py`), through SQLite's `unix-excl` VFS rather than `locking_mode=EXCLUSIVE`, which would allow one connection only: [the cause of the waits, what it does and what was tried](../design/hosted-search-stall.md#why-an-open-and-a-save-can-wait-on-each-other-and-the-index-in-memory). Simulated only: the host-loss test (§5) on EFS still comes before any customer's vault runs it.
- **Two processes never write one database.** On a deploy, a spare taking over or a failed start, the old process is fenced off before the new one opens the file (the hosted control plane's job; required here).
  - **Proposed by the hosted service 2026-12-03, answered the same day; MetaList's side built 2026-12-03 on the maintainer's yes** (`app/db/vault_claim.py`, `tests/unit/test_vault_claim.py`; tried with a hosted throwaway: no claim file, exit 5 before anything was created; with it, it served; after the file named 2, the first change, creating the password, logged `vault.claim_lost generation=1 found=2 file=another`, exited 5 and stored nothing). Checked: every commit through a notes or catalog session that has a write pending, the upgrade at unlock, a recoverable change before it copies the vault, a snapshot before it copies and before it publishes, and the start before anything opens the vault. A missing or unreadable file counts as lost. SQLite's own lock (the last item below) was added 2026-12-24. each vault has a claim with a generation number that only increases. The process starts with `METALIST_CLAIM_GENERATION=<n>`, and the vault's folder holds `.claim-generation` (one line, replaced by write-and-rename) before the new process starts. MetaList's side, as answered:
    - refuse to open the vault unless the file names its generation;
    - before every commit (notes and files catalog) and before a snapshot, under the one writer, read the file fresh; on another number, roll back, log `vault.claim_lost`, and exit **5**, which the control plane never restarts.
    - Reading it every commit costs about one EFS round trip beside a commit that already waits for storage.
    - The check can't close the gap between itself and the commit (a process paused in between). That gap is closed only by the control plane: the new process opens the database once the old one is stopped or its host confirmed gone, or by storage refusing the old writer.
    - **The hosted service's side (its statement of 2026-12-04):** it starts each process with `METALIST_CLAIM_GENERATION` and writes `.claim-generation` by write-and-rename before the start (creating the folder for a new vault), never from the new container itself, since a stale container could write its own number back: the control plane or a small writer beside the uploader writes it (which, decided before it builds the start path). It never restarts a process that exits 5, counts every `vault.claim_lost` line and pages on repeats, and starts a new process only once the old one is stopped or its host is confirmed gone. The three rules MetaList gave are in its TLA+ plan. The EFS test runs in its `test` environment once that is stood up (a fresh open on another host seeing the rename at once with its mount options; an NFS lock under `locking_mode=EXCLUSIVE` across hosts and after a lease lapses), and it will send the results. Until then the generation file is the guard, and nothing changes on MetaList's side.
    - **SQLite's own lock refuses a second process too, since 2026-12-24** (`app/db/vault_lock.py`; built before the EFS test, which it still needs). Two connections, one to the notes database and one to the files catalog, keep NFSv4's lease-backed lock from the start until the process ends. A replacement waits for a vanished host's lock, up to 10 minutes, and leaves with 5 if it is replaced itself meanwhile. The claim stays the guard: after the storage restarts a lock can be gone. Still to learn on EFS: how long it keeps a vanished host's lock, and whether a fresh open sees another host's rename at once.

### 2.3 Draining
A process told to stop enters **draining**: new mutations get `503` with `{"restarting": true}` (the client keeps and resends them, §3.2); transactions already running finish and are acknowledged; reads keep working until exit.

**As built (2026-12-02):** draining is the web server's own stop. On the stop signal (SIGTERM) it takes no new connection and no new request on an open one, and waits for the requests running; on hosted for at most `METALIST_DRAIN_SECONDS` (10 unless the container sets it), after which it ends them. A change ended there is rolled back, was never acknowledged, and the page sends it again with its change ID (§3.3). Then the shutdown steps run, the snapshot last (§4).

- **No `503` is sent,** because no request reaches a stopping server: there is nothing for it to answer. The page sees a lost connection, which it already handles (`docs/ui/state-handling.md`, "A lost connection or a server restart").
- **Found and built: an answer from the proxy.** The page treats only a failed request (no answer at all) as a lost connection. On hosted the operator's proxy answers in a stopped vault's place, with a status of its own (502 or 503), which the page would show as an error. Either the proxy answers `503` with `{"restarting": true}` and the page takes that as a lost connection, or the proxy drops the connection. Sent to the hosted service 2026-12-02. **Decided 2026-12-02 (the maintainer, as passed on that afternoon): the first.** While a hosted vault's container is stopped or starting, the proxy answers `503` with `{"restarting": true}`, and the page treats that exactly as a lost connection: "Not saved, reconnecting…", the typing kept and sent once the vault answers. Any other 502 or 503 is still an error, and nothing changes off hosted. **The page's part is built (2026-12-02):** `restarting-answer.js` wraps the page's `fetch` from its first request (`main.js`), so the answer fails the request as an unreachable server does, and every lost-connection path applies unchanged: the amber card, the note kept open, a change sent again with its change ID, the text sent once the vault answers (`docs/ui/state-handling.md`, "A lost connection or a server restart"). The answer must be status 503, `Content-Type: application/json`, and a JSON object whose `restarting` is `true`; more keys are fine. MetaList's own server never sends it, so the wrapper is on every profile and changes nothing where no proxy sends it. Tried 2026-12-02 in a real browser behind a stand-in proxy: the card showed, typing went on, and the text was on the server once the proxy forwarded again. The proxy's side is being settled with the hosted service.

## 3. Client: keep it until acknowledged

### 3.1 Autosave
- **10 s after typing stops** (`NOTE_AUTOSAVE_DELAY_MS`; decided 2026-10-31, replacing the 2 s first agreed), one save in flight per note, as drawings do. Replaces the 60-second idle save. Why 10: saving when the tab is hidden and the close warning already cover everyday ways of losing work; the delay only bounds what a crash, a dead battery or a killed phone app loses (a few sentences), while saving far less often than at every pause.
- **Save immediately when hidden:** `visibilitychange` to hidden and `pagehide`, with `fetch(..., {keepalive: true})`; the phone the same when it goes to the background.
- Escape, modals and Lock still save first.
- **"Dirty" clears only when the acknowledged text equals what's in the editor now** (gap 3).
- **One editing pass is one undo step,** however many autosaves it took: the server groups saves of one note from one edit session into one undo entry (gap 5). *Check* whether the undo stack already coalesces.

### 3.2 Pending writes and retry

**Decided by the maintainer 2026-12-25: offline editing is out of scope on every device.** MetaList requires a connection to the vault server, which can run locally. The server runs searches and supplies the [portion of the outline around the viewport](../design/differential-view-protocol.md#the-first-window). The browser can scroll through loaded notes. Fetching the next portion requires the server. Full offline use would require maintaining a local copy and duplicating server behavior in the browser.

The server keeps the [notes, hierarchy and search indexes](../design/in_memory_store.md) in memory and opens attached files as needed. The notes and indexes alone can exceed the memory available to a browser, especially on a phone. A device must be able to browse a vault without loading all its notes.

Keep the 2026-11-28 decision against a pending list. During a connection loss the open editor preserves typing in the active note. Other changes wait for a connection or are refused. After reconnecting and signing in, the editor sends unsaved text with its original revision. See [A lost connection or a server restart](../ui/state-handling.md#a-lost-connection-or-a-server-restart).

Transport retries of an in-flight batch reuse its change ID after pauses of 1, 2 and 5 seconds. Those pauses do not bound wall-clock time in a suspended tab, so a change first sent over a day ago is not sent again (§3.3).

### 3.3 Change IDs: exactly once

**Current scope (2026-12-25).** The [BatchRetry pilot](../../models/README.md) checks retries of a batch within the seven-day receipt window. The page sends a change again only within a day of its first request (`isSafeToSendAgain`, `change-resend.js`), six days before the server may forget it. Something else replaying the same request after its receipt is pruned can still create another sibling. A standalone editor PUT uses the draft's base revision and no change ID. Only the ID and timestamp persist for a batch. Its detailed outcomes can disappear on cache eviction or restart. The original proposal follows.
- Every mutation carries a **`change_id`** (random UUID from the client) and, for edits to an existing note, the **`base_revision`** this view last had acknowledged.
- The server stores each applied `change_id` with its result, in the change's transaction. A repeat returns the stored result without applying again. Keep them `CHANGE_ID_RETENTION_DAYS` (7). They carry no content, so no encryption.
- **They live in a table of their own** in the vault's database (decided 2026-11-28): the change ID, when it was applied, and the result a repeat is answered with, content-free (a new note's ID, a revision), never note text. A schema change, so a version bump and a migration, with the encryption audit and `docs/security/README.md` listing the table as readable structural metadata; a one-time migration is enough, as there are no outside users yet. The 7-day trim is a bound with an owner and a test, as `unbounded-growth-audit.md` requires. *Not with the undo records:* undo lives only in server memory, per view (`app/services/undo_state.py`), capped and reset on a context change, and gone after a restart, the moment a retry most needs it.
- **`base_revision` needs a revision on each note:** notes have only `updated_at` today. Proposed (2026-11-28, the default unless the maintainer says otherwise): an integer revision column on notes, raised by every change, added in the same version bump; a timestamp could match two saves or disagree between clocks.
- They matter most for creates, pastes, moves, deletes and tag operations, where applying twice does damage. Full-content saves are nearly idempotent already.
- **Built 2026-11-28 (database version 22), as decided above with one difference.** Every change the page sends through `NotesAPI._apiCall` carries `X-Metalist-Change-Id` (a random UUID). A change whose request fails on its way, or whose answer is lost, is sent again with the same ID after 1 s, 2 s and 5 s, inside the command that sent it (`fetchChange`, `change-resend.js`). The server checks and records the ID in the change's own transaction (`transactional_route`, `app/api/transactions.py`; `app/services/applied_changes.py`; table `applied_changes`). **The difference:** a repeat is answered `{"alreadyApplied": true}`, with no stored result. The page ends that command quietly (`ChangeAlreadyApplied`), and the view shows the change as it shows one made elsewhere: the notes' revision moved (`live-changes-service.js`). So the table keeps only the ID and its time. **Revisions built 2026-11-28 (database version 23):** each note has a `revision`, raised by every change the user makes to its text or tags (`update_note_fields`, and `update_note_fields_preserving_updated_at` with `raises_revision=True`; a rewrite that keeps the text, such as re-encrypting or cleaning stored HTML, leaves it). The database is its only record. The page gets the edited note's revision with the view (`editingNoteRevision`, and from `/notes/{id}/floating/editing` in a window), keeps it together with the acknowledged tags in `ModeContext` ([editor ownership](../ui/state-handling.md#editor-ownership)), and sends it as `baseRevision` with every save; each save answers with the new one. A save that would change the note from an older revision is refused with 409 (`NoteChangedElsewhere`). The page then leaves edit mode without saving, shows the note as it is, and puts the typing on a "Not saved: changed elsewhere" card with Copy (`leaveNoteChangedElsewhere`, `edit-lock-service.js`). A save that changes nothing is answered as saved whatever its revision, so a save sent again after its answer was lost is harmless. Saves and views carry no change ID for the same reason (`repeatsSafely`, `api-client.js`). A change ID is recorded only when the request changed a row. Changes made without an editor (the browser suites' fixtures, scripts) save through `saveNoteAtCurrentRevision`, which reads the revision first and overwrites on purpose. See §3.2 for recovery after a longer interruption. Tests: `tests/unit/test_applied_changes.py`, `test_applied_changes_migration.py`, the audit's version 22 case, and the browser suite `connection-drop` (a lost request, a lost answer).
- A save whose `base_revision` isn't current is refused with `409` and handled as in §3.4.

### 3.4 A view that lost its lock
With multi-view editing, a view loses the right to edit a root note when another view takes it over. Its later writes to that root, late retries included, are **refused**, never applied over newer work and never silently dropped: its unsent text is shown for copying, as Take Over already specifies. With a 10-second autosave and save-on-hide this is rare.

### 3.5 What the user sees
**Decided and built 2026-11-28:** the status shows only when a save is slow or fails (principle 5: the results of the user's own actions are not emphasized). A quick save shows nothing. One that takes over a second shows a "Saving…" floating card until it ends (`slow-save-notice.js`). A lost connection shows "Not saved, reconnecting…" as before. The earlier plan:

- A status while editing or while something is pending: `Saving…`, `Saved`, `Not saved, reconnecting…` (text kept on screen).
- **Closing or reloading with anything pending or dirty asks first** (`beforeunload`), as drawings do.
- After `Not saved` lasts `NOT_SAVED_WARN_SECONDS` (30), the status gets error emphasis.

## 4. The graceful stop (hosted)

One code path for every trigger: Lock, lock-on-close, lock after inactivity, dormancy, update restart, host drain.
1. Tell every view: `restarting` or `locking`. Views stop sending new edits, show "Updating…" / "Locking…", keep anything pending.
2. Drain (§2.3).
3. Persist the AI conversation if a turn just completed (normally already written after each turn).
4. **Final snapshot:** WAL checkpoint, `VACUUM INTO`, hand it to the uploader.
5. Zero key material (best effort) and exit.
6. On an update, views reconnect, sign in as needed and resume saving the active draft (§3.2).

It must finish within `DRAIN_TIMEOUT_SECONDS`, below the container's stop timeout (SIGTERM, wait, then SIGKILL; *check* the platform's limits), sized for the largest vault's snapshot. **If killed first,** nothing acknowledged is lost; only the final snapshot is missing, so the next start takes one before serving (`SNAPSHOT_ON_START_IF_MISSED`). Lock while editing saves the note first, then stops.

**As built (2026-12-02), for the stop signal:** steps 2 and 4, and the start after a stop that took no snapshot (`app/services/hosted_snapshot.py`; `take_the_last_hosted_snapshot` in `app/main.py`, the last shutdown step).

- **Step 1 is not built:** views are told nothing; they see the connection go and reconnect (§2.3).
- **Step 5:** the process ends, and its memory with it; nothing is zeroed by hand.
- **The triggers:** only a stop of the process. Lock, lock after inactivity and dormancy end sessions without stopping the process today; if the hosted service stops the container for dormancy, that is this stop.
- **How a start knows the stop before took no snapshot:** the stop writes a file `current-snapshot` in the vault's folder, naming its snapshot, with the size and time of each database file. A start reads it before its first write to the vault (the launcher writes the vault's port, so the look is in `_connect_namespace_database`, `app/server_runtime.py`, and again in `app/main.py`; only a process's first look counts) and removes it. No file, or a database file not as the file says, means the vault changed since its last snapshot: one is taken, reason `after_abrupt_stop`, before anything is set up. An interrupted change to the vault's storage is undone first (`recover_pending_change`). Any write changes a database file's time or leaves a write-ahead log, so a `current-snapshot` left by mistake proves nothing. A vault no server has served yet (no files catalog) has nothing to copy.
- **The time it takes** is the copy of the two databases: under a second for a small vault (tried: 0.02 s for an empty one). Not measured for a large one, so `METALIST_DRAIN_SECONDS` plus the copy against the container's stop timeout is still to size.
- **Tried for real 2026-12-02** in a throwaway hosted vault: a stop signal left a `graceful_stop` snapshot and the next start took none; a kill left none and the next start took `after_abrupt_stop`; the health answer said `"hourly_snapshots": "running"`. The first try found two faults the unit tests had missed: a new vault has a notes database and no catalog yet (the start failed on it), and the launcher's write of the vault's port made every start look abrupt.

### 4.1 The snapshot hand-off (agreed with the hosted service 2026-12-02; built the same day)

How a snapshot gets from MetaList to the hosted service's uploader. The hosted service proposed the shape; MetaList answered the same day with the changes marked *asked* below, and the hosted service agreed to all four that afternoon. **Built 2026-12-02** as agreed (`app/services/hosted_snapshot.py` writes, `app/db/snapshot_area.py` reads the area; tests `tests/unit/test_hosted_snapshot.py`), with what building it settled under "As built" below.

- **Where:** a snapshot area named by `METALIST_SNAPSHOT_DIR`, a mount of its own, not a folder in the vault's data. The uploader has the snapshot areas read-write and the vaults' data read-only, and holds no key.
- **One snapshot is a folder `<snapshot id>/`:** the notes database and the files catalog, each from `VACUUM INTO` after a checkpoint, both taken while MetaList holds its one writer, plus `manifest.json`. A locked vault can be snapshotted: copying needs no key.
- **Stored files aren't copied.** The manifest lists the ones the catalog's copy refers to, by their path under the vault's folder (`files/blobs/3f/3fa2…c9.mlb`); the uploader sends each once.
- **The manifest:** `format` 1; `id` (UTC time and a random suffix, `20261202T101500Z-3f9a1c2e`); `vault`; `taken_at` (RFC 3339, UTC); `reason` (`hourly`, `graceful_stop`, `after_abrupt_stop`, `before_upgrade`, `on_request`); `database_version`; `metalist_version`; `files` (path, size and SHA-256 of each database); `stored_files`. A process generation number may join it later.
- **Who removes it:** the uploader, once the upload is confirmed. MetaList never removes a finished snapshot. The control plane sets `METALIST_UPGRADE_SNAPSHOT_CONFIRMED` (`app/db/upgrade_snapshot.py`) from the uploader's record.
- **Asked, agreed: a stored file must outlive its snapshot's upload.** Editing a drawing deletes the old stored file from the vault after the commit (`blob_store.retire`), so a snapshot could list a file that is gone before it's uploaded, and a hard link can't cross to another mount. Proposed: on hosted, MetaList keeps a stored file while any finished snapshot still in the area lists it; the uploader uploads a snapshot's stored files before removing its folder.
- **Asked, agreed: no publishing by rename.** The proposal wrote into `.<snapshot id>.partial/` and renamed the folder. AGENTS.md ("Backup Immutability") forbids rename-style publication. Proposed instead: write into `<snapshot id>/` with exclusive creates, sync each file, and publish `manifest.json` last by the approved hard link; a snapshot is complete when it holds `manifest.json`, and the uploader ignores a folder without one and never removes it.
- **Unfinished folders:** may MetaList delete an unfinished snapshot folder (no `manifest.json`) at the next start? It needs a named deletion path beside `delete_partial_archives`. **Answered 2026-12-02 (the maintainer): yes,** and nothing else in the area; request files stay the uploader's. **Built the same day** ("As built" below).
- **Asked, agreed: the uploader never opens a live database.** Both are in WAL mode, safe only when every process opening them is on one host.
- **Asked, agreed: `before_upgrade` is written by the start that stops with status 4** (reading only, no tables set up), unless a finished snapshot at that database version is already in the area. On status 4 the control plane waits until the uploader reports a confirmed snapshot at the vault's database version, then starts it with the variable set. If one is already confirmed when the new release first starts, it sets the variable from the start and status 4 never happens.
  - **As the hosted service built it (its statement of 2026-12-20; written and tested against stand-ins, not yet tried with a real upgrade), stricter than agreed:** every start is told the version of a confirmed snapshot only when that snapshot's reason is `graceful_stop` or `before_upgrade` and it was taken after the vault's latest process that could have written to it was started. An `hourly` or `after_abrupt_stop` one never counts, since the process that took it went on serving. On status 4 the vault waits and is started with the variable as soon as such a snapshot is confirmed; after 10 minutes with none, it is started again without the variable, relying on that start writing a `before_upgrade` snapshot unless the one `current-snapshot` names is still in the area. The variable is not carried from one start to the next: a process that started with it and stopped before its person signed in leaves a `graceful_stop` snapshot, and the next start is told that one's version; after a kill in between, the next start stops with 4 once.
  - **What MetaList answered (2026-12-20), from the code:** a start that stops with 4 changes no content of the vault, but can write in its folder: `current-snapshot` when it writes a snapshot, and the checkpoint before the copy, which after a kill moves acknowledged commits from the write-ahead log into the database file. A `graceful_stop` snapshot is taken after the process's last write (the last shutdown step, under the one writer); a write after it would show at the next start as a vault that no longer matches `current-snapshot`. And a process started with the variable sets up this release's tables and columns before anyone signs in (`schema.initialize_schema`), so the `graceful_stop` snapshot it leaves names the old database version but is no clean copy for going back to the release before: the earlier snapshot is.
- **`hourly`:** MetaList's own timer, skipping an hour in which nothing was written (agreed).
- **`on_request`:** no route and no signal (anything on the container's address is reachable through the proxy too, and its container service can't send an arbitrary signal). The control plane, through the uploader, leaves a file in the vault's snapshot area; MetaList looks for it about every 30 seconds and takes an `on_request` snapshot. Looking costs MetaList nothing that matters. The file is named `.request-<request id>`, the id the hosted service's (letters, digits and dashes); the snapshot's manifest carries that id (`request`); a request is served once a finished snapshot in the area names it; the uploader removes the request file before it removes that snapshot's folder. MetaList deletes nothing there (agreed 2026-12-02; the hosted service first proposed an empty `.request` that MetaList removed, which would have needed a deletion rule here). The area doesn't bill per look, so the interval needs no setting.
- **When the area fills:** the area has no fixed size, so the limit is a count. At **6 finished snapshots** in the area (the uploader removes confirmed ones, so all are unconfirmed), MetaList stops taking `hourly` ones and says so in its log and its health answer. It keeps taking `graceful_stop`, `after_abrupt_stop` and `before_upgrade`. An `on_request` one is taken at the limit too (agreed).
- **`TMPDIR`** in the container is a small memory-backed `tmpfs`, never the vault's storage (the hosted service, 2026-12-02). So the own-copy download (`docs/future-plans/hosted-own-copy.md`, built 2026-12-03) copies the two databases into `own-copy-work/<random>/` in the vault's folder while it runs: room for one more copy of both databases per download running, removed when the download ends and at the next start that serves the vault. That folder is no part of the vault and of no snapshot.

**The hosted service's answers of 2026-12-03** (its statements as of that date; its container, proxy and uploader are not built yet, so these are the rules they will be built to):

- **The container's stop timeout is 120 seconds,** the most its container service allows. With the drain at 10, the last snapshot has about 110. A copy that runs over is cut off, and the next start takes `after_abrupt_stop` and removes the unfinished folder, which the service accepts. It asks for the time a large vault's copy takes once that can be measured (not measured yet).
- **A stored file the catalog names that is not on disk** should not fail a snapshot. The service asks MetaList to list it in `stored_files` as now, and also in a new manifest field `missing` (sorted, empty when none), with a line in the log; its uploader will raise an alarm on a `missing` that is not empty. **Built 2026-12-03** (the maintainer's yes that day; "As built" below).
- **The uploader removes a confirmed snapshot in this order:** the request file (if any), then `manifest.json`, then the rest, `manifest.json.partial` included; a file already gone counts as done. It never gives a folder of its own a snapshot's kind of name.
- **The restarting answer** (§2.3): while a vault's container is stopped or starting, the proxy answers every request with `503`, `Content-Type: application/json` and `{"restarting": true}`, until the vault answers `GET /api2/health` with 200. One addition: a browser navigation (`Sec-Fetch-Mode: navigate`) gets the service's own small "Restarting" page, which reloads itself. MetaList's page makes three kinds of navigation to its vault: opening or reloading the page, the lock screen, and the own-copy download's link (answered 2026-12-03). The download link gets the plain `503` whatever its headers, since a reload would send a one-use ticket the restart has thrown away (asked and agreed the same day).

**As built (2026-12-02):**

- **`METALIST_SNAPSHOT_DIR` is the vault's own snapshot area** (one process serves one vault) and is required on hosted: a full path to a folder that exists, or the start fails saying so. Elsewhere it is not read.
- **In a snapshot folder** the two databases keep their place in the vault's folder (`<vault>.metalist.db` and `files/catalog.db`), so the manifest's `files` and `stored_files` are all paths under the vault's folder. `VACUUM INTO` writes straight into the folder and needs no room in `TMPDIR`.
- **The manifest always has `request`:** the request's id for `on_request`, `null` otherwise. `stored_files` is sorted. A stored file the catalog names is listed whether or not it is on disk.
- **The manifest always has `missing`** (2026-12-03): the entries of `stored_files` that are not on disk, in the same order, `[]` when all are there. The snapshot is taken all the same, and the log says `snapshot.stored_files_missing` with how many (at ERROR). MetaList finds them with one listing of each folder of the store (256 at most), not one look per file, so a vault of many thousand files adds little to a snapshot on network storage (`BlobStore.absent`). The manifest's `format` stays 1: a field was added, none changed. Tried in a throwaway hosted vault: one stored file moved away, a requested snapshot named it under both keys and finished.
- **`manifest.json.partial` stays beside the manifest.** The manifest is written under that name, synced, and given its own by a hard link; MetaList removes nothing from a finished snapshot, so the first name stays, the same file under two names.
- **A start removes unfinished folders** (`delete_unfinished_snapshot_folders`, `app/db/snapshot_area.py`; the log says `snapshot.unfinished_deleted` with how many). Unfinished means: named as a snapshot is (`20261202T101500Z-3f9a1c2e`), a folder itself, and holding nothing named `manifest.json`. A folder with a `manifest.json.partial` and no manifest is unfinished. Everything else stays: finished snapshots, request files, and any file or folder with another name.
  - **Which start:** the one that serves the vault (`app/main.py`), after its own `after_abrupt_stop` snapshot and before the schedule runs. Not a command that only opens the vault (`server_runtime.py`): a server beside it may be writing a snapshot at that moment. Not the start that stops with status 4.
  - **With the uploader removing the same folder** (a confirmed snapshot whose manifest it removed first): a file or folder already gone is no error on MetaList's side.
  - **The gate:** `BKP001` (`app/startup_sanity.py`) refuses any other deletion in the two files that handle snapshots; the one exception is the vault's own `current-snapshot` note, which is not in the area.
  - **Tried for real 2026-12-02** in a throwaway hosted vault: a planted unfinished folder was gone after the start; the finished snapshot beside it and a folder with another name were untouched.
- **"Both at one instant"** is held by MetaList's one writer: the copies wait for the change running, hold the others off (a request's change, and the work beside the requests), and take well under a second each for a small vault. Saves made meanwhile wait and then go through.
- **`before_upgrade`:** the start that stops with status 4 prints the snapshot's id on a second line. It writes none when the snapshot `current-snapshot` names is still in the area and the vault is unchanged since, which is narrower than "a finished snapshot at that database version": an hourly snapshot from before the vault's last writes does not count. It copies the vault as it is, an interrupted storage change included (that is undone only by a start that serves).
- **A stored file a finished snapshot names stays** when the vault retires it (`blob_store.py`), also when it is retired while the snapshot is being written. Once the uploader has removed the snapshot it is a leftover no catalog row names, and the sweep at the next start deletes it (after its hour's grace).
- **`hourly`:** an hour counts as written when either database had a commit (SQLite's `data_version`, on connections kept open), which includes a view's saved scroll position. The schedule looks every 30 seconds, on a thread of its own.
- **At 6 finished snapshots** the log says `snapshot.hourly_stopped` once, and `snapshot.hourly_resumed` when the count falls. `GET /api2/health` on hosted has `"hourly_snapshots"`: `running`, `stopped`, or `failed` when the schedule's thread ended on an error (the log has it).
- **A request file whose name after `.request-` is not letters, digits and dashes** is passed over, said once in the log (`snapshot.request_ignored`).
- **Another process opening a served vault** (a second `metalist` command on it) would look like a start and could take a snapshot without holding the server's writer. Invariant 7 already forbids it.

## 5. Tests

- **Kill at random points** (SIGKILL) under scripted typing, saves, creates, moves and uploads. After restart: every acknowledged change present exactly once, nothing unacknowledged.
- **Duplicate delivery:** replay each request 1–3 times, in and out of order; state equals one delivery.
- **Host loss on the real hosted storage:** force-stop the machine mid-write (not just the process); every acknowledged change survives. This decides §2.2.
- **Takeover mid-save:** type in view A, take over from view B. B's work is never overwritten; A shows its unsent text.
- **Hidden-tab save:** type, then hide or close within 10 s; the save arrives, or the close was confirmed.
- **Typing during a save** (gap 3): the note stays dirty and the next autosave sends the rest.

## 6. Config values

| Name | Initial value |
|---|---|
| `NOTE_AUTOSAVE_DELAY_MS` | 10000 (decided 2026-10-31; first 2000) |
| `SAVE_RETRY_BACKOFF` | 1 s, 2 s, 5 s, then every 10 s |
| `NOT_SAVED_WARN_SECONDS` | 30 |
| `CHANGE_ID_RETENTION_DAYS` | 7 |
| `DRAIN_TIMEOUT_SECONDS` | below the container stop timeout; sized by measurement. Built as `METALIST_DRAIN_SECONDS`: how long the requests running get, 10 on hosted unless set; the snapshot's own time comes after it |
| `SNAPSHOT_ON_START_IF_MISSED` | on (always, on hosted; not a setting) |
| SQLite `synchronous` | `FULL` hosted; `NORMAL` self-hosted and personal |
| `METALIST_SNAPSHOT_DIR` | required on hosted (§4.1) |

## 7. Invariants

1. A write is acknowledged only after a durable commit, with its change ID, in one transaction. Nothing depends on a flush at shutdown.
2. Every stop is survivable as a SIGKILL; the graceful stop adds a snapshot and a faster restart, never safety.
3. Transport retries of a batch reuse its change ID. While its receipt is retained, that batch applies at most once. A standalone editor save retries with its original base revision.
4. "Saved" is shown only for acknowledged content; unsaved text is saved, retried, or shown as not saved, never silently dropped.
5. Nothing pending is stored on the device.
6. A view without the lock on a root can't write to it, and saving never claims a session or a lock.
7. Two server processes never write one database at the same time.
8. One editing pass is one undo step.

## 8. Left to you

- WAL on the hosted storage (§2.2), decided by the host-loss test.
- `DRAIN_TIMEOUT_SECONDS`, by measuring the largest vault's snapshot.
- ~~Where change IDs live (their own table, or with the undo records).~~ **Decided 2026-11-28: their own table** (§3.3).
- **Decided 2026-12-25.** Offline editing is out of scope on every device (§3.2).

## 9. Done when (client part, buildable now)

1. Notes autosave 10 s after typing stops and when the tab is hidden or closed; the 60-second idle save is gone. **Done 2026-11-27.**
2. Typing during a save is never marked saved (a test reproduces the race and passes).
3. A disconnected editor keeps the active draft through a restart and sends it on reconnect. Batches reuse the same change ID for transport retries. Standalone editor saves use their original base revision (§§3.2–3.3).
4. A slow save shows “Saving…”. On disconnect the editor keeps the typing and reports it as unsaved. Closing the page with unsaved work warns the user (§3.5).
5. One editing pass is one undo step. **Done 2026-11-28:** each pass has an ID (`ModeContext.editPassId`, new when edit mode starts, after a paste and after undo or redo), sent with each save as `editPass`. The server joins a save to the last undo step when that step is the same pass's save of the same note (`record_edit_pass_update`, `app/services/undo_state.py`). Saves made without an editor get a pass of their own.
6. Saves no longer send the session claim. **Done:** the claim went with multi-view editing (2026-11-14); nothing sends or reads `X-Metalist-Claim` now (checked 2026-11-28).
7. `docs/ui/state-handling.md` and `docs/ui/interaction-principles.md` describe the protocol.

## 10. Found when filed (2026-10-31)

Every code reference in §1 checked out: the 60-second idle save (`inactivity-events.js`, `CONTENT_INACTIVITY_THRESHOLD`), the logging-only `_handleVisibilityChange`, no `beforeunload` for notes (only drawings and two image services have one), `setDirty(false)` after the await (`content-actions.js`, lines 70 and 123), the undo step per save (`update_content.py`), `claimSession` (`api-client.js`), `synchronous=NORMAL` (`app/models/database.py:90`, `app/db/file_session.py`) and the shutdown hook that only stops shell runs (`app/main.py`, `stop_shell_runs`). One correction and what it means for §3.1:

- **Gap 3 is not live today.** Every save runs through `CommandGate.run` (the idle save as `autosave`), and while a command runs the keyboard and input handlers drop input (`keyboard-events.js` and `input-events.js` check `ModeContext.isLoading`; `docs/ui/command-gate.md`). So nothing can be typed during a save: no keystroke is wrongly marked saved. The code shape is still wrong, and the race becomes real as soon as typing is allowed during a save.
- **The 10-second autosave must not run through the CommandGate as it does today.** At the current 60 s a dropped keystroke is rare; at 10 s, a save would often start at a pause in writing and swallow the keys typed during its request, and the loading overlay could appear while typing (after `CONFIG.LOADING.SPINNER_DELAY`). The autosave has to let typing go on, which is what makes the gap 3 fix (clear "dirty" only when the acknowledged text equals the editor's) necessary.
- **Decided 2026-10-31: keep saves as they run today, for now.** Measured in a throwaway MetaList, a save takes 5–10 ms for short and medium notes and about 25 ms for a 600-line one, so a key pressed just as a save runs is very unlikely on a local MetaList. The delay went to 10 s alone (gap 1) as a trial; a letter lost on resuming typing after a pause is the sign to build the fix. **Revisit before the hosted launch,** where every save also crosses the network (a tenth of a second or more). The options then: (A) the autosave stays out of the CommandGate with its own one-save-in-flight rule, as drawings have, and every other command waits for it; (B, preferred 2026-10-31) the gate learns a background kind of command that keeps typing flowing, and a key or click during it waits instead of being dropped. Either needs the gap 3 fix. A user setting for the delay was considered and declined: it hands users a trade they can't see, and the default decides for nearly everyone anyway. **Built 2026-10-31 instead of A or B, for keys:** letters typed during an autosave are kept and typed in after it (`type-ahead-service.js`, the piece that keeps letters typed while a clicked note opens); Backspace, Enter, arrows and shortcuts are still dropped, so A or B is still the answer for those on the hosted launch.
- **Found 2026-10-31 (`docs/BUGS.md`):** text that arrives without a key press while a command runs (dictation, autocorrect, the emoji picker, a writing assistant) lands in the note, but the input handler ignores it as "busy" (`input-events.js`, `handleInput`: `preventDefault` on an `input` event does nothing, since it can't be cancelled), so it isn't marked dirty and the autosave skips it. Leaving the note still saves it (`reconcileContentBeforeSave` compares the editor with the last content it recorded). So the close warning and the save when hidden (§3.1, §3.5) must make the same comparison, not trust the dirty flag. **Fixed 2026-10-31:** after each save the editor is compared with what was sent, and the note stays changed if it holds more (`editorHoldsUnsentText`, `content-actions.js`); this is gap 3's fix for both save paths. **Found and fixed 2026-12-03 (`docs/BUGS.md`):** such text arriving while a command other than a save ran on the edited note (Move Note Down) was recorded as unchanged by the command's closing refresh, so leaving the note did not save it; the refresh now records it as a change.

Linked from `docs/ui/state-handling.md` and `docs/README.md`. Model checking this protocol is a future plan: `docs/future-plans/model-checking-protocols.md`.
