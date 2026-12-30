---------------------------- MODULE EditLocks ----------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Fault, RootCount

\* Views (tabs, a phone) editing root notes. A click in a root another view edits takes it over:
\* the outgoing editor keeps a promised time to save and leave, then the new one starts.
\* Clocks are steps: a time that can pass may pass at any moment.
Views == 1..3
Roots == 1..RootCount
None == 0

VARIABLES page,     \* view -> what it does: idle, editing or waiting, and in which root
          holder,   \* root -> the view the server says has it
          from,     \* root -> the outgoing view, while the server still takes its saves
          pending,  \* root -> its holder took it over and has not been told it may start
          notice,   \* view -> the root it lost and has not heard about
          promised, \* root -> the outgoing view whose time to save has not passed (not server state)
          misled    \* a view was made to stop editing a root it holds
vars == <<page, holder, from, pending, notice, promised, misled>>

Idle == [is |-> "idle", root |-> None]
Editing(r) == [is |-> "editing", root |-> r]
Waiting(r) == [is |-> "waiting", root |-> r]

Init == /\ page = [v \in Views |-> Idle] /\ holder = [r \in Roots |-> None]
        /\ from = [r \in Roots |-> None] /\ pending = [r \in Roots |-> FALSE]
        /\ notice = [v \in Views |-> None] /\ promised = [r \in Roots |-> None] /\ misled = FALSE

\* The server's answer to a save. A root nobody holds is open: there the revision check decides.
MayWrite(v, r) == \/ holder[r] = None \/ from[r] = v
                  \/ holder[r] = v /\ (from[r] = None \/ Fault = "startEarly")

\* One root of the server's record, set together. A view that has a root again did not lose it.
Set(r, h, f, p) == /\ holder' = [holder EXCEPT ![r] = h] /\ from' = [from EXCEPT ![r] = f]
                   /\ pending' = [pending EXCEPT ![r] = p]
Hears(v, r) == IF notice[v] = r /\ Fault # "staleNotice" THEN [notice EXCEPT ![v] = None] ELSE notice

\* A click in a root this view sees as free.
Start(v, r) == /\ page[v] = Idle /\ holder[r] = None
               /\ page' = [page EXCEPT ![v] = Editing(r)] /\ Set(r, v, None, FALSE)
               /\ notice' = Hears(v, r) /\ UNCHANGED <<promised, misled>>

\* Take Over, asked again until the server says ready: from a click, or for a change that was
\* refused while this page still edits (its editor stays open meanwhile).
Asks(v, r) == \/ page[v] = Idle /\ holder[r] \notin {None, v}
              \/ page[v] = Waiting(r)
              \/ page[v] = Editing(r) /\ (~MayWrite(v, r) \/ (holder[r] = v /\ pending[r]))
OnReady(v, r) == page' = [page EXCEPT ![v] = Editing(r)]
OnNotReady(v, r) == page' = IF page[v].is = "editing" THEN page ELSE [page EXCEPT ![v] = Waiting(r)]
Ask(v, r) ==
    /\ Asks(v, r) /\ UNCHANGED misled
    /\ CASE holder[r] = None -> /\ OnReady(v, r) /\ Set(r, v, None, FALSE)
                                /\ notice' = Hears(v, r) /\ UNCHANGED promised
         [] holder[r] = v /\ from[r] = None -> /\ OnReady(v, r) /\ Set(r, v, None, FALSE)
                                               /\ UNCHANGED <<notice, promised>>
         [] holder[r] = v /\ from[r] # None -> OnNotReady(v, r) /\ UNCHANGED <<holder, from, pending, notice, promised>>
         \* One view at a time is waited for: whoever asks after it waits its turn.
         [] holder[r] \notin {None, v} /\ pending[r] /\ Fault \notin {"takeFromWaiting", "noTurns"} ->
                OnNotReady(v, r) /\ UNCHANGED <<holder, from, pending, notice, promised>>
         [] OTHER -> /\ OnNotReady(v, r) /\ Set(r, v, holder[r], TRUE)
                     /\ notice' = [Hears(v, r) EXCEPT ![holder[r]] = r]
                     /\ promised' = IF promised[r] = None THEN [promised EXCEPT ![r] = holder[r]] ELSE promised

