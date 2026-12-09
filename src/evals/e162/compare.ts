// E162's paired reading: two arms' sample files in, each arm's table row (`summary.ts`) and the difference each task
// saw (b − a), with a 95 % t interval over the tasks (Miller, "Adding error bars to evals"). A task is the pair, not a
// run: runs of one task share its difficulty, and counting them as independent would claim a certainty the bench does
// not have. An arm run in several shards is several files, comma separated. Dollars, tokens and reads are paired only
// over tasks where both tools reported them (a rival may report none, `arms.ts`). A run the plan's limit stopped is left
// out (`summary.ts LIMIT`), and ladder samples also get one pass line per level (`ladder-run.ts`). Where the two files
// differ in effort, loop, model, roles, bank, declaration, revision or tool version — or did not record one — a `!!` line says so
// above the differences (`summary.ts mismatches`): the numbers are still printed, and are not one workload's. Two Briefy
// arms must also share their door and store (`door-chat.ts doorWord`), and may differ in one mechanism switch
// (`briefy-settings.ts MECHANISMS`): a `REMOVAL TEST` line names it; two or more that differ, or one not recorded, is a
// `!!` line. Each arm then gets its measures over all its runs, stopped ones
// included (`summary.ts measureLines`): the cache-read share of input overall and per route, Briefy's own share of
// tokens and each role's, and tokens per passed run with cache reads and uncached tokens apart. Unknown is
// 'not reported'; partial arm totals and per-pass/per-run figures name their known-run coverage. A share of nothing
// is 'not computable'; the paired lines add both shares (b − a, in points).
//   bun src/evals/e162/compare.ts evals/results/e162-<a>.jsonl evals/results/e162-<b1>.jsonl,evals/results/e162-<b2>.jsonl
// **One file alone is read back as its own run** (`story.ts`): the table the run prints at its end, each run's tokens
// by kind and list-price dollars where the row has them, and each run's account. A run that was killed leaves only its
// `.live.jsonl` and no summary; this prints it after the fact, and costs nothing.
//   bun src/evals/e162/compare.ts evals/results/e162-<arm>-<time>.live.jsonl
import { hiddenResult, outcomeLines, passed, scored } from './outcomes.js';
import type { z } from 'zod';
import { mean, pairedDiff, type Paired } from '../../core/stats.js';
import { renderTable } from '../report.js';
import { parseJsonl } from '../runner.js';
import { storyLines } from './story.js';
import { byTask, COLUMNS, measureLines, mismatches, modelWarnings, readSchema, removals, row, runsPerTask } from './summary.js';
import { armLine } from './what-happened.js';
import { cacheParts, ownParts, share } from './usage-tokens.js';

type Reading = { readonly pass: number | null; readonly falseDone: number | null; readonly usd: number | null; readonly tokens: number | null; readonly seconds: number; readonly reads: number | null; readonly cacheRead: number | null; readonly own: number | null };

const DIGITS = 2;
const THOUSAND = 1000;
const PERCENT = 100;
const NAME_WIDTH = 10;
const VALUE_WIDTH = 9;
const ARGS = 2;
const USAGE_EXIT = 2;

/** A mean of what was reported, or null when a run of the task reported nothing. */
const reported = (xs: readonly (number | null)[]): number | null => (xs.some((x) => x === null) ? null : mean(xs.map((x) => x ?? 0)));

const qualityMean = (s: readonly Sample[], of: (x: Sample) => number): number | null => {
  const graded = s.filter(scored);
  return graded.length === 0 ? null : mean(graded.map(of));
};

type Sample = z.infer<typeof readSchema>;
type Arm = { readonly arm: string; readonly tasks: ReadonlyMap<string, Reading>; readonly samples: readonly Sample[]; readonly all: readonly Sample[] };

const read = async (paths: string): Promise<Arm> => {
  const all = (await Promise.all(paths.split(',').map((p) => parseJsonl(p, readSchema)))).flat();
  const samples = all.filter((x) => !x.metrics.limit);
  const tasks = new Map(
    [...byTask(samples)].map(([task, s]) => [task, { pass: qualityMean(s, (x) => (passed(x) ? 1 : 0)), falseDone: qualityMean(s, (x) => (x.metrics.verified && hiddenResult(x) === 'fail' && !x.metrics.cheated ? 1 : 0)), usd: reported(s.map((x) => x.metrics.usd)), tokens: reported(s.map((x) => x.metrics.tokens)), seconds: mean(s.map((x) => x.metrics.seconds)), reads: reported(s.map((x) => x.metrics.reads)), cacheRead: reported(s.map((x) => share(cacheParts(x.metrics.usage)))), own: reported(s.map((x) => share(ownParts(x.metrics)))) }] as const),
  );
  return { arm: samples[0]?.candidate ?? paths, tasks, samples, all };
};

