----------------------------- MODULE Delegation -----------------------------
EXTENDS Naturals, FiniteSets
CONSTANTS Children, Limit, Fault
VARIABLES phase, stopped, invalid, revoked, grants, writes, deliveries, closedWrites
vars == <<phase, stopped, invalid, revoked, grants, writes, deliveries, closedWrites>>
Zero == [c \in Children |-> 0]
Active == {c \in Children : phase[c] \in {"ask","ready","running","pending"}}
Init == /\ phase = [c \in Children |-> "new"]
        /\ stopped = FALSE /\ invalid = {} /\ revoked = {}
        /\ grants = {} /\ writes = Zero /\ deliveries = Zero /\ closedWrites = Zero
Move(c,p) == phase' = [phase EXCEPT ![c] = p]
Start(c) == /\ ~stopped /\ phase[c] = "new"
            /\ (Cardinality(Active) < Limit \/ Fault = "budget")
            /\ Move(c,"ask")
            /\ UNCHANGED <<stopped,invalid,revoked,grants,writes,deliveries,closedWrites>>
Approve(c) == /\ ~stopped /\ phase[c] = "ask" /\ Move(c,"ready")
              /\ grants' = grants \cup {c}
              /\ UNCHANGED <<stopped,invalid,revoked,writes,deliveries,closedWrites>>
Invalidate(c) == /\ ~stopped /\ phase[c] \in {"ready","running"} /\ c \notin invalid
                 /\ invalid' = invalid \cup {c}
                 /\ UNCHANGED <<phase,stopped,revoked,grants,writes,deliveries,closedWrites>>
Run(c) == /\ ~stopped /\ (phase[c] = "ready" \/ (Fault = "grant" /\ phase[c] = "ask"))
          /\ Move(c,"running")
          /\ UNCHANGED <<stopped,invalid,revoked,grants,writes,deliveries,closedWrites>>
Apply(c) == /\ (~stopped \/ Fault = "late") /\ phase[c] = "running"
            /\ (c \notin invalid \/ Fault = "stale")
            /\ Move(c,"pending")
            /\ writes' = [writes EXCEPT ![c] = @ + 1]
            /\ UNCHANGED <<stopped,invalid,revoked,grants,deliveries,closedWrites>>
Deliver(c) == /\ ~stopped
              /\ (phase[c] = "pending" \/ (Fault = "duplicate" /\ phase[c] = "done"))
              /\ Move(c,"done")
              /\ deliveries' = [deliveries EXCEPT ![c] = @ + 1]
              /\ UNCHANGED <<stopped,invalid,revoked,grants,writes,closedWrites>>
Cancel(c) == /\ ~stopped /\ phase[c] \in {"ask","ready","running"}
             /\ Move(c,"cancelled") /\ revoked' = revoked \cup {c}
             /\ UNCHANGED <<stopped,invalid,grants,writes,deliveries,closedWrites>>
Stop == /\ ~stopped /\ stopped' = TRUE /\ closedWrites' = writes
        /\ UNCHANGED <<phase,invalid,revoked,grants,writes,deliveries>>
Drain(c) == /\ stopped /\ phase[c] \notin {"done","cancelled"} /\ Move(c,"cancelled")
            /\ UNCHANGED <<stopped,invalid,revoked,grants,writes,deliveries,closedWrites>>
Next == Stop \/ \E c \in Children : Start(c) \/ Approve(c) \/ Run(c) \/ Invalidate(c)
                               \/ Apply(c) \/ Deliver(c) \/ Cancel(c) \/ Drain(c)
Spec == Init /\ [][Next]_vars /\ \A c \in Children : WF_vars(Drain(c)) /\ WF_vars(Deliver(c))
Capacity == Cardinality(Active) <= Limit
GrantedBeforeWrite == \A c \in Children : writes[c] > 0 => c \in grants
NoStaleWrite == \A c \in invalid \cup revoked : writes[c] = 0
NoWriteAfterStop == stopped => writes = closedWrites
UniqueDelivery == \A c \in Children : deliveries[c] <= writes[c] /\ writes[c] <= 1
DrainsOnStop == stopped ~> (Active = {})
EventualDelivery == \A c \in Children : (phase[c] = "pending") ~> (stopped \/ phase[c] = "done")
=============================================================================
