// Stage 4A · Standalone repro of low-severity readOnly edge-case bug on real NodeExecutionEnv
//
// Finding (packages/durable/src/storage/jsonl/storage.ts:666, 961, 969-972):
//   `readLines()` records `this.mainSize = bytes.length` INCLUDING any torn final line.
//   `mainChanged()` only checks `fileInfo(mainPath).size !== this.mainSize`.
//   If a readOnly open starts on a crashed store with an L-byte torn tail in `main.jsonl`,
//   and a concurrent writable open truncates that torn tail and commits a reclaiming marker
//   whose byte length is also L, `main.jsonl` returns to the exact same byte size `this.mainSize`.
//   `mainChanged()` returns `false`, so `JsonlStorage.open(..., { readOnly: true })` throws a
//   false `JsonlCorruptionError` without retrying — even though the store is completely healthy.
import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { installPiLoader, PI_ROOT } from "../01-writer-group-commit/pi-loader.mjs";

installPiLoader();

const { JsonlStorage, JsonlCorruptionError } = await import(
	path.join(PI_ROOT, "packages/durable/src/storage/jsonl/storage.ts")
);
const { NodeExecutionEnv } = await import(path.join(PI_ROOT, "packages/durable/src/env/node.ts"));
const { idFromNumber } = await import(path.join(PI_ROOT, "packages/durable/src/ids.ts"));
const { ROOT_CONVERSATION_ID } = await import(path.join(PI_ROOT, "packages/durable/src/types.ts"));
const { BACKGROUND_CONTEXT: CTX } = await import("@earendil-works/chord/context");

class RacingEnv extends NodeExecutionEnv {
	mainReads = 0;
	constructor(directory, triggerFile, race) {
		super({ cwd: directory });
		this.triggerFile = triggerFile;
		this.race = race;
	}
	async readBinaryFile(filePath, ctx) {
		if (path.basename(filePath) === "main.jsonl") this.mainReads++;
		if (path.basename(filePath) === this.triggerFile && this.race !== undefined) {
			const fn = this.race;
			this.race = undefined;
			await fn();
		}
		return super.readBinaryFile(filePath, ctx);
	}
}

const dir = await mkdtemp(path.join(tmpdir(), "pi-jsonl-ro-equalsize-"));
const docId = idFromNumber(10);

try {
	// 1. Writer #1 creates a current-only document at seq 1, then closes cleanly.
	const env1 = new NodeExecutionEnv({ cwd: dir });
	const w1 = await JsonlStorage.open(dir, env1, CTX, { fsync: true });
	await w1.commit(
		[
			[
				{ type: "conversation", value: { id: ROOT_CONVERSATION_ID, ownership: { kind: "ownerless" } } },
				{
					type: "document.create",
					record: {
						id: docId,
						kind: "repro.latest",
						scope: { kind: "conversation", conversationId: ROOT_CONVERSATION_ID },
						history: "latest",
						fork: "initial",
					},
					content: { kind: "base", version: 1, value: { text: "v1" } },
				},
			],
		],
		() => {},
		CTX,
	);
	await w1.close(CTX);

	// 2. Simulate a crashed write leaving an unterminated torn line of exact byte length L
	//    matching the serialized marker of a seq 2 base-reclaiming commit on docId.
	const seq2Marker =
		JSON.stringify({
			format: 1,
			type: "commit",
			seq: 2,
			writes: [{ type: "document.change", id: docId, ordinal: 0 }],
		}) + "\n";
	const L = Buffer.byteLength(seq2Marker, "utf8");
	const tornTail = ('{"format":1,"type":"commit","seq":2,"writes":[{"type":"entry","value":{"id":99,"p":"' + "x".repeat(L)).slice(0, L);
	assert.equal(Buffer.byteLength(tornTail, "utf8"), L);
	await appendFile(path.join(dir, "main.jsonl"), tornTail, "utf8");

	// 3. A readOnly viewer reads main.jsonl (mainSize = S_clean + L, skipping the torn tail).
	//    Before it reads doc-10.jsonl, Writer #2 opens (truncating the L-byte torn tail back to S_clean)
	//    and commits seq 2 (base checkpoint -> writes L bytes to main.jsonl and reclaims doc-10.jsonl!).
	const racingEnv = new RacingEnv(dir, `doc-${docId}.jsonl`, async () => {
		const env2 = new NodeExecutionEnv({ cwd: dir });
		const w2 = await JsonlStorage.open(dir, env2, CTX, { fsync: true });
		await w2.commit(
			[[{ type: "document.change", id: docId, content: { kind: "base", version: 1, value: { text: "v2-reclaimed" } } }]],
			() => {},
			CTX,
		);
		await w2.close(CTX);
	});

	let caught = null;
	try {
		const viewer = await JsonlStorage.open(dir, racingEnv, CTX, { readOnly: true });
		await viewer.close(CTX);
	} catch (e) {
		caught = e;
	}

	assert.ok(caught instanceof JsonlCorruptionError, `Expected JsonlCorruptionError, got ${caught}`);
	assert.equal(racingEnv.mainReads, 1, "mainChanged() returned false so viewer never retried");

	// 4. Confirm the directory itself is 100% healthy right afterward.
	const healthy = await JsonlStorage.open(dir, new NodeExecutionEnv({ cwd: dir }), CTX, { readOnly: true });
	const doc = await healthy.document(docId, "current", CTX);
	assert.equal(doc?.value?.text, "v2-reclaimed");
	await healthy.close(CTX);

	console.log("REPRODUCED (real NodeExecutionEnv, real temp dir):");
	console.log(`  readOnly open threw: ${caught.name}: ${caught.message} (mainReads=${racingEnv.mainReads}, no retry)`);
	console.log(`  Immediate fresh readOnly open succeeded: doc.value.text = "${doc.value.text}" (store is healthy)`);
} finally {
	await rm(dir, { recursive: true, force: true });
}
