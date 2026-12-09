// Stage 4A · Mutant gate for jsonl-crash-sim.mjs
// Plants 7 deliberate 1-line crash-window / recovery / race bugs into temporary copies of
// packages/durable/src/storage/jsonl/storage.ts (NEVER modifying PI_ROOT)
// and proves our power-loss crash simulator catches 7/7!
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PI_ROOT } from "../01-writer-group-commit/pi-loader.mjs";
import { runCrashSuite } from "./jsonl-crash-sim.mjs";

const SRC_PATH = path.join(PI_ROOT, "packages/durable/src/storage/jsonl/storage.ts");
const SRC_DIR = path.dirname(SRC_PATH);
const originalSource = fs.readFileSync(SRC_PATH, "utf8");

/** Rewrite relative imports inside storage.ts to absolute file:// URLs so temp copies load cleanly. */
function absolutizeRelativeImports(src) {
	return src.replace(/from\s+"(\.[^"]+)"/g, (_m, rel) => {
		const abs = path.resolve(SRC_DIR, rel);
		return `from "${pathToFileURL(abs).href}"`;
	});
}

const MUTANTS = [
	{
		id: "JM1_skip_sidecar_flushFile",
		desc: "Skip flushFile(sidecar.path) before appending main.jsonl marker (L412)",
		target: `const result = await this.fs.flushFile(sidecar.path, context);`,
		replacement: `const result = { ok: true } as const; // MUTANT JM1`,
	},
	{
		id: "JM2_skip_flushDir_on_new_sidecar",
		desc: "Skip flushDir(this.directory) for new/reclaimed sidecars (L417)",
		target: `if (sidecars.some((sidecar) => !this.durableSidecars.has(sidecar.file))) {`,
		replacement: `if (false && sidecars.some((sidecar) => !this.durableSidecars.has(sidecar.file))) { // MUTANT JM2`,
	},
	{
		id: "JM3_forget_durableSidecars_delete_on_reclaim",
		desc: "Historical Pi bug #12683: forget durableSidecars.delete(file) on reclaim (L640)",
		target: `this.durableSidecars.delete(file);`,
		replacement: `// MUTANT JM3: omitted this.durableSidecars.delete(file);`,
	},
	{
		id: "JM4_skip_flushFile_main_before_reclaim",
		desc: "Skip flushFile(this.mainPath) before destructive sidecar reclamation (L630)",
		target: `const flushed = await this.fs.flushFile(this.mainPath, context);`,
		replacement: `const flushed = { ok: true } as const; // MUTANT JM4`,
	},
	{
		id: "JM5_skip_flushFile_reclaim_temp",
		desc: "Skip flushFile(temporaryPath) before atomic renameFile(.reclaim -> sidecar) (L650)",
		target: `const flushed = await this.fs.flushFile(temporaryPath.value, context);`,
		replacement: `const flushed = { ok: true } as const; // MUTANT JM5`,
	},
	{
		id: "JM6_skip_unconfirmed_tail_truncation",
		desc: "Skip truncateFile(parsed.path, unconfirmedAt) for unconfirmed sidecar tails in recover() (L867)",
		target: `if (unconfirmedAt !== undefined && !this.readOnly) {`,
		replacement: `if (false && unconfirmedAt !== undefined && !this.readOnly) { // MUTANT JM6`,
	},
	{
		id: "JM7_skip_readOnly_mainChanged_retry",
		desc: "Disable readOnly open retry when main.jsonl changed during writer reclaim race (L327)",
		target: `!(await storage.mainChanged(context))`,
		replacement: `true // MUTANT JM7`,
	},
];

function countFailures(res) {
	const counts = {
		writable: res.writableFailures.length,
		readOnly: res.readOnlyFailures.length,
		doubleCrash: res.doubleCrashFailures.length,
		concurrentRo: res.concurrentRoFailures.length,
		errorInj: res.errorInjectionFailures.length,
		caseE: res.adversarial.caseE_doublePowerLossAfterTruncate.failures.length,
		caseF: res.adversarial.caseF_multiBatchRefusalTornMain.failures.length,
		caseG: res.adversarial.caseG_versionBumpCopySessionCreateRetire.failures.length,
		caseH: res.adversarial.caseH_nestedDirPowerLoss.failures.length,
		caseI: res.adversarial.caseI_readOnlyEdgeRaces.failures.length,
	};
	const total = Object.values(counts).reduce((a, b) => a + b, 0);
	return { total, counts };
}

