# Formatting and attachments

Use this reference to explain MetaList accurately. It describes user capabilities,
not permission or tools for you to execute every operation. You can answer and
request one supported menu/dialog opening. You cannot submit a form, change
settings, run a shell command, or mutate notes through this help response. Do not
claim that you inspected current notes or settings: none are supplied here.
Prefer user-facing steps over implementation details. If the reference does not
answer a question, say what is unknown; do not invent syntax or controls.

Sources: docs/ui/content-formatting.md

What pasting into a note does (formats tagged at once, likely formats offered on a
card, formatted pastes) is in the pasting help topic.

# Note Content Formatting (Meta Tags)

## Overview
- Note content is stored as HTML (`notes.content`).
- The server can apply **view-only** formatting transformations based on **meta tags** (tags starting with `@`) in the tag bar (`notes.tags`).
- **Editing vs viewing:**
  - When a note is being edited by the current client, the server sends **raw content** so all delimiters remain visible.
  - Otherwise the server sends **rendered view HTML**, which may consume delimiters and wrap regions in styling spans.
  - Note references (`[[UUID]]`) are rendered only in view mode.
- `⌘ + U` removes formatting and inline imagery from the selected range, or from the entire active note when no text is selected. The editing context menu's **Remove Formatting** uses the same selection behavior. Range removal deletes intersecting inline images and splits scoped delimiters around the selection so the surrounding text keeps its styles. Fully selected headings and other presentational blocks become neutral blocks; their line boundaries and links remain intact, and unselected blocks retain their formatting. Leading/trailing whitespace inside a copied heading does not need to be selected. Partial block selections use plain-text spans to override inherited heading/block typography only on the selected words; surrounding text keeps its formatting and no extra line breaks are introduced. Those spans survive saving and follow the note-size preference. Whole-note removal strips rich-text HTML and all inline images while preserving links, and removes the visual and renderer meta tags offered by Add Style. It trims blank lines from both ends and reduces internal blank-line runs to at most one empty line (two line breaks); ordinary single line breaks remain unchanged. Visible line and paragraph breaks remain intact, including literal newlines previously rendered by `white-space: pre-wrap` formatting.
- A delimiter remains when another surviving wrapped tag still uses the same bracket type and depth. Semantic tags such as `@todo`, credential tags, comments, and ordinary tags are preserved.
- The actively edited note's context menu exposes the same selection-aware operation as **Remove Formatting**, directly beneath **Add Style**.

## Embedded Note References
- Syntax: `[[UUID]]` (an older `![[UUID]]` to a note reads the same).
- In **view mode**, a note whose only content is the reference is an embed: it shows the referenced note and its subtree in place, tinted, drawn as the main tree draws notes. With other content in the note, the reference is a link (`title ↗`) in its line.
  - Each note in an embed shows its saved collapsed/expanded state, with its own arrow where it can collapse; the holder folds as its source (see `docs/ui/references.md`). Exports show the whole subtree.
  - Missing UUIDs render a "missing reference" marker.
  - Circular reference chains render a "circular reference" marker and stop at that point.
- In **edit mode**, the token remains literal text (`[[UUID]]`).
- Full reference behavior and shortcut workflow: `docs/ui/references.md`.

