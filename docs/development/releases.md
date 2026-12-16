# Releasing MetaList

MetaList releases use the local Rich driver in `scripts/release.py`. The driver
does not call an LLM and does not ask a sequence of release questions. Supplying
the version on the command line authorizes that one release attempt.

Prepare the release on a feature branch, including the version change in
`app/version.py` and its notes as a `## Changes in X.Y.Z` section at the top of
`CHANGELOG.md` (then `.venv/bin/python scripts/sync_release_notes_help.py`). Use focused checks while developing. After review and human
testing, push the branch and check it on GitHub (`.venv/bin/python scripts/check_branch.py`,
both workflows on the branch's commit; since 2026-11-18, AGENTS.md "Check Before Merging"), so a
red run never reaches `main`. Then merge it to `main` and push `main`; that push's run is the
release's evidence.
The automatic **Publish to PyPI** main workflow must pass for that exact commit.
Then run:

```bash
.venv/bin/python scripts/release.py 0.10.0
```

The command requires a clean `main` checkout exactly synchronized with
`origin/main`, the requested version in `app/version.py`, and GitHub credentials
available through `GITHUB_TOKEN` or the configured git credential helper. It:

1. waits for the exact main commit's complete release matrix (18 successes and a skipped publish job);
2. requires Python 3.14 on Windows, macOS, and Linux (x64 and arm64), including all
   browser smoke and soak checks. macOS runs Python plus packaging and updates
   on one machine and JavaScript, sanity, type checks and browsers on another.
   Both machines consume the same verified build.
   A job GitHub never started (cancelled with no runner and no step, when no
   machine was free) has no result: the driver reruns it, up to three times, and
   accepts the rerun only when every job it ran again had never started. A job
   that ran and failed is never rerun; it needs a fix in a new commit;
3. creates and pushes the annotated version tag only after that matrix passes;
4. waits for the tag's publication-only GitHub Trusted Publishing job; that job
   independently checks the exact main run's 19 conclusions and downloads its
   tested distribution artifact, without repeating the matrix;
5. downloads the same main-run wheel and source distribution and compares their
   SHA-256 hashes with the public PyPI files, once PyPI lists both (it lists
   each file as its upload lands; 0.26.0's first answer held the wheel alone).
   A file that is not one of the two stops the release at once; and
6. waits for PyPI's install index to show the version, read exactly as pip
   reads it (the JSON simple index, requested with pip's own `Accept` header;
   PyPI caches the HTML and JSON indexes separately, and waiting on the HTML page
   let 0.15.0's install run before pip could see the release), then installs it in a
   new temporary environment, checks its
   dependencies and version, and exercises real HTTP/HTTPS startup outside the
   source checkout.

Requests to GitHub's API that fail on GitHub's side (a 5xx, a dropped connection)
are asked again with growing pauses before the release stops (0.25.0 stopped three
times on such blips). Failures stop the release immediately. The driver never reruns a failed workflow,
changes the source version, commits, merges, or moves an existing tag. If it is
interrupted after pushing a correct tag, run the same command again; it recognizes
the tag at the exact commit and resumes monitoring and verification. A tag that
points anywhere else is a hard failure.

The final installed-package output is saved under ignored
`logs/releases/`. A successful command prints the exact commit, GitHub workflow,
PyPI page, and log path.
