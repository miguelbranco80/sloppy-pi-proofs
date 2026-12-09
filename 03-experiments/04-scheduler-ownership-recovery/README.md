# 04 · `TaskScheduler` Ownership, Recovery & Host-Liveness Study

**Question:** Does Pi Durable’s largest, highest-churn state machine (`src/harness/scheduler.ts`, 3,401 lines, 16 historical fixes) preserve parent–child completion holds, lazy ownership indexes, wait-cycle acyclicity, crash/reopen recovery, and `wake()` host liveness?  
**Verdict:** **0 core safety, ownership-index, wait-cycle, or memory-leak bugs found** across **3,749 TLC states** (`2/2` protocol mutants caught), **9 adversarial campaigns + 40 randomized crash-reopen fuzz seeds**, and **7/7 core scheduler mutants caught**. Found **3 real host-liveness bugs in `wake()` / `#runsNow()`** (`S1` ignoring `#abandoned`, `S2` skipping `restartLimit` on missing definitions, `S3` missing-`migrate` pre-`resume()` mismatch), all reproduced on Pi’s unmodified bundled SQLite (`openNodeSqliteStorage`).

## Files
- [report.md](report.md) — Full Stage 4B report: TLC model, 9-campaign simulator & 40-seed fuzzer, 7-mutant gate, and 3 real `wake()` host-liveness bugs on SQLite.
- [SchedulerOwnership.tla](SchedulerOwnership.tla) · [SchedulerOwnership.cfg](SchedulerOwnership.cfg) · [run-tlc.sh](run-tlc.sh) — Safety + temporal liveness TLA+ spec (foreground, background, and 2 protocol mutants).
- [scheduler-sim.mjs](scheduler-sim.mjs) · [pi-full-loader.mjs](pi-full-loader.mjs) — 9 adversarial campaigns + 40-seed crash-reopen fuzzer against an independent brute-force `Storage` oracle.
- [scheduler-mutants.mjs](scheduler-mutants.mjs) — Control copy (`0` core failures) + 7-mutant `TaskScheduler` gate (`7/7` caught).
- [wake-liveness-repro.mjs](wake-liveness-repro.mjs) — Zero-mock bundled SQLite repro of Bugs S1, S1b, S2, and S3.
- [run-all.sh](run-all.sh) — Runs TLC, simulator + fuzzer, 7-mutant gate, and SQLite repro end to end.

## Re-run
```sh
./03-experiments/04-scheduler-ownership-recovery/run-all.sh
```

[All experiments](../README.md) · [Home](../../README.md)