## Links In View Mode
- Bare `http://...` and `https://...` text in rendered note content is auto-linked in view mode.
- Pasted URLs lose their tracking parameters, silently: `utm_*` and the usual click ids (`fbclid`, `gclid`, `msclkid`, …) on any site, plus per-site junk such as Amazon's `/ref=` and search trail, YouTube's `si`, Google's search bookkeeping, X's `s`/`t`. This applies to a URL pasted as text, URLs inside pasted prose, and the links in pasted HTML (and their text when it is the URL); typed text and existing notes are never changed, and parameters that are the page (`v=`, `q=`, `id=`, a gift-link key) stay. Undo restores the paste as it was.
- Every web link looks the same: the site's icon, the link's text, then ` · domain`. A bare address (alone on its line or inside a sentence) shows its fetched title as its text once MetaList has it; a link with its own text (pasted with its label, or Markdown `[text](url)`) keeps its text and gets the icon and domain. Links that are not web pages (email, in-note links, note references) stay as they are.
- A link to a site an ancestor already links to shows only its text (video chapters: `0:57 Starter`); subdomains and `youtu.be` count as one site. Exports match.
- Compact note-reference previews reuse the same standalone URL rule, including collapsed embeds and expanded embed source links.
- A titled link shows its site's icon before the title, as tall as the text; in the dark theme on a small light tile. The server fetches each site's icon once (the icon its front page declares, an SVG one drawn as a picture, else `/favicon.ico`); the browser never contacts the site. A site without an icon shows the title alone and is asked again after 1 day, 7 days, then monthly. Icons are encrypted like link titles. `Retry Failed Link Titles…` does not retry icons.
- An address whose title is unknown, failed or unsupported renders as a raw URL link. Failed standalone lookups can expose their status/retry timing through the browser's normal hover tooltip.
- Lookups are polite to each site (the hostname without `www.`): one request to a site at a time, at least 2 seconds apart, so a note full of links to one site does not trip its rate limit. A site that answers HTTP 429 (too many requests) is left alone for its `Retry-After` time (1 minute to 6 hours; 10 minutes when it gives none), and lookups of its other links wait until then without being recorded as failures. The rate-limited link itself is retried after 10 minutes, 1 hour, 6 hours, 1 day, then weekly.
- Title fetches are server-side background work; note rendering never waits on network I/O, and edit mode always shows the original stored URL. When background fetches complete, the server increments a link-title revision exposed by `/api2/auth/status`; the browser polling loop batches those changes and triggers a view refresh so newly resolved titles appear without a manual page reload.
- While editing, the existing 500 ms inactivity check observes the current draft and requests title prefetch after it remains unchanged for at least 600 ms (typically 1–1.5 seconds after input). `POST /api2/notes/link-titles/prefetch` uses the same view-formatting eligibility and background fetch cache without saving the draft or replacing editor HTML. Identical drafts are requested once per editing session; typing and pasting restart the pause.
- Leaving edit mode always completes a view refresh, including when another view request is in flight. Title revision refreshes defer while editing, then require a refresh so slower lookups appear automatically without disturbing typing.
- Links to Reddit, YouTube (including `youtu.be`), Vimeo, TikTok, Spotify and SoundCloud first ask the site's public oEmbed service, the preview service those sites provide, for the title. It gives the real post or video title where the page itself is blocked for automated requests or built by JavaScript. The request is paced like any request to that site. A link that forwards elsewhere (a Reddit share link such as `/r/…/s/…` forwards to its post) is also looked up at each address it forwards to. When the service has no usable answer (not a post or video, removed, private), the page is read as for any other site. X is not included: its oEmbed service returns no title.
- Otherwise, title extraction is generic HTML metadata parsing (`og:title`, `twitter:title`, `meta name=title`, `itemprop=name`, and `<title>`).
- A title that is only the site's name ("Reddit" for reddit.com, "YouTube", "BBC" for bbc.co.uk, or the domain itself) says nothing the domain does not; it is treated as no title, so the link shows its URL (Reddit's URLs name the subreddit and post). Reddit's generic page titles ("Reddit - Dive into anything") count as no title too. Saved ones are cleared at the next login.
- Challenge/interstitial titles such as verification, browser-check, or access-denied pages are treated as `no_title` and cleared from existing cache rows on startup/login so they fall back to the raw URL instead of being displayed as valid page titles. So are login, consent and not-found pages, also when the site adds its name: a title is split at the site-name separators (`|`, `·`, `–`, `—`, and ` - ` with spaces) and is not a real title when a part is only a phrase such as "Sign in", "Log in", "Sign up" or "Page not found" ("Sign in - Google Accounts", "Log in | LinkedIn"), or when it contains "before you continue" (YouTube's consent page) or "log in or sign up". Titles that merely mention these words ("How to sign in to Gmail") are kept.
- Existing rendered anchors are normalized to open in a new browser tab.
- Clicking a rendered note link (including its title/domain spans) leaves the note in view mode; links do not initiate note dragging. Links inside the active editor keep normal editing behavior.
- Internal hash-style anchors used by MetaList note-reference UI are left unchanged so in-app reference navigation still works.

## Content Wrappers
- Wrappers in note content are semantic markup regions:
  - `{{...}}`, `[[...]]`, `((...))`
  - Depth 1–3 is supported (e.g. `{{{...}}}`).
- Wrappers in content are **only consumed/hidden** in view mode when there is a matching *scoped wrapper tag* in the tag bar.
- If there is **no matching scoped wrapper tag**, wrappers are treated as literal text and remain visible even out of edit mode.
- When a matching `[[...]]` scoped wrapper tag is active, `[[...]]` is formatting syntax, except that `[[UUID]]` containing exactly a note or file UUID is always a link. `![[UUID]]` still renders as an embedded reference.

Scoped wrapper tags do not need to be meta tags:
- Example: tag bar `[foo]` causes all `[...]` regions in the note to render without the brackets in view mode.

## Meta Tags

### Global meta tags
- A meta tag with no wrapper applies to the entire note content.
- Example: `@red` makes the whole note red.

### Scoped meta tags
- A wrapped meta tag applies only to content wrapped with the same bracket **type** and **depth**.
- Examples:
  - Tag bar: `{{@monospace}}` → applies to `{{...}}` regions.
  - Tag bar: `[[[@red]]]` → applies to `[[[...]]]` regions.
- Depth must match exactly:
  - `[[...]]` matches `[[@tag]]`
  - `[[...]]` does **not** match `[@tag]` or `[[[@tag]]]`
- A selected scope may cross multiple editor blocks/lines. View rendering closes and reopens visual formatting spans at each block boundary so every selected line keeps the style without producing invalid HTML.

Multiple tags can appear inside the same wrapper token (space-separated), and all recognized meta tags apply:
- Example: `{{@red @monospace}}`

Other (non-meta) tags may also appear inside wrapper tokens (e.g. `{{foo bar}}`). Those tags are currently inert for formatting, but the presence of the wrapper token still enables consuming the matching content delimiters in view mode.

### Nesting
- Scoped regions can be nested within each other.
- If the tag bar contains multiple scoped meta tags, the rendered view content may contain nested spans.
- Crossing basic-format scopes are supported as well. A range such as `[[bold {both]] italic}` is rendered by closing and reopening the crossing style so the overlap becomes valid nested HTML.

## Initial meta tags
- `@monospace`: renders the (scoped) region using a monospace/code font.
- `@red`: renders the (scoped) region in red.
## Basic formatting tags
- `@heading`: increases font size and weight.
- `@quote` (2026-10-31): a quote as Markdown draws one, indented with a grey bar at its left (lighter in the dark theme), in Add Style as **Quote**. On a whole note it quotes all of it; folded, the note shows its first line with the bar. Scoped (`((@quote))`, any bracket and depth) each region is a quote block: a region mid-line breaks out onto lines of its own, the text before and after it on lines of their own, and a region over several lines draws one bar. The line break right after a region is dropped, since the block's end already ends its line (`_without_breaks_after_quotes`). The Obsidian import writes quotes and callouts with it (`PLAN.md`). Tests: `test_content_formatting.py`.
- `@bold`: renders bold text.
- `@italic`: renders italic text.
- `@strikethrough`: renders struck-through text.
- `@serif`: renders with a serif font.
- `@green`: renders text in green.
- `@blue`: renders text in blue.
- `@grey` (or `@gray`): renders text in grey.
- `@highlight`: adds a fluorescent-yellow, slightly irregular marker stroke behind the text.
- Ontology implication rules can add these formatting tags implicitly (e.g. `bug => @red`).

## Footnotes
- `@footnote` is scoped only: an unwrapped `@footnote` has no effect on the whole note.
- Example: content `blah{{foo}}` and tag bar `{{@footnote}}` renders `blah` with a superscript `[1]`, followed by an always-visible **References:** section containing `[1]: foo`.
- Numbers follow first appearance within each note and update automatically. Identical footnote text reuses its first number and reference row, including across scopes with different visual styles; the first occurrence determines the reference styling. Links or images with different destinations remain separate references.
- Footnote and AI-reference sections use smaller body text, regular-weight reference numbers, and lighter headings; inline citation numbers use medium-weight superscripts.
- Clicking a superscript smoothly scrolls to and focuses its reference in that same rendered note. Collapsed previews retain the first line’s footnote markers; clicking one expands the note before scrolling to its reference. The References section stays hidden while collapsed. Reduced-motion preferences disable the smooth animation.
- Bare addresses in reference bodies show `title · domain` too, once the title is fetched; custom link labels stay.
- Reference bodies preserve rich content and render Markdown links without requiring `@markdown` on the whole note. Scoped visual styles and selections across paragraphs are supported.
- Spaces immediately before footnotes are hidden in view mode: `and even {{moar stuff}}` renders as `and even` immediately followed by its superscript. For scopes mixed with ordinary text, line breaks and spaces after the marker remain intact.
- A line or paragraph containing only a footnote attaches its marker to the preceding visible paragraph. Consecutive footnote-only lines attach to the same paragraph; empty continuation blocks of long footnotes are removed. The following prose keeps one paragraph break, without accumulating empty lines. A footnote at the start of a note keeps its marker in place. The original line and paragraph layout remains unchanged while editing.
- While editing, all original content, spaces, and delimiters remain visible; generated numbers and References are never stored in the note.
- Select text while editing, then right-click → **Add Style → Footnote**. The action reuses an existing dedicated footnote scope when available. It is hidden without a selection.
- **Remove Formatting** also removes footnote tags/scopes and leaves their original text in place.

## Size meta tags
- `@size=0.1`, `@size=0.25`, `@size=0.5`, `@size=0.75`, `@size=1.0`, `@size=1.25`, `@size=1.5`, `@size=2.0`, and `@size=3.0` scale the whole note or matching scoped region in view mode without modifying image bytes or file metadata, up to the width of the note or embedded note it is in and never past it. Any image shrinks to fit that width, keeping its shape, in MetaList, exports and prints. A size is a fraction of the size that fits: an image wider than its note fills it at `@size=1.0`, and every smaller step shows as that fraction of the note's width.
- Inline-image context menus expose **Make Bigger**, **Make Smaller**, and **Reset Size** in both edit and view modes. View mode refreshes immediately; edit mode shows the updated raw delimiters and numeric tag, keeps the caret where it was (also right beside an image: a caret after the image stays after it), and ⌘Z undoes the size first. While editing, images show at their size too (as outside edit mode, images only): at once after a menu resize, and about half a second after typing a size tag or a brace pauses; the display zoom is never saved. With the pointer on a picture or diagram in the list, **⌘+** and **⌘−** (Ctrl+ and Ctrl− off a Mac) do the same as Make Bigger and Make Smaller, viewing or editing, again and again without moving the mouse; the menu shows them beside the two items. Anywhere else the keys zoom the page as usual. The key is known by its place on the keyboard (`event.code`), and the picture by where the pointer last was (`handleImageResizeShortcut` in `context-menu-events.js`); tests: `shortcutCase` in `scripts/browser-image-menu-regressions.mjs`.
- Stored image-file embeds expose the same actions in view mode. Reset removes `@size` and removes delimiters only when no surviving tag owns that scope.

## List meta tags
- `@bullets`: renders the note's immediate children as a bulleted list in view mode.
- `@numbered`: renders the note's immediate children as a numbered list in view mode.
- Only direct children are affected (grandchildren are not).

## Credential meta tags
- `@username`: renders the note content as a credential row in view mode: a user icon (hovering it says Username), then the value; clicking it copies it; no eye. Like `@password`, the note is never sent to the AI, and exports and prints hide it unless the user includes it.
- `@password`: renders the note content as a credential row in view mode: a lock icon (hovering it says Password), then `••••••••` (eight dots, whatever its length) and an eye; clicking the dots copies the password. The real value is never the page's text until its eye is clicked: it is only in the value's `data-copy-value`, so it can't be selected, found or read aloud, and a screen reader says "Hidden password" (the maintainer, 2026-11-03: before, it was its text, blurred, which hid it from a glance but not from the page). The eye shows the value in a monospaced font (to tell `l`, `1` and `I` apart) until the next thing you do: the eye again, a click anywhere else (its value too, after copying), any key (Escape too), or leaving the window (the maintainer, 2026-11-03); no timer, and it stays shown while the view redraws under it. Showing one hides any other: each row has its own eye (the note's own row, a link to it, an embed, a floating window). A reload or logging out (locking) hides it too. It hides once a press is released, so what the press is on doesn't move first. The value is monospaced and its eye sits right after it, so the eye shifts while a password shows; a folded note puts it where an open one does (the maintainer, 2026-11-04: next to the dots, which row an eye is on takes no looking; a fixed 24-character space and a column at the row's edge were tried before). The eye is named "Show password"/"Hide password" (`aria-pressed`); Enter and Space press it. Editing the note shows the real text. A floating window's title shows the dots. Exports and prints hide it as `••••••••` unless the user chooses to include passwords there, which then shows them as text. A link to an `@password` or `@username` note (a reference among other text) is this row, eye and all: clicking the value copies it, and the rest of the link goes to the note; exports, prints and the AI show `••••••••` (2026-10-26). `app/services/credential_display.py` (`CredentialDisplay`: dots in MetaList, hidden, or shown in an export).
- `@secret` (the maintainer, 2026-12-06): the note's text is blurred in view mode, with an eye right after it that shows it sharp until the next thing you do, as a password's eye does (the eye again, a click anywhere else, any key, leaving the window; one shown at a time). Showing it moves nothing. `((@secret))` (any wrapper) blurs each such region of a line, each with its own eye. It works with every renderer (Markdown, CSV, code…): a block, such as a Markdown note, has its eye on the line under it. Editing the note shows its text plainly. Unlike `@password`, the text stays the page's text (blurred, not replaced): it hides it from a glance, not from the page. Like `@password`, the AI never sees the note or the notes under it, a region's note too, whatever the privacy settings say . Remove Formatting keeps it. Exports and prints show it plainly (they have no eye).
- Click to copy: clicking a copyable value (`@copyable`, `@username`, `@password`) copies it, with a short green flash; there is no copy button (the maintainer, 2026-11-04: copy buttons were tried on 2026-11-03 and dropped, clicking the value is what the maintainer wants). A `((…))` region copies the region. A click that selects text or lands on a link inside it copies nothing. Exports and prints copy on click too.
- Text never runs out of its note, in MetaList, exports and prints: a word too long for the line (a token, a hash, a long URL) breaks at the note's edge, and code, `@json`, `@diff`, CSV and Markdown code blocks wrap their long lines, keeping spaces and indents, instead of scrolling sideways.
- These are view-only: in edit mode you see just the raw value.

