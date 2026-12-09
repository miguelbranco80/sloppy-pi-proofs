# Stage 0 · LemmaScript feasibility check on `src/signals.ts`

**Date:** 9 December 2026  
**Pinned Pi baseline:** `64dec65b9a2d38208a614a448ea8adebb03e4ca9` ([src/signals.ts](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/src/signals.ts))  
**Time spent:** ~15 minutes (automated construct audit + Z3 check)

## 1. Local toolchain status (recorded honestly)

Checked locally on macOS (`arm64`):
- **Available:** `node v24.22.1`, `npm`, `pnpm`, `java`, `z3`, `rustup`, `cargo`.
- **Not installed locally:** `lsc` (LemmaScript CLI), `dafny`, `lean`, `lake`, `tlc`, `cvc5`.

Because `lsc` is not installed locally, this Stage 0 check did **not** invoke the live `lsc` compiler. Instead, it audited `packages/durable/src/signals.ts` line-by-line against LemmaScript 0.6.x's documented computational fragment ([docs.lemmascript.org/design/](https://docs.lemmascript.org/design/) §§5–6) and ran an independent `z3` check on the abstracted wake-selection rule (`signals-wake.smt2`).

## 2. Line-by-line construct audit of `src/signals.ts` (L190–319)

Even Pi Durable's most self-contained, synchronous decision file fails LemmaScript 0.6.x's in-place fragment in **every core function** (`deliverSignal`, `readSignal`, `checkSleep`, `sleepDue`, `sleepWake`, `readyKey`, `withMemos`, `memoOf`):

| Excluded / unsupported construct | Occurrences in L190–319 | Exact lines in `src/signals.ts` | Impact on in-place proof |
| --- | --- | --- | --- |
| Dynamic property indexing (`obj[expr]`) | 2 | `L295` (`expired[name] = ...`), `L318` (`memos[name]`) | Core memo lookup (`memoOf`) and deadline-expiry map construction sit outside LemmaScript's excluded dynamic property access rule. |
| Computed property keys (`{ [name]: ... }`) | 3 | `L220`, `L224`, `L288` | Core return records of `deliverSignal` and `sleepWake` cannot be constructed directly without rewriting to `Map`. |
| Object spread (`{ ...x }`) | 2 | `L287`, `L313` (`withMemos`) | Merging new memos into `record.memos` and marking `consumed: true` rely on dynamic object spread. |
| `Object.hasOwn` prototype guard | 1 | `L318` | Prototype-safety check has no direct shallow embedding. |
| `Record<string, JsonValue>` + `unknown` | 1+ | `L62`, `L292`, `L210` | Dynamic JSON value / record dictionaries are outside the strongly typed pure fragment. |
| Type assertions (`as ...`) | 5 | `L239`, `L249`, `L287`, `L313`, `L318` | Unchecked casts from `JsonValue` / `SignalMemo` / `AnyTaskRecord`. |
| Module-global `WeakMap` + external validator | 3 calls (`L71` def) | `L210`, `L243`, `L246` | `internalsOf(token)` reads a module-level `WeakMap`; must become `//@ extern`. |
| Exception-throwing control flow | 6 | `L241`, `L244`, `L247`, `L255`, `L261`, `L263` | `readSignal` and `checkSleep` report invalid states via `throw new Error(...)`. |

**Verdict on Approach #2 (in-place brownfield translation):**
To push `src/signals.ts` through LemmaScript 0.6.x, you would either have to mark `memoOf` and `withMemos` as opaque `//@ extern` functions (which strips the proof of the actual memo-store semantics — you are then trusting the exact map-update logic you wanted to prove!) or rewrite `signals.ts` around explicit `Map<string, SignalMemo>` structures and immutable record builders (crossing into Approach #3/#4).

## 3. Control experiment: Z3 SMT check of the abstracted wake rule

We encoded a 3-key abstraction of `sleepDue` / `sleepWake` in [signals-wake.smt2](signals-wake.smt2) and ran `z3`:
- `Check 1` (`sleepDue <==> sleepWake != WakeNone`): **`unsat`** (holds for all 4^3 × timing inputs).
- `Check 2` (first-ready key wins over later ready keys and over `until <= now`): **`unsat`** (holds).
- `Check 3` (non-vacuity witness: two keys ready at/past deadline): **`sat`** (reachable).
- `Check 4` (deliberate mutant picking *last* ready key instead of *first*): **`sat`** — caught immediately with counterexample `k0 = Expired, k1 = Ready, k2 = Ready`.

This illustrates the exact gap from the literature: the SMT check takes milliseconds, yet proves *nothing* about `src/signals.ts`'s dynamic memo keys, object spreads, schema checks, or scheduler/transaction atomicity.

## 4. Decision

Record this Stage 0 finding honestly and **do not** invest further effort trying to force brownfield Pi Durable TypeScript through LemmaScript. Proceed directly to **Stage 1–2** on `Writer` (`src/session/writer.ts` behind `WriterHost`) using independent modeling + deterministic fault simulation, then evaluate **Approaches #3/#4** in Stage 3 with a clean-room sans-IO core (Dafny-to-JS or Lean/Veil) once the toolchain is installed.

[Home](../../README.md) · [Active plan](../../02-approach/plan.md) · [Methodology](../../02-approach/methodology.md) · [Experiment 01](../01-writer-group-commit/report.md)
