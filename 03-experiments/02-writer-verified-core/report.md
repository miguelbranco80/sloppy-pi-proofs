# Experiment 02 · Stage 3A: Dafny-Verified Sans-IO `Writer` Core Compiled to JavaScript

**Date:** 9 December 2026  
**Pinned Pi baseline:** `64dec65b9a2d38208a614a448ea8adebb03e4ca9` (read-only, untouched)  
**Approaches tested:** **#3** (clean-room verified executable core) and **#4** (design for verification: pure core + fault-tested async shell)  
**Tools used:** Dafny `4.11.0` (`tools/dafny/dafny`, self-contained macOS arm64 + bundled Z3) and Node `v24.22.1` (zero npm installs)

## 1. Re-run everything

```sh
./03-experiments/02-writer-verified-core/run-all.sh
```

## 2. Summary of results

| Gate | What ran | Outcome |
| --- | --- | --- |
| **Unbounded Dafny verification** ([WriterCore.dfy](WriterCore.dfy)) | Machine-checked proofs of `W1`–`W6` + `Valid(s)` inductive invariant + lexicographic termination `Rank(s)` for **arbitrary batch length `N >= 1`** | **PASS:** **34 verified, 0 errors** in ~2.7s. |
| **Dafny anti-cheating audit** (`dafny audit`) | Mechanical scan for `assume`, `{:axiom}`, `{:verify false}`, or unverified trust holes | **PASS:** **0 findings**. |
| **Proof-mutant gate** ([proof-mutants.mjs](proof-mutants.mjs)) | 7 deliberate 1-line bugs in `WriterCore.dfy` (re-introducing Pi’s real Bugs 1, 2, 3, and 4 plus W1/W5/W6 faults) | **7/7 rejected by Dafny** (~2.8s each). |
| **Compiled JS wired behind real `WriterHost`** ([verified-writer.mjs](verified-writer.mjs)) | Unmodified Dafny output [gen/WriterCore.js](gen/WriterCore.js) loaded via [load-core.mjs](load-core.mjs) inside a thin async shell | Drop-in replacement for `src/session/writer.ts` (zero edits to upstream `pi`). |
| **369-scenario exhaustive fault simulator** ([test-verified-writer.mjs](test-verified-writer.mjs)) | All 14 shapes of length 1–3 × all refusal, rejection, adoption/listener throw, external failure, and `#abandon` faults | **0/369 discrepancies** (0 liveness, 0 key-order, 0 `undefined` `failAt`), elapsed **0.04s**. |
| **Real `SessionImpl` + bundled SQLite & Bug 2** ([test-verified-writer.mjs](test-verified-writer.mjs)) | Unmodified `openNodeSqliteStorage` Bug 1 repro + receipt-then-reject Bug 2 repro | **PASS / PASS**. |
| **Pi Durable’s real test suite** ([run-pi-group-commit-suite.mjs](run-pi-group-commit-suite.mjs)) | Upstream `packages/durable/test/session-group-commit.test.ts` (including all 5 randomized seeds, primitive errors `undefined`/`null`/`0`, upkeep timers, storage scopes, backpressure) | **40/40 passed, 0 failed** (`41/41` including the Bug 1 worktree test). |
| **Brooker Part II async-shell blind-spot check** ([shell-mutants.mjs](shell-mutants.mjs)) | 4 deliberate bugs planted strictly inside the unverified JS shell while keeping `WriterCore.dfy` untouched | **4/4 escaped Dafny** (`34 verified, 0 errors`), **4/4 caught** by simulator / Pi tests / backlog liveness check. |

---

## 3. Architecture: proved core vs. unverified shell (Brooker Part I + II)

Shipping [src/session/writer.ts](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts) (361 lines) mixes batching, async `await` yields, error classification, held-vs.-stored ordering, and key-gate cleanup in one stateful loop. Our clean-room design splits the boundary cleanly:

| Layer | File & size | What it owns | Verification strength |
| --- | --- | --- | --- |
| **Proved sans-IO core** | [WriterCore.dfy](WriterCore.dfy) (741 lines incl. specs & lemmas) → [gen/WriterCore.js](gen/WriterCore.js) (2,887 lines generated) | Pure state-transition functions (`Init`, `StepStartFlush`, `StepCommitDone`, `StepNextPart`, `StepPublishCompleted`, `StepFinalizeFailure`, `StepAbandon`) returning explicit `Command` sequences. Zero I/O, zero `async`, zero Promises. All error classification uses typed `ErrRef` tags. | **Machine-proved for all `N >= 1`** (Dafny 4.11 + Z3; 0 audit findings; 7/7 proof mutants rejected). |
| **Thin async JS shell + loader** | [verified-writer.mjs](verified-writer.mjs) (270 lines) + [load-core.mjs](load-core.mjs) (113 lines exact `BigInt` runtime shim) | `#queue` / `#flight` / `#pump`, `PromiseWithResolvers`, `await hop()`, `#unpublished` map, calling `WriterHost`, marshaling receipts and JS `unknown` error references. | **Unverified by Dafny** — tested empirically by 369 fault scenarios, Pi’s 40 upstream tests, and 4 shell mutants. |

### What Dafny actually proved (and caught while writing)

