# Changelog

What changed in each MetaList release, newest first.

## Changes in 0.39.4

- Fixed: on a phone, the search bar had a dark box inside it in the dark theme and in the skins. It is now one field in every theme.
- Fixed: a search that isn't valid gets its red outline in the dark theme and the skins too.
- On hosted MetaList, a server whose storage took its locks away stops within seconds, so another can take over. It could keep trying for up to 5 minutes.

## Changes in 0.39.3

- Fixed: Trim Unused Files…, or deleting a folder or a view's notes, could delete a file you had just attached whose note was not saved yet. Such a file is now kept, for up to a day, also when MetaList restarts in between.
- Fixed: if deleting a folder's or a view's notes failed partway, the notes could stay without their files.
- Fixed: a backup of a vault that another MetaList was running could miss a file deleted there at that moment, or hold a note without its file.
- Fixed: a file brought back by restoring a backup could be deleted again if its earlier deletion was still waiting.
- Fixed: when a note is taken over from another view, that view gets its full five seconds to save, and only one of the two can change the note. Two views waiting for the same note no longer hold each other up. A view is told to stop editing only for the note it lost.
- Fixed: ⌘Z after an import, or after another view's bulk change, could show an error or undo the wrong thing. Both now clear Undo in every view.
- Moving a note in a list that is out of date is refused with a message instead of an error.
- On hosted MetaList, a storage problem no longer closes the vault, stops the hourly snapshots or signs you out. A change caught in one is sent again and saved once. A server that has been replaced no longer says a change is saved.

## Changes in 0.39.2

- A page whose session has ended goes to Session locked by itself. Its notes used to stay on screen until someone clicked. This applies after the idle timeout, and after a Lock or Sign Out in another tab or on another device.
- Text you hadn't saved is kept when the session times out, for example when you typed without a connection or the computer went to sleep right after. The login screen covers the page and your other notes leave it. After you log in, the text is saved and the notes come back. If the note was changed elsewhere meanwhile, that change stays and your text is offered with a Copy button. The text is only in that tab until you log in, so closing the tab loses it.
- Fixed: a download over HTTPS that took longer than 30 minutes was cut off.
- Fixed: an import that took longer than a proxy in front of MetaList would wait showed as failed although it went on and finished.
- Fixed: the list could show a note as blank while it was edited in a floating window.

## Changes in 0.39.1

- MetaList uses much less memory for notes that are one long line: 547 MB instead of 1,899 MB for a vault of 20,000 of them. A large vault of ordinary notes uses about a sixth less. On hosted MetaList, a vault of long one-line notes could run out of memory each time it opened.
- Pressing a fold arrow, switching a gallery's view or dragging a note in a floating window shows there at once. It could take up to a second.
- Fixed: over HTTPS, an import that took longer than a minute showed an error although it went on and finished.
- Fixed: an import whose connection dropped before the answer came stayed on "Importing…" for good. It now finishes and says what came in.
- Fixed: opening the AI chat with no connection showed a red "Something went wrong." In Firefox, so did leaving the page as the chat opened, and losing the connection halfway through any answer.
- Fixed: a page left open while MetaList restarted could be refused everything until it was reloaded, if the vault had never been searched or scrolled.

## Changes in 0.39.0

- **Passwords that fit most sites.** Generate Random Password… has a new checkbox, Fit most sites' rules, ticked by default. The password then has a lowercase letter, a capital, a digit and one of `!@#$`, no other symbols, and no three characters in a row that are the same or in sequence. Untick it for completely random passwords. The vault remembers your choice.
- **A password is never readable on screen while it goes into a note.** Insert Password with no note open adds a note at the top, shown as dots and not open for editing. In an open note the password is covered as it goes in, and the note is saved and closed. Pasting a password from the generator does the same.
- MetaList uses less memory, about 29 MB less for a vault of 5,000 notes. On hosted MetaList, Download Your Own Copy could run out of memory and leave an empty file.
- Fixed: letters typed while a note's save waited for the list to refresh, as when MetaList reconnects, could be lost.
- Fixed: a browser tab that slept for more than a week, just after a reply from the server was lost, could make the same change twice on waking.
- Fixed: a tab or phone that slept in the middle of a command could show "Something went wrong." on waking.
- Fixed: after a change of your own, MetaList sometimes read the list or the search contexts a second time for nothing.
- Fixed: on a Windows computer with its performance counters turned off, anything that took longer than a second showed an error although it had worked, and Report a Problem… failed.

## Changes in 0.38.6

- Undo, redo, closing a note and the other note commands each take one request instead of two or more. So does changing the search context, folder, sort order or filter. On a slower connection you see the result sooner.
- The first time a browser opens MetaList it loads much faster over a network. The page's scripts come in two files instead of about 400. With 100 milliseconds of delay per request, a first load took 1.6 seconds instead of 8.7.
- Menus open, commands run and settings change at once, without waiting for the server.
- Pictures load as they come near the screen, those on screen first. A list opens with its first notes and brings more as you scroll.
- An open page asks the server for changes once a second instead of three times, and reads the folder tree only while it shows.
- Reloading with the folder tree shown no longer moves the notes sideways.
- A folded stack of reminders stays folded after you change a setting and reload.
- On hosted MetaList a save and another request could freeze each other for up to 30 seconds. The server now keeps the database's index in its own memory instead of a file on network storage, and no other program can open a vault's databases while its server runs.

## Changes in 0.38.5

- Making, moving, indenting and outdenting a note each take one request instead of two or three, and deleting or cutting one takes two instead of three. On a slower connection the list shows the change sooner. A note you leave with unsaved typing is still saved first.
- Every reply over HTTPS arrives sooner when requests come close together. Each one could wait about 40 milliseconds for no reason.
- After a reload the notes show in your theme, font and note layout at once, with room for the AI chat if it was open. Over a network they first showed for about half a second in the default look, with larger top-level notes.
- A theme, layout or other preference changed in one browser no longer goes back to its old value when another signed-in browser reloads.
- “Entire vault” works again in AI-Proposed Tags. Apply was refused since the word namespace became vault on screen.

## Changes in 0.38.4

- Expanding or collapsing a note with its arrow now takes one request to update the note and return the result. This saves time on slower connections, especially the first time you expand a note in a search.

## Changes in 0.38.3

