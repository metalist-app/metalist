# Known Bugs

## Hosted note expansion and search stalls (release check pending, 2026-12-22)

On hosted 0.38.0, a status poll overlapped a folder refresh, then on two more
occasions a write after expanding a note or changing search. Two SQLite opens
on EFS reproduced the long pause during WAL setup. Each database now serializes
connection setup. The folder list and signed-in workspace polls avoid opening
the notes database. Verify the released server with the actual page in test.
See [request timings and the controlled comparison](design/hosted-search-stall.md).

----

## Text dictated while an edited note was moved was reverted on leaving it (fixed 2026-12-03, found 2026-12-03)

A note being edited is moved with Cmd+Down, and text reaches its editor while the move runs
with no key press (dictation, autocorrect, the emoji picker, a writing assistant). MetaList
ignores input while a command runs, so nothing recorded the text (the entry of 2026-10-31
below). The move then ended as every command on an edited note does: its list refresh
returned the editor's text, and the command recorded that as the note's text
(`setCurrentContent`) without counting it as a change. From then on the editor and the
recorded text agreed, so Escape found nothing to save, and the refresh after it drew the note
as last saved: the text was gone with no notice. The 2026-10-31 entry said leaving the note
always saves such text; that held only while no command had refreshed the list in between.

Reached by: dictating, or accepting an autocorrection, while Move Note Up or Down, Indent,
Outdent or any other command that keeps the note in edit mode is running. A key pressed then
never reached the editor (keys are blocked at `keydown`), so plain typing was not affected.
Found with the built-in browser's typing tool, which inserts text without key presses.

Fix: the list refresh reads the edited note's text before it draws its answer and again
after (`actionRefreshAndMaybeSelect`, `ui-actions.js`). When the refresh left the text as it
was and it is not the recorded text, it becomes the recorded text and the note counts as
changed, as at a save (`recordTextEditorKeptThroughRefresh`, `content-actions.js`). A refresh
that drew other text for the note (an undo, a split) records nothing. One place covers every
command, since each ends with that refresh. Tests: `tests/unit/external_editor_save.test.mjs`
(the last four), and the `typing-after-move` browser suite, which holds the move's refresh,
inserts a letter and checks it is in the note after Escape and after a reload.

----

## A drawing over 1 MiB was written unencrypted to the temp folder while it was saved (fixed 2026-12-02, found 2026-12-02)

Saving a drawing (`PUT /files/{id}/content`) or its previews (`PUT /files/{id}/previews`)
sends the file as a form upload. The web framework (Starlette's `MultiPartParser`,
`spool_max_size`, 1 MiB) holds a form file larger than that in a temp file until the request
ends, and that file is not encrypted. The route then reads it whole into memory
(`read_attachment`, up to 100 MiB) and stores it encrypted, so the temp file is the only
place a password vault's content reaches the disk unencrypted. It is gone when the request
ends; a crash during the request could leave it. Every other new file streams straight into
its encrypted blob (`app/api/streaming_upload.py`).

Found while answering what a hosted process uses the temp directory for; the hosted service
was told to keep its temp directory off the vault's persistent storage.

Fix (the maintainer, 2026-12-02: "Yes, fix it"): the two routes read their form with
MetaList's own reader, as it arrives, into memory (`app/api/held_upload.py`, on
`streaming_upload.py`, which now takes a form of several files). The save holds no more
memory than before: the route already read the whole file into memory, and the temp file was
an extra copy on disk. The form is read before the route's transaction opens, as it was, so a
slow upload holds up nobody else's change. A file the route has no use for, or one sent
twice, is now refused (422) before it is held; before, it was parsed and ignored. No route
uses the framework's form parser any more, and a test fails if one declares a form field or
file again. The size limit's refusal of a request that doesn't say its size
(`UploadLimitMiddleware`) is now an HTTP 413 of its own, not an error the form parser turned
into one.

