# Experiments

Each folder is a self-contained, reproducible experiment against an unmodified checkout of [`earendil-works/pi`](https://github.com/earendil-works/pi/tree/64dec65b9a2d38208a614a448ea8adebb03e4ca9) (`main` at `64dec65b9`; defaults to sibling `../pi` or `PI_ROOT=/path/to/pi`).

| Folder | Subject | Approaches tested | Verdict |
| --- | --- | --- | --- |
| [00-signals-lemmascript/](00-signals-lemmascript/README.md) | `src/signals.ts` vs. LemmaScript 0.6.x + Z3 wake check | #2 (in-place TS translation) | Even Pi’s purest file sits outside LemmaScript 0.6.x; Z3 check passed in ms. |
| [01-writer-group-commit/](01-writer-group-commit/README.md) | `src/session/writer.ts`: TLA+/TLC + 369 fault cases + SQLite repro + Bug 1 patch | #1 (independent model + fault sim) | Found 4 real bugs (2 public API); Bug 1 reproduced on bundled SQLite and isolated in a clean single-bug patch. |
| [02-writer-verified-core/](02-writer-verified-core/README.md) | Dafny-verified sans-IO `WriterCore.dfy` compiled to JS behind real `WriterHost` | #3 & #4 (proved core + fault-tested shell) | 34 verified (unbounded `N >= 1`), 0/369 discrepancies, 40/40 Pi tests pass, 7/7 core mutants rejected, 4/4 shell mutants escaped Dafny and caught by tests. |
| [03-jsonl-crash-recovery/](03-jsonl-crash-recovery/README.md) | `src/storage/jsonl/storage.ts`: two-tier POSIX TLA+/TLC + 555 power-loss crash images + 7-mutant gate | #1 (independent model + POSIX power-loss sim) | 0 core crash bugs across 555 `fsync: true` images & 1,320 TLC states (7/7 mutants caught incl. `#12683`; 24 power-loss fails on `fsync: false`); 1 low-severity `readOnly` torn-tail equal-size race reproduced on real `NodeExecutionEnv`. |
| [04-scheduler-ownership-recovery/](04-scheduler-ownership-recovery/README.md) | `src/harness/scheduler.ts`: TLA+/TLC safety+liveness + 9 campaigns + 40-seed fuzzer + 7-mutant gate | #1 (independent model + differential fuzzing) | 0 core safety/index/cycle/leak bugs across 3,749 TLC states & 40 fuzz seeds (7/7 mutants caught); **3 real `wake()` host-liveness bugs (`S1`–`S3`)** reproduced on unmodified bundled SQLite. |

[Home](../README.md) · [Active plan](../02-approach/plan.md) · [Methodology](../02-approach/methodology.md)
