# Active research plan

**Updated:** 9 December 2026 · **Baseline:** `earendil-works/pi` clean at `64dec65b9`  
See [methodology.md](methodology.md) for the four approaches and measurement rules, and [pi-durable-targets.md](pi-durable-targets.md) for why `Writer` (#1) and `JsonlStorage` (#2) lead.

## Roadmap status

| Stage | Subject | Status | Artifact |
| --- | --- | --- | --- |
| **Stage 0** | LemmaScript 0.6.x ceiling check on `src/signals.ts` + Z3 control | **Done** | [00-signals-lemmascript](../03-experiments/00-signals-lemmascript/report.md) |
| **Stage 1–2** | `Writer` (`src/session/writer.ts`): independent `W1`–`W6` spec, TLC model checking (clean + Pi-bug counterexamples), 369-scenario fault-injecting `WriterHost` simulator, real `SessionImpl` witnesses, 6/6 mutation gate | **Done** | [01-writer-group-commit](../03-experiments/01-writer-group-commit/report.md) |
| **Stage 3A** | Clean-room Brooker sans-IO `Writer` core in **Dafny → JS** proved against `W1`–`W6` (unbounded `N >= 1`), wired behind `WriterHost` into Pi’s real `session-group-commit.test.ts` + shell-mutant & maintenance trials | **Done** | [02-writer-verified-core](../03-experiments/02-writer-verified-core/report.md) |
| **Stage 3B** | Optional Lean 4 + Veil port of `Writer` for kernel-checked inductive invariants & `step_sim` refinement (Brooker’s exact proof stack) | **Optional** | Planned under `03-experiments/02b-writer-lean-veil/` |
| **Stage 4A** | On-disk durability study: `JsonlStorage` (`src/storage/jsonl/storage.ts`) with a two-tier POSIX power-loss `FileSystem` simulator + TLA+/TLC crash model + 7-mutant gate | **Done** | [03-jsonl-crash-recovery](../03-experiments/03-jsonl-crash-recovery/report.md) |
| **Stage 4B** | `TaskScheduler` (`src/harness/scheduler.ts`, 3,401 lines, 16 fixes): TLA+/TLC safety & liveness, 9 adversarial campaigns + 40-seed crash-reopen fuzzer, 7-mutant gate, and bundled SQLite `wake()` repros | **Done** | [04-scheduler-ownership-recovery](../03-experiments/04-scheduler-ownership-recovery/report.md) |

---

## Current flagship contract: `Writer` (`W1`–`W6`)

Derived directly from Pi’s [docs/spec.md §10.1](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/spec.md#L6893) and [docs/group-commit.md §§3.4, 5.1–5.3](https://github.com/earendil-works/pi/blob/64dec65b9a2d38208a614a448ea8adebb03e4ca9/packages/durable/docs/group-commit.md#L131):

| ID | Promise | Safety / Liveness |
| --- | --- | --- |
| **W1** | Admitted stored and held parts publish in strict admission order separated by macrotask hops; no part publishes after a stop. | Safety |
| **W2** | On `refused` at `k`, parts `< k` publish/resolve, `k` rejects with refusal, `> k` get `SessionFailed`. On `commit()` rejection after receipts, received stored parts publish then reject with storage error, unreceived stored parts reject with storage error, held parts *before* failing stored parts resolve cleanly, and held parts *after* a failing stored part stay unpublished with `SessionFailed`. | Safety *(Findings 1 & 2 violated here)* |
| **W3** | Adoption throws leave memory behind storage (part rejects with adoption error, later parts unpublished + `SessionFailed`). Internal listener throws let the commit stand (part resolves, Session fails after dispatch, later parts unpublished + `SessionFailed`). On a rejected call, listener throws go to `host.report`. | Safety |
| **W4** | External Session failure before `commit()`, in flight, during `await hop()`, or inside async `host.publishing()` stops further publication immediately and rejects remaining parts with `SessionFailed(firstError)`. | Safety *(Finding 3: `host.fail(..., undefined, [])`)* |
| **W5** | Keys unregister before `part.publish()` runs; failing parts’ gates open only *after* `host.fail()` records Session failure. | Safety *(369/369 passed)* |
| **W6** | Provided `WriterHost.commit` and `WriterHost.publishing` eventually settle, every `outcome`, `gate`, and `drained()` settles (even under unexpected throws via `#abandon`) and `unpublished` returns to `0`. | Liveness *(369/369 passed; Finding 4 on `#abandon` `at` index)* |

---

## Immediate next steps (choose order)

1. **Stage 3B (Optional Lean 4 + Veil comparison on `Writer`):**
   - Install `elan` / Lean 4 + `cvc5`, port `Writer.tla` to Veil and prove kernel-checked inductive invariants + `step_sim` refinement (`#print axioms` audited) to compare Lean/Veil proof effort directly against Dafny 4.11 (`WriterCore.dfy`, 34 verified in 2.7s).
2. **Synthesis write-up / research essay:**
   - Consolidate Stages 0–4B (`signals.ts` LemmaScript ceiling, `Writer` TLA+ & 4 bugs + Dafny → JS core & 4 shell blind spots, `JsonlStorage` 555 crash images & `readOnly` race, `TaskScheduler` 40-seed fuzzer & 3 `wake()` host-liveness bugs) into one crisp essay on AI-assisted verification economics and where real bugs hide.
3. **Optional local Bug S1 patch / issue draft:**
   - Isolate a minimal single-bug local worktree fix for **Bug S1** (`wake()` ignoring `#abandoned`), just like our local Bug 1 `Writer` worktree (`fix/durable-writer-deferred-before-reject`), if Miguel wants to submit it upstream.

[Home](../README.md) · [Methodology](methodology.md) · [Pi Durable targets](pi-durable-targets.md) · [Experiment 01 report](../03-experiments/01-writer-group-commit/report.md)
