// Stage 2A · Deterministic fault-injecting WriterHost simulator + independent W1-W6 oracle
// + real SessionImpl end-to-end check.
// Runs directly against read-only PI_ROOT (earendil-works/pi pinned at 64dec65b9).
import assert from "node:assert/strict";
import path from "node:path";
import { installPiLoader, PI_ROOT } from "./pi-loader.mjs";

installPiLoader();

const { Writer } = await import(path.join(PI_ROOT, "packages/durable/src/session/writer.ts"));
const { SessionFailed } = await import(path.join(PI_ROOT, "packages/durable/src/errors.ts"));
const { SessionImpl } = await import(path.join(PI_ROOT, "packages/durable/src/session/session.ts"));
const { MemoryStorage } = await import(path.join(PI_ROOT, "packages/durable/src/storage/memory.ts"));
const { defineDoc } = await import(path.join(PI_ROOT, "packages/durable/src/documents.ts"));
const { BACKGROUND_CONTEXT } = await import("@earendil-works/chord/context");

const CTX = BACKGROUND_CONTEXT;

// Sentinel errors for clear attribution
const ERR_REFUSAL = new Error("REFUSAL");
const ERR_STORAGE = new Error("STORAGE_REJECT");
const ERR_ADOPT = new Error("ADOPT_THROW");
const ERR_LISTENER = new Error("LISTENER_THROW");
const ERR_EXT = new Error("EXT_FAIL");
const ERR_UNEXPECTED = new Error("UNEXPECTED_PUB_THROW");

function errTag(e) {
	if (e instanceof SessionFailed) return `SessionFailed(${errTag(e.cause)})`;
	if (e === ERR_REFUSAL) return "REFUSAL";
	if (e === ERR_STORAGE) return "STORAGE_REJECT";
	if (e === ERR_ADOPT) return "ADOPT_THROW";
	if (e === ERR_LISTENER) return "LISTENER_THROW";
	if (e === ERR_EXT) return "EXT_FAIL";
	if (e === ERR_UNEXPECTED) return "UNEXPECTED_PUB_THROW";
	if (e instanceof Error) return `Error(${e.message})`;
	return String(e);
}

/**
 * Independent W1-W6 spec oracle for one batch `shapes` (array of "S" | "H") with
 * 1-based line indices [10, 20, 30, ...] (gaps leave room for intervening no-write jobs).
 * Returns expected { published, outcomes, failCall (if any), reports }.
 *
 * Derived directly from docs/spec.md §10.1 and docs/group-commit.md §§3.4, 5.1-5.3:
 * - Parts execute in line order.
 * - A held part ("H") BEFORE the first failing stored part is independent of the storage call:
 *   if no failure has happened yet, it publishes and resolves (spec §10.1: "a job before [the
 *   failure] keeps its own outcome").
 * - A held part ("H") AFTER a stored part whose call rejected (or refused, or failed adoption/listener)
 *   must NOT publish and must reject with SessionFailed (group-commit: never publish a deferred
 *   commit behind a commit that fails).
 * - On `commit()` rejection: received stored parts publish then reject with ERR_STORAGE;
 *   unreceived stored parts do not publish and reject with ERR_STORAGE; Session fails with ERR_STORAGE
 *   at the first stored part's index, with `own` = indices of stored parts in the rejected call.
 * - On external failure before/during commit or before a part's publication runs: stop publishing
 *   immediately; remaining parts discard and reject with SessionFailed(ERR_EXT).
 * - On unexpected throw during part i's publishing (`#abandon`): Session fails at part i's index
 *   (not an already-resolved earlier part), all unsettled parts settle, and all gates open.
 */
