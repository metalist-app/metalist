# Hosted account states

**Status:** Future plan; read-only mode built 2026-12-03 (§3.1), with the open page following the vault's access across a restart. Written 2026-11-06 at the maintainer's request: read-only mode is app work, so the states are written down here, while the control plane that decides them gets a repository of its own, public and separate from MetaList (`free-accounts.md` §8, changed 2026-11-28 from private). Periods marked *proposed* are for the maintainer to set.

Vocabulary as in `docs/AI-SUMMARY.md`: users see **vault**; code, APIs and backup archives say **namespace**. Names match `hosted-own-copy.md` ("trial, active, lapsed, cancelled during the grace period").

---

## 1. Why

Three notes lean on these states and none defines them:

- `hosted-own-copy.md`: the one-time "Download your own copy" prompt (trial ends, cancel, lapse, account deletion) and the download never being gated.
- `free-accounts.md`: a revoked or ended grant behaves "as a lapsed subscription".
- `docs/design/folder-import-and-file-previews.md`: the import's total bar measures against the hosted plan's storage.

## 2. The states

| State | Starts when | In the app | Ends |
|---|---|---|---|
| **Trial** | Sign-up | Everything, within the plan's storage | Subscribing → Active. Trial end → Lapsed |
| **Active** | A subscription, or an operator's grant (`free-accounts.md`) | Everything | Cancelling → Cancelled. A payment that fails after the provider's retries, or a revoked or ended grant → Lapsed |
| **Cancelled** | The user cancels | Everything, until the paid period ends | Resubscribing → Active. Period end → Lapsed |
| **Lapsed** | See the rows above | **Read-only:** read, search, export, download your own copy, lock and unlock, change the password. No edits, uploads, imports or restores | Subscribing → Active, everything intact. After 30 days (*proposed*) → Closed |
| **Closed** | Lapsed ran out | The vault doesn't open. The user can sign in to subscribe (→ Active, everything intact) or download their own copy | After 90 days (*proposed*) → Deleted |
| **Deleted** | Closed ran out, or the user deletes the account | Nothing; the account is gone | — |

- **Account deletion** by the user shows the own-copy prompt first (`hosted-own-copy.md` §4), then deletes. Retained snapshots go as the privacy policy says (`docs/design/file-storage.md` §10.2).
- **Emails** (*proposed*): 14 days before a trial ends, a grant ends (`free-accounts.md` §4), and Closed ends; one when an account becomes Lapsed.

## 3. What this repository does

- **The state comes from the deployment,** in the `hosted` profile (`docs/ready-to-build/deployment-profiles.md`): the control plane sets it and the app reads it. Never a user setting, as hosted mode itself (`hosted-own-copy.md`, invariant 6).
- **The server enforces read-only.** In Lapsed every write route refuses with a polite rejection (as `InputRejected`); hiding controls is not enough, as with hosted backup folders (`hosted-own-copy.md`, "Problems", 3).
- **The screen:** editing controls dim and inapplicable menu items are hidden; one floating card says the vault is read-only, with Subscribe and Download Your Own Copy. Minimal text.
- **Decided 2026-12-03 (the maintainer, as passed on that morning):**
  - **MetaList knows two conditions only,** everything or read-only: one environment variable read at the vault's start, and the service restarts the container when the state changes, as for the plan limits. Trial, Active and Cancelled look alike to it; Closed never reaches it.
  - **The card's Subscribe button** opens the account pages' address, which the service passes in the environment.
  - **The own-copy command** is `Download Your Own Copy…` (`hosted-own-copy.md`, "Decided 2026-12-03"; built that day for a running vault). The download from a Closed account, whose vault doesn't run, is built straight after read-only mode (the same section, item 6).
- **Built 2026-12-03: read-only mode** (§3.1), and MetaList's part of the download from a Closed account: `metalist-pack-snapshot` turns one of the service's snapshots into the own-copy archive (`hosted-own-copy.md`, "Packing a snapshot"). The account pages that offer it are the hosted service's.
- **State changes never touch data.** The vault stays encrypted and unchanged through Trial, Active, Cancelled, Lapsed and Closed.

