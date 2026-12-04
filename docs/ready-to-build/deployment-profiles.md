# Deployment profiles: personal, self-hosted, hosted

**Status:** Agreed with the maintainer 2026-10-27.
- **Ready to build:** §1, §2 and §3.
- **Built 2026-11-28: §1 and §2, but not §2.1** (`app/deployment_profile.py`, `app/static/js/modules/deployment-profile.js`). `METALIST_DEPLOYMENT` is read from the process environment only (not `.env`), unset is `personal`, an unknown value stops startup, and the startup line reads `MetaList <version> · <environment> · <profile>`. The page carries the profile and the server's Backup Reminder default (`#deployment-profile`, rendered by `app/main.py`).
  - `hosted`: `--enable-shell` stops startup, and the shell routes refuse even if the variable is set (`app/security/shell_execution.py`). Every `/backup` route refuses (a router dependency in `app/api/routes/backups.py`). The menu leaves out Back Up Now…, Backup Reminder and Restore from Backup…, and the reminder doesn't start. The reminder's default is Off, supplied by the server. Built 2026-12-03: `Download Your Own Copy…` and the hosted reminder (`hosted-own-copy.md`, "Built 2026-12-03"); the `/own-copy` routes refuse on every other profile.
  - `self-hosted` and `hosted`: the folder and file dialogs are refused by the server (`native_folder_picker.py`); Backup Settings has no Choose Folder…, its path field takes typing, and there are no suggested folders; Restore from Backup has no Choose File… or Choose Backup Folder….
  - **The import's Choose Folder… on a server** opens the browser's own folder chooser (the maintainer, 2026-11-28, instead of §2's "type a path", which would import from the server's disk rather than the person's computer): `docs/future-plans/resumable-uploads.md`, "From the folder import". The server still refuses its own folder dialog there.
  - §2.1 (`@shell` on self-hosted): refused for launch, as on `hosted` (decided and built 2026-12-02).
- **§3, built 2026-12-02:** items 1, 2, 3 and 10 (the setup code, no vault without a password, the sign-in screen that knows one vault, `--share`), each as built under its item; items 4, 5, 7 and 9 were built or checked earlier. Item 8 waits until after launch.
- **§4, the hosted list: built 2026-11-29 in part** (the maintainer's go-ahead the same day; `tests/unit/test_deployment_profile.py`). On `hosted`:
  - **The vault listens beyond the container,** from its first start, whatever its own Shared box says (`server_runtime.is_vault_shared_on_network`, read by `resolve_vault_bind_host`).
  - **Or the hop to the vault is encrypted too** (decided and built 2026-12-01). With a certificate the operator names (`METALIST_SSL_CERTFILE`, `METALIST_SSL_KEYFILE`) and `--https-port`:
    - **The container serves HTTPS alone on its own address:** the plain HTTP port listens on this computer only, where MetaList's own HTTPS listener hands requests on to it (`server_runtime.plain_listener_host`). Elsewhere both ports listen where the vault is shared, as before.
    - **A trusted proxy is believed about the real client.** The HTTPS listener used to drop every `X-Forwarded-*` header and name its own caller, so behind a proxy every sign-in came from the proxy's address and a stranger's wrong guesses locked the owner out. Now, from a caller inside `METALIST_FORWARDED_ALLOW_IPS` (addresses and ranges), it keeps `X-Forwarded-For`, adds the proxy's address after it, and keeps `X-Forwarded-Proto` (`main._build_https_proxy_forward_headers`, `app/security/trusted_proxies.py`). From anyone else the headers are dropped as before. Unset, the HTTPS listener trusts nobody, so a person's own computer behaves as it always has.
    - **The plain listener trusts MetaList's HTTPS listener** whenever there is one (`plain_listener_forwarded_allow_ips`). With only the proxies named it did not, and every client looked like this computer itself.
    - **Tried for real** with a self-signed certificate, `METALIST_FORWARDED_ALLOW_IPS=10.0.0.0/24` and curl as the proxy: the plain port answered on `127.0.0.1` only; `/api2/health` answered over HTTPS at the machine's own address; five wrong sign-ins forwarded for one address locked that address out and left another free; and a caller outside the range naming the locked-out address was counted as itself.
  - **The proxy ends TLS:** MetaList makes no certificate of its own and ignores one left in the data folder, so the vault has no HTTPS port and redirects nothing (`ensure_default_tls_pair`, `_resolve_tls_pair`). Before, a plain-HTTP request under a public name was sent to `https://<name>:8443`. A certificate the operator names is still used.
  - **The server's own controls refuse** (`refuse_servers_own_controls_when_hosted`): `POST /auth/namespaces/ports`, `POST /auth/app-update` and `GET /notes/memory-usage/breakdown`; the page leaves out Manage Vault Ports… and Memory Usage… (`hasServersOwnControls`).
  - **A backup in the vault's own folder, and a restore from one, refuse too** (found and fixed 2026-12-01): `POST /auth/backup/create` and `POST /auth/backup/restore` are older routes outside the backup router, and stayed open when its routes were closed. With them closed, nothing on hosted restarts the server from inside (a restore and a port change are the only two things that do).
  - **No update check:** `GET /auth/app-update/check` answers "The hosted service keeps MetaList up to date." without asking PyPI (`app_updates.check_for_update`).
  - **`TEST_MODE` refuses to start** (`refuse_test_mode_when_hosted`, at the vault server's start).
  - **In every profile:** `GET /api2/health` answers `{"status": "ok", "version": …}` with no session and no vault read (`app/api/routes/health.py`; on hosted also `"hourly_snapshots"`, `commit-and-shutdown-protocol.md` §4.1); the installed-package check asks it on every platform.
  - **How a container starts a vault:** `metalist --vault <name> --port <port>` with `METALIST_DEPLOYMENT=hosted`, `METALIST_DATA_DIRECTORY`, `METALIST_ALLOWED_HOSTS` (the public names), `METALIST_FORWARDED_ALLOW_IPS` (the proxy), and since 2026-12-01 the vault's two limits, `METALIST_NOTE_LIMIT` and `METALIST_FILE_BYTES_LIMIT`, without which it does not start; `METALIST_DATABASE_CACHE_MIB` is optional. Since 2026-12-02 `METALIST_SNAPSHOT_DIR` (the vault's snapshot area, a folder that exists) is required too, and `METALIST_DRAIN_SECONDS` is optional (`commit-and-shutdown-protocol.md` §2.3, §4.1). Since 2026-12-03 `METALIST_VAULT_ACCESS` (`full` or `read-only`) and `METALIST_ACCOUNT_URL` (the account pages) are required as well (below; the names agreed with the hosted service that day), and `METALIST_CLAIM_GENERATION` (the process's claim on the vault, a whole number from 1), with `.claim-generation` in the vault's folder naming it before the start: without the file naming it the process exits 5 at once and opens nothing (`commit-and-shutdown-protocol.md` §2.2; refused off the hosted service). A deploy whose release upgrades the database also sets `METALIST_UPGRADE_SNAPSHOT_CONFIRMED` (below). Tried 2026-11-29 from a scratch folder: it listens on `0.0.0.0`, writes no `certs/`, answers `/api2/health` at its own address, serves the allowed name and refuses any other.
  - **An import never reads the server's own disk** (found and fixed 2026-11-29; `self-hosted` too). The page already used the browser's folder chooser on a server (the maintainer, 2026-11-28), but the import routes still took any folder path, so a signed-in request could import a folder of the server's disk: on `hosted`, the container's own files. Off `personal` they now refuse any folder but one the browser sent, before looking at the path, so the answer doesn't say whether it exists (`import_uploads.refuse_the_servers_own_disk`, called by `open_import_folder`, which every import goes through).
  - **No server path in an import's messages:** a folder the browser sent is named "The folder you chose", never by where the server holds it (`folder_as_the_person_knows_it`). An unexpected error already shows only its class and source line, never its message (`http_error_diagnostics.py`).
  - **One vault per container** (decided 2026-11-29, the maintainer; built 2026-11-30), started by the container. Create Vault, Open Vault and the vault list aren't offered on hosted, and MetaList never starts, stops or picks ports for processes there. Built: every route that lists, opens, creates, renames or deletes a vault refuses (`refuse_servers_own_controls_when_hosted`); the sign-in page's list is the container's vault alone, read without searching the data folder (`build_login_namespace_catalog`); the page leaves out Open/Switch Vault…, Create Vault…, Rename Current Vault… and Delete Vault… (`SERVERS_OWN_COMMANDS`). Rename and Delete go with the rest because each stops and restarts the vault's process; deleting a hosted vault is deleting the account (`docs/future-plans/hosted-account-states.md`).
    - The rule behind it: one vault per process, so a process only ever holds one vault's key.
    - Every hosted account includes one vault. A later extra vault is its own container, started by the hosted service, never a second process in a container; switching vaults then means connecting to another container. Not needed for launch.
  - **A lapsed account's vault is read-only** (decided and built 2026-12-03; `docs/future-plans/hosted-account-states.md` §3.1). The hosted service starts the container with `METALIST_VAULT_ACCESS=read-only`; the server then refuses everything that would change the notes, their files, the tag rules or the reminders, and the page shows one card ("This vault is read-only.", Subscribe, Download Your Own Copy…) and leaves the changing commands out of its menus. Reading, search, export, the own copy, Lock and unlock, the password and the AI's answers keep working. A hosted start without `METALIST_VAULT_ACCESS` or `METALIST_ACCOUNT_URL` stops; off hosted both are ignored. The status check (`GET /api2/auth/status`) says `vault_access`, so a page open while the service restarts the container with another access follows it without a reload.
  - **A vault has its password before anything of it is shown** (decided 2026-11-29, built 2026-11-30): it opens on the form that creates one, and no vault route answers until then (`docs/future-plans/browser-derives-vault-key.md` §7).
  - **A vault keeps its password** (decided 2026-11-29, built 2026-11-30): Remove Password… is left out and its route refuses (`refuse_removing_the_password_when_hosted`, `canRemovePassword`).
  - **Decided 2026-11-29 (the maintainer), the four limits:**
    - **Storage per account.** The figures may change, so the container reads them from its environment (the hosted service sets them from the account's plan); nothing is built in. Today's figures: 50,000 notes and 5 GB of files on the base plan, 250,000 notes and 50 GB on the larger one, with more storage in 50 GB blocks.
      - Files count at their original (unencrypted) size.
      - Warn in the app at 80% and 95% of either limit.
      - Past a limit, refuse new files or new notes until the person upgrades, trims or adds storage. Never make existing notes unreadable, never delete anything, never block export, snapshots, Lock or unlock. Editing existing notes keeps working.
      - **Where the app shows them (decided 2026-12-01, the maintainer; MetaList has no account settings screen):** a `Storage…` command, on hosted only, opens a small dialog with "X of Y notes", "X of Y GB of files" and one plain sentence on why the limit exists (each vault's notes are held in memory on its own server). An account page on the hosted service can come later.
      - **The 80% and 95% warnings are floating cards,** shown once each time the vault crosses a mark (crossing back under and over shows it again), with a button that opens that dialog. No permanent marker.
      - **What is refused at the limit:** anything that would pass it: Add Note, paste and duplicate, an import, splitting a note into several, the AI adding notes. An action that makes several notes is refused whole, never half done, and says how many notes it needs and how many are left. A new file is refused when its size would pass the limit; a file the vault already stores can be embedded again.
      - **Never refused:** editing, moving, tagging, deleting, Undo (even when it brings notes back over the limit), restoring a snapshot, export, Lock and unlock.
      - **Replace Password is let through at the note limit** (decided 2026-12-02, the maintainer): a password change is a security action, like Lock and unlock. The one note that keeps the old password may take the vault one note over its limit.
      - **The container's environment** (names agreed with the hosted service, 2026-12-01): `METALIST_NOTE_LIMIT` (the most notes) and `METALIST_FILE_BYTES_LIMIT` (the most bytes of files, at their original size). A hosted start without either stops with a clear message; off hosted both are ignored.
      - **A plan change takes effect at the vault's next start** (decided 2026-12-02, the maintainer): the limits are read from the environment, so the hosted service restarts a vault's container when its plan changes, under its usual quiet-restart rules.
      - **Built 2026-12-01** (`app/services/storage_limits.py`, `GET /api2/storage`; the page: `storage/storage-use.js`, `storage/storage-warnings.js`, `modals/storage-modal.js`).
        - **Notes:** every command that adds notes asks for room before it changes anything: the three Add commands, paste (a paste into an empty note adds one fewer), splitting a note, and the three imports (an import again counts the notes it replaces as leaving). Notes are written by two functions alone, and a test holds every caller but Undo to asking first. The AI adds notes through the same commands.
        - **Files:** every new file is listed in one place (`FileUpload.finish`), which asks for room before the file is sealed, so nothing of a refused file remains; a file sent with its size is refused before it is sent at all. Every stored file counts, a file no note shows too, until Trim Unused Files removes it.
        - **A refusal reads, for example:** "This would add 12 notes, and this vault has room for 2 more (its limit is 50,000 notes). Delete notes you no longer need, or upgrade or add storage, to make room." A file's refusal says sizes the same way and names Trim Unused Files. A refused file now shows these words; before, any refused upload read "File upload failed: 400 Bad Request".
        - **`Storage…`** is in the menu on hosted only. **The warnings** are checked when the page starts and each time it is shown again; the marks already said are kept with the vault's preferences (`pref.storage.marks_shown`), so another device doesn't repeat them.
        - Tried in a browser on a hosted vault limited to 10 notes and 1 MB: the 80% and 95% cards, the dialog, an eleventh note and a 2 MB file refused in those words, a 300 KB file taken.
    - **A request size limit: 101 MiB for any request that isn't a file, in every profile.** There was none: files stream in at any size (`app/api/streaming_upload.py`, left alone), but any other request was read whole, whatever its size. **Built 2026-11-30** (`UploadLimitMiddleware`, `app/api/upload_limits.py`): a larger one is refused before it is read, in words the page shows calmly; one that doesn't say its size is counted as it arrives.
    - **Link titles and site icons: 60 fetches a minute per vault on hosted,** the rest waiting. **Built 2026-11-30** (`app/services/fetch_pace.py`): every title and icon lookup takes a turn before it starts, and one still waiting when the server stops is dropped, so a stop is never held up.
    - **The database cache:** sized from the container's memory, set through the environment; personal installs unchanged (`PRAGMA cache_size=500000`, up to about 2 GB a connection). **Built 2026-12-01** (`app/db/cache_size.py`): on hosted a connection's cache is `METALIST_DATABASE_CACHE_MIB` MiB, and 64 MiB without it (the hosted service's suggestion until its memory tiers are decided: a process there has a hard memory limit and no swap). A value that is no positive whole number stops the start. For scale: a typical process uses about 150 MB, and the plan limits are meant to keep a full base vault under about 400 MB and a full larger one near 1.6 GB. The container's memory is the hosted service's figure.
    - The restart after a restore needs nothing: restore is refused on hosted.
  - **A database upgrade on hosted makes no safety backup** (decided 2026-12-02, the maintainer; built the same day, `app/db/upgrade_snapshot.py`). The service's snapshot before a deploy is the safety copy. Personal installs keep their three copies as before.
    - **The deploy says the snapshot is confirmed:** `METALIST_UPGRADE_SNAPSHOT_CONFIRMED=<the database version the snapshot holds>`, for example `22` (the name and the value agreed with the hosted service, 2026-12-02). MetaList upgrades only when it equals the vault's own database version. It is a version, not a yes, so one left set from an earlier upgrade allows nothing later.
    - **Without it, a vault that would upgrade doesn't start:** the start stops with exit status 4 (`EXIT_UPGRADE_NEEDS_SNAPSHOT`, which the hosted service tells apart from a failure) and one line naming the vault, its database version and the variable with the value it needs. The vault stays at the version the release before left it at, which can still open it. Nothing sets up this release's tables in it first: the check is where every opening of a vault sets up its tables (`schema.initialize_schema`), and before that in the launcher and at the vault server's start.
    - **A vault that needs no upgrade starts without it** (a new vault, or a release that leaves the database version alone).
    - **When the upgrade runs:** for a vault with a password, at the person's next sign-in, which can be days after the deploy; for one whose password was never set, at the start. So the snapshot has to be kept until the vault has upgraded.
    - **The snapshot itself is built (2026-12-02):** the start that stops with status 4 writes a `before_upgrade` snapshot into the vault's snapshot area first and prints its id, unless the one that holds the vault as it is still waits there. A hosted vault also takes one at a stop it was asked for, at a start after a stop that took none, every hour in which something was written, and when the uploader asks; a start that serves the vault removes the snapshot folders a stop left unfinished (`commit-and-shutdown-protocol.md` §4 and §4.1).
    - Tried 2026-12-02 on a hosted vault with a password, marked one version older: no variable and a variable saying another version each stopped the start with status 4 and left the database file byte for byte as it was; with the vault's version, it started, upgraded at sign-in (a vault with no password: at the start) and made no `backups` folder. The first try found the launcher setting up tables before the vault server's own check, hence the check in `initialize_schema`.
- **What the service's proxy answers for a vault that is stopped or starting (decided and built on MetaList's side 2026-12-02):** `503`, `Content-Type: application/json`, body `{"restarting": true}`. The page takes it as a lost connection: it keeps the typing and sends it once the vault answers (`commit-and-shutdown-protocol.md` §2.3). Any other 502 or 503 shows as an error.
- **The hosted service's own code lives in another repository (decided 2026-11-28, the maintainer):** the control plane and all hosted infrastructure are together in one public repository of their own (`metalist-hosted`, under the Functional Source License, FSL-1.1-MIT; MetaList stays MIT). None of it goes in this repository, and no doc here plans any of it.
  - The hosted service runs only tagged MetaList releases from PyPI, as anyone else would.
  - **What MetaList offers it is an interface between two repositories:** how a container starts a vault, the health route, the environment variables, lock and unlock, backups, and the timing of deploys and restarts. Keep it written down here and compatible from one release to the next.
  - Account IDs, state and secrets go in neither repository.
  - **Linux arm64 is a platform a release can fail on** (decided 2026-12-02, the maintainer; the hosted service's servers are arm64): the release checks run the Python unit suite and the installed-package and update checks there on both Python versions, and the JavaScript suite and sanity gates once (`docs/testing/compatibility-gates.md`).
- **Self-hosting is community-only (agreed 2026-10-27):** one short page, no Docker image or installer; the §3 fixes still happen. The page: `self-hosting-page.md`.

Everything not marked *agreed* is proposed; adjust what reads badly.

Written from a read-only look at the code, without running it. A sweep found these items, and the ones marked ✓ were re-checked by hand. Check every reference before relying on it; build only what's missing.

---

## 0. Background

- **`METALIST_ENVIRONMENT`** (`development` / `production`, `app/startup_environment.py`) says how the server is run. It turns debugging aids on or off. Nothing says **where** the server runs, and several behaviours assume it's the person's own computer.
- **`@shell`** is off unless started with `--enable-shell` ✓ (`main.py`, `app/security/shell_execution.py`), and shell requests must come from loopback (`app/api/routes/notes.py`, around line 246).
- **`docs/future-plans/hosted-own-copy.md`** already describes a hosted mode for backups. This note makes it one general setting, and that plan uses it.

## 1. The setting (agreed)

| Profile | Where the server runs |
|---|---|
| `personal` | The person's own laptop or desktop. They sit at it; it may also serve their phone over Wi-Fi. |
| `self-hosted` | The person's own server in the cloud (a VPS), reached over the internet. No screen, no desktop apps, no terminal under systemd or Docker. |
| `hosted` | The hosted service: one container per user, run by the operator. |

- **One setting,** proposed as `METALIST_DEPLOYMENT=personal | self-hosted | hosted`, default `personal`. Validate it like `METALIST_ENVIRONMENT`, rejecting unknown values.
- **Set by whoever installs the server: environment or launch configuration, never a user setting** (agreed). Nothing in the UI can change it.
- **Don't infer it from the network.** A laptop serving its phone binds beyond loopback and is still `personal`.
- **Independent of `METALIST_ENVIRONMENT`:** a hosted test environment is `hosted` + `development`.
- Print it at startup next to the environment line.

## 2. Per profile (agreed)

| | personal | self-hosted | hosted |
|---|---|---|---|
| `@shell` | Opt-in with `--enable-shell`, as today | **Never, for launch** (§2.1). Refused as on hosted | **Never.** The flag is refused at startup and the shell routes refuse |
| Backup folder | Yes | Yes: a path typed on the server | **Refused by the server** (`hosted-own-copy.md`) |
| Download Your Own Copy… (the vault as one backup archive, through the browser) | No: Back Up Now… | No: Back Up Now… | Yes (built 2026-12-03) |
| Native folder picker | Yes | No: hide it and type a path | No |
| Synced-folder suggestions (built: `Back Up Now…` in `docs/ui/command-palette.md`) | Yes | No | No |
| Backup Reminder default | Weekly | Weekly | Off, per `hosted-own-copy.md`. The server supplies the default instead of the browser constant. There it is `Remind Me to Keep My Own Copy` |

### 2.1 `@shell` on self-hosted (proposed; not for launch)

**Decided 2026-12-02 (the maintainer, as passed on that afternoon): for launch, `--enable-shell` is refused on `self-hosted`, as on `hosted`.** The guarded version below gets built only if someone asks for it.

**Built 2026-12-02** (`app/security/shell_execution.py`, `refuse_shell_on_a_server`): on every profile but `personal`, `--enable-shell` stops the start ("@shell runs only on a person's own computer: remove --enable-shell, or leave METALIST_DEPLOYMENT unset"), so does `METALIST_SHELL_ENABLED` left in the environment, and the shell routes refuse. Tests: `tests/unit/test_deployment_profile.py`. Tried on a throwaway self-hosted vault: the start stopped with that message.

- **At startup,** `--enable-shell` on `self-hosted` makes the person confirm that `@shell` runs commands on this server for anyone who can sign in. With no terminal, it needs an explicit second flag or variable.
- **A small indicator** shows in the app while `@shell` is on.
- **It needs a vault password.**
- **The loopback check won't work behind a reverse proxy on the same machine,** where every request looks local. Please verify. Self-hosted opt-in replaces the loopback requirement with "signed in to a vault with a password". Personal keeps the loopback check.

## 3. Before anyone runs `self-hosted` on the internet

In rough priority order:

1. **The first visitor can claim a vault** ✓. Startup creates a passwordless `default` vault (`_bootstrap_default_namespace_if_empty`, `main.py`). Setting the first password needs no sign-in while there is none (`app/api/middleware/auth.py`, the `password/create` exception).
   - On `self-hosted`, require a one-time setup code, printed at startup and written to a file in the data directory, and needed to create the first password. **Decided 2026-12-02 (the maintainer, as passed on that afternoon); built the same day** (`app/security/setup_code.py`; tests: `tests/unit/test_setup_code.py`, `tests/unit/setup_code.test.mjs`):
     - **The code** is four groups of five letters and digits, none easily misread (no 0 or O, no 1, I or L, no U), about 98 bits. It is the file `setup-code.txt` in the vault's folder, readable by the account that runs MetaList only.
     - **A vault's server makes it when it starts** with no password and prints `Vault <name> has no password yet. Setup code to create it: … (also in <path>)`. The same code stays until it is used, so a restart prints it again. When MetaList starts every vault at once, each vault's line goes to its log, and the launcher prints the lines again under its table (`main._print_waiting_setup_codes`).
     - **The screen that creates the password has a third field, Setup code** (`index.html`, `asks_setup_code`; its tooltip says where the code is). The page sends it beside the password as the header `X-Metalist-Setup-Code`, as letters and digits in capitals, so dashes, spaces and case never matter (`setup-code.js`).
     - **Both routes that create the first password refuse without it** (`_require_setup_code`, `app/api/routes/auth.py`): "Enter the setup code MetaList printed when it started", or "That setup code doesn't match. It is in setup-code.txt in the vault's folder on the server." The message never names the server's path.
     - **Once the password is set the file is removed.** A start that finds a vault with a password removes a code a stop left behind.
     - **A vault that loses its password while running** (a restored backup that has none) gets a new code when the screen is next shown or a creation is tried, so the code the screen asks for is always one whoever runs the server can read.
     - `hosted` asks for none (the account sign-in is in front). `personal` asks for none.
   - Personal stays as today.
2. **Passwordless vaults hand out full sessions** (`POST /auth/session`; the no-login render in `app/main.py`).
   - A vault without a password serves nothing: the hosted refusal is widened to every profile but `personal`. **Decided 2026-12-02 (the maintainer, as passed on that afternoon); built the same day:** off `personal`, `POST /auth/session` refuses (`refuse_opening_a_vault_without_a_password_on_a_server`) and the page opens on the form that creates the password (`sets_first_password_at_sign_in`; `setsFirstPasswordAtSignIn` on the page). On `self-hosted` the form sends the password itself, with the setup code; on `hosted` the derived key, as before.
   - **Decided while building: Remove Password is refused on `self-hosted` too** (`refuse_removing_the_password_on_a_server`, on both removal routes; the page leaves the command out, `canRemovePassword`). Removing it would leave a vault that serves nothing, and its owner shut out until someone reads a setup code off the server. Reported to the maintainer's planning the same day.
   - A backup with no password restored on `self-hosted` leaves such a vault: it shows the form that creates a password, with a new setup code.
   - `hosted` never has plaintext vaults.
3. **Vault names and vault launching are public** ✓ (`/auth/login-namespaces`, `/auth/login-namespaces/open`, `/namespace-deleted/open` in `PUBLIC_EXACT_PATHS`).
   - Listing vault names and starting a stopped vault need a sign-in to some vault on that server; a visitor sees only the vault whose address they opened. **Decided 2026-12-02 (the maintainer, as passed on that afternoon); built the same day:** off `personal`, `GET /auth/login-namespaces` names the one vault whose address was opened, wherever the request came from (`namespaces_shown_before_sign_in`), and `POST /auth/login-namespaces/open` refuses (`refuse_opening_another_vault_before_sign_in_on_a_server`: "Sign in to this vault first; another vault opens from inside it"). Someone signed in lists and opens vaults from inside one, as before (`/auth/namespaces`, `/auth/namespaces/open`, which need the sign-in).
     - **As built, the sign-in is to the vault being asked.** Each vault is its own server and knows only its own sign-ins, so a sign-in to vault A does not show vault B's sign-in screen a list. From inside A the person opens B, which starts it and shows B's sign-in screen.
     - `/namespace-deleted/open` and `/namespace-renamed/open` stay open without a sign-in: each needs the id of a deletion or rename, which only the signed-in person who started it was given.
   - On `hosted`, the account login sits in front of everything.
4. **Terminal prompts at startup** (`_prompt_for_missing_namespace_launch_profiles`, `input()` in `main.py`). Never prompt outside `personal`: assign or fail with a clear message. **Built 2026-11-29:** outside `personal` a vault with no saved ports gets the suggested ones, as `default` always did, and the startup says so; `personal` still asks.
5. **"Today" is the server's day** ✓. It's used by `local_today()` (`root_date_filter.py`), day groups (`root_sorting.py`), search-history dates (`search_history.py`) and export filenames (`html_export.py`). A cloud server runs in UTC.
   - Use the browser's time zone for everything a person sees, in **all** profiles; it helps personal users who travel too.
   - Reminders already take the client's offset.
   - **Built 2026-11-29, in all profiles.** Every request names the page's IANA zone (`X-Metalist-Time-Zone`, `buildSessionHeaders` in `session-auth.js`); the auth middleware refuses an unknown one with 400 and holds it for the request (`app/services/viewer_time.py`). Today, the date ranges, day groups, search-history days, export names and times, a year left out of a typed date, the password audit's day and "changed since" in Import Again all read the viewer's clock, each date with its own daylight-saving offset. Work no page asked for uses the server's zone. The IANA database comes from the system, or from the `tzdata` package where there is none (Windows). Tests: `tests/unit/test_viewer_time.py`.
6. **One session per vault** ✓: `create_token` clears every other token (`app/services/tokens.py`). This is already agreed in `design/multi-view-editing.md` (several devices; sign-out per device). Mentioned here so it isn't fixed twice.
7. **Sessions never expire by default.** Outside `personal`, default to an idle timeout. **Decided and built 2026-12-02** (the maintainer: "Yes, 24 hours"): on `self-hosted` and `hosted` a vault whose owner never chose starts with a 24-hour idle timeout; `personal` keeps none. The owner changes it with Session Idle Timeout… as before, shorter or off, and a saved choice, off included, wins (`app_settings.session_timeout_minutes` is empty until chosen, so no database change). 24 hours is the longest the setting takes. `idle_timeout_default_minutes` (`app/deployment_profile.py`), `app/services/session_timeout_service.py`; tests: `tests/unit/test_session_timeout_service.py`. Tried on a throwaway self-hosted vault: a new sign-in expires in 1,439 minutes, and Off saved by the owner holds through a restart.
8. **Certificates, proxies and URLs:**
   - Startup auto-generates a self-signed certificate (`ensure_default_tls_pair`).
   - Non-loopback HTTP redirects to `https://host:<https_port>` (`resolve_https_redirect_url`), which can loop behind a TLS-terminating proxy.
   - Vault URLs are built as `http://127.0.0.1:<port>` (`_build_browser_url`), and the startup "local URL" shows `127.0.0.1`.

   On `self-hosted`:
   - Default to no self-signed certificate.
   - Trust a configured proxy.
   - Take one public base URL setting and use it for redirects, vault links and the startup message.

   **Decided 2026-12-02 (the maintainer, as passed on that afternoon); after launch:** no self-signed certificate unless asked for, and one public-address setting used for redirects, vault links and the startup message.
9. **Login rate limits are per IP**, and behind a proxy everyone shares one. Use the forwarded client address from trusted proxies. **Checked 2026-11-29: this already holds** once the proxy is named in `METALIST_FORWARDED_ALLOW_IPS`: the server then takes the client's address from the proxy's forwarded header (`proxy_headers`, `_run_main_listener`), and the limit's key is that address (`_login_rate_limit_key`, `app/api/routes/auth.py`). With the proxy not named, every visitor shares the proxy's address.
10. ~~**Network settings persist in `network-settings.json`**~~ Done differently (2026-11-13): the file and `METALIST_HOST` are retired; each vault says whether it is shared, in its launch profile (`docs/security/README.md`, "Sharing on the Network"). **Open for self-hosting:** a container must listen beyond its own loopback before anyone can reach Manage Vault Ports to share a vault, so a server deployment needs a way to share its first vault without the UI. **Decided 2026-12-02 (the maintainer, as passed on that afternoon):** a start option that sets a vault's own Shared setting, which then shows in Manage Vault Ports like any other, so nothing is shared without showing it. **Built the same day:** `--share`, with a named vault (`metalist --vault notes --port 8000 --share`; `apply_main_cli_args_to_environ`, `app/server_runtime.py`). It switches the setting on and the setting is kept, so a later start without it leaves the vault as its owner has it, and unticking Shared in Manage Vault Ports holds until a start says `--share` again. Without a named vault it stops the start: it never shares whichever vault would have started. On every profile; on `hosted` the profile already decides. Tests: `tests/unit/test_server_runtime.py`.

## 4. Hosted (direction only; with the hosted build)

With one container per user, a signed-in user controlling "the server" controls only their own container, so managing their own vaults is fine. What the operator must own:
- **No self-update from the browser.** `POST /auth/app-update` stops every vault, downloads `uv` and reinstalls. Turn that off, and stop the public `/auth/app-update/check` calling PyPI on page load. Images are shipped; updates follow the hosted update plan.
- **No port picking, process launching or killing by port.** No `/namespaces/ports`, no `lsof`/`ps`-based eviction (`_evict_processes_listening_on_port`), no `os.execv` restart after a restore. The container supervisor restarts. (On `self-hosted`, fail with a message rather than kill a foreign process.)
- **Every vault is shared, and users cannot change it** (the maintainer, 2026-11-13). The operator's proxy is the only way in, so each vault listens beyond the container's loopback from its first start. The `hosted` profile decides that, not the vault's `shared_on_network` (`resolve_vault_bind_host`, `docs/security/README.md` "Sharing on the Network"), and the Shared box goes with the rest of Manage Vault Ports. Every visitor reaches MetaList through the proxy, so the "another computer sees only shared vaults" filter shows every vault there. A server or container on `self-hosted` has the same first-vault problem (§3 item 10), so a setting the profile reads may serve both.
- **Sizing:**
  - `PRAGMA cache_size=500000` ✓ (`app/models/database.py`) is roughly 2 GB per connection.
  - ~~Every JSON block render spawns `python -m json.tool` (`structured_note_renderers.py`); parse in process, in every profile.~~ **Done 2026-11-29:** parsed in process, laid out as `json.tool` did; JSON nested past the parser shows "Invalid JSON" ("Nested too deeply to read") instead of a traceback.
  - The memory-breakdown endpoint holds the write lock for seconds; hide it.
- **No server paths in errors** (`http_error_diagnostics.py`; backup route messages).
- **Quotas:** storage per account, a general request-body limit, and rate limits on link-title and favicon fetching.
- **Refuse to start with `TEST_MODE`,** which mounts `/dev/*` and a public `/test/reset`.

## 5. Already good, keep it

- **`resolve_public_http_target`** (`app/services/public_http.py`) refuses non-global addresses for every outside fetch (link titles, favicons, remote images, the AI web tool), pins the checked IPs and rechecks redirects. One question to verify: NAT64 `64:ff9b::/96` counts as global.
- **AI provider endpoints come from the catalog,** never typed in.
- **Host-header allowlist; no CORS.**

## 6. Small bugs noticed (any profile)

**All fixed 2026-11-29.**
- The runtime folder fell back to the shared `$TMPDIR/metalist-runtime` unless `METALIST_DATA_DIRECTORY` was set (`server_runtime.py`). It is now always `<data folder>/runtime`. It holds only the status of vault delete and rename jobs (the newest 10 of each), so the move loses nothing.
- The encryption-audit CLI default ignored `METALIST_DATA_DIRECTORY` (`encryption_audit.py`); it now audits the data folder MetaList uses.
- `CRASH_SERVER_ON_FAIL`, `DEV_ENFORCE_INTEGRITY_CHECKS` and `DISABLE_UNDO_SNAPSHOT` were read but never used (`config.py`): removed, with the README's line for the first.
- `_LOOPBACK_BIND_HOSTS` listed `0.0.0.0` and was unused (`server_runtime.py`): removed.

## 7. Acceptance checks

- `METALIST_DEPLOYMENT` unset → `personal`. An unknown value refuses to start. The value prints at startup.
- `hosted` + `--enable-shell` refuses to start, and the shell routes refuse requests.
- `self-hosted` + `--enable-shell` refuses to start, as on `hosted` (for launch; §2.1's guarded version only if someone asks).
- `self-hosted`, fresh data directory: a visitor can't create the first password without the setup code, and the vault list isn't shown before sign-in. **Tried 2026-12-02** on a throwaway vault started with `--share`: the start printed the code and listened on every address; the page opened on New password, Confirm password, Setup code; no code and a wrong code were each refused in words; the right code typed in lower case with spaces created the password and opened the vault; the file was gone; the sign-in screen's list named that vault alone and refused to open another; Remove Password was refused; a restart without `--share` printed no code, still listened on every address, and showed the plain sign-in form.
- `self-hosted` under a process with no terminal starts without prompting.
- A server in UTC and a browser at UTC−7 at 21:00 local: "today" and a new note's day group are the browser's day.
- `hosted`: the backup folder routes and the folder picker refuse, and the reminder defaults to off.

## 8. Invariants

1. The deployment profile comes from whoever installs the server, never from a user setting.
2. `hosted` never runs `@shell`, writes to a path a user supplies, updates itself or kills processes.
3. A server reachable from the internet never hands a vault to its first visitor.
4. Dates a person sees follow the person's time zone, not the server's.

## 9. Checked 2026-10-27 (filed from the inbox)

- **Confirmed** (each found in the code): `METALIST_ENVIRONMENT` (`app/startup_environment.py`); `--enable-shell` (`main.py`) and `app/security/shell_execution.py`; the loopback check for shell requests (`app/api/routes/notes.py`); `_bootstrap_default_namespace_if_empty` and `_prompt_for_missing_namespace_launch_profiles` (`main.py`); the `password/create`, `login-namespaces` and `namespace-deleted/open` exceptions (`app/api/middleware/auth.py`); `local_today` (`root_date_filter.py`), `root_sorting.py`, `search_history.py`; `create_token` clearing every other token (`app/services/tokens.py`); `DEFAULT_TOKEN_EXPIRY_MINUTES = 0`; `ensure_default_tls_pair`, `resolve_https_redirect_url`, `_build_browser_url`; `network-settings.json` (`app/network_settings.py`); `/auth/app-update`; `_evict_processes_listening_on_port`; `os.execv`; `PRAGMA cache_size=500000` (`app/models/database.py`); `json.tool` (`structured_note_renderers.py`); `/test/reset`; `resolve_public_http_target` (`app/services/public_http.py`); `metalist-runtime`, `_LOOPBACK_BIND_HOSTS`; `CRASH_SERVER_ON_FAIL` (`app/config.py`).
- **Wrong path:** `http_error_diagnostics.py` is `app/security/http_error_diagnostics.py`.
- **Already filed, so build them once:** the hosted backup mode (`docs/future-plans/hosted-own-copy.md`, which §4 belongs with) and several sessions per vault (`docs/design/multi-view-editing.md`, §3 item 6). The synced-folder suggestions (§2) were built 2026-10-29 (`Back Up Now…` in `docs/ui/command-palette.md`).
- **When built:** a server-supplied Backup Reminder default (§2) and any new setting stored in a vault database are schema changes under AGENTS.md's "Database Schema Changes Require a Version Bump"; an environment variable is not.
- **No longer open (decided 2026-12-02 (the maintainer, as passed on that afternoon); each is marked where it stands; all but item 8 built the same day):** before launch on `self-hosted`, the one-time setup code for the first password (§3 item 1), no serving of a vault without a password (item 2), and a sign-in before vault names are listed or a stopped vault is started (item 3); for launch, `--enable-shell` refused on `self-hosted` (§2.1); after launch, no self-signed certificate unless asked for and one public-address setting (item 8); and a start option that shares a vault (item 10). The idle-timeout default (item 7) was decided and built 2026-12-02.