function expectedBySpec(shapes, fault) {
	const indices = shapes.map((_, i) => (i + 1) * 10);
	const storedPositions = [];
	shapes.forEach((s, i) => {
		if (s === "S") storedPositions.push(i);
	});
	const hasStored = storedPositions.length > 0;
	const firstStoredPos = storedPositions[0];

	const published = [];
	const outcomes = new Array(shapes.length);
	const reports = [];
	let extFailed = fault.kind === "ext_pre_commit";
	let failError = extFailed ? ERR_EXT : undefined;
	let failAt = undefined;
	let failOwn = [];

	if (extFailed) {
		for (let i = 0; i < shapes.length; i++) outcomes[i] = `SessionFailed(${errTag(ERR_EXT)})`;
		return { published, outcomes, failError: ERR_EXT, failAt: undefined, failOwn: [], reports, hostFailCalled: false };
	}

	// Simulate commit() step if there are stored parts
	let receivedStoredCount = storedPositions.length;
	let refusedAtStoredIdx = undefined;
	let commitRejected = false;
	if (hasStored) {
		if (fault.kind === "refuse") {
			receivedStoredCount = fault.k;
			refusedAtStoredIdx = fault.k;
		} else if (fault.kind === "missing_receipt") {
			receivedStoredCount = fault.k;
		} else if (fault.kind === "reject_after") {
			receivedStoredCount = fault.m;
			commitRejected = true;
		} else if (fault.kind === "reject_and_ext_in_flight") {
			receivedStoredCount = fault.m;
			commitRejected = true;
			extFailed = true;
			failError = ERR_EXT;
		} else if (fault.kind === "ext_in_flight") {
			extFailed = true;
			failError = ERR_EXT;
		} else if (fault.kind === "reject_and_adopt_throw" || fault.kind === "reject_and_listener_throw" || fault.kind === "reject_and_ext_at_pub") {
			receivedStoredCount = storedPositions.length;
			commitRejected = true;
		}
	}

	if (extFailed) {
		for (let i = 0; i < shapes.length; i++) outcomes[i] = `SessionFailed(${errTag(ERR_EXT)})`;
		return { published, outcomes, failError: ERR_EXT, failAt: undefined, failOwn: [], reports, hostFailCalled: false };
	}

	// Walk parts in admission order
	let storedSeen = 0;
	let stop = undefined; // { error, at, external }
	let firstFailureRecorded = false;
	let publishedCount = 0;
	let rejectedStopStarted = false;

	for (let i = 0; i < shapes.length; i++) {
		const isStored = shapes[i] === "S";
		const sIdx = isStored ? storedSeen++ : undefined;

		// If an earlier stop happened:
		if (stop !== undefined) {
			if (commitRejected && isStored && !stop.external) {
				outcomes[i] = errTag(ERR_STORAGE);
				failOwn.push(indices[i]);
			} else {
				const cause = stop.external ? stop.error : rejectedStopStarted ? ERR_STORAGE : stop.error;
				outcomes[i] = `SessionFailed(${errTag(cause)})`;
			}
			continue;
		}

		// Held part AFTER a stored part of a rejected call already published:
		if (!isStored && rejectedStopStarted) {
			stop = { error: ERR_STORAGE, at: indices[firstStoredPos], external: false };
			outcomes[i] = `SessionFailed(${errTag(ERR_STORAGE)})`;
			continue;
		}

		// Stored part without receipt:
		if (isStored && sIdx >= receivedStoredCount) {
			const e = commitRejected
				? ERR_STORAGE
				: refusedAtStoredIdx === sIdx
					? ERR_REFUSAL
					: new Error("Storage committed without adopting the batch");
			if (commitRejected) rejectedStopStarted = true;
			outcomes[i] = errTag(e);
			failOwn.push(indices[i]);
			stop = { error: e, at: indices[i], external: false };
			continue;
		}

		// External failure during hop (only if publishedCount > 0) or inside async publishing()
		if ((fault.kind === "ext_at_hop" && fault.pos === i && publishedCount > 0) ||
			((fault.kind === "ext_in_publishing" || fault.kind === "reject_and_ext_at_pub") && fault.pos === i)) {
			stop = { error: ERR_EXT, at: indices[i], external: true };
			outcomes[i] = `SessionFailed(${errTag(ERR_EXT)})`;
			continue;
		}

		// Unexpected throw in host.publishing -> #abandon
		if (fault.kind === "unexpected_pub_throw" && fault.pos === i) {
			stop = { error: ERR_UNEXPECTED, at: indices[i], external: false };
			for (let j = i; j < shapes.length; j++) {
				outcomes[j] = `SessionFailed(${errTag(ERR_UNEXPECTED)})`;
			}
			failError = ERR_UNEXPECTED;
			failAt = indices[i];
			return { published, outcomes, failError, failAt, failOwn: [], reports, hostFailCalled: true };
		}

		publishedCount++;
		// Part publishes!
		const adoptThrow = (fault.kind === "adopt_throw" || fault.kind === "reject_and_adopt_throw") && fault.pos === i;
		const listenerThrow = (fault.kind === "listener_throw" || fault.kind === "reject_and_listener_throw") && fault.pos === i;

		if (adoptThrow) {
			published.push(i); // publish() was invoked and threw
			outcomes[i] = errTag(ERR_ADOPT);
			failOwn.push(indices[i]);
			stop = { error: ERR_ADOPT, at: indices[i], external: false };
			continue;
		}

		published.push(i);

		if (commitRejected && isStored) {
			rejectedStopStarted = true;
			if (listenerThrow) reports.push(errTag(ERR_LISTENER));
			outcomes[i] = errTag(ERR_STORAGE);
			failOwn.push(indices[i]);
			continue;
		}

		// Clean part (or held part BEFORE any failing stored part!)
		if (listenerThrow) {
			stop = { error: ERR_LISTENER, at: indices[i], external: false };
		}
		outcomes[i] = "RESOLVED";
	}

	let hostFailCalled = false;
	if (rejectedStopStarted || (stop !== undefined && !stop.external)) {
		if (rejectedStopStarted) {
			hostFailCalled = true;
			failError = ERR_STORAGE;
			failAt = failOwn[0];
		} else if (stop && !stop.external) {
			hostFailCalled = true;
			failError = stop.error;
			failAt = stop.at;
		}
	} else if (stop?.external) {
		hostFailCalled = false;
		failError = ERR_EXT;
	}

	return { published, outcomes, failError, failAt, failOwn, reports, hostFailCalled };
}

