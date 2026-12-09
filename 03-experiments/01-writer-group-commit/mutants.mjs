// Brooker / PDD-Kit style mutation gate for Stage 2A.
// Creates temporary mutated copies of src/session/writer.ts INSIDE this research run folder
// (never touching PI_ROOT), runs writer-sim.mjs against each mutant,
// and asserts that EVERY mutant introduces a new failure caught by our simulator!
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { installPiLoader, PI_ROOT } from "./pi-loader.mjs";
import { runSuite } from "./writer-sim.mjs";

installPiLoader();

const WRITER_SRC_PATH = path.join(PI_ROOT, "packages/durable/src/session/writer.ts");
const BASE_SRC = fs.readFileSync(WRITER_SRC_PATH, "utf8");
const MUTANT_DIR = path.join(path.dirname(new URL(import.meta.url).pathname), ".mutants");
fs.mkdirSync(MUTANT_DIR, { recursive: true });

// Rewrite relative imports inside writer.ts so copies inside .mutants/ resolve cleanly to Pi's read-only source.
function localizeImports(code) {
	return code
		.replace("../errors.ts", path.join(PI_ROOT, "packages/durable/src/errors.ts"))
		.replace("../types.ts", path.join(PI_ROOT, "packages/durable/src/types.ts"));
}

const MUTANTS = [
	{
		id: "M1_W1_publish_after_stop",
		promise: "W1 (no publication after stop)",
		target: `			if (stop !== undefined) {
				// A part after a rejected call's last receipt has the call's error; any other part after a stop was not sent,
				// nor any part once something else failed the Session.
				const outcome: FailedOutcome =
					rejected !== undefined && index !== undefined && stop.external !== true
						? { kind: "own", error: rejected.error }
						: SESSION_FAILED;
				failing.push({ part, outcome, published: false });
				continue;
			}`,
		replacement: `			if (stop !== undefined && rejected !== undefined) {
				failing.push({ part, outcome: SESSION_FAILED, published: false });
				continue;
			}`,
	},
	{
		id: "M2_W2_resolve_refused_part",
		promise: "W2 (refusal prefix & error classification)",
		target: `				failing.push({ part, outcome: { kind: "own", error }, published: false });
				stop = { error, at: part.index };
				continue;`,
		replacement: `				part.settle.resolve();
				this.#open(part);
				stop = { error, at: part.index };
				continue;`,
	},
	{
		id: "M3_W3_resolve_on_adoption_throw",
		promise: "W3 (adoption throw rejects, does not resolve)",
		target: `			if (failure?.kind === "adoption") {
				failing.push({ part, outcome: { kind: "own", error: failure.error }, published: true });
				stop = { error: failure.error, at: part.index };
				continue;
			}`,
		replacement: `			if (failure?.kind === "adoption") {
				stop = { error: failure.error, at: part.index };
				part.settle.resolve();
				this.#open(part);
				continue;
			}`,
	},
	{
		id: "M4_W4_ignore_external_failure_in_publishing",
		promise: "W4 (external failure stops publication)",
		target: `				external = this.#host.failure();
				if (external !== undefined) return;`,
		replacement: `				external = undefined;`,
	},
	{
		id: "M5_W5_unregister_after_publish",
		promise: "W5 (keys unregister before part.publish runs)",
		target: `				// Its keys leave first, so what its publication schedules sees it published; its waiters wake after it.
				this.#unregister(part);
				// A throw anywhere in it, the read caches included, leaves memory behind what is stored: like an adoption's.
				try {
					if (part.writes !== undefined) this.#host.stored(part.writes);
					failure = part.publish(seq);
				} catch (error) {
					failure = { kind: "adoption", error };
				}`,
		replacement: `				try {
					if (part.writes !== undefined) this.#host.stored(part.writes);
					failure = part.publish(seq);
				} catch (error) {
					failure = { kind: "adoption", error };
				}
				this.#unregister(part);`,
	},
	{
		id: "M6_W6_strand_gate_on_abandon",
		promise: "W6 (liveness: #abandon never strands gates or leaks unpublished)",
		target: `		for (const part of parts) {
			if (!part.done) this.#unpublish(part, this.#failed(error));
			this.#unregister(part);
			this.#open(part);
		}`,
		replacement: `		for (const part of parts) {
			if (!part.done) part.discard();
		}`,
	},
];

const { Writer: BaselineWriter } = await import(WRITER_SRC_PATH);
const baseline = await runSuite(BaselineWriter, { verbose: false });
const baseKeySet = new Set(baseline.discrepancies.map((d) => JSON.stringify([d.kind, d.shapes, d.fault])));

let caught = 0;
console.log(`Baseline discrepancies on unmodified Writer: ${baseline.discrepancies.length} (liveness=${baseline.livenessFailures}, keyOrder=${baseline.keyOrderViolations})\n`);

for (const m of MUTANTS) {
	if (!BASE_SRC.includes(m.target)) {
		throw new Error(`Mutant ${m.id}: target snippet not found in writer.ts`);
	}
	const mutated = localizeImports(BASE_SRC.replace(m.target, m.replacement));
	const file = path.join(MUTANT_DIR, `${m.id}.ts`);
	fs.writeFileSync(file, mutated, "utf8");
	const mod = await import(`${pathToFileURL(file).href}?v=${Date.now()}`);
	const res = await runSuite(mod.Writer, { verbose: false });
	const newDiscrepancies = res.discrepancies.filter(
		(d) => !baseKeySet.has(JSON.stringify([d.kind, d.shapes, d.fault])),
	);
	const isCaught = newDiscrepancies.length > 0;
	if (isCaught) caught++;
	console.log(
		`[${isCaught ? "CAUGHT" : "MISSED"}] ${m.id} (${m.promise}): +${newDiscrepancies.length} new failure(s) ` +
			`(liveness=${res.livenessFailures}, keyOrder=${res.keyOrderViolations}, total=${res.discrepancies.length})`,
	);
}

// Clean up temporary mutated source files after run
fs.rmSync(MUTANT_DIR, { recursive: true, force: true });

console.log(`\nMutation gate score: ${caught}/${MUTANTS.length} mutants caught.`);
if (caught !== MUTANTS.length) process.exit(1);
