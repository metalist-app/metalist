# Agent Operating Protocol

## Startup Checklist
At the start of EVERY conversation/context:
1. **Check if `docs/AI-SUMMARY.md` exists** – If it does, read it immediately to understand the project. If neither the `docs/` directory nor the summary file exist, ask: "No docs/AI-SUMMARY.md found. Would you like me to create one with SUMMARIZE to help me better understand your project?"
2. **Check PLAN.md** – If PLAN.md exists, ask whether to use it as-is or replace it. If it doesn’t exist, do nothing unless the user explicitly invokes PLAN.
3. **Empty `inbox/`** – If notes are sitting in it, process every one (see "Design Inbox" below) before other work, so the inbox is empty when you report on it. Tell the user what you filed where and which questions are open. An empty inbox needs no mention; ignore OS files such as `.DS_Store` (delete them).
4. **Last night's browser run** – `gh run list --workflow "Browser suites" --event schedule --limit 1`. If it failed, investigate and fix it first. Follow [Investigating CI failures](#investigating-ci-failures) below. Check whether a later commit already fixed the failure and verify its result before changing code. A green run needs no mention.

Each action below follows a structured workflow with clear steps and success criteria.

---

## Action Catalogue
This document defines standardized workflows triggered by action commands in ALL CAPS. The commands fall into two groups:

### Development Actions
- **PLAN:** Create or refresh the working plan for the current feature.
  - Draft a comprehensive plan tailored to the feature request.
  - If PLAN.md exists, replace its contents; otherwise create it.
  - Present the plan and obtain explicit user approval before proceeding.
  - Once approved, immediately request permission to run the COMMIT CHECKPOINT workflow so the plan is preserved in version control.
  - Use PLAN.md to guide the work until the feature is complete. On COMMIT FEATURE, remove PLAN.md as part of that workflow.
  - Do not create PLAN.md automatically when handling FEATURE unless the user asks for PLAN.
- **FEATURE:** Implement a new feature with proper git branching and testing.
- **BUG:** Fix a bug (missing/incorrect behavior) using a failing test first, then code changes, then passing tests.
- **CODE REVIEW:** Systematic code quality review against established principles.
- **SECURITY REVIEW:** Check for security vulnerabilities and best practices.
- **DOCS REVIEW:** Verify documentation accuracy and completeness.
- **BRAINSTORM:** Discuss design decisions, without proposing specific code changes.
- **SUMMARIZE:** Create/update `docs/AI-SUMMARY.md` with compact project documentation.

### Git Actions
- **COMMIT CHECKPOINT** – Save progress on current feature branch.
- **COMMIT FEATURE** – Complete feature and merge to main. Remove PLAN.md as part of this process.
- **COMMIT** – Ask for clarification between checkpoint vs feature.
- **ROLLBACK** or **REVERT** – Undo all uncommitted changes on current branch.

## Environment Notes
- **Python 3.14 only.** Use 3.14 for development, packaging, type checks, Docker and every workflow. Keep `.python-version`, `pyproject.toml` (`>=3.14,<3.15`), the source startup guard, lockfile, hash exports and release checks aligned. An older installation needs a one-time reinstall as described in README.md. Never broaden the supported versions without an explicit decision.
- All Python work happens inside the `.venv` virtual environment; activate it (e.g. `source .venv/bin/activate`) or call `.venv/bin/python` directly when running tooling or scripts.
- Before writing, fixing, refactoring or reviewing code, read the matching ShockHarness skill in .claude/skills/<name>/SKILL.md (write-compliant-code, fix-violations, refactor-complexity, pre-commit-review, verification-integrity, async-lifecycle, property-contracts, adopt-shockharness). After a ShockHarness upgrade, refresh them with `shockharness skills update --agent claude`.

## Design Inbox (`inbox/`)

The maintainer drops design and feature notes from planning work outside this repo into `inbox/` at the top of the repo (git ignores it), named `YYYY-MM-DD-topic.md`. Every file there is unfinished work: not yet built, not yet written into this repo's permanent docs, or both. The inbox is meant to be empty, and nothing should exist only in it.

An empty inbox is the sign that every note has been looked at and dealt with. So looking at the inbox means processing it, in the same session, until it is empty; a summary of a note is not processing it. Building what a note describes is separate work that can come later, once the note has a home.

- The notes are written without looking at the code. Read "build X" as "check whether X exists; build only what is missing", and check every code reference in a note before relying on it.
- To process a note, give it a home by what it is:
  - **Ready to build** (agreed, not built yet): move it to `docs/ready-to-build/`. Delete it from there when the feature is built, in the same change as the feature, once its content is in the permanent docs.
  - **Agreed but not scheduled**: move it to `docs/future-plans/`.
  - **Already built**, or small enough to build now: build what is missing and fold the note into the permanent docs.
- Wherever it goes, fold its content into the right permanent docs (`docs/design/`, `docs/ui/`, `docs/AI-SUMMARY.md`, `docs/README.md` and so on) in the repo's own style: at least a pointer from where the topic already lives to the note's new home. Remove the inbox file in the same change.
- Record in the filed note what you found while checking it: wrong code references, conflicts with the code or docs, decisions still open. Then ask the maintainer about those instead of guessing; an open question does not keep a note in the inbox.
- Never treat a note as already built because it was filed.

## CRITICAL: Read the Relevant Docs and Code Before Every Judgement

Decided 2026-11-27, after an agent asked the maintainer how paying customers would get MetaList (already decided in `docs/ready-to-build/deployment-profiles.md` and `docs/future-plans/hosted-account-states.md`) and filed the bookmark import as built without trying a second import (which silently duplicated every bookmark).