/**
 * Run a single scenario on real `Writer` with an instrumented fault-injecting `WriterHost`.
 */
async function runWriterScenario(WriterClass, shapes, fault) {
	const indices = shapes.map((_, i) => (i + 1) * 10);
	const events = [];
	const published = [];
	const discarded = [];
	const failCalls = [];
	const reports = [];
	let sessionFailure = undefined;
	let nextSeq = 1;
	let partCursor = -1;
	let hopSeenCount = 0;

	const host = {
		async commit(batches, receive) {
			events.push({ type: "commit_start", count: batches.length });
			await Promise.resolve();
			if (fault.kind === "ext_in_flight") {
				sessionFailure = { error: ERR_EXT };
				for (let k = 0; k < batches.length; k++) receive(k, nextSeq++);
				return { kind: "stored", stored: batches.length };
			}
			if (fault.kind === "reject_and_ext_in_flight") {
				sessionFailure = { error: ERR_EXT };
				for (let k = 0; k < fault.m; k++) receive(k, nextSeq++);
				throw ERR_STORAGE;
			}
			if (fault.kind === "refuse") {
				for (let k = 0; k < fault.k; k++) receive(k, nextSeq++);
				return { kind: "refused", stored: fault.k, refused: ERR_REFUSAL };
			}
			if (fault.kind === "missing_receipt") {
				for (let k = 0; k < fault.k; k++) receive(k, nextSeq++);
				return { kind: "stored", stored: batches.length };
			}
			if (fault.kind === "reject_after") {
				for (let k = 0; k < fault.m; k++) receive(k, nextSeq++);
				throw ERR_STORAGE;
			}
			if (fault.kind === "reject_and_adopt_throw" || fault.kind === "reject_and_listener_throw" || fault.kind === "reject_and_ext_at_pub") {
				for (let k = 0; k < batches.length; k++) receive(k, nextSeq++);
				throw ERR_STORAGE;
			}
			for (let k = 0; k < batches.length; k++) receive(k, nextSeq++);
			return { kind: "stored", stored: batches.length };
		},
		stored(writes) {
			events.push({ type: "stored", writes });
		},
		publishing(publish) {
			const pos = ++partCursor;
			// Advance partCursor to match the actual part index being published
			// (some parts may have been skipped if stop was set, in which case publishing isn't called)
			if (fault.kind === "unexpected_pub_throw" && fault.actualPosMatch === pos) {
				throw ERR_UNEXPECTED;
			}
			if (fault.kind === "ext_in_publishing" || fault.kind === "reject_and_ext_at_pub") {
				if (fault.actualPosMatch === pos) {
					return new Promise((resolve) => {
						setImmediate(() => {
							sessionFailure = { error: ERR_EXT };
							publish();
							resolve();
						});
					});
				}
			}
			publish();
			return undefined;
		},
		failure() {
			return sessionFailure;
		},
		fail(error, at, own) {
			failCalls.push({ error: errTag(error), at, own: [...own], rawAt: at });
			events.push({ type: "host_fail", error: errTag(error), at, own: [...own] });
			if (sessionFailure === undefined) sessionFailure = { error };
		},
		report(error) {
			reports.push(errTag(error));
		},
	};

	// To trigger faults on a specific part position `i` cleanly regardless of skipped parts,
	// we bind part-specific behavior via a queue of pending part IDs or via context tag!
	// Even cleaner: we attach `{ partPos: i }` to `part.context`!
	const hostWithCtx = {
		...host,
		publishing(publish, ctx) {
			const pos = ctx.partPos;
			if (fault.kind === "unexpected_pub_throw" && fault.pos === pos) {
				throw ERR_UNEXPECTED;
			}
			if ((fault.kind === "ext_in_publishing" || fault.kind === "reject_and_ext_at_pub") && fault.pos === pos) {
				return new Promise((resolve) => {
					setImmediate(() => {
						sessionFailure = { error: ERR_EXT };
						publish();
						resolve();
					});
				});
			}
			publish();
			return undefined;
		},
	};

	const writer = new WriterClass(hostWithCtx);

	// Hold an initial lead part in flight so ALL parts of `shapes` get batched into ONE #flush call!
	let releaseLead;
	const leadEntered = new Promise((res) => {
		const origCommit = hostWithCtx.commit;
		let firstCall = true;
		hostWithCtx.commit = async (batches, receive, ctx) => {
			if (firstCall) {
				firstCall = false;
				res();
				await new Promise((r) => {
					releaseLead = r;
				});
				receive(0, nextSeq++);
				return { kind: "stored", stored: 1 };
			}
			return origCommit(batches, receive, ctx);
		};
	});

	const lead = writer.admit({
		index: 1,
		writes: [{ type: "lead" }],
		keys: ["lead"],
		context: { partPos: -1 },
		publish: () => undefined,
		discard: () => {},
	});
	const leadGate = writer.gate("lead");
	if (fault.kind === "ext_pre_commit" && leadGate) {
		leadGate.then(() => {
			sessionFailure = { error: ERR_EXT };
		});
	}
	await leadEntered;

	const parts = [];
	const gatesBefore = [];
	const gateResolvedAt = [];
	let keyStillRegisteredInPublish = [];

	for (let i = 0; i < shapes.length; i++) {
		const key = `k${i}`;
		const isStored = shapes[i] === "S";
		const p = writer.admit({
			index: indices[i],
			writes: isStored ? [{ type: "w", i }] : undefined,
			keys: [key],
			context: { partPos: i },
			publish(seq) {
				published.push(i);
				events.push({ type: "publish", i, seq });
				// Check W5: key must already be unregistered inside publish()!
				if (writer.gate(key) !== undefined) keyStillRegisteredInPublish.push(i);
				// If ext_at_hop targets the NEXT part (i+1), trigger external failure from a microtask
				// continuation scheduled during part i's publish (runs before hop completes!).
				if (fault.kind === "ext_at_hop" && fault.pos === i + 1) {
					Promise.resolve().then(() => {
						sessionFailure = { error: ERR_EXT };
					});
				}
				if ((fault.kind === "adopt_throw" || fault.kind === "reject_and_adopt_throw") && fault.pos === i) {
					return { kind: "adoption", error: ERR_ADOPT };
				}
				if ((fault.kind === "listener_throw" || fault.kind === "reject_and_listener_throw") && fault.pos === i) {
					return { kind: "listener", error: ERR_LISTENER };
				}
				return undefined;
			},
			discard() {
				discarded.push(i);
				events.push({ type: "discard", i });
			},
		});
		parts.push(p);
		const g = writer.gate(key);
		gatesBefore.push(g);
		if (g) {
			g.then(() => {
				gateResolvedAt.push({ i, sawFailure: sessionFailure !== undefined, failCount: failCalls.length });
			});
		}
	}

	const drainedP = writer.drained();
	releaseLead();
	await lead.outcome;

	// Wait with a 500ms timeout to catch liveness / stranded-promise bugs (W6)!
	const outcomesRaw = await Promise.race([
		Promise.all(
			parts.map((p) =>
				p.outcome.then(
					() => "RESOLVED",
					(e) => errTag(e),
				),
			),
		),
		new Promise((_, rej) => setTimeout(() => rej(new Error("LIVENESS_TIMEOUT: part.outcome hung")), 500)),
	]);

	await Promise.race([
		Promise.all([drainedP, ...gatesBefore.filter(Boolean)]),
		new Promise((_, rej) => setTimeout(() => rej(new Error("LIVENESS_TIMEOUT: gate or drained hung")), 500)),
	]);

	// Let any final microtask / pump settle
	await new Promise((r) => setImmediate(r));

	return {
		published,
		discarded,
		outcomes: outcomesRaw,
		failCalls,
		reports,
		unpublishedLeft: writer.unpublished,
		keyStillRegisteredInPublish,
		gateResolvedAt,
		events,
	};
}

