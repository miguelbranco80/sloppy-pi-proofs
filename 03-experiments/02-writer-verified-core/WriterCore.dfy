// Stage 3A · Brooker-style sans-IO verified core for Pi Durable's Session Writer.
// Proves W1-W6 for arbitrary batch length N >= 1 (unbounded safety, error attribution,
// valid host.fail boundaries, termination, and total settlement) and compiles to JS
// via `dafny translate js` to run directly behind Pi Durable's real WriterHost.

module WriterCore {

  datatype Option<T> = None | Some(value: T)

  datatype PartKind = Stored | Held

  datatype PartDesc = PartDesc(kind: PartKind, lineIndex: int)

  datatype ErrRef =
    | NoErr
    | ExternalErr
    | StorageRejectErr
    | RefusalErr
    | MissingReceiptErr
    | AdoptErr(pos: nat)
    | ListenerErr(pos: nat)
    | UnexpectedErr

  datatype CommitSettlement =
    | CommitStored(receivedMask: seq<bool>, reportedStored: nat)
    | CommitRefused(receivedMask: seq<bool>, refusedStored: nat)
    | CommitRejected(receivedMask: seq<bool>)

  datatype PublishOutcome =
    | PubOk
    | PubAdoptionThrow
    | PubListenerThrow
    | PubExternalFailed

  datatype Phase =
    | PreCommit
    | WaitingCommit
    | Publishing
    | AwaitingPublish
    | FailingHost
    | Done

  datatype FailingOutcome =
    | FailOwn(err: ErrRef)
    | FailSession

  datatype FailingEntry = FailingEntry(
    pos: nat,
    outcome: FailingOutcome,
    published: bool
  )

  datatype StopInfo = StopInfo(
    err: ErrRef,
    atPos: nat,
    external: bool
  )

  datatype PartStatus =
    | Pending
    | QueuedFailure(outcome: FailingOutcome, published: bool)
    | Resolved
    | RejectedPublished(err: ErrRef, isSessionFailed: bool)
    | Unpublished(err: ErrRef, isSessionFailed: bool)

  datatype Command =
    | RunStorageCommit
    | Hop
    | ExecPublish(pos: nat, hasSeq: bool, seqIdx: nat)
    | ResolvePart(pos: nat)
    | RejectPublishedPart(pos: nat, err: ErrRef, isSessionFailed: bool)
    | UnpublishPart(pos: nat, err: ErrRef, isSessionFailed: bool)
    | ReportListenerErr(pos: nat)
    | YieldMicrotask
    | CallHostFail(err: ErrRef, atLineIndex: int, ownLineIndices: seq<int>)
    | ClearUnpublishedAndOpen(pos: nat)

  datatype State = State(
    parts: seq<PartDesc>,
    phase: Phase,
    cursor: nat,
    receivedMask: seq<bool>,
    isRejected: bool,
    isRefused: bool,
    refusedStored: nat,
    publishedAttempts: nat,
    publishedSeq: seq<nat>,
    stop: Option<StopInfo>,
    rejectedAtPos: Option<nat>,
    failing: seq<FailingEntry>,
    statuses: seq<PartStatus>
  )

  // --- Helpers ---

  function StoredCount(parts: seq<PartDesc>, k: nat): nat
    requires k <= |parts|
    ensures StoredCount(parts, k) <= k
  {
    if k == 0 then 0
    else StoredCount(parts, k - 1) + (if parts[k - 1].kind == Stored then 1 else 0)
  }

  lemma StoredCountMono(parts: seq<PartDesc>, a: nat, b: nat)
    requires a <= b <= |parts|
    ensures StoredCount(parts, a) <= StoredCount(parts, b)
    decreases b - a
  {
    if a < b {
      StoredCountMono(parts, a, b - 1);
    }
  }

  lemma StoredCountAtStored(parts: seq<PartDesc>, i: nat)
    requires i < |parts| && parts[i].kind == Stored
    ensures StoredCount(parts, i) < StoredCount(parts, |parts|)
  {
    assert StoredCount(parts, i + 1) == StoredCount(parts, i) + 1;
    StoredCountMono(parts, i + 1, |parts|);
  }

  predicate StrictlyIncreasingLineIndices(parts: seq<PartDesc>)
  {
    forall i, j :: 0 <= i < j < |parts| ==> parts[i].lineIndex < parts[j].lineIndex
  }

