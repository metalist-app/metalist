# Interaction Principles

What MetaList does on screen after an action follows from a few principles about
attention. Rules for scrolling, editing, dragging, collapsing and layout are derived
from them, not decided case by case. When a new case comes up, reason from these.

## Principles

1. **Attention is anchored to a point; keep that point still.** Every action has a
   point of contact where the user's eyes are: where they clicked, the caret or the
   line being read, where they dropped a note. After the action, what is at that point
   stays at the same place on screen. MetaList re-renders around the user's
   attention, never under it.

2. **Only the user's action changes the screen.** Anything the user did not directly
   cause (scrolling, flashing, expanding, collapsing, extra spacing) is noise that
   costs attention. MetaList adds no motion, emphasis or state change of its own.
   The phone panels are one exception (built 2026-11-28: `docs/ui/phone.md`, "Screens"), and is not a precedent: on the phone a full-screen
   panel slides in over the notes and back, always on the user's tap or swipe, short, and
   instant with Reduce Motion. There are two such panels, mirrored as their columns are on
   the desktop: the AI chat from the right (2026-10-27) and the folders from the left
   (2026-11-21: the rule was written before folders existed, and one sliding while the other
   snapped would be inconsistent). `docs/design/phone-same-app.md`, §5. Both follow
   one spatial model on every device (2026-11-28, §5b there): folders left, notes in the
   middle, the AI and reference pages right; every slide, arrow, chevron and button position
   agrees with it.

   A second exception applies only when a search goes from showing notes to
   showing none (2026-12-22). On a context switch, typed search or paste, keep
   the old notes still while waiting. Once the current answer confirms zero
   results, fade just those notes in place over 300 ms. A new search or an incoming
   result interrupts the fade immediately. The controls stay visible. All other
   search replacements, background updates, Reduce Motion and disabled animated
   transitions skip this effect.

3. **Never lose sight of what was just acted on.** This is the only reason MetaList
   may move things itself. If keeping the point still would leave it out of sight,
   move it the minimum distance needed to bring it back, toward where the user
   expected it and no further (no extra margin beyond the normal gap between notes).
   "Out of sight" means behind the sticky search controls or past the window's edge:
   the usable screen starts below the search controls.

4. **Deliberate choices persist; work stays visible.** A state the user chose, such as
   collapsing a note, stays until they change it; looking at something does not change
   it. When the user changed something, the result stays in view so they can see it
   took.

5. **Emphasis only for what the user cannot already know.** Errors and changes made by
   something other than the user may be highlighted. The results of the user's own
   actions never are: they already know where they are.

6. **Anything modal saves and closes the note first, always.** A dialog, a
   confirmation, full screen or the app menu opening while a note is being edited
   first saves it and leaves edit mode, the way Escape does. No edit session waits
   behind a modal, and closing or cancelling it returns to the note's normal view,
   not to edit mode. One rule for every modal keeps the mental model simple; the cost
   is at most one more click to resume editing.

## Derived behavior

