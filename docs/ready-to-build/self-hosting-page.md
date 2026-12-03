# Self-hosting is community-only: a short page, no packaging

**Status:** Agreed with the maintainer 2026-10-27. Small; ready to write once the internet-facing fixes in `deployment-profiles` §3 land. The page's wording is proposed, so adjust what reads badly.

Written from a read-only look at the repo. Adds to `docs/ready-to-build/deployment-profiles.md`.

## Found when filed (2026-10-28)

Filed from `docs/inbox/2026-10-27-self-hosting-community-only.md`.

- **Not there yet:** the public base URL setting (§3 item 8). Leave it off the page until it exists. `METALIST_DEPLOYMENT` was built 2026-11-28 (`deployment-profiles` Status).
- **There:** `METALIST_DATA_DIRECTORY`, `METALIST_ALLOWED_HOSTS`, `METALIST_FORWARDED_ALLOW_IPS` and `METALIST_AUTO_GENERATE_TLS` (`app/server_runtime.py`). `METALIST_HOST` and `network-settings.json` are retired (2026-11-13): each vault's Shared box decides where it listens; behind a proxy on the same machine, leave it not shared. A container shares its vault at the start: `metalist --vault <name> --port <port> --share` (built 2026-12-02, `deployment-profiles` §3 item 10).
- **`@shell` never runs on `self-hosted`** (decided and built 2026-12-02): `--enable-shell` stops the start (`app/security/shell_execution.py`). The page needs no warning about it.
- **The first password takes a setup code** (built 2026-12-02, `deployment-profiles` §3 items 1 and 2): a vault without a password shows only the screen that creates one, and that screen asks for the code MetaList printed when it started (also `setup-code.txt` in the vault's folder). The page says where to find it.
- **No Docker or installer files exist,** and the README doesn't mention self-hosting.
- **`Back Up Now…`** is the palette's name for it. S3 is `docs/future-plans/backups-s3.md`.
- **Open:** where the page lives (proposed `docs/self-hosting.md`) and its wording.
- **Added 2026-12-02:** the page should say what post-quantum key exchange needs: a Python with OpenSSL 3.5 or later when MetaList serves HTTPS itself, and a reverse proxy that offers `X25519MLKEM768` when a proxy does, which MetaList can't check (`post-quantum-key-exchange.md` §4, §6).

---

## 0. The decision (agreed)

At launch, running MetaList on your own server (the `self-hosted` profile) is **community-only**:
- The code is public (MIT), plus **one short "Self-hosting" page** saying what it takes, with clear warnings.
- **No official Docker image, installer or setup scripts for self-hosting.** No promise that a release keeps any particular self-hosted setup working. No install support.
- **The safety fixes in `deployment-profiles` §3 still happen.** They protect anyone who self-hosts anyway: no first-visitor vault claim, no public vault list, no terminal prompts, the browser's time zone, proxies and certificates. Community-only means unsupported, not unsafe.

**Why:** every server setup is different, and supporting them would crowd out everything else. A misconfigured server that gets breached shouldn't read as "MetaList got hacked."

## 1. Don't build

- A Dockerfile, compose file, Helm chart or installer for self-hosting.
- Self-hosting install steps in the main README beyond one line pointing at the page.

If any of these already exist, leave them, but don't advertise them as supported.

## 2. The page (proposed)

**Where:** the code agent's choice, for example `docs/self-hosting.md`, with one line in the README pointing to it.

**Contents, short:**
1. **Unsupported, at the top:** `Self-hosting is community-supported. MetaList doesn't provide install help, an official image, or guarantees that an update keeps your setup working. If you want MetaList run for you, use the hosted service.`
2. **What you need:** a server you keep updated, a domain, TLS terminated at a reverse proxy (Caddy or nginx, for example), and Python 3.11 or newer with `uv`, as for a personal install (`uv tool install --managed-python metalist`). **Post-quantum key exchange** (added 2026-12-03 from `post-quantum-key-exchange.md` §6): the proxy decides it for every connection it ends, and MetaList can't see that handshake, so the page says the proxy needs OpenSSL 3.5 or later, or its equivalent, offering `X25519MLKEM768` (recent Caddy, or nginx built against OpenSSL 3.5). Outbound calls (an AI provider) are MetaList's own and use its Python: AI Agent Settings and Version Info say when that can't.
3. **Settings that matter,** each with one line:
   - `METALIST_DEPLOYMENT=self-hosted`
   - `METALIST_DATA_DIRECTORY`
   - each vault's Shared box (off behind a proxy on the same machine; `--share` at the start for a container)
   - `METALIST_ALLOWED_HOSTS`
   - `METALIST_FORWARDED_ALLOW_IPS` (the proxy)
   - `METALIST_AUTO_GENERATE_TLS=0`
   - the public base URL setting from `deployment-profiles` §3 item 8, once it exists
4. **Security:**
   - A vault has a password before it shows anything, and creating it takes the setup code MetaList printed when it started (also `setup-code.txt` in the vault's folder). Keep the server's files and its output to yourself.
   - `@shell` doesn't run on a server.
   - Keep the OS and MetaList updated.
5. **Backups:** use `Back Up Now…` to a folder on the server, or S3 when it exists. Test a restore.
6. **Where to ask:** GitHub Discussions on this repo. It's not enabled yet; the maintainer turns it on. Until then, leave the link out.

**Keep it to one screen or two.** It's a map, not a tutorial.

## 3. Acceptance checks

- The page exists, starts with the unsupported notice, and lists the settings above with one line each.
- The README points to it in one line.
- No new Docker or installer files.
- Every setting named on the page exists in the code; leave out any that don't yet.
