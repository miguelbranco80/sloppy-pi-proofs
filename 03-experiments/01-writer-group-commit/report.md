# Experiment 01 · `Writer` / Group Commit: TLC Model Check, Fault Simulator, and Real Pi Findings

**Date:** 9 December 2026  
**Pinned Pi baseline:** `64dec65b9a2d38208a614a448ea8adebb03e4ca9` (read-only, untouched)  
**Target code:** [src/session/writer.ts](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts), [src/session/session.ts](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/session.ts)  
**Tools used:** TLC2 (`2026.12.06`, Java 21, `tools/tla2tools.jar`) and Node `v24.22.1` (zero npm installs; workspace packages resolved read-only via [pi-loader.mjs](pi-loader.mjs))

## 1. Re-run everything

```sh
./03-experiments/01-writer-group-commit/run-tlc.sh
node 03-experiments/01-writer-group-commit/bug1-sqlite-repro.mjs
node 03-experiments/01-writer-group-commit/writer-sim.mjs
PI_ROOT=/path/to/patched-pi node 03-experiments/01-writer-group-commit/bug1-sqlite-repro.mjs
node 03-experiments/01-writer-group-commit/mutants.mjs
```

## 2. Summary of results

| Check | What ran | Outcome |
| --- | --- | --- |
| **TLC on independent spec** ([Writer.tla](Writer.tla)) | Exhaustive BFS on `Parts = <<"H","S","H">>` ([Writer.cfg](Writer.cfg)) and `<<"S","H","S">>` ([Writer_SHS.cfg](Writer_SHS.cfg)) with `AllowExtFail = TRUE` | **PASS (0 errors):** `HSH` = **279 states / 208 distinct** (depth 9); `SHS` = **305 states / 226 distinct** (depth 9). All 6 safety invariants (`W1`–`W5`, `DoneClean`) + temporal liveness `<>(phase = "DONE")` verified in <1s. |
| **TLC on shipping `writer.ts` logic** ([WriterPiActual.tla](WriterPiActual.tla)) | Faithful transcription of `writer.ts` L215–298 checked against the *same* `W2` invariants | **COUNTEREXAMPLES FOUND (<1s):** Finding 1 caught at **State 3** (`Parts = <<"H","S">>`); Finding 2 caught at **State 4** (`Parts = <<"S","H">>`). |
| **Exhaustive `WriterHost` fault simulator** ([writer-sim.mjs](writer-sim.mjs)) | **369 scenarios** directly driving shipping `src/session/writer.ts`: all 14 shapes of length 1–3 over `{S, H}` × all failure/yield modes | **0 liveness/leak failures** (369/369); **0 key-order violations** (369/369); **4 distinct discrepancy clusters** (104 scenario hits on clean `64dec65b9`) vs. Pi’s own spec. |
| **Real `SessionImpl` + bundled SQLite repro** ([bug1-sqlite-repro.mjs](bug1-sqlite-repro.mjs)) | Public `SessionImpl.commit(...)` over unmodified `openNodeSqliteStorage` (zero `Storage` mocks) | **Bug 1 reproduced end-to-end on real SQLite** (`observeDoc` sees `42` while `held1` rejects with `sqlite write failure` and `readBetween` gets `SessionFailed`). |
| **Real `SessionImpl` + fault-injecting storage** ([writer-sim.mjs](writer-sim.mjs)) | Public `SessionImpl.commit(...)` with `DEFERRED` edits and scripted receipt-then-reject | **Bug 1 (Witness A) & Bug 2 (Witness B)** both reproduced end-to-end. |
| **Single-bug local worktree fix (Bug 1 only)** ([bug1-fix.patch](bug1-fix.patch)) | Minimal `+8 / -6` line fix in `writer.ts` + 1 regression test in `session-group-commit.test.ts` on local branch `fix/durable-writer-deferred-before-reject` (`main` untouched) | **SQLite repro flips `BUG 1 → PASS`**, **`41/41`** tests in `session-group-commit.test.ts` pass (`40/41` on unpatched `writer.ts`), simulator drops `104 → 53` (Witness A passes while Bug 2 Witness B stays cleanly isolated). |
| **6-mutant verification gate** ([mutants.mjs](mutants.mjs)) | 1 deliberate 1-line mutant per promise `W1`–`W6` in temporary local copies | **6/6 mutants caught** on both baseline and patched worktree (+34 to +256 new failures each; 18s total). |

