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

Before picking a target, we cataloged fourteen subsystems inside Pi Durable ([target inventory](02-approach/pi-durable-targets.md)) where correctness actually matters. We then worked through five steps: checking whether existing TypeScript could be verified in place, modeling and fault-simulating a central write path, rebuilding that same path as a verified core, and finally pushing simulation into Pi’s disk storage and task scheduler.

### Step 1: Trying in-place verification on a small pure module (Approach 2)

Before writing separate models or rebuilding anything, we wanted to know if **in-place code verification** (Approach 2) was practical on existing TypeScript. We picked Pi Durable’s cleanest synchronous module — the signal and sleep-wakeup rules that decide when a sleeping task should wake up — because it has no I/O and no `async` code ([Experiment 00](03-experiments/00-signals-lemmascript/README.md)).

Even this best-case file hit a language wall immediately. Everyday TypeScript idioms — dynamic object keys, object spreads, untyped JSON values, and a `WeakMap` — fall outside what LemmaScript supports. Verifying the file in place meant either stubbing out the actual state updates (leaving the interesting logic unproved) or rewriting the module into a restricted subset. As a sanity check, we abstracted one wakeup rule into Z3 and verified it in milliseconds, showing the same trade-off: easy once abstracted away, but disconnected from the real TypeScript code. That ruled out Approach 2 for brownfield Pi Durable.

### Step 2: Modeling and fault-simulating batched writes (Approach 1)

Next, we tested **modeling and fault simulation** (Approach 1) on Pi Durable’s `Writer` — a compact, central component that every durable update passes through. To keep streaming AI responses responsive without hitting disk on every token, Pi batches durable writes to storage while letting lightweight "deferred" edits (like progress updates) appear to in-memory observers right away. The tricky part is failure handling: while a batch is in flight, storage can refuse part of it, confirm one write and then fail, or collide with the session shutting down mid-flight.

Following Approach 1, our agents first wrote an independent TLA+ model of the batching rules from Pi’s design docs and checked it with TLC to make sure the intended protocol was sound. They then built a deterministic fault simulator driving Pi’s unmodified `Writer` across hundreds of failure combinations ([Experiment 01](03-experiments/01-writer-group-commit/README.md)).

Despite an existing thousand-line group-commit test suite, the simulator uncovered **four concrete discrepancies** against Pi’s specification, all where deferred edits met storage failures. The cleanest reproduces directly on Pi’s bundled SQLite adapter: a deferred in-memory edit lands *before* a later stored write that fails on disk. Publishing the earlier edit in memory is allowed, yet `Writer` blamed it for the later SQLite error — observers saw the update appear while its caller received the later disk error, and an innocent read admitted between the two failed as well. A second discrepancy went the opposite way: after a storage call confirmed a write and then rejected, a trailing deferred edit still published to observers before failing.

### Step 3: Rebuilding the write planner as a verified core (Approaches 3 & 4)

Finding four failure-handling discrepancies in a 360-line module raised a natural question: what if that same write-planning logic had been built as a **clean-room verified core** (Approach 3) inside an **architecture for verification** (Approach 4)?

We rebuilt `Writer`’s batch-publication logic from scratch in Dafny as a pure, no-I/O state machine, compiled it to JavaScript, and wrapped it in a thin async shell implementing Pi’s real host interface ([Experiment 02](03-experiments/02-writer-verified-core/README.md)). Dafny proved safety and termination for *any* batch size in seconds, passed its own anti-cheat audit, rejected seven deliberate proof mutants (including attempts to re-introduce the discrepancies above), and passed Pi’s entire upstream group-commit test suite. Refactoring internal logic re-verified with zero proof changes, and tightening a contract caught stale code immediately.

Then we tested the other half of Approach 4 — Marc Brooker’s Part II warning about the unverified shell. Leaving the Dafny core untouched, we planted four realistic bugs strictly inside the thin async JavaScript wrapper: cleaning up keys in the wrong order, dropping a storage receipt forwarder, skipping an event-loop yield, and stranding an in-flight flag after an exception. On all four, Dafny stayed 100% green. Only the fault simulator, liveness checks, and integration tests caught them.

### Step 4: Testing power-loss recovery in the JSONL storage engine (Approach 1)