- Typed and pasted searches save the search and scroll position and fetch the first results in one request. Large searches show the first notes sooner and load more as you scroll.
- Search adapts to your typing speed. Fast typing gets a shorter pause after the last key. Pasting still runs immediately.
- Folding or expanding a note after scrolling through a large vault no longer makes the browser animate unrelated notes off the page.

## Changes in 0.38.2

- Search results stay in place until the next results are ready. A saved search can reopen at its previous scroll position immediately. When a search finds nothing, the old notes fade out over 300 milliseconds. A new result interrupts the fade.
- Pasted searches run immediately. Closing a quote no longer repeats a search whose results are already on screen.
- Switching browser tabs keeps the editor open. Closing the editing tab releases the pencil in other views after the last save. A late refresh can no longer replace a newer edit.
- The “Not saved, reconnecting…” warning clears when the login screen appears. Signing back in lets a waiting draft resume saving.
- Updated the PDF reader used for web searches to prevent excessive memory use when reading certain PDFs.

## Changes in 0.38.1

- Expanding a note or switching searches on hosted MetaList could freeze the page for tens of seconds. The regular check for changes and the folder refresh now run from memory. Requests that need the database take turns opening it.

## Changes in 0.38.0

- **A search counts days in the vault's time zone**, as tag rules do: `@created` and `@updated` typed in a search find the same notes from every device, and a search and a tag rule always agree about a note. Today, the Date range and the dates you see still follow your device, so on a device in another zone the Date range and an `@created` term can count a note on different days. Changing the vault's zone (`Time Zone…`) answers the search on screen again.

## Changes in 0.37.0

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

## Changes in 0.36.2

- Fixed: on Windows, closing the terminal that started MetaList stopped it. MetaList now keeps running after the window is closed, as on macOS and Linux.
- Fixed: after an error while the list was loading more notes, it loaded no more until the page was reloaded.
- Fixed in 0.36.1, left out of its notes: just after MetaList restarted, the page could show an error, or lock, though it had already signed itself back in.
- Fixed in 0.36.1, left out of its notes: in Find, moving on to another match while one was still being brought into view could show an error.
- Fixed in 0.36.1, left out of its notes: a walkthrough (Import…, New Vault…) closed and opened again could be closed by the earlier one finishing late.

## Changes in 0.36.1

- Fixed: on a phone, a sideways swipe at the edge of something that scrolls sideways (a wide table) could leave MetaList for the page before it, in Chrome on Android.
- Fixed: deleting notes in another tab while this tab's list was loading more notes above could stop it with an error ("Infinite scroll blocked").

## Changes in 0.36.0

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

## Changes in 0.35.0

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

## Changes in 0.34.0

- **Wildcards in search.** A `*` in a tag term stands for any letters: `*burger*` finds notes with a tag containing "burger" (`cheeseburger`, `burger-night`), `burger*` tags that start with it, `*burger` tags that end with it. Capitals are ignored and `-*burger*` leaves those notes out. It matches tags only, a tag's value included, never words in a note's text. A search with a wildcard takes no new note at its top, since there is no single tag to give it.
- **Notes with Links.** A new entry under Notes with Files, in the right-click menus and the command palette, keeps a search context to notes by their links: **Containing Links** (the note links to or embeds another note), **Linked from Other Notes** (another note links to or embeds it) or **With Broken Links** (a link or embed in it leads nowhere). It combines with a search, a date range and a sort order, and shows a chip in the search box; a search context has a link filter or a file filter, not both.
- **Clicking a note under a gallery opens it.** While a gallery note is edited, the notes under it show; clicking one, or adding a note there, used to bring the grid back and hide the note you had just clicked. The gallery now stays an outline, and its switch brings the grid back.

## Changes in 0.33.0

- **A link can lead to words inside a note.** Type `[[`, a note's name and `#` (`[[Trip plan#`): the list shows that note's lines, headings first, and letters after the `#` narrow them. Choosing a line writes a link to those words. Clicking the link opens the note with the words brought into view and marked; the mark goes at your next click, scroll or key. Any text in the note or in a note under it can be pointed at, not only a heading. If the words are later reworded, the link still opens the note.
- A link to a place reads the note's first line, ` > ` and the words, each shortened to its first sentence or the part before its first comma: `galleries are confusing > only some pdfs displayed?`. `|title` still gives a link text of its own.
- **A click on a gallery tile opens what it shows.** A PDF, a Markdown, text, code or data file, and any file shown by its badge open in the viewer; a picture opens full screen, as before. Some tiles did nothing when clicked.
- **Importing a folder again:** a link from a note that comes in to a note the import leaves alone (unchanged, or left out by Changed since) now leads to that note in your vault.
- Fixed: in 0.32.0, importing an Obsidian or Markdown folder again with Replace could leave a link to a heading in an unchanged file leading nowhere.

## Changes in 0.32.0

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

## Changes in 0.31.0

- **Deleting a folder with its notes deletes their files too.** Delete Folder… says what goes ("Also delete its 1289 notes and their 212 files (1.8 GB)") and deletes the notes and those files in one step; the box now starts ticked. Delete Notes (Current View)… does the same. Before, the files stayed in the vault, and in every backup, until Trim Unused Files… was run. A file a note that stays also uses is kept. Deleting a single note still keeps its files, so ⌘Z can bring it back.
- **Back Up Now… offers to trim first.** When the vault holds files no note uses, the dialog shows "Trim N unused files (size) first"; ticked, they are deleted before the backup is made.
- **No red error after restoring the vault you have open.** Looking at another browser tab before closing "Backup restored" showed a red error, and Export Report… on it failed with a second one.
- **Export Report… works after your session has ended,** with a report of the error and what led to it, and nothing from the vault. If no report can be made, MetaList says so and the error stays on screen.
- The red error has a Copy button, and messages now appear below it instead of underneath it.
- Search contexts keep up more reliably when MetaList is open in several tabs or on your phone: each change (a search, an order, a context made or deleted) is sent on its own, so one tab can no longer put back what another changed.
- MetaList's startup lists the network address of each vault shared on the network.
- Fixed: a red error when a redraw shortened the text under the caret; typing straight after a click in the tag bar was lost; Back Up Now… could not be left while it loaded; an error about a search context another tab had just deleted; in Firefox, a picture that now and then stayed empty.

## Changes in 0.30.1

