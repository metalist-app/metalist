# Testing Status

## Required compatibility gates

[Compatibility rules and release gates](compatibility-gates.md) define the concrete contracts refactors must preserve. `Publish to PyPI` builds one distribution pair, then runs independent Python compatibility, per-OS JavaScript/sanity, installed-package/update, browser-smoke, and browser-soak jobs. Chrome and Firefox cover every OS; Windows also covers Edge over non-loopback verified HTTPS. Browser errors, stage diagnostics, and screenshots are retained without diagnostic upload creating secondary failures. Each release requires a successful exact-commit main matrix and a successful exact-commit "Browser suites" run (below); the tag job checks both runs and publishes the matrix's tested artifacts without rerunning it.

Current validation includes the full isolated Python suite, Node unit tests, Python/JS startup gates, real HTTP/TLS integration tests, a focused Puppeteer browser smoke, and installed-wheel platform checks. Historical results below retain their original dates and counts.

Development-mode startup sanity is part of normal `main.py` startup, but it
can also be run directly without launching namespaces:

- Set `METALIST_ENVIRONMENT=development` in the ignored repository-root
  `.env` file to enable the startup sanity gates. Production mode is the
  default when the setting is absent, and startup always prints the resolved
  mode.

- Python + JS prelaunch gate:
  - `.venv/bin/python -c "from pathlib import Path; import main; main._run_startup_sanity_gates(repo_root=Path.cwd())"`
- Python-only source audit:
  - `.venv/bin/python -c "from pathlib import Path; from app.startup_sanity import assert_startup_sanity; assert_startup_sanity(Path.cwd())"`
- JS-only source audit:
  - `.venv/bin/python -c "from pathlib import Path; from app.startup_js_sanity import assert_startup_js_sanity; assert_startup_js_sanity(Path.cwd())"`

Those startup sanity checks are pure Python. End users do not need Node to run
the app.

