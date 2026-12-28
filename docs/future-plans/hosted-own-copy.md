# Hosted MetaList: Downloading Your Own Copy, and the Backup Reminder

Status: the download and its reminder are built (2026-12-03, "Built 2026-12-03" below); so are the read-only card that serves as the prompt at a lapse (§4), the command that packs a service snapshot (item 6; "Packing a snapshot" below) and the copy that lacks a lost file ("A copy that lacks a lost file" below). Decided 2026-10-23. Code references below checked against the repo on 2026-10-23. Its open questions were answered 2026-12-03 (next section); where that section and the text below differ, that section holds.

## Decided 2026-12-03 (the maintainer, as passed on that morning)

1. **The command is `Download Your Own Copy…`** in the menu, the same words everywhere on hosted (the reminder's card, the read-only card). Not "Back Up Now": hosted wording never says "backed up" (§3).
2. **A download leaves no snapshot for the service.** It is made from the live vault and streamed straight to the browser; no archive stays on the service's disk. This replaces §2's "stores it with the other retained snapshots", written before the snapshot hand-off existed (`docs/ready-to-build/commit-and-shutdown-protocol.md` §4.1): the vault already takes a snapshot every hour in which something was written.
3. **One download with everything,** its size shown before it starts, not resumable: a broken download starts over. To revisit if large vaults make it impractical (the plans hold 5 GB and 50 GB of files, `deployment-profiles.md`). No notes-only archive: a restore refuses one whose catalog names files it neither holds nor says it lacks ("A copy that lacks a lost file" below; refused since 2026-12-03, before that it restored without a word).
4. **No upload back in at launch.** The copy restores into a MetaList on the customer's own computer.
5. **Restoring one of the service's snapshots happens on the account pages,** not in MetaList, which needs no screen for it. The service snapshots the vault's current state before it restores, so a restore can itself be undone ("the wrong state is never lost"). The hosted service builds that.
6. **A vault that isn't running:** not needed on day one, since opening the vault starts it and read-only mode keeps a lapsed vault running. **Needed before any account can reach Closed** (the first early-access trial plus its Lapsed days), where "the vault doesn't open": MetaList supplies a command that packs one of the service's snapshots into the archive format, and the service calls it. To build straight after read-only mode, not "later": the promise is that the own copy can be downloaded in every account state.
7. **Decided while preparing, accepted the same day:** the reminder's explanation (§3's help text) goes in a tooltip, not on the screen; the texts say the copy opens "with your password" (there is no recovery key yet); the one-time prompt (§4) is built with read-only mode, since it needs the account's state.

## Built 2026-12-03

On the `hosted` profile only; off it the routes refuse and the menu has neither command.