function summarizeCatch(res) {
	const parts = [];
	const pushSample = (name, arr) => {
		if (arr.length > 0) {
			const f = arr[0];
			const detail = f.error ?? f.reason ?? JSON.stringify(f);
			parts.push(`${name}=${arr.length} (e.g. ${f.imageKind ?? f.mode ?? f.subcase ?? f.spec?.op ?? ""}: ${detail})`);
		}
	};
	pushSample("writable", res.writableFailures);
	pushSample("readOnly", res.readOnlyFailures);
	pushSample("doubleCrash", res.doubleCrashFailures);
	pushSample("concurrentRo", res.concurrentRoFailures);
	pushSample("errorInj", res.errorInjectionFailures);
	pushSample("caseE", res.adversarial.caseE_doublePowerLossAfterTruncate.failures);
	pushSample("caseF", res.adversarial.caseF_multiBatchRefusalTornMain.failures);
	pushSample("caseG", res.adversarial.caseG_versionBumpCopySessionCreateRetire.failures);
	pushSample("caseH", res.adversarial.caseH_nestedDirPowerLoss.failures);
	pushSample("caseI", res.adversarial.caseI_readOnlyEdgeRaces.failures);
	return parts.join("; ");
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-jsonl-mutants-"));
let caught = 0;

try {
	// Control check: an unmodified temporary copy must produce 0 discrepancies (proves zero false positives from temp loading).
	const ctrlFile = path.join(tmpDir, "CONTROL_unmodified.ts");
	fs.writeFileSync(ctrlFile, absolutizeRelativeImports(originalSource), "utf8");
	const ctrlMod = await import(`${pathToFileURL(ctrlFile).href}?m=CONTROL`);
	const ctrlRes = await runCrashSuite(ctrlMod.JsonlStorage, { verbose: false });
	const ctrlCount = countFailures(ctrlRes).total;
	console.log(`[${ctrlCount === 0 ? "PASS" : "FAIL"}] CONTROL_unmodified_copy -> ${ctrlCount} discrepancies (expected 0)\n`);
	if (ctrlCount !== 0) {
		throw new Error(`Unmodified temp copy failed control check with ${ctrlCount} discrepancies: ${summarizeCatch(ctrlRes)}`);
	}

	console.log(`Running ${MUTANTS.length}-mutant crash-window gate against jsonl-crash-sim.mjs...\n`);
	for (const m of MUTANTS) {
		const occurrences = originalSource.split(m.target).length - 1;
		if (occurrences !== 1) {
			throw new Error(`Mutant ${m.id} target expected 1 occurrence in storage.ts, found ${occurrences}`);
		}
		const mutated = absolutizeRelativeImports(originalSource.replace(m.target, m.replacement));
		const tmpFile = path.join(tmpDir, `${m.id}.ts`);
		fs.writeFileSync(tmpFile, mutated, "utf8");
		const mod = await import(`${pathToFileURL(tmpFile).href}?m=${m.id}`);
		const res = await runCrashSuite(mod.JsonlStorage, { verbose: false });
		const { total } = countFailures(res);
		const ok = total > 0;
		if (ok) caught++;
		console.log(`[${ok ? "CAUGHT" : "MISSED"}] ${m.id}`);
		console.log(`  Mutation: ${m.desc}`);
		console.log(`  Result:   ${total} discrepancies -> ${ok ? summarizeCatch(res) : "NONE (SIMULATOR BLIND SPOT!)"}`);
	}
	console.log(`\nMutant gate summary: ${caught}/${MUTANTS.length} crash-window mutants caught.`);
	if (caught !== MUTANTS.length) process.exitCode = 1;
} finally {
	fs.rmSync(tmpDir, { recursive: true, force: true });
}
