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
          snap, snapNeeds
vars == <<listed, blob, writing, noted, undo, draft, waiting, bulk,
          copy, copyNoted, copyListed, copyHas, pinned, retired, snap, snapNeeds>>
names == <<noted, undo, draft, waiting>>
copyVars == <<copy, copyNoted, copyListed, copyHas>>
snapVars == <<snap, snapNeeds>>

Init == /\ listed = FALSE /\ blob = FALSE /\ writing = FALSE
        /\ noted = FALSE /\ undo = FALSE /\ draft = FALSE /\ waiting = FALSE /\ bulk = "none"
        /\ copy = "none" /\ copyNoted = FALSE /\ copyListed = FALSE /\ copyHas = FALSE
        /\ pinned = FALSE /\ retired = FALSE /\ snap = "none" /\ snapNeeds = FALSE

Free == bulk = "none" /\ ~writing /\ (copy # "notes" \/ Fault = "copyUnlocked")

\* The bytes of a file the catalog stopped naming: kept for a pin or an unfinished upload.
Uploading == snap = "finished" /\ snapNeeds /\ Fault # "forgetSnapshot"
Drop == /\ listed' = FALSE
        /\ retired' = (retired \/ (pinned /\ blob))
        /\ blob' = (blob /\ ((pinned /\ Fault # "ignorePin") \/ Uploading))

\* --- A file arrives. Its bytes are whole on disk before the catalog names them. ---
StartUpload == /\ Free /\ ~listed /\ ~blob /\ ~retired /\ writing' = TRUE /\ blob' = TRUE
               /\ UNCHANGED <<listed, names, bulk, copyVars, pinned, retired, snapVars>>
ListUpload == /\ writing /\ writing' = FALSE /\ listed' = TRUE /\ draft' = TRUE
              /\ waiting' = (Fault # "uploadUnprotected")
              /\ UNCHANGED <<blob, noted, undo, bulk, copyVars, pinned, retired, snapVars>>
\* The same file again: the one already stored is given out, even when nothing names it now.
SameUpload == /\ Free /\ listed /\ ~draft /\ draft' = TRUE
              /\ waiting' = (Fault \notin {"uploadUnprotected", "sameUnprotected"})
              /\ UNCHANGED <<listed, blob, writing, noted, undo, bulk, copyVars, pinned, retired, snapVars>>

\* --- Notes. ---
Save == /\ Free /\ draft /\ noted' = TRUE /\ draft' = FALSE /\ waiting' = FALSE
        /\ UNCHANGED <<listed, blob, writing, undo, bulk, copyVars, pinned, retired, snapVars>>
DropDraft == /\ draft /\ draft' = FALSE
             /\ UNCHANGED <<listed, blob, writing, noted, undo, waiting, bulk, copyVars, pinned, retired, snapVars>>
\* The protection ends by itself once the text cannot still be on its way.
EndWaiting == /\ waiting /\ ~draft /\ waiting' = FALSE
              /\ UNCHANGED <<listed, blob, writing, noted, undo, draft, bulk, copyVars, pinned, retired, snapVars>>
DeleteNote == /\ Free /\ noted /\ noted' = FALSE /\ undo' = TRUE
              /\ UNCHANGED <<listed, blob, writing, draft, waiting, bulk, copyVars, pinned, retired, snapVars>>
UndoOrPaste == /\ Free /\ undo /\ noted' = TRUE
               /\ UNCHANGED <<listed, blob, writing, undo, draft, waiting, bulk, copyVars, pinned, retired, snapVars>>
ForgetUndo == /\ Free /\ undo /\ undo' = FALSE
              /\ UNCHANGED <<listed, blob, writing, noted, draft, waiting, bulk, copyVars, pinned, retired, snapVars>>

\* --- Cleanup. ---
Needed == \/ noted
          \/ (undo /\ Fault # "forgetUndo")
          \/ waiting
Trim == /\ Free /\ listed /\ ~Needed /\ Drop
        /\ UNCHANGED <<writing, names, bulk, copyVars, pinned, snapVars>>
\* Notes deleted in bulk with the files only they use. Two databases, so two commits.
BulkBegin == /\ Free /\ listed /\ noted /\ bulk' = "open"
             /\ IF Fault = "filesFirst" /\ ~undo /\ ~waiting
                THEN Drop ELSE UNCHANGED <<listed, blob, retired>>
             /\ UNCHANGED <<writing, names, copyVars, pinned, snapVars>>
BulkCommit == /\ bulk = "open" /\ bulk' = "committed" /\ noted' = FALSE
              /\ UNCHANGED <<listed, blob, writing, undo, draft, waiting, copyVars, pinned, retired, snapVars>>
BulkFiles == /\ bulk = "committed" /\ bulk' = "none"
             /\ IF listed /\ ~Needed THEN Drop ELSE UNCHANGED <<listed, blob, retired>>
             /\ UNCHANGED <<writing, names, copyVars, pinned, snapVars>>
BulkFails == /\ bulk = "open" /\ bulk' = "none"
             /\ UNCHANGED <<listed, blob, writing, names, copyVars, pinned, retired, snapVars>>

\* --- A backup, or an owner's copy being downloaded. ---
CopyNotes == /\ Free /\ copy = "none" /\ copy' = "notes" /\ copyNoted' = noted
             /\ copyListed' = FALSE /\ copyHas' = FALSE
             /\ UNCHANGED <<listed, blob, writing, names, bulk, pinned, retired, snapVars>>
CopyCatalog == /\ copy = "notes" /\ copy' = "copied" /\ copyListed' = listed /\ pinned' = listed
               /\ UNCHANGED <<listed, blob, writing, names, bulk, copyNoted, copyHas, retired, snapVars>>
\* The archive has another name until it is whole.
WriteCopy == /\ copy = "copied" /\ copyHas' = blob
             /\ copy' = "written"
             /\ UNCHANGED <<listed, blob, writing, names, bulk, copyNoted, copyListed, pinned, retired, snapVars>>
Unpin == /\ pinned' = FALSE /\ retired' = FALSE
         /\ blob' = (blob /\ (~retired \/ Uploading))
Publish == /\ copy = (IF Fault = "publishEarly" THEN "copied" ELSE "written")
           /\ copy' = "kept" /\ Unpin
           /\ UNCHANGED <<listed, writing, names, bulk, copyNoted, copyListed, copyHas, snapVars>>
\* A kept backup stays right for good, so the next one may start over.
NextCopy == /\ copy = "kept" /\ copy' = "none" /\ copyNoted' = FALSE /\ copyListed' = FALSE /\ copyHas' = FALSE
            /\ UNCHANGED <<listed, blob, writing, names, bulk, pinned, retired, snapVars>>

\* --- The hosted service's snapshot: databases copied, files named and left where they are. ---
TakeSnapshot == /\ Free /\ copy # "notes" /\ snap = "none" /\ snap' = "finished" /\ snapNeeds' = listed
                /\ UNCHANGED <<listed, blob, writing, names, bulk, copyVars, pinned, retired>>
\* The uploader has taken every file the snapshot names, then removes the snapshot.
Uploaded == /\ snap = "finished" /\ snap' = "none" /\ snapNeeds' = FALSE
            /\ UNCHANGED <<listed, blob, writing, names, bulk, copyVars, pinned, retired>>

\* --- A stop at any moment. Memory goes; an open transaction rolls back. ---
\* Bound: no text naming the file is waiting to be saved when the server stops.
Stop == /\ (~draft \/ Fault = "stopWithDraft")
        /\ writing' = FALSE /\ undo' = FALSE /\ waiting' = FALSE /\ bulk' = "none"
        /\ pinned' = FALSE /\ retired' = FALSE
        /\ copy' = (IF copy = "kept" THEN "kept" ELSE "none")
        /\ copyNoted' = (copy = "kept" /\ copyNoted) /\ copyListed' = (copy = "kept" /\ copyListed)
        /\ copyHas' = (copy = "kept" /\ copyHas)
        /\ UNCHANGED <<listed, blob, noted, draft, snapVars>>
\* At a start that serves the vault: bytes no catalog row and no snapshot names.
Leftover == blob /\ ~listed /\ ~writing /\ ~pinned
Sweep == /\ (Leftover \/ (Fault = "sweepFresh" /\ writing)) /\ ~Uploading /\ blob' = FALSE
         /\ UNCHANGED <<listed, writing, names, bulk, copyVars, pinned, retired, snapVars>>

Next == \/ StartUpload \/ ListUpload \/ SameUpload \/ Save \/ DropDraft \/ EndWaiting
        \/ DeleteNote \/ UndoOrPaste \/ ForgetUndo \/ Trim
        \/ BulkBegin \/ BulkCommit \/ BulkFiles \/ BulkFails
        \/ CopyNotes \/ CopyCatalog \/ WriteCopy \/ Publish \/ NextCopy
        \/ TakeSnapshot \/ Uploaded \/ Stop \/ Sweep
Cleans == Fault # "neverSweep"
Spec == Init /\ [][Next]_vars /\ WF_vars(ListUpload) /\ WF_vars(Publish) /\ WF_vars(WriteCopy) /\ WF_vars(CopyCatalog)
        /\ WF_vars(Uploaded) /\ (Cleans => SF_vars(Sweep))

Stored == listed /\ blob
\* While a bulk deletion is open its notes are still the saved ones: it may yet roll back.
NoteKeepsFile == noted => Stored
UndoKeepsFile == undo => Stored
UnsavedKeepsFile == draft => Stored
ListedIsWhole == listed => blob
CopyAgrees == copy \notin {"none", "notes"} /\ copyNoted => copyListed
KeptCopyIsWhole == copy = "kept" /\ copyListed => copyHas
SnapshotKeepsFile == snap = "finished" /\ snapNeeds => blob
\* Nothing needs it and nothing names it: the space comes back.
SpaceComesBack == (blob /\ ~listed) ~> (~blob \/ listed)
=============================================================================