  predicate StrictlyIncreasingNats(xs: seq<nat>)
  {
    forall i, j :: 0 <= i < j < |xs| ==> xs[i] < xs[j]
  }

  predicate IsFinalStatus(st: PartStatus)
  {
    st.Resolved? || st.RejectedPublished? || st.Unpublished?
  }

  function MakePending(n: nat): seq<PartStatus>
    ensures |MakePending(n)| == n
    ensures forall i :: 0 <= i < n ==> MakePending(n)[i] == Pending
  {
    seq(n, _ => Pending)
  }

  function SettlementMask(settlement: CommitSettlement): seq<bool>
  {
    match settlement
    case CommitStored(m, _) => m
    case CommitRefused(m, _) => m
    case CommitRejected(m) => m
  }

  function OwnLineIndices(parts: seq<PartDesc>, failing: seq<FailingEntry>): seq<int>
    requires forall k :: 0 <= k < |failing| ==> failing[k].pos < |parts|
  {
    if |failing| == 0 then []
    else
      var rest := OwnLineIndices(parts, failing[..|failing| - 1]);
      var last := failing[|failing| - 1];
      if last.outcome.FailOwn? then rest + [parts[last.pos].lineIndex]
      else rest
  }

  function FirstUnsettledPos(statuses: seq<PartStatus>, from: nat): nat
    requires |statuses| >= 1
    requires from <= |statuses|
    ensures FirstUnsettledPos(statuses, from) < |statuses|
    ensures (exists j :: from <= j < |statuses| && !IsFinalStatus(statuses[j])) ==>
              !IsFinalStatus(statuses[FirstUnsettledPos(statuses, from)]) &&
              from <= FirstUnsettledPos(statuses, from) &&
              (forall j :: from <= j < FirstUnsettledPos(statuses, from) ==> IsFinalStatus(statuses[j]))
    decreases |statuses| - from
  {
    if from == |statuses| then 0
    else if !IsFinalStatus(statuses[from]) then from
    else FirstUnsettledPos(statuses, from + 1)
  }

  function UnpublishAllCmds(n: nat, err: ErrRef, isSessionFailed: bool): seq<Command>
    ensures |UnpublishAllCmds(n, err, isSessionFailed)| == n
    ensures forall i :: 0 <= i < n ==> UnpublishAllCmds(n, err, isSessionFailed)[i] == UnpublishPart(i, err, isSessionFailed)
  {
    seq(n, i requires 0 <= i < n => UnpublishPart(i, err, isSessionFailed))
  }

  function AbandonCmds(statuses: seq<PartStatus>): seq<Command>
    ensures |AbandonCmds(statuses)| == |statuses|
    ensures forall i :: 0 <= i < |statuses| ==>
      if !IsFinalStatus(statuses[i]) then AbandonCmds(statuses)[i] == UnpublishPart(i, UnexpectedErr, true)
      else AbandonCmds(statuses)[i] == ClearUnpublishedAndOpen(i)
  {
    seq(|statuses|, i requires 0 <= i < |statuses| =>
      if !IsFinalStatus(statuses[i]) then UnpublishPart(i, UnexpectedErr, true)
      else ClearUnpublishedAndOpen(i))
  }

  function AbandonStatuses(statuses: seq<PartStatus>): seq<PartStatus>
    ensures |AbandonStatuses(statuses)| == |statuses|
    ensures forall i :: 0 <= i < |statuses| ==> IsFinalStatus(AbandonStatuses(statuses)[i])
    ensures forall i :: 0 <= i < |statuses| && IsFinalStatus(statuses[i]) ==> AbandonStatuses(statuses)[i] == statuses[i]
  {
    seq(|statuses|, i requires 0 <= i < |statuses| =>
      if !IsFinalStatus(statuses[i]) then Unpublished(UnexpectedErr, true)
      else statuses[i])
  }