### 3.1 Read-only mode, as built (2026-12-03)

**The environment** (`app/services/vault_access.py`; the names were agreed with the hosted service that day, which sets both on every hosted start, restarts the container when an account's state changes, and makes the account address work for a signed-out visitor):

- `METALIST_VAULT_ACCESS` is `full` or `read-only`. `METALIST_ACCOUNT_URL` is the address of the account pages (`https://…`).
- A hosted start without either, or with another value, stops with a message that names the variable. Off hosted both are ignored, as the plan's limits are.
- Both are read at the start, so the service restarts the container when the account's state changes. A page open across that restart follows the new access without a reload ("Across a restart" below).

**The server** refuses by default. Every route that changes anything already goes through one decorator (`transactional_route`, `app/api/transactions.py`); in a read-only vault it refuses before the route runs, with "This vault is read-only. Subscribe to make changes." (`VaultReadOnly`, an `InputRejected`: a `400` the page shows as a calm banner). A route stays open only when it is marked `@works_in_read_only_vault`, so a new route is refused until someone decides otherwise.

- **Open:** signing in and out, Lock and unlock, changing the password, the session timeout, preferences, tab and view state (sort, filters, scroll, which notes are folded), the folder tree shown or hidden and a folder chosen in it, search and its suggestions, export, the own-copy ticket, the AI chat and its settings, link titles and site icons (a cache, not the person's notes), problem reports.
- **Refused:** every edit of a note, its tags, its files and its order; uploads; imports; Trim Unused Files; every change to a tag rule or a reminder (both open for reading, below; the page doesn't start reminders, so none fires); creating, renaming and deleting virtual folders; Undo and Redo; accepting or rejecting AI-proposed tags.
- **The list is pinned:** `tests/unit/test_read_only_vault.py` holds the transactional routes that stay open, read from the real app, so opening one more is a change someone makes on purpose.
- **Outside a route's own transaction** two places change notes and ask too: `apply_bulk_proposals`, and an AI tagging run (`TaggingRun.validate_current`), which answers in the chat that no tags were proposed or changed and calls no model.
- **Folding a note counts as reading,** although the fold is saved on the note: it changes nothing a person wrote, and a vault that can't be folded can't be read.
- Restore and the folder backups were already refused on hosted (`deployment-profiles.md`).

**The page** (`read-only-vault.js`, `deployment-profile.js`: `isVaultReadOnly()`, told through `#deployment-profile`):

| The person does | What happens |
|---|---|
| Opens the vault | A card at the bottom right: "This vault is read-only.", **Subscribe**, **Download Your Own Copy…**, and × |
| Presses × | The card hides until the page is opened again, or until the next attempted edit |
| Clicks in a note's text, or its window's edit control | Nothing starts; the card comes back if it was hidden |
| Presses Enter for a new note, or the phone's ＋ | No note; the card comes back. The ＋ is dimmed |
| Drags a note | The drag doesn't start |
| Drops a file or a link on the page | Refused; the card comes back |
| Opens a menu | What would change the vault is left out (the command menu: `CHANGING_COMMANDS`; right-click menus: `context-menu/read-only-items.js`). A menu left with nothing doesn't open |
| Opens Open Reminders | The list of reminders, with its search and filter, and nothing else: no form, and no Edit, Done, Snooze or Delete on a row (`reminder-modal.js`). No reminder fires |
| Opens Edit Tag Relationships… | The tags and their rules, to browse and search; the controls that add, edit or remove one are left out (`ontology-modal.js`, class `ontology-reading`) |
| Folds, searches, sorts, filters, switches tabs, exports, prints, downloads their own copy, changes the password or a setting, asks the AI | Works as always |
| Anything else that would change the vault (Undo by keyboard, for one) | The server refuses, and the banner says "This vault is read-only. Subscribe to make changes." |

- **The card at each opening is the own-copy prompt for a lapse** (`hosted-own-copy.md` §4). The prompts at cancelling and at deleting the account belong to the account pages, where those happen.
- **Tried 2026-12-03** in a throwaway hosted vault: each row above; a start without `METALIST_VAULT_ACCESS` stops; an own copy downloaded from the read-only vault (a `.tar.gz` with its manifest and both databases); the card on one line at desktop width and inside the screen at phone width; put back to `full`, the vault was as it had been and took an edit ("Done when" 3, for Lapsed).
- **Not tried:** a real phone; a restore of a copy downloaded from a read-only vault (the archive is made by the same code as from any hosted vault, whose restore was tried, `hosted-own-copy.md`).
- **Reminders and tag relationships open for reading** (decided 2026-12-03, the maintainer, as passed on that day; built the same day): both commands stay in the menus, under their usual names. Their change routes stay refused, as everything else.
- **The trim notice rests** in a read-only vault (decided while building): its one button, Trim Unused Files…, would be refused.

**Across a restart** (decided 2026-12-03, the maintainer, as passed on that day: after Subscribe the open tab becomes writable on its own; built the same day). The service restarts the container when the account's state changes, and the open page takes the access from the restarted vault, not from what it held:

- **The status check says it:** `GET /api2/auth/status` carries `vault_access` (`full` or `read-only`), as this run was started. The page notes it at every check (`deployment-profile.js`, `noteVaultAccess`, which tells the rest of the page with `metalist:vault-access-changed`), and `ReadOnlyVault.followVaultAccess` sets the page up for it once signed in.

| Example: Dana's vault, open in a tab | What Dana sees |
|---|---|
| Read-only; Dana subscribes in the other tab | The vault restarts. The login screen comes over the page (the vault's key went with the old process), and the read-only card goes at once. After the password: reminders that are due show, and a click in a note's text edits it. No reload |
| Full; the account lapses while the tab is open, no note being edited | The login screen, then the read-only card. Reminder cards and the trim notice go; the phone's ＋ dims |
| Full; it lapses while Dana is typing in "Trip plan" | After the password, edit mode ends without a save (the server would refuse it), "Trip plan" shows as last saved, and what Dana typed since waits on a lasting card, "Not saved: this vault is read-only", with Copy (`reconnect-save-service.js`, `leaveEditingInReadOnlyVault`) |

- **Tried 2026-12-03** in a throwaway hosted vault, restarted by hand with the other access while its page stayed open: each row above; both dialogs in a read-only vault; phone width. Tests: `tests/unit/vault_access_followed.test.mjs`, `tests/unit/read_only_vault.test.mjs`, `test_auth_status_says_whether_the_vault_takes_changes`.
- **Not tried:** a real Subscribe through the service's account pages and proxy; a real phone. A Reminders dialog or tag editor open at the moment of the restart sits under the login screen and shows the new state when it is next opened.

## 4. Invariants

1. Only the end of Closed, or the user deleting the account, deletes data. No other state change alters a vault.
2. Export and the own-copy download work in every state while the account exists.
3. Read-only is enforced by the server, not by the screen.
4. Paid and granted accounts pass through the same states; only how they enter Active differs.
5. The control plane sets the state; the app never decides it.

## 5. Open

- The periods: Lapsed (30 days *proposed*), Closed (90 days *proposed*), the warning emails (14 days *proposed*).
- Does a trial ask for a card?
- How many failed payment retries before Lapsed (the payment provider's settings).
- ~~Whether AI features work while Lapsed (they may cost the service money).~~ **Decided 2026-12-03 (the maintainer, as passed on that morning):** AI answers keep working while Lapsed; anything that would write a note is refused like any other edit.

## 6. Done when

1. A test per state checks what the app allows and refuses, at the server.
2. Export and the own-copy download, then a restore of that copy, work in every state (as `hosted-own-copy.md` §5 already requires).
3. Subscribing from Lapsed or Closed returns the vault exactly as it was.
4. `docs/security/README.md` lists the account state as account data held by the control plane.