A 360-line writer is still relatively small. To see how **modeling and fault simulation** (Approach 1) scales to deeper systems code, we next targeted Pi Durable’s JSONL storage engine — roughly a thousand lines that persist documents across sidecar logs, flush files and directories in a careful order, append commit markers, and reclaim old files via atomic renames ([Experiment 03](03-experiments/03-jsonl-crash-recovery/README.md)).

Our agents modeled a two-tier POSIX filesystem in TLA+ — separating volatile OS page cache from data that has actually reached disk via `fsync` — and built a deterministic power-loss simulator that injects out-of-order disk flushes, torn UTF-8 writes, and double crashes at every filesystem call. With `fsync` enabled, core crash recovery had **zero failures** across hundreds of crash images. We trusted that clean result only because turning `fsync` off triggered dozens of failures, and seven planted crash-window mutants (including re-introducing a historical directory-durability bug from Pi’s git history) were all caught.

Even here, the simulator caught one subtle edge-case discrepancy. Concurrent read-only opens check whether the main log’s byte size changed, assuming it only ever grows. If a crash leaves a torn trailing line and recovery truncates it while appending a new marker of the exact same byte length, a concurrent read-only viewer misses the change and mistakes a healthy store for a corrupt one.

### Step 5: Testing task ownership and host wakeup in the scheduler (Approach 1)

Finally, we pointed **modeling and fault simulation** (Approach 1) at the largest stateful module in Pi Durable: its 3,400-line task scheduler ([Experiment 04](03-experiments/04-scheduler-ownership-recovery/README.md)). The scheduler manages trees of parent and child tasks — ensuring, for example, that a parent cannot finish while an ordinary child is still running — alongside lazy indexes, wait-cycle detection, crash recovery, and a `wake()` API that tells a host whether its process must stay alive or can go to sleep.

Again, we modeled ownership, aborts, and crash recovery in TLA+ (checking both safety and temporal liveness) and paired it with an adversarial simulator and a randomized crash-reopen fuzzer against a brute-force storage oracle. The heavily tested core held completely clean, with seven planted core mutants all caught.

Instead, **three host-liveness discrepancies** turned up in `wake()`, all reproducible on Pi’s bundled SQLite adapter. For example, when a runtime reopens after a crash, tasks marked to be abandoned on restart are recorded in memory and left for the first scheduling pass — but `wake()` never checks that deferred list. A wake-driven host asks whether active work remains, hears "no," and goes to sleep, leaving abandoned tasks stranded even though calling `resume()` would clean them up immediately. Just as in Brooker’s lease client, the core safety invariants held while liveness cracked at the boundary.

## What we learned

These observations come from a single afternoon on one brownfield codebase, not a broad study — and Pi Durable is a friendly kind of brownfield, with a thorough spec, a single-threaded event loop, and clean storage and filesystem interfaces. Even within that narrow scope, testing roughly five thousand lines of real shipping code made a few things concrete.

**Bugs live at seams, not inside neat algorithms.** Across more than five thousand lines of runtime code, we found zero failures in ordinary batching, core `fsync` ordering, ownership math, or wait-cycle detection. Every discrepancy appeared where two reasonable mechanisms collided: deferred edits meeting storage rejection, append-only size checks meeting torn-line truncation, deferred reopen bookkeeping meeting a host wakeup query. Proving isolated pure helpers misses all of them.

**TLA+ checked the designs; simulators caught the code discrepancies.** It is worth being transparent about what each layer actually did — and how we worked with the agents. Miguel did not write or inspect the TLA+ specs line by line; agents derived them from Pi Durable’s specification, checked them with TLC to verify that the intended protocols were sound and deadlock-free (and that omitting steps like `fsync` or reopen reconciliation broke them), and then used those state models and invariants to build the deterministic simulators. None of the eight discrepancies were found by TLC directly, because Pi’s underlying protocol designs were already solid; every one was an implementation or seam discrepancy caught when the simulators drove the shipping TypeScript code (reproduced locally, not yet filed upstream). In a brownfield codebase, TLA+ pays off by validating the design and sharpening the oracle before you test — and would carry even more direct bug-finding weight if mechanically wired to the runtime via trace validation or model-generated test sequences, or used upfront on a greenfield design before code exists.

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
