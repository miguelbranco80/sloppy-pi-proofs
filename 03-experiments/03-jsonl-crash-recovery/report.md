# Experiment 03 · `JsonlStorage` Crash-Consistency & Durability Study (Stage 4A)

**Date:** 9 December 2026  
**Target:** [`packages/durable/src/storage/jsonl/storage.ts`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/storage/jsonl/storage.ts) (1,023 lines, pinned at `64dec65b9`)  
**Normative contract:** [`packages/durable/docs/spec.md §11.3`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L7078)  
**Verdict:** **0 core crash-consistency bugs found** across **555 adversarial power-loss / torn-write crash images** (`fsync: true`) and **1,320 TLC model states** (`580` distinct, depth `21`), with **7/7 crash-window mutants caught** (including Pi’s historical bug `#12683`) and **24 power-loss failures** on the `fsync: false` contrast run. One **low-severity, deterministic edge-case bug** was found and reproduced on Pi’s real `NodeExecutionEnv`: a `readOnly: true` open racing a writable recovery that truncates a torn `main.jsonl` tail and commits an equal-byte-length reclaiming marker throws a false `JsonlCorruptionError` (`mainReads = 1`, no retry).

---

## 1. Why study `JsonlStorage` after `Writer`

Stages 1–3 (`Writer`) modeled in-memory group commit and async publication ordering. `JsonlStorage` is the **next layer down** — the on-disk durability boundary where Pi Durable translates logical `StorageWrite` batches into POSIX file appends, `fsync` barriers, `.reclaim` renames, and crash recovery behind an injected [`FileSystem`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/env/index.ts#L1) interface.

Three properties make it an ideal second Marc Brooker–style case study:

1. **Consequential protocol with real history:** `JsonlStorage` already fixed a subtle directory-durability bug (`#12683`: after a `.reclaim` rename, appending a later delta to the new inode without re-flushing the parent directory could let `main.jsonl` overtake the rename on power loss).
2. **Clean dependency-injection seam:** Every file operation (`appendFile`, `writeFile`, `truncateFile`, `flushFile`, `flushDir`, `renameFile`, `remove`, `readBinaryFile`, `listDir`, `fileInfo`) goes through `FileSystem`, allowing an exact deterministic two-tier (volatile page cache vs. durable disk platter) crash simulator without monkey-patching Node or modifying upstream `pi`.
3. **High-signal negative/positive test of our methodology:** Unlike `Writer` (which yielded 4 bugs), a genuinely hardened storage engine tests whether our methodology reports a clean, well-bounded **positive assurance result** when the core protocol holds — while still surfacing subtle edge-case assumptions.

---

## 2. Independent specification (`J1`–`J5`)

Derived directly from [`docs/spec.md §11.3`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L7078):

| ID | Contract promise | Checked by |
| --- | --- | --- |
| **J1** | **No crash corruption (`fsync: true`):** Under any power loss or out-of-order OS writeback (including torn final appends, leftover `.reclaim` files, and crashes mid-reclamation), reopening never fails with `JsonlCorruptionError`. | TLC (`Inv_J1`) + 555 crash images |
| **J2** | **Valid prefix recovery:** Reopening recovers an exact committed prefix (`0..N`) matching `MemoryStorage` across conversations, current-only & rewindable documents, tasks, and entries. Unconfirmed tail commits may disappear (since ordinary commits do not flush `main.jsonl`), but partial/corrupt states never appear. | TLC (`Inv_J2`) + 555 crash images |
| **J3** | **Post-recovery durability:** Writing new commits after crash recovery (including reusing an unconfirmed sequence number on the same sidecar after `recover()` truncates its unconfirmed tail) survives subsequent crashes cleanly. | Simulator double-crash + Case E (`107` images) |
| **J4** | **Error isolation:** Append/flush failures during `append()` poison the open handle (`JsonlStoragePoisonedError`) before waiting reads observe uncommitted memory; failures during `reclaimSidecars()` leave committed data published and defer reclamation; reopening always recovers cleanly. | Simulator section D (`9` injected `FileError` points) |
| **J5** | **Concurrent `readOnly: true` viewer safety:** Opening `readOnly: true` while a writer commits and reclaims sidecars writes nothing and either returns a valid committed prefix or retries transparently when `main.jsonl` advances — never throwing false `JsonlCorruptionError` on a healthy store. | TLC (`Inv_J5`) + `44` concurrent races (**Finding 1** on torn-tail equal-size race) |

---

## 3. Layer 1 — TLA+/TLC two-tier POSIX crash model

[`JsonlRecovery.tla`](JsonlRecovery.tla) models a two-tier POSIX filesystem (`vDir`/`dDir` directory entries mapping `"main"`, `"doc"`, `"reclaim"` to inode IDs, and `vData`/`dData` volatile vs. durable inode byte streams) plus arbitrary background OS dirty writeback (`OSFlushInode`, `OSFlushDirEntry`), power loss at any step (`PowerLossAndRecover`), and a concurrent `readOnly` viewer racing a live writer across the hardest 3-commit sequence:

- `seq 1`: create current-only document (`base1` on inode 2)
- `seq 2`: base checkpoint (`base2` on inode 2) → flush `main.jsonl` → write `.reclaim` (inode 3) → flush `.reclaim` → atomic `rename(.reclaim -> doc)`
- `seq 3`: append `delta3` to the renamed inode 3 → flush inode 3 → conditionally `flushDir` (governed by `durableSidecars`) → append `marker3` to `main.jsonl`

| TLC configuration | Result | States / depth | What it establishes |
| --- | --- | --- | --- |
| [`JsonlRecovery.cfg`](JsonlRecovery.cfg) (real `fsync: true` protocol) | **PASS** (0 errors) | 1,320 generated / 580 distinct / depth 21 (<1s) | `Inv_J1`, `Inv_J2`, `Inv_J5` hold across every OS writeback interleaving and power-loss instant |
| [`JsonlRecovery_MutantClearDurable.cfg`](JsonlRecovery_MutantClearDurable.cfg) (`ClearDurableOnReclaim = FALSE`, historical `#12683`) | **CAUGHT** (`Inv_J1` violated) | Counterexample at **State 17** (95 distinct) | After rename, `seq 3` skips `flushDir`; `OSFlushInode(main)` lands `<<1, 2, 3>>` while `dDir[doc]` still points to inode 2 (`<<1, 2>>`), losing `seq 3` |
| [`JsonlRecovery_MutantFlushMain.cfg`](JsonlRecovery_MutantFlushMain.cfg) (`FlushMainBeforeReclaim = FALSE`) | **CAUGHT** (`Inv_J1` violated) | Counterexample at **State 14** | `OSFlushDirEntry("doc")` lands rename to inode 3 (`<<2>>`) while `dData[main]` only has `<<1>>`, losing `seq 1` |

---

## 4. Layer 2 — Deterministic `PowerLossFileSystem` crash simulator

[`jsonl-crash-sim.mjs`](jsonl-crash-sim.mjs) implements Pi’s `FileSystem` interface with explicit volatile page cache (`vDirs`, `vInodes`) vs. durable platter (`dDirs`, `dInodes`). At every mutating syscall checkpoint it synthesizes up to 6 adversarial crash images:

1. `pure_durable` — all unflushed file bytes and directory mutations vanish.
2. `process_crash_volatile` — OS stays up (page cache survives), process dies abruptly.
3. `adv_main_flushed_early` — OS writes back `main.jsonl` (and directory path) ahead of unflushed sidecars / directory renames.
4. `adv_torn_main_durable_sidecars` / `adv_torn_main_volatile` — power loss splits the final `main.jsonl` append mid-line (including mid-UTF-8 `"🚀"`).
5. `adv_dir_flushed_early` — OS flushes dirty directory renames/removals while unflushed file contents (e.g., `main.jsonl` or `.reclaim` bytes) remain at their prior durable state.
6. `adv_torn_sidecar` — power loss splits a dirty sidecar append mid-line.

### Results on unmodified shipping `JsonlStorage` (`64dec65b9`)

| Suite section | Checks / images | Failures | Notes |
| --- | ---: | ---: | --- |
| **Main 6-commit workload** (current-only + rewindable docs, live→terminal task, multi-batch `commit([b1, b2, b3])` with base+reclaim+delta, retirements, multibyte UTF-8 `"🚀"`) | `45` checkpoints → **`200`** crash images (writable + read-only reopen + double-crash) | **0** | Every reopened image matches an exact `MemoryStorage` committed prefix `0..N` |
| **Concurrent `readOnly: true` races** (mid-op snapshots at every writer syscall + explicit split-read base-reclaim race) | **`42`** checks | **0** | Split-read reclaim race retries via `mainChanged()` cleanly |
| **Syscall `FileError` injection** (`appendFile`/`flushFile`/`flushDir` on sidecars & `main.jsonl`, plus `.reclaim` `writeFile`/`flushFile`/`renameFile` & `remove`) | **`9`** injections | **0** | `4/4` append/flush faults poison (`JsonlStoragePoisonedError`); `5/5` reclaim faults defer without throwing; `9/9` reopen cleanly |
| **Case E** (double power loss after unflushed `recover()` truncations of durable torn `main.jsonl` + durable unconfirmed sidecar tail, incl. immediate same-`seq 2` reuse with new value) | **`107`** crash images | **0** | Confirms omitting `flushFile` after `recover()`’s `truncateFile` is safe under our two-tier inode model because any subsequent commit to that sidecar flushes it before `main.jsonl` |
| **Case F** (multi-batch `[base+reclaim, delta, REFUSED]` + torn `main.jsonl` cutting mid-batch) | **`31`** crash images | **0** | Receipts `(0, 2), (1, 3)` stand; torn batch recovers exact shorter prefix |
| **Case G** (schema `version: 2` base reclamation testing `storage.ts:834` `version: 1` placeholder, `document.copy` fork, session-scoped doc, single-commit create+retire) | **`160`** crash images | **0** | `version: 2` base reclamation and `document.copy` recover identically to `MemoryStorage` |
| **Case H** (nested missing directory `/a/b/store` creation with `missingDirectories` + parent `flushDir`) | **`57`** crash images | **0** | Every open/commit crash image reopens cleanly |
| **Case I** (`readOnly` edge races: I1 split-read retire race; I2 torn-tail truncate + equal-byte-size commit race) | **`2`** checks | **0** on I1; **1 finding** on I2 | **Finding 1** (detailed in §6 below) |
| **Case J (`fsync: false` contrast)** — exact same 6-commit workload with `fsync: false` | **`110`** crash images | `0` process-crash; **`24` power-loss** | Confirms [`spec.md §11.3`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L7087): `fsync: false` survives process crashes but corrupts under power-loss reordering — and independently validates our crash generator |

Total `fsync: true` adversarial crash images checked: **`555`** (`200 + 107 + 31 + 160 + 57`) — **0 crash-consistency failures**.

---

## 5. Layer 3 — Control + 7-mutant crash-window gate

[`jsonl-mutants.mjs`](jsonl-mutants.mjs) copies `packages/durable/src/storage/jsonl/storage.ts` into a temporary directory (never touching `PI_ROOT`), verifies an unmodified control copy produces **0 discrepancies**, and then plants 7 single-line crash-window, recovery, and concurrency mutations:

| Mutant | Single-line mutation in `storage.ts` | Status | Caught by |
| --- | --- | --- | --- |
| `CONTROL_unmodified_copy` | None (zero-false-positive sanity check) | **PASS** | `0` discrepancies |
| `JM1_skip_sidecar_flushFile` | Skip `flushFile(sidecar.path)` in `append()` (L412) | **CAUGHT** | `218` discrepancies (`adv_main_flushed_early` across main, Cases E/F/G/H + `errorInj`) |
| `JM2_skip_flushDir_on_new_sidecar` | Skip `flushDir(this.directory)` in `append()` (L417) | **CAUGHT** | `176` discrepancies (`adv_main_flushed_early` across main, Cases E/F/G/H + `errorInj`) |
| `JM3_forget_durableSidecars_delete_on_reclaim` | Omit `durableSidecars.delete(file)` in `replaceSidecar()` (L640, **historical bug `#12683`**) | **CAUGHT** | `19` discrepancies (`writable=9, readOnly=9` on `adv_main_flushed_early` at **seq 4** + `errorInj=1`) |
| `JM4_skip_flushFile_main_before_reclaim` | Skip `flushFile(this.mainPath)` before reclaim (L630) | **CAUGHT** | `2` discrepancies (`caseE=1` on `adv_dir_flushed_early` losing `seq 1` + `errorInj=1`) |
| `JM5_skip_flushFile_reclaim_temp` | Skip `flushFile(temporaryPath)` before rename (L650) | **CAUGHT** | `39` discrepancies (`adv_dir_flushed_early` across main, Cases E/F/G + `errorInj`) |
| `JM6_skip_unconfirmed_tail_truncation` | Skip `truncateFile(parsed.path, unconfirmedAt)` in `recover()` (L867) | **CAUGHT** | `36` discrepancies (`caseE=36`: `Confirmed record follows an unconfirmed tail`) |
| `JM7_skip_readOnly_mainChanged_retry` | Disable `mainChanged()` retry check in `open()` (L327) | **CAUGHT** | `2` discrepancies (`concurrentRo=1` split-read reclaim race, `caseI=1` retire race) |

**Result: 7/7 crash-window mutants caught, 0 false positives on the control copy.** Notice how **Case E** specifically caught `JM4` and `JM6` — without the double-crash-after-durable-`main` extension, `JM4` and `JM6` would have slipped past the basic workload.

---

## 6. Finding 1 (low-severity edge case): `readOnly` `mainChanged()` byte-size collision after torn-tail truncation

**Code locations:** [`storage.ts:323-331`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/storage/jsonl/storage.ts#L323-L331), [`storage.ts:665-666`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/storage/jsonl/storage.ts#L665-L666), [`storage.ts:961`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/storage/jsonl/storage.ts#L961), [`storage.ts:969-972`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/storage/jsonl/storage.ts#L969-L972).

**Mechanism:** `mainChanged()` assumes `main.jsonl` grows monotonically, so comparing `fileInfo(this.mainPath).size !== this.mainSize` detects any intervening commit. However, `readLines()` records `this.mainSize = bytes.length` **including any torn final line**, and a writable `open()` truncates torn final lines (`storage.ts:939`). Therefore:

1. A crashed writer leaves `main.jsonl` with `[marker1 (S_clean), TORN_TAIL (L bytes)]` (`size = S_clean + L`).
2. A `readOnly: true` viewer reads `main.jsonl`, records `this.mainSize = S_clean + L`, skips the torn tail, and prepares to read `doc-10.jsonl`.
3. Before the viewer reads `doc-10.jsonl`, a writable `JsonlStorage.open()` recovers the directory (truncating `main.jsonl` down to `S_clean`) and commits `seq 2` (a base checkpoint or retirement that reclaims `doc-10.jsonl`), appending a marker whose serialized length happens to be **`L` bytes** — restoring `main.jsonl`’s size to `S_clean + L === this.mainSize`.
4. The viewer reads the reclaimed `doc-10.jsonl`, throws `JsonlCorruptionError: Missing confirmed sidecar record doc-10.jsonl at sequence 1`, calls `mainChanged()` → `false`, and aborts on attempt 1 without retrying — even though an immediate fresh `readOnly: true` open succeeds cleanly.

**Standalone reproduction on real OS filesystem (`NodeExecutionEnv`):** [`readonly-equal-size-repro.mjs`](readonly-equal-size-repro.mjs) reproduces this deterministically on a real temp directory using Pi’s `NodeExecutionEnv` subclass (`RacingEnv`, matching [`test/jsonl-storage.test.ts:1492`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/test/jsonl-storage.test.ts#L1492)).

**Honest severity assessment:** **Low.** Triggering it in production requires a `readOnly` open racing a writable recovery of a torn `main.jsonl` where the next reclaiming marker hits the exact truncated byte length `L`. We do **not** treat this as a high-severity bug or upstream blocker; rather, it illustrates how formal invariant checking exposes implicit monotonicity assumptions (`size` is only monotonic while a file is strictly append-only).

---

## 7. Explicit remaining assumptions (what is NOT proved or tested)

Following Marc Brooker’s discipline of listing what lies outside the verification boundary:

| Layer / Assumption | Checked here? | Notes |
| --- | --- | --- |
| **OS / disk `fsync` & `F_FULLFSYNC` honesty** | Assumed | `PowerLossFileSystem` assumes `flushFile` / `flushDir` genuinely persist dirty bytes/directory entries to non-volatile storage before returning. On macOS APFS, Node’s `fsync` vs. `F_FULLFSYNC` and drive volatile write caches sit in the OS/hardware TCB. |
| **Atomic same-directory `renameFile` & `data=ordered` semantics** | Assumed | Our model treats `renameFile` as atomic and assumes partial appends do not corrupt bytes *before* the appended offset. One subtle OS nuance: `recover()` calls `truncateFile()` without a following `flushFile()` (`storage.ts:867, 939`). Under whole-inode flush semantics (our model) that is safe, because sidecars are flushed before `main.jsonl`; on a real filesystem where an unflushed `truncateFile("main.jsonl")` is followed by an in-place overwrite of previously allocated blocks within the old `i_size`, out-of-order sector writeback could theoretically splice old torn bytes with a later newline. |
| **Single-writer exclusion** | Assumed | Per [`spec.md §11.2`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L7040), at most one writable `JsonlStorage` opens a directory at a time; concurrent writable opens are out of contract. |
| **`readOnly` bounded retries (`READ_ONLY_OPEN_ATTEMPTS = 5`)** | Documented | Under continuous heavy write+reclaim traffic, a `readOnly` open can legitimately exhaust its 5 retries; this is a documented liveness boundary, not a safety bug. |
| **Bounded TLA+ model & finite simulator workload** | Bounded | `JsonlRecovery.tla` checks a 3-commit sequence on 1 document; `jsonl-crash-sim.mjs` checks 555 crash images across rich workloads. Unlike Stage 3A (`WriterCore.dfy`), we did not write an unbounded Dafny/Lean inductive proof for `JsonlStorage` — because the core protocol held with 0 bugs and the hard boundary is OS/POSIX semantics rather than unbounded combinatorics. |

---

## 8. Comparison with Stages 1–3 (`Writer`) & cost accounting

- **Why `Writer` yielded 4 real bugs while `JsonlStorage` yielded 0 crash-consistency bugs (+1 narrow `readOnly` edge case):**
  - `Writer` coordinates interleaved async macrotask hops, deferred-vs-stored admission partitions, and three distinct error sources (`refused`, `commit()` rejection after partial receipts, external `SessionFailed`) — an error-matrix explosion that hand-written tests easily miss.
  - `JsonlStorage` has a crisp single-writer syscall pipeline behind `FileSystem`, already passed through a real crash-bug post-mortem (`#12683`), and ships with a 1,512-line targeted failure-injection test suite ([`test/jsonl-storage.test.ts`](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/test/jsonl-storage.test.ts)).
- **Re-run cost:** `./run-all.sh` executes all 3 TLC runs, 555 `fsync: true` crash images, 44 `readOnly` races, 9 error injections, 110 `fsync: false` contrast images, the control copy + 7 crash-window mutants, and the real `NodeExecutionEnv` repro in **~2.7 seconds**.

## Re-run

```sh
./03-experiments/03-jsonl-crash-recovery/run-all.sh
```

[Folder README](README.md) · [All experiments](../README.md) · [Active plan](../../02-approach/plan.md) · [Home](../../README.md)
