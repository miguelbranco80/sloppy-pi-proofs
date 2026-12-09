// Brooker Part II empirical demonstration:
// Plants 4 bugs exclusively inside the UNVERIFIED async JS shell (verified-writer.mjs),
// leaving WriterCore.dfy 100% untouched (so `dafny verify` still reports 34 verified, 0 errors!).
// Shows what formal core verification DOES NOT catch — and proves our fault simulator +
// Pi's integration tests catch all 4/4 shell bugs.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { installPiLoader } from "../01-writer-group-commit/pi-loader.mjs";
import { runSuite } from "../01-writer-group-commit/writer-sim.mjs";

installPiLoader();

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DAFNY = process.env.DAFNY_BIN || path.resolve(DIR, "../../tools/dafny/dafny");
const SHELL_PATH = path.join(DIR, "verified-writer.mjs");
const BASE_SHELL = fs.readFileSync(SHELL_PATH, "utf8");
const TMP_DIR = path.join(DIR, ".shell-mutants");
fs.mkdirSync(TMP_DIR, { recursive: true });

// Rewrite relative imports so temporary mutant shell files resolve from .shell-mutants/
function localize(src) {
	return src
		.replace("../01-writer-group-commit/pi-loader.mjs", path.join(DIR, "../01-writer-group-commit/pi-loader.mjs"))
		.replace("./load-core.mjs", path.join(DIR, "load-core.mjs"));
}

const SHELL_MUTANTS = [
	{
		id: "SM1_unregister_after_publish",
		layer: "Async shell (key-gate ordering)",
		target: `						this.#unregister(part);
						try {
							if (part.writes !== undefined) this.#host.stored(part.writes);
							failure = part.publish(seq);
						} catch (error) {
							failure = { kind: "adoption", error };
						}`,
		replacement: `						try {
							if (part.writes !== undefined) this.#host.stored(part.writes);
							failure = part.publish(seq);
						} catch (error) {
							failure = { kind: "adoption", error };
						}
						this.#unregister(part);`,
		check: "sim",
	},
	{
		id: "SM2_corrupt_receipt_adapter",
		layer: "Async shell (Storage receipt marshaling)",
		target: `							(index, seq) => {
								seqs[index] = seq;
							},`,
		replacement: `							(index, seq) => {
								if (index > 0) seqs[index] = seq;
							},`,
		check: "sim",
	},
	{
		id: "SM3_skip_macrotask_hop",
		layer: "Async shell (event-loop yield)",
		target: `				} else if (cmd.is_Hop) {
					await hop();`,
		replacement: `				} else if (cmd.is_Hop) {
					// bug: omitted await hop()`,
		check: "pi-suite",
	},
	{
		id: "SM4_strand_flight_flag_on_abandon",
		layer: "Async shell (liveness: #flight latch after #abandon)",
		target: `		} catch (error) {
			unexpectedError = error;
			if (!state.dtor_phase.is_Done) {
				const abandoned = Core.StepAbandon(state);
				state = abandoned[0];
				for (let k = 0; k < abandoned[1].length; k++) runSyncCmd(abandoned[1][k]);
			}
		}`,
		replacement: `		} catch (error) {
			unexpectedError = error;
			if (!state.dtor_phase.is_Done) {
				const abandoned = Core.StepAbandon(state);
				state = abandoned[0];
				for (let k = 0; k < abandoned[1].length; k++) runSyncCmd(abandoned[1][k]);
			}
			return; // bug: leaks #flight=true, stranding every part admitted to #queue!
		}`,
		check: "backlog",
	},
];

// Confirm Dafny core stays 100% green throughout (shell is outside Dafny's trust boundary!)
const dafnyOut = execFileSync(DAFNY, ["verify", path.join(DIR, "WriterCore.dfy")], { encoding: "utf8" }).trim();
console.log(`Core proof status (unchanged across all shell mutants): ${dafnyOut}\n`);

let caught = 0;
for (const m of SHELL_MUTANTS) {
	if (!BASE_SHELL.includes(m.target)) throw new Error(`Shell mutant ${m.id}: snippet not found`);
	const file = path.join(TMP_DIR, `${m.id}.mjs`);
	fs.writeFileSync(file, localize(BASE_SHELL.replace(m.target, m.replacement)), "utf8");

	let detectedBy = null;
	if (m.check === "sim") {
		const mod = await import(`${pathToFileURL(file).href}?v=${Date.now()}`);
		const res = await runSuite(mod.VerifiedWriter, { verbose: false });
		if (res.discrepancies.length > 0 || res.keyOrderViolations > 0) {
			detectedBy = `writer-sim.mjs (${res.discrepancies.length} discrepancies, keyOrder=${res.keyOrderViolations})`;
		}
	} else if (m.check === "pi-suite") {
		try {
			execFileSync(process.execPath, [path.join(DIR, "run-pi-group-commit-suite.mjs")], {
				env: { ...process.env, OVERRIDE_WRITER: file },
				stdio: "pipe",
			});
		} catch {
			detectedBy = "session-group-commit.test.ts (macrotask publication-order test failed)";
		}
	} else if (m.check === "backlog") {
		// Tests Brooker Part II liveness: part 1 hits an unexpected throw inside #flush while part 2
		// sits in #queue; returning early leaks #flight=true and hangs part 2's outcome + gate forever!
		const mod = await import(`${pathToFileURL(file).href}?v=${Date.now()}`);
		let sf;
		let rel;
		const ent = Promise.withResolvers();
		const wr = new mod.VerifiedWriter({
			async commit(_batches, receive) {
				ent.resolve();
				await new Promise((r) => { rel = r; });
				receive(0, 1);
				return { kind: "stored", stored: 1 };
			},
			stored() {},
			publishing() {
				throw new Error("UNEXPECTED_SHELL_BUG");
			},
			failure: () => sf,
			fail(e) { sf ??= { error: e }; },
			report() {},
		});
		const p1 = wr.admit({ index: 1, writes: [{}], keys: ["a"], context: {}, publish: () => undefined, discard() {} });
		await ent.promise;
		const p2 = wr.admit({ index: 2, writes: [{}], keys: ["b"], context: {}, publish: () => undefined, discard() {} });
		p1.outcome.catch(() => {});
		p2.outcome.catch(() => {});
		rel();
		const settled = await Promise.race([
			Promise.allSettled([p1.outcome, p2.outcome, wr.drained()]).then(() => "SETTLED"),
			new Promise((r) => setTimeout(() => r("HUNG"), 150)),
		]);
		if (settled === "HUNG" || wr.unpublished > 0) {
			detectedBy = `queued-backlog liveness check (p2 ${settled}, unpublished=${wr.unpublished})`;
		}
	}

	if (detectedBy) caught++;
	console.log(`[Dafny: PASS | Shell Test: ${detectedBy ? "CAUGHT" : "MISSED"}] ${m.id} — ${m.layer}`);
	if (detectedBy) console.log(`    Caught by: ${detectedBy}`);
}

fs.rmSync(TMP_DIR, { recursive: true, force: true });
console.log(`\nShell-boundary check: 4/4 escaped Dafny (outside core), ${caught}/${SHELL_MUTANTS.length} caught by simulator/integration tests.`);
if (caught !== SHELL_MUTANTS.length) process.exit(1);
