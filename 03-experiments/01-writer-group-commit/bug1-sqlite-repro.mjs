// Standalone Bug 1 reproduction using Pi Durable's unmodified bundled Node SQLite adapter
// (openNodeSqliteStorage) with zero Storage mocks or wrappers.
// Run on clean baseline:
//   node 03-experiments/01-writer-group-commit/bug1-sqlite-repro.mjs
// Run on a patched Pi checkout:
//   PI_ROOT=/path/to/patched-pi \
//     node 03-experiments/01-writer-group-commit/bug1-sqlite-repro.mjs
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { installPiLoader, PI_ROOT } from "./pi-loader.mjs";

installPiLoader();

const { openNodeSqliteStorage } = await import(join(PI_ROOT, "packages/durable/src/storage/sqlite/node.ts"));
const { SessionImpl } = await import(join(PI_ROOT, "packages/durable/src/session/session.ts"));
const { defineDoc } = await import(join(PI_ROOT, "packages/durable/src/documents.ts"));
const { SessionFailed } = await import(join(PI_ROOT, "packages/durable/src/errors.ts"));
const { BACKGROUND_CONTEXT: ctx } = await import("@earendil-works/chord/context");

const Note = defineDoc({
	checkpointWhen: () => false,
	kind: "repro.note",
	version: 1,
	scope: "conversation",
	history: "latest",
	fork: "initial",
	initial: () => ({ n: 0 }),
});
const DEFERRED = { persistence: { kind: "deferred", withinMs: Number.POSITIVE_INFINITY } };

const dir = mkdtempSync(join(tmpdir(), "pi-bug1-sqlite-"));
const dbPath = join(dir, "store.sqlite");
try {
	const storage = await openNodeSqliteStorage(dbPath, { busyTimeoutMs: 0 });
	const session = new SessionImpl(storage, Date.now, () => 600_000);
	const [a, b] = await session.commit(async (tx) => {
		const ca = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
		const cb = (await tx.createConversation({ ownership: { kind: "ownerless" } })).id;
		(await tx.doc(Note, ca)).n = 1;
		return [ca, cb];
	}, ctx);

	// Make the second entry insert fail in SQLite without modifying or wrapping SqliteStorage.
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
	const obs = await session.observeDoc(
		Note,
		a,
		{
			advance(c) {
				seenNote.push(c.value.n);
			},
			end() {},
		},
		ctx,
	);

	// Queue lead (goes into flight immediately) + [held1, readBetween, stored2] (batched while lead is in flight).
	const lead = session.commit((tx) => tx.appendEntry(b, { kind: "lead" }), ctx);
	const held1 = session.commit(
		async (tx) => {
			(await tx.doc(Note, a)).n = 42;
			return "held-ok";
		},
		ctx,
		DEFERRED,
	);
	const readBetween = session.commit(() => "read-ok", ctx);
	const stored2 = session.commit((tx) => tx.appendEntry(b, { kind: "stored2" }), ctx);
	for (const p of [lead, held1, readBetween, stored2]) p.catch(() => {});

	const [rLead, rHeld, rRead, rStored] = await Promise.allSettled([lead, held1, readBetween, stored2]);
	obs.detach();

	const fmt = (r) =>
		r.status === "fulfilled"
			? `RESOLVED (${r.value ?? "void"})`
			: r.reason instanceof SessionFailed
				? `SessionFailed(${r.reason.cause?.message ?? r.reason.cause})`
				: `REJECTED (${r.reason?.message ?? r.reason})`;

	const ok =
		rLead.status === "fulfilled" &&
		rHeld.status === "fulfilled" &&
		rRead.status === "fulfilled" &&
		rStored.status === "rejected" &&
		!(rStored.reason instanceof SessionFailed);

	console.log(`PI_ROOT:      ${PI_ROOT}`);
	console.log(`lead:         ${fmt(rLead)}`);
	console.log(`held1:        ${fmt(rHeld)}`);
	console.log(`readBetween:  ${fmt(rRead)}`);
	console.log(`stored2:      ${fmt(rStored)}`);
	console.log(`published:    ${JSON.stringify(published)}`);
	console.log(`observeDoc:   ${JSON.stringify(seenNote)}`);
	console.log(`VERDICT:      ${ok ? "PASS (Bug 1 fixed)" : "BUG 1 REPRODUCED"}`);
	await session.close(ctx);
} finally {
	rmSync(dir, { recursive: true, force: true });
}
