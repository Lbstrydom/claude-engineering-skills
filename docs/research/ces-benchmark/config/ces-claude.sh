#!/usr/bin/env bash
# The CES side's start script: bench-claude with CES attached around the step (docs/plans/ces-benchmark.md §2.3).
# Mounted read-only as /opt/ces/bin/ces-claude, beside bench-claude. Exit codes: see bench-claude.
set -u
dir=$(dirname -- "$0")
implementation="$dir/bench-claude"
[ -f "$implementation" ] || implementation="$dir/bench-claude.sh"
export CES_BENCH_MODE=ces
exec bash "$implementation" "$@"