| Action | Point of attention | Result |
|---|---|---|
| Click into a note | where they clicked | stays under the pointer, caret showing there so typing can start (1); a click on its padding puts the caret at the nearest spot in its text: level with a line, its nearest point; above the text, the start of its first line; below it, the end of its last. Chrome finds that spot itself; where a browser finds no text under the click (Firefox, on the border or beside a list item's marker), `caretPositionInLineAt` in `viewport-hold-service.js` does (fixed 2026-10-27). In the note being edited, the blank space left of its text is the text's own up to the note's border (2026-12-05: a press a pixel or two too far left landed on the note's own edge and left the caret where it was): its text box reaches over the note's left padding and border with as much more padding (`main.css`, `--note-text-inset`), so the browser itself puts the caret at that line's start (`|abc`), a drag ending there selects to it, and the text does not move. Padding, not a border, and no script: Firefox places the caret well for a press on padding. Outside the border a click still leaves the note; not on the phone or in full screen. The edited text stays selectable when the note above it is not edited: the rule that makes a note's text unselectable out of editing covers only its own text (`.note:not(.editing) > .note-content`), since in Firefox unselectable text sends a press beside a line's first letter after the last line (fixed 2026-12-06) |
| Escape, after editing | the caret, else the line being read | stays at the same height (1); a collapsed note stays expanded when changed (4); no highlight (5) |
| Open any dialog or overlay while editing (e.g. the warning for deleting a referenced note) | the edited note | saved and out of edit mode before the dialog shows; Cancel leaves it in place, saved, in its normal view (6) |
| Insert Password, or paste one copied from the generator, in the open note | the caret | the note closes, the password shown as dots, and its line stays at the same height, as after Escape (1). Closing is the user's own wish for passwords (2026-12-25): none is readable on screen |
| …with no note open | the new note | first in the list, shown as dots and not opened; the list goes to its top, as for any new top note |
| Escape, after only looking | the note's first line | a collapsed note collapses again with its first line where it was (1, 4) |
| Drag a note and drop it | the drop line | the note's edge next to the line stays on it: its top when moved up, its bottom when moved down; nothing scrolls (1, 2) |
| …that edge would sit behind the search controls | the drop line | scroll just enough to show it right below them (3) |
| Drop a file into the note being edited | where it was dropped | its reference goes on a line of its own there (dropped at a line's start, it takes that line's place, with no empty line above). In view, nothing scrolls (2); below the window, the page scrolls just enough to put the file's line at the window's bottom, not further for its preview child (3); under the search controls, just enough to put it the usual gap below them (3). The same in every browser: the browser's own scroll while inserting is undone first (agreed 2026-10-27; `keepInsertedTokenInSight`, `file-reference-service.js`) |
| Phone: typing with the keyboard up (a note, its tags, the search) | the line typed on | the bottom bar sits on the keyboard; the line stays where it is when above the bar, else the page scrolls just enough to put it right above the bar, on the tap and as lines are typed; the keyboard gone, the bar goes back down and nothing else moves (1, 3; agreed 2026-12-04, `docs/ui/phone.md`) |
| Phone: ☰ with the keyboard up, then a move | the line typed on | the keyboard stays and ☰ opens on top of it; opening or closing it moves nothing; Move Up or Down swaps the note with its neighbour and every other note stays exactly where it was (1; agreed 2026-12-05) |
| Keyboard move up or down | the moved note | follow only if it would leave sight, by the minimum (3) |
| Up or down arrow (Go to Top / Bottom) | the end they asked for | that end of the list comes into view: the top at the top, the last note's bottom at the bottom of the window; editing ends first, saved (2, 3) |
| Move to Top | the moved note | the view follows it to its new place at the top (3) |
| The server's answer reaches a menu that is already open (2026-12-24) | the rows showing | they stay where they are: what the answer adds goes below them, or a row that no longer applies dims until the menu closes; near the window's bottom the menu opens where the added row fits (1, 2). A tag's facts have no set length, so there the menu moves up by the least that shows them (3) |
| Right-click a tag or search suggestion, or a tag already in the tag bar or search box, then close the menu | the suggestion list and the typed letters | the tag menu opens for that suggestion, saying why it is suggested; the list, letters, cursor and edit mode stay as they were, and `Escape` or moving away closes only the menu (1, 2) |
| Suggest Tags with AI (edited note's menu, or right-click past the tags in its tag bar; which tags: Existing Tags Only, New Tags Only or Existing and New Tags, and for a note with children the same three with Children) | the caret, or the tag bar's caret | the menu closes; *Asking the AI…* floats on a card above the tag bar, taking no space; the note's top, the caret (or the tag bar's focus and caret) and the page stay put and typing goes on; the proposals appear under the tag bar (in-use tags first, new ones on the right) and the caret stays; nothing scrolls, even when the row lands below the window (1, 2) |
| Accept or reject a proposal (`+`/`−`) | the caret | focus stays where it was; in the tag bar, `+` puts the caret right after the new tag so the user sees it took (4), elsewhere the caret stays; while the tag bar floats at the window's bottom, the proposals float under it and the tag bar comes down with the shrinking row; nothing scrolls (1, 3) |
| Click a note's robot count (🤖 N) | the clicked note | every collapsed note on the way to a counted proposal opens so each shows its own robot, and the highest note with proposals of its own goes into edit mode showing them (the clicked note, or the first below it); the clicked note stays where it is, what is below moves down, nothing scrolls; the openings stay (1, 3, 4) |
| Accept or Reject All from a robot's menu | the note | exactly what the robot counts, one undo step; nothing opens, collapses or scrolls; the caret stays (1, 2) |
| Right-click anywhere in MetaList | the pointer | MetaList's own menu, or nothing: never the browser's menu (2) |
| Paste text whose format is guessed | where the paste ended | a card just below it (above, near the window's bottom) offers the format; nothing moves, the caret stays, the page never scrolls; Skip, Escape, typing on or a click elsewhere closes it (1, 2) |
| Export or Print with passwords: check Include Unredacted Passwords | the checkbox | the warning shows in the place kept for it; the dialog does not move or grow (1, 2) |
| Suggest with AI in the Export or Print dialog | the title field | only pressing it asks; while it asks the button reads Stop at the same width, with a spinner and a busy pointer, and the field stays as it is; typing in the field, Stop, Export/Print or Cancel end the request, so the field never changes under the user (1, 2); the answer replaces the text, selected, and Cmd/Ctrl+Z brings back what was there; a failure floats on the dialog until the next key or click, moving nothing (1) |
| Find in the list (`Cmd+F`): next or previous match | the current match | in view, nothing scrolls (2); below the window, its line's bottom comes to the window's bottom edge; above (or behind the find bar), its top comes just below the bar or the search controls (3); a far match is loaded and placed by direction; a match folded away opens its note and the folded notes above it for the view only, folding back when find moves on or closes, first line where it was (1, 4); the marks move nothing (5). See [find](find.md) |
| Fold or unfold a note whose first line is a file (a card, a picture, an email) | the file | the file and the arrow stay exactly where they were: folding keeps the file's box and only hides what is below (1; agreed 2026-11-01, `scripts/browser-folded-file-regressions.mjs`) |
| A change made in another view (another browser tab, the phone) | the note at the window's top, or the caret while editing | it shows at once from a tab of the same browser, within a second from another browser and within 2 seconds on a phone; that note (or the caret and typing) stays exactly where it is while notes above it grow, shrink, come or go; deleted or moved away, the note below it takes its place; nothing is highlighted or animated; the change waits while the user scrolls, drags, or has a menu, dialog or Find open (1, 2, 5; `docs/design/multi-view-editing.md`, "Step 3's cases") |
| Click or tap a root note being edited in another view (a pencil on its top-left corner) | where they clicked | the note is taken over: once the other view has saved and left, what was clicked happens (editing starts where clicked, the fold arrow folds, the box ticks), and nothing else moves (1, 2) |
| Another view takes over the root being edited here | the caret | the typing is saved, edit mode ends with the note where it is, and a floating "Editing moved to your phone" says why (1, 5); too late to save (a hidden tab), the typing stays on a card with Copy |
| Another view moves the root being edited here | the caret | the note stays at its height while the list rearranges; when editing ends it goes to its new place and the note at the window's top stays still (1, 3) |
| Move to Bottom | the place the note left | nothing scrolls: the notes above stay put and the ones below close the gap (1, 2); in a short list the note is seen landing at the end. Sending a note to the bottom is a choice to stop looking at it, so (3) does not pull the view after it. Moving the note being edited saves it and leaves edit mode |

## Applying them

Any change to scrolling, editing, dragging, collapsing or layout names the principle it
follows, lists every case it touches with the expected result (agreed before the code
changes), and has a test per case that checks exact positions. Tests for cases that work
today are written and run against the unchanged code first, so a regression fails a test
before anyone sees it. Browser checks: `scripts/browser-scroll-regressions.mjs`
(`BROWSER_TEST_SUITE=exit-edit-scroll npm run test:browser`).

Errors and status messages follow from principles 1, 2, 3 and 5: nothing that reports
one may change the layout (`docs/ui/modals.md`, "Errors and status"). What is *on* a dialog (button order, labels, Enter and focus) follows `docs/ui/modals.md`, "Dialog and menu conventions"; those rules add no motion or emphasis.