- **MetaList on Windows is fast again when it is doing two things at once.** In 0.30.0, on Windows, MetaList slowed to a crawl whenever work overlapped: an AI question while the list searched, or anything just after unlocking or importing into a large vault. An AI answer over a large vault that took minutes takes seconds.
- **A search you type is no longer thrown away.** Typing or clearing the search just after an AI answer, or while another tab or your phone changed the search contexts, could leave the list on the old search.
- MetaList no longer refreshes its search contexts a second after you click into or out of the search box. A click made at that moment could land on the wrong thing.
- The AI chat no longer loads itself a second time just after it opens.
- Work MetaList does in the background now also waits while the AI is reading your notes for an answer.
- Fixed: a red error while scrolling in Firefox; menus and dialogs refused for a moment while a change from another tab arrived.

## Changes in 0.30.0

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

## Changes in 0.29.0

- **Two new looks under Theme:** Phosphor, a green terminal screen in your system's monospace font where nothing ever animates, and Vellum, warm cream paper with notes in a book serif (Source Serif 4) for long reading.
- Problem report files are named by your own date and time, one way for all of them: `metalist-problem-report-2026-11-12 18-52-09.json`, and `metalist-problem-reports-…` for several exported together.

## Changes in 0.28.3

- The vault list on the login page comes up at once on Windows: it no longer checks every vault's ports, each check a PowerShell start, which took about 3 seconds.

## Changes in 0.28.2

- Fixed: 0.28.1 showed a red error on every load, "ResizeObserver loop completed with undelivered notifications." That is the browser noting a layout it finished on the next frame, not an error; it no longer shows.

## Changes in 0.28.1

- **The login page is quicker,** most of all on another computer over Wi-Fi: it loads only its own few files, and the rest of MetaList downloads while you pick a vault and type your password. Once a browser trusts MetaList's certificate it also keeps MetaList's files between visits, until an update changes them.
- A red error on the login page offers Export Report… too; that report is kept nowhere.
- A problem report's reading of how busy the computer was no longer shows 0% CPU on a Mac.
- The AI chat knows what changed in every release, the oldest included.
- After too many wrong passwords, the login page on Windows no longer says to wait 301 seconds instead of 300.

## Changes in 0.28.0

- **Report a Problem.** In the command palette, Report a Problem… saves a report of the last 10 minutes, with a sentence or two of your own, so you can send it to whoever helps you. The red error offers Export Report… too, and Export Problem Reports… saves the last 20. A report holds what you clicked and typed and how busy the computer was, never your words: note text becomes `xxxx`, each tag a made-up name, and MetaList refuses to save a report with anything else in it.
- **The AI conversation is kept.** A restart, an update, logging out or locking keeps it; only Clear Chat ends it. In a vault with a password it is encrypted like the notes.
- **Add or Remove Tag (Current View)…** in the command palette and the view's right-click menu adds a tag to the notes the search finds, or removes one from every note shown, as one undo step.
- **Insert ▸ Password** types a new password into a note, drawn as dots with an eye and click to copy; exports, prints and the AI never see it.
- **Fathom,** a new look under Theme: a code editor's deep blue-grey, in your system's monospace font.
- **⌥⌘Enter** (Ctrl+Alt+Enter on Windows and Linux) adds a note one level out, below the current note's whole branch.
- Changes made while another is still saving wait their turn instead of failing. Deleting a folder's notes, or a view's, shows the trim reminder at once.
- Imports no longer take the search's tags, and a folder import's kinds open again to list their files. A red error now shows above any open dialog.
- MetaList renews its own HTTPS certificate before it expires, so phones and other computers keep connecting.
- Logs hold no note text, tags or searches, and stay small; the old encrypted log files are deleted. Backups made before an update include attachments.
- A vault saved by a newer MetaList is refused before anything is written to it.
- Vaults are upgraded (database version 19) when first unlocked, or at startup without a password, after a backup: an older MetaList cannot open them afterwards.

## Changes in 0.27.0

- **Files of any size.** Uploads stream into storage and the 100 MB limit is gone. Each file is its own file on disk, in a `files` folder beside the notes; in a vault with a password each one is encrypted with its own key and padded so its size doesn't reveal it.
- **Galleries.** `@gallery` shows the pictures in a note and every note under it as a grid, PDFs by their first page and drawings that open their editor. It switches between grid and outline, folds to one row and steps through its pictures full screen. With a search on, it shows the pictures of the notes the search finds; its own meta tags don't count, so `test @gallery` shows what `test` finds under it.
- **Search links.** `[[search:…]]` opens a search; `![[search:…]]` shows its results in the note, folded to its first line. Rename Tag renames them too.
- **Folders in the search.** `Projects/` finds that folder and every folder below it, and several folders add results: `Projects/ Archive/ @todo` finds to-dos in either. A folder implies the folders above it, rules included. The folders tab only shows or hides the tree, and a reload keeps it. Clicking a folder makes it the search; ⌘-click (Ctrl-click on Windows and Linux) adds or removes one.
- **`/*help*/` in the search** finds the notes whose tag-bar comments contain "help".
- **Two new looks under Theme:** Illuminated, a painted manuscript, and Ye Olde Scrypte, notes in old English on parchment.
- **Tags as you type:** every field that asks for a tag offers the tags in use, tags starting with what you typed first. The tag bar offers a note's own words as new tags once nothing matches.
- A folded note that starts with a Mermaid diagram shows a thumbnail of it. File size order shows each file's size. Notes with Files lists every file type in use. A dropped folder's import ends on what it brought in.
- **Safety backups no longer pile up.** Each vault keeps its newest 3, removed only after a new backup checks out and the upgrade or update has succeeded.
- **AI summaries are faster:** batches go out as fast as your provider's limits allow, the limits are remembered, and one progress bar follows each model's timing. AI Agent Settings has four tabs: Keys, Privacy, Reading and Tagging.
- Imports add their notes at the bottom, and files not aimed at a note get a note each. Unlocking a vault is faster. The import from the old MetaList is gone.
- Vaults are upgraded (database version 18) when first unlocked, or at startup without a password, after a backup: an older MetaList cannot open them afterwards.

## Changes in 0.26.1

- **Large vaults no longer freeze.** An AI question with an empty search box took minutes on a vault of tens of thousands of notes, holding the server so the search box and Stop got no answer and a "command stuck" error appeared; the step that names each note for the AI is now linear, and reading the notes runs beside the server's other work. An import of more than a few hundred files showed the same error at 15 seconds while it was still running fine; an import now takes as long as its files take, with its progress bar.
- An AI search that matched no note ended the chat with "stream ended before completion"; it now answers.