## Email meta tags
- `@email`: renders the note content as an email row in view mode: an envelope icon (hovering it says Email), then the address.
- Clicking the value opens the system email client (`mailto:`).

## Status meta tags
- `@todo`: renders the note content with an unchecked box icon in view mode; clicking the icon toggles the tag to `@done`.
- `@done`: renders the note content with a checked box icon in view mode; clicking the icon toggles the tag to `@todo`.

## Markdown meta tags
- Markdown follows standard Markdown (CommonMark with GitHub's tables, task lists and footnotes). Extras on top: Obsidian's callouts, `==highlights==` and `[[links]]`, LaTeX math, Mermaid diagrams.
- `@markdown`: renders the note content as Markdown in view mode on the server.
- Scoped Markdown renders only the matching wrapped region.
- Lists nest by indent: an item two or more spaces (or a tab) deeper than its list sits inside the item above it, bullets and numbers mixed; one space deeper stays a sibling.
- Highlights: `==text==` shows highlighted; `a == b` with spaces stays as written.
- Footnotes: `text[^1]` with `[^1]: the note` on its own line, or inline `^[the note]`, show as MetaList's footnotes: a number in place and a References list at the end.
- Tasks: `- [ ] milk` and `- [x] bread` show as checkboxes; clicking a box while viewing ticks or empties it in the note's text (⌘Z undoes it); editing shows the source. Boxes in an embedded copy can't be clicked.
- Callouts: a quote starting `> [!warning] Title` shows bold **Warning: Title** with the rest of the quote under it. `[!tip]-` starts folded and `[!tip]+` open; clicking the title opens or closes it and saves that in the note (⌘Z undoes it).
- HTML in a Markdown note works as pasted HTML does: `<u>`, `<sub>`, `<sup>`, `<mark>`, `<details>` and the like; colours and scripts are dropped. Clicking a `<details>` title opens or closes it and saves that in the note.
- Images: `![alt](https://…)` shows a web image where it is written, loaded through MetaList's image proxy; other addresses stay as text. The AI chat draws no images.
- References work in a Markdown note: `[[UUID]]` links stay in their line (paragraph, heading, list item, table cell); `![[UUID]]` embeds of notes and images are blocks of their own.
- Tables: `<br>` breaks a cell's line (the only raw HTML allowed); short rows get empty cells; `\|` is a literal `|`; columns are as wide as their longest word, and a too-wide table scrolls sideways.
- Fenced code that names a language (```` ```python ````, ```` ```js ````, any language name or alias `@code=` accepts, in any case) is coloured as `@code=<language>` colours it, with the language label above the block. A fence with no language, or one naming plain text (`text`, `output`, `console`) or a language MetaList does not know, stays plain, with no badge. Fenced `mermaid` blocks are unaffected.
- Fenced `mermaid` blocks render as responsive SVG diagrams in the app. They use a compact layout and are never scaled to fit. The Mermaid runtime is local: no diagram source leaves MetaList.
- In a help answer, show the literal Mermaid source the user must type: open an outer `text` block with four backticks, put the triple-backtick `mermaid` block inside it, close that inner block with three backticks, and close the outer block with four backticks before returning to prose. Never use only three backticks for the outer block. A direct `mermaid` fence renders as a diagram in AI chat instead of displaying its source.
- Do not promise support for named Mermaid diagram families that this reference does not document. Use a basic flowchart for the example and describe Mermaid support generically.
- Mermaid source remains ordinary stored note text. It is searchable and can enter AI note context when that note is otherwise permitted. Do not transfer Excalidraw's hidden embedded-text limitation to Mermaid source.
- Mermaid uses strict security mode and follows the active light/dark theme when rendering. Invalid Mermaid syntax remains visible as a code block with an `Invalid Mermaid diagram` badge.
- Paired LaTeX delimiters inside Markdown render automatically as server-side MathML: `\(...\)` and `$...$` are inline; `\[...\]` and `$$...$$` are display math.
- Math detection skips inline code and fenced code blocks. Unpaired delimiters and currency-like dollar text remain literal.
- Scoped regions (`(((@LaTeX)))`, `((@csv))`, `((@json))`…) draw in a Markdown note as anywhere, beside automatic math.
- A folded note shows one line; big headings shrink to fit it, and a first picture shows about 3x the line's height.

## LaTeX meta tags
- `@LaTeX`: renders the note content as LaTeX on the server in view mode.
- It renders to MathML on the server, the same in the app and in exports.
- Invalid LaTeX shows a red "Invalid LaTeX" badge and the raw content.
- Inline math uses `$...$`; display math uses `$$...$$`.
- If no `$` delimiters are present, the entire note is rendered as display math.
- While editing, with the caret in a formula, CSV table, JSON value or Mermaid diagram (delimited, tagged or scoped), a panel under the caret draws it; none if it looks as typed (`$$x$$`, one column, code). Broken while typing, the last good one fades; a pause says why. Selecting keeps it, Escape hides it, `Previews While Editing` (palette) turns it off.

## Shell meta tags
- `@shell`: renders the note content as a terminal-style script block in view mode.
- Scoped shell rendering applies only to the matching wrapped region.
- Shell execution requires a `--enable-shell` launch, a loopback client, and password protection on the active vault. Otherwise, clicking the block shows an inline error and no process is started. It runs only on the person's own computer: a MetaList running as a server (self-hosted or the hosted service) never runs `@shell`.
- In a password-protected vault, clicking the block starts a background shell session on the connected server and streams stdout/stderr inline while it runs.
- Finished shell feedback stays inline until the user dismisses it with the `Close` button in the output header.
- The transport is cross-platform (Windows/macOS/Linux), but the script itself still runs inside the server host's shell, so command syntax must match that host environment.

## JSON meta tags
- `@json`: parses the note content as JSON and pretty-prints it in view mode, with the label `JSON` above it, as `@code=<language>` shows its language.
- Scoped JSON rendering applies only to the matching wrapped region.
- Invalid JSON shows a red "Invalid JSON" badge and the raw content.

## CSV meta tags
- `@csv`: parses the note content as CSV and renders it as a table in view mode.
- Invalid CSV shows a red "Invalid CSV" badge and the raw content.
- Scoped wrappers (e.g. `((@csv))`) render only the wrapped region as a CSV table.

## Chess meta tags
- `@chess`: reads the note content as a FEN (Forsyth–Edwards Notation) position and draws it as a chess board in view mode, White at the bottom, files a–h and ranks 1–8 labelled. Example: `rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1` is the starting position.
- Only the piece placement (the first field) is required. When the FEN has them, a caption under the board gives the side to move, the move number, castling rights and the en passant square.
- Pieces use the chess symbols of the system font, coloured white or black. Hovering a square shows its name and piece (for example "e4 white pawn").
- A FEN that does not parse shows a red "Invalid FEN" badge, what to fix, and the raw content.
- Scoped wrappers (e.g. `((@chess))`) draw a board for only the wrapped FEN, inside the surrounding text.
- One position per note or wrapper; whole games (PGN) are not supported.
- A hidden extra: typed in the tag bar, not offered in the Add Style menu.

## Diff meta tags
- `@diff`: shows the note content as a unified diff (what `git diff` and `diff -u` print) in view mode: added lines (`+`) green, removed lines (`-`) red, section starts (`@@ -1,3 +1,3 @@`) purple, file headers (`---`, `+++`, `diff --git`) grey and bold, unchanged lines plain.
- Lines jotted by hand with only `+`/`-` marks work too; nothing needs to parse, so there is no error state.
- Scoped wrappers (e.g. `((@diff))`) colour only the wrapped region.

## Code meta tags
- `@code=<language>`: shows the note content as source code with syntax highlighting in view mode, for example `@code=python`, `@code=javascript`, `@code=sql`. One tag for every language: any name or alias the server's highlighter (Pygments) knows works (`py`, `js`, `c++`, `c#`...), case-insensitively. The language name is shown above the code.
- An unknown language (`@code=pyhton`) shows the code plainly with an "Unknown language" badge.
- Scoped wrappers (e.g. `((@code=sql))`) highlight only the wrapped region.

## Mermaid meta tags
- `@mermaid`: the note content is one Mermaid diagram (no Markdown fence needed), drawn in view mode like a fenced `mermaid` block under `@markdown`, in its own block. Until it is drawn, and when it is invalid (with an `Invalid Mermaid diagram` badge), the source shows as a code block.
- Folded, a note whose first line is a diagram shows the whole diagram as a small thumbnail.
- Scoped wrappers (e.g. `((@mermaid))`) draw only the wrapped region.
