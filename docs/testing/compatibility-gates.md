# Refactor compatibility and release gates

These are required project rules, including for security hardening and cleanup. They supplement the shared AGENTS.md. The September 2026 incident came from replacing the HTTPS proxy while the release smoke checked only the HTTPS document and three assets over HTTP. A successful document response did not prove the application could load.

## Changes that must not be incidental to a refactor

Do not change any of these contracts merely to reorganize code, meet a style target, or close a generic review finding:

| Contract | Concrete changes requiring separate justification and compatibility coverage |
| --- | --- |
| Connection lifecycle | Adding `Connection: close`, disabling keep-alive, changing handshake placement, dropping accepted connections, or imposing a new worker/connection limit. |
| Listener and launch behavior | Bind address, HTTP/HTTPS ports, CLI/environment precedence, certificate discovery/trust, namespace restart behavior, or whether LAN access requires different launch settings. |
| Response delivery | Content-Length/chunked framing, compression, MIME types, CSP/module loading, streaming latency, or turning an expected recoverable request failure into process termination. |
| Accepted workloads | New timeouts, byte/count/depth limits, narrowed payload shapes, rejected previously valid values, or changes in concurrency/admission behavior. |
| Persistence and recovery | Schema/data interpretation, backup paths or immutability, encryption, restore/restart sequencing, or retention behavior. |
| Browser workflows | Startup/login, editing/save/undo, namespace switching, attachments, and reconnect/reload behavior on both HTTP and HTTPS. |

If the requested work requires one of these changes, identify it explicitly before implementation. Describe the concrete old/new behavior and affected workflow; supply a regression check for that workflow. If it is outside the user's requested scope, obtain authorization for that specific behavior change. A request to refactor or harden security is not authorization to silently withdraw an existing supported access path or workload.

Do not introduce arbitrary limits without documenting the supported workload and validating at its normal concurrency. Do not replace an existing acceptance test with one that merely endorses the new implementation. Keep changes to separate contracts separable for review and targeted recovery.

## Regression diagnosis and evidence

1. Establish the last known working revision or date and read the relevant diff before changing limits, transport defaults, certificates, or browser settings. An unchanged old default is not evidence of a new regression.
2. Reproduce using the affected transport and browser path. A localhost HTTP result cannot establish that LAN HTTPS works. A synthetic endpoint cannot establish that the shipped module graph initializes.
3. Verify the actual outcome: loaded assets, completed browser initialization and rendered application. A 200 response, an open listener, or passing unit tests alone is insufficient.
4. Keep intermittent failures visible. Do not retry a failed load until green, suppress failed resource requests, or add sleeps/timeouts merely to hide an unexplained regression.
5. If the user directs agents not to run tests, honor that instruction and mark the work unverified. Do not describe it as validated or release it on the strength of older results. This does not require the user to run Edge before every release; the release gate runs Edge automatically.

## Mandatory automated release checks

`Publish to PyPI` builds one wheel/source-distribution pair and reuses those exact artifacts in every downstream job. Publication requires every applicable check.

Python 3.14 is the only supported minor version. Two macOS jobs share the same steps as Linux and Windows through YAML anchors. One runs Python tests, installation and a real update. The other runs JavaScript, startup sanity, mypy and both Chrome/Firefox passes. Each of the three wheel installs uses a new virtual environment. Smoke and soak diagnostics are uploaded separately. Every check is required for a successful run. A failure stops the rest of that job.