## Changes in 0.26.0

- **Notes from the old MetaList.** A newly installed MetaList that finds the old MetaList's notes in its data folder offers them as soon as it opens. Protected notes ask for the old password, which then protects this MetaList too (a new one when it is too weak). The old file is only read, never changed. At a terminal, `convert-from-legacy.py` now reads protected exports and the old file itself.
- **Import** from the command palette and when creating a vault: an Obsidian vault, a Markdown folder, any folder of files (with a file checklist, a prefix folder and images compressed to a size you choose), or browser bookmarks. Files dropped on the page come into the search context they were dropped in.
- **Files open in a viewer**, with previews for code, web pages, CSV, JSON and email (.eml). Text in PDFs is searchable, with snippets under the matched cards; Find looks inside files and diagrams. Rename File… on file cards, pictures and diagrams.
- **Markdown follows standard Markdown:** line breaks, nested lists and quotes, plus callouts and `<details>` folds (saved in the note), footnotes, `==highlights==`, clickable tasks, web images, and links and embeds.
- **Passwords show as eight dots**, whatever their length, with an eye that shows one until your next click or key. Clicking a password, username or `@copyable` value copies it.
- **Previews while editing** for LaTeX, CSV, Mermaid and JSON; Insert LaTeX, CSV or Mermaid Diagram.
- **AI chat:** long chats keep going, with summaries of earlier turns and a meter showing how full the chat is.
- Search: tags and searches in any script, quoted tag values, property searches on any tag, OR between rule groups, and quoted searches update as you type. Search contexts keep their sort, date range and Untagged view.
- `@datetime` dates a note. Notes save themselves 10 seconds after you stop typing. A Referenced by badge shows on notes others link to. An embed no longer gives its tags to the note it is in; only parents do.
- An experiment, off unless turned on: virtual folders, a folder tree beside the notes.
- Fixed: restoring the open vault no longer sends the page to Session locked; keys typed while a clicked note opens are no longer lost; adding a note to the AI chat no longer resets its history.
- Vaults are upgraded (database version 14) when first unlocked: an older MetaList cannot open them afterwards.

## Changes in 0.25.0

- **Claude and Gemini beside OpenAI.** AI Agent Settings has a key for each provider, on your own account; you pick the model in the chat, and a conversation carries on when you switch provider.
- **Stats of a note's subtree.** `@stats` shows, under a note's own text, the Total, Min, Max and Count of each number property in it and the notes under it; `@sum=calories` (and `@avg`, `@min`, `@max`, `@count`) shows one figure, and a plain `@sum` covers every property. With nothing logged yet, a sum or count reads 0. **Stats Style** in the command palette: Strip, Tiles or Ledger. Search the figures with `@sum:calories>2000`: the days over 2000, each with the notes under it.
- **Four built-in tags renamed:** `@highlighter` is now `@highlight`, `@llm` `@ai`, `@list-bulleted` `@bullets` and `@list-numbered` `@numbered`. Each vault converts its notes and saved searches once, the first time it is unlocked after the update; the old names stop working. `@gray` works as well as `@grey`.
- **Light and Dark everywhere:** dialogs, menus, the command palette, reminder cards and the tag rules editor follow the theme, and changing the theme cross-fades the page. After logging in, the login screen fades out over your notes.
- References: typing `[[` suggests notes to link or embed; `[[note|text]]` shows your own link text; a link to a password or username note shows its copyable row. A folded note reads as one line.
- The tag bar suggests a super tag with last time's values (`jogging:miles=12`), and property names for a tag that has none yet (`calories=` for a new `salad:`).
- Markdown tables: `<br>` breaks a line in a cell, rows with too few or too many cells and escaped `\|` work, and a wide table scrolls instead of squeezing its columns.
- Web links show their site's icon, their title and their domain.
- Under 640 px wide (a phone), MetaList shows a read-only layout with a box to capture new notes.
- Dialogs are consistent: the main action on the right, Cancel beside it, and Enter never confirms a deletion. Messages float instead of moving the page. The command palette keeps its order while it is open, and its box says "Type keywords".
- A new mark and favicon.
- Fixed: changing the sort order while the list was still loading could open it partway down; a refresh asked for during another could be dropped, leaving deleted notes or old search results on screen; a dropped file could land out of sight; tag suggestions failed on a note whose only tags were `@` tags.
- Vaults are upgraded (database version 12) when first unlocked: an older MetaList cannot open them afterwards.
- Security: msgpack 1.2.4 (CVE-2026-114613) in the tools that build and test MetaList; MetaList itself does not use msgpack.

## Changes in 0.24.2

- ⇧⌘V pastes a copied note as a child again. Since 0.21.0, in Chrome, it put the copied note's text into the selected note instead.

## Changes in 0.24.1

