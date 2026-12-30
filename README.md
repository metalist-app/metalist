# MetaList

A minimalist single-user note-taking app focused on server-side rendering (SSR), fast in-memory tree operations, and efficient sync/diff updates.

## Features
- Rich text editing (ContentEditable) with image support
- Drag-and-drop note reordering
- Real-time content saving
- Keyboard shortcuts / cheatsheet (press `?` in the app)
- Linked-list ordering model for efficient reorders
- Optional password protection + encryption at rest (AES-GCM)
- Multi-tab search contexts with server-persisted scroll/search state (survives browser restarts)
- Manual namespace backups/restores to a user-selected backup folder with retention controls

## Changes

What changed in each release: [CHANGELOG.md](https://github.com/metalist-app/metalist/blob/main/CHANGELOG.md).

## How MetaList is built

MetaList is designed and directed by one person and built with heavy use of AI coding tools. Changes go through automated tests and code checks, and the source is public, so you can inspect it yourself.

## Technology Stack

### Backend
- FastAPI
- SQLite (via stdlib `sqlite3`) with a guard-aware wrapper (`SafeSession`)
- Mako templates for SSR

### Frontend
- Vanilla JavaScript (no framework)
- HTML5 Drag and Drop API
- ContentEditable for rich text editing
- CSS custom properties for theming

### Testing
- Python unit and CI tests (pytest) and JavaScript unit tests (Node's test runner)
- Browser suites that drive the running app in Chrome and Firefox (Puppeteer)
- A type check (mypy), static analysis (ShockHarness) and a dependency audit
- A branch is checked on GitHub before it merges; every push to `main` runs the full set on Windows, macOS and Linux

## Architecture (High Level)
- Server renders the base page via Mako templates.
- The browser client drives interaction via `/api2` JSON endpoints.
- Passwordless notes load into memory at startup; encrypted notes load after login. Rendering/search and ordinary authentication use memory; a read guard restricts intentional SQLite access to explicit windows.

## Security Boundary

Password protection encrypts namespace data at rest. While a namespace is
unlocked, the server must hold its data-encryption key and decrypted working
data in process memory, and the browser holds the decrypted content currently
rendered in the page. A sufficiently privileged local process, debugger,
administrator, browser extension, or process-memory dump can therefore expose
an unlocked namespace.

Explicit logout removes the live key and purges decrypted runtime stores, but
it cannot guarantee forensic overwriting of memory previously allocated by the
Python or browser runtimes. Protect the host account and operating system, and
see the detailed [security architecture and threat model](docs/security/README.md).

## Development

### Setup

MetaList requires Python 3.14 on every platform. The in-app updater keeps the interpreter used at installation. If you installed with an older Python, stop MetaList, reinstall once, then restart it. A direct install bypasses the updater’s automatic backup, so make a backup first.

```bash
uv tool install --managed-python --python 3.14 --force metalist
metalist
```

For a published one-off run with uv:
```bash
uvx --python 3.14 metalist
```

For a persistent uv tool install:
```bash
uv tool install --managed-python --python 3.14 metalist
metalist
```

`--managed-python` makes uv install MetaList on a Python of its own instead of one already on the computer. uv's Pythons carry OpenSSL 3.5 or later on every system, which connections need for post-quantum key exchange; many Pythons already installed (python.org's 3.11 and 3.12, Ubuntu 24.04's) don't. MetaList says when an install can't: at start for a vault shared on the network, in Version Info, and in AI Agent Settings ([details](docs/ready-to-build/post-quantum-key-exchange.md)).

For a persistent uv installation, you can update from inside MetaList: type **update** in the menu, open **Version Info**, and choose **Update to …** when a newer release is available. Each browser load or refresh asks the server to check PyPI asynchronously. A reminder-style notice links to Version Info the first time a newer version is discovered; the announced version is remembered in that namespace's client preferences. A slow or failed check does not block the app. Version Info can retry a failed check.

The in-app updater checks the selected release, creates verified backups, and restarts every namespace. Keep Version Info open to follow progress and reload when ready; closing and reopening it in the same page resumes progress. Signing in again may be necessary. Source checkouts and unmanaged installations still check for releases, but show why in-app installation is unavailable. Update job records and logs live under `~/MetaList/update-jobs/` (or the configured data directory). If installation/restart fails after servers stop, inspect the updater output and run `metalist` on the server to restart it; there is no automatic rollback.

You can also update and restart MetaList with one cross-platform command:
```bash
metalist update
```
The updater checks the installed version against the latest PyPI release first. If MetaList is already current, it reports the installed version and leaves all running namespaces untouched. When an update is available, it checks installer prerequisites and uses uv to install the candidate into a disposable tool environment with the current base Python interpreter. It checks dependencies and starts a temporary namespace to verify HTTP readiness, version, and runtime assets. A failed preflight leaves the current installation and running namespaces unchanged. After preflight succeeds, it stops running namespaces, and creates and verifies a new backup of every namespace before installation can begin. Each archive includes the complete notes/settings database, the attachments database when present, and any legacy search-history database. Locked namespaces are backed up with their encrypted data and key metadata intact, without requiring a password.

MetaList downloads its own checksum-verified uv 0.12.17 archive for the current operating system, architecture, and Linux C library. The verified archive and extracted executable are stored in the operating system's user cache; every update verifies the archive against its pinned upstream SHA-256 and the executable against the verified archive before use. That same executable performs both preflight and final installation. MetaList does not execute or replace the user's global uv. Download, verification, platform-selection, or version failures occur before any namespace is stopped. Already-installed releases retain their own updater code; the standalone repair launcher described in [recovery](docs/security/recovery.md#windows-updater-pe-resource-failure) supplies this managed installer to an older Windows updater.

Backups are saved to `~/MetaList/namespaces/<namespace>/backups/<namespace>-<timestamp>.metalist-backup.tar.gz`; the updater prints each verified path. Existing backups remain unchanged. Each vault keeps its newest 3 of these safety backups: once the updated MetaList has restarted, older ones are removed. If any backup fails, the update aborts with the current installation intact; run `metalist` to restart the stopped servers after resolving the failure.

Only after all backups pass does the updater hand off to an external PowerShell process on Windows or `/bin/sh` on macOS/Linux so the installed environment can unlock. It delegates installation to uv, pinning the current base interpreter and the exact tested package/dependency versions, using the cache populated during preflight with network access disabled. It then launches MetaList again, and reports the installed version (for example, `MetaList updated to v0.5.0.`). This protection requires an installed version containing the backup safeguard and applies to `metalist update` and the in-app update action; direct pip/uv install commands do not run it.

With Python 3.14, users can run `python -m pip install metalist`. For a non-editable local install from this checkout, use `uv pip install .` or `pip install .` instead of the editable command below.

```bash
python3.14 -m venv .venv
source .venv/bin/activate
python -m pip install --require-hashes -r requirements/ci.txt
python -m pip install --no-deps --no-build-isolation -e ".[dev]"

npm ci
```

On Windows, create the same `.venv` with `py -3.14 -m venv .venv` and activate it with `.venv\Scripts\Activate.ps1` in PowerShell. Run the same `python -m pip` commands after activation. Node dependencies are developer tooling; the application itself does not require Node.

### Run

Persistent data defaults to `~/MetaList`. Set `METALIST_DATA_DIRECTORY` to an absolute directory path before launch to use a separate data root, including namespaces, backups, certificates, logs, and runtime jobs. This is used by release tests to keep their disposable data separate from real notes.
The installed entrypoint starts or restarts every known namespace, prints their URLs, and exits:
```bash
metalist
```
The vaults' servers keep running after that, on every system: the terminal window can be closed (on Windows too since 2026-12-11; before, closing it stopped them).
For source-checkout compatibility, `python main.py` performs the same orchestration. Use `metalist work`, `python main.py --namespace work`, or `python main.py work` when you want one foreground namespace process.

Shell execution is disabled by default. To enable `@shell` for every namespace
started by the top-level orchestrator, use either:

```bash
metalist --enable-shell
python main.py --enable-shell
```

This flag is propagated to every namespace child process. The top-level process
prints a conspicuous shell-enabled banner before its namespace launch results.
Use `python main.py work --enable-shell` for one foreground namespace. Shell
routes remain restricted to loopback clients using a loopback request host,
even when the rest of MetaList is intentionally exposed to a LAN.

`@shell` runs only on your own computer. A MetaList started as a server
(`METALIST_DEPLOYMENT=self-hosted` or `hosted`) refuses to start with
`--enable-shell`.

A vault listens on loopback (`127.0.0.1`) until you share it: tick its Shared box in Manage Vault Ports. This keeps a normal laptop launch off LAN and public interfaces until you choose otherwise, vault by vault.
On first startup, MetaList also makes its own root certificate (`~/MetaList/certs/metalist-root-cert.pem`, limited to local names and home-network addresses) and a TLS pair it signs at `~/MetaList/certs/metalist-cert.pem` and `~/MetaList/certs/metalist-key.pem`, then enables HTTPS on the same bind host at port `8443`. A phone or another computer trusts the root once (on an iPhone: open `http://<computer>.local:<vault HTTP port>/metalist-root.cer` in Safari, install the profile, turn on full trust); a renewed pair or a new address then needs nothing more. If you already have real PEM files, point `METALIST_TLS_CERT` and `METALIST_TLS_KEY` at them instead. Set `METALIST_AUTO_GENERATE_TLS=0` only if you explicitly want HTTP-only startup.

Database selection:
- No explicit namespace on a single-namespace launch: `~/MetaList/namespaces/default/default.metalist.db`
- `--namespace work` or `METALIST_NAMESPACE=work`: `~/MetaList/namespaces/work/work.metalist.db`
- Files sit beside the notes database: `namespaces/work/files/catalog.db` names them and `namespaces/work/files/blobs/` holds one file per stored item
- Remembered launch ports, and whether the vault is shared on the network, are stored as plaintext metadata inside each namespace's main `*.metalist.db`
- Launch precedence is: explicit CLI flags > env vars > saved namespace profile; if a namespace has no saved profile, launch it once with explicit ports or configure ports from the UI
- Backups stay beside the namespace data under `~/MetaList/namespaces/work/backups/` and use one archive per snapshot with filenames like `work-<timestamp>.metalist-backup.tar.gz`
- The Backup Settings modal targets one user-selected backup folder and can include multiple namespaces in a single run
- Restoring `work` into `work` is the normal overwrite path; importing a backup under a different namespace name can create a new target namespace with automatically selected conflict-free ports.

Useful env flags:
- `API_PREFIX=/api2`: override API prefix (client assumes `/api2` by default)
- `METALIST_NAMESPACE=work`: select `~/MetaList/namespaces/work/work.metalist.db`
- `METALIST_ALLOWED_HOSTS=notes.example.com`: comma-separated names reached through a proxy, accepted in HTTP `Host` headers; loopback names are always accepted, and a shared vault also accepts this computer's own names and addresses
- `METALIST_PORT=8000` (default): bind the main app to a different port
- `METALIST_HTTPS_PORT=8443`: override the HTTPS port when TLS is enabled
- `METALIST_TLS_CERT=/path/to/fullchain.pem` + `METALIST_TLS_KEY=/path/to/privkey.pem`: override TLS paths
- `METALIST_AUTO_GENERATE_TLS=0`: disable automatic creation of the default self-signed TLS pair
- default TLS paths: `~/MetaList/certs/metalist-cert.pem` and `~/MetaList/certs/metalist-key.pem`
- `METALIST_FORWARDED_ALLOW_IPS=127.0.0.1,::1` (default): trust proxy headers only from those reverse-proxy IPs
- `--enable-shell`: opt in to local `@shell` execution for this launch; shell routes require a loopback client and loopback request host, and the capability is never persisted in namespace data. Refused when `METALIST_DEPLOYMENT` is `self-hosted` or `hosted`
- `--share` (with a named vault, as in `metalist --vault notes --port 8000 --share`): switch on that vault's Shared setting, the same one Manage Vault Ports shows, for a server nobody can reach to share its first vault from the page. The setting is kept; untick Shared to take it back

Running MetaList on your own server is community-supported: see [docs/self-hosting.md](docs/self-hosting.md).

### Remote Access / HTTPS
Open Manage Vault Ports (`Cmd/Ctrl+/`, then "Manage Vault Ports…"), tick Shared for each vault other computers may open, and save. The vault restarts at once and listens on the network; untick it to take it back. Other computers open `https://<this computer's name>.local:<the vault's HTTPS port>`, the address MetaList's startup lists for each shared vault. Use the name, not the number: the router can give the computer a new number, and MetaList's certificate keeps the one it was made at. A shared vault accepts this computer's own names and addresses as they are now, so nothing needs changing when the router gives it a new address.

Another computer sees only the vault it is in and the shared ones: a vault not shared does not appear on its login page or in its lists, and it cannot open one.

`METALIST_HOST` is retired: MetaList refuses to start while it is set. The first start after updating converts a `~/MetaList/network-settings.json` left by an older MetaList: if it shared MetaList on the network, every vault becomes shared, and the file is removed.

`@shell` still runs only from the host laptop. With `--enable-shell`, use `http://127.0.0.1:<namespace-http-port>` there for shell notes; other devices opening a shared vault get the rest of MetaList, and their shell requests receive `403`.

Namespaced launch example:
```bash
metalist --namespace work --port 8001
```
This starts a separate process backed by `~/MetaList/namespaces/work/work.metalist.db` on `http://127.0.0.1:8001`.
Its backup snapshots live under `~/MetaList/namespaces/work/backups/` with filenames like `work-<timestamp>.metalist-backup.tar.gz`. New backups are versioned `.tar.gz` workspace archives; legacy `.bak` backups remain restorable.

After you launch a namespace once with explicit ports, MetaList remembers them in that namespace's main DB, so later you can use the shorthand:
```bash
metalist work
```
and MetaList will reuse the saved HTTP / HTTPS ports for `work`. The same applies to the default namespace: `metalist` will reuse the saved default-namespace profile.

If you already have a real certificate and key, point MetaList at them:
```bash
METALIST_TLS_CERT=/path/to/fullchain.pem \
METALIST_TLS_KEY=/path/to/privkey.pem \
metalist
```

If you want to rotate or regenerate the default self-signed pair manually, the helper script is still available:
```bash
generate-lan-cert.sh
```

When HTTPS is enabled:
- remote HTTP requests to `http://<laptop-ip>:8000` are redirected to HTTPS
- localhost HTTP requests still stay on plain `http://127.0.0.1:8000` so the laptop can keep using the non-TLS port

If TLS is terminated by a reverse proxy on the same machine instead, leave the vault not shared (it listens on loopback) and let the proxy forward to it:
```bash
METALIST_ALLOWED_HOSTS=notes.example.com \
METALIST_PORT=8000 \
METALIST_FORWARDED_ALLOW_IPS=127.0.0.1,::1 \
metalist
```

The reverse proxy must preserve the browser-facing `Host` header and set
`X-Forwarded-Proto`. MetaList never trusts `X-Forwarded-Host`; forwarded
scheme/client metadata is accepted only from `METALIST_FORWARDED_ALLOW_IPS`.
Do not widen that list beyond the actual proxy addresses.

Namespace startup allows 120 seconds per child, reports progress every five seconds, and stops/reaps a failed child instead of leaving it running after reporting failure. Set `METALIST_STARTUP_TIMEOUT_SECONDS` to a positive number of seconds to allow more time on a heavily loaded machine. A crashed child still fails immediately. This is a startup allowance, not a guarantee that any machine will finish within two minutes.

The preflight is a disposable empty namespace; it cannot guarantee startup against every real database or prevent a later disk/process failure. If installation succeeds but real namespace startup fails, the new package remains installed: resolve the reported startup issue and run `metalist` again. No automatic code/database rollback is attempted, and backups remain unchanged.

### Publishing
For the real user-facing install flow:
```bash
uvx --python 3.14 metalist
# or:
uv tool install --managed-python --python 3.14 metalist
metalist
```

The PyPI distribution `metalist` requires Python 3.14.

Recommended release path:
1. In the existing PyPI project `metalist`, configure GitHub Trusted Publishing for `metalist-app/metalist` and the workflow file `.github/workflows/publish-pypi.yml`.
2. Develop and review the candidate on a feature branch with focused checks. Merge it into `main` and push `main` once. This runs the full `Publish to PyPI` validation matrix for that exact commit. GitHub-hosted Windows and Linux runners and one-job macOS virtual machines install the built wheel and test application startup outside the source checkout on Python 3.14. Every installed-package matrix job also exercises the real `metalist update` path with uv, backups, interpreter preservation, and two-namespace restart against a local release index. The old-version fixture carries the candidate updater so this validates the mechanism being shipped; it does not retroactively fix older installed updaters. The [Mac runner procedure](docs/testing/compatibility-gates.md#mac-runners) requires a separate VM for each Mac job. Archive verification checks runtime files, including agent Markdown resources, against both the wheel and source distribution.
3. Wait for the exact-commit main release matrix to pass, then run `.venv/bin/python scripts/release.py X.Y.Z` to create and push the tag. Any intervening change requires a new main validation run before tagging.
4. The tag job independently verifies every main-job conclusion and reuses the wheel and source distribution from that run for GitHub Trusted Publishing; it does not repeat the matrix. Manual dispatch cannot publish. The release driver compares PyPI hashes with the tested artifact and checks a clean public install. Users can then run it with `uvx --python 3.14 metalist`, install it persistently with `uv tool install --managed-python --python 3.14 metalist`, or install it with `pip install metalist`.

### Run Tests

Python/unit test examples:
```bash
source .venv/bin/activate
.venv/bin/pytest
node --test tests/unit/*.mjs
.venv/bin/python -c "from pathlib import Path; import main; main._run_startup_sanity_gates(repo_root=Path.cwd())"
```

Source-checkout development launches can enable the mandatory Python and
JavaScript sanity gates with an ignored repository-root `.env` file:

```dotenv
METALIST_ENVIRONMENT=development
```

`main.py` prints the resolved environment at startup. An explicit process
environment value takes precedence over `.env`; only `development` and
`production` are accepted. When the variable and `.env` file are absent,
MetaList runs in production mode and skips the source sanity gates.

Browser suites start a MetaList of their own, with its own data folder and ports, and drive it in a real browser:
```bash
npm ci
BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=<suite> npm run test:browser
```
The suites and how they run on GitHub are described in [docs/testing/harness.md](docs/testing/harness.md).

### Diagrams
Render Mermaid diagrams to PNGs:
```bash
npm run render-diagrams
```


## Maintenance and recovery

See the [dependency and release procedure](docs/security/supply-chain.md), [recovery runbook](docs/security/recovery.md), and [current test/implementation map](docs/testing/coverage-map.md). The dated [August code review](CODE_REVIEW.md) is historical.

## License

MetaList's own code is under the [MIT License](https://github.com/metalist-app/metalist/blob/main/LICENSE). The components bundled with it (the vendored scripts, the fonts, the word list and one skin's colours, under `app/static/`) keep their own licenses, each in the license file beside it.
