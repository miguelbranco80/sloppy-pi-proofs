#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
JAR="${TLC_JAR:-$DIR/../../tools/tla2tools.jar}"

echo "=== 1. Independent spec Writer.tla (HSH, safety + liveness) ==="
java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -cleanup -workers auto -metadir /tmp/tlc-hsh \
  -config "$DIR/Writer.cfg" "$DIR/Writer.tla"

echo ""
echo "=== 2. Independent spec Writer.tla (SHS, safety + liveness) ==="
java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -cleanup -workers auto -metadir /tmp/tlc-shs \
  -config "$DIR/Writer_SHS.cfg" "$DIR/Writer.tla"

echo ""
echo "=== 3. Faithful model of shipping writer.ts on [H, S] (EXPECT counterexample: Finding 1) ==="
if java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -noTE -cleanup -workers 1 -metadir /tmp/tlc-bug-hs \
  -config "$DIR/WriterPiActual_HS.cfg" "$DIR/WriterPiActual.tla"; then
  echo "ERROR: expected TLC to find Finding 1 counterexample!" >&2
  exit 1
fi

echo ""
echo "=== 4. Faithful model of shipping writer.ts on [S, H] (EXPECT counterexample: Finding 2) ==="
if java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -noTE -cleanup -workers 1 -metadir /tmp/tlc-bug-sh \
  -config "$DIR/WriterPiActual_SH.cfg" "$DIR/WriterPiActual.tla"; then
  echo "ERROR: expected TLC to find Finding 2 counterexample!" >&2
  exit 1
fi

echo ""
echo "All TLC checks behaved as expected (2 clean passes, 2 expected Pi-bug counterexamples)."
