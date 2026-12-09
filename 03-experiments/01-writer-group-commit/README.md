# 01 · `Writer` / Group Commit: TLC + Fault Simulator

**Question:** Does shipping `packages/durable/src/session/writer.ts` satisfy Pi’s own `spec.md §10.1` and `group-commit.md` under faults and async yields (Approach #1)?  
**Verdict:** Found **4 real bugs** (2 public-API bugs on deferred × rejected batches, 2 internal `WriterHost` bugs). Bug 1 reproduces directly on unmodified bundled SQLite (`openNodeSqliteStorage`) and is isolated in a single-bug patch.

## Files
- [report.md](report.md) — Full findings, TLC counterexamples, upstream status, production likelihood, and validation results.
- [Writer.tla](Writer.tla) · [Writer.cfg](Writer.cfg) · [Writer_SHS.cfg](Writer_SHS.cfg) — Independent TLA+ spec (208 / 226 distinct states, 0 errors on safety + liveness).
- [WriterPiActual.tla](WriterPiActual.tla) · [WriterPiActual_HS.cfg](WriterPiActual_HS.cfg) · [WriterPiActual_SH.cfg](WriterPiActual_SH.cfg) — Faithful model of shipping `writer.ts` producing 3-step and 4-step TLC counterexamples for Bugs 1 & 2.
- [run-tlc.sh](run-tlc.sh) — Runs all 4 TLC checks in ~2s.
- [writer-sim.mjs](writer-sim.mjs) · [pi-loader.mjs](pi-loader.mjs) · [mutants.mjs](mutants.mjs) — 369-scenario `WriterHost` fault simulator, `SessionImpl` witnesses, and 6/6 mutant gate.
- [bug1-sqlite-repro.mjs](bug1-sqlite-repro.mjs) · [bug1-fix.patch](bug1-fix.patch) — Standalone bundled-SQLite Bug 1 repro and clean single-bug local worktree patch.

## Re-run
```sh
./03-experiments/01-writer-group-commit/run-tlc.sh
node 03-experiments/01-writer-group-commit/bug1-sqlite-repro.mjs
node 03-experiments/01-writer-group-commit/writer-sim.mjs
node 03-experiments/01-writer-group-commit/mutants.mjs
```

[All experiments](../README.md) · [Home](../../README.md)
