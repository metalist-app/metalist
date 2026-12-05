# Phone

On a touch screen under 640 px wide (a phone; a narrow window on a computer keeps the desktop layout, since 2026-11-19) MetaList becomes the notes on a smaller screen: a phone on the
local Wi-Fi, opened from its home screen. **Built 2026-11-28** from [phone-same-app.md](../design/phone-same-app.md), all seven steps. Desktop is unchanged. Built 2026-10-24 as a prototype,
"blocked in": what is left is in [phone-later.md](../future-plans/phone-later.md). The decided
mock: [phone-mocks.html](phone-mocks.html). Agreed 2026-10-27 and built 2026-11-28: the phone is the desktop app on a smaller screen. It edits (tap a note to edit it, ☰ acts on it, ＋ is Enter), has search contexts, the folders and the AI chat each on a screen of its own (folders · notes · AI, sliding as the desktop's columns sit; bottom bar `folders · ☰ · ＋ · AI`, the button you came in with turning into an arrow back, settled 2026-11-28, §5b) ([phone-same-app.md](../design/phone-same-app.md)). It stays signed in beside the desktop, each with its own screen, locked per root note like any view ([multi-view-editing.md](../design/multi-view-editing.md)).

One screen, search and notes: nothing new is added where an existing piece (tags, search, the
view options) does the job.

## Layout
- The layout comes from CSS (`@media (max-width: 640px) and (pointer: coarse)` in `main.css`:
  narrow and touch, never a narrow window with a mouse), so it holds from the
  first paint; `app/static/js/modules/phone/phone-mode.js` adds the behavior at the same width
  (`PhoneMode.init`, started by both `main.js` and the login path in `auth.js`).
- **Top** (built 2026-11-28, phone-same-app.md §4, step 3): on the black header, the search-contexts icon (the desktop's cards and magnifier) and, right of it, the white search field. The search is plain text, with the usual suggestions; the view chips (sort, date range, files, untagged) stay grey pills with ×; the count is at the right. **A tap on a tag selects it whole,** in the search field and in a note's tag bar, so delete removes it and typing replaces it (`phone-search-terms.js`, `termBoundsAt`). A tap on the icon lists the search contexts (the desktop's list, which a tap opens as hovering does); a tap elsewhere closes it. Which context the phone shows is its own, as for any view.
- **The search bar stays at the top** of the screen however far the notes scroll (sticky, as on the desktop; fixed 2026-12-04). The phone hides sideways overflow with `overflow-x: clip`, not `hidden`: `hidden` on the body as well as the page made the body a scroller that never scrolls, and the bar stuck to it and scrolled away.
- **The login screen is the login screen alone:** the bottom bar, the ☰ sheet and the keyboard holder live in the workspace (`#main-app`), which the login screen hides (fixed 2026-12-04).
- **The bar rides the keyboard** (agreed and built 2026-12-04): while a note, its tags or the search are typed in, the bottom bar sits right on top of the keyboard (without the home indicator's strip), so ☰ and ＋ stay in reach; the line typed on is kept just above it, moved the least distance (principles 1 and 3), on the tap and as lines are typed; the page gets room below as tall as the keyboard, so the last note's line can come up too. The keyboard gone, the bar is back at the bottom and nothing else moves. In the AI chat box the bar stays behind the keyboard, which the box sits on, as in Messages; zoomed in, as before. iOS keeps the page's height and shrinks the visual viewport over the keyboard: what it covers is the page's bottom below the visual viewport's (`drawKeyboardBar`, `keepCaretAboveBar`, `phone-mode.js`; `html.phone-keyboard-up`, `--phone-keyboard-lift`).
- **Rows:** notes as on the desktop, without tag chips; the expand arrow sits inside the row.
- **Levels** (built 2026-12-04, fixed the same day): each level of a note sits 12px right of its parent, box and text alike (the desktop's step was 55px on the phone, and five or six levels left a few letters a line). Each level ends 5px in from its parent's right edge. **The step is fixed** (`--phone-level-step` in main.css): for a day a pinch on the notes changed it and the phone kept it, until a pinch flattened every level and left no sign which notes are children (the maintainer: "this should be fixed"). A pinch on the notes is the browser's zoom again, and a step a phone kept then is cleared at start (`clearKeptStep`, `phone-mode.js`). The desktop's Child Indentation setting is unchanged and does not apply on the phone.
- **Hidden:** the floating buttons (≡, ↑, ↓) and the pull tabs (virtual folders, chat): the bar's buttons replace them.
- **Bottom bar:** `folders · ☰ · ＋ · AI` (step 4): the folders button at the left and the AI button at the right, each where its screen comes from, with the desktop's own icons; ☰ opens the menu sheet; the black ＋ adds a note. Floating notices and reminders sit above it.

## Screens
Built 2026-11-28 (phone-same-app.md §5, §5a, §5b, step 4; cases agreed 2026-11-28).
- **One screen at a time, in the desktop's column order: folders · notes · AI.** The phone always opens on the notes.
- **Folders:** the folders button slides the notes off to the right and the desktop's folder tree in from the left, filling the page above the bar; the button becomes ▶, which slides back. A folder tapped slides back too, showing it. The tree is this view's to show (`setFoldersTreeShown`), shown from the first visit and kept off screen.
- **AI chat:** the mirror image, from the right; the AI button becomes ◀. The chat keeps the conversation, the composer and Clear Chat; the developer's eye and spend, the history export, Agent Debug, AI settings and × stay on the desktop. It shows on the phone whatever the desktop's Show Chat setting is, and asks for its models each time it slides in (`AiChatPanel.loadModelsForPhone`; with Show Chat off it had never asked, and offered "No models" with Send dimmed, found on an iPhone 2026-12-04). A finger has no hover, so a touch shows no privacy preview (the notes the AI would get, lit up while the mouse is over the chat); Safari sends a touch's `pointerenter` again with no `pointerleave` between, which stopped MetaList with a redundant state change on the second tap (fixed 2026-12-04).
- **From the folders to the AI, or back,** one tap slides straight across. **＋** on either slides to the notes and adds a note there. **☰** off the notes offers the view options alone.
- **Leaving the notes while editing** saves the note and leaves edit mode, as Escape does (decided 2026-11-28).
- **Swipes** go the way the screens sit: a finger moving right brings the screen on the left. One that starts in a text field, in the menu sheet, or in something that scrolls sideways (a wide table) belongs to it. The phone layout tells the browser that sideways drags are MetaList's (`touch-action: pan-y pinch-zoom` on the page and on each screen's own scroller, `overscroll-behavior-x: none`), so the browser neither scrolls with a swipe nor takes it as Back: left to it, Chrome on Linux, Windows and ChromeOS left MetaList on the first swipe (found 2026-11-29 by GitHub's Linux run). **Zoomed in** (a pinch), a sideways drag is the browser's again, to move over the enlarged page, and switches nothing (`drawZoom`, the `phone-zoomed` class).
- **The slide** (0.25 s) is the one added motion (`docs/ui/interaction-principles.md`, principle 2); Reduce Motion makes it instant. The notes moved aside never widen the page.
- **An AI answer tapped** (step 5) opens a small menu at the finger: **Copy Response**, as the desktop's right-click has it, and **Save as Note**: the answer as a new note at the top, with the current search's tags and the answer's own (`@ai`, as copying and pasting it does on the desktop), then the notes slide in to show it, not opened for editing (decided 2026-11-28). A menu, not a dialog: nothing dims; a tap elsewhere closes it. A link in an answer opens instead (`AiChatPanel.phoneAnswerMenuItems`, `responseAsNote`).
- Code: `phone-mode.js` (`showScreen`, the swipes, `onChatTap`), main.css's last block.

## Passwords and photos
- **Passwords** (step 6, phone-same-app.md §6) are the desktop's row and needed nothing of their own once a tap reached the desktop's handlers: eight dots, the lock, and the eye after them, faint and always there; a tap on the dots copies with the green flash and the dots stay; the eye shows the password until the next tap (`value-buttons-service.js`).
- **Photos** (step 7, §3): while a note is edited, ☰ ends its note actions with **Attach File…**, the desktop's Attach File (`CommandPalette.attachFileToCurrentNote`); the phone's picker offers the camera or the photo library, and the photo goes into the note as a file does on the desktop.


## Tapping
Built 2026-11-28 (phone-same-app.md §2, step 1).
- **A tap on a note edits it,** as a click does on the desktop (the desktop's own handlers: `mouse-events.js`), the caret where tapped and its tag bar showing; nothing moves. A tap on another note switches to it; a tap outside the notes leaves edit mode, saved. A tap on a link opens it and one on the Backlinks icon opens Backlinks, as a click does on the desktop (decided 2026-11-28).
- **The keyboard comes up on the tap** (fixed 2026-12-04). iPhone Safari shows the keyboard only when focus moves to something typed in during the tap itself, and a tapped note opens after the server answers, so it worked only when the vault answered fast enough and failed otherwise. A tap that opens a note now focuses a hidden field under the finger on the tap's click (`holdKeyboardForTappedNote`, `#phone-keyboard-holder`, 16px so Safari doesn't zoom); the note takes the focus from it once editable and the keyboard stays; keys typed meanwhile are kept for the note (type-ahead). A tap that opens nothing (a link, a button, the fold arrow, a note already edited) doesn't use it, and if no note took the focus by the end of the tap's command, the field lets go. Not on a read-only vault, offline or behind a dialog. Chrome can't show an iPhone keyboard: the suite checks that focus is in something typed in before the tap ends, and in the note once open.
- **A tap opens the note from the touch itself** (fixed 2026-12-04). iPhone Safari sometimes takes a tap as a hover: it sends the touch but no mouse press and no click, and only a second tap clicks (about half the taps did nothing; a double tap always worked). So a tap on a note (one finger, lifted within 10px of where it touched, within 500 ms, the page not scrolled) keeps the browser's mouse events and sends the same press, release and click to the same spot during the touchend, where focus may still bring the keyboard (`onTapEnd`, `phone-mode.js`). Not for the note being edited (the browser places the caret), nor for links, buttons, fields and fold arrows (`TAP_OPENS_NOTHING`), nor with a dialog open.
- The phone's bar and ☰ sheet are the page's own controls: pressing them keeps the note edited (`isMouseDownOutsideEditExclusion`, for the press and the click).
- A long press opens no menu: ☰ is the menu.
- **Not on the phone** (the server refuses a phone them: `app/api/phone_client.py`, the page saying it is one with `X-Metalist-Phone`): editing tag relationships and rules, managing vaults, creating reminders, AI keys. A guard against the phone app's own mistakes, not a security boundary.

## Menu sheet (☰)
While more of the sheet is below its edge (the keyboard leaves it short), its bottom fades and shows ⌄; at the end it goes (`drawSheetMore`, `.phone-sheet-more`; 2026-12-05: it was not obvious that more options lay below).
**Grouped as the desktop's menu is** (2026-12-05): while a note is edited, Copy Note, Paste Sibling Note, **Add ›** (Sibling, Child), **Move ›** (Top, Up, Down, Bottom), **Outline ›** (Fully Expand, Fully Collapse, Indent, Outdent), Attach File…, Delete Note; with none edited, **Sort by ›** (the orders and Reverse; the current one beside it), Date Range ›, Notes with Files ›, Untagged Notes. A group opens in place; a group with one entry shows it as a row of its own (`noteActionGroupHtml`; the groups come with `phoneNoteMenuRows`). Every command has its icon to the left of its words, the desktop menu's own (`contextMenuIconMarkup`; the sort orders as in its Sort by menu, Untagged Notes a tag); a choice inside a group (a date range, a kind of file) keeps the icon's room, so the words line up (added 2026-12-05).
Near the bottom, just above Lock and Sign Out, **Undo** and **Redo** (added 2026-12-04; moved down from the top 2026-12-05, used less than the note's commands): the desktop right-click menu's Undo and Redo (Cmd+Z, Shift+Cmd+Z), stepping through this search context's saved changes, a deleted note included; an edited note is saved first, and with nothing to undo a banner says so. Not on the folders or the AI, and not in a read-only vault (`historyHtml`). While a note is edited, next the desktop note menu's actions the phone keeps, with the same words and offered when the desktop offers them: Add Sibling Note, Add Child Note, Copy Note, Paste Sibling Note, Move to Top / Up / Down / to Bottom, Indent, Outdent (added 2026-12-04: the phone has no Cmd+arrows), Fully Expand, Fully Collapse, Delete Note (`phoneNoteMenuRows` and `runNoteMenuAction`, `context-menu-events.js`, shared with the right-click menu), then Lock and Sign Out. **With the keyboard up, ☰ leaves it up and opens right on top of it** (agreed 2026-12-05, replacing 2026-12-04's putting it away and bringing it back, which shifted the whole page twice around a move): opening or closing ☰ moves nothing on the page; Move Up and Down swap the note with its neighbour and every other note stays where it was; Indent nests it with only the few pixels of its new parent's spacing. Presses on the bar, the sheet and the dimmed list keep the focus where it is (`keepFocusWhereItIs`); a picked note action holds the keyboard from that tap, on the sheet above it, until the caret is back in a note (`holdKeyboardForNoteAction`). **While a note is edited, ☰ shows no view options** (decided 2026-12-04; `viewOptionsHtml`). With no note edited: sort order (Normal, Created, then Updated · A–Z · Length, and File size while Notes with Files is on), Reverse, Date Range ›, Notes with
Files ›, Untagged Notes, then **Lock** and **Sign Out**. Picking an option applies it and closes
the sheet; tapping outside closes it. Lock and Sign Out both log out: each vault has its own
address, so the vault stays picked and getting back in is just the password.

## Adding a note (＋)
Built 2026-11-28 (phone-same-app.md §3, step 2). ＋ does what Enter does on the desktop with no note edited (`createNoteAtTop`): a blank note at the top of the list, in edit mode, with the current search's tags in its tag bar; from a note being edited too, which is saved first. A note added on the phone is an ordinary note; sort by Created to see recent ones on any device. Refused while disconnected, as the desktop's + is. The web clipper, for adding a web page from a browser, is still being worked out: `docs/future-plans/web-clipper.md`.

## Logging in on a phone
- The vault's HTTPS address on the local network, at the computer's `.local` name, e.g.
  `https://Thomass-MacBook-Air.local:9443` (each vault has its own port; MetaList's startup lists
  it for each shared vault). The name stays the same on every network; the number
  (`https://10.0.0.31:9443`) works too, once a start has signed a certificate for the current
  one.
- **Trust MetaList once (built 2026-12-03).** An iPhone fully trusts only a certificate marked
  as an authority, so MetaList's old self-signed certificate warned at every visit however it was
  installed. MetaList now makes its own root (`certs/metalist-root-cert.pem`) and signs every
  vault certificate with it (`app/security/local_certificate_authority.py`). On the phone, once:
  1. Safari: `http://<computer>.local:<a shared vault's HTTP port>/metalist-root.cer` (plain
     HTTP, the one page not switched to HTTPS). It asks to download a configuration profile:
     Allow.
  2. Settings → General → VPN & Device Management → the downloaded profile "MetaList on
     <computer>" → Install (it is not offered at the top of Settings).
  3. Settings → General → About → Certificate Trust Settings → turn on "MetaList on <computer>".
  After that a renewed certificate, a new address or a renamed computer needs nothing on the
  phone. The root lasts ten years; a new one (when it expires, or if its file is lost) is
  installed the same way.
- The root can vouch only for `localhost`, names under `.local` and home-network addresses
  (name constraints), so its key, kept in the data folder like the vaults' key, can't be used to
  impersonate a real website to the phone.
- What iOS needed, found 2026-12-03: an AirDropped `.pem` stays a plain file; Safari offers a
  profile for DER sent as `application/x-x509-ca-cert`, and only without
  `Content-Disposition: attachment` (with it, Safari saves a file).
- The login form carries the vault's name as a hidden username, so iOS saves one password per
  vault and fills it in.
- The manifest (`app/static/manifest.json`) is `display: standalone`, so Add to Home Screen opens
  MetaList full screen with its icon (desktop Chrome may offer to install it too).

## Tests
`BROWSER_TEST_SUITE=phone npm run test:browser` (`scripts/browser-phone-regressions.mjs`) at
iPhone size with touch: first paint, layout, the step between levels (12px, a step kept from a pinch cleared, two fingers on the notes changing nothing), the search bar staying at the top while scrolled, the search as text, a tap selecting a tag whole, the search contexts, tapping edits (switching, leaving), a tap iOS takes as a hover (touch only, no click) still edits and a finger that moved does not, ☰'s note actions (no view options while editing), Indent and Outdent from ☰, ☰ with the keyboard up (a made keyboard: ☰ on top of it, nothing moving as it opens and closes, Move Down and Up leaving every other note in place, Indent within the nesting's few pixels), the bar on the keyboard (a made keyboard: a note high on the screen stays, a low one's tapped line and a new line sit right on the bar, the bar back at the bottom after, on the keyboard for the search, behind it for the AI chat box), ☰'s Undo and Redo (a deleted note back, gone, back; none off the notes), the refused routes, no bar on the login screen, the
bar and the screens (folders, AI, the arrows, a folder tapped, ＋ and ☰ off the notes, leaving while editing, swipes on each screen, a swipe past the edge of a wide box, zoomed in, no swipe leaving MetaList, Reduce Motion), the AI answer menu, passwords, attaching a photo, the sheet, ＋ adding a note, no long-press menu, Lock and Sign Out. Unit: `phone_search_terms`,
`phone_startup`, and the login form's username (`test_login_page_first_paint.py`).
