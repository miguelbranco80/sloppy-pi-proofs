#!/usr/bin/env bash
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"
JAR="${TLC_JAR:-$DIR/../../tools/tla2tools.jar}"

echo "=== 1. Foreground ordinary child C (safety + liveness, EXPECT PASS) ==="
java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -noTE -cleanup -workers auto -metadir /tmp/tlc-sched-fg \
  -config "$DIR/SchedulerOwnership.cfg" "$DIR/SchedulerOwnership.tla"

echo ""
echo "=== 2. Background child C (safety + liveness, EXPECT PASS) ==="
java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -noTE -cleanup -workers auto -metadir /tmp/tlc-sched-bg \
  -config "$DIR/SchedulerOwnership_Background.cfg" "$DIR/SchedulerOwnership.tla"

echo ""
echo "=== 3. Mutant RequeueCompletingOnReopen=FALSE (EXPECT deadlock/liveness failure) ==="
if java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -noTE -cleanup -workers 1 -metadir /tmp/tlc-sched-m1 \
  -config "$DIR/SchedulerOwnership_MutantReopen.cfg" "$DIR/SchedulerOwnership.tla"; then
  echo "ERROR: expected TLC to catch RequeueCompletingOnReopen=FALSE!" >&2
  exit 1
fi

echo ""
echo "=== 4. Mutant KeepHeldOutcomeOnAbort=FALSE (EXPECT safety Inv_S2 failure) ==="
if java -XX:+UseParallelGC -cp "$JAR" tlc2.TLC -noTE -cleanup -workers 1 -metadir /tmp/tlc-sched-m2 \
  -config "$DIR/SchedulerOwnership_MutantAbortOverwrite.cfg" "$DIR/SchedulerOwnership.tla"; then
  echo "ERROR: expected TLC to catch KeepHeldOutcomeOnAbort=FALSE!" >&2
  exit 1
fi

echo ""
echo "All SchedulerOwnership TLC checks behaved as expected (2 clean passes, 2 expected mutant counterexamples)."