- **`Download Your Own Copy…`** (menu; `own-copy.js`, `CommandPaletteController.downloadOwnCopy`). A dialog says the size first: "About 3.2 GB: every note and file, encrypted. It opens only with your password.", with Cancel and Download. Download saves `<vault>-<time>.metalist-backup.tar.gz` through the browser. It is the backup format, so Restore from Backup… on a MetaList on the person's own computer opens it with the vault's password (tried: both databases and every stored file came back whole).
- **How it is made** (`app/services/own_copy.py`, `app/services/archive_stream.py`, `app/api/routes/own_copy.py`): both databases are copied while no change runs (the one writer is held only for that), the stored files the catalog names are pinned, and the archive is sent a piece at a time, straight from the vault's files. Each member's checksum is taken as it goes out, and the manifest, which lists them, is the archive's last member (2026-12-03, below). No archive is ever a file on the service's disk and no snapshot is left. The database copies sit in `own-copy-work/<random>/` in the vault's folder while the download runs (the container's `TMPDIR` is too small, `commit-and-shutdown-protocol.md` §4.1); they go when the download ends, however it ends, and a start that serves the vault removes what a stop left (`delete_work_a_stop_left`, log `own_copy.work_deleted`).
- **The link and its ticket:** a browser saves a file from a link, which carries no session header. The page first asks `POST /api2/own-copy/ticket` (signed in), which answers the size and a ticket; the link is `GET /api2/own-copy/download?ticket=…`, a public path whose ticket is the sign-in: random, good once, for ten minutes, for the session that asked, and one waiting ticket at a time. A used, old or unknown ticket is refused in words.
- **The reminder** is the one reminder service and the one setting (`pref.backup_reminder`, Off by default from the server) with hosted wording: the menu's `Remind Me to Keep My Own Copy` (Title Case, as every menu command; §3 wrote it in sentence case), whose tooltip is "We already keep hourly snapshots of this vault. This is a second copy on your own computer. It opens with your password in the free MetaList on your own computer."; the card's texts are §3's, its button **Download a copy** opens the same dialog, and × hides it for a day.
- **The reminder's clock** is `pref.own_copy_downloaded_at`, inside the vault's encrypted preferences, set only by the server (`GET /api2/own-copy/times` reads it). It restarts only when an archive was sent whole, and to the moment the copy was taken, which is how old the person's copy is. A download cut off partway leaves it alone. The page hides the card as soon as a download starts and reads the true time when its tab comes back.
- **The download starts at once** (2026-12-03, asked by the hosted service and agreed by the maintainer that day). Before, the whole vault was read once for the manifest's checksums before the first byte, so a vault of many gigabytes was silent for as long as its disk took to read it; home routers, workplace proxies and mobile carriers cut a connection that sends nothing for a minute or two. Now each member is hashed as it is sent and the manifest closes the archive (`tar_pieces_closing_with`, `archive_manifest_member`).
  - **Restore reads it unchanged:** a restore finds every member by name, the manifest included, wherever it is in the archive (`_read_archive_manifest`), as it has since April 2026, so a MetaList from before this change opens such a copy too. The backups a personal MetaList writes still have the manifest first.
  - **A download cut off has no manifest,** so it can never be taken for a whole copy.
  - **What is still before the first byte:** the two databases' copies, made while no change runs. That grows with the notes, not with the files.
  - **Tried in a throwaway hosted vault** holding 723 MB of files: the first byte came 0.1 s after the link was asked for, the archive in 22 s; it passed the restore's checks (every member's size and checksum against the manifest), and restored into a personal MetaList it opened with the vault's password, the three files at the sizes uploaded.
  - **A download that keeps moving has no time limit (2026-12-27).** MetaList's HTTPS listener ended any request after 30 minutes, about 2 GB at 10 Mbit/s, and left an archive nothing can restore. Now only one that stands still for a minute ends. Tried on a hosted vault with the limit set to 3 s: before, 19 of 80 MiB arrived and the archive was unreadable; after, all 80 MiB in 17 s with the manifest last.
  - **Measured by the hosted service (its statement of 2026-12-27, MetaList 0.39.1, its test environment, over the internet):** a 64.5 MiB copy took 6 s, its first byte after 1.6 to 1.7 s, at about 14 MiB/s; making the archive sets the pace. Straight after an import it took 18 s.
  - **Not measured:** a vault with a very large notes database.
  - **The hosted service's other answers (2026-12-03):** its proxy passes the ticket link through with its query string and never caches, buffers or recompresses it, sets no size or time limit on it, and never logs that path's query string; its load balancer's access logs stay off; the work folder in the vault's folder is fine on its storage.
- **Not tried:** a real browser saving the file (the link was fetched directly), a vault of several gigabytes, and the service's real proxy. Steps: `docs/testing/before-release.md`, "The hosted profile".

## Packing a snapshot (built 2026-12-03)

For an account whose vault doesn't run (Closed, `hosted-account-states.md`): the hosted service turns one of the vault's snapshots into the same archive a running vault sends, and hands that to the person. Item 6 above.

```
metalist-pack-snapshot --snapshot <folder> --stored-files <folder> > <the download>
metalist-pack-snapshot --snapshot <folder> --stored-files <folder> --name
```

