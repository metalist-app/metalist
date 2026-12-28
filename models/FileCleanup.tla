--------------------------- MODULE FileCleanup ---------------------------
EXTENDS Naturals
CONSTANT Fault

\* One stored file and everything that can need it: a saved note, undo or a copied note,
\* text not saved yet, a backup being written and a hosted snapshot waiting to be uploaded.
\* One change runs at a time (the one writer). Copies outlast it, so their steps interleave.
VARIABLES listed, blob, writing,     \* the catalog row, the bytes on disk, a new file half stored
          noted, undo, draft, waiting, \* who names the file, and the server's own protection
          bulk,                        \* a deletion of notes together with their files
          copy, copyNoted, copyListed, copyHas, pinned, retired,
          held,                        \* another process copies: its lock keeps every file
          snap, snapNeeds
vars == <<listed, blob, writing, noted, undo, draft, waiting, bulk,
          copy, copyNoted, copyListed, copyHas, pinned, retired, held, snap, snapNeeds>>
names == <<noted, undo, draft, waiting>>
copyVars == <<copy, copyNoted, copyListed, copyHas>>
snapVars == <<snap, snapNeeds>>

Init == /\ listed = FALSE /\ blob = FALSE /\ writing = FALSE
        /\ noted = FALSE /\ undo = FALSE /\ draft = FALSE /\ waiting = FALSE /\ bulk = "none"
        /\ copy = "none" /\ copyNoted = FALSE /\ copyListed = FALSE /\ copyHas = FALSE
        /\ pinned = FALSE /\ retired = FALSE /\ held = FALSE /\ snap = "none" /\ snapNeeds = FALSE

