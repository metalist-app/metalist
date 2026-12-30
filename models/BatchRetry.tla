--------------------------- MODULE BatchRetry ---------------------------
EXTENDS Naturals
CONSTANT Fault

\* One editing pass, distinct texts, one request to save A and create a sibling.
\* A non-idempotent sibling makes repeated execution observable even when the
\* second save of A would leave the text and revision unchanged.
VARIABLES phase, text, revision, base, siblings, receipt, cached, peer, draft, dirty, readBack, old
vars == <<phase, text, revision, base, siblings, receipt, cached, peer, draft, dirty, readBack, old>>

Init == /\ phase = "editing" /\ text = "initial" /\ revision = 1 /\ base = 1
        /\ siblings = 0 /\ receipt = FALSE /\ cached = FALSE /\ peer = FALSE
        /\ draft = "A" /\ dirty = TRUE /\ readBack = FALSE /\ old = FALSE

Step(p) == /\ phase' = p
           /\ UNCHANGED <<text, revision, base, siblings, receipt, cached, peer, draft, dirty, readBack, old>>

\* One competing commit, including between a duplicate response and fallback.
Compete == /\ phase \notin {"saved", "conflict", "held"} /\ ~peer
           /\ peer' = TRUE /\ text' = "C" /\ revision' = revision + 1
           /\ UNCHANGED <<phase, base, siblings, receipt, cached, draft, dirty, readBack, old>>

\* A refresh before sending retains the local draft. It cannot authorize it
\* with C's revision. The submitted base is immutable from here to settlement.
Refresh == /\ phase = "editing" /\ peer /\ phase' = "refreshed"
           /\ base' = IF Fault = "refreshBase" THEN revision ELSE base
           /\ UNCHANGED <<text, revision, siblings, receipt, cached, peer, draft, dirty, readBack, old>>
Send == /\ phase \in {"editing", "refreshed"} /\ Step("first")

TypeB == /\ phase \in {"first", "retry", "reply", "fallback", "ack"}
         /\ draft = "A" /\ draft' = "B" /\ dirty' = TRUE
         /\ UNCHANGED <<phase, text, revision, base, siblings, receipt, cached, peer, readBack, old>>

\* First request lost or rolled back before commit. One retry is delivered.
BeforeCommit == /\ phase = "first" /\ Step(IF Fault = "abandon" THEN "stuck" ELSE "retry")
\* If the first response is lost, the durable receipt survives a cache loss.
LoseReply == /\ phase = "reply" /\ phase' = "retry"
             /\ cached' \in BOOLEAN
             /\ UNCHANGED <<text, revision, base, siblings, receipt, peer, draft, dirty, readBack, old>>

\* The tab sleeps past the time the server keeps receipts, before a request or its
\* answer, during a pause or before the fallback. What is old here is older than both the
\* page's limit and the server's: the days between the two are the margin for a clock that
\* runs wrong and for a request already on its way.
Sleep == /\ ~old /\ phase \in {"first", "reply", "retry", "fallback"} /\ old' = TRUE
         /\ UNCHANGED <<phase, text, revision, base, siblings, receipt, cached, peer, draft, dirty, readBack>>

\* The page sends a batch again only while the server must still remember it. Older, it is
\* held: nothing is sent, and the editor's next save is a PUT of its own.
MaySend == phase = "first" \/ ~old \/ Fault = "resendOld"
Hold == /\ phase = "retry" /\ ~MaySend /\ phase' = "held"
        /\ dirty' = (Fault # "heldAsSaved")
        /\ UNCHANGED <<text, revision, base, siblings, receipt, cached, peer, draft, readBack, old>>

\* A duplicate lookup precedes the revision check. This model covers a
\* successful sibling operation if the save is accepted (no partial refusal).
\* receipt records the historical commit. Once old, it may be pruned, so the
\* lookup is taken to miss it.
Duplicate == receipt /\ ~old /\ Fault # "newId"
CanSave == text = "A" \/ base = revision
Commit == /\ phase \in {"first", "retry"} /\ MaySend /\ ~Duplicate /\ CanSave
          /\ text' = "A" /\ revision' = IF text = "A" THEN revision ELSE revision + 1
          /\ siblings' = siblings + 1 /\ receipt' = (Fault # "split")
          /\ cached' = TRUE /\ phase' = IF phase = "first" THEN "reply" ELSE "ack"
          /\ UNCHANGED <<base, peer, draft, dirty, readBack, old>>
Reject == /\ phase \in {"first", "retry"} /\ MaySend /\ ~Duplicate /\ ~CanSave
          /\ Step("conflict")
Repeat == /\ phase = "retry" /\ Duplicate
          /\ Step(IF cached \/ Fault = "assume" THEN "ack" ELSE "fallback")

\* An uncached duplicate repeats only the PUT for A with its original base.
\* With no peer this is a no-op. With C present this must be refused.
Fallback == /\ phase = "fallback"
            /\ IF Fault = "rebase" /\ peer
               THEN /\ text' = "A" /\ revision' = revision + 1 /\ phase' = "ack"
               ELSE /\ UNCHANGED <<text, revision>>
                    /\ phase' = IF CanSave THEN "ack" ELSE "conflict"
            /\ UNCHANGED <<base, siblings, receipt, cached, peer, draft, dirty, old>>
            /\ readBack' = (phase' = "ack")

Acknowledge == /\ phase \in {"reply", "ack"} /\ phase' = "saved"
               /\ dirty' = (draft # "A" /\ Fault # "clearDraft")
               /\ UNCHANGED <<text, revision, base, siblings, receipt, cached, peer, draft, readBack, old>>

Terminal == phase \in {"saved", "conflict", "held"}
Next == Refresh \/ Send \/ Compete \/ TypeB \/ BeforeCommit \/ LoseReply \/ Commit \/ Reject
        \/ Repeat \/ Sleep \/ Hold \/ Fallback \/ Acknowledge \/ ((Terminal \/ phase = "stuck") /\ UNCHANGED vars)
Spec == Init /\ [][Next]_vars /\ WF_vars(Next)

Once == siblings <= 1
Paired == receipt = (siblings > 0)
PeerSafe == peer => text = "C"
DraftSafe == draft = "B" => dirty
\* Cached here means the original outcome is available to this request.
RevisionKnown == phase = "saved" => cached \/ readBack
\* A held change is still shown as unsaved: whether it was applied is not known.
HeldUnsaved == phase = "held" => dirty
Settles == <>(Terminal /\ (phase \in {"conflict", "held"} \/ siblings = 1))
=============================================================================
