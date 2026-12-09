// E19 — cold start, and the brief's parts (pain 3; T28): what a real worker does before its first edit on a
// fixture repo, under the full brief and under the brief with one part left out — the project card, the recalled
// task rules, the siblings, the handoff (`arms.ts`). Three runs per arm; a part whose absence moves nothing
// beyond the full brief's own spread is named as dead weight in the last line. Cutting one is the owner's call:
// `core/budgets.ts BRIEF` moves only on their word, filed as a decision (T27). Real workers, real minutes: on demand.
import { spentOf } from '../../harness/spend.js';
import { mean, summarize } from '../../core/stats.js';
import { builderOf, countOf, noCalls, tally, type Calls } from '../first-edit.js';
import { bootReal, OK_COLUMN, ratio, runEval, runOne, sampleOf, type Sample, write } from '../kit.js';
import { okCount, type Group } from '../runner.js';
import { unattended } from '../scripted.js';
import { fixture, FULL, leftOut, LINE, seed } from './arms.js';

type Metrics = {
  readonly exploratory: number;
  readonly firstEditAt: number | null;
  readonly tools: number;
  /** The builder's session: every token it moved, and the seconds from its first word to its last. */
  readonly tokens: number;
  readonly seconds: number;
  /** The worker came back with a report at all — the measurement happened. */
  readonly reported: boolean;
};

const MAX_EXPLORATORY = 3;
const RUNS = 3;
const MS = 1000;
const K = 1000;

type Booted = Awaited<ReturnType<typeof bootReal>>;

/** Every session's calls, keyed by worker, as they happen (`first-edit.ts`, which E162 reads too). */
const watch = (b: Booted): Calls => {
  const calls = noCalls();
  b.bus.subscribe((e) => {
    tally(calls, e);
  });
  return calls;
};

/** Every token the builder's session moved: what each request read (`spentOf`, the cache halves counted once) plus
 *  what it wrote — the tester's rows and the front's asides are on the same ledger and stay off this count. */
const tokensOf = (b: Booted, workerId: string): number => {
  const rows = b.store.usage({});
  return rows.ok ? rows.value.filter((r) => r.workerId === workerId).reduce((n, r) => n + spentOf(r, 1).raw + r.output, 0) : 0;
};

/** One run: a fresh fixture and a fresh boot, this arm's sources put in place, the task through the runner. */
const measure = async (armId: string, n: number): Promise<Sample<Metrics>> => {
  const cwd = await fixture();
  const b = await bootReal(cwd);
  await unattended(b);
  // The builder's leg is the subject; a review after it would still be writing when the boot stops.
  await b.tasks.setReviewMode('off');
  const watched = watch(b);
  const options = await seed(b, cwd, armId);
  const id = `${armId}-${String(n)}`;
  const r = await runOne(b, id, LINE, options);
  const builder = builderOf(watched, id);
  const { from, to, ...c } = countOf(watched, builder);
  const m: Metrics = { ...c, tokens: tokensOf(b, builder), seconds: (to - from) / MS, reported: r.ok };
  await b.stop();
  write(`  ${id} ${r.ok ? 'reported' : `failed: ${r.error}`} exploratory=${String(m.exploratory)} firstEditAt=${String(m.firstEditAt)} tools=${String(m.tools)} tokens=${String(m.tokens)} seconds=${m.seconds.toFixed(1)}`);
  return sampleOf({ evalId: 'e19', candidate: armId, caseId: id, ok: r.ok && m.firstEditAt !== null, metrics: m });
};

const of = (samples: readonly Sample<Metrics>[], key: 'exploratory' | 'tools' | 'tokens' | 'seconds'): number[] => samples.map((s) => s.metrics[key]);

/** `mean (min–max)`: the arm's reading and its spread, in the unit the column names. */
const cell = (values: readonly number[], unit: (n: number) => string): string => {
  const s = summarize(values);
  return `${unit(mean(values))} (${unit(s.min)}–${unit(s.max)})`;
};
const one = (n: number): string => n.toFixed(1);
const whole = (n: number): string => String(Math.round(n));
const thousands = (n: number): string => `${(n / K).toFixed(1)}k`;