Free == bulk = "none" /\ ~writing /\ (copy # "notes" \/ Fault = "copyUnlocked")

\* The bytes of a file the catalog stopped naming: kept for a pin or an unfinished upload.
Uploading == snap = "finished" /\ snapNeeds /\ Fault # "forgetSnapshot"
Kept == held /\ Fault # "ignoreHold"
Drop == /\ listed' = FALSE
        /\ retired' = (retired \/ (pinned /\ blob))
        /\ blob' = (blob /\ ((pinned /\ Fault # "ignorePin") \/ Kept \/ Uploading))

\* --- A file arrives. Its bytes are whole on disk before the catalog names them. ---
StartUpload == /\ Free /\ ~listed /\ ~blob /\ ~retired /\ writing' = TRUE /\ blob' = TRUE
               /\ UNCHANGED <<held, listed, names, bulk, copyVars, pinned, retired, snapVars>>
ListUpload == /\ writing /\ writing' = FALSE /\ listed' = TRUE /\ draft' = TRUE
              /\ waiting' = (Fault # "uploadUnprotected")
              /\ UNCHANGED <<held, blob, noted, undo, bulk, copyVars, pinned, retired, snapVars>>
\* The same file again: the one already stored is given out, even when nothing names it now.
SameUpload == /\ Free /\ listed /\ ~draft /\ draft' = TRUE
              /\ waiting' = (Fault \notin {"uploadUnprotected", "sameUnprotected"})
              /\ UNCHANGED <<held, listed, blob, writing, noted, undo, bulk, copyVars, pinned, retired, snapVars>>

\* --- Notes. ---
\* What a start waits for is not ended by a save: another page may have the same file.
Save == /\ Free /\ draft /\ noted' = TRUE /\ draft' = FALSE /\ waiting' \in {FALSE, waiting}
        /\ UNCHANGED <<held, listed, blob, writing, undo, bulk, copyVars, pinned, retired, snapVars>>
DropDraft == /\ draft /\ draft' = FALSE
             /\ UNCHANGED <<held, listed, blob, writing, noted, undo, waiting, bulk, copyVars, pinned, retired, snapVars>>
\* The protection ends by itself once the text cannot still be on its way.
EndWaiting == /\ waiting /\ ~draft /\ waiting' = FALSE
              /\ UNCHANGED <<held, listed, blob, writing, noted, undo, draft, bulk, copyVars, pinned, retired, snapVars>>
DeleteNote == /\ Free /\ noted /\ noted' = FALSE /\ undo' = TRUE
              /\ UNCHANGED <<held, listed, blob, writing, draft, waiting, bulk, copyVars, pinned, retired, snapVars>>
UndoOrPaste == /\ Free /\ undo /\ noted' = TRUE
               /\ UNCHANGED <<held, listed, blob, writing, undo, draft, waiting, bulk, copyVars, pinned, retired, snapVars>>
ForgetUndo == /\ Free /\ undo /\ undo' = FALSE
              /\ UNCHANGED <<held, listed, blob, writing, noted, draft, waiting, bulk, copyVars, pinned, retired, snapVars>>

\* --- Cleanup. ---
Needed == \/ noted
          \/ (undo /\ Fault # "forgetUndo")
          \/ waiting
Trim == /\ Free /\ listed /\ ~Needed /\ Drop
        /\ UNCHANGED <<held, writing, names, bulk, copyVars, pinned, snapVars>>
\* Notes deleted in bulk with the files only they use. Two databases, so two commits.
BulkBegin == /\ Free /\ listed /\ noted /\ bulk' = "open"
             /\ IF Fault = "filesFirst" /\ ~undo /\ ~waiting
                THEN Drop ELSE UNCHANGED <<listed, blob, retired>>
             /\ UNCHANGED <<held, writing, names, copyVars, pinned, snapVars>>
BulkCommit == /\ bulk = "open" /\ bulk' = "committed" /\ noted' = FALSE
              /\ UNCHANGED <<held, listed, blob, writing, undo, draft, waiting, copyVars, pinned, retired, snapVars>>
BulkFiles == /\ bulk = "committed" /\ bulk' = "none"
             /\ IF listed /\ ~Needed THEN Drop ELSE UNCHANGED <<listed, blob, retired>>
             /\ UNCHANGED <<held, writing, names, copyVars, pinned, snapVars>>
BulkFails == /\ bulk = "open" /\ bulk' = "none"
             /\ UNCHANGED <<held, listed, blob, writing, names, copyVars, pinned, retired, snapVars>>

\* --- A backup, or an owner's copy being downloaded. ---
CopyNotes == /\ Free /\ copy = "none" /\ copy' = "notes" /\ copyNoted' = noted
             /\ copyListed' = FALSE /\ copyHas' = FALSE
             /\ UNCHANGED <<held, listed, blob, writing, names, bulk, pinned, retired, snapVars>>
CopyCatalog == /\ copy = "notes" /\ copy' = "copied" /\ copyListed' = listed /\ pinned' = listed
               /\ UNCHANGED <<held, listed, blob, writing, names, bulk, copyNoted, copyHas, retired, snapVars>>
\* The archive has another name until it is whole.
WriteCopy == /\ copy = "copied" /\ copyHas' = blob
             /\ copy' = "written"
             /\ UNCHANGED <<held, listed, blob, writing, names, bulk, copyNoted, copyListed, pinned, retired, snapVars>>
Unpin == /\ pinned' = FALSE /\ retired' = FALSE
         /\ blob' = (blob /\ (~retired \/ Kept \/ Uploading))
Publish == /\ copy = (IF Fault = "publishEarly" THEN "copied" ELSE "written")
           /\ copy' = "kept" /\ held' = FALSE
           /\ IF held THEN UNCHANGED <<blob, pinned, retired>> ELSE Unpin
           /\ UNCHANGED <<listed, writing, names, bulk, copyNoted, copyListed, copyHas, snapVars>>
\* Another MetaList process backs the vault up: not under the one writer, so at any moment. It
\* starts reading both databases again until neither changed in between: one step here.
CopyFromElsewhere == /\ copy = "none" /\ copy' = (IF Fault = "copyTorn" THEN "elsewhere" ELSE "copied")
                     /\ held' = TRUE /\ copyNoted' = noted /\ copyListed' = listed /\ copyHas' = FALSE
                     /\ UNCHANGED <<listed, blob, writing, names, bulk, pinned, retired, snapVars>>
CopyRestElsewhere == /\ copy = "elsewhere" /\ copy' = "copied" /\ copyListed' = listed
                     /\ UNCHANGED <<listed, blob, writing, names, bulk, copyNoted, copyHas, held, pinned, retired, snapVars>>
\* A kept backup stays right for good, so the next one may start over.
NextCopy == /\ copy = "kept" /\ copy' = "none" /\ copyNoted' = FALSE /\ copyListed' = FALSE /\ copyHas' = FALSE
            /\ UNCHANGED <<held, listed, blob, writing, names, bulk, pinned, retired, snapVars>>

\* --- The hosted service's snapshot: databases copied, files named and left where they are. ---
TakeSnapshot == /\ Free /\ copy # "notes" /\ snap = "none" /\ snap' = "finished" /\ snapNeeds' = listed
                /\ UNCHANGED <<held, listed, blob, writing, names, bulk, copyVars, pinned, retired>>
\* The uploader has taken every file the snapshot names, then removes the snapshot.
Uploaded == /\ snap = "finished" /\ snap' = "none" /\ snapNeeds' = FALSE
            /\ UNCHANGED <<held, listed, blob, writing, names, bulk, copyVars, pinned, retired>>

\* --- A stop at any moment. Memory goes; an open transaction rolls back. ---
\* The page keeps its text. The catalog says which files were given out lately: a start waits for
\* those, and maybe for one whose text was saved long ago. Another process's copy goes on.
Outlasts == copy = "kept" \/ held
Stop == /\ writing' = FALSE /\ undo' = FALSE /\ bulk' = "none"
        /\ waiting' \in (IF Fault = "stopForgets" THEN {FALSE} ELSE {waiting, listed})
        /\ pinned' = FALSE /\ retired' = FALSE /\ UNCHANGED held
        /\ copy' = (IF Outlasts THEN copy ELSE "none")
        /\ copyNoted' = (Outlasts /\ copyNoted) /\ copyListed' = (Outlasts /\ copyListed)
        /\ copyHas' = (Outlasts /\ copyHas)
        /\ UNCHANGED <<listed, blob, noted, draft, snapVars>>
\* At a start that serves the vault: bytes no catalog row and no snapshot names.
Leftover == blob /\ ~listed /\ ~writing /\ ~pinned /\ ~Kept
Sweep == /\ (Leftover \/ (Fault = "sweepFresh" /\ writing)) /\ ~Uploading /\ blob' = FALSE
         /\ UNCHANGED <<held, listed, writing, names, bulk, copyVars, pinned, retired, snapVars>>

Next == \/ StartUpload \/ ListUpload \/ SameUpload \/ Save \/ DropDraft \/ EndWaiting
        \/ DeleteNote \/ UndoOrPaste \/ ForgetUndo \/ Trim
        \/ BulkBegin \/ BulkCommit \/ BulkFiles \/ BulkFails
        \/ CopyFromElsewhere \/ CopyRestElsewhere \/ CopyNotes \/ CopyCatalog \/ WriteCopy \/ Publish \/ NextCopy
        \/ TakeSnapshot \/ Uploaded \/ Stop \/ Sweep
Cleans == Fault # "neverSweep"
Spec == Init /\ [][Next]_vars /\ WF_vars(ListUpload) /\ WF_vars(Publish) /\ WF_vars(WriteCopy) /\ WF_vars(CopyCatalog)
        /\ WF_vars(CopyRestElsewhere)
        /\ WF_vars(Uploaded) /\ (Cleans => SF_vars(Sweep))

Stored == listed /\ blob
\* While a bulk deletion is open its notes are still the saved ones: it may yet roll back.
NoteKeepsFile == noted => Stored
UndoKeepsFile == undo => Stored
UnsavedKeepsFile == draft => Stored
ListedIsWhole == listed => blob
CopyAgrees == copy \notin {"none", "notes", "elsewhere"} /\ copyNoted => copyListed
KeptCopyIsWhole == copy = "kept" /\ copyListed => copyHas
SnapshotKeepsFile == snap = "finished" /\ snapNeeds => blob
\* Nothing needs it and nothing names it: the space comes back.
SpaceComesBack == (blob /\ ~listed) ~> (~blob \/ listed)
=============================================================================
