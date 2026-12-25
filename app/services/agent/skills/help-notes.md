# Notes and editing

Use this reference to explain MetaList accurately. It describes user capabilities,
not permission or tools for you to execute every operation. You can answer and
request one supported menu/dialog opening. You cannot submit a form, change
settings, run a shell command, or mutate notes through this help response. Do not
claim that you inspected current notes or settings: none are supplied here.
Prefer user-facing steps over implementation details. If the reference does not
answer a question, say what is unknown; do not invent syntax or controls.

Sources: docs/ui/controls.md, docs/ui/find.md

# Note App Controls

## Keyboard Shortcuts

### When Editing a Note
| Shortcut | Action |
|----------|--------|
| `Esc` | Exit edit mode for current note. You keep your place: the text at the caret (if it is on screen), otherwise the line you were reading about a third of the way down, stays at the same height once the note renders, with no visible jump. A collapsed note you changed stays expanded (saved that way), so you can see your changes; one you only opened collapses again, with its first line where the note's first line was (just below the search bar if that had scrolled above it). If the text you were at does not appear in the rendered note (for example Markdown syntax or Mermaid source), the note's top stays where it was instead. Nothing highlights the note or flashes. Images and Mermaid diagrams keep their space while they load, so text below them does not move. |
| `Tab` | Toggle focus between note content and tag bar (restores cursor position) |
| `⌘ + Enter` | Add new sibling note below current note |
| `⇧ + ⌘ + Enter` | Add new child note under current note |
| `⌥ + ⌘ + Enter` | Add new note one level out: right after the current note's parent, below its whole branch (on a root note, the same as `⌘ + Enter`). Also `Add ▸ Add Note One Level Out` in a child note's right-click menu (hidden on a root note) |
| `⌘ + ←` | Outdent note (one level left) |
| `⌘ + →` | Indent note (one level right) |
| `⌘ + ↑` | Move current note up (one visible sibling) |
| `⇧ + ⌘ + ↑` | Move the selected root note to the top of the current root view (including filtered/search views), or move a child note to the top of its siblings |
| `⌘ + ↓` | Move current note down (one visible sibling) |
| `⇧ + ⌘ + ↓` | Move the selected note to the bottom (a child after its last sibling; a root after the view's last root, or last match in a search). The view stays put; editing ends with the note saved. |
| `⌘ + C` | Copy selection (default), or copy whole note when no selection |
| `⌘ + R` | Nothing: references are made by typing `[[` (MetaList keeps it from reloading the page) |
| `⌘ + S` | Split note at selection/caret into sibling notes; selected segment becomes its own note |
| `⌘ + U` | Remove formatting and inline imagery from the selected range or current note |
| `⌘ + X` | Cut selection (default), or cut whole note when no selection |
| `⌘ + V` | Paste note as sibling (when the clipboard holds a copied note; scrolls new note into view). If the selected note has no visible content and no children, paste replaces it; its right-click menu then offers `Paste ▸ Paste Into Note` first (and `Paste Child Note`) instead of `Paste Sibling Note`. |
| `⇧ + ⌘ + V` | Paste note as child (when the clipboard holds a copied note; scrolls new note into view) |
| `⌘ + Backspace/Delete` | Delete the selected note |
| `⌘ + Z` | Undo text/tag edits locally, or undo the latest saved mutation when the active editor has no local edit history |
| `⇧ + ⌘ + Z` or `⌘ + Y` | Redo text/tag edits locally, or redo the latest saved mutation when the active editor has no local edit history |

- What is pasted decides, never the last ⌘C: anything else (another app's text, dictated words) pastes as text, sanitizing external HTML.
- Dictated text pasted into a note can end with tags: everything after the phrase "start tags" (set in `Dictation Settings…`) is added to the note's tags. The full rules are in the dictation help topic.
- When note paste replaces an empty target, the target keeps its search-context tags and merges in copied root tags with case-insensitive dedupe.
- A pasted copy keeps each copied note collapsed or expanded as it was when copied (the root and every child); filling an empty note gives it the copied root's state.
- A saved whole-note paste resets the local editor history baseline so the next Undo reaches application history.
- A password copied from `Generate Random Password…` is hidden as it is pasted: with no note open it becomes a new `@password` note shown as dots; in the open note it goes in as a password and the note closes.
- See `docs/ui/paste-sanitization.md` for the full policy.
- References are made by typing `[[` (or `![[`), Link to… or Embed…; the note copied last is the first suggestion. `⌘ + R` and `⇧ + ⌘ + R` pasted references until 2026-10-26 and now do nothing.
- See `docs/ui/references.md` for full reference behavior.
- `⌘ + S` splits the current editing note at the caret or selection; a caret at the front creates a blank note above, and a caret at the end creates a blank note below.
- `⌘ + S` no-ops when the entire note is selected or when split would produce no content segment.
- `⌘ + S` trims selection-edge empty nodes/whitespace so generated split notes do not get a synthetic leading blank line.
- `⌘ + S` records the full split as one undo/redo step.
- `⌘ + U` removes formatting and inline imagery from the selected range, or from the entire active note when no text is selected. Whole-note removal rewrites stored content into plain HTML while preserving links, removes all inline images plus global and scoped Add Style meta tags, and removes scope delimiters that no surviving wrapped tag still uses. Range removal deletes intersecting inline images and splits scopes around the selection so formatting outside it remains. Semantic tags such as `@todo` remain.
- `⇧ + ⌘ + ↑` is server-authoritative: for filtered/search views it inserts the root note at the top of the visible root view without corrupting the underlying root-order links.
- In any non-normal sort order, root-note reordering is disabled for drag/drop, `⌘ + ↑`, `⌘ + ↓`, and `⇧ + ⌘ + ↑`. Child-note reordering still works.
- While the single-note tag bar is focused, note-level edit shortcuts still target the current note: create sibling/child, delete, move up/down, move to top, indent/outdent, split, unformat, and note copy/cut/paste.

### Dropping a link from a browser
- Drag a link from any browser window onto MetaList: a link on a page, or the page itself by the site icon at the left of the address bar.
- On the notes, or on a folder in the folder tree: a new note at the top holding the address alone, filed in that folder. It shows the page's title, as any web link does, once MetaList has fetched it.
- While a note is being edited, the address goes into that note: at the drop point when let go on its text, otherwise at its caret.
- Several links dropped together (several tabs dragged from Firefox) make one note each, in order.
- Tracking parameters come off, as for a pasted link. Only `http` and `https` addresses become notes. A link dragged from inside MetaList makes no note, and text dragged from a page is not a link.

### Saving
- A note saves when you leave it (`Esc`, a click elsewhere, opening a menu or a dialog), and by itself 10 seconds after you stop typing.
- It saves at once when the page is hidden: another tab, a minimized window, the browser in the background on a phone. You stay in edit mode, the caret where it was.
- Closing or reloading the page with typing not yet saved makes the browser ask first ("Leave site?", in the browser's own words, which MetaList cannot change). **Stay** goes on editing, the typing saved meanwhile, so closing again does not ask. **Leave** still sends the save; only a very long note, whose save is over 64 KiB, can lose its last seconds of typing that way.
- Tags typed in the tag bar and not saved yet count as the note's text does.

### General Shortcuts
| Shortcut | Action |
|----------|--------|
| `Enter` | Add new note at top (when not editing) |
| `⌘ + /` | Open command palette |
| `⌘ + F` | Find in the list: the find bar finds text in the notes the list shows, also far below what is loaded and inside folded notes, and marks each match. `Enter` / `⌘ + G` goes to the next match, `⇧ + Enter` / `⇧ + ⌘ + G` to the previous one, `Esc` closes it. While editing, it saves and leaves the note first; in a dialog it stays the browser's find. See `docs/ui/find.md`. |
| `Tab` | Focus the search input and select its full query (view mode only) |
| `1`…`9` | Switch to the search context the list gives that number (view mode only: never while a note, the search box or any field is being typed in, or a dialog or menu is open; a number with no context, or the one already shown, does nothing) |
| `?` | Open keyboard shortcuts / cheatsheet (idle mode) |
| `⌘ + Z` | Undo |
| `⌘ + Y` | Redo |
| `⌘ + +` / `⌘ + −` | With the pointer on a picture or diagram: Make Bigger / Make Smaller, viewing or editing; elsewhere the page zooms as usual |

On macOS, `⌘ + Y` normally opens Safari History rather than performing native text redo. MetaList intercepts it while editing and maps it to the active editor's local redo operation; this does not call the server.

- When a non-normal sort mode is active, a gray chip at the right end inside the search input names it (`A–Z`, `Created ↑`, …), with an `×` to return to normal sorting.
- These dismissible chips are **view indicators**: sorted notes, a date range, a Notes with files filter and Untagged notes inside the search input; reference views (Source note, Reference, All references) centered in the bar in place of the input. Entering or leaving them applies note changes immediately, without appearance/disappearance or collapse animations; only reference views slide the list.
- Scroll restoration preserves an exact top position without delayed anchor alignment. Resetting a view cancels pending scroll restores from its previous content.
- The virtual folders and the AI chat open and close with pull tabs at the bottom corners: the folders tab (stacked folders above an arrow) on the left edge, the chat's (a speech bubble above an arrow) on the right; open, each sits on its panel's edge. The folder tree is a full-height panel at the left; drag its right edge (above the tab) to change its width, or focus the edge and use ← → (24px), Home (narrowest, 160px) and End (widest). With the chat open, the tree hides when the window is too narrow for it, 480px of notes and the chat; a narrower tree fits in a narrower window. The command palette switches both too (Show/Hide AI Chat, Show/Hide Virtual Folders). The folders tab only shows or hides the tree: the search context shown and its search stay as they are, switching search contexts leaves the tree shown or hidden, and a reload keeps it. A search context whose search names a folder has a folder icon in the list of search contexts. Clicking a folder makes it the search of the context shown (`Projects/`, replacing what was typed), which finds that folder and every folder below it; typing more narrows within it (`Projects/ @todo`), and clicking the only chosen folder again or `/` empties the search. ⌘-click (Ctrl-click on Windows and Linux) adds a folder to the search or takes it out, keeping the rest: `Projects/ @todo`, ⌘-click Archive, gives `Projects/ Archive/ @todo`; ⌘-click on `/` takes every folder out and keeps `@todo`. Every folder named in the search is marked in the tree, in every OR part. To keep a search before clicking a folder, + makes a copy of the search context first. Renaming or moving a folder renames it in searches and search links; deleting one leaves them as typed. Under a search, a folder's count reads matching out of total, like (3/17), and a folder with no matching notes is dimmed but stays; hover a count to see it in words. Right-click a folder for Delete Folder…: the folder comes off its notes, and "Also delete its N notes and their M files (size)", ticked at first, deletes the notes and the files only they use in the same step; untick it to keep the notes.
- Search contexts always show: a white outline icon of two cards and a magnifier marks the black trigger region left of the search field. Its left inset matches the results count's right inset. Hovering that region or icon opens the search-context overlay, which remains available while hovering over the dropdown itself. Creating a blank tab with `Enter` does not dismiss the overlay. Open search suggestions render above the tabs.
- Left/right side lanes hide at narrower desktop widths before they can overlap the centered notes column.

### Find in the List
- `⌘ + F` (`Ctrl + F` on Windows and Linux) opens MetaList's find bar, under the search controls at the right. Unlike the browser's own find, it also finds text far below the loaded notes and inside folded notes.
- It finds what notes show (their text, the text of expanded embeds), in any case and inside words, in the current search context's notes in list order. It does not find tag names or tag-bar comments (search does) or the grey placeholder lines a search leaves. A PDF whose text holds the words is one match, showing a line of its text under its card; a Mermaid diagram whose code holds them is one match too, its labels marked, or the diagram outlined when only its code has the words.
- The count reads like `3 of 12`; `3 of 50+` means more may lie beyond what has been read, since find reads 50 matching notes at a time. `No matches` dims the arrows.
- `Enter` / `⌘ + G`: next match; `⇧ + Enter` / `⇧ + ⌘ + G`: previous; both wrap. A match in view does not scroll; one out of view moves just into view. A match inside a folded note opens that note for the moment only (its saved collapse stays) and folds back when find moves on or closes.
- `Esc`, the `×`, or clicking into a note closes find and clears its marks. The palette command `Find in List` opens it too.

### Replace Text
- `Replace Text (Global)…` in the menu, also `Replace Text Everywhere…` on the right-click menu of the space around the notes, replaces text in every note of the vault, whatever the search (fixing a misspelling everywhere: `cappucino` → `cappuccino`). With the find bar open, Find starts with its text; its count can be larger than find's, which counts only the current search.
- It matches as find does: in any case and inside words; a space at an edge of what you type limits it to a whole-word edge on that side. Each match keeps its case: `Cappucino` at a sentence start becomes `Cappuccino`, `CAPPUCINO` becomes `CAPPUCCINO`. Type capitals in Replace with only to change the case itself (`iphone` → `iPhone`).
- Before you press it, the button says how many replacements it will make in how many notes ("Replace 14 in 9 Notes"), or `No Matches`, dimmed. Replace with may be empty, which removes the matches.
- Only the notes' own words change: never tags, web addresses, links to notes or files, file names, or a word split by formatting. Notes that hold a password are left alone.
- One `⌘ + Z` undoes the whole replace.

### Tag Suggestions
- Suggestions appear only when the tag bar is focused.
- Prefix behavior mirrors search suggestions (segment-aware while typing, co-occurrence after a space).
- Top suggestions interleave the strongest content matches with the strongest direct co-occurrence hits from the current explicit non-meta tags before the broader hierarchy/context fallbacks.
- A super tag (a tag used with values, like `breakfast-burrito:calories=800:fat=10g`) is offered twice wherever the tag bar suggests it, empty or while typing: first with the values from the most recently created other note that wrote values on it (units as written), then bare. Once the whole tag name is typed, only the version with values is offered. Accepting inserts the text as if typed; the values can be changed before leaving the note. Only values written on a note's own tag line count, never inherited ones.
- For blank-prefix suggestions, content-hit candidates whose matched segments are already covered by an explicit or inherited tag are suppressed as redundant.
- Literal segment hits can surface connector-separated tags, but low-signal glue segments like `and`, `no`, `of`, `the`, `to`, or `up` do not count on their own. They still contribute to exact full-phrase literal matches, so `No Kings` can strongly promote `no-kings` even though bare `no` would not.
- One meaningful word of a tag's name in the note is enough to offer the tag, whatever its length: a note reading `cosmic` is offered `cosmic-breakfast-burrito`, and `burrito` alone offers every burrito tag. How much of the name the note holds decides the order (more of it comes first), not whether the tag is offered. Small words such as `of`, `the` and `to`, and numbers of one or two digits, name nothing alone: `gpt-6-astra` is offered from `GPT` or `Astra`, not from `6`. A number of three digits or more counts as a word: a note reading `206` is offered `206-burger`.
- For connector matches, the candidate covering the longest contiguous portion of the note is ordered first: fewer unmatched connector segments beat more padded tags, and prefix-aligned partials beat suffix-aligned ones when coverage otherwise ties.
- Lowercase one-letter connector segments still count as noise. Uppercase one-letter segments can still match as meaningful literals for entity-like tags, but prose-like `A` and `I` are treated as noise.
- For otherwise tied literal content hits, more structured/specific tags beat broader plain words; frequency then breaks structurally equal ties before content position, raw tag length, or alphabetical ordering.
- Full multi-segment phrase hits rank above single-segment hits, so note content like `databricks workspaces` prefers `databricks-workspaces` over `databricks` or `workspaces`.
- Surrounding prose punctuation is ignored for content matching, so content like `(github?)` still promotes `github`.
- When the active prefix starts with `@`, matching meta-tag suggestions are ordered by notebook usage frequency (note count), with alphabetical tiebreaks for equal counts.
- Case-equivalent tags are collapsed in the suggestion list, and the most-used spelling is shown.
- Ontology-equivalent tags are collapsed the same way: only the most-used eligible synonym explicitly written in tag bars is shown, unless the current prefix only matches a less-common synonym variant.
- Tags already present via explicit tags, inheritance, or ontology inference are suppressed unless they match the prefix (then they appear at the bottom).
- Suggestions may render above the tag bar if space below is tight, but the list still keeps the same best-on-top ordering and initial scroll position.
- Arrow keys move selection; `Enter` accepts the selected suggestion without adding a trailing space.

### Command Palette Utility Entries
- Show/Hide AI Chat (label reflects current visibility)
- AI Agent Settings… (tabs: Keys for each provider's API key, Privacy, Reading for web access and the share of the model's window to use, Tagging; model and thinking level are selected beside chat Send)
- Back Up Now… (opens Backup Settings, where you choose one backup folder, select the vaults to include, set retention, and then run the backup; typing `backups` in the palette also matches it, and the completion modal shows archive size)
- Restore from Backup…
- Download Your Own Copy… and Remind Me to Keep My Own Copy (only on the hosted service, in place of the three backup commands above: the whole vault as one encrypted backup file, saved through the browser)
- Log Out… (this browser or device; tick Sign out every device to sign out all, which locks a vault with a password)

Several browser tabs and devices can have one vault open at once. Each keeps its own place (the search context it shows, its scroll, its reference pages); the notes and the list of search contexts are shared, and a change made in one shows in the others at once in another tab of the same browser, within a second in another browser and within 2 seconds on a phone, without moving what they are looking at. A change waits while you scroll, drag, or have a menu, dialog or Find open.

One editor per root note: while a note (or any note under it) is being edited in one tab or device, its whole top-level note shows a pencil on its top-left corner in the others, and changes to it there are refused (editing, ticking, collapsing, deleting, moving notes in or out); moving the note itself among the others still works. Clicking it takes it over: the other device's typing is saved and its editing ends, then your click goes ahead (editing where you clicked, or collapsing, ticking a box and so on). A search being typed in one tab locks that search in the others showing the same search context until typing pauses for 5 seconds.
- Generate Random Password…
- Keyboard Shortcuts
- Version info… (also found by typing `update`, `upgrade`, or `release`; checks PyPI and offers an update for supported uv installations when behind)
- Memory usage… (also found by typing `memory`, `ram` or `mb`; the vault server's memory and the notes it holds decrypted)
- Note Layout & Appearance… (top-level size, child indentation, vertical spacing and note corners)
- Report a Problem… (when MetaList is slow or does something unexpected: type a sentence or two, Export saves a report of the last 10 minutes to send to whoever helps you; every word of notes, tags and searches is replaced by x's or random letters, only the sentence typed stays readable. When something goes wrong, a card says "Something went wrong." with Reload (saves the note being edited first), Report… for the same report, Details ▸ for the technical text, and × to keep working)
- Export Problem Reports… (shown once a report is kept; MetaList keeps the last 20, encrypted in a vault with a password; pick some, saved as one file)

> Note: On Windows/Linux, use `Ctrl` instead of `⌘` (Command)

App menus close with `Escape` (only the menu: a note being edited stays in edit mode) or an outside click. The right-click menu also closes once the pointer moves about 28px away from it and any open submenu, like the search-context overlay; small movements just past its edge keep it open. Every modal has a standard upper-right circular `×` matching full-screen note view and also closes with `Escape` or an outside click. Dismiss-only footer `Close`/`OK` buttons are omitted; `Enter` still submits a modal's declared primary workflow action.

A note's tags show in its tag bar while it is edited; the list shows none. There is no setting to show tags in the list (the grey tag column was removed in December 2026: with many tags it cluttered every note).

## Tag Bar Syntax
- See `docs/ui/tag-bar.md` for the full grammar (tokens, wrappers, and `/* ... */` comments).
- Leaving the tag bar (Tab toggle or click-away) sanitizes the value by removing incomplete/broken items.


### Update notifications
Each document load/refresh starts a fresh server-side PyPI check in parallel with app startup, including on the login page. Once authenticated and ready, a newly discovered release shows a dismissible reminder-style notice linking to Version Info. `pref.update_notice_version` remembers the displayed release using vault preferences, so refreshes do not repeat it. Failed checks leave the app usable and Version Info offers Check Again. Version Info also checks when opened.

Update is a deliberate action: it preflights the reviewed release, creates verified immutable backups, and restarts all vaults. The modal displays progress and a Reload action on completion. Closing/reopening it in the same page resumes the accepted job. Job status can be read using its opaque ID after restart, but starting an update requires authentication. Source checkouts and unmanaged installs show the eligibility reason. After a post-shutdown failure, inspect the updater output/log and restart with `metalist`; automatic rollback is not provided.

## On a phone

Under 640 px wide (a phone on the local Wi-Fi, opening the vault's address at the computer's `.local` name, such as `https://Thomass-MacBook-Air.local:9443`, which MetaList's startup lists for each shared vault) MetaList is the notes on a smaller screen: they can be edited, and ＋ adds a note. To stop Safari's warning for good, the phone trusts MetaList once: open `http://<computer>.local:<the vault's HTTP port>/metalist-root.cer` in Safari and allow the profile, install it under Settings → General → VPN & Device Management, then turn on "MetaList on <computer>" under Settings → General → About → Certificate Trust Settings. A new address or a renewed certificate then needs nothing more. At the top, the search-contexts icon lists the search contexts, and the search bar beside it holds the search as text, with the view pills; tapping a tag, there or in a note's tags, selects it whole, so delete removes it. Notes show below without tag chips. Each level of a note sits a little right of its parent, a fixed step; a pinch zooms the page as in any web page. Tapping a note edits it, as a click does on a computer, with its tags showing under it; tapping another note switches to it, and tapping outside the notes leaves it. A tap on a link opens it. The ☰ button at the bottom left acts, while a note is edited, on that note, grouped as on a computer (Copy Note, Paste Sibling Note, Add ›, Move ›, Outline › with Indent and Outdent, Delete Note; while typing, ☰ opens on top of the keyboard and the keyboard stays); with no note edited it offers Sort by ›, Date Range ›, Notes with Files › and Untagged Notes instead. Near the bottom are Undo and Redo, which step back and forward through the saved changes as Cmd+Z and Shift+Cmd+Z do on a computer (a deleted note comes back with Undo), then Lock (signs out every device) and Sign Out (this phone; the vault stays picked). While typing, the bottom bar sits on top of the keyboard, so ☰ and ＋ stay in reach (in the AI chat box it stays behind the keyboard). There is no long-press menu. The bar at the bottom reads folders · ☰ · ＋ · AI. ＋ adds a note at the top, ready to type in, with the current search's tags, as Enter does on a computer. The folders button slides the folders in from the left, and the AI button the chat from the right; the button you came in with becomes an arrow back, and a sideways swipe works too. Tapping a folder shows it. In the chat, tapping an answer offers Copy Response and Save as Note (the answer as a note at the top, with the search's tags). A password shows as eight dots with its eye: tapping the dots copies it, the eye shows it. While editing a note, ☰ also offers Attach File…, which takes a photo from the camera or the library. Editing tag relationships and rules, managing vaults, creating reminders and AI settings are desktop only. Safari's Add to Home Screen opens MetaList full screen, and iOS saves the password per vault.
