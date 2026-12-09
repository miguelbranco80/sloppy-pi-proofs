#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"

echo "=== Step 1: TLA+/TLC parent-child ownership, abort, & crash-reopen model ==="
"$DIR/run-tlc.sh"

echo ""
echo "=== Step 2: Adversarial 9-campaign TaskScheduler simulator + 40-seed fuzzer ==="
node "$DIR/scheduler-sim.mjs"

echo ""
echo "=== Step 3: Control + 7-mutant TaskScheduler gate ==="
node "$DIR/scheduler-mutants.mjs"

echo ""
echo "=== Step 4: Standalone bundled SQLite repro of wake() host-liveness bugs (S1, S1b, S2, S3) ==="
node "$DIR/wake-liveness-repro.mjs"

echo ""
echo "=== Stage 4B ALL GATES PASSED ==="
