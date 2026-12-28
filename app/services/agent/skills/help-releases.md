# MetaList release notes

What changed in each MetaList version, newest first, from its changelog
(CHANGELOG.md). Changes made after the newest listed version are not described here.
Compare with installed_version from the help lookup to tell the user whether
they already have a release. Version info offers updates (see the data topic).

## 0.39.3

- Fixed: Trim Unused Files…, or deleting a folder or a view's notes, could delete a file you had just attached whose note was not saved yet. Such a file is now kept, for up to a day, also when MetaList restarts in between.
- Fixed: if deleting a folder's or a view's notes failed partway, the notes could stay without their files.
- Fixed: a backup of a vault that another MetaList was running could miss a file deleted there at that moment, or hold a note without its file.
- Fixed: a file brought back by restoring a backup could be deleted again if its earlier deletion was still waiting.
- Fixed: when a note is taken over from another view, that view gets its full five seconds to save, and only one of the two can change the note. Two views waiting for the same note no longer hold each other up. A view is told to stop editing only for the note it lost.
- Fixed: ⌘Z after an import, or after another view's bulk change, could show an error or undo the wrong thing. Both now clear Undo in every view.
- Moving a note in a list that is out of date is refused with a message instead of an error.
- On hosted MetaList, a storage problem no longer closes the vault, stops the hourly snapshots or signs you out. A change caught in one is sent again and saved once. A server that has been replaced no longer says a change is saved.

## 0.39.2

- A page whose session has ended goes to Session locked by itself. Its notes used to stay on screen until someone clicked. This applies after the idle timeout, and after a Lock or Sign Out in another tab or on another device.
- Text you hadn't saved is kept when the session times out, for example when you typed without a connection or the computer went to sleep right after. The login screen covers the page and your other notes leave it. After you log in, the text is saved and the notes come back. If the note was changed elsewhere meanwhile, that change stays and your text is offered with a Copy button. The text is only in that tab until you log in, so closing the tab loses it.
- Fixed: a download over HTTPS that took longer than 30 minutes was cut off.
- Fixed: an import that took longer than a proxy in front of MetaList would wait showed as failed although it went on and finished.
- Fixed: the list could show a note as blank while it was edited in a floating window.

## 0.39.1

- MetaList uses much less memory for notes that are one long line: 547 MB instead of 1,899 MB for a vault of 20,000 of them. A large vault of ordinary notes uses about a sixth less. On hosted MetaList, a vault of long one-line notes could run out of memory each time it opened.
- Pressing a fold arrow, switching a gallery's view or dragging a note in a floating window shows there at once. It could take up to a second.
- Fixed: over HTTPS, an import that took longer than a minute showed an error although it went on and finished.
- Fixed: an import whose connection dropped before the answer came stayed on "Importing…" for good. It now finishes and says what came in.
- Fixed: opening the AI chat with no connection showed a red "Something went wrong." In Firefox, so did leaving the page as the chat opened, and losing the connection halfway through any answer.
- Fixed: a page left open while MetaList restarted could be refused everything until it was reloaded, if the vault had never been searched or scrolled.

## 0.39.0

- **Passwords that fit most sites.** Generate Random Password… has a new checkbox, Fit most sites' rules, ticked by default. The password then has a lowercase letter, a capital, a digit and one of `!@#$`, no other symbols, and no three characters in a row that are the same or in sequence. Untick it for completely random passwords. The vault remembers your choice.
- **A password is never readable on screen while it goes into a note.** Insert Password with no note open adds a note at the top, shown as dots and not open for editing. In an open note the password is covered as it goes in, and the note is saved and closed. Pasting a password from the generator does the same.
- MetaList uses less memory, about 29 MB less for a vault of 5,000 notes. On hosted MetaList, Download Your Own Copy could run out of memory and leave an empty file.
- Fixed: letters typed while a note's save waited for the list to refresh, as when MetaList reconnects, could be lost.
- Fixed: a browser tab that slept for more than a week, just after a reply from the server was lost, could make the same change twice on waking.
- Fixed: a tab or phone that slept in the middle of a command could show "Something went wrong." on waking.
- Fixed: after a change of your own, MetaList sometimes read the list or the search contexts a second time for nothing.
- Fixed: on a Windows computer with its performance counters turned off, anything that took longer than a second showed an error although it had worked, and Report a Problem… failed.

## 0.38.6

