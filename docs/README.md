# Documentation Index

## Start Here
- Project overview: `docs/AI-SUMMARY.md`
- Repo README: `README.md`

## Design
- Differential view (diff/snapshot payload): `docs/design/differential-view-protocol.md`
- Several views on one vault at once (browser tabs, the phone): each signed in with its own place in the shared search contexts, changes from the others live, one editor per root note, one AI conversation live in every view: `docs/design/multi-view-editing.md`
- In-memory store + read guard: `docs/design/in_memory_store.md`
- Ontology (long-term reference): `docs/design/ontology.md`
- Ontology rules (implemented v1 DSL): `docs/design/ontology-rules-v1.md`

## UI
- Keyboard + mouse controls: `docs/ui/controls.md`
- Phone (a touch screen under 640 px: read-only view and capture): `docs/ui/phone.md`; what is left: `docs/future-plans/phone-later.md`
- Login screen, loading progress and Session locked page: `docs/ui/login-screen.md`; the MetaList mark, its icons and usage rules: `brand/README.md`
- UUID note/file references (`![[UUID]]`, `[[UUID]]`): `docs/ui/references.md`
- External HTML paste sanitization: `docs/ui/paste-sanitization.md`
- Note content meta-tag formatting: `docs/ui/content-formatting.md`
- Skins (the Ye Olde Scrypte theme, and how to contribute one): `docs/ui/skins.md`
- Search query syntax (verifier): `docs/ui/search-syntax.md`
- Search semantics (server behavior): `docs/ui/search-semantics.md`
- Tag bar grammar (tags/comments/wrappers): `docs/ui/tag-bar.md`
- Reminders: `docs/ui/reminders.md`
- Password Audit (weak, reused, old and, opt-in, leaked passwords; each replaced one at a time; its reminder): `docs/ui/password-audit.md`; its leak check: `docs/security/README.md`, Outbound Leak Checks
- AI chat: `docs/ui/ai-chat.md` (long chats: summaries of earlier turns and the history meter, its Long chats section); AI providers (OpenAI, Anthropic, Google): `docs/design/ai-providers.md`
- Modal architecture pattern, dialog and menu conventions, errors and status (error dialogs, messages under a field, the check): `docs/ui/modals.md`
- Floating messages (news, errors, the connection card) and Recent Messages: `docs/ui/floating-messages.md`
- Client state-handling philosophy: `docs/ui/state-handling.md`

## Security
- Auth + encryption design/notes: `docs/security/README.md`

- [Recovery runbook](security/recovery.md)
- [Supply-chain controls and audit](security/supply-chain.md)

