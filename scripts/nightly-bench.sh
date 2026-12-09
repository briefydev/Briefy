#!/usr/bin/env bash
# **Briefy re-tests itself** (the owner's plan, 2026-10-14, step 5 S6): the ladder's quick levels — L1 easy work, L2 the
# toy bank and two goals, L5 the watched main — through the chat as a person uses it, on whatever login this machine's
# CLI has, compared with the run before (`src/evals/e162/compare.ts`), and one line a night in
# `evals/results/nightly.log`. Nothing runs it on its own: schedule it yourself (README, Receipts).
set -euo pipefail
cd "$(dirname "$0")/.."
results=evals/results
mkdir -p "$results"
last="$(cat "$results/nightly.last" 2>/dev/null || true)"
BENCH_BANK=ladder BENCH_DOOR=chat BENCH_K=1 BENCH_ARM=nightly BENCH_LEVELS=L1,L2,L5 scripts/evals.sh e162 > "$results/nightly-run.txt" 2>&1 || true
now="$(ls -t "$results"/e162-*.jsonl 2>/dev/null | head -1 || true)"
if [ -z "$now" ] || [ "$now" = "$last" ]; then
  echo "$(date -u +%FT%TZ) $(git rev-parse --short HEAD) no samples — see $results/nightly-run.txt" >> "$results/nightly.log"
  exit 1
fi
passed="$(grep -c '"ok":true' "$now" || true)"
total="$(grep -c '' "$now")"
if [ -n "$last" ] && [ -f "$last" ]; then bun src/evals/e162/compare.ts "$last" "$now" > "$results/nightly-compare.txt" 2>&1 || true; fi
echo "$(date -u +%FT%TZ) $(git rev-parse --short HEAD) passed ${passed}/${total} · $now${last:+ · against $last: $results/nightly-compare.txt}" >> "$results/nightly.log"
echo "$now" > "$results/nightly.last"
