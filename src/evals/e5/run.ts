// E5 — cost (R1 §3.2, R2): the front prefix must actually cache, turn after turn; the ledger is the proof.
import { openEvalFront } from '../front-fixture.js';
import { ratio, runEval, write, type EvalCase, type Group, type Sample } from '../runner.js';

type Metrics = { readonly cacheRead: number; readonly input: number; readonly output: number; readonly costUsd: number };

const HIT_GATE = 0.8;
const PERCENT = 100;
const USD_DECIMALS = 4;

const collect = async (cases: readonly EvalCase[], cwd: string): Promise<{ candidate: string; samples: Sample<Metrics>[] }> => {
  const booted = await openEvalFront(cwd);
  for (const c of cases) await booted.front.run(c.input);
  const rows = booted.store.usage({ path: booted.front.candidate });
  await booted.stop();
  if (!rows.ok) throw rows.error;
  const samples = rows.value.map((r, i) => ({
    evalId: 'e5',
    candidate: booted.front.candidate,
    caseId: cases[i]?.id ?? String(i),
    at: new Date(r.at).toISOString(),
    ok: i === 0 || r.cacheRead > 0,
    note: '',
    metrics: { cacheRead: r.cacheRead, input: r.input, output: r.output, costUsd: r.costUsd },
  }));
  return { candidate: booted.front.candidate, samples };
};

const summarise = (candidate: string, samples: readonly Sample<Metrics>[]): Group<Metrics> => {
  const later = samples.slice(1);
  const hits = later.filter((s) => s.ok).length;
  const n = samples.length;
  const avg = (pick: (m: Metrics) => number): string => (n === 0 ? '—' : String(Math.round(samples.reduce((a, s) => a + pick(s.metrics), 0) / n)));
  return {
    candidate,
    samples,
    pass: later.length > 0 && hits / later.length >= HIT_GATE,
    row: {
      hits: ratio(hits, later.length),
      tokens: `${avg((m) => m.input + m.cacheRead)}·${avg((m) => m.output)}`,
      cost: samples.reduce((a, s) => a + s.metrics.costUsd, 0).toFixed(USD_DECIMALS),
    },
  };
};

await runEval<Metrics>({
  id: 'e5',
  casesPath: 'src/evals/sets/e4.jsonl',
  defaultLimit: 10,
  columns: [
    { key: 'hits', label: 'cache hits from turn 2', align: 'right' },
    { key: 'tokens', label: 'tokens/turn (in·out)', align: 'right' },
    { key: 'cost', label: 'usd total', align: 'right' },
  ],
  footer: `gate: cache-hit rate ≥ ${String(HIT_GATE * PERCENT)}% on front turns after the first`,
  run: async (cases, args) => {
    const { candidate, samples } = await collect(cases, args.cwd);
    write(`  ${String(samples.length)} front turns · cacheRead per turn: ${samples.map((s) => String(s.metrics.cacheRead)).join(' ')}`);
    return [summarise(candidate, samples)];
  },
});