---

## 3. Four concrete discrepancies found in shipping `src/session/writer.ts`

### Finding 1 (Public-API bug, reproduced end-to-end & in TLC): Held commit *before* a rejected storage call rejects with the later storage error and poisons intervening jobs

- **Real `SessionImpl` witness (`Witness A`):** While an earlier commit is in flight, the Session admits in order: `held1` (deferred edit, never sent to Storage), `readBetween` (no-write commit), and `stored2` (immediate append). `Writer` batches `[held1, stored2]` and sends `[stored2]` to Storage, which rejects with `STORAGE_REJECT` (0 receipts).
- **Observed on shipping Pi Durable:**
  - `held1` publishes in memory (`published kinds: ['stored', 'memory']`) **yet rejects with `STORAGE_REJECT`**.
  - `readBetween` (strictly *before* failing `stored2`) **rejects with `SessionFailed(STORAGE_REJECT)`** because `Writer` passes `at = held1.index` instead of `stored2.index`.
- **Violated Pi contract:** [spec.md §10.1](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L6957) (*"a job before [the failure] keeps its own outcome"*). On a `refused` batch, `held1` and `readBetween` both resolve cleanly.
- **Root cause:** [writer.ts:271](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts#L271) checks `if (rejected !== undefined)` without checking `index !== undefined` (whether this part was a stored part of the rejected call).
- **Minimal TLC counterexample (`WriterPiActual.tla` on `Parts = <<"H", "S">>`):**
  ```text
  Error: Invariant Inv_W2_HeldNeverGetsOwnStorage is violated.
  State 1: Init            | phase="INIT",       published=<<>>,  outcome=<<"PENDING", "PENDING">>
  State 2: StorageComplete | phase="PUBLISHING", received={},     commitRejected=TRUE
  State 3: ProcessPart(1)  | published=<<1>>,    hostFailAt=1,    outcome=<<"OWN_STORAGE", "PENDING">>
  ```

### Finding 2 (Public-API bug, reproduced end-to-end & in TLC): Held commit *after* a received-then-rejected stored commit publishes in memory

- **Real `SessionImpl` witness (`Witness B`):** Line admits `[stored1, held2]` (`held2` sets `Note(c2).n = 99` with `DEFERRED`). `storage.commit([stored1])` fires `receive(0, seq)` and then **rejects** with `STORAGE_REJECT`.
- **Observed on shipping Pi Durable:** `stored1` publishes (durable) and rejects with `STORAGE_REJECT`; **then `held2` ALSO publishes in memory** (`Note(c2)` observer receives `n = 99`) and rejects with `STORAGE_REJECT`, instead of staying unpublished with `SessionFailed`.
- **Violated Pi contract:** [test/session-group-commit.test.ts:680](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/test/session-group-commit.test.ts#L680) (*"never publishes a deferred commit behind a commit that fails"* — tested only on `refused`, never on `rejected` after a receipt).
- **Root cause:** After publishing a received stored part on a rejected call (`writer.ts:271–274`), `stop` remains `undefined` so later received stored parts of the same call can publish; intervening/trailing held parts (`index === undefined`) slip past `stop` and publish.
- **Minimal TLC counterexample (`WriterPiActual.tla` on `Parts = <<"S", "H">>`):**
  ```text
  Error: Invariant Inv_W2_NoHeldPublishedAfterRejectedStored is violated.
  State 1: Init            | phase="INIT",       published=<<>>,    outcome=<<"PENDING", "PENDING">>
  State 2: StorageComplete | phase="PUBLISHING", received={1},      commitRejected=TRUE
  State 3: ProcessPart(1)  | published=<<1>>,    stopped=FALSE,     outcome=<<"OWN_STORAGE", "PENDING">>
  State 4: ProcessPart(2)  | published=<<1, 2>>, hostFailAt=1,      outcome=<<"OWN_STORAGE", "OWN_STORAGE">>
  ```

### Finding 3 (`WriterHost` contract violation): `host.fail(rejected.error, undefined, [])`

- **Witness (`UNDEFINED_FAIL_AT`, 11 scenarios):** Batch `["S"]` where `commit()` gives receipt 0 then rejects, and an external Session failure arrives inside async `host.publishing()` before part 0 executes.
- **Observed:** `own` is `[]`, so [writer.ts:288–289](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts#L288) calls `this.#host.fail(rejected.error, own[0]!, own)` with `at === undefined`. `SessionImpl` happens to ignore it because `#failure` is already set (`session.ts:448`), masking the typed-contract violation.

### Finding 4 (Error-boundary misattribution): `#abandon` blames `parts[0]!.index` even after `parts[0]` already resolved

- **Witness (`unexpected_pub_throw`, 20 scenarios):** Batch `[S0 (index 10), S1 (index 20)]` where `S0` publishes and resolves (`done === true`), then `host.publishing()` throws unexpectedly on `S1`.
- **Observed:** [writer.ts:313](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/session/writer.ts#L313) calls `this.#host.fail(error, parts[0]!.index, [])` (`at = 10` instead of `20`), poisoning any intervening no-write job at index `15`. *(Related: on `["H", "S"]` when `H` throws adoption/listener before a rejected `S`, line 289 still passes `rejected.error` to `host.fail()` rather than the earlier `H` error.)*

---

## 4. Upstream status, monorepo scope, and production likelihood

- **Package scope:** These findings live in **`@earendil-works/pi-durable`** (`packages/durable/src/session/writer.ts`). Inside the `earendil-works/pi` monorepo, `@earendil-works/pi-coding-agent` (the CLI coding agent) does **not** depend on `@earendil-works/pi-durable`; consumers of `pi-durable` (such as `@earendil-works/pi-env` and durable runtime applications) are the affected surface.
- **Upstream status (checked 9 Dec 2026, read-only):** `packages/durable/src/session/writer.ts` has not changed upstream since commit `32c71a6d4` (20 Nov 2026), and searching open/closed GitHub issues and PRs on `earendil-works/pi` returned **zero** mentions of these four behaviors. No issue or PR has been opened upstream.
- **Reachability of `[held, stored]` batches:** **High.** Deferred commits are not a niche option — Pi Durable defines `PROGRESS_COMMIT = { persistence: { kind: "deferred" } }` ([src/harness/live.ts:262](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/live.ts#L262)) and emits it every 100 ms during LLM streaming ([generation.ts:306, 795](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/generation.ts#L795)) and tool progress ([tool.ts:379, 995](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/harness/tool.ts#L995)).
- **Realistic trigger & blast radius:**
  - **Finding 1 (realistic during storage outages, modest severity):** Triggered by *any* 0-receipt storage rejection (`SQLITE_BUSY`, disk full, JSONL append/fsync error, IndexedDB failure, remote DB drop) when a streaming progress commit sits ahead of a stored commit. Durable storage on disk is **not** corrupted (the Session is already fatally failing and must reopen); the visible effect is inconsistent teardown behavior (in-memory observers receive the progress update while its promise rejects, and an intervening read-only job before the failing write rejects with `SessionFailed`).
  - **Finding 2 (rare on built-in adapters today, realistic on custom/streaming adapters):** `MemoryStorage`, `SqliteStorage`, `IndexedDBStorage`, and `ChordStore.commitSeries` all invoke `receive()` right before returning; `JsonlStorage` invokes `receive()` before `reclaimSidecars()`, which swallows `{ ok: false }` results rather than throwing. Mainly affects custom/networked adapters that stream per-batch receipts and then fail — leaking a phantom in-memory observer update on a dying Session.
  - **Findings 3 & 4 (very rare / currently latent):** Finding 3 is masked by `SessionImpl.#failure` already being set; Finding 4 requires an unexpected throw inside `host.publishing()` or `host.stored()`.

## 5. Single-bug local worktree validation & mutation gate

Because Findings 1 and 2 have distinct mechanisms and triggers (Finding 1 is an error-attribution bug reproducible on unmodified bundled SQLite; Finding 2 is a publication bug requiring a receipt-then-reject storage adapter), we scoped our local validation worktree strictly to **Finding 1 alone** (branch `fix/durable-writer-deferred-before-reject`, exported as [bug1-fix.patch](bug1-fix.patch); upstream `main` stays untouched at `64dec65b9`):
- **Fix size:** `+8 / -6` lines in `packages/durable/src/session/writer.ts` (checks `rejected !== undefined && index !== undefined` at line 271 so an earlier held commit resolves, and preserves any earlier `stop` boundary at line 289) + 1 focused regression test in `packages/durable/test/session-group-commit.test.ts`.
- **Bundled SQLite repro ([bug1-sqlite-repro.mjs](bug1-sqlite-repro.mjs)):** Reproduces Bug 1 on unmodified `openNodeSqliteStorage` (`main` `64dec65b9`) with zero `Storage` wrappers, and flips cleanly to `PASS` on the Bug 1 worktree.
- **Group-commit test suite:** **`41/41`** tests in `packages/durable/test/session-group-commit.test.ts` pass on the worktree (40 existing including 5 randomized seeds + 1 new Bug 1 regression test); overriding `writer.ts` back to unpatched `64dec65b9` gives **40 passed, 1 failed** (the exact new Bug 1 test).
- **Simulator isolation check:** Drops discrepancies from **104 → 53** (Witness A = `PASS`, `UNDEFINED_FAIL_AT = 0`), while **Witness B (Bug 2)** still publishes `Note(c2) = 99` to `observeDoc` — confirming Bug 1 and Bug 2 are genuinely separate bugs. *(An earlier exploratory 4-bug patch confirmed all 104 discrepancies clear to `0/369` with `44/44` tests passing before being replaced by this single-bug worktree; during that pass we also caught and fixed a double-fault tie-breaker in our own `expectedBySpec` oracle, aligning it with `Writer.tla` and raising the baseline count from 102 to 104.)*
- **Positive verification & 6/6 mutant gate (`mutants.mjs`, 18s):**
  - Liveness (`W6`) and key-gate ordering (`W5`) held **369/369** on shipping `Writer`.
  - All 6 deliberate mutants caught (`M1_W1_publish_after_stop`, `M2_W2_resolve_refused_part`, `M3_W3_resolve_on_adoption_throw`, `M4_W4_ignore_external_failure_in_publishing`, `M5_W5_unregister_after_publish`, `M6_W6_strand_gate_on_abandon`).

## 6. Lab-log takeaway

Pi Durable’s existing `session-group-commit.test.ts` is 1,017 lines long (including a randomized test), yet it missed the **cross-product of two orthogonal features (`DEFERRED` held edits × `commit()` rejection)** and **async error-boundary attribution**. Combining a 170-line independent TLA+ model with an exhaustive fault-injecting simulator over Pi’s existing `WriterHost` seam surfaced both bugs in under an hour without modifying upstream Pi.

[Home](../../README.md) · [Active plan](../../02-approach/plan.md) · [Methodology](../../02-approach/methodology.md)
