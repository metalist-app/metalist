# MetaList privacy and security controls

Cloud AI Privacy… opens AI Agent Settings… on its Privacy tab: **Never send
notes with (blacklist)** and, behind its checkbox, **Only send notes with
(whitelist)**. Each takes entries one at a time as chips: a tag as typed, or "a
phrase" in quotes; a pasted list becomes one chip per line.
The policy is vault-scoped. Whitelist entries use OR, blacklist entries use
OR, and a blacklist match wins. Effective tag matching includes inheritance and
ontology relationships; text phrases are case-insensitive literal phrases.
Proposed tags count for the blacklist but never for the whitelist: a proposed
private tag keeps its note hidden until the proposal is rejected, and a proposed
whitelisted tag does not make a note visible until it is accepted.
A hidden ancestor hides its descendants. Password-tagged notes always hide the
entire subtree from the AI. Filtering happens before note content, counts,
evidence, citations, debug, or provider requests. Hovering the chat column
previews excluded notes with gray backgrounds and blurred content, including
all descendants of excluded notes. The preview ends when the pointer leaves chat.
It is not deletion.
A general product-help question does not need to send saved-note contents.
Phrases are matched against exactly the text the AI would be sent, including a
link's address hidden behind its label and cached titles of linked pages.
The AI is shown a term of the view's search only if it can see at least one note
that term finds (for an excluded term, one note it leaves out); any other term
appears as "[private]". So a search for a private topic never reaches the AI, and
"[private]" can also mean the term finds no notes at all.
Changing the privacy settings stops any AI request still running before it
sends more.
Earlier answers in a chat are sent back to the AI with each new message. Changing the
privacy settings, or making a note the AI could see private, starts the chat's AI memory
afresh; adding, deleting or unhiding a note keeps it. If an answer already quoted
something that should have stayed private and the note was edited or deleted rather than
made private, tell the user to press Clear Chat, which removes that memory.

OpenAI credentials persist encrypted when the vault is password-protected.
For a plaintext vault they are held only in server session memory. Do not
ask the user to paste an API key or password into chat: open AI Agent Settings…
or the appropriate password form. OpenAI requests use store:false; do not claim
this guarantees zero provider retention or overrides the provider's policies.

## Encryption at rest: scope and limits

Answer storage questions directly from these established facts. Do not describe
known implementation behavior as "the references do not establish it." Distinguish
what MetaList does from the user's actual current configuration, which this skill
does not inspect. For "is everything encrypted at rest?", explain both the broad
sensitive-data coverage and the specific exceptions; do not simply say yes or
give a vague disclaimer about protected content.

With vault password protection enabled, MetaList uses AES-256-GCM for its
persisted sensitive payloads. This is application field-level encryption, not
whole-file SQLite encryption or OS full-disk encryption. Coverage includes:

- Note bodies, accepted tags and pending proposed tags; ontology rule text.
- Attachments, stored one encrypted file each in the vault's files folder: file
  title, filename/MIME/other metadata, and file bytes (padded, so a stored size
  does not reveal the exact size). Embedded-document payloads are encrypted too.
- Saved search-context state (including saved search state), aggregate tag-activity payloads,
  reminders, and cached link URLs/titles and site icons.
- UI/client preferences, command-palette usage/query tokens, backup settings,
  and cloud privacy settings stored in client preferences.
- Persisted OpenAI credentials, when present in a protected vault.

Readable structural/operational metadata remains: note IDs, parent/previous/next
relationships (hierarchy and order), collapse state, created/updated timestamps,
vault names and listener ports, schema/encryption format versions, salts/KDF parameters,
the password verifier, ciphertext lengths and encryption nonces/tags. The DEK is
stored wrapped (encrypted), not as a readable raw key. Attachment filenames and
their metadata payload are encrypted; do not confuse them with readable database
structure or file/container sizes. Encryption does not hide all sizes or access
patterns. Machine-level network configuration also remains plaintext.

Without a vault password, MetaList stores ordinary note and attachment
payloads in plaintext. This is known behavior, not merely an absence of a promise.
OS disk encryption is a separate layer and must not be assumed. An unprotected
vault's OpenAI key is session-memory-only, not a persisted plaintext key.

Adding a password encrypts existing live sensitive data and subsequent writes.
Removing the password decrypts the live data. Changing the password rewraps the
same random 256-bit Data Encryption Key with a new password-derived key rather
than re-encrypting every note. Argon2id derives the password keys; authentication
verification and DEK wrapping use separate salts. The unwrapped DEK exists in
server memory while unlocked. No model/tool here can inspect or recover it.

## Backups and older copies

A backup copies consistent notes/files SQLite snapshots into a `.tar.gz` archive.
It does not decrypt encrypted payloads or add whole-archive encryption. A snapshot
of an encrypted vault retains its encrypted sensitive payloads and wrapped
DEK; a snapshot of a plaintext vault retains plaintext. The archive manifest
(vault, creation time, file entries/checksums, encryption-enabled flag) and
structural metadata are readable. Thus "protected backup contents remain
encrypted" is correct; "every byte of every backup is encrypted" is not.

