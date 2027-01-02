# To try before the next release

The maintainer tries behind-the-scenes work in one pass before a release rather than after
each change (agreed 2026-11-28). Every such change adds what to try here; the list empties
when the release ships. Automated tests already cover each item. This list is for the real
install: the user's own vault, a real Wi-Fi drop, a real update.

## Switching searches after a hosted restore

On a slow connection, scroll down and type or paste a quoted search that finds many long notes. Check that a single view request saves the search, returns to the top and brings back the first notes. Scroll to the last match and check the total. Compare fast and slow typing, then paste another search while the typing timer is pending. Record the time from the last input to the first results.

On a restored **test** vault, sign in with two views. Use several saved searches, nested folders and enough notes to scroll. Fold a note, scroll, and choose another search as the tree refreshes. Reload, expand a note and change the search again. Repeat while the second view polls. Both the expanded note and the next search should appear without a multi-second pause. Compare time to visible results on the first and later switches. Repeat with an edit in progress and switch back. Check the scroll position, the saved text in both views and the counts after the switch. For any request taking a second or more, match `request.busy` to `request.step` by request ID. See the [open incident](../design/hosted-search-stall.md).

For the [combined arrow request](../design/hosted-search-stall.md#ordinary-arrow-clicks-and-other-actions), compare a tagged note's first expansion after reload with four more expand/collapse pairs in the same search. Time each direction from press to visible change. Check for one `changes-view` per ordinary click and no follow-up tag, view or tree request caused by that click. The arrow and scroll position stay put. Undo once and check both views. Collapse while editing and verify the draft was saved first. Change a folder tag in the second view and check the counts after the first view catches up.

Switch between populated searches, then paste a match and a no-match. Only existing results going to zero fade for 300 ms. Check Reduce Motion, interrupt a fade, and close the quote on a search already shown. Compare the cold and restored Performance measures described in the [incident](../design/hosted-search-stall.md). Hide the editing browser tab while the note opens, then type and switch away. Check that the editor and pencil stay. Close it and check the other view for the final text and prompt removal of the pencil.

## Transfers longer than half an hour

Over HTTPS on a slow connection, or with the browser's network throttled, download a copy of a vault (or a stored file) large enough to take over 30 minutes. Expected: it arrives whole, and the copy restores. On the hosted service, import a folder that takes over 15 minutes. Expected: the wizard stays on "Importing…" with no error, then says what came in, once. The long import passed on the hosted service's test stack with 0.39.3 (its report, 2027-01-01: a 504 after 900 seconds, the page asked again with the same change ID, and exactly the folder's 600 notes came in). The long download passed there too (a copy of 161.9 MiB read over 38.5 minutes arrived complete); one read at about 28 KB a second was cut off by MetaList after 7 minutes, and the same speed then ran for 41 minutes.

## Saves that survive a bad connection (steps 1 and 2, checkpoint 6777a905)

`docs/ui/state-handling.md`, "A lost connection or a server restart".

1. **A drop while typing:**
   1. Open a note and type a few words.
   2. Turn Wi-Fi off, or quit MetaList.
   3. Type a few more words.

   Expected: the note stays open, typing goes on, the amber "Not saved, reconnecting…" card shows, and Escape leaves you in the note.
2. **The reconnect:** turn Wi-Fi back on, or start MetaList.

   Expected: "Reconnected" shows, the note is still open with the caret where it was, and a second tab shows every word.
3. **A restart with a password:** do the same with a vault that has a password, restarting MetaList while typing.

   Expected: the login screen immediately clears the reconnecting card and any connection dialog. Try a wrong password. Only the login error shows. After signing in, the page is as it was and the text is saved.
4. **A Lock still locks:** Lock from another tab or device while a note is open here.

   Expected: this tab goes to Session locked, as before.
5. **An update:** update MetaList while a note is open with unsaved typing.

   Expected: as in 2 (or 3 with a password).

## Change IDs (step 3, database version 22)

1. **The upgrade:** start the new MetaList on a real vault on a Mac and on Windows, with and without a password.

   Expected: it opens as usual, and the startup audit passes (database version 22).
2. **A shaky connection:** on a phone or laptop with a weak signal, add, move and delete notes.

   Expected: each change happens once. No note is doubled, and none goes missing.

## Revisions (step 4, database version 23)

1. **Two devices:**
   1. Open a note on the laptop and type.
   2. Close the laptop's lid for more than 3 minutes, so its edit lock lapses.
   3. Edit the same note on the phone, and leave it.
   4. Open the laptop.

   Expected: the laptop's typing isn't saved over the phone's. The laptop shows "Not saved: changed elsewhere" with Copy, and the note shows the phone's text.
2. **Everyday editing:** type, autosave, add tags, rename a tag, undo, and edit in a floating window and on the phone.

   Expected: nothing ever shows "Not saved: changed elsewhere".

## "Saving…" (step 5)

1. **A slow connection** (a hosted MetaList over a weak signal): type and leave a note.

   Expected: "Saving…" shows only when a save takes more than a second. On a fast connection it never shows.

## One undo step per editing pass (step 6)

1. **A long edit:** type in a note for a minute, pausing past 10 s a few times so it autosaves, switch to another app and back, then press Escape and ⌘Z.

   Expected: one ⌘Z takes back the whole pass.

## Phone, step 1: tap to edit, ☰ on the note

1. **On a real iPhone, from the home screen:**
   1. Tap a note: it opens for editing where you tapped, with its tags under it, and the keyboard doesn't push the note out of sight.
   2. Type, tap another note, then tap below the notes.

   Expected: the typing is saved each time.
2. **☰ while editing:** add a child, move the note up, delete a note (with references: the warning shows).
3. **A link in a note:** tapping it opens it; tapping beside it edits the note.

## Phone, step 2: ＋

1. **In a search** (say `journal`): tap ＋.

   Expected: a blank note at the top, ready to type in, tagged `journal`. It shows in the desktop's `journal` search.
2. **While editing a note:** tap ＋.

   Expected: that note is saved, and a new one opens at the top.

## Phone, step 3: the search bar

1. **Tags as text:** on an iPhone, type a search of two tags, then tap one.

   Expected: the whole tag is selected, and delete removes it. The same happens in a note's tag bar.
2. **Search contexts:** tap the icon left of the search, pick another context, and check the desktop.

   Expected: the desktop's own context doesn't change.

## Phone, step 4: the bar and the screens

1. **On an iPhone:** tap folders, then ▶; tap AI, then ◀; swipe both ways; tap a folder. Pinch to zoom in, then drag sideways: the page moves under the finger and the screen does not switch; pinch back out and swipe: it switches.

   Expected: each slide is smooth and goes the way the screens sit, and the notes come back where they were.
2. **Reduce Motion on** (Settings → Accessibility → Motion).

   Expected: the switches are instant.
3. **While editing:** tap folders.

   Expected: the note is saved and you leave it.
4. **Swiping on a wide table or code block:**

   Expected: it scrolls the table and doesn't switch screens.

## Phone, steps 5–7: answers, passwords, photos

1. **AI answers:** on an iPhone, tap an answer, then Save as Note.

   Expected: the note is at the top with your search's tags and `@ai`. Copy Response pastes into another app.
2. **Passwords:** tap the dots, then paste in another app.

   Expected: the password pastes. The eye shows the password until your next tap.
3. **Photos:** while editing, ☰ → Attach File… → Take Photo.

   Expected: the photo shows in the note.

## Dates follow your time zone

1. **Another zone:** set the computer (or phone) to a zone where it is already tomorrow or still yesterday, such as Pacific/Kiritimati or Pacific/Honolulu, and reload MetaList.

   Expected: Today, the date ranges and the day groups follow the new clock: a note added now is under Today.
2. **Export:** export the notes.

   Expected: the file's name and the time inside it are the new clock's.

## Vault time zone (2026-12-19)

1. **First open after updating:** open MetaList, then ☰ → Time Zone….

   Expected: the list is on your computer's zone, and no card asked anything.
2. **Another zone:** set the computer to another zone (such as Europe/Paris) and reload MetaList.

   Expected: a card at the bottom right says "This vault's time zone is" your zone, with "Switch to Europe/Paris" and ×. × takes it away, and a reload does not bring it back.
3. **A rule's day:** add a rule `inbox @created=` today's date ` => today-note` (Edit Tag Relationships…), add a note tagged `inbox`, and search `today-note`. Then ☰ → Time Zone…, choose a zone where the date is another one right now (`Pacific/Kiritimati` is a day ahead of the Americas for most of the day) → Save.

   Expected: the note is found before the change and gone after it, without a reload. Changing the zone back finds it again.
4. **A search's day (2026-12-20):** search `@created=` today's date, then ☰ → Time Zone…, choose a zone where the date is another one right now (`Pacific/Kiritimati`) → Save.

   Expected: the notes typed today are found before the change and gone after it, without a reload; `@created=` the other zone's date finds them. Changing the zone back finds them again.

## Tags written in an Obsidian note (2026-12-02)

1. **A vault with `#tags` in its text:** Import… → Obsidian vault, choose a vault whose notes say tags in their text (`Talked about the #budget`), split at paragraphs, import. Search for one of those tags.

   Expected: the search finds the paragraph that says the tag (the whole file's note when the file was kept whole), and its text still says `#budget`. A `#` in code, in a link or in a heading's marks made no tag. Exported as Markdown with tags shown, that paragraph says `#budget` once.

## Logseq import

1. **A real graph:** Import… → Logseq graph, choose a Logseq graph's folder, Write as Rich text, import. The third step is named Pages and asks "How should your pages come in?", with Write as alone.

   Expected: each page and journal day is a note with its blocks nested under it; links, block references and embeds lead to their notes; images show; folded blocks are folded; tags and properties are on their notes; `TODO` blocks are `@todo` tasks and `DONE` blocks `@done`. Nothing from the graph's `logseq/` folder comes in.

## Tag rules in a Markdown export

1. **A tag with a rule:** with a rule such as `jogging => exercise`, export a note tagged `jogging` as Markdown, tags on.

   Expected: the file ends with "MetaList tag rules" and that rule; rules about tags the note doesn't have aren't there; the Done screen says "and 1 tag rule".

## Files in an HTML export

1. **A note with a PDF:** note menu → Export ▸ Note as HTML…; the dialog says `Include 1 File` with its size, ticked. Export, open the file in a browser, press the PDF's card.

   Expected: the browser saves the PDF under its own name, and it opens. Exported again with the box unticked, the card only names the file.
2. **A note with a diagram** (one MetaList has drawn): Export ▸ Note as HTML…; the dialog says `Include 1 File`. Export, open the file, rest the pointer on the diagram's picture, then press it.

   Expected: the tooltip says `Save <name>.excalidraw`, and pressing saves the scene file, which opens in Excalidraw. Unticked, the picture is there and nothing is saved by pressing it.

## A large drawing saves (2026-12-02)

1. **A drawing with a photo in it:** add a drawing to a note, paste or drop a photo of a few megabytes into it, wait for `Saved`, press Done, then reload the page.

   Expected: the note shows the drawing with the photo, and opening it again shows the same. (The save is read into memory with no temporary file, `docs/BUGS.md`; the automatic tests hold that part.)

## Convert to Note

1. **A text file among other text:** make a note with a line of text, drop a `.txt` file into it as a File, add another line, leave edit mode. Right-click the card's name → Convert to Note.

   Expected: the menu starts with Rename File… and Convert to Note; the file's text stands where the card was, between the two lines; the note's tags are unchanged. Undo puts the card back.
2. **A Markdown file alone in its note:** drop a `.md` file on the list as a File, click Open on its card, then Convert to Note in the viewer.

   Expected: the viewer closes and the note shows the file drawn as Markdown, tagged `@markdown`. Undo puts the card back and removes the tag.
3. **Any other file's card** (a PDF, a `.csv`): right-click it.

   Expected: Rename File… and no Convert to Note.

## Links in an HTML export

1. **A link inside the export:** export as HTML a note whose child links to another of its children, one far down and inside a collapsed note. Open the file and press the link.

   Expected: the collapsed note opens and the linked note comes into sight. A link to a note that was not exported is plain text.

## Tags and linked notes in an HTML export (2026-12-03)

1. **A tagged note that links out:** tag a note `travel jogging:miles=3`, give it a second line and a child with no tag, and write in it a link to a root note elsewhere (tagged `lodging`, with a child). Note menu → Export ▸ Note as HTML….

   Expected: the dialog has `Include 1 Referenced Note` (unticked) and `Include Tags` (ticked). Exported as offered and opened in a browser: `travel jogging:miles=3` follows the note's first line in small grey text, the child shows no tag, and the link is plain text.
2. **The same, with the linked note:** export again with `Include 1 Referenced Note` ticked and open the file.

   Expected: under a rule and a `Referenced Notes:` heading at the end, the linked note with `lodging` after its first line and its child under it; pressing the link in the first note brings it into sight.
3. **Print ▸ Note…** on the same note.

   Expected: `Include Tags` (ticked) and no linked notes box; the printed page shows the tags, and none when the box is unticked.

## A replaced hosted process stops writing (2026-12-03; tried in a hosted throwaway)

1. **With the hosted service's control plane:** start a vault, then start its replacement the way the control plane does (it writes the next number into `.claim-generation`), and make a change in a page still open on the old process.

   Expected: the old process logs `vault.claim_lost` and exits 5, the control plane doesn't restart it, the change reaches the new process, and nothing the old process didn't commit before is in the vault.

   Then the same with the old process cut off from its storage during a save, and given it back once the new process serves (`metalist-hosted` did this on 2026-12-27 with 0.39.1). Expected: the old process answers nothing for that save and exits 5, and every save the new process confirmed is there after it is killed and started again.

   Then the same with no page open and nothing changed. Expected: the old process logs `vault.claim_lost` and exits 5 within 30 seconds, and the new one serves right after.

## A served hosted vault is locked (2026-12-24; tried on simulated network storage, not on EFS)

With the hosted service, on its test environment and real EFS, before any customer's vault runs it
([why](../design/hosted-search-stall.md#why-an-open-and-a-save-can-wait-on-each-other-and-the-index-in-memory)):

1. **An hour of ordinary use** with two views: sign in, search, edit, expand and collapse.

   Expected: no request over a second, and no `-shm` file beside the vault's databases while the server runs.
2. **A machine that vanishes:** cut one off from the storage without stopping its server, then start the replacement as the control plane does.

   Expected: the replacement logs `vault.lock_waiting`, then `vault.lock_taken` with the seconds, and has the last acknowledged save. Write the seconds down: that is how long EFS keeps the lock. The first machine, reached again, saves nothing and ends with 5.
3. **A lock the storage took away** (2026-12-29), if a way is found to make one lapse on EFS: use the vault again afterwards.

   Expected: at the first storage error the server logs `vault.lock_lost` within a few seconds and exits with 1, the control plane starts it again, and the page then saves the change it kept.
4. **A deploy, and a password change** on that vault.

   Expected: the new process doesn't wait. After the password change `sqlite3 <the notes database> "select 1 from sqlite_master"` run beside the server still says "database is locked".

## Post-quantum key exchange (2026-12-03)

1. **An install that can't:** on a Python 3.14 build without the required TLS group, start MetaList with a vault shared on the network.

   Expected: at start, one line saying connections from other computers aren't protected against a future quantum computer, naming the OpenSSL version and ending with `uv tool install --managed-python --python 3.14 --force metalist`. Version Info shows `OpenSSL` and `Post-quantum key exchange: No. To fix it, …`. AI Agent Settings, Keys, says "Sent without post-quantum key exchange on this install." A vault that isn't shared prints no line.
2. **The fix:** `uv tool install --managed-python --python 3.14 --force metalist`, then start it again.

   Expected: no startup line; Version Info says `Yes`; no line in AI Agent Settings.

## A phone trusts MetaList once (2026-12-03)
1. Start MetaList with a vault shared. The start says it made MetaList's root certificate.
2. On an iPhone on the same Wi-Fi, open `http://<computer>.local:<the vault's HTTP port>/metalist-root.cer` in Safari: it offers a configuration profile. Install it (Settings → General → VPN & Device Management) and turn on "MetaList on <computer>" in Settings → General → About → Certificate Trust Settings.
3. Open `https://<computer>.local:<HTTPS port>`: no warning. The number address works too.
4. Restart the vaults on another network, or after a new address from the router: still no warning, and nothing installed again.

## The step between levels on a phone (2026-12-04, fixed the same day)
On an iPhone, in a note nested five or six levels deep (a journal):
1. Each level sits 12px right of its parent, and the deepest one's text is still readable, not a few letters wide.
2. Pinch and spread two fingers on the notes: Safari zooms the page; the step between levels never changes.
3. On a phone that had pinched the levels flush left before: open MetaList; every level is 12px right of its parent again.

## The hosted profile (before the hosted service launches, not for a personal release)

1. **A hosted vault in a browser:** start one from an empty folder: first `mkdir -p <folder>/namespaces/default && echo 1 > <folder>/namespaces/default/.claim-generation` (the control plane's claim file), then `METALIST_DEPLOYMENT=hosted METALIST_NOTE_LIMIT=10 METALIST_FILE_BYTES_LIMIT=1048576 METALIST_DATA_DIRECTORY=<folder> METALIST_SNAPSHOT_DIR=<another folder that exists> METALIST_VAULT_ACCESS=full METALIST_ACCOUNT_URL=https://example.com/account METALIST_CLAIM_GENERATION=1 metalist --vault default --port <port>`, and open it. (Without the two limits, the snapshot folder, `METALIST_VAULT_ACCESS`, `METALIST_ACCOUNT_URL` or `METALIST_CLAIM_GENERATION` it must refuse to start and say which is missing; without the claim file, or with it naming another number, it exits 5 and creates nothing.)

   Expected: no notes, only the MetaList logo with "Create your vault's password…", New password, Confirm password and Create Password. Two different passwords, or a weak one, are refused under the button. A good one opens the empty vault at once, signed in.
2. **Then on that vault:** Log Out…, sign in, Change Password….

   Expected: each works; in the browser's network panel the requests go to `/login/key` and `/password/…/key` and hold long hexadecimal values, never the password. A weak new password is refused by the page.
3. **On a real phone:** sign in to that vault.

   Expected: the wait after pressing Log In is short enough to live with (it is the key being derived on the phone). Not measured yet.
4. **Remove Password and the vault commands on that vault:** open the command palette (≡) and type "password", then "vault".

   Expected: Remove Password… is not offered and Change Password… is; no Open/Switch Vault…, Create Vault…, Rename Current Vault…, Delete Vault… or Manage Vault Ports….
4a. **The idle timeout on that vault** (2026-12-02): open Session Idle Timeout… from the command palette.

   Expected: it shows 1440 minutes, not disabled. Turned off and saved, it stays off after the server restarts. On MetaList on your own computer a new vault shows it disabled.
4b. **A session that times out** (2026-12-27, `docs/ui/state-handling.md`, "A session that ends"): set the timeout to 1 minute. Leave one tab untouched. In another, type into a note and turn Wi-Fi off before it saves. After two minutes turn Wi-Fi on. Then once more with the computer put to sleep right after typing.

   Expected: the untouched tab goes to Session locked by itself. The other shows the login screen; after signing in, the text is saved, the note is still open with the caret where it was, and the other notes are back.

   Passed on the hosted service's test stack with 0.39.3 (its report, 2027-01-01): the untouched tab, and the text typed offline. A computer that really slept is still to try; with the browser paused for 80 seconds instead, the text was saved.
4c. **Photos imported into a hosted vault, and a vault of 50,000 notes opened** (2027-01-01; measured on a Mac only): with the container's 1 GiB, import a folder of phone photos of 12 and 24 megapixels with Compress at 3840 pixels, into an empty vault and into one of 20,000 notes; then open a vault of 50,000 long notes with a 64 MiB and a 256 MiB database cache.

   Expected: the process never restarts; the photos come in compressed; the import's memory stays within about 300 MiB of what the vault held before it.
5. **The limits on that vault** (10 notes, 1 MB of files): add notes until there are 8, reload; add two more, reload; press Enter for an eleventh; drop a file over 1 MB; open Storage… from the menu.

   Expected: at 8 notes a card says 80% of the room for notes is used, with a Storage… button, and it doesn't show again on the next reload; at 10 a card says 95%; the eleventh note and the large file are each refused in a calm card that says how much was needed and how much room is left; Storage… shows "10 of 10 notes" and the files figure. Deleting a note, editing and Undo all still work. Replace Password in Password Audit still works at 10 of 10 notes, and leaves 11.
6. **The encrypted hop** (a certificate and `--https-port` added to the start, with `METALIST_SSL_CERTFILE`, `METALIST_SSL_KEYFILE` and `METALIST_FORWARDED_ALLOW_IPS=<the proxy's range>`): ask `/api2/health` over plain HTTP at the machine's network address, then over HTTPS; send six wrong sign-ins through the HTTPS port with `X-Forwarded-For: 203.0.113.9`, then one with `203.0.113.10`.

   Expected: plain HTTP answers on `127.0.0.1` only; HTTPS answers; the sixth sign-in for `.9` says too many attempts, and the one for `.10` is only told its password is wrong.
7. **Many links at once on that vault:** paste a note with about 100 different web addresses.

   Expected: the first 60 or so get their titles and icons within the first minute, and the rest follow in the next; nothing is lost.
8. **A database upgrade on hosted** (when the release raises the database version): stop a hosted vault made by the release before, start it with this release and no `METALIST_UPGRADE_SNAPSHOT_CONFIRMED`, then with `METALIST_UPGRADE_SNAPSHOT_CONFIRMED=<the vault's database version, which the first start says>`, and sign in.

   Expected: the first start stops with exit status 4 and one line saying the vault's database version and the variable it needs, and the vault's database file is unchanged; the second starts, the sign-in opens the vault, and the vault's folder has no `backups` folder.

9. **Snapshots on that vault** (2026-12-02; tried in a throwaway vault, not in a container): with the vault running, make an empty file `.request-try-1` in the snapshot folder and wait 30 seconds; stop the server with its stop signal (Ctrl-C, or `kill <pid>`); start it again; kill it (`kill -9 <pid>`); start it again.

   Expected: a folder appears for the request, holding the two databases and a `manifest.json` whose `reason` is `on_request` and `request` is `try-1`; the stop adds one whose reason is `graceful_stop`; the start after it adds none; the start after the kill adds one whose reason is `after_abrupt_stop`. `/api2/health` says `"hourly_snapshots": "running"`. No finished snapshot is ever changed or removed by MetaList.

   Then, with the server stopped: in the snapshot folder make a folder named like the others (for example `20260101T000000Z-00000000`) holding any file and no `manifest.json`, and a folder `kept` holding any file; start the server.

   Expected: the first folder is gone and the log says `snapshot.unfinished_deleted count=1`; `kept` and every finished snapshot are as they were.
9a. **Your own copy on that vault** (2026-12-03; tried in a throwaway vault with the link fetched directly, not saved by a browser): attach a few files to notes; open the menu and choose Download Your Own Copy…; press Download. Then on a MetaList on your own computer: Restore from Backup…, Choose File…, that file.

   Expected: the dialog says about how large the copy is and that it opens only with your password; the browser saves `<vault>-<time>.metalist-backup.tar.gz`, about that size. After the restore the vault asks for the hosted vault's password, and every note and file is there. The hosted vault's folder has no `own-copy-work` folder left, and nothing new is in the snapshot folder. The archive's last member is `manifest.json` (`tar -tzf <file> | tail -1`), and the download starts at once however large the files are.

   Then in the hosted vault's menu set Remind Me to Keep My Own Copy to Daily on a vault that never downloaded one, and hover over that row.

   Expected: a tooltip explains it; a card at the bottom right says "You haven't downloaded your own copy of this vault yet." with Download a copy and ×. Download a copy opens the same dialog; once the download starts the card goes, and it stays away after a reload. A download cancelled in the browser partway through does not count: after a reload the card is back.
9b. **That vault read-only** (2026-12-03; tried in a throwaway vault in the built-in browser, not on a real phone): stop it and start it again with `METALIST_VAULT_ACCESS=read-only`. Sign in. Click in a note's text; press Enter; drag a note; drop a file on the page; right-click a note; open the menu; fold and unfold a note; search; press Subscribe, then Download Your Own Copy… on the card; press ×, then click in a note's text. Then stop it and start it with `METALIST_VAULT_ACCESS=full`.

   Expected: a card at the bottom right, on one line, says "This vault is read-only." with Subscribe, Download Your Own Copy… and ×. No editor opens, no note is added, the note doesn't move and the file isn't taken. The note's menu has Copy Note, Focus, Export, Print and the timestamps, and nothing that changes it; the menu has no Import…, Attach File…, Insert …, Trim Unused Files… or Delete Notes…. Open Reminders shows the list of reminders with its search and filter, with no form and no buttons on a row; Edit Tag Relationships… shows the tags and their rules with nothing to add, edit or remove. No reminder card shows, and no notice offers Trim Unused Files…. Folding and search work. Subscribe opens the account address in a new tab; Download Your Own Copy… opens its dialog and the download works. × hides the card, and the click in a note's text brings it back. Back on `full`, the card is gone, every note is as it was, and a note can be edited. At phone width the card fits the screen and the ＋ is dimmed.
9b2. **That vault restarted with the other access while its page stays open** (2026-12-03; tried in a throwaway vault in the built-in browser, the vault restarted by hand; not through a real Subscribe, and not on a real phone). With the vault on `full`, a reminder due and a note open for editing with a few words typed: stop the vault, start it with `METALIST_VAULT_ACCESS=read-only`, and type the password on the login screen that comes over the page. Then, without reloading: stop it, start it with `METALIST_VAULT_ACCESS=full`, type the password, and edit a note.

   Expected, read-only: the note leaves edit mode and shows as last saved; a lasting card says "Not saved: this vault is read-only" with Copy, which copies the words typed; the read-only card shows; the reminder's card and any trim notice are gone; no red error covers the login screen. Expected, back on `full`: the read-only card goes as soon as the login screen shows; after the password the reminder's card is back, and the edit is saved (it is still there after a reload).
9c. **A closed account's copy** (2026-12-03; tried with the files copied by hand, not from the service's storage): stop that vault (it leaves a snapshot in the snapshot folder), then run `metalist-pack-snapshot --snapshot <the snapshot's folder> --stored-files <the vault's folder> --name`, and the same without `--name`, sending its output to a file of that name. Restore that file on a MetaList on your own computer (Restore from Backup…, Choose File…).

   Expected: the name is `<vault>-<date>-<time>-000000.metalist-backup.tar.gz`; the command ends with status 0 and leaves both folders as they were; the restored vault asks for the hosted vault's password and has every note and file. With a stored file moved out of the vault's folder first, it ends with status 3, says how many files are not there, and writes nothing.

9e. **A backup of a vault that lost a file** (2026-12-03; checked by unit tests only): in a throwaway personal vault, attach a picture to a note, quit MetaList, delete the newest `.mlb` from the vault's `files/blobs/` folder, start it and choose Back Up Now….

   Expected: the backup is made; under the result's table, "<vault> is missing 1 file. This backup was made without it." Restoring that backup first says "This copy is missing 1 file."
9f. **Packing a snapshot with a file gone since** (with the hosted service): delete one stored file under `--stored-files` that the snapshot does not list as `missing`, then pack it.

   Expected: status 0, one `missing stored file: files/blobs/…` line on standard error, and the archive restores after saying it lacks 1 file.
9d. **A copy that lacks a lost file** (2026-12-03; tried in a throwaway personal vault with the copy made by a script, not by the hosted service): on the hosted vault, attach a picture to one note and a text file to another; stop it, delete the picture's stored file from the vault's `files/blobs/` folder (the newest `.mlb` after attaching it last), start it and choose Download Your Own Copy…. Restore that file on a MetaList on your own computer (Restore from Backup…, Choose File…, Continue).

   Expected: the download works and the vault's log has `own_copy.stored_files_missing count=1`; the restore's confirmation shows "This copy is missing 1 file." above Restore Backup; after it, the picture's note shows "⚠ Missing reference: …" where the picture was, the text file opens, and Back Up Now makes a backup. The same for `metalist-pack-snapshot` on a snapshot taken after the file was deleted: status 0, and its archive restores the same way.
10. **Still to try where the hosted service runs** (not possible on this computer): a real Subscribe from a read-only vault's card, to see the open tab takes edits again once the service has restarted the vault (9b2, restarted by hand here); `metalist-pack-snapshot` on a snapshot the service put back from its own storage; a multi-gigabyte vault's own copy through the service's real proxy (since 2026-12-03 it sends from the first byte, once the two databases are copied; tried here with 723 MB of files, not with a large notes database); a stop of the real container with a large vault, to see the last snapshot finishes before the container is killed (`METALIST_DRAIN_SECONDS` against the container's stop timeout, 120 seconds by the hosted service's answer of 2026-12-03, which also asks for the measured time); losing the host in the middle of a save, to see every acknowledged save is there (`synchronous=FULL` on the service's storage); that the service's real proxy answers `503` with `{"restarting": true}` while a vault's container is stopped or starting, and that a page with a note open then shows "Not saved, reconnecting…" and sends the typing once the vault is back (tried 2026-12-02 behind a stand-in proxy only).

## A person's own server (the `self-hosted` profile; before anyone is pointed at self-hosting)

Built 2026-12-02 and tried then on a throwaway vault in the built-in browser; not tried in a container or behind a real proxy.

1. **A new vault on a server:** start one from an empty folder with its own ports (`METALIST_DEPLOYMENT=self-hosted METALIST_DATA_DIRECTORY=<folder> METALIST_ALLOWED_HOSTS=127.0.0.1 metalist --vault try --port 8600 --https-port 8601 --share`) and open `http://127.0.0.1:8600`.

   Expected: the start prints `Vault try has no password yet. Setup code to create it: …` and the file it names holds the same code. The page shows New password, Confirm password, Setup code and Create Password, and nothing of the vault. Create Password without a code, then with a wrong one, is refused in words under the button. With the right code (typed in lower case, with spaces for the dashes) the vault opens, and `setup-code.txt` is gone.
2. **Then on that vault:** open the command palette (≡) and type "password", then open Manage Vault Ports…, then Log Out….

   Expected: there is no Remove Password. Manage Vault Ports shows the vault Shared. The sign-in screen names the vault and offers no list of vaults.
3. **Start it again without `--share`, and once with `--enable-shell`.**

   Expected: without `--share` it prints no setup code, still listens beyond this computer, and shows the plain sign-in form. With `--enable-shell` it does not start, and says `@shell` runs only on a person's own computer.
4. **Every vault at once:** on a server folder holding two vaults, one with a password and one without, run `metalist` with no arguments (each vault on ports of its own).

   Expected: under the table of vaults, one line with the setup code of the vault that has no password. Not tried yet: the unit test covers the line, not a real start.

## A folder of text files

1. **`.txt` files alone:** Import… → Any folder, choose a folder holding only `.txt` files (a few paragraphs each), go on to the screen "How should your text files come in?", import with what is chosen.

   Expected: the screen asks Split each file and Write as, and nothing about Markdown files; each file is a note with its paragraphs as notes under it.

## The AI reads the whole view

1. **A large view:** in All Notes (or a big search), ask the AI "Which of my notes mention <something only a few notes mention, in different words>?".

   Expected: it names every such note, and never says it skipped notes for lack of room.
2. **Tagging:** ask "suggest tags for these notes".

   Expected: one card asks Existing / New / Both (your last answer chosen) and Tag all N; no "Use first … only". Ask "suggest new tags for these" and it asks nothing.
3. **File text:** with Send file text off (AI Agent Settings, Privacy), ask about what's inside a PDF in a note.

   Expected: the AI says it can't see file text and points to the switch. Turn it on (the notice under it shows), ask again: it answers from the PDF.
4. **The warning:** in a view with more than 1 MB of text, ask the AI a question about the notes.

   Expected: "This is a very large request. It will send about N MB of text to …" with Go Ahead and Cancel; Cancel sends nothing. Untick the setting (Reading tab) and it doesn't ask.

## Restore from Backup restarts by itself (Windows too)

1. **On a Windows computer with MetaList installed:** Back Up Now, then Restore from Backup… and pick that backup.

   Expected: "Restore Complete", then the page comes back by itself within a few seconds. No "MetaList can't reach its server", and nothing to start by hand.

## The phone after a restart, and the red error's Close (2026-12-04)

1. **Restart with the phone open:** open a vault that has a password on the iPhone, switch to another app, restart that vault on the computer, then switch back to Safari.

   Expected: the login screen, with no red error and no bottom bar under it; the password logs in and the page is as it was.
2. **Close on a red error:** when a red error shows (anywhere, on any device), press Close.

   Expected: the red bar goes; messages float at the top again; Export Problem Reports… still lists that error.
3. **The search bar on the iPhone:** scroll down a long list of notes, with and without the keyboard up.

   Expected: the search bar stays at the very top of the screen the whole way.
4. **☰ on the phone:** with no note edited, ☰ shows Undo and Redo, the sort order and the other view options; editing a note, it shows Undo and Redo, the note's actions, Lock and Sign Out. Delete a note with ☰, then ☰ → Undo.

   Expected: the note comes back; Redo deletes it again.
5. **One tap opens a note on the iPhone:** with no note edited, tap ten different notes once each, waiting for each.

   Expected: each opens for editing on the first tap, with the keyboard; scrolling by dragging a note opens nothing.
6. **☰ while editing on the iPhone:** tap a note that has one above it, then ☰.

   Expected: the keyboard stays and the menu opens on top of it, with Indent; nothing on the page moves. Move Down and Move Up swap the note with its neighbour and nothing else moves; Indent moves it under the one above, it stays edited and the keyboard stays; ☰ → Outdent moves it back.
7. **The bar on the keyboard (iPhone):** tap a note high on the screen, then one near the bottom; type a few new lines at the end of a long note; then type in the search, and in the AI chat box.

   Expected: in a note and the search the bar sits right on top of the keyboard and the line typed on is just above it, never behind it; the note high on the screen does not move; in the AI chat box the bar stays behind the keyboard; when the keyboard goes, the bar is back at the bottom.

## Problem reports name every command (2026-12-05)

`docs/ready-to-build/error-reports.md`, question 7.

1. **A report after the newer commands:** on the desktop, right-click a note that has one above it → Move → Move Up, open a floating window and close it, then ⌘/ → Collapse All Root Notes (Current View); then ⌘/ → Report a Problem… and open the file it makes.

   Expected: the report's commands name `contextMenu.note.move_up`, the floating window's commands and `commandPalette.collapseAll`; none reads `unlisted`.

## The tag column in the list is gone (2026-12-05)

1. **A vault that had it on:** update a vault where Show Tags in List was on (Dad's), and open it.

   Expected: it opens with no error; notes show no grey tags on the right, in every theme and skin; ⌘/ offers no Tags in List, and Note Layout & Appearance has no Tag style. Editing a note still shows its tags in the tag bar.

## Pasting under a search that leaves the note out (2026-12-05)

`docs/ui/search-semantics.md`, Pasting Under a Search.

1. **An excluded tag comes off:** copy a note tagged `foo`, search `-foo`, and paste it at the top (⌘V with no note edited).

   Expected: the note shows at the top, being edited, without `foo`; its other tags stay.
2. **Excluded text refuses the paste:** copy a note whose text says "foo bar baz", search `-"foo"`, and paste it at the top.

   Expected: at once (no spinning), a card "That could not be used: the note matches -"foo", which this search leaves out. …"; no note is added, not even an empty one.

## Selecting from the edge of an edited note (2026-12-05)

`docs/ui/interaction-principles.md`, "Click into a note".

1. **Firefox, a three-line note being edited (abc / def / ghi):** with the caret after `ghi`, click just inside the note's left border beside `abc`; then click at the end of `def` and drag left until just inside the border.

   Expected: the first click puts the caret at `|abc`; the drag selects `def`. The text never moves when the note is edited.

2. **Firefox, the same three lines in a child note (the note above it not edited):** edit the child, click 3–4 px left of the `a` of `abc`; then press there and drag right across `abc`.

   Expected: the click puts the caret at `|abc`; the drag selects `abc`, not the lines below.

## @secret (2026-12-06)

`docs/ui/content-formatting.md`, `@secret`.

1. **A note `PIN 4821` / `Locker 1192` tagged `@secret`, and a note `Alarm ((7731)) and gate ((0420)).` tagged `((@secret))`:** look at both, press each eye, then press a key or click elsewhere; click into the first note.

   Expected: the text is blurred, each with a faint eye right after it; an eye shows only its own text, sharp, without anything moving, until the key or click; editing shows the text plainly, with no eye. Ask the AI chat about the PIN: it cannot see either note.

## AI chat header (2026-12-06)

`docs/ui/ai-chat.md`, the header.

1. **The AI chat open:** look at its header; then ≡ ▸ Show AI Developer Tools, and back with Hide AI Developer Tools.

   Expected: only ↺ (Clear chat), ⚙ (AI settings) and × by default, and no diagnostic panels even if the eye was left on; with the tools on, the eye, ⇩ and ☷ appear before them (and $ in development), and the diagnostics come back if the eye is on; hidden again, the three only. What you were reading in the chat stays still.

## New vault defaults (2026-12-06)

1. **A new vault:** drag a note; open ≡ ▸ Visual Cues…; open the AI chat.

   Expected: only the direction cursor while dragging (no ghost outline, no grey drop line), the window showing Direction cursor alone ticked; the chat header shows ↺ ⚙ × only.

## Add Style icons (2026-12-06)

`docs/ui/tag-bar.md`, Add Style Context Menu.

1. **Editing a note:** right-click its text; hover Add Style, then Insert.

   Expected: Add Style shows a paintbrush, and its styles have no icons, their names lined up at the left; Insert ▸ LaTeX shows a Σ.

## Enlarged pictures while editing (2026-12-06)

`docs/ui/content-formatting.md`, image sizes.

1. **A picture almost as wide as the note:** point at it and press ⌘+ twice; click into the note; press ⌘+ again with the pointer on it; press Escape.

   Expected: it stops at the note's width, and is the same width editing as outside edit mode at every step.

## The same file twice (2026-12-07)

`docs/design/file-storage.md` §15.

1. **Drop a PDF on a note; drop the same PDF, renamed, on another note;** rename one card with Rename File….

   Expected: the second card shows the first name; renaming one renames both. ~/MetaList/logs has a `files.stored_copies` line after the next start, with how many older copies the vault holds.

## Replace Text (2026-12-07)

`docs/ui/command-palette.md`, Replace Text (Current View)….

1. **Notes reading `Cappucino at the café`, `one cappucino`, `CAPPUCINO beans, see https://cappucino.example`, the last tagged `beans`:** search `beans`; press ⌘F and type `cappucino`; right-click the space beside the notes, Replace Text Everywhere…; type `cappuccino`; press Enter; clear the search.

   Expected: Find already holds `cappucino`; the button says Replace 3 in 3 Notes although the search shows one; the notes read `Cappuccino`, `cappuccino`, `CAPPUCCINO`, the address unchanged; "Replaced cappucino in 3 notes." floats.

2. **Press ⌘Z, then ⇧⌘Z.**

   Expected: all three notes go back at once, then change again at once.

## Busy pointer (2026-12-07)

`docs/ui/controls.md`, Busy pointer.

1. **Back Up Now…, then Back Up Now; keep the pointer still over the list, then move it below the last note or beside the notes.**

   Expected: once the page dims, the pointer is the busy one wherever it is, and the arrow again once the backup's result shows.

## Suggest Tags with AI: which tags (2026-12-07)

`docs/ui/tag-bar.md`, Suggest Tags with AI (one note).

1. **Editing a note with no children:** right-click its text, Suggest Tags with AI.

   Expected: Existing Tags Only, New Tags Only, Existing and New Tags. Existing Tags Only proposes only tags you already use; New Tags Only only new ones (marked new).

2. **Editing a note with children, from the tag bar past the tags:** Suggest Tags with AI, then New Tags Only, with Children; type in the tag bar while it asks.

   Expected: six choices, a line between the two groups; what you type stays in the tag bar; the children get robot counts.

## No AI set up (2026-12-07)

`docs/ui/ai-chat.md`, No AI set up.

1. **A vault without an AI key (a new one, or remove the key in AI Agent Settings):** open the AI chat.

   Expected: "No AI is set up." and Set Up AI… just above the message box; Set Up AI… opens AI Agent Settings on Keys.

2. **Save a key there and close the dialog.**

   Expected: the line is gone and the chat is ready.

## Something went wrong (2026-12-07)

`docs/ui/floating-messages.md`, Something went wrong. An unexpected error can't be made on purpose from the menu; check it the next time one happens, or ask for a throwaway that raises one.

1. **When an unexpected error happens:** read the card in the upper right.

   Expected: "Something went wrong." and "Reloading MetaList usually fixes it.", Reload, Report…, Details ▸ and ×; no code showing until Details ▸; nothing on the page moved.

2. **While editing a note, press Reload.**

   Expected: no "Leave site?" question; after the reload the note has what you typed.

## MetaList to MetaList through the HTML export (2026-12-07)

`docs/design/metalist-html-exchange.md`. Use a second vault (Create Vault) as the one imported into.

1. **In your vault, search a tag you use, then ⌘/ → Export View as HTML…;** hover Include N Tag Rules; export; open the file in the browser, then in a text editor.

   Expected: the dialog has Include MetaList Data and Include N Tag Rules, both ticked, the rules listed in the tooltip, and unticking the data dims the rules. The page shows no tags. The file's first line is `<!-- MetaList export, format 1 -->`.

2. **In the second vault, ⌘/ → Import… → Exported file → Choose File…,** the file from step 1; Next.

   Expected: the card shows the file's name and how many notes and files; Choices offers Notes only, Notes and tags, and Notes, tags and rules (the last chosen).

3. **Choose With a prefix and type `alex.`;** then Next, and Import.

   Expected: the example reads `<a tag> → alex.<a tag>` as you type, and which tags the vault already has follows it. "Imported N notes, added N tag rules." floats; a new search context shows them, folded and dated as in your vault, their files there, tags with `alex.` except the `@` ones, and ⌘/ → Edit Tag Relationships… has the rules with `alex.`.

4. **Drop the same file on the second vault's list;** Import Notes, Next, choose Replace the old notes on the Summary.

   Expected: the dialog is titled MetaList export. The Summary says the notes are already in your vault and the file has them as they are; Replace leaves nothing to import (Import dims). Keep both brings them in again as copies.

5. **Edit one imported note in the second vault, drop the file again,** Replace the old notes, tick Also replace, press Back Up First and cancel Back Up Now.

   Expected: "1 of them is different in the file. 1 of those may have been edited here."; "Replacing can't be undone." beside Back Up First only once something will be replaced; after Back Up Now closes, the Summary is back as you left it. Import puts the note back as the file has it.

## MetaList keeps running when the terminal is closed (Windows, 2026-12-11)

On a Windows computer (the maintainer's dad's, or Joe's):

1. Open a terminal (no administrator rights needed), type `metalist`, and wait for the list of addresses.
   Expected: each vault with its addresses, then the prompt again.
2. Close the terminal window.
3. Open a vault's address in the browser.
   Expected: MetaList opens as before. No console window appeared or flashed on the screen.
4. In MetaList, restore a backup (or change a vault's port in Manage Vault Ports…), so the server restarts.
   Expected: the page comes back by itself; still no console window on screen.


## Date terms in searches and rules (2026-12-13)

`docs/ui/search-semantics.md`, Date Terms; `docs/design/ontology-rules-v1.md`, Date atom.

1. **In your own vault, search `@created<2026-12-13 @created>=2026-12-01`,** then `@updated=` with today's date, then `@datetime<2031` (with a note carrying `@datetime=2030-01-03`).

   Expected: the notes typed from 1 to 12 December; the notes saved today; the dated note. A child typed today under an older note is found by today's date, its parent only shown above it.

2. **Type `@created` and a space,** then `@created=2026-12` and a space.

   Expected: under the search box, "Compare @created with a date (for example @created>=2026-01)", then "After =, write one whole day (for example @created=2026-12-13)". The list doesn't change, and no red error shows.

3. **⌘/ → Edit Tag Relationships…, open or add the tag `Ghallager`, + Add more… on the left, type `apartment @created<2026-12-13 @created>=2016`, Add rule.** Close, and search `Ghallager`.

   Expected: the condition shows on the left as written; the search finds the notes tagged `apartment` typed in that range, with the notes under them, and no apartment note typed today.

   Also, in + Add more…, type `@created >= 2017 @created <= 2018` (with the spaces), then press Enter.

   Expected: "Compare @created with a date (for example @created>=2026-01)" floats just above the field as you type, covering no suggestion; Add rule is dimmed; Enter does nothing and no red error shows. Written `@created>=2017 @created<=2018`, the message leaves and Add rule saves it.

4. **Add the rule `@updated>=` with today's date `=> fresh`. Edit the text of an old note and click outside it.** Search `fresh`.

   Expected: the note just saved is found, though none of its tags changed.

## ⌘Enter while typing a tag (2026-12-16)

1. **Edit a note, go to its tag bar and type the start of a tag you use, so the list shows under it. Press ⌘Enter** (Ctrl+Enter on Windows).

   Expected: a new note opens just below; the first note keeps exactly the letters you typed, not the highlighted suggestion.

2. **Do the same with ⇧⌘Enter.**

   Expected: the new note opens under the first one, which again keeps the letters as typed. Enter alone still takes the suggestion.

## The backup reminder leaves with the click (2026-12-18)

1. **When the card "Time to back up" shows at the bottom right, click Back Up Now, then Back Up in the dialog.**

   Expected: the card is gone the moment you click, stays gone behind Backup Settings and while the backup is made, and does not come back after the result.

2. **When it shows again another day, click Back Up Now, then Cancel.**

   Expected: the card is gone while the dialog is open and back once you cancel.

## AI-proposed tags for the entire vault (2026-12-23)

Since 2026-10-22 the dialog sent a scope the server refused, so Apply showed an error.

1. **Menu (⌘/) → "Accept or Reject AI-Proposed Tags…", set Scope to "Entire vault", press Apply.**

   Expected: a card "N proposals updated across M notes." and no error dialog, also when there are no proposals.

## Move, indent, outdent and delete in one request (2026-12-23)

Each of these now sends one request where it sent two or three
([protocol](../design/differential-view-protocol.md#changes-and-their-view-in-one-request)).
Restart MetaList first: the page calls routes an older server does not have.

1. Click into a root note with a note above and below it. Press ⌘↓, then ⌘↑.
   The note moves one place each time and stays in edit mode.
2. Press ⌘→. The note becomes the last child of the note above it. Press ⌘←.
   It is a root again, directly after that note.
3. Drag a note by its handle to another place, and into another note. It lands
   where it was dropped, and the page does not scroll.
4. From the note's menu choose Move to Top, then Move to Bottom.
5. ⌘Z after each takes the note back.
6. With the folder tree shown, indent and outdent a note that has a folder
   tag: the tree's counts are right afterwards.
7. Click into a note that has a note under it and press ⌘⌫. Both are gone at
   once. ⌘Z brings both back.
8. Without editing, right-click another note and choose Delete Note: it is gone,
   and the notes around it stay where they were. ⌘Z brings it back.
9. Click into a note and press ⌘X with nothing selected, then paste it beside
   another note. It moves there.

## A new note in one request (2026-12-23)

Restart MetaList first: the page calls routes an older server does not have.

1. Click into a note, type a few words and press ⌘Enter. The new note opens
   directly below, the typing goes into it, and the words before it are in the
   first note.
2. Press ⇧⌘Enter in a note: the new note opens under it. Press ⌥⌘Enter in a note
   under another: the new note opens below that other note.
3. Press Escape, then ⌘Enter: the new note opens at the top of the list.
4. With a search for a tag, press ⌘Enter: the new note has the tag and stays in
   the results.
5. ⌘Z after each takes the new note away.
6. In a floating window, click into a note and press ⇧⌘Enter: the new note opens
   under it, in the window.

## Every action in one request (2026-12-23)

Closing a note, going to another one, undo, redo, boxes, folds, paste, tag suggestions and
the menu commands each send one request
([protocol](../design/differential-view-protocol.md#changes-and-their-view-in-one-request)).
Restart MetaList first: the page calls a route an older server does not have.

1. Type in a note, then click another note: the caret lands where you clicked,
   and the first note keeps its words. Type again and press Escape: the same.
2. Type in a note and press ⌘Z until the words are gone, then ⇧⌘Z. The words
   come back.
3. Type in a note, then click another note's to-do box. The box changes and the
   words are kept.
4. Copy a note, click into an empty note and paste: it takes the copied text and
   stays open. Paste below a note with text: the copy opens under it.
5. Accept one of a note's 🤖 suggestions while its text is being edited. The tag
   appears in the tag bar and the caret stays.
6. Make a picture bigger from its menu while its note is being edited. The caret
   stays where it was. Press ⌘Z: the picture and its size tag go back.
7. Type in a note, then choose Collapse All from the menu (⌘/). The note closes
   with its words, and every note folds.
8. Turn Wi-Fi off while typing and press Escape. The note stays open with its
   words. Turn it on again and press Escape: the note closes.
9. On the phone, tap an AI answer and choose Save as Note. It is at the top of
   the list, with the search's tags.

## Search contexts in one request (2026-12-23)

Changing what the list shows sends one request
([protocol](../design/differential-view-protocol.md#search-contexts-and-their-view-in-one-request)).
Restart MetaList first, as above.

1. Scroll down in one search context, choose another, then go back. The first one
   is where you left it, also after a reload.
2. Open a new context (`New Search Context` in the menu of a right-click beside the
   notes), type a search, choose the first context, then the new one. Both keep their
   searches.
3. Choose a folder, a sort order, a Files filter and Untagged from View. Each list
   opens at its top. Type a search over Untagged: it ends and the search runs.
4. Follow a link to another note, then go back. You are at the note you left.
5. Close the context shown. The one shown next has its own list and place.
6. Type in a note and choose another context at once. Go back: the words are kept.

## A shorter first list, and no reload after an autosave (2026-12-24)

Restart MetaList first, as above.

1. Choose a folder with many notes, then another sort order, then another search
   context. Each list shows at once, at its top, and fills the window. Scroll down
   quickly: more notes keep coming before you reach the last one.
2. Scroll down in one context, choose another, reload, and go back. The first one is
   where you left it.
3. Embed one note in another. Type in the first and wait ten seconds. Nothing on the
   page moves or flickers, and ⌘Z still takes your typing back. Press Escape: the
   embedded copy shows the new text.
4. With MetaList open in a second window, type in a note in the first and wait for it
   to save. Change another note in the second window. It shows in the first within a
   second or two, and your typing stays.
5. Type a folder tag on a note with the folder tree shown, then press Escape. The
   folder's count follows.

## Starting the page in two requests (2026-12-23)

After the list, the page reads what the command palette, AI chat and reminders need
in two requests ([why](../design/hosted-search-stall.md#starting-the-page)). Restart
MetaList first, as above.

1. Reload. Your theme, command palette, AI chat and any due reminder or backup card
   appear as before, sooner over a slow connection.
2. Lock the vault and sign in again. The notes appear, then the reminders.
3. With two reminders due, fold the stack, change `Theme`, then reload. The stack is
   still folded. Before this change it opened again.

## A reload shows the saved look at once (2026-12-23)

Restart MetaList first (the server changed). On the hosted service, after it runs this version.

1. Reload the page with your own theme, Note Layout & Appearance… and AI chat
   as you keep them. Expected: the notes have their size, font, colours and place
   from the first moment. They do not show larger and then shrink.
2. The same with the theme Fathom, and with Top-level note size at
   `Same as children`.
3. The same with the AI chat shown. Expected: the notes are beside it from the
   start, at the chat's saved width.
4. Change the theme in one browser. Reload the vault in a second browser that
   was already signed in. Expected: the second browser shows the new theme from
   the start, and its command palette shows the new setting.

With the folder tree shown, see "Fewer background requests" below.

## Menus and settings don't wait for the server (2026-12-24)

Reload the page first. The difference shows on the hosted service or over another slow
connection; here, everything works as before.

1. Open the command menu and choose a command. It runs at once.
2. Change `Theme`. It changes at once.
3. Right-click beside the notes, then point at `Notes with Files`. The menu opens at
   once, and the submenu lists the kinds of file your notes have.
4. Right-click a tag in the tag bar. `Edit Tag Relationships…` shows at once, and
   **About this tag** follows below it.
5. While editing a note, right-click its text. The menu opens at once. With an AI set
   up, `Suggest Tags with AI` can follow a moment later the first time after a reload.

## The page's scripts in two files (2026-12-24)

Restart MetaList first.

1. Reload, sign in, edit a note, open the command menu and the AI chat. Everything works
   as before.
2. On the hosted service, open the vault for the first time after it runs this version.
   The notes show within a second or two of signing in, instead of six to eight.
3. Change `Theme` twice quickly. The page ends on the second one.

## Fewer background requests (2026-12-24)

Restart MetaList first.

1. Show the folder tree and reload. The notes are beside it from the first moment and do
   not move sideways.
2. Hide the tree, search for something, and show the tree again. Its counts are for that
   search.
3. Open a note's reference page with the tree shown, and reload there. The tree still
   lists your folders.
4. With MetaList open in two browsers, ask the AI something in one. The other shows the
   question and its answer as it is written.
5. Import or drop a PDF. The "Reading document text" card shows, and leaves when done.

## Pictures load as they come near (2026-12-24)

Restart MetaList first.

1. Open a search with many photos and scroll down at your usual speed. The photos are there
   when you reach them, and no note moves as one arrives.
2. Jump far down with **Go to Bottom**. The photos there fill in within a moment, and the
   notes stay where they are.
3. Unfold a note with a photo taken with the phone held upright. It shows upright at its
   right size from the first moment.
4. Duplicate a tab that has photos and scroll down in the copy. Its photos show too.

## Passwords never shown on their way in (2026-12-25)

Restart MetaList first.

1. With no note open, choose **Insert Password** in the command palette. A new note appears
   at the top as dots, not open for editing. Its eye shows the password.
2. Open a note with some text, put the caret in it and choose **Insert Password**. The note
   closes with dots where the caret was.
3. Copy a password in **Generate Random Password…**, open a note and paste. The same.

## Passwords that fit sites' rules (2026-12-25)

Restart MetaList first.

1. Choose **Generate Random Password…**. **Fit most sites' rules** is ticked and the symbols are
   `!@#$`. Press **Regenerate** a few times: every password has a lowercase letter, a capital, a
   digit and one of those symbols.
2. Untick it. All the symbols are back and a new password appears.
3. Close the dialog, reload the page and open it again. It is still unticked. Tick it again.

## Coming back to a page that slept (2026-12-25)

Reload the page first.

1. On a phone, write in a note, open another app for a minute, come back and go on typing at
   once. Every letter arrives and no "Something went wrong." card shows.
2. On a laptop, press Command-Enter in a note and close the lid at once. Open it a minute later.
   There is one new note, and the page works as before.

## A long import over HTTPS (2026-12-26)

Restart MetaList and reload the page first.

1. Open MetaList at its `https://` address and import a folder that takes longer than a minute, such
   as one with a few hundred large photos, compressed. The bar moves to the end, the wizard closes and
   the notes show. No "Something went wrong." card appears.

## A lost connection is never "Something went wrong"; a window shows a click at once (2026-12-26)

Found by the nightly browser run, each once in five rounds, in Firefox. Checked by `floating-edit`, `floating-drag` and `ai-setup` in both browsers.

1. Open a note with notes under it in a floating window and press a fold arrow in it, then drag a note to another place in it: each shows in the window at once, not up to a second later.
2. Stop MetaList and open the AI chat: the chat says "Could not reach the MetaList AI service", and no red "Something went wrong." card shows.

## Two views on one note, and Undo after an import (2026-12-27)

Restart MetaList and reload every page first. Checked by the unit tests and the `edit-locks` and `delete-trim` browser suites.

1. Type in a note on the computer and tap the same note on the phone at once. The computer's last words are saved, it says where editing went, and the phone can type within a few seconds.
2. Move the last note up, import a small bookmarks file and press Command-Z. Nothing in the list changes, and no "Something went wrong." card shows.
