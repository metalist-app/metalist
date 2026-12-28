---------------------------- MODULE NoteOrder ----------------------------
EXTENDS Naturals, FiniteSets, Sequences
CONSTANT Fault

\* Notes stored as the server stores them: each names its parent, the note before it and the
\* note after it. A move, a deletion or an undo writes several of these links. A page asks from
\* the list it shows, which another view may have changed since, so any request may arrive.
Notes == 1..4
None == 0
VARIABLES parent, prev, next, there, \* the saved links
          undo,                      \* the last change's way back, for the view that made it
          expected                   \* the note's place the request asked for, checked after it
vars == <<parent, prev, next, there, undo, expected>>
Links == [parent |-> parent, prev |-> prev, next |-> next, there |-> there]

Nothing == [kind |-> "none"]
Init == /\ parent = [n \in Notes |-> None] /\ there = {1, 2, 3}
        /\ prev = [n \in Notes |-> CASE n = 2 -> 1 [] n = 3 -> 2 [] OTHER -> None]
        /\ next = [n \in Notes |-> CASE n = 1 -> 2 [] n = 2 -> 3 [] OTHER -> None]
        /\ undo = Nothing /\ expected = Nothing

RECURSIVE Above(_, _, _)
Above(p, n, left) == IF n = None \/ left = 0 THEN {} ELSE {n} \cup Above(p, p[n], left - 1)
Ancestors(n) == Above(parent, parent[n], Cardinality(Notes))
Under(n) == {m \in there : m = n \/ n \in Ancestors(m)}
Children(p) == {n \in there : parent[n] = p}
Last(p) == LET ends == {n \in Children(p) : next[n] = None} IN IF ends = {} THEN None ELSE CHOOSE n \in ends : TRUE

\* The neighbours close the gap a note leaves.
Without(l, n) == [l EXCEPT !.next = IF l.prev[n] = None THEN @ ELSE [@ EXCEPT ![l.prev[n]] = l.next[n]],
                           !.prev = IF l.next[n] = None \/ Fault = "oneSided" THEN @ ELSE [@ EXCEPT ![l.next[n]] = l.prev[n]]]
\* It is linked in under p, after a and before b.
Placed(l, n, p, a, b) == [l EXCEPT !.parent = [@ EXCEPT ![n] = p],
                                   !.prev = IF b = None THEN [@ EXCEPT ![n] = a] ELSE [@ EXCEPT ![n] = a, ![b] = n],
                                   !.next = IF a = None THEN [@ EXCEPT ![n] = b] ELSE [@ EXCEPT ![n] = b, ![a] = n]]
Save(l) == parent' = l.parent /\ prev' = l.prev /\ next' = l.next /\ there' = l.there

\* A note dragged next to another, wherever that one is now.
Moves(n, p, a, b) ==
    /\ n \notin {a, b}
    /\ (Fault = "intoItself" \/ p \notin Under(n))
    /\ LET left == Without(Links, n)
           ends == {m \in there \ {n} : left.parent[m] = p /\ left.next[m] = None}
       IN Save(IF Fault = "atTheEnd" /\ ends # {} THEN Placed(left, n, p, CHOOSE m \in ends : TRUE, None)
               ELSE Placed(left, n, p, a, b))
    /\ undo' = [kind |-> "move", note |-> n, parent |-> parent[n], prev |-> prev[n], next |-> next[n]]
    /\ expected' = [kind |-> "at", note |-> n, parent |-> p, prev |-> a, next |-> b]
MoveNextTo == \E n \in there : \E s \in there \ {n} :
    \/ Moves(n, parent[s], s, next[s])
    \/ Moves(n, parent[s], prev[s], s)
\* Indent: the last child of the note shown above it, which another view may have moved since.
Indent == \E n \in there : \E above \in there \ {n} :
    /\ parent[above] = parent[n] /\ Moves(n, above, Last(above), None)
Outdent == \E n \in there : parent[n] # None /\ Moves(n, parent[parent[n]], parent[n], next[parent[n]])

