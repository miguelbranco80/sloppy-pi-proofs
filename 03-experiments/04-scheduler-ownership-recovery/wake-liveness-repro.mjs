// Stage 4B · Standalone SQLite reproduction of 3 wake() / host-liveness bugs in TaskScheduler
// Runs against unmodified shipping packages/durable/src/harness/scheduler.ts + bundled openNodeSqliteStorage (zero mocks!).
//
// Bugs reproduced on real SQLite files:
//   Bug S1 (High — host liveness): open() queues `abandonOnRestart` live tasks into `#abandoned`,
//     deferring abort-marking to the first `#reserve()` pass, but `wake()` (scheduler.ts:574-575)
//     ignores `#abandoned`. For a sleeping (signal-only or future-deadline) or waiting abandoned task,
//     both `harness.wake()` and `onWake` report `{ active: false }` — so an alarm/wake-driven host
//     (docs/suspendable/spec.md §8) never calls `resume()`, stranding the abandoned task forever.
//     Also affects an abandoned missing-def parent whose registered ordinary child must be cascade-aborted!
//
//   Bug S2 (Medium — host liveness): `#reserve()` (scheduler.ts:2019-2031) faults tasks with
//     `restarts >= restartLimit` BEFORE `#resolve()`, even when the task definition is missing/blocked.
//     `#runsNow()` (scheduler.ts:600-610) checks `#fit().kind === "blocked"` WITHOUT checking `restartLimit`,
//     so `wake()` / `onWake` report `{ active: false }` even though `resume()` immediately faults the task
//     and unblocks any parent/waiters.
//
//   Bug S3 (Low / nuance — wake() vs inspect()/blockedReason() mismatch before resume()):
//     When a task's newer definition has no `migrate()`, `blockedReason()` (L555) and `#inspectTask()` (L2270)
//     statically report `blocked: migration_failed` before `resume()`, whereas `#runsNow()` (L609) only checks
//     `#fit().kind === "blocked"` and emits `wake() = { active: true }` on every cold open before `resume()`
//     runs `#resolve()` and caches `#failedMigrations`.
import assert from "node:assert/strict";
import { copyFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installFullPiLoader, PI_ROOT } from "./pi-full-loader.mjs";

installFullPiLoader();

const { createModels } = await import("@earendil-works/pi-ai/models");
const { Harness } = await import(path.join(PI_ROOT, "packages/durable/src/harness/harness.ts"));
const { defineExtension } = await import(path.join(PI_ROOT, "packages/durable/src/harness/define.ts"));
const { createRegistry } = await import(path.join(PI_ROOT, "packages/durable/src/harness/registry.ts"));
const { defineTask } = await import(path.join(PI_ROOT, "packages/durable/src/tasks.ts"));
const { openNodeSqliteStorage } = await import(path.join(PI_ROOT, "packages/durable/src/storage/sqlite/node.ts"));
const { defineSignal } = await import(path.join(PI_ROOT, "packages/durable/src/signals.ts"));
const { ROOT_CONVERSATION_ID } = await import(path.join(PI_ROOT, "packages/durable/src/types.ts"));
const { BACKGROUND_CONTEXT: CTX } = await import("@earendil-works/chord/context");
const { obj, str } = await import("@earendil-works/pi-schema");

const Sig = defineSignal({ name: "repro.sig", version: 1, schema: obj({ v: str() }) });

async function flush(n = 6) {
	for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0));
}

async function waitUntil(pred, ms = 1500) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await pred()) return;
		await new Promise((r) => setTimeout(r, 2));
	}
	throw new Error("Timed out waiting for condition");
}

async function openSqliteHarness(dbPath, tasks, opts = {}) {
	const storage = await openNodeSqliteStorage(dbPath, CTX);
	const registry = createRegistry();
	if (tasks.length > 0) registry.install(defineExtension({ name: "repro", tasks }));
	const wakes = [];
	const reports = [];
	const harness = await Harness.open(
		storage,
		{
			models: createModels(),
			registry,
			onWake: (w) => wakes.push(w),
			onReport: ({ error, ...info }) => reports.push({ error, info }),
			...(opts.settings ? { settings: opts.settings } : {}),
		},
		CTX,
	);
	if ((await storage.conversation(ROOT_CONVERSATION_ID, CTX)) === undefined) {
		await harness.root(CTX);
	}
	return { harness, storage, wakes, reports };
}

const SleepSignal = defineTask({
	name: "repro.sleep",
	version: 1,
	initial: () => ({ phase: "park" }),
	phases: {
		park: async (_task, runtime, ctx) => {
			await runtime.commit(
				() => ({ status: "sleeping", checkpoint: { phase: "done" }, signals: [Sig.key("k")] }),
				ctx,
			);
		},
		done: async (_task, runtime, ctx) => {
			await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: "woke" } }), ctx);
		},
	},
	abort: async (_task, runtime, ctx) => {
		await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
	},
});

