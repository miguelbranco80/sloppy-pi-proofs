// Stage 4A · Deterministic two-tier POSIX power-loss & crash-simulating FileSystem
// driving real shipping packages/durable/src/storage/jsonl/storage.ts (read-only pin 64dec65b9).
//
// Models:
//   - Volatile OS page cache (vDirs, vInodes) vs. durable disk platter (dDirs, dInodes)
//   - Power loss at EVERY syscall with adversarial out-of-order OS writeback:
//       (a) pure durable disk (all unflushed writes/dir-ops dropped)
//       (b) process crash (volatile page cache survives)
//       (c) torn-write UTF-8 / mid-JSON tail on the dirty file
//       (d) marker-flushed-early (main.jsonl volatile flushed while unflushed sidecars/dirs stay durable)
//       (e) dir-flushed-early (dirty dir renames/removes flushed while unflushed main/reclaim bytes stay durable)
//   - Double-crash chains (crash -> writable reopen -> more commits -> crash again -> reopen)
//   - Concurrent readOnly: true opens racing a live writer between main.jsonl and sidecar reads
//   - Injected FileError failures at every append/flush/reclaim syscall
import assert from "node:assert/strict";
import path from "node:path";
import { installPiLoader, PI_ROOT } from "../01-writer-group-commit/pi-loader.mjs";

installPiLoader();

const { JsonlStorage, JsonlCorruptionError, JsonlStoragePoisonedError } = await import(
	path.join(PI_ROOT, "packages/durable/src/storage/jsonl/storage.ts")
);
const { MemoryStorage } = await import(path.join(PI_ROOT, "packages/durable/src/storage/memory.ts"));
const { FileError, ok, err } = await import(path.join(PI_ROOT, "packages/durable/src/env/index.ts"));
const { idFromNumber } = await import(path.join(PI_ROOT, "packages/durable/src/ids.ts"));
const { ROOT_CONVERSATION_ID } = await import(path.join(PI_ROOT, "packages/durable/src/types.ts"));
const { BACKGROUND_CONTEXT: CTX } = await import("@earendil-works/chord/context");

const encoder = new TextEncoder();

function toBytes(content) {
	return typeof content === "string" ? encoder.encode(content) : new Uint8Array(content);
}

function concatBytes(a, b) {
	const out = new Uint8Array(a.length + b.length);
	out.set(a, 0);
	out.set(b, a.length);
	return out;
}

function cloneDirMap(dirs) {
	const out = new Map();
	for (const [d, entries] of dirs) {
		const m = new Map();
		for (const [name, e] of entries) m.set(name, { ...e });
		out.set(d, m);
	}
	return out;
}

function cloneInodeMap(inodes) {
	const out = new Map();
	for (const [id, bytes] of inodes) out.set(id, new Uint8Array(bytes));
	return out;
}

function normPath(p) {
	return path.posix.resolve("/", p);
}

function splitParent(p) {
	const n = normPath(p);
	return [path.posix.dirname(n), path.posix.basename(n)];
}

/**
 * In-memory POSIX-like FileSystem with explicit volatile page cache vs. durable disk platter.
 * Supports snapshotting crash images at every mutating syscall, injecting errors, and pausing
 * syscalls to interleave concurrent `readOnly: true` opens.
 */
export class PowerLossFileSystem {
	constructor(initial = null) {
		this.id = "power-loss-fs";
		this.cwd = "/";
		this.nextInode = initial ? initial.nextInode : 1;
		this.vDirs = initial ? cloneDirMap(initial.vDirs) : new Map([["/", new Map()]]);
		this.dDirs = initial ? cloneDirMap(initial.dDirs) : new Map([["/", new Map()]]);
		this.vInodes = initial ? cloneInodeMap(initial.vInodes) : new Map();
		this.dInodes = initial ? cloneInodeMap(initial.dInodes) : new Map();
		this.log = [];
		this.snapshots = [];
		this.recordSnapshots = false;
		this.failHook = null; // (op, targetPath, callIndex) => FileError | null
		this.afterOpHook = null; // async (op, targetPath) => void
		this.opCounts = new Map();
	}

	/** Create a fresh filesystem initialized directly from a crashed disk image (volatile = durable = image). */
	static fromImage(dirs, inodes, nextInode = 1000) {
		const fs = new PowerLossFileSystem();
		fs.nextInode = nextInode;
		fs.vDirs = cloneDirMap(dirs);
		fs.dDirs = cloneDirMap(dirs);
		fs.vInodes = cloneInodeMap(inodes);
		fs.dInodes = cloneInodeMap(inodes);
		return fs;
	}

	_tick(op, targetPath) {
		const n = (this.opCounts.get(op) ?? 0) + 1;
		this.opCounts.set(op, n);
		this.log.push({ op, path: targetPath, n });
		if (this.failHook) {
			const e = this.failHook(op, targetPath, n);
			if (e) return e;
		}
		return null;
	}

	_recordCrashCheckpoint(op, targetPath, lastWrittenBytes = null) {
		if (!this.recordSnapshots) return;
		this.snapshots.push({
			step: this.log.length,
			op,
			path: targetPath,
			vDirs: cloneDirMap(this.vDirs),
			dDirs: cloneDirMap(this.dDirs),
			vInodes: cloneInodeMap(this.vInodes),
			dInodes: cloneInodeMap(this.dInodes),
			nextInode: this.nextInode,
			lastWrittenBytes,
		});
	}

	_lookupV(p) {
		const n = normPath(p);
		if (n === "/") return { kind: "dir", path: "/" };
		const [parent, name] = splitParent(n);
		const dir = this.vDirs.get(parent);
		if (!dir) return undefined;
		return dir.get(name);
	}

	async absolutePath(p) {
		return ok(normPath(p));
	}

	async joinPath(parts) {
		return ok(path.posix.join(...parts));
	}

	async exists(p) {
		return ok(this._lookupV(p) !== undefined);
	}

	async createDir(p, options) {
		const n = normPath(p);
		const e = this._tick("createDir", n);
		if (e) return err(e);
		const parts = n.split("/").filter(Boolean);
		let cur = "/";
		for (const seg of parts) {
			const next = cur === "/" ? `/${seg}` : `${cur}/${seg}`;
			const parentMap = this.vDirs.get(cur);
			if (!parentMap) return err(new FileError("not_found", `Missing parent ${cur}`, n));
			if (!parentMap.has(seg)) {
				if (!options?.recursive && next !== n) return err(new FileError("not_found", `Missing parent ${next}`, n));
				parentMap.set(seg, { kind: "dir" });
				this.vDirs.set(next, new Map());
			}
			cur = next;
		}
		this._recordCrashCheckpoint("createDir", n);
		if (this.afterOpHook) await this.afterOpHook("createDir", n);
		return ok(undefined);
	}

	async listDir(p) {
		const n = normPath(p);
		const e = this._tick("listDir", n);
		if (e) return err(e);
		const dir = this.vDirs.get(n);
		if (!dir) return err(new FileError("not_found", `No directory ${n}`, n));
		const out = [];
		for (const [name, entry] of dir) {
			const full = n === "/" ? `/${name}` : `${n}/${name}`;
			const size = entry.kind === "file" ? (this.vInodes.get(entry.inodeId)?.length ?? 0) : 0;
			out.push({ name, path: full, kind: entry.kind === "dir" ? "directory" : "file", size, mtimeMs: 0 });
		}
		if (this.afterOpHook) await this.afterOpHook("listDir", n);
		return ok(out);
	}

	async fileInfo(p) {
		const n = normPath(p);
		const e = this._tick("fileInfo", n);
		if (e) return err(e);
		const entry = this._lookupV(n);
		if (!entry) return err(new FileError("not_found", `Not found ${n}`, n));
		const size = entry.kind === "file" ? (this.vInodes.get(entry.inodeId)?.length ?? 0) : 0;
		return ok({
			name: path.posix.basename(n),
			path: n,
			kind: entry.kind === "dir" ? "directory" : "file",
			size,
			mtimeMs: 0,
		});
	}

