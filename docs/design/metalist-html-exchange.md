# MetaList to MetaList through the HTML export

**Status:** Agreed with the maintainer 2026-12-07, issue by issue, and built the same day on
`feature/last-app-touches` (moved here from `docs/ready-to-build/`). It turns the HTML export into a complete copy another MetaList can
import, and adds that import. It replaces the 2026-12-02 decisions in
`docs/ready-to-build/import-export-launch.md` §6.4 and §6.7 (tags shown on the page; the hidden
note package waiting until its import was designed) and builds the core of
`docs/future-plans/html-note-sharing.md` (the exchange data, the import, ontology fragments).

**The goal (the maintainer):** "if I export all of my notes to the HTML and then I import it to an
entirely new vault, I want 100% of every detail of everything to be preserved in the new vault."
"Everything" is the notes and what they mean, not how MetaList is set up: "let's not get into
things like preferences, privacy rules, search suggestions".

---

## 1. The export

1. **The mark.** The file's first line is a comment, `<!-- MetaList export · format 1 -->`, so
   anyone reading the source sees what it is.
2. **Tags leave the page.** No tag shows on the exported page or in a print (the maintainer: "I
   don't want the tags to actually be visible in what is displayed in the HTML"). Today's
   `Include Tags` and its tags after each note's first line go.
3. **Include MetaList Data**, ticked at first. One hidden block in the file,
   `<script type="application/json" id="metalist-data">`, which browsers never show or run (chosen
   over a comment beside each note: one version for the whole file, sturdier to read back). It
   holds, for each note that goes out:
   - its **source**: the text as stored and its tag bar exactly as written (own tags, `@` tags,
     values, comments). The page is the note as rendered, which can't be turned back into its
     source (an `@red` note is red text on the page, with no tag; an embed is the other note's
     text copied in; a diagram is a drawing): so the text is in the file twice, rendered and as
     source, and only the text (the maintainer agreed once that was clear);
   - its **place**: id, parent and order, and whether it is folded;
   - its **created and last-updated** times, and a **fingerprint** of its source;
   - its **AI-proposed tags**, still waiting: they count in search, and some people never accept
     them (the maintainer: "they still affect search and all that. so I would not want them to
     lose that");
   - its **reminder** and the reminder's state;
   - the **fetched titles and icons** of its links.
   Pictures and files are in the page once (as today) and the block points to them.
4. **Include N Tag Rules**, ticked at first, offered when rules touch the exported tags: those rules
   only (implies, synonyms, property tags), listed under a fold arrow. Kept apart from the data
   because rules say how a person organises everything, not only these notes.
5. **Unchanged:** a search's left-out notes and passwords left hidden are absent from the block
   too; passwords keep their own box. The page carries no line saying the data is there: ticking
   the box is the consent (the maintainer: "if you say, 'I want to share the tags,' you cannot
   complain if someone can figure out what the tags are").
6. **Never in the file:** AI keys, the vault password, preferences and privacy rules, search
   contexts, the AI chat, what search suggestions have learned, backup folders and ports.

## 2. The import

1. **Recognised, never chosen** (the maintainer: "it should just be something that is
   automatically detected"): by the mark and a valid block, never the file's name, wherever a file
   comes in. Dropped onto MetaList it offers **Import Notes** or **Keep as File**, as a bookmarks
   export does; the Import wizard's first screen gets **Choose File…**, which works out what the
   file is, and the bookmarks source moves into it.
2. **The import reads only the block,** never the page (the page can be hand-edited or faked). The
   file is untrusted: validated strictly, refused with a message that says what is wrong; content
   goes through the same cleaning as any note. A file of a newer format is refused with "made by a
   newer MetaList".
3. **The summary** says what will come in (notes, files, tags, rules, reminders) and asks:
   - **What to import:** **Notes only** (text, structure, dates, files, reminders, and every `@`
     tag, which is how a note looks and behaves, not a topic), **Notes and tags** (adds topic tags
     and AI-proposed tags), or **Notes, tags and rules**. Only what the file carries is offered
     (the maintainer: "the person might not want to import all of that").
   - **How incoming tags are named,** when tags come in: **As they are** (chosen at first),
     **With a prefix** or **With a suffix**, typed, with one example from the file updating as
     typed (`travel → alex.travel`). On the same screen: which incoming tags your vault already
     has ("14 of these tags are already in your vault: travel, japan, …"), updating with the
     choice. A prefix or suffix renames the tags, the AI-proposed tags, the rules, the searches in
     search links and folder tags; never an `@` tag; values stay (`alex.jogging:miles=3`).
4. **Notes already in the vault** (matched by id, compared by fingerprint), as every import does
   since 2026-11-20 (`import-export-launch.md` §5): **Keep both** (chosen at first: the incoming
   ones come in as copies with new ids, their links to each other following them) or **Replace
   the old notes** (a note changed in the file takes its old place under the same id; one
   unchanged on both sides is left alone; one edited here is kept unless **Also replace the N you
   edited** is ticked). Notes the vault doesn't have come in.
5. **Taking it back:** no ⌘Z for an import (a large one is far over the undo history's size).
   Replace says "Replacing can't be undone." beside **Back Up First**, which is Back Up Now.
6. **Every imported note** gets `imported:source=metalist:at=<time>:from=<export title>`, as other
   imports tag theirs (the maintainer: "it doesn't hurt to have that", and other people's exports
   should be as easy to bring in). Imported notes go after the last root note, as every import.
7. **Never brought in,** whatever the file says: anything §1.6 lists.

## 3. Decided while building (2026-12-07)

- **The mark is ASCII:** `<!-- MetaList export, format 1 -->`, before `<!DOCTYPE html>` (a comment
  may come first; the page has not said its encoding yet at that point).
- **Notes embedded in the exported ones go in the data too,** each with the notes under it: the
  page draws them, so the data holds no more than the page shows, and an embed then still has its
  note after the import. Their place is at the top unless their parent is in the data.
- **A secret the export leaves hidden is hidden in the data too:** a password or username note's
  text is the page's `••••••••`, a password region in a note's text likewise, and the note is
  marked (`secretLeftOut`), so the import can say so. With passwords ticked, the data is exact.
- **The tag rules box lists its rules in its tooltip,** one per line, not under a fold arrow: the
  dialog has no list area, and the tooltip moves nothing. It dims while the data is unticked.
- **Pictures:** the page already draws a picture in the note and again in its folded first line
  (as before); the data adds no copy of its own, naming the picture's place (`data-export-image`)
  and its checksum. Files the page carries are named by their block and checksum; a file left out
  (its box unticked) is named with no place, and the import says so.
- **The data comes after the carried files,** so their checksums are worked out as they go out.
- **Each note's checksum is checked on reading:** a note whose text or tags were changed by hand
  refuses the file ("a note isn't what was exported"), as a changed file does; nothing is kept.
- **Notes are compared without their import tags:** a note that came in by an import carries
  `imported:…`, so the same file imported again would have found every note "changed". The
  tags that say which import a note came from are left out of the comparison (on both sides).
- **An import remembers each note it wrote twice over:** as written here, and as the file had it
  (`import_origins.RecordedNote`). A later import of a note it wrote asks the file's question and
  the vault's apart: changed in the file since (its tags may have come in with a prefix, so the
  note here is no measure of the file), and edited here since. A note the file has as it was
  stays, even when edited here; one changed in the file and not here is replaced.
- **"May have been edited here":** a note the vault has that never came in by a MetaList import
  (one made here, exported, changed elsewhere and sent back) can't tell which side changed it,
  so it is counted with the ones edited here and kept unless Also replace is ticked; the Summary
  says "may have been edited here", not "you edited".
- **The wizard's source is one card, Exported file,** in place of Browser bookmarks: its File
  step reads the chosen file's first line and goes on as a MetaList export or a bookmarks file
  (`wizard/export-file.js`), or says it is neither. A MetaList export is sent to the server's
  holding folder (`import_uploads`, as a dropped folder's files are: streamed, encrypted, let go
  when the walkthrough closes or the server restarts) and read there.
- **Its screens:** File, Choices (what to import and the tags' names, the most the file carries
  chosen at first; the example and the overlap follow the typing, the overlap asked again after
  a 200 ms pause), Summary (notes already here, the counts), Import. The counts are worked out
  in the page from the server's summary exactly as the import decides (`metalistPlan` and
  `_plan`).
- **Back Up First** closes the walkthrough, keeping the file held, opens Back Up Now, and opens
  the walkthrough again on its Summary with the same choices, whether the backup was made or
  cancelled.
- **A dropped export** asks "MetaList export": Import Notes (the default) or Keep as File, and
  opens the walkthrough on Choices with the file read.
- **When it is done** a floating message says what came in ("Imported 7 notes, replaced 2
  notes.") and a new search context shows `imported:source=metalist:at=<time>`, which every note
  the import wrote carries.

**Code:** `app/services/exchange_export.py` (the data), `html_export.py` (the mark, the boxes, the
data after the files), `app/services/exchange_import.py` (reading and checking the file, its
files), `app/usecases/import_metalist_export.py` (the summary, the choices, the import), routes
`POST /import/metalist/preview`, `/import/metalist/naming`, `/import/metalist`;
`wizard/export-file.js`, `wizard/metalist-import-steps.js`. Tests: `tests/unit/test_exchange_export.py`,
`test_import_metalist_export.py`, `test_html_export.py`, `metalist_import_wizard.test.mjs`,
`bookmark_import_wizard.test.mjs`.

## 4. Open

- **Reminders:** MetaList's reminders are not attached to notes (attaching them is not built:
  `reminders.py`, "note-attached reminders are not implemented yet"), so a note has no reminder
  to carry. Left out of the data for now; whether a whole-vault export should carry the vault's
  reminders is for the maintainer.