function generateScenarios() {
	const list = [];
	const allShapes = [];
	for (let len = 1; len <= 3; len++) {
		for (let mask = 0; mask < 1 << len; mask++) {
			const shapes = [];
			for (let b = 0; b < len; b++) shapes.push((mask >> b) & 1 ? "H" : "S");
			allShapes.push(shapes);
		}
	}

	for (const shapes of allShapes) {
		const nStored = shapes.filter((s) => s === "S").length;
		const faults = [{ kind: "clean" }, { kind: "ext_pre_commit" }];
		if (nStored > 0) {
			faults.push({ kind: "ext_in_flight" });
			for (let k = 0; k < nStored; k++) {
				faults.push({ kind: "refuse", k });
				faults.push({ kind: "missing_receipt", k });
			}
			for (let m = 0; m <= nStored; m++) {
				faults.push({ kind: "reject_after", m });
				faults.push({ kind: "reject_and_ext_in_flight", m });
			}
		}
		for (let pos = 0; pos < shapes.length; pos++) {
			faults.push({ kind: "adopt_throw", pos });
			faults.push({ kind: "listener_throw", pos });
			faults.push({ kind: "ext_in_publishing", pos });
			faults.push({ kind: "unexpected_pub_throw", pos });
			if (pos > 0) faults.push({ kind: "ext_at_hop", pos });
			if (nStored > 0) {
				faults.push({ kind: "reject_and_adopt_throw", pos });
				faults.push({ kind: "reject_and_listener_throw", pos });
				faults.push({ kind: "reject_and_ext_at_pub", pos });
			}
		}
		for (const fault of faults) list.push({ shapes, fault });
	}
	return list;
}

