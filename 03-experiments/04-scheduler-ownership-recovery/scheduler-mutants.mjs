// Stage 4B · 7-mutant gate for scheduler-sim.mjs
// Plants 7 single-line bugs into temporary copies of packages/durable/src/harness/scheduler.ts
// (loaded via OVERRIDE_SCHEDULER in child Node processes; NEVER touches PI_ROOT)
// and proves our simulator catches 7/7 core regressions with 0 false positives on the control copy!
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PI_ROOT } from "./pi-full-loader.mjs";

const SRC_PATH = path.join(PI_ROOT, "packages/durable/src/harness/scheduler.ts");
const SIM_PATH = path.join(path.dirname(new URL(import.meta.url).pathname), "scheduler-sim.mjs");
const originalSource = fs.readFileSync(SRC_PATH, "utf8");

const MUTANTS = [
	{
		id: "SM1_skip_completing_hold",
		desc: "Skip #hasOwnedLive hold check in #commitState() (L2593) -> parent ends terminal early",
		target: `if (await this.#region(() => this.#hasOwnedLive(current.id, overlayOf(tx)), this.#reloadScopes)) {`,
		replacement: `if (false && await this.#region(() => this.#hasOwnedLive(current.id, overlayOf(tx)), this.#reloadScopes)) { // MUTANT SM1`,
	},
	{
		id: "SM2_skip_reconcile_on_open",
		desc: "Skip #scheduleReconcile() in open() (L521) -> completing parent with drained children fails to finalize on reopen",
		target: `\t\tthis.#cascadePending = true;\n\t\tthis.#scheduleReconcile();`,
		replacement: `\t\tthis.#cascadePending = true;\n\t\t// MUTANT SM2: omitted this.#scheduleReconcile();`,
	},
	{
		id: "SM3_abort_crosses_background",
		desc: "Ignore background boundary in #walkDown() (L1681) -> aborts & ownership cross background tasks",
		target: `if ((crossBackground || !node.background) && (enter === undefined || enter(child))) pending.push(child);`,
		replacement: `if (enter === undefined || enter(child)) pending.push(child); // MUTANT SM3`,
	},
	{
		id: "SM4_skip_wait_cycle_check",
		desc: "Skip #waitCycle() in #checkWait() (L2676) -> 3-cycle waits deadlock under Group Commit",
		target: `const cycle = this.#waitCycle(current.id, targets, overlay);`,
		replacement: `const cycle = undefined; // MUTANT SM4`,
	},
	{
		id: "SM5_skip_nearestLiveAbove_settled",
		desc: "Stop #nearestLiveAbove() instead of walking through #settled (L1601) -> child under dead M strands completing P",
		target: `const above = record ?? this.#settled.get(owner);`,
		replacement: `const above = record; // MUTANT SM5: ignore #settled`,
	},
	{
		id: "SM6_skip_sweep_cleanup",
		desc: "Disable #sweep() index cleanup (L1410) -> unbounded memory leak in #edges/#settled",
		target: `\t#sweep(): void {\n\t\tfor (const node of this.#dropQueue) {`,
		replacement: `\t#sweep(): void {\n\t\treturn; // MUTANT SM6\n\t\tfor (const node of this.#dropQueue) {`,
	},
	{
		id: "SM7_skip_failFast_cascade",
		desc: "Skip queuing failFast waiters in #observe() when a task fails (L878) -> sibling never aborted",
		target: `\t\t\t\tif (state?.status === "waiting" && state.policy === "failFast") {\n\t\t\t\t\tthis.#failFastChecks.add(waiter);`,
		replacement: `\t\t\t\tif (false && state?.status === "waiting" && state.policy === "failFast") { // MUTANT SM7\n\t\t\t\t\tthis.#failFastChecks.add(waiter);`,
	},
];

function runSimWithScheduler(schedulerPath) {
	const stdout = execFileSync(process.execPath, [SIM_PATH], {
		env: {
			...process.env,
			OVERRIDE_SCHEDULER: schedulerPath,
			FUZZ_SEEDS: "10",
			JSON_SUMMARY: "1",
		},
		encoding: "utf8",
		timeout: 30_000,
	});
	const res = JSON.parse(stdout.trim());
	const core = res.findings.filter((f) => f.campaign !== "C2B");
	const wake = res.findings.filter((f) => f.campaign === "C2B");
	return { core, wake };
}

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-sched-mutants-"));
let caught = 0;

try {
	// Control check: unmodified copy must have 0 core failures (only the 3 known C2B wake() findings).
	const ctrlFile = path.join(tmpDir, "CONTROL.ts");
	fs.writeFileSync(ctrlFile, originalSource, "utf8");
	const ctrl = runSimWithScheduler(ctrlFile);
	console.log(`[${ctrl.core.length === 0 ? "PASS" : "FAIL"}] CONTROL_unmodified_copy -> ${ctrl.core.length} core failures (expected 0; ${ctrl.wake.length} known C2B wake findings)\n`);
	if (ctrl.core.length !== 0) {
		throw new Error(`Control failed unexpectedly: ${JSON.stringify(ctrl.core)}`);
	}

	console.log(`Running ${MUTANTS.length}-mutant gate against scheduler-sim.mjs...\n`);
	for (const m of MUTANTS) {
		const count = originalSource.split(m.target).length - 1;
		if (count !== 1) {
			throw new Error(`Mutant ${m.id} expected 1 occurrence in scheduler.ts, found ${count}`);
		}
		const mutFile = path.join(tmpDir, `${m.id}.ts`);
		fs.writeFileSync(mutFile, originalSource.replace(m.target, m.replacement), "utf8");
		const { core } = runSimWithScheduler(mutFile);
		const ok = core.length > 0;
		if (ok) caught++;
		const sample = core
			.slice(0, 2)
			.map((f) => `[${f.campaign}] ${f.code}`)
			.join(", ");
		console.log(`[${ok ? "CAUGHT" : "MISSED"}] ${m.id}`);
		console.log(`  Mutation: ${m.desc}`);
		console.log(`  Result:   ${core.length} core discrepancies -> ${ok ? sample : "NONE (BLIND SPOT!)"}`);
	}
	console.log(`\nMutant gate summary: ${caught}/${MUTANTS.length} scheduler mutants caught.`);
	if (caught !== MUTANTS.length) process.exitCode = 1;
} finally {
	fs.rmSync(tmpDir, { recursive: true, force: true });
}
