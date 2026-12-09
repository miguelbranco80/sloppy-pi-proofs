------------------------------- MODULE Writer -------------------------------
(*
 * Independent TLA+ specification of Pi Durable's Session Writer (Stage 2).
 * Models one in-flight batch of mixed stored ("S") and held ("H") parts,
 * storage receipts, refusals, rejections after partial receipts, adoption vs.
 * listener throws, external Session failure across await boundaries, and
 * liveness (every admitted part eventually settles with zero unpublished keys).
 *
 * Designed as an independent spec (derived from docs/spec.md §10.1 and
 * docs/group-commit.md §§3.4, 5.1-5.3) to compare against shipping
 * packages/durable/src/session/writer.ts.
 *
 * Run with TLC (once tla2tools.jar is installed):
 *   java -XX:+UseParallelGC -cp tla2tools.jar tlc2.TLC Writer.tla -config Writer.cfg
 *)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS
    Parts,          \* Ordered sequence of part kinds, e.g. Parts_HSH
    AllowExtFail    \* TRUE to allow asynchronous external Session failure at any step

\* Named constant instances for TLC .cfg (TLC configs use operator substitution for sequences)
Parts_HSH == <<"H", "S", "H">>
Parts_SHS == <<"S", "H", "S">>
Parts_HS  == <<"H", "S">>
Parts_SH  == <<"S", "H">>

N == Len(Parts)
Indices == 1..N

Errors == {"NONE", "REFUSAL", "STORAGE", "ADOPT", "LISTENER", "EXT"}
Outcomes == {"PENDING", "RESOLVED", "OWN_REFUSAL", "OWN_STORAGE", "OWN_ADOPT", "SESSION_FAILED"}

VARIABLES
    phase,          \* "INIT" | "COMMITTED" | "PUBLISHING" | "FAILED_HOST" | "DONE"
    cursor,         \* Next part index in 1..(N+1) to process during PUBLISHING
    received,       \* Set of part indices (subset of stored parts) that got durability receipts
    refusedAt,      \* 0 if no refusal, else index of first refused stored part
    commitRejected, \* TRUE if Storage.commit() threw STORAGE error
    extFailed,      \* TRUE if an external failure already failed the Session
    hostFailed,     \* FALSE or error tag recorded by host.fail()
    hostFailAt,     \* 0 or part index passed as failure boundary
    published,      \* Sequence of part indices published in order
    outcome,        \* Function [Indices -> Outcomes]
    unpublished,    \* Set of part indices whose key is still registered
    gateOpen,       \* Function [Indices -> BOOLEAN]
    stopped,        \* TRUE once a refusal/adoption/listener/external/post-rejected stop occurred
    stopErr,        \* Error associated with stop (if stopped)
    rejectedStarted \* TRUE once a stored part of a rejected call has been processed

vars == <<phase, cursor, received, refusedAt, commitRejected, extFailed,
          hostFailed, hostFailAt, published, outcome, unpublished, gateOpen,
          stopped, stopErr, rejectedStarted>>

StoredIndices == { i \in Indices : Parts[i] = "S" }
HeldIndices   == { i \in Indices : Parts[i] = "H" }

\* Prefix helper: a stored-part receipt set is always a prefix of StoredIndices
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
    /\ rejectedStarted = FALSE

\* External failure can occur asynchronously before commit, during commit, or between publications.
ExternalFail ==
    /\ AllowExtFail
    /\ ~extFailed
    /\ phase \in {"INIT", "COMMITTED", "PUBLISHING"}
    /\ extFailed' = TRUE
    /\ hostFailed' = IF hostFailed = "NONE" THEN "EXT" ELSE hostFailed
    /\ UNCHANGED <<phase, cursor, received, refusedAt, commitRejected, hostFailAt,
                   published, outcome, unpublished, gateOpen, stopped, stopErr, rejectedStarted>>

