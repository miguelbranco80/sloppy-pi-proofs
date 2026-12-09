# Experiment 04 · `TaskScheduler` Ownership, Recovery & Host-Liveness Study (Stage 4B)

**Date:** 9 December 2026  
**Target:** [`packages/durable/src/harness/scheduler.ts`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/scheduler.ts) (3,401 lines, 16 historical `fix:` commits, pinned at `64dec65b9`)  
**Normative contracts:** [`packages/durable/docs/spec.md §5.4–5.6`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L2734) and [`packages/durable/docs/suspendable/spec.md §§2.5, 8`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/suspendable/spec.md#L870)  
**Verdict:** **0 core safety, ownership-index, wait-cycle, or memory-leak bugs found** across **3,749 TLC model states** (`826 + 575` distinct, safety + temporal liveness), **9 adversarial campaigns + 40 randomized crash-reopen fuzz seeds**, and **7/7 core scheduler mutants caught**. Instead — directly echoing Marc Brooker’s Part II post-mortem — **3 real bugs surfaced at the host-liveness / recovery boundary (`wake()` / `onWake` vs. `open()` / `#abandoned` / `restartLimit`)**, all reproduced directly on Pi Durable’s unmodified bundled SQLite (`openNodeSqliteStorage`, zero mocks).

---

## 1. Why `TaskScheduler` was the prime Stage 4B target

Among Pi Durable’s 14 candidate protocols ([pi-durable-targets.md](../../02-approach/pi-durable-targets.md)), `scheduler.ts` has the highest complexity and historical churn: **3,401 lines** and **16 historical `fix:` commits** (compared to 361 lines / 1 fix for `writer.ts` and 1,023 lines / 2 fixes for `jsonl/storage.ts`). It coordinates:

1. **Lazy ownership tree indexes (`#live`, `#settled`, `#edges`, `#below`, `#roots`, `#unloaded`, `#pins`, `#dropQueue`)** bounded by live work and incrementally swept.
2. **Completion holds (`completing` vs. `terminal`)**, bottom-up abort cascades, `failFast` joins, and task-scoped document retirement across multi-level trees and terminal intermediates (`P → M_terminal → convSub → C`).
3. **Group-commit decision regions (`#region`, `membershipKeys`, `#chainKeys`)** that retry when unpublished commits touch read keys.
4. **Wait-cycle detection (`#validateWait`, `#waitCycle`)**, crash/reopen recovery (`open()`, `#abandoned`, `restartLimit`), kept context retention (`#contexts`, `idleState`), and **host liveness signaling (`wake()` / `onWake`)** for serverless / alarm-driven hosts (`docs/suspendable/spec.md §8`).

---

## 2. Layer 1 — Independent TLA+/TLC safety & liveness model

[`SchedulerOwnership.tla`](SchedulerOwnership.tla) models a 3-task hierarchy (`cRoot → P → M → cSub → C`, with `C` either ordinary or `background: true`), ground-truth durable `Storage`, volatile lazy scheduler indexes (`unloaded`, `settledKnown`, `edgeSubLoaded`, `finalizeChecks`, `cascadePending`), bottom-up aborts, caller `waitForTask(P)` receipts, and abrupt `CrashAndReopen` at any step.

| TLC configuration | Result | States / depth | What it establishes |
| --- | --- | --- | --- |
| [`SchedulerOwnership.cfg`](SchedulerOwnership.cfg) (`ChildIsBackground = FALSE`, 1 crash+reopen) | **PASS** (0 errors) | 2,076 generated / 826 distinct / depth 11 (<1s) | All 4 safety invariants (`Inv_S1`–`Inv_S4`) and both temporal liveness properties (`Prop_L1` completing eventually finalizes, `Prop_L2` waiter eventually receives) hold across every crash/reopen interleaving |
| [`SchedulerOwnership_Background.cfg`](SchedulerOwnership_Background.cfg) (`ChildIsBackground = TRUE`, 1 crash+reopen) | **PASS** (0 errors) | 1,673 generated / 575 distinct / depth 11 (<1s) | Background `C` never holds `M` or `P`, yet `P`/`M` safety and liveness still hold |
| [`SchedulerOwnership_MutantReopen.cfg`](SchedulerOwnership_MutantReopen.cfg) (`RequeueCompletingOnReopen = FALSE`) | **CAUGHT** (Deadlock) | Counterexample at **State 7** (641 distinct) | Crash+reopen leaves `M` stranded in `completing` forever after `C` finished, deadlocking `P`’s abort and `waitForTask(P)` |
| [`SchedulerOwnership_MutantAbortOverwrite.cfg`](SchedulerOwnership_MutantAbortOverwrite.cfg) (`KeepHeldOutcomeOnAbort = FALSE`) | **CAUGHT** (`Inv_S2` violated) | Counterexample at **State 3** (25 distinct) | Aborting `completing` `P` overwrites its chosen `READY` outcome with `ABORTED` |

---

## 3. Layer 2 — Adversarial 9-campaign real-`Harness` simulator & 40-seed fuzzer

[`scheduler-sim.mjs`](scheduler-sim.mjs) drives unmodified shipping `Harness` + `TaskScheduler` (`64dec65b9`) through a `RecordingStorage` wrapper (supporting deterministic commit-prefix crash snapshots and async `delayTicks` to trigger real Group Commit overlap inside `#region()`), cross-checked at every step against an **independent brute-force `Storage` oracle** (`checkGroundTruth`), `SCHEDULER_INDEX_SIZES`, and `SCHEDULER_IDLE_STATE`.

| Campaign | What it stresses | Core result |
| --- | --- | --- |
| **C1 · Multi-level & terminal intermediate** | `P → M(terminal, swept) → convSub → C` + `BG → FG` background boundary + `TaskDoc` retirement + post-quiescence `indexSizes === 0` check | **PASS** (0 failures) |
| **C2 · Crash/reopen at every commit boundary** | Abrupt process crash cloned at every commit prefix `2..8` (`7` snapshots), both writable + `readOnly: true` reopen, verifying auto-finalization at `open()`, no premature finalization, and held-outcome preservation | **PASS** (0 failures across 7 snapshots) |
| **C2B · `wake()` / `#runsNow()` host-liveness probes** | Reopen before `resume()` on (W1) `abandonOnRestart` sleeping task, (W2) `version: 2` task missing `migrate()`, (W3) `restarts >= restartLimit` task with missing definition | **3 REAL BUGS FOUND** (`S1`, `S2`, `S3` — §5 below) |
| **C3 · Bottom-up aborts & `failFast`** | `abortTask(completing)` keeps held outcome and respects background boundaries; `failFast` waiter aborts sibling immediately when `C1` enters `completing(failed)` while holding slow-aborting grandchild `G1` | **PASS** (0 failures) |
| **C4 · Concurrent 3-cycle wait detection under Group Commit** | `A → B → C → A` submitted simultaneously under delayed Group Commit (`delayTicks = 2`); verifies `#waitCycle` + `#region` rejects the cycle with zero deadlock | **PASS** (0 failures) |
| **C5 · Group-commit overlap stress** | Same-commit spawn inside owned conv + `terminal` return (`#commitState` overlay); parent + 5 children racing to finish simultaneously with duplicate `waitForTask` callers | **PASS** (0 failures) |
| **C6 · Sleep, signals, clock jump, `policy: "any"`** | Backward clock jump during signal-woken sleep; `policy: "any"` waking on first terminal member while sibling continues | **PASS** (0 failures) |
| **C7 · 40-seed randomized state-machine fuzzer** | 40 seeded random 4–7 task DAGs mixing direct ownership, task-owned conversations, background tasks, slow aborts, `abortTask`, `Conversation.abort`, delayed Group Commit, and mid-flight abrupt crash+reopen; checks ground truth, held-outcome preservation, liveness (hang guard), `idleMismatches === 0`, and `indexSizes === 0` leak check | **PASS** (40/40 seeds clean) |
| **C8 · Real bundled SQLite reopen** | `openNodeSqliteStorage` reopen with `completing` parent, `TaskDoc` retention before child ends and retirement after | **PASS** (0 failures) |
| **C9 · Deep hunt (kept contexts, `ownedTasks`, missing-def aborts)** | `runtime.context()` + backward clock jump + retention expiry (`idleMismatches === 0`), `runtime.ownedTasks()` + `abortOwned()` under Group Commit, `abortTask()` on missing-def `waiting` (orphans immediately) vs. `completing` (keeps held outcome) | **PASS** (0 failures) |

---

## 4. Layer 3 — Control + 7-mutant `TaskScheduler` gate

[`scheduler-mutants.mjs`](scheduler-mutants.mjs) swaps temporary mutated copies of `packages/durable/src/harness/scheduler.ts` via `OVERRIDE_SCHEDULER` (never modifying `PI_ROOT`), confirms **0 core failures** on an unmodified control copy, and proves our simulator catches **7/7** single-line bugs across every major scheduler subsystem:

| Mutant | Single-line mutation in `scheduler.ts` | Status | Caught by |
| --- | --- | --- | --- |
| `CONTROL_unmodified_copy` | None (zero-false-positive check) | **PASS** | `0` core failures (`3` known `C2B` `wake()` findings) |
| `SM1_skip_completing_hold` | Skip `#hasOwnedLive()` hold check in `#commitState()` (L2593) | **CAUGHT** | `35` core discrepancies (C1, C2, C3, C5, C7, C8, C9) |
| `SM2_skip_reconcile_on_open` | Skip `#scheduleReconcile()` in `open()` (L521) | **CAUGHT** | C2 (`auto-finalize` timeout on reopen) |
| `SM3_abort_crosses_background` | Ignore background boundary in `#walkDown()` (L1681) | **CAUGHT** | C1 (background task blocks parent / idle) |
| `SM4_skip_wait_cycle_check` | Skip `#waitCycle()` in `#checkWait()` (L2676) | **CAUGHT** | C4 (`WAIT_CYCLE_DEADLOCK_UNDER_GROUP_COMMIT`) |
| `SM5_skip_nearestLiveAbove_settled` | Stop `#nearestLiveAbove()` instead of walking `#settled` (L1601) | **CAUGHT** | C1 (`STUCK_COMPLETING_THROUGH_DEAD_M`) |
| `SM6_skip_sweep_cleanup` | Early-return from `#sweep()` (L1410) | **CAUGHT** | `9` discrepancies (C1 + C7 `INDEX_MEMORY_LEAK`) |
| `SM7_skip_failFast_cascade` | Skip queuing `failFast` waiters on failure in `#observe()` (L878) | **CAUGHT** | C3 (`C2 failFast abort` timeout) |

---

## 5. Real bugs found in shipping `TaskScheduler` (all reproduced on bundled SQLite)

All three findings live in **`wake()` / `#runsNow()`** ([`scheduler.ts:568-614`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/scheduler.ts#L568-L614)) and reproduce deterministically with zero mocks in [`wake-liveness-repro.mjs`](wake-liveness-repro.mjs) using Pi Durable’s unmodified bundled SQLite adapter (`openNodeSqliteStorage`).

### Bug S1 (High — host liveness): `wake()` and `onWake` ignore `#abandoned`, stranding abandoned parked tasks

- **Code:** [`scheduler.ts:507`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/scheduler.ts#L507), [`scheduler.ts:574-575`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/scheduler.ts#L574-L575), [`scheduler.ts:1984-1998`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/scheduler.ts#L1984-L1998).
- **Contract violated:** [`docs/suspendable/spec.md §2.5 & §8`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/suspendable/spec.md#L870-L881): *"A host decides whether its process must stay up from `wake()`, not from the task graph or idle."*
- **What happens:** At `open()`, `TaskScheduler` puts every live task with `abandonOnRestart: true` into `this.#abandoned`, deferring the `withAbortMark(..., "restart")` commit until the first `#reserve()` pass (triggered by `resume()`). However, `wake()` checks only `this.#invocations.size > 0 || this.#reconcilingWork > 0 || this.#reconcileWork() || this.#runsNow(now)` — never inspecting `this.#abandoned`.
- **SQLite witness (`S1` and `S1b`):**
  - If an `abandonOnRestart: true` task parked in `sleeping` (signal-only, `until: undefined`, or future `until`) or `waiting` survives a process restart, `open()` finishes its recovery reconcile and both `harness.wake()` and `onWake` report **`{ active: false }`**. An alarm/wake-driven host sees no active work and exits without ever calling `resume()`, leaving the abandoned task stranded forever — even though calling `resume()` immediately marks it `abortReason: "restart"` and aborts it.
  - **Nested variant (`S1b`):** Even when the abandoned sleeping parent’s definition is *missing* on reopen, it still owns a registered sleeping child that `#reserve()` + `#reconcile()` must cascade-abort immediately; `wake()` still returns `{ active: false }`.
- **Root-cause fix shape:** Check in `wake()` whether any task in `this.#abandoned` is unmarked and not preserved by `this.#keepsAbandoned(owner)` (mirroring [`scheduler.ts:1989-1993`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/scheduler.ts#L1989-L1993)) — or perform the `#abandoned` abort-marking in `open()`/`#reconcile()` so `wake()` sees `abortRequested: true` directly.

### Bug S2 (Medium — host liveness): `#runsNow()` skips `missing_task` / blocked tasks *before* checking `restartLimit`

- **Code:** [`scheduler.ts:600-610`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/scheduler.ts#L600-L610) vs. [`scheduler.ts:2019-2031`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/scheduler.ts#L2019-L2031).
- **What happens:** `#reserve()` evaluates `cutOff = record.restarts >= this.#restartLimit()` **before** `#resolve()`, so a task cut off `restartLimit` times is immediately faulted (`status: "faulted", detail: { reason: "restart_limit" }`) even if its definition is missing (`missing_task`) or too old (`task_too_old`). `#runsNow()` checks `#fit(...).kind === "blocked"` without checking `restartLimit`, so `wake()` and `onWake` report **`{ active: false }`** even though calling `resume()` immediately faults the task and unblocks its parent or waiters.
- **SQLite witness (`S2`):** A `running` task cut off by an abrupt crash (`restarts = 1 >= restartLimit = 1`) and reopened without its definition yields `wake() = { active: false }` and `onWake = { active: false }`, while `resume()` immediately transitions it to `terminal (faulted: restart_limit)`.

### Bug S3 (Low / nuanced — pre-`resume()` mismatch): `#runsNow()` omits the `fit.migrates && migrate === undefined` check

- **Code:** [`scheduler.ts:555`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/scheduler.ts#L555) (`blockedReason`), [`scheduler.ts:2270`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/scheduler.ts#L2270) (`#inspectTask`), vs. [`scheduler.ts:609`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/scheduler.ts#L609) (`#runsNow`).
- **What happens:** When a stored `version: 1` task is reopened with a `version: 2` definition lacking `migrate()`, both `blockedReason()` and `inspect()` statically classify it as `blocked: migration_failed` before `resume()`. `#runsNow()` only checks `fit.kind === "blocked"`, so `wake()` returns `{ active: true }` before `resume()`.
- **Important nuance:** Calling `resume()` runs `#resolve()` once, which emits an `onReport` `migration_failed` error (explicitly tested in [`test/harness-tasks-recovery.test.ts:515`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/test/harness-tasks-recovery.test.ts#L515)) and caches `#failedMigrations`, after which `wake()` flips to `{ active: false }`. So S3 is either a minor cold-open inconsistency with `blockedReason()`/`inspect()` (waking a serverless host once per cold open just to re-report `migration_failed`), or intentional if reporting on every cold open is desired.

---

## 6. Explicit remaining boundaries & cross-stage reflection

- **What was NOT tested here:** Built-in LLM `GenerationTask` / `ToolTask` / `CompactionTask` provider streaming loops (deliberately excluded to keep the study benign and synthetic), unbounded inductive proofs of `#below`/`#settled` maintenance (we verified bounded TLA+ + 40 randomized seeds + 7-mutant gate, not a Lean/Dafny refinement proof of all 3,401 lines of `scheduler.ts`), and host-process OOM/SIGKILL during `openNodeSqliteStorage` mid-transaction.
- **Why this confirms Marc Brooker’s Part II thesis across Pi Durable:**
  - Across **three completely different layers** of Pi Durable (`Writer` 361 lines → `JsonlStorage` 1,023 lines → `TaskScheduler` 3,401 lines), the core algorithmic happy-paths and safety invariants were remarkably solid (and in `JsonlStorage` & `TaskScheduler`, already hardened by 18 prior fixes and thousands of lines of tests).
  - **Every single real bug we found (8 total across the programme: 4 in `Writer`, 1 in `JsonlStorage`, 3 in `TaskScheduler`) sat at an interface/boundary mismatch**: error-attribution across deferred-vs-stored batches (`Writer`), `size` monotonicity broken by torn-line truncation (`JsonlStorage`), and host-liveness `wake()` drifting out of sync with `#abandoned` / `restartLimit` / `#fit()` (`TaskScheduler`).

## Re-run

```sh
./03-experiments/04-scheduler-ownership-recovery/run-all.sh
```

[Folder README](README.md) · [All experiments](../README.md) · [Active plan](../../02-approach/plan.md) · [Home](../../README.md)