	async readBinaryFile(p) {
		const n = normPath(p);
		const e = this._tick("readBinaryFile", n);
		if (e) return err(e);
		const entry = this._lookupV(n);
		if (!entry) return err(new FileError("not_found", `Not found ${n}`, n));
		if (entry.kind !== "file") return err(new FileError("is_directory", `Is directory ${n}`, n));
		const bytes = new Uint8Array(this.vInodes.get(entry.inodeId) ?? new Uint8Array(0));
		if (this.afterOpHook) await this.afterOpHook("readBinaryFile", n);
		return ok(bytes);
	}

	async appendFile(p, content) {
		const n = normPath(p);
		const e = this._tick("appendFile", n);
		if (e) return err(e);
		const [parent, name] = splitParent(n);
		const dir = this.vDirs.get(parent);
		if (!dir) return err(new FileError("not_found", `Missing parent ${parent}`, n));
		const add = toBytes(content);
		let entry = dir.get(name);
		if (!entry) {
			const inodeId = this.nextInode++;
			entry = { kind: "file", inodeId };
			dir.set(name, entry);
			this.vInodes.set(inodeId, new Uint8Array(add));
			// Durable inode exists with 0 bytes until flushFile; name is NOT in dDirs until flushDir!
			this.dInodes.set(inodeId, new Uint8Array(0));
		} else {
			const prev = this.vInodes.get(entry.inodeId) ?? new Uint8Array(0);
			this.vInodes.set(entry.inodeId, concatBytes(prev, add));
		}
		this._recordCrashCheckpoint("appendFile", n, add.length);
		if (this.afterOpHook) await this.afterOpHook("appendFile", n);
		return ok(undefined);
	}

	async writeFile(p, content) {
		const n = normPath(p);
		const e = this._tick("writeFile", n);
		if (e) return err(e);
		const [parent, name] = splitParent(n);
		const dir = this.vDirs.get(parent);
		if (!dir) return err(new FileError("not_found", `Missing parent ${parent}`, n));
		const bytes = toBytes(content);
		let entry = dir.get(name);
		if (!entry) {
			const inodeId = this.nextInode++;
			entry = { kind: "file", inodeId };
			dir.set(name, entry);
			this.vInodes.set(inodeId, new Uint8Array(bytes));
			this.dInodes.set(inodeId, new Uint8Array(0));
		} else {
			this.vInodes.set(entry.inodeId, new Uint8Array(bytes));
		}
		this._recordCrashCheckpoint("writeFile", n, bytes.length);
		if (this.afterOpHook) await this.afterOpHook("writeFile", n);
		return ok(undefined);
	}

	async truncateFile(p, size) {
		const n = normPath(p);
		const e = this._tick("truncateFile", n);
		if (e) return err(e);
		const entry = this._lookupV(n);
		if (!entry || entry.kind !== "file") return err(new FileError("not_found", `Not found ${n}`, n));
		const prev = this.vInodes.get(entry.inodeId) ?? new Uint8Array(0);
		const next = new Uint8Array(size);
		next.set(prev.subarray(0, Math.min(prev.length, size)), 0);
		this.vInodes.set(entry.inodeId, next);
		this._recordCrashCheckpoint("truncateFile", n);
		if (this.afterOpHook) await this.afterOpHook("truncateFile", n);
		return ok(undefined);
	}

	async flushFile(p) {
		const n = normPath(p);
		const e = this._tick("flushFile", n);
		if (e) return err(e);
		const entry = this._lookupV(n);
		if (!entry || entry.kind !== "file") return err(new FileError("not_found", `Not found ${n}`, n));
		this.dInodes.set(entry.inodeId, new Uint8Array(this.vInodes.get(entry.inodeId) ?? new Uint8Array(0)));
		this._recordCrashCheckpoint("flushFile", n);
		if (this.afterOpHook) await this.afterOpHook("flushFile", n);
		return ok(undefined);
	}

	async flushDir(p) {
		const n = normPath(p);
		const e = this._tick("flushDir", n);
		if (e) return err(e);
		const dir = this.vDirs.get(n);
		if (!dir) return err(new FileError("not_directory", `Not a directory ${n}`, n));
		const copy = new Map();
		for (const [name, entry] of dir) {
			copy.set(name, { ...entry });
			if (entry.kind === "dir") {
				const childPath = n === "/" ? `/${name}` : `${n}/${name}`;
				if (!this.dDirs.has(childPath)) this.dDirs.set(childPath, new Map());
			}
		}
		this.dDirs.set(n, copy);
		this._recordCrashCheckpoint("flushDir", n);
		if (this.afterOpHook) await this.afterOpHook("flushDir", n);
		return ok(undefined);
	}

	async renameFile(src, dst) {
		const ns = normPath(src);
		const nd = normPath(dst);
		const e = this._tick("renameFile", `${ns}->${nd}`);
		if (e) return err(e);
		const [sp, sname] = splitParent(ns);
		const [dp, dname] = splitParent(nd);
		const sdir = this.vDirs.get(sp);
		const ddir = this.vDirs.get(dp);
		if (!sdir || !ddir || !sdir.has(sname)) return err(new FileError("not_found", `Missing ${ns}`, ns));
		const entry = sdir.get(sname);
		sdir.delete(sname);
		ddir.set(dname, entry);
		this._recordCrashCheckpoint("renameFile", `${ns}->${nd}`);
		if (this.afterOpHook) await this.afterOpHook("renameFile", `${ns}->${nd}`);
		return ok(undefined);
	}

	async remove(p, options) {
		const n = normPath(p);
		const e = this._tick("remove", n);
		if (e) return err(e);
		const [parent, name] = splitParent(n);
		const dir = this.vDirs.get(parent);
		if (!dir || !dir.has(name)) {
			if (options?.force) return ok(undefined);
			return err(new FileError("not_found", `Not found ${n}`, n));
		}
		dir.delete(name);
		this._recordCrashCheckpoint("remove", n);
		if (this.afterOpHook) await this.afterOpHook("remove", n);
		return ok(undefined);
	}
}

/** Prune directory entries not reachable from `/` on a crashed disk image. */
function pruneReachableDirs(dirs) {
	const out = new Map();
	const root = dirs.get("/");
	if (!root) return new Map([["/", new Map()]]);
	const walk = (dirPath) => {
		const entries = dirs.get(dirPath);
		if (!entries) return;
		const copy = new Map();
		out.set(dirPath, copy);
		for (const [name, entry] of entries) {
			copy.set(name, { ...entry });
			if (entry.kind === "dir") {
				const childPath = dirPath === "/" ? `/${name}` : `${dirPath}/${name}`;
				if (dirs.has(childPath)) walk(childPath);
				else out.set(childPath, new Map());
			}
		}
	};
	walk("/");
	return out;
}