\* Step 1: Storage.commit() completes (clean, refused at some stored part k, or rejected after any prefix)
StorageComplete ==
    /\ phase = "INIT"
    /\ IF extFailed THEN
           /\ phase' = "DONE"
           /\ outcome' = [i \in Indices |-> "SESSION_FAILED"]
           /\ unpublished' = {}
           /\ gateOpen' = [i \in Indices |-> TRUE]
           /\ UNCHANGED <<cursor, received, refusedAt, commitRejected, extFailed,
                          hostFailed, hostFailAt, published, stopped, stopErr, rejectedStarted>>
       ELSE IF StoredIndices = {} THEN
           /\ phase' = "PUBLISHING"
           /\ UNCHANGED <<cursor, received, refusedAt, commitRejected, extFailed,
                          hostFailed, hostFailAt, published, outcome, unpublished, gateOpen,
                          stopped, stopErr, rejectedStarted>>
       ELSE
           \/ \* Clean full commit
              /\ received' = StoredIndices
              /\ refusedAt' = 0
              /\ commitRejected' = FALSE
              /\ phase' = "COMMITTED"
              /\ UNCHANGED <<cursor, extFailed, hostFailed, hostFailAt, published, outcome,
                             unpublished, gateOpen, stopped, stopErr, rejectedStarted>>
           \/ \* Refused at some stored part k (prefix before k received)
              \E k \in StoredIndices :
                /\ received' = { j \in StoredIndices : j < k }
                /\ refusedAt' = k
                /\ commitRejected' = FALSE
                /\ phase' = "COMMITTED"
                /\ UNCHANGED <<cursor, extFailed, hostFailed, hostFailAt, published, outcome,
                               unpublished, gateOpen, stopped, stopErr, rejectedStarted>>
           \/ \* Rejected after any valid prefix R of stored parts received
              \E R \in SUBSET StoredIndices :
                /\ IsStoredPrefix(R)
                /\ received' = R
                /\ refusedAt' = 0
                /\ commitRejected' = TRUE
                /\ phase' = "COMMITTED"
                /\ UNCHANGED <<cursor, extFailed, hostFailed, hostFailAt, published, outcome,
                               unpublished, gateOpen, stopped, stopErr, rejectedStarted>>

\* Step 2: Check post-commit external failure before entering publication loop
BeginPublish ==
    /\ phase = "COMMITTED"
    /\ IF extFailed THEN
           /\ phase' = "DONE"
           /\ outcome' = [i \in Indices |-> "SESSION_FAILED"]
           /\ unpublished' = {}
           /\ gateOpen' = [i \in Indices |-> TRUE]
           /\ UNCHANGED <<cursor, received, refusedAt, commitRejected, extFailed,
                          hostFailed, hostFailAt, published, stopped, stopErr, rejectedStarted>>
       ELSE
           /\ phase' = "PUBLISHING"
           /\ UNCHANGED <<cursor, received, refusedAt, commitRejected, extFailed,
                          hostFailed, hostFailAt, published, outcome, unpublished, gateOpen,
                          stopped, stopErr, rejectedStarted>>

