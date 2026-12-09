#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"

echo "=== Step 1: TLA+/TLC two-tier POSIX crash-consistency model ==="
"$DIR/run-tlc.sh"

echo ""
echo "=== Step 2: Deterministic PowerLossFileSystem crash simulator (555 fsync:true images + races + error injection + fsync:false contrast) ==="
node "$DIR/jsonl-crash-sim.mjs"

echo ""
echo "=== Step 3: Control + 7-mutant crash-window gate ==="
node "$DIR/jsonl-mutants.mjs"

echo ""
echo "=== Step 4: Standalone readOnly torn-tail equal-size race repro (real NodeExecutionEnv) ==="
node "$DIR/readonly-equal-size-repro.mjs"

echo ""
echo "=== Stage 4A ALL GATES PASSED ==="
