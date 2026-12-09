# 00 · Signals vs. LemmaScript (`src/signals.ts`)

**Question:** Can brownfield Pi Durable TypeScript verify in place with LemmaScript 0.6.x (Approach #2)?  
**Verdict:** No — even Pi’s cleanest pure file relies on `Object.hasOwn`, dynamic property indexing, computed keys, spreads, `Record<string, JsonValue>`, and `WeakMap`. A Z3 control verified the abstracted wake-priority rule in milliseconds.

## Files
- [report.md](report.md) — Line-by-line construct audit and Z3 results.
- [signals-wake.smt2](signals-wake.smt2) — Runnable Z3 SMT check (including reachability witness + last-ready mutant).

## Re-run
```sh
z3 03-experiments/00-signals-lemmascript/signals-wake.smt2
```

[All experiments](../README.md) · [Home](../../README.md)
