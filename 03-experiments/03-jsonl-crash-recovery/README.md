# 03 · `JsonlStorage` Crash-Consistency & Durability Study

**Question:** Does Pi Durable’s on-disk JSONL persistence layer (`src/storage/jsonl/storage.ts`, 1,023 lines behind `FileSystem`) survive arbitrary power loss, out-of-order OS writeback, torn writes, double crashes, and concurrent `readOnly` opens under `fsync: true`?  
**Verdict:** **0 core crash-consistency bugs found** across **1,320 TLC states** (`580` distinct, depth `21`, 2/2 protocol mutants caught) and **555 adversarial power-loss / torn-write crash images** (`7/7` crash-window mutants caught including historical `#12683`; `24` power-loss failures on `fsync: false` contrast). Found **1 low-severity edge-case bug** in `readOnly: true` (`mainChanged()` byte-size collision after torn-tail truncation, reproduced on real `NodeExecutionEnv`).

## Files
- [report.md](report.md) — Full Stage 4A findings, TLC model, 555-image crash simulator, 7-mutant gate, `readOnly` edge-case finding, and explicit POSIX assumptions.
- [JsonlRecovery.tla](JsonlRecovery.tla) · [JsonlRecovery.cfg](JsonlRecovery.cfg) · [run-tlc.sh](run-tlc.sh) — Two-tier POSIX TLA+ spec + 2 mutant `.cfg`s (`#12683` and skipped authorizing `flushFile`).
- [jsonl-crash-sim.mjs](jsonl-crash-sim.mjs) — Deterministic `PowerLossFileSystem` driving real shipping `JsonlStorage` (555 `fsync: true` crash images, 44 `readOnly` races, 9 `FileError` injections, 110 `fsync: false` contrast images).
- [jsonl-mutants.mjs](jsonl-mutants.mjs) — Control copy (`0` discrepancies) + 7-mutant crash-window gate (`7/7` caught).
- [readonly-equal-size-repro.mjs](readonly-equal-size-repro.mjs) — Standalone repro of the `readOnly` torn-tail equal-size race on Pi’s real `NodeExecutionEnv`.
- [run-all.sh](run-all.sh) — Runs TLC, crash simulator, 7-mutant gate, and `NodeExecutionEnv` repro end to end (~2.7s).

## Re-run
```sh
./03-experiments/03-jsonl-crash-recovery/run-all.sh
```

[All experiments](../README.md) · [Home](../../README.md)
