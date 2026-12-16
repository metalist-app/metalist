# Post-quantum key exchange: connections that a recording can't open later (decided)

**2026-12-15 update.** MetaList now requires Python 3.14. New installations use `uv tool install --managed-python --python 3.14 metalist`. Stop an older installation and reinstall with `uv tool install --managed-python --python 3.14 --force metalist`. The measurements and commands below describe the original December 2 investigation.

**Status:** Decided by the maintainer 2026-12-02. Filed and measured the same day (§2, §6). **Nothing in MetaList needed changing for the key exchange itself** (§2). **Built 2026-12-03:** the warning (§3: the startup line, Version Info's two rows, AI Agent Settings' line, each saying how to fix it) and the install docs (§4: `README.md` gives `uv tool install --managed-python metalist`; the self-hosting page's outline says what a proxy needs). **The self-hosting page is written (2026-12-05):** `docs/self-hosting.md` says what the proxy needs, without claiming anything. Not done: the hosted service's own verification (§0). Until then, still no "post-quantum" claim anywhere (§0).

---

## 0. The decision

- **Hosted connections use hybrid post-quantum key exchange before launch:** ML-KEM with a classical curve, in TLS 1.3 the group `X25519MLKEM768`. The hosted service sets up its load balancer, proxy and container image for it.
- **Someone who runs MetaList themselves is told when their setup can't,** if their vault can be reached from other machines. It is said, never refused.
- **Why now:** the connection carries what signs a person in (the password, or the key the browser derives from it) and every note read or saved. A recording made today can be opened by a quantum computer built later. Stored data doesn't have this problem (§1).
- **No "post-quantum" claim in the app or the docs** until §3 and §4 are built and the hosted service has verified its side. Even then the claim is about encryption in transit and at rest, never "end-to-end".

## 1. Where MetaList uses public-key cryptography

Only the key exchange is at risk from a recording made today. A signature can't be forged afterwards, so the certificate's key can wait.

| Where | What it is | What it protects | Change now? |
|---|---|---|---|
| The HTTPS listener (`main.py:_start_https_proxy_server`) | Python's `ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)` with the certificate loaded and nothing else set: OpenSSL's default groups, TLS 1.2 and later | Sign-in and all notes, for a vault opened over HTTPS directly (a shared vault, a self-hosted one without a proxy) | No code change: the group comes from Python's OpenSSL (§2) |
| MetaList's own certificate (`app/server_runtime.py:_write_default_tls_pair`) | Self-signed, RSA-2048, SHA-256 | Which server the browser is talking to | No. A signature; browsers take no post-quantum certificates yet |
| Outbound HTTPS: AI providers (`app/services/agent/*_inference.py`), link titles, icons, web fetches and remote images (`app/services/public_http.py` and their callers), the leaked-password check, the update check and download (`self_update.py`, `update_installer.py`) | `httpx` and `urllib` with Python's default client context; `public_http.py` builds `httpx.create_ssl_context(verify=True, trust_env=True)`, which is the same default | Note text sent to an AI provider; the addresses of links; five characters of a password's hash | No code change (§2) |
| The hosted service's proxy and a self-hoster's own reverse proxy | Not MetaList's code | Sign-in and all notes, when the proxy ends TLS | Theirs to set up; MetaList can't see it (§6) |

Not public-key, and not at risk:

- **Stored data:** AES-256-GCM under a key derived with Argon2id (`app/security/streaming_blob.py`, `app/security/encryption.py`).
- **Sessions:** random tokens checked against the database (`app/services/tokens.py`).
- **The update installer:** pinned by SHA-256 (`app/services/update_installer.py`).
- **No passkeys and no signature code** exist today; `app/db/schema.py` only names them as a later addition.

## 2. What was measured (2026-12-02, on the maintainer's Mac)

Nothing in MetaList, `uvicorn` or `httpx` sets the key exchange groups (`set_ecdh_curve` is called nowhere), so the group is whatever Python's OpenSSL offers.

| Python | Its OpenSSL | The HTTPS listener chose, with a client offering everything | Outbound to a server that takes only `X25519MLKEM768` |
|---|---|---|---|
| Homebrew 3.11.11 and 3.14.7 | 3.6.3 | `X25519MLKEM768` | Connects (`httpx`, the `public_http.py` context, `urllib`) |
| python.org 3.12.3 | 3.0.13 | `X25519` | Refused: handshake failure |

- **The listener** was a throwaway MetaList started under each Python and read with `openssl s_client` (OpenSSL 4.1). On OpenSSL 3.6 it still serves a client that offers only `X25519`, and a TLS 1.2 client: nothing is refused.
- **The services MetaList calls** were asked for a handshake only: the two AI providers, PyPI and the leaked-password service chose `X25519MLKEM768`; GitHub (the updater's download, pinned by SHA-256) chose `X25519`.
- **A uv-managed Python on this Mac** (3.10.20) reports OpenSSL 3.5.7.
- **The maintainer's own MetaList** runs on the python.org 3.12.3, so today it can't.

**Python can't be asked which group a connection used** before 3.15 (no `SSLSocket.group()`), and `set_ecdh_curve("X25519MLKEM768")` is refused on every Python tried. What does work, on all three: a handshake in memory between the listener's kind of context and a default client. The server's first message is sent in the clear and names the chosen group (`0x11EC` for `X25519MLKEM768`). That observes what this install really does, including an OpenSSL whose configuration narrows the groups, where a version comparison would guess.

## 3. To build: say when a reachable vault can't

Agreed shape (from the decision; details open in §6):

- **When:** the vault can be reached from other machines and its TLS doesn't choose `X25519MLKEM768`. Not for a vault that listens on this computer only.
- **Where:** at startup, on the terminal; and in Version Info, two rows: the OpenSSL version, and whether post-quantum key exchange is available.
- **Never refused:** the vault starts and serves as before.
- **How it's known:** the handshake in memory (§2), run once at start with the listener's own certificate, not a comparison of version numbers. **Built 2026-12-02, used by nothing yet:** `app/security/tls_key_exchange.py` (`groups_offered_by` for what an outbound call offers, `group_chosen_by` for what a listener chooses; `tests/unit/test_tls_key_exchange.py`). It opens no socket. On this Mac it reads `X25519` on the python.org 3.12.3 and `X25519MLKEM768` on Homebrew's 3.11 and 3.14, as measured by hand in §2. A listener held to TLS 1.2 reads as no group at all.

**Built 2026-12-03** (`app/services/key_exchange_status.py`; `main.py`, `_say_when_a_shared_vault_cannot_use_post_quantum`; `GET /auth/status` `key_exchange`; `version-info-modal.js`, `keyExchangeRows`; the AI key status's `uses_post_quantum`, `post-quantum-line.js`; `tests/unit/test_tls_key_exchange.py`). The startup line reads the listener's own context; Version Info and AI Agent Settings read what this Python offers when it calls out, the same library. Run under each Python on the maintainer's Mac on 2026-12-03: the python.org 3.12.3 (OpenSSL 3.0.13) reads No for both and prints the line; Homebrew's 3.11.11 and 3.14.7 (OpenSSL 3.6.3) read Yes for both, as in §2.

Acceptance checks, agreed with the decision:

1. A shared vault started on a Python with OpenSSL 3.0 prints one plain line at start saying connections to it aren't protected against a later quantum computer, and that a Python with OpenSSL 3.5 or later fixes it.
2. The same vault on OpenSSL 3.5 or later prints nothing about it.
3. A vault that isn't shared prints nothing, on either.
4. Version Info shows the OpenSSL version and Yes or No for post-quantum key exchange, on every install, shared or not.
5. On the hosted service MetaList has no HTTPS listener (the proxy ends TLS), so there's no startup line; Version Info still shows the two rows, which there speak for outbound calls only.

Version Info reads `GET /auth/status`, which answers before sign-in. The OpenSSL version would join the app version there; whether that's acceptable for a server on the internet is in §6.

## 4. To build: the install docs

- **MetaList was installed with `uv tool install metalist`** (`README.md` until 2026-12-03). uv uses a Python it finds on the computer before one of its own, and the in-app updater keeps the Python the install started with (`app/services/update_preflight.py`, `--python sys._base_executable`). So an install that began on an old python.org Python stays on its OpenSSL through every update.
- **`uv tool install --managed-python metalist`** makes uv use its own Python (the flag exists in uv 0.11.23, checked here). uv's Pythons carry OpenSSL 3.5 or later on every system (§4.1), so this is the install to recommend. **Built 2026-12-03:** `README.md` gives it, with why.
- **A release check** that every tested Python carries OpenSSL 3.5 or later can't be added: GitHub's Python 3.11 on Windows and macOS is the python.org 3.11.9 (OpenSSL 3.0.13), and its Linux Pythons are built against Ubuntu 24.04's OpenSSL 3.0 (§4.1). MetaList supports 3.11, so the tests must pass on both kinds; `tests/unit/test_tls_key_exchange.py` does.

### 4.1 Which Pythons carry OpenSSL 3.5 or later (looked up 2026-12-02)

From each project's own changelog, build script or package index, opened that day; nothing was installed to check. The python.org and Homebrew rows were read a second time by hand. OpenSSL 3.5.0 (April 2025) is the first whose default offer includes `X25519MLKEM768` (its `NEWS.md`).

| Where the Python comes from | OpenSSL 3.5 or later? |
|---|---|
| **uv's own Pythons** (`--managed-python`; `astral-sh/python-build-standalone`) | **Yes**, 3.11 and later on macOS, Linux and Windows, in builds from 2025-09-18 on (3.5.3 then, 3.5.10 in the build of 2026-12-01). Its Python 3.10 on Windows never left OpenSSL 1.1.1; MetaList needs 3.11 anyway |
| **python.org installers,** Windows and macOS (also what winget, the Windows install manager and the Microsoft Store install) | **3.14.6 and later** (2026-06-10; 3.14.0 to 3.14.5 are 3.0). **3.13.16 and later** (2026-09-30; earlier 3.13 are 3.0). 3.15: every release. **3.11 and 3.12: never.** Their last installers (3.11.9, 3.12.10) carry 3.0 and no more are made |
| **Homebrew** | **Yes.** `python@3.11` to `python@3.13` use `openssl@3` (3.5.10 today), `python@3.14` uses `openssl@4` (4.1.1). Homebrew's Pythons load OpenSSL at run time: on this Mac, 3.11 to 3.14, some of them two years old, all report the installed 3.6.3 |
| **Ubuntu** | 25.10 and 26.04: yes (3.5). 22.04, 24.04 and 25.04: no (3.0, 3.0, 3.4) |
| **Debian** | 13: yes (3.5.9). 12: no (3.0) |
| **Fedora** | 43 and later: yes. 41 and 42: no (3.2) |
| **RHEL, AlmaLinux, Rocky** | 10.1 and later: yes. **9.7 and later carry 3.5 but don't offer the post-quantum groups** until the administrator turns them on (`update-crypto-policies --set DEFAULT:PQ`, RHEL 9.7 release notes). Earlier 9 and 10.0: no (3.2) |
| **Docker's official `python` images** | `python:3.x`, `-slim` (Debian 13) and `-alpine`: yes. The `-bookworm` tags (Debian 12): no |
| **GitHub's runners** (`actions/setup-python`) | Windows and macOS: the python.org builds, so 3.14 yes and 3.11 no. Linux: built on the runner against Ubuntu's own OpenSSL, so no on 22.04 and 24.04 (read from the build script, not checked on a runner) |

- **The Python version alone doesn't tell,** and neither does the OpenSSL version (RHEL 9.7). That is the case for reading the handshake (§3) and against comparing version numbers.
- **Not checked:** whether Debian's, Ubuntu's or Fedora's own OpenSSL configuration narrows the groups; which uv release first downloads the 2025-09-18 builds; a uv Python downloaded before then stays as it is until it is upgraded.
- **Sources:** `docs.python.org/3.X/whatsnew/changelog.html` (search "OpenSSL") and `python/cpython` issue 158010; `github.com/astral-sh/python-build-standalone` releases, `cpython-windows/build.py` and `cpython-unix/targets.yml` at tag `20250918`; `formulae.brew.sh/api/formula/python@3.14.json` and `openssl@3.json`; Launchpad's and `sources.debian.org`'s `openssl` listings; `packages.fedoraproject.org/pkgs/openssl/openssl/`; the RHEL 9.7 and 10.1 release notes; `docker-library/official-images` (`library/python`); `actions/python-versions` (`builders/`).

## 5. Not needed now

- **The certificate's RSA key** stays (§1).
- **Protecting the vault key above TLS** (so a broken connection alone doesn't give it away) stays after launch.
- **Raising the listener's minimum to TLS 1.3 or refusing classical-only clients** is not asked for: an older phone or browser must still get in.

## 6. Found when filed, and answered

The five questions below were answered by the maintainer on 2026-12-02 ("Yes, all five", as passed on that afternoon). All five are built (2026-12-03); the self-hosting page, which says what the proxy needs, was written 2026-12-05 (`docs/self-hosting.md`).

- **The note this came from was right about the code:** the certificate is RSA-2048 in `app/server_runtime.py`; stored data is AES-256-GCM with an Argon2id key. One correction: TLS is ended by the small HTTPS listener in `main.py`, not by `uvicorn`, which serves plain HTTP behind it.
- **Outbound calls from a vault that isn't shared.** Note text sent to an AI provider crosses the internet from every install with an AI set up, shared or not. By the rule in §3 such a vault gets no startup line. Version Info would still say No. Is that enough? **Answered:** say it where the AI is set up too. When the handshake check says no, the AI settings carry one line saying that what is sent to the provider doesn't use post-quantum key exchange on this install, and how to fix it. Version Info shows it as well. Still no startup line for a vault that isn't shared.
- **A vault behind someone's own reverse proxy** listens on this computer only, so it gets no warning, yet it's reachable from anywhere and the proxy decides the key exchange. MetaList can't see the proxy's handshake. The self-hosting page (`docs/self-hosting.md`) should say what the proxy needs. **Answered:** agreed. No warning, since MetaList can't see that handshake; the self-hosting page says what the proxy needs: OpenSSL 3.5 or later, or its equivalent, offering `X25519MLKEM768`.
- **The OpenSSL version in `GET /auth/status`,** readable before sign-in (§3). **Answered:** the OpenSSL version and the yes/no show only after sign-in, on every profile but `personal`; before sign-in the route answers as today.
- **Existing installs that can't** (asked with the others). **Answered:** the startup line, the AI settings line and Version Info all say how to fix it: install again with `uv tool install --managed-python metalist`.
- **The install command.** Should `README.md` give `uv tool install --managed-python metalist` as the way to install (§4, §4.1)? It gets every new install a Python that can, on every system. Its cost: uv downloads a Python even when the computer has one. An existing install changes only by installing again. **Answered:** yes, `README.md` gives `uv tool install --managed-python metalist`.
- **The hosted container's Python** decides outbound calls there too, so the image needs a Python with OpenSSL 3.5 or later even though the proxy ends inbound TLS. Told to the hosted service 2026-12-02; its image build now fails on an older OpenSSL (its answer the same day). The version alone doesn't settle it (§4.1, RHEL 9.7), told to it too.
