// The loop-hold histogram of a daemon's log (scale step 0, `src/evals/shared/hold-histogram.ts`): every hold by day and by
// cause, CPU-bound apart from waiting — the numbers each scale step's report shows before and after. It only reads.
// Usage: bun scripts/holds.mts [log] [--json]   (log: the daemon log of $BRIEFY_HOME, else ~/.briefy/daemon.log)
import { readFileSync } from 'node:fs';
import { paths } from '../src/core/paths.js';
import { localDate, localMinute } from '../src/core/time.js';
import { histogramOf, type Kind, type Tally } from '../src/evals/shared/hold-histogram.js';

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--')) ?? paths.log;
const h = histogramOf(readFileSync(file, 'utf8'), localDate);

if (args.includes('--json')) {
  console.log(JSON.stringify({ file, ...h }, null, 2));
  process.exit(0);
}

const MS_PER_S = 1000;
const MS_PER_H = 3_600_000;
const count = (n: number): string => n.toLocaleString('en-US');
const seconds = (ms: number): string => (ms / MS_PER_S).toLocaleString('en-US', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const millis = (ms: number): string => (Number.isNaN(ms) ? '—' : count(ms));
const part = (t: Tally, k: Kind): string => `${count(t.kinds[k].holds)} / ${seconds(t.kinds[k].ms)}`;
const spread = (t: Tally): readonly string[] => [millis(t.p50), millis(t.p90), millis(t.p99), millis(t.max)];

/** Rows of cells, each column padded to its widest cell: the first left, the rest right. */
const table = (rows: readonly (readonly string[])[]): string => {
  const widths = (rows[0] ?? []).map((_, i) => Math.max(...rows.map((r) => (r[i] ?? '').length)));
  return rows.map((r) => r.map((cell, i) => (i === 0 ? cell.padEnd(widths[i] ?? 0) : cell.padStart(widths[i] ?? 0))).join('  ')).join('\n');
};

const covered = h.from === null || h.to === null ? 'no stamped line' : `${localMinute(h.from)} → ${localMinute(h.to)} (${((h.to - h.from) / MS_PER_H).toFixed(1)} h)`;
console.log(`Loop holds in ${file} — ${covered}`);
console.log(`the daemon: ${count(h.all.holds)} holds, ${seconds(h.all.ms)} s held — CPU-bound (≥ 80% CPU) ${part(h.all, 'cpu-bound')} s · mixed ${part(h.all, 'mixed')} s · waiting (< 30% CPU) ${part(h.all, 'waiting')} s · hold ms p50 ${millis(h.all.p50)} · p90 ${millis(h.all.p90)} · p99 ${millis(h.all.p99)} · max ${millis(h.all.max)}`);
console.log(`its repo hosts: ${count(h.hosts.holds)} holds, ${seconds(h.hosts.ms)} s held (their own loops, not counted above)`);
console.log('');
console.log('By day (holds n / held s):');
console.log(table([
  ['day', 'holds', 'held s', 'CPU-bound', 'mixed', 'waiting', 'p50 ms', 'p90', 'p99', 'max'],
  ...h.days.map((d) => [d.day, count(d.holds), seconds(d.ms), part(d, 'cpu-bound'), part(d, 'mixed'), part(d, 'waiting'), ...spread(d)]),
]));
console.log('');
console.log('By cause (a hold is charged to every piece of work running in it; "alone": the only one):');
console.log(table([
  ['cause', 'holds', 'held s', 'CPU-bound', 'waiting', 'p50 ms', 'p90', 'p99', 'max', 'alone', 'alone s', 'alone CPU-bound'],
  ...h.causes.map((c) => [c.cause, count(c.all.holds), seconds(c.all.ms), part(c.all, 'cpu-bound'), part(c.all, 'waiting'), ...spread(c.all), count(c.alone.holds), seconds(c.alone.ms), part(c.alone, 'cpu-bound')]),
]));