const HoldForever = defineTask({
	name: "repro.hold",
	version: 1,
	initial: () => ({ phase: "hold" }),
	phases: {
		hold: async (_task, runtime) => {
			await new Promise((resolve) => runtime.signal.addEventListener("abort", resolve, { once: true }));
		},
	},
	abort: async (_task, runtime, ctx) => {
		await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
	},
});

const tmp = await mkdtemp(path.join(tmpdir(), "pi-sched-wake-repro-"));
try {
	// =========================================================================
	// BUG S1: abandonOnRestart sleeping task -> wake() & onWake report { active: false }!
	// =========================================================================
	{
		const db1 = path.join(tmp, "bug-s1.sqlite");
		const h1 = await openSqliteHarness(db1, [SleepSignal]);
		const tid = await h1.harness.commit(
			(tx) =>
				tx.createTask(
					SleepSignal,
					{},
					{ ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID, abandonOnRestart: true },
				),
			CTX,
		);
		h1.harness.resume();
		await waitUntil(async () => (await h1.harness.getTask(tid, CTX))?.state.status === "sleeping");
		await h1.harness.close(CTX);
		await h1.storage.close(CTX);

		// Reopen after process restart; inspect wake() & onWake BEFORE resume() (serverless host pattern)
		const h2 = await openSqliteHarness(db1, [SleepSignal]);
		await flush(8);
		const wakeBefore = h2.harness.wake();
		const lastOnWake = h2.wakes.at(-1);
		assert.deepEqual(wakeBefore, { active: false });
		assert.deepEqual(lastOnWake, { active: false });

		// Yet calling resume() immediately abort-marks and aborts the task!
		h2.harness.resume();
		const res = await h2.harness.waitForTask(tid, CTX);
		assert.equal(res.state.outcome.status, "aborted");
		assert.equal(res.abortReason, "restart");
		await h2.harness.close(CTX);
		await h2.storage.close(CTX);
		console.log("BUG S1 REPRODUCED (real SQLite):");
		console.log(`  After open() before resume(): wake()=${JSON.stringify(wakeBefore)}, onWake=${JSON.stringify(lastOnWake)}`);
		console.log(`  After resume(): task ${tid} immediately settled as ${res.state.outcome.status} (abortReason=${res.abortReason})`);
	}

	// =========================================================================
	// BUG S1b: abandonOnRestart missing-def parent owning a registered sleeping child!
	// =========================================================================
	{
		const db1b = path.join(tmp, "bug-s1b.sqlite");
		const MissingParent = defineTask({
			name: "repro.missing-parent",
			version: 1,
			initial: () => ({ phase: "park" }),
			phases: {
				park: async (_task, runtime, ctx) => {
					await runtime.commit(
						() => ({ status: "sleeping", checkpoint: { phase: "done" }, signals: [Sig.key("p")] }),
						ctx,
					);
				},
				done: async (_task, runtime, ctx) => {
					await runtime.commit(() => ({ status: "terminal", outcome: { status: "completed", result: null } }), ctx);
				},
			},
			abort: async (_task, runtime, ctx) => {
				await runtime.commit(() => ({ status: "terminal", outcome: { status: "aborted" } }), ctx);
			},
		});
		const h1 = await openSqliteHarness(db1b, [MissingParent, SleepSignal]);
		const { p, c } = await h1.harness.commit(async (tx) => {
			const p = await tx.createTask(
				MissingParent,
				{},
				{ ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID, abandonOnRestart: true },
			);
			const c = await tx.createTask(SleepSignal, {}, { ownership: { kind: "task", taskId: p } });
			return { p, c };
		}, CTX);
		h1.harness.resume();
		await waitUntil(
			async () =>
				(await h1.harness.getTask(p, CTX))?.state.status === "sleeping" &&
				(await h1.harness.getTask(c, CTX))?.state.status === "sleeping",
		);
		await h1.harness.close(CTX);
		await h1.storage.close(CTX);

		// Reopen WITHOUT MissingParent (only SleepSignal registered!)
		const h2 = await openSqliteHarness(db1b, [SleepSignal]);
		await flush(8);
		const wakeBefore = h2.harness.wake();
		assert.deepEqual(wakeBefore, { active: false });
		h2.harness.resume();
		// Child C (registered!) IMMEDIATELY gets cascade-marked `restart` and runs its abort handler to terminal!
		const cFin = await h2.harness.waitForTask(c, CTX);
		assert.equal(cFin.state.outcome.status, "aborted");
		assert.equal(cFin.abortReason, "restart");
		await h2.harness.close(CTX);
		await h2.storage.close(CTX);
		console.log("BUG S1b REPRODUCED (nested missing-def abandoned parent + registered sleeping child, real SQLite):");
		console.log(`  After open(): wake()=${JSON.stringify(wakeBefore)}; after resume(): child ${c} immediately aborted (${cFin.abortReason})`);
	}

	// =========================================================================
	// BUG S2: restartLimit reached + missing definition -> wake() reports { active: false }!
	// =========================================================================
	{
		const db2 = path.join(tmp, "bug-s2.sqlite");
		const db2Crash = path.join(tmp, "bug-s2-crashed.sqlite");
		const h1 = await openSqliteHarness(db2, [HoldForever]);
		const tid = await h1.harness.commit(
			(tx) => tx.createTask(HoldForever, {}, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID }),
			CTX,
		);
		h1.harness.resume();
		await waitUntil(async () => (await h1.harness.getTask(tid, CTX))?.state.status === "running");
		// Simulate abrupt process crash: close underlying SQLite directly WITHOUT calling harness.close()
		// (matching Pi's own `kill()` helper in harness-blocked.test.ts), leaving tid durably `running`!
		await h1.storage.close(CTX);

		// Reopen WITHOUT HoldForever registered and restartLimit: 1
		// open() writes tid -> pending with restarts = 1 (>= restartLimit 1)!
		const h2 = await openSqliteHarness(db2, [], { settings: { restartLimit: 1 } });
		await flush(8);
		const recAfterOpen = await h2.harness.getTask(tid, CTX);
		assert.equal(recAfterOpen?.restarts, 1);
		const wakeBefore = h2.harness.wake();
		const lastOnWake = h2.wakes.at(-1);
		assert.deepEqual(wakeBefore, { active: false });
		assert.deepEqual(lastOnWake, { active: false });

		// Yet calling resume() immediately faults the task with reason: "restart_limit"!
		h2.harness.resume();
		const fin = await h2.harness.waitForTask(tid, CTX);
		assert.equal(fin.state.outcome.status, "faulted");
		assert.equal(fin.state.outcome.error.detail.reason, "restart_limit");
		await h2.harness.close(CTX);
		await h2.storage.close(CTX);
		console.log("BUG S2 REPRODUCED (real SQLite):");
		console.log(`  After open() (restarts=${recAfterOpen.restarts} >= limit 1, missing def): wake()=${JSON.stringify(wakeBefore)}, onWake=${JSON.stringify(lastOnWake)}`);
		console.log(`  After resume(): task ${tid} immediately faulted (${fin.state.outcome.error.detail.reason})`);
	}

	// =========================================================================
	// BUG S3: newer version with no migrate() -> inspect() says blocked, wake() says active: true!
	// =========================================================================
	{
		const db3 = path.join(tmp, "bug-s3.sqlite");
		const V1 = defineTask({
			name: "repro.v",
			version: 1,
			initial: () => ({ phase: "p" }),
			phases: { p: async () => {} },
			abort: async () => {},
		});
		const V2NoMig = defineTask({
			name: "repro.v",
			version: 2,
			initial: () => ({ phase: "p" }),
			phases: { p: async () => {} },
			abort: async () => {},
		});
		const h1 = await openSqliteHarness(db3, [V1]);
		const tid = await h1.harness.commit(
			(tx) => tx.createTask(V1, {}, { ownership: { kind: "conversation" }, conversationId: ROOT_CONVERSATION_ID }),
			CTX,
		);
		await h1.harness.close(CTX);
		await h1.storage.close(CTX);

		const h2 = await openSqliteHarness(db3, [V2NoMig]);
		await flush(8);
		const insp = await h2.harness.inspect(CTX);
		const tInsp = insp.tasks.find((t) => t.record.id === tid);
		const wakeBefore = h2.harness.wake();
		assert.equal(tInsp?.state.kind, "blocked");
		assert.equal(tInsp?.state.reason, "migration_failed");
		assert.deepEqual(wakeBefore, { active: true });
		// Nuance: once resume() runs, #resolve() caches #failedMigrations, emits 1 migration_failed report, and flips wake() to false.
		h2.harness.resume();
		await waitUntil(() => h2.harness.wake().active === false);
		const wakeAfter = h2.harness.wake();
		await h2.harness.close(CTX);
		await h2.storage.close(CTX);
		console.log("BUG S3 REPRODUCED (real SQLite, with nuance):");
		console.log(`  Before resume(): inspect()=${tInsp.state.kind}:${tInsp.state.reason}, wake()=${JSON.stringify(wakeBefore)}`);
		console.log(`  After resume(): reports=${h2.reports.length} (${h2.reports[0]?.info?.kind}), wake()=${JSON.stringify(wakeAfter)}`);
	}
} finally {
	await rm(tmp, { recursive: true, force: true });
}
