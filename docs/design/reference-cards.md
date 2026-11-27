# Reference pages

**Status:** agreed with the maintainer 2026-11-13. **Built** (`reference-source-navigation-service.js`, `reference-page-edit-guard.js`, `scripts/browser-reference-view-regressions.mjs`; described in `docs/ui/references.md`; checked 2026-11-27), but for the phone (§8 and case 12), which `docs/ready-to-build/phone-same-app.md` takes over. Kept as the design record: the code points here by section. Moved from `docs/ready-to-build/` on 2026-11-27. Replaces the stacked cards this note first described, which were built, tried and dropped the same day (§11). The on-screen cases (§10) need the maintainer's agreement before code.
**Replaces:** reference views as search contexts with a chip (`docs/ui/references.md`, "Reference views").

Following a reference stops opening a search context. It turns to a **reference page**: the notes column slides off to the left and the page slides in from the right, as today, under a header that says what it is, not a search bar.

## How it works today (as the note found it, read-only)

- Four kinds of reference view (`app/static/js/modules/mode-manager/services/reference-source-navigation-service.js:8–24`):
  - **Source note:** reached by a link, an embed's reference icon, Go to Source Note, a floating window's title, or the password audit.
  - **Backlinks** (called Referenced by until 2026-11-13): from the count badge.
  - **Reference:** one AI citation.
  - **All references:** every citation in an AI answer.