The two macOS jobs run on separate one-job Apple Silicon guests. See [Mac runners](#mac-runners). Publishing stays on GitHub-hosted Linux.

Linux and Windows keep the separate jobs. A full run has one build, nine platform jobs across Linux x64, Linux arm64 and Windows, six browser jobs on Linux x64 and Windows, and the two Mac jobs. A tag skips all eight validation job definitions and only publishes the previously tested files.


- `Python`: the complete Python unit suite on Windows, macOS, and Linux on Python 3.14.
- **Linux runs twice, on x64 and on arm64** (`ubuntu-24.04-arm`, decided 2026-12-02: the hosted service's servers are arm64). The arm64 system runs `Python`, `JavaScript and sanity` and `Package and update` as every other system does, and a release fails on it as on any other. It has no browser legs: Google Chrome has no arm64 Linux build, and the page it would load is the same files Linux x64 already loads in Chrome and Firefox.
- `JavaScript and sanity`: the complete JavaScript suite and both startup sanity gates once on each operating system.
- `Package and update`: every operating system on Python 3.14 installs the one verified wheel outside the checkout with hash-locked runtime dependencies, checks dependency consistency, launches two HTTP/HTTPS namespaces, and runs the real managed-uv update/restart.
- `Browser smoke`: Chrome and Firefox on every OS plus Edge over non-loopback verified HTTPS on Windows. Each performs one fresh browser context, two uncached loads per namespace, and the encrypted-login/session-storage-loss scenario.
- `Browser soak`: the same browser/OS coverage performs three fresh contexts and three uncached loads per namespace on main pushes and explicit manual validation on main. It isolates repeated-load transport stability from login correctness while remaining release-blocking.

- Every platform on Python 3.14: three passes through all installed JavaScript, CSS, JSON and icon assets over both HTTP and HTTPS, with six persistent connections per transport. Check status, decoded bytes, JavaScript MIME type, and continued socket reuse. TLS probes trust the temporary application's certificate explicitly and verify its hostname. No source-checkout assets can supply missing wheel files.
- Every platform on Python 3.14: configure LAN access once, launch the installed CLI again with bind/allowed-host environment overrides removed, and require both namespaces to remain reachable through a non-loopback address over HTTP and certificate-verified HTTPS. The self-update fixture also upgrades from that fresh environment and verifies both namespaces over LAN afterward. These checks cover remembered configuration; carrying environment variables through an update alone does not establish it.
- Every platform on Python 3.14: isolate the operating system's MetaList update cache, run the real self-update path without relying on a user-global uv for installation, and require the checksum-pinned managed uv executable to exist afterward. Preflight and final offline installation must use the same managed executable.
- Windows, macOS, and Linux on Python 3.14 use the actual Chrome and Firefox executables; Windows additionally uses Microsoft Edge over a non-loopback IPv4 HTTPS address. The Edge job temporarily trusts only its generated certificate in the disposable GitHub-hosted Windows VM’s machine Root store and removes it afterward; it does not disable browser TLS validation. A delivered 503 from the optional PyPI release check is recorded as an expected outage; missing routes, transport failures, and asset failures still fail the gate.
- The published 0.7.1 standalone repair upgrade is retired from release validation. Windows Chrome, Firefox, and Edge remain required in the ordinary installed-package and browser checks; the current managed-uv updater still runs on every OS/Python package leg.
- Retain per-browser results, failure screenshots, launcher output, and backend server logs for every required operating system. Missing Chrome, Firefox, Edge on its required Windows legs, the locked driver, diagnostics, or a required check blocks release. Diagnostic-artifact upload must not add a second failure when an earlier step fails before creating files. No browser may substitute for another, and `continue-on-error` or retry-to-green is forbidden.
- The Edge startup check runs after the fresh CLI restart with network overrides removed, so remembered settings must support actual application initialization as well as HTTP probes.
- `tests/unit/test_https_keepalive.py` checks concurrent compressed module transfers on the same TLS sockets and explicit client close; `test_phase_two_http.py` retains streaming, framing, truncation, and disconnect checks.

Do not remove the cross-platform Chrome/Firefox legs or the Windows Edge leg, narrow these asset checks, or decouple publication from their success as part of unrelated work. A release tag still requires successful validation of the exact main commit before tagging. Manual dispatch does not bypass the matrix or replace the required main-push evidence. Dependency caches may reuse downloads, but every Python installation remains hash-verified and every browser driver remains lockfile-resolved with install scripts disabled.

The HTTPS proxy may retry one bodyless `GET`, `HEAD`, or `OPTIONS` after a transport reset before any response begins. It never replays mutating requests or request bodies. A final failure remains a 502 and records the exception type in server logs without disclosing transport details to the browser. This product behavior is distinct from CI retry-to-green, which remains forbidden.

## Two-tier CI: branch checks vs. main release evidence

The Python unit jobs run the same tests on all platforms and print the 20 slowest phases for comparison. Windows has 30 minutes including setup. Linux has 20 minutes and the macOS unit step has 20 minutes inside its combined job. [Windows Python 3.11 reached 97%](https://github.com/metalist-app/metalist/actions/runs/49042168576/job/150850931412) before the original job limit cancelled it. Individual test deadlines and release requirements are unchanged.

- **Branch checks (`scope=branch`, default for `scripts/check_branch.py` and `workflow_dispatch`):** run the fast Linux gate — build & supply-chain audit, Linux Python 3.14 unit and CI-tooling tests (`tests/unit` + `tests/ci`), JavaScript unit and CI-tooling tests, startup sanity gates, `mypy`, ShockHarness `gate`, `Browser smoke` on Linux in Chrome and Firefox, and the browser suites touched by the branch (`scripts/changed-browser-suites.mjs --mode branch`) in Chrome and Firefox (plus `scale` on Linux when scale fixtures or harnesses change). Pass `--full` (`scope=full`) when a change touches platform-specific paths or needs 5× repeated browser verification before merging.
  - **`Browser smoke` runs on a branch since 2026-12-24,** about 2 minutes beside the other jobs. It opens the installed wheel, which no browser suite does (they run the checkout). It expected some 400 separate scripts after they were joined in two files. Only `main` ran it, so 0.38.6's release went red after the merge.
- **`main` push (release candidate gate):** requires 18 successful jobs and one skipped publication in `Publish to PyPI` (every OS, Python 3.14, installed package, browser smoke and browser soak) plus the full 10-shard Chrome/Firefox `Browser suites`, `scale` (Linux + Windows), and ShockHarness gate. `tests/ci/` tooling tests run on `ubuntu-latest` only; `tests/unit/` application tests run on all operating systems. `scripts/resolve_release_validation.py` still requires every exact `main` push job before tagging or publishing to PyPI.

## Validation status

Added on 2026-09-14 after the user requested prevention of the HTTPS regression. The installed-wheel check passed locally on macOS/Python 3.12 for the 0.6.3 candidate, including 193 assets on both HTTP and verified HTTPS, six persistent connections and three passes in each of two disposable namespaces. CI run 34877186696 at commit 7d409aa3 passed Windows Edge and all 15 installed-asset checks. Fourteen complete upgrade jobs passed; Windows/Python 3.12 failed when a probe child still held its fault log during temporary-directory cleanup. The cleanup fix must pass a fresh exact-commit matrix. The user excluded agent testing of the HTTPS issue on the other laptop; ordinary automated testing remains authorized. Every required job must pass for the exact release commit before tagging or publishing.


### 0.6.3 connection-establishment correction
The six-client keep-alive regression also failed before its first HTTP request: on local macOS/Python 3.12, only five TLS sockets reached `process_request`, while the sixth client received `BrokenPipeError` during handshake. An isolated run reproduced it; a diagnostic fixture with an accept queue of 32 admitted all six. `BoundedProxyServer.request_queue_size` now matches the existing `MAX_CONNECTIONS` (32), instead of inheriting five pending accepts. The active-worker cap, ports, timeouts and TLS handshake placement are unchanged. This is a separately identified startup-burst fix, not proof that the old queue alone caused the original Friday-to-weekend regression. The concurrent six-socket regression remains unchanged and must pass.

### 0.7.1 remembered LAN configuration

Switching from a source/IDE launch with explicit LAN environment settings to a
plain installed CLI launch discarded those settings. The network preferences
file now preserves explicit bind/allowed-host settings across both entrypoints
and updates. The installed and updater checks remove those environment overrides
before restarting, require remote HTTP to redirect to the correct HTTPS port,
and verify namespace identity and content through certificate-verified LAN HTTPS.
Both checks passed locally on macOS/Python 3.12 for the candidate; the exact
committed revision still requires the complete hosted matrix before release.

During local validation, the unchanged six-client TLS regression intermittently
received 502 from a reset connection to its mock upstream. Diagnostic repetition
reproduced the reset with `ThreadingHTTPServer`'s five-entry accept queue; the same
40 checks passed with capacity 32. The fixture now gives that upstream capacity
32 (the real Uvicorn backend uses 2048). Client concurrency, socket reuse,
timeouts, and response assertions remain unchanged; production transport code
was not changed for this fixture correction.

## Mac runners

Use a clean disposable macOS VM on Apple Silicon for each Mac job. Never connect a personal workstation directly as a runner. The repository is public. Run only reviewed commits on the approved full branch dispatch and the subsequent push to main. No pull request triggers either job.

1. Prepare a clean macOS guest with the command line tools, Homebrew, and the official GitHub Actions arm64 runner verified against its release checksum. Give the guest account write access to `/Users/runner/hostedtoolcache` for setup-python. Keep the base free of credentials. For each job clone it, disable clipboard and audio sharing, and share no host folders. Chrome and Firefox can be preinstalled. The browser job installs either missing browser and reports both versions.
2. Before registering a runner, check the queued job on `metalist-app/metalist` against the approved SHA, workflow, event, ref, run ID and attempt. Use the exact job label as both runner name and custom label, for example `metalist-vm-12345-1-macos-python` and `metalist-vm-12345-1-macos-browser` for run 12345, attempt 1. The first step checks the guest model and name before checkout. These checks catch scheduling mistakes. The fresh VM and one-job registration provide isolation.
3. Use GitHub's [repository just-in-time runner API](https://docs.github.com/en/rest/actions/self-hosted-runners#create-configuration-for-a-just-in-time-runner-for-a-repository) on the controller. Pass only the single-use configuration privately to the guest. Never send host GitHub credentials or save the configuration in a log. Start the runner with `run.sh --jitconfig` and that configuration. Jobs can run sequentially.
4. Verify the job's conclusion and assigned runner in Actions, destroy its guest and confirm the registration disappeared. Clean up a remaining registration by its exact ID. Never reuse a guest after a job. Only the successful full push to main counts for tagging. If the VM host is unavailable, the release waits.

### Running the two jobs from a Mac

The controller needs Tart, Bash, jq and the GitHub CLI on the host. Authenticate the CLI on the host with permission to manage this repository's runners. Keep the Mac on power. Prepare the two stopped templates once, before dispatching any jobs. The Tahoe base image includes the Tart guest agent. The initial download is about 27 GB.

```sh
TART_NO_AUTO_PRUNE=1 tart clone ghcr.io/cirruslabs/macos-tahoe-base:latest metalist-ci-tahoe-base --concurrency 3
caffeinate -i bash scripts/mac-runners/prepare.sh
```

`prepare.sh` clones the base into `metalist-ci-tahoe-ready`, gives it four CPUs and 10 GiB of memory, and runs `guest-prep.sh` inside that guest. It verifies pinned PowerShell and runner archives before extraction, installs PowerShell inside the guest for the process cleanup tests and installs the browsers. Keep the laptop open while jobs run. Closing the lid can put the guest to sleep and disconnect the runner. The verified runner lives in its own empty `~/metalist-actions-runner` directory. The base image's bundled runner is left alone. A job must find a working `pwsh` and a clean, unregistered runner before the host asks GitHub for a one-job configuration. Keep both templates free of account data. Guests have network access through Tart's default network. Use a trusted network and reviewed commits only.

For the runner branch trial, push the reviewed commit and start `.venv/bin/python scripts/check_branch.py --full`. In a second terminal, inspect the **Publish to PyPI** run after the build finishes. Check that both Mac jobs are queued. Supply the reviewed 40-character SHA, the run ID and the attempt number from that run.

```sh
gh run list --workflow "Publish to PyPI" --branch codex/disposable-mac-runners
gh run view "$run_id"
caffeinate -i bash scripts/mac-runners/run.sh codex/disposable-mac-runners "$approved_sha" "$run_id" "$attempt"
```

For an approved main push, use `main` and the push run's own SHA, ID and attempt. The normal fast branch checks need no VM. The controller checks the job again after boot, passes a one-job configuration over standard input and verifies the result and cleanup before starting the second VM. It refuses a partial job list, an ambiguous label or an existing repository runner. If the host loses power, inspect `tart list` and the repository runner list before continuing. Match any leftover guest and registration to the exact job label and ID before removing them. Never start a leftover guest for a second job.
