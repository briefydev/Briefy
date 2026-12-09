// E17 — adapters (R13): the same fixture task on every adapter this machine can run; pass, tokens, cost and
// seconds per adapter go on the table, so routing is by evidence. Real workers, real minutes.
import { detectAuth } from '../../providers/auth.js';
import { adaptersFor } from '../../workers/index.js';
import { fixtureRepo } from '../../workers/fixture.js';
import { allPass, bootReal, ledgerOf, orNoAdapters, runEval, sampleOf, write, type Sample } from '../kit.js';

type Metrics = { readonly passed: boolean; readonly tokens: number; readonly costUsd: number; readonly seconds: number };

const LINE = 'add an exported function double(n) to src/index.ts and a passing test for it in src/index.test.mjs using node:test; run the tests';
const MS_PER_S = 1000;
const DECIMALS = 3;

const fixture = (): Promise<string> =>
  fixtureRepo(
    {
      'package.json': JSON.stringify({ name: 'e17-fixture', type: 'module', scripts: { test: 'node --test src/' } }, null, 1),
      'src/index.ts': 'export const identity = (n: number): number => n;\n',
    },
    'fixture',
  );

await runEval<Metrics>({
  id: 'e17',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 1,
  columns: [
    { key: 'n', label: 'pass/n', align: 'right' },
    { key: 'tokens', label: 'tokens', align: 'right' },
    { key: 'cost', label: 'usd', align: 'right' },
    { key: 'seconds', label: 'seconds', align: 'right' },
  ],
  footer: 'gate: every adapter that this machine can run finishes the fixture task; the numbers route the next one',
  run: async () => {
    const adapters = adaptersFor(await detectAuth()).map((a) => a.capability.id);
    const groups = [];
    for (const adapter of adapters) {
      const b = await bootReal(await fixture());
      const id = `e17-${adapter}`;
      const started = performance.now();
      const r = b.runner ? await b.runner.run(id, LINE, 'implement') : null;
      const seconds = (performance.now() - started) / MS_PER_S;
      const rows = ledgerOf(b, id);
      await b.stop();
      const metrics: Metrics = { passed: r?.ok === true, tokens: rows.reduce((n, u) => n + u.input + u.output, 0), costUsd: rows.reduce((n, u) => n + u.costUsd, 0), seconds };
      write(`  ${adapter}: ${metrics.passed ? 'pass' : `fail (${r?.ok === false ? r.error : 'no runner'})`} tokens=${String(metrics.tokens)} usd=${metrics.costUsd.toFixed(DECIMALS)} s=${seconds.toFixed(0)}`);
      const samples: Sample<Metrics>[] = [sampleOf({ evalId: 'e17', candidate: adapter, caseId: id, ok: metrics.passed, metrics })];
      groups.push(allPass(adapter, samples, { tokens: String(metrics.tokens), cost: metrics.costUsd.toFixed(DECIMALS), seconds: seconds.toFixed(0) }));
    }
    return orNoAdapters(groups, { tokens: '-', cost: '-', seconds: '-' });
  },
});
