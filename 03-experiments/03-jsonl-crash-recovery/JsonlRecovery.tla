---------------------------- MODULE JsonlRecovery ----------------------------
(*
 * Stage 4A · TLA+ specification of Pi Durable's JsonlStorage persistence and
 * crash-recovery protocol (docs/spec.md §11.3, src/storage/jsonl/storage.ts).
 *
 * Models a realistic two-tier POSIX filesystem with:
 *   - Volatile OS page cache (vDir: filename -> inodeId, vInode: inodeId -> records)
 *   - Durable disk platter   (dDir: filename -> inodeId, dInode: inodeId -> records)
 *   - Independent, out-of-order OS background writeback of ANY dirty inode data
 *     or ANY dirty directory entry before fsync!
 *   - Power loss (Crash) at ANY syscall point, wiping volatile state back to disk
 *   - Full commit sequence for a current-only document:
 *       seq 1: Create(base1)            [creates doc1 sidecar]
 *       seq 2: Change(base2) + Reclaim  [appends base2, flushes main, writes .reclaim, renames]
 *       seq 3: Change(delta3)           [appends delta3 to renamed doc1 sidecar!]
 *   - Concurrent readOnly open (reading main.jsonl size, then doc1, checking mainChanged)
 *   - Configurable Bug/Mutant flags (UseFsync, FlushDirOnNew, ClearDurableOnReclaim,
 *     FlushMainBeforeReclaim, FlushReclaimBeforeRename) to test both the real protocol
 *     and prove TLC catches missing fsync/flushDir bugs!
 *)
EXTENDS Integers, Sequences, FiniteSets

CONSTANTS
    UseFsync,                 \* TRUE = fsync: true mode; FALSE = fsync: false mode
    FlushDirOnNew,            \* TRUE = real JsonlStorage; FALSE = mutant skipping flushDir on new/reclaimed sidecar
    ClearDurableOnReclaim,    \* TRUE = real JsonlStorage (L640); FALSE = mutant forgetting durableSidecars.delete
    FlushMainBeforeReclaim,   \* TRUE = real JsonlStorage (L630); FALSE = mutant skipping flushFile(main) before reclaim
    FlushReclaimBeforeRename, \* TRUE = real JsonlStorage (L650); FALSE = mutant skipping flushFile(.reclaim) before rename
    AllowCrash,               \* TRUE = allow power loss at any step
    AllowReadOnlyRace         \* TRUE = allow concurrent readOnly viewer racing writer

\* Inode IDs:
\*   0 = absent (unlinked)
\*   1 = main.jsonl inode (created at open + flushDir)
\*   2 = original doc-1.jsonl inode (created at seq 1)
\*   3 = reclaimed doc-1.jsonl inode (created as doc-1.jsonl.reclaim at seq 2, renamed over doc-1.jsonl)
Inodes == 1..3
Names  == {"main", "doc", "reclaim"}

\* Logical records stored in inodes:
\*   main.jsonl entries are commit seq numbers in {1, 2, 3}
\*   doc-1.jsonl entries are record tags in {1, 2, 3}
\*     1 = base1 (at seq 1)
\*     2 = base2 (at seq 2 — supersedes 1 once seq 2 is confirmed in main!)
\*     3 = delta3 (at seq 3 — requires base2!)

VARIABLES
    \* Filesystem two-tier state
    vDir,            \* [Names -> 0..3] volatile directory map (0 = absent)
    dDir,            \* [Names -> 0..3] durable disk directory map (0 = absent)
    vData,           \* [Inodes -> Seq({1,2,3})] volatile inode contents
    dData,           \* [Inodes -> Seq({1,2,3})] durable disk inode contents

    \* Writer protocol state
    pc,              \* program counter of writer across seq 1 -> seq 2 -> reclaim -> seq 3 -> DONE
    durableSidecars, \* BOOLEAN: whether writer believes "doc" name is durable on disk
    crashed,         \* BOOLEAN: power loss happened (we then check recovery on disk image!)
    recoveredOk,     \* BOOLEAN: TRUE if recovery on disk image succeeded
    recoveredSeq,    \* 0..3: committed prefix seq recovered on disk image

    \* Concurrent readOnly viewer state (racing writer on volatile FS, like two processes on same OS!)
    roPhase,         \* "IDLE" | "READ_MAIN" | "DONE_OK" | "RETRY_NEEDED" | "FALSE_CORRUPT"
    roMainSnap,      \* snapshot of main.jsonl lines read by readOnly viewer
    roMainSize       \* size of main.jsonl when readOnly viewer read it

vars == <<vDir, dDir, vData, dData, pc, durableSidecars, crashed, recoveredOk, recoveredSeq,
          roPhase, roMainSnap, roMainSize>>

\* Helper: does sequence s contain element x?
Contains(s, x) == \E k \in 1..Len(s) : s[k] = x

