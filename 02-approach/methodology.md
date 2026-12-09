# Verification methodology and approaches

This page lays out the four verification approaches we are comparing, the greenfield-vs.-brownfield distinction, our anti-self-deception gates, and how we measure engineering value.

## Four approaches, four different conclusions

Brooker built a **greenfield** sans-IO Rust core (`lock-core`) designed from day zero for Charon/Aeneas extraction. Pi Durable is **brownfield** TypeScript. Our experiments test brownfield techniques (#1 and #2) directly on shipping Pi Durable, and test greenfield design-for-verification (#3 and #4) via a small clean-room core inside `03-experiments/` validated against Pi’s real test suite.

| Approach | Question it answers | What must still be justified | How we test it on Pi Durable |
| --- | --- | --- | --- |
| **1. Independent model + fault simulation + conformance** | Does shipping code obey an independent safety + liveness spec across adversarial faults, async yields, and crashes? | Spec independence, fault/interleaving coverage, and faithful observation. Finite model checks and seeded runs are empirical evidence, not unbounded proofs. | **Core workhorse:** TLA+/TLC models (`Writer.tla`) + deterministic fault-injecting `WriterHost` (and next `FileSystem`) simulators + mutant gates. |
| **2. Mechanically translate existing production TS** | Can shipping TypeScript verify in place against an independent contract without rewriting? | Translator soundness (`number` → `Int`), stubbed `//@ extern` helpers, excluded features (`await`, `this`, classes, dynamic property access), and call-site wiring. | **Tested in Experiment 00:** line-by-line audit of `src/signals.ts` vs. LemmaScript 0.6.x. Stop pushing brownfield TS through it once stubbing/rewriting defeats in-place proof. |
| **3. Clean-room verified executable core** | Can a proved sans-IO core (Dafny compiled to JS, Lean/Veil, or clean TS) match production behavior when wired into Pi’s real tests? | Compiler/runtime trust, host-boundary marshaling, and proof-maintenance cost under spec changes. | **Planned in Stage 3:** build a sans-IO `Writer` publication core (`step(state, event) → (state, effects[])`), prove `W1`–`W6`, and run Pi’s real `session-group-commit.test.ts` against it. |
| **4. Design architecture for verification (pure core + fault-tested shell)** | Which decisions belong *inside* the proved core (including error classification and prefix logic, per Brooker Part II) vs. hammered by systematic fault/liveness tests in the async shell? | Both halves: proved core invariants *and* brutal empirical sweeps on the unverified async/I/O shell (stalls, drops, throws across `await`, OS/FS assumptions). | **Long-term hypothesis:** evaluated directly in Stage 3 by comparing core proof coverage vs. shell fault coverage and maintenance cost. |

**Hardware equivalence analogy.** RTL equivalence proves two executable descriptions agree under agreed resets and outputs, but both can still miss customer intent. Here, Pi’s normative spec (or, in greenfield work, human-approved scenarios) defines intent; one-way refinement (`B_impl ⊆ B_spec`) lets implementations choose among legal schedules while forbidding illegal transitions. [EQY example](https://yosyshq.readthedocs.io/projects/eqy/en/latest/quickstart.html)

## Anti-self-deception gates (stolen from Brooker, PDD Kit, Vero, VerifyThisBench)

1. **Test safety *and* liveness (Brooker Part II).** Never treat pure-core safety proofs as system correctness. Always check progress, timeouts, no stranded promises/gates, and clean resource teardown (`unpublished === 0`).
2. **One deliberate mutant per claim (Brooker + PDD Kit).** Plant a 1-line bug for every invariant/postcondition clause and verify that the simulator, model checker, or prover catches it — preventing vacuous "vibe verification."
3. **Mechanical cheat audits on proofs (Vero Appendix D).** For Lean: require `#print axioms` to list only `propext`, `Classical.choice`, `Quot.sound` (zero `sorryAx`, zero `Lean.ofReduceBool`/`native_decide`, zero hidden axioms) and forbid `@[implemented_by]` or priority-shadowed typeclass overrides.
4. **Explicit "disprove / spec-audit" path (Vero §3.5).** Treat discrepancies between prose spec, model, and code as first-class findings rather than silently weakening specs to make checks pass.
5. **Ground-truth check on intent (VerifyThisBench).** On brownfield Pi Durable, Pi’s own normative spec (`docs/spec.md`, `docs/group-commit.md`) is the author’s ground truth. On future greenfield projects *you* own, lock down positive and negative behavioral examples before writing formulas.

## Engineering lab log: what we measure

Each experiment folder under `03-experiments/` records commands, pinned source commit hash, bounds/seeds, mutants, and failures (including dead ends) across four dimensions:

| Dimension | What gets logged |
| --- | --- |
| **1. Proof & check validity** | Exact properties checked, TLC state counts / theorem list, `#print axioms` audit, mutants caught vs. missed, and any sunk-cost obligations abandoned. |
| **2. Spec fidelity & findings** | Concrete discrepancies found against Pi’s spec, end-to-end public-API witnesses, and spec ambiguities surfaced. |
| **3. Architecture & trusted shell** | What lives inside the proved/modeled core vs. the unverified async/I/O adapter, explicit assumptions on `WriterHost`/`FileSystem`/runtime, and what only fault injection caught. |
| **4. Human & maintenance cost** | Human wall-clock time, agent/solver time, and repair effort after one behavior-preserving refactor and one deliberate contract change. |

[Home](../README.md) · [Pi Durable targets](pi-durable-targets.md) · [Active plan](plan.md) · [Brooker notes](../01-references/brooker.md)