/** Generate adversarial POSIX crash images from one captured checkpoint. */
function crashImagesFromSnapshot(snap, storeDir) {
	const images = [];
	const mainPath = path.posix.join(storeDir, "main.jsonl");
	const dDirsClean = pruneReachableDirs(snap.dDirs);
	const vDirsClean = pruneReachableDirs(snap.vDirs);

	// 1. Pure durable disk image (all unflushed writes and dir entries lost)
	images.push({ kind: "pure_durable", dirs: dDirsClean, inodes: snap.dInodes });

	// 2. Pure volatile image (process crash, OS stays up)
	images.push({ kind: "process_crash_volatile", dirs: vDirsClean, inodes: snap.vInodes });

	// 3. Adversarial out-of-order OS writeback A:
	//    OS flushes main.jsonl's volatile bytes (and its parent dir entry + path to storeDir if present)
	//    while ALL other unflushed sidecars and directory renames/creates remain at their durable state!
	{
		const vDirEntries = vDirsClean.get(storeDir);
		const mainEntry = vDirEntries?.get("main.jsonl");
		if (mainEntry && mainEntry.kind === "file") {
			const dirs = cloneDirMap(dDirsClean);
			// Ensure path segments down to storeDir exist in dirs (OS flushed dir path + main.jsonl, not sidecars)
			let cur = "/";
			for (const seg of storeDir.split("/").filter(Boolean)) {
				const next = cur === "/" ? `/${seg}` : `${cur}/${seg}`;
				if (!dirs.has(cur)) dirs.set(cur, new Map());
				if (!dirs.get(cur).has(seg)) dirs.get(cur).set(seg, { kind: "dir" });
				if (!dirs.has(next)) dirs.set(next, new Map());
				cur = next;
			}
			dirs.get(storeDir).set("main.jsonl", { ...mainEntry });
			const inodes = cloneInodeMap(snap.dInodes);
			inodes.set(mainEntry.inodeId, new Uint8Array(snap.vInodes.get(mainEntry.inodeId) ?? new Uint8Array(0)));
			images.push({ kind: "adv_main_flushed_early", dirs, inodes });

			// 3b. Torn main.jsonl (half of the last appended marker landed before crash!)
			if (snap.op === "appendFile" && snap.path === mainPath && snap.lastWrittenBytes > 4) {
				const full = snap.vInodes.get(mainEntry.inodeId);
				const cut = full.length - Math.floor(snap.lastWrittenBytes / 2);
				const tornInodes = cloneInodeMap(snap.dInodes);
				tornInodes.set(mainEntry.inodeId, full.subarray(0, cut));
				images.push({ kind: "adv_torn_main_durable_sidecars", dirs, inodes: tornInodes });

				const tornVolInodes = cloneInodeMap(snap.vInodes);
				tornVolInodes.set(mainEntry.inodeId, full.subarray(0, cut));
				images.push({ kind: "adv_torn_main_volatile", dirs: vDirsClean, inodes: tornVolInodes });
			}
		}
	}

	// 4. Adversarial out-of-order OS writeback B:
	//    OS flushes dirty directory entries (e.g., rename/remove/.reclaim) to disk while unflushed
	//    file data (main.jsonl or .reclaim bytes) stays at durable state!
	{
		images.push({ kind: "adv_dir_flushed_early", dirs: vDirsClean, inodes: snap.dInodes });
	}

	// 5. Torn sidecar write (mid-line / mid-UTF-8 cut on dirty sidecar append)
	if (snap.op === "appendFile" && snap.path !== mainPath && snap.lastWrittenBytes > 4) {
		const [parent, name] = splitParent(snap.path);
		const entry = vDirsClean.get(parent)?.get(name);
		if (entry && entry.kind === "file") {
			const full = snap.vInodes.get(entry.inodeId);
			const cut = full.length - Math.floor(snap.lastWrittenBytes / 2);
			const tornInodes = cloneInodeMap(snap.vInodes);
			tornInodes.set(entry.inodeId, full.subarray(0, cut));
			images.push({ kind: "adv_torn_sidecar", dirs: vDirsClean, inodes: tornInodes });
		}
	}

	return images;
}

/** Dump canonical observable state of any Storage instance for exact prefix equality checks. */
async function dumpStorageState(storage, convIds, docIds, rewindDocIds, taskIds, entryIds) {
	const out = { convs: {}, docs: {}, docsAt1: {}, tasks: {}, entries: {} };
	for (const id of convIds) out.convs[id] = (await storage.conversation(id, CTX)) ?? null;
	for (const id of docIds) {
		const cur = await storage.document(id, "current", CTX);
		out.docs[id] = cur ? { record: cur.record, value: cur.value, version: cur.version } : null;
	}
	for (const id of rewindDocIds) {
		const at1 = await storage.document(id, { kind: "at", seq: 1 }, CTX);
		out.docsAt1[id] = at1 ? { record: at1.record, value: at1.value, version: at1.version } : null;
	}
	for (const id of taskIds) out.tasks[id] = (await storage.task(id, CTX)) ?? null;
	for (const id of entryIds) {
		const e = await storage.entry(id, CTX);
		out.entries[id] = e ? { entry: e.entry, commitSeq: e.commitSeq } : null;
	}
	return JSON.stringify(out);
}

/** Build a rich multi-commit workload exercising every JsonlStorage feature:
 *  - Root conversation + current-only doc (create -> delta -> base/reclaim -> delta -> retire/reclaim)
 *  - Rewindable doc (create -> delta -> base -> retire — must NEVER reclaim history!)
 *  - Live task sidecar (pending -> running -> terminal/reclaim)
 *  - Multi-batch commit([b1, b2]) with base + subsequent delta on same doc + refusal prefix
 *  - UTF-8 multibyte content ("émoji 🚀") to test byte-exact torn-line truncation!
 */