Tests: `tests/unit/test_held_upload.py`, which failed before the fix (a 3 MB drawing and its
previews saved while every way to make a temporary file fails the test, with and without a
password). Tried in a throwaway: a 3 MB drawing uploaded slowly and 2 MB previews saved and
came back the same, and the server had no file open outside its vault during the upload.

ShockHarness: no rule proposed. The shape is a web framework's default (a form file over a
size goes to a temp file), which only matters where files must never be on disk unencrypted;
a rule for it would be this project's, not a general one.

----

## Text dictated or autocorrected while a save ran was skipped by the autosave (fixed 2026-10-31, found 2026-10-31)

While any command runs (an autosave, opening a note), MetaList ignores input. Keys are
blocked at `keydown`, but text that arrives without a key press (dictation, autocorrect,
the emoji picker, a writing assistant) comes only as an `input` event, which can't be
cancelled: `handleInput` (`input-events.js`) calls `preventDefault`, which does nothing, and
returns. The text stays in the note but is not marked as a change, so the autosave doesn't
send it. It is not lost: leaving the note compares the editor with the last content it
recorded (`reconcileContentBeforeSave`) and saves it, and any later keystroke marks the note
changed again. Only closing the tab, or a crash, before either would lose it. Checked in a
throwaway MetaList (2026-10-31): text inserted during a held save stayed unsaved by the
autosave and was saved on Escape. (A first report the same day said it was lost on leaving;
that test reloaded the page while its own slowed-down save was still running.) The close
warning and save-when-hidden planned in `docs/ready-to-build/commit-and-shutdown-protocol.md`
must compare the editor with what was saved, not trust the dirty flag, or they would miss it.

Fix: after each save, the editor is compared with what the save sent (`editorHoldsUnsentText`,
`content-actions.js`); if it holds more, that becomes the observed content and the note
stays changed, so the next autosave, 10 s later, sends it. Tests:
`tests/unit/external_editor_save.test.mjs` (both save paths, and a tag-only save), which
failed before the fix; checked in a throwaway: the second autosave sent the text and a reload
without leaving the note kept it.

----

## After a backup restore, a background save can land on the lock page instead of the login screen (fixed 2026-10-30, found 2026-10-18)

Seen twice in the browser smoke (`core`, the encrypted-backup step), once under load and
once not; passes when rerun. The restore restarts the server. A background tab-state save
(the routine scroll-position save) that reaches the new server process gets 401; the
browser treats it as an expired session ("Forcing logout") and navigates to `/locked`,
while the restore flow expects the login panel. The check then waits 30 s for
`#login-panel[data-revealed="true"]`. Order of events in the disposable logs:
`restore` 200, `tab-state` connection refused during the restart, `tab-state` 401 right
after it, `Forcing logout`, navigate `/locked`.