- Undo, redo, closing a note and the other note commands each take one request instead of two or more. So does changing the search context, folder, sort order or filter. On a slower connection you see the result sooner.
- The first time a browser opens MetaList it loads much faster over a network. The page's scripts come in two files instead of about 400. With 100 milliseconds of delay per request, a first load took 1.6 seconds instead of 8.7.
- Menus open, commands run and settings change at once, without waiting for the server.
- Pictures load as they come near the screen, those on screen first. A list opens with its first notes and brings more as you scroll.
- An open page asks the server for changes once a second instead of three times, and reads the folder tree only while it shows.
- Reloading with the folder tree shown no longer moves the notes sideways.
- A folded stack of reminders stays folded after you change a setting and reload.
- On hosted MetaList a save and another request could freeze each other for up to 30 seconds. The server now keeps the database's index in its own memory instead of a file on network storage, and no other program can open a vault's databases while its server runs.

## 0.38.5

- Making, moving, indenting and outdenting a note each take one request instead of two or three, and deleting or cutting one takes two instead of three. On a slower connection the list shows the change sooner. A note you leave with unsaved typing is still saved first.
- Every reply over HTTPS arrives sooner when requests come close together. Each one could wait about 40 milliseconds for no reason.
- After a reload the notes show in your theme, font and note layout at once, with room for the AI chat if it was open. Over a network they first showed for about half a second in the default look, with larger top-level notes.
- A theme, layout or other preference changed in one browser no longer goes back to its old value when another signed-in browser reloads.
- “Entire vault” works again in AI-Proposed Tags. Apply was refused since the word namespace became vault on screen.

## 0.38.4

- Expanding or collapsing a note with its arrow now takes one request to update the note and return the result. This saves time on slower connections, especially the first time you expand a note in a search.

## 0.38.3

- Typed and pasted searches save the search and scroll position and fetch the first results in one request. Large searches show the first notes sooner and load more as you scroll.
- Search adapts to your typing speed. Fast typing gets a shorter pause after the last key. Pasting still runs immediately.
- Folding or expanding a note after scrolling through a large vault no longer makes the browser animate unrelated notes off the page.

## 0.38.2

- Search results stay in place until the next results are ready. A saved search can reopen at its previous scroll position immediately. When a search finds nothing, the old notes fade out over 300 milliseconds. A new result interrupts the fade.
- Pasted searches run immediately. Closing a quote no longer repeats a search whose results are already on screen.
- Switching browser tabs keeps the editor open. Closing the editing tab releases the pencil in other views after the last save. A late refresh can no longer replace a newer edit.
- The “Not saved, reconnecting…” warning clears when the login screen appears. Signing back in lets a waiting draft resume saving.
- Updated the PDF reader used for web searches to prevent excessive memory use when reading certain PDFs.

## 0.38.1

- Expanding a note or switching searches on hosted MetaList could freeze the page for tens of seconds. The regular check for changes and the folder refresh now run from memory. Requests that need the database take turns opening it.

## 0.38.0

- **A search counts days in the vault's time zone**, as tag rules do: `@created` and `@updated` typed in a search find the same notes from every device, and a search and a tag rule always agree about a note. Today, the Date range and the dates you see still follow your device, so on a device in another zone the Date range and an `@created` term can count a note on different days. Changing the vault's zone (`Time Zone…`) answers the search on screen again.

## 0.37.0

- **MetaList now needs Python 3.14.** The updater keeps the Python MetaList was installed with. If that is an older one: make a backup, stop MetaList, reinstall once with `uv tool install --managed-python --python 3.14 --force metalist`, then start it again.
- **Dates in searches and tag rules.** `@created` (when a note was typed), `@updated` (when it was last saved) and `@datetime` (the date written on it) compare with a date, using `<`, `>`, `<=`, `>=` and `=`: `@created>=2017 @created<2019` finds the notes typed in 2017 and 2018, and a rule such as `apartment @created<2020 => old-apartment` tags them.
- **Each vault has a time zone**, the one its tag rules count days in, so a note gets the same tags on every device. The first browser to open a vault sets it, `Time Zone…` in the menu changes it, and a browser in another zone asks whether to switch. Searches and the dates you see still follow your device.
- A tag rule's condition is checked as you type it: Add condition and Edit incoming rule say above the field why a condition can't be saved.
- In Edit Tag Relationships, a condition with `OR` is one line you can edit.
- The backup reminder leaves as soon as you click Back Up Now, and comes back only if the backup is cancelled or fails.
- This release upgrades each vault when it is first opened (database version 24). An older MetaList cannot open an upgraded vault.
- Fixed: with suggestions open under the tag bar, ⌘Enter, ⇧⌘Enter and ⌥⌘Enter added their note and also replaced the tag being typed with the highlighted suggestion.
- Fixed: a note being edited in one view and changed in another could, at its next save, replace the other view's change without saying so.
- Fixed: a tag rule MetaList can't read showed "Something went wrong." instead of saying what to change.

