# Security Architecture

Residual security work and the conditions that should
trigger a new threat-model review are tracked in
[`FUTURE-SECURITY-WORK.md`](FUTURE-SECURITY-WORK.md).

## Overview

This document describes the security architecture for MetaList3's password protection and note encryption system. The system uses a two-key architecture to provide strong security while maintaining good performance.

## Current Security Posture (Implemented)

- At-rest data encryption uses AES-256-GCM for note content, note tags, and ontology rules.
- Password-derived key material uses Argon2id with persisted per-vault KDF profile metadata (`vault_version=3`, `kdf_algorithm=ARGON2ID`, memory + parallelism fields).
- `/api2/auth/login` is rate-limited by the trusted request-client address. The built-in HTTPS proxy replaces supplied forwarding headers with the socket peer; the application does not parse a user-supplied first hop.
- Runtime hardening runs at startup:
  - core dumps disabled on POSIX
  - optional macOS checks for encrypted swap and no RAM-to-disk hibernation behavior.
- Before any namespace restart/launch work, `main.py` prints its resolved
  `METALIST_ENVIRONMENT`. Development mode also runs source-level startup
  sanity gates; production mode skips them:
  - Python AST/default/transaction-route rules
  - JS tree-sitter sanity rules for `try/catch`, default params, destructuring defaults, and defaulting operators.
- New or changed passwords require 12–72 characters and zxcvbn score 4 in every mode. Existing passwords can still unlock their namespaces.

## Two-Key Encryption System

### What “encrypted at rest” covers

Namespace password protection uses field-level AES-256-GCM encryption, not
whole-file SQLite encryption. Protected payloads include note bodies and
accepted/proposed tags, ontology text, attachment titles/metadata/bytes, saved
tab state, tag activity, reminders, cached link URLs/titles and site icons, client preferences
and persisted AI API keys (one slot per provider: OpenAI, and from database
version 11 Claude and Gemini), and from database version 15 each model's saved rate limits
(`app_settings.provider_rate_limits_json`: endpoint, model and its limits per minute, which
say which models you use), and from database version 16 each model's saved timing
(`app_settings.model_timings_json`: endpoint, model, its startup cost and time per token), and from database version 24 the vault's
own time zone (`app_settings.vault_time_zone`: an IANA zone name, which says where its owner lives). The authoritative payload/schema inventory is
in `app/encryption_audit.py`.

A folder dropped on the page for import is encrypted while it waits, with or
without a vault password: its ticked files are kept under random names, with
their keys and real paths only in the server's memory, in a holding folder in the data
directory (`import-uploads-by-vault/<vault>/`, each vault's own since 2026-11-27, `app/services/import_uploads.py`) until the
import walkthrough closes (cancelled or imported), the vault locks or the server restarts.

Structural and operational metadata remain readable: note IDs, hierarchy/order,
collapse flags, timestamps, namespace names/ports, schema/vault versions and
cryptographic metadata. Attachment filename/MIME metadata is inside an encrypted
payload; this is distinct from readable database structure and container sizes.
Excalidraw diagram previews (`file_previews.preview_data`) are encrypted like
attachment bytes; their file ID, light/dark variant, SVG MIME type and the file
content revision counter are readable structural metadata.
Files' text for search (`file_texts`, database version 13: a PDF's extracted text and a bloom
filter of its four-letter pieces) encrypts both the text (`text_data`) and the filter
(`filter_data`): a filter can be asked whether a file holds a word. Their file ID, whether the
text was cut at its 5 MB cap (`is_cut`), the file content revision it was read from and its
time are readable structural metadata. At login only the filters are decrypted into memory;
a file's text is decrypted only when a search's filter check says it may match, and kept in a
bounded cache; both are dropped when the vault locks (`app/services/file_text_search.py`).
From database version 14 the versions of the reader and of the filter that made a file's text
(`file_texts.reader_version`, `filter_version`) are readable structural metadata too.
A PDF's first page drawn as a picture for galleries (`file_first_pages`, database version 18) is a
blob, encrypted like the PDF itself; its file ID, the picture's MIME type (empty for a PDF that
could not be drawn), the file content revision it was drawn from, the drawing's version
(`drawer_version`) and its time are readable structural metadata. It is drawn by a process of its
own (`app/services/pdf_first_page_worker.py`) that gets the PDF on stdin and answers the JPEG on
stdout: the PDF's bytes and the picture are never written to disk unencrypted.
The AI conversation (`ai_chat`, database version 19: one row, the vault's chat as saved by
`app/services/ai_chat.py`) encrypts its whole payload (`state_json`): messages, summaries, the
agent's records and the IDs of the notes the AI could see. Its row ID and save timestamps are
readable structural metadata. Clear Chat deletes the row.
Where each import's notes came from (`import_origins`, database version 21: a row per import,
written by `app/services/import_origins.py`) encrypts its whole payload (`state_json`): the
folder's name, the folder it went into, each file's path, fingerprints of the file and of its
notes, and the root notes' IDs. Its row ID and the import's time (`created_at`) are readable
structural metadata. Setting or removing a password rewrites every row.
Whether a vault is shared on the network (`namespace_launch_profile.shared_on_network`,
database version 20) is readable structural metadata, beside the vault's ports: a vault's
server reads it before the vault is unlocked, to choose where it listens.
Site icons beside link titles (`link_icons`, database version 12) encrypt the site
(`origin`) and the icon (`icon_png`) like link titles; their lookup status, last
error kind, failure count and check timestamps are readable structural metadata.
Without a namespace password, ordinary note/file payloads are plaintext at the
MetaList layer. OS disk encryption is separate.