- **`--snapshot`** is a finished snapshot as MetaList wrote it (`commit-and-shutdown-protocol.md` §4.1): `manifest.json` and the two databases.
- **`--stored-files`** is the folder under which the manifest's `stored_files` paths are found (`files/blobs/ab/abcd….mlb`): the vault's own folder, or wherever the service has put the files back. The two can be one folder.
- **The archive goes to standard output** as it is made: each member's checksum taken on the way, the manifest last, exactly as the own-copy download. Nothing is written anywhere else, and nothing in either folder is changed (the databases are opened so that SQLite makes no file beside them).
- **`--name`** writes only the name to save it under: `<vault>-<the moment the snapshot was taken>.metalist-backup.tar.gz`. The archive's own date is that moment too.
- **No key, no password, no vault running, no environment:** it copies what is already encrypted. It is its own command, not part of `metalist`, which loads the whole app and its data folder first (`app/services/snapshot_archive.py`).
- **What it answers with:** 0, the archive is whole. 3, this snapshot cannot be packed: why is on standard error, one sentence a line, and nothing was written. Anything else: it failed on the way, and what was written has no manifest, so no restore takes it for a copy.
- **Refused before anything is written (3):** no `manifest.json`; a manifest of another format or without a key it needs; a database that is not there or not the size the manifest says; a `missing` entry that is not among the manifest's `stored_files`. Until 2026-12-03 also stored files the manifest names, and does not list as `missing`, that are not under `--stored-files`: those are now packed as missing (next item).
- **Found on the way:** each database's checksum is compared with the snapshot's manifest once it has gone out, so a database changed since the snapshot stops the archive before its manifest. A stored file has no checksum in a snapshot's manifest, so one damaged in the service's storage is not found here: the archive's manifest says what was sent.
- **A manifest's paths are checked:** a `stored_files` entry that is not a stored file's path is refused, so a manifest can't make the command read another file.
- **Tried 2026-12-03:** a throwaway hosted vault with two files was stopped; its last snapshot and its stored files were copied elsewhere and the vault's folder deleted, as for a closed account; the command, run with an empty environment, wrote a 23.6 MB archive and changed nothing in either folder; restored into a personal MetaList it opened with the vault's password, both files at the sizes uploaded. With one stored file held back it answered 3 and wrote nothing.
- **A stored file not there when packing starts** (named in `stored_files`, not listed as `missing`, not under `--stored-files`; found with one listing per folder) is packed the same way as one the snapshot listed: left out and named in the archive's `missing_files`. The command still answers 0, and before the archive starts it writes one line per such file to standard error: `missing stored file: files/blobs/ab/abcd….mlb`, so the service can raise the alarm. Files the snapshot listed as `missing` are not reported again (built 2026-12-03, the maintainer's company's answer (c); described to the hosted project). A file gone after packing started still stops the archive before its manifest.
- **A snapshot taken with stored files `missing`** is packed without them, and the archive says which it lacks (next section). Before 2026-12-03 it was refused.
- **The hosted service's plan (its statement of 2026-12-03):** a task copies the newest snapshot and the stored files it names out of its backup storage into a scratch folder, runs `--name`, then streams the archive under that name; any status but 0 is a failed download. It picks the newest snapshot even when its `missing` isn't empty, and nothing falls back to an older one. A non-empty `missing` pages its operators. Its load balancer's idle timeout is 15 minutes, which leaves room for copying a very large notes database before the first byte; it asks to be told if that copy is ever measured in minutes.
- **The hosted service's part:** choosing the snapshot, putting its files where the command reads them, and sending its output to the signed-in owner from the account pages.

## A copy that lacks a lost file (built 2026-12-03)

Decided 2026-12-03 (the maintainer, as passed on that day): a person whose hosted vault lost a stored file gets a copy without that file, not a refusal and not an older snapshot. The loss is the service's, and an older snapshot would also take away every note written since. The copy says which files it lacks, the restore says so before it starts, and an incomplete copy is never restored without the person having been told.

One example, used below: Dana's hosted vault holds a report and a holiday picture, and the service's storage loses the picture's stored file.