1. **Unbounded vs. bounded (`N >= 1` vs. TLC `N = 3`):** TLC in Experiment 01 checked `HSH` and `SHS` (`N = 3`). `WriterCore.dfy` proves `Valid(s)` inductively for **every** finite batch length `N >= 1`, including:
   - `W1`: `publishedSeq` is strictly increasing and bounded by `cursor`; no part publishes after a `stop`.
   - `W2`: No `Held` part ever gets `OwnErr(StorageRejectErr)` (Bug 1 impossible); no `Held` part strictly after `rejectedAtPos` ever publishes (Bug 2 impossible).
   - `W3`: Adoption throws stop the batch with `AdoptErr(i)`; listener throws on clean/earlier-held parts resolve and stop later parts; listener throws on rejected stored parts emit `ReportListenerErr(i)`.
   - `W4`: External failure stops publication immediately and emits zero `CallHostFail` when `rejectedAtPos.None?` (Bug 3 impossible).
   - `W5`: Every `CallHostFail` has a valid `atLineIndex` matching an admitted part and precedes every `RejectPublishedPart`/`UnpublishPart` command; `StepAbandon` blames `FirstUnsettledPos` (Bug 4 impossible).
   - `W6`: Explicit lexicographic rank `Rank(s)` strictly decreases on every non-`Done` step (guaranteeing termination in at most `2*N + 3` steps) with `IsFinalStatus(statuses[i])` for every `0 <= i < N` at `Done`.
2. **A real invariant catch during authoring:** On our first `dafny verify` run, Dafny rejected a subtle invariant bug on `[S0, S1, H2]` when both `S0` and `S1` received receipts on a rejected call: recording `stop.atPos = rejectedAtPos (0)` at `H2` violated `publishedSeq[k] <= stop.atPos` because `S1` (position `1`) had legitimately published before `H2` stopped the loop. Separating *where the stop occurred* (`i = 2`) from *where the rejected call’s failure boundary started* (`rejectedAtPos = 0`) resolved it cleanly.

---

## 4. What Dafny did NOT catch (Brooker Part II shell mutants)

Running [shell-mutants.mjs](shell-mutants.mjs) proved that **all 4 shell bugs leave `dafny verify` at `34 verified, 0 errors`**:

| Shell mutant | Why Dafny misses it | What caught it |
| --- | --- | --- |
| `SM1_unregister_after_publish` | Key-map timing inside `ExecPublish` lives in JS | `writer-sim.mjs` (256 key-order failures) |
| `SM2_corrupt_receipt_adapter` | Forwarding `receive(index, seq)` into `receivedMask` is adapter glue | `writer-sim.mjs` (369 discrepancies) |
| `SM3_skip_macrotask_hop` | `await hop()` is an event-loop effect outside pure transitions | `session-group-commit.test.ts` (macrotask order test) |
| `SM4_strand_flight_flag_on_abandon` | Returning early in `catch` leaks `#flight = true`, hanging queued batches forever | Queued-backlog liveness check (`p2 HUNG`, `unpublished = 1`) |

*(Bonus finding: deleting the post-batch `#queue` drain loop was unexpectedly masked because `#pump()` immediately called `StepStartFlush(extFailed = true)`, which synchronously unpublished queued parts inside the Dafny core — demonstrating how pulling teardown transitions into the proved core shrinks shell surface area, while `#flight` latch liveness still remains a pure shell obligation!)*

---

## 5. Timed maintenance cost trial (Approach #3/#4 economics)

Measured directly on `WriterCore.dfy` with Dafny 4.11:

| Maintenance change | Result | Verifier time | Proof lines changed |
| --- | --- | ---: | ---: |
| **1. Behavior-preserving refactor** (extract `ClassifyUnreceivedErr` helper from `StepNextPart`) | `34 verified, 0 errors` immediately | **2.71s** | **0 lines** |
| **2A. Synthetic contract change** (tighten spec to forbid any `Held` part publishing in a refused batch, without updating code) | **Stale implementation caught immediately** (`Error: a postcondition could not be proved`) | **2.88s** | — |
| **2B. Repair after contract change** (update guard in `StepNextPart` + `AwaitingPublish` invariant + postcondition) | `34 verified, 0 errors` | **3.59s** | **4 lines** |

---

## 6. Lab-log takeaway (Approaches #1 vs. #3/#4)

- **Trust boundary accounting:** What remains trusted here is (1) Dafny 4.11 + Z3 soundness, (2) Dafny’s JS compiler (`dafny translate js`) + our 113-line exact `BigInt` shim, (3) the 270-line async shell (`verified-writer.mjs`), and (4) `SessionImpl` / `Storage` adapters obeying `WriterHost`.
- **Code/proof overhead vs. payoff:** Shipping `writer.ts` is 361 lines; the verified Dafny core + JS shell is `741 + 270 + 113 = 1,124` hand-written lines (3.1×) plus 2,887 generated lines. In return, **every single one of Pi’s 4 real bugs is mechanically impossible to compile for any batch size `N`**, refactors re-verify in <3s with zero proof churn, and the compiled JS executes 369 fault scenarios in **0.04s** while passing 100% of Pi’s real group-commit test suite.
- **Why Approach #4 wins over "prove it all" alone:** Even with a 100% proved sans-IO core (`0` audit findings, `7/7` core mutants rejected), **4/4 async shell bugs** slipped straight past Dafny — confirming Brooker Part II’s conclusion that **a proved pure core + a fault-tested shell** are strictly complementary, not substitutes.

[Home](../../README.md) · [Active plan](../../02-approach/plan.md) · [Methodology](../../02-approach/methodology.md) · [Experiment 01](../01-writer-group-commit/report.md)