  function SettleFailingCmds(failing: seq<FailingEntry>, sessionCause: ErrRef): seq<Command>
    ensures |SettleFailingCmds(failing, sessionCause)| == |failing|
    ensures forall k :: 0 <= k < |failing| ==>
      var f := failing[k];
      match f.outcome
      case FailOwn(e) =>
        SettleFailingCmds(failing, sessionCause)[k] ==
          (if f.published then RejectPublishedPart(f.pos, e, false) else UnpublishPart(f.pos, e, false))
      case FailSession =>
        SettleFailingCmds(failing, sessionCause)[k] ==
          (if f.published then RejectPublishedPart(f.pos, sessionCause, true) else UnpublishPart(f.pos, sessionCause, true))
  {
    seq(|failing|, k requires 0 <= k < |failing| =>
      var f := failing[k];
      match f.outcome
      case FailOwn(e) =>
        if f.published then RejectPublishedPart(f.pos, e, false)
        else UnpublishPart(f.pos, e, false)
      case FailSession =>
        if f.published then RejectPublishedPart(f.pos, sessionCause, true)
        else UnpublishPart(f.pos, sessionCause, true))
  }

  function FinalizeStatuses(statuses: seq<PartStatus>, sessionCause: ErrRef): seq<PartStatus>
    requires forall i :: 0 <= i < |statuses| ==> statuses[i] != Pending
    ensures |FinalizeStatuses(statuses, sessionCause)| == |statuses|
    ensures forall i :: 0 <= i < |statuses| ==> IsFinalStatus(FinalizeStatuses(statuses, sessionCause)[i])
    ensures forall i :: 0 <= i < |statuses| && IsFinalStatus(statuses[i]) ==> FinalizeStatuses(statuses, sessionCause)[i] == statuses[i]
    ensures forall i :: 0 <= i < |statuses| && statuses[i].QueuedFailure? ==>
      var q := statuses[i];
      match q.outcome
      case FailOwn(e) =>
        FinalizeStatuses(statuses, sessionCause)[i] ==
          (if q.published then RejectedPublished(e, false) else Unpublished(e, false))
      case FailSession =>
        FinalizeStatuses(statuses, sessionCause)[i] ==
          (if q.published then RejectedPublished(sessionCause, true) else Unpublished(sessionCause, true))
  {
    seq(|statuses|, i requires 0 <= i < |statuses| =>
      match statuses[i] {
      case QueuedFailure(outcome, pub) =>
        match outcome {
        case FailOwn(e) => if pub then RejectedPublished(e, false) else Unpublished(e, false)
        case FailSession => if pub then RejectedPublished(sessionCause, true) else Unpublished(sessionCause, true)
        }
      case other => other
      })
  }

  lemma AppendFailingPreservesCoverage(
    oldFailing: seq<FailingEntry>,
    entry: FailingEntry,
    oldStatuses: seq<PartStatus>,
    newStatuses: seq<PartStatus>
  )
    requires |oldStatuses| == |newStatuses|
    requires entry.pos < |oldStatuses|
    requires newStatuses == oldStatuses[entry.pos := QueuedFailure(entry.outcome, entry.published)]
    requires forall j :: 0 <= j < |oldStatuses| && oldStatuses[j].QueuedFailure? ==>
               exists k :: 0 <= k < |oldFailing| && oldFailing[k].pos == j
    ensures var nf := oldFailing + [entry];
      forall j :: 0 <= j < |newStatuses| && newStatuses[j].QueuedFailure? ==>
        exists k :: 0 <= k < |nf| && nf[k].pos == j
  {
    var nf := oldFailing + [entry];
    forall j | 0 <= j < |newStatuses| && newStatuses[j].QueuedFailure?
      ensures exists k :: 0 <= k < |nf| && nf[k].pos == j
    {
      if j == entry.pos {
        assert nf[|oldFailing|].pos == j;
      } else {
        var k :| 0 <= k < |oldFailing| && oldFailing[k].pos == j;
        assert nf[k].pos == j;
      }
    }
  }

  // --- Core Inductive Invariant (W1-W6) ---