## 0.36.2

- Fixed: on Windows, closing the terminal that started MetaList stopped it. MetaList now keeps running after the window is closed, as on macOS and Linux.
- Fixed: after an error while the list was loading more notes, it loaded no more until the page was reloaded.
- Fixed in 0.36.1, left out of its notes: just after MetaList restarted, the page could show an error, or lock, though it had already signed itself back in.
- Fixed in 0.36.1, left out of its notes: in Find, moving on to another match while one was still being brought into view could show an error.
- Fixed in 0.36.1, left out of its notes: a walkthrough (Import…, New Vault…) closed and opened again could be closed by the earlier one finishing late.

## 0.36.1

- Fixed: on a phone, a sideways swipe at the edge of something that scrolls sideways (a wide table) could leave MetaList for the page before it, in Chrome on Android.
- Fixed: deleting notes in another tab while this tab's list was loading more notes above could stop it with an error ("Infinite scroll blocked").

## 0.36.0

- **One MetaList to another through the HTML export.** An HTML export now carries its notes, tags, tag rules and files inside the page. Drop it on MetaList, or choose it under Import… › Exported file, and the notes come back with their nesting, tags and files, folded as they were. Tags can come in as they are or with a prefix or suffix you choose. Importing the same export again leaves unchanged notes alone, and can replace the ones that changed, keeping any you edited here unless you tick them.
- **Markdown export.** Export… writes standard Markdown, with a walkthrough of every choice: one file or one per root note, tags, hidden dates and tags, embeds, children and password notes. The tag rules about its tags go with it.
- **The HTML export is one file**, its pictures and files inside it. A link to a note in the page goes to it, and the export can include tags and the notes its notes reference.
- **Logseq import.** A Logseq graph has its own screen in Import…: pages, blocks and their nesting, properties, journals and assets come in, and `TODO` and `DONE` become `@todo` and `@done`.
- An Obsidian import tags each note with the `#tags` written in its text.
- A folder of `.txt` files is asked how to split and write them.
- A second bookmarks import skips the bookmarks already there, and says so.
- A link dragged from a browser becomes a note.
- **Convert to Note.** A Markdown or text file's card (its right-click menu, or its viewer) becomes the file's text in the note; a Markdown file alone in its note makes it a Markdown note. Rename File works anywhere on the card.
- A file added again is the file already stored, under its first name.
- **Replace Text (Global)** replaces a word in every note, counting first.
- **`@secret`**, a built-in tag, blurs a note until its eye shows it.
- **Suggest Tags with AI** asks which tags to suggest: existing ones, new ones or both. Tag suggestions as you type are about four times faster in a large vault, and one word of a tag's name in the note, or a number, offers the tag.
- The AI reads the whole view, never part of it; a note's file text goes with it when you ask, with a warning before a large send; the chat says how much text it has sent and received. Its header shows Clear, settings and close, and with no AI set up it offers Set Up AI…. Summarize Now is gone: a long chat is summarized when you send.
- **Your typing survives a lost connection or a restart.** The note being edited is kept and saved once MetaList is back; a change sent again after its answer was lost applies once; a save from an older copy of the note is refused rather than overwriting a newer one. "Saving…" shows only when a save is slow, and one editing pass is one undo step. Hiding the page saves the note being edited, and closing it with unsaved typing asks first.
- **On a phone:** tap a note to edit it, with ☰ on the note for its commands (grouped as the desktop menu, with icons, Undo, Redo, Indent and Outdent); ＋ adds a note; a four-button bar with the folders and the AI; the search bar stays at the top; the bar rides on top of the keyboard; Safari no longer zooms into fields; a pinch zooms.
- **A phone trusts MetaList once:** MetaList's own root signs each shared vault's certificate, and the startup lists a shared vault at the computer's `.local` name.
- Dates follow your device's time zone.
- **Running MetaList on a server** (`METALIST_DEPLOYMENT=self-hosted`): a vault without a password serves only the form that creates it, which asks for the one-time setup code printed at the start; an import reads only what your browser sends; a vault's idle timeout starts at 24 hours.
- MetaList says when this install can't use post-quantum key exchange (at the start, in Version Info and in AI Agent Settings), and how to fix it.
- **"Something went wrong."** An unexpected error shows a short message instead of the red bar, and a card about input MetaList can't take has a × to close it. No error shows after a server restart, when the page is signed out, or after Safari's Share button.
- An open page loads MetaList's new code when it is shown again, or after the server restarts.
- The busy pointer shows wherever MetaList holds the window.
- The grey tags in list rows are gone.
- Pasting under a search that would leave the note out keeps it in the search.
- Menu items that show or hide something say which; Add Style shows a paintbrush and Insert LaTeX a sigma; a new vault's drag cues are the direction cursor alone.
- A picture enlarged past the note stops at the note's width while editing too.
- Linux on arm64 is a supported platform.
- Fixed: a drawing over 1 MiB was written unencrypted to the temporary folder while it was saved.
- Fixed: a failed install blocked later updates.
- Fixed: on Windows, a vault's server didn't start again after a restore.
- Fixed: a long computer name failed MetaList's first start.
- Fixed: text dictated while the edited note was moved was reverted; selecting from beside a line's first letter failed in an edited child note; a comment pasted inside a scope lost the scope; the list's arrows didn't scroll after leaving edit mode during a slow save.

