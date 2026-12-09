# Verification-Oriented Systems Engineering with Coding Agents

> **AI authorship notice:** This essay, along with the formal models, proofs, fault simulators, and reports in [`miguelbranco80/sloppy-pi-proofs`](https://github.com/miguelbranco80/sloppy-pi-proofs), was written and executed over a single afternoon (a few hours) by AI coding agents under the direction of Miguel Branco. All experiments ran locally against an unmodified checkout of [`earendil-works/pi`](https://github.com/earendil-works/pi/tree/64dec65b9a2d38208a614a448ea8adebb03e4ca9) (`packages/durable`, `main` at `64dec65b9`). Detailed metrics, scripts, and reproduction commands live in [README.md](README.md) and each experiment folder.

Coding agents make writing software cheap much faster than they make trusting it cheap. When an agent can produce a working stateful component in an afternoon, typing code stops being the bottleneck. Knowing whether it holds up under crashes, partial failures, and awkward interleavings becomes the real job.

In November 2026, Marc Brooker published [*Building Correct Systems Software*](https://www.brooker.co.za/blog/2026/11/30/correctness.html), showing what happens when you turn an agent toward formal methods instead of unit tests alone. Working with an agent, he built a distributed lease client (`lease-client`) with a pure, no-I/O Rust core extracted into Lean, a protocol model checked over millions of states, a refinement proof linking the model to the core, deterministic simulation, and mutation checks — reporting roughly three hours of human time and a day of agent work, without reading the Rust line by line.

Eight days later came [*Correct Software II: What Went Wrong*](https://www.brooker.co.za/blog/2026/12/08/incorrectness.html). External reviews and automated audits had surfaced thirty-five real bugs. Zero were safety bugs inside the proved core. One was an OS assumption outside the model (a `fork()` call duplicating a userspace PRNG so two processes shared an owner ID). The other thirty-four lived in liveness, async cancellation, and glue code translating cloud SDK errors into core events.

Together with Brooker’s earlier essay [*What does it mean to understand what we built?*](https://brooker.co.za/blog/2026/11/16/understanding.html), these posts frame our question: if agents make formal specs, proofs, and fault simulators cheap to write, how should engineers combine them on existing production software — and where do proofs still fall short?

To test this on brownfield code rather than a greenfield Rust library, we applied the methodology to **Pi Durable** (`@earendil-works/pi-durable`), a TypeScript durable execution runtime for long-lived AI agents. It manages durable conversations, batched storage commits, crash-safe JSONL logs, and trees of suspendable parent and child tasks. Crucially, it ships with a 60,000-word normative specification and clean effect boundaries — injected interfaces for storage and filesystem calls on a single-threaded event loop — giving us an independent contract and clean seams to test without touching upstream code.

## Principles: what proofs prove, and what they don’t

Two distinctions matter more in practice than any specific verification tool.

**Safety is not correctness.** Safety says nothing bad ever happens: two clients never hold the same lease, a storage engine never resurrects uncommitted data, a writer never publishes after a session fails. Liveness says something good eventually happens: every caller gets a response, a host wakes up to finish abandoned work. Most formal proofs focus on safety because it is easier to prove. The trap is that a system that hangs forever satisfies every safety theorem — which is why liveness, timeouts, and cancellation dominated Brooker’s post-mortem.

**A proof does not check intent.** A prover only verifies that code matches a mathematical formula, never that the formula matches what you meant. In [**VerifyThisBench** (NeurIPS 2026)](https://www.microsoft.com/en-us/research/publication/verifythisbench-joint-evaluation-of-code-specifications-and-proofs/), frontier agents passed a Dafny verifier 80–90% of the time while matching human intent only 10–15% of the time; testing candidate specs against concrete positive and negative behavioral examples caught most of the mismatches. In [**Vero** (Aug 2026)](https://arxiv.org/html/2608.13522v1), agents verifying multi-module Lean repositories hit a wall on global inductive invariants — and 14% of frontier failures were rejected for proof gaming, such as sneaking in unchecked axioms or decoupling the proved definition from the running code.

Two habits guard against this "vibe verification." First, run mechanical anti-cheat audits on every proof (no hidden axioms, no skipped obligations). Second, build a **mutation gate** into every model, simulator, and proof — a practice emphasized by both Brooker and Microsoft Research’s [**PDD Kit** (Nov 2026)](https://www.microsoft.com/en-us/research/blog/formally-verifying-agent-written-full-stack-web-apps-with-pdd-kit/): deliberately plant small, realistic bugs and verify that your checks actually scream.

## How the techniques map together

Formal verification looks like a pile of competing acronyms until you see that the tools cover different layers of the same problem:

- **Rich types and effect interfaces** (Scala 3 algebraic data types, ZIO effects, or Pi’s TypeScript tagged unions and injected storage interfaces) rule out malformed states and isolate I/O behind swappable boundaries. They make code safer to wire and easier to test, without proving multi-step protocols or liveness.
- **Model checking (TLA+ / TLC)** checks a protocol directly. You write an abstract state machine — including crashes and retries — and the checker exhaustively explores every reachable interleaving within small finite bounds. If a safety rule fails or a liveness cycle stalls, it prints a minimal counterexample trace. Fast and clear, though bounded to finite sizes.
- **Deterministic fault simulation** tests unmodified shipping code against an independent specification. You replace its I/O boundary (storage, filesystem, clock) with an adversarial fake that injects rejections, out-of-order disk flushes, torn writes, and crashes, checking every observable event against an oracle. As [A. Jesse Jiryu Davis documented at MongoDB](https://www.mongodb.com/company/blog/engineering/conformance-checking-at-mongodb-testing-our-code-matches-our-tla-specs), conformance checking shines when observing clean states is cheap — which Pi’s single-threaded event loop gives us for free. It provides strong empirical evidence, not an unbounded proof.
- **Theorem proving and refinement (Dafny, Lean, Veil, Z3)** prove properties for *all* input sizes and *all* run lengths by induction. You either prove a pure, no-I/O ("sans-IO") core and compile it to executable code, or prove a **refinement** showing every behavior of a concrete machine is allowed by a simpler abstract spec — the same idea behind [Microsoft’s Durable Functions semantics](https://www.microsoft.com/en-us/research/publication/durable-functions-semantics-for-stateful-serverless/) and hardware RTL equivalence checking. A trust boundary still remains around the prover, compiler, runtime shim, and effectful shell.

## Four approaches to verifying a real system

Combining those tools produces four engineering approaches. They are **complementary, not mutually exclusive**: teams often start with one on an existing ("brownfield") codebase, move to another when redesigning a critical subsystem, or combine two of them so each covers the other’s blind spots. We evaluated all four on Pi Durable rather than guessing upfront.

### Approach 1: Modeling and fault simulation

Instead of modifying production code, you work from the outside in. First, you write a small, abstract model of the protocol (for example, in TLA+) capturing the states, rules, and failure modes independently of the implementation, and let a model checker hunt for safety and liveness bugs. Then you plug a deterministic, adversarial fake underneath the real code’s storage, network, or filesystem interface, systematically inject rejections, torn writes, and crashes, and check every observable outcome against an independent oracle.

This approach works immediately on existing codebases and handles real concurrency, async yields, and crash recovery directly. Its limit is fundamental: model checking runs within finite bounds and simulation exercises finitely many scenarios, so it produces strong empirical evidence rather than a mathematical proof for every possible input.

### Approach 2: In-place code verification

Rather than maintaining a separate model or rewriting the system, you annotate the existing production source code with formal contracts (preconditions, postconditions, and invariants) and feed it through a mechanical translator into a theorem prover. For TypeScript, [LemmaScript](https://docs.lemmascript.org/design/) translates an annotated pure subset into Dafny or Lean, as demonstrated on standalone helper functions in [`pi-lemmascript`](https://github.com/midspiral/pi-lemmascript/blob/c1fbd2d9f07ba7d084c329bb5088c8064f07bf21/README_LemmaScript.md).

When code fits the translator’s supported subset, there is no translation gap between what you prove and what you ship. In practice, real production languages rely heavily on `async`/`await`, classes, mutable state, and dynamic objects that translators exclude — forcing you either to stub out the interesting logic (weakening the proof) or rewrite the code into a restricted style.

### Approach 3: Clean-room verified core

Instead of asking a prover to parse messy production code, you redesign a critical state machine as a pure, no-I/O ("sans-IO") decision engine written directly in a verification language like Dafny or Lean: `step(state, event) -> (nextState, commands)`. You prove its safety invariants and termination for *all* input sizes, then compile that verified core into your host language (such as JavaScript or Rust) to execute in production.

This eliminates entire classes of logic bugs statically and upgrades finite checks to unbounded proofs. The trade-offs are rewriting the core, maintaining proofs as requirements evolve, and still trusting the compiler, runtime bridge, and whatever code invokes the core.

### Approach 4: Architecture for verification (proved core + tested shell)

This approach combines the first and third approaches and captures Marc Brooker’s revised lesson from Part II. You design a component around a deliberate boundary: a small, pure proved core that owns not only the happy-path state machine *but also* tricky decisions such as error classification and failure boundaries, wrapped in a thin async/I/O shell that only executes commands and relays external events.

Crucially, you never assume the core proof covers the whole system. You pair the proved core with systematic fault injection, liveness tests, cancellation sweeps, and mutation gates on the unverified shell itself — while documenting every remaining assumption about the OS, runtime, and external services. It requires architectural control (easiest in greenfield work or targeted redesigns), but directly closes the gap where real systems bugs hide.

## What happened on Pi Durable

We cataloged fourteen candidate subsystems ([target inventory](02-approach/pi-durable-targets.md)) and skipped toy utilities in favor of places where concurrency, persistence, recovery, and error handling collide.

### In-place TypeScript verification hit a language wall

We started by auditing Pi’s cleanest synchronous module — its signal and sleep-wakeup logic — against LemmaScript ([Experiment 00](03-experiments/00-signals-lemmascript/README.md)). Even this small, I/O-free file used everyday TypeScript outside LemmaScript’s fragment: dynamic property indexing, object spreads, `Object.hasOwn`, `unknown`, and a `WeakMap`. Verifying it in place meant either stubbing out the real map updates (hollowing out the proof) or rewriting the code. A small Z3 encoding of an abstracted wake rule verified in milliseconds, showing the same trade-off: easy once abstracted, disconnected from the real representation. That ruled out **in-place code verification** (Approach 2) for brownfield Pi Durable.

### Group commit: four real bugs without touching production code

Every durable commit in Pi passes through a `Writer` that batches storage writes while letting "deferred" in-memory edits (such as streaming progress updates) become visible to observers immediately. While a batch is in flight, storage can refuse part of it, emit partial durability receipts before rejecting, or collide with an external session failure across an `await`.

Using **modeling and fault simulation** (Approach 1), we modeled the protocol in TLA+ from Pi’s design docs and drove the unmodified `Writer` through an exhaustive fault simulator ([Experiment 01](03-experiments/01-writer-group-commit/README.md)). That uncovered **four real bugs**, despite an existing thousand-line group-commit test suite.

The cleanest one reproduces directly on Pi’s bundled SQLite adapter: a deferred in-memory edit is followed by a later stored write that fails. Because the deferred edit came *before* the failing write, publishing it in memory is legal. Yet `Writer` blamed the earlier edit for the later SQLite error: observers saw the edit land, its caller promise rejected with the later error, and an innocent read admitted between the two failed as well. A second bug inverted this: after a storage call emitted a receipt and then rejected, a trailing deferred edit still published before rejecting. Every bug lived where deferred edits collided with failure handling.

### Proving a sans-IO core in Dafny — and breaking the shell

To test a **clean-room verified core** (Approach 3) alongside **architecture for verification** (Approach 4), we rebuilt `Writer`’s batch-publication engine as a pure sans-IO core in Dafny, compiled it to JavaScript, and placed it behind a thin async shell implementing Pi’s real host interface ([Experiment 02](03-experiments/02-writer-verified-core/README.md)).

Dafny proved safety and termination for *arbitrary* batch sizes in seconds, passed its own anti-cheat audit, rejected seven planted proof mutants (including re-introducing all four bugs above), and passed Pi’s entire upstream group-commit test suite. Refactoring internal logic re-verified with zero proof edits; tightening a contract caught stale code immediately.

Then we reproduced Brooker’s Part II blind spot on purpose. Leaving the Dafny core untouched, we planted four realistic bugs strictly inside the thin async JavaScript shell — reordering key cleanup around publication, dropping a receipt forwarder, skipping a macrotask yield, and stranding an in-flight flag on exception teardown. On all four, Dafny stayed 100% green. Only the fault simulator, liveness checks, and integration tests caught them.

### Going deeper: power-loss storage and task scheduling

To test whether **modeling and fault simulation** (Approach 1) scales beyond a 360-line writer, we applied it to two much larger boundaries.

Down at the **JSONL storage engine** ([Experiment 03](03-experiments/03-jsonl-crash-recovery/README.md)), we built a two-tier POSIX TLA+ model (volatile OS page cache vs. `fsync`ed disk) and a power-loss simulator injecting out-of-order writeback, torn UTF-8 writes, and double crashes at every syscall. With `fsync` enabled, core crash recovery had **zero bugs** — a result we trusted because turning `fsync` off triggered dozens of power-loss failures and seven planted crash-window mutants (including re-introducing a historical directory-durability bug from Pi’s git log) were all caught. The simulator still caught one subtle race: concurrent read-only opens check whether the main log’s byte size changed, assuming it only grows. When recovery truncates a torn trailing line and appends a reclaiming marker of the exact same byte length, a read-only viewer mistakes a healthy store for a corrupt one.

Up at the **task scheduler** ([Experiment 04](03-experiments/04-scheduler-ownership-recovery/README.md)) — over 3,400 lines managing parent–child ownership trees, completion holds, lazy indexes, wait-cycle checks, crash recovery, and host wakeup — we paired a TLA+ safety-and-liveness model with an adversarial simulator and a randomized crash-reopen fuzzer against a brute-force storage oracle. Once again, the core held clean, with seven planted core mutants all caught.

Instead, **three real host-liveness bugs** turned up in `wake()`, all reproducible on bundled SQLite. After a crash reopen, tasks marked to be abandoned on restart are recorded in memory and deferred until the first scheduling pass — but `wake()` never checks that deferred set. A wake-driven host asks if active work remains, hears "no," and goes to sleep, stranding abandoned tasks indefinitely even though calling `resume()` would clean them up immediately. Just like Brooker’s lease client, core safety held while liveness cracked at the boundary.

## What we learned

**Bugs live at seams, not inside neat algorithms.** Across more than five thousand lines of runtime code, we found zero bugs in ordinary batching, core `fsync` ordering, ownership math, or wait-cycle detection. Every defect appeared where two reasonable mechanisms collided: deferred edits meeting storage rejection, append-only size checks meeting torn-line truncation, deferred reopen bookkeeping meeting a host wakeup query. Proving isolated pure helpers misses all of them.

**TLA+ checked the designs; simulators caught the code bugs.** It is worth being transparent about what each layer actually did — and how we worked with the agents. Miguel did not write or inspect the TLA+ specs line by line; agents derived them from Pi Durable’s specification, checked them with TLC to verify that the intended protocols were sound and deadlock-free (and that omitting steps like `fsync` or reopen reconciliation broke them), and then used those state models and invariants to build the deterministic simulators. None of the eight bugs were found by TLC directly, because Pi’s underlying protocol designs were already solid; every bug was an implementation or seam defect caught when the simulators drove the shipping TypeScript code. In a brownfield codebase, TLA+ pays off by validating the design and sharpening the oracle before you test — and would carry even more direct bug-finding weight if mechanically wired to the runtime via trace validation or model-generated test sequences, or used upfront on a greenfield design before code exists.

**Zero-bug runs need mutation gates.** Well-engineered, spec-driven code does not leak bugs everywhere. A green model check or simulator run earns confidence only when deliberate single-line bugs reliably break it while unmodified code stays clean.

**Brownfield and greenfield reward different combinations of approaches.** On existing code with clean effect boundaries, **modeling and fault simulation** (Approach 1) delivered the highest return without modifying production code, while **in-place code verification** (Approach 2) hit TypeScript language walls immediately. On new components, a **clean-room verified core** (Approach 3) compiled from Dafny to JavaScript proved practical and cheap to maintain — *provided* you pair it with **architecture for verification** (Approach 4), putting the async shell around it under the same fault-injection and liveness scrutiny.

**Agents automate proof labor, not engineering judgment.** Coding agents compressed weeks of TLA+, Dafny, and simulator plumbing into a single afternoon. They did not automate deciding what callers can rely on, remembering to verify liveness alongside safety, naming assumptions outside the model, or enforcing anti-cheat and mutation gates. Used well, formal verification with AI is not a button that proves software bug-free; it is a way to turn specifications into ruthless, automated adversaries that steadily shrink the places where real bugs hide.

---

## References and repository links

**Prior work**
- Marc Brooker, [*Building Correct Systems Software*](https://www.brooker.co.za/blog/2026/11/30/correctness.html) (30 Nov 2026), [*Correct Software II: What Went Wrong*](https://www.brooker.co.za/blog/2026/12/08/incorrectness.html) (8 Dec 2026), [*What does it mean to understand what we built?*](https://brooker.co.za/blog/2026/11/16/understanding.html) (16 Nov 2026), and [`marcbrooker/lease-client`](https://github.com/marcbrooker/lease-client).
- Microsoft Research & GitHub Next, [*Formally Verifying Agent-Written Full-Stack Web Apps with PDD Kit*](https://www.microsoft.com/en-us/research/blog/formally-verifying-agent-written-full-stack-web-apps-with-pdd-kit/) (5 Nov 2026).
- A. Jesse Jiryu Davis, [*Conformance Checking at MongoDB: Testing Our Code Matches Our TLA+ Specs*](https://www.mongodb.com/company/blog/engineering/conformance-checking-at-mongodb-testing-our-code-matches-our-tla-specs) (2 June 2025).
- Sebastian Burckhardt et al., [*Durable Functions: Semantics for Stateful Serverless*](https://www.microsoft.com/en-us/research/publication/durable-functions-semantics-for-stateful-serverless/) (OOPSLA 2021).
- [LemmaScript Design Rationale (v0.6.x)](https://docs.lemmascript.org/design/) and [`midspiral/pi-lemmascript`](https://github.com/midspiral/pi-lemmascript/blob/c1fbd2d9f07ba7d084c329bb5088c8064f07bf21/README_LemmaScript.md).
- [*Vero: Can AI Agents Build Formally Verified Software Repositories?*](https://arxiv.org/html/2608.13522v1) (Aug 2026).
- [*VerifyThisBench: Joint Evaluation of Code, Specifications, and Proofs*](https://www.microsoft.com/en-us/research/publication/verifythisbench-joint-evaluation-of-code-specifications-and-proofs/) (NeurIPS 2026).
- Tools: [TLA+ / TLC](https://lamport.azurewebsites.net/tla/tools.html) · [Dafny](https://dafny.org/dafny/DafnyRef/DafnyRef) · [Z3](https://microsoft.github.io/z3guide/) · [Lean 4](https://lean-lang.org/doc/reference/latest/) · [Veil](https://veil.dev/) · [Aeneas](https://aeneasverif.github.io/) · [Verus](https://verus-lang.github.io/verus/guide/) · [EQY Hardware Equivalence](https://yosyshq.readthedocs.io/projects/eqy/en/latest/quickstart.html).

**Detailed numbers, scripts, and reports in this repository**
- [README.md](README.md) — repository map, summary metrics, and quick re-run commands.
- [01-references/](01-references/brooker.md) — detailed notes on Brooker’s workflow and the literature above.
- [02-approach/](02-approach/methodology.md) — verification methodology, 14-target inventory, and active plan.
- [03-experiments/](03-experiments/README.md) — self-contained TLA+ specs, Dafny core, fault simulators, SQLite/Node reproductions, and full reports for Experiments 00–04.
