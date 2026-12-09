#!/usr/bin/env bash
set -euo pipefail

DIR="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(cd "$DIR/../.." && pwd)"
DAFNY="${DAFNY_BIN:-$ROOT/tools/dafny/dafny}"

echo "=== 1. Dafny verify (unbounded W1-W6 proofs) ==="
"$DAFNY" verify "$DIR/WriterCore.dfy"

echo ""
echo "=== 2. Dafny audit (anti-cheating: zero assumes/axioms) ==="
"$DAFNY" audit "$DIR/WriterCore.dfy"

echo ""
echo "=== 3. Compile WriterCore.dfy -> gen/WriterCore.js ==="
mkdir -p "$DIR/gen"
"$DAFNY" translate js --no-verify --include-runtime --output "$DIR/gen/WriterCore" "$DIR/WriterCore.dfy"

echo ""
echo "=== 4. 369 fault scenarios + bundled SQLite Bug 1 + Bug 2 checks ==="
node "$DIR/test-verified-writer.mjs"

echo ""
echo "=== 5. Pi Durable's real session-group-commit.test.ts (40 upstream tests) ==="
OVERRIDE_WRITER="$DIR/verified-writer.mjs" node "$DIR/run-pi-group-commit-suite.mjs"

echo ""
echo "=== 6. Dafny proof-mutant gate (7/7 core mutants rejected by verifier) ==="
node "$DIR/proof-mutants.mjs"

echo ""
echo "=== 7. Brooker Part II async-shell blind-spot check (4/4 shell mutants caught) ==="
node "$DIR/shell-mutants.mjs"

echo ""
echo "Stage 3A complete: all verification, compilation, test, and mutant gates passed."