\* The promised time passed (5 seconds).
TimeUp(r) == /\ (from[r] # None \/ promised[r] # None)
             /\ from' = [from EXCEPT ![r] = None] /\ promised' = [promised EXCEPT ![r] = None]
             /\ UNCHANGED <<page, holder, pending, notice, misled>>
\* A page that waits asks several times a second. The server stops keeping the root for one that does not.
StopsKeeping(r) == /\ pending[r] /\ from[r] = None /\ page[holder[r]].root # r
                   /\ pending' = [pending EXCEPT ![r] = FALSE]
                   /\ UNCHANGED <<page, holder, from, notice, promised, misled>>

\* The record once v lets go of these roots. One it had not started in goes back to the outgoing view.
Back(r) == Fault # "dropOutgoing" /\ from[r] # None
LetGo(v, roots) ==
    /\ holder' = [r \in Roots |-> IF r \in roots THEN (IF Back(r) THEN from[r] ELSE None) ELSE holder[r]]
    /\ pending' = [r \in Roots |-> pending[r] /\ r \notin roots]

\* The status check: what the page edits. While it waits it says it edits nothing.
Check(v) ==
    LET r == IF page[v].is = "editing" THEN page[v].root ELSE None
        lost == notice[v]
        told == lost # None /\ r # None /\ (lost = r \/ Fault = "wrongRoot")
        letsGo == {q \in Roots : holder[q] = v /\ q # r /\ Fault # "idleKeeps" /\ (~pending[q] \/ Fault = "waitingLetsGo")}
    IN IF told
       THEN \* It saves and leaves. Its next check ends the handover.
            /\ page' = [page EXCEPT ![v] = Idle] /\ notice' = [notice EXCEPT ![v] = None]
            /\ misled' = (misled \/ (holder[r] = v /\ ~pending[r]))
            /\ UNCHANGED <<holder, from, pending, promised>>
       ELSE /\ UNCHANGED <<page, misled>>
            /\ notice' = [notice EXCEPT ![v] = None]
            /\ promised' = [q \in Roots |-> IF promised[q] = v /\ q # r THEN None ELSE promised[q]]
            /\ from' = [q \in Roots |-> IF (from[q] = v /\ q # r) \/ q \in letsGo THEN None ELSE from[q]]
            /\ holder' = [q \in Roots |-> IF q \in letsGo THEN None
                                          ELSE IF q = r /\ holder[q] = None THEN v ELSE holder[q]]
            /\ pending' = [q \in Roots |-> pending[q] /\ q \notin letsGo]

\* Escape or a click elsewhere: saved and left. The server hears at the next check.
Leave(v) == /\ page[v].is = "editing" /\ page' = [page EXCEPT ![v] = Idle]
            /\ UNCHANGED <<holder, from, pending, notice, promised, misled>>
\* The request to take over failed (its message is shown).
GiveUp(v) == /\ page[v].is = "waiting" /\ page' = [page EXCEPT ![v] = Idle]
             /\ UNCHANGED <<holder, from, pending, notice, promised, misled>>
\* Not heard from for its lease: closed, or asleep with its editor open.
Lapse(v) == LET roots == {r \in Roots : holder[r] = v} IN
            /\ \/ page' = [page EXCEPT ![v] = Idle]
               \/ page[v].is = "editing" /\ page' = page
            /\ LetGo(v, roots)
            /\ from' = [r \in Roots |-> IF r \in roots \/ from[r] = v THEN None ELSE from[r]]
            /\ promised' = [r \in Roots |-> IF promised[r] = v THEN None ELSE promised[r]]
            /\ notice' = [w \in Views |-> IF w = v \/ (notice[w] \in roots /\ holder'[notice[w]] = w) THEN None ELSE notice[w]]
            /\ UNCHANGED misled

Next == \/ \E v \in Views, r \in Roots : Start(v, r) \/ Ask(v, r)
        \/ \E v \in Views : Check(v) \/ Leave(v) \/ GiveUp(v) \/ Lapse(v)
        \/ \E r \in Roots : TimeUp(r) \/ StopsKeeping(r)
AsksAgain(v) == \E r \in Roots : (page[v] = Waiting(r) \/ (holder[r] = v /\ pending[r])) /\ Ask(v, r)
Spec == Init /\ [][Next]_vars
        /\ \A v \in Views : WF_vars(Check(v)) /\ SF_vars(AsksAgain(v))
        /\ \A r \in Roots : WF_vars(TimeUp(r)) /\ WF_vars(StopsKeeping(r))

\* While a view holds a root, one editor at most can save in it.
OneEditor == \A r \in Roots : holder[r] # None =>
    Cardinality({v \in Views : page[v] = Editing(r) /\ MayWrite(v, r)}) <= 1
\* Until it has left or its time has passed, the outgoing editor can still save.
PromisedTime == \A r \in Roots : promised[r] # None => MayWrite(promised[r], r)
StopsOnlyWhenTaken == ~misled
WaitEnds == \A v \in Views : (page[v].is = "waiting") ~> (page[v].is # "waiting")
\* A root nobody edits does not stay locked.
NoLeftoverLock == \A r \in Roots, v \in Views :
    (holder[r] = v /\ page[v] = Idle) ~> (holder[r] # v \/ page[v] # Idle)
=============================================================================