## 0.35.0

- **Notes are edited inside a floating window.** Click a note's text in a floating window to edit it there, with the whole editor: the tag bar, `[[` links, formatting, suggestions and the keys for adding, moving and indenting notes. `Escape` leaves the note; a second `Escape` closes the window. The list behind shows a pencil on the note being edited.
- A floating window draws its notes as the list does: folded as saved, with fold arrows that fold the note everywhere, and a gallery as its grid.
- **Notes drag inside a floating window**, as in the list: up or down among the notes beside them, right to go under the note above, left to come out one level. Nothing drags out of the window, and a drag near its top or bottom edge scrolls it.
- Right-clicking a note in a floating window edits it there and opens the note menu.
- The window's own note takes no sibling and cannot be deleted from inside the window: either would put the result outside it.
- The window's title is no longer a link to a reference view: the whole bar drags the window.
- **A copied note with a diagram gets its own diagram.** Pasting a note that holds an Excalidraw drawing makes a new, identical drawing for the pasted note, so editing one no longer changes the other.
- The password count behind the Password Audit reminder is much faster in large vaults, which could slow expanding a note right after starting.
- Fixed: the Password Audit failed with an error when a password was longer than 72 characters.
- Fixed: a style put on part of a line (a highlight, a colour) stopped where bold text ended when it started inside the bold text.
- **One thing at a time changes the list.** What MetaList does in the background (loading more notes as you scroll, showing a change made in another window, saving where you scrolled to) and what you ask for now take turns. Before, they could overlap, and a rare error showed when you changed search context while the list was still loading ("response arrived after the active tab changed").
- Changing the sort order, the Untagged view, a date range or a file filter from the command palette, or by the × on its chip, waits for background work to finish first, and a second quick click on the × is ignored.
- A choice made in the command palette while something else is still running is carried out when that has finished.
- Fixed in 0.34.0, left out of its notes: an error could show when background work was listed in a different order than before.

## 0.34.0

- **Wildcards in search.** A `*` in a tag term stands for any letters: `*burger*` finds notes with a tag containing "burger" (`cheeseburger`, `burger-night`), `burger*` tags that start with it, `*burger` tags that end with it. Capitals are ignored and `-*burger*` leaves those notes out. It matches tags only, a tag's value included, never words in a note's text. A search with a wildcard takes no new note at its top, since there is no single tag to give it.
- **Notes with Links.** A new entry under Notes with Files, in the right-click menus and the command palette, keeps a search context to notes by their links: **Containing Links** (the note links to or embeds another note), **Linked from Other Notes** (another note links to or embeds it) or **With Broken Links** (a link or embed in it leads nowhere). It combines with a search, a date range and a sort order, and shows a chip in the search box; a search context has a link filter or a file filter, not both.
- **Clicking a note under a gallery opens it.** While a gallery note is edited, the notes under it show; clicking one, or adding a note there, used to bring the grid back and hide the note you had just clicked. The gallery now stays an outline, and its switch brings the grid back.