\* Helper: is a sequence of main markers a valid prefix of <<1, 2, 3>>?
ValidMainPrefix(m) ==
    \/ m = <<>>
    \/ m = <<1>>
    \/ m = <<1, 2>>
    \/ m = <<1, 2, 3>>

\* Helper: can JsonlStorage.recover() recover cleanly from (mainLines, docInodeId, docLines)?
\* Faithful to src/storage/jsonl/storage.ts L738-865:
\*   - If main = <<>>: always valid (recovers seq 0; any sidecar records are unconfirmed tail)
\*   - If main = <<1>>: requires doc has record 1 (and no confirmed record after unconfirmed)
\*   - If main = <<1, 2>>: seq 2 is a latest base! So record 2 MUST exist in doc; record 1 is optional (reclaimed)
\*   - If main = <<1, 2, 3>>: seq 2 is latest base, seq 3 is delta -> BOTH 2 and 3 MUST exist in doc (1 optional)
\*   - Also check L858-860: no confirmed record may follow an unconfirmed record in docLines!
ConfirmedForMain(m, r) == Contains(m, r)

NoConfirmedAfterUnconfirmed(m, docLines) ==
    \A a, b \in 1..Len(docLines) :
        (a < b /\ ~ConfirmedForMain(m, docLines[a])) => ~ConfirmedForMain(m, docLines[b])

CanRecover(m, docInode, docLines) ==
    /\ ValidMainPrefix(m)
    /\ IF m = <<>> THEN TRUE
       ELSE IF m = <<1>> THEN
            docInode /= 0 /\ Contains(docLines, 1) /\ NoConfirmedAfterUnconfirmed(m, docLines)
       ELSE IF m = <<1, 2>> THEN
            docInode /= 0 /\ Contains(docLines, 2) /\ NoConfirmedAfterUnconfirmed(m, docLines)
       ELSE \* m = <<1, 2, 3>>
            docInode /= 0 /\ Contains(docLines, 2) /\ Contains(docLines, 3) /\ NoConfirmedAfterUnconfirmed(m, docLines)

\* Init: writable open with fsync already created empty main.jsonl and flushed dir (storage.ts L686-696).
Init ==
    /\ vDir = [n \in Names |-> IF n = "main" THEN 1 ELSE 0]
    /\ dDir = [n \in Names |-> IF n = "main" THEN 1 ELSE 0]
    /\ vData = [i \in Inodes |-> <<>>]
    /\ dData = [i \in Inodes |-> <<>>]
    /\ pc = "S1_APPEND_DOC"
    /\ durableSidecars = FALSE
    /\ crashed = FALSE
    /\ recoveredOk = TRUE
    /\ recoveredSeq = 0
    /\ roPhase = "IDLE"
    /\ roMainSnap = <<>>
    /\ roMainSize = 0

\* --- OS Background Dirty Writeback (models real power-loss reordering!) ---
\* At any moment before fsync, the OS may flush ANY subset of dirty inode bytes or dirty dir entries
\* independently to disk — including flushing main.jsonl's marker BEFORE an unflushed sidecar or rename!

OSFlushInode(i) ==
    /\ ~crashed
    /\ Len(dData[i]) < Len(vData[i])
    /\ \E k \in (Len(dData[i]) + 1)..Len(vData[i]) :
        dData' = [dData EXCEPT ![i] = SubSeq(vData[i], 1, k)]
    /\ UNCHANGED <<vDir, dDir, vData, pc, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

OSFlushDirEntry(n) ==
    /\ ~crashed
    /\ dDir[n] /= vDir[n]
    /\ dDir' = [dDir EXCEPT ![n] = vDir[n]]
    /\ UNCHANGED <<vDir, vData, dData, pc, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

\* --- Writer steps: seq 1 (Create base1) -> seq 2 (Change base2 + Reclaim) -> seq 3 (Change delta3) ---

\* Commit 1: Create doc-1 (base1)
S1_AppendDoc ==
    /\ ~crashed /\ pc = "S1_APPEND_DOC"
    /\ vDir' = [vDir EXCEPT !["doc"] = 2]
    /\ vData' = [vData EXCEPT ![2] = <<1>>]
    /\ pc' = IF UseFsync THEN "S1_FLUSH_DOC" ELSE "S1_APPEND_MAIN"
    /\ UNCHANGED <<dDir, dData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S1_FlushDoc ==
    /\ ~crashed /\ pc = "S1_FLUSH_DOC"
    /\ dData' = [dData EXCEPT ![2] = vData[2]]
    /\ pc' = IF (~durableSidecars /\ FlushDirOnNew) THEN "S1_FLUSH_DIR" ELSE "S1_APPEND_MAIN"
    /\ UNCHANGED <<vDir, dDir, vData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S1_FlushDir ==
    /\ ~crashed /\ pc = "S1_FLUSH_DIR"
    /\ dDir' = vDir
    /\ durableSidecars' = TRUE
    /\ pc' = "S1_APPEND_MAIN"
    /\ UNCHANGED <<vDir, vData, dData, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S1_AppendMain ==
    /\ ~crashed /\ pc = "S1_APPEND_MAIN"
    /\ vData' = [vData EXCEPT ![1] = Append(vData[1], 1)]
    /\ pc' = "S2_APPEND_DOC"
    /\ UNCHANGED <<vDir, dDir, dData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

