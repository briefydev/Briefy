// E92 — E-small (tasks/tasks_2026-09-16.md row 9): one README line through the real pipeline — the real front,
// the real worker — on the fixture repo, and the whole of it is small. Measured on 2026-09-16 at 9f4a88a: 170 s
// and ~$1.50, of which the tester (77 s, $0.50) and the reviewer session (51 s, $0.78) were three quarters of the
// time and most of the money; our own code was under a second. Fix 3 sizes the line `trivial` (no tester, no
// omission pass), fix 4 scales the review, and this is the gate that says the pipeline stays small for a small
// task: done, in under ninety seconds, for under fifty cents, one verify round, and no reviewer session.
// Real model, real seconds: on demand, like every eval that needs a login (R22).
import type { Stamped } from '../../core/events.js';
import { fixtureRepo } from '../../workers/fixture.js';
import { allPass, bootReal, observed, OK_COLUMN, orNoAdapters, runEval, sampleOf, untilEvent, write, type EvalCase, type Sample } from '../kit.js';

type Metrics = { readonly passed: boolean; readonly seconds: number; readonly costUsd: number; readonly verifyRounds: number; readonly sessionReview: boolean };

const MAX_SECONDS = 90;
const MAX_USD = 0.5;
const MS_PER_S = 1000;
const DECIMALS = 2;
/** How long the review loop is given after the finish to say what it will do: the judge's one call. */
const REVIEW_SAID_MS = 30_000;

const fixture = (): Promise<string> =>
  fixtureRepo(
    {
      'package.json': JSON.stringify({ name: 'e92-fixture', type: 'module', scripts: { test: 'node --test src/' } }, null, 1),
      'README.md': '# e92\n\nA small fixture.\n',
      'src/index.ts': 'export const identity = (n: number): number => n;\n',
      'src/index.test.mjs': 'import test from "node:test"; import assert from "node:assert"; test("identity", () => { assert.equal(1, 1); });\n',
    },
    'fixture',
  );

/** What the review loop said of the finished task: nothing filed (`none`), a one-call review, or a session with
 *  a task of its own — the one outcome this gate refuses. */
const reviewSaid = (e: Stamped, taskId: string): boolean => (e.type === 'task.alert' && e.kind === 'declared' && e.taskId === taskId) || (e.type === 'review.priced' && e.taskId === taskId) || (e.type === 'task.reviewed' && e.taskId === taskId);

const timeout = (ms: number): Promise<void> => new Promise((resolve) => { setTimeout(resolve, ms).unref(); });

type Run = { readonly r: { readonly ok: boolean; readonly error?: string } | null; readonly seen: readonly Stamped[]; readonly seconds: number; readonly costUsd: number };

/** One case through the real pipeline, on a boot of its own: the outcome, every event, the clock and the ledger. */
const ran = async (c: EvalCase): Promise<Run> => {
  const { b, seen } = observed(await bootReal(await fixture()));
  const started = performance.now();
  const r = b.runner ? await b.runner.run(c.id, c.input, 'implement') : null;
  const seconds = (performance.now() - started) / MS_PER_S;
  // The review loop decides after the finish: wait for its word, or for the clock — a loop that says nothing
  // in thirty seconds is a defect this gate should see as one.
  if (r?.ok === true && !seen.some((e) => reviewSaid(e, c.id))) await Promise.race([untilEvent(b, (e) => reviewSaid(e, c.id)), timeout(REVIEW_SAID_MS)]);
  // Every dollar the run spent — the worker's rows and the front's asides (spec, judge, one-call review) alike:
  // the store is this boot's own, so the whole ledger is this task's.
  const ledger = b.store.usage({});
  await b.stop();
  return { r: r === null ? null : r.ok ? { ok: true } : { ok: false, error: r.error }, seen, seconds, costUsd: (ledger.ok ? ledger.value : []).reduce((n, u) => n + u.costUsd, 0) };
};

const measured = (c: EvalCase, run: Run): Metrics => ({
  passed: run.r?.ok === true,
  seconds: run.seconds,
  costUsd: run.costUsd,
  verifyRounds: run.seen.filter((e) => e.type === 'task.verified' && e.taskId === c.id).length,
  sessionReview: run.seen.some((e) => e.type === 'review.priced' && e.taskId === c.id && e.reviewTaskId !== ''),
});

const holds = (m: Metrics): boolean => m.passed && m.seconds <= MAX_SECONDS && m.costUsd <= MAX_USD && m.verifyRounds === 1 && !m.sessionReview;

const line = (c: EvalCase, run: Run, m: Metrics): string =>
  `  ${c.id} ${holds(m) ? 'ok ' : 'BAD'} ${m.passed ? 'done' : `failed (${run.r?.ok === false ? (run.r.error ?? '') : 'no runner'})`} · ${m.seconds.toFixed(0)} s · $${m.costUsd.toFixed(DECIMALS)} · verify ×${String(m.verifyRounds)} · ${m.sessionReview ? 'reviewer session' : 'no session'}`;

/** The table's row: the one case's numbers. */
const rowOf = (m: Metrics | undefined): Record<string, string> => (m === undefined ? {} : { seconds: m.seconds.toFixed(0), cost: m.costUsd.toFixed(DECIMALS), verify: String(m.verifyRounds), review: m.sessionReview ? 'session' : 'none / one call' });

await runEval<Metrics>({
  id: 'e92',
  casesPath: 'src/evals/sets/e92.jsonl',
  defaultLimit: 1,
  columns: [OK_COLUMN, { key: 'seconds', label: 'seconds', align: 'right' }, { key: 'cost', label: 'usd', align: 'right' }, { key: 'verify', label: 'verify', align: 'right' }, { key: 'review', label: 'review', align: 'right' }],
  footer: `gate: done · ≤ ${String(MAX_SECONDS)} s · ≤ $${MAX_USD.toFixed(DECIMALS)} · one verify round · no reviewer session`,
  run: async (cases: readonly EvalCase[]) => {
    const samples: Sample<Metrics>[] = [];
    for (const c of cases) {
      const run = await ran(c);
      const m = measured(c, run);
      write(line(c, run, m));
      samples.push(sampleOf({ evalId: 'e92', candidate: 'pipeline', caseId: c.id, ok: holds(m), metrics: m }));
    }
    return orNoAdapters(samples.length === 0 ? [] : [allPass('pipeline', samples, rowOf(samples[0]?.metrics))], { seconds: '-', cost: '-', verify: '-', review: '-' });
  },
});
