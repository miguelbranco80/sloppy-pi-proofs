--------------------------- MODULE WriterPiActual ---------------------------
(*
 * Faithful TLA+ model of Pi Durable's CURRENT shipping `src/session/writer.ts`
 * (pinned commit 64dec65b9, lines 215-298) on a mixed stored/held batch.
 *
 * Compared against the EXACT SAME safety invariants as independent `Writer.tla`.
 * Notice the two lines faithfully transcribed from `writer.ts`:
 *   - Line 271: `if (rejected !== undefined)` has NO `index !== undefined` guard
 *     (so a held part before a rejected stored commit gets OWN_STORAGE!).
 *   - After a received stored part publishes on a rejected call, `stopped` stays FALSE,
 *     so a trailing held part also publishes instead of staying unpublished!
 *
 * Running TLC on this model immediately prints minimal counterexample traces
 * reproducing Findings 1 and 2 from our fault-injecting simulator.
 *)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS
    Parts,
    AllowExtFail

Parts_HS  == <<"H", "S">>
Parts_SH  == <<"S", "H">>
Parts_HSH == <<"H", "S", "H">>

N == Len(Parts)
Indices == 1..N

VARIABLES
    phase, cursor, received, refusedAt, commitRejected, extFailed,
    hostFailed, hostFailAt, published, outcome, unpublished, gateOpen,
    stopped, stopErr

vars == <<phase, cursor, received, refusedAt, commitRejected, extFailed,
          hostFailed, hostFailAt, published, outcome, unpublished, gateOpen,
          stopped, stopErr>>

StoredIndices == { i \in Indices : Parts[i] = "S" }
HeldIndices   == { i \in Indices : Parts[i] = "H" }

IsStoredPrefix(R) ==
    /\ R \subseteq StoredIndices
    /\ \A i \in R, j \in StoredIndices : j < i => j \in R

Init ==
    /\ phase = "INIT"
    /\ cursor = 1
    /\ received = {}
    /\ refusedAt = 0
    /\ commitRejected = FALSE
    /\ extFailed = FALSE
    /\ hostFailed = "NONE"
    /\ hostFailAt = 0
    /\ published = <<>>
    /\ outcome = [i \in Indices |-> "PENDING"]
    /\ unpublished = Indices
    /\ gateOpen = [i \in Indices |-> FALSE]
    /\ stopped = FALSE
    /\ stopErr = "NONE"

StorageComplete ==
    /\ phase = "INIT"
    /\ StoredIndices /= {}
    /\ \E R \in SUBSET StoredIndices :
         /\ IsStoredPrefix(R)
         /\ received' = R
         /\ refusedAt' = 0
         /\ commitRejected' = TRUE
         /\ phase' = "PUBLISHING"
         /\ UNCHANGED <<cursor, extFailed, hostFailed, hostFailAt, published,
                        outcome, unpublished, gateOpen, stopped, stopErr>>

\* Faithful transcription of writer.ts L215-283:
ProcessPart ==
    /\ phase = "PUBLISHING"
    /\ cursor <= N
    /\ LET i == cursor
           isS == Parts[i] = "S"
       IN
       IF stopped THEN
           \* writer.ts L217-225
           /\ outcome' = [outcome EXCEPT ![i] =
                 IF commitRejected /\ isS /\ stopErr /= "EXT" THEN "OWN_STORAGE" ELSE "SESSION_FAILED"]
           /\ cursor' = cursor + 1
           /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                          hostFailed, hostFailAt, published, unpublished, gateOpen, stopped, stopErr>>
       ELSE IF isS /\ ~(i \in received) THEN
           \* writer.ts L228-238
           /\ stopped' = TRUE
           /\ stopErr' = IF commitRejected THEN "STORAGE" ELSE "REFUSAL"
           /\ outcome' = [outcome EXCEPT ![i] = IF commitRejected THEN "OWN_STORAGE" ELSE "OWN_REFUSAL"]
           /\ hostFailAt' = IF hostFailAt = 0 THEN i ELSE hostFailAt
           /\ cursor' = cursor + 1
           /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                          hostFailed, published, unpublished, gateOpen>>
       ELSE
           \* writer.ts L245-282: part publishes!
           /\ published' = Append(published, i)
           /\ unpublished' = unpublished \ {i}
           /\ cursor' = cursor + 1
           /\ IF commitRejected THEN
                  \* writer.ts L271-275: MISSING `isS` check AND `stopped` stays FALSE!
                  /\ outcome' = [outcome EXCEPT ![i] = "OWN_STORAGE"]
                  /\ hostFailAt' = IF hostFailAt = 0 THEN i ELSE hostFailAt
                  /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                                 hostFailed, gateOpen, stopped, stopErr>>
              ELSE
                  /\ outcome' = [outcome EXCEPT ![i] = "RESOLVED"]
                  /\ gateOpen' = [gateOpen EXCEPT ![i] = TRUE]
                  /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                                 hostFailed, hostFailAt, stopped, stopErr>>

FinishBatch ==
    /\ phase = "PUBLISHING"
    /\ cursor = N + 1
    /\ phase' = "DONE"
    /\ hostFailed' = IF commitRejected \/ stopped THEN "STORAGE" ELSE "NONE"
    /\ unpublished' = {}
    /\ gateOpen' = [i \in Indices |-> TRUE]
    /\ UNCHANGED <<cursor, received, refusedAt, commitRejected, extFailed,
                   hostFailAt, published, outcome, stopped, stopErr>>

Next ==
    \/ StorageComplete
    \/ ProcessPart
    \/ FinishBatch
    \/ (phase = "DONE" /\ UNCHANGED vars)

Spec == Init /\ [][Next]_vars

\* Same W2 invariants from independent Writer.tla:
Inv_W2_HeldNeverGetsOwnStorage ==
    \A i \in HeldIndices : outcome[i] /= "OWN_STORAGE"

Inv_W2_NoHeldPublishedAfterRejectedStored ==
    \A k \in 1..Len(published) :
        (Parts[published[k]] = "H" /\ commitRejected) =>
            ~\E s \in StoredIndices : s < published[k]

=============================================================================