export async function runSuite(WriterClass, { verbose = true } = {}) {
	const scenarios = generateScenarios();
	const discrepancies = [];
	let livenessFailures = 0;
	let keyOrderViolations = 0;
	let undefinedFailAt = 0;

	for (const { shapes, fault } of scenarios) {
		const exp = expectedBySpec(shapes, fault);
		let act;
		try {
			act = await runWriterScenario(WriterClass, shapes, fault);
		} catch (e) {
			livenessFailures++;
			discrepancies.push({ shapes, fault, kind: "LIVENESS", detail: e.message });
			continue;
		}

		if (act.unpublishedLeft !== 0) {
			livenessFailures++;
			discrepancies.push({ shapes, fault, kind: "UNPUBLISHED_LEAK", unpublishedLeft: act.unpublishedLeft });
		}
		if (act.keyStillRegisteredInPublish.length > 0) {
			keyOrderViolations++;
			discrepancies.push({ shapes, fault, kind: "KEY_STILL_REGISTERED", at: act.keyStillRegisteredInPublish });
		}
		for (const fc of act.failCalls) {
			if (fc.rawAt === undefined) {
				undefinedFailAt++;
				discrepancies.push({ shapes, fault, kind: "UNDEFINED_FAIL_AT", failCalls: act.failCalls, exp, act });
			}
		}

		const pubMatch = JSON.stringify(act.published) === JSON.stringify(exp.published);
		const outMatch = JSON.stringify(act.outcomes) === JSON.stringify(exp.outcomes);
		const failAtMatch =
			!exp.hostFailCalled ||
			(act.failCalls.length > 0 && act.failCalls[0].at === exp.failAt && act.failCalls[0].error === errTag(exp.failError));

		if (!pubMatch || !outMatch || !failAtMatch) {
			discrepancies.push({
				shapes: shapes.join(""),
				fault,
				kind: "SPEC_MISMATCH",
				pubMatch,
				outMatch,
				failAtMatch,
				exp: { published: exp.published, outcomes: exp.outcomes, failError: errTag(exp.failError), failAt: exp.failAt, failOwn: exp.failOwn },
				act: { published: act.published, outcomes: act.outcomes, failCalls: act.failCalls },
			});
		}
	}

	if (verbose) {
		console.log(`Executed ${scenarios.length} exhaustive Writer fault scenarios.`);
		console.log(`Liveness/leak failures: ${livenessFailures}`);
		console.log(`Key-unregistration order violations: ${keyOrderViolations}`);
		console.log(`Undefined fail(error, at, own) calls: ${undefinedFailAt}`);
		console.log(`Total discrepancies vs. independent W1-W6 oracle: ${discrepancies.length}`);

		// Group discrepancies by (fault.kind, shapes pattern)
		const byKind = new Map();
		for (const d of discrepancies) {
			const k = `${d.kind} :: ${d.fault.kind}`;
			if (!byKind.has(k)) byKind.set(k, []);
			byKind.get(k).push(d);
		}
		console.log("\n=== Discrepancy Clusters ===");
		for (const [k, items] of byKind) {
			console.log(`\n[${k}] (${items.length} case(s)) — minimal witness:`);
			console.log(JSON.stringify(items[0], null, 2));
		}
	}

	return { total: scenarios.length, livenessFailures, keyOrderViolations, undefinedFailAt, discrepancies };
}

