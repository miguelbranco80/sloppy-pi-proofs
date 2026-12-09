#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
JAR="${TLC_JAR:-$DIR/../../tools/tla2tools.jar}"

echo "=== 1. Real JsonlStorage fsync:true protocol (EXPECT PASS) ==="
java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -noTE -cleanup -workers auto -metadir /tmp/tlc-jsonl-clean \
  -config "$DIR/JsonlRecovery.cfg" "$DIR/JsonlRecovery.tla"

echo ""
echo "=== 2. Mutant ClearDurableOnReclaim=FALSE (#12683) (EXPECT counterexample: Inv_J1) ==="
if java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -noTE -cleanup -workers 1 -metadir /tmp/tlc-jsonl-m1 \
  -config "$DIR/JsonlRecovery_MutantClearDurable.cfg" "$DIR/JsonlRecovery.tla"; then
  echo "ERROR: expected TLC to catch ClearDurableOnReclaim=FALSE!" >&2
  exit 1
fi

echo ""
echo "=== 3. Mutant FlushMainBeforeReclaim=FALSE (EXPECT counterexample: Inv_J1) ==="
if java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -noTE -cleanup -workers 1 -metadir /tmp/tlc-jsonl-m2 \
  -config "$DIR/JsonlRecovery_MutantFlushMain.cfg" "$DIR/JsonlRecovery.tla"; then
  echo "ERROR: expected TLC to catch FlushMainBeforeReclaim=FALSE!" >&2
  exit 1
fi

echo ""
echo "All JsonlRecovery TLC checks behaved as expected (1 clean pass, 2 expected mutant counterexamples)."