  predicate Valid(s: State)
  {
    var n := |s.parts|;
    && n >= 1
    && StrictlyIncreasingLineIndices(s.parts)
    && |s.statuses| == n
    && s.cursor <= n
    // W1: Strict admission order of published parts, bounded by cursor
    && StrictlyIncreasingNats(s.publishedSeq)
    && (forall k :: 0 <= k < |s.publishedSeq| ==> s.publishedSeq[k] < s.cursor)
    // Valid stop and rejectedAtPos indices
    && (s.stop.Some? ==> s.stop.value.atPos < s.cursor)
    && (s.rejectedAtPos.Some? ==>
          s.isRejected &&
          s.rejectedAtPos.value < s.cursor &&
          s.parts[s.rejectedAtPos.value].kind == Stored)
    // Received mask matches stored count once commit settled
    && (s.phase in {Publishing, AwaitingPublish, FailingHost} ==>
          |s.receivedMask| == StoredCount(s.parts, n))
    // Every entry in failing is valid and strictly ordered below cursor
    && (forall k :: 0 <= k < |s.failing| ==>
          s.failing[k].pos < s.cursor &&
          (s.phase != Done ==> s.statuses[s.failing[k].pos] == QueuedFailure(s.failing[k].outcome, s.failing[k].published)))
    && (forall a, b :: 0 <= a < b < |s.failing| ==> s.failing[a].pos < s.failing[b].pos)
    // Every QueuedFailure status has a corresponding entry in failing, and failing implies a failure latch
    && (|s.failing| > 0 ==> s.rejectedAtPos.Some? || s.stop.Some?)
    && (forall i :: 0 <= i < n && s.statuses[i].QueuedFailure? ==>
          exists k :: 0 <= k < |s.failing| && s.failing[k].pos == i)
    // Phase-specific cursor and status invariants
    && (s.phase in {PreCommit, WaitingCommit} ==>
          s.cursor == 0 && s.publishedSeq == [] && s.failing == [] && s.stop.None? && s.rejectedAtPos.None? &&
          (forall i :: 0 <= i < n ==> s.statuses[i] == Pending))
    && (s.phase == Publishing ==>
          (forall i :: 0 <= i < s.cursor ==> s.statuses[i] != Pending) &&
          (forall i :: s.cursor <= i < n ==> s.statuses[i] == Pending))
    && (s.phase == AwaitingPublish ==>
          s.cursor < n &&
          s.stop.None? &&
          !(s.parts[s.cursor].kind == Held && s.rejectedAtPos.Some?) &&
          (s.parts[s.cursor].kind == Stored ==>
             StoredCount(s.parts, s.cursor) < |s.receivedMask| && s.receivedMask[StoredCount(s.parts, s.cursor)]) &&
          (forall i :: 0 <= i < s.cursor ==> s.statuses[i] != Pending) &&
          (forall i :: s.cursor <= i < n ==> s.statuses[i] == Pending))
    && (s.phase == FailingHost ==>
          s.cursor == n &&
          (s.rejectedAtPos.Some? || s.stop.Some?) &&
          (forall i :: 0 <= i < n ==> s.statuses[i] != Pending))
    // W6: Total settlement at Done
    && (s.phase == Done ==>
          forall i :: 0 <= i < n ==> IsFinalStatus(s.statuses[i]))
    // W2 (No Bug 1): A Held part NEVER receives OwnErr(StorageRejectErr)
    && (forall i :: 0 <= i < n && s.parts[i].kind == Held ==>
          s.statuses[i] != QueuedFailure(FailOwn(StorageRejectErr), true) &&
          s.statuses[i] != QueuedFailure(FailOwn(StorageRejectErr), false) &&
          s.statuses[i] != RejectedPublished(StorageRejectErr, false) &&
          s.statuses[i] != Unpublished(StorageRejectErr, false))
    // W2 (No Bug 2): No Held part AFTER rejectedAtPos is ever published
    && (s.rejectedAtPos.Some? ==>
          forall k :: 0 <= k < |s.publishedSeq| ==>
            !(s.parts[s.publishedSeq[k]].kind == Held && s.publishedSeq[k] > s.rejectedAtPos.value))
    // W1: No part strictly after an already-recorded stop is published
    && (s.stop.Some? ==>
          forall k :: 0 <= k < |s.publishedSeq| ==>
            s.publishedSeq[k] <= s.stop.value.atPos)
  }

  // --- W6 Lexicographic Termination Rank ---
  // Strictly decreases on every non-Done transition, proving termination in <= 2*N + 3 steps.

  function Rank(s: State): nat
    requires Valid(s)
  {
    var n := |s.parts|;
    match s.phase
    case PreCommit => 2 * n + 4
    case WaitingCommit => 2 * n + 3
    case Publishing => 2 * (n - s.cursor) + 2
    case AwaitingPublish => 2 * (n - s.cursor) + 1
    case FailingHost => 1
    case Done => 0
  }