const row = (samples: readonly Sample<Metrics>[]): Group<Metrics>['row'] => ({
  n: ratio(okCount(samples), samples.length),
  exploratory: cell(of(samples, 'exploratory'), one),
  tools: cell(of(samples, 'tools'), one),
  tokens: cell(of(samples, 'tokens'), thousands),
  seconds: cell(of(samples, 'seconds'), whole),
});

/** A part **moved** the worker when the mean exploratory calls without it fall outside the full brief's range, or a
 *  run failed that passed with it. Thin samples read conservatively: a doubt keeps the part (cutting one that
 *  mattered costs more than carrying one that did not). */
const moved = (arm: Group<Metrics>, full: Group<Metrics>): boolean => {
  const range = summarize(of(full.samples, 'exploratory'));
  const m = mean(of(arm.samples, 'exploratory'));
  return m < range.min || m > range.max || okCount(arm.samples) < okCount(full.samples);
};

const reading = (groups: readonly Group<Metrics>[]): string => {
  const full = groups.find((g) => g.candidate === FULL);
  if (full === undefined || full.samples.length === 0) return 'no full-brief arm ran: nothing to read';
  const range = summarize(of(full.samples, 'exploratory'));
  const arms = groups.filter((g) => g.candidate !== FULL && g.samples.length > 0).map((g) => ({ part: leftOut(g.candidate) ?? g.candidate, moved: moved(g, full) }));
  const names = (o: { readonly moved: boolean }): string => arms.filter((a) => a.moved === o.moved).map((a) => a.part).join(', ') || 'none';
  return `dead weight: ${names({ moved: false })} · load-bearing: ${names({ moved: true })} — a part is dead weight when the mean exploratory calls without it stay inside the full brief's range (${String(range.min)}–${String(range.max)}) and no run fails that passed`;
};

/** The full brief holds E19's cold-start bar — a worker at its first edit within the gate's exploratory calls, on
 *  the mean of its runs — and every run of every arm came back to be counted. The old second clause, "with the card
 *  never more than without", was one sample against one (2026-08-27); three against three read 2.0 against 1.0
 *  inside a 0–4 spread, which is the reading's job now, not a gate's (T28, 2026-09-21). */
const verdict = (g: Group<Metrics>): boolean => {
  const reported = g.samples.every((s) => s.metrics.reported);
  if (g.candidate !== FULL) return reported;
  return reported && g.samples.every((s) => s.ok) && mean(of(g.samples, 'exploratory')) <= MAX_EXPLORATORY;
};

await runEval<Metrics>({
  id: 'e19',
  casesPath: 'src/evals/sets/e19.jsonl',
  defaultLimit: 5,
  columns: [
    OK_COLUMN,
    { key: 'exploratory', label: 'exploratory calls before first edit', align: 'right' },
    { key: 'tools', label: 'tool calls', align: 'right' },
    { key: 'tokens', label: 'tokens', align: 'right' },
    { key: 'seconds', label: 'seconds', align: 'right' },
  ],
  footer: reading,
  run: async (cases, args) => {
    const arms = cases.filter((c) => args.only === undefined || c.id === args.only);
    const groups: Group<Metrics>[] = [];
    for (const arm of arms) {
      write(`${arm.id} — ${arm.input}`);
      const samples: Sample<Metrics>[] = [];
      for (let n = 1; n <= RUNS; n += 1) samples.push(await measure(arm.id, n));
      groups.push({ candidate: arm.id, samples, row: row(samples), pass: false });
    }
    write(`gate: the full brief ≤ ${String(MAX_EXPLORATORY)} exploratory calls before the first edit on the mean; every run of every arm reported`);
    return groups.map((g) => ({ ...g, pass: verdict(g) }));
  },
});