- **Security updates.** pypdf 6.21.2 fixes three ways a crafted PDF could keep MetaList busy for a long time; MetaList reads PDFs only when the AI opens one on the web (web access is off unless you turn it on). Mako 1.4.2 fixes a Windows template-path issue MetaList does not reach. Tooling used only to build and test MetaList is updated too (filelock, setuptools, zod).
- **Notes with files** (right-click menu, search box menu and command palette): show only the notes with an attached file, or with images, PDFs or Markdown files, each under the notes above it. Images also finds pictures pasted into a note. It works with a search (pick Images, then search, to find those notes with a picture); a chip in the search box names it and its `×` shows every note again. It stays with its tab.
- Pasting text that carries formatting (an answer copied from Copilot or another AI chat, a web page) is now checked too: Markdown left in it (`##` headings, `**`), CSV, code or LaTeX is offered on the small card, and Apply puts in the plain text with the tag. Headings over paragraphs and plain ``` code blocks are offered as Markdown.
- A collapsed embed of a note that only holds a link to another note now shows that note's first line in its own formatting, instead of a blank line and plain text. A link on a source's first line no longer breaks the embed.
- A note that holds only a reference stays an embed even with an invisible character beside the reference (left by ⌘B with nothing selected, or pasted).
- In a password-protected vault, PDFs and images attached before the last unlock are recognized again, for Notes with files, picture resizing and the image tag.

## Changes in 0.24.0

- **Super tags.** A tag can carry values: `jogging:miles=3:duration=30`, `drug:dosage=10mg`, `run:start=10:30pm`. Search by them with `jogging:miles>2`, `jogging:miles?` (notes missing it), `date>=2024-01`, or `jogging:miles=MAX` / `=MIN` for the largest or smallest among the notes found. Values compare as numbers (a unit is a label: `dosage>5mg` compares only mg, `dosage>5` every unit), dates, times (`10:30pm` = `22:30`) or text. A search reads values through tag rules too: with `jogging => exercise`, `exercise:miles>2` finds your runs. The tag bar and the search box suggest the property names and units you already use, and `MAX`/`MIN` after `=`. A plain `jogging` search still finds `jogging:miles=3`; children inherit the tag, never its values.
- Tag rules can test values: `jogging:miles>10 => long-run`, `task:due? => needs-date`. The tag a rule gives passes to the note's children; Edit Tag Relationships shows such a rule in the left column of the tag it gives, suggests names and units while you type one, and warns about a property no note has (a typo). Saving one re-tags only the notes it can concern.
- The AI can propose super tags with values a note states (`jogging:miles=3` for "ran 3 miles"), reusing your property names and units; accepting one adds its values to the note's tag.
- **Date range** (right-click menu, search box menu and command palette): show only notes created, or last updated, today, in the last 7 or 30 days, this year, or in a custom range. A chip in the search box names it; its `×`, a new search or leaving the tab ends it.
- File names are searchable: a quoted search (`"congratulation"`) and find (Cmd/Ctrl+F) match the names of files a note holds, and the AI sees them.
- ⌘+ / ⌘− with the pointer on a picture or diagram makes it bigger or smaller, viewing or editing.
- Right-clicking the search box past what you typed offers View, Sort by and Date range.

## Changes in 0.23.0

- **Reference views.** Following a reference (a link, an embed's reference icon, Go to Source Note) or an AI answer's references slides the list to the left, and a gray chip takes the search box's place: **Source note** (its first line is the tooltip), **Reference** or **All references**. `←` or Escape goes back one level, `×` straight back to your search, each to the exact place you left; the list slides back to the right. With Reduce Motion it is a quick fade. The magnifier beside the chip starts a new search. Reference tabs keep their label and chip after a reload and in every window: no tab is named by a note ID any more.
- One reference icon, a page with an arrow coming into it, on embeds, links, the chip, the tab list and the right-click menu's **Go to Source Note**; All references has two pages. A collapsed embed shows its source's first line in its own formatting (a green heading stays a green heading), and embeds are a shade darker grey, deeper again for an embed inside an embed.
- Sort orders and Untagged show as chips inside the search box (`Created`, `Updated`, `A–Z`, `Size`, `Untagged`; the full name is the tooltip). New **Reverse Order** in Sort by works with any order: Z to A, oldest or smallest first, or your own order bottom to top. Typing a new search or leaving a tab ends its sort; a new tab starts unsorted; a reference view and back keeps it.
- Right-clicking the list offers **Paste Note as Reference at Top** (⌘R) beside Paste Note at Top.
- Backlinks (`↖`) are hidden for now, until they have a sign of their own.
- Coming back to a tab, or from a reference view, lands exactly where you were; a note just below the top could put you up to 80px further down.
- **Find in the list** (Cmd/Ctrl+F) finds text far below the loaded notes and inside folded ones; a folded match opens just for the find.
- Namespaces are called **vaults** on screen; `--vault` works like `--namespace`.
- Edit tag relationships: suggestions list tags linked to the focus tag first, a condition shows one part per line, and with no focus tag the `+` buttons are dimmed instead of stopping MetaList.
- A file link downloads only from its badge and name; a click beside it edits the note.
- Make Bigger, Make Smaller and Reset Size keep the caret on its side of the image.
- Logging out while a log entry was being written could close the log under it; the logout now waits.

## Changes in 0.22.0

- Tag suggestions only narrow as you type, however many letters: `q`, `qu`, `que` keep their order, and a tag that already applies (a parent's, or implied by a rule) stays right after the tags with evidence instead of dropping to the bottom. Each letter after the first answers in a few milliseconds. Measured on a 107,000-note namespace, the wanted tag is in the top five more often after two and three letters (90% and 96%, up from 88% and 93%).
- With nothing typed, the tag bar and Suggest Tags with AI no longer offer another spelling of a tag the note has: no `eggs` beside `egg`, no `easter-eggs` beside `easter-egg`. Typing still offers every spelling that matches.
- Synonyms of the tags in the bar are never suggested (no `avocados` once `avocado` is there), and a tag a parent already has is not suggested until you type it, whatever else goes with it.
- The Tag Suggestions setting "Allow suggesting tags that already apply" is removed; a saved choice is dropped.

## Changes in 0.21.0

- **Memory usage** (command palette): the server's memory now and at its peak (on a Mac as Activity Monitor counts it), the notes it holds decrypted, how long the last unlock took and where, and *Measure what holds it*, a breakdown of each part; Copy puts it all on the clipboard.
- Much lighter and faster for large namespaces (measured on about 107,500 notes): memory down from about 1.5 GB to about 640 MB, starting the servers from 4.6 to about 2 s (the launch ends with "Ready in"), unlocking from about 9 to about 6 s. Suggestions after typing a tag and a space now come in a few hundredths of a second instead of most of a second, and searches of tags alone are faster.
- Search highlights the quoted phrases it found. `@code` finds every `@code=<language>` note, suggestions offer the family and its members, and `@code=python` can be typed directly.
- **Backup reminder** (command palette): Off, Daily, Weekly (the default), Every 2 weeks or Monthly. When this namespace's newest backup is older than that, a card floats at the bottom right.
- References have one syntax, and embedded notes are drawn like the main tree. ⌘V pastes what is on the clipboard rather than the last copied note, a pasted note keeps each copied note's collapsed or expanded state, and a click on a short Markdown list item edits that item.
- Pasted web addresses lose their tracking parameters.
- AI privacy: the text actually sent is checked against the privacy settings, private search terms are never sent, proposed tags never count toward a whitelist, and changing the privacy settings stops a request already under way.
- Exported HTML is cleaned like the note view and carries its own security policy; code lines stay whole in full screen and in exports.
- Fixed: right-clicking selected images (just pasted, for example) failed instead of opening the image menu; a refused chat Send now stays on screen with its reason; Enter and the arrow keys act only on a suggestion list made for what was typed; the banner and zoom work while editing; clicking a diagram edits it and pictures can be dragged; a move that changes nothing does nothing; a save made while a password is being set (or a backup restored) waits for it to finish instead of failing, and the "Processing" page returns to MetaList on its own; reminder fixes.
- **MetaList now needs Python 3.11 or newer.** Python 3.10 reaches its end of life this month, and Pillow's fixes below no longer support it. An install on Python 3.10 needs a newer Python before it can update.
- Security: Pillow 13.0.0 (eight advisories in decoding crafted TIFF, GIF, PPM, EPS and PDF files, which MetaList meets in remote images and attachments), pypdf 6.21.1 (crafted PDFs that loop, use too much memory, or reach arbitrary image parsers), aiohttp 3.14.4 (GHSA-2g87-pp6c-29x5), certifi 2026.10.19 and uv 0.13.4. The source repository moved to [metalist-app/metalist](https://github.com/metalist-app/metalist).

## Changes in 0.20.0

- **Suggest Tags with AI** for the note being edited: right-click the note, or its tag bar past the tags, and choose 🤖 Suggest Tags with AI (for a note with children: This Note, or This Note and Its Children). The proposals appear under the tag bar for `+`/`−`, tags not yet in use marked **new** and grouped on the right; adding them can be undone. It shows only when an AI is set up and may see the note.
- The robot count (🤖 N) next to a note: click it to open every collapsed note on the way to its proposals and edit the highest one that has some; right-click it to Accept All or Reject All, one undo step.
- **Print**: the note menu's Print ▸ Note / View, the background menu's Print View, or the palette's Print view, through the browser's print dialog (Save as PDF included). Always light, fully expanded, without arrows, using the page's full width with its own margins, so the browser prints no header or footer.
- Export as HTML and Print open one dialog: a title with a smart default (the note's first line, or MetaList with the view's search), which heads the page unless the first note already says it and names an exported file; 🤖 Suggest with AI for the title, asked only when you press it, which never sees private notes, usernames, passwords or the search; and, when some would show, an Include Unredacted Passwords / Usernames checkbox (unchecked: each shows `••••••••`, whatever its length).
- Exported HTML files show the view as it is shown (its search, sort order, Untagged view; notes a search leaves out are absent), start fully expanded with MetaList's collapse arrows working in the file, and copy usernames, included passwords and `@copyable` values on click. Collapsing no longer shifts the page sideways.
- `@username` notes are private like `@password`: never sent to the AI. Username, password and email rows show just their icon, named on hover, and the value.
- Text never runs out of its note: a word too long for the line (a token, a hash, a long URL) breaks at the note's edge, and code, `@json`, `@diff`, CSV and Markdown code blocks wrap. Images shrink to fit their note or embedded note, and `@size` scales them only up to that width.
- The light theme's header bar is black again, with white icons and count, and the AI chat header now lines up with the search bar.

## Changes in 0.19.0

- Paste formats: pasting a fenced code block that names its language tags the note `@markdown`, and `@markdown` now colours that code like `@code=<language>` (with its label). Code copied from VS Code is tagged `@code=<its language>`, and cells copied from Excel, Google Sheets or Numbers become CSV text tagged `@csv`.
- Text that only looks like a format is offered, not applied: after pasting CSV-like, Markdown-like or code-like text, a small card says "Apply as CSV" / "Apply as Markdown" / "Apply as Python" (up to three close languages for code) with "Skip". The card moves nothing and never takes the keyboard; typing on, Escape or a click elsewhere closes it. It also appears when the paste makes a new note.
- Right-click a tag already in the tag bar or the search box for **About this tag**: whether the note names it, the notes it shares with your other tags, whether a parent or a rule already gives it, its synonyms and implications, how many notes have it ("Only on this note" hints at a typo); in the search box, what it finds and what leaving it out removes. Edit Tag Relationships now comes first in the tag menu, at a fixed place under the pointer.
- Tag suggestions: a web address in a note counts only by its site's name, so a YouTube link no longer suggests `HTTPS` or `V-neuron`; one letter alone no longer names a tag with longer words. A suggestion without evidence now says only what is true (what you typed matches, which part of its name the note has) instead of "Nothing in this note points to it".
- Fixed: accepting a Grammarly suggestion while editing could undo itself and end editing, when Grammarly drew its card in an element MetaList did not recognise.
- Removed the "Make pseudo-suggestions" test item from the note menu.

## Changes in 0.18.0

- Right-click a tag suggestion, in the tag bar or the search bar, to see why it is suggested. The menu starts with **Why suggested**: the words of the note that name the tag (or a synonym), the tags it goes with and on how many notes, notes sharing this note's tags, whether it already applies through a parent or a rule, or that nothing in the note points to it; then how often the tag is used. Search suggestions also say how often you worked with a tag lately (when that put it first), what your search so far finds, or what leaving it out removes. The reasons are MetaList's own ranking, not the AI's, and appear instantly.
- Fixed: right-clicking a suggestion closed the list and opened the menu of the note underneath (or the browser's own menu). The list, your typed letters and the cursor now stay as they were, and `Escape` on an open right-click menu closes only the menu instead of also leaving edit mode.

## Changes in 0.17.0

- A whole-view summary that fails or is stopped keeps the batches it finished; saying "try that again" continues it, running only the remaining batches with the original question.
- The AI remembers a failed request and the explanation you saw, so you can say "try that again" or ask why it failed. Every failure explanation now ends with where the run stopped: the step, how long it had been there, and the step before.
- Until OpenAI responds, the chat says "Waiting for OpenAI…" instead of "Thinking…". A request OpenAI never answers fails after 15 seconds at Off or Low thinking (60 s Medium, 120 s High) with a message to check the internet connection, instead of waiting up to 10 minutes.
- Questions that do not read your notes answer faster in large views: the view is no longer processed note by note up front. With diagnostic activity on, the first line shows how long preparing the view took, and each step shows how much note text it read.
- Summaries no longer fail because the AI left out its list of supporting notes (OpenAI now enforces the answer format), and a retry tells the model what was wrong.
- Fixed: pressing Stop ended in a fatal error; stray boxes and "cite" appeared around some citations; a step OpenAI never answered was described as "the reply was empty".

## Changes in 0.16.0

- Right-clicking outside any note opens a fuller menu: Add/Paste Note at Top, Undo, Redo, Go to Top, Go to Bottom, Fully Expand/Collapse All, View (All or Untagged notes), Sort by, Show (Chat, Tabs, Tags in List), Theme (System, Light, Dark), New Tab, Open/Switch Namespace, Reminders, Export View as HTML and Log Out. The current choices are ticked.
- The note menu is grouped: Copy Note, Paste, Add, Move, Outline, Focus, Export, the editing actions, and Delete Note last. Keyboard shortcuts show on the right of both menus, and actions that cannot happen from that note are hidden.
- Move to Bottom (in Move, or ⇧⌘↓) puts a note after its last sibling, or after the view's last note (the last match in a search). The view stays put: the notes above keep their place and the ones below close the gap.
- A down arrow under the up arrow goes to the bottom of the list, even when the end is not loaded yet; each arrow is dimmed when you are already at its end. Both arrows, and Focus ▸ Full Screen (now also offered while editing), save the note and leave edit mode first.
- The right-click menu closes when the pointer moves well away from it, and keys pressed in full-screen view no longer reach the list behind it.

## Changes in 0.15.0

- Pasting JSON, a chess position (FEN), a diff, a Mermaid diagram or a LaTeX block tags the note for it as you paste: the plain tag into an empty note, `((…))` around the paste in a note that already has text. ⌘Z right after the paste removes the tag with it; ⇧⌘V pastes without detection.
- New formats: `@code=python` (or any language) highlights code, `@diff` colours diffs, `@mermaid` draws a diagram without a Markdown fence, and `@chess` draws a FEN position as a board. JSON, code and diff blocks are more compact.
- Switching namespace stays in one tab: on the login screen the panel clears as you pick and the other namespace's login screen fades in under the same logo, with no white flash. In the app, Open/Switch namespace offers Open in This Tab or Open in New Tab.
- Tag suggestions: tags used elsewhere in the tree, or named in nearby notes, no longer get a boost; only the note's own text does. A new Tag Suggestions setting can also suggest tags that a parent or the rules already apply.
- Change password with no password opens Add password, and Open/Switch namespace with only one namespace opens Create namespace. The AI tag-proposal menu items now say they are about AI-proposed tags.
- Fixed: Add reminder did nothing (a missing title now says so); a password change could end on Session locked; right-clicking math or a Mermaid diagram showed the browser's menu; the Untagged notes × needed two clicks while editing a note; indented JSON and pie charts pasted into a note showed as invalid; a tiny scrollbar beside tall math; a white stripe and logo shift on the login screen with always-visible scrollbars.

## Changes in 0.14.0

- A new login screen: one dark screen with the MetaList logo. The namespace, password and OK fade in together; once the password is accepted, the loading progress slides in with the current step and the seconds elapsed. When the first login after an update backs up and upgrades the namespace, a note under OK says so. The Session locked page has the same look, and there is no white flash between them.
- Web link titles: links to Reddit (including share links), YouTube, Vimeo, TikTok, Spotify and SoundCloud get their real titles. Lookups are paced per site, so a note full of links no longer trips a site's rate limit. Login, consent and site-name-only titles ("Sign in", "Reddit") show the link instead. The new command palette action Retry failed link titles asks every failed link again, with a progress dialog.
- Quoted search also matches link titles and the URLs hidden behind link labels, and the AI sees those URLs too. Pasting into a quoted search inserts the text as copied.
- `[[note id]]` is always a link, even in a note with a `[[ ]]` formatting tag.
- The startup output in the terminal is easier to read: the version, a check mark per check, and each namespace's URLs lined up.
- Fixed: clicking the AI chat's $ or eye button twice quickly crashed with "Redundant state change".

## Changes in 0.13.0

- Dictation: text from speech-to-text tools such as Superwhisper, pasted into the search bar or any tag field, becomes your existing tags ("neural network" gives `neural-network`). Say "quote … end quote" for text, "minus" to exclude, "at" before meta tags such as `@todo`. In a note, the words after "start tags" go to its tag bar. The phrases are set in Dictation Settings, and one undo restores what was pasted.
- A quoted search with a space at its edge matches whole words: `" fat"` no longer finds "father".
- The AI keeps a record of what it did for each answer (notes read, searches, web pages opened), so questions like "did you search the web for that?" are answered from what actually happened.
- Dropping a `.txt`, `.md`, `.csv` or `.json` file stores it as before and adds its text as a child note, shown as Markdown, a table or formatted JSON. File pills show the extension (`.MD`, `.CSV`, …), and hovering a pill says that clicking downloads the file.
- Typing one letter in the tag bar now narrows the suggestions you were already shown instead of reordering them, so the tag you want is in the top five far more often.

## Changes in 0.12.0

- AI chat is now a tool-using agent: in one answer it can look up MetaList help, read and search the notes in your view, open web pages, and open menus, instead of picking a single route up front. Answers cite notes and web pages with clickable references, including each item listed from a web page.
- Nothing changes without your Yes: tag operations ask first with the exact change, and web addresses that carry words from your notes ask before opening. Summaries that fit in one pass start without a dialog, and summaries never block other edits while they run.
- "How do I change…" questions open the menu that holds the setting; release notes are part of the help. AI prompts and skills are no longer editable, and a $ button shows or hides the spend estimate.
- The AI is told only that a note is private, never which privacy setting hides it, and failed AI steps are explained in the chat.
- Leaving edit mode keeps your place, with no highlight; a collapsed note you changed stays expanded. Clicking into a note keeps the clicked spot under the pointer, including in diagrams and formulas.
- Dragging a note shows a ghost, a drop line and a direction cursor; the note lands where you dropped it without the page scrolling.
- Searches that cannot be parsed are explained politely instead of failing.

## Changes in 0.11.0

- Large namespaces stay fast while scrolling: only a band of root notes around the viewport is loaded, the server remembers what each tab shows so the browser no longer sends note hashes, and rendered notes are cached.
- Tag suggestions, searches with only exclusions (`-tag`), and the updated/content-volume sort orders respond much faster on large namespaces.
- Accepting or removing tag proposals in bulk, renaming or deleting a tag, and undoing a large delete no longer rebuild every note's inherited tags.
- Unlocking an encrypted namespace is faster, and the startup encryption audit no longer loads every attachment into memory.
- Fixed undo of deleting a note whose children have several children, and "accept all" failing on tag bars with leading or trailing spaces.
- Fixed crashes in the status check after returning to a tab and in scroll-position saving.

## Changes in 0.10.0

- Excalidraw diagrams: add one from the note's right-click menu or the command palette, and double-click a diagram to edit it full screen. Diagrams autosave, show light and dark previews, resize like images, and each editing session is one undo step. The editor is bundled locally and needs no Node server.
- The dark theme uses neutral greys with a brighter accent, the light theme header is darker, and Note Layout & Appearance adds note corner and tag style settings.
- References to a note that starts with an image or diagram show its thumbnail. Collapsed notes, reference titles, and backlink previews show only the first line.
- Fixed a command palette crash on queries with no matches.
- The database schema moves to version 10. Password-protected namespaces migrate after unlock, with the usual automatic backup first.

## Changes in 0.9.0

- AI chat can browse the web in disabled, contextual, or unrestricted mode, fetch multiple pages concurrently, and cite the specific pages used as evidence.
- Complete-scope summaries and tag suggestions can process every permitted note in bounded parallel batches after user approval, with visible per-batch progress and final synthesis.
- AI chat retains selected-note and tree context while enforcing redaction boundaries, and reference navigation uses temporary result collections without polluting search history.

## Changes in 0.8.0

- Error diagnostics now record safe request IDs, exception types, and source locations through Loguru; full tracebacks are available only in authenticated encrypted logs.
- Releases run the full cross-platform matrix once on the `main` push. The tag publishes those exact tested distributions without rerunning the matrix.

## Changes in 0.7.5

- Unexpected API 500 errors now show the exception class and MetaList source line in the browser, without exposing note contents, exception messages, or local filesystem paths.
- A local release command validates the exact cross-platform CI matrix, publishes only its tested artifacts, then verifies the public PyPI package in a clean installation.

## Changes in 0.7.4

- Updates use a private, checksum-verified uv release on Windows, macOS, and Linux. The updater does not execute a user-installed uv, and it revalidates both the cached official archive and extracted executable before each use.
- The HTTPS listener retries one bodyless safe request after a transient backend reset, records final transport failures server-side, and never replays a mutation or request body.
- Release CI builds one distribution pair, starts independent platform/Python, installed-update, browser-smoke, and browser-soak gates in parallel, and caches only hash- or lockfile-verified dependencies.

## Changes in 0.7.3

- Windows updates use a private verified uv release when an older installer is vulnerable to the reported PE-resource access-denied failure. A standalone repair ZIP can bootstrap installations whose existing updater cannot update itself.
- Release candidates now run the complete test and installed-package matrix on Windows, macOS, and Linux across Python 3.10–3.14. Real Chrome and Firefox exercise repeated cold loads and encrypted login on every operating system; Windows also checks Edge over verified LAN HTTPS and the repair path from a published older release.

## Changes in 0.7.2

- Login, hydration, and workspace requests share one initialized browser-tab identity. Losing the `sessionStorage` copy while opening the workspace no longer causes the reported missing-tab-ID crash. The external trigger for that storage loss remains unconfirmed.
- AI chat preserves the edited note and includes its permitted tree, tags, and cached URL titles. Search redaction and cloud privacy restrictions apply to every node; blocked selections expose only their availability reason.
- Added on-demand AI help and menu actions, privacy previews, and Copy Response throughout assistant message bubbles. OpenAI is the supported inference provider.
- LLM regressions use current production prompts, default to five trials with cache-aware parallel scheduling, and can run only cases affected by prompt or skill changes.
- Improved Grammarly edit preservation and search suggestions that match the complete active clause.

## Changes in 0.6.3

- Restored HTTPS connection reuse and aligned the pending accept queue with the existing worker capacity, so a browser’s six-connection startup burst is admitted.
- Every page load or refresh checks PyPI asynchronously. A newly discovered release shows a dismissible notice linking to Version Info; typing `update` in the menu also finds it.
- Managed uv installations can update from Version Info, using the existing preflight, verified immutable backups, and namespace restart flow. Source checkouts and unmanaged installations explain why in-app installation is unavailable.
- Release validation now transfers every installed startup asset through concurrent persistent HTTP/HTTPS connections on all supported platforms and Python versions. Actual Edge startup over LAN-style HTTPS is also required on Windows before publication.

## Changes in 0.6.2

- Namespace startup allows two minutes, with progress every five seconds, instead of failing after 12 seconds on a busy machine. `METALIST_STARTUP_TIMEOUT_SECONDS` can increase the allowance. Failed children are stopped and reaped.
- Updates preserve the running Python interpreter and validate a disposable installation and namespace startup before stopping live servers. uv then installs the tested package/dependency versions from its cache without network access.
- Python 3.14 is supported. Command-line legacy imports also work when Python lacks Tk's native GUI component.
- Release validation now includes the real uv update, backups, and multi-namespace restart on Windows, macOS, and Linux across Python 3.10–3.14.

## Changes in 0.6.1

- Removed the unused performance overlay, including its menu option and background state updates, fixing a fatal redundant-state error during note rearranging. Obsolete overlay preferences and command usage are discarded automatically.

## Changes in 0.6.0

- Open notes and their children in multiple live, read-only floating windows. Drag and resize them, keep them visible across searches and tabs, and follow links or copy passwords. Saved changes refresh every half second.
- Double-click selects complete tags, including punctuation and prefixes, in search and tag bars.
- Choose sorting modes from the background right-click menu. Creation sorting uses the root note's creation time; last-updated sorting includes descendants and ignores reference display-form changes.
- Context menus have icons throughout. Full-screen notes have compact spacing, and both read-only views keep steady borders on hover.
- Fixed Version Info loading and state-transition errors during editing, focus changes, tab switching, and duplication.

## Changes in 0.5.0

- Sound support is removed entirely; reminders retain their visual behavior. The live database migrates to schema 9, with encrypted namespaces migrating after unlock. Existing backups remain unchanged. See [sound removal](docs/ui/sounds.md).
- Remove Formatting supports arbitrary spans within pasted headings. Whole-note Cmd+U removes leading/trailing blank lines and retains at most one empty line between sections.
- This release includes the security, recovery, resource-limit, state-ownership, and performance work documented in the [implementation and coverage map](docs/testing/coverage-map.md).
