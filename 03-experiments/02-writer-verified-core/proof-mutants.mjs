// PDD-Kit / Brooker style proof-mutant gate for Stage 3A (WriterCore.dfy).
// Plants 6 deliberate 1-line bugs into temporary copies of WriterCore.dfy (1 per W1-W6,
// including re-introducing Pi Durable's real Bugs 1, 2, 3, and 4) and verifies that
// `dafny verify` REJECTS every single mutant (non-zero exit code).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const DAFNY = process.env.DAFNY_BIN || path.resolve(DIR, "../../tools/dafny/dafny");
const SRC_PATH = path.join(DIR, "WriterCore.dfy");
const BASE_SRC = fs.readFileSync(SRC_PATH, "utf8");
const TMP_DIR = path.join(DIR, ".proof-mutants");
fs.mkdirSync(TMP_DIR, { recursive: true });

const MUTANTS = [
	{
		id: "PM1_W1_publish_after_stop",
		promise: "W1 (never emit ExecPublish after stop)",
		target: `      if s.stop.Some? then
        var outcome :=`,
		replacement: `      if s.stop.Some? && !isStored then
        var outcome :=`,
	},
	{
		id: "PM2_W2_reintroduce_bug1_held_gets_storage_err",
		promise: "W2 / Bug 1 (Held part before rejected Stored never gets StorageRejectErr)",
		target: `    else if s.isRejected && isStored then`,
		replacement: `    else if s.isRejected then`,
	},
	{
		id: "PM3_W2_reintroduce_bug2_publish_held_after_rejected",
		promise: "W2 / Bug 2 (Held part after rejected Stored never publishes)",
		target: `      else if !isStored && s.rejectedAtPos.Some? then`,
		replacement: `      else if !isStored && false && s.rejectedAtPos.Some? then`,
	},
	{
		id: "PM4_W4_reintroduce_bug3_host_fail_on_external_preempt",
		promise: "W4 / Bug 3 (External failure with no rejected stored part never emits CallHostFail)",
		target: `      else if s.stop.Some? && !s.stop.value.external then
        [CallHostFail(s.stop.value.err, s.parts[s.stop.value.atPos].lineIndex, own)]`,
		replacement: `      else if s.stop.Some? then
        [CallHostFail(s.stop.value.err, s.parts[s.stop.value.atPos].lineIndex, own)]`,
	},
	{
		id: "PM5_W5_settle_before_host_fail",
		promise: "W5 (CallHostFail must precede opening failing gates)",
		target: `    (s', failCmd + settleCmds)`,
		replacement: `    (s', settleCmds + failCmd)`,
	},
	{
		id: "PM6_W5_reintroduce_bug4_abandon_blames_part0",
		promise: "W5 / Bug 4 (#abandon blames first unsettled part, not parts[0])",
		target: `    var failCmd := [CallHostFail(UnexpectedErr, s.parts[firstUnsettled].lineIndex, [])];`,
		replacement: `    var failCmd := [CallHostFail(UnexpectedErr, s.parts[0].lineIndex, [])];`,
	},
	{
		id: "PM7_W6_strand_part_at_done",
		promise: "W6 (total settlement at Done: zero Pending/QueuedFailure left behind)",
		target: `    var s' := s.(
      phase := Done,
      statuses := FinalizeStatuses(s.statuses, sessionCause)
    );`,
		replacement: `    var s' := s.(
      phase := Done,
      statuses := s.statuses
    );`,
	},
];

// Verify clean baseline first
const t0 = Date.now();
execFileSync(DAFNY, ["verify", SRC_PATH], { stdio: "pipe" });
console.log(`Clean WriterCore.dfy verified in ${((Date.now() - t0) / 1000).toFixed(2)}s.\n`);

let caught = 0;
for (const m of MUTANTS) {
	if (!BASE_SRC.includes(m.target)) {
		throw new Error(`Mutant ${m.id}: target snippet not found`);
	}
	const file = path.join(TMP_DIR, `${m.id}.dfy`);
	fs.writeFileSync(file, BASE_SRC.replace(m.target, m.replacement), "utf8");
	const start = Date.now();
	let rejected = false;
	let reason = "";
	try {
		execFileSync(DAFNY, ["verify", file], { stdio: "pipe", encoding: "utf8" });
	} catch (err) {
		rejected = true;
		const out = `${err.stdout ?? ""}\n${err.stderr ?? ""}`;
		const firstErr = out.split("\n").find((l) => l.includes("Error:")) ?? "verification failed";
		reason = firstErr.trim();
	}
	const sec = ((Date.now() - start) / 1000).toFixed(2);
	if (rejected) caught++;
	console.log(`[${rejected ? "REJECTED" : "ESCAPED "}] ${m.id} (${sec}s) — ${m.promise}`);
	if (rejected) console.log(`    ${reason}`);
}

fs.rmSync(TMP_DIR, { recursive: true, force: true });
console.log(`\nDafny proof-mutant gate: ${caught}/${MUTANTS.length} mutants rejected by verifier.`);
if (caught !== MUTANTS.length) process.exit(1);