\* Commit 2: Change doc-1 (base2) + Reclaim sidecar!
S2_AppendDoc ==
    /\ ~crashed /\ pc = "S2_APPEND_DOC"
    /\ LET docIno == vDir["doc"] IN
       vData' = [vData EXCEPT ![docIno] = Append(vData[docIno], 2)]
    /\ pc' = IF UseFsync THEN "S2_FLUSH_DOC" ELSE "S2_APPEND_MAIN"
    /\ UNCHANGED <<vDir, dDir, dData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S2_FlushDoc ==
    /\ ~crashed /\ pc = "S2_FLUSH_DOC"
    /\ LET docIno == vDir["doc"] IN
       dData' = [dData EXCEPT ![docIno] = vData[docIno]]
    /\ pc' = IF (~durableSidecars /\ FlushDirOnNew) THEN "S2_FLUSH_DIR" ELSE "S2_APPEND_MAIN"
    /\ UNCHANGED <<vDir, dDir, vData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S2_FlushDir ==
    /\ ~crashed /\ pc = "S2_FLUSH_DIR"
    /\ dDir' = vDir
    /\ durableSidecars' = TRUE
    /\ pc' = "S2_APPEND_MAIN"
    /\ UNCHANGED <<vDir, vData, dData, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S2_AppendMain ==
    /\ ~crashed /\ pc = "S2_APPEND_MAIN"
    /\ vData' = [vData EXCEPT ![1] = Append(vData[1], 2)]
    /\ pc' = IF (UseFsync /\ FlushMainBeforeReclaim) THEN "S2_RECLAIM_FLUSH_MAIN" ELSE "S2_RECLAIM_WRITE_TEMP"
    /\ UNCHANGED <<vDir, dDir, dData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S2_ReclaimFlushMain ==
    /\ ~crashed /\ pc = "S2_RECLAIM_FLUSH_MAIN"
    /\ dData' = [dData EXCEPT ![1] = vData[1]]
    /\ pc' = "S2_RECLAIM_WRITE_TEMP"
    /\ UNCHANGED <<vDir, dDir, vData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S2_ReclaimWriteTemp ==
    /\ ~crashed /\ pc = "S2_RECLAIM_WRITE_TEMP"
    /\ durableSidecars' = IF ClearDurableOnReclaim THEN FALSE ELSE durableSidecars
    /\ vDir' = [vDir EXCEPT !["reclaim"] = 3]
    /\ vData' = [vData EXCEPT ![3] = <<2>>]
    /\ pc' = IF (UseFsync /\ FlushReclaimBeforeRename) THEN "S2_RECLAIM_FLUSH_TEMP" ELSE "S2_RECLAIM_RENAME"
    /\ UNCHANGED <<dDir, dData, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S2_ReclaimFlushTemp ==
    /\ ~crashed /\ pc = "S2_RECLAIM_FLUSH_TEMP"
    /\ dData' = [dData EXCEPT ![3] = vData[3]]
    /\ pc' = "S2_RECLAIM_RENAME"
    /\ UNCHANGED <<vDir, dDir, vData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S2_ReclaimRename ==
    /\ ~crashed /\ pc = "S2_RECLAIM_RENAME"
    /\ vDir' = [vDir EXCEPT !["doc"] = vDir["reclaim"], !["reclaim"] = 0]
    /\ pc' = "S3_APPEND_DOC"
    /\ UNCHANGED <<dDir, vData, dData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

\* Commit 3: Change doc-1 (delta3) — appends to the RENAMED inode 3!
S3_AppendDoc ==
    /\ ~crashed /\ pc = "S3_APPEND_DOC"
    /\ LET docIno == vDir["doc"] IN
       vData' = [vData EXCEPT ![docIno] = Append(vData[docIno], 3)]
    /\ pc' = IF UseFsync THEN "S3_FLUSH_DOC" ELSE "S3_APPEND_MAIN"
    /\ UNCHANGED <<vDir, dDir, dData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S3_FlushDoc ==
    /\ ~crashed /\ pc = "S3_FLUSH_DOC"
    /\ LET docIno == vDir["doc"] IN
       dData' = [dData EXCEPT ![docIno] = vData[docIno]]
    /\ pc' = IF (~durableSidecars /\ FlushDirOnNew) THEN "S3_FLUSH_DIR" ELSE "S3_APPEND_MAIN"
    /\ UNCHANGED <<vDir, dDir, vData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S3_FlushDir ==
    /\ ~crashed /\ pc = "S3_FLUSH_DIR"
    /\ dDir' = vDir
    /\ durableSidecars' = TRUE
    /\ pc' = "S3_APPEND_MAIN"
    /\ UNCHANGED <<vDir, vData, dData, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