\* Step 3: Process part `cursor` according to independent W1-W5 rules
ProcessPart ==
    /\ phase = "PUBLISHING"
    /\ cursor <= N
    /\ LET i == cursor
           isS == Parts[i] = "S"
       IN
       IF stopped THEN
           \* Already stopped: stored parts of a non-external rejected call keep OWN_STORAGE;
           \* all other trailing parts get SESSION_FAILED (unpublished).
           /\ outcome' = [outcome EXCEPT ![i] =
                 IF commitRejected /\ isS /\ stopErr /= "EXT" THEN "OWN_STORAGE" ELSE "SESSION_FAILED"]
           /\ cursor' = cursor + 1
           /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                          hostFailed, hostFailAt, published, unpublished, gateOpen,
                          stopped, stopErr, rejectedStarted>>
       ELSE IF (~isS) /\ rejectedStarted THEN
           \* Held part AFTER a stored part of a rejected call: must NOT publish!
           /\ stopped' = TRUE
           /\ stopErr' = "STORAGE"
           /\ outcome' = [outcome EXCEPT ![i] = "SESSION_FAILED"]
           /\ cursor' = cursor + 1
           /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                          hostFailed, hostFailAt, published, unpublished, gateOpen, rejectedStarted>>
       ELSE IF isS /\ ~(i \in received) THEN
           \* Unreceived stored part (refused or rejected)
           /\ LET e == IF commitRejected THEN "STORAGE" ELSE "REFUSAL"
                  o == IF commitRejected THEN "OWN_STORAGE" ELSE "OWN_REFUSAL"
              IN
              /\ stopped' = TRUE
              /\ stopErr' = e
              /\ outcome' = [outcome EXCEPT ![i] = o]
              /\ hostFailAt' = IF hostFailAt = 0 THEN i ELSE hostFailAt
              /\ cursor' = cursor + 1
              /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                             hostFailed, published, unpublished, gateOpen, rejectedStarted>>
       ELSE IF extFailed THEN
           \* External failure arrived during hop or async publishing scope before this part ran
           /\ stopped' = TRUE
           /\ stopErr' = "EXT"
           /\ outcome' = [outcome EXCEPT ![i] = "SESSION_FAILED"]
           /\ cursor' = cursor + 1
           /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                          hostFailed, hostFailAt, published, unpublished, gateOpen, rejectedStarted>>
       ELSE
           \* Part publishes: nondeterministically succeeds cleanly, throws adoption, or throws listener
           \/ \* Clean publish
              /\ published' = Append(published, i)
              /\ unpublished' = unpublished \ {i}
              /\ cursor' = cursor + 1
              /\ IF commitRejected /\ isS THEN
                     \* Durable stored part on a rejected call: published, then rejects with OWN_STORAGE
                     /\ rejectedStarted' = TRUE
                     /\ outcome' = [outcome EXCEPT ![i] = "OWN_STORAGE"]
                     /\ hostFailAt' = IF hostFailAt = 0 THEN i ELSE hostFailAt
                     /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                                    hostFailed, gateOpen, stopped, stopErr>>
                 ELSE
                     \* Clean stored part OR held part BEFORE any failing stored part: resolves!
                     /\ outcome' = [outcome EXCEPT ![i] = "RESOLVED"]
                     /\ gateOpen' = [gateOpen EXCEPT ![i] = TRUE]
                     /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                                    hostFailed, hostFailAt, stopped, stopErr, rejectedStarted>>
           \/ \* Adoption throw during publish
              /\ published' = Append(published, i)
              /\ unpublished' = unpublished \ {i}
              /\ stopped' = TRUE
              /\ stopErr' = "ADOPT"
              /\ outcome' = [outcome EXCEPT ![i] = "OWN_ADOPT"]
              /\ hostFailAt' = IF hostFailAt = 0 THEN i ELSE hostFailAt
              /\ cursor' = cursor + 1
              /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                             hostFailed, gateOpen, rejectedStarted>>
           \/ \* Listener throw during publish
              /\ published' = Append(published, i)
              /\ unpublished' = unpublished \ {i}
              /\ cursor' = cursor + 1
              /\ IF commitRejected /\ isS THEN
                     /\ rejectedStarted' = TRUE
                     /\ outcome' = [outcome EXCEPT ![i] = "OWN_STORAGE"]
                     /\ hostFailAt' = IF hostFailAt = 0 THEN i ELSE hostFailAt
                     /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                                    hostFailed, gateOpen, stopped, stopErr>>
                 ELSE
                     /\ stopped' = TRUE
                     /\ stopErr' = "LISTENER"
                     /\ outcome' = [outcome EXCEPT ![i] = "RESOLVED"]
                     /\ gateOpen' = [gateOpen EXCEPT ![i] = TRUE]
                     /\ hostFailAt' = IF hostFailAt = 0 THEN i ELSE hostFailAt
                     /\ UNCHANGED <<phase, received, refusedAt, commitRejected, extFailed,
                                    hostFailed, rejectedStarted>>