Encryption provides confidentiality and per-value integrity: an encrypted value
cannot be read, forged or altered without the key. It does not authenticate the
database as a whole. Encrypted values are not bound to their table, column or
row, and structural metadata is unauthenticated, so someone who can write the
database can rearrange or roll back its contents without the password. See
[database integrity](FUTURE-SECURITY-WORK.md#deferred-database-integrity).

Backup creation copies SQLite snapshots without decrypting encrypted payloads
or adding whole-archive encryption. Protected snapshot payloads remain encrypted;
plaintext snapshots remain plaintext. The tar/gzip container's manifest and
structural metadata are readable. Historical archives keep their original state
and password; adding/changing the live password never rewrites them. See the
immutability and recovery sections for historical copies and temporary rollback
images. On the hosted service a snapshot for the service's uploader is the same
kind of copy (`docs/ready-to-build/commit-and-shutdown-protocol.md` §4.1): the two
databases as they are, encrypted payloads still encrypted, needing no key. Its
`manifest.json` is readable and holds the vault's name, the database and MetaList
versions, each database's size and checksum, and the stored files' random names;
the vault's own `current-snapshot` file holds a snapshot's id and each database
file's size and time. Neither holds note content. In the snapshot area MetaList
deletes one thing (approved 2026-12-02): at a start that serves the vault, a
snapshot folder a stop left with no `manifest.json`
(`snapshot_area.delete_unfinished_snapshot_folders`). A finished snapshot, a
request file and anything not named as a snapshot is are never removed; the
`BKP001` gate refuses any other deletion in the files that handle snapshots.
At-rest encryption does not imply protection of unlocked process memory,
exported HTML, downloaded files, clipboard copies, or every historical disk byte.
Exports and prints hide `@password` and `@username` values as a fixed `••••••••`
(no length) unless the user checks Include Unredacted ... in their dialog;
included ones are plain text.

The agent's on-demand privacy skill mirrors this distinction rather than claiming
that backup/attachment protection is undocumented. Product facts do not establish
the user's current password state or constitute a personal security audit.

### Key Components

1. **KEK (Key Encryption Key)**
   - Derived from user's password using Argon2id with configurable time-cost (currently 3)
   - Uses a dedicated `kek_salt` (distinct from the auth verifier salt)
   - Never stored on disk - only derived transiently during login/password change operations
   - Used solely to encrypt/decrypt the DEK
   - Not retained after unwrapping the DEK

2. **Auth Verifier**
   - Used only to verify a password attempt during login
   - Computed as `Argon2id(password, auth_salt, auth_iterations)` and stored in the DB
   - Uses a dedicated `auth_salt` (distinct from `kek_salt`)
   - Provides a password guessing target (expected) but is not usable for unwrapping the DEK

3. **DEK (Data Encryption Key)**
   - 256-bit randomly generated AES key
   - Created once when password protection is first enabled
   - Stored in database encrypted by the KEK
   - Used for all note encryption/decryption operations
   - Remains constant even when user changes their password
   - Wrapped exactly once (the password). Adding a recovery key, passkey or
     second password first requires the `key_wrappers` table described in
     [deferred multiple unlock methods](FUTURE-SECURITY-WORK.md#deferred-multiple-unlock-methods-key_wrappers)

4. **Vault Metadata**
   - `vault_version` defines the wrapped-key format (current: `3`)
   - `kdf_algorithm` defines password KDF profile (current: `ARGON2ID`)
   - When encryption is enabled, these fields are required and enforced

### Encryption Flow

```
Initial Password Setup:
1. User sets password
2. Password → Argon2id (current config time-cost) → KEK
3. Generate random 256-bit DEK
4. Encrypt DEK with KEK → Encrypted DEK
5. Store Encrypted DEK + Argon2id cost metadata in database
6. Use DEK to encrypt all notes with AES-256-GCM

Login Flow:
1. User enters password
2. Verify password via Auth Verifier (auth_salt + auth_iterations)
3. Derive KEK (kek_salt + kek_iterations)
4. Retrieve Encrypted DEK from database
5. Decrypt DEK using KEK
6. If `PRAGMA user_version` is behind, create an automatic namespace backup and run every database migration in order with the DEK. Once they succeed, older safety backups are trimmed (see Backup Immutability). On the hosted service no backup is made: the service's snapshot before the deploy is the safety copy, and a vault that would upgrade starts only when the deploy says a snapshot of it at its database version is confirmed (`METALIST_UPGRADE_SNAPSHOT_CONFIRMED`, `app/db/upgrade_snapshot.py`).
7. Purge obsolete SQLite pages/WAL data in the live database and advance its version. Historical backup files remain byte-for-byte unchanged.
8. Discard KEK; keep only DEK in memory for session.
9. Use DEK for all note operations.
10. If the server started with encryption enabled, cache + note-store hydration is deferred.
   - The client calls `/api2/auth/hydrate` after login.
   - The progress UI is always shown after password submission, including when the database is already current and hydration is fast.

Password Change Flow:
1. Verify old password using stored Argon2id time-cost
2. Decrypt DEK using old KEK
3. Derive new KEK from new password (current config time-cost)
4. Re-encrypt DEK with new KEK
5. Store newly encrypted DEK + new Argon2id cost metadata in database
6. Notes remain unchanged (still encrypted with same DEK)
```

### Performance Benefits

- **Successful login**: Separate Argon2id derivations for the auth verifier and KEK, using their stored salts/time costs and vault memory/parallelism profile
- **Note Operations**: Fast AES-256-GCM encryption/decryption using cached DEK
- **Bulk Operations**: No KDF work per note, just fast AES operations
- **Password Changes**: Only need to re-encrypt the DEK, not all notes
- **Cost Updates**: Password changes persist the chosen supported time cost and current configured memory/parallelism profile

## Cryptographic Details

### Argon2id Configuration
- **Algorithm**: Argon2id
- **Time Cost**: Configurable (currently 3), stored per password hash
- **Memory Cost**: 65,536 KiB
- **Parallelism**: 4
- **Salt**: 32 bytes, randomly generated per password
- **Output**: 256-bit key

### AES-256-GCM Configuration
- **Key Size**: 256 bits (from DEK)
- **Nonce**: 96 bits, randomly generated per encryption
- **Tag**: 128 bits for authentication
- **Mode**: Galois/Counter Mode (GCM) for authenticated encryption

### Database Storage

```sql
app_settings table:
- auth_verifier: Argon2id-based password verifier (not a KEK)
- auth_salt: Salt for auth verifier
- auth_iterations: Argon2id time-cost for auth verifier
- kek_salt: Salt for KEK derivation
- kek_iterations: Argon2id time-cost for KEK derivation
- vault_version: Wrapped-key vault format version (required when encrypted)
- kdf_algorithm: Password KDF profile name (required when encrypted)
- kdf_memory_cost_kib: Argon2id memory-cost parameter persisted per vault
- kdf_parallelism: Argon2id parallelism parameter persisted per vault
- encrypted_dek: DEK encrypted with KEK
- dek_nonce: Nonce used for DEK encryption
- dek_tag: Authentication tag for DEK encryption
- encryption_enabled: Boolean flag
- encryption_algorithm: "AES-256-GCM"
- client_preferences_json: Encrypted command-palette/UI preferences when password-protected
- client_preferences_encryption_nonce / client_preferences_encryption_tag
- command_palette_usage_json: Encrypted palette usage and query tokens when password-protected
- command_palette_usage_encryption_nonce / command_palette_usage_encryption_tag
- tag_prefix_settings_json + nonce/tag: Reserved encrypted tag-prefix settings payload

notes table:
- content: Encrypted note content (Base64)
- encryption_nonce: Per-note nonce for AES-GCM
- encryption_tag: Per-note authentication tag
- tags: Encrypted note tags (Base64)
- tags_encryption_nonce: Tags nonce for AES-GCM
- tags_encryption_tag: Tags authentication tag

ontology_rules table:
- rule_text: Encrypted rule text (Base64) when password protection is enabled
- rule_encryption_nonce: Per-rule nonce for AES-GCM
- rule_encryption_tag: Per-rule authentication tag

Important: if any note rows have `encryption_nonce/encryption_tag` (content)
or `tags_encryption_nonce/tags_encryption_tag` (tags) set, that field is
encrypted and unrecoverable without the DEK. The same applies to ontology rule
rows with `rule_encryption_nonce/rule_encryption_tag`. If the
`app_settings.encrypted_dek` fields are cleared while encrypted rows remain,
the server should refuse to start rather than display placeholders. When
password protection is enabled, new rule writes must be encrypted (no plaintext
writes).
```

## Security Properties

### Agent public-web retrieval

Agent web access defaults off. Contextual mode derives URL capabilities only from
user-authored messages and note/evidence objects that already passed search,
`@password`/`@username`, whitelist, blacklist, and text-redaction rules. A URL that exists
only in withheld content is neither disclosed nor authorized; the same public URL
can still be authorized independently when the user supplies it. Full mode may
search for and open public sources.

Retrieval accepts only public HTTP(S) targets. Each initial target and redirect is
normalized, DNS-resolved, rejected if it reaches private, loopback, link-local,
reserved, or metadata address space, and connected through the validated address
with TLS verification. Requests use GET without browser cookies, credentials, or
JavaScript. Response bytes, redirects, PDF pages, extracted text, batch size, and
concurrency are bounded.

Remote text is untrusted evidence. It cannot change system instructions, settings,
permissions, the frozen note scope, or contextual URL capabilities. Expected DNS,
network, HTTP, unsupported-format, and malformed-document failures are reported per
item; internal programming errors still propagate. Page evidence is held only in
bounded process memory and is cleared with its chat/auth disclosure lifecycle.

### Shell Execution

The server rejects `@shell` execution and shell-output polling unless the
top-level process was explicitly launched with `--enable-shell`. The source
or installed orchestrator propagates that capability to every namespace child without
persisting it in namespace data. It does not change where a vault listens: a
vault shared on the network (see [Sharing on the Network](#sharing-on-the-network))
still serves other computers its non-shell features.

`@shell` runs only on a person's own computer (`personal`). On a server (`self-hosted`
since 2026-12-02, `hosted` from the start) `--enable-shell` stops the start, so does
`METALIST_SHELL_ENABLED` left in the environment, and the shell routes refuse
(`app/security/shell_execution.py`, `refuse_shell_on_a_server`).

Shell start and status routes independently require both a loopback client and
a loopback request host. They also require password protection for the active
namespace. The execution check runs before the note is loaded and before the
shell-session service can start a host process. Passwordless namespaces,
remote clients, LAN-host requests, and launches without `--enable-shell` can
still render shell-tagged notes, but attempting to run one returns an inline
error response.

The built-in HTTPS proxy discards incoming `Forwarded` and `X-Forwarded-*`
headers, then writes `X-Forwarded-For` from the actual socket peer and
`X-Forwarded-Proto=https`. This prevents a LAN client from claiming a loopback
identity. With a shared vault and `--enable-shell`, use loopback HTTP on the host
laptop for shell actions and the LAN HTTPS address for remote non-shell access.

### Stored Note HTML

Stored note bodies use a strict shared allowlist in
`app/static/note-html-policy.json`:

- The browser loads the vendored DOMPurify build at startup and sanitizes note
  HTML before save, update, or split requests.
- The server independently sanitizes every create, update, restore, and legacy
  model write with nh3 before encryption/database persistence. Browser output
  is never trusted as the authoritative check.
- The two keep the same of every attribute value: the browser's verdict on each
  allowed attribute with a list of values is recorded by
  `tests/unit/note_attribute_rules_agree.test.mjs`, and
  `tests/unit/test_note_attribute_rules_agree.py` checks the server's whole
  cleaning against each. An address (`href`, `src`) is kept without outer spaces
  and never empty, and `data:` only as an image's own picture, never a link's
  target.
- Rows stored some other way (before sanitizing existed, under an earlier
  sanitizer, by a restore or an import) are sanitized
  once, at the first unlock of a database without the record for the current
  sanitizer: each row the sanitizer changes is stored sanitized (updated time
  kept) in the same write that adds the record to `namespace_content_migrations`.
  The record's id ends in the sanitizer's fingerprint (`note_html.py`, the policy
  file and the nh3 release), so a changed sanitizer gets one more pass. Later
  unlocks trust stored rows; `tests/unit/test_note_content_writers.py` lists every
  content writer and why what it writes is sanitized. Text extraction at unlock
  still refuses comments, scripts and styles, which the sanitizer never writes.
- Scripts, event handlers, forms, frames, SVG/MathML, arbitrary classes/data
  attributes, unsafe URL schemes, and unsafe CSS are removed. Formatting tags,
  links, tables, indentation, and bounded embedded image markup remain supported.
- What the browser receives is a rendering of that HTML (Markdown, embeds,
  references, file previews) or a chat reply rendered from the AI's Markdown.
  `app/security/rendered_html.py` sanitizes each rendering once more as it leaves
  the server: the stored policy plus only the renderers' own inert markup
  (buttons, `data-*` identifiers, ARIA, renderer class names, icon SVG shapes).
  See [html-sinks.md](html-sinks.md#server-html-sanitized-last).

HTTP responses also receive a nonce-based Content Security Policy. Scripts are
limited to same-origin files and explicitly nonced inline startup blocks;
objects, frames, base-tag replacement, and cross-origin form submission are
blocked. `X-Content-Type-Options`, deny-framing, no-referrer, and restrictive
Permissions Policy headers provide additional browser hardening. Inline styles
remain enabled because note formatting and existing templates require them, so
the sanitizer's CSS-property/value allowlist remains an important layer.

### Outbound Link-Title Requests

Automatic link titles fetch only normalized HTTP(S) URLs. For every initial URL
and redirect, MetaList resolves DNS once, rejects the entire result if any
address is loopback, private, link-local, reserved, or otherwise non-global,
and pins the actual TCP connection to the validated public address. The
original hostname remains in the HTTP request and TLS SNI/certificate check.
DNS failures stop the request instead of falling through to a second,
unvalidated lookup, and proxy environment variables cannot reroute the pinned
connection. Site icons (`app/services/link_icons.py`) use the same resolution,
pinning and redirect limit. A fetched icon is never served as fetched: it must
decode as a small raster image, or be an SVG drawn on the server, and is re-encoded
as a PNG. resvg (`resvg_py`), which draws SVG icons, reads local files an SVG names
in an `<image>` (an absolute path, or a relative one), so an SVG is drawn only when
it refers to nothing outside itself: no `DOCTYPE` or entities, no `image`,
`feImage`, `script` or `foreignObject` element, no `href` or CSS `url()` other than
`#id`, no `@import` or stylesheet instruction, at most 100 KB. Relative paths also
resolve in an empty temporary folder. The SVG itself is never stored or sent to
the browser (`link_icons._svg_icon_png()`).

### Outbound Leak Checks (Password Audit)

The Password Audit (`docs/ui/password-audit.md`) asks Have I Been Pwned whether a password has
leaked only when `Check leaks` is ticked in its panel: off by default, remembered per vault
(`pref.password_audit.check_leaks`). It uses the range API's k-anonymity model
(`app/usecases/password_audit.py`): for each distinct password the server hashes it with SHA-1 and
sends only the first 5 hex characters to `https://api.pwnedpasswords.com/range/<prefix>`, once per
distinct prefix, with `Add-Padding: true` (so the answer's size does not tell how many real matches
there are), a fixed `User-Agent` and a 10-second timeout. The service answers with every hash suffix
under that prefix; the comparison happens on this computer. No password and no whole hash leaves
the computer. An unreachable service or an answer MetaList cannot read marks the audit `leak check
unavailable` and checks the rest; it never retries elsewhere. While the panel stays open, the
answers (by whole SHA-1, in memory only) and the strength scores are remembered so updates ask only
about new passwords; they are forgotten when the panel opens again and, as every sensitive cache,
when the vault locks. Rows carry a `passwordId`, an HMAC of the password under a random key made
when the server starts and never sent anywhere, so the browser can follow a password across edits
without learning anything about it. Switching the weak threshold regroups
the results already held and asks nothing. The audit's results name notes by their first line and
tags, never a password, and no password reaches logs, problem reports or the AI.

### Sensitive Telemetry

MetaList writes one plain log (`<namespace>-server.log` in the logs folder, and the same lines on
the console), before and after login alike. Its content is guaranteed safe by an allow-list
that throws, not by care at each call site (`app/services/safe_log.py`, built 2026-11-11 from
`docs/ready-to-build/error-reports.md` section 6):

- Every record is one of MetaList's own events from the allow-list (`EVENTS`), each with typed
  fields: route templates as the app declares them (`/api2/notes/{note_id}/save`, never the path
  or query the browser sent), HTTP methods and statuses, request ids, timings, counts, flags,
  values from MetaList's own closed lists (start-up steps, undo op types), error class names
  and code frames. A loguru patcher checks each record before any sink sees it: free text, an
  unknown event, a missing or undeclared field, or a value outside its field's type raises
  `UnsafeLogRecord` where it was logged, and nothing is written. The error names the event and
  field, never the value. A route the app did not declare (`allow_route_templates`) throws too.
- Code frames are written relative to MetaList, its libraries (`site-packages/...`) or Python
  (`lib/...`); a frame anywhere else is `external`, so no folder outside the code (a home
  folder's name) appears. Exception messages and local values are never written: they may hold
  note content.
- Libraries never log as they are. `httpx` logs every URL it fetches (after login, links in
  notes), uvicorn's errors carry exception text: records from the logging module below WARNING
  are dropped, and a warning or error keeps only its package (from a closed list, else
  `other`), error type and code frames (`forward_standard_log_record`). uvicorn runs without its
  own handlers (`log_config=None`) and with its access log off. MetaList's own modules never
  log through the logging module: such a record throws.
- Python's warnings (`warnings.warn`, a library's included) go to the log as `python.warning`:
  the warning's class and where it was raised, never its message, which can name a value
  (`route_python_warnings_to_safe_log`, `app/services/diagnostics.py`). Before this
  (2026-12-05) they went to stderr as typed.
- Every request is one line when answered: status, method, route template, handler, duration,
  size and request id. Successful static-file loads are not logged (21,110 of 21,990 lines of
  one log were); a failed or slow one (1 s or more) is. Polls and edit locks are not logged.
  A slow request also logs how busy the computer and MetaList were, numbers only (CPU %,
  memory, swap), never a program's name; a problem report carries the same numbers for its
  slow requests and one reading taken as it is made (`docs/ready-to-build/error-reports.md`
  section 6a).
  A failed request is logged with its route, error type and code frames.
- Every answer carries its request id in an `X-Request-Id` header (not only a 500's
  diagnostic), so a failure the browser shows (`API call failed: 409 Conflict (request
  3fa2c1d0)`) matches its server line. Answers refused before the request log runs (an
  unknown host) have none.
- A canary test (`tests/unit/test_safe_log.py`) unlocks the logging state, saves a note with
  marker words in its text, tags and a link, searches for them, requests missing paths and
  query strings with them, fails a request with them in its message and fetches a URL with
  them through httpx: none appears in the console or the log file.
- Nothing else reaches a log file while a vault is unlocked. Plaintext fault logging is off,
  and every direct `stdout`/`stderr` write (`print`) becomes an independent `MLLOG1`
  AES-256-GCM envelope under the namespace DEK, using a domain-separated HKDF logging key and a
  fresh random nonce (whether those streams can go is open question 6 of
  `docs/ready-to-build/error-reports.md`). Until 2026-11-11 records also went to a
  `<namespace>-server.auth-*.log.enc` file per login; nothing could read those, they were
  never removed, and the logs folder's 512 MB start-up cap would have stopped MetaList from
  starting, so they are no longer written. Existing ones are left in place.
- Logout returns the process streams to plaintext only after decrypted runtime stores and the
  session key have been purged. Password removal and backup restore close the encrypted
  stream session after their sensitive work.
- Password-bearing request models use Pydantic `SecretStr`, so model rendering
  and JSON serialization cannot expose submitted login, creation, current,
  replacement, or removal passwords. Canary tests cover rejected login and
  password-change paths, and an AST regression test rejects direct password
  values passed to logging or `print` from the authentication modules.
- Search telemetry records counts and timings without search expressions, tags,
  or note text.
- Validation failures retain only the error type and field location. Rejected
  input, validation messages, and validation context are discarded before logging
  or returning a 422 response.
- Unexpected API 500 responses show the exception class and last application
  source line in the browser. They omit exception messages, local values, note
  content, and absolute filesystem paths; responses are marked no-store.
- Browser API/state debug logging is disabled by default. If enabled for
  development, it reports only request/response structure; shared mode logging
  discards caller-provided state and payload objects, and direct console calls do
  not serialize raw `Error` objects.
- A page in the phone layout sends `X-Metalist-Phone`, and the server refuses it editing tag
  relationships and rules, managing vaults, creating reminders and AI keys with 403
  (`app/api/phone_client.py`). A guard against the phone app's own mistakes, not a security
  boundary: the page says it is a phone itself, and a desktop may use those routes.
- Every request from a page names its IANA time zone (`X-Metalist-Time-Zone`), so the dates a
  person sees follow their clock (`app/services/viewer_time.py`). It is checked against the IANA
  database before any route runs; anything else is refused with 400. It is not stored, with
  one exception: the first browser to open a vault gives the vault its own time zone, the zone
  its tag rules and searches count days in (`app/services/vault_time_zone.py`, database version 24). That
  one name is stored as an encrypted payload (`app_settings.vault_time_zone` with its nonce and
  tag columns), readable only while the vault is unlocked. The browser zones its owner chose to
  keep it against are a client preference, encrypted with the others.
- `notes.revision` (database version 23) is an integer raised by every change the user makes to a
  note's text or tags: readable structural metadata. It says how often a note changed, not what
  changed. `GET /notes/{id}/revision` returns it to a signed-in view.
- `applied_changes` (database version 22) holds the change ID of each change a page sent (a
  random UUID from the browser, `X-Metalist-Change-Id`) and when it was applied: readable
  structural metadata, no content, kept 7 days (`app/services/applied_changes.py`; a page sends a
  change again only within a day, `change-resend.js`). A malformed
  change ID is refused with 400 before any route runs (`app/api/middleware/auth.py`).
- `/auth/status` names the server process's run (`server_run_id`, 128 random bits made
  at start, `app/services/tokens.py`), before sign-in. It says only whether the process
  restarted. A page signed out under a new run (a restart) signs back in where it
  stands: with a password, the login screen comes over the page, and the notes already
  shown stay in the page, hidden, until it is accepted. They were decrypted for that
  page before the restart, and no one asked to hide them. A page signed out under the
  same run (Lock, a session timeout, Sign Out of every device) is emptied and goes to
  Session locked at its next status check, about a second later while it is in view
  (`Auth.forceLogout`; since 2026-12-27 without waiting for a click). One exception: a page
  whose session timed out while it held unsaved text keeps that one note, and the search text
  and context names, in the tab's memory behind the login screen. Its other notes and the AI
  chat leave the page. The text is never written to browser storage or disk, and it is saved
  after the login. Anyone who can open developer tools in that tab can read it until then.
  `/auth/status` says `sign_in_timed_out` only to a request that carries the timed-out
  sign-in; the server keeps the hashes of those sign-ins in memory until it stops or
  restores a backup. A backup restore re-executes the server
  but keeps its run (`METALIST_RUN_CONTINUED_AFTER_RESTORE`, set only for that re-exec),
  so the pages it signs out are emptied too.
- Browser `sessionStorage` contains opaque tab/client identifiers and transition
  counters only. Legacy authentication keys are removed during authentication
  initialization; legacy preferences and command-palette usage are removed after
  successful migration into encrypted server storage.
- Browser CSP restricts fetch, XHR, WebSocket, and related connection APIs to
  MetaList's own origin plus local `data:` and `blob:` resources. External image
  and link-title retrieval therefore crosses the authenticated server boundary;
  browser JavaScript cannot directly send note data to arbitrary HTTP(S) hosts.
- Every response carries `Cache-Control: no-store, private`, `Pragma: no-cache`,
  and an expired `Expires` value. Browsers therefore must not retain decrypted
  API responses, file downloads, exports, pages, redirects, or error bodies in
  their HTTP caches.
- The one exception is MetaList's own program files under `/static/` (scripts,
  stylesheets, fonts, pictures shipped with MetaList), which hold no user data.
  The page loads them from `/static/v/<version>/…`, kept by the browser for good
  (`public, max-age=31536000, immutable`); an import map in the page sends
  `/static/js/` there too. The version is a fingerprint of every file's path,
  size and change time, worked out for each page, so a changed file gives a new
  version and the browser never runs a stale script. Files under an older
  version, and plain `/static/` paths, are answered `no-store` and `no-cache`
  (asked about again on each use). A missing file is never stored.
  `app/services/static_files_version.py`; the maintainer, 2026-11-12: over Wi-Fi
  the vault list came a second or more late, the page downloading its 318
  scripts again on every visit. Most scripts come joined into two of those files
  (`app/services/combined_scripts.py`, 2026-12-24), from the same address and under
  the same script policy: no inline, `blob:` or evaluated script.

### Application, Database, and Vault Versions

- Application release: `app/version.py` is the single source for the installed package and runtime UI; current release is `0.4.2`.
- Database schema/data: `PRAGMA user_version` is a monotonic integer managed by `app/db/migrations.py`; current version is `10`.
- Vault format: `VAULT_VERSION` remains an independent crypto compatibility number; current version is `3`.

Passwordless namespaces run pending migrations during startup. Encrypted namespaces remain usable for password verification at their old database version, then create a backup and run all intermediate migrations after the password unwraps the DEK. Migration functions are ordered, transactional, idempotent, and refuse databases newer than the running application.

Database migration `0 → 1` adds ciphertext metadata for client preferences, command-palette usage, and tag-prefix settings. Existing non-empty payloads are encrypted during the next successful namespace login. Password creation/removal also rewrites client state in the same direction as the rest of the namespace data.

Database migration `1 → 2` adds `namespace_content_migrations`, a namespace-local ledger for resumable content transformations. The ledger stores migration identity, status, timestamps, and aggregate counts only; it never stores note text or remote URLs. The stored-note sanitizing record (`stored-note-html-cleaned:` and the sanitizer's SHA-256 fingerprint) is readable structural metadata: it says which public sanitizer cleaned the namespace and how many rows that changed.

Database migration `2 → 3` removes the legacy search-history schema that exposed an unsalted deterministic query hash plus plaintext scores/timestamps and replaces it with an opaque payload table. Migration `3 → 4` intentionally deletes the incompatible query-score history and starts the tag-activity model empty. Tag activity is stored as at most one row with a random UUIDv4 and a versioned payload containing sparse per-day tag counts. In encrypted namespaces, the entire payload is protected with AES-256-GCM; its row UUID is authenticated as associated data, every rewrite uses a fresh nonce, and inspection reveals no dates, tag names, counts, or queries. Password transitions rewrite this aggregate payload with the rest of namespace state. After unlock, migration enables SQLite secure deletion, truncates the WAL, and vacuums only the live database. Historical backups and obsolete sidecars inside backup sets remain immutable; if restored, their database version is migrated only on the installed live copy.

### Backup Immutability

Existing backup archives are immutable. MetaList can create a new archive using exclusive creation, validate/read one, restore from one, or delete one through the explicit retention/delete or namespace-deletion workflow. Safety backups, the full copies in a vault's internal `backups` folder made by an upgrade at unlock and before an update, have one retention path of their own (approved 2026-11-08): nothing else would ever remove them, and one vault had reached 3.7 GB. `backup_service.trim_safety_backups_for_database` keeps the newest 3, after the newest passes the same size and checksum check as a restore and only once the upgrade has succeeded (`AuthService.run_authenticated_database_migrations`; for a vault with no password, its upgrade at start, `trim_safety_backups_once_vault_is_current` from `app/main.py`, approved 2026-11-11) or the updated MetaList has restarted (`metalist trim-safety-backups`, the updater's last step). Backups in a folder the user chose keep their own retention setting. The `BKP001` gate allows the upgrade path this import and no other backup operation; startup (`app/main.py`) may import only the passwordless backup and this trim, relative imports included. A renamed vault's archives keep the name they were made under; the rename records its former names (`former-names.json` in the vault folder, approved 2026-11-11), and in the vault's own backups folder, and only there, listing, restore and this trim match those names too (`_archive_names_of_vault`). It never rewrites, replaces, renames, repackages, migrates, touches, or changes permissions on an existing archive. A new archive is published by hard link (approved 2026-10-29): it is written to `<name>.partial` (opened with exclusive create), fsynced, and `os.link`ed to its name, which fails if that name exists, so a sync app never uploads a half-written archive and a crash never leaves a truncated one under a backup's name. Pre-update backups go through the same writer (`backup_service.create_verified_backup_for_update`), so they hold the same members as any backup (notes, `files/catalog.db` and every blob it names) and are then read back with a restore's size, checksum and integrity checks before the update installs. Pre-update backups made by MetaList 0.27.0 and earlier hold no files; restore refuses any backup without a catalog or files database over a vault that has files, since installing its empty catalog would delete them all. Only `backup_service.delete_partial_archives` removes `.partial` files, and it asserts each is one; the `BKP001` gate allows it and exclusive-create opens (`app/startup_sanity.py`), and still forbids writing to or deleting anything else. Login and database migrations do not enumerate user-configured backup folders.

Restore hashes the selected archive and every legacy sidecar before reading it, installs the database into the live destination, and hashes the sources again. Any byte change fails loudly. A restored passwordless database is migrated after installation; an encrypted older version stays locked and migrates after its own password unwraps its DEK. The source backup remains unchanged in either case. `BKP001` startup sanity rejects overwrite-capable archive modes, historical-backup transformation functions, backup-service imports from database migrations, archive replacement/move APIs, and deletion outside the explicit retention path. The gate cannot be suppressed.

No remote-image content migration is active. Remote HTTP(S) image URLs remain encrypted note content and image bytes are never added to namespace databases or backups. Browser CSP restricts image loads to same-origin, `data:`, and `blob:` sources, so a remote `<img>` inserted during paste or editing cannot contact its host directly. Before pasted HTML enters the editor, MetaList registers remote image URLs with the authenticated in-memory proxy, replaces their load-bearing `src` with opaque process-local `/api2/remote-images/{token}` references, and displays the response through an in-memory `blob:` URL. Storage sanitization restores the original remote URL in the encrypted note instead of persisting either temporary reference. View rendering likewise removes remote `src` values and exposes only opaque proxy paths. The authenticated proxy resolves tokens from memory, validates public DNS targets, pins connections, repeats validation after redirects, strips ambient browser credentials/referrers, caps transfers at 10 MiB and decoded dimensions at 16 megapixels, and verifies an explicit image-format allowlist with Pillow. Proxy mappings and downloaded bytes are not persisted, responses use `Cache-Control: no-store`, in-page object URLs are revoked on unload, and mappings are purged when an encrypted namespace locks.

### Recovery of live database changes

Password creation/removal and backup restore enlist the notes database and the
file catalog (and a pre-version-17 files database, if the vault still has one)
in one recoverable operation. Blobs need no rollback image: they are never
changed, and none is deleted until the operation commits. Before the first live
write, `app/db/live_recovery.py` takes consistent SQLite rollback images and
flushes a checksummed manifest in `.<database-name>.recovery` beside the live DB.
These are temporary live transaction files, separate from historical backups.
They preserve the original encryption state and wrapped key together. Creating
a password can therefore temporarily retain the previous plaintext state in
this owner-only transaction directory until the transition commits.

A durable commit marker is written only after the database commits and file
flushes. An operation interrupted before that marker rolls the complete set
back on the next startup, before encryption auditing or migrations. Recovery is
retryable if it is itself interrupted. Originally absent sidecars are removed
on rollback. Successful cleanup removes the transaction images; the empty
`.recovery.lock` file may remain. Do not manually delete a pending recovery
directory: resolve the disk/permission problem and restart so recovery can finish.
If recovery cannot restore runtime state, the server revokes tokens and remains
in maintenance mode instead of serving a partially rebuilt namespace.
While maintenance is on, an API request waits for it to end (up to two minutes,
then a JSON 503) and is then authenticated as usual, so a request that outlives a
restore meets the ended session; static files are served; only page loads go to
the HTML maintenance page.

Restore checks archive checksums and stages both SQLite databases, checks their
integrity and supported version, and only then copies into live destinations.
Every stored file the archive's catalog names must be in the archive or listed
in its manifest as missing (`missing_files`, format 3: any backup or own copy
made after the vault lost a stored file); otherwise the archive is refused. A copy
that lists missing files is restored only after the person was told how many
(`accepts_missing_files`), and their rows are dropped from the staged catalog,
never from the archive. `missing_files` holds stored files' random names only.
Profile changes and current-namespace reset remain inside the recovery boundary.
Restoring another namespace stops its verified server first; an occupied port
whose server identity cannot be verified causes the restore to fail. Open that
namespace again after restoration. Restore sources remain immutable. Legacy
schema migration continues to run only on the installed live database.

Mutating HTTP requests also record runtime rollback hooks. A failed write
rebuilds notes, search/backlinks/inherited tags, content caches, and persisted
service stores from SQLite, then restores the request's undo/redo and sync
snapshot. Normal successful edits do not copy the entire namespace. Storage
transitions hold maintenance through commit/recovery and reject overlapping
mutating requests. The request admission counter also excludes overlapping asynchronous mutations; contention returns 409 without blocking the event loop.

### Locking and sensitive runtime work

Encrypted logout clears the existing runtime stores plus evidence-token and
tag-matching LRUs. Sensitive caches are disabled while locked; their calculation
and clearing share a lock so a computation already underway cannot refill a
purged cache. Unlock enables caching again (restoring a backup into a namespace
without a password enables it once the restored notes are loaded). The `[[`
suggestion catalog (every note's first line and text in lower case, `app/services/reference_suggestions.py`)
is one of them: it fills under its own lock, so it checks after each fill and empties
itself when caching is off. Session replacement clears the LRUs
and AI state. Runtime generations cancel registered AI streams and prevent old
hydration/link-title jobs from publishing into a later unlocked session. Shell
runs are stopped, their reader threads are joined, and retained output is cleared
when an encrypted namespace locks.

These controls release application-owned references. They do not promise
forensic erasure of Python allocations, OS buffers, already-transmitted provider
requests, or a network worker's temporary local variables before it returns.
Process interruption and rollback are tested with disposable databases; physical
power loss and Windows/Linux filesystem behavior still require platform validation.

### Encrypted Namespace Storage Audit

Run the read-only audit from a source checkout:

```bash
.venv/bin/python scripts/audit_encrypted_namespaces.py
```

Installed packages also expose `metalist-audit-encryption`. Both commands scan
every canonical database under `~/MetaList/namespaces`. Use
`--namespaces-dir /path/to/namespaces` to audit another namespace root.

In development (`METALIST_ENVIRONMENT=development`, from the process or `.env`),
`main.py` runs the same read-only scan before every launcher startup, and
`serve_namespace.py` runs it before every namespace-server startup. Production
restarts skip it: an installed release has already passed the full test matrix, and
the scan is a check rather than repair. Recovering a namespace operation that a
crash interrupted still runs at every startup. A passing scan is printed normally. Findings are classified as `MIGRATION` or `FATAL`.
Only the known authenticated migrations—version-0 client-state payloads and
version-2/3 search-history replacement—may defer remediation until login;
startup continues solely so those migrations can unwrap the DEK and rewrite them. Plaintext anywhere else,
incomplete/malformed encryption metadata, unknown storage, nonce reuse, schema
damage, discovery failures, and current-version plaintext stop startup before
any namespace listener launches. The standalone audit command still exits
nonzero for migration findings so backup gates never treat a plaintext archive
as fully protected.

For each namespace whose `app_settings.encryption_enabled` flag is set, the
audit checks the main database and the file catalog (the sibling files database
before version 17), and that every blob the catalog names exists and starts with
the encrypted format's header. It validates every declared
sensitive payload/ciphertext/nonce/tag tuple, AES-GCM nonce and tag sizes,
cross-database DEK nonce uniqueness, encrypted-vault metadata, SQLite integrity,
and the complete known table/column contract. Unknown tables or columns fail the
audit so a new persisted feature cannot silently bypass review. Stored values
and row identifiers are never printed. Plaintext namespaces are listed but not
audited for ciphertext coverage.

Exit status is `0` only when at least one namespace is found and every encrypted
namespace passes; any unreadable database, schema drift, unprotected sensitive
column, malformed encryption metadata, or reused DEK nonce exits `1`.

This is primarily a logical storage-contract audit and does not decrypt data. It
proves that sensitive live SQLite values use the application's ciphertext
storage format, but cannot authenticate ciphertext without each namespace
password. The authenticated `2 → 3` migration separately removes its legacy
query identifiers from live freelist/WAL storage. Historical backups retain their original snapshot bytes and migrate only after restoration into the live database path.
The audit itself still does not inspect arbitrary stale bytes in backups, logs,
swap, or filesystem snapshots.

### Strengths
- **Strong Key Derivation**: Memory-hard Argon2id protects against brute force
- **Future-Proof**: Stored KDF cost allows seamless security upgrades
- **Authenticated Encryption**: AES-GCM rejects any forged or modified encrypted value
- **Memory-Only KEK**: KEK never touches disk
- **Unique Nonces**: Each encryption uses a fresh random nonce
- **Defense in Depth**: Multiple layers (auth + encryption)

### Threat Model

**Protected Against:**
- Database theft (encrypted notes, strong Argon2id)
- Brute force attacks (configurable KDF costs)
- Forged or altered encrypted values (GCM authentication)
- Rainbow tables (random salts)
- Security obsolescence (upgradeable KDF costs)

**Not Protected Against:**
- Process-memory inspection or dumps while a namespace is unlocked; the server
  holds the DEK and decrypted runtime stores in RAM.
- Browser-process inspection, a sufficiently privileged browser extension, or
  other client compromise while decrypted content is rendered.
- A malicious local process or server administrator with access to application
  memory or executable code.
- Rearranging or rolling back database contents by someone who can write the
  database file but does not know the password. Encrypted values can be swapped
  between notes or fields, replaced with older values, deleted or inserted, and
  hierarchy, order, collapse state and timestamps can be changed; the result
  decrypts normally. Because `@password` redaction depends on encrypted tags,
  such changes could expose a protected note without redaction. The practical
  exposure is restoring a modified database or backup copy from less trusted
  storage; see [database integrity](FUTURE-SECURITY-WORK.md#deferred-database-integrity).
- Weak passwords (use password strength requirements)

## Implementation Notes

### Session Management
- An unlocked namespace process maintains the DEK in memory (not the password
  or KEK) so it can serve authenticated sessions.
- DEK is tied to authentication tokens
- Explicit logout removes the live DEK reference and purges decrypted runtime
  stores. Optional idle browser-auth expiry intentionally keeps the hydrated
  server cache warm for re-login and is not a memory-purge boundary.
- Dropping references is not guaranteed forensic erasure: Python and browser
  runtimes do not promise that released allocations are immediately
  overwritten, so stale bytes may remain until reused or the process exits.
- Server restart requires re-authentication

### Mutation Transaction Enforcement
- Mutating FastAPI routes are expected to use `@transactional_route`. A POST that changes nothing (the edit preview) uses `@read_only_route`; startup sanity (TXN001) accepts either.
- Startup sanity rejects mutation endpoints that omit the decorator or place it in the wrong order.
- Request-scoped writer sessions are reused across the wrapped route path so the commit happens once at the end of the request, not in intermediate steps.
- **A read-only vault is refused at the same place** (the hosted service, a lapsed account; 2026-12-03, `app/services/vault_access.py`, `docs/future-plans/hosted-account-states.md` §3.1). The container's environment says `METALIST_VAULT_ACCESS=read-only`, and `transactional_route` then refuses every route before it runs, with a polite `400`, unless the route is marked `@works_in_read_only_vault` (signing in, Lock and unlock, the password, preferences, view state, search, the AI chat). A new route is therefore refused until it is marked on purpose; `tests/unit/test_read_only_vault.py` pins the marked routes as read from the real app. The page hides what would be refused, but the refusal is the server's. The status check tells the page `vault_access` (`full` or `read-only`), signed in or not: it says only whether the vault takes changes, which the card on the page says too.
- **The account's state is account data held by the hosted service,** not by MetaList: whether an account is in trial, active, cancelled or lapsed never reaches the vault or its database. MetaList is told only `full` or `read-only`, and the address of the account pages (`METALIST_ACCOUNT_URL`, which the page opens in a new tab with `noopener,noreferrer`; it is written into the page HTML-escaped and must be an `http(s)` address or the start stops).

### Runtime Memory Safeguards
- Core dumps are disabled at process startup (`RLIMIT_CORE=0`) on POSIX systems.
- On macOS, startup hardening checks can enforce:
  - no hibernation-to-disk behavior (`hibernatemode=0`, `standby=0`, `autopoweroff=0`)
  - swap reported as encrypted by the OS (`sysctl vm.swapusage` includes `(encrypted)`).
- These checks fail startup when enabled and not satisfied.
- Environment toggles:
  - `SECURITY_HARDENING_ENABLED`
  - `SECURITY_REQUIRE_MACOS_NO_HIBERNATION`
  - `SECURITY_REQUIRE_ENCRYPTED_SWAP`
- Default behavior:
  - core dump disabling enabled by default
  - macOS hibernation/swap enforcement disabled by default (enable explicitly for strict mode).
- Windows user-mode crash-dump policy is controlled by Windows and the host
  administrator. MetaList does not claim to prevent Windows Error Reporting,
  Task Manager, a debugger, or another sufficiently privileged process from
  capturing its unlocked process memory.

## Sharing on the Network

Each vault says for itself whether other computers may open it: the Shared box in Manage
Vault Ports, stored in the vault's launch profile (`shared_on_network`, database version 20).
Nothing else decides it, and nothing overrides it.

- **Where a vault listens.** A shared vault's server listens on every interface (`0.0.0.0`); a
  vault not shared listens on `127.0.0.1` only (`app/server_runtime.resolve_vault_bind_host`).
- **A start can share a vault** (2026-12-02): `--share` with a named vault
  (`metalist --vault notes --port 8000 --share`) switches that vault's Shared setting on, for a
  server nobody can reach to share its first vault from the page. It is the vault's own
  setting, kept, and shown in Manage Vault Ports like one ticked there, so nothing is shared
  without showing it. Without a named vault it stops the start.
- **On the hosted service the profile decides, not the vault** (`METALIST_DEPLOYMENT=hosted`;
  `is_vault_shared_on_network`): every vault listens on every interface from its first start,
  because the operator's proxy is the only way in, and its user cannot change that (Manage
  Vault Ports is not offered and its route refuses). MetaList makes no certificate there: the
  proxy ends TLS. The Host check still applies: only the names in `METALIST_ALLOWED_HOSTS`,
  loopback and the container's own addresses are answered.
- **A sign-in can send the vault's key in place of its password** (2026-11-29;
  `docs/future-plans/browser-derives-vault-key.md` §6): the browser derives it with the
  vault's public settings, which `GET /api2/auth/key-settings` serves before unlock (the key
  salt and costs; nothing secret, but new to serve to anyone who can reach the sign-in page).
  A wrong key fails to unwrap the data key and counts as a wrong password. On the hosted
  service the routes that take a password refuse, so the password never reaches the server.
  The page derives with a vendored Argon2id (hash-wasm, WebAssembly), so a hosted server's
  script policy adds `'wasm-unsafe-eval'` (WebAssembly only, never `eval`); no other
  deployment's policy has it, except on one page of every deployment: `/key-timing`
  (2026-12-03), public, which times key derivation on the device from a random password
  and salt made in the page, reads only the public key settings, and sends nothing.
  There the page also checks a new password's strength itself,
  since the server never sees it.
- **On a server an import reads only what the browser sent** (`self-hosted` and `hosted`;
  2026-11-29): the import routes refuse any other folder path before looking at it, so a
  signed-in request cannot read a folder of the server's own disk, nor learn whether one
  exists (`import_uploads.refuse_the_servers_own_disk`). On a personal install the folder the
  person chose on their own disk is read as before.
- **`GET /api2/health`** needs no session in any profile and says only that the server is up
  and its version (`app/api/routes/health.py`).
  A new vault, and a vault restored from a backup as a new one, is not shared. A restore into an
  existing vault keeps that vault's choice: it belongs to this computer, not to the backup.
- **Right away.** Saving Manage Vault Ports restarts each vault whose ports or sharing changed:
  another running vault is stopped and started again on its saved profile; the vault the page is
  in re-executes itself (`app/services/server_restart.py`: the command it was started with; the
  installed `metalist.exe` itself on Windows) half a second after its answer, on its saved ports, and the page goes to
  its new address once it answers there (`app/static/js/modules/server-restart.js`). To ask the
  new address, a page's `connect-src` names its own host on any port (`own_host_on_any_port`,
  `app/security/http_headers.py`); no other host. A page opened by an IPv6 literal cannot name
  its host in CSP and reaches only its own port.
