# Dropping files and folders from the desktop

**Status:** Agreed with the maintainer 2026-11-02. **Built 2026-11-02** (below). Two leftovers matter only for a hosted MetaList and are future plans, not open work (the maintainer, 2026-11-27; `docs/future-plans/resumable-uploads.md`, "From the folder import"): a Choose Folder… button that picks a folder from the browser without a drop (built 2026-11-28 for servers: `resumable-uploads.md`), and resuming an interrupted upload. Kept as the design record: the code points here by section. Moved from `docs/ready-to-build/` on 2026-11-27. Builds on the folder tree (`docs/design/virtual-folders.md`), the folder-of-files import (`docs/design/folder-import-and-file-previews.md`), the import prefix folder, and dragging a note into a folder (`drag-note-into-folder`, handed over the same day). Links dragged from a browser join these drops: `docs/ui/paste-sanitization.md, "A link dropped from a browser"` (2026-11-02).

Written from a read-only look at the repo. Check the code references before relying on them.

---

**Built 2026-11-02** (decided with the maintainer the same day, below). Code: `dropped-folders.js` (what a drop holds, reading a dropped folder), `handleDropEvent` and `dropFilesIntoFolder` in `keyboard-events.js`, `virtualFolderAt` / `fileNewNoteInFolder` in `virtual-folders-service.js`, the walkthrough's Copy step in `import-wizard-steps.js`, `app/services/import_uploads.py` with `POST /import/scan-listing`, `/import/uploads`, `/import/uploads/{id}/file` and `/discard`. Tests: `tests/unit/dropped_folders.test.mjs`, `tests/unit/test_import_uploads.py`, `scripts/browser-folder-drop-regressions.mjs` (suite `folder-drops`; a test browser can't fake a dropped folder, so it starts at the walkthrough). Not built: resuming an interrupted upload (point C).

### Decided while building (the maintainer, 2026-11-02)

- **A. The ticked files upload right after the checklist**, into a holding folder in the data directory, outside the vault (the Summary needs their contents). Only the ticked files leave the computer; nothing is in the vault until Import; closing the walkthrough, cancelled or imported, discards the holding folder, and a restart discards any left. Invariant 2 reads: nothing is uploaded before the checklist. The holding folder is encrypted, each file under a random name (built 2026-11-08, `docs/design/file-storage.md` §14). *Decided 2026-11-06:* it will be encrypted and become resumable uploads' store (`docs/design/file-storage.md` §8).
- **B. Files dropped on a tree folder go at the top**, as a drop on the column off any note does, each file its own note, filed in the folder and left closed (decided 2026-11-08: until then a drop made one note holding every dropped file). Images compression can shrink go through Import's Images screen instead (`docs/ui/references.md`). The walkthrough for a dropped folder starts on Source, Any folder chosen, as a dropped bookmarks file's does.
- **C. An interrupted upload starts over** for now; the resume rule (`folder-import-and-file-previews.md`) is a later step, and resuming inside one file is `docs/future-plans/resumable-uploads.md`.
- **D. A dropped folder's notes go after the context's last note** (decided 2026-11-07; before, at its top, where they looked as if they had replaced everything). A single note still goes at the top.
- **E. A dropped folder or bookmarks file ends on what it brought in** (decided 2026-11-09, replacing "you stay in the context" from 2026-11-03 and 2026-11-07; the maintainer: "if I import some stuff, I want at the end of the process to see the stuff"). If the import made a brand-new folder and the tree is showing, that folder is chosen in the same folder context (any context once folder contexts stop being a kind: `folders-tab-and-multiple-folders.md`), opened in the tree, any typed search cleared, from its top. Otherwise (the folder name blanked, added to a folder that already holds notes, or dropped in a plain search with no tree) a new search context opens on the import's tag, as an import from the menu does, and the context dropped in stays as it was. Loose files that go through the walkthrough (Markdown files, images on a tree folder) still stay in their context, the view going to the import's first note (`droppedImportView`, `dropped-import-view.js`; `showDroppedImport`). At the 1,000 search contexts limit none opens: the limit's message, and you stay where you are. An import's tag goes down to the minute, so two imports in the same minute share one search. A drop takes none of the tags of the search it was dropped in (the maintainer, 2026-11-11: bookmarks dropped in the journal search came in as journal entries). Tests: `scripts/browser-folder-drop-regressions.mjs`, `tests/unit/dropped_import_view.test.mjs`.
- The error that started it: a folder dropped anywhere was uploaded as a file and failed with "NetworkError when attempting to fetch resource". A drop is now looked at first (`webkitGetAsEntry`).

## 0. Today (from the code)

- Dropping files on the notes column makes a root note per file holding it, with a preview where its type has one (`keyboard-events.js`, `handleDropEvent`).
- Nothing reads a dropped folder: no `webkitGetAsEntry`, `getAsFileSystemHandle` or `webkitdirectory` in the front end.
- The tree takes drops only of its own folders (`virtual-folders-service.js`, `DRAG_TYPE`).
- The folder-of-files import picks its folder with a dialog on the server's machine, so hosted and self-hosted have no way to choose a folder yet (`folder-import-and-file-previews.md` §4 and its open point on uploading from the browser).

