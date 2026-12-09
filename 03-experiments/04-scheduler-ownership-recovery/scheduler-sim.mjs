// Stage 4B · Adversarial TaskScheduler, Ownership, Group-Commit, Recovery & Fuzzing Simulator
// Drives real, unmodified shipping Harness + TaskScheduler (packages/durable at 64dec65b9)
// against an independent brute-force Storage oracle across 8 adversarial campaigns.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installFullPiLoader, PI_ROOT } from "./pi-full-loader.mjs";

installFullPiLoader();

const { createModels } = await import("@earendil-works/pi-ai/models");
const { Harness } = await import(path.join(PI_ROOT, "packages/durable/src/harness/harness.ts"));
const { defineExtension } = await import(path.join(PI_ROOT, "packages/durable/src/harness/define.ts"));
const { createRegistry } = await import(path.join(PI_ROOT, "packages/durable/src/harness/registry.ts"));
const { defineTask } = await import(path.join(PI_ROOT, "packages/durable/src/tasks.ts"));
const { defineDoc } = await import(path.join(PI_ROOT, "packages/durable/src/documents.ts"));
const { MemoryStorage } = await import(path.join(PI_ROOT, "packages/durable/src/storage/memory.ts"));
const { ROOT_CONVERSATION_ID } = await import(path.join(PI_ROOT, "packages/durable/src/types.ts"));
const { openNodeSqliteStorage } = await import(path.join(PI_ROOT, "packages/durable/src/storage/sqlite/node.ts"));
const { defineSignal } = await import(path.join(PI_ROOT, "packages/durable/src/signals.ts"));
const { BACKGROUND_CONTEXT: CTX } = await import("@earendil-works/chord/context");
const { obj, str } = await import("@earendil-works/pi-schema");

const SCHEDULER_INDEX_SIZES = Symbol.for("pi-durable.schedulerIndexSizes");
const SCHEDULER_IDLE_STATE = Symbol.for("pi-durable.schedulerIdleState");