NewNote == \E n \in Notes \ there :
    /\ \E p \in there \cup {None} :
        \/ LET a == Last(p) IN Save(Placed([Links EXCEPT !.there = @ \cup {n}], n, p, a, None))
        \/ p # None /\ Save(Placed([Links EXCEPT !.there = @ \cup {n}], n, parent[p], p, next[p]))
    /\ undo' = [kind |-> "new", note |-> n] /\ expected' = Nothing
\* A note is deleted with everything under it.
Removed(n) == LET l == Without(Links, n)
                  gone == IF Fault = "leaveChildren" THEN {n} ELSE Under(n)
              IN [l EXCEPT !.there = @ \ gone, !.parent = [m \in Notes |-> IF m \in gone THEN None ELSE @[m]],
                           !.prev = [m \in Notes |-> IF m \in gone THEN None ELSE @[m]],
                           !.next = [m \in Notes |-> IF m \in gone THEN None ELSE @[m]]]
Delete == \E n \in there :
    /\ Save(Removed(n)) /\ expected' = Nothing
    /\ undo' = [kind |-> "deleted", note |-> n, notes |-> Under(n), links |-> Links]
\* Undo puts back exactly the links its change replaced. Any other view's change empties it,
\* so the notes around are where they were.
Undo == /\ undo # Nothing /\ undo' = Nothing
        /\ CASE undo.kind = "move" ->
                  /\ Save(Placed(Without(Links, undo.note), undo.note, undo.parent, undo.prev, undo.next))
                  /\ expected' = [kind |-> "at", note |-> undo.note, parent |-> undo.parent, prev |-> undo.prev, next |-> undo.next]
             [] undo.kind = "new" -> Save(Removed(undo.note)) /\ expected' = Nothing
             [] undo.kind = "deleted" ->
                  LET n == undo.note
                      back == [Links EXCEPT !.there = @ \cup undo.notes,
                                            !.parent = [m \in Notes |-> IF m \in undo.notes THEN undo.links.parent[m] ELSE @[m]],
                                            !.prev = [m \in Notes |-> IF m \in undo.notes THEN undo.links.prev[m] ELSE @[m]],
                                            !.next = [m \in Notes |-> IF m \in undo.notes THEN undo.links.next[m] ELSE @[m]]]
                  IN Save(Placed(back, n, undo.links.parent[n], undo.links.prev[n], undo.links.next[n])) /\ expected' = Nothing
\* Another view's change: the same kinds of change, and this view can no longer undo its own.
ByAnotherView == /\ undo # Nothing /\ undo' = (IF Fault = "keepOtherUndo" THEN undo ELSE Nothing) /\ expected' = Nothing
                 /\ \E n \in there : \/ Save(Removed(n))
                                     \/ \E s \in there \ Under(n) : n \notin {s, next[s]} /\ Save(Placed(Without(Links, n), n, parent[s], s, next[s]))

Next == MoveNextTo \/ Indent \/ Outdent \/ NewNote \/ Delete \/ Undo \/ ByAnotherView
Spec == Init /\ [][Next]_vars

\* From the top, every note is reached, so none is in a loop or under a note that is gone.
Reachable == \A n \in there : None = parent[n] \/ (Ancestors(n) \subseteq there /\ n \notin Ancestors(n)
                                                   /\ \E top \in Ancestors(n) : parent[top] = None)
\* Each list of siblings is one line: neighbours agree, with one first and one last.
RECURSIVE Line(_, _)
Line(n, left) == IF n = None \/ left = 0 THEN <<>> ELSE <<n>> \o Line(next[n], left - 1)
OneLine == \A p \in there \cup {None} :
    LET children == Children(p)
        firsts == {n \in children : prev[n] = None}
    IN children # {} =>
        /\ Cardinality(firsts) = 1
        /\ LET line == Line(CHOOSE n \in firsts : TRUE, Cardinality(Notes) + 1)
           IN /\ Len(line) = Cardinality(children) /\ {line[i] : i \in 1..Len(line)} = children
              /\ \A i \in 2..Len(line) : prev[line[i]] = line[i - 1]
\* A moved note is where the request asked.
LandsWhereAsked == expected # Nothing =>
    /\ parent[expected.note] = expected.parent /\ prev[expected.note] = expected.prev /\ next[expected.note] = expected.next
=============================================================================
