# Before hosted: the browser derives the vault key; the password never leaves the device

**Status:** Future plan, a prerequisite for the hosted service (not for the personal install). The design is the maintainer's, confirmed and filed 2026-11-28. Not urgent before the hosted control plane exists (`docs/future-plans/free-accounts.md` §8). Listed with the hosting launch blockers.

**Built 2026-11-29 (the maintainer's go-ahead the same day), both halves, for the hosted profile.** §6 is the server's half and what was decided on the way; §7 the browser's. Still to do before hosted launches: measure the settings on a real phone (§5), and the open points at the end of §6 and §7.

---

## 1. The design

On hosted, **the vault password never leaves the user's device.** The browser derives the key from it (Argon2id, with the vault's public key-derivation settings, which the user's own process serves before unlock) and sends only that key to the user's own process, over TLS. The process unwraps the data key with it. Nothing else ever receives the password.

**Why:** a compromised server could read an unlocked vault either way. But a captured key opens only that one vault, while a captured password, which people reuse, can open their other accounts too.

## 2. Today (checked 2026-11-28)

- **Sign-in sends the password itself,** and the server derives the keys: `POST /auth/login` reads `payload.password` (`app/api/routes/auth.py`, `login`) and calls `AuthService.unwrap_dek_for_password` (`app/services/auth_service.py`).
- **Other routes that receive the password:**
  - `POST /auth/settings/password/create`
  - `PUT /auth/settings/password/change` (`current_password`, `new_password`)
  - `DELETE /auth/settings/password/remove` (`current_password`)
  - a restore over a vault with a password: `target_password` (`app/api/routes/backups.py`, `_verify_target_namespace_password`)
- **Two derivations, not one.** The settings row keeps an `auth_verifier` (with `auth_salt`, `auth_iterations`) that checks the password, and a key-encryption key (`kek_salt`, `kek_iterations`) that unwraps the data key (`encrypted_dek`). Both use Argon2id with `kdf_memory_cost_kib` and `kdf_parallelism` (`app/db/schema.py`, app settings).
- **The key settings are partly public already:** `GET /auth/status` returns `kdf_algorithm`, `kdf_memory_cost_kib` and `kdf_parallelism` before sign-in. The salts and the time cost are not served.
- **No Argon2 in the browser:** nothing under `app/static/js/vendor/` derives a key.
- **The defaults:** 64 MiB of memory and a time cost of 3 (`app/config.py`, `DEFAULT_KDF_MEMORY_COST_KIB`, `DEFAULT_KDF_TIME_COST`).
- **No recovery key exists yet.** The hosted one is planned to come with the account (`docs/security/FUTURE-SECURITY-WORK.md`, "Deferred: Multiple Unlock Methods").

## 3. What it needs

1. **An endpoint that serves the vault's public key-derivation settings before unlock:** the algorithm, memory, time cost, parallelism and the salt the key is derived with.
2. **Argon2id in the browser** (WebAssembly), vendored and pinned like the other vendored code, with settings that stay usable on phones.
3. **Sign-in, unlock, password change, password removal, restore and recovery take a key instead of a password.**

## 4. Found when filed (2026-11-28)

- **The password check needs a new form.** Today `auth_verifier` is computed from the password on the server. If only the key arrives, either the key itself is what's checked (a wrong key fails to unwrap the data key, whose authentication tag says so), or the browser also derives the verifier's input. To decide when it's built.
- **Changing the key settings needs care.** The settings are served before unlock and the browser must use exactly the vault's, so raising the cost later is a change made at a password change, never in place.
- **It changes `docs/security/README.md`'s description of sign-in,** and a review of the new endpoint: it tells anyone who can reach the process the vault's salt, which is public by design but new to expose.
- **It meets "Deferred: Multiple Unlock Methods"** (`docs/security/FUTURE-SECURITY-WORK.md`): the hosted recovery key and passkeys add ways to unlock, which that note says come with a `key_wrappers` table. Plan the two together.

## 5. Open

- **Proposed, not decided:** the same protocol for every client and deployment profile, so the personal install doesn't keep a second path.
- How the browser's key is checked (§4, first point).
- The Argon2id settings on phones: measure the current 64 MiB, time cost 3 on a real phone before choosing. **The page to measure with is built (2026-12-03):** `/key-timing` on any MetaList, no sign-in. It derives one key five times at the settings a new password gets on that server (from `GET /auth/key-settings`), with the same vendored Argon2id a hosted sign-in uses, from a random password and salt made in the page, and shows each time, the median and the device, with Copy Result (`app/templates/key_timing.html`, `app/static/js/key-timing.js`, `key-timing-report.js`). Only that page's script policy allows WebAssembly off the hosted service. A run that fails (a phone out of memory) shows as `Failed: …` in the report. On the maintainer's Mac: a median of about 110 to 120 ms. **Measured on a real phone 2026-12-03:** the maintainer's iPhone (iOS 26.6 Safari), at 64 MiB, 3 passes, parallelism 4: runs of 137, 124, 194, 120 and 190 ms, a median of 137 ms, with no failure. The phone needs no lighter settings for its speed; the choice is still the maintainer's. The page scrolls since that day: on the phone the report ran past the window and hid its buttons. To measure again: open `https://<computer>.local:<HTTPS port>/key-timing` on the phone, with the vault shared on the network and MetaList's root trusted (`docs/ui/phone.md`).

## 6. Built 2026-11-29: the server's half

**What a browser sends in place of a password.** From the password and the vault's public settings it derives, with Argon2id, the **key** that wraps the vault's data key (the settings row's `kek_salt`). For a new password it also derives the **verifier** (`auth_salt`), with salts it makes itself. Bytes travel as lowercase hexadecimal.

- `GET /auth/key-settings`, before unlock, no session: whether the vault has a password; the algorithm and key length; the vault's key salt, time cost, memory and parallelism; and the settings and salt length a new password must use. Not the verifier, its salt, or anything of the wrapped data key.
- `POST /auth/login/key` `{key}`: sign-in. A wrong key counts as a wrong password, towards the same lock-out.
- `POST /auth/settings/password/create/key`, `PUT /auth/settings/password/change/key`, `DELETE /auth/settings/password/remove/key`: the three password changes, from the current key and, for a new password, its verifier, key, both salts and the settings they were derived with.
- **On `hosted` every route that takes a password refuses** (`refuse_passwords_when_hosted`): `/auth/login` and the three password routes. Elsewhere both ways work.
- Code: `AuthService.key_settings`, `unwrap_dek_for_key`, `set_derived_password`, `change_derived_password`, `remove_password_with_key`, `DerivedPassword` (`app/services/auth_service.py`); the routes in `app/api/routes/auth.py`. The password routes now go through the same code after deriving on the server, so there is one path, entered two ways. Tests: `tests/unit/test_browser_derived_keys.py`. Tried against a hosted vault with a script standing in for the browser.

**Decided on the way (§5's open points):**

- **How the key is checked** (§4, first point): by unwrapping the data key. Its AES-GCM tag fails for any other key, and that failure is the "wrong password" (`unwrap_dek_for_key`, the one declared catch). The verifier is not sent at sign-in.
- **The verifier is still written,** derived by the browser for a new password. So the stored vault is the same whichever way its password was set, and **a backup moves both ways** between a MetaList that takes passwords and one that takes keys. Without it, a vault from the hosted service could not be opened on a personal install.
- **The server checks what it can of a new password:** the lengths, that the two salts differ, and that the settings are exactly this MetaList's own (never weaker ones a page chose). It cannot check the password's strength, which it never sees: that is the page's to do (zxcvbn is vendored there already).
- **Raising the cost later** (§4, second point) happens at a password change, as planned: a change always uses this MetaList's current settings.

**Still open:**

- **The same protocol in every profile?** (§5, proposed.) The server takes keys in every profile; the browser's half decides who uses them. Nothing forces the answer yet.
- **The settings on phones** (§5): measured 2026-12-03, a median of 137 ms on an iPhone at the current settings; still to be chosen.
- **Restore over a vault with a password** (`target_password`): not changed. Restore is refused on `hosted`.
- **`key_wrappers`** (§4, last point): not touched; the recovery key and passkeys come with it.

## 7. Built 2026-11-29: the browser's half

- **Argon2id in the page:** hash-wasm 4.13.0 (the maintainer's choice the same day, over a pure JavaScript one that needs no WebAssembly but is several times slower). Only its Argon2 file is shipped, vendored and pinned like the rest (`app/static/js/vendor/hash-wasm-argon2-4.13.0.min.js`, `docs/security/vendor-manifest.json`, `docs/security/supply-chain.md`). Its answers are the server's, byte for byte, including for text outside ASCII (`tests/unit/vault_key.test.mjs` holds the server's answers). The password goes in as its UTF-8 bytes exactly as typed: the server derives from the same bytes.
- **The script policy:** WebAssembly must be allowed by name (`'wasm-unsafe-eval'`, which does not allow `eval`). Only a server whose page derives keys sends it (`derives_keys_in_the_browser`, hosted today; `app/security/http_headers.py`); everywhere else the policy is unchanged.
- **Who derives:** the page, where its server is `hosted` (`derivesVaultKey`, `deployment-profile.js`). Elsewhere the page sends the password as before.
- **The four requests** (`password-requests.js`): sign-in, and setting, changing and removing the password. Where the page derives, each goes to its `/key` route with keys; `vault-key.js` reads the vault's settings (checked before use), derives the key, and for a new password makes two salts and derives the verifier and the key. The sign-in page and the password dialogs call these and nothing else builds such a request.
- **The page refuses a weak new password itself** where it derives, with the server's limits and words (12 to 72 characters, zxcvbn score 4), before anything is derived or sent: the server never sees the password, so it cannot.
- **Tried in a browser on a hosted vault:** Add Password, a wrong and a right sign-in, a weak and a good Change Password. Every request carried keys only, and no password was in any log.
- **Timing:** about 150 ms a derivation on the maintainer's Mac (64 MiB, 3 passes). A sign-in is one derivation; a new password two; a change three.

**Still open:**

- **A real phone** (§5): measured 2026-12-03, a median of 137 ms a derivation on an iPhone (iOS 26.6).
- **Remove Password on hosted: left out** (decided 2026-11-29, the maintainer). Hosted never has a vault without a password. Built 2026-11-30: the command is not offered and its route refuses.
- **The first password on hosted** (decided 2026-11-29, the maintainer; built 2026-11-30): the account's first sign-in sets the vault password before anything else is shown, through the key route. It is separate from the account's own sign-in credential.
  - **The page:** a hosted vault without a password opens on the sign-in screen as the form that creates one: one line ("Create your vault's password. Write it down: MetaList can't recover a forgotten password."), `New password`, `Confirm password`, `Create Password`. The server renders it so (`creates_first_password`, `app/templates/index.html`), and only there: every other page has the sign-in form alone, so a password manager never sees a second password field. A mismatch or a weak password is said under the button, in the Add Password dialog's words. Creating it signs this window in and opens the vault; the form is the sign-in form from then on (`Auth._createFirstPassword`, `_becomeSignInForm`).
  - **The server:** the session a vault without a password hands out is refused on hosted (`refuse_opening_a_vault_without_a_password_when_hosted` on `POST /auth/session`), so no vault route answers until the password is set. The route that sets it needs no sign-in, as everywhere: whoever reaches the container first sets the password, so the hosted service must let only the account's owner reach it.
  - No strength or length meters on this screen yet (the Add Password dialog has them); the refusal says what is wrong.
- **The same protocol in every profile:** to be decided after the phone measurement, which the maintainer runs on a real phone from a small page that times one derivation at these settings. The page is built (`/key-timing`, §5), and the measurement was taken 2026-12-03 (137 ms on an iPhone), so this can now be decided.
- **The new vault walkthrough** sets its password through the same requests (`Auth.setPasswordKeepingThisWindow`), so it derives too; not tried in a browser on hosted.