function deferred() {
	let resolve, reject;
	const promise = new Promise((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

function aborted(signal) {
	return new Promise((_, reject) => {
		if (signal.aborted) return reject(signal.reason);
		signal.addEventListener("abort", () => reject(signal.reason), { once: true });
	});
}

async function flush(turns = 4) {
	for (let i = 0; i < turns; i++) await new Promise((r) => setTimeout(r, 0));
}

async function waitUntil(pred, timeoutMs = 1500, label = "condition") {
	const deadline = Date.now() + timeoutMs;
	while (Date.now() < deadline) {
		if (await pred()) return;
		await new Promise((r) => setTimeout(r, 2));
	}
	throw new Error(`Timed out after ${timeoutMs}ms waiting for ${label}`);
}

async function isSettled(p) {
	let done = false;
	p.then(() => { done = true; }, () => { done = true; });
	await flush(6);
	return done;
}

/**
 * Recording & delay-injecting Storage wrapper over MemoryStorage.
 * Records every applied batch so we can clone an exact durable snapshot at ANY commit index `0..k`
 * to simulate an abrupt process crash without calling `harness.close()`.
 */
class RecordingStorage {
	constructor(inner = new MemoryStorage(), { delayTicks = 0 } = {}) {
		this.inner = inner;
		this.delayTicks = delayTicks;
		this.appliedBatches = []; // [{ writes, seq }]
		this.commitCalls = 0;
		this.pauseNextCommit = null; // deferred to hold a commit in flight
		this.onCommitEntered = null;
	}

	/** Rebuild a brand-new MemoryStorage containing exact committed prefixes 0..count. */
	clonePrefix(count = this.appliedBatches.length) {
		const copy = new MemoryStorage();
		for (let i = 0; i < count; i++) {
			const { writes, seq } = this.appliedBatches[i];
			copy.prepareCommit(writes, seq).apply();
		}
		return copy;
	}

	async commit(batches, receive, ctx) {
		this.commitCalls++;
		if (this.onCommitEntered) {
			const fn = this.onCommitEntered;
			this.onCommitEntered = null;
			fn(batches);
		}
		if (this.pauseNextCommit) {
			const p = this.pauseNextCommit;
			this.pauseNextCommit = null;
			await p.promise;
		}
		for (let i = 0; i < this.delayTicks; i++) await new Promise((r) => setTimeout(r, 0));
		const received = [];
		const res = await this.inner.commit(
			batches,
			(idx, seq) => {
				received.push({ idx, seq });
				this.appliedBatches.push({ writes: batches[idx], seq });
				receive(idx, seq);
			},
			ctx,
		);
		return res;
	}

	mintId() { return this.inner.mintId(); }
	conversation(id, ctx) { return this.inner.conversation(id, ctx); }
	scanConversations(q, l, c, ctx) { return this.inner.scanConversations(q, l, c, ctx); }
	entry(...args) { return this.inner.entry(...args); }
	findLatestHeadMarker(c, a, ctx) { return this.inner.findLatestHeadMarker(c, a, ctx); }
	scanEntries(q, l, c, ctx) { return this.inner.scanEntries(q, l, c, ctx); }
	task(id, ctx) { return this.inner.task(id, ctx); }
	scanTasks(q, l, c, ctx) { return this.inner.scanTasks(q, l, c, ctx); }
	submission(id, ctx) { return this.inner.submission(id, ctx); }
	scanSubmissions(q, l, c, ctx) { return this.inner.scanSubmissions(q, l, c, ctx); }
	submissionByRequest(c, r, ctx) { return this.inner.submissionByRequest(c, r, ctx); }
	findDocument(a, at, ctx) { return this.inner.findDocument(a, at, ctx); }
	document(id, at, ctx) { return this.inner.document(id, at, ctx); }
	scanDocuments(q, l, c, ctx) { return this.inner.scanDocuments(q, l, c, ctx); }
	close(ctx) { return this.inner.close(ctx); }
}

/** Independent brute-force ground-truth tree analyzer directly over Storage (zero scheduler index trust!). */
async function scanAll(fetchPage) {
	const out = [];
	let cursor;
	for (;;) {
		const page = await fetchPage(cursor);
		out.push(...page.items);
		if (!page.next) return out;
		cursor = page.next;
	}
}

async function checkGroundTruth(storage, harness = null, label = "") {
	const convs = await scanAll((c) => storage.scanConversations({}, 100, c, CTX));
	const tasks = await scanAll((c) => storage.scanTasks({}, 100, c, CTX));
	const convMap = new Map(convs.map((c) => [c.id, c]));
	const taskMap = new Map(tasks.map((t) => [t.id, t]));

	// Compute ordinary ancestors of every task by brute-force walk up Storage!
	const ordinaryLiveBelow = new Map(); // taskId -> Set<TaskId>
	for (const t of tasks) ordinaryLiveBelow.set(t.id, new Set());

	for (const t of tasks) {
		if (t.state.status === "terminal") continue;
		if (t.background) continue; // background task holds nothing above it
		let cur = t;
		const seen = new Set();
		for (;;) {
			if (seen.has(cur.id)) break;
			seen.add(cur.id);
			let ownerId = cur.owner;
			if (ownerId === undefined) {
				const conv = convMap.get(cur.conversationId);
				ownerId = conv?.owner?.taskId;
			}
			if (ownerId === undefined) break;
			const owner = taskMap.get(ownerId);
			if (!owner) break;
			ordinaryLiveBelow.get(owner.id).add(t.id);
			if (owner.background) break; // do not cross a background owner
			cur = owner;
		}
	}

	const violations = [];
	// S1: No terminal task may have live ordinary descendants (unless a child was created AFTER it became terminal via an owned conversation?
	//     Wait: spec §5.5 allows work created in a conversation owned by an ALREADY-terminal task!
	//     So we only flag S1 if a task with an existing ordinary live descendant ended prematurely, which we check per-scenario too,
	//     AND we ALWAYS check that no task directly owned (`owner === t.id`) is live while `t` is terminal!)
	for (const t of tasks) {
		if (t.state.status === "terminal") {
			for (const childId of ordinaryLiveBelow.get(t.id)) {
				const child = taskMap.get(childId);
				if (child.owner === t.id) {
					violations.push(`${label}: S1_DIRECT_CHILD_OUTLIVES_TERMINAL_PARENT parent=${t.id} child=${childId} (${child.state.status})`);
				}
			}
		}
	}

	if (harness) {
		const idleState = harness[SCHEDULER_IDLE_STATE];
		if (idleState.idleMismatches !== 0) {
			violations.push(`${label}: IDLE_MISMATCHES=${idleState.idleMismatches}`);
		}
	}

	return { tasks: taskMap, convs: convMap, ordinaryLiveBelow, violations };
}

/** Deterministic PRNG (Mulberry32) for reproducible fuzz campaigns. */
function mulberry32(seed) {
	let a = seed >>> 0;
	return () => {
		a |= 0;
		a = (a + 0x6d2b79f5) | 0;
		let t = Math.imul(a ^ (a >>> 15), 1 | a);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

const TaskDoc = defineDoc({
	kind: "sim.taskdoc",
	scope: "task",
	version: 1,
	schema: obj({ tag: str() }),
	initial: () => ({ tag: "init" }),
});

const WakeSig = defineSignal({ name: "sim.wake", version: 1, schema: obj({ msg: str() }) });

/** Build a fresh Harness helper around any Storage and task list. */
async function openSimHarness(HarnessClass, storage, tasks, options = {}) {
	const registry = options.registry ?? createRegistry();
	if (tasks.length > 0 && !options.registry) {
		registry.install(defineExtension({ name: "sim", tasks, docs: [TaskDoc] }));
	}
	const reports = [];
	const infos = [];
	const harness = await HarnessClass.open(
		storage,
		{
			models: createModels(),
			registry,
			onReport: ({ error, ...info }) => {
				reports.push(error);
				infos.push(info);
			},
			...(options.now ? { now: options.now } : {}),
			...(options.settings ? { settings: options.settings } : {}),
			...(options.onWake ? { onWake: options.onWake } : {}),
			...(options.readOnly ? { readOnly: true } : {}),
		},
		CTX,
	);
	if (!options.readOnly && (await storage.conversation(ROOT_CONVERSATION_ID, CTX)) === undefined) {
		await harness.root(CTX);
	}
	return { harness, registry, reports, infos };
}

/**
 * Run all 8 adversarial Stage 4B campaigns against `HarnessClass` (shipping Harness or mutant copy).
 */
export async function runSchedulerSuite(HarnessClass = Harness, { verbose = true, fuzzSeeds = 40 } = {}) {
	const findings = [];
	const notes = [];
	const stats = {
		campaign1_multiLevel: 0,
		campaign2_reopenSnapshots: 0,
		campaign3_abortsFailFast: 0,
		campaign4_waitCycles: 0,
		campaign5_groupCommit: 0,
		campaign6_sleepWakeSignals: 0,
		campaign7_fuzzRuns: 0,
		campaign8_sqliteReopen: 0,
	};

	const recordFailure = (campaign, code, detail) => {
		findings.push({ campaign, code, detail });
	};

	// Shared gate registry reset per campaign
	let gates = new Map();
	const gate = (name) => {
		if (!gates.has(name)) gates.set(name, deferred());
		return gates.get(name);
	};

	const HoldTask = defineTask({
		name: "sim.hold",
		version: 1,
		initial: () => ({ phase: "hold" }),
		phases: {
			hold: async (task, runtime, ctx) => {
				const res = await Promise.race([gate(task.input.name).promise, aborted(runtime.signal)]);
				if (res === "throw") throw new Error("intentional throw");
				await runtime.commit(
					() =>
						res === "failed"
							? { status: "terminal", outcome: { status: "failed", error: { message: "failed:" + task.input.name } } }
							: { status: "terminal", outcome: { status: "completed", result: { ok: task.input.name } } },
					ctx,
				);
			},
		},
		abort: async (task, runtime, ctx) => {
			if (task.input.slowAbort) {
				await Promise.race([gate("abort." + task.input.name).promise, aborted(runtime.signal)]);
			}
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});

	const SleepTask = defineTask({
		name: "sim.sleep",
		version: 1,
		initial: () => ({ phase: "sleep" }),
		phases: {
			sleep: async (task, runtime, ctx) => {
				await runtime.commit(
					() => ({
						status: "sleeping",
						checkpoint: { phase: "woke" },
						...(task.input.until !== undefined ? { until: task.input.until } : {}),
						...(task.input.signals ? { signals: task.input.signals } : {}),
					}),
					ctx,
				);
			},
			woke: async (task, runtime, ctx) => {
				await runtime.commit(
					() => ({ status: "terminal", outcome: { status: "completed", result: { wake: task.state.wake ?? null } } }),
					ctx,
				);
			},
		},
		abort: async (_task, runtime, ctx) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});

	const WaitTask = defineTask({
		name: "sim.wait",
		version: 1,
		initial: () => ({ phase: "wait" }),
		phases: {
			wait: async (task, runtime, ctx) => {
				if (task.input.holdBeforeWait) {
					await Promise.race([gate(task.input.holdBeforeWait).promise, aborted(runtime.signal)]);
				}
				try {
					await runtime.commit(
						() => ({
							status: "waiting",
							checkpoint: { phase: "done" },
							on: task.input.on,
							policy: task.input.policy ?? "allSettled",
						}),
						ctx,
					);
				} catch (e) {
					if (task.input.captureWaitError) {
						gate("err." + task.input.captureWaitError).resolve(e);
						await runtime.commit(
							() => ({ status: "terminal", outcome: { status: "completed", result: { waitRejected: e.message } } }),
							ctx,
						);
						return;
					}
					throw e;
				}
			},
			done: async (task, runtime, ctx) => {
				let outcomes = null;
				if (task.input.readOutcomes) {
					outcomes = await runtime.outcomes(task.input.on, ctx);
				}
				await runtime.commit(
					() => ({ status: "terminal", outcome: { status: "completed", result: { wake: task.state.wake ?? null, outcomes } } }),
					ctx,
				);
			},
		},
		abort: async (_task, runtime, ctx) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});

	const ParentSpawner = defineTask({
		name: "sim.parent",
		version: 1,
		initial: () => ({ phase: "run" }),
		phases: {
			run: async (task, runtime, ctx) => {
				if (task.input.writeTaskDoc) {
					await runtime.commit(async (tx) => {
						const d = await tx.doc(TaskDoc, task.id);
						d.tag = "written-by-parent";
						return undefined;
					}, ctx);
				}
				if (task.input.spawnChildConv) {
					// Step 1: create childConv owned by task in commit 1
					let childConvId;
					await runtime.commit(async (tx) => {
						const childConv = await tx.createConversation({ ownership: { kind: "task", taskId: task.id } });
						childConvId = childConv.id;
						return undefined;
					}, ctx);
					// Step 2: spawn C inside childConv AND return terminal in the SAME commit (tests #commitState overlay!)
					await runtime.commit(async (tx) => {
						const cid = await tx.createTask(
							HoldTask,
							{ name: task.input.childName },
							{
								ownership: { kind: "conversation" },
								conversationId: childConvId,
								background: task.input.childBackground ?? false,
							},
						);
						gate("spawned." + task.input.childName).resolve({ convId: childConvId, taskId: cid });
						return task.input.completeInSameCommit
							? { status: "terminal", outcome: { status: "completed", result: { chosen: "same-commit" } } }
							: undefined;
					}, ctx);
					if (task.input.completeInSameCommit) return;
				}
				const choice = await Promise.race([gate(task.input.name).promise, aborted(runtime.signal)]);
				await runtime.commit(
					() =>
						choice === "failed"
							? { status: "terminal", outcome: { status: "failed", error: { message: "parent-failed" } } }
							: { status: "terminal", outcome: { status: "completed", result: { chosen: choice } } },
					ctx,
				);
			},
		},
		abort: async (_task, runtime, ctx) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
		},
	});

	// =========================================================================
	// CAMPAIGN 1: Multi-level tree, terminal intermediate (P -> M_dead -> convSub -> C),
	// background boundary (P -> BG -> FG), task-doc retirement, and index leak check
	// =========================================================================
	{
		gates = new Map();
		const rec = new RecordingStorage();
		const { harness } = await openSimHarness(HarnessClass, rec, [HoldTask, ParentSpawner]);
		try {
			// Tree:
			//   P (in root) -> M (direct child of P, creates convSub owned by M, completes!)
			//     Wait: first let M create convSub & C (so M holds until C finishes) OR let M finish FIRST,
			//     THEN spawn C in convSub owned by terminal M while P is still live!
			const ids = await harness.commit(async (tx) => {
				const p = await tx.createTask(ParentSpawner, { name: "P", writeTaskDoc: true }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				const m = await tx.createTask(HoldTask, { name: "M" }, { ownership: { kind: "task", taskId: p } });
				const bg = await tx.createTask(HoldTask, { name: "BG" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID, background: true });
				const convSub = await tx.createConversation({ ownership: { kind: "task", taskId: m } });
				const convBg = await tx.createConversation({ ownership: { kind: "task", taskId: bg } });
				const fgUnderBg = await tx.createTask(HoldTask, { name: "FG_UNDER_BG" }, { ownership: { kind: "conversation" }, conversationId: convBg.id });
				return { p, m, bg, convSub: convSub.id, fgUnderBg };
			}, CTX);
			harness.resume();

			// Finish M so M becomes terminal (M has no children yet!), while P is still running!
			gate("M").resolve("completed");
			const mSettled = await harness.waitForTask(ids.m, CTX);
			assert.equal(mSettled.state.outcome.status, "completed");

			// Sweep settles M out of #settled (Wait a few turns so M is swept from #settled!)
			await flush(8);

			// Now spawn C in convSub (whose owner is ALREADY-TERMINAL M, whose owner is live P!)
			const cId = await harness.commit(
				(tx) => tx.createTask(HoldTask, { name: "C_UNDER_DEAD_M" }, { ownership: { kind: "conversation" }, conversationId: ids.convSub }),
				CTX,
			);
			await flush(6);

			// Now let P commit "ready": P MUST hold as "completing" because C_UNDER_DEAD_M is live below terminal M below P!
			const pWait = harness.waitForTask(ids.p, CTX);
			const idleWait = harness.waitForIdle(CTX);
			pWait.catch(() => {});
			idleWait.catch(() => {});
			gate("P").resolve("ready-v1");
			await waitUntil(async () => (await harness.getTask(ids.p, CTX))?.state.status === "completing", 1000, "P completing");

			// TaskDoc must STILL exist while P is completing!
			const docWhileCompleting = await harness.snapshot(TaskDoc, ids.p, CTX);
			if (!docWhileCompleting || docWhileCompleting.tag !== "written-by-parent") {
				recordFailure("C1", "TASK_DOC_RETIRED_EARLY", { docWhileCompleting });
			}
			// Neither pWait nor idleWait may resolve while C_UNDER_DEAD_M is still live!
			if (await isSettled(pWait)) recordFailure("C1", "EARLY_WAIT_FOR_TASK_THROUGH_DEAD_M", { p: ids.p, c: cId });
			if (await isSettled(idleWait)) recordFailure("C1", "EARLY_WAIT_FOR_IDLE_THROUGH_DEAD_M", { p: ids.p, c: cId });

			// Verify ground truth
			const gt1 = await checkGroundTruth(rec, harness, "C1-holding");
			for (const v of gt1.violations) recordFailure("C1", "GROUND_TRUTH", v);

			// Now finish C_UNDER_DEAD_M (BG and FG_UNDER_BG are STILL running — background boundary must NOT hold P or idle!)
			gate("C_UNDER_DEAD_M").resolve("completed");
			const pSettled = await Promise.race([
				pWait,
				new Promise((_, rej) => setTimeout(() => rej(new Error("STUCK_COMPLETING_THROUGH_DEAD_M")), 1500)),
			]);
			if (pSettled.state.outcome.status !== "completed" || pSettled.state.outcome.result?.chosen !== "ready-v1") {
				recordFailure("C1", "WRONG_FINAL_OUTCOME", pSettled.state.outcome);
			}
			await Promise.race([
				idleWait,
				new Promise((_, rej) => setTimeout(() => rej(new Error("STUCK_IDLE_UNDER_BG")), 1500)),
			]);
			// TaskDoc MUST be retired now that P is terminal!
			const docAfterTerminal = await harness.snapshot(TaskDoc, ids.p, CTX);
			if (docAfterTerminal !== undefined) {
				recordFailure("C1", "TASK_DOC_NOT_RETIRED_AT_TERMINAL", { docAfterTerminal });
			}

			// Finish BG and FG_UNDER_BG and verify ALL scheduler indexes drop cleanly to 0!
			gate("FG_UNDER_BG").resolve("completed");
			gate("BG").resolve("completed");
			await harness.waitForTask(ids.bg, CTX);
			await harness.waitForTask(ids.fgUnderBg, CTX);
			await flush(10);
			const sz = harness[SCHEDULER_INDEX_SIZES];
			if (sz.live !== 0 || sz.settled !== 0 || sz.edges !== 0 || sz.below !== 0 || sz.roots !== 0 || sz.unloaded !== 0 || sz.pins !== 0) {
				recordFailure("C1", "INDEX_MEMORY_LEAK", sz);
			}
			stats.campaign1_multiLevel++;
		} catch (e) {
			recordFailure("C1", "EXCEPTION", e.message);
		} finally {
			for (const g of gates.values()) g.resolve("completed");
			await harness.close(CTX).catch(() => {});
		}
	}

	// =========================================================================
	// CAMPAIGN 2: Crash-at-every-commit-boundary reopen matrix + wake() probes!
	// =========================================================================
	{
		gates = new Map();
		const rec = new RecordingStorage();
		const { harness } = await openSimHarness(HarnessClass, rec, [HoldTask, ParentSpawner]);
		let ids;
		try {
			ids = await harness.commit(async (tx) => {
				const p = await tx.createTask(ParentSpawner, { name: "P2", writeTaskDoc: true }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				const c1 = await tx.createTask(HoldTask, { name: "C2_1" }, { ownership: { kind: "task", taskId: p } });
				const c2 = await tx.createTask(HoldTask, { name: "C2_2" }, { ownership: { kind: "task", taskId: p } });
				return { p, c1, c2 };
			}, CTX);
			harness.resume();
			gate("P2").resolve("golden-result");
			await waitUntil(async () => (await harness.getTask(ids.p, CTX))?.state.status === "completing", 1000, "P2 completing");
			gate("C2_1").resolve("completed");
			await harness.waitForTask(ids.c1, CTX);
			gate("C2_2").resolve("completed");
			const fin = await harness.waitForTask(ids.p, CTX);
			assert.equal(fin.state.outcome.result.chosen, "golden-result");
			await harness.close(CTX);

			// Reopen a brand-new Harness from EVERY single intermediate commit snapshot 2..N (skip commit 1 which is root conv creation)!
			const totalCommits = rec.appliedBatches.length;
			for (let k = 2; k <= totalCommits; k++) {
				stats.campaign2_reopenSnapshots++;
				gates = new Map();
				const snapStore = rec.clonePrefix(k);
				// Also test readOnly open on snapshot k
				const { harness: roH } = await openSimHarness(HarnessClass, snapStore, [HoldTask, ParentSpawner], { readOnly: true });
				const gtRo = await checkGroundTruth(snapStore, roH, `C2-ro-k${k}`);
				for (const v of gtRo.violations) recordFailure("C2", "RO_GROUND_TRUTH", v);
				await roH.close(CTX);

				// Writable reopen from snapshot k: release any remaining gates and verify P2 finishes with golden-result (or completes cleanly)!
				const snapStore2 = rec.clonePrefix(k);
				const preP = await snapStore2.task(ids.p, CTX);
				const preWasCompleting = preP?.state.status === "completing";
				const preWasTerminal = preP?.state.status === "terminal";
				const { harness: h2 } = await openSimHarness(HarnessClass, snapStore2, [HoldTask, ParentSpawner]);
				try {
					// Check: if P was completing and BOTH children were already terminal in snapshot k,
					// open()'s reconcile must finalize P even BEFORE resume()!
					const preC1 = await snapStore2.task(ids.c1, CTX);
					const preC2 = await snapStore2.task(ids.c2, CTX);
					if (preWasCompleting && preC1?.state.status === "terminal" && preC2?.state.status === "terminal") {
						await waitUntil(async () => (await h2.getTask(ids.p, CTX))?.state.status === "terminal", 1000, `k=${k} auto-finalize`);
					}
					if (preWasCompleting && (preC1?.state.status !== "terminal" || preC2?.state.status !== "terminal")) {
						await flush(6);
						const stillP = await h2.getTask(ids.p, CTX);
						if (stillP?.state.status === "terminal") {
							recordFailure("C2", "PREMATURE_FINALIZE_ON_REOPEN", { k, stillP });
						}
					}
					// Now resume and release remaining gates -> P must finish with exact held outcome!
					h2.resume();
					gate("P2").resolve("golden-result");
					gate("C2_1").resolve("completed");
					gate("C2_2").resolve("completed");
					const resP = await Promise.race([
						h2.waitForTask(ids.p, CTX),
						new Promise((_, rej) => setTimeout(() => rej(new Error(`STUCK_AFTER_REOPEN_k=${k}`)), 1500)),
					]);
					if ((preWasCompleting || preWasTerminal) && resP.state.outcome.result?.chosen !== "golden-result") {
						recordFailure("C2", "HELD_OUTCOME_LOST_ON_REOPEN", { k, got: resP.state.outcome });
					}
					await h2.waitForIdle(CTX);
				} finally {
					await h2.close(CTX).catch(() => {});
				}
			}
		} catch (e) {
			recordFailure("C2", "EXCEPTION", e.message);
		}
	}

	// =========================================================================
	// CAMPAIGN 2B: Targeted wake() / #runsNow() / #abandoned / migration / restartLimit probes!
	// =========================================================================
	{
		// Probe W1: Task with abandonOnRestart: true parked in SLEEPING (signal-only, no until!)
		// Crash & reopen: open() puts it in #abandoned. Does harness.wake().active say TRUE before resume()?
		gates = new Map();
		const s1 = new RecordingStorage();
		const h1 = (await openSimHarness(HarnessClass, s1, [SleepTask])).harness;
		const sid = await h1.commit(
			(tx) =>
				tx.createTask(
					SleepTask,
					{ signals: [WakeSig.key("k1")] },
					{ ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID, abandonOnRestart: true },
				),
			CTX,
		);
		h1.resume();
		await waitUntil(async () => (await h1.getTask(sid, CTX))?.state.status === "sleeping", 1000, "sleeping");
		const snap = s1.clonePrefix();
		await h1.close(CTX);

		// Reopen from crashed snapshot — DO NOT call resume() yet (like a serverless host checking wake()!)
		const { harness: h1b } = await openSimHarness(HarnessClass, snap, [SleepTask]);
		await flush(8); // let open()'s #reconcile finish
		const wakeBeforeResume = h1b.wake();
		// Check whether resume() actually WOULD abort-mark and finish the abandoned sleeping task!
		h1b.resume();
		const settledAfterResume = await Promise.race([
			h1b.waitForTask(sid, CTX),
			new Promise((_, rej) => setTimeout(() => rej(new Error("abandoned sleeping task hung")), 1000)),
		]);
		await h1b.close(CTX);
		if (!wakeBeforeResume.active && settledAfterResume.state.outcome.status === "aborted") {
			recordFailure("C2B", "WAKE_FALSE_FOR_ABANDONED_SLEEPING_TASK", {
				wakeBeforeResume,
				outcomeWhenResumed: settledAfterResume.state.outcome,
				explanation: "open() queues abandonOnRestart task in #abandoned, but wake() ignores #abandoned; for a sleeping/waiting task without until, wake() returns { active: false } even though resume() must immediately abort-mark and run its abort handler!",
			});
		}

		// Probe W2: Task stored at version 1, reopened with version 2 definition that has NO migrate()
		const V1Task = defineTask({
			name: "sim.mig",
			version: 1,
			initial: () => ({ phase: "p" }),
			phases: { p: async () => {} },
			abort: async () => {},
		});
		const V2NoMig = defineTask({
			name: "sim.mig",
			version: 2,
			initial: () => ({ phase: "p" }),
			phases: { p: async () => {} },
			abort: async () => {},
		});
		const s2 = new RecordingStorage();
		const h2a = (await openSimHarness(HarnessClass, s2, [V1Task])).harness;
		const mid = await h2a.commit(
			(tx) => tx.createTask(V1Task, {}, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID }),
			CTX,
		);
		const snap2 = s2.clonePrefix();
		await h2a.close(CTX);

		const { harness: h2b } = await openSimHarness(HarnessClass, snap2, [V2NoMig]);
		await flush(8);
		const insp2 = await h2b.inspect(CTX);
		const wake2 = h2b.wake();
		const taskInsp2 = insp2.tasks.find((t) => t.record.id === mid);
		await h2b.close(CTX);
		if (taskInsp2?.state.kind === "blocked" && wake2.active === true) {
			recordFailure("C2B", "WAKE_TRUE_FOR_MISSING_MIGRATE_BLOCKED_TASK", {
				inspectState: taskInsp2.state,
				wakeBeforeResume: wake2,
				explanation: "inspect() and blockedReason() both report blocked (migration_failed) when version > record.version without migrate(), but #runsNow() only checks #fit().kind === 'blocked' and reports wake().active === true!",
			});
		}

		// Probe W3: Task cut off >= restartLimit times whose definition is missing/blocked on reopen
		const s3 = new RecordingStorage();
		const h3a = (await openSimHarness(HarnessClass, s3, [HoldTask])).harness;
		const rid = await h3a.commit(
			(tx) => tx.createTask(HoldTask, { name: "R3" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID }),
			CTX,
		);
		h3a.resume();
		await waitUntil(async () => (await h3a.getTask(rid, CTX))?.state.status === "running", 1000, "R3 running");
		// Crash while R3 is running -> reopen WITHOUT HoldTask registered and restartLimit: 1!
		// open() writes R3 back to pending with restarts = 1 (>= restartLimit 1).
		const snap3b = s3.clonePrefix();
		await h3a.close(CTX);

		const { harness: h3c } = await openSimHarness(HarnessClass, snap3b, [], { settings: { restartLimit: 1 } });
		await flush(8);
		const wake3 = h3c.wake();
		h3c.resume();
		const res3 = await Promise.race([
			h3c.waitForTask(rid, CTX),
			new Promise((_, rej) => setTimeout(() => rej(new Error("restartLimit task hung")), 1000)),
		]);
		await h3c.close(CTX);
		if (!wake3.active && res3.state.outcome.status === "faulted") {
			recordFailure("C2B", "WAKE_FALSE_FOR_RESTART_LIMIT_MISSING_DEF_TASK", {
				wakeBeforeResume: wake3,
				outcomeWhenResumed: res3.state.outcome,
				explanation: "#reserve() faults tasks with restarts >= restartLimit BEFORE checking #resolve(), but #runsNow() skips tasks with missing definition before checking restartLimit — so wake() returns { active: false } even though resume() immediately faults the task!",
			});
		}
	}

	// =========================================================================
	// CAMPAIGN 3: Bottom-up aborts, abort(completing), failFast, abortConversation(bg)
	// =========================================================================
	{
		gates = new Map();
		const rec = new RecordingStorage();
		const { harness } = await openSimHarness(HarnessClass, rec, [HoldTask, ParentSpawner, WaitTask]);
		try {
			// 3a: abort(completing) parent keeps held outcome, cascades to ordinary child, NOT background child!
			const ids = await harness.commit(async (tx) => {
				const p = await tx.createTask(ParentSpawner, { name: "P3" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				const c = await tx.createTask(HoldTask, { name: "C3", slowAbort: true }, { ownership: { kind: "task", taskId: p } });
				const convP = await tx.createConversation({ ownership: { kind: "task", taskId: p } });
				const bg = await tx.createTask(HoldTask, { name: "BG3" }, { ownership: { kind: "conversation" }, conversationId: convP.id, background: true });
				return { p, c, bg };
			}, CTX);
			harness.resume();
			gate("P3").resolve("must-survive-abort");
			await waitUntil(async () => (await harness.getTask(ids.p, CTX))?.state.status === "completing", 1000, "P3 completing");

			// Abort completing P3!
			const abRes = await harness.abortTask(ids.p, CTX);
			assert.equal(abRes, "marked");
			// C3 must receive abort mark, BG3 must NOT!
			await waitUntil(async () => (await harness.getTask(ids.c, CTX))?.abortRequested === true, 1000, "C3 abort-marked");
			const bgRec = await harness.getTask(ids.bg, CTX);
			if (bgRec?.abortRequested) recordFailure("C3", "ABORT_CROSSED_BACKGROUND_BOUNDARY", { bgRec });

			// P3 still holds while C3's slowAbort runs
			if ((await harness.getTask(ids.p, CTX))?.state.status !== "completing") {
				recordFailure("C3", "P3_FINALIZED_WHILE_CHILD_ABORTING", {});
			}
			gate("abort.C3").resolve();
			const p3Final = await harness.waitForTask(ids.p, CTX);
			if (p3Final.state.outcome.status !== "completed" || p3Final.state.outcome.result?.chosen !== "must-survive-abort") {
				recordFailure("C3", "ABORT_OVERWROTE_HELD_OUTCOME", p3Final.state.outcome);
			}
			gate("BG3").resolve("completed");
			await harness.waitForTask(ids.bg, CTX);

			// 3b: failFast where C1 fails while holding a live grandchild G1 (C1 is completing(failed))!
			//     Sibling C2 MUST be abort-marked immediately (spec §5.5: held non-completed outcome triggers failFast!).
			const ff = await harness.commit(async (tx) => {
				const p = await tx.createTask(HoldTask, { name: "FF_HOST" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				return { p };
			}, CTX);
			// Create a parent task that spawns C1 (with child G1) and C2, then waits failFast on [C1, C2]
			const FFDriver = defineTask({
				name: "sim.ffdriver",
				version: 1,
				initial: () => ({ phase: "spawn" }),
				phases: {
					spawn: async (task, runtime, ctx) => {
						await runtime.commit(async (tx) => {
							const c1 = await tx.createTask(HoldTask, { name: "FF_C1" }, { ownership: { kind: "task", taskId: task.id } });
							const g1 = await tx.createTask(HoldTask, { name: "FF_G1", slowAbort: true }, { ownership: { kind: "task", taskId: c1 } });
							const c2 = await tx.createTask(HoldTask, { name: "FF_C2" }, { ownership: { kind: "task", taskId: task.id } });
							gate("ff.ids").resolve({ c1, g1, c2 });
							return { status: "waiting", checkpoint: { phase: "done" }, on: [c1, c2], policy: "failFast" };
						}, ctx);
					},
					done: async (_task, runtime, ctx) => {
						await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: "ff-done" } }), ctx);
					},
				},
				abort: async (_task, runtime, ctx) => {
					await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
				},
			});
			// Open a fresh harness with FFDriver
			gate("FF_HOST").resolve("completed");
			await harness.waitForTask(ff.p, CTX);
			await harness.close(CTX);

			const recFF = new RecordingStorage();
			const { harness: hFF, reports: ffReports } = await openSimHarness(HarnessClass, recFF, [HoldTask, FFDriver]);
			try {
				const dId = await hFF.commit(
					(tx) => tx.createTask(FFDriver, {}, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID }),
					CTX,
				);
				hFF.resume();
				const { c1, g1, c2 } = await gate("ff.ids").promise;
				await waitUntil(async () => (await hFF.getTask(dId, CTX))?.state.status === "waiting", 1000, "FF waiting");
				// C1 fails while G1 is STILL running -> C1 becomes completing(failed)
				gate("FF_C1").resolve("failed");
				try {
					await waitUntil(async () => (await hFF.getTask(c1, CTX))?.state.status === "completing", 1000, "C1 completing(failed)");
				} catch (err) {
					const c1Rec = await hFF.getTask(c1, CTX);
					const g1Rec = await hFF.getTask(g1, CTX);
					const c2Rec = await hFF.getTask(c2, CTX);
					throw new Error(`${err.message} | c1=${JSON.stringify(c1Rec?.state)} g1=${JSON.stringify(g1Rec?.state)} c2=${JSON.stringify(c2Rec?.state)} reports=${ffReports.map(String)}`);
				}
				// C2 MUST receive abortRequested: true AND G1 MUST receive abortRequested: true (cascade from C1's failed held outcome)!
				await waitUntil(async () => (await hFF.getTask(c2, CTX))?.abortRequested === true, 1000, "C2 failFast abort");
				await waitUntil(async () => (await hFF.getTask(g1, CTX))?.abortRequested === true, 1000, "G1 cascade abort");
				// Verify C1 is STILL completing while G1's slowAbort runs!
				if ((await hFF.getTask(c1, CTX))?.state.status !== "completing") {
					recordFailure("C3", "C1_FINALIZED_BEFORE_G1_ABORTED", await hFF.getTask(c1, CTX));
				}
				gate("abort.FF_G1").resolve();
				const dSettled = await Promise.race([
					hFF.waitForTask(dId, CTX),
					new Promise((_, rej) => setTimeout(() => rej(new Error("FF_DRIVER_STUCK")), 1500)),
				]);
				assert.equal(dSettled.state.outcome.result, "ff-done");
				stats.campaign3_abortsFailFast++;
			} finally {
				await hFF.close(CTX).catch(() => {});
			}
		} catch (e) {
			recordFailure("C3", "EXCEPTION", e.message);
			await harness.close(CTX).catch(() => {});
		}
	}

	// =========================================================================
	// CAMPAIGN 4: Wait-cycle detection under deep graphs + CONCURRENT Group Commit!
	// =========================================================================
	{
		gates = new Map();
		// Use delayTicks = 2 so concurrent runtime.commit({ status: "waiting" }) calls overlap in Group Commit!
		const rec = new RecordingStorage(new MemoryStorage(), { delayTicks: 2 });
		const { harness } = await openSimHarness(HarnessClass, rec, [HoldTask, WaitTask]);
		try {
			// 4a: Concurrent mutual wait (A waits on B, B waits on A at the EXACT same instant under Group Commit!)
			//     Exactly ONE must succeed and the OTHER must be rejected with a wait cycle (NEVER deadlock both!).
			const pair = await harness.commit(async (tx) => {
				const a = await tx.createTask(WaitTask, { on: [], holdBeforeWait: "goAB", captureWaitError: "A" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				const b = await tx.createTask(WaitTask, { on: [], holdBeforeWait: "goAB", captureWaitError: "B" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				return { a, b };
			}, CTX);
			// Wait: inputs were immutable; create a dedicated MutWait task that reads targets from a shared map!
			await harness.close(CTX);

			const targetsMap = new Map();
			const MutWait = defineTask({
				name: "sim.mutwait",
				version: 1,
				initial: () => ({ phase: "wait" }),
				phases: {
					wait: async (task, runtime, ctx) => {
						await Promise.race([gate("goMut").promise, aborted(runtime.signal)]);
						const on = targetsMap.get(task.id);
						try {
							await runtime.commit(() => ({ status: "waiting", checkpoint: { phase: "done" }, on, policy: "allSettled" }), ctx);
						} catch (e) {
							await runtime.commit(
								() => ({ status: "terminal", outcome: { status: "completed", result: { rejected: e.message } } }),
								ctx,
							);
						}
					},
					done: async (_task, runtime, ctx) => {
						await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: { waited: true } } }), ctx);
					},
				},
				abort: async (_task, runtime, ctx) => {
					await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
				},
			});

			const rec4 = new RecordingStorage(new MemoryStorage(), { delayTicks: 2 });
			const { harness: h4 } = await openSimHarness(HarnessClass, rec4, [MutWait]);
			try {
				const { a, b, c } = await h4.commit(async (tx) => {
					const a = await tx.createTask(MutWait, {}, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
					const b = await tx.createTask(MutWait, {}, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
					const c = await tx.createTask(MutWait, {}, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
					return { a, b, c };
				}, CTX);
				// 3-cycle A -> B -> C -> A submitted simultaneously under delayed Group Commit!
				targetsMap.set(a, [b]);
				targetsMap.set(b, [c]);
				targetsMap.set(c, [a]);
				h4.resume();
				await waitUntil(
					async () =>
						(await h4.getTask(a, CTX))?.state.status === "running" &&
						(await h4.getTask(b, CTX))?.state.status === "running" &&
						(await h4.getTask(c, CTX))?.state.status === "running",
					1000,
					"all 3 running",
				);
				gate("goMut").resolve();
				// If a cycle sneaked past #waitCycle, ALL 3 would deadlock! All 3 MUST terminate!
				const results = await Promise.race([
					Promise.all([h4.waitForTask(a, CTX), h4.waitForTask(b, CTX), h4.waitForTask(c, CTX)]),
					new Promise((_, rej) => setTimeout(() => rej(new Error("WAIT_CYCLE_DEADLOCK_UNDER_GROUP_COMMIT")), 2000)),
				]);
				const rejectedCount = results.filter((r) => r.state.outcome.result?.rejected).length;
				if (rejectedCount < 1) {
					recordFailure("C4", "NO_WAIT_CYCLE_REJECTED", results.map((r) => r.state.outcome));
				}
				stats.campaign4_waitCycles++;
			} finally {
				await h4.close(CTX).catch(() => {});
			}
		} catch (e) {
			recordFailure("C4", "EXCEPTION", e.message);
		}
	}

	// =========================================================================
	// CAMPAIGN 5: Group-commit overlap stress (same-commit spawn+complete, concurrent child ends,
	//             in-flight waitForTask, in-flight waitForIdle)
	// =========================================================================
	{
		gates = new Map();
		const rec = new RecordingStorage(new MemoryStorage(), { delayTicks: 2 });
		const { harness, reports: c5Reports } = await openSimHarness(HarnessClass, rec, [HoldTask, ParentSpawner]);
		try {
			// 5a: Parent spawns childConv + child in SAME commit as returning terminal -> MUST hold as completing!
			const pId = await harness.commit(
				(tx) =>
					tx.createTask(
						ParentSpawner,
						{ name: "P5", spawnChildConv: true, childName: "C5_SAME", completeInSameCommit: true },
						{ ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID },
					),
				CTX,
			);
			harness.resume();
			const { taskId: c5Id } = await gate("spawned.C5_SAME").promise;
			try {
				await waitUntil(async () => (await harness.getTask(pId, CTX))?.state.status === "completing", 1000, "P5 completing");
			} catch (err) {
				const pRec = await harness.getTask(pId, CTX);
				const cRec = await harness.getTask(c5Id, CTX);
				throw new Error(`${err.message} | p5=${JSON.stringify(pRec?.state)} c5=${JSON.stringify(cRec?.state)} reports=${c5Reports.map(String)}`);
			}
			const p5Wait = harness.waitForTask(pId, CTX);
			p5Wait.catch(() => {});
			if (await isSettled(p5Wait)) {
				recordFailure("C5", "SAME_COMMIT_SPAWN_DID_NOT_HOLD_PARENT", { pId, c5Id });
			}
			gate("C5_SAME").resolve("completed");
			const p5Fin = await Promise.race([
				p5Wait,
				new Promise((_, rej) => setTimeout(() => rej(new Error("P5_STUCK_AFTER_SAME_COMMIT_CHILD")), 1500)),
			]);
			assert.equal(p5Fin.state.outcome.result.chosen, "same-commit");

			// 5b: Parent + 5 children finishing concurrently under delayed Group Commit + late waitForTask racing commit!
			const batch = await harness.commit(async (tx) => {
				const p = await tx.createTask(ParentSpawner, { name: "P5B" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				const children = [];
				for (let i = 0; i < 5; i++) {
					children.push(await tx.createTask(HoldTask, { name: `C5B_${i}` }, { ownership: { kind: "task", taskId: p } }));
				}
				return { p, children };
			}, CTX);
			await waitUntil(
				async () => (await harness.getTask(batch.p, CTX))?.state.status === "running",
				1000,
				"P5B running",
			);
			// Release parent and all 5 children simultaneously so they collide in Group Commit!
			gate("P5B").resolve("race-ok");
			for (let i = 0; i < 5; i++) gate(`C5B_${i}`).resolve("completed");
			const [w1, w2] = await Promise.race([
				Promise.all([harness.waitForTask(batch.p, CTX), harness.waitForTask(batch.p, CTX)]),
				new Promise((_, rej) => setTimeout(() => rej(new Error("P5B_STUCK_UNDER_GROUP_COMMIT_RACE")), 2000)),
			]);
			assert.equal(w1.state.outcome.result.chosen, "race-ok");
			assert.equal(w2.state.outcome.result.chosen, "race-ok");
			await harness.waitForIdle(CTX);
			stats.campaign5_groupCommit++;
		} catch (e) {
			recordFailure("C5", "EXCEPTION", e.message);
		} finally {
			for (const g of gates.values()) g.resolve("completed");
			await harness.close(CTX).catch(() => {});
		}
	}

	// =========================================================================
	// CAMPAIGN 6: Sleep, signals, clock-jump backwards (idleMismatches check),
	//             and policy: "any" outcomes ordering
	// =========================================================================
	{
		gates = new Map();
		let clock = 10_000;
		const rec = new RecordingStorage();
		const { harness } = await openSimHarness(HarnessClass, rec, [HoldTask, SleepTask, WaitTask], {
			now: () => clock,
		});
		try {
			// Signal wakes sleeping task before deadline
			const sId = await harness.commit(
				(tx) =>
					tx.createTask(
						SleepTask,
						{ until: clock + 50_000, signals: [WakeSig.key("go")] },
						{ ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID },
					),
				CTX,
			);
			harness.resume();
			await waitUntil(async () => (await harness.getTask(sId, CTX))?.state.status === "sleeping", 1000, "S6 sleeping");
			// Jump clock backwards!
			clock = 5_000;
			await harness.signal(sId, WakeSig, "go", { msg: "early" }, CTX);
			const sFin = await Promise.race([
				harness.waitForTask(sId, CTX),
				new Promise((_, rej) => setTimeout(() => rej(new Error("SIGNAL_WAKE_HUNG")), 1500)),
			]);
			assert.equal(sFin.state.outcome.status, "completed");
			assert.equal(sFin.state.outcome.result.wake?.reason, "signal");
			assert.equal(sFin.state.outcome.result.wake?.key, "go");

			// Policy "any": wakes as soon as first of [A, B] finishes, while B still runs
			const anyIds = await harness.commit(async (tx) => {
				const a = await tx.createTask(HoldTask, { name: "ANY_A" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				const b = await tx.createTask(HoldTask, { name: "ANY_B" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				const w = await tx.createTask(WaitTask, { on: [a, b], policy: "any" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				return { a, b, w };
			}, CTX);
			await waitUntil(async () => (await harness.getTask(anyIds.w, CTX))?.state.status === "waiting", 1000, "ANY waiting");
			gate("ANY_A").resolve("completed");
			const wFin = await Promise.race([
				harness.waitForTask(anyIds.w, CTX),
				new Promise((_, rej) => setTimeout(() => rej(new Error("ANY_WAIT_HUNG")), 1500)),
			]);
			assert.deepEqual(wFin.state.outcome.result.wake, { reason: "tasks", ended: [anyIds.a] });
			gate("ANY_B").resolve("completed");
			await harness.waitForIdle(CTX);

			const gt6 = await checkGroundTruth(rec, harness, "C6");
			for (const v of gt6.violations) recordFailure("C6", "GROUND_TRUTH", v);
			stats.campaign6_sleepWakeSignals++;
		} catch (e) {
			recordFailure("C6", "EXCEPTION", e.message);
		} finally {
			for (const g of gates.values()) g.resolve("completed");
			await harness.close(CTX).catch(() => {});
		}
	}

	// =========================================================================
	// CAMPAIGN 7: Seeded randomized state-machine fuzzing (40 seeds!)
	//   Randomly constructs multi-level trees (foreground, background, owned conversations),
	//   randomly completes/fails/aborts/crashes+reopens, and checks EVERY safety, liveness,
	//   ground-truth, idleState, and indexSizes invariant!
	// =========================================================================
	for (let seed = 1; seed <= fuzzSeeds; seed++) {
		stats.campaign7_fuzzRuns++;
		const rng = mulberry32(seed * 7919 + 17);
		gates = new Map();
		const delayTicks = seed % 3 === 0 ? 1 : 0;
		let store = new RecordingStorage(new MemoryStorage(), { delayTicks });
		let env = await openSimHarness(HarnessClass, store, [HoldTask, ParentSpawner]);
		let harness = env.harness;
		const chosenByParent = new Map(); // taskId -> chosen outcome string (once committed completing/terminal!)

		try {
			const convs = [ROOT_CONVERSATION_ID];
			const taskNames = new Map(); // taskId -> gateName
			const allTaskIds = [];
			const fgTaskIds = [];

			// Build a random 4-to-7-task tree mixing direct task ownership, task-owned conversations, and background tasks
			const nTasks = 4 + Math.floor(rng() * 4);
			await harness.commit(async (tx) => {
				for (let i = 0; i < nTasks; i++) {
					const name = `F_${seed}_${i}`;
					const useOwner = i > 0 && rng() < 0.55;
					let tid;
					if (useOwner) {
						const ownerId = allTaskIds[Math.floor(rng() * allTaskIds.length)];
						tid = await tx.createTask(HoldTask, { name, slowAbort: rng() < 0.25 }, { ownership: { kind: "task", taskId: ownerId } });
						fgTaskIds.push(tid);
					} else {
						// Optionally create a new conversation owned by an existing task
						if (allTaskIds.length > 0 && rng() < 0.45) {
							const ownerId = allTaskIds[Math.floor(rng() * allTaskIds.length)];
							const c = await tx.createConversation({ ownership: { kind: "task", taskId: ownerId } });
							convs.push(c.id);
						}
						const convId = convs[Math.floor(rng() * convs.length)];
						const bg = rng() < 0.25;
						tid = await tx.createTask(
							HoldTask,
							{ name, slowAbort: rng() < 0.25 },
							{ ownership: { kind: "conversation" }, conversationId: convId, background: bg },
						);
						if (!bg) fgTaskIds.push(tid);
					}
					allTaskIds.push(tid);
					taskNames.set(tid, name);
				}
			}, CTX);

			harness.resume();
			await flush(4);

			// Randomly execute 8 actions: complete, fail, abortTask, abortConversation, crash+reopen
			const order = [...allTaskIds].sort(() => rng() - 0.5);
			const crashAt = Math.floor(rng() * order.length);

			for (let step = 0; step < order.length; step++) {
				const tid = order[step];
				const name = taskNames.get(tid);
				const recBefore = await harness.getTask(tid, CTX);
				if (recBefore?.state.status === "completing" && !chosenByParent.has(tid)) {
					chosenByParent.set(tid, JSON.stringify(recBefore.state.outcome));
				}

				const roll = rng();
				if (roll < 0.45) {
					gate(name).resolve("completed");
				} else if (roll < 0.65) {
					gate(name).resolve("failed");
				} else if (roll < 0.9) {
					await harness.abortTask(tid, CTX).catch(() => {});
					gate("abort." + name).resolve();
					gate(name).resolve("completed");
				} else {
					const convId = convs[Math.floor(rng() * convs.length)];
					// Release abort gates first so abort doesn't hang on our own slowAbort gate
					for (const n of taskNames.values()) gate("abort." + n).resolve();
					const conv = await harness.conversation(convId, CTX);
					if (conv) await conv.abort(CTX, { background: rng() < 0.3 }).catch(() => {});
				}
				await flush(3);

				// Check ground truth & held-outcome preservation mid-run!
				const gt = await checkGroundTruth(store, harness, `fuzz-s${seed}-step${step}`);
				for (const v of gt.violations) recordFailure("C7", `FUZZ_S${seed}_GROUND_TRUTH`, v);
				for (const id of allTaskIds) {
					const r = gt.tasks.get(id);
					if (r?.state.status === "completing" && !chosenByParent.has(id)) {
						chosenByParent.set(id, JSON.stringify(r.state.outcome));
					} else if (r?.state.status === "terminal" && chosenByParent.has(id)) {
						if (JSON.stringify(r.state.outcome) !== chosenByParent.get(id)) {
							recordFailure("C7", `FUZZ_S${seed}_HELD_OUTCOME_MUTATED`, {
								id,
								was: chosenByParent.get(id),
								now: r.state.outcome,
							});
						}
					}
				}

				// Simulated abrupt crash + reopen mid-flight!
				if (step === crashAt) {
					const crashedCopy = store.clonePrefix();
					for (const n of taskNames.values()) {
						gate(n).resolve("completed");
						gate("abort." + n).resolve();
					}
					await harness.close(CTX).catch(() => {});
					gates = new Map();
					store = new RecordingStorage(crashedCopy, { delayTicks });
					env = await openSimHarness(HarnessClass, store, [HoldTask, ParentSpawner]);
					harness = env.harness;
					harness.resume();
					await flush(4);
				}
			}

			// Release every gate so all tasks MUST reach terminal (liveness check — catches stuck completing/waiting tasks!)
			for (const name of taskNames.values()) {
				gate(name).resolve("completed");
				gate("abort." + name).resolve();
			}
			await Promise.race([
				Promise.all(allTaskIds.map((id) => harness.waitForTask(id, CTX))),
				new Promise((_, rej) => setTimeout(() => rej(new Error(`FUZZ_S${seed}_LIVENESS_HANG`)), 2500)),
			]);
			await Promise.race([
				harness.waitForIdle(CTX),
				new Promise((_, rej) => setTimeout(() => rej(new Error(`FUZZ_S${seed}_IDLE_HANG`)), 1500)),
			]);
			await flush(8);

			// Final index leak + held outcome + ground truth check!
			const finalGt = await checkGroundTruth(store, harness, `fuzz-s${seed}-final`);
			for (const v of finalGt.violations) recordFailure("C7", `FUZZ_S${seed}_FINAL_GT`, v);
			for (const [id, expected] of chosenByParent) {
				const got = JSON.stringify(finalGt.tasks.get(id)?.state.outcome);
				if (got !== expected) {
					recordFailure("C7", `FUZZ_S${seed}_FINAL_HELD_MISMATCH`, { id, expected, got });
				}
			}
			const sz = harness[SCHEDULER_INDEX_SIZES];
			if (sz.live !== 0 || sz.settled !== 0 || sz.edges !== 0 || sz.below !== 0 || sz.roots !== 0 || sz.unloaded !== 0 || sz.pins !== 0) {
				recordFailure("C7", `FUZZ_S${seed}_INDEX_LEAK`, sz);
			}
		} catch (e) {
			recordFailure("C7", `FUZZ_S${seed}_EXCEPTION`, e.message);
		} finally {
			for (const g of gates.values()) g.resolve("completed");
			await harness.close(CTX).catch(() => {});
		}
	}

	// =========================================================================
	// CAMPAIGN 8: Real bundled SQLite (openNodeSqliteStorage) reopen check
	// =========================================================================
	{
		gates = new Map();
		const tmp = await mkdtemp(path.join(tmpdir(), "pi-sched-sqlite-"));
		const dbPath = path.join(tmp, "dur.sqlite");
		try {
			const sq1 = await openNodeSqliteStorage(dbPath, CTX);
			const { harness: h1 } = await openSimHarness(HarnessClass, sq1, [HoldTask, ParentSpawner]);
			const ids = await h1.commit(async (tx) => {
				const p = await tx.createTask(ParentSpawner, { name: "SQ_P", writeTaskDoc: true }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				const c = await tx.createTask(HoldTask, { name: "SQ_C" }, { ownership: { kind: "task", taskId: p } });
				return { p, c };
			}, CTX);
			h1.resume();
			gate("SQ_P").resolve("sqlite-held-result");
			await waitUntil(async () => (await h1.getTask(ids.p, CTX))?.state.status === "completing", 1000, "SQ_P completing");
			await h1.close(CTX);
			await sq1.close(CTX);

			// Reopen SQLite into a brand-new Harness!
			gates = new Map();
			const sq2 = await openNodeSqliteStorage(dbPath, CTX);
			const { harness: h2 } = await openSimHarness(HarnessClass, sq2, [HoldTask, ParentSpawner]);
			try {
				await flush(6);
				const pMid = await h2.getTask(ids.p, CTX);
				assert.equal(pMid?.state.status, "completing");
				const w = h2.waitForTask(ids.p, CTX);
				w.catch(() => {});
				if (await isSettled(w)) recordFailure("C8", "SQLITE_EARLY_RECEIPT", {});
				gate("SQ_C").resolve("completed");
				const pFin = await Promise.race([
					w,
					new Promise((_, rej) => setTimeout(() => rej(new Error("SQLITE_STUCK")), 1500)),
				]);
				assert.equal(pFin.state.outcome.result.chosen, "sqlite-held-result");
				assert.equal(await h2.snapshot(TaskDoc, ids.p, CTX), undefined);
				stats.campaign8_sqliteReopen++;
			} finally {
				await h2.close(CTX).catch(() => {});
				await sq2.close(CTX).catch(() => {});
			}
		} catch (e) {
			recordFailure("C8", "EXCEPTION", e.message);
		} finally {
			await rm(tmp, { recursive: true, force: true });
		}
	}

	// =========================================================================
	// CAMPAIGN 9: Deep Hunt — kept contexts & idleMismatches under clock jumps,
	//             runtime.ownedTasks() & abortOwned() under Group Commit,
	//             abort(missing_task) while completing vs waiting,
	//             and onWake vs wake() consistency
	// =========================================================================
	stats.campaign9_deepHunt = 0;
	{
		gates = new Map();
		let clock = 50_000;
		const rec = new RecordingStorage(new MemoryStorage(), { delayTicks: 1 });
		const observedWakes = [];

		const ContextAndOwnedTask = defineTask({
			name: "sim.ctxowned",
			version: 1,
			initial: () => ({ phase: "run" }),
			phases: {
				run: async (task, runtime, ctx) => {
					// Read context on both root and child conversations so #contexts is populated!
					await runtime.context(ROOT_CONVERSATION_ID, ctx);
					if (task.input.childConvId) await runtime.context(task.input.childConvId, ctx);
					// Spawn 2 direct children, read ownedTasks(), abortOwned(first), wait for second!
					let c1, c2;
					await runtime.commit(async (tx) => {
						c1 = await tx.createTask(HoldTask, { name: "CO_1" }, { ownership: { kind: "task", taskId: task.id } });
						c2 = await tx.createTask(HoldTask, { name: "CO_2" }, { ownership: { kind: "task", taskId: task.id } });
						return undefined;
					}, ctx);
					const ownedNow = (await runtime.ownedTasks(ctx)).map((r) => r.id);
					if (!ownedNow.includes(c1) || !ownedNow.includes(c2) || ownedNow.length !== 2) {
						recordFailure("C9", "OWNED_TASKS_MISMATCH", { expected: [c1, c2], got: ownedNow });
					}
					await runtime.abortOwned(c1, ctx);
					const ownedAfter = (await runtime.ownedTasks(ctx)).map((r) => r.id);
					if (ownedAfter.length !== 1 || ownedAfter[0] !== c2) {
						recordFailure("C9", "OWNED_TASKS_AFTER_ABORT_MISMATCH", { expected: [c2], got: ownedAfter });
					}
					gate("CO_2").resolve("completed");
					await runtime.waitForTask(c2, ctx);
					// Re-read context after clock jump backwards
					clock -= 10_000;
					await runtime.context(ROOT_CONVERSATION_ID, ctx);
					await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: "co-ok" } }), ctx);
				},
			},
			abort: async (_task, runtime, ctx) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});

		const { harness } = await openSimHarness(HarnessClass, rec, [HoldTask, SleepTask, ContextAndOwnedTask], {
			now: () => clock,
			settings: { contextRetentionMs: 5_000 },
			onWake: (w) => observedWakes.push(w),
		});
		try {
			// Create a child conversation with a sleeping task, then run ContextAndOwnedTask
			const setup = await harness.commit(async (tx) => {
				const sub = await tx.createConversation({ ownership: { kind: "ownerless" } });
				const sl = await tx.createTask(SleepTask, { until: clock + 60_000 }, { ownership: { kind: "conversation" }, conversationId: sub.id });
				const main = await tx.createTask(ContextAndOwnedTask, { childConvId: sub.id }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
				return { sub: sub.id, sl, main };
			}, CTX);
			harness.resume();
			const mainFin = await Promise.race([
				harness.waitForTask(setup.main, CTX),
				new Promise((_, rej) => setTimeout(() => rej(new Error("C9_MAIN_HUNG")), 2000)),
			]);
			assert.equal(mainFin.state.outcome.result, "co-ok");
			await flush(6);
			const idleSt1 = harness[SCHEDULER_IDLE_STATE];
			if (idleSt1.idleMismatches !== 0) {
				recordFailure("C9", "IDLE_MISMATCH_WITH_KEPT_CONTEXTS", idleSt1);
			}
			// Advance clock past retention & expire contexts
			clock += 20_000;
			await harness.abortTask(setup.sl, CTX);
			await harness.waitForTask(setup.sl, CTX);
			await flush(8);
			const idleSt2 = harness[SCHEDULER_IDLE_STATE];
			if (idleSt2.idleMismatches !== 0) {
				recordFailure("C9", "IDLE_MISMATCH_AFTER_EXPIRY", idleSt2);
			}
			// Check final onWake settled to active: false
			const finalWake = harness.wake();
			if (finalWake.active !== false) {
				recordFailure("C9", "FINAL_WAKE_STILL_ACTIVE", { finalWake, observedWakes });
			}
			stats.campaign9_deepHunt++;
		} catch (e) {
			recordFailure("C9", "EXCEPTION", e.message);
		} finally {
			for (const g of gates.values()) g.resolve("completed");
			await harness.close(CTX).catch(() => {});
		}

		// 9b: Missing-definition task while COMPLETING vs WAITING when abortTask() is called!
		gates = new Map();
		try {
			const s9b = new RecordingStorage();
			const { harness: h9a } = await openSimHarness(HarnessClass, s9b, [HoldTask, ParentSpawner, WaitTask]);
			let ids9b, snap9b;
			try {
				ids9b = await h9a.commit(async (tx) => {
					const p = await tx.createTask(ParentSpawner, { name: "P9B" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
					const c = await tx.createTask(HoldTask, { name: "C9B" }, { ownership: { kind: "task", taskId: p } });
					const blocker = await tx.createTask(HoldTask, { name: "B9B" }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
					const w = await tx.createTask(WaitTask, { on: [blocker] }, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID });
					return { p, c, blocker, w };
				}, CTX);
				h9a.resume();
				gate("P9B").resolve("kept-even-when-missing");
				await waitUntil(async () => (await h9a.getTask(ids9b.p, CTX))?.state.status === "completing", 1000, "P9B completing");
				await waitUntil(async () => (await h9a.getTask(ids9b.w, CTX))?.state.status === "waiting", 1000, "W9B waiting");
				snap9b = s9b.clonePrefix();
			} finally {
				for (const g of gates.values()) g.resolve("completed");
				await h9a.close(CTX).catch(() => {});
			}

			// Reopen WITHOUT ParentSpawner or WaitTask registered (only HoldTask registered!)
			gates = new Map();
			const { harness: h9b } = await openSimHarness(HarnessClass, snap9b, [HoldTask]);
			try {
				h9b.resume();
				// Aborting waiting task W whose definition is missing & has no owned children -> MUST orphan immediately (NOT wait for blocker)!
				await h9b.abortTask(ids9b.w, CTX);
				const wRes = await Promise.race([
					h9b.waitForTask(ids9b.w, CTX),
					new Promise((_, rej) => setTimeout(() => rej(new Error("ORPHAN_WAITING_HUNG")), 1500)),
				]);
				if (wRes.state.outcome.status !== "orphaned") {
					recordFailure("C9", "WAITING_MISSING_DEF_NOT_ORPHANED", wRes.state.outcome);
				}
				// Aborting completing task P whose definition is missing -> MUST NOT orphan P; must cascade to C9B and finalize with "kept-even-when-missing"!
				await h9b.abortTask(ids9b.p, CTX);
				const pRes = await Promise.race([
					h9b.waitForTask(ids9b.p, CTX),
					new Promise((_, rej) => setTimeout(() => rej(new Error("COMPLETING_MISSING_DEF_HUNG")), 1500)),
				]);
				if (pRes.state.outcome.status !== "completed" || pRes.state.outcome.result?.chosen !== "kept-even-when-missing") {
					recordFailure("C9", "COMPLETING_MISSING_DEF_CORRUPTED", pRes.state.outcome);
				}
				gate("B9B").resolve("completed");
				await h9b.waitForTask(ids9b.blocker, CTX);
				stats.campaign9_deepHunt++;
			} finally {
				for (const g of gates.values()) g.resolve("completed");
				await h9b.close(CTX).catch(() => {});
			}
		} catch (e) {
			recordFailure("C9", "EXCEPTION_9B", e.message);
		}
	}

	if (verbose) {
		console.log("Stage 4B TaskScheduler Adversarial & Fuzzing Suite Results:");
		console.log(`  C1 (multi-level + terminal intermediate + bg + doc + index leak): ${stats.campaign1_multiLevel} run`);
		console.log(`  C2 (crash/reopen at every commit boundary + readOnly):            ${stats.campaign2_reopenSnapshots} snapshots`);
		console.log(`  C3 (bottom-up aborts, abort(completing), failFast):               ${stats.campaign3_abortsFailFast} run`);
		console.log(`  C4 (3-cycle wait detection under delayed Group Commit):           ${stats.campaign4_waitCycles} run`);
		console.log(`  C5 (Group-commit overlap: same-commit spawn+complete, races):     ${stats.campaign5_groupCommit} run`);
		console.log(`  C6 (sleep, signal wake, clock-backwards, policy=any):             ${stats.campaign6_sleepWakeSignals} run`);
		console.log(`  C7 (seeded randomized multi-task + crash-reopen fuzzing):         ${stats.campaign7_fuzzRuns} seeds`);
		console.log(`  C8 (real bundled SQLite reopen & doc retirement):                 ${stats.campaign8_sqliteReopen} run`);
		console.log(`  C9 (kept contexts/idleMismatches, ownedTasks, missing-def abort): ${stats.campaign9_deepHunt} runs`);
		console.log(`\nTotal findings / discrepancies: ${findings.length}`);
		for (const f of findings) {
			console.log(`  [${f.campaign}] ${f.code}: ${typeof f.detail === "string" ? f.detail : JSON.stringify(f.detail)}`);
		}
	}

	return { stats, findings, notes };
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const fuzzSeeds = Number(process.env.FUZZ_SEEDS ?? 40);
	const jsonOut = process.env.JSON_SUMMARY === "1";
	const res = await runSchedulerSuite(Harness, { verbose: !jsonOut, fuzzSeeds });
	if (jsonOut) {
		console.log(JSON.stringify(res));
	}
	const coreFails = res.findings.filter((f) => f.campaign !== "C2B");
	if (coreFails.length > 0 && !jsonOut) process.exitCode = 1;
}