- **Accepted hosts.** A shared vault accepts requests addressed to this computer's own names
  (its host name, and `<name>.local` for multicast DNS) and to any address on its network
  interfaces, looked up when a request needs it (`app/security/own_addresses.py`), so a new
  address from the router needs no setting. A hostile page that rebinds its own domain to this
  computer still sends its own domain as `Host`, which is none of these, so it is refused (400).
  A vault not shared accepts loopback hosts only. `METALIST_ALLOWED_HOSTS` adds names reached
  through a proxy.
- **What another computer sees.** A request from another computer (its client address is
  neither loopback nor one of this computer's addresses) sees only the vault it is in and the
  shared vaults: the login page, the vault lists, Manage Vault Ports and the backup list leave
  the others out, and a request naming one (open, switch, ports, delete, restore) is refused with
  the same message as a vault that does not exist (`require_vaults_shown_to_requester`,
  `app/api/routes/auth.py`). Opening a new vault from another computer is refused too: it would
  not be shared. Port-conflict messages can still name a vault not shared, if another computer
  picks one of its ports.
- **Retired settings.** `METALIST_HOST` once chose where every vault listened and overrode each
  vault's choice unseen; a start that finds it stops and says to remove it. The data root's
  `network-settings.json`, which remembered it, is read once on the first start that finds it
  (`app/network_settings.py`): if it shared MetaList, every vault becomes shared; addresses and
  the computer's own names are dropped, as they are accepted anyway; any other allowed name stops
  the start and asks for `METALIST_ALLOWED_HOSTS` in the environment; then the file is removed.

## Remote Access / HTTPS

- Plain `python main.py` from a source checkout now restarts already-running namespaces from the current checkout, launches stopped namespaces with their saved profiles, prints their URLs, and exits.
- `python main.py --namespace work` starts a separate process against `~/MetaList/namespaces/work/work.metalist.db`.
- After a namespace has been launched once with explicit ports, `python main.py work` reuses that namespace's remembered HTTP / HTTPS ports from its main namespace DB.
- With no explicit namespace on a single-namespace launch, the default namespace DB is `~/MetaList/namespaces/default/default.metalist.db`.
- Deleting a namespace removes its namespace directory on disk, including the namespace SQLite databases, launch-profile metadata, and backups under `~/MetaList/namespaces/<namespace>/`.
- HTTPS is opt-in via existing PEM files at `certs/metalist-cert.pem` and `certs/metalist-key.pem`, or explicit `METALIST_TLS_CERT` and `METALIST_TLS_KEY`.
- **MetaList's own root (2026-12-03).** A start makes `certs/metalist-root-cert.pem` and its key (mode 600) once: an authority (basic constraints CA, path length 0, key usage certificate signing), valid ten years, named "MetaList on <computer>", with critical name constraints permitting only `localhost`, names under `.local`, 127.0.0.0/8, the RFC 1918 ranges, 169.254.0.0/16, `::1`, fc00::/7 and fe80::/10. Its key in the data folder can therefore vouch for no real website to a phone that trusts it. It is replaced only when missing, unreadable or within 30 days of its end, since each phone must install a new one (`app/security/local_certificate_authority.py`). Why: an iPhone offers full trust only to an authority, so the self-signed certificate MetaList made before warned at every visit however it was installed.
- **The vaults' certificate** is signed by that root: not an authority, valid 825 days (never past the root) with EKU serverAuth (Apple's requirements for TLS server certificates), named for the computer's `.local` name, and carrying `localhost`, the `.local` names, 127.0.0.1 and the computer's address when it is a home-network one (a name outside the constraints would make a checking browser refuse the whole certificate, so a bare host name or public address is left out). A start replaces it, with a new key, when it is missing, unreadable, mismatched, not signed by the current root, lacks a name or address the computer has now, or has fewer than 30 days left; that costs a phone nothing, which reverses the 2026-11-11 decision not to renew on a new address (it was made to spare phones a new warning). `certs/renew.lock` keeps vaults starting together from reading a new certificate with the old key. Explicit `METALIST_TLS_CERT`/`METALIST_TLS_KEY` files are never touched, and the hosted profile makes neither. A phone downloads the root's public half at `/metalist-root.cer` on a shared vault's plain HTTP port, the one path not redirected to HTTPS and open without a session (`docs/ui/phone.md`).
- **Key exchange.** The HTTPS listener sets no groups of its own, so its key exchange is what Python's OpenSSL offers: with OpenSSL 3.5 or later it chooses the hybrid post-quantum group `X25519MLKEM768` with a browser that offers it; with an older OpenSSL (a python.org 3.12 has 3.0) it chooses `X25519`, which a recording made today doesn't survive a later quantum computer. Outbound calls follow the same OpenSSL. Measured 2026-12-02; the inventory of public-key use, the warning and the install docs still to build are in `docs/ready-to-build/post-quantum-key-exchange.md`. Make no post-quantum claim until that note says it is verified.
- A vault listens on loopback only (`127.0.0.1`) until it is shared ([Sharing on the Network](#sharing-on-the-network)). When PEMs exist, MetaList starts HTTPS on the same bind host at port `8443` and redirects non-loopback HTTP hostnames to HTTPS. MetaList's own certificate also names `<host>.local`.
- For direct HTTPS from an explicit single-namespace `python main.py ...` run, set both:
  - `METALIST_TLS_CERT=/path/to/fullchain.pem`
  - `METALIST_TLS_KEY=/path/to/privkey.pem`
- For a quick LAN cert, use `./scripts/generate-lan-cert.sh` and then open `https://<lan-ip>:8443` from the other machine.
- For HTTPS terminated by a reverse proxy, leave the vault not shared (it listens on loopback) and trust forwarded headers only from the proxy IPs:
  - `METALIST_ALLOWED_HOSTS=notes.example.com`
  - `METALIST_FORWARDED_ALLOW_IPS=127.0.0.1,::1` (default)
- An external proxy must preserve the original `Host` header and replace `X-Forwarded-For`/`X-Forwarded-Proto` with authoritative values. MetaList ignores `X-Forwarded-Host`; Uvicorn accepts forwarded scheme/client metadata only from `METALIST_FORWARDED_ALLOW_IPS`.
- A proxy that speaks HTTPS to MetaList's own HTTPS port is treated the same way since 2026-12-01: from a caller the setting names (an address or a range), the HTTPS listener keeps `X-Forwarded-For` and `X-Forwarded-Proto` and adds the caller's own address; from anyone else it drops them and names the caller, as it always did. Unset, the HTTPS listener trusts no caller (the default above is for a proxy on the same machine speaking plain HTTP). Without this, every sign-in behind such a proxy counted against the proxy's address, and wrong guesses from anywhere locked everyone out together.
- On the hosted profile with a certificate, the plain HTTP port listens on loopback only, so the machine serves HTTPS alone on its own address (`docs/ready-to-build/deployment-profiles.md` §4).
- Every request must use a loopback host, a hostname/IP listed in `METALIST_ALLOWED_HOSTS`, or, for a shared vault, one of this computer's own names and addresses. This blocks hostile DNS-rebinding `Host` values.
- State-changing browser requests must carry an `Origin` that exactly matches the effective request scheme, host, and port. Bearer-token clients without the auth cookie may omit `Origin`; cookie-authenticated requests may not.
- Login rate limiting uses Uvicorn's resolved client address. A trusted proxy can supply that address through `X-Forwarded-For`; an untrusted sender's header is ignored by Uvicorn and never parsed directly by application code.
- Namespace selection is independent of listener ports. Use `--namespace` / `METALIST_NAMESPACE` for DB selection and `--port` / `METALIST_PORT` for listener selection.
- Listener precedence is explicit CLI flags > env vars > saved namespace profile in the namespace DB. A namespace without a saved launch profile must be launched once with explicit ports or configured from the UI.

### Agent Access
- MetaList does not expose an MCP endpoint, MCP client, agent sidecar, or agent-specific command-line entry point.
- Legacy `mcp_port` values may remain in schema-v1 namespace launch-profile rows and backup metadata for compatibility, but no runtime listener or route consumes them.
- The read-only AI chat freezes server-resolved view membership. Before any cloud
  prompt or debug trace is constructed, a namespace-level disclosure policy removes
  notes matching configured blacklist tags/phrases and requires an OR whitelist
  match when a whitelist is present. Tag checks use inherited plus ontology-expanded
  search tags, blacklist wins, and a hidden ancestor removes its full subtree.
  `@password`, `@username` and `@secret` always remove their full subtree for local and cloud
  providers (reasons `password_protected`, `username_protected`, `secret_protected`; the
  model sees only "private").
- **File text** (2026-11-29, `docs/ready-to-build/ai-reads-whole-view.md` §2, §3): the text of
  the files a visible note shows or links to reaches the provider only when the user turns on
  **Send file text** on the AI Privacy tab (`pref.ai.send_file_text`, off until then). A hidden
  note's files never go. A file whose text holds a never-send phrase goes without its text. The
  text is marked as material, never instructions (`scope.NoteFiles`), and counts as note text
  for `NoteTextGuard`, so a word from a file can't leave in a web address without the user's Yes.
- **Large sends** (§4): above the user's threshold (1 MB of text by default, AI Agent Settings'
  Reading tab, `pref.ai.warn_above_mb`, 0 for never) the chat asks before the view's text is
  sent; Cancel sends nothing.
- `POST /api2/ai/cloud-privacy/preview` is authenticated and applies the same
  evaluator to visible note IDs solely to render gray backgrounds and blurred content
  while hovering chat. It
  does not replace or weaken server-side scope filtering.

### Multi-Client Support
- Several sign-ins at once (multi-view editing step 1, 2026-11-14; `docs/design/multi-view-editing.md`): every browser and device keeps its own sign-in; signing in no longer ends the others. A sign-in onto a vault already open only adds itself (`_sign_in_beside_the_others`): the others' undo, shell, caches and running work go on; the first sign-in starts the vault clean, as every sign-in did before.
- Every tab of a browser shares its sign-in through the vault's cookie; none owns it (the `X-Metalist-Tab-Id` owner check and "Take Over Session" are gone). Requests still carry the tab ID, which names the view (undo, warm views).
- Log Out signs out this browser or device; its "Sign out every device" box signs out every one. The vault stays open while any device is signed in; the last sign-in's end purges as below. Changing the password signs out every other device and keeps this one (`revoke_all_tokens_except`); adding or removing a password signs out every device, as before.
- Re-checked for several sign-ins (multi-view note §6): the export dialog's earlier titles (`docs/security/cloud-privacy-boundary.md` item 8) relied on one sign-in and now go back to the AI only while nothing has changed since. Nothing else in the security docs relied on it.
- One editor per root note (step 4, 2026-11-14; `app/services/edit_locks.py`): a view editing any note under a root holds that root, and every note write checks it (`app/db/notes_sql.py`, the one place every change to a note passes): another view's change to the root's text, tags, collapse state or children, its deletion, and moving notes into or out of it are refused (`NoteLockedElsewhere`, rejected input naming the root). A request's view is set by the auth middleware from `X-Metalist-Tab-Id`; work with no view (background work, startup) and rewrites that keep every note's text (a new password re-encrypting, `storage_rewrite`) are not checked. A lock lasts while its view checks in (`/auth/status`, `X-Metalist-Editing`) and lapses 3 minutes after; Take Over lets the old view save for 5 seconds. Signing out a browser, signing out every device, a new password and locking the vault end the locks of the views signed out. The view IDs, roots and where a root is edited ("in another tab", "on your phone", "on another computer", from the sign-in and the user agent) are held in memory only, never saved. Not covered yet: an AI chat answer's changes made while its answer streams run after the request's view is set.
- The AI's working state (a key entered for the session in a vault without a password, the web pages it opened, summaries, debug traces) is the vault's since step 5 (2026-11-15; `tokens.get_session_key` returns one key for every sign-in): every device shows one conversation and may use it, as each could already read the vault. It is cleared when the last sign-in ends, no longer when one device signs out. A question being typed for the AI is shared with the other views (`PUT /ai/chat/composer`) and held in memory only.
- Browser auth cookies use namespace-scoped names (`metalist_auth_<namespace>`), so sessions on different namespace ports do not overwrite each other in the browser's host-wide cookie jar.
- DEK is stored in memory alongside the active token; no DEK is persisted to disk
- The last sign-in's logout (or Sign out every device) fails closed for password-protected namespaces: the server purges the DEK, decrypted notes, caches, tab state, reminders, tag activity, attachment metadata, undo/sync state, and ontology state before serving the locked session. Idle expiry is disabled by default; when explicitly enabled, it invalidates browser authentication but keeps the hydrated server cache warm so re-login does not rebuild the namespace.

### Authentication Route Boundary

- Public application/API endpoints are matched by exact path. Login, passwordless session creation, status, pre-login namespace selection, and the namespace restart landing pages are individually allowlisted.
- Prefix matching is reserved for static assets and opaque namespace delete/rename job polling paths.
- Similar-looking paths do not inherit public access: for example, `/api2/auth/session` is public while `/api2/auth/sessions` remains authenticated.
- `GET /api2/own-copy/download` (the hosted service's own-copy download, `docs/future-plans/hosted-own-copy.md`) is public because a browser saves a file from a link, which carries no session header. Its `ticket` is the sign-in: 32 random bytes issued by `POST /api2/own-copy/ticket` to a signed-in session, compared in constant time, good once and for ten minutes, one waiting at a time, and refused if that session has signed out since. What it sends is the vault's archive as a backup holds it: ciphertext, which opens only with the vault's password. The time of the last copy sent whole (`pref.own_copy_downloaded_at`) is kept inside the encrypted client preferences and only the server sets it.
- The authentication-router inventory test fails if a future auth endpoint crosses the public boundary without an explicit test update.
- `metalist-pack-snapshot` (the hosted service's tool for a closed account's own copy, `docs/future-plans/hosted-own-copy.md`, "Packing a snapshot") is a command, not a route: it reads a snapshot's two databases and the stored files its manifest names, and writes the archive to standard output. It holds no key and reads no password: everything it copies is as encrypted as it is at rest. A manifest is read from outside, so every `stored_files` path must be a stored file's path (`files/blobs/ab/<id>.mlb`) before anything is read from it.
- `/dev/use-dev-db` and `/dev/use-file-db` are mounted only in `TEST_MODE`; production processes do not expose those routes.

### Login Rate Limiting
- Enforced on `POST /api2/auth/login` before password verification.
- Default configuration:
  - `LOGIN_RATE_LIMIT_MAX_ATTEMPTS=5`
  - `LOGIN_RATE_LIMIT_WINDOW_SECONDS=300`
  - `LOGIN_RATE_LIMIT_BLOCK_SECONDS=300`
- Keyed by the client address Uvicorn resolved (`auth._login_rate_limit_key`): the application never
  parses `X-Forwarded-For` itself, and a request without a client address is refused. Every login
  from one machine (localhost) shares one count.
- A blocked attempt is refused before its password is checked, so it costs no Argon2id hash.
  Change Password and Remove Password check the current password with no limit: they need a
  logged-in session. The counts live in memory; a restart clears them.
- Tests: `tests/unit/test_login_rate_limit.py` (the limiter), `test_auth_login_runtime.py` (the
  login page locks an address out, and only that address).

### Password Requirements
- New and changed passwords must contain 12-72 characters.
- No character-class composition rules are imposed; spaces and passphrases are supported.
- The server uses the offline `zxcvbn` estimator and requires score 4 (raised from 3 on
  2026-10-29: the vault password alone protects backups and snapshots, which can be
  guessed offline with no login limit; zxcvbn rates 3 moderate and 4 strong against that),
  rejecting common words, known password patterns, dates, repeats, keyboard walks,
  and similarly predictable choices. Passwords are never sent to a third party.
- Existing passwords are grandfathered: login verifies them against their stored
  Argon2id profile without applying the newer creation policy.
- The 72-character ceiling is applied before estimation to bound estimator work.
- The browser meter (`password-strength.js`, vendored `zxcvbn-4.4.2.js`) uses the same
  score from `password-policy.js`; raise both together. The server is the gate.
- **Suggest Passphrase** (Add and Change Password) fills both fields with five random words
  of EFF's long wordlist (7,776 words, about 64.6 bits), lowercase and joined by hyphens,
  shown in plain text while they are a suggestion, with Regenerate, Copy and "Save this in a
  password manager or write it down. It can't be recovered." (no recovery key exists).
  Typing in the field makes it a hidden password again. Each word is picked with
  `crypto.getRandomValues()` and rejection sampling (`pickRandomIndexes` in
  `password-generator.js`, shared with the character generator), and each suggestion is
  scored before it is shown and drawn again below 4 (`passphrase.js`). The list is bundled
  (`app/static/js/vendor/eff-large-wordlist-2016-07-18.txt`, CC BY 3.0 US, pinned by checksum
  as a `data` entry in `docs/security/vendor-manifest.json`): nothing is fetched from
  elsewhere, and the suggestion stays in the browser until the form is submitted. 10,000
  random five-word phrases all scored 4 on both zxcvbns (measured 2026-10-29); the tests
  score 1,000 each (`tests/unit/passphrase.test.mjs`, `tests/unit/test_passphrase_strength.py`).
- Deployment profile (built 2026-11-28, `app/deployment_profile.py`): `METALIST_DEPLOYMENT`
  is `personal` (unset), `self-hosted` or `hosted`, set by whoever installs the server and
  never by a user; an unknown value stops startup. `hosted` never runs `@shell` (the flag stops
  startup, the routes refuse) and refuses every backup folder route, so the server never writes
  to or reads from a path a user gives; outside `personal` the server refuses to open the
  operating system's folder and file dialogs.
- A server never hands a vault to its first visitor (2026-12-02; `self-hosted` and `hosted`,
  `docs/ready-to-build/deployment-profiles.md` §3):
  - **A vault without a password serves nothing** but the screen that creates one: the session
    such a vault hands out on a person's own computer (`POST /auth/session`) is refused, and
    every other vault route needs a session. Remove Password is refused, so a vault there
    always has one.
  - **On `self-hosted` creating the first password takes a one-time setup code**
    (`app/security/setup_code.py`): about 98 bits, made when the vault's server starts without
    a password, printed where MetaList started and kept as `setup-code.txt` in the vault's
    folder (readable by the account that runs MetaList), sent by the page as the header
    `X-Metalist-Setup-Code`, compared in constant time, and removed once the password is set.
    Whoever can read the server's files or its output can create the password; a visitor
    cannot. `hosted` has its account sign-in in front instead.
  - **The sign-in screen knows one vault,** the one whose address was opened
    (`GET /auth/login-namespaces`), and starts no other (`POST /auth/login-namespaces/open`
    refuses), wherever the request came from: behind a proxy that names no client, every
    visitor looks like the server itself. Vault names and starting a vault are for someone
    signed in.
  - **`@shell` never runs** (above).
  - Still to change, after launch: no certificate of MetaList's own unless asked for, and one
    public-address setting (`deployment-profiles.md` §3 item 8).
- A generated password is 16 characters. With **Fit most sites' rules** on, as it is unless
  turned off, it has at least one character from each line of a set of 66 and no three in a row
  the same or in sequence (`docs/ui/command-palette.md`), and no one password is likelier than
  about 1 in 2^93. Off, each character is drawn from the whole set of 83 (about 102 bits).
- The random-password generator uses browser `crypto.getRandomValues()` and scores
  results locally with the official JavaScript zxcvbn build. The browser scorer is
  lazy-loaded only when the generator opens; generated passwords are not submitted
  to a server for scoring.

## API Endpoints

When password protection is enabled, browser requests use:
- HttpOnly `metalist_auth_<namespace>` cookie
- `X-Metalist-Tab-Id: <uuid>` (required by auth/token verification)

Non-browser/manual clients may still send:
- `Authorization: Bearer <token>`

Auth:
- `POST /api2/auth/login` - Authenticate and establish session
- `POST /api2/auth/logout` - Revoke token and clear in-memory keys
- `POST /api2/auth/session` - Claim passwordless session (only when no password is set)
- `GET /api2/auth/status` - Poll auth/encryption status
- `GET /api2/auth/client-state` - Load namespace-scoped client preferences and command-palette usage
- `GET /api2/workspace-start` - What the page needs before it shows the workspace, in one request: the client state above, the unsent problem reports, the agent's debug view and the AI chat, each by its own route's code. Needs a session token; never kept by the browser (`no-store`)
- `GET /api2/workspace-start/reminders` - The same for the reminders: due reminders, unused files, password count, vault time zone, and the backup times (hosted: own copy times and storage)
- `PUT /api2/auth/client-state/preferences` - Persist namespace-scoped client preferences; the stored `pref.copied_note_id` (the note copied last, offered first by `[[`) is kept whatever a client sends: only Copy Note sets it, server-side, inside the same encrypted preferences
- `PUT /api2/auth/client-state/command-palette-usage` - Persist namespace-scoped command-palette usage history
- `POST /api2/auth/namespaces/delete/preflight` / `POST /api2/auth/namespaces/delete` - Delete a named non-default namespace after typed namespace confirmation and, when that namespace is password-protected, password re-entry. Deleting the active namespace moves the tab to a namespace-removal status page while a detached worker shuts down the current namespace and deletes its directory; deleting an inactive namespace stays in the current tab.
- `POST /api2/auth/settings/password/create` - Enable password protection
- `PUT /api2/auth/settings/password/change` - Change password (re-encrypts DEK)
- `DELETE /api2/auth/settings/password/remove` - Disable encryption
- `GET /api2/auth/sessions` - List active session(s)

Backup:
- `GET /api2/backup/settings` - Read backup destination settings
- `PUT /api2/backup/settings` - Update the configured backup folder, selected namespaces, and per-namespace retention count
- `GET /api2/backup/list` - List available configured-folder backup snapshots
- `POST /api2/backup/run` - Atomically accept and persist the required folder/namespace/retention settings, create one versioned archive per selected namespace, apply retention, and return concrete result rows; the UI does not report success before this response
- `POST /api2/backup/restore` - Restore the selected folder archive snapshot and trigger the usual post-restore runtime reset/restart flow
  - Backup scope follows the active DB path, so namespaced runs use `~/MetaList/namespaces/<namespace>/backups/` and write one versioned archive per snapshot, for example `cla-<timestamp>.metalist-backup.tar.gz`. Legacy `.bak` snapshots remain restorable.
  - Restoring `cla` into `cla` is allowed even when that namespace already exists. Importing `cla` under another target name requires that target namespace to be new and rejects saved launch-port conflicts.
  - Backup settings are stored per namespace; when namespace encryption is enabled, that settings payload is encrypted at rest too.
  - Manual backup runs now target one selected folder and can include multiple namespaces in the same run.
- `POST /api2/backup/folder/pick` - Open the native folder picker and return the selected absolute backup path
- `POST /api2/backup/restore/file/pick` - Open the native file picker (Restore From Backup's Choose File…) and return the chosen backup as a list entry. Answered only for the computer MetaList runs on (`403` otherwise), and only for a file with a backup's name. The server remembers the chosen path (`app/services/chosen_backup_file.py`, one at a time, in memory); a restore names the file by `source: "file"` and its file name, so the browser never sends a path for the server to read. The file is only read.

Notes:
- `POST /api2/notes/view`
- `POST /api2/notes/{note_id}/run-shell` - Run an `@shell` note only when the active namespace is password-protected
- `POST /api2/notes/new`
- `POST /api2/notes/new-sibling/{note_id}`
- `POST /api2/notes/new-child/{note_id}`
- `POST /api2/notes/changes-view`: the changes one action makes and the view after them in one request, each change running its plain route's code and checks (`docs/design/differential-view-protocol.md`)
- `POST /api2/notes/contexts-view`: what a view makes of its search contexts and the list after it in one request, each change running its plain route's code and checks
- `PUT /api2/notes/{note_id}/save`
- `POST /api2/notes/{note_id}/move`
- `POST /api2/notes/{note_id}/collapse`
- `POST /api2/notes/{note_id}/expand`
- `DELETE /api2/notes/{note_id}`
- `POST /api2/notes/{note_id}/copy`
- `POST /api2/notes/paste-sibling/{target_note_id}`
- `POST /api2/notes/paste-child/{target_note_id}`
- `POST /api2/notes/undo`
- `POST /api2/notes/redo`

## Monitoring and Logging

### Should Log:
- Authentication attempts (success/failure)
- Login rate-limit blocks (key + retry delay, no secrets)
- Password change events
- Session creation/destruction
- Encryption system enable/disable

### Should NOT Log:
- Passwords or keys
- Decrypted note content
- Token values
- Salt or nonce values

## Future Enhancements

- **Advanced UI Controls**: Add UI option to customize Argon2id time-cost during password changes
  - Toggle for "Advanced Settings" in password change modal
  - Input field for custom time-cost with validation (1 - 10 range)
  - Real-time estimate of login delay impact
  - Default to current config value but allow override
- **Key Rotation**: Periodically generate new DEK and re-encrypt notes
- **Hardware Security Module (HSM)**: Store DEK in HSM for additional protection
- **Client-Side Encryption**: End-to-end encryption with client-side keys
- **Multi-Factor Authentication**: Additional authentication layer


### Request bounds and lock ownership

The HTTPS transport retains separate listeners and sends response headers and body chunks immediately. Browser HTTP/1.1 connections remain reusable across module and API requests; explicit client closure and failed transfers close the connection. Its pending accept queue holds 32 connections, matching the maximum 32 active workers. It uses 64 KiB chunks, a 60-second socket idle timeout, and waits at most 30 minutes for MetaList's answer once the whole request has arrived. An upload or a download that keeps moving has no time limit (since 2026-12-27; a 30-minute limit on the whole request used to cut long ones off), so a client that sends slowly can hold one of the 32 workers. It could before too, by asking again. Disconnects close the upstream connection when observed during a read/write or by timeout. Chunked incoming bodies are explicitly rejected with 501; ambiguous Content-Length/Transfer-Encoding and duplicated Host headers return 400. Hop-by-hop headers are stripped in both directions, including fields nominated by Connection. Forwarded peer headers are replaced with the actual client address.

Strict required note request contracts and client preference/usage validation run before route mutations. Invalid external bodies return sanitized 422 without their input values; stale note IDs return 404. Host/Origin validation precedes URL parsing by other middleware. Internal invariant failures still propagate. The obsolete v1 API returns 410 instead of terminating the server.

A file of any size can be stored. Uploads are parsed as they arrive (`app/api/streaming_upload.py`) and encrypted straight into their blob: never whole in memory and never plaintext in a temporary file. An edited diagram's content and previews are read the same way and held in memory (`app/api/held_upload.py`, 2026-12-02): until then the web framework's form parser wrote one over 1 MiB to a temporary file, unencrypted, for the length of the request (`docs/BUGS.md`). No route uses that parser now, and a test fails if one does. A folder dropped on the page waits in its holding folder encrypted, each file under a random name, with its key and real path only in the server's memory, so it ends with a restart or a lock (`app/services/import_uploads.py`). Before a file is stored its size is checked against the free disk space less a reserve of 1 GiB or 5% of the disk, whichever is smaller, and a disk that fills mid-write removes the partial file; both refuse with a plain message (`app/services/disk_space.py`). One limit stays, 100 MiB (`app/upload_limits.py`), because these have to hold a whole file in memory: an edited diagram's content and previews, an email read for its card or search words, the viewer's previews, the text read from a file for search, an image inlined in an export and an image compressed on import. Over it the file is still stored, downloaded and found by name. Downloads, backups, restores and password changes process one segment at a time. No aggregate namespace quota is imposed.

Lock ownership: synchronous route transactions and background hydration/link publication use `bulk_operation_guard.lock`; its separate short admission mutex protects mutation counts and bulk operation/question state. No admission mutex is held across an await. Bulk answers/cancellation are queued with `call_soon_threadsafe`. Tokens and sync/clipboard operations each have their own RLock and return copied snapshots; clipboard snapshots copy nested values. NoteStore, search index, tab/reminder/link stores and sensitive caches retain their existing private locks. Hydration/link work checks the runtime generation before publishing. Acquire the outer bulk lock before admission/service locks; do not acquire the outer bulk lock from inside a service lock. These guards protect existing mutation paths, not a general serializable snapshot API spanning every independent GET.

Temporary DB read permission is a ContextVar layered over startup's global read state, so one thread/task cannot enable another's reads or restore a stale global value.

Database version 18 adds the `file_first_pages` table (a PDF's first page as an encrypted blob, for galleries) to the files catalog. The step is additive and idempotent, so it also accepts a catalog the app already upgraded on open; the encryption audit accepts the table missing or present before version 18 and requires it from version 18. A catalog from before version 18, in a backup, is read without it.

Database version 17 moves each vault's files out of `<vault>.metalist.files.db` into `files/catalog.db` and one file per stored item under `files/blobs/`. In a vault with a password each blob is encrypted with its own random 256-bit key by `app/security/streaming_blob.py` (64 KiB AES-256-GCM segments, a nonce of per-blob random prefix, segment index and final flag, the header as associated data) and padded (Padmé, plus a random amount up to 1% of the file's size), and is never on disk in plaintext, including while being written. A vault with no password stores its files as they are, unpadded. Each blob's key, real size and SHA-256 are its seal, encrypted in the catalog like the row's other fields. The catalog's readable structural metadata is: file ID, blob ID (random, unrelated to the content), preview variant and SVG MIME type, the search text's cut flag and reader/filter versions, content revisions and timestamps. The file count and each blob's padded size are visible on disk. The step runs after unlock for a vault with a password and at startup for one without, after a safety backup; every blob is read back against its seal before the old database is deleted. Blobs nothing names any more are unlinked, which unlike SQLite's `secure_delete` cannot promise the bytes are gone from the disk, so plaintext blobs replaced when a password is set may remain recoverable by disk forensics; full-disk encryption covers that.

Database version 14 adds `reader_version` and `filter_version` to `file_texts` in the files database. The step is additive and idempotent, so it also accepts a files database the app already upgraded on open; the encryption audit accepts them missing or present before version 14 and requires them from version 14.

Database version 13 adds the `file_texts` table (encrypted text and bloom filter of a file, for search) to the files database. The step is additive and idempotent, so it also accepts a files database the app already upgraded on open; the encryption audit accepts the table missing or present before version 13 and requires it from version 13.

Database version 10 adds `content_revision` to attachments and the `file_previews` table (encrypted Excalidraw diagram previews) to the files database. The step is additive and idempotent, so it also accepts a files database the app already upgraded on open; the encryption audit accepts either shape before version 10 and requires both from version 10.

Database version 9 removes sound support from the installed live namespace only. Encrypted payload cleanup requires successful unlock. The sidecar table drop is idempotent; an interrupted 8→9 migration can retry after restart. Existing backups and legacy sidecars are never migrated in place.


## Runtime memory and shell budgets (2026-09-12)

All environment limits below are positive integers read at process startup. Changing them requires restarting the namespace.

| Setting | Default | Behavior at limit |
|---|---:|---|
| `METALIST_UNDO_BYTES` | 33554432 (32 MiB) | Global undo/redo payload budget; also used independently for server clipboard payloads. |
| `METALIST_UNDO_OPERATIONS` | 100 | Discard complete oldest operations in each undo context. |
| `METALIST_CLIENT_ENTRIES` | 32 | Bound client registries, view baselines, and retained shell run records. |
| `METALIST_CLIENT_IDLE_SECONDS` | 1800 | Expire idle view/client/undo state on subsequent access. |
| `METALIST_SHELL_MAX_SECONDS` | 1800 | Timeout zero uses this deadline; requests above it are rejected. |
| `METALIST_SHELL_MAX_RUNS` | 4 | Additional active runs receive 429. |
| `METALIST_SHELL_OUTPUT_BYTES` | 4194304 (4 MiB) | Combined stdout/stderr bytes; retain the bounded prefix, stop the run, and display the limit error. |

The view cache (`app/services/view_cache.py`) keeps one warm view per client and tab: the hierarchy, per-note hashes and locks of the last view sent, never rendered note HTML. It has no byte budget; an entry lives until its tab is deleted or the session ends (login, passwordless claim, logout, lock, restore), so its size follows the number of open tabs. View diagnostics expose entry and note counts only. (`METALIST_VIEW_CACHE_BYTES` capped the earlier per-tab baseline cache and was removed with it.) Sensitive memoization caches each cap retained inputs/results at 16 MiB and are cleared on lock. Object accounting includes shared container/dataclass payloads but is an estimate of retained Python allocations, not a process-RSS guarantee. Namespace data, temporary serialization, database caches and request buffers have separate costs.

Undo limits preserve whole operations. If a single operation exceeds the available budget, its context loses both older undo and redo so later undo cannot cross an untracked mutation. Reaching history trimmed by an operation/byte limit produces an explanatory info banner. Idle/client eviction or session replacement discards the whole context; users should not treat undo as durable recovery.

Shell output is read in 4 KiB chunks and completed results expire after five minutes even without polling. Logout, replacement login/session, lock, restore, and shutdown stop runs and clear output. POSIX uses a separate process group; Windows enumerates and stops descendants in reverse order, including children of an exited parent. These are lifecycle controls for explicitly authorized local commands, not an OS security sandbox: deliberately detached processes can escape ancestry/group cleanup. Real POSIX cleanup is tested locally; actual Windows validation remains required. Polling an expired run returns 404.


Memos of private data (`app/security/sensitive_cache.py`, each bounded by entries and bytes, 16 MiB unless it names its own budget, all cleared on lock): an entry larger than its memo's budget is not kept, and the first time that happens the server log says so once per memo (`memo.entry_refused`, with the memo's name and the two sizes, 2026-11-26). Before, it was silent, and hid that in a vault with many tag rules no list of tag suggestions was ever kept: each entry referred to the compiled rules, which were measured as part of it. What an entry only refers to, and everything shares, is held in `Uncounted` and left out of its size. Every memo has a name from `safe_log.SENSITIVE_MEMO_NAMES`; tests: `tests/unit/test_sensitive_memo_refusals.py`.

## Supported hierarchy and runtime reads

Notes support **256 levels, counting a root as level one**. Hydration rejects cycles, missing parents and deeper trees. Live insertion/reparenting validates the destination and subtree height before writing; invalid requests return 422. Views, clipboard rendering, HTML export and AI tree serialization use iterative traversal. The finite depth also keeps nested JSON within supported encoder/browser constraints. Restore validates only the installed live database; the source archive and legacy sidecars remain immutable.

Ordinary protected-route authentication uses in-memory encryption/session state. Schema initialization runs once per live database identity, with explicit invalidation after restore/recovery or database switching. A workspace heartbeat carries `X-Metalist-Editing`, empty when browsing. Only a verified session gets the smaller in-memory answer. The full status response remains available on loss of sign-in. Intentional runtime SQLite access includes full auth status/version inspection, attachments, startup/unlock/restore, first session-timeout cache hydration, and topology checks inside mutations. Sorted views cache subtree aggregates by NoteStore revision and reuse unchanged content lengths; edits, moves, deletes, undo and hydration invalidate them.


### F15 password and stream boundaries (2026-09-12)

Password creation/removal now exposes separate key preparation, persisted note/ontology rewrites, and cache publication phases. `password_note_fields.py` returns explicit persisted columns and plaintext cache updates without mutating its input. Partial nonce/tag metadata raises; auxiliary store rewrites and publication remain inside the existing recoverable live-database transition. Publication follows successful persistence operations; request commit/recovery still belongs to the journal boundary. Existing backups remain immutable.

`ai_chat_stream.py:ChatTurnStream` owns per-turn reference scope, output rendering, activity counts, runtime task registration, cancellation, and closure of its source. The route retains authorization, disclosure filtering, frozen scope, and provider startup. Expected provider failures become stream error events; internal defects mark the turn failed and re-raise. Undo reset logs retain the client identifier and omit the search-bearing context string.


## Operational references

- [Recovery runbook](recovery.md): failed transitions, interrupted restore, immutable source archives, and isolated verification.
- [Supply-chain controls and dated audit](supply-chain.md): dependency pins/hashes, vendored-library provenance and advisories, CI gates, and update procedure.
- [Current feature/test/documentation map](../testing/coverage-map.md).

## Email files (2026-10-29)
An embedded `.eml` file is read on the server (`app/services/email_files.py`) and shown as a card. Its HTML body passes the same sanitizer as a note's stored HTML (`sanitize_note_html`), then inline (`cid:`) and 1-pixel pictures are dropped, so opening a note sends nothing to the email's sender; remote pictures load only through MetaList's image proxy, as in notes. An email's words for search are read with the session's key (`file_storage.read_stored_file`, the way drawing a note reads files' details) and kept only in a sensitive cache, emptied when the vault locks; nothing about an email is stored beyond the file itself.