S3_AppendMain ==
    /\ ~crashed /\ pc = "S3_APPEND_MAIN"
    /\ vData' = [vData EXCEPT ![1] = Append(vData[1], 3)]
    /\ pc' = "DONE"
    /\ UNCHANGED <<vDir, dDir, dData, durableSidecars, crashed, recoveredOk, recoveredSeq,
                   roPhase, roMainSnap, roMainSize>>

\* --- Power-loss Crash + Recover on durable disk image ---

PowerLossAndRecover ==
    /\ AllowCrash
    /\ ~crashed
    /\ LET m == IF dDir["main"] = 0 THEN <<>> ELSE dData[dDir["main"]]
           docIno == dDir["doc"]
           docLines == IF docIno = 0 THEN <<>> ELSE dData[docIno]
       IN
       /\ crashed' = TRUE
       /\ recoveredOk' = CanRecover(m, docIno, docLines)
       /\ recoveredSeq' = IF ValidMainPrefix(m) THEN Len(m) ELSE 0
       /\ UNCHANGED <<vDir, dDir, vData, dData, pc, durableSidecars,
                      roPhase, roMainSnap, roMainSize>>

\* --- Concurrent readOnly viewer racing the live writer (reads volatile FS!) ---

RO_ReadMain ==
    /\ AllowReadOnlyRace
    /\ ~crashed
    /\ roPhase = "IDLE"
    /\ LET m == IF vDir["main"] = 0 THEN <<>> ELSE vData[vDir["main"]] IN
       /\ roMainSnap' = m
       /\ roMainSize' = Len(m)
       /\ roPhase' = "READ_MAIN"
       /\ UNCHANGED <<vDir, dDir, vData, dData, pc, durableSidecars, crashed, recoveredOk, recoveredSeq>>

RO_ReadSidecarAndCheck ==
    /\ AllowReadOnlyRace
    /\ ~crashed
    /\ roPhase = "READ_MAIN"
    /\ LET docIno == vDir["doc"]
           docLines == IF docIno = 0 THEN <<>> ELSE vData[docIno]
           ok == CanRecover(roMainSnap, docIno, docLines)
           curMainSize == IF vDir["main"] = 0 THEN 0 ELSE Len(vData[vDir["main"]])
       IN
       /\ roPhase' = IF ok THEN "DONE_OK"
                     ELSE IF curMainSize /= roMainSize THEN "RETRY_NEEDED"
                     ELSE "FALSE_CORRUPT"
       /\ UNCHANGED <<vDir, dDir, vData, dData, pc, durableSidecars, crashed, recoveredOk, recoveredSeq,
                      roMainSnap, roMainSize>>

Stutter ==
    /\ (crashed \/ pc = "DONE")
    /\ UNCHANGED vars

Next ==
    \/ \E i \in Inodes : OSFlushInode(i)
    \/ \E n \in Names  : OSFlushDirEntry(n)
    \/ S1_AppendDoc \/ S1_FlushDoc \/ S1_FlushDir \/ S1_AppendMain
    \/ S2_AppendDoc \/ S2_FlushDoc \/ S2_FlushDir \/ S2_AppendMain
    \/ S2_ReclaimFlushMain \/ S2_ReclaimWriteTemp \/ S2_ReclaimFlushTemp \/ S2_ReclaimRename
    \/ S3_AppendDoc \/ S3_FlushDoc \/ S3_FlushDir \/ S3_AppendMain
    \/ PowerLossAndRecover
    \/ RO_ReadMain \/ RO_ReadSidecarAndCheck
    \/ Stutter

Spec == Init /\ [][Next]_vars

\* --- Safety Invariants (J1-J5) ---

\* J1: On ANY power loss at ANY syscall / OS-writeback interleaving, JsonlStorage.recover()
\* NEVER fails with JsonlCorruptionError!
Inv_J1_CrashRecoveryNeverCorrupt ==
    crashed => recoveredOk

\* J2: Recovered state is always a valid sequential prefix 0..3
Inv_J2_ValidPrefix ==
    recoveredSeq \in 0..3

\* J5: A concurrent readOnly viewer racing the writer NEVER hits a false corruption error
\* (if recovery fails due to a race, main.jsonl's size MUST have changed so retry triggers!)
Inv_J5_ReadOnlyNeverFalseCorrupt ==
    roPhase /= "FALSE_CORRUPT"

=============================================================================
