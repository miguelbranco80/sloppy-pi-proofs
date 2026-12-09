------------------------- MODULE SchedulerOwnership -------------------------
(*
 * Stage 4B · Independent TLA+ safety + liveness specification of Pi Durable's
 * TaskScheduler parent-child ownership, completing holds, bottom-up abort,
 * lazy ownership index, and crash/reopen recovery.
 *
 * Mirrors the contract in packages/durable/docs/spec.md §5.4–5.5 against a
 * concrete 3-task ownership hierarchy:
 *   P (parent in root conversation cRoot)
 *     -> M (middle child owned by P; may become terminal while owning cSub!)
 *       -> C (grandchild living in conversation cSub owned by M, ordinary or background)
 *
 * Models:
 *   - Ground-truth durable storage (task status, held/terminal outcome, abortRequested)
 *   - Lazy in-memory scheduler indexes (live, settled, below, unloaded, finalizeChecks)
 *   - Parent P choosing a result ("ready" or "failed") -> completing hold vs terminal
 *   - Bottom-up abort cascade (abort P -> mark M -> mark C -> C ends -> M ends -> P aborts/finalizes)
 *   - Reconcile/finalize rounds + chain loading of unloaded tasks after reopen
 *   - Caller waitForTask(P) receipt delivery
 *   - Crash & Reopen at ANY step (wipes volatile indexes & reloads live tasks from Storage)
 *
 * Mutant switches (all TRUE for correct protocol):
 *   - RequeueCompletingOnReopen: add completing tasks to finalizeChecks at open()
 *   - WalkThroughSettled:        #nearestLiveAbove walks through terminal M in #settled to reach P
 *   - KeepHeldOutcomeOnAbort:    aborting a completing task preserves its chosen held outcome
 *)
EXTENDS Naturals, FiniteSets, Sequences