  // --- Command-level safety predicates (W4 & W5) ---

  predicate CommandsHaveValidFailBoundaries(parts: seq<PartDesc>, cmds: seq<Command>)
  {
    forall c :: c in cmds && c.CallHostFail? ==>
      exists i :: 0 <= i < |parts| && parts[i].lineIndex == c.atLineIndex
  }

  predicate HostFailPrecedesSettling(cmds: seq<Command>)
  {
    forall a, b :: 0 <= a < b < |cmds| && cmds[b].CallHostFail? ==>
      !(cmds[a].RejectPublishedPart? || cmds[a].UnpublishPart?)
  }

  // --- Initial state ---

  function Init(parts: seq<PartDesc>): State
    requires |parts| >= 1
    requires StrictlyIncreasingLineIndices(parts)
    ensures Valid(Init(parts))
    ensures Init(parts).phase == PreCommit
  {
    State(
      parts := parts,
      phase := PreCommit,
      cursor := 0,
      receivedMask := [],
      isRejected := false,
      isRefused := false,
      refusedStored := 0,
      publishedAttempts := 0,
      publishedSeq := [],
      stop := None,
      rejectedAtPos := None,
      failing := [],
      statuses := MakePending(|parts|)
    )
  }

  // --- Transition 1: StartFlush ---

