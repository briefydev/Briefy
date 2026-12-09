// E10 — visibility (pain 10): the board row equals the ledger for every task — tokens, cost, worker, state.
import { OK_COLUMN, ratio, runEval, sampleOf, type EvalCase, type Sample, write } from '../runner.js';
import { oneStepWorker } from '../kit.js';
import { allPass, bootScripted, runOne } from '../scripted.js';
import type { WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';

type Metrics = { readonly boardCost: number; readonly ledgerCost: number; readonly boardCtx: number; readonly lastCtx: number; readonly stateOk: boolean; readonly hashesOk: boolean };

const LEGS = 3;
const TOKENS = 1000;
const COST = 0.01;

/** Spends a known amount per leg so the board and the ledger can be compared exactly. */
const EPS = 1e-9;

const spender: WorkerAdapter = oneStepWorker(async function* spend(): AsyncGenerator<WorkerEvent> {
  await Promise.resolve();
  for (let i = 1; i <= LEGS; i += 1) {
    yield { type: 'tool', id: '', name: `step-${String(i)}`, input: {}, parent: null };
    yield { type: 'usage', usage: { input: TOKENS * i, output: 10, cacheRead: 0, cacheWrite: 0 }, contextTokens: TOKENS * i, costUsd: COST, window: null, model: null };
  }
});

const same = (a: number, b: number): boolean => Math.abs(a - b) < EPS;

type Row = { costUsd: number; contextTokens: number; state: string; rulesHash: string; cardHash: string };

const metricsOf = (row: Row | undefined, ledgerCost: number): Metrics => ({
  boardCost: row?.costUsd ?? Number.NaN,
  ledgerCost,
  boardCtx: row?.contextTokens ?? Number.NaN,
  lastCtx: TOKENS * LEGS,
  stateOk: row?.state === 'done',
  hashesOk: row !== undefined && row.rulesHash !== '' && row.cardHash !== '',
});

const judge = (c: EvalCase, row: Row | undefined, ledgerCost: number): Sample<Metrics> => {
  const metrics = metricsOf(row, ledgerCost);
  const ok = same(metrics.boardCost, metrics.ledgerCost) && metrics.boardCtx === metrics.lastCtx && metrics.stateOk && metrics.hashesOk;
  if (!ok) write(`  ${c.id} BAD ${JSON.stringify(metrics)}`);
  return sampleOf({ evalId: 'e10', candidate: 'board', caseId: c.id, ok, metrics });
};

await runEval<Metrics>({
  id: 'e10',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 3,
  columns: [
    OK_COLUMN,
    { key: 'cost', label: 'board cost = ledger', align: 'right' },
    { key: 'ctx', label: 'board ctx = last usage', align: 'right' },
    { key: 'hashes', label: 'rules/card hashes set', align: 'right' },
  ],
  footer: 'gate: every board row equals the ledger, carries the hashes of what was injected, and ends in a terminal state',
  run: async (cases: readonly EvalCase[]) => {
    const b = await bootScripted(spender);
    b.store.insertMemory({ text: 'Every file stays under 300 lines', kind: 'rule', tags: [], source: 'e10' });
    for (const c of cases) await runOne(b, c.id, c.input);
    const rows = b.store.tasks();
    const samples = cases.map((c) => {
      const row = rows.ok ? rows.value.find((r) => r.id === c.id) : undefined;
      const ledger = b.store.usage({ taskId: c.id });
      return judge(c, row, ledger.ok ? ledger.value.reduce((n, r) => n + r.costUsd, 0) : Number.NaN);
    });
    await b.stop();
    return [
      allPass('board', samples, {
        cost: ratio(samples.filter((s) => same(s.metrics.boardCost, s.metrics.ledgerCost)).length, samples.length),
        ctx: ratio(samples.filter((s) => s.metrics.boardCtx === s.metrics.lastCtx).length, samples.length),
        hashes: ratio(samples.filter((s) => s.metrics.hashesOk).length, samples.length),
      }),
    ];
  },
});
