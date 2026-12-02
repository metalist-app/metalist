# Logseq import

**Status:** Developer version built 2026-11-29 (`docs/ready-to-build/import-export-launch.md` §3, build order step 6), reached from `Import…` as a fourth folder source, **Logseq graph**. Tried in a throwaway MetaList on a sample graph; not yet on a real one. **The polished flow (step 7) is the walkthrough itself** (2026-12-02): a graph goes through the same screens as a vault, with its own screen, Pages ("How should your pages come in?"), asking Write as on a page's sample. Walked end to end in a browser that day on a small graph (pages, a journal day, tasks, a folded block, links, a code block, a canceled task and a query). Open points: the end of this page.

## What comes in

A Logseq graph's Markdown files (the file-based graph; the database version, in beta, is not a target). The import reads only `pages/` and `journals/`; everything in `logseq/` (settings, `bak/` backups, `.recycle/`) is never read, and Markdown files anywhere else are no pages. The graph's folder is only read.

| Logseq | MetaList |
|---|---|
| A page (`pages/Books.md`) | A root note holding the page's name, drawn as a heading (`@heading`), its blocks under it. The name is `title::`, else the file's name: `Projects___Garden.md` and `Projects%2FGarden.md` are `Projects/Garden` |
| A journal day (`journals/2026_11_20.md`) | The same, titled as the graph titles it (`Nov 20th, 2026`, from `logseq/config.edn`'s `:journal/page-title-format`; the file name read by `:journal/file-name-format`; Logseq's defaults without them), created that day. It is in the folder `journals/` under the import's folder |
| A block, and the blocks indented under it | A note, with its children, in order. A Return inside a block is a line break, as Logseq shows it |
| A block that is a fenced code block alone (or `$$` math) | A note of that kind: `@code=python`, `@mermaid`, `@LaTeX`, as a vault's |
| `- # Heading`, or `heading:: true` | A heading note (`@heading`) |
| `tags:: a, [[b c]]` on a page or a block | Tags on its note (`a`, `b-c`) |
| Other properties (`author:: Ursula Le Guin`) | Tag values (`author="Ursula Le Guin"`, quoted when the value needs it: `docs/design/tag-properties.md`) |
| `collapsed:: true` | The note written folded |
| `logseq.order-list-type:: number` on all of a note's blocks | `@numbered` on it |
| `#tag`, `#[[a tag]]` | The tag on the block's note; the text keeps `#tag`, and `#[[a tag]]` is written `#a-tag` |
| `[[Page]]` (by name or `alias::`, case aside) | A link to the page's note |
| `((block id))` | A link to the block's note (its `id::`) |
| `{{embed [[Page]]}}`, `{{embed ((id))}}` | An embed of the page's or the block's note |
| `![x](../assets/a.png){:height 80, :width 120}` | The image, stored as a file and shown; Logseq's size marks are dropped |
| `id::`, `alias::`, `title::` | Used for links and names, not tags |
| Flashcard, PDF-highlight, template, `public::`, `icon::`, `filters::` properties | Left out (Logseq's own bookkeeping) |
| `TODO`, `LATER`, `NOW`, `DOING`, `WAITING`, `IN-PROGRESS` | `@todo`, the word leaving the text (the maintainer, 2026-11-29) |
| `DONE` | `@done`, the word leaving the text |
| `CANCELED`, `SCHEDULED:`, `DEADLINE:`, `[#A]` | Kept as text (MetaList has no canceled task) |
| `{{query …}}`, `#+BEGIN_QUERY` | Kept as text |
| `[[Page]]` for a page with no file (Logseq makes one by linking) | Stays as written |

Everything else follows the other folder imports: the Write as choice (rich text, or Markdown tagged `@markdown`; there is no split to choose: the blocks are the notes), Changed since, importing again, the prefix folder, images compressed or not, the source tag `imported:source=logseq:at=…`, root notes after the list's last one in the file list's order (`journals/` then `pages/`, each A to Z).

The Summary counts pages and journal days and the notes they become, and says what appears differently: canceled tasks and queries kept as text, links to pages that aren't in the graph.

## Code and tests

- `app/services/logseq_import/`: `outline.py` (a page's properties and its blocks, indented, a fenced block's bullets inside it), `journals.py` (the day a journal file names and its title, in the graph's formats), `page_notes.py` (a page's notes: titles, properties, tags, references as tokens, counts), `graph_index.py` (what a reference reaches: a page by name or alias, a block by id, a file).
- The import itself is the folder import's (`app/usecases/import_obsidian_vault.py`, source `logseq`, `LOGSEQ` in `obsidian_import/sources.py`): it reads the graph, plans each page with `plan_page`, and resolves links through `GraphIndex`. `NoteNode.is_collapsed` writes a folded note.
- The walkthrough: `wizard/import-wizard-steps.js` (the source, Write as alone, the Summary's lines), `wizard/new-vault-steps.js` (bringing in notes when a vault is made).
- Tests: `tests/unit/test_logseq_import.py` (the outline, journal days and titles, a page's notes, a whole graph imported with its links, the Summary's counts).

## Open (for the maintainer)

1. **Folders.** Journal days go in `journals/` under the import's folder; pages go in the import's folder itself, not in `pages/` (a folder every page would share). Namespaced pages (`Projects/Garden`) keep the name, with no folder of their own. **Decided 2026-11-29 (the maintainer):** they keep the name only; a namespace does not become a folder.
2. ~~Task markers~~ **Decided 2026-11-29 (the maintainer):** open tasks are `@todo`, done ones `@done`.
3. ~~The Markdown step's title~~ **Built 2026-12-02:** a graph has its own step, **Pages**, titled "How should your pages come in?", its sample captioned "A page's notes, while you edit them" (`GRAPH_STEP` in `wizard/import-wizard-steps.js`; `tests/unit/import_wizard_graph_step.test.mjs`). The wording is the builder's, in the pattern of the Markdown and Text screens.
4. **Whiteboards and drawings** (`whiteboards/*.edn`, `draws/*.excalidraw`) are not imported; a drawing a page shows is stored as a file.