On 2026-10-28 the `core` step was changed to send the restore from a page without the app,
which hid the flake, but the restore dialog had the same hole: while the open vault was
restored it paused the connection poll and lost-connection cards, but any other background
request answered "not logged in" (tab-state, reminders, link titles) still forced the
logout. Fix: the page lands where the dialog sends it, the login screen when the dialog is
closed. While this page restores the open vault (`restore-session-end.js`, set and cleared
with the dialog's restore transition), `Auth.forceLogout` leaves the page alone, as it does
during a password change; after a failed restore, or once the page has reloaded, a lost
session locks it as usual. Tests: `tests/unit/restore_logout.test.mjs` and the browser suite
`restore-session` (the real dialog, a faked restart, then a tab-state save answered 401),
which went to `/locked` before the fix.

----

## Pressing + on a proposal made it vanish instead of becoming a tag (fixed 2026-10-14)

Reported while trying Suggest Tags with AI: pressing `+` on a proposal removed it
from the row, but the tag never appeared in the tag bar (and the next save could
drop it). The server accepted it; the redraw then left the tag bar alone,
because it updates the tag bar only when its text still matches what it last
synced (so as not to overwrite typing), and that baseline was out of date:

- a click in the tag bar leaves a trailing space, compared as text, not tags;
- a save never moved the baseline to the saved tags;
- pressing `+`/`−` saved first only after a text edit, so tags typed in the tag
  bar stayed unsaved, and that save had never been imported in `mouse-events.js`
  (`+` after typing in the text threw and did nothing).

Fix: `syncTagBar` compares tags (`normalizeTagBarInput`); `markTagBarSaved`
(`tag-bar-service.js`) records the saved tags after a save or a server answer;
`+`/`−` and Suggest Tags with AI always call `actionSaveNote` (it skips when
nothing changed), now imported. Browser cases `acceptFromNoteMenuCase` and
`acceptFromTagBarCase` (`scripts/browser-ai-note-tag-regressions.mjs`) reproduced
it before the fix.

----

## Tag suggestions fail after deleting a tag's last note (fixed 2026-10-14)

Found by the Suggest Tags with AI browser test: after the only note carrying a
tag was deleted (or retagged), the tag bar's suggestions request failed with a
server error, so no suggestions showed. The search index keeps a tag's note set
once it is empty, and `list_explicit_tag_frequencies()`, `list_tag_frequencies()`
and the search bar's candidate list still listed the tag with no notes. Before 0.18.0 that only meant a stale suggestion; since "Why
suggested" (0.18.0), explaining it asserts the tag is on some note, which failed
the whole request.

Fix: those listings skip tags no note carries, as
`list_raw_tag_frequencies_by_casefold()` already did. Tests:
`test_a_tag_whose_last_note_is_gone_is_no_longer_listed`
(`tests/unit/test_search_index_casefold_tags.py`) and
`test_the_tag_bar_never_suggests_a_tag_whose_last_note_was_deleted`
(`tests/unit/test_note_tag_suggestions.py`); both failed before the fix.

----

## Grammarly corrections revert after a moment (fixed 2026-10-14, awaiting the reporter's check)

Reported by a user (Henry, Grammarly app for Windows with the Grammarly
extension in Chrome): clicking a Grammarly suggestion showed the correction
for an instant, then the note left edit mode without it.

Cause, from his console log: pressing the suggestion card logged "Mouse down
outside any note - exiting edit mode", then "Note not dirty, skipping save":
MetaList saved and left edit mode at the press, before Grammarly applied the
correction, and redrew the note without it. Leaving edit mode at the press
(instead of the completed click) arrived on 2026-05-19 (`a696f7fa`), which is
when it stopped working for him. The 2026-09-16 exception (`6275bf1b`)
recognised only `grammarly-extension` and `grammarly-desktop-integration`;
his card is in another element (Grammarly renames them between versions).

Fix: `isWritingAssistantInteraction` (`mouse-events.js`) recognises any
`grammarly-*` element or a host marked `data-grammarly-shadow-root`; browser
cases for `grammarly-popups` and a marked `div` host in
`scripts/browser-writing-assistant-regressions.mjs` (they reproduced the
revert before the fix). A press that does end editing now logs the pressed
elements, so if it recurs, his console log names the element.

Still to confirm: the reporter tries the release with the fix.

----

## Undo referential integrity regression (adapter removal)

When migrating usecases to call `app/services/note_store.py` directly (removing
the `app/services/store.py` adapter), certain undo sequences (delete or move
down) left the in-memory links in an invalid state, causing the UI to enter a
loading/unresponsive state. Stashing those changes (restoring the adapter)
returns stability.

Status: adapter kept; revisit later with link invariants and stepwise migration.

Suggested approach:
- Add `note_store.debug_validate_links()` checks after each apply_* in undo flows
  (move, delete, restore) to pinpoint inconsistencies early.
- Migrate one usecase at a time (e.g., update_content → delete → move) and test
  undo/redo sequences before removing the adapter entirely.

----

## Errors when moving notes

When moving notes up or down in the outline, it works fine 
for outermost layer (notes without parents),
but fails when moving child notes within parents.

1. Click into note A
2. Press shift-cmd-enter to create child A.A
3. Press cmd-enter to create sibling A.B
4. with A.B selected, press cmd-uparrow. This will cause server errors

----