export async function runCrashSuite(StorageClass = JsonlStorage, { verbose = true } = {}) {
	const storeDir = "/store";
	const fs = new PowerLossFileSystem();
	const oracle = new MemoryStorage();

	const conv1 = ROOT_CONVERSATION_ID;
	const docLatest = idFromNumber(10);
	const docRewind = idFromNumber(11);
	const docMulti = idFromNumber(12);
	const task1 = idFromNumber(20);
	const entry1 = idFromNumber(30);
	const entry2 = idFromNumber(31);
	const convIds = [conv1];
	const docIds = [docLatest, docRewind, docMulti];
	const rewindDocIds = [docRewind];
	const taskIds = [task1];
	const entryIds = [entry1, entry2];

	const makeTask = (status, extra = {}) => ({
		id: task1,
		conversationId: conv1,
		kind: "sim.task",
		version: 1,
		input: { label: "🚀" },
		state: status === "terminal"
			? { status: "terminal", outcome: { status: "completed", result: { ok: true } } }
			: { status, checkpoint: { phase: status, ...extra } },
		background: false,
		ownership: { kind: "conversation", conversationId: conv1 },
		createdAt: 1,
		restarts: 0,
		maxRestarts: 3,
	});

	// Open with fsync: true (records open checkpoints too)
	fs.recordSnapshots = true;
	const storage = await StorageClass.open(storeDir, fs, CTX, { fsync: true });

	const validPrefixDumps = new Set();
	const prefixSeqByDump = new Map();
	const recordPrefix = async (seq) => {
		const d = await dumpStorageState(oracle, convIds, docIds, rewindDocIds, taskIds, entryIds);
		validPrefixDumps.add(d);
		if (!prefixSeqByDump.has(d)) prefixSeqByDump.set(d, seq);
	};
	await recordPrefix(0);

	const batchesPlan = [
		// Commit 1: root conversation + latest doc + rewindable doc + live task
		[
			[
				{ type: "conversation", value: { id: conv1, ownership: { kind: "ownerless" } } },
				{
					type: "document.create",
					record: { id: docLatest, kind: "sim.latest", scope: { kind: "conversation", conversationId: conv1 }, history: "latest", fork: "initial" },
					content: { kind: "base", version: 1, value: { text: "v1-héllo-🚀" } },
				},
				{
					type: "document.create",
					record: { id: docRewind, kind: "sim.rewind", scope: { kind: "conversation", conversationId: conv1 }, history: "rewindable", fork: "asOf" },
					content: { kind: "base", version: 1, value: { n: 1 } },
				},
				{ type: "task", value: makeTask("pending") },
			],
		],
		// Commit 2: delta on both docs + task update + entry1
		[
			[
				{ type: "document.change", id: docLatest, content: { kind: "delta", version: 1, ops: [["s", ["text"], "v2-δelta"]] } },
				{ type: "document.change", id: docRewind, content: { kind: "delta", version: 1, ops: [["s", ["n"], 2]] } },
				{ type: "task", value: makeTask("running", { step: 1 }) },
				{ type: "entry", value: { id: entry1, conversationId: conv1, kind: "user", data: { text: "hi" } } },
			],
		],
		// Commit 3: base checkpoint on BOTH docs (reclaims docLatest, MUST NOT reclaim docRewind!)
		[
			[
				{ type: "document.change", id: docLatest, content: { kind: "base", version: 1, value: { text: "v3-base-reclaim" } } },
				{ type: "document.change", id: docRewind, content: { kind: "base", version: 1, value: { n: 3 } } },
			],
		],
		// Commit 4: delta AFTER reclamation on docLatest (tests durableSidecars.delete -> flushDir!) + terminal task (reclaims task sidecar!)
		[
			[
				{ type: "document.change", id: docLatest, content: { kind: "delta", version: 1, ops: [["s", ["text"], "v4-after-reclaim-🚀"]] } },
				{ type: "task", value: makeTask("terminal") },
			],
		],
		// Commit 5 (multi-batch group commit!): batch1 creates docMulti(base) + batch2 updates docMulti(base2, triggers reclaim) + batch3 appends delta3 on docMulti!
		[
			[
				{
					type: "document.create",
					record: { id: docMulti, kind: "sim.multi", scope: { kind: "conversation", conversationId: conv1 }, history: "latest", fork: "initial" },
					content: { kind: "base", version: 1, value: { step: 1 } },
				},
			],
			[
				{ type: "document.change", id: docMulti, content: { kind: "base", version: 1, value: { step: 2 } } },
			],
			[
				{ type: "document.change", id: docMulti, content: { kind: "delta", version: 1, ops: [["s", ["step"], 3]] } },
				{ type: "entry", value: { id: entry2, conversationId: conv1, kind: "assistant", data: { text: "done" } } },
			],
		],
		// Commit 6: retire docLatest (removes sidecar) and retire docRewind (keeps rewindable history!)
		[
			[
				{ type: "document.retire", id: docLatest },
				{ type: "document.retire", id: docRewind },
			],
		],
	];

	let seq = 0;
	for (const batches of batchesPlan) {
		// Record every intermediate prefix inside multi-batch calls too (torn main can recover any prefix!)
		for (const writes of batches) {
			seq++;
			oracle.prepareCommit(writes, seq).apply();
			await recordPrefix(seq);
		}
		const received = [];
		const res = await storage.commit(batches, (i, s) => received.push([i, s]), CTX);
		assert.equal(res.kind, "stored");
		assert.equal(res.stored, batches.length);
	}

	// Verify live final state matches oracle
	const finalLive = await dumpStorageState(storage, convIds, docIds, rewindDocIds, taskIds, entryIds);
	const finalOracle = await dumpStorageState(oracle, convIds, docIds, rewindDocIds, taskIds, entryIds);
	assert.equal(finalLive, finalOracle, "Live JsonlStorage final state must match MemoryStorage oracle");

	const checkpoints = fs.snapshots.slice();
	fs.recordSnapshots = false;

	// --- Test every crash image at every syscall checkpoint (writable + readOnly reopen!) ---
	let totalImages = 0;
	let writableFailures = [];
	let readOnlyFailures = [];
	let doubleCrashFailures = [];

	for (const snap of checkpoints) {
		const images = crashImagesFromSnapshot(snap, storeDir);
		for (const img of images) {
			totalImages++;
			// A. Writable reopen with fsync: true
			try {
				const crashFs = PowerLossFileSystem.fromImage(img.dirs, img.inodes, snap.nextInode);
				const reopened = await StorageClass.open(storeDir, crashFs, CTX, { fsync: true });
				const dump = await dumpStorageState(reopened, convIds, docIds, rewindDocIds, taskIds, entryIds);
				if (!validPrefixDumps.has(dump)) {
					writableFailures.push({
						step: snap.step,
						op: snap.op,
						path: snap.path,
						imageKind: img.kind,
						reason: "RECOVERED_STATE_NOT_A_VALID_COMMITTED_PREFIX",
					});
				} else {
					// Double-crash check on representative images: commit a new entry + doc change after reopen, then crash again!
					if (img.kind === "pure_durable" || img.kind === "adv_torn_sidecar" || img.kind === "adv_torn_main_durable_sidecars") {
						try {
							const recoveredSeq = prefixSeqByDump.get(dump);
							const extraEntry = idFromNumber(900 + snap.step);
							if (recoveredSeq >= 1) {
								crashFs.recordSnapshots = true;
								await reopened.commit([[{ type: "entry", value: { id: extraEntry, conversationId: conv1, kind: "after-crash" } }]], () => {}, CTX);
								// Crash right after the post-recovery commit and reopen again!
								const lastSnap = crashFs.snapshots.at(-1);
								const secondCrashFs = PowerLossFileSystem.fromImage(lastSnap.vDirs, lastSnap.vInodes, lastSnap.nextInode);
								const reopened2 = await StorageClass.open(storeDir, secondCrashFs, CTX, { fsync: true });
								const got = await reopened2.entry(extraEntry, CTX);
								assert.ok(got !== undefined, "Post-recovery commit must survive second reopen");
								await reopened2.close(CTX);
							}
						} catch (e) {
							doubleCrashFailures.push({
								step: snap.step,
								op: snap.op,
								imageKind: img.kind,
								error: e.message,
							});
						}
					}
				}
				await reopened.close(CTX);
			} catch (e) {
				writableFailures.push({
					step: snap.step,
					op: snap.op,
					path: snap.path,
					imageKind: img.kind,
					error: `${e.name}: ${e.message}`,
				});
			}

			// B. Read-only reopen on the EXACT same crash image (only if storeDir exists!)
			if (img.dirs.has(storeDir)) {
				try {
					const roFs = PowerLossFileSystem.fromImage(img.dirs, img.inodes, snap.nextInode);
					const ro = await StorageClass.open(storeDir, roFs, CTX, { readOnly: true });
					const dump = await dumpStorageState(ro, convIds, docIds, rewindDocIds, taskIds, entryIds);
					if (!validPrefixDumps.has(dump)) {
						readOnlyFailures.push({
							step: snap.step,
							op: snap.op,
							path: snap.path,
							imageKind: img.kind,
							reason: "READ_ONLY_NOT_VALID_PREFIX",
						});
					}
					await ro.close(CTX);
				} catch (e) {
					readOnlyFailures.push({
						step: snap.step,
						op: snap.op,
						path: snap.path,
						imageKind: img.kind,
						error: `${e.name}: ${e.message}`,
					});
				}
			}
		}
	}

	// --- C. Concurrent readOnly: true racing live writer across every commit + reclaim ---
	let concurrentRoChecks = 0;
	let concurrentRoFailures = [];
	{
		const raceFs = new PowerLossFileSystem();
		const writer = await StorageClass.open(storeDir, raceFs, CTX, { fsync: true });
		const raceOracle = new MemoryStorage();
		const raceValidDumps = new Set();
		raceValidDumps.add(await dumpStorageState(raceOracle, convIds, docIds, rewindDocIds, taskIds, entryIds));

		// Run writer commits; at EVERY filesystem op, also open a readOnly viewer that gets interleaved
		// right at that exact instant (and also test an interleaved race where writer advances AFTER
		// viewer reads main.jsonl and BEFORE viewer reads sidecars!)
		let inHook = false;
		raceFs.afterOpHook = async (op, targetPath) => {
			if (inHook || !raceFs.vDirs.has(storeDir)) return;
			if (!["appendFile", "writeFile", "renameFile", "remove", "flushFile", "flushDir"].includes(op)) return;
			inHook = true;
			concurrentRoChecks++;
			try {
				const ro = await StorageClass.open(storeDir, raceFs, CTX, { readOnly: true });
				const d = await dumpStorageState(ro, convIds, docIds, rewindDocIds, taskIds, entryIds);
				if (!raceValidDumps.has(d)) {
					concurrentRoFailures.push({ mode: "mid-op-snapshot", op, path: targetPath, reason: "INVALID_PREFIX" });
				}
				await ro.close(CTX);
			} catch (e) {
				concurrentRoFailures.push({ mode: "mid-op-snapshot", op, path: targetPath, error: `${e.name}: ${e.message}` });
			} finally {
				inHook = false;
			}
		};

		let rSeq = 0;
		for (const batches of batchesPlan) {
			for (const writes of batches) {
				rSeq++;
				raceOracle.prepareCommit(writes, rSeq).apply();
				raceValidDumps.add(await dumpStorageState(raceOracle, convIds, docIds, rewindDocIds, taskIds, entryIds));
			}
			await writer.commit(batches, () => {}, CTX);
		}
		raceFs.afterOpHook = null;

		// Explicit split-read race: viewer reads main.jsonl at seq 2 (before base3 reclaim),
		// then writer commits seq 3 (base3 + reclaims docLatest!), then viewer reads docLatest ->
		// MUST retry via mainChanged() and succeed!
		{
			const r2Fs = new PowerLossFileSystem();
			const w2 = await StorageClass.open(storeDir, r2Fs, CTX, { fsync: true });
			await w2.commit(batchesPlan[0], () => {}, CTX);
			await w2.commit(batchesPlan[1], () => {}, CTX);
			let stepped = false;
			const origRead = r2Fs.readBinaryFile.bind(r2Fs);
			r2Fs.readBinaryFile = async (p, c) => {
				const res = await origRead(p, c);
				if (!stepped && p.endsWith("main.jsonl")) {
					stepped = true;
					// Writer commits base3 and reclaims doc-10.jsonl while viewer is paused after reading main.jsonl!
					await w2.commit(batchesPlan[2], () => {}, CTX);
				}
				return res;
			};
			concurrentRoChecks++;
			try {
				const ro = await StorageClass.open(storeDir, r2Fs, CTX, { readOnly: true });
				const doc = await ro.document(docLatest, "current", CTX);
				assert.equal(doc?.value?.text, "v3-base-reclaim");
				await ro.close(CTX);
			} catch (e) {
				concurrentRoFailures.push({ mode: "split-read-reclaim-race", error: `${e.name}: ${e.message}` });
			}
			await w2.close(CTX);
		}
		await writer.close(CTX);
	}

	// --- D. Syscall error injection (poisoning vs. deferred reclamation) ---
	let errorInjectionChecks = 0;
	let errorInjectionFailures = [];
	const opsToFail = [
		{ op: "appendFile", match: "doc-", expectPoison: true },
		{ op: "flushFile", match: "doc-", expectPoison: true },
		{ op: "flushDir", match: storeDir, expectPoison: true },
		{ op: "appendFile", match: "main.jsonl", expectPoison: true },
		{ op: "flushFile", match: "main.jsonl", expectPoison: false }, // reclaim authorizing flush -> deferred, NOT poisoned!
		{ op: "writeFile", match: ".reclaim", expectPoison: false },
		{ op: "flushFile", match: ".reclaim", expectPoison: false },
		{ op: "renameFile", match: ".reclaim", expectPoison: false },
		{ op: "remove", match: "task-", expectPoison: false },
	];

	for (const spec of opsToFail) {
		errorInjectionChecks++;
		const efs = new PowerLossFileSystem();
		const st = await StorageClass.open(storeDir, efs, CTX, { fsync: true });
		await st.commit(batchesPlan[0], () => {}, CTX);
		await st.commit(batchesPlan[1], () => {}, CTX);
		// Arm failure on the next matching op during Commit 3 (reclaim base) or Commit 4 (terminal task remove)
		let fired = false;
		efs.failHook = (op, targetPath) => {
			if (!fired && op === spec.op && targetPath.includes(spec.match)) {
				fired = true;
				return new FileError("unknown", `injected ${spec.op} failure`, targetPath);
			}
			return null;
		};
		let threw = null;
		try {
			await st.commit(batchesPlan[2], () => {}, CTX);
			if (!fired) await st.commit(batchesPlan[3], () => {}, CTX);
		} catch (e) {
			threw = e;
		}
		efs.failHook = null;
		if (!fired) {
			errorInjectionFailures.push({ spec, reason: "FAILURE_NEVER_TRIGGERED" });
		} else if (spec.expectPoison) {
			if (!(threw instanceof JsonlStoragePoisonedError || threw?.name === "JsonlStoragePoisonedError")) {
				errorInjectionFailures.push({ spec, reason: `EXPECTED_POISON_GOT_${threw?.name ?? "OK"}` });
			}
		} else {
			if (threw !== null) {
				errorInjectionFailures.push({ spec, reason: `UNEXPECTED_THROW_ON_RECLAIM_${threw.message}` });
			}
		}
		// Either way, reopening after the error must recover cleanly with zero corruption!
		try {
			const reopened = await StorageClass.open(storeDir, efs, CTX, { fsync: true });
			const dump = await dumpStorageState(reopened, convIds, docIds, rewindDocIds, taskIds, entryIds);
			if (!validPrefixDumps.has(dump)) {
				errorInjectionFailures.push({ spec, reason: "REOPEN_AFTER_ERROR_NOT_VALID_PREFIX" });
			}
			await reopened.close(CTX);
		} catch (e) {
			errorInjectionFailures.push({ spec, reason: `REOPEN_FAILED: ${e.name}: ${e.message}` });
		}
		await st.close(CTX);
	}

	await storage.close(CTX);

	// --- E. Adversarial double-power-loss across unflushed recover() truncations ---
	const adversarial = {
		caseE_doublePowerLossAfterTruncate: { checks: 0, failures: [] },
		caseF_multiBatchRefusalTornMain: { checks: 0, failures: [] },
		caseG_versionBumpCopySessionCreateRetire: { checks: 0, failures: [] },
		caseH_nestedDirPowerLoss: { checks: 0, failures: [] },
		caseI_readOnlyEdgeRaces: { checks: 0, failures: [], equalSizeBugReproduced: false, equalSizeError: null },
		caseJ_fsyncFalseContrast: { checks: 0, powerLossFailures: 0, processCrashFailures: 0 },
	};

	// Case E: Crash 1 leaves DURABLE unconfirmed sidecar tail (seq 2) + DURABLE torn main.jsonl.
	// Reopen 1 calls truncateFile() WITHOUT flushFile(), then performs 3 commits (non-touching,
	// touching docLatest, reclaiming docLatest); we power-loss crash at EVERY syscall of Reopen 1!
	try {
		const eFs = new PowerLossFileSystem();
		const s1 = await StorageClass.open(storeDir, eFs, CTX, { fsync: true });
		await s1.commit(batchesPlan[0], () => {}, CTX); // seq 1
		// Force main.jsonl durable at seq 1 via a flushFile, then append an unconfirmed seq 2 to doc-10.jsonl + flush it!
		await eFs.flushFile("/store/main.jsonl");
		const unconfirmedRec = JSON.stringify({
			format: 1,
			type: "record",
			seq: 2,
			ordinal: 0,
			payload: { type: "document", id: docLatest, content: { kind: "delta", version: 1, ops: [["s", ["text"], "UNCONFIRMED"]] } },
		}) + "\n";
		await eFs.appendFile(`/store/doc-${docLatest}.jsonl`, unconfirmedRec);
		await eFs.flushFile(`/store/doc-${docLatest}.jsonl`);
		// Also append a torn (no-newline) main.jsonl line and flush it durably!
		await eFs.appendFile("/store/main.jsonl", '{"format":1,"type":"commit","seq":2,"writes":[{"type":"ent');
		await eFs.flushFile("/store/main.jsonl");
		await s1.close(CTX);

		// Crash 1 image (durable = volatile = crashed disk with durable torn main + durable unconfirmed sidecar)
		const r1Fs = PowerLossFileSystem.fromImage(eFs.dDirs, eFs.dInodes, eFs.nextInode);
		r1Fs.recordSnapshots = true;
		const r1 = await StorageClass.open(storeDir, r1Fs, CTX, { fsync: true });

		// Oracle for Reopen 1's valid prefixes (starts at seq 1)
		const eOracle = new MemoryStorage();
		eOracle.prepareCommit(batchesPlan[0][0], 1).apply();
		const eValid = new Set();
		const eEntry = idFromNumber(701);
		const eEntryIds = [...entryIds, eEntry];
		eValid.add(await dumpStorageState(eOracle, convIds, docIds, rewindDocIds, taskIds, eEntryIds));

		const postRecoveryBatches = [
			[[{ type: "entry", value: { id: eEntry, conversationId: conv1, kind: "after-trunc" } }]], // seq 2 (does NOT touch docLatest!)
			[[{ type: "document.change", id: docLatest, content: { kind: "delta", version: 1, ops: [["s", ["text"], "post-trunc-v2"]] } }]], // seq 3
			[[{ type: "document.change", id: docLatest, content: { kind: "base", version: 1, value: { text: "post-trunc-base" } } }]], // seq 4 (reclaim)
		];
		let eSeq = 1;
		for (const batches of postRecoveryBatches) {
			for (const w of batches) {
				eSeq++;
				eOracle.prepareCommit(w, eSeq).apply();
				eValid.add(await dumpStorageState(eOracle, convIds, docIds, rewindDocIds, taskIds, eEntryIds));
			}
			await r1.commit(batches, () => {}, CTX);
		}
		await r1.close(CTX);

		// Sub-case E2: Reopen 1 truncates unconfirmed seq 2 ("UNCONFIRMED") on docLatest without flush,
		// then IMMEDIATELY reuses seq 2 on docLatest with DIFFERENT content ("FRESH_SEQ2")!
		// If flushFile(sidecar) were missing, adv_main_flushed_early would silently revive "UNCONFIRMED"!
		const r1bFs = PowerLossFileSystem.fromImage(eFs.dDirs, eFs.dInodes, eFs.nextInode);
		r1bFs.recordSnapshots = true;
		const r1b = await StorageClass.open(storeDir, r1bFs, CTX, { fsync: true });
		const e2Oracle = new MemoryStorage();
		e2Oracle.prepareCommit(batchesPlan[0][0], 1).apply();
		const e2Valid = new Set();
		e2Valid.add(await dumpStorageState(e2Oracle, convIds, docIds, rewindDocIds, taskIds, entryIds));
		const freshSeq2 = [{ type: "document.change", id: docLatest, content: { kind: "delta", version: 1, ops: [["s", ["text"], "FRESH_SEQ2"]] } }];
		e2Oracle.prepareCommit(freshSeq2, 2).apply();
		e2Valid.add(await dumpStorageState(e2Oracle, convIds, docIds, rewindDocIds, taskIds, entryIds));
		await r1b.commit([freshSeq2], () => {}, CTX);
		await r1b.close(CTX);

		for (const [snaps, validSet, eIds] of [
			[r1Fs.snapshots, eValid, eEntryIds],
			[r1bFs.snapshots, e2Valid, entryIds],
		]) {
			for (const snap of snaps) {
				for (const img of crashImagesFromSnapshot(snap, storeDir)) {
					adversarial.caseE_doublePowerLossAfterTruncate.checks++;
					try {
						const r2Fs = PowerLossFileSystem.fromImage(img.dirs, img.inodes, snap.nextInode);
						const r2 = await StorageClass.open(storeDir, r2Fs, CTX, { fsync: true });
						const dump = await dumpStorageState(r2, convIds, docIds, rewindDocIds, taskIds, eIds);
						if (!validSet.has(dump)) {
							adversarial.caseE_doublePowerLossAfterTruncate.failures.push({
								step: snap.step,
								op: snap.op,
								imageKind: img.kind,
								reason: "INVALID_PREFIX_AFTER_DOUBLE_POWER_LOSS",
							});
						}
						await r2.close(CTX);
					} catch (e) {
						adversarial.caseE_doublePowerLossAfterTruncate.failures.push({
							step: snap.step,
							op: snap.op,
							imageKind: img.kind,
							error: `${e.name}: ${e.message}`,
						});
					}
				}
			}
		}
	} catch (e) {
		adversarial.caseE_doublePowerLossAfterTruncate.failures.push({
			imageKind: "setup_crash1_reopen",
			error: `${e.name}: ${e.message}`,
		});
	}

	// Case F: Multi-batch with refusal + reclaim + partial torn main.jsonl between marker_b1 and marker_b2!
	{
		const fFs = new PowerLossFileSystem();
		const fSt = await StorageClass.open(storeDir, fFs, CTX, { fsync: true });
		const fOracle = new MemoryStorage();
		const fValid = new Set();
		fValid.add(await dumpStorageState(fOracle, convIds, docIds, rewindDocIds, taskIds, entryIds)); // seq 0
		const recF = async (w, s) => {
			fOracle.prepareCommit(w, s).apply();
			fValid.add(await dumpStorageState(fOracle, convIds, docIds, rewindDocIds, taskIds, entryIds));
		};
		await recF(batchesPlan[0][0], 1);
		await fSt.commit(batchesPlan[0], () => {}, CTX);

		const b1 = [{ type: "document.change", id: docLatest, content: { kind: "base", version: 1, value: { text: "f-base" } } }];
		const b2 = [{ type: "document.change", id: docLatest, content: { kind: "delta", version: 1, ops: [["s", ["text"], "f-delta"]] } }];
		const b3Bad = [{ type: "document.change", id: idFromNumber(999), content: { kind: "base", version: 1, value: {} } }]; // unknown doc -> REFUSED!
		await recF(b1, 2);
		await recF(b2, 3);

		fFs.recordSnapshots = true;
		const gotReceipts = [];
		const res = await fSt.commit([b1, b2, b3Bad], (i, s) => gotReceipts.push([i, s]), CTX);
		assert.equal(res.kind, "refused");
		assert.equal(res.stored, 2);
		assert.deepEqual(gotReceipts, [[0, 2], [1, 3]]);
		await fSt.close(CTX);

		for (const snap of fFs.snapshots) {
			for (const img of crashImagesFromSnapshot(snap, storeDir)) {
				adversarial.caseF_multiBatchRefusalTornMain.checks++;
				try {
					const cFs = PowerLossFileSystem.fromImage(img.dirs, img.inodes, snap.nextInode);
					const cSt = await StorageClass.open(storeDir, cFs, CTX, { fsync: true });
					const dump = await dumpStorageState(cSt, convIds, docIds, rewindDocIds, taskIds, entryIds);
					if (!fValid.has(dump)) {
						adversarial.caseF_multiBatchRefusalTornMain.failures.push({ step: snap.step, op: snap.op, imageKind: img.kind, reason: "INVALID_PREFIX" });
					}
					await cSt.close(CTX);
				} catch (e) {
					adversarial.caseF_multiBatchRefusalTornMain.failures.push({ step: snap.step, op: snap.op, imageKind: img.kind, error: `${e.name}: ${e.message}` });
				}
			}
		}
	}

	// Case G: Schema version=2 base reclamation (placeholder version=1 test), create+retire in same commit,
	// session-scoped current-only doc, and document.copy fork!
	{
		const gFs = new PowerLossFileSystem();
		const gSt = await StorageClass.open(storeDir, gFs, CTX, { fsync: true });
		const gOracle = new MemoryStorage();
		const conv2 = idFromNumber(2);
		const docV2 = idFromNumber(50);
		const docV2Ret = idFromNumber(51);
		const docCreateRet = idFromNumber(52);
		const docSess = idFromNumber(53);
		const docCopied = idFromNumber(54);
		const gConvs = [conv1, conv2];
		const gDocs = [docRewind, docV2, docV2Ret, docCreateRet, docSess, docCopied];
		const gRewind = [docRewind, docCopied];

		const gSteps = [
			[
				{ type: "conversation", value: { id: conv1, ownership: { kind: "ownerless" } } },
				{ type: "entry", value: { id: entry1, conversationId: conv1, kind: "user", data: { text: "fork-pt" } } },
				{
					type: "document.create",
					record: { id: docRewind, kind: "sim.rewind", scope: { kind: "conversation", conversationId: conv1 }, history: "rewindable", fork: "asOf" },
					content: { kind: "base", version: 2, value: { n: 10 } },
				},
				{
					type: "document.create",
					record: { id: docV2, kind: "sim.v2", scope: { kind: "conversation", conversationId: conv1 }, history: "latest", fork: "initial" },
					content: { kind: "base", version: 2, value: { n: 1 } },
				},
				{
					type: "document.create",
					record: { id: docV2Ret, kind: "sim.v2ret", scope: { kind: "conversation", conversationId: conv1 }, history: "latest", fork: "initial" },
					content: { kind: "base", version: 2, value: { n: 1 } },
				},
				{
					type: "document.create",
					record: { id: docCreateRet, kind: "sim.once", scope: { kind: "conversation", conversationId: conv1 }, history: "latest", fork: "initial" },
					content: { kind: "base", version: 2, value: { ephemeral: true } },
				},
				{ type: "document.retire", id: docCreateRet },
				{
					type: "document.create",
					record: { id: docSess, kind: "sim.sess", scope: { kind: "session" }, history: "latest", fork: "initial" },
					content: { kind: "base", version: 1, value: { s: 1 } },
				},
			],
			[
				{ type: "document.change", id: docV2, content: { kind: "delta", version: 2, ops: [["s", ["n"], 2]] } },
				{ type: "document.change", id: docV2Ret, content: { kind: "delta", version: 2, ops: [["s", ["n"], 2]] } },
				{ type: "document.change", id: docSess, content: { kind: "base", version: 1, value: { s: 2 } } },
			],
			[
				{ type: "document.change", id: docV2, content: { kind: "base", version: 2, value: { n: 3 } } }, // reclaim v2 base!
				{ type: "document.retire", id: docV2Ret }, // retire v2!
				{ type: "conversation", value: { id: conv2, parent: { conversationId: conv1, at: entry1 }, ownership: { kind: "ownerless" } } },
				{
					type: "document.copy",
					record: { id: docCopied, kind: "sim.rewind", scope: { kind: "conversation", conversationId: conv2 }, history: "rewindable", fork: "asOf" },
					source: { id: docRewind, at: "current" },
				},
			],
		];

		const gValid = new Set();
		gValid.add(await dumpStorageState(gOracle, gConvs, gDocs, gRewind, [], [entry1])); // seq 0
		let gSeq = 0;
		gFs.recordSnapshots = true;
		for (const writes of gSteps) {
			gSeq++;
			gOracle.prepareCommit(writes, gSeq).apply();
			gValid.add(await dumpStorageState(gOracle, gConvs, gDocs, gRewind, [], [entry1]));
			await gSt.commit([writes], () => {}, CTX);
		}
		await gSt.close(CTX);

		for (const snap of gFs.snapshots) {
			for (const img of crashImagesFromSnapshot(snap, storeDir)) {
				adversarial.caseG_versionBumpCopySessionCreateRetire.checks++;
				try {
					const cFs = PowerLossFileSystem.fromImage(img.dirs, img.inodes, snap.nextInode);
					const cSt = await StorageClass.open(storeDir, cFs, CTX, { fsync: true });
					const dump = await dumpStorageState(cSt, gConvs, gDocs, gRewind, [], [entry1]);
					if (!gValid.has(dump)) {
						adversarial.caseG_versionBumpCopySessionCreateRetire.failures.push({ step: snap.step, op: snap.op, imageKind: img.kind, reason: "INVALID_PREFIX" });
					}
					await cSt.close(CTX);
				} catch (e) {
					adversarial.caseG_versionBumpCopySessionCreateRetire.failures.push({ step: snap.step, op: snap.op, imageKind: img.kind, error: `${e.name}: ${e.message}` });
				}
			}
		}
	}

	// Case H: Nested directory creation (/a/b/store) + power loss at every open/commit step
	{
		const nestedDir = "/a/b/store";
		const hFs = new PowerLossFileSystem();
		hFs.recordSnapshots = true;
		const hSt = await StorageClass.open(nestedDir, hFs, CTX, { fsync: true });
		await hSt.commit(batchesPlan[0], () => {}, CTX);
		await hSt.close(CTX);
		for (const snap of hFs.snapshots) {
			for (const img of crashImagesFromSnapshot(snap, nestedDir)) {
				adversarial.caseH_nestedDirPowerLoss.checks++;
				try {
					const cFs = PowerLossFileSystem.fromImage(img.dirs, img.inodes, snap.nextInode);
					const cSt = await StorageClass.open(nestedDir, cFs, CTX, { fsync: true });
					await cSt.close(CTX);
				} catch (e) {
					adversarial.caseH_nestedDirPowerLoss.failures.push({ step: snap.step, op: snap.op, imageKind: img.kind, error: `${e.name}: ${e.message}` });
				}
			}
		}
	}

	// Case I: readOnly edge races!
	// I1: Split-read RETIRE race (writer deletes doc-10.jsonl between viewer's main.jsonl read and sidecar read)
	{
		const i1Fs = new PowerLossFileSystem();
		const w = await StorageClass.open(storeDir, i1Fs, CTX, { fsync: true });
		await w.commit(batchesPlan[0], () => {}, CTX);
		let stepped = false;
		const origRead = i1Fs.readBinaryFile.bind(i1Fs);
		i1Fs.readBinaryFile = async (p, c) => {
			const res = await origRead(p, c);
			if (!stepped && p.endsWith("main.jsonl")) {
				stepped = true;
				await w.commit([[{ type: "document.retire", id: docLatest }]], () => {}, CTX);
			}
			return res;
		};
		adversarial.caseI_readOnlyEdgeRaces.checks++;
		try {
			const ro = await StorageClass.open(storeDir, i1Fs, CTX, { readOnly: true });
			assert.equal(await ro.document(docLatest, "current", CTX), undefined);
			await ro.close(CTX);
		} catch (e) {
			adversarial.caseI_readOnlyEdgeRaces.failures.push({ subcase: "I1_retire_race", error: `${e.name}: ${e.message}` });
		}
		await w.close(CTX);
	}

	// I2: Torn-tail truncate + equal-byte-size commit race!
	// Disk has [marker1, marker2, TORN_TAIL_OF_EXACT_LEN_L].
	// Viewer reads main.jsonl (mainSize = S_clean + L), skips torn tail, sees [marker1, marker2].
	// Writer #2 opens (truncates main.jsonl to S_clean) and commits marker3 (base3 + reclaims doc-10.jsonl)
	// whose serialized length is EXACTLY L bytes -> main.jsonl size is again S_clean + L === viewer.mainSize!
	// Viewer then reads doc-10.jsonl ([base3] only), throws JsonlCorruptionError, calls mainChanged() -> FALSE!
	{
		const i2Fs = new PowerLossFileSystem();
		const w1 = await StorageClass.open(storeDir, i2Fs, CTX, { fsync: true });
		await w1.commit(batchesPlan[0], () => {}, CTX);
		await w1.commit(batchesPlan[1], () => {}, CTX);
		await w1.close(CTX);

		// Compute the exact byte length of marker3 for a base3 commit on docLatest at seq 3:
		// {"format":1,"type":"commit","seq":3,"writes":[{"type":"document.change","id":10,"ordinal":0}]}\n
		const marker3Sample = JSON.stringify({
			format: 1,
			type: "commit",
			seq: 3,
			writes: [{ type: "document.change", id: docLatest, ordinal: 0 }],
		}) + "\n";
		const targetLen = encoder.encode(marker3Sample).length;
		// Append a torn (no-newline) prefix of EXACTLY targetLen bytes (e.g. a crashed write of a longer commit!)
		const tornTail = '{"format":1,"type":"commit","seq":3,"writes":[{"type":"entry","value":{"id":99,"text":"' + "x".repeat(Math.max(0, targetLen - 87));
		const actualTorn = tornTail.slice(0, targetLen);
		assert.equal(encoder.encode(actualTorn).length, targetLen);
		await i2Fs.appendFile("/store/main.jsonl", actualTorn);
		await i2Fs.flushFile("/store/main.jsonl");

		let stepped = false;
		const origRead = i2Fs.readBinaryFile.bind(i2Fs);
		i2Fs.readBinaryFile = async (p, c) => {
			const res = await origRead(p, c);
			if (!stepped && p.endsWith("main.jsonl")) {
				stepped = true;
				// Writer #2 opens the crashed store (truncating the torn tail) and commits seq 3 (base3 -> reclaims doc-10.jsonl)!
				const w2 = await StorageClass.open(storeDir, i2Fs, CTX, { fsync: true });
				await w2.commit(
					[[{ type: "document.change", id: docLatest, content: { kind: "base", version: 1, value: { text: "reclaimed-base3" } } }]],
					() => {},
					CTX,
				);
				await w2.close(CTX);
			}
			return res;
		};
		adversarial.caseI_readOnlyEdgeRaces.checks++;
		try {
			const ro = await StorageClass.open(storeDir, i2Fs, CTX, { readOnly: true });
			await ro.close(CTX);
		} catch (e) {
			adversarial.caseI_readOnlyEdgeRaces.equalSizeBugReproduced =
				e instanceof JsonlCorruptionError || e?.name === "JsonlCorruptionError";
			adversarial.caseI_readOnlyEdgeRaces.equalSizeError = `${e.name}: ${e.message}`;
		}
	}

	// Case J: fsync: false contrast — prove our power-loss simulator DOES catch power-loss corruption when fsync: false!
	{
		const jFs = new PowerLossFileSystem();
		jFs.recordSnapshots = true;
		const jSt = await StorageClass.open(storeDir, jFs, CTX, { fsync: false });
		for (const batches of batchesPlan) await jSt.commit(batches, () => {}, CTX);
		await jSt.close(CTX);
		for (const snap of jFs.snapshots) {
			for (const img of crashImagesFromSnapshot(snap, storeDir)) {
				adversarial.caseJ_fsyncFalseContrast.checks++;
				try {
					const cFs = PowerLossFileSystem.fromImage(img.dirs, img.inodes, snap.nextInode);
					const cSt = await StorageClass.open(storeDir, cFs, CTX, { fsync: false });
					const dump = await dumpStorageState(cSt, convIds, docIds, rewindDocIds, taskIds, entryIds);
					if (!validPrefixDumps.has(dump)) throw new Error("INVALID_PREFIX");
					await cSt.close(CTX);
				} catch {
					if (img.kind === "process_crash_volatile") adversarial.caseJ_fsyncFalseContrast.processCrashFailures++;
					else adversarial.caseJ_fsyncFalseContrast.powerLossFailures++;
				}
			}
		}
	}

	if (verbose) {
		console.log(`Captured ${checkpoints.length} syscall checkpoints across 6 commits (incl. multi-batch + reclaim + retire).`);
		console.log(`Tested ${totalImages} adversarial power-loss / torn-write crash images:`);
		console.log(`  Writable reopen failures:   ${writableFailures.length}`);
		console.log(`  Read-only reopen failures:  ${readOnlyFailures.length}`);
		console.log(`  Double-crash failures:      ${doubleCrashFailures.length}`);
		console.log(`Concurrent readOnly race checks: ${concurrentRoChecks} (failures: ${concurrentRoFailures.length})`);
		console.log(`Syscall error-injection checks:  ${errorInjectionChecks} (failures: ${errorInjectionFailures.length})`);
		console.log(`Adversarial extensions:`);
		console.log(`  Case E (double power-loss after unflushed recover() truncate): ${adversarial.caseE_doublePowerLossAfterTruncate.checks} images, ${adversarial.caseE_doublePowerLossAfterTruncate.failures.length} failures`);
		console.log(`  Case F (multi-batch refusal + reclaim + torn main):            ${adversarial.caseF_multiBatchRefusalTornMain.checks} images, ${adversarial.caseF_multiBatchRefusalTornMain.failures.length} failures`);
		console.log(`  Case G (v2 base reclaim + copy + session + create/retire):     ${adversarial.caseG_versionBumpCopySessionCreateRetire.checks} images, ${adversarial.caseG_versionBumpCopySessionCreateRetire.failures.length} failures`);
		console.log(`  Case H (nested missing directory power-loss):                  ${adversarial.caseH_nestedDirPowerLoss.checks} images, ${adversarial.caseH_nestedDirPowerLoss.failures.length} failures`);
		console.log(`  Case I (readOnly retire + torn-equal-size race):               ${adversarial.caseI_readOnlyEdgeRaces.checks} checks, retire fails=${adversarial.caseI_readOnlyEdgeRaces.failures.length}, equal-size false JsonlCorruptionError=${adversarial.caseI_readOnlyEdgeRaces.equalSizeBugReproduced} (${adversarial.caseI_readOnlyEdgeRaces.equalSizeError ?? "none"})`);
		console.log(`  Case J (fsync:false contrast):                                 ${adversarial.caseJ_fsyncFalseContrast.checks} images -> process_crash fails=${adversarial.caseJ_fsyncFalseContrast.processCrashFailures}, power_loss fails=${adversarial.caseJ_fsyncFalseContrast.powerLossFailures}`);
		for (const [label, list] of [
			["WRITABLE", writableFailures],
			["READ_ONLY", readOnlyFailures],
			["DOUBLE_CRASH", doubleCrashFailures],
			["CONCURRENT_RO", concurrentRoFailures],
			["ERROR_INJ", errorInjectionFailures],
			["CASE_E", adversarial.caseE_doublePowerLossAfterTruncate.failures],
			["CASE_F", adversarial.caseF_multiBatchRefusalTornMain.failures],
			["CASE_G", adversarial.caseG_versionBumpCopySessionCreateRetire.failures],
			["CASE_H", adversarial.caseH_nestedDirPowerLoss.failures],
			["CASE_I", adversarial.caseI_readOnlyEdgeRaces.failures],
		]) {
			if (list.length > 0) {
				console.log(`\n=== ${label} FAILURES (first 5 of ${list.length}) ===`);
				console.log(JSON.stringify(list.slice(0, 5), null, 2));
			}
		}
	}

	return {
		checkpoints: checkpoints.length,
		totalImages,
		writableFailures,
		readOnlyFailures,
		doubleCrashFailures,
		concurrentRoChecks,
		concurrentRoFailures,
		errorInjectionChecks,
		errorInjectionFailures,
		adversarial,
	};
}

if (import.meta.url === `file://${process.argv[1]}`) {
	const res = await runCrashSuite(JsonlStorage, { verbose: true });
	const totalFail =
		res.writableFailures.length +
		res.readOnlyFailures.length +
		res.doubleCrashFailures.length +
		res.concurrentRoFailures.length +
		res.errorInjectionFailures.length +
		res.adversarial.caseE_doublePowerLossAfterTruncate.failures.length +
		res.adversarial.caseF_multiBatchRefusalTornMain.failures.length +
		res.adversarial.caseG_versionBumpCopySessionCreateRetire.failures.length +
		res.adversarial.caseH_nestedDirPowerLoss.failures.length +
		res.adversarial.caseI_readOnlyEdgeRaces.failures.length;
	if (totalFail > 0) process.exitCode = 1;
}