Existing backup files are immutable. Adding a password does not encrypt old
plaintext backups. Changing the live password does not change the password
needed for an older encrypted snapshot. Restore uses that snapshot's password,
leaves its source archive unchanged, and migrates only the installed live copy.
An export or print that includes passwords holds them as plain text.
Encryption cannot retroactively protect exported HTML, downloaded files,
clipboard copies, older backups, OS snapshots or other copies outside the live
protected stores. Do not claim secure erasure of every historical disk byte.

Password creation/removal and restore use temporary live recovery images. During
password creation, the rollback image can retain the prior plaintext state until
successful commit/cleanup. It is distinct from historical backups. Do not advise
deleting recovery artifacts to bypass a failed transition.

## Diagnostics, memory and verification

MetaList keeps one plain server log, before and after unlock alike, that holds
only safe records: which part of MetaList answered a request (its route as
MetaList names it, never the address or search the browser sent), status,
timing, request id, counts, error types and code locations. Every record is
checked against a fixed list of MetaList's own events before it is written;
anything else (note text, tags, searches, link addresses, error messages) is
refused, not written. Successful loads of MetaList's own files are not logged.
While unlocked, fault logging is off and direct stdout/stderr writes use
individual `MLLOG1` AES-GCM envelopes with a DEK-derived logging key. Each
server answer carries its request id, and an error MetaList shows names it, so
the matching log line can be found. Do not claim the log is encrypted, or that
it holds note content. Logs are kept per vault, under about 125 MB each, and a
deleted or renamed vault's logs are removed a day later.

Keep the two memory boundaries distinct: the browser holds decrypted displayed
content, while the unlocked server holds decrypted data and encryption keys.
MetaList does not send its data-encryption key to the browser. A browser extension
may read displayed content; a privileged process may inspect unlocked server
memory. At-rest encryption does not protect those live representations. Do not
combine these facts into a claim that encryption keys are held in browser memory.
Logging out of the last signed-in browser or device (or ticking "Sign out every
device") purges application-owned key and plaintext store references; while another
device is signed in, the vault stays open for it. Idle timeout instead invalidates browser authentication while
keeping the hydrated server cache warm for re-login. These are different, and
neither is a guarantee of forensic zeroization of Python allocations/OS memory.

The startup encrypted-storage audit checks declared sensitive payload encryption
metadata, known table/column coverage, nonce uniqueness and SQLite integrity in
live vault databases. Unsupported/unprotected current-version storage fails
loudly; known old-version issues may require authenticated migration. This is a
storage-contract check, not proof of every disk byte being encrypted or a scan
of all logs/backups/swap. It does not authenticate ciphertext without the key.

Logging in: the login screen shows the MetaList logo with the vault dropdown,
the password field and OK. A wrong password shows the reason under OK without
leaving the form. After the password is accepted, a progress bar shows the
current loading step and the seconds elapsed. When a database upgrade is due,
"Backing up and upgrading this vault…" appears under OK while it checks, and
that login takes longer. Every tab of a browser shares one sign-in, and several
browsers and devices can be signed in at once. "Signed out" means this browser was
signed out: another device signed out every device, the password was changed on
another device, or the session timed out; Log In opens the login screen.

New and changed vault passwords need 12-72 characters and the strongest zxcvbn score (4/4);
existing passwords still unlock. Add and Change password offer Suggest Passphrase: five
random words, with Regenerate and Copy.

The Add password, Change password, and Remove password menus open forms. Change
password in a vault with no password opens the Add password form. Opening
is not submitting. An encryption explanation alone does not request a form or a
password change. Never ask for an actual password or API key in chat.

Session Idle Timeout… controls inactivity before reauthentication and can be
disabled. It starts off on your own computer and at 24 hours on a server. Explicit logout clears session AI state. The random password
generator is a local dialog; do not invent or expose actual saved passwords.

@password is a special view-only credential field shown as eight dots, with an eye
that shows it until the next click or key; clicking it copies it. @username is a username
field; clicking it copies it. @secret blurs a note's text until its eye is pressed. All three are AI exclusion boundaries: such a note and its
whole subtree are never sent to any AI, and a cloud whitelist cannot bypass that.
Exports and prints hide passwords and usernames unless the user checks Include Unredacted ... in
their dialog; they show secrets plainly. A note with a password inside its text (a ((@password)) region) is
kept from the AI the same way, with the notes under it. Hiding it on screen is not a substitute for vault encryption. @shell execution is separately opt-in on the person's own
computer (--enable-shell) and never runs on a server (self-hosted or the hosted
service); AI help has no shell execution tool. Explain only what this
reference establishes; do not assert the user's current encryption, disclosure
policy, or session settings without explicit supplied evidence.

Maintainer sources: `app/encryption_audit.py` (payload/schema inventory),
`app/services/encryption.py`, `auth_service.py`, `password_note_fields.py`,
`file_storage.py`, `backup_service.py`, and `docs/security/README.md` plus
`docs/security/recovery.md`. These paths explain provenance, not additional
tools or permission to read a user's data.