## Testing
- [Mandatory refactor compatibility and automated release gates](testing/compatibility-gates.md)
- Current testing status: `docs/testing/harness.md`
- [CI reliability, automatic suite ordering and 30-day failure history](testing/harness.md#ci-reliability)
- What to try before the next release, by hand: `docs/testing/before-release.md`
- Self-hosting, community-supported (one short page, no packaging; why: `ready-to-build/deployment-profiles.md`, "Self-hosting is community-only"): `docs/self-hosting.md`

- [Current implementation/test/doc map](testing/coverage-map.md)

## Diagrams
- Mermaid sources: `docs/diagrams/` (`.md` files with Mermaid blocks, or one diagram per `.mmd` file, rendered under its own name)
- Render to PNG: `npm run render-diagrams` (outputs to `docs/diagrams/png/`)

## Project Tracking
- Known bugs: `docs/BUGS.md`
- Refactor notes: `docs/REFACTORS.md`
- TODO list: `docs/TODO.md`
- Future plan (jumping inside audio and video, left for later): `docs/future-plans/media-jump-playback.md`
- Future plan (galleries: `@gallery` shows a note's and its descendants' pictures as a grid, PDF first pages): `docs/future-plans/gallery.md`
- Future plan (scale testing, parts 4 to 7): `docs/future-plans/scale-testing.md`
- Future plan, after the first release (emoji site icons, which Linux arm64 and so the hosted service do not draw): `docs/future-plans/emoji-site-icons-on-arm.md`
- One owner for the search contexts and what followed, all six ideas built by 2026-11-25 (the server owns the contexts, simulation tests, checks before merging, turns, the suites' idle fact, click and key decisions in tested modules); still a proposal: more logic that could move to the server: `docs/future-plans/one-writer-refactoring.md`
- Future option (several kept AI conversations to choose from, as chatbots' web versions have): `docs/future-plans/ai-conversations.md`
- Future UI plan (toolbar): `docs/future-plans/PLAN.toolbar.md`
- Future plan, built on MetaList's side (hosted MetaList: downloading your own copy, the backup reminder, and `metalist-pack-snapshot` for an account whose vault doesn't run): `docs/future-plans/hosted-own-copy.md`
- Future plan (AI providers, what is left: evals for Claude and Gemini, the demo vault, hosted questions): `docs/future-plans/ai-providers-remaining.md`
- Future plan, after launch (local models: a localhost model server for MetaList on one's own computer, marked untested): `docs/future-plans/local-models.md`
- Future plan (sharing notes as HTML, with ontology fragments, recipes and no code plugins; knowledge packs, provenance, updates and sharing by QR): `docs/future-plans/html-note-sharing.md`
- Built 2026-12-07 (MetaList to MetaList through the HTML export: hidden data, tag rules, recognising the file, the import's choices; Import's Exported file card): `docs/design/metalist-html-exchange.md`
- Future plan (Obsidian import and export, aliases and image widths mapped both ways): `docs/future-plans/obsidian-import-export.md`; scheduled for launch in `docs/ready-to-build/import-export-launch.md`, with every Obsidian feature mapped into MetaList in `docs/ready-to-build/obsidian-mapping.md`
- Planned, not scheduled (the same tag more than once in a note): `docs/future-plans/same-tag-twice.md`
- Built, and kept since 2026-11-27 (it began as an experiment; virtual folders: a tag ending in `/` is a folder, shown as a tree in the left margin, which the folders tab shows or hides; the import's folder tags get the slash): `docs/design/virtual-folders.md`; files and folders dropped from the desktop (built 2026-11-02, resuming an interrupted upload not yet): `docs/design/desktop-drops-into-folders.md`
- Built 2026-11-27 (the Markdown export: standard Markdown in one ordered document, with a walkthrough of its choices and a preview beside each): `docs/design/markdown-export.md`
- Built 2026-11-11, in the Markdown export since 2026-11-27 (links that open a search, `[[search:…]]`; Rename tag renames saved searches too): `docs/design/search-links.md`, described in `docs/ui/references.md`; built 2026-11-11: a folder tag in the search includes the folders below it, and the folder is search text, not a chip: `docs/design/folder-tags-in-search.md`
- Built 2026-11-11, with the virtual folders experiment it changes (the folders tab only shows or hides the tree, no folder contexts as a kind; several folders in a search add results; a folder implies its parent folders, rules included): `docs/design/folders-tab-and-multiple-folders.md`
- Ready to build (the AI reads the whole view, files included, in batches when it must; a warning before very large requests): `docs/ready-to-build/ai-reads-whole-view.md`
- Built 2026-11-27 (how much text a conversation has sent, under the chat header): `docs/ui/ai-chat.md`, "How much text a chat has sent"
- Built 2026-11-13 but for the phone (following a reference opens a reference page with back and forward arrows, not a search context): `docs/design/reference-cards.md`, described in `docs/ui/references.md`
- Built (a prefix folder for every import, so a whole import is one folder): `docs/design/import-prefix-folder.md`
- Built 2026-11-28 (the phone as the desktop app on a smaller screen: it edits, with search contexts, the folders and the AI chat each on a screen of its own): `docs/design/phone-same-app.md`, and what it does in `docs/ui/phone.md`
- Built 2026-11-29, developer version (a Logseq graph as an import source: each page and journal day a note, each block a note under it, properties as tags, references and embeds as MetaList's): `docs/design/logseq-import.md`
- Built but for two hosted leftovers, now in `docs/future-plans/resumable-uploads.md` (importing a folder of any files, with a size check and file-type checklist; previews for code, PDF, RTF/.docx, HTML, audio and video): `docs/design/folder-import-and-file-previews.md`
- Ready to build, replacing that note's preview notes (files shown, not copied: kept text for every file with text, a viewer with Open and Download, audio and video players, dropped `.md`/`.txt` asked about, Convert to Note): `docs/ready-to-build/files-shown-not-copied.md`
- Built 2026-11-27 (a link dragged from a browser becomes a note holding it, on the column, a tree folder or into an edited note): `docs/ui/paste-sanitization.md`, "A link dropped from a browser"
- Built 2026-11-02, checked with Firefox's export only (browser bookmarks as an import source: one note per website address, its title linked, folders as folder tags, dated when bookmarked; a dropped export asks Import or Keep as File): `docs/design/bookmark-import.md`
- Future plan (charts of super-tag values, embedded like diagrams): `docs/future-plans/charts.md`
- Being designed, nothing built (a decision model, such as OpenAI's Decisions API, for choosing tags and for choosing which notes the AI reads, with speed estimates): `docs/future-plans/decision-model.md`
- File storage (one encrypted file per stored item, with a catalog; files of any size): `docs/design/file-storage.md`
- Future plan, after streaming (uploads in pieces that resume after a dropped connection): `docs/future-plans/resumable-uploads.md`
- Moved 2026-11-29 to the hosted service's repository (free hosted accounts granted by the operator; `metalist-hosted`, `docs/plans/free-accounts.md`); a pointer and what MetaList keeps: `docs/future-plans/free-accounts.md`
- Future plan (hosted account states: trial, active, cancelled, lapsed and read-only, closed, deleted; read-only mode is built, §3.1): `docs/future-plans/hosted-account-states.md`
- Future plan, before hosted (the browser derives the vault key from the password and sends only the key; the password never leaves the device): `docs/future-plans/browser-derives-vault-key.md`
- Future plan (backups to S3-compatible storage, uploaded by MetaList itself; manual or automatic): `docs/future-plans/backups-s3.md`
- Built on MetaList's side (nothing shown as Saved is ever lost: the autosave, the save when the page is hidden, the close warning, change IDs and revisions; on the hosted service, commits that wait for storage, the snapshots for its uploader, the snapshot at a stop, and a restarting vault shown as a lost connection; the hosted service's own tests are still to run): `docs/ready-to-build/commit-and-shutdown-protocol.md`
- Ready to build (error reports: on a red overlay or on demand (Report a Problem…), a redacted record of the inputs that led to it, detailed enough to replay as a failing browser test; one plain log of safe records after login too; on each slow request, how busy the computer was (§6a, not built); the unreadable encrypted log files, which would have hit the 512 MB start-up wall around 2026-12-01, were dropped 2026-11-11): `docs/ready-to-build/error-reports.md`
- Ready to do (an audit of everything that only grows, on disk and in the databases: each gets a bound, an owner that enforces it, and a test): `docs/ready-to-build/unbounded-growth-audit.md`
- Future plan (model-checking the save, backup, lock and linked-list protocols with TLA+, with Hypothesis stateful tests on the real code): `docs/future-plans/model-checking-protocols.md`
- Future plan (user-named styles, `@style=name`, a safe subset of CSS): `docs/future-plans/user-styles.md`
- Being worked out, don't build yet (a bookmarklet that copies a page's title, address and selection for pasting into MetaList): `docs/future-plans/web-clipper.md`
- Tried and rejected (dragging a note to any level by the note released on; needs a different control system): `docs/future-plans/drag-across-levels.md`
- Future plan (a hover card on the Referenced by badge listing the referring notes): `docs/future-plans/referenced-by-hover-card.md`
- Future plan (an embedded email drawn as its card in exports and prints, not as its file card): `docs/future-plans/email-in-exports.md`
- Agreed designs ready to build, not started: `docs/ready-to-build/` (deployment profiles (personal, self-hosted, hosted) and hardening self-hosted for the internet: `deployment-profiles.md`; Obsidian and Logseq imports with an import report, and the export as one ordered document in standard Markdown or HTML, for launch: `import-export-launch.md`; every Obsidian feature mapped into MetaList: `obsidian-mapping.md`; post-quantum key exchange for connections, measured, with the warning and install docs still to build: `post-quantum-key-exchange.md`)
- Incoming design notes, processed into the folders above as soon as they are seen: `inbox/` at the top of the repo, never committed (see AGENTS.md, "Design Inbox")

## Clients
- Electron packaging notes (planning doc): `docs/clients/electron.md`