- Before any recommendation, question to the maintainer, order of work, filing of a note, or claim that something is built or works: open and read the docs (`docs/README.md`'s index, `docs/design/`, `docs/ready-to-build/`, `docs/future-plans/`, `docs/ui/`) and the code it concerns. Never answer from memory or from a summary of earlier in the session: a summary points at files, it does not replace them.
- Ask the maintainer only what the docs leave open, and quote the doc that leaves it open.
- End every such message with a line naming what was read for it, for example: *Read: `deployment-profiles.md` §1–3, `wizard/import-wizard-steps.js` (folder step).* A missing or irrelevant Read line means the judgement is a guess.

## Tie each TLA+ rule to production code and tests

When adding or changing a model or a protocol it describes, keep a mapping alongside the spec. Update it in the same change. For each named invariant and temporal property:

- State the guarantee, its assumptions and bounds, and which component owns each assumption. Mark proposed or unimplemented behavior explicitly.
- Name the production file and function or resource that enforces the rule. For a shared protocol, identify what each side must guarantee.
- Link the specific regression test or drill assertion that exercises the rule. Add a test against the implementation wherever feasible. If coverage is partial or missing, record the untested sequence and what would verify it.
- Report TLC results separately from implementation test results. A passing model alone cannot establish that production code follows it.

See [Model-checking the protocols](docs/future-plans/model-checking-protocols.md).

## CRITICAL: Never Work in a Git Worktree

Work only in the repository's main checkout (`/Users/thomaslahore/Desktop/MetaList3`), never in a git worktree. The user tries every change in their own running MetaList, which serves the main checkout's files live; a worktree hides the change from them until it is copied or merged.

- Never create or use a worktree: no `git worktree add`, no `EnterWorktree`, no agent or session started with worktree isolation (`use_worktree: true`, `isolation: "worktree"`). Sessions you start run in the main checkout.
- Feature branches live in the main checkout (`git switch -c feature/...` there).
- If you find yourself in a worktree (a path under `.claude/worktrees/`), stop before changing anything and tell the user, so they can start the session from the main checkout.

## CRITICAL: Backup Immutability

Existing backup files are immutable recovery artifacts.

- MetaList and agents may create a new backup, read/validate a backup, restore from a backup, or delete backups only through the explicitly authorized retention/delete or namespace-deletion workflow.
- Safety backups have one retention path of their own (approved 2026-11-08): `backup_service.trim_safety_backups_for_database` keeps a vault's newest 3 in its internal `backups` folder, after the newest backup passes the same check as a restore, and only once the upgrade at unlock has succeeded, a vault with no password has upgraded at start (`trim_safety_backups_once_vault_is_current`, approved 2026-11-11), or the updated MetaList has restarted. It deletes only through `delete_oldest_backups_in_directory`, and nothing else may trim that folder.
- **NEVER rewrite, replace, rename, repackage, migrate, chmod, touch, or otherwise modify an existing backup file.** This applies to internal namespace backups and user-configured folders such as Downloads.
- Database migrations operate only on the live database. Login/startup migrations must never enumerate or transform historical backups.
- Restore must leave every source archive and legacy sidecar byte-for-byte unchanged. Old database versions migrate only after installation as the live database: immediately for plaintext databases or after unlock for encrypted databases.
- A requested backup conversion must create a distinct new file with exclusive creation and retain the original unchanged.
- Backup creation must fail if its destination already exists; overwrite-capable archive modes and `os.replace`/rename-style publication are forbidden. The one approved publication (2026-10-29) is a hard link: write `<name>.partial` with exclusive create, fsync, `os.link` it to the final name (fails if it exists), then remove the `.partial` through `delete_partial_archives`, the only function besides the retention workflow that may delete, and only `.partial` files.
- The hosted service's snapshot area (`METALIST_SNAPSHOT_DIR`) has one deletion of its own (approved 2026-12-02): `snapshot_area.delete_unfinished_snapshot_folders` removes, at a start that serves the vault, a snapshot folder a stop left with no `manifest.json`. A finished snapshot, a request file and anything not named as a snapshot is are never removed, and `BKP001` refuses any other deletion in the files that handle snapshots (`app/db/snapshot_area.py`, `app/services/hosted_snapshot.py`).
- `BKP001` startup-sanity findings cannot be suppressed. Do not weaken or bypass this gate.

## CRITICAL: Database Schema Changes Require a Version Bump

Any change to the persistent schema of the notes database **or its sibling `*.files.db`** (a new table, a new or removed column, a changed constraint) must bump `CURRENT_DATABASE_VERSION` in `app/db/version.py` and register a matching step in `app/db/migrations.py`. This applies even to purely additive changes, and even when `initialize_schema`/`initialize_file_schema` already adds the new pieces idempotently on open. Precedents: 4→5 (OpenAI credential columns), 5→6 (proposed tags), 8→9 (retiring the files-database `sounds` table), 9→10 (file revisions and diagram previews).

- The migration step must be idempotent. It must accept a database that on-open schema helpers have already partly or fully upgraded, and it must verify the final shape.
- Update `app/encryption_audit.py` in the same change. Key the expected schema on the database version: older versions may lack the new pieces or already have them; from the new version on, they are required. Classify every new column as an encrypted payload (with a `_PayloadSpec`) or as readable structural metadata. Add the new version to `_MIGRATION_DEFERRED_PLAINTEXT_FIELDS_BY_DATABASE_VERSION`.
- Why: the startup encryption audit fails closed on unknown tables and columns. Without a version bump, an older MetaList opening the database reports a confusing audit failure instead of "database version N is newer than supported", and the audit cannot tell an unmigrated database from a half-migrated one.
- Tests must cover: migrating a database from the previous version (each step is tested from the one before it, so a restored older backup is covered step by step), and the audit accepting both the previous version and the new one. MetaList has two live databases, both upgraded on install, so the step needs no test for databases at other versions or half-upgraded ones; it must still be written to accept a database that on-open schema helpers already upgraded.
- Document readable structural metadata in `docs/security/README.md`.

## CRITICAL: ModeManager owns client decisions

Before changing state in the UI, read [State handling](docs/ui/state-handling.md#modemanager-architecture), `mode-manager/mode-context.js` and the actions that use that state. In December 2026 a refresh kept an unsaved draft but wrote a newer revision to its DOM element. The next save silently overwrote another view's work.

- **Name the owner and the rule it must preserve.** In the change description identify who writes each new piece of state, what must change together and when it is cleared. If two actions need a value to decide whether to edit, save, discard, navigate or accept a reply, give ModeManager a single operation that enforces that decision. Use `ModeContext` for the active note and editing pass. Keep persisted data and cross-view authority on the server.
- **Keep one source of truth.** `ApplicationState` provides checked storage. Registering a second copy there still creates two writers. Never read or write private ModeContext fields from a caller. Never use a DOM attribute, CSS class, module variable or browser storage as a second record of a draft's revision, saved tags, dirty flag, editing pass or pending save. A service can own presentation resources such as elements, observers and animations. Read actual text, tags and selection at the input boundary, including changes without an input event.
- **Apply related changes together.** Use `actionSaveNote` or `actionSaveNoteOnIdle` for the active editor. Both go through `ModeContext.beginEditorSave`. Never fetch a fresh revision to authorize a draft. Keeping the draft keeps its saved tags and revision. Only adopting a server copy or acknowledging the matching request can advance that base. Apply the same rules in the list and floating windows.
- **Check identity across waits.** Use `CommandGate` for command ordering. Before applying an answer or cleanup, check the note, editing pass and pending request it belongs to. A user can leave and reopen the same note. An old answer must never clear newer typing, advance its revision or close the new editor. Release pending work on failure and propagate the error.
- **Prove the rule.** Exercise the real ModeContext with controlled event order, including a retained draft, replacement, failure and late reply after reopen. For DOM changes also run the affected browser suites. Run `.venv/bin/python -m pytest -q tests/unit/test_startup_js_sanity.py tests/unit/test_exception_enforcement.py` and `npm test`. JS006–JS008 enforce state ownership and the editor entry points. Fix violations at the writer. Do not bypass a gate by renaming a field, adding another store or widening the allowed callers.

## CRITICAL: On-screen Behavior Follows the Interaction Principles

What MetaList does on screen after an action (scrolling, editing, dragging, collapsing, highlighting, layout) is derived from `docs/ui/interaction-principles.md`, not decided case by case. In short: keep the user's point of attention still; only the user's action changes the screen; if something would leave sight, move it the minimum distance back; deliberate choices persist and the user's work stays visible; never highlight the results of the user's own actions.

Before changing any such behavior:

1. Name the principle the change follows.
2. List every case it touches (for example dragging up and down, short and tall notes, landing in view, behind the search controls, past the window edge) with the expected result. Get the user's agreement on that list before changing code.
3. Write a test per case that checks exact positions, with no loose tolerances that would let the reported problem pass. Run the tests for cases that work today against the unchanged code first, so a regression fails a test instead of reaching the user.
4. Change one behavior at a time, and let the user try it before stacking the next change.

Never answer an unwanted behavior with "you can turn it off": fix the behavior.

## Git Permissions Policy

### CRITICAL: Test All Platforms Before a PyPI Release Tag

- Before creating or pushing any PyPI release tag (including `v*` tags), the **exact commit being tagged** must have a successful full distribution build, clean package installation, dependency check, and installed-application startup test on **Windows, macOS, and Linux**, on **Python 3.14**.
- Verify the built wheel and source distribution contain required runtime resources. Run startup tests outside the source checkout so source files cannot hide packaging omissions.
- Use the successful release-validation workflow runs for that exact commit as evidence (MetaList: `Publish to PyPI` and `Browser suites`). Pending, skipped, canceled, failed, or unavailable platform results block release tagging; a local test run or a successful older commit is insufficient.
- If code, dependencies, packaging, or release configuration changes after validation, rerun the full matrix for the new commit before tagging. Do not create the tag first and rely on its subsequent workflow to discover failures.
- The publishing job must also require every platform check to pass and must publish the same distribution artifacts that were tested. Manual dispatch must not bypass these checks.
- A tag workflow must reuse the exact successful main-run distribution artifact after independently checking all required main-job conclusions and artifact provenance. It must not rebuild the distribution or rerun the cross-platform matrix on the tag. The release driver must verify the published PyPI files against that main-run artifact and perform a clean public install.
- This gate does not authorize git tagging, pushing, or publishing; existing user-permission requirements still apply.

### CRITICAL: Check Before Merging; Main's Push Is the Release Evidence

Decided 2026-11-18, replacing "the full matrix runs once, on main": the push of 0.31.0 carried about thirty commits GitHub had never run, and went red in two browser suites the changes had not touched (`edit-previews` in Firefox, `theme-fade` in Chrome). Only the suites a change "touched" had been run, here and in Docker.

- **A feature branch is checked on GitHub before it merges.** COMMIT FEATURE pushes the branch and runs both workflows on it (`.venv/bin/python scripts/check_branch.py`: "Publish to PyPI" and "Browser suites", publishing nothing). By default it runs the **fast Linux branch tier** (`scope=branch`: Linux Python 3.14, JS unit + CI tests, startup sanity, mypy, supply chain, ShockHarness gate, the installed package's startup check in Chrome and Firefox (since 2026-12-24), and the browser suites touched by the branch once in Chrome and Firefox via `changed-browser-suites.mjs --mode branch` / `core` on shared app changes, plus `scale` when scale/AI fixtures change). Pass `--full` when multi-OS checks or 5× repeats are needed before merging (or `--repeat` for 5× repeats on Linux). Both workflows must pass for the branch's exact commit before the merge; `check_branch.py` automatically reruns up to three times any job GitHub never gave a machine. A push to `main` always runs the full multi-OS release matrix and full browser suites.
- A push to `main` is still the sole release-candidate matrix run; a manual run, on `main` or a branch, cannot replace that push run as release evidence. Do not duplicate the matrix locally, or share a canceling concurrency group across event types.
- After review and the required human testing, merge and push `main`. Treat its exact-commit matrix as the release gate. Never create a PyPI release tag until every required main job passes and the tested distribution artifact is available.
- If main validation fails, preserve the logs/artifacts, identify the cause, fix it in a new commit, and validate that new commit on main. Never rerun a failed job merely to obtain green status; a rerun may confirm a diagnosis but does not erase the original failure. A job GitHub never started (cancelled with no runner and no step, as when macOS runners are short) has no result and is not a failure: the release driver reruns such jobs, up to three times, and both release gates accept a rerun only when every job it ran again had never started.
- A tag push checks the successful exact-commit main run and publishes its tested artifact without rerunning the matrix. Do not add a second full matrix on tags.

### CRITICAL: Main Stays Green

Agreed 2026-11-15, after GitHub's "Browser suites" run had been red since 2026-11-04 while 0.26 to 0.30 shipped: the release gate ("Publish to PyPI") runs only a browser smoke, and a run already red hides every new failure behind it. Reaching a release found about sixteen tests left behind by intended changes, a Puppeteer version that differed between this Mac and GitHub for eleven days, and six real bugs, one of them erasing typing.

- **Both workflows count.** Main is green only when the exact commit's "Publish to PyPI" and "Browser suites" runs both pass. Never create a PyPI release tag while that commit's "Browser suites" run is red, pending or missing, as for "Publish to PyPI" above. `scripts/release.py` waits for both runs, and the tag's own check (`scripts/resolve_release_validation.py`) refuses to publish without both.
- **Red is fixed next.** Follow [Investigating CI failures](#investigating-ci-failures) immediately. Nothing else merges into `main` until it is green again. Never rerun a failed job to get green.
- **Whoever pushes reads the result.** After every push to `main`, run `.venv/bin/python scripts/check_branch.py --watch-main <full-pushed-sha>` to follow both push workflows through completion. It can request another attempt only for jobs that never got a machine. Use `gh run watch` for live step details. Report what failed, why, and the fix.
- **GitHub before merging.** GitHub runs the browser suites on Linux, whose fonts, Puppeteer and npm differ from this Mac's, and on slower machines. COMMIT FEATURE runs the fast Linux branch check by default (`.venv/bin/python scripts/check_branch.py`) or the full cross-platform matrix and 5× repeats (`--full`) before merging ("Check Before Merging" above). Docker stays for reproducing a GitHub failure the way GitHub runs it: `scripts/linux-ci/run-suites.sh <browser> --shard <i>/10`, or `scripts/linux-ci/run-suites.sh chrome <suites>` (Docker Desktop must be running).
- **Tooling is pinned and checked.** The browser driver is pinned exactly; `tests/unit/browser_driver_pin.test.mjs` and `scripts/browser-driver-pin.mjs` fail when this checkout, the lockfile or the release checks disagree. Install with `npm ci`, never with an unpinned `npm install`.

### CRITICAL: Always Ask Before Git Operations
**NEVER perform ANY git operations that modify the repository without explicit user permission.** When the user approves a modifying git command, execute it once using the shell tool with `with_escalated_permissions=true` so the harness shows the Proposed Command dialog for confirmation. If the user already granted permission for that specific command, run it—do not re-ask repeatedly.

#### Operations That REQUIRE Permission:
- `git add` – Staging files
- `git commit` – Creating commits
- `git push` – Pushing to remote
- `git pull` – Pulling from remote (can cause merges)
- `git merge` – Merging branches
- `git rebase` – Rebasing branches
- `git reset` – Resetting commits/changes
- `git checkout -b` – Creating new branches
- `git branch -d` – Deleting branches
- `git stash` – Stashing changes
- ANY operation that changes repository state

#### Operations That DON'T Need Permission:
- `git status` – Checking status
- `git log` – Viewing history
- `git diff` – Viewing differences
- `git branch` – Listing branches
- `git remote -v` – Viewing remotes
- ANY read-only operation

#### How to Ask:
Before performing any modifying git operation, ask: "Would you like me to [specific git operation]?" Example: "Would you like me to stage these files with git add?"

#### Exception:
The FEATURE, BUG, COMMIT CHECKPOINT, COMMIT FEATURE, and ROLLBACK/REVERT workflows have implicit permission for their defined git operations when explicitly invoked by the user.

---

## Git Workflow

### FEATURE
If the user says:

FEATURE: I would like to ... (description goes here)

Follow these steps:
1. Check if there are uncommitted changes in git and warn the user if so.
2. If everything is checked in, propose the branch creation command. Branch names must follow `feature/<meaningful-branch-name>`. Run the approved command with escalation once permission is granted.
3. Before starting implementation, inspect the `docs/` directory (create it if the project needs one) and review any Markdown files that relate to the feature so context is fresh. Organize with subfolders when that clarifies scope. If a potentially relevant doc is missing, flag it to the user (including suggested renames) before proceeding.
4. Interactively implement the feature as usual, keeping track of which docs must be updated.

The user can then test the changes and iterate as necessary.

### BUG
If the user says:

BUG: I want to ... (problem description, steps to reproduce, expected vs actual)

Follow these steps:
1. Confirm reproduction steps, expected outcome, and the current failure (ask for missing info, logs, and environment details).
2. If the user invoked BUG from `main`, treat it like FEATURE: check for uncommitted changes, then propose creating a `feature/<meaningful-branch-name>` branch and run the approved command with escalation once permission is granted. If BUG is invoked from an existing feature branch, continue on that branch.
3. Identify the test framework already in the repo (e.g. pytest, unittest, cypress, playwright). If none exists, suggest installing one (and explain why) before changing production code.
4. Write a minimal test that matches the reported steps and expected behavior. Verify the test fails against current code for the right reason before making production code changes.
5. Implement the smallest fix that makes the test pass. Follow fail-fast/loud rules; use asserts to document invariants where appropriate.
6. Run the relevant tests until they pass.
7. Propose a ShockHarness rule (see below).

### Every Bug Suggests a ShockHarness Rule
Whenever you run into a bug (reported, found in testing, or met in passing), hypothesize a ShockHarness rule that, had it existed, would have caught it before it shipped. A rule is better than a heuristic: say what code shape it matches, why that shape causes the bug, and roughly how often it would fire falsely. A heuristic is the fallback when no precise rule fits. Tell the user the proposal along with the fix, so it can go to the ShockHarness project.

### PLAN
If the user says `PLAN:` (optionally followed by context):
1. Review the current feature goals and write PLAN.md (create or replace) with a structured plan specific to the feature.
2. Present the finished plan to the user for approval. Do not continue until approval is received.
3. After approval, immediately run the COMMIT CHECKPOINT workflow (with user permission for the required git commands) so PLAN.md is preserved.
4. Reference PLAN.md throughout the feature work. On COMMIT FEATURE, delete PLAN.md as part of the process after merging and before reporting completion.

### Early Look: Changes the User Sees
For a change to what the user sees (agreed 2026-10-27), look at it yourself, then give the user an early look, before the full test set or any suite. The user decides what is right and wants to be in the loop early, not handed something polished in a wrong direction. Your own check catches obvious breakage (a blank panel, a broken layout, a dead button); it never replaces the user's look. Changes the user does not see (server-only, storage, sync) keep the usual flow.

1. **Acceptance checks first.** Before the code, write short, concrete statements of what the user should see, from the note or the request ("the header 'State' stays on one line", "the menu follows the dark theme"), in `PLAN.md` or the reply. Written after looking, tests lock in what the code does, not what it should do.
2. **Write the code.**
3. **Check it yourself** in a throwaway MetaList (its own data folder and ports, never the user's vault or port 8443; `npm run throwaway` starts one at `http://127.0.0.1:8600` filled with sample notes, and Ctrl-C deletes it), in a real browser: each acceptance check with a screenshot, and the edges (a narrow window, dark theme, a collapsed note, long content, phone width).
4. **Early look.** Hand it to the user with each acceptance check (pass or fail, with its screenshot), what you fixed on the way, and what you could not judge (timing, scrolling feel, focus and keyboard flow, a real phone): say so, never claim it. Before the early look: only the quick checks that the app starts and the page loads; no full test set, no suites, no checkpoint. Don't polish first: getting the early look quickly matters more than arriving complete.
5. **Iterate.** Each problem you or the user find becomes a failing test first, then the fix, as in BUG.
6. **Once the user confirms the direction,** write the remaining tests, checkpoint as below (quick suites only), and run the full suites only where they are already required (COMMIT FEATURE, before a push).

On-screen behavior that moves things still follows "On-screen Behavior Follows the Interaction Principles" above: its cases are agreed before the code.

### Testing and Commits

#### Windows Line Endings
Windows CI runners check out with `core.autocrlf=true`, which rewrites LF to CRLF in text files. Local runs on macOS or Linux never see this, so a test that hashes, compares or byte-reads committed files can pass locally and fail only on Windows. This happened with 0.10.0: vendored bundle checksums mismatched on Windows.

- Before pushing a change that adds or alters such a test, or adds files whose exact bytes matter, run the Python unit suite in a Windows-style clone: `git -c core.autocrlf=true clone --branch <branch> . /tmp/metalist-crlf`. Then run `python -m pytest -q tests/unit` inside it. The clone contains only committed files, so commit first or copy the changed files in.
- Files whose bytes are pinned or reviewed belong under a `-text` rule in `.gitattributes` (as `app/static/js/vendor/**` is), so every platform checks out identical bytes. Do not make a test tolerate line-ending differences instead.

#### If Testing Fails
A problem found when the user tries a change (at the early look or later) is expected: iterate, as in "Early Look" above, with a failing test first and then the fix. Offer `git reset --hard HEAD` only when the user says the whole approach is wrong, and ask before running it.

#### If Testing Succeeds
If the code works, suggest committing. There are two types:

**COMMIT CHECKPOINT**
- We aren't done with the feature yet.
- But we've made visible progress we want to capture.
- Commit to the feature branch but stay on it.
- Don't merge to main yet.
- we should always run pytest before each checkpoint
- A checkpoint runs only the quick unit suites (pytest, and the JS unit tests when JS changed), then commits right away. Do NOT run the full browser smoke, the separate clean CI environment or the ShockHarness diff for a checkpoint: they take about 15 minutes and hold up the user, who usually has more to change.
- **Then push the branch and check it on GitHub, in the background** (decided 2026-12-08): `git push` and `.venv/bin/python scripts/check_branch.py` (fast Linux branch tier by default), run in the background, with no waiting by the user. Also run `shockharness check` on the files the checkpoint changed (seconds; GitHub runs the full gate too, since 2026-12-08). A red result is the next work, fixed on the branch in a new commit while the change is fresh; never rerun a failed job to get green (a job that never got a runner may be rerun).

**COMMIT FEATURE**
- The entire feature has been tested by the user and is working as expected.
- Update any relevant Markdown in `docs/` to reflect the feature. If the right document does not exist yet, ask the user whether to create a new one (and create `docs/` or subfolders when necessary). Suggest renames to keep docs organized when appropriate.
- Remove PLAN.md as part of this workflow.
- Run the quick full checks once, here (not at checkpoints), after committing to the feature branch: `.venv/bin/python scripts/full_checks.py --no-browser` (about 2 minutes). It runs at once the Python unit and CI suites (`tests/unit`, `tests/ci`) on Python 3.14 in the development environment, in a clean CI environment and in a Windows-style clone, the JS unit/CI tests, the type check, the supply-chain check, the dependency audit (the advisories the release audit checks), the startup sanity gates and the ShockHarness gate against `main`, and prints one line per check (logs in `logs/checks/`). Do not hand-pick browser suites to run here first (decided 2026-11-21): `scripts/changed-browser-suites.mjs` selects the affected suites (and `--mode branch` falls back to `core` on shared app changes), and a suite written or changed for the feature is still run here while it is being written (`BROWSER_TEST_BROWSER=chrome BROWSER_TEST_SUITE=<suite> npm run test:browser`). Fix any failure before going on.
- Commit the changes to the feature branch.
- Push the feature branch and check it on GitHub (decided 2026-11-18, "Check Before Merging"): `git push -u origin <branch>`, then `.venv/bin/python scripts/check_branch.py` (or `--full` when multi-OS / 5× repeat coverage is needed before merging). Both workflows must pass. Fix a failure on the branch in a new commit, push, and check again; never rerun a failed job to get green.
- Merge the branch into main.
- Delete the feature branch, here and on GitHub (`git push origin --delete <branch>`).

**Before pushing main**
- Merging into `main` stays on this machine until `main` is pushed (by the user, or by Claude when the user asks), and that push starts the full Windows/macOS/Linux CI matrix and the browser suites.
- Do not run the whole browser suite locally before a push (decided 2026-10-28: running it here and again on GitHub was redundant). The push runs the GitHub checks, and "Main Stays Green" above says what follows: both runs are read to the end, and a red one is fixed next. `npm run test:browser:all` stays available for an explicit request.
- Never push `main` without the user asking (see "git" below). The feature branch's push in COMMIT FEATURE is part of that workflow.

**COMMIT** (without qualifier)
- If the user just says COMMIT, ask for clarification:
  - "Is this a checkpoint (partial progress) or is the feature complete?"

### Rollback/Revert
If the user says `ROLLBACK` or `REVERT`, undo all the uncommitted changes made on that branch.

---

# Code Review Workflow

If the user says:

CODE REVIEW: (optional specific focus area)

Follow these steps:
1. Scan all Python files in the current directory and subdirectories.
2. Apply the code review principles listed below.
3. Report findings with file:line references.
4. Suggest specific fixes for each issue found.

## Code Review Principles

### CRITICAL VIOLATIONS (Must Fix)
- **Bad exception handling** – try/except blocks that hide internal logic bugs
- **Imports not at top** – All imports must be at file top (except rare circular import cases)
- **Default fallbacks** – `if not x: x = "default"` patterns hide bugs
- **Soft error handling** – Warning logs instead of crashes for internal errors

### QUALITY VIOLATIONS (Should Fix)
- **Overly long functions** – Functions >50 lines need justification
- **Deep nesting** – More than 3 levels of if/for/while nesting
- **Missing early exits** – Functions that don't exit early on error conditions
- **Low assertion density** – Should have *at least* 5% of LOC as assertions/validations
- **Ambiguous naming** – Variables/functions with unclear purpose or scope
- **Unnecessary side effects** – Functions that modify state when they could return values

### SIDE EFFECT VIOLATIONS
Flag functions that have side effects when they could be pure:

Bad (unnecessary side effects):
```python
def calculate_tax(order):
    order.tax_amount = order.subtotal * 0.08  # Modifies input
    order.total = order.subtotal + order.tax_amount

def process_items(items):
    for item in items:
        item.processed = True  # Modifies input list items
```

Good (side-effect free):
```python
def calculate_tax(subtotal: float) -> float:
    return subtotal * 0.08

def calculate_total(subtotal: float, tax: float) -> float:
    return subtotal + tax

def mark_items_processed(items: List[Item]) -> List[Item]:
    return [item.copy(processed=True) for item in items]
```

**Acceptable side effects:**
- Database operations
- File I/O operations
- API calls
- Logging (when necessary)
- Cache updates

### AMBIGUOUS NAMING EXAMPLES
Bad names to flag:
- `data`, `info`, `result`, `temp`, `obj`, `item`, `thing`
- `process()`, `handle()`, `manage()`, `do_something()`
- Single letters (except loop counters `i`, `j`, `k`)
- Abbreviations without context (`usr`, `req`, `resp` without clear domain)
- Boolean variables not starting with `is_`, `has_`, `can_`, `should_`

Good naming patterns:
- `user_account`, `api_response`, `validation_errors`
- `calculate_tax()`, `send_email()`, `parse_json_config()`
- `is_authenticated`, `has_permission`, `can_delete`

### REVIEW OUTPUT FORMAT
```
FILE: path/to/file.py
  CRITICAL: Line 45 - Exception handling without re-raise
  QUALITY: Line 23 - Function 'process_data' is 78 lines long
  QUALITY: Line 67 - 4 levels of nesting in loop
  QUALITY: Line 12 - Ambiguous variable name 'data' - what kind of data?
  QUALITY: Line 89 - Function 'handle()' - handle what specifically?
  QUALITY: Line 156 - Function modifies input parameter instead of returning new value
```

# Security Review Workflow

If the user says:

SECURITY REVIEW: (optional specific focus area)

Follow these steps:
1. Scan all code files for security vulnerabilities.
2. Check configuration files and environment setup.
3. Review API endpoints and authentication logic.
4. Report findings with severity levels and file:line references.

## Security Review Principles

### CRITICAL VULNERABILITIES (Fix Immediately)
- **Hardcoded secrets** – API keys, passwords, tokens in source code
- **SQL injection** – Unparameterized queries, string concatenation
- **Authentication bypasses** – Missing auth checks, weak session handling
- **Command injection** – Unescaped user input in system calls
- **Path traversal** – User-controlled file paths without validation

### HIGH RISK (Fix Soon)
- **Exposed debug endpoints** – Debug routes in production
- **Weak input validation** – Missing sanitization, oversized inputs
- **Information disclosure** – Stack traces, detailed error messages to users
- **Missing HTTPS enforcement** – HTTP endpoints for sensitive data
- **Weak password policies** – No complexity requirements, short lengths

### MEDIUM RISK (Should Fix)
- **Missing rate limiting** – No protection against abuse
- **Weak CORS policies** – Overly permissive cross-origin settings
- **Insufficient logging** – Security events not tracked
- **Default configurations** – Unchanged default passwords, settings

### SECURITY OUTPUT FORMAT
```
FILE: path/to/file.py
  CRITICAL: Line 23 - Hardcoded API key in source code
  HIGH: Line 67 - SQL query built with string concatenation
  MEDIUM: Line 145 - No rate limiting on login endpoint
```

# Documentation Review Workflow

If the user says:

DOCS REVIEW: (optional specific focus area)

Follow these steps:
1. Check that setup instructions actually work.
2. Verify API documentation matches current code.
3. Identify missing or outdated documentation.
4. Test code examples in documentation.

## Documentation Review Principles

### CRITICAL ISSUES (Fix Immediately)
- **Broken setup instructions** – Steps that don't work for new developers
- **Outdated API docs** – Endpoints, parameters, responses that don't match code
- **Missing critical docs** – No README, deployment guide, or development setup
- **Dead links** – Broken internal/external links

### QUALITY ISSUES (Should Fix)
- **Missing code examples** – Complex APIs without usage examples
- **Unclear explanations** – Technical concepts without context
- **Missing troubleshooting** – No common issues section
- **Outdated screenshots** – UI images that don't match current interface
- **No changelog** – Changes not documented for users
- **Missing API examples** – Endpoints without request/response samples

### DOCS OUTPUT FORMAT
```
FILE: README.md
  CRITICAL: Setup step 3 fails - missing dependency installation
  QUALITY: Line 45 - Code example uses deprecated API

FILE: api_docs.md
  CRITICAL: POST /users endpoint no longer accepts 'role' parameter
  QUALITY: Missing example for error responses
```

# Summarize Workflow

If the user says:

SUMMARIZE

Follow these steps:
1. Check if `docs/AI-SUMMARY.md` exists (create `docs/` first if missing).
2. If it doesn't exist, ask: "docs/AI-SUMMARY.md not found. Would you like me to create one?"
3. Analyze the entire codebase structure and files.
4. Create or update `docs/AI-SUMMARY.md` with the most compact yet comprehensive overview.
5. Focus on what an LLM needs to quickly understand the project.

## docs/AI-SUMMARY.md Structure
```
# AI-SUMMARY

## Project: [Name]
[One sentence description]

## Architecture
- `/src`: [purpose]
- `/api`: [purpose]
- Entry: `main.py` - [what it does]

## Design
- Pattern: [name] for [purpose]
- State: [how managed]
- Error handling: [approach]

## Workflows
- Feature X: `file.py:function()` → `other.py:process()` → result
- API flow: request → [processing] → response

## Setup
```bash
pip install -r requirements.txt
python main.py
```

## Quick Ref
- Config: `config.py` - all settings
- Main logic: `core.py:main_function()`
- Add feature: modify `handlers.py`
```

## Summarization Principles

### EXTREME CONCISENESS
- Use bullet points over paragraphs
- Abbreviate when clear
- Skip obvious details
- Focus on non-intuitive aspects

### LLM-OPTIMIZED
- Structure for rapid comprehension
- Emphasize relationships and connections
- Include file paths for navigation
- Highlight gotchas and exceptions

### MAINTENANCE
- Update existing `docs/AI-SUMMARY.md` if it exists
- Preserve useful existing content
- Add new discoveries
- Remove outdated information

---

## Execution Philosophy

FAIL FAST AND LOUD: Whether you're running scripts, services, or tests, failures must surface immediately and noisily. Avoid graceful degradation or silent fallbacks—let the process crash with a clear error so issues can be identified and fixed quickly.

### CRITICAL: NO SOFT FAILURES - AGENTS READ THIS

Claude: You have a persistent anti-pattern where you add "helpful" error handling that masks bugs:
- try/except blocks that log warnings instead of crashing **for internal logic errors**
- Fallback values like `if not x: x = "default"`
- "This shouldn't happen" comments with graceful degradation
- Warning logs instead of raising exceptions **for programming errors**

#### WHEN TRY/EXCEPT IS OKAY:
**External system interactions** (these are NOT bugs, they're expected failures):
```python
# Good - external API can legitimately fail
try:
    response = requests.get(api_url, timeout=5)
    response.raise_for_status()
except requests.Timeout:
    # Retry logic is appropriate here
    return retry_api_call(api_url)
except requests.RequestException as e:
    # Log and re-raise or handle appropriately
    logger.error(f"API call failed: {e}")
    raise

# Good - user input can be invalid
try:
    user_age = int(user_input)
except ValueError:
    raise ValidationError("Age must be a number")

# Good - file operations can fail
try:
    with open(config_file) as f:
        config = json.load(f)
except FileNotFoundError:
    raise ConfigError(f"Config file {config_file} not found")
```

**MetaList: rejected user input.** Input that fails validation (e.g. a search that does not parse) raises `InputRejected` (`app/services/input_errors.py`). It is an expected failure, not a defect: the server answers it as a polite `400` (`{"detail", "inputRejected": true}`, `app/main.py`), the browser shows it as a calm banner (`ServerInputRejectedError`, `error-overlay.js`) instead of the fatal red overlay, and the startup sanity checker allows a `try` whose handlers catch only `InputRejected` to handle it without re-raising. Write the message for the user and say how to fix the input. Every other exception still fails fast and loud.

#### WHEN TRY/EXCEPT IS BAD:
**Internal logic errors** (these ARE bugs that should crash immediately):
```python
# Bad - hiding programming errors
try:
    result = my_calculation(data)
    return result.total_amount  # If this fails, it's a bug!
except AttributeError:
    logger.warning("Calculation failed, using 0")  # WRONG!
    return 0  # This hides the real bug

# Bad - masking type errors
try:
    return process_user_data(user_dict["email"])
except KeyError:
    return process_user_data("default@example.com")  # WRONG!
```

THE RULE IS SIMPLE:
- **External failures** (network, file I/O, user input, database) → Handle appropriately with try/except
- **Internal logic errors** (AttributeError, KeyError in your own code, None checks) → CRASH IMMEDIATELY
- If you think "this shouldn't happen" → CRASH IMMEDIATELY
- If you want to add a fallback for YOUR code → CRASH IMMEDIATELY instead

Error handling is for external systems. Internal errors are bugs that need fixing.

## CRITICAL: NO OPTIONAL FIELDS

Claude: ALMOST NEVER use Optional[T] fields in request/response models. Use required fields instead.

Optional fields allow silent failures - if the field is missing, it becomes None and causes mysterious bugs later. Required fields make FastAPI crash immediately with 422 validation errors at the API boundary.

BEFORE using Optional[T], you MUST:
1. Ask for explicit human approval
2. Explain WHY you think Optional is appropriate for this specific case
3. Get confirmation before proceeding

Default assumption: If a field might be missing, that's a BUG that should crash immediately, not be handled gracefully with Optional.

### Assertions
- Use `assert` aggressively inside internal business logic to document invariants and catch bugs early. Target the ~5% assertion density guideline from the code review section and prefer explicit asserts over silent corrective logic.

---

# Code Style Requirements

## Import Organization
ALL imports must be at the top of Python files. Never put imports inside functions or methods unless there is an exceptional technical reason (like avoiding circular imports).

Bad:
```python
def my_function():
    import os  # WRONG
    return os.getcwd()
```

Good:
```python
import os

def my_function():
    return os.getcwd()
```

If this finds any soft error handling, FIX IT IMMEDIATELY before proceeding.
DO NOT continue with other tasks until all error handling is removed.

---

# Testing Philosophy

## CRITICAL: Cross-Platform Regression Coverage Must Be Symmetric

When reporting pytest results, keep “not applicable” separate from skipped and passed. Use the terminal summary’s platform breakdown. PowerShell is optional on a developer Mac and required in GitHub Actions. Investigate ordinary skips separately. Never classify a failure or a missing CI prerequisite as a platform exclusion.

Use exactly two macOS runners per full validation. One runs Python tests, a clean wheel install and the real update. The other runs JavaScript, both startup gates, mypy, Chrome and Firefox smoke and soak. Keep the checks tied to the shared workflow steps, use a new environment for each wheel install and retain separate diagnostics. Both release gates must require both Mac jobs. Check workflow changes with `tests/ci` and the full GitHub branch tier before merging.

Core product behavior must receive the same regression coverage on every supported operating system. For MetaList, Windows, macOS, and Linux must each run the complete Python unit suite and installed-package/update validation on **Python 3.14**. Each operating system must also run the complete JavaScript unit suite and both startup sanity gates once.

- A single-OS unit run plus narrower cross-platform smoke tests is not equivalent and is forbidden as release coverage.
- Installed-package, updater, persistence, encryption, authentication, hydration, and startup checks must exercise the same core behavior on all supported operating systems. Do not assume code is platform-independent merely because it usually runs above an abstraction layer.
- Platform-specific tests are additive. Windows Edge, PowerShell, process-control, installer, and other OS-specific checks must supplement the shared suite, never replace any part of it.
- Browser-visible core workflows must run the same blocking scenarios in real Chrome and Firefox on Windows, macOS, and Linux. Platform browsers such as Edge are additive and cannot substitute for Chrome or Firefox on any operating system.
- When a test cannot run unchanged on every supported OS, document the concrete platform constraint, preserve equivalent assertions elsewhere, and add the platform-specific coverage needed to test the real behavior. Do not silently skip or weaken assertions.
- Every required OS/Python leg must pass for the exact candidate commit. A passing result on another OS, Python version, earlier commit, or narrower smoke path cannot stand in for a missing or failed leg.
- When changing CI, compare the tests and gates executed by each matrix leg. Any asymmetry must be intentional, documented, and limited to genuinely platform-specific additions.

## Browser suite scheduling

Use the [daily priorities](docs/testing/harness.md#ci-reliability) only to reorder suites **within an already selected slice**. Preserve the normal order when history is unavailable, the measured suite's solo run and all release gates. Keep fail-fast limited to feature branch checks. A failed branch slice must stay red. Its queued suites and cancelled siblings are unobserved, never passes or evidence of a runner shortage. Main and nightly runs must complete all suites and rounds after a test failure.

## Investigating CI failures

1. **Start with the failed job.** Preserve its log and artifacts. In **Actions → CI reliability**, open the report matching the source workflow, run ID and attempt. If the report is missing or still running, continue with the source logs. The original workflows decide whether a change passes.
2. **Establish what ran.** Only a cancelled job with no runner ID, no runner name and no steps qualifies for the existing no-runner retry. Keep interrupted jobs, failed test steps and other failed checks separate. A failed test step alone cannot tell you whether the app or the test is wrong. Never rerun a failure just to get green.
3. **Compare like with like.** For the same suite, browser and OS within one run, a pass and a failure mean mixed results. Call a failure consistent only after at least two executions all failed. Report a lone failure separately and flag any missing results.
4. **Use the [30-day CI history](docs/testing/harness.md#ci-reliability)** to find previous occurrences and prioritize recurring problems after the current red run. Rank by affected runs so a single setup failure across many jobs counts once. Check how many executions were observed before comparing failure rates.
5. **Reproduce the failing order of events before fixing it.** For example, hold the first response while more input arrives, then release it. Show the failure on unchanged code, fix the responsible layer and verify the same sequence passes. Keep the original assertions. If reproduction is still elusive, record the evidence and what remains uncertain. A passing local run alone does not establish a fix.

## JavaScript unit tests control time

- Await the operation, event or request that proves the expected state. Use a promise the test can resolve to control when a reply arrives. Never use a fixed sleep to guess when asynchronous work has finished.
- When testing a debounce, retry or timeout, use Node's mock timers (`t.mock.timers.enable({ apis: ['setTimeout'] })` and `t.mock.timers.tick(ms)`). Let the code that schedules a timer run before advancing the clock. Keep real elapsed time for tests that actually measure it.
- In the [search suggestions test](tests/unit/search_suggestions_one_request_at_a_time.test.mjs), the first reply schedules another debounce. The test lets the reply's promise chain finish, advances the mock clock and checks that only the latest text was requested. Increasing the old 120 ms sleep would have left the race in place.

## CRITICAL: Browser Tests Wait for a Fact, Never for a Time

Decided 2026-12-08, after one release took a day of red GitHub runs: each run failed a different check that had read the page a moment too early on GitHub's slower machines (a fixed 120 ms pause, a click while the wizard was still sliding, a read right after an answer was sent). The method was written only in `docs/testing/harness.md`, and nothing enforced it.

- **After any action, a browser test waits for what it checks to be true:** `waitForAppFinished(page)`, an element or text appearing, an animation having ended, a request having arrived, or `pollUntil` (`scripts/browser-waits.mjs`) asking for a condition until a deadline. Never `setTimeout`, a `pause(ms)` or any fixed wait in its place.
- **Check the target before a mouse click.** Prefer a selector when only the element matters. For a precise click, bring the target into view, let scrolling finish, then measure and verify the point hits the intended element. A reload can restore a different scroll position. Review the browser workflow's click warnings from `scripts/check_browser_clicks.py`.
- **A fixed time only where the time is the point:** holding a key or a press, timing a gesture, or showing that nothing happens within a stated time. Written as `holdFor(ms, why)`, saying why.
- **Enforced:** ShockHarness's SLEEP001 is an error for the browser suites (`.shockharness.toml`), so a new fixed wait fails the check where it is written. Never suppress it to get a test through; use `pollUntil` or `holdFor`.
- **Slow-machine mode before a checkpoint:** a browser suite written or changed is run once in Chrome with `BROWSER_TEST_CPU_SLOWDOWN=4` (`scripts/browser-cpu-slowdown.mjs`: every page four times slower, as GitHub's runners can be) and must pass. A test that reads the page too early fails here, then. It caught the phone bug of 2026-12-08 in the code as it was before the fix, every time, where full speed passed.
- **Targeted on branches, repeated nightly and on request:** the default branch check (`scripts/check_branch.py`) runs the touched suites (`scripts/changed-browser-suites.mjs --mode branch`) once in Chrome and Firefox; `--repeat` or `--full` runs the suites the branch touched (`scripts/changed-browser-suites.mjs`) five more times in each browser. Any failure blocks the merge.
- **Five times every night:** "Browser suites" runs every suite five times over at 09:00 UTC. A failed night is the next session's first work (Startup Checklist).
- **For a failure seen only on GitHub**, follow [Investigating CI failures](#investigating-ci-failures). Check whether the test read the page too early or the app mishandled a valid sequence, such as a note being drawn again while a menu is open. If the app lost input or showed an error, preserve that failure in a regression test and fix the app.

## CRITICAL: LLM Regression Tests Must Exercise Current Production Prompts

The purpose of LLM regression tests is to detect behavior regressions when prompts change. Every regression run must build requests through current production prompt and context builders, using current system instructions, skills, catalogs, context formatting, and response schemas. Changes to any of these must automatically reach all applicable existing regression cases.

- Keep scenario inputs, conversation history, evidence, and expected behavior fixed. Do not freeze production instructions inside executable fixtures or replay captured prompts as regression coverage.
- Captured requests may remain diagnostic provenance, but must never replace current production request construction during regression runs.
- Do not require manual prompt bindings or fixture refreshes for existing cases to exercise new prompts. Add tests proving production prompt and builder changes reach regression requests.
- Never change expectations merely to make a new prompt pass. Expectation changes require an intentional, separately reviewed change in product requirements.
- Compare saved before/after reports using the same scenarios and expectations. Incorrect behavior must produce a failing exit status; provider errors must also fail and remain in the denominator.
- Distinguish harness/unit validation from live model evaluation. Mocked tests and dry runs do not establish that a new prompt passes LLM regressions.


NEVER commit code that has not been tested by the human. Always wait for user confirmation that changes have been tested and work correctly before committing. If the user asks to commit and hasn't already said something equivalent to "looks great" (meaning testing passed), ask first: "Have you tested these changes?"

Exception: For COMMIT CHECKPOINT or COMMIT FEATURE, if the changes are documentation-only (e.g. Markdown updates in `docs/`, `README.md`, or other doc files), testing is not required. In that case, respond that tests were not run because it was docs-only.

---

# git
Do not run git commands without explicit user permission. Once permission is granted, execute the approved git command(s) using the shell tool so the user gets a Proposed Command confirmation.

NEVER do this: `rm -f .git/index.lock`

NEVER push `main` to github automatically: push it only when the user asks. COMMIT FEATURE pushes its feature branch, to check it on GitHub before the merge ("Check Before Merging"), and deletes that branch there after merging. After a push of `main`, follow GitHub's runs to the end ("Main Stays Green").