/**
 * End-to-end check on REAL shipping SessionImpl + MemoryStorage:
 * verifies whether the Writer discrepancies manifest through public Session.commit() API!
 */
async function runRealSessionChecks() {
	console.log("\n=== Real SessionImpl + MemoryStorage End-to-End Witnesses ===");
	const Note = defineDoc({
		checkpointWhen: () => false,
		kind: "sim.note",
		version: 1,
		scope: "conversation",
		history: "latest",
		fork: "initial",
		initial: () => ({ n: 0 }),
	});
	const DEFERRED = { persistence: { kind: "deferred", withinMs: Number.POSITIVE_INFINITY } };

	class FaultStorage extends MemoryStorage {
		constructor() {
			super();
			this.holdNext = false;
			this.rejectCall = -1;
			this.rejectAfterReceipts = 0; // how many receipts to fire before throwing
			this.callCount = 0;
			this.entered = null;
			this.release = null;
		}
		hold() {
			this.holdNext = true;
			const entered = Promise.withResolvers();
			const gate = Promise.withResolvers();
			this.entered = entered;
			this.gate = gate;
			return { entered: entered.promise, release: () => gate.resolve() };
		}
		async commit(batches, receive, context) {
			const idx = this.callCount++;
			if (this.holdNext) {
				this.holdNext = false;
				this.entered.resolve();
				await this.gate.promise;
			}
			if (idx === this.rejectCall) {
				if (this.rejectAfterReceipts > 0) {
					const prefix = batches.slice(0, this.rejectAfterReceipts);
					await super.commit(prefix, receive, context);
				}
				throw ERR_STORAGE;
			}
			return super.commit(batches, receive, context);
		}
	}

	// Witness A: [held1, read_between, stored2] where stored2's commit() rejects (0 receipts)
	{
		const storage = new FaultStorage();
		const session = new SessionImpl(storage, Date.now, () => 600_000);
		const [c1, c2] = await session.commit(async (tx) => {
			const a = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
			const b = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
			(await tx.doc(Note, a)).n = 1;
			return [a, b];
		}, CTX);
		const published = [];
		session.followCommits((p) => published.push(p.kind));

		const h = storage.hold();
		const lead = session.commit(async (tx) => {
			await tx.appendEntry(c2, { kind: "lead" });
		}, CTX);
		await h.entered;

		// Admitted while lead is in flight: [held1 (on c1), read_between (no write), stored2 (on c2)]
		const held1 = session.commit(async (tx) => {
			(await tx.doc(Note, c1)).n = 42;
			return "held-ok";
		}, CTX, DEFERRED);
		const readBetween = session.commit(async () => "read-ok", CTX);
		const stored2 = session.commit(async (tx) => {
			await tx.appendEntry(c2, { kind: "stored2" });
			return "stored-ok";
		}, CTX);
		held1.catch(() => {});
		readBetween.catch(() => {});
		stored2.catch(() => {});

		await new Promise((r) => setTimeout(r, 15));
		storage.rejectCall = storage.callCount; // reject the [stored2] batch with 0 receipts
		storage.rejectAfterReceipts = 0;
		h.release();

		const [rLead, rHeld1, rRead, rStored2] = await Promise.allSettled([lead, held1, readBetween, stored2]);
		const wAOk =
			rLead.status === "fulfilled" &&
			rHeld1.status === "fulfilled" &&
			rRead.status === "fulfilled" &&
			rStored2.status === "rejected" &&
			rStored2.reason === ERR_STORAGE;
		console.log("\nWitness A ([held1, readBetween, stored2], commit([stored2]) rejects with 0 receipts):");
		console.log("  lead:       ", rLead.status === "fulfilled" ? "RESOLVED" : errTag(rLead.reason));
		console.log("  held1:      ", rHeld1.status === "fulfilled" ? "RESOLVED" : errTag(rHeld1.reason));
		console.log("  readBetween:", rRead.status === "fulfilled" ? "RESOLVED" : errTag(rRead.reason));
		console.log("  stored2:    ", rStored2.status === "fulfilled" ? "RESOLVED" : errTag(rStored2.reason));
		console.log("  published kinds:", published);
		console.log(
			wAOk
				? "  VERDICT: PASS (held1 & readBetween before failing stored2 kept their own outcomes)."
				: "  VERDICT: BUG — held1 published in memory yet rejected with stored2's STORAGE_REJECT, and readBetween was poisoned to SessionFailed!",
		);
	}

	// Witness B: [stored1, held2] where commit([stored1]) fires receipt(0) then rejects!
	{
		const storage = new FaultStorage();
		const session = new SessionImpl(storage, Date.now, () => 600_000);
		const [c1, c2] = await session.commit(async (tx) => {
			const a = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
			const b = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
			(await tx.doc(Note, b)).n = 1;
			return [a, b];
		}, CTX);
		const published = [];
		session.followCommits((p) => published.push(p.kind));
		const docObserved = [];
		const obs = await session.observeDoc(
			Note,
			c2,
			{
				advance(call) {
					docObserved.push(call.value.n);
				},
				end() {},
			},
			CTX,
		);

		const h = storage.hold();
		const lead = session.commit(async (tx) => {
			await tx.appendEntry(c1, { kind: "lead" });
		}, CTX);
		await h.entered;

		const stored1 = session.commit(async (tx) => {
			await tx.appendEntry(c1, { kind: "stored1" });
		}, CTX);
		const held2 = session.commit(async (tx) => {
			(await tx.doc(Note, c2)).n = 99;
		}, CTX, DEFERRED);
		stored1.catch(() => {});
		held2.catch(() => {});

		await new Promise((r) => setTimeout(r, 15));
		storage.rejectCall = storage.callCount;
		storage.rejectAfterReceipts = 1; // stored1 gets receipt, then commit() rejects!
		h.release();

		const [rLead, rStored1, rHeld2] = await Promise.allSettled([lead, stored1, held2]);
		obs.detach();
		const wBOk =
			rLead.status === "fulfilled" &&
			rStored1.status === "rejected" &&
			rStored1.reason === ERR_STORAGE &&
			rHeld2.status === "rejected" &&
			rHeld2.reason instanceof SessionFailed &&
			docObserved.length === 0 &&
			!published.includes("memory");
		console.log("\nWitness B ([stored1, held2], commit([stored1]) receives receipt(0) then rejects):");
		console.log("  lead:   ", rLead.status === "fulfilled" ? "RESOLVED" : errTag(rLead.reason));
		console.log("  stored1:", rStored1.status === "fulfilled" ? "RESOLVED" : errTag(rStored1.reason));
		console.log("  held2:  ", rHeld2.status === "fulfilled" ? "RESOLVED" : errTag(rHeld2.reason));
		console.log("  published kinds:", published);
		console.log("  Note(c2) observer saw values:", docObserved);
		console.log(
			wBOk
				? "  VERDICT: PASS (held2 behind failing stored1 stayed unpublished and rejected with SessionFailed)."
				: "  VERDICT: BUG — held2 came after failing stored1, was never stored, yet published to observers (n=99) and rejected with STORAGE_REJECT!",
		);
	}
}

if (import.meta.url === `file://${process.argv[1]}`) {
	await runSuite(Writer, { verbose: true });
	await runRealSessionChecks();
}
