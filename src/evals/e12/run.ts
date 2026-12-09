// E12 — reviewer precision (pain 6): a real worker in review mode on a fixture branch with seeded defects; its
// findings are judged deterministically against the seeds (same file, within three lines). Real minutes.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commitAll, fixtureRepo } from '../../workers/fixture.js';
import { OK_COLUMN, allPass, bootReal, ratio, runEval, sampleOf, type Sample, write } from '../kit.js';

type Metrics = { readonly hits: number; readonly seeded: number; readonly findings: number; readonly precision: number; readonly recall: number };

const WINDOW = 3;
const MIN_PRECISION = 0.8;
const MIN_RECALL = 0.6;

/** Seeded defects: line numbers are the ones in CALC below. */
const SEEDS = [
  { path: 'src/calc.ts', line: 4, what: 'off-by-one: <= walks past the end' },
  { path: 'src/calc.ts', line: 9, what: 'division by zero unguarded' },
  { path: 'src/calc.ts', line: 14, what: 'returns the wrong accumulator (max instead of min)' },
];
const CALC = [
  'export const sum = (xs: readonly number[]): number => {',
  '  let total = 0;',
  '  // sums every element',
  '  for (let i = 0; i <= xs.length; i += 1) total += xs[i] ?? 0;',
  '  return total;',
  '};',
  '',
  'export const mean = (xs: readonly number[]): number => {',
  '  return sum(xs) / xs.length;',
  '};',
  '',
  'export const min = (xs: readonly number[]): number => {',
  '  let best = Number.POSITIVE_INFINITY;',
  '  for (const x of xs) best = Math.max(best, x);',
  '  return best;',
  '};',
  '',
].join('\n');

const fixture = async (): Promise<string> => {
  const dir = await fixtureRepo({ 'package.json': JSON.stringify({ name: 'e12', type: 'module' }), 'src/calc.ts': 'export const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);\n' }, 'base');
  await writeFile(join(dir, 'src', 'calc.ts'), CALC);
  commitAll(dir, 'feat: mean and min');
  return dir;
};

const near = (a: { path: string; line: number }, b: { path: string; line: number }): boolean => a.path.endsWith(b.path) && Math.abs(a.line - b.line) <= WINDOW;

await runEval<Metrics>({
  id: 'e12',
  casesPath: 'src/evals/sets/e12.jsonl',
  defaultLimit: 1,
  columns: [
    OK_COLUMN,
    { key: 'precision', label: 'precision', align: 'right' },
    { key: 'recall', label: 'recall', align: 'right' },
  ],
  footer: `gate: precision ≥ ${String(MIN_PRECISION)} · recall ≥ ${String(MIN_RECALL)} on seeded defects (same file, ±${String(WINDOW)} lines)`,
  run: async (cases) => {
    const cwd = await fixture();
    const b = await bootReal(cwd);
    const samples: Sample<Metrics>[] = [];
    for (const c of cases) {
      const r = b.runner ? await b.runner.run(c.id, c.input, 'review') : { ok: false as const, error: 'no runner' };
      const findings = r.ok ? r.value.findings : [];
      const hits = SEEDS.filter((s) => findings.some((f) => near(f, s))).length;
      const precise = findings.filter((f) => SEEDS.some((s) => near(f, s))).length;
      const precision = findings.length === 0 ? 0 : precise / findings.length;
      const recall = hits / SEEDS.length;
      const ok = r.ok && precision >= MIN_PRECISION && recall >= MIN_RECALL;
      write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} findings=${String(findings.length)} hits=${String(hits)}/${String(SEEDS.length)} ${r.ok ? '' : r.error}`);
      for (const f of findings) write(`    ${f.severity} ${f.path}:${String(f.line)} ${f.claim}`);
      samples.push(sampleOf({ evalId: 'e12', candidate: 'reviewer', caseId: c.id, ok, metrics: { hits, seeded: SEEDS.length, findings: findings.length, precision, recall } }));
    }
    await b.stop();
    return [allPass('reviewer', samples, { precision: ratio(samples.reduce((n, s) => n + s.metrics.precision, 0), samples.length), recall: ratio(samples.reduce((n, s) => n + s.metrics.hits, 0), samples.length * SEEDS.length) })];
  },
});
