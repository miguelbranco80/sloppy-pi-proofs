# `sloppy-pi-proofs` — Verification-Oriented Systems Engineering on Pi Durable

> **AI authorship notice:** The essay, reports, formal models, Dafny proofs, fault simulators, and reproduction scripts in this repository were written and executed over a single afternoon (a few hours) by AI coding agents under human direction (Miguel Branco). All experiments were run locally against an unmodified checkout of [`earendil-works/pi`](https://github.com/earendil-works/pi/tree/64dec65b9a2d38208a614a448ea8adebb03e4ca9) (`packages/durable`, `main` at `64dec65b9`) and can be re-run independently with `PI_ROOT=/path/to/pi`.

**Start here:** [ESSAY.md](ESSAY.md) — standalone technical synthesis of the methodology, all five stages, trust boundaries, and references.

**Question:** How do coding agents change verification-oriented systems engineering?  
**Exemplar:** Marc Brooker’s `lease-client` ([Part I](https://www.brooker.co.za/blog/2026/11/30/correctness.html) + [Part II](https://www.brooker.co.za/blog/2026/12/08/incorrectness.html)).  
**Case study:** `@earendil-works/pi-durable` (`packages/durable` in [`earendil-works/pi`](https://github.com/earendil-works/pi/tree/64dec65b9a2d38208a614a448ea8adebb03e4ca9), pinned at `64dec65b9`).

## Folder map

```text
ESSAY.md           Standalone synthesis of methodology, all five stages, and conclusions
01-references/     Literature synthesis and Brooker Part I/II analysis (2 files)
02-approach/       Verification approaches, 14-target inventory, and active plan (3 files)
03-experiments/    Runnable TLA+ models, Dafny proofs, fault/crash simulators, and reports
archive/           Earlier superseded proposals, decision log, and parked notes
tools/             Local verification binaries (tla2tools.jar, dafny 4.11.0; gitignored)
```

### 1. References — [`01-references/`](01-references/brooker.md)
- [Brooker’s workflow & Part II post-mortem](01-references/brooker.md) — Part I (`lease-client`, Nov 30) and Part II (*What Went Wrong*, Dec 8: 35 post-launch liveness, async cancellation, integration, and `fork()` bugs).
- [Literature and tool guide](01-references/literature-and-tools.md) — PDD Kit, MongoDB conformance checking, Durable Functions, LemmaScript/`pi-lemmascript`, Vero, VerifyThisBench, and where TLA+/Lean/Veil/Dafny/Scala/ZIO fit.

### 2. Approach — [`02-approach/`](02-approach/methodology.md)
- [Methodology](02-approach/methodology.md) — The 4 verification approaches (conformance/sim, brownfield translation, clean-room verified core, design-for-verification), trust boundaries, anti-cheating/mutant gates, and what we measure.
- [Pi Durable targets](02-approach/pi-durable-targets.md) — 14-candidate inventory explaining why **`Writer` / Group Commit** (`src/session/writer.ts`) ranks #1 and **`JsonlStorage`** (`src/storage/jsonl/storage.ts`) ranks #2.
- [Active plan](02-approach/plan.md) — Short, current roadmap from Stage 0 through Stage 4.

### 3. Experiments — [`03-experiments/`](03-experiments/README.md)
- **[00 · Signals vs. LemmaScript (`src/signals.ts`)](03-experiments/00-signals-lemmascript/report.md)** — **Done.** Construct audit confirmed even Pi’s purest file falls outside LemmaScript 0.6.x (`Object.hasOwn`, dynamic indexing, computed keys, spreads, `WeakMap`); Z3 control verified abstracted wake priority in milliseconds.
- **[01 · Writer / Group Commit (`src/session/writer.ts`)](03-experiments/01-writer-group-commit/report.md)** — **Stage 1–2 done.**
  - **TLC model check (`Writer.tla`):** 208 distinct states (`HSH`) and 226 (`SHS`), 0 errors on all 6 safety invariants + temporal liveness `<>(phase = "DONE")`.
  - **Fault simulator (369 exhaustive scenarios on shipping `Writer`):** 369/369 passed liveness and key-gate ordering; **6/6 mutants caught**; **4 concrete discrepancies found** against Pi’s own spec, including **2 public-API bugs reproduced end-to-end on real `SessionImpl` + `MemoryStorage`** (and reproduced as 3-step and 4-step TLC counterexamples in `WriterPiActual.tla`).
  - **Single-bug local worktree validation ([bug1-fix.patch](03-experiments/01-writer-group-commit/bug1-fix.patch) · [SQLite repro](03-experiments/01-writer-group-commit/bug1-sqlite-repro.mjs)):** Minimal `+8 / -6` line Bug 1 fix in an isolated worktree fixes the unmodified bundled `openNodeSqliteStorage` repro and passes **41/41** tests in `session-group-commit.test.ts` (`40/41` unpatched), while leaving Bug 2 cleanly separate.
- **[02 · Verified `Writer` Core in Dafny → JS](03-experiments/02-writer-verified-core/report.md)** — **Stage 3A done.**
  - **Unbounded proofs (`WriterCore.dfy`, `N >= 1`):** **34 verified, 0 errors** (~2.7s), **0 `dafny audit` findings**, **7/7 proof mutants rejected** by Dafny (including re-introducing Bugs 1–4).
  - **Compiled JS behind Pi’s real `WriterHost` (`verified-writer.mjs`):** **0/369 discrepancies** (0.04s), bundled SQLite Bug 1 & Bug 2 checks pass, and **40/40 upstream tests** in Pi’s real `session-group-commit.test.ts` pass.
  - **Brooker Part II shell check & maintenance:** **4/4 async-shell mutants** escaped Dafny untouched and were caught by simulator/integration tests; refactor re-verified in **2.71s (0 proof changes)** and synthetic contract tightening caught stale code in **2.88s** + repaired in **3.59s (4 lines)**.
- **[03 · `JsonlStorage` Crash-Consistency & Durability (`src/storage/jsonl/storage.ts`)](03-experiments/03-jsonl-crash-recovery/report.md)** — **Stage 4A done.**
  - **TLC two-tier POSIX model (`JsonlRecovery.tla`):** 1,320 states generated (`580` distinct, depth `21`, **0 errors** on `Inv_J1`, `Inv_J2`, `Inv_J5`); **2/2 protocol mutants caught** (State 17 for historical `#12683`, State 14 for skipped authorizing `flushFile(main)`).
  - **Deterministic power-loss `FileSystem` simulator (`jsonl-crash-sim.mjs`):** **0/555** crash-consistency failures on `fsync: true` (writable + read-only reopen, double-crash chains, multi-batch refusal, schema v2 base reclaim, `document.copy`, nested dirs), **7/7 crash-window mutants caught** (`0` false positives on unmodified control copy), and **24 power-loss failures** on the `fsync: false` contrast run (`0` process-crash failures).
  - **Edge-case finding ([NodeExecutionEnv repro](03-experiments/03-jsonl-crash-recovery/readonly-equal-size-repro.mjs)):** Reproduced **1 low-severity `readOnly: true` race** where truncating a torn `main.jsonl` tail plus committing an equal-byte-length reclaiming marker causes `mainChanged()` to return `false` and throw a false `JsonlCorruptionError` (`mainReads = 1`) on a healthy store.
- **[04 · `TaskScheduler` Ownership, Recovery & Host-Liveness (`src/harness/scheduler.ts`)](03-experiments/04-scheduler-ownership-recovery/report.md)** — **Stage 4B done.**
  - **TLC safety + temporal liveness (`SchedulerOwnership.tla`):** 2,076 states (`826` distinct) foreground + 1,673 states (`575` distinct) background, **0 errors**; **2/2 protocol mutants caught** (State 7 reopen deadlock; State 3 abort overwriting held outcome).
  - **Adversarial simulator + 40-seed fuzzer (`scheduler-sim.mjs`):** **0 core safety, ownership-index, wait-cycle, or memory-leak failures** across 9 campaigns + 40 randomized crash-reopen fuzz seeds; **7/7 core scheduler mutants caught** (`0` core false positives on unmodified control copy).
  - **3 real `wake()` host-liveness bugs ([bundled SQLite repro](03-experiments/04-scheduler-ownership-recovery/wake-liveness-repro.mjs)):** `wake()` / `onWake` report `{ active: false }` after `open()` for `abandonOnRestart` parked tasks (`S1` / `S1b`) and `restartLimit`-exceeded tasks with missing definitions (`S2`), and `{ active: true }` before `resume()` for tasks whose newer definition lacks `migrate()` (`S3`).

### Prerequisites & quick re-run commands

- **Pi checkout:** Clone [`earendil-works/pi`](https://github.com/earendil-works/pi) at `64dec65b9a2d38208a614a448ea8adebb03e4ca9` either as a sibling directory (`../pi`) or pass `PI_ROOT=/path/to/pi` (zero `npm install` needed; scripts run directly on Node 24+ using built-in TypeScript stripping and `node:sqlite`).
- **Verification tools (gitignored in `tools/`):**
  - **TLA+ / TLC:** Java 17+ and `tools/tla2tools.jar` (or set `TLC_JAR=/path/to/tla2tools.jar`).
  - **Dafny 4.11+:** `tools/dafny/dafny` (or set `DAFNY_BIN=/path/to/dafny`).
  - **Z3** (Experiment 00 only): `z3` on `PATH`.

```sh
03-experiments/01-writer-group-commit/run-tlc.sh
node 03-experiments/01-writer-group-commit/bug1-sqlite-repro.mjs
node 03-experiments/01-writer-group-commit/writer-sim.mjs
node 03-experiments/01-writer-group-commit/mutants.mjs
03-experiments/02-writer-verified-core/run-all.sh
03-experiments/03-jsonl-crash-recovery/run-all.sh
03-experiments/04-scheduler-ownership-recovery/run-all.sh
z3 03-experiments/00-signals-lemmascript/signals-wake.smt2
```

*(Everything historical or parked for later waves lives in [`archive/`](archive/context-and-decisions.md): decision history, prior OpenClaw/Pi pilots, deferred documents, parent–child completion notes, and superseded 8 Dec plans.)*