\* Step 4: Finalize failure (record host.fail BEFORE opening gates of failing parts)
FinishBatch ==
    /\ phase = "PUBLISHING"
    /\ cursor = N + 1
    /\ IF commitRejected \/ stopped THEN
           /\ hostFailed' = IF hostFailed /= "NONE" THEN hostFailed
                            ELSE IF rejectedStarted THEN "STORAGE"
                            ELSE IF stopErr /= "NONE" THEN stopErr
                            ELSE "STORAGE"
           /\ phase' = "FAILED_HOST"
           /\ UNCHANGED <<cursor, received, refusedAt, commitRejected, extFailed,
                          hostFailAt, published, outcome, unpublished, gateOpen,
                          stopped, stopErr, rejectedStarted>>
       ELSE
           /\ phase' = "DONE"
           /\ UNCHANGED <<cursor, received, refusedAt, commitRejected, extFailed,
                          hostFailed, hostFailAt, published, outcome, unpublished, gateOpen,
                          stopped, stopErr, rejectedStarted>>

\* Step 5: Open remaining gates and clear remaining unpublished keys strictly AFTER hostFailed is set
ReleaseFailingGates ==
    /\ phase = "FAILED_HOST"
    /\ phase' = "DONE"
    /\ unpublished' = {}
    /\ gateOpen' = [i \in Indices |-> TRUE]
    /\ UNCHANGED <<cursor, received, refusedAt, commitRejected, extFailed,
                   hostFailed, hostFailAt, published, outcome, stopped, stopErr, rejectedStarted>>

Next ==
    \/ ExternalFail
    \/ StorageComplete
    \/ BeginPublish
    \/ ProcessPart
    \/ FinishBatch
    \/ ReleaseFailingGates
    \/ (phase = "DONE" /\ UNCHANGED vars)

Fairness ==
    /\ WF_vars(StorageComplete)
    /\ WF_vars(BeginPublish)
    /\ WF_vars(ProcessPart)
    /\ WF_vars(FinishBatch)
    /\ WF_vars(ReleaseFailingGates)

Spec == Init /\ [][Next]_vars /\ Fairness

-----------------------------------------------------------------------------
(* SAFETY INVARIANTS (W1 - W5) *)

\* W1: Publications are strictly increasing in admission order (no duplicates, no out-of-order)
Inv_W1_OrderedPublish ==
    \A a, b \in 1..Len(published) : a < b => published[a] < published[b]

\* W2a: No unreceived stored part is ever published
Inv_W2_NoUnreceivedStoredPublished ==
    \A k \in 1..Len(published) :
        Parts[published[k]] = "S" => published[k] \in received

\* W2b: A held part NEVER gets rejected with OWN_STORAGE (it was never sent to storage)
Inv_W2_HeldNeverGetsOwnStorage ==
    \A i \in HeldIndices : outcome[i] /= "OWN_STORAGE"

\* W2c: No held part is published after a stored part of a rejected call
Inv_W2_NoHeldPublishedAfterRejectedStored ==
    \A k \in 1..Len(published) :
        (Parts[published[k]] = "H" /\ commitRejected) =>
            ~\E s \in StoredIndices : s < published[k]

\* W5: Any failing part's gate opens ONLY after hostFailed is recorded
Inv_W5_FailingGateAfterHostFail ==
    \A i \in Indices :
        (gateOpen[i] /\ outcome[i] \notin {"PENDING", "RESOLVED"}) => hostFailed /= "NONE"

\* When DONE, every part has a terminal outcome and zero keys remain unpublished
Inv_DoneClean ==
    phase = "DONE" =>
        /\ \A i \in Indices : outcome[i] /= "PENDING"
        /\ \A i \in Indices : gateOpen[i]
        /\ unpublished = {}

\* LIVENESS (W6): Every run eventually reaches DONE with all outcomes settled and gates open
Prop_W6_EventuallyDone == <>(phase = "DONE")

=============================================================================
