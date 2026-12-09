// Stage 3A · Runs the 369-scenario exhaustive WriterHost fault simulator AND real SessionImpl
// (Witness A, Witness B, bundled Node SQLite Bug 1 repro) directly against the Dafny-compiled
// VerifiedWriter without modifying PI_ROOT.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { registerHooks } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { installPiLoader, PI_ROOT } from "../01-writer-group-commit/pi-loader.mjs";

const DIR = path.dirname(new URL(import.meta.url).pathname);
const VERIFIED_WRITER_URL = pathToFileURL(path.join(DIR, "verified-writer.mjs")).href;

installPiLoader();
// Redirect Pi Durable's internal import of `src/session/writer.ts` to our Dafny-backed VerifiedWriter.
registerHooks({
	resolve(specifier, context, nextResolve) {
		if (
			(specifier === "./writer.ts" || specifier.endsWith("/session/writer.ts")) &&
			!context.parentURL?.includes("verified-writer.mjs")
		) {
			return { url: VERIFIED_WRITER_URL, shortCircuit: true };
		}
		return nextResolve(specifier, context);
	},
});

const { VerifiedWriter } = await import("./verified-writer.mjs");
const { runSuite } = await import("../01-writer-group-commit/writer-sim.mjs");
const { SessionImpl } = await import(path.join(PI_ROOT, "packages/durable/src/session/session.ts"));
const { MemoryStorage } = await import(path.join(PI_ROOT, "packages/durable/src/storage/memory.ts"));
const { openNodeSqliteStorage } = await import(path.join(PI_ROOT, "packages/durable/src/storage/sqlite/node.ts"));
const { defineDoc } = await import(path.join(PI_ROOT, "packages/durable/src/documents.ts"));
const { SessionFailed } = await import(path.join(PI_ROOT, "packages/durable/src/errors.ts"));
const { BACKGROUND_CONTEXT: CTX } = await import("@earendil-works/chord/context");

console.log("=== 1. 369-scenario exhaustive WriterHost fault simulator on Dafny VerifiedWriter ===");
const t0 = Date.now();
const sim = await runSuite(VerifiedWriter, { verbose: true });
console.log(`Elapsed: ${((Date.now() - t0) / 1000).toFixed(2)}s`);
assert.equal(sim.livenessFailures, 0, "Expected 0 liveness failures");
assert.equal(sim.keyOrderViolations, 0, "Expected 0 key-order violations");
assert.equal(sim.undefinedFailAt, 0, "Expected 0 undefined failAt calls");
assert.equal(sim.discrepancies.length, 0, "Expected 0 discrepancies against W1-W6 spec");

console.log("\n=== 2. Real SessionImpl + bundled openNodeSqliteStorage Bug 1 check ===");
const Note = defineDoc({
	checkpointWhen: () => false,
	kind: "dafny.note",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ n: 0 }),
});
const DEFERRED = { persistence: { kind: "deferred", withinMs: Number.POSITIVE_INFINITY } };

{
	const dir = mkdtempSync(path.join(tmpdir(), "pi-dafny-sqlite-"));
	const dbPath = path.join(dir, "store.sqlite");
	try {
		const storage = await openNodeSqliteStorage(dbPath, { busyTimeoutMs: 0 });
		const session = new SessionImpl(storage, Date.now, () => 600_000);
		const [a, b] = await session.commit(async (tx) => {
			const ca = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
			const cb = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
			(await tx.doc(Note, ca)).n = 1;
			return [ca, cb];
		}, CTX);
		const raw = new DatabaseSync(dbPath);
		raw.exec(
			"CREATE TRIGGER fail_second_entry BEFORE INSERT ON entries " +
				"WHEN (SELECT count(*) FROM entries) >= 1 " +
				"BEGIN SELECT RAISE(ABORT, 'sqlite write failure'); END;",
		);
		raw.close();

		const published = [];
		session.followCommits((p) => published.push(p.kind));
		const seenNote = [];
		const obs = await session.observeDoc(Note, a, { advance(c) { seenNote.push(c.value.n); }, end() {} }, CTX);

		const lead = session.commit((tx) => tx.appendEntry(b, { kind: "lead" }), CTX);
		const held1 = session.commit(async (tx) => { (await tx.doc(Note, a)).n = 42; return "held-ok"; }, CTX, DEFERRED);
		const readBetween = session.commit(() => "read-ok", CTX);
		const stored2 = session.commit((tx) => tx.appendEntry(b, { kind: "stored2" }), CTX);
		for (const p of [lead, held1, readBetween, stored2]) p.catch(() => {});

		const [rLead, rHeld, rRead, rStored] = await Promise.allSettled([lead, held1, readBetween, stored2]);
		obs.detach();
		assert.equal(rLead.status, "fulfilled");
		assert.equal(rHeld.status, "fulfilled");
		assert.equal(rHeld.value, "held-ok");
		assert.equal(rRead.status, "fulfilled");
		assert.equal(rRead.value, "read-ok");
		assert.equal(rStored.status, "rejected");
		assert.ok(!(rStored.reason instanceof SessionFailed));
		assert.deepEqual(published, ["stored", "memory"]);
		assert.deepEqual(seenNote, [42]);
		await session.close(CTX);
		console.log("PASS: SQLite Bug 1 check (held1 & readBetween resolved, stored2 rejected with sqlite error).");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

console.log("\n=== 3. Real SessionImpl + receipt-then-reject Bug 2 check ===");
{
	const ERR_NET = new Error("NET_DROP_AFTER_RECEIPT");
	class ReceiptThenRejectStorage extends MemoryStorage {
		constructor() {
			super();
			this.callCount = 0;
			this.holdNext = false;
			this.rejectCall = -1;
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
				await super.commit(batches, receive, context);
				throw ERR_NET;
			}
			return super.commit(batches, receive, context);
		}
	}

	const storage = new ReceiptThenRejectStorage();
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
	const obs = await session.observeDoc(Note, c2, { advance(c) { docObserved.push(c.value.n); }, end() {} }, CTX);

	const h = storage.hold();
	const lead = session.commit((tx) => tx.appendEntry(c1, { kind: "lead" }), CTX);
	await h.entered;
	const stored1 = session.commit((tx) => tx.appendEntry(c1, { kind: "stored1" }), CTX);
	const held2 = session.commit(async (tx) => { (await tx.doc(Note, c2)).n = 99; }, CTX, DEFERRED);
	stored1.catch(() => {});
	held2.catch(() => {});
	await new Promise((r) => setTimeout(r, 15));
	storage.rejectCall = storage.callCount;
	h.release();

	const [rLead, rStored1, rHeld2] = await Promise.allSettled([lead, stored1, held2]);
	obs.detach();
	assert.equal(rLead.status, "fulfilled");
	assert.equal(rStored1.status, "rejected");
	assert.equal(rStored1.reason, ERR_NET);
	assert.equal(rHeld2.status, "rejected");
	assert.ok(rHeld2.reason instanceof SessionFailed);
	assert.deepEqual(published, ["stored", "stored"]);
	assert.deepEqual(docObserved, []);
	console.log("PASS: Receipt-then-reject Bug 2 check (held2 stayed unpublished, observeDoc saw []).");
}

console.log("\nALL STAGE 3A VERIFIED-WRITER CHECKS PASSED!");