The JS startup gate checks [editor ownership](../ui/state-handling.md#editor-ownership). JS008 rejects direct access to private ModeContext fields, reserved editor fields on DOM nodes or duplicate service records, and calls to save and acknowledgement methods outside the reviewed functions in `app/startup_js_sanity.py`. It recognizes static property names. Review aliases, computed names and new fields for the same rule. Its positive and negative cases live in `tests/unit/test_exception_enforcement.py`.

After the two gates, development startup also prints a **ShockHarness report**:
[ShockHarness](https://github.com/evolvingstuff/ShockHarness) is a strict,
deterministic static-analysis policy for Python and JavaScript (exception
transparency, no implicit defaults, no magic numbers, advisory complexity). It
is the `shockharness==0.39.0` pin in pyproject's `dev` extra (Python 3.14)
and is scoped by `.shockharness.toml` at the repository root. The step is an
assessment, not a gate: it never fails startup, whatever it finds, and the
existing gates are unchanged. The console shows one headline (files, findings
by severity), the rules and files with the most findings, and a last line with
the time the run took and what the per-file cache did (`.shockharness-cache/`,
ignored by git: a run after the first reuses every unchanged file, so only
changed files and the cross-file work cost time); the full report is written
to `logs/shockharness/latest.json` (ignored by git). Without
the tool installed, or when its configuration is invalid, startup says so and
goes on. The browser workflow separately runs the ShockHarness gate against the base commit. Since 0.39.0 it also checks every TLA+ model's link file (`rules.model_links`, [models](../../models/README.md)). To run the report by hand, use
`.venv/bin/shockharness check . --exit-zero`.

The complete command-palette endpoint registry is checked against every row in
its shipped JSON tag configuration by `tests/unit/command_palette_tag_config.test.mjs`.
The test uses the same loader and validator as browser initialization and rejects
unknown, missing, or duplicate entries. This catches stale configuration after
removing a command, including the removed diagram action that blocked startup
in v0.4.1.

There is targeted JS unit coverage for external HTML paste sanitization:

- `tests/unit/html_paste_sanitizer_service.test.mjs`
- Run with: `node --test tests/unit/html_paste_sanitizer_service.test.mjs`

Node is still required for the `.mjs` JS unit tests and Mermaid diagram
rendering, but not for the startup sanity gate.

The read-only agent harness has focused coverage for typed action boundaries,
the flat action envelope and inactive-placeholder projection, concise
structured-failure presentation, Instructor mode/request handling and retry traces,
transient context, packaged/default and namespace-overridden prompts, prompt-template
placeholder validation, read-only note tools, latest-run debug snapshots plus full session history, live
Instructor attempt/retry status, default-on exact debug detail, persisted default-hidden
developer activity panels, compact hidden-mode progress, duplicate lifecycle-panel
collapse, required per-panel approximate input-token metadata, API/session isolation,
packaged prompt resources, per-call OpenAI wire bodies,
action-status parsing, and the debugger UI contract:

- `tests/unit/test_agent_runtime.py`
- `tests/unit/test_agent_prompt_settings.py`
- `tests/unit/test_ai_chat.py`
- `tests/unit/test_ai_routes.py`
- `tests/unit/ai_chat_panel_service.test.mjs`
- `tests/unit/ai_chat_ui_contract.test.mjs`
- `tests/unit/agent_prompt_service.test.mjs`

Web-agent coverage uses the same current-production assembly rule. Deterministic
tests cover all three modes, disclosure-derived URL capabilities, hidden selected
notes, batched action schemas, public-address enforcement, redirect handling,
HTML/plain-text/PDF extraction, duplicate reuse, retained evidence, mixed
citations, unrestricted full-mode page opening, and partial external failures.
`tests/unit/test_eval_selection.py` verifies that editing `web-browsing.md` selects
only regression cases whose prepared production requests actually load that skill;
the ordinary no-web cases still receive the current production
`WEB_ACCESS_CONTEXT` and are not frozen prompt captures.

For deterministic browser automation, the server still exposes a
`TEST_MODE`-only reset endpoint: `POST /api2/test/reset`.

`BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=ai-privacy npm run test:browser` checks the chat-hover privacy
preview with synthetic notes: blacklist matches, missing whitelist matches,
excluded descendants, and an allowed note. It verifies blurred content without lock
icons, plus repeated hover cleanup in light and dark themes. Passed
locally in Chrome 131 and Firefox 155; screenshots are saved under `/tmp/metalist-ai-privacy-*.png`.

That reset clears all state a browser harness is allowed to assume away:

- notes + app settings tables
- search interaction history
- view cache
- tab-state store
- issued auth tokens
- in-memory sync state in `app/services/sync.py` including note locks and
  server clipboard contents

`app/static/js/main.js` sets `data-app-ready="true"` only after
`Auth.init()`, `ModeManager.init()`, and `CommandPalette.init()` finish and
the main app has been revealed. Any future browser harness should wait on
that boundary instead of racing startup.

## Current Direction

As of 2026-04-08, the Cypress harness was removed because it was costing more
time than it was saving. The September smoke suite follows these constraints:

- start with a very small smoke suite
- keep shared interaction logic covered below the browser layer
- treat full-browser coverage as optional confidence testing, not the primary
  debugging loop

## Ontology

Ontology rules are DB-backed and editable via the UI/API. Unit coverage lives in:

- `tests/unit/test_ontology_rules_store_sqlite.py`

See `docs/design/ontology-rules-v1.md`.


## Current commands and isolation (2026-09-12)

- `.venv/bin/pytest -q`: complete Python suite. `tests/conftest.py` creates a temporary data root **before app imports**, clears inherited `METALIST_*`, API-prefix and test-mode overrides, and removes its fixture directory after pytest. Tests needing special configuration set it in their fixture/subprocess environment. Never point tests at a personal namespace or historical backup directory.
- **Not applicable here.** The pytest terminal summary groups tests that need a particular platform, console or PowerShell runtime. On a Mac without PowerShell, for example, those eight tests are outside the local run. GitHub Actions still fails if PowerShell is unavailable. `tests/conftest.py` recognizes only the explicit reasons in `_PLATFORM_REQUIREMENTS`. Other skips keep their usual label. Use `-v` for individual cases or `-rs` for ordinary skip reasons. JUnit XML keeps pytest’s original outcome and reason for every case.
- **In parallel (2026-12-13):** `.venv/bin/pytest -q -n auto` runs the suite on one process per core (`pytest-xdist`, pinned in the dev extra). On this 8-core Mac: 131 s one at a time, 46 to 70 s in parallel, depending on what else runs. GitHub's unit-suite step uses `-n auto` (one at a time it took 13 minutes on Windows and 4 to 6 elsewhere, and the Windows job set how long a push to main waited); `scripts/full_checks.py` gives each of its three Python 3.14 runs two processes (`PYTEST_PROCESSES`). They cover the development environment, the clean CI dependency set and the Windows-style checkout. `tests/ci/test_python_suite_runs_in_parallel.py` keeps the option and the pin. Three things a test must hold to for this:
  - **It starts from a known state, not from what the test before it left.** Every process gets the tests in its own order. `tests/conftest.py` switches the sensitive caches on before each test (`_sensitive_caches_start_on`): a lock, a logout or a failed request switches them off for the whole process, and `test_sensitive_memo_refusals.py` passed only while the tests before it happened to switch them back on. When injecting a file-backed database connection into a service that checks `SafeSession`, set both `_use_memory` and `_db_path` with `monkeypatch`. In `test_upgrade_snapshot.py`, a previous in-memory test made the upgrade bypass the file ownership check. The test now verifies the exact temporary directory claimed.
  - **A parametrized case has a name that is the same in every process.** pytest names a case by its values when given no `ids`, and every process must list the same names. A document zipped at collection holds the time, so two processes a moment apart disagreed ("Different tests were collected", `test_file_view.py` and `test_document_text.py`): give such cases `ids`.
  - **It shares nothing outside its process with another test:** its own temporary folder (`tmp_path`), a port the system hands out. Each process has its own data folder (`tests/conftest.py` makes one per process).
- **Windows temporary files on GitHub (2026-12-19):** running in parallel gained nothing on GitHub's Windows machines (10 to 13 minutes before and after), because the time went to the disk. Temporary files go to C: there by default, where a save takes ten times as long as on D:, and the suite builds a database some 680 times (`SafeSession.use_file_db`), each with sixteen saves. Measured in run 50521742371: one build took 219 ms on C:, 21 ms on D: and 15 ms on Linux; the suite took 9 min 56 s with temporary files on C: and 3 min 5 s with them on D:. Live virus scanning was off for both drives, and a dev drive was slower (14 min 35 s). The unit-suite step now sets `TEMP` and `TMP` to the runner's own temporary folder on Windows, which is on D:, and leaves them empty elsewhere, which Python reads as not set (`tests/ci/test_windows_suite_temporary_files.py` keeps it). Not measured: the other Windows jobs, and more than the two processes `-n auto` starts on these four-processor machines.
- `npm test`: all `tests/unit/*.test.mjs` Node tests.
- A browser test run stops its MetaList server however it ends: in its `finally`, and on Ctrl-C, `kill` or the terminal closing (SIGINT, SIGTERM, SIGHUP: `scripts/stop-children-on-exit.mjs`; Windows has no such signals). `run-browser-suites.mjs` stops a timed-out run with SIGTERM, and SIGKILL only 10 s later. Before 2026-10-29 an interrupted run left its server running (nine were found). Tests: `tests/unit/stop_children_on_exit.test.mjs`.
- `npm run throwaway`: a throwaway MetaList for looking at a change (AGENTS.md, "Early Look"): its own temporary data folder, always at `http://127.0.0.1:8600` (stopping with a clear message if that port is taken, never moving to another) with a free HTTPS port beside it (never 8443), started as the browser suite starts one, then filled through a headless Chrome with made-up notes that exercise rendering (a Markdown table, `@csv`, `@mermaid`, `@LaTeX`, `@code=python`, `@json`, a to-do, a five-level tree, a collapsed note, a 40-line note, a link and an embed). It prints its address and runs until Ctrl-C, which stops it and deletes its data; `--keep` keeps the data folder, `--empty` skips the sample notes (`scripts/throwaway-metalist.mjs`). For a look at scale (docs/future-plans/scale-testing.md, 2026-11-06): `--notes N` fills it with N generated notes instead of the samples, `--files M` writes M Markdown files beside them to import, and `--scripted-ai FILE` answers every AI question from that script. `scripts/generate_large_vault.py --notes N --data-dir D [--seed S] [--files M]` writes the notes straight into a fresh data folder's default namespace in seconds (100,000 in about 3 s; the import path takes a minute per 100,000), the same for the same seed: short and long notes, trees three deep, folder tags, a few tables and diagrams, and the word "Harbor" at the start of every tenth note and nowhere else, so a search for it matches a known share. `app/services/agent/scripted_inference.py` is the scripted AI: `METALIST_SCRIPTED_AI=<file>` names a JSON file of turns (text and tool calls; `tests/fixtures/scripted-ai/search-view.json` searches the whole view for "harbor", then answers), played from the first turn for every question through the real agent loop, its tools and its frozen scope, so the server-side AI runs in a browser with no provider. It is honoured only on a server with its own data folder (`METALIST_DATA_DIRECTORY`, as every test server and throwaway has) and is a startup error on one using the user's vault; the OpenAI provider then counts as set up without a key, and the chat names it "Scripted AI (test)". Tests: `tests/unit/test_generate_large_vault.py`, `tests/unit/test_scripted_inference.py`, `tests/unit/throwaway_options.test.mjs`.
- **The kill drill (2026-12-26):** `.venv/bin/python scripts/kill_drill.py --profile personal|hosted --rounds N --seed S --folder NEW_FOLDER` starts a real server in a folder and on ports of its own, has three pages change its vault at once (saves, the save and new note of one ⌘Enter, new notes, moves, deletions, uploads, drawings) and kills it with SIGKILL at a random moment. Half the kills are aimed at a change being written, between its commit and its answer. After each kill it checks a copy of both databases and the restarted server: every answered change is there once, a change whose answer was lost is there whole or not at all (and exactly when its change ID is recorded), sending changes again applies nothing twice, the lists of notes are whole and every catalogued file is on disk as it was sent. The rules are in `scripts/kill_drill_model.py`. The unit suite runs four kills of each profile (`tests/unit/test_kill_drill.py`; hosted is POSIX only, because one process holds that database). Run more by hand after changing how a change is committed, recorded or answered; about 2 s a kill. A seed gives the same changes, but not the same moment of the kill. It covers a killed process, not a computer that lost power: that needs the real storage. Its first run found the restarted server refusing an open page's tab (`docs/ui/state-handling.md`, `_FIRST_TAB_ID`).
- The stall gate (docs/future-plans/scale-testing.md, part 2, 2026-11-06): the server's event-loop watchdog (`app/services/diagnostics.py`, `EventLoopWatchdog`) probes the loop every second; a probe answered a second or more late (`RECORDED_LOOP_STALL_SECONDS`) is a `LoopStall`: how long the loop answered nothing, the requests active meanwhile and every thread's stack captured while it was still stalled (so the code holding the loop is named; a stall that ended before the watchdog looked has no stacks). A probe falls somewhere inside a stall, so a loop held for 2 s or longer is always recorded, one held between 1 and 2 s only when the probe fell early enough in it (a deliberate 2 s `time.sleep` in the HTTP middleware was recorded as a 1.1 s stall, naming its line). Stalls are kept in memory (`recorded_loop_stalls`) and, when `METALIST_LOOP_STALL_LOG` names a file, appended to it as JSON lines; a stall still under way is written the moment its stacks are taken (`is_over` false, its length so far) and that line is replaced by the finished stall's, so a server stopped while its loop is still held leaves the culprit behind (found 2026-11-07 running the `scale` suite against 0.26.0, whose stall outlived the run). Every browser run names that file in its disposable directory (`loop-stalls.jsonl`) and fails at its end on any stall, printing each with the main thread's last stack lines (`scripts/browser-loop-stalls.mjs`); the throwaway names it too and prints the path. This is the structural guarantee behind 0.26.0's freeze, which held the loop for 100 s under passing tests: any code path that holds the server fails the suite that reaches it, whatever it is. Tests: `tests/unit/test_loop_stalls.py` (a loop blocked 2.6 s records one stall with the request and the `time.sleep` in its stack), `tests/unit/browser_loop_stalls.test.mjs`.
- `.venv/bin/python scripts/full_checks.py [--base REF] [--no-browser]`: the full checks. COMMIT FEATURE runs them with `--no-browser` (about 2 minutes); the browser suite runs before a push (AGENTS.md, "Before pushing main"). The browser suite runs first and alone (it fills 8 cores, and anything beside it times its runs out); then every other check runs at once: pytest in `.venv` and in `.venv-py311` / `.venv-py314` (created with uv on first use and synced to exactly `requirements/ci.txt`; the versions are `scripts/release.py`'s `SUPPORTED_PYTHONS`, kept equal by `tests/ci/test_full_checks.py`), pytest in a `core.autocrlf=true` clone, `npm test`, the type and supply-chain checks, both startup sanity gates, and `shockharness gate --base main --head HEAD` (which exits non-zero on new hard findings; `diff` does not). It refuses uncommitted changes, because the gate and the clone read commits. About 6 minutes on an 8-core Mac (browser suite about 5, the rest about 1); each check's output is in `logs/checks/<time>/`.
- `python scripts/check_types.py check`: mypy (pinned in the dev extra, configured in `[tool.mypy]`) over `app/`, `main.py` and `serve_namespace.py`, compared with `scripts/mypy-baseline.txt`, the errors that predate the checker, listed without line numbers. A new error fails; so does a fixed one until `python scripts/check_types.py update` shrinks the baseline. mypy checks as Linux on Python 3.14 on every OS, so all CI legs compare against the same list; CI runs it once per OS beside the startup sanity gates, and COMMIT FEATURE runs it too.
- `BROWSER_TEST_BROWSER=chrome npm run test:browser`: optional small real-browser smoke. Run from the checkout with `.venv` and `npm install` dependencies available; `BROWSER_TEST_BROWSER` names the engine (`chrome` or `firefox`) on every run, the harness picks none for you. The run uses that browser as installed on this computer, found where CI's browser jobs look (`scripts/installed-browser.mjs`, mirroring `_browser_candidates` in `scripts/smoke_installed_package.py`), never Puppeteer's own downloaded Chrome: that copy is pinned to Puppeteer's release, and on 2026-10-25 the whole suite passed in its Chrome 131 while every CI job failed in Chrome 156. A browser that is not installed stops the run; `BROWSER_TEST_EXECUTABLE` names another executable. The installed Chrome starts its crash reporter and Google's updater, which inherit its output pipes and outlive it, so a run closes those pipes once the browser is closed (`closeBrowser`); otherwise each run waited minutes after passing and the whole suite took 14 minutes instead of 6. The PASS line names the version that ran. This does not require end users to install Node. Suites that build a fixture run their cases through `runThenCleanUp` (`scripts/suite-outcome.mjs`): the fixture is removed whatever happened, and a case failure is reported ahead of any cleanup failure. Each run starts with the backup reminder Off: it is Weekly by default and a fresh namespace has no backup, so its card would float over what checks click (only `BROWSER_TEST_SUITE=backup-reminder` turns it on). A fresh temporary namespace and available loopback HTTP and HTTPS ports are created for each run (never the default HTTPS 8443, so a running MetaList can still start); the harness terminates only its own server. It prints the disposable artifact directory and saves server logs on failure. No personal data root or existing archive is used.

### Browser suites in CI

**Server readiness.** On each start and restart, wait for that child process to emit `server stage=listening` before calling `/api2/auth/status`. The startup banner and `startup_complete` both precede the bind. On Windows, an early request during the 100,000-note fixture's startup came back as the response. The HTTP check and the page's `data-app-ready` check still have to pass. The usual startup deadline covers the wait for the listener too.

**Mouse clicks.** For a control, prefer a selector click. For a position, scroll the target into view, wait for scrolling to finish and check the hit target before clicking. The code gate runs `.venv/bin/python scripts/check_browser_clicks.py --base <commit>` on branch checks and pushes. It warns on changes to adjacent statements that measure a rectangle in `page.evaluate` or `page.$eval` and use the returned coordinates in `page.mouse.click`. It cannot see guards in separate helpers or determine whether a control is fixed in the viewport. The warning is advisory.

`.github/workflows/browser-suites.yml` runs every focused suite (`scripts/browser-suite-registry.mjs`) and `core` (`scripts/browser-core-suite.mjs`) in Chrome and Firefox on Linux, split over 20 GitHub machines on `push` to `main`, nightly `schedule`, and `workflow_dispatch` with `scope=full`: 10 slices per browser, `run-browser-suites.mjs --shard i/10 --workers 2`. Within each worker, non-isolated single-page suites share one warm browser process (`scripts/browser-suite-worker.mjs`) while still starting a fresh `serve_namespace.py` server, temp namespace folder, and incognito `BrowserContext` per suite; suites needing restarts, multiple windows, special server flags, or exact speed (`core`, `scale`, `shared-ai-chat`, `connection-drop`, `session-timeout`, `restore-session`, `phone`, `login-logo`, `edit-locks`, `live-changes`, `export-print`, `fold-arrows`, `input-target`) run isolated. Each runner uploads a JSON report and shows timings for its own slice. [CI reliability](#ci-reliability) combines the slices and rounds. To reproduce a Linux failure locally, `scripts/linux-ci/run-suites.sh` runs suites in Docker. A release still requires its exact-commit `main` push runs for both `Browser suites` and `Publish to PyPI` (`scripts/release.py`, `scripts/resolve_release_validation.py`). The phone suite runs in Chrome only (`SKIPPED phone regressions` in Firefox). `npm run test:browser:all` stays Chrome only locally; for local Firefox use `node scripts/run-browser-suites.mjs --browser firefox --workers 3`.

Touch input in Linux Chrome (measured 2026-11-29, `docs/ui/phone.md`): when the browser takes a drag sent through Puppeteer and moves the whole page under it (as Back, or to move over a zoomed page), the page is left with a touch point that never lifts, and every later swipe counts two fingers. Chrome on macOS does not do this, so such a suite passes here and fails on GitHub. A suite keeps its drags to ones the page owns, and gives the page itself the few it cannot (`sendSwipeToPage` in the phone suite). A box that scrolls sideways under the drag is fine.

Two more from the same day's branch runs (2026-11-29). **A closed walkthrough keeps its last screen in the page, hidden:** a wait for a step's title must also require it on screen (`getClientRects().length > 0`), or it takes the last walkthrough's leftover screen for the one now opening (`waitForStep` in the file-drop and folder-drop suites; Firefox clicked a Next that was replaced a moment later). **The installed-package check picks its vaults' ports from 20000 to 29999,** below the range any system hands out by itself: a port asked of the system (bind to 0) is handed out again once released, and on Windows a vault's own event loop was given the other vault's port between two starts (`_profiles_with_free_ports`, `scripts/smoke_installed_package.py`).

**Since 2026-12-08** (AGENTS.md, "Browser Tests Wait for a Fact, Never for a Time"; the maintainer, after one release took a day of red runs) the workflow also has:
- **`code-gate`**: the ShockHarness gate, a branch against the commit on main it starts from (`git merge-base`), a push to main against the main before it. Only this Mac ran it before, at COMMIT FEATURE.
- **`branch-suites` and `repeat`** (branch checks): `scripts/check_branch.py` defaults to `scope=branch`, running touched suites (`scripts/changed-browser-suites.mjs --mode branch`, which falls back to `core` on shared app changes, plus curated/direct feature `app/static/js/` mappings) once in Chrome and Firefox via `branch-suites`, plus `scale` when `run_scale=true`. Passing `--repeat` or `--full` runs `repeat` (five rounds per browser of directly touched suites).
- **A nightly run** (`schedule`, 09:00 UTC): every slice and the `scale` job five times over (`round` in the job names). GitHub mails a failed scheduled run, and the next session starts with it (AGENTS.md, Startup Checklist).

**Which suites start first.** Every day [CI reliability](#ci-reliability) ranks suites separately for each browser and OS. Each machine first takes its usual slice, then moves the higher scores to the front of its queue. This keeps slice membership identical even when some machines have no history. Ties, new suites and suites without failures keep their previous relative order. `input-target` still runs alone at the end and `scale` has its own job. The runner logs the queue and reports a failure as soon as the suite finishes.

**When work stops.** On a non-main branch dispatch, including `--full` and `--repeat`, a failure stops the slice from starting another suite. The other active worker finishes, the slice saves its report and logs, then exits with failure. GitHub cancels remaining jobs in the same matrix. Other matrices, the ShockHarness gate and Publish to PyPI run independently. Main and nightly checks keep running all selected suites and rounds after a failure. Local runs do too unless passed `--fail-fast`.

A slice report counts completed executions in `total`, lists the unstarted suites in `notRun`, and records the original count in `scheduled`. The combined report distinguishes those unstarted suites from missing slice reports, including cancelled siblings. Neither enters failure rates. A branch job cancelled without a runner alongside a failure in its own matrix and attempt counts as interrupted.

After a push, `.venv/bin/python scripts/check_branch.py --watch-main <full-pushed-sha>` follows the two push workflows for that commit. It starts no new matrix and cannot tag or publish. Use the same script without the flag to dispatch a feature branch check. Both modes use the GitHub job API, including later pages, to check runner identity and steps. Only a failed workflow whose unsuccessful jobs were all cancelled with no runner ID, no runner name and no steps can get another attempt. The watcher waits for the new attempt number and counts up to three retries across invocations. A cancelled workflow, an assigned runner or a real failure stops recovery for that workflow. The release driver still independently checks release evidence.

**Timed waits:** a suite waits for a fact. The only timed waits are `pollUntil` (asks a condition until a deadline) and `holdFor(ms, why)` (a time that is the point: a held press, a timed drag, a slow server answer, a stated time in which nothing may happen), in `scripts/browser-waits.mjs`; `tests/ci/browser_suites_wait_for_facts.test.mjs` refuses any other fixed wait in the suites (a `setTimeout` promise, `node:timers/promises`, `waitForTimeout`). About 210 were converted on 2026-12-08.

**Slow-machine mode:** `BROWSER_TEST_CPU_SLOWDOWN=4` (Chrome only; `scripts/browser-cpu-slowdown.mjs`) runs every page four times slower, as GitHub's shared machines can be, so a test that reads the page too early fails on this Mac. The suites that time MetaList's own speed (`input-target`, `scale`) run at full speed. A suite written or changed runs once this way before its checkpoint. Run on the code before 2026-12-08's fixes, it failed the phone suite's new-line case every time, where full speed passed; it did not catch the shared AI chat's late count, a background tab's timing, which the repeated runs are for.

The same workflow has a `scale` job (added 2026-11-07, docs/future-plans/scale-testing.md, part 3): the `scale` suite (`scripts/browser-scale-regressions.mjs`) on its own machine, in Chrome, on Linux and on Windows, since it runs minutes rather than seconds and the vault that froze 0.26.0 was on Windows. The suite is not in `FOCUSED_SUITES` (`scripts/browser-suite-names.mjs` names it `SCALE_SUITE`), so the slices never run it; locally it is `BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=scale npm run test:browser`. Its server starts on a vault `scripts/generate_large_vault.py` wrote (100,000 notes, 1,200 Markdown files beside it), with the scripted AI and the operating system's folder dialog answered from `METALIST_TEST_PICK_FOLDER` (`app/services/native_folder_picker.py`; like the scripted AI, only on a server with its own data folder). It imports the files through the wizard, asks the AI a question with an empty search box while typing in the list's search, presses Stop on a second question, then scrolls, collapses and tag-searches the list, each step within a budget printed against the time it took; a stall of the request loop fails it as it fails every suite. On a failure the job keeps the run's logs and the stall file as an artifact.

`npm run test:browser:all` (`scripts/run-browser-suites.mjs --browser chrome --workers 6`) runs the whole browser smoke in parallel: `BROWSER_TEST_SUITE=core`, which is the full smoke's own steps without the focused suites it also runs inline, and every focused suite once, six at a time. Suites that measure how fast MetaList answers (`RUN_ALONE`, now `input-target`, which types 50 ms after a click) run alone afterwards, since sharing the CPU slows the app past those budgets and loosening them would let a real slowdown pass. The suite names live in `scripts/browser-suite-names.mjs`, shared with the smoke script. Each run has its own server, ports and namespace already, so runs do not disturb one another or a running MetaList (which does feel slower meanwhile). Every log line is prefixed with the seconds since its run started; the runner prints the runs slowest first and, for each failure, its log path and last lines, and exits non-zero if any run failed. It is no longer run before a push (AGENTS.md, "Before pushing main"); GitHub's browser-suites workflow runs every suite on push. A plain `npm run test:browser` still runs the full smoke serially in one browser.

Waiting for MetaList: a suite waits on the condition its next step needs, usually `waitForAppIdle` (`scripts/browser-app-idle.mjs`: nothing loading, no `CommandGate` command, no search in its typing delay, no dictation paste being cleaned up), or a specific value or element state. Puppeteer's `waitForNetworkIdle` is not reliable here. Every smoke page turns on request interception (the update-check fixture), and with it puppeteer 23.11.1 can lose the end of a request that the page cancels as it starts. A superseded search is one such request: after it, the in-flight count never returns to 0, so every later network-idle wait on that page times out after 30 s. This depends on timing, so it shows up mostly in parallel runs. `dictation-paste` failed this way until 2026-10-22, since each dictation paste cancels a search. Work that runs outside `CommandGate` and must finish before a step gets its own observable in the app, added to `waitForAppIdle`.

**Lists longer than a screen:** a list opens with its first 16 or so top-level notes ([the first window](../design/differential-view-protocol.md#the-first-window)). A suite that measures or clicks notes further down calls `loadWholeList(page)` (`scripts/browser-whole-list.mjs`) after each load: it scrolls to the end as a person does, until every note is there.

After a key or a click, and before a step that reloads, reads the server, or checks that nothing else happens, a suite waits with `waitForAppFinished(page)`: `waitForAppIdle`'s conditions, no fetch in flight, no work put off (a timer of at most 750 ms or an animation frame of MetaList's own), nothing else loading (an image, a floating note window's stylesheets, a font) and no transition still running, seen twice with two drawn frames between. It takes no time to wait: finished is a fact (docs/future-plans/one-writer-refactoring.md, idea 5), and a fixed pause is kept only where a test holds something on purpose or times a gesture. This covers what MetaList sends outside `CommandGate` after a command: the tab-state save 300 ms after a search, view records, suggestions, preference saves. Fetches are counted from inside the page by `installRequestMonitor` (`browser-smoke.mjs` installs it before the first load), which wraps `window.fetch`; a request ends when its promise settles, aborted or not, so the puppeteer loss above cannot happen. Every request MetaList sends is a fetch. `waitForPageSettled` starts with `waitForAppFinished`, then watches positions for its 500 ms still window. A check that nothing happens needs a positive event to end on, not a quiet window: the storage-sanitizer image check waits for a control image's request made after the sanitizer returns. The only `waitForNetworkIdle` left is in `scripts/browser-validation/browser-startup.mjs`, where the page has no interception and every startup asset (scripts, styles, fonts, images) must load.

Ending the session under a running app: a suite that gives the vault its first password calls `setFirstPasswordAndOpenLogin` (`scripts/browser-set-password.mjs`), which sends the request from a page of the server that holds no app and then opens the login screen. Setting a password ends every session; an app page still open is then told it is not logged in and goes to Session locked (`Auth.forceLogout`), which could cancel the suite's own reload and leave the login screen unopened (`core`, Chrome and Firefox, 2026-11-15). The backup restore in `browser-smoke.mjs` is sent the same way, and so is the installed-package check's password.

Restarting the server under a running app: `browser-smoke.mjs` hands the `connection-drop` suite `restartServer`, which stops the run's server and starts a new one on the same vault and port, as an update does; the page then meets a new server run (`docs/ui/state-handling.md`, "A lost connection or a server restart").

The stale-save case in `connection-drop` forces a list refresh between another view's save and Escape. It checks the stored note first, then the editor and the Copy card. This reproduces the order that once let Firefox overwrite the other view's work without depending on polling speed.

The browser smoke waits for `data-app-ready`, verifies rendered edit/undo results and sibling move/delete/undo ordering after reload, uploads/downloads an attachment, creates a password, logs in, creates and restores an encrypted backup, observes the actual server restart, reauthenticates, verifies restored content and the unchanged archive hash, then logs out. HTTPS streaming has a separate deterministic real-TLS test in `test_phase_two_http.py`; the browser suite requires no AI provider.

### CI reliability

In **Actions → CI reliability**, open a run by its source workflow and run number for one check, or **30-day CI history** for the daily report (13:17 UTC, also available through Run workflow). The read-only reporting workflow starts after Browser suites and Publish to PyPI finish. Both checks keep their original result. A report failure affects only CI reliability.

For one browser run, `scripts/ci_reliability.py` reads every page of the run's artifact list and fetches only `report.json` from each `browser-report-*` archive. A nightly has 100 slice reports, so a single failure log can push a report onto the next page. Scale uses the Chrome step's outcome and elapsed time on each OS. Firefox skips the phone suite, so the combined report excludes those successful no-ops. A missing slice shows as a coverage gap. Open the source job for its logs.

- **Mixed** means both a pass and a failure for the same suite, browser and OS in that run. It can be the app or the test. A fix on a later commit never turns an earlier failure into a mixed result.
- **Consistent failure** requires at least two observed executions, all failing. A single failure stays separate.
- **No runner** uses the release check's rule. GitHub cancelled the job with no runner ID, runner name or steps. A started job that times out or is cancelled counts as interrupted. A failed test step and a failed setup, build or other check have separate columns. Follow the job links for the actual cause.

The daily report separates **Main pushes**, **Feature branches** (checks dispatched on other branches), **Nightly** (scheduled runs) and **Manual on main**. Use Main pushes to judge how often the release checks pass on the first try. A scheduled run and a branch check stay separate even when they test the same commit. The daily workflow reads branch names and timestamps from GitHub's run list, so older observations keep their suite results. An unclassified run appears under Other runs.

Each row counts completed runs of one workflow created in the last 30 days, excluding tag pushes and cancelled runs. First try % is the share of those runs that passed on attempt one. A run that passed on a later attempt appears once under Recovered. Median minutes estimates elapsed time from creation to last update, including queueing and retries. A dash means timing data is incomplete. Issue columns include every attempt and count that run once per category, so they can overlap.

Each group has its own coverage gaps, job problems and suite results. The job table ranks problems by affected runs and shows job attempts separately. The suite table ranks by runs with mixed results, then total failures. Its denominator is observed executions. Automatic suite ordering still uses observations from all groups.

The daily run on main also publishes `browser-priorities` for seven days. For each suite, browser and OS, `scripts/browser_priorities.py` divides failures by executions plus five, then divides by mean execution seconds (at least one). The five extra passes temper small samples and affect only the order. Older observations supply their maximum time for each round. Passing runs push scores down and failures leave the calculation after 30 days. Suite failures count regardless of whether the cause was the test or the app. Setup failures and missed runners have no suite result to score.

Each slice looks for the latest successful scheduled or manually requested history on main among the last 100 successful CI reliability runs there. A missing, expired, unreadable or invalid ranking leaves the standard order in place. The lookup has a 12-second limit. To replay a queue locally, set `BROWSER_TEST_PRIORITIES` to the score object for the relevant platform and browser from `priorities.json`, for example `BROWSER_TEST_PRIORITIES='{"connection-drop":0.002}' node scripts/run-browser-suites.mjs --browser firefox --workers 2 --shard 6/10`.

Compact `ci-observation` artifacts last 35 days. The detailed daily `ci-history` JSON lasts seven days. The original slice artifacts and diagnostics keep their 14-day retention. For checks before rollout or missing observations, the report reads job records for failed or repeated runs and marks absent suite coverage. The history does not reconstruct old suite results from logs.

From the repository root with authenticated read access through `gh`, run `.venv/bin/python -m scripts.ci_reliability history /tmp/metalist-ci-history.json`. Add `--jobs-only` before the workflow reaches main. To inspect downloaded rounds from a single run, use `.venv/bin/python scripts/summarize_browser_report.py path/to/browser-report-*/report.json` keeping the artifact directory names for older Linux reports.

### Exit-edit scroll regressions

`scripts/browser-dictation-paste-regressions.mjs` (`BROWSER_TEST_SUITE=dictation-paste`, also in full smoke) pastes dictated text into the search bar, a tag bar and a note (text before "start tags" into the note, tags after it into the tag bar) and checks the cleaned result and that one undo restores the paste, removing both text and tags for a note paste with the real undo shortcut; every cleanup rule is covered in `tests/unit/test_dictation_cleanup.py`. It also copies a note with ⌘C, then, with no window switch, puts plain text on the clipboard from outside MetaList and sends a real ⌘V (as a dictation app does) into a note and into its tag bar: the text goes in and no copy of the note appears.

`scripts/browser-file-drop-note-regressions.mjs` (`BROWSER_TEST_SUITE=file-drop-notes`) checks each agreed case of where dropped files go: one note per file unless aimed at a note, and images on a tree folder through Import's Images screen.

When a fixture needs to save and close the current editor, call `leaveEditorIfOpen(page)` from `scripts/browser-leave-editor.mjs`. It checks the active editor inside a `CommandGate.runWhenFree` turn and uses the app's deselect action. A background refresh can start after an idle check. On 2026-12-12 the file drop suite closed the editing pass before that refresh returned, which correctly tripped ModeContext's check for an answer belonging to a different pass. Holding the response while the suite requested the exit reproduced it in Chrome.

`scripts/browser-file-size-sort-regressions.mjs` (`BROWSER_TEST_SUITE=file-size-sort`) checks the Notes with Files menu's kinds (most files first, a type picked from it) and the File size order: offered only while Notes with Files is on, biggest total first and reversed, only the filter's files counted, each note's total in the margin to the pixel or inside the note when the margin is gone, the sizes kept out of the note's text, and ending the filter ending the order.

`scripts/browser-view-change-top-regressions.mjs` (`BROWSER_TEST_SUITE=view-change-top`) narrows the list by a date range, Untagged and a folder (its chip and the tree) to a note the full list has far down, widens it again, and checks the page is at its top.

`scripts/browser-file-drop-preview-regressions.mjs` (`BROWSER_TEST_SUITE=file-drop-previews`, also in full smoke) drops files as Finder does and checks: a `.md` file gives an `.MD` pill and an expanded child rendered as Markdown; `.csv`, `.txt` and `.json` dropped together give `.CSV`, `.TXT` and `.JSON` pills in one note and a child each in drop order (a CSV table, plain text with HTML shown literally, pretty-printed JSON); a 300 KB `.txt` keeps only its pill with an info banner; and a `.csv` dropped into the note being edited (after entering edit mode has finished; a drop during it is refused as busy) adds its pill there and its child last, while editing continues and the note stays at the same height (exact pixels). A dropped file stays in sight (agreed 2026-10-27), checked in Chrome and Firefox on a 60-line note, each line placed exactly and the setup failing if the page cannot get it there: (a) dropped mid-window, nothing scrolls; (b) on the bottom line partly below the window and (c) at the end of a bottom line in view, the file's line ends exactly at the window's bottom, not further for its preview child (e); (d) at the start of a line partly under the search controls, it sits exactly 8 px below them; (f) at a line's start, the file takes that line's place with no empty line above it (one was added before: a range's text has no line break between `<div>` lines).

`scripts/browser-scroll-regressions.mjs` builds a long note between short ones and checks that leaving edit mode with Escape keeps your place: the paragraph at the caret (sampled on every frame, so a one-frame jump fails) or at the reading line stays at the same height; a collapsed note left without an edit shows collapsed again just below the search controls, while one that was edited stays expanded (also after a reload) with the edited line where it was; the same holds in a content-volume sorted tab; clicking another note while editing keeps the clicked paragraph under the pointer; leaving edit mode never adds a highlight or other click-through overlay over the notes, in any case; each drag case from `docs/ui/interaction-principles.md` (a short note moved down onto a note running past the window's bottom, a short note moved up, a note taller than the window moved down to the bottom edge, and a sideways indent then outdent) lands with its edge on the drop line (±2px) and never scrolls on any frame, while a note dropped before one hidden under the search controls scrolls just enough to sit right below them with the usual gap (±2px, no extra headroom); a `@markdown` note left with the reading line on its Mermaid source keeps its top in place; clicking into a note keeps the clicked line under the pointer with the caret on it (a paragraph in a long rich-text note, a Markdown paragraph below a Mermaid diagram, each of three Markdown list items), clicking each box of a Mermaid diagram puts the caret on its source line under the pointer, and clicking empty diagram space starts its ```` ```mermaid ```` source where the diagram's top was; in CSV, JSON, Markdown-table and LaTeX notes, clicking a row, key or formula puts its source line under the pointer with the caret on it, and Escape returns the clicked spot to the same height; and late content keeps its space (an inline image renders with its pixel `width`/`height`, and a Mermaid diagram shown again holds its earlier height while it re-renders). All cases run and failures are reported together. Fixtures delete their notes afterwards. Run just these cases with `BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=exit-edit-scroll npm run test:browser`. The collapsed-with-edit case puts the caret at the end of its paragraph through the selection, not the End key: in Firefox on macOS, End does not move the caret within a line (the Mac convention), so typing went in mid-word and every later case lost its paragraph (2026-10-27). Checks that move the caret should place it, not press Home or End. Two more Firefox traps (2026-10-27), each fixed in every suite: a constructed paste event gets no clipboard data in Firefox (`new ClipboardEvent('paste', {clipboardData})` arrives empty), so suites set it on the event with `Object.defineProperty(event, 'clipboardData', {value: data})`; and Puppeteer's `click(selector, {clickCount: 3})` selects nothing in Firefox (the caret goes to the end), so clearing a field before typing appended to the old text instead. Suites call `clickAndSelectAll` (`scripts/browser-select-field.mjs`). Also Chrome-only in Puppeteer, and replaced in every suite: `{clickCount: 2}` (one click in Firefox; `{count: 2}` is a real double-click in both), reading an intercepted request's body (read in the page instead), `setJavaScriptEnabled` (the first-paint check refuses every script instead), and `emulateMediaFeatures` (in Firefox the reduce-motion check answers `matchMedia` itself). Puppeteer cannot send touch input to Firefox on macOS, so the phone suite says SKIPPED there and runs in Chrome (agreed 2026-10-27); Firefox's phone emulation keeps a 15 px desktop scrollbar, so widths are measured against the page's `clientWidth`. Its `reload` helper looks for the ready app again if Chrome replaced the page's frame during the reload (Puppeteer briefly reports the old frame as detached); any other error fails as usual.

`scripts/browser-sorted-tab-regressions.mjs` builds 200 root notes (more than the band of loaded roots) and checks the sorted-tab rules: `Enter` outside edit mode is blocked with a banner in content-volume and alphabetical tabs (the reported `Infinite scroll blocked` crash came from an empty note sorting outside the band) and scrolling afterwards hits no fatal error; `⌘ + Enter` on a root note is blocked in content-volume and created tabs while the note stays in edit mode; created and updated tabs add the new note at the top; and in content-volume and updated tabs a note grown or touched while editing keeps its neighbours through a save and view refresh, then moves to the top on Escape while the note that was below it stays at the same screen height. Run just these cases with `BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=sorted-tabs npm run test:browser`.

`scripts/browser-palette-activation-regressions.mjs` (`BROWSER_TEST_SUITE=palette-activation`, a separate suite) checks that one activation of a command palette item does one thing: a double-click on a dialog item, Enter twice, or a click then Enter opens the dialog once with no error (reported as "ontologyModal is already open": picking an item records its use with a server round trip before running it, and a second activation in that time ran it again); a double-click on an on/off setting toggles it once; two items picked one after the other both run; and every Show/Hide item, chosen with the menu open, says Hide while ticked and Show while not, Show/Hide Virtual Folders on the next opening (2026-12-06: the menu's state copy evaluated each label once, at page load, so every label stayed as it was; `application-state.js` now keeps getters); and a new vault's drag cues are the direction cursor alone, on the page and in Visual Cues… alike. The floating-drag and folder-note-drag suites turn the ghost and the drop line on while they check them (`scripts/browser-drag-cues.mjs`).

`scripts/browser-reference-view-regressions.mjs` (`BROWSER_TEST_SUITE=reference-views`, a separate suite) checks reference views and the search bar's chips (`docs/ui/references.md`), placing notes with the mouse wheel as a person scrolls: following a link from a search lands the target where it always has (compared with Animated Transitions off), the old column slides left and the new one in from the right as one piece (the exact keyframes and 250 ms), the input fades out with its text while the `Source note` chip grows in, centered in the bar to the layout unit, with its icon, its source's first line as the tooltip, and only `←`, icon, label and `×`; `×` from one and two levels down and `←` and Escape from two return to the exact scroll position left and slide right; Open all references (`All references`, two-page icon), the same click again doing nothing, and one AI reference replacing it with no new level; Reduce Motion fading in 120 ms; the magnifier bringing back the empty, focused input and typing a new search; no transition on a reload or tab switches, the views and tab labels coming back from the server with nothing in the window's sessionStorage and no tab named by a note ID; and the sort and Untagged chips inside the input (short labels with full-name tooltips, `Z–A` and `Created ↑` for Reverse Order, Untagged first, the typed text stopping before them, no grow on reload, `×` and a new search ending the order).

`scripts/browser-search-highlight-regressions.mjs` (`BROWSER_TEST_SUITE=search-highlight`, a separate suite) checks the marks a search's quoted phrases get in the notes list, as exact ranges from `CSS.highlights`: every occurrence in any case and inside words; edge spaces for word edges; both sides of `OR`; nothing for a tag-only search; one mark through bold text and one across a line break (from "giant" to "zebra" on the next line); a matching note's child and an embedded note; a collapsed note's first line; none in a tag-bar comment (shown only while editing); no marks on the note being edited, back after Escape; no position or scroll change when marks are added or removed; none from full screen or a floating window; and none after the search is cleared. Its search helper types the search and waits for it to run, never pressing Enter: Enter on a search already run adds a note.

`scripts/browser-right-edge-regressions.mjs` (`BROWSER_TEST_SUITE=right-edge`) checks the right edge (`docs/ui/controls.md`) in every layout: windows 800 and 1280 px wide, the AI chat closed and open, scrollbars always shown (the headless browsers' own strip) and overlaid (`scrollbar-width: none` lays the page out as overlay scrollbars do). The buttons, the chat, floating messages and the reminder corner stand at their distances from the visible right edge (the page's layout width, not `documentElement.clientWidth`), the find bar lines up with the search controls, no button covers a note or a robot level with it, the robot sits in its note's corner, and pressing it opens its note. `scripts/browser-robot-corner-regressions.mjs` (`BROWSER_TEST_SUITE=robot-corner`) checks the robot in its corner (`docs/ui/tag-bar.md`): collapsed, beside a short line and over a long one (notes seeded as the editor writes them, in `<div>`s), on a parent above its child, its colours on a background as solid as its note in both themes, a click beside it in edit mode putting the caret there, nothing moving when it arrives or goes, a wider count keeping its right edge, and on a phone. Both run in Chrome and Firefox.

`scripts/browser-find-in-list-regressions.mjs` (`BROWSER_TEST_SUITE=find-in-list`, a separate suite) checks find in the list (`docs/ui/find.md`) on 250 root notes at exact positions: `Ctrl+F` opens the bar under the search controls and moves nothing; typing makes the first match at or below the usable top current with no scroll; `Enter` to a match below the window puts its line's bottom at the window's bottom; matches in a folded note and under a folded parent open them for the view only (the saved collapse stays) and fold back when find moves on; a far match not loaded is loaded and placed by direction; both ends wrap; `Escape` clears the marks and folds back with the first line where it was; `No matches` dims the arrows; a next match in view scrolls nothing; a common word reads as `1 of 50+` until wrapping reads the end; `Ctrl+F` while editing saves and leaves the note at its height; in a dialog it stays the browser's find.

`scripts/browser-search-input-regressions.mjs` types `- tag` (a space after the minus) and checks that the explanation appears under the search field and nothing runs, that pressing Enter in the search and Enter to add a note under it both show a polite banner without the fatal overlay (no note is added), and that after a reload the restored `- tag` is not run as `tag`. In the full smoke it runs right after the background sort-menu check, because its searches persist in search history (which that check is sensitive to) and its reloads must come before the password/backup steps, after which a reload requires logging in again. Run just these cases with `BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=search-input npm run test:browser`.

`scripts/browser-fold-arrow-regressions.mjs` (`BROWSER_TEST_SUITE=fold-arrows`, also in full smoke; Chrome and Firefox) checks where fold arrows sit (`docs/ui/controls.md`): for each case agreed on 2026-10-26 (plain, the top-level sizes, headings, a wrapping line, a checkbox, credential row or link first, an empty line, folding, editing, a note in an embed, an embed amid text, phone width, a downloaded export) the arrow's baseline is the first line's to the pixel, read with zero-size markers the page lays out; a first line that is not text (picture, formula, Mermaid, table, code) keeps the arrow 3 px below the note's top. A folded note is one line (2026-10-27): a folded `@todo` with a child shows its checkbox and text level on one line (the text had dropped below the clipped line when the embed exclusions on the folding rules raised their specificity; they are now inside `:where()`); a folded note that is only an embed of a note with a long first line, a folded `![[long note]] for snack` and a folded note inside an open embed each show one line, as tall as one line of text, the rest cut off, and the folded note's embed hides its own arrow; one line that wraps gets an arrow, alone or held by an embed.

`scripts/browser-note-paste-regressions.mjs` (`BROWSER_TEST_SUITE=note-paste`, also in full smoke; Chrome, since V also sends Chrome's paste command) keeps what the reference-paste suite checked besides references when Paste as Reference was removed (2026-10-26): with `⌘` and again with Control, `⇧⌘V` pastes a copied note as the first child, `⌘V` fills an empty note without children, and `⌘R` / `⇧⌘R` change nothing and do not reload the page, with a note copied or not, editing or not; right-clicking one of two selected images opens the image menu.

`scripts/browser-reference-suggestion-regressions.mjs` (`BROWSER_TEST_SUITE=reference-suggestions`, Chrome and Firefox) checks the `[[` list (`docs/ui/references.md`, Suggestions): the tiers in order with a password masked after its parent, the list's exact place under the `[[`, choosing by keys and click, Escape, no list for no match or `[[@`, the caret moving away, the preview card of the highlighted note (under or over the list in the 800 px test window, beside it in a wide one; Markdown rendered, a green heading, a long note cut with a fade, a password hidden) and pointing to highlight; a link's card from the pointer resting on `[[UUID]]` or `![[UUID]]` while editing (just below the line, caret and page unmoved; above it near the window's bottom), on a link when not editing, none when passing over, for a deleted note or with the list open, and typing or moving off hiding it; and following a link to a note the view doesn't show after its card showed, with animated transitions on, which opens the Source note view without an error (the list had taken the card, which then carried `data-note-id`, for the note: every note lookup now asks for `.note[data-note-id]`) (places compared at Firefox's 1/60 px layout unit); a `[[UUID|the plan]]` link reading "the plan", whose card shows when the pointer rests on the link, or on its `|text` while editing; Link to… and Embed… from the note menu, and the copied note first even from a lower tier.

`scripts/browser-markdown-table-regressions.mjs` (`BROWSER_TEST_SUITE=markdown-tables`, Chrome and Firefox) checks table column widths (`docs/ui/content-formatting.md`, Markdown and CSV meta tags): the short header "State" on one line beside two long columns in a `@markdown` and a `@csv` table at 1280 px, a `<br>` breaking its cell's line, and at 480 px a five-column table of long words scrolling sideways inside its note with no word broken, while the note, a table that fits and the page do not scroll sideways.

`scripts/browser-login-fade-regressions.mjs` (`BROWSER_TEST_SUITE=login-fade`, Chrome and Firefox) logs in with a password and samples every frame (`docs/ui/login-screen.md`, Logging in): the notes shown underneath at once, the screen opaque and covering everything until the progress bar is visibly full, then fading for at least the 300 ms (less one frame each end), never back; the logo and the notes still; a click mid-fade reaching a note; and with `Animated transitions` off, the screen gone at once.

`scripts/browser-login-loading-line-regressions.mjs` (part of `BROWSER_TEST_SUITE=login-logo`, Chrome and Firefox) checks the line under the loading screen's progress bar (`docs/ui/login-screen.md`, Loading) in a wide window and at phone width: every step, read from the server's source, starts at the bar's left edge, the time ends at its right edge, and the step stays on one line and is shown whole. A failure message wraps and is shown whole.

`scripts/browser-theme-fade-regressions.mjs` (`BROWSER_TEST_SUITE=theme-fade`, Chrome and Firefox) changes `Theme` and samples the page's view-transition animations every frame (`docs/ui/command-palette.md`, Animated transitions): one 300 ms cross-fade of the whole page to Dark and to Light, none with `Animated transitions` off, and two quick changes ending on the last theme with no error.

`scripts/browser-saved-layout-at-reload-regressions.mjs` (part of `BROWSER_TEST_SUITE=theme-fade`, Chrome and Firefox) reloads a vault with a saved look and holds the page's own load of its saved state (`workspace-start`) until the notes already drawn have been measured. One case has Note Layout at `Same as children`, `Wide`, `Spacious` and `Subtle`; the other the Fathom theme and the AI chat shown at 380px in a 1280px window. In each the saved look is on the page, and nothing about the two notes of the check (font, size, colour, indentation, place) or the chat's box changes once the page has finished starting.

`scripts/browser-menu-look-regressions.mjs` (part of `BROWSER_TEST_SUITE=palette-order`, Chrome and Firefox) checks how the command palette and the note menu look, in the light and dark themes: the suggested keywords on the grey strip, the choices in the app's font at 13px with a hand over them and their text not selectable, and no choice in another colour, a destructive command and `Delete Note` included.

`scripts/browser-palette-order-regressions.mjs` (`BROWSER_TEST_SUITE=palette-order`, Chrome and Firefox) checks that the command palette keeps its order while open (`docs/ui/command-palette.md`, Semantics): cycling `Stats Style` three times leaves every row, the highlight and the suggested keywords exactly where they were, editing the keywords sorts as at opening, and only reopening lets the new uses move `Stats Style` above `Theme`. It cycles each setting through all its values, so both end as they began.

`scripts/browser-stats-tag-regressions.mjs` (`BROWSER_TEST_SUITE=stats-tags`, Chrome and Firefox) checks `@stats` in a real page (`docs/ui/content-formatting.md`, Stats of a subtree): the stats exactly 4px under the note's paragraph and above its children, an edit to a child in its tag bar shown at once, `@sum=` suggesting the properties under the note, each Stats Style's look (strip's accent bar, tiles' number over label, ledger's dotted leaders, all tinted), and no stats while folded. The numbers are unit-tested (`tests/unit/test_subtree_stats.py`).

`scripts/browser-click-caret-regressions.mjs` (`BROWSER_TEST_SUITE=click-caret`, also in full smoke) checks that one click opens a note with the caret showing, focused, where typing then lands (on the character boundary the browser finds under the click): in plain text, in rendered Markdown (the clicked list item's source line, also for a short item with too little text around it to match),  from another note being edited, on the padding (top-left: the note's start; bottom-right: its end), on a second click in the same note, and in a collapsed note. A note pasted with `⌘V` and a note opened by pressing its robot stay without a caret. In the note being edited, with lines shaped as Firefox and as Chrome type them: its text does not move when it is edited; a click 1 or 4 px inside its left border beside the first line puts the caret at its start, the caret having been after the last line; a drag leftwards from a line's end let go there, a little low, selects the line; a drag from there down across the lines selects from that line's start; a click outside the border leaves the note (agreed 2026-12-05); a click 1, 4, 7 or 12 px left of each line's first letter puts the caret at that line's start and a drag right from there selects the line, also in a child note under a note not edited (2026-12-06). Around note references, in link, embed and link-text (`[[UUID|the plan]]`) mode: a click in text after a reference (`foo` / reference / `bar`, short lines included), after the second of two references, after the second reference to the same note, and after a reference written inline puts the caret exactly at the click; a click on the embedded note itself puts it at the start of its `![[UUID]]` source.

`scripts/browser-password-entry-regressions.mjs` (`BROWSER_TEST_SUITE=password-entry`) checks the generator's Fit most sites' rules, and that a password going into a note is never readable on screen (`docs/ui/content-formatting.md`): it reads the page's text in every frame, with the covered characters taken out, while a password is inserted or pasted with no note open, in an empty note, in one with text, over an old password, in a floating window, with a slow server and after a refused save, and with the list loaded from far down.

`scripts/browser-credential-link-regressions.mjs` (`BROWSER_TEST_SUITE=credential-links`) checks links to `@password` and `@username` notes (clicking the value copies it and stays, the eye beside the dots, open and folded) and `@secret` (2026-12-06): a secret note blurred with its eye right after it; the eye shows it sharp, moving nothing, until any key; a `((@secret))` region's eye shows only that region, until a click elsewhere; editing shows the text plainly, with no eye.

`scripts/browser-editable-embed-regressions.mjs` (`BROWSER_TEST_SUITE=editable-embeds`, also in full smoke) checks embeds (a note whose only content is `[[UUID]]`). To-do checkboxes: a checkbox in an embed is not a control (no pointer cursor or hover), and pressing it does nothing (no toggle, no edit mode, nothing moves) for the embed's root, a child shown inside it, and an embed nested in an embed; a note being edited stays edited, the caret where it was; the holder's own checkbox still toggles the holder; a search-redacted holder toggles nothing. Collapse: the holder shows the source's children in order, then its own; each note inside shows its saved collapse with an arrow where it can collapse (none for a one-line note without children); the holder's arrow folds the source everywhere and the holder's own children with it, folding the source elsewhere folds the holder, one undo brings both back; an arrow inside the embed folds that note everywhere; every arrow stays exactly under the pointer and nothing scrolls; while editing, the note is saved and left first; links, full screen and floating windows show no embed arrows. Shading: exact tints per embed level in light and dark, and a holder's own child takes the level around it.

`scripts/browser-floating-control-regressions.mjs` (`BROWSER_TEST_SUITE=floating-controls`, a separate suite) presses floating controls while a note is being edited: the error banner's × closes it on the first press and the note stays in edit mode (the × had used an inline `onclick`, which the Content-Security-Policy blocks, so it never worked); `Zoom Image` from the image menu saves and leaves edit mode first, and its × closes it on the first press. Both failed before the fix.

`scripts/browser-ai-chat-refusal-regressions.mjs` (`BROWSER_TEST_SUITE=ai-chat-refusal`, a separate suite) has the page stand in for the server's chat (refused Sends get a 409 with a reason, answered ones join the transcript the session reload returns) and checks exact transcripts: a refused Send stays with the server's reason; a later answered Send leaves it above; two refusals stay in order above the next answer; closing and reopening the chat keeps them; when the server trims the turn a refusal followed, the refusal goes with it, and one from before any message stays; Clear chat clears them; a page reload forgets them. The first case failed before the panel stopped reloading after a refusal, and the later-Send cases before refused turns were kept (`tests/unit/ai_chat_refused_turns.test.mjs` covers the merge).

`scripts/browser-tab-switch-regressions.mjs` (`BROWSER_TEST_SUITE=tab-switching`, a separate suite) searches `scratchpad` in one tab and `todo` in a new one, then clicks between them four times: after each switch the active tab (browser and server), the active search, the search box and the notes shown all belong to the picked tab. Each search is typed and entered at once, without waiting for the suggestions. Last, a quoted search that looks like markup (`"<b>x</b>"`) must show in the tab list as that text, with no element inside the label; it rendered as bold before the tab list escaped searches.

`scripts/browser-search-suggestion-regressions.mjs` (`BROWSER_TEST_SUITE=search-suggestions`, a separate suite) holds the suggestions response so a list built for older text is on screen: Enter then keeps and searches what was typed, closes the list and no list follows; an arrow does not move through the old list, and the new list arrives with its first suggestion highlighted. With an up-to-date list, Enter applies the highlighted suggestion and an arrow then Enter applies the one picked; a list arriving while typing is the one for the text in the box. The two older-list cases failed before the fix (Enter turned `todo` into `scratchpad`).

`scripts/browser-tag-bar-suggestion-regressions.mjs` (`BROWSER_TEST_SUITE=tag-bar-suggestions`, a separate suite) runs the same five cases as `search-suggestions` in an edited note's tag bar: on an older list Enter leaves the typed text alone and closes the list (no list follows), and an arrow does not move through it; on an up-to-date list Enter and arrow-then-Enter apply the suggestion shown; a list arriving while typing is the one for the text in the bar. The two older-list cases failed before the fix (Enter turned `qux` into `zebrafoo`).

`scripts/browser-ontology-search-regressions.mjs` (`BROWSER_TEST_SUITE=ontology-search`, a separate suite) runs the same five cases as `search-suggestions` in Edit Tag Relationships' tag search, holding its `/api2/ontology/tags` responses and recording which tag each Enter opens: on an older list Enter opens the typed tag and closes the list (no list follows), and an arrow does not move through it; on an up-to-date list Enter and arrow-then-Enter open the result shown; a list arriving while typing is the one for the text in the box. The two older-list cases failed before the fix (Enter opened `zebrafoo` instead of the typed `quxalpha`).

`scripts/browser-input-target-regressions.mjs` (`BROWSER_TEST_SUITE=input-target`, a separate suite) clicks a note and types 50 ms later, four rounds, both from no note being edited and while the other note is: the typing lands in the clicked note, and a capture-phase probe counts input events reaching a note other than the edited one (always 0, so the input handler throws if one ever does). Keys pressed before the note is editable are kept and typed into it once it is (`type-ahead-service.js`; until 2026-10-28 they were lost, which failed this suite on GitHub's slower machines). A last round in Chrome types the same way on a slow connection (150 ms per request), so the keys arrive long before the note opens; Puppeteer cannot slow Firefox's network, so Firefox skips that round, saying so.

`scripts/browser-typing-after-move-regressions.mjs` (`BROWSER_TEST_SUITE=typing-after-move`, a separate suite) edits a note, moves it with Cmd+Down or Cmd+Up, and lets text reach the editor: a letter inserted with no key press (as dictation sends it) while the move's request is held (the move and the list after it, one request since 2026-12-23) is in the note after Escape and after a reload; a key pressed 0, 60 or 400 ms after the shortcut is either dropped before it reaches the editor or typed, and the note after Escape is what the editor showed. Both with and without a letter typed before the shortcut. It failed before the list refresh recorded text the editor kept as a change (`docs/BUGS.md`, 2026-12-03).

`scripts/browser-move-requests-regressions.mjs` (part of `BROWSER_TEST_SUITE=typing-after-move`) counts what moving the note being edited sends (`docs/design/differential-view-protocol.md`, Changes and their view in one request): Cmd+Down, Cmd+Up, Cmd+Shift+Up and Cmd+Shift+Down one `changes-view` each, Cmd+Right and Cmd+Left one and the folder tree's read, with the three notes in the expected order and parent after each, and the note still in edit mode except after the move to the bottom. Then it deletes a note being edited (Cmd+Backspace) and one that is not (Delete Note in the menu): each sends the count of the notes referring to it and one `changes-view`.

A browser test that calls an app function which changes the notes or the search contexts (`openSearchInNewSearchContext`, `chooseFolder`, `switchToTabContext`) calls it in a command, `CommandGate.runWhenFree(...)`, as the app does. Without one, the page can take its own change for another view's while the call runs, and go back to the context it left: on 2026-12-23 this failed `reference-views` once on GitHub, and with the order forced 25 of 25 times without a command and 0 of 25 with one. A test that is about such an overlap says so.

`scripts/browser-new-note-requests-regressions.mjs` (`BROWSER_TEST_SUITE=new-note`, a separate suite) counts what making a note sends: Cmd+Enter, Cmd+Shift+Enter and Cmd+Option+Enter from a note being edited, and Cmd+Enter with none, one `changes-view` each and the folder tree's read, with the save in the same request when the note being left holds typing. Each new note is in its place and takes the typing that follows. It also puts text into the note being left while the request is held, as dictation does: that text stays in that note, also after a reload, and the new note opens. With the answer lost, one note is made, and it opens and takes the typing.

`scripts/browser-action-requests-regressions.mjs` (`BROWSER_TEST_SUITE=action-requests`, a separate suite) does the same for the other actions: opening a note, closing it with and without typing, going to another one, undo and redo, a to-do box and a task box while another note holds typing, Collapse All, and accepting and rejecting a suggested tag. Each sends one `changes-view` (closing with nothing typed one `view`) and the folder tree's read, and the test checks the text shown and the text stored. It also undoes over text that is unsaved and over text the autosave has stored, and types into a note while the request that closes it is held. The helpers for all three suites are in `scripts/browser-note-requests.mjs`; a suite that holds a save back asks `window.__storesTypedText` (`installSaveRequestCheck`), since a save can travel alone or with other changes.

`scripts/browser-context-requests-regressions.mjs` (`BROWSER_TEST_SUITE=context-requests`, a separate suite) counts what changing the search contexts sends (`docs/design/differential-view-protocol.md`, Search contexts and their view in one request): a new context, another one chosen in the list and back, a sort order, a date range, a Files filter, Untagged and typing over it, a folder, the filters cleared, a reference and back, and closing the context shown. After each, the server has the contexts the page shows. A request's kinds are read in the page (`browser-note-requests.mjs`), because Firefox's driver gives no request bodies. It also puts the every-second status check's answer before and after a change's own answer (`withStatus`), which must bring no second reading.

`scripts/browser-slow-answer-regressions.mjs` (`BROWSER_TEST_SUITE=slow-answers`, a separate suite) holds the server's answers back, as a slow connection does (`docs/design/hosted-search-stall.md`, Menus and settings): each right-click menu opens before its answer, the answer moves no row that already showed, a press that spans it still chooses its row, and a setting shows and a command runs while their saves are on their way. It also checks that the page starts with its scripts in two files.

The page's modules come joined (`docs/design/hosted-search-stall.md`, The page's scripts in two files). A suite still imports a module by its own address and gets the page's instance. A stack read in the page names lines of the joined files: `joinedPlaces(origin)` (`scripts/browser-joined-scripts.mjs`) turns them into modules and lines, as the runner does for the page's errors and console.

`scripts/browser-reminder-surface-regressions.mjs` (`BROWSER_TEST_SUITE=reminder-surface`, a separate suite) makes a reminder due, starts editing a note and presses the popup's `Got it` once: the reminder is cleared on that first press and the note is still in edit mode; pressing a second reminder's title then opens Reminders with edit mode ended. It failed before the popup was added to the outside-press handlers' exceptions.

`scripts/browser-backup-reminder-regressions.mjs` (`BROWSER_TEST_SUITE=backup-reminder`, a separate suite) checks the backup reminder's agreed cases: due when the app opens, the card floats with its corner exactly 18px from the window's right and bottom while the first note, the scroll and focus stay exactly where they are with the reminder off; the age shows in days; Off removes it at once and turning it on shows it at once; coming due while editing leaves the caret, note and page exactly in place and typing goes on; Back Up Now while editing saves the typing, leaves edit mode and opens Backup Settings on the first press; Cancel keeps the card; while the menu is open the card waits and shows when it closes; × hides it for exactly a day from the click and a reload keeps it hidden; a release notice and the card stack without overlapping and share a right edge; and a real backup into a temporary folder removes it and restarts the clock. The page answers `GET /api2/backup/times` from a sessionStorage fixture rather than any backup file being retimed, because existing backups are immutable. In Firefox the shared right edge is compared at its layout resolution (1/60 px). Run it with `BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=backup-reminder npm run test:browser`.

`scripts/browser-vault-time-zone-regressions.mjs` (`BROWSER_TEST_SUITE=vault-time-zone`, a separate suite) checks the vault time zone's agreed cases (`docs/ui/controls.md`, "Vault time zone"): the first browser gave the vault its zone and no card shows; a browser in another zone gets the card, which changes nothing by itself; `×` keeps the zone while a note being edited stays in editing, and is remembered across a reload; a third zone asks again; `Switch` saves and leaves the note and takes the browser's zone; a rule on `@created` gives its tag by the vault's day; `Time Zone…` opens on the vault's zone, `Cancel` changes nothing, and `Save` decides the rule's tag again and redraws the list; switching back gives the same tags; a search on `@created` from a browser in another zone counts the vault's day, not the browser's; and switching the zone answers the search on screen again. The browser's zone comes from a fixture in sessionStorage that the page's one reading of `Intl` answers from, since Firefox's driver cannot change a page's zone; the two test zones (`Pacific/Kiritimati`, `Pacific/Niue`) are 25 hours apart, so no moment is the same day in both.

`scripts/browser-collapse-outline-regressions.mjs` (`BROWSER_TEST_SUITE=collapse-outlines`, also in full smoke) checks that toggling a note's arrow only folds it: on every animation frame the outlines of the note and the note around it keep exactly the color they had and the arrow stays under the pointer (child and top-level notes, collapsing and expanding, with and without animation).

`scripts/browser-delete-warning-regressions.mjs` (`BROWSER_TEST_SUITE=delete-warning`, also in full smoke) checks the warning for removing a referenced note: through the note menu (not editing) the dialog counts the referring notes, Cancel keeps the note, Delete deletes it and one undo brings it back with its embed working; with `⌘⌫` while editing, edit mode ends (saved) as the dialog shows and Cancel leaves the note saved, out of edit mode; `⌘X` asks the same way and copies nothing on Cancel; a reference to a child counts, one from inside the deleted subtree does not; an unreferenced note is deleted or cut at once.

`scripts/browser-edit-preview-regressions.mjs` (`BROWSER_TEST_SUITE=edit-previews`, a separate suite) checks previews while editing (`docs/ui/content-formatting.md`, "Previews while editing"): with the caret in `$$\frac{1}{2}$$` the panel is 6 px below the caret's line with its left edge at the caret, follows the caret within the formula, and no note's box moves when it appears or is hidden; nothing before the formula, between the closing `$$`, with only an opening `$$` or for `$$x$$`; typing `^` keeps the drawing and fades it to 0.25, a pause shows `Invalid LaTeX` at full strength, Backspace brings the fraction back, and a half-typed `\fra` shows as typed after the pause; Escape hides it and keeps editing, the caret staying in the formula keeps it hidden and leaving and coming back shows it; near the window's bottom it sits 6 px above the line; scrolling hides it, dragging to select `{1}` keeps it where and as it was and typing over the selection goes on previewing, `Previews While Editing` off shows none; the editor's text and the saved note never hold the caret mark; in a 40-row `@csv` note the panel holds the table exactly as the note draws it, at most 40% of the window tall, with the caret's row in its middle to a pixel, and an extra column fades it and after a pause says `Invalid CSV: Row 31 has 5 columns, expected 4`; in a Markdown note a `((@csv))` region previews its table, the formula beside it its formula, the text before it nothing; in a ```` ```mermaid ```` fence the diagram shows at the caret at its own size, nothing on the fence line, a dangling ` -->` fades it and a pause shows `Invalid Mermaid diagram`, and a 15-step diagram is scaled down in proportion to fit 40% of the window; compact JSON shows laid out exactly as the note draws it and an extra value says `Invalid JSON: Expecting ',' delimiter: line 1 column 64 (char 63)` after the pause. with the caret in a note link the card shows that note 6 px below the line from the reference's left edge, stays while the caret moves within, hides on leaving, shows a picture loaded and a PDF's file card, and Escape hides it while editing goes on; Insert LaTeX in a plain note types `{}` with `{@LaTeX}` in the tag bar and the caret inside, where `\frac{1}{2}` then previews, Insert Mermaid Diagram in a Markdown note types the fence on lines of its own with the caret on its empty line, undo takes it back, and Insert ▸ offers no CSV in an `@csv` note; a CSV paste's card shows its table, and with Python and Ruby offered, pointing at Ruby shows the paste as Ruby. Python: `tests/unit/test_edit_previews.py` (which formula or table is under the caret, for every kind of note and delimiter, the caret's row, and the route) and `tests/unit/test_scoped_regions_in_markdown.py`.

`scripts/browser-email-file-regressions.mjs` (`BROWSER_TEST_SUITE=email-files`, a separate suite) checks email files (`docs/ui/references.md`, "Email files"): an embedded `.eml` shows its decoded subject, From/To/Cc/Date, its body sanitized (no script, links opening in a new tab) and its attachments with sizes; an attachment's button downloads it (`team.csv`, its exact bytes) without editing the note; a long body is cut until Show all, which edits nothing; a note that is only an email folds to one line (`EML`, subject, sender); a search for a phrase in an email's body finds its note and not the other email's. Python: `tests/unit/test_email_files.py`.

### Writing-assistant correction regressions

`scripts/browser-writing-assistant-regressions.mjs` uses simulated Grammarly hosts with light DOM, open/closed shadow roots, pointer and keyboard activation. It verifies that corrections preserve the edit session and formatting, then persist through an ordinary outside click and reload. A separate case changes editor text without dispatching `input`, exits with Escape, and verifies storage after reload. Fixtures delete their notes so subsequent ordering tests remain independent. These tests do not install Grammarly or prove compatibility with a particular Grammarly release.

Run just these cases with `BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=writing-assistant npm run test:browser`. For Firefox, set `BROWSER_TEST_BROWSER=firefox` (the installed Firefox, or `BROWSER_TEST_EXECUTABLE=/absolute/path/to/firefox`). Both engines use disposable profiles and namespaces. `tests/unit/external_editor_save.test.mjs` additionally checks unchanged/sanitizer-only snapshots, tag-only saves, collapse-state ordering, and repeated saves. No production CSP exception is added for automation.

Local validation on macOS passed the full Chrome smoke and the focused correction suite in Firefox 155.0.1. Firefox required Puppeteer Core 25.11.0, installed separately under `/tmp`; the repository's older driver could not launch that build, and its older bundled Firefox hit an automation/CSP conflict. `BROWSER_TEST_DRIVER_MODULE=/absolute/path/to/puppeteer-core.js` selects a compatible external driver without changing project dependencies. Safari, Windows, and a live Grammarly installation have not been verified by these synthetic tests.

After the final save-during-expansion adjustment, the correction cases still passed in Chrome and Firefox, all 728 Node tests passed, and the JS startup gate passed. That full Chrome rerun later timed out waiting for `data-app-ready` on the reload at the start of `checkFloatingNotes`; its cause remains unresolved. Retained failure log: `/tmp/metalist-grammarly-final-chrome.log` (disposable server artifacts `metalist-browser-0jOC9U`). The earlier complete pass is not a claim that the final full-suite run passed.

A subsequent diagnostic run passed the complete Chrome suite against the final save logic, including floating notes, editing, formatting, attachments, and encrypted restore (`/tmp/metalist-grammarly-diagnostic-chrome.log`, disposable artifacts `metalist-browser-AxvWRj`). The harness now retains browser console, navigation, and failed-request events in `browser.log` alongside server logs on failure. The prior reload timeout did not recur, so its cause remains unconfirmed; no timeout, security policy, or application startup behavior was changed to obtain the pass. The user does not have Grammarly; real-provider confirmation remains pending independently of ordinary editing regression checks.

Resource/hierarchy regressions live in `test_next_batch.py` and `test_shell_session_service.py`. They cover byte/entry/idle limits, deep chains and cycles across consumers, sort invalidation after edits/moves/deletes/hydration, connection bootstrap, ordinary middleware without SQLite, bounded shell output/admission/deadlines, descendant cleanup and idle expiration. The local run is macOS; Windows process-tree behavior needs actual platform validation before release.

Third-batch local result: 1,397 Python tests, 628 Node tests, both startup gates and the browser smoke passed. The final wheel/sdist resource check verified 426 runtime files. One existing Starlette TestClient deprecation warning remains.


F15 boundary coverage is indexed in `docs/REFACTORS.md`: `test_refactor_ordering.py` uses both isolated records and real SQLite mutations; `test_refactor_boundaries.py` covers malformed encryption/stream contracts and cleanup. Existing snapshot, formatting, tag suggestions, password recovery, and AI/privacy suites check preserved behavior.

F15 local result (2026-09-12): **1,411 Python tests**, **628 Node tests**, both startup gates and the expanded browser smoke passed. Wheel/sdist verification checked **424 runtime files**, confirmed all six retired service modules absent, and imported agent resources outside the checkout. Dependency consistency passed. This is macOS validation, not the cross-platform installed-application release matrix.


## Supply-chain and installed-package checks

After installing `requirements/ci.txt` with `--require-hashes`, run:

```bash
.venv/bin/python scripts/check_supply_chain.py check
.venv/bin/python scripts/check_supply_chain.py audit --output /tmp/metalist-dependency-audit
.venv/bin/python -m build --no-isolation
.venv/bin/python scripts/check_distribution.py dist
```

The audit needs network access and fails on advisories or an incomplete request. It removes environment markers only from the metadata audit input so other platforms' versions are checked; installation still respects markers and verifies locked hashes. Vendored-library smoke checks execute the actual DOMPurify, Markdown, and Mermaid builds. Full release requirements are in [supply-chain controls](../security/supply-chain.md); mapped coverage is in [coverage-map.md](coverage-map.md).

F17/F18 local result (2026-09-12): **1,421 Python tests**, **628 Node tests**, startup gates (**392 Python / 175 JS files**), actual patched-vendor browser rendering/sanitization and the complete disposable browser smoke passed. Wheel/sdist checks verified **425 runtime files** and excluded obsolete vendor bundles. A fresh hash-verified installed wheel passed actual two-namespace CLI/HTTP/HTTPS startup outside the checkout on macOS/Python 3.12.3. Source editable installation and 41-document local/15-URL external Markdown link checks passed. The hosted release matrix remains a separate exact-commit requirement.

## 0.5.0 release preparation (2026-09-12)

- The user confirmed testing of the remediation and formatting changes and authorized COMMIT FEATURE. The application version and its regression now specify 0.5.0.
- Local macOS validation: **1,449 Python tests** (13.07 s; existing Starlette TestClient deprecation warning), **659 JavaScript tests**, both development startup gates (**395 Python / 178 JS files**), and the full disposable browser smoke passed. Browser artifacts: `/var/folders/ms/_3pl0plx0kj8fnkmcfs1mjt80000gn/T/metalist-browser-rbVluh`.
- Lock exports, pinned Actions, vendor checksums/licenses, and a fresh audit of **94 locked Python versions across all platform markers and four vendor versions** passed with no known advisories. Temporary audit reports: `/tmp/metalist-release-050-audit/`.
- Built 0.5.0 wheel and source distribution; verified **430 runtime files** in both and imported packaged agent resources outside the checkout. Installed the wheel with hash-verified runtime dependencies into a fresh isolated environment; `pip check` and installed CLI/two-namespace HTTP/HTTPS startup passed on **macOS, Python 3.12.3**. Temporary artifacts: `/tmp/metalist-release-050-dist/`; installed-smoke log: `/tmp/metalist-release-050-smoke.log`.
- Hosted validation subsequently passed for commit `4db4162512276e48dbb26c2ce30f110469c8a644`: distribution build and all Windows/macOS/Linux × Python 3.10–3.13 jobs succeeded in [Publish to PyPI run 34738923630](https://github.com/metalist-app/metalist/actions/runs/34738923630); publication was skipped. This validates only that commit. Later changes require a new successful exact-commit matrix before tagging; no tag or publication is authorized by this record.

## 0.6.0 release preparation (2026-09-13)

- User-tested floating windows and UI refinements are merged into `main` at `5ab527cf`. The release candidate updates the authoritative version and version regression to 0.6.0 and adds release notes in README.
- Feature validation passed **1,460 Python tests**, **710 JavaScript tests**, and startup gates (**395 Python / 182 JS files**). The release version tests also pass after the bump. Disposable browser checks covered floating-window navigation, dragging/resizing, live updates, passwords, searches/tabs, deletion/undo, and login/logout; targeted light/dark checks verified steady read-only hover borders.
- Local macOS/Python 3.12.3 release validation passed: wheel and source distribution build, **435 runtime files** verified in both archives, packaged agent-resource imports, clean installation with hash-verified runtime dependencies, `pip check`, and installed CLI/two-namespace HTTP/HTTPS startup outside the checkout. Lock exports, vendor checksums/licenses, and Action pins passed. Disposable artifacts and logs: `/tmp/metalist-release-060-o4z4nz28/`.
- Release tagging requires a successful `Publish to PyPI` build and complete Windows/macOS/Linux matrix at the Python 3.11 and 3.14 endpoints for the exact pushed candidate commit. Local validation does not replace that gate.

## State lifecycle regression audit (2026-09-13)

- Local macOS checks: **1,449 Python tests**, **679 JavaScript tests**, development startup gates (**395 Python / 178 JS files**), and the complete disposable browser smoke passed. The existing Starlette TestClient deprecation warning remains.
- `tag_bar_focus_lifecycle.test.mjs` covers first/repeated editor/tag transfers, selected text and caret restoration, detached ranges, missing selections, and crossing note boundaries. Direct redundant setters still throw.
- `state_transition_regressions.test.mjs` exercises actual controllers/services with controlled external dependencies: streamed and final-only chat, unchanged rendered HTML, repeated session clearing, unchanged/changed bulk completion, logged-out polling, image completion after cleanup, and palette opening with non-HTML focus. Ontology and password clipboard suites cover repeated navigation, dialog resets, and repeated copying/clearing.
- `browser-smoke.mjs` and `browser-state-regressions.mjs` exercise repeated Tab/Shift+Tab with exact selection assertions, sibling/child creation, tag editing, indent/outdent boundaries, deletion/undo, ontology dialog cancellation/reopening and relationship creation, repeated focus, and arrow boundaries. Simulated AI responses exercise the real stream parser, chat rendering, and unchanged bulk completion without an AI provider. The existing attachment, formatting, hydration, and encrypted restore checks also pass.
- Repeated ontology HTTP rejections preserve the server error message; two regression tests reproduce the redundant error-state publication that previously masked it.
- Version Info lifecycle coverage in `version_info_modal.test.mjs` exercises the actual base-modal opening/rendering sequence with strict modal state: initial loading, reopening, delayed responses after close/reopen, and malformed responses. The browser suite opens Version Info twice and compares the displayed version with the real authenticated status endpoint.
- The user confirmed these lifecycle fixes passed manual testing and authorized a checkpoint on 2026-09-13. A new committed candidate's hosted release matrix is still required before release; the earlier release validation does not cover these fixes.


### 0.6.3 local release candidate validation (2026-09-14)
- Python unit suite: 1,484 passed. JavaScript unit suite: 717 passed. Python and JS startup sanity gates passed.
- The new six-client TLS fixture initially failed at handshake; see the separately documented accept-queue correction in [compatibility gates](compatibility-gates.md). The unchanged regression and full suite passed after that correction.
- Built wheel and source distribution; verified all 440 runtime files against the checkout.
- Fresh macOS/Python 3.12 environment installed hash-verified runtime requirements and the built wheel. `pip check` passed. Installed CLI and two disposable namespaces passed outside the checkout, including all 193 installed assets over HTTP/verified HTTPS, six connections and three passes per namespace.
- Lock exports, vendor checksums/licenses and Action pins passed. The disposable browser flow passed during feature validation, with simulated release/installer responses.
- Cross-platform exact-commit validation and Windows Edge remain pending. This record does not authorize a release tag or claim a real in-app upgrade has been human-tested; that is planned from this first updater release to a later release.


### 0.6.3 first CI run: harness corrections
[Run 34874922926](https://github.com/metalist-app/metalist/actions/runs/34874922926) built successfully and passed the complete installed-asset check on every OS/Python leg. Fourteen real-updater checks then failed because their `_verify_namespace` calls omitted the newly required TLS context. The Windows/Python 3.12 Edge leg timed out in `certutil -user -addstore Root` before launching Edge; its missing artifact was a consequence of that setup failure.

The updater harness now creates a verifying TLS context from its disposable installation’s generated certificate and passes it to both pre-update and post-update checks. Edge setup uses the machine Root store on the disposable GitHub-hosted Windows VM and removes the same certificate by thumbprint afterward. [GitHub documents administrator access with UAC disabled on hosted Windows VMs](https://docs.github.com/en/actions/reference/runners/github-hosted-runners); [Microsoft documents the machine store as certutil’s default, with `-user` selecting the user store](https://learn.microsoft.com/en-us/windows-server/administration/windows-commands/certutil). Browser TLS verification remains enabled. `setup-results.json` is written even when certificate setup or browser startup fails, and `test_release_smoke_setup.py` covers setup failure, browser failure cleanup, and the unattended certificate commands. A new exact-commit platform/Edge run is required; the failed run cannot authorize tagging.

Local validation of these harness corrections: 1,487 Python unit tests passed, Python/JavaScript startup sanity passed, and the real uv update smoke passed on macOS/Python 3.12 using a disposable 0.0.0 installation upgraded to the built 0.6.3 wheel, verified TLS before/after, immutable backups, interpreter preservation and two namespace restarts. The actual Windows Edge run remains pending the next CI commit.

### 0.6.3 Windows probe cleanup correction

CI run 34877186696 at 7d409aa3 passed the build, actual Edge HTTPS startup/reloads, every installed-asset leg, and 14 of 15 complete upgrade jobs. Windows/Python 3.12 failed with WinError 32 deleting the temporary update probe fault log. The existing preflight stopped only its launcher; a descendant Python server could retain the log. This was a cleanup failure, not a startup timeout.

Preflight now stops the Windows launcher tree even if the launcher has already exited. The existing Windows tree-stop helper retains each process handle and waits for exit after termination, before returning to temporary-directory deletion. This also makes its existing shell cleanup caller wait for termination. No startup deadline, transport setting, cleanup-error suppression, or backup operation was changed. Two regressions reproduce surviving children after successful and failed readiness and pass with the fix. Native Windows verification remains pending the next exact-commit release matrix.

Local validation: all 1,489 Python unit tests and the Python/JavaScript startup sanity gates passed. Actual Windows process termination remains subject to the next CI run.

### PowerShell exit-status regression

Run 34879831716 at 17a62c04 passed Linux/macOS but failed all five Windows updater jobs with PowerShell exit 1 and empty stderr. Running the exact cleanup script in official portable PowerShell 7.6.6 on macOS reproduced that result when the launcher was already gone. The final expected missing-process lookup leaves PowerShell success status false. Cleanup now explicitly returns success after completing every stop/wait, with terminating error behavior enabled so enumeration, termination and method failures cannot reach that success exit.

Real PowerShell regressions cover an already-exited launcher, stopping/waiting for a live disposable process, and propagation of enumeration, termination and wait failures. Only the Windows-only WMI snapshot is substituted in cross-platform tests; Get-Process and exit-status behavior run in PowerShell. CI requires a PowerShell runtime instead of skipping these tests. Local checks use a SHA-256-verified official portable runtime in /tmp; full native Windows updater validation still requires the next exact-commit matrix. See [Microsoft’s exit-status contract](https://learn.microsoft.com/en-us/powershell/module/microsoft.powershell.core/about/about_powershell_exe?view=powershell-5.1).

Local verification: 1,494 Python tests passed with real PowerShell enabled, plus both startup sanity gates.

### Tag-run failure and process identity checks

Commit ef826582 passed the complete branch matrix in run 34883739479, including every Windows updater and Edge HTTPS. The v0.6.3 tag rerun (34884820603) failed on Windows/Python 3.13; publication was blocked. The updater command failed, then cleanup could not launch PowerShell (0xC0000142, DLL initialization failure). Cleanup failure prevented the original update log from being printed, so the initial cause cannot be established from that run. No blind retry or release-gate bypass was performed.

Review found a concrete independent ownership flaw: ParentProcessId alone can refer to an unrelated older process after PID reuse. Real PowerShell regressions fail against ef826582 by selecting that older process and pass after correction, both with a live and an exited root launcher. The tree-stop API now takes the owned Popen object and reads its creation time through GetProcessTimes on its retained Windows handle. Tree traversal rejects children older than their parent, and each target handle’s creation identity must still match the selected process before termination. Updater and shell callers pass their owned process object. This fixes the demonstrated selection flaw without claiming it conclusively caused the tag-run failure. Native Windows validation is still required.

Smoke diagnostics are printed before attempting child cleanup; the local release-index server is shut down and joined even if cleanup raises. This preserves the primary updater log and avoids secondary socket-server shutdown noise. Existing errors remain fatal. [Microsoft documents ParentProcessId reuse and the CreationDate check](https://learn.microsoft.com/en-us/windows/win32/cimwin32prov/win32-process).

Local validation: 1,496 Python tests passed with real PowerShell enabled; both startup sanity gates passed. The PID-reuse regressions failed against the exact previous commit before passing with this change.

### Linux PowerShell fixture identity correction

Run 34887017802 at 89361930 stopped in the Ubuntu build unit suite: the live-process fixture queried StartTime in two separate PowerShell/.NET hosts, producing a false identity mismatch on Linux. The fixture now obtains its expected start time inside the same PowerShell host that checks and stops the disposable process. Native Windows still exercises GetProcessTimes on the retained process handle; production identity validation is unchanged. All 1,496 local tests and both startup sanity gates passed with real PowerShell enabled. Docker validation was not run; the user requested proceeding without Docker. Linux confirmation remains the next CI build.


## Opt-in prompt regressions

See [evals/README.md](../../evals/README.md) for exporting input/output pairs,
constructing fixed scenarios, and explicitly evaluating current production prompts
and context builders. Live cases default to five trials and four concurrent requests. Prefix-grouped
scheduling primes each shared prefix with a scored call before overlap; trials
within each case remain sequential. Reports include actual cached-token usage, outcomes
and errors. Incorrect answers exit 1; provider/judge errors exit 2. Compare saved
before/after reports with unchanged scenarios and expectations. Output cases use
an explicitly configured Instructor judge. Ordinary test commands never run this
live suite.

Since the tool-using agent replaced up-front routing (2026-10), whole agent runs are
tested with `python -m evals agent` over `evals/agent-cases/` (177 cases: 168
migrated routing-era cases, 3 combined ones, 3 summaries of notes chosen by a
category the notes don't spell out, and 3 requests phrased as questions), on Luna at Low thinking only.
Each run checks required and forbidden tool calls, the default tool order, whether
a Yes/No was asked, and a judged answer. `test_agent_evals.py` covers the runner
with a scripted model. The routing and help results below describe the earlier
design and are kept as history.

`test_agent_history.py` exercises the real OpenAI SDK/Instructor against a simulated
HTTP provider, covering retry pairs, multi-turn retention, session isolation,
partial/cancelled output, and the authenticated no-cache endpoint.
`test_prompt_regressions.py` checks expectation matching, independent repetitions,
judge criteria, propagation of current prompts/builders/catalogs/schemas, failure
exit status, export-to-case drafts,
comparison, and skill instruction lifetime without provider calls.
`browser-ai-history-regressions.mjs` checks the authenticated empty-history endpoint
and the export button's downloaded JSON for a simulated multi-turn history, and that
the chat header shows only Clear, settings and close, the eye, ⇩ and ☷ too while Show AI
Developer Tools is on, and only the three again once it is off (the suites run as
production, so no $; 2026-12-06). It is
included in full smoke and selectable via `BROWSER_TEST_SUITE=ai-history`.

Web output coverage includes a 30-item Hacker News list-page fixture and a direct
article control. The list case requires a useful summary with at least eight
distinct destination-link citations and checks every specifically named story
against its exact `page_link` token. The article case requires body claims to cite
the opened article instead of an incidental outgoing link. Both cases build through
the current production skill, final prompt, context builder, and evidence catalog.
The 2026-09-24 candidate scored 5/5 on each live case; the focused deterministic
web/prompt/eval suite passed 208 tests with no skips.

Complete-scope summary coverage adds current-production `summary_batch` and
`summary_final` contexts. The synthetic garden case checks that the structured
batch selects supporting note IDs from its supplied evidence, and that final
synthesis preserves both fixed findings, cites their original note IDs, and
describes only the complete supplied scope. Runtime tests separately enforce
application-owned root coverage, unlimited total
batches with four active requests at most while the provider's limits are unknown, progress as a
percentage that starts above zero, counts a responding batch as half, follows each model's saved timing and
cannot stall on a wrong estimate, one correction request for structural-placeholder citations with a
classified failure after that, out-of-order completion with canonical
synthesis order, citations to the permitted selected-note tree (and rejection when
that note is unavailable), worker cancellation when the stream closes, recursive
reduction, cancellation, and atomic failure. `ai_chat_summary_progress.test.mjs`
behaviorally checks that the progress panel sits before the streaming answer (without
ever moving it).


2026-09-17 prompt-suite validation: **1,517 Python tests passed, 7 skipped**;
**728 JavaScript tests passed**; startup checks passed across **410 Python** and
**183 JS/JSX** files. The focused export browser check passed in **Chrome 131** and
**Firefox 155.0.1** on macOS. Provider capture tests use real SDK/Instructor code
with a simulated HTTP transport; no paid live regressions were run. Windows UI
and real-model accuracy have not been measured by these checks.


The live suite/fixtures and ordinary tests remain repository-only: wheel package
selection includes `app*`, and `MANIFEST.in` prunes `evals/` and `tests/` from the
source distribution. `scripts/check_distribution.py` rejects either tree in both
artifact formats. Runtime history capture/export still ships with the app.

`evals/cases/actions/` adds 24 entirely synthetic routing cases (eight for each
current route), about 210 KB total. Both baseline and candidate configurations
validate without model calls. The initial live Luna run scored 218/240 correct,
15 incorrect, and 7 validation errors. A keyword-based intent override caused
those validation errors; that override and its prompt signal have since been
removed. Case expectations remain unchanged; see the suite README. This collection
does not import personal history exports or query the live note database.


2026-09-17 removal of intent heuristics: the saved-note keyword validator, injected
routing signal, phrase-based system instruction, and legacy rationale-text action
override were removed. Instructor still validates structured actions; execution
still enforces permissions, scope, and tool limits. Synthetic conversations and
expected actions were not changed. Both the removal-only run and the final prompt
run scored **240/240 correct, zero incorrect, zero errors** with `gpt-5.6-luna`,
thinking off, 24 cases × 10 repetitions. This is a sample, not a guarantee of
future accuracy. The measured results describe the then-current prompts; v2 cases now rebuild current production requests.
The original run was 218/240 correct, 15 incorrect, and 7 validation errors.
Full local reports: `/tmp/metalist-luna-synthetic-live-20260917/`,
`/tmp/metalist-luna-no-keyword-routing-20260917/`, and
`/tmp/metalist-luna-no-keyword-candidate-20260917/` (includes `RESULTS.md`).
Final candidate estimated cost: $0.02515422. Ordinary validation passed **1,524
Python tests, 7 skipped**, **728 JavaScript tests**, and both startup gates;
focused prompt/fixture checks also passed after updating the final prompt.


## MetaList help and menu regression coverage

The help route has ten packaged skills and 54 allowed menu destinations. Only
selected skills enter the second model call. The normal deterministic suite checks
transient instruction lifetime, overrides, schema validation, real runtime and
SDK/Instructor history, session-bound/single-use API acknowledgments, disconnect
cleanup and browser timeouts. JS tests cover every destination, scope changes,
modals, cancellation, visibility and no execution of highlighted commands.

`MetaListHelpResponse` validates balanced CommonMark backtick and tilde fences
before a help answer can reach the browser. The deterministic regression reproduces
the reported equal-length nested Mermaid failure and accepts a longer outer fence.
The live `help-output-diagram-code-fences` case builds the current production help
prompt and formatting skill, then checks both factual accuracy and fence structure.
With the copyable four-backtick outer-fence contract, Luna passed **5/5** live runs
with zero provider errors on September 27, 2026. The other two cases whose requests
load the formatting skill also ran five times; the final affected set passed
**15/15** with zero provider errors. An earlier **14/15** run is preserved in the
results record: it caught a false claim that Mermaid source shared Excalidraw's
AI-visibility limitation, which the skill and source documentation now disambiguate.

`BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=agent-help npm run test:browser` uses a disposable namespace.
It opens all 54 targets, rejects stale scope, closes/reopens settings with deferred
responses, and runs a simulated chat stream through the real controller and
acknowledgment client. It never submits operations or calls OpenAI. This caught
and fixed asynchronous modal lifecycle bugs and a missing acknowledgment URL.

Final local validation: **1,611 Python tests passed, 7 skipped**, **789 JavaScript
tests passed**. Startup gates passed 413 Python and 184 JS/JSX files. All 54 menu
destinations plus chat acknowledgment/lifecycle checks passed **Chrome 131** and
**Firefox 155.0.1**, on macOS. Windows and Safari UI were not exercised. Wheel and
sdist checks verified 457 runtime files, packaged help registry/catalog imports,
and absence of `evals/` and `tests/`. This is not release-matrix validation.

Live Luna tests were explicitly run **five times per case**, which is also the CLI
default. Initial help: **480/495 (96.97%)**, 15
incorrect, zero errors. Four revised help checks: **20/20**, reported separately.
Existing routing: raw **105/120**; two overly restrictive topic expectations were
corrected after reviewing skill content, and rescoring the same outputs gives
**115/120 (95.83%)**. Five quoted-command responses still skip product-help lookup.
Output-judge limitations and individual scores are preserved in
`evals/cases/help/RESULTS.md`. None of these scores override LLM actions with
keywords, imply a universal 100% threshold, or count repeated trials as new cases.

Password-login follow-up: the initial focused help browser run covered only
passwordless startup and missed the separate `Auth.handleLogin` initialization.
That path omitted the required `openMenu` callback and blocked opening an encrypted
workspace. A new disposable password-login step reproduced the reported fatal
error before the fix. Both startup paths now supply the callback; unit checks
exercise forwarding from each entrypoint. The expanded password-login plus all
54 menu checks pass in Chrome 131 and Firefox 155.0.1; all 791 JS tests and the JS
startup gate pass. No Python logic changed for this correction.


Encryption-help correction: the exact reported question failed the new coverage
criteria **0/5** with the frozen incomplete skill and scored **5/5** after expanding
the on-demand privacy reference from the code/schema inventory and security docs.
Five output cases and one route case were added (105 help cases total). Those six
plus the existing cloud-privacy output case scored **35/35**, five fresh Luna
attempts each, zero errors. Output cases use explicit LLM-as-judge criteria; the
route case uses structured expectations. All 97 focused deterministic tests and
the wheel/sdist resource checks passed. Full paths, costs and per-case results
are in `evals/cases/help/RESULTS.md`. Restart the server to reload packaged skills.

Final feature validation after the composer fix: all **795 JavaScript tests** and
both startup gates passed. The expanded Chrome/Firefox help suite also checks
repeated composer clicks before and after closing an agent-opened password
generator. Pointer release, cancellation and blur consume the height snapshot;
the strict state checks remain enabled. The user confirmed manual testing before
the feature commit.


## Selective LLM prompt regressions

For prompt or skill changes, use `python -m evals run ... --changed-since <report>`
with all candidate case paths. Every request is rebuilt from current production
code; only changed/new cases are sent to the model, five times by default. A skill
edit affects only cases actually loading that skill. Shared prompt/schema/builder
changes select their affected cases automatically. Dry-run first to inspect the
selection without API calls. Partial reports preserve unchanged historical results
and their source paths; historical failures retain failing exit codes. The new
report can serve as the next baseline. Use a full run for execution/provider
changes outside prepared requests. See `evals/README.md` for commands and limits.