- Each one is an ordinary search context whose search is a hidden note-ID query (`reference-source-navigation-service.js:47`), kept in tab state `referenceViews` on the server. (Since 2026-11-18 it is a tab made as a page, its view's own, named in tab state `pageTabIds`; a search context the user made is never one, even with a note ID as its search.)
  - **Effect 1:** every link followed adds an entry to the list of search contexts. The maintainer had six "Source note" entries after clicking around.
  - **Effect 2:** a new note takes the search's positive terms as tags (`docs/ui/search-semantics.md`, new notes), so a note added in one of these views is **tagged with the linked note's UUID**. An outdent there probably does the same through "Moving Notes During Search".
- The view shows the linked note, its ancestors and its descendants; other sibling branches are redacted to grey bars.
- The search input is replaced by a chip (label, `←`, `×`, a magnifier). Escape goes back one level. Following a link already on the path returns to it (`findReferenceLevelOnActivePath()`). The view takes the origin search's sort mode (`copyOriginScope`).

## Why change it

Every way of showing a non-search in the search bar misleads:
- **Keep the search:** it isn't what's on screen.
- **Grey it:** unclear whether you can type, or what happens if you do.
- **Empty it:** empty means every note.
- **Remove it** (today): honest, but your main way of getting around is gone. A few links deep you feel stranded, not knowing how many Backs lead home.

## 1. A reference page

- **Following a reference slides the column off to the left and the page in from the right** (today's slide; a quick fade with Reduce Motion, nothing with Animated Transitions off). Going back slides the other way.
- **No search bar on a reference page.** Nothing suggests a search: the black bar is replaced by the page's header.
- **The header, left to right:**
  - `⏮` (double back): straight back to the search the reference was followed from, in one step. Shown only from the second page on: on the first, `◀` already goes there.
  - `◀` (back): back one page.
  - **No words:** only the arrows show (tried and kept by the maintainer 2026-11-14: "much more pleasant"). The page's kind is kept for screen readers and named in the search context's row (`miscellaneous > Source note`). It was first planned large, bold and grey between the arrows: `Source note`, `Backlinks` (the maintainer, 2026-11-13: more commonly understood than Referenced by), `Reference` or `All references`. Not the note's first line: two kinds hold several notes.
  - `▶` (forward): forward again along the way just come back, one page at a time. Shown only after going back, as Redo is only there after an Undo.
  - **The number of notes on the page,** where the search's count sits.
- **Only the arrows that can act show** (the maintainer, 2026-11-13: like an undo and redo stack). One page: `◀`. Two or more: `⏮ ◀`. After going back: `▶` too. A hidden arrow keeps its place, so the others never move under the pointer (`is-unavailable`, `reference-source-navigation-service.js`).
- **The arrows are white outlines** in the black bar, like its search-context icon.
- **A reference page is not a search context.** Nothing is added to the list of search contexts.
- **All four kinds are reference pages and behave the same way.**

## 2. Moving between pages

1. **`◀`, and Escape outside editing, go back one page;** `⏮` goes back to the search. Each lands exactly as it was left (scroll, open notes).
2. **`▶` is like a browser's Forward:** after going back, it goes forward again along the same path, one page at a time, to each page as it was left. **Following another reference drops what was forward,** as a browser does. Back at the search there is no forward: the path ends there.
3. **A note being edited on a page that is left is saved first.**
4. **Following a reference to a page already on the path** goes back to it (today's path-return rule), as `◀` would, and the pages after it become forward. A reference to the page shown does nothing.
5. **A later AI reference replaces an AI page shown** instead of adding a page, as today.
6. **The browser's Back button does not touch reference pages** (decided 2026-11-13): Back means going to another page, and MetaList is one page.
7. **The path survives a reload, per view** (decided 2026-11-13): each device or browser tab keeps its own; another one opening the vault shows its own search. What was forward is not kept.
8. The chip, its `←` and `×`, and the magnifier go (built; their last code, the magnifier, the hidden kind icon and the source note's first line as a tooltip, removed 2026-11-14). The only search context listed offers no − (close), on a page as at its search: the pages' hidden tabs don't count (2026-11-14; it closed the page instead).
9. **Each search context keeps the page it is on** (the maintainer, 2026-11-14; built). Its row in the list of search contexts reads `miscellaneous > Source note` (the page's kind: `Source note`, `Backlinks`, `Reference`, `All references`). Choosing another context and coming back returns to the page as it was left, its arrows and its way forward included (forward kept per context while MetaList is open, not across a reload). A restart or reload brings each context back on its page. ◀ or ⏮ back to the search makes the row plain again. A search link whose search is a context on a page opens the search in a new context beside it, leaving that one on its page (`search_context_with_search` skips it); one showing its search takes the link as before. **+** copies the search, not the page; **×** closes the context and its pages (`getReferencePageTabsForContext`; before, a left-over page was adopted by the context above it). Tests: `reference_source_navigation_service.test.mjs`, `test_search_links_rename.py`.
10. **A page whose notes are all deleted closes** (the maintainer, 2026-11-14; built): `foo > bar`, bar deleted (or a note above it), reads `foo`. The pages opened from it close too. Shown on it: the search it was opened from, where it was left. A page of several notes (Backlinks, All references) closes only once all are gone. ⌘Z brings the note back, not the page. The server closes them as the note is deleted (`tab_state.close_pages_whose_notes_are_gone`, from `apply_delete_subtree`), so a restart or another device sees it too; each view of the list carries `pagesClosedAtVersion`, and the browser takes its tabs again when it rises (`adoptClosedReferencePages`). A view asked for a page closed meanwhile is answered empty, and a save still naming it is taken without it. Tests: `test_reference_pages_close_with_their_notes.py`.

## 3. What a page shows

**Each linked note as a root, with its whole subtree, fully editable; nothing above it and nothing beside it** (the maintainer, 2026-11-13, after going back and forth: "if I link to a child, Baz, then Baz is what I shall see and it will appear to be a root note"). It is how an embed of the note shows it. A linked note under another linked note shows inside it, once. Built 2026-11-13: a search made only of note IDs lists them so (`note_page_root_ids`, `app/services/snapshot.py`; `tests/unit/test_reference_page_notes_as_roots.py`).

Dropped the same day: greyed, read-only ancestors and grey bars for siblings, with a click on the grey opening the whole root note. They made a page hard to read and allowed edits outside the linked note.

**The AI cites the note that makes sense on its own** (§5), since that note is all the page shows.

**No sort or filter controls on a page.** A page is a fixed set of notes, not a query. Pages with several notes use a fixed order:
- **All references:** citation order in the answer (decided 2026-11-13; built: the answer's Open all references lists the cited notes by reference number, `ai_chat_rendering.py`, and a page lists its notes in its search's order).
- **Backlinks:** most recently edited first (decided 2026-11-13; built 2026-11-14: `backlinks.list_backlinks_for_note`, tree order among notes edited at the same moment, a note with no edit time last; `tests/unit/test_backlinks.py`).

Both orders are taken when the page opens and kept in its search, so editing a note on the page never moves it (interaction principle: only the user's action changes the screen); following the reference again takes the order anew.

## 4. Editing on a page

**Anything inside a linked note's subtree can be edited** as anywhere else: text, tags, children, delete, reorder.

**Nothing may end up outside it.** These are refused:
- adding a root note
- adding a sibling of the linked note or of any ancestor
- outdenting a note out past the linked note
- moving, pasting or dropping a note outside it

**Each refusal shows a short message** in the style of the existing "New notes cannot be added in this search" banner: "Only notes inside the linked note can be added here." (built; `reference-page-edit-guard.js`, which also refuses a child added under a note outside the linked note, `tests/unit/reference_page_edit_guard.test.mjs`).

**Enter at the end of the linked note does nothing but show that message.** It would make a sibling, so it's refused. It must not make a child instead: a key never changes meaning on a page, it only refuses.

**A page never adds tags to a note.** It has no search, so nothing is copied, which ends the UUID tags.

Why: notes added inside the linked note are there the next time the link is followed; notes added outside it wouldn't be, which is confusing.

## 5. What the AI cites

Added to the agent's instructions (2026-11-13; `prompts/agent.md`, `final-response.md`, `system.md`): **cite the note that makes sense on its own,** since a citation shows the cited note alone. If what it found is a grandchild that means nothing without its parent, cite the parent (or the level that carries the context). This is the rule a person follows when writing a link. The note-reading tools already return whole trees (`app/services/agent/agent_tools.py`, `read_view_notes` and `search_view_notes`), so the model can see the right level.

## 6. Existing data

No conversion (decided 2026-11-13): nobody has added notes inside a reference view, so there
are no note-ID tags to remove, and leftover reference-view search contexts are few. Building
reference pages needs no clean-up step.

**Tabs saved by 0.29.0 load as pages** (checked 2026-11-14 by running 0.29.0 in a throwaway,
opening its reference views as a user would, then starting this version on the same data):
several ways from one search context, pages two deep, and a page whose search context was closed
all load, and the leftover ways close at the search. Two shapes 0.29.0 left needed a fix:
- A view whose search context was closed was kept as a tab of note IDs that nothing claims; it
  was adopted by the tab beside it even when that tab is itself a page, which then counted as a
  search context. It now goes on that page's way, in that page's search context; it never adopts
  another unclaimed page (`adoptOrphanReferenceTabs`).
- A view two deep still named the closed context as its origin. Its record is dropped, by the
  server and the browser alike, and the browser adopts it as above (`_normalize_reference_views`,
  `restoreReferenceNavigation`).

Tests: `tests/fixtures/upgrade/tab-state-v0.29.0.json` (that throwaway's saved tabs),
`tests/unit/test_upgrade_from_saved_tab_state.py`, `upgrade_from_saved_reference_views*.test.mjs`.

## 7. Invariants

1. Following a reference never adds a search context.
2. A reference page never looks like a search: no search bar, no search text.
3. Every way back lands on a page, or the search, exactly as it was left.
4. A page never gives a note a tag.
5. Every note that can be added or moved on a page stays inside a linked note's subtree, so it shows the next time that reference is followed.
6. A page shows only the linked notes and what is under them, each as a root.
7. A key does the same thing on a page as anywhere else, or nothing with a message.

## 8. The phone

Comes with the phone becoming the full app (`docs/ready-to-build/phone-same-app.md` §2, which
already leaves what a tap on a link or the backlinks icon does to that redesign). Today's phone
layout is an incomplete prototype that will be rewritten, so reference pages are not fitted to it
(the maintainer, 2026-11-14). Found there on 2026-11-14, for that build: a tap inside a note never
reaches a link or reference icon (`phone-mode.js` `onNoteInteraction`), and a page's white arrows
would sit on the phone search row's white box, off centre (its `max-width` squeezes the header).

## 9. Checked when filed (2026-11-13)

Filed from the inbox; the `×` addendum is folded into §2 rule 8.

- **Confirmed:** the four kinds and their labels (`REFERENCE_VIEW_KINDS`, `TAB_LABEL_BY_VIEW_KIND`, `reference-source-navigation-service.js:8–24`); the hidden note-ID query (comment at line 47–48, `NOTE_ID_PATTERN`); tab state `referenceViews` (`app/api/note_requests.py`, `app/services/tab_state.py`); `findReferenceLevelOnActivePath()` (used by `keyboard-events.js` `returnToReferenceLevel()`); `copyOriginScope`; `read_view_notes` and `search_view_notes` (`app/services/agent/agent_tools.py`); the "New notes cannot be added in this search" banner (`root-note-creation-service.js`).
- **Not where the note says:** "Reference views" in `docs/ui/references.md` is a bullet list under "Search Semantics", not a heading. It now points here.
- **Not reproduced:** Effect 2 (a new note in a reference view tagged with the linked note's ID). Nothing read stops a note-ID term from being copied as a positive search term (`findUnfillableSearchTerm` skips only property terms), so it is likely. No conversion is needed for it (§6).
- **Replaces built behaviour** documented in `docs/ui/references.md` (the chip, its `←` and `×`, the magnifier that turns a view into an ordinary search, the slide transitions, path return) and tested by `scripts/browser-reference-view-regressions.mjs` (`BROWSER_TEST_SUITE=reference-views`) and `tests/unit/reference_path_return.test.mjs`. Those tests change with it.
- **Interaction principles:** cards opening, closing and landing move things on screen, so before code the cases (open, close by each way out, return along the path, reload, short and tall notes, the phone) and their exact positions are agreed with the maintainer (`AGENTS.md`, "On-screen Behavior Follows the Interaction Principles").
- **Decided with the maintainer 2026-11-13:** Back leaves cards alone (§2 rule 7); the stack survives a reload, per view (rule 9); citation order for All references and most recently edited first for Backlinks (§3); the refusal wording (§4); no conversion (§6); the `×` tooltip `Close` (rule 8).
- **Still open:** how a deep stack looks (§8); not needed to start.

## 10. Cases on screen (agreed 2026-11-13)

Tested by the reference-views browser suite (`scripts/browser-reference-view-regressions.mjs`, rewritten 2026-11-14), positions compared exactly: each case below, a linked child shown as a root, the arrows shown at each depth and kept in their places, Tab to the search, each context keeping its page (rule 9) and a deleted note closing its page (rule 10). The backlinks icon has its own suite (`browser-referenced-by-badge-regressions.mjs`).

Each case names the interaction principle it follows (`docs/ui/interaction-principles.md`) and
gets a browser test that checks exact positions.

| # | Case | Expected result |
|---|---|---|
| 1 | Follow a reference from the search | The column slides off left and the page slides in from the right (today's slide); the header replaces the search bar in the same place. The page lands scrolled to its top. |
| 2 | Follow a reference from a page | The same slide; the page left is kept as it was (its scroll), for `◀`. |
| 3 | `◀`, or Escape when not editing | Slides back (right); the page or search before it is exactly as it was left (1, 4). |
| 4 | `⏮` | Slides back to the search, exactly as it was left; every page on the path closes. |
| 5 | `▶` | Slides forward (left) to the page come back from, exactly as it was left. Dimmed, and does nothing, when nothing is forward. |
| 6 | Follow a reference after going back | Drops what was forward; then as case 2. |
| 7 | Follow a reference to a page already on the path | As `◀` to that page; the pages after it become forward. A reference to the page shown does nothing. |
| 8 | A later AI reference with an AI page shown | Replaces it (slides in from the right), no new page. |
| 9 | Leave a page while editing a note on it | The note is saved first (6). |
| 10 | Reload | The same page and path come back, in this device or tab; forward is gone. |
| 11 | The list of search contexts | Never lists a reference page; with a page shown, the search it came from is the one marked in use. |
| 12 | Narrow window and phone | With the phone redesign (§8). |

## 11. Tried and dropped: stacked cards (2026-11-13)

Cards stacked over the search, each a step down and right, as wide as the column, their tops
staying put while the front card's notes scrolled under them; what each card covered stayed in
sight around and below it as a still copy. Built and tried in the maintainer's MetaList the same
day: "visually difficult to parse and cluttery looking". The cards' edges, the copies' notes and
fold arrows, and the list beneath all competed. Reference pages keep one column of notes on
screen, and the header says where you are and how to get back.