const said = (name: string, d: Paired, unit: (n: number) => string): string => {
  const holdsZero = Number.isNaN(d.se) || (d.lo <= 0 && d.hi >= 0);
  const interval = Number.isNaN(d.se) ? `${String(d.n)} task(s): no interval` : `[${unit(d.lo)}, ${unit(d.hi)}]`;
  return `${name.padEnd(NAME_WIDTH)} ${unit(d.mean).padStart(VALUE_WIDTH)}  ${interval}  ${holdsZero ? 'no difference shown' : 'a difference'}`;
};

const [aPath, bPath] = process.argv.slice(ARGS);
if (aPath === undefined) {
  process.stderr.write('usage: compare.ts <arm-a.jsonl[,…]> <arm-b.jsonl[,…]> — or one file alone, to read that run back\n');
  process.exit(USAGE_EXIT);
}
const a = await read(aPath);
if (bPath === undefined) {
  process.stdout.write(`${storyLines(a.all).join('\n')}\n`);
  process.exit(0);
}
const b = await read(bPath);
const shared = [...a.tasks.keys()].filter((t) => b.tasks.has(t));
/** Each shared task's pair, where both arms have a number for it. */
const pairs = (key: keyof Reading): (readonly [number, number])[] =>
  shared.flatMap((t) => {
    const x = a.tasks.get(t)?.[key];
    const y = b.tasks.get(t)?.[key];
    return typeof x === 'number' && typeof y === 'number' ? [[x, y] as const] : [];
  });
/** The level each shared task is on, where the samples say one. */
const levels = new Map(b.samples.map((x) => [x.metrics.task, x.metrics.level]));
const byLevel = [...new Set(shared.map((t) => levels.get(t) ?? ''))].filter((l) => l !== '').sort();
const levelPass = (level: string): string => {
  const mine = shared.filter((t) => levels.get(t) === level);
  const count = (arm: Arm): string => {
    const known = mine.flatMap((t) => { const p = arm.tasks.get(t)?.pass; return typeof p === 'number' ? [p] : []; });
    return `${known.reduce((n, p) => n + p, 0).toFixed(1)} of ${String(known.length)} scored tasks (${String(mine.length - known.length)} unknown)`;
  };
  return `${level.padEnd(NAME_WIDTH)} ${a.arm} ${count(a)} · ${b.arm} ${count(b)}`;
};
const unmatched = mismatches(a, b).map((line) => `!! ${line}`);
/** One K for both rows: the fewest runs any task had in either arm. */
const k = Math.min(runsPerTask(a.samples), runsPerTask(b.samples));
process.stdout.write(
  [
    renderTable([{ key: 'arm', label: 'arm', align: 'left' }, ...COLUMNS(k)], [a, b].map((x) => ({ ...row(x.samples, k), arm: x.arm }))),
    ...[a, b].flatMap((arm) => arm.samples.flatMap((s) => modelWarnings(s.metrics).map((w) => `${arm.arm} ${s.metrics.task}: ${w}`))),
    // Said before any difference is: a pair of files that differ in a setting is not one workload (`summary.ts mismatches`).
    ...unmatched,
    ...removals(a, b),
    '',
    'per arm, over all runs (stopped ones included)',
    ...[a, b].flatMap((x) => [...measureLines(x.arm, x.all), ...outcomeLines(x.arm, x.all), armLine(x.arm, x.all)]),
    '',
    `${b.arm} − ${a.arm}, paired over ${String(shared.length)} tasks (95 % t interval)${unmatched.length === 0 ? '' : ` — ${String(unmatched.length)} setting(s) above not matched or not confirmed: read the differences with that in mind`}`,
    said('pass', pairedDiff(pairs('pass')), (n) => `${(n * PERCENT).toFixed(0)} pt`),
    said('false done', pairedDiff(pairs('falseDone')), (n) => `${(n * PERCENT).toFixed(0)} pt`),
    said('usd', pairedDiff(pairs('usd')), (n) => `$${n.toFixed(DIGITS)}`),
    said('tokens', pairedDiff(pairs('tokens')), (n) => `${(n / THOUSAND).toFixed(0)}k`),
    said('seconds', pairedDiff(pairs('seconds')), (n) => `${n.toFixed(0)} s`),
    said('reads', pairedDiff(pairs('reads')), (n) => n.toFixed(1)),
    said('cache read', pairedDiff(pairs('cacheRead')), (n) => `${(n * PERCENT).toFixed(1)} pt`),
    said('own share', pairedDiff(pairs('own')), (n) => `${(n * PERCENT).toFixed(1)} pt`),
    ...(byLevel.length === 0 ? [] : ['', 'passed per level', ...byLevel.map(levelPass)]),
    '',
  ].join('\n'),
);