- **The archive says what it lacks.** Its manifest lists the lost stored files under `missing_files` (the names they would have in the archive, `files/blobs/ab/abcd….mlb`), and its `backup_format_version` is 3 instead of 2. The number is what keeps an older MetaList from restoring it without a word: a MetaList from before this change refuses format 3 ("Unsupported backup format version"). An archive that holds everything stays format 2, so every MetaList restores it. Format 3 must name at least one missing file and hold a catalog; any other format must name none; a name that is not a stored file's, that the archive also holds, or that is listed twice is refused (`_validated_missing_files`).
- **Who writes one:** a running hosted vault's own copy, when a stored file its catalog names is not on disk (`copy_vault_for_archive`; found with one listing per folder, before the first byte; logged as `own_copy.stored_files_missing` with the count, at ERROR, so the service hears of it); and `metalist-pack-snapshot`, for a snapshot whose manifest lists `missing`. The size said before a download leaves the lost files out.
- **A backup to a folder is unchanged:** a personal or self-hosted vault whose stored file is gone still fails to back up (`FileNotFoundError`), and its pre-update backup with it. Asked of the maintainer's company 2026-12-03 whether those should also go on and say what they lack.
- **The restore says so before it starts.** Restore from Backup… asks the server about the chosen backup first (`POST /api2/backup/restore/preflight`, `missing_file_count`), and its confirmation shows "This copy is missing 1 file." above the buttons (hovering it: "These files were lost before the copy was made. A note that showed one shows a missing reference instead."). Going on sends `accepts_missing_files: true`; a restore of such a copy without it is refused in words, before any vault is stopped (`require_missing_files_accepted`). The count is the person's files: a lost preview, text for search or PDF first page is not counted, since MetaList makes those again from the file, and a copy that lacks only those restores without asking.
- **What the restored vault holds.** In the copy of the catalog the restore installs (never in the archive, which stays byte for byte as it was), the rows of the lost stored files are dropped, a lost file's preview, text and first page with it. So the restored catalog names only files that are there (`docs/design/file-storage.md` §5), backups of the restored vault work, and Trim Unused Files… finds nothing odd. Dana's note that embedded the picture shows "⚠ Missing reference: <the file's id>" where the picture was (`docs/ui/references.md`); the report opens as before.
- **A gap the copy does not declare is refused.** Every stored file the archive's catalog names must be in the archive or under `missing_files` (`_require_every_stored_file_accounted_for`), at a restore and in the check a backup gets before an update. Before 2026-12-03 nothing checked this: an archive missing a stored file restored without a word and left the catalog naming a file that was not there.
- **Restoring over a vault that still has the file** leaves it lost: the restored vault is the copy's.
- **Tried 2026-12-03** in a throwaway personal vault with the two notes of the example: the copy made without the picture's stored file restored through the dialog, which showed "This copy is missing 1 file." before the Restore Backup button; afterwards the holiday note showed the missing reference, the report opened, Notes with Files: Any File listed only the report's note, Trim Unused Files… found nothing, and a new backup of the vault was whole.
- **Not tried:** a vault with a password, a copy of several gigabytes, and the hosted service packing a real snapshot with `missing`.
- **Answered by the maintainer's company 2026-12-03 (its statement of that date); not built, waiting for the maintainer's yes:**
  - **A note naming what was lost.** No database change: at the restore, MetaList writes one note listing each lost file by name and the note it was in ("Files missing from this copy: holiday.png (in \"Holiday\")"), read from the copy's catalog before the restore drops those rows. The "Missing reference" marker stays where the file was. *To check when building:* whether the name is still readable at that point; if not, say so and propose the nearest thing that is. **Checked 2026-12-03, not readable:** in a vault with a password (every hosted vault) a file's name (`files.title`, `metadata_json`) and every note's text are encrypted, and a restore runs before the vault is unlocked; MetaList cannot read them or write a note then. A proposal went to the maintainer's company that day (the note is written at the first unlock after the restore, from the lost rows' encrypted names kept aside by the restore). **Answered 2026-12-04 (the maintainer, through the company): yes, the side file.** At the restore, keep the lost files' encrypted names beside the vault (ciphertext and random file ids only); at the first unlock write the note "Files missing from this copy: …", then delete the side file. A vault with no password does it all at the restore. Not built: waits for the maintainer's yes in a session.
  - **Personal and self-hosted vaults follow the same rule.** Back Up Now and the backup before an update go on without a lost stored file, declare it in the backup (format 3), and tell the owner plainly that a file is gone. One lost file must not stop every backup or block updates. **Built 2026-12-03:** every backup MetaList writes leaves a stored file that is gone out and names it (`backup_service._create_archive_backup_for_paths`, log event `backup.stored_files_missing`). Back Up Now's result says under its table "dana is missing 1 file. This backup was made without it." (`backup-result-modal.js`, `missing_file_count`); the updater prints "Vault dana is missing 1 file(s): …" after its verified backup and goes on. *Decided while building:* the automatic safety backups (at unlock, at a start that upgrades) only log it: nobody is looking then, and the restore says it again before it starts. **Changed 2026-12-04 (the maintainer, through the company): tell the owner, once.** When a safety backup finds a stored file missing, the owner sees a card after the next sign-in naming the file and its note, for example "1 file in this vault is missing: holiday.png (in "Holiday")"; once per lost file, not after every backup, and the log line stays. Why: a missing file is a problem with the vault itself, and only the owner can act on it (they may have the file elsewhere or in an older backup). Not built: waits for the maintainer's yes in a session.
  - **The packing command finds missing files itself.** A stored file it can't find while packing is treated like one the snapshot already listed: left out, declared in the copy, and reported in the command's output so the hosted service raises the alarm. **Built 2026-12-03** ("Packing a snapshot" above).
  - Deadline: before the first hosted account can reach Closed.

Vocabulary as in `docs/AI-SUMMARY.md`: users see **vault**; code, APIs and backup archives say **namespace**.

## Background

In the planned hosted MetaList, each user's vault runs in its own server process on MetaList's machines. The hosted service keeps encrypted snapshots of every vault (at least hourly while it is unlocked and being edited, and on every graceful stop). Users can restore from those snapshots themselves. Users must also always be able to keep their own copy on their own computer, and some will want to even knowing the service backs up.

The self-hosted backup feature assumes the server runs on the user's machine. In the hosted service it doesn't, so the feature needs a hosted mode. That mode is the `hosted` deployment profile (`docs/ready-to-build/deployment-profiles.md`), whose §4 lists what else the hosted build must turn off.

## What exists today

- **Backup reminder** (`app/static/js/modules/backup-reminder-service.js`, `backup-reminder-schedule.js`; behavior in `docs/ui/controls.md`, "Backup reminder"). Per vault, `pref.backup_reminder`, default `weekly` (`backup-reminder-schedule.js:10`), options Off, Daily, Weekly, Every 2 weeks, Monthly. The × hides it for a day.
- **Its clock** is this vault's newest archive in the backup folder (`GET /api2/backup/times`, `app/api/routes/backups.py:883`).
- **A backup** is a `<namespace>-<timestamp>.metalist-backup.tar.gz` with the notes, files and search-history databases plus `manifest.json` (`app/services/backup_service.py:694`). Encrypted vaults stay encrypted inside it, and the manifest records `encryption_enabled` (`backup_service.py:449`).
- **Destination:** a folder on the machine running the server, chosen with a native picker run on that machine (`POST /api2/backup/folder/pick`, `backups.py:840`) or typed as an absolute path (`PUT /api2/backup/settings`, `backups.py:819`; `POST /api2/backup/run`, `backups.py:893`).
- **Browser downloads** exist only for the notes HTML export (`GET /api2/notes/export-html`, `app/api/routes/notes.py:915`). Nothing downloads a backup archive to the browser.
- **The hosted-mode flag exists** (2026-11-28): `METALIST_DEPLOYMENT=hosted` (`app/deployment_profile.py`). It refuses the folder routes, hides Back Up Now…, Backup Reminder and Restore from Backup…, and makes the reminder's default Off, supplied by the server. The own-copy download and the hosted reminder are built ("Built 2026-12-03" above).

## Problems in a hosted deployment

1. "Back Up Now" would write the archive onto the hosting machine, not the user's computer.
2. The reminder's clock would read the hosting machine's disk.
3. **Security:** the folder settings let a signed-in user make the server write files at any absolute path they choose. That is correct for self-hosting, where the user owns the machine. On a shared hosting machine it must be refused by the server, not just hidden in the UI.

## Design

### 1. Hosted mode

A server-side setting, supplied by the deployment (environment or launch configuration), never by a user. Self-hosted behavior is unchanged.

| | Self-hosted | Hosted |
|---|---|---|
| Back Up Now | Writes an archive to the backup folder | Downloads an archive through the browser |
| Backup folder settings, folder picker, `/backup/run` with a folder | Available | Refused by the server; hidden in the UI |
| Reminder clock | Newest archive in the folder | Last download of this vault's copy |
| Reminder default | Weekly | Off |

### 2. What the download is: an encrypted archive in the self-hosted format

- The same `.metalist-backup.tar.gz` format and manifest as self-hosted backups, so it restores into a self-hosted install of the same or newer version. It doubles as the way out if the hosted service ever goes away.
- It is ciphertext and opens only with the vault's password or recovery key. The download UI says so: if both are lost, this copy can't be opened either.
- **Vault unlocked:** the click makes a fresh snapshot through the normal snapshot path (checkpoint, then the SQLite backup API or `VACUUM INTO`; never a raw file copy), stores it with the other retained snapshots, and streams it. It's up to the minute and also counts as a regular snapshot.
- **Vault process not running** (locked, dormant, or a lapsed account): serve the newest retained snapshot, with its timestamp shown. Serving ciphertext needs no key.
- **Plaintext export stays a separate menu item.** "Back Up Now" never produces plaintext, and no reminder ever suggests a plaintext copy.

### 3. The reminder in hosted mode

- Menu label: **Remind me to keep my own copy**. Same choices, **Off by default** for every hosted user, including trial users.
- Help text: *"We already keep hourly snapshots of this vault. This is a second copy on your own computer. It opens with your password and the free self-hosted MetaList."*
- Card when due: *"You last downloaded your own copy of this vault N days ago."*, or with none, *"You haven't downloaded your own copy of this vault yet."* Button: **Download a copy**. The × hides it for a day, as today.
- The server can only know the file was sent, not saved, so the wording says "downloaded", never "backed up". Hosted wording must never suggest the vault lacks a backup.
- The clock is a per-vault "last own copy downloaded at" time, recorded when the download finishes streaming. It replaces `GET /api2/backup/times` as the reminder's source in hosted mode.
- The default is currently a browser constant (`BACKUP_REMINDER_DEFAULT`); in hosted mode the server supplies it.

### 4. One-time prompt

"Download your own copy" is shown once each time a trial ends, the user cancels, the subscription lapses, or the user asks to delete the account, even when the reminder is off. A free account granted by the operator that is revoked or ends counts as a lapse (`docs/future-plans/free-accounts.md`).

**Built 2026-12-03 for a lapse and a trial's end** (both make the vault read-only): the read-only card, shown each time the vault is opened, carries `Download Your Own Copy…` whatever the reminder says (`hosted-account-states.md` §3.1). It shows at every opening rather than once, since it is also what says the vault is read-only; in a page that was open when the account lapsed it shows once the restarted vault is signed in to. The prompts at cancelling and at deleting the account belong to the account pages, where those two happen; MetaList has no screen for either.

### 5. Never gated

The own-copy download works in every account state (trial, active, lapsed, cancelled during the grace period) for as long as the account exists, the same rule as export. The states are defined in `docs/future-plans/hosted-account-states.md`. Release check: a test downloads and restores the archive in each of those states.

## Invariants

1. In hosted mode the server never writes a backup to a path the user supplies; the folder routes refuse.
2. Hosted "Back Up Now" always produces an encrypted archive in the self-hosted format, never plaintext.
3. The own-copy download is never gated by trial or subscription state while the account exists.
4. The hosted reminder is off by default, worded as optional, and never says the vault has no backup.
5. The reminder's clock counts downloads, and its text says "downloaded".
6. Hosted mode is set by the deployment, never by a user setting.

## Open questions

The second and third were answered 2026-12-03 ("Decided 2026-12-03", items 3 and 4).

- **File storage layout.** If hosted file storage differs from the single files database in today's archive (for example, sealed shards), either pack it into the self-hosted format on download or teach self-hosted restore to read the hosted layout. Direction agreed (2026-10-23, filed 2026-10-27): one encrypted file per attachment with a catalog, for self-hosted and hosted alike, sealed shards rejected (`docs/design/file-storage.md`).
- **Large vaults.** Archives with many files could be many GB. Offer "notes only" and "notes and files" separately? Make the download resumable?
- **Upload back in.** Can a hosted user restore from a copy they downloaded (upload it as a new vault), or only from retained snapshots?

The demo vault's AI (off by default, a visitor's own key held only in memory) and the hosted outbound-allowlist questions: `docs/future-plans/ai-providers-remaining.md`.