  function StepStartFlush(s: State, extFailed: bool): (State, seq<Command>)
    requires Valid(s)
    requires s.phase == PreCommit
    ensures var (s', cmds) := StepStartFlush(s, extFailed);
      && Valid(s')
      && Rank(s') < Rank(s)
      && CommandsHaveValidFailBoundaries(s.parts, cmds)
      && HostFailPrecedesSettling(cmds)
      // W4: External failure before commit publishes nothing and unpublishes every part
      && (extFailed ==> s'.phase == Done && s'.publishedSeq == [] && |cmds| == |s.parts|)
  {
    var n := |s.parts|;
    if extFailed then
      var s' := s.(
        phase := Done,
        statuses := seq(n, _ => Unpublished(ExternalErr, true))
      );
      (s', UnpublishAllCmds(n, ExternalErr, true))
    else if StoredCount(s.parts, n) == 0 then
      var s' := s.(
        phase := Publishing,
        receivedMask := []
      );
      (s', [])
    else
      var s' := s.(phase := WaitingCommit);
      (s', [RunStorageCommit])
  }

  // --- Transition 2: CommitDone ---

  function StepCommitDone(s: State, settlement: CommitSettlement, extFailedAfter: bool): (State, seq<Command>)
    requires Valid(s)
    requires s.phase == WaitingCommit
    requires |SettlementMask(settlement)| == StoredCount(s.parts, |s.parts|)
    ensures var (s', cmds) := StepCommitDone(s, settlement, extFailedAfter);
      && Valid(s')
      && Rank(s') < Rank(s)
      && CommandsHaveValidFailBoundaries(s.parts, cmds)
      && HostFailPrecedesSettling(cmds)
      // W4: External failure in flight publishes nothing and unpublishes every part
      && (extFailedAfter ==> s'.phase == Done && s'.publishedSeq == [] && |cmds| == |s.parts|)
  {
    var n := |s.parts|;
    if extFailedAfter then
      var s' := s.(
        phase := Done,
        statuses := seq(n, _ => Unpublished(ExternalErr, true))
      );
      (s', UnpublishAllCmds(n, ExternalErr, true))
    else
      match settlement
      case CommitStored(mask, _) =>
        (s.(phase := Publishing, receivedMask := mask, isRejected := false, isRefused := false, refusedStored := 0), [])
      case CommitRefused(mask, k) =>
        (s.(phase := Publishing, receivedMask := mask, isRejected := false, isRefused := true, refusedStored := k), [])
      case CommitRejected(mask) =>
        (s.(phase := Publishing, receivedMask := mask, isRejected := true, isRefused := false, refusedStored := 0), [])
  }

  // --- Transition 3: StepNextPart (cursor advance in Publishing) ---

  function StepNextPart(s: State): (State, seq<Command>)
    requires Valid(s)
    requires s.phase == Publishing
    ensures var (s', cmds) := StepNextPart(s);
      && Valid(s')
      && Rank(s') < Rank(s)
      && CommandsHaveValidFailBoundaries(s.parts, cmds)
      && HostFailPrecedesSettling(cmds)
      // W1 & W2: Never issues ExecPublish after stop or for a Held part behind rejectedAtPos
      && (forall c :: c in cmds && c.ExecPublish? ==>
            s.cursor < |s.parts| &&
            c.pos == s.cursor &&
            s.stop.None? &&
            !(s.parts[s.cursor].kind == Held && s.rejectedAtPos.Some?))
  {
    var n := |s.parts|;
    if s.cursor == n then
      if s.rejectedAtPos.Some? || s.stop.Some? then
        (s.(phase := FailingHost), [YieldMicrotask])
      else
        (s.(phase := Done), [])
    else
      var i := s.cursor;
      var isStored := s.parts[i].kind == Stored;
      if s.stop.Some? then
        var outcome :=
          if s.isRejected && isStored && !s.stop.value.external then FailOwn(StorageRejectErr)
          else FailSession;
        var entry := FailingEntry(i, outcome, false);
        var newStatuses := s.statuses[i := QueuedFailure(outcome, false)];
        AppendFailingPreservesCoverage(s.failing, entry, s.statuses, newStatuses);
        var s' := s.(
          cursor := i + 1,
          failing := s.failing + [entry],
          statuses := newStatuses
        );
        (s', [])
      else if !isStored && s.rejectedAtPos.Some? then
        // W2 (Bug 2 prevented by construction): Held part behind a stored part of a rejected call
        var entry := FailingEntry(i, FailSession, false);
        var newStatuses := s.statuses[i := QueuedFailure(FailSession, false)];
        AppendFailingPreservesCoverage(s.failing, entry, s.statuses, newStatuses);
        var s' := s.(
          cursor := i + 1,
          stop := Some(StopInfo(StorageRejectErr, i, false)),
          failing := s.failing + [entry],
          statuses := newStatuses
        );
        (s', [])
      else if isStored then
        StoredCountAtStored(s.parts, i);
        var sIdx := StoredCount(s.parts, i);
        if !s.receivedMask[sIdx] then
          var err :=
            if s.isRejected then StorageRejectErr
            else if s.isRefused && sIdx == s.refusedStored then RefusalErr
            else MissingReceiptErr;
          var newRejAt := if s.isRejected && s.rejectedAtPos.None? then Some(i) else s.rejectedAtPos;
          var entry := FailingEntry(i, FailOwn(err), false);
          var newStatuses := s.statuses[i := QueuedFailure(FailOwn(err), false)];
          AppendFailingPreservesCoverage(s.failing, entry, s.statuses, newStatuses);
          var s' := s.(
            cursor := i + 1,
            stop := Some(StopInfo(err, i, false)),
            rejectedAtPos := newRejAt,
            failing := s.failing + [entry],
            statuses := newStatuses
          );
          (s', [])
        else
          var hopCmd := if s.publishedAttempts > 0 then [Hop] else [];
          var s' := s.(
            phase := AwaitingPublish,
            publishedAttempts := s.publishedAttempts + 1
          );
          (s', hopCmd + [ExecPublish(i, true, sIdx)])
      else
        var hopCmd := if s.publishedAttempts > 0 then [Hop] else [];
        var s' := s.(
          phase := AwaitingPublish,
          publishedAttempts := s.publishedAttempts + 1
        );
        (s', hopCmd + [ExecPublish(i, false, 0)])
  }

  // --- Transition 4: PublishCompleted ---

  function StepPublishCompleted(s: State, result: PublishOutcome, extFailedMeanwhile: bool): (State, seq<Command>)
    requires Valid(s)
    requires s.phase == AwaitingPublish
    ensures var (s', cmds) := StepPublishCompleted(s, result, extFailedMeanwhile);
      && Valid(s')
      && Rank(s') < Rank(s)
      && CommandsHaveValidFailBoundaries(s.parts, cmds)
      && HostFailPrecedesSettling(cmds)
      // W2 (Bug 1 prevented): Held part before failing stored part resolves cleanly on PubOk
      && (s.parts[s.cursor].kind == Held && result == PubOk && !extFailedMeanwhile ==>
            s'.statuses[s.cursor] == Resolved && cmds == [ResolvePart(s.cursor)])
      // W3: Adoption throw stops further publication with AdoptErr
      && (result == PubAdoptionThrow ==>
            s'.stop == Some(StopInfo(AdoptErr(s.cursor), s.cursor, false)) &&
            s'.statuses[s.cursor] == QueuedFailure(FailOwn(AdoptErr(s.cursor)), true))
      // W3: Listener throw on received stored part of rejected call emits ReportListenerErr
      && (s.isRejected && s.parts[s.cursor].kind == Stored && result == PubListenerThrow ==>
            cmds == [ReportListenerErr(s.cursor)])
      // W4: External failure inside host.publishing() does NOT publish part
      && (result == PubExternalFailed ==>
            s'.publishedSeq == s.publishedSeq &&
            s'.stop == Some(StopInfo(ExternalErr, s.cursor, true)))
  {
    var i := s.cursor;
    var isStored := s.parts[i].kind == Stored;
    if result == PubExternalFailed then
      var entry := FailingEntry(i, FailSession, false);
      var newStatuses := s.statuses[i := QueuedFailure(FailSession, false)];
      AppendFailingPreservesCoverage(s.failing, entry, s.statuses, newStatuses);
      var s' := s.(
        phase := Publishing,
        cursor := i + 1,
        stop := Some(StopInfo(ExternalErr, i, true)),
        failing := s.failing + [entry],
        statuses := newStatuses
      );
      (s', [])
    else if result == PubAdoptionThrow then
      var entry := FailingEntry(i, FailOwn(AdoptErr(i)), true);
      var newStatuses := s.statuses[i := QueuedFailure(FailOwn(AdoptErr(i)), true)];
      AppendFailingPreservesCoverage(s.failing, entry, s.statuses, newStatuses);
      var s' := s.(
        phase := Publishing,
        cursor := i + 1,
        publishedSeq := s.publishedSeq + [i],
        stop := Some(StopInfo(AdoptErr(i), i, false)),
        failing := s.failing + [entry],
        statuses := newStatuses
      );
      (s', [])
    else if s.isRejected && isStored then
      var newRejAt := if s.rejectedAtPos.None? then Some(i) else s.rejectedAtPos;
      var repCmd := if result == PubListenerThrow then [ReportListenerErr(i)] else [];
      var entry := FailingEntry(i, FailOwn(StorageRejectErr), true);
      var newStatuses := s.statuses[i := QueuedFailure(FailOwn(StorageRejectErr), true)];
      AppendFailingPreservesCoverage(s.failing, entry, s.statuses, newStatuses);
      var s' := s.(
        phase := Publishing,
        cursor := i + 1,
        publishedSeq := s.publishedSeq + [i],
        rejectedAtPos := newRejAt,
        failing := s.failing + [entry],
        statuses := newStatuses
      );
      (s', repCmd)
    else
      var newStop :=
        if result == PubListenerThrow then Some(StopInfo(ListenerErr(i), i, false))
        else s.stop;
      if extFailedMeanwhile && result != PubListenerThrow then
        var s' := s.(
          phase := Publishing,
          cursor := i + 1,
          publishedSeq := s.publishedSeq + [i],
          stop := newStop,
          statuses := s.statuses[i := RejectedPublished(ExternalErr, true)]
        );
        (s', [RejectPublishedPart(i, ExternalErr, true)])
      else
        var s' := s.(
          phase := Publishing,
          cursor := i + 1,
          publishedSeq := s.publishedSeq + [i],
          stop := newStop,
          statuses := s.statuses[i := Resolved]
        );
        (s', [ResolvePart(i)])
  }

  // --- Transition 5: MicrotaskYielded (FailingHost -> Done) ---

  function StepFinalizeFailure(s: State): (State, seq<Command>)
    requires Valid(s)
    requires s.phase == FailingHost
    ensures var (s', cmds) := StepFinalizeFailure(s);
      && Valid(s')
      && s'.phase == Done
      && Rank(s') < Rank(s)
      // W5: Valid fail boundary and host.fail strictly before opening failing gates
      && CommandsHaveValidFailBoundaries(s.parts, cmds)
      && HostFailPrecedesSettling(cmds)
      // W4 (Bug 3 prevented): External failure with no rejected stored part never emits CallHostFail
      && (s.rejectedAtPos.None? && s.stop.Some? && s.stop.value.external ==>
            forall c :: c in cmds ==> !c.CallHostFail?)
  {
    var own := OwnLineIndices(s.parts, s.failing);
    var failCmd :=
      if s.rejectedAtPos.Some? then
        [CallHostFail(StorageRejectErr, s.parts[s.rejectedAtPos.value].lineIndex, own)]
      else if s.stop.Some? && !s.stop.value.external then
        [CallHostFail(s.stop.value.err, s.parts[s.stop.value.atPos].lineIndex, own)]
      else
        [];
    var sessionCause :=
      if s.rejectedAtPos.Some? then StorageRejectErr
      else s.stop.value.err;
    var settleCmds := SettleFailingCmds(s.failing, sessionCause);
    var s' := s.(
      phase := Done,
      statuses := FinalizeStatuses(s.statuses, sessionCause)
    );
    (s', failCmd + settleCmds)
  }

  // --- Transition 6: UnexpectedThrow (#abandon from any non-Done phase) ---

  function StepAbandon(s: State): (State, seq<Command>)
    requires Valid(s)
    requires s.phase != Done
    ensures var (s', cmds) := StepAbandon(s);
      && Valid(s')
      && s'.phase == Done
      && Rank(s') < Rank(s)
      // W5: Valid fail boundary (Bug 4 prevented: blames first unsettled part, never already-resolved part)
      && CommandsHaveValidFailBoundaries(s.parts, cmds)
      && HostFailPrecedesSettling(cmds)
      && |cmds| == 1 + |s.parts|
      && cmds[0].CallHostFail?
      && ((exists j :: 0 <= j < |s.parts| && !IsFinalStatus(s.statuses[j])) ==>
            var u := FirstUnsettledPos(s.statuses, 0);
            cmds[0].atLineIndex == s.parts[u].lineIndex && !IsFinalStatus(s.statuses[u]))
  {
    var firstUnsettled := FirstUnsettledPos(s.statuses, 0);
    var failCmd := [CallHostFail(UnexpectedErr, s.parts[firstUnsettled].lineIndex, [])];
    var settleCmds := AbandonCmds(s.statuses);
    var s' := s.(
      phase := Done,
      statuses := AbandonStatuses(s.statuses)
    );
    (s', failCmd + settleCmds)
  }

  // --- Unbounded End-to-End Refinement & Liveness Theorems (for ALL N >= 1) ---

  // Theorem 1 (W2): On any finished batch, no Held part ever rejected with StorageRejectErr,
  // and if a stored part of a rejected call ran, no later Held part was ever published.
  lemma Theorem_W2_HeldIsolationAtDone(s: State)
    requires Valid(s) && s.phase == Done
    ensures forall i :: 0 <= i < |s.parts| && s.parts[i].kind == Held ==>
      s.statuses[i] != RejectedPublished(StorageRejectErr, false) &&
      s.statuses[i] != Unpublished(StorageRejectErr, false)
    ensures s.rejectedAtPos.Some? ==>
      forall k :: 0 <= k < |s.publishedSeq| ==>
        !(s.parts[s.publishedSeq[k]].kind == Held && s.publishedSeq[k] > s.rejectedAtPos.value)
  {
    // Discharged directly from the machine-checked inductive invariant Valid(s).
  }

  // Theorem 2 (W6): Every part of an arbitrarily large batch reaches a final settled state at Done.
  lemma Theorem_W6_TotalSettlementAtDone(s: State)
    requires Valid(s) && s.phase == Done
    ensures forall i :: 0 <= i < |s.parts| ==> IsFinalStatus(s.statuses[i])
  {
    // Discharged directly from Valid(s).
  }

  // Theorem 3 (W1): Published sequence at Done is strictly ordered within 0..N-1 (no duplicates, no out-of-order).
  lemma Theorem_W1_PublishedStrictlyOrdered(s: State)
    requires Valid(s) && s.phase == Done
    ensures StrictlyIncreasingNats(s.publishedSeq)
    ensures forall k :: 0 <= k < |s.publishedSeq| ==> s.publishedSeq[k] < |s.parts|
  {
    // Discharged directly from Valid(s).
  }
}
