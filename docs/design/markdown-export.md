# The Markdown export

**Status:** Built 2026-11-27, from `docs/ready-to-build/import-export-launch.md` §6 (agreed 2026-10-27 to 2026-10-31), which keeps the reasons behind each decision and what is not built yet (below, "Not built"). Tried so far in a throwaway MetaList and in the browser suites; not yet on a large vault.

**Why it exists.** People keep Markdown so their notes outlive the app. The export is **standard Markdown** that reads well anywhere (CommonMark with GitHub's tables, task lists and footnotes), not an Obsidian vault: no wikilinks, embeds or block ids. It makes no round-trip promise; the backup is the exact copy of a vault, and the HTML export is the one that looks as MetaList does.

## Where it is

- Command palette: `Export View as Markdown…`.
- A note's menu: Export ▸ `Note as Markdown…` (the note and the notes under it) and `View as Markdown…`.
- The view's menu: Export & Print ▸ `View as Markdown…`.

A view exports what it shows (its search, sort order, Untagged view), as the HTML export does; with no search that is the whole vault. Like every dialog, opening it saves and leaves the note being edited.

## The walkthrough

One question to a screen, each with a default, and beside it **a few of the export's own notes as the file would have them** (the first note that has what the question is about, and the notes under it, up to 12 notes and 40 lines). Changing a choice writes the preview again. A question the export has nothing for is not asked: no embedded notes, no question about them. Explanatory text is wanted here, unlike the rest of MetaList's UI: these are choices about a whole export (the maintainer, 2026-10-30).

| Screen | Asked when | Choices (the first is where it starts) |
|---|---|---|
| Layout | always | **Outline**: every note a list item, nested as in MetaList. **Document**: a note with notes under it a heading for its depth, the others paragraphs. **Plain paragraphs**: one note after another, nesting not shown |
| Tags | the export has a note | **Tags after each note**, or **No tags**. And, under "Also store, out of sight in the file": **Nothing extra**, **Dates**, or **Dates and tags** ("Nothing hidden" until 2026-11-27, which read as "hide nothing") |
| Embeds | a note embeds another | **A link** where the note was embedded, or **A copy** of it in each place |
| Files | a note links or shows a file, or holds a picture | **With the files** (a `.zip`), or **Notes only**. The screen says how many files and how large |
| Passwords | a note holds a password | **Hidden** (dots, as MetaList shows them), or **Included**. Included shows the warning and asks once more; Next waits for **Yes, write my passwords into the file** |
| Save | always | The **Title**; with several notes at the top, **One document** or **A file for each note at the top**; and the warning "This export is not encrypted. Anyone with the file can read it." (", including your passwords." when they are included) |
| Export | always | The file is made and saved by the browser |
| Done | always | What was saved, and each thing written differently or left out, counted |

## The document

- **One ordered document, shaped like the notes:** the notes in the user's order, children under their parents. No folders and no grouping rules: folder tags stay tags.
- **At its top, what the export is** (YAML a Markdown app reads or skips): `title`, `source` (the search, "all notes", "untagged notes", or "one note and the notes under it"), `exported` (date and time) and `vault`. Nothing per note.
- **Its name** is the title without the characters a file system refuses (`\ / : * ? " < > | # ^ [ ]`), at most 120 characters; `MetaList` for a blank title.
- **One `.md` file,** or a **`.zip`** when files go with it or there is a file for each note at the top.
- **A file for each note at the top** is named from the note's first line (the same rule; `Untitled <the day it was made>` for a note with no text; ` (2)`, ` (3)` when names collide, also when they differ only in letter case or Unicode form). Files sort by name, so the user's order is not kept: it is for exports where that works, such as a journal whose entries start with their date. A link to a note in another file names that file.

### Lists and indentation (Outline)

- 4 spaces per level, never tabs. A note's first line goes on its bullet; the rest of that note (further paragraphs, code, tables, quotes, its own lists) follows after a blank line, indented under the bullet; then its children. Under a longer marker (`100. `) the indent is the marker's width.
- **Markers carry meaning,** so a note whose text is a list never reads as a note with children:

  | What | Marker |
  |---|---|
  | A note, and the children of a `@bullets` note | `-` |
  | A bulleted list inside a note's own text | `*` |
  | The children of a `@numbered` note | `1.` `2.` … |
  | A numbered list inside a note's own text | `1)` `2)` … |

- A line of a note that would read as syntax is escaped: `1990. A great year` is written `1990\. A great year`; likewise a leading `#`, `>`, `-`, `+` or `*`, and a `---` or `===` line under text. Typed `*`, `_` (outside a word), `` ` ``, `[`, `]`, `$`, `~~`, `<tag` and `&entity;` are escaped wherever they are.
- Lines typed one under another stay lines: each ends with a backslash, the standard break (as the import writes them).
- Code is always fenced, and a fence is longer than any run of backticks in its code.

### Document and Plain paragraphs

- **Document:** a note with notes under it is a heading for its depth (`#` to `######`), its first line the heading and the rest under it; a note without is its paragraphs. Below six levels a note and everything under it go on as a list. A task is a one-item list, so its box shows.
- **Plain paragraphs:** every note's text, one after another.
- In both, the children of a `@bullets` or `@numbered` note are written as that list.
- A `@heading` note is bold in the Outline, a heading at its depth in Document, and `##` in Plain paragraphs.

### Tags, dates and what is hidden

- **Tags after each note:** the note's own tags as `#tags` at the end of its first line, without their values (`jogging:miles=3` is `#jogging`); a folder tag without its last `/` (`#Travel/Europe`). Each note carries only its own: nesting shows inheritance, as in MetaList. A tag the note's own text already says as `#tag` (as an imported note keeps it, `obsidian-mapping.md` G1) is not written again; the hidden tags still list it (2026-12-02, `app/services/markdown_inline_tags.py`). A note that starts with a table, code or a list gets a first line for them.
- **Not written:** inherited tags, meta tags (`@…`, which become formatting), tags inside a scope, suggested tags and whether a note is collapsed.
- **Tags other apps may not read as a tag** (anything but letters, digits, `_`, `-` and `/`, or digits alone: `#node.js`, `#c++`, `#2024`) are written as typed and listed on the Done screen. (Open in the plan as §9 item 10: this is what was built; the list of cases is what the screen shows.)
- **Tag rules** (built 2026-11-29; `import-export-launch.md` §6.4): the export carries the vault's tag rules about its own tags, in MetaList's syntax, for people to read. Not asked: there is nothing to choose.
  - **Which rules** (decided 2026-11-29: only those for the export's tags, so a small export does not carry the whole list). A rule line is written when it gives a tag the export writes, or reads one of those tags or a tag they lead to: with `jogging => exercise` and `exercise => health`, an export holding `jogging` writes both, since the notes carry neither `exercise` nor `health` in writing. A line holding several rules (`a = b`, `a OR b => c`) is written whole. The rules keep their own order.
  - **The export's tags** are the ones it writes: the `#tags`, and the hidden tags when those are chosen. An export that writes no tags writes no rules.
  - **Where:** one `.md` ends with them, under `## MetaList tag rules`, one line saying what a rule does, and the rules as a code block (no Markdown reader takes their `#`, `=>` or quotes for its own marks). A `.zip` holds them as `MetaList rules.md` beside the documents (`MetaList rules (2).md` if a note already has that name).
  - The Done screen counts them ("…, and 2 tag rules").
  - Code: `markdown_export/tag_rules.py` (`rule_lines_about`, `rules_section`), `build_markdown_export`; `tests/unit/test_markdown_export_tag_rules.py`.
- **Hidden dates and tags:** an HTML comment at the end of each note's first line, every child included: `<!-- created: …; updated: …; tags: trips jogging:miles=3 -->`, the tags with their values exactly as MetaList writes them. A Markdown app does not show comments; a plain text editor does, which is why it starts off. With it on, the file ends with a line saying it carries them.

## What each thing becomes

The export reads **MetaList's own drawing of each note** (`render_note_content_with_embeds`, as the HTML export does), not its stored text, so every meta tag, scoped region, Markdown note, formula, task, footnote and link is already worked out. `note_markdown.py` knows the drawing's shapes by their classes.

| In MetaList | In the file |
|---|---|
| Bold, italic, struck through (typed, or `@bold` and the like, whole note or region) | `**…**`, `*…*`, `~~…~~`; a style over several lines marks each |
| Underline, highlight, superscript, subscript | `<u>`, `<mark>`, `<sup>`, `<sub>` (inline HTML is standard Markdown) |
| Headings, quotes (`@quote` too), rules, lists, tables | `#`, `>`, `---`, lists, GitHub tables (a table's first row is its header; a line break in a cell is `<br>`) |
| Inline code, `@monospace` | `` `…` ``; a whole monospace note of several lines is a fence |
| `@code`, `@json`, `@shell`, `@diff`, `@mermaid` | A fence with its language (a shell note's script; its output is not written) |
| `@csv` | A table |
| `@LaTeX`, and formulas in a Markdown note | `$…$` in a line, `$$…$$` on its own |
| `@todo` / `@done` notes; tasks in a Markdown note | `- [ ]` / `- [x]`; `* [ ]` inside a note's text |
| A web link | `[text](address)`, the page's title where MetaList shows one; `<address>` for a bare one |
| A link to a note in the export | `[text](#note-12)`, and the note it leads to carries `<a id="note-12"></a>` (only notes that are linked to) |
| A link to a note outside the export, or one that no longer exists | Its text; `(missing note)`. Counted |
| An embedded note | A link to it, or a copy: its text, its children as a list under it |
| A link that opens a search | Its text, then its search: ``Current work (search: `work -archive`)`` |
| A picture held in a note | `![alt](attachments/image-1.png)`, the picture a file of the export (the same picture twice is one file); with Notes only, left out and counted |
| A picture at a web address | `![alt](address)` |
| A file of the vault | `[report.pdf](attachments/report.pdf)`; an image shown in the note `![photo.png](attachments/photo.png)`; under its own name, ` (2)` on a collision. With Notes only its name stays, counted |
| An Excalidraw drawing | Its scene file (`plan.excalidraw`) and the picture MetaList shows (`plan.svg`), shown with image syntax |
| Footnotes | `[^12-1]` in the text and `[^12-1]: …` at the document's end (inside a list item few apps read them); the label carries the note's number, so no two notes share one |
| A password or username | Eight dots, as MetaList hides it; as code when passwords are included |
| An email note | `<address>` |
| Colours, fonts, sizes | Left out, counted |
| A chess board | Its description in words, counted as not converted |

## Safety

- **The export is plaintext,** said before it is saved. Passwords are hidden unless the user includes them and confirms.
- **No AI** is involved, and the AI's privacy rules do not apply: it is the user's own data going to the user.
- **Nothing is written to disk on the server:** the document is built in memory, and the files are read from the encrypted store a piece at a time, straight into the `.zip` as it is sent (`vault_export.py`, `_zipped`).

## A large vault (measured 2026-11-29)

The whole vault of 107,000 notes (39,820 at the top, `scripts/generate_large_vault.py`), notes only, Outline with tags, on the maintainer's Mac: **a 37 MB `.md` in 13 to 15 s**, the server's memory about 130 MB higher at its peak. The walkthrough shows "Exporting" with a moving bar meanwhile. About half the time draws each note as the view does, the other half turns that drawing into Markdown.

- **Known cost:** the export reads one at a time with the writes (`serialized_read_route`), so while it runs a change from another device or tab waits for it: a new note took 14 s, its "Saving…" showing. Nothing is lost. The view exporting has left edit mode, so only other views meet it.

## Code and tests

- `app/services/markdown_export/`: `html_tree.py` (the drawing as a small tree), `note_markdown.py` (one note), `document.py` (the layouts, tags, links between notes, files per note; no vault access, tested on plain data), `vault_export.py` (the vault's notes and files, what an export would hold, the previews, the `.zip`).
- Routes (`app/api/routes/notes.py`): `GET /notes/export-markdown-facts`, `/notes/export-markdown-preview`, `/notes/export-markdown` (the file; its summary in the `X-MetaList-Export-Summary` header).
- Browser: `wizard/markdown-export-choices.js` (defaults, which questions apply, the summary's wording), `wizard/markdown-export-steps.js` (the screens), `MarkdownExportWizard` (`wizard/setup-wizards.js`).
- Tests: `tests/unit/test_markdown_export_note.py` (each kind of content, and real notes drawn by the renderer; the output parsed as CommonMark), `test_markdown_export_document.py` (the three layouts, depth beyond 10, a 120-item numbered list, escaping, tags, hidden dates, links, files per note), `test_markdown_export_vault.py` (the `.md` and the `.zip`, pictures and files, passwords, previews, the routes), `tests/unit/markdown_export_choices.test.mjs`, and the `markdown-export` browser suite (every screen with its preview, only the questions that apply, the file itself).

## Not built

- **The HTML export beside it in the same walkthrough,** with the same choices, links that jump inside the file and files in a `.zip` (`import-export-launch.md` §6.7). The HTML export is as it was.
- **Gigabytes of files:** the browser holds the whole `.zip` before saving it, so an export with gigabytes of files may not save. Not measured.
- **Image sizes** (§9 item 6): pictures are written at their own size.
- The Logseq import, and the rest of `import-export-launch.md`.