## 0.33.0

- **A link can lead to words inside a note.** Type `[[`, a note's name and `#` (`[[Trip plan#`): the list shows that note's lines, headings first, and letters after the `#` narrow them. Choosing a line writes a link to those words. Clicking the link opens the note with the words brought into view and marked; the mark goes at your next click, scroll or key. Any text in the note or in a note under it can be pointed at, not only a heading. If the words are later reworded, the link still opens the note.
- A link to a place reads the note's first line, ` > ` and the words, each shortened to its first sentence or the part before its first comma: `galleries are confusing > only some pdfs displayed?`. `|title` still gives a link text of its own.
- **A click on a gallery tile opens what it shows.** A PDF, a Markdown, text, code or data file, and any file shown by its badge open in the viewer; a picture opens full screen, as before. Some tiles did nothing when clicked.
- **Importing a folder again:** a link from a note that comes in to a note the import leaves alone (unchanged, or left out by Changed since) now leads to that note in your vault.
- Fixed: in 0.32.0, importing an Obsidian or Markdown folder again with Replace could leave a link to a heading in an unchanged file leading nowhere.

## 0.32.0

- **Importing a folder again can replace what came in before.** When some of a folder's files were imported earlier (the same folder into the same place), the Summary says when, how many changed since and how many of those you edited in MetaList, and asks: **Keep both** (chosen at first) or **Replace the old notes**. Replace puts a changed file's notes where the old ones were, so links to them keep working, leaves unchanged files alone, and keeps notes you edited unless you tick their box. Folders imported with an earlier MetaList are not recognized: importing them again only adds, as before. Bookmarks still only add.
- **Changed since.** The import's Folder screen has a date, empty at first: only the files changed on that day or later come in.
- **1 to 9 switch search contexts.** With nothing being typed, a number key goes to the search context the list shows under that number.
- **Galleries:** a `@gallery` note inside an embed shows its grid, its switch and, folded, its row of pictures. A file with no picture of its own is one tile, and a Markdown, text, code or data file shows the top of the file as a small page. The switch sits right under the fold arrow.
- **Restore From Backup** lists a row per backup (vault, date, size, place), grouped by vault with the open one first, and Choose File… picks a backup from anywhere on the computer MetaList runs on.
- **Dropping files:** while a note is being edited, every dropped file goes into that note, wherever it is let go. A dropped `.md` file asks Note or File; Note makes a note with the file's text, tagged `@markdown`. A file dropped on the page keeps the date it was last changed (it took the time of the drop).
- **Tag suggestions:** as you type, the matching tags come in the order of those the note's text names, those that already apply, then the rest, each by how often you use it. With nothing typed, the tag bar no longer offers a tag the list's search excludes, nor both a word and its plural. A pointer resting over the list no longer highlights a suggestion.
- **The AI can say why MetaList works the way it does:** ask it why something behaves as it does, and it answers from the reasons recorded for each design decision, or says none is recorded.
- The phone layout needs a touch screen as well as a narrow window. Password Audit's summary names `@password` and says what to do when it finds none.
- This release upgrades each vault when it is first opened (database version 21). An older MetaList cannot open an upgraded vault.
- Fixed: Export as HTML failed for a view with a gallery holding a PDF; a problem report now and then could not be made, and its code locations were always empty.

## 0.31.0

- **Deleting a folder with its notes deletes their files too.** Delete Folder… says what goes ("Also delete its 1289 notes and their 212 files (1.8 GB)") and deletes the notes and those files in one step; the box now starts ticked. Delete Notes (Current View)… does the same. Before, the files stayed in the vault, and in every backup, until Trim Unused Files… was run. A file a note that stays also uses is kept. Deleting a single note still keeps its files, so ⌘Z can bring it back.
- **Back Up Now… offers to trim first.** When the vault holds files no note uses, the dialog shows "Trim N unused files (size) first"; ticked, they are deleted before the backup is made.
- **No red error after restoring the vault you have open.** Looking at another browser tab before closing "Backup restored" showed a red error, and Export Report… on it failed with a second one.
- **Export Report… works after your session has ended,** with a report of the error and what led to it, and nothing from the vault. If no report can be made, MetaList says so and the error stays on screen.
- The red error has a Copy button, and messages now appear below it instead of underneath it.
- Search contexts keep up more reliably when MetaList is open in several tabs or on your phone: each change (a search, an order, a context made or deleted) is sent on its own, so one tab can no longer put back what another changed.
- MetaList's startup lists the network address of each vault shared on the network.
- Fixed: a red error when a redraw shortened the text under the caret; typing straight after a click in the tag bar was lost; Back Up Now… could not be left while it loaded; an error about a search context another tab had just deleted; in Firefox, a picture that now and then stayed empty.

