------------------------------- MODULE Recovery -------------------------------
EXTENDS Naturals
CONSTANT Fault
VARIABLES phase, gen, result, reserved, deliveries, writes, stopped, online, crashed
vars == <<phase, gen, result, reserved, deliveries, writes, stopped, online, crashed>>
Init == /\ phase = "new" /\ gen = 1 /\ result = 0 /\ reserved = FALSE
        /\ deliveries = 0 /\ writes = 0 /\ stopped = FALSE /\ online = TRUE /\ crashed = FALSE
Live == online /\ ~stopped
Stable == UNCHANGED <<online, crashed, stopped>>
Start == /\ Live /\ phase = "new" /\ phase' = "running"
         /\ Stable /\ UNCHANGED <<gen, result, reserved, deliveries, writes>>
Fail == /\ Live /\ phase = "running" /\ phase' = "failed"
        /\ Stable /\ UNCHANGED <<gen, result, reserved, deliveries, writes>>
ManualRetry == /\ Live /\ phase = "failed" /\ gen < 2
               /\ gen' = gen+1 /\ phase' = "running" /\ Stable
               /\ UNCHANGED <<result, reserved, deliveries, writes>>
Finish(g) == /\ Live /\ phase = "running" /\ (g = gen \/ Fault = "old")
             /\ result' = g /\ phase' = "complete" /\ reserved' = (Fault # "split")
             /\ Stable /\ UNCHANGED <<gen, deliveries, writes>>
BeginDelivery == /\ Live /\ phase = "complete" /\ reserved
                 /\ phase' = "sending" /\ Stable
                 /\ UNCHANGED <<gen, result, reserved, deliveries, writes>>
Deliver == /\ Live /\ phase = "sending" /\ reserved
           /\ deliveries' = deliveries+1 /\ phase' = "delivered" /\ reserved' = FALSE
           /\ Stable /\ UNCHANGED <<gen, result, writes>>
Apply == /\ online /\ (~stopped \/ Fault = "late") /\ phase = "delivered"
         /\ phase' = "applied" /\ writes' = writes+1
         /\ Stable /\ UNCHANGED <<gen, result, reserved, deliveries>>
Stop == /\ Live /\ stopped' = TRUE /\ reserved' = FALSE /\ phase' = IF Fault = "late" /\ phase = "delivered" THEN phase ELSE "cancelled"
        /\ phase \notin {"applied","cancelled"}
        /\ UNCHANGED <<gen, result, deliveries, writes, online, crashed>>
Crash == /\ online /\ ~crashed /\ online' = FALSE /\ crashed' = TRUE
         /\ UNCHANGED <<phase, gen, result, reserved, deliveries, writes, stopped>>
Recover == /\ ~online /\ online' = TRUE
           /\ LET replay == phase = "delivered" /\ Fault = "replay"
                  resend == phase = "running" /\ Fault = "resend"
                  resume == phase \in {"complete","sending"} /\ Fault = "resume"
              IN /\ phase' = CASE replay \/ resume -> "complete"
                               [] resend -> "new"
                               [] phase \in {"applied","cancelled"} -> phase
                               [] OTHER -> "interrupted"
                 /\ stopped' = ~(replay \/ resend \/ resume \/ phase = "applied")
                 /\ reserved' = (replay \/ resume)
           /\ UNCHANGED <<gen, result, deliveries, writes, crashed>>
Next == Start \/ Fail \/ ManualRetry \/ (\E g \in 1..gen: Finish(g))
        \/ BeginDelivery \/ Deliver \/ Apply \/ Stop \/ Crash \/ Recover
Spec == Init /\ [][Next]_vars /\ WF_vars(Recover) /\ WF_vars(BeginDelivery) /\ WF_vars(Deliver)
Current == result = 0 \/ result = gen
AtomicOutbox == reserved = (phase \in {"complete","sending"})
Once == deliveries <= 1 /\ writes <= 1
NoLateWrite == stopped => writes = 0
NoAutoResend == [][(~online /\ phase = "running" /\ online') => phase' = "interrupted"]_vars
NoResume == [][(~online /\ phase \in {"complete","sending"} /\ online')
                => (stopped' /\ phase' = "interrupted" /\ ~reserved')]_vars
Drain == reserved ~> (deliveries = 1 \/ stopped)
===============================================================================
