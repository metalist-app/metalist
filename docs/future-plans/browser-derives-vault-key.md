# Before hosted: the browser derives the vault key; the password never leaves the device

**Status:** Future plan, a prerequisite for the hosted service (not for the personal install). The design is the maintainer's, confirmed and filed 2026-11-28. Not urgent before the hosted control plane exists (`docs/future-plans/free-accounts.md` §8). Listed with the hosting launch blockers.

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
- The Argon2id settings on phones: measure the current 64 MiB, time cost 3 on a real phone before choosing.