## 0.30.1

- **MetaList on Windows is fast again when it is doing two things at once.** In 0.30.0, on Windows, MetaList slowed to a crawl whenever work overlapped: an AI question while the list searched, or anything just after unlocking or importing into a large vault. An AI answer over a large vault that took minutes takes seconds.
- **A search you type is no longer thrown away.** Typing or clearing the search just after an AI answer, or while another tab or your phone changed the search contexts, could leave the list on the old search.
- MetaList no longer refreshes its search contexts a second after you click into or out of the search box. A click made at that moment could land on the wrong thing.
- The AI chat no longer loads itself a second time just after it opens.
- Work MetaList does in the background now also waits while the AI is reading your notes for an answer.
- Fixed: a red error while scrolling in Firefox; menus and dialogs refused for a moment while a change from another tab arrived.

## 0.30.0

- **Password Audit.** In the command palette, Password Audit… checks every password in the vault and lists the leaked (if you turn that check on), reused, weak and old ones, each a click from its note. It keeps up while open as you change passwords, and a reminder offers it now and then in a vault with passwords.
- **Following a link turns to a page,** no longer opening a search context. The page shows the linked note alone, as if it were a root, with the notes under it; ◀ goes back, ⏮ straight back to your search, ▶ forward again. Each search context keeps the page it is on (its row reads `miscellaneous > Source note`), and deleting the note a page shows closes the page.
- **Backlinks** (once "Referenced by"): a note other notes reference shows the link icon mirrored instead of a number; its page lists the notes most recently edited first.
- **Each vault says whether it is shared on the network,** in Manage Vault Ports. A shared vault accepts this computer's own names and addresses as they are now, so a new address from the router needs no change. Vaults shared before stay shared. `METALIST_HOST` is no longer read: MetaList refuses to start while it is set.
- **No pause after logging in:** work MetaList does in the background waits while you are using it.
- **Typing a search no longer stalls MetaList on a slow computer:** suggestions are asked for one at a time and never hold up your notes. Before, a page could wait minutes for them.
- AI answers keep the web pages they cite, and the AI cites the note that makes sense on its own.
- Fixed: a red error after saving an Excalidraw drawing; a red error when an AI answer sent an empty piece; the Password Audit, a preview or full screen failing when a note was deleted at the same moment.
- Search contexts and reference views saved by 0.29.0 open as reference pages.
- Vaults are upgraded (database version 20) when first unlocked, or at startup without a password, after a backup: an older MetaList cannot open them afterwards.

## 0.29.0

- **Two new looks under Theme:** Phosphor, a green terminal screen in your system's monospace font where nothing ever animates, and Vellum, warm cream paper with notes in a book serif (Source Serif 4) for long reading.
- Problem report files are named by your own date and time, one way for all of them: `metalist-problem-report-2026-11-12 18-52-09.json`, and `metalist-problem-reports-…` for several exported together.

## 0.28.3

- The vault list on the login page comes up at once on Windows: it no longer checks every vault's ports, each check a PowerShell start, which took about 3 seconds.

## 0.28.2

- Fixed: 0.28.1 showed a red error on every load, "ResizeObserver loop completed with undelivered notifications." That is the browser noting a layout it finished on the next frame, not an error; it no longer shows.

## 0.28.1

- **The login page is quicker,** most of all on another computer over Wi-Fi: it loads only its own few files, and the rest of MetaList downloads while you pick a vault and type your password. Once a browser trusts MetaList's certificate it also keeps MetaList's files between visits, until an update changes them.
- A red error on the login page offers Export Report… too; that report is kept nowhere.
- A problem report's reading of how busy the computer was no longer shows 0% CPU on a Mac.
- The AI chat knows what changed in every release, the oldest included.
- After too many wrong passwords, the login page on Windows no longer says to wait 301 seconds instead of 300.

Older versions are in the releases-2 help topic.