CONSTANTS
  ChildIsBackground,         \* TRUE or FALSE: whether C is background (does NOT hold P/M)
  RequeueCompletingOnReopen, \* TRUE in real Pi; FALSE = mutant (reopen strands completing P!)
  WalkThroughSettled,        \* TRUE in real Pi; FALSE = mutant (M terminal hides C ending from P!)
  KeepHeldOutcomeOnAbort,    \* TRUE in real Pi; FALSE = mutant (abort overwrites P's held outcome!)
  MaxCrashes                 \* Bound on crash+reopen transitions (e.g. 1)

Tasks == {"P", "M", "C"}
Outcomes == {"NONE", "READY", "FAILED", "ABORTED"}
Statuses == {"pending", "running", "completing", "terminal"}

VARIABLES
  \* --- Durable storage state ---
  status,          \* [Tasks -> Statuses]
  outcome,         \* [Tasks -> Outcomes] (chosen held outcome in completing, final in terminal)
  abortReq,        \* [Tasks -> BOOLEAN]
  pChosenOutcome,  \* Ghost: first outcome P ever committed (must never change!)

  \* --- Volatile in-memory scheduler state (wiped on crash!) ---
  unloaded,        \* Subset of Tasks whose chain above them isn't loaded yet
  settledKnown,    \* Subset of terminal tasks currently kept in #settled
  edgeSubLoaded,   \* BOOLEAN: whether conversation edge cSub -> M is loaded in #edges
  finalizeChecks,  \* Subset of Tasks queued for next finalize pass
  cascadePending,  \* BOOLEAN: whether abort cascade reconcile is pending

  \* --- Caller observation & crash budget ---
  waiterReceipt,   \* "PENDING" or Outcomes (value delivered to waitForTask(P))
  crashesLeft      \* 0..MaxCrashes

vars == <<status, outcome, abortReq, pChosenOutcome,
          unloaded, settledKnown, edgeSubLoaded, finalizeChecks, cascadePending,
          waiterReceipt, crashesLeft>>

\* =========================================================================
\* Ground-truth ownership tree (independent oracle over Storage!)
\* Tree: cRoot -> P -> M -> cSub -> C
\* =========================================================================
IsLive(t) == status[t] # "terminal"

\* Ordinary live descendants of t in ground-truth Storage
\* (does not cross a background task; background C holds neither M nor P)
OrdinaryLiveDescendants(t) ==
  IF t = "P" THEN
    (IF IsLive("M") THEN {"M"} ELSE {}) \cup
    (IF IsLive("C") /\ ~ChildIsBackground THEN {"C"} ELSE {})
  ELSE IF t = "M" THEN
    (IF IsLive("C") /\ ~ChildIsBackground THEN {"C"} ELSE {})
  ELSE {}

HasOrdinaryLive(t) == OrdinaryLiveDescendants(t) # {}

\* Scheduler's lazy view of whether t has ordinary live descendants
\* (requires chains to be loaded; matches #hasOwnedLive when unloaded = {})
LazyHasOrdinaryLive(t) ==
  IF t = "P" THEN
    IsLive("M") \/
    (IsLive("C") /\ ~ChildIsBackground /\ edgeSubLoaded /\ (IsLive("M") \/ "M" \in settledKnown))
  ELSE IF t = "M" THEN
    IsLive("C") /\ ~ChildIsBackground /\ edgeSubLoaded
  ELSE FALSE

\* Nearest live ordinary ancestor of ended task t in scheduler's lazy view (#nearestLiveAbove)
NearestLiveAbove(t) ==
  IF t = "C" THEN
    IF ChildIsBackground THEN "NONE"
    ELSE IF ~edgeSubLoaded THEN "NONE"
    ELSE IF IsLive("M") THEN "M"
    ELSE IF WalkThroughSettled /\ ("M" \in settledKnown) /\ IsLive("P") THEN "P"
    ELSE "NONE"
  ELSE IF t = "M" THEN
    IF IsLive("P") THEN "P" ELSE "NONE"
  ELSE "NONE"

\* Cancellation intent: live task with abortReq or non-completed held outcome
HasCancelIntent(t) ==
  IsLive(t) /\ (abortReq[t] \/ (status[t] = "completing" /\ outcome[t] # "READY"))

\* =========================================================================
\* Initial state: P running, M running (owned by P), C pending (in cSub owned by M)
\* =========================================================================
Init ==
  /\ status = [t \in Tasks |-> IF t = "C" THEN "pending" ELSE "running"]
  /\ outcome = [t \in Tasks |-> "NONE"]
  /\ abortReq = [t \in Tasks |-> FALSE]
  /\ pChosenOutcome = "NONE"
  /\ unloaded = {}
  /\ settledKnown = {}
  /\ edgeSubLoaded = TRUE
  /\ finalizeChecks = {}
  /\ cascadePending = FALSE
  /\ waiterReceipt = "PENDING"
  /\ crashesLeft = MaxCrashes

\* =========================================================================
\* Actions
\* =========================================================================

\* 1. C starts running (blocked if below a cancelling owner until cascade marks it,
\*    or if abort-marked, runs abort handler since C has no children)
C_Start ==
  /\ status["C"] = "pending"
  /\ ~(~abortReq["C"] /\ ~ChildIsBackground /\ (HasCancelIntent("M") \/ HasCancelIntent("P")))
  /\ status' = [status EXCEPT !["C"] = "running"]
  /\ UNCHANGED <<outcome, abortReq, pChosenOutcome, unloaded, settledKnown,
                 edgeSubLoaded, finalizeChecks, cascadePending, waiterReceipt, crashesLeft>>

\* 2. C finishes (either completes normally or finishes abort handler) -> terminal
\*    Calls #release(C) -> queues NearestLiveAbove("C") in finalizeChecks if completing!
C_Finish ==
  /\ status["C"] = "running"
  /\ LET res == IF abortReq["C"] THEN "ABORTED" ELSE "READY"
         above == NearestLiveAbove("C")
     IN
     /\ status' = [status EXCEPT !["C"] = "terminal"]
     /\ outcome' = [outcome EXCEPT !["C"] = res]
     /\ settledKnown' = settledKnown \cup {"C"}
     /\ finalizeChecks' = IF above # "NONE" /\ status[above] = "completing"
                          THEN finalizeChecks \cup {above}
                          ELSE finalizeChecks
     /\ UNCHANGED <<abortReq, pChosenOutcome, unloaded, edgeSubLoaded,
                    cascadePending, waiterReceipt, crashesLeft>>

\* 3. M finishes its run or abort handler:
\*    - If abortReq["M"], M waits bottom-up until C (if ordinary) is terminal before running abort.
\*    - When M commits an outcome: if HasOrdinaryLive("M"), holds in "completing", else "terminal"!
\*    - Notice M CAN become "terminal" while ChildIsBackground = TRUE, OR if C is already terminal;
\*      if C is NOT background and still live, M holds as "completing".
M_ChooseOutcome(chosen) ==
  /\ status["M"] = "running"
  /\ chosen \in {"READY", "FAILED", "ABORTED"}
  /\ (abortReq["M"] => (chosen = "ABORTED" /\ ~HasOrdinaryLive("M")))
  /\ (~abortReq["M"] => chosen \in {"READY", "FAILED"})
  /\ unloaded = {}  \* #commitState calls #loadScopes(false) first!
  /\ LET holds == LazyHasOrdinaryLive("M")
         newStatus == IF holds THEN "completing" ELSE "terminal"
         above == IF ~holds THEN NearestLiveAbove("M") ELSE "NONE"
     IN
     /\ status' = [status EXCEPT !["M"] = newStatus]
     /\ outcome' = [outcome EXCEPT !["M"] = chosen]
     /\ settledKnown' = IF ~holds THEN settledKnown \cup {"M"} ELSE settledKnown
     /\ finalizeChecks' =
          IF holds THEN finalizeChecks \cup {"M"}
          ELSE IF above # "NONE" /\ status[above] = "completing" THEN finalizeChecks \cup {above}
          ELSE finalizeChecks
     /\ cascadePending' = IF holds /\ chosen # "READY" THEN TRUE ELSE cascadePending
     /\ UNCHANGED <<abortReq, pChosenOutcome, unloaded, edgeSubLoaded, waiterReceipt, crashesLeft>>

\* 4. P chooses its outcome ("READY" or "FAILED", or "ABORTED" if abort-marked and drained):
P_ChooseOutcome(chosen) ==
  /\ status["P"] = "running"
  /\ chosen \in {"READY", "FAILED", "ABORTED"}
  /\ (abortReq["P"] => (chosen = "ABORTED" /\ ~HasOrdinaryLive("P")))
  /\ (~abortReq["P"] => chosen \in {"READY", "FAILED"})
  /\ unloaded = {}  \* #commitState calls #loadScopes(false) first!
  /\ LET holds == LazyHasOrdinaryLive("P")
         newStatus == IF holds THEN "completing" ELSE "terminal"
     IN
     /\ status' = [status EXCEPT !["P"] = newStatus]
     /\ outcome' = [outcome EXCEPT !["P"] = chosen]
     /\ pChosenOutcome' = IF pChosenOutcome = "NONE" THEN chosen ELSE pChosenOutcome
     /\ settledKnown' = IF ~holds THEN settledKnown \cup {"P"} ELSE settledKnown
     /\ finalizeChecks' = IF holds THEN finalizeChecks \cup {"P"} ELSE finalizeChecks
     /\ cascadePending' = IF holds /\ chosen # "READY" THEN TRUE ELSE cascadePending
     /\ waiterReceipt' = IF ~holds /\ waiterReceipt = "PENDING" THEN chosen ELSE waiterReceipt
     /\ UNCHANGED <<abortReq, unloaded, edgeSubLoaded, crashesLeft>>

\* 5. External caller aborts P (harness.abort(P)):
\*    - If P is completing: keeps held outcome (unless mutant KeepHeldOutcomeOnAbort = FALSE!),
\*      sets abortReq["P"] = TRUE, triggers cascade to ordinary children!
Abort_P ==
  /\ IsLive("P")
  /\ ~abortReq["P"]
  /\ abortReq' = [abortReq EXCEPT !["P"] = TRUE]
  /\ outcome' = IF ~KeepHeldOutcomeOnAbort /\ status["P"] = "completing"
                THEN [outcome EXCEPT !["P"] = "ABORTED"]
                ELSE outcome
  /\ cascadePending' = TRUE
  /\ UNCHANGED <<status, pChosenOutcome, unloaded, settledKnown, edgeSubLoaded,
                 finalizeChecks, waiterReceipt, crashesLeft>>

\* 6. Reconcile pass (#reconcile):
\*    (a) Load all unloaded chains (#loadScopes): restores edgeSubLoaded & settledKnown for terminal M
\*    (b) Apply abort cascade marks below any live owner with HasCancelIntent
\*    (c) Finalize any task in finalizeChecks that is "completing" and has ~LazyHasOrdinaryLive!
Reconcile ==
  /\ (unloaded # {} \/ cascadePending \/ finalizeChecks # {})
  /\ LET
       \* Step (a): #loadScopes loads cSub -> M edge and terminal M into settledKnown if C is live
       newEdgeSub == IF "C" \in unloaded THEN TRUE ELSE edgeSubLoaded
       newSettled0 == IF "C" \in unloaded /\ status["M"] = "terminal"
                      THEN settledKnown \cup {"M"} ELSE settledKnown
       \* Step (b): cascade abort marks to ordinary live descendants of any HasCancelIntent owner
       mMarked == abortReq["M"] \/ (IsLive("M") /\ HasCancelIntent("P"))
       cMarked == abortReq["C"] \/ (IsLive("C") /\ ~ChildIsBackground /\ (HasCancelIntent("M") \/ HasCancelIntent("P")))
       \* Step (c): finalize rounds over finalizeChecks (bottom-up: M then P if M frees P)
       mCanFin == "M" \in finalizeChecks /\ status["M"] = "completing" /\
                  ~(IsLive("C") /\ ~ChildIsBackground /\ newEdgeSub)
       statusAfterM == IF mCanFin THEN [status EXCEPT !["M"] = "terminal"] ELSE status
       settledAfterM == IF mCanFin THEN newSettled0 \cup {"M"} ELSE newSettled0
       pInCheck == ("P" \in finalizeChecks) \/ (mCanFin /\ status["P"] = "completing")
       pHasLiveAfterM ==
         (statusAfterM["M"] # "terminal") \/
         (IsLive("C") /\ ~ChildIsBackground /\ newEdgeSub /\
            (statusAfterM["M"] # "terminal" \/ "M" \in settledAfterM))
       pCanFin == pInCheck /\ statusAfterM["P"] = "completing" /\ ~pHasLiveAfterM
       finalStatus == IF pCanFin THEN [statusAfterM EXCEPT !["P"] = "terminal"] ELSE statusAfterM
       finalSettled == IF pCanFin THEN settledAfterM \cup {"P"} ELSE settledAfterM
     IN
     /\ unloaded' = {}
     /\ edgeSubLoaded' = newEdgeSub
     /\ settledKnown' = finalSettled
     /\ abortReq' = [abortReq EXCEPT !["M"] = mMarked, !["C"] = cMarked]
     /\ cascadePending' = FALSE
     /\ status' = finalStatus
     /\ finalizeChecks' = {}
     /\ waiterReceipt' =
          IF pCanFin /\ waiterReceipt = "PENDING" THEN outcome["P"] ELSE waiterReceipt
     /\ UNCHANGED <<outcome, pChosenOutcome, crashesLeft>>

\* 7. Crash & Reopen at ANY point:
\*    - Wipes volatile scheduler state (unloaded, settledKnown, edgeSubLoaded, finalizeChecks)
\*    - Reloads live tasks from Storage: running tasks become pending (except P/M which resume)
\*    - Sets cascadePending = TRUE; queues completing tasks in finalizeChecks iff RequeueCompletingOnReopen
\*    - If P was already terminal in Storage, a fresh caller can immediately read its outcome!
CrashAndReopen ==
  /\ crashesLeft > 0
  /\ crashesLeft' = crashesLeft - 1
  /\ unloaded' = {t \in Tasks : IsLive(t)}
  /\ settledKnown' = {}
  /\ edgeSubLoaded' = FALSE
  /\ finalizeChecks' =
       IF RequeueCompletingOnReopen
       THEN {t \in Tasks : status[t] = "completing"}
       ELSE {}
  /\ cascadePending' = TRUE
  \* In real open(), running tasks revert to pending and re-reserve; here keep P/M runnable via running
  \* while C reverts to pending if it was running
  /\ status' = [status EXCEPT !["C"] = IF status["C"] = "running" THEN "pending" ELSE status["C"]]
  \* Fresh caller on reopen sees terminal P immediately if already stored terminal
  /\ waiterReceipt' = IF status["P"] = "terminal" THEN outcome["P"] ELSE waiterReceipt
  /\ UNCHANGED <<outcome, abortReq, pChosenOutcome>>

\* 8. Stutter once P is terminal and all work done (avoids spurious TLC deadlock reports)
Done ==
  /\ status["P"] = "terminal"
  /\ status["M"] = "terminal"
  /\ (ChildIsBackground \/ status["C"] = "terminal")
  /\ unloaded = {}
  /\ ~cascadePending
  /\ finalizeChecks = {}
  /\ waiterReceipt # "PENDING"
  /\ UNCHANGED vars

Next ==
  \/ C_Start
  \/ C_Finish
  \/ \E ch \in {"READY", "FAILED", "ABORTED"} : M_ChooseOutcome(ch)
  \/ \E ch \in {"READY", "FAILED", "ABORTED"} : P_ChooseOutcome(ch)
  \/ Abort_P
  \/ Reconcile
  \/ CrashAndReopen
  \/ Done

Spec ==
  Init /\ [][Next]_vars
       /\ WF_vars(C_Start)
       /\ WF_vars(C_Finish)
       /\ WF_vars(Reconcile)
       /\ WF_vars(\E ch \in {"READY", "FAILED", "ABORTED"} : M_ChooseOutcome(ch))
       /\ WF_vars(\E ch \in {"READY", "FAILED", "ABORTED"} : P_ChooseOutcome(ch))

\* =========================================================================
\* Safety Invariants (S1-S5)
\* =========================================================================

\* S1: Neither P nor M is EVER terminal while it has an ordinary live descendant in Storage!
Inv_S1_NoEarlyTerminal ==
  /\ (status["P"] = "terminal" => ~HasOrdinaryLive("P"))
  /\ (status["M"] = "terminal" => ~HasOrdinaryLive("M"))

\* S2: Once P commits a chosen outcome (completing or terminal), its outcome NEVER changes!
Inv_S2_HeldOutcomePreserved ==
  (pChosenOutcome # "NONE") => (outcome["P"] = pChosenOutcome)

\* S3: Lazy index agrees 100% with brute-force ground-truth Storage whenever unloaded = {}!
Inv_S3_LazyIndexMatchesGroundTruth ==
  (unloaded = {}) =>
    /\ (LazyHasOrdinaryLive("P") = HasOrdinaryLive("P"))
    /\ (LazyHasOrdinaryLive("M") = HasOrdinaryLive("M"))

\* S4: Caller waitForTask(P) receipt NEVER arrives before P is terminal, and always matches durable outcome!
Inv_S4_WaitReceiptSound ==
  (waiterReceipt # "PENDING") =>
    /\ status["P"] = "terminal"
    /\ waiterReceipt = outcome["P"]
    /\ waiterReceipt = pChosenOutcome

\* =========================================================================
\* Liveness Properties (L1-L2) — Brooker Part II!
\* =========================================================================

\* L1: Every completing parent eventually finalizes to terminal (no stuck completing parent!)
Prop_L1_CompletingEventuallyFinalizes ==
  [](status["P"] = "completing" => <>(status["P"] = "terminal"))

\* L2: Caller waitForTask(P) eventually resolves with P's durable outcome!
Prop_L2_WaiterEventuallyReceives ==
  <>(waiterReceipt # "PENDING")

=============================================================================