## 1. Files dropped on a folder in the tree

- **The same as a drop on the notes column:** one root note per file, with its preview. **Each new note also gets that folder's tag.**
- **No walkthrough:** a file drop is deliberate and small, as already decided for drops.
- The folder's count updates at once, as for a note dragged into it.
- The per-file size limit applies as for any drop.

## 2. A folder dropped on a folder in the tree

- **It's an import: it opens the import walkthrough on Any folder, already filled in,** as a dropped bookmarks file opens it on Exported file (Browser bookmarks until 2026-12-07).
- **The prefix defaults to the target plus the dropped folder's name:** `Photos` dropped on `Projects/` gives `Projects/Photos/`. Editable as always.
- **The file-type checklist and size check come first:** a desktop folder can hold gigabytes, or a `node_modules`.
- Importing the same folder again follows `importing-again`.

## 3. A folder dropped on the notes column

- The same walkthrough, the prefix set to the folder's name alone (`Photos/`).
- Files dropped on the column are unchanged.

## 4. Hosted gets folder import

- A dropped folder is the browser handing the folder over. The browser lists its files, names and sizes before uploading anything (`DataTransferItem.webkitGetAsEntry`, or `getAsFileSystemHandle` where available), so the checklist and Summary work before anything is sent; then the ticked files upload one by one.
- The same reading can serve a "Choose Folder…" button on hosted (`<input type="file" webkitdirectory>`), so the walkthrough's Folder step works there without a drop.
- *Check* folder drops in Chrome, Safari and Firefox, and how each copes with a very large folder (directory readers return entries in batches).

## 5. Invariants

1. A dropped file never needs the walkthrough, except a browser's bookmarks export, which asks Import Bookmarks or Keep as File first (§8), and images compression can shrink dropped on a folder in the tree (2026-11-08); a dropped folder always goes through it.
2. Nothing from a dropped folder is uploaded before the user has seen the checklist and the Summary.
3. Files dropped on a folder end up in exactly that folder.
4. A drop holding a folder and anything else brings nothing in; a floating message says to drop the folder on its own.

## 6. Done when

1. Files dropped on a tree folder come in as a column drop does, tagged with that folder.
2. A folder dropped on a tree folder or the column opens the walkthrough on Any folder with the right prefix, and imports through it.
3. On hosted, the walkthrough can take its folder from a drop or a browser folder picker.
4. `docs/design/virtual-folders.md` and `folder-import-and-file-previews.md` describe it; tests cover files on a folder, a folder on a folder, a folder on the column, and an empty folder.

## 7. Still open

- ~~Several files and a folder dropped together.~~ Decided: refused (§8).

## 8. Checked against the code (2026-11-02, when filed)

- **§0 holds.** `handleDropEvent` (`keyboard-events.js`) makes the per-file notes; nothing in the front end reads a dropped folder (no `webkitGetAsEntry`, `getAsFileSystemHandle` or `webkitdirectory`); the tree takes only its own folders (`DRAG_TYPE`). The file limit is 100 MiB (`MAX_ATTACHMENT_BYTES`).
- **A dropped folder can't reach today's import on any deployment, the personal one included.** The import reads a folder by its path on the server's machine (`imports.py`, `folderPath`, from `pick_folder`). A browser never gives a page a dropped folder's path, only its files. So §2 and §3 need §4's browser upload (listing, checklist, then the ticked files sent one by one) everywhere, not only on hosted. That is the larger part of this work, and §4 of `folder-import-and-file-previews.md` (with its resume rule) is the same piece.
- **`importing-again` was dropped** the same day: an import only adds (`import-export-launch.md` §5). Importing a dropped folder again brings all of it in again beside the earlier import. (Reversed 2026-11-20: the Summary then asks Keep both or Replace; `import-export-launch.md` §5, "Importing again".)
- **Invariant 1 meets the bookmarks rule.** A browser's bookmarks export dropped alone asks Import Bookmarks or Keep as File wherever it is dropped (`docs/ui/references.md`). Dropped on a tree folder, which folder would its import go under?

### Open (ask the maintainer)

- ~~A bookmarks export dropped on a tree folder.~~ **Decided 2026-11-02 (the maintainer): it follows the target both ways.** Import Bookmarks opens the walkthrough with the folder field at the target plus `Bookmarks` (`Projects/Bookmarks`), editable; Keep as File files it in the target folder like any file dropped there. Dropping on a folder always means "put it here".
- ~~§7: several files and a folder dropped together.~~ **Decided 2026-11-02 (the maintainer): any mix is refused.** A drop holding a folder and anything else (files, or another folder) brings nothing in, and a floating message says to drop the folder on its own. One rule, no exceptions. Several files with no folder among them are no mix: they come in as §1 says, one note each, in the folder they were dropped on.

