# 02 · Verified `Writer` Core in Dafny → JavaScript

**Question:** Can a clean-room sans-IO core proved in Dafny for unbounded batch length `N >= 1` compile to JS and drop straight into Pi Durable behind `WriterHost` (Approaches #3 & #4) — and what still slips into the async shell?  
**Verdict:** **Yes** (`34 verified, 0 errors`, `dafny audit = 0`, `7/7` proof mutants rejected, **0/369** simulator discrepancies, **40/40** upstream `session-group-commit.test.ts` passed) — while **4/4 async-shell mutants** escaped Dafny and were caught only by our fault simulator and Pi’s tests.

## Files
- [report.md](report.md) — Architecture, unbounded proofs, Brooker Part II shell blind spots, and timed maintenance-cost trials.
- [WriterCore.dfy](WriterCore.dfy) → [gen/WriterCore.js](gen/WriterCore.js) — Proved sans-IO state machine and Dafny’s compiled JS output.
- [load-core.mjs](load-core.mjs) · [verified-writer.mjs](verified-writer.mjs) — Exact `BigInt` runtime loader and thin async `WriterHost` shell.
- [test-verified-writer.mjs](test-verified-writer.mjs) · [run-pi-group-commit-suite.mjs](run-pi-group-commit-suite.mjs) — 369 fault scenarios, SQLite Bug 1 & Bug 2 checks, and Pi’s real 40-test group-commit suite.
- [proof-mutants.mjs](proof-mutants.mjs) · [shell-mutants.mjs](shell-mutants.mjs) — 7-mutant Dafny verifier gate and 4-mutant async-shell blind-spot gate.
- [run-all.sh](run-all.sh) — Runs every verify, audit, compile, test, and mutant gate end to end (~33s).

## Re-run
```sh
./03-experiments/02-writer-verified-core/run-all.sh
```

[All experiments](../README.md) · [Home](../../README.md)
