# MetaList vaults, backups, exports, and updates

Vaults isolate notes, preferences, tags, reminders, and authentication. A
vault is not a search context. Search contexts are saved searches within the same vault.
Open/Switch Vault… opens a picker of reachable vaults with two buttons: Open in
This Tab (switching keeps one tab) and Open in New Tab; with no other vault
yet it opens Create Vault… instead. Create Vault… opens
the new vault wizard: name and ports, then, in the new vault, a password, an AI
and bringing in notes. Rename Current Vault… opens a rename form. Delete Vault…
opens a confirmation form; do not execute deletion or imply it has happened.
Manage Vault Ports… edits each vault's ports and whether it is shared on the
network (the Shared box: other computers may open it). Saving restarts each
running vault whose ports or sharing changed, at once; the current vault reopens
at its new address and asks for its password again. A vault that is not shared
does not appear on another computer at all.

Back Up Now… is an operation, not merely opening a dialog. It can prompt for
backup folder/settings and creates one versioned .tar.gz archive per vault
containing its notes database and its files (the file catalog and every stored file) when present. The result
shows one row per vault. A vault whose stored file is gone (lost from disk) is
still backed up, without that file: the result says "<vault> is missing 1 file.
This backup was made without it.", and the backup before an update says the same
and the update goes on. The help action cannot invoke backup creation.
Backup reminder (menu: Off, Daily, Weekly, Every 2 weeks, Monthly; Weekly by
default) floats a card when this vault's newest backup is older than that;
its Back Up Now opens Backup Settings and × hides it for a day. The card leaves
with the click on Back Up Now and stays away while the backup is made; it
comes back if the backup is cancelled or fails.
On the hosted service (MetaList run for you) there is no backup folder: the
service keeps hourly snapshots, and Download Your Own Copy… saves the whole
vault (every note and file) as one encrypted backup file through the browser,
after a dialog that says its size. That file opens only with the vault's
password, with Restore from Backup… in the free MetaList on your own computer.
Remind Me to Keep My Own Copy (Off by default) floats a card with Download a
copy when the last downloaded copy is older than the chosen interval.
When a hosted account's subscription or trial has ended, its vault is
read-only: everything can be read, searched, exported and downloaded as your
own copy, and the password can be changed, but nothing can be edited, added,
imported or deleted until the person subscribes (the Subscribe button on the
"This vault is read-only." card). Reminders and tag relationships can still be
looked at, not changed, and no reminder fires. Nothing is deleted meanwhile.
After subscribing, an open page asks for the password once the vault has
restarted and then takes edits again, without a reload.
Restore from Backup… opens a picker for configured-folder snapshots. The user
chooses and confirms a restore; success is confirmed with OK before reloading.
Choose File… under its list restores a backup kept anywhere on this computer
(Downloads, a USB stick): the file joins the list on top, chosen; the backup
folder setting stays as it is. The file must keep the name MetaList gave it.
A copy that lacks files (a backup made after the vault lost a stored file, or a
hosted vault's own copy after the service lost one) says so before the restore starts: "This copy is missing 1 file."
Going on restores everything else; a note that showed a lost file shows
"Missing reference" where it was. The lost file cannot be brought back from
that copy.
Opening this picker neither restores data nor changes backups. Existing backup
files are immutable recovery artifacts: no rewriting/repackaging/migration of
historical backups, including after password or schema changes. Restore installs
and migrates the live database only, leaving its source unchanged. Keep the
password that was used for an older encrypted snapshot. The restored live copy
inherits that snapshot's password/encryption state; restore does not substitute
the current live password or choose a new password. A later explicit password
change affects only that restored live copy. A backup is not the same
as an HTML export.

Export View as Markdown… (the command palette; a note's menu has Export ▸ Note as Markdown…)
writes notes as standard Markdown that any app reads: one `.md` file, or a `.zip` with the
files beside it. It is how to take notes out of MetaList as plain text. A walkthrough asks
how to lay the notes out (an outline, a document with headings, or plain paragraphs), whether
to write tags and hidden dates, what becomes of embedded notes, whether the files come along,
and whether passwords are written out (they are hidden unless included and confirmed); each
choice shows a few of the export's own notes as the file would have them. The file is not
encrypted. It is not a backup: colours, sizes and inherited tags are not written, and
MetaList cannot read it back exactly. Only a backup restores a vault.

Export View as HTML… exports the current view for viewing/sharing (and, with its MetaList
data, for another MetaList to import), not a full restorable database backup. It and Print (note menu, view menu, palette `Print View…`) show
the view as it is shown (search, sort, Untagged; notes a search leaves out are
absent), after a dialog setting the title (it heads the file and names it;
Suggest with AI can propose one). An exported file starts collapsed and expanded
as MetaList shows the notes (embeds too), its arrows working; a print is light,
fully expanded, without arrows, keeping MetaList's colours.
When @password or @username notes would show, an Include Unredacted Passwords
(Usernames, or Usernames and Passwords) checkbox appears (unchecked: shown as
••••••••; checked: readable, and the file or print is not encrypted).
Exported files copy usernames, included passwords and copyable values on click.
In an exported file a link to a note that is in the file goes to that note when pressed, opening the notes it sits in; a link to a note outside the file stays text.
With files that are not pictures in what is exported, the Export dialog has Include N Files (size), ticked: the files go inside the HTML page, and pressing a file's card in the exported page saves it. Unticked, the cards show the files' names only. Pictures are in the page either way; a print carries no files.
No tags are shown in an exported page or a print. A download's dialog has Include MetaList Data, ticked: the page then carries, out of sight, what another MetaList needs to bring the notes back exactly (each note's text as written, its tags and AI-proposed tags, its folding, dates, the notes it sits under, and the files it shows), and Include N Tag Rules, ticked, the tag rules about the exported tags (its tooltip lists them; dimmed while the data box is unticked). Anyone who opens the file in a text editor can read that data, tags included. Never in it: AI keys, the vault password, preferences, privacy rules, search contexts, the AI chat. Hidden passwords stay hidden in the data too.
Importing a MetaList export: Import… > Exported file, or drop the file on MetaList (Import Notes or Keep as File). It is recognised by its first line, not its name. The import reads only that data and asks: what to import (Notes only, keeping every @ tag; Notes and tags, adding the AI-proposed tags; or Notes, tags and rules, offering only what the file carries, the most of it chosen at first); how incoming tags are named (As they are, With a prefix or With a suffix, with an example from the file and which of them the vault already has; @ tags are never renamed, values are kept); and, when some of its notes are already in the vault (the same note, by its id), Keep both (chosen at first: the file's come in as copies) or Replace the old notes (a note the file has differently takes its place; one the file has as it is stays; one that may have been edited here is kept unless Also replace is ticked). Replacing can't be undone: Back Up First opens Back Up Now and comes back to the same screen. Every imported note gets the tag imported:source=metalist:at=…:from="<export title>" and goes after the last note in the list. A damaged or hand-changed file is refused, and nothing of it is kept; a file from a newer MetaList is refused with a sentence saying so.
When a note going out links to a note that is not in the export, the Export dialog has Include N Referenced Notes, unticked. Ticked, those notes are added at the end of the page under a rule and a Referenced Notes: heading, each with the notes under it, and the links go to them; their own links to yet other notes stay text. Ticking it also updates the file, password and tag rule boxes below it to count the linked notes. A print has no such box.
Attach File… stores an attachment in the vault's files folder, one file per attachment. A file can be any size, as long as it fits on the disk with some room to spare. Over 100 MiB a file can't be previewed, read for search or inlined in an export; it is still kept, downloaded and found by its name.
Trim Unused Files… removes unused attachments and is not an opening action.
The agent can explain these operations but cannot execute them through help.

Version info shows application/database/runtime/vault and encryption status.
It also provides update information; managed uv installs can use the in-app
installer. Opening Version info does not install an update. The user controls
installation/restart; do not claim a particular installed/latest version unless
it was supplied. Local help references cannot establish current release data.
Updates validate a candidate before stopping live vaults and create fresh
backups of each vault's notes and attached files; old backup archives remain
unchanged. Restore refuses a backup with no attached files over a vault that
has some (backups made before an update by MetaList 0.27.0 and earlier have
none): choose another backup. Each vault keeps its newest 3
safety backups (made before an update or a database upgrade, in the vault's own
backups folder), and older ones are removed automatically once the update or
upgrade has succeeded; backups in a folder the user chose follow that folder's
own setting. Do not advise editing or deleting recovery archives to work around
a startup failure.
