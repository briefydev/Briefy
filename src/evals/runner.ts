// Shared eval plumbing (R3): JSONL cases in, JSONL samples out; judges are code, never adjectives.
import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { renderTable, type Column, type Row } from './report.js';
import { ownChildren } from '../workers/owned.js';

/** Every eval's first metric column is the same one: how many cases passed (R7). */
export const OK_COLUMN: Column = { key: 'n', label: 'ok/n', align: 'right' };

const caseSchema = z.object({ id: z.string(), input: z.string() });

export type EvalCase = z.infer<typeof caseSchema>;

export type Sample<M> = {
  readonly evalId: string;
  readonly candidate: string;
  readonly caseId: string;
  readonly at: string;
  readonly ok: boolean;
  readonly note: string;
  readonly metrics: M;
};

/** One JSON value per line, parsed and validated (R3, R7): every eval's fixtures — cases, specs, snapshots —
 *  are this same shape, so it lives once rather than once per file that reads one. */
export const parseJsonl = async <T>(path: string, schema: z.ZodType<T>, pre: (line: string) => string = (line) => line): Promise<readonly T[]> => {
  const text = await readFile(path, 'utf8');
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => schema.parse(JSON.parse(pre(line))));
};

const loadCases = (path: string): Promise<readonly EvalCase[]> => parseJsonl(path, caseSchema);

const writeSamples = async <M>(path: string, samples: readonly Sample<M>[]): Promise<void> => {
  await mkdir(dirname(path), { recursive: true });
  await appendFile(path, samples.map((s) => `${JSON.stringify(s)}\n`).join(''));
};

const resultPath = (evalId: string, now: Date): string =>
  `evals/results/${evalId}-${now.toISOString().replaceAll(/[:.]/g, '-')}.jsonl`;

export const write = (text: string): void => {
  process.stdout.write(`${text}\n`);
};

const PERCENT = 100;

/** A judged case, stamped now; `note` defaults to a pointer at the metrics when the case failed. */
export const sampleOf = <M>(o: { readonly evalId: string; readonly candidate: string; readonly caseId: string; readonly ok: boolean; readonly metrics: M; readonly note?: string }): Sample<M> => ({
  evalId: o.evalId,
  candidate: o.candidate,
  caseId: o.caseId,
  at: new Date().toISOString(),
  ok: o.ok,
  note: o.note ?? (o.ok ? '' : 'see metrics'),
  metrics: o.metrics,
});

export const okCount = <M>(samples: readonly Sample<M>[]): number => samples.filter((s) => s.ok).length;

export const ratio = (k: number, n: number): string => `${String(k)}/${String(n)} (${String(n === 0 ? 0 : Math.round((k / n) * PERCENT))}%)`;

/** Vendor CLIs may hold the event loop; an eval exits once its table is flushed, red when a gate failed. */
const exitWhenFlushed = (outcome: 'pass' | 'fail'): void => {
  process.stdout.write('', () => {
    process.exit(outcome === 'fail' ? 1 : 0);
  });
};

export type Group<M> = { readonly candidate: string; readonly samples: readonly Sample<M>[]; readonly row: Row; readonly pass: boolean };

/** `tries`: how often each case is asked (`--tries`, 1 unless said). A model's answer differs from one asking to the
 *  next: on 2026-11-29 the chat's score on the same twelve questions moved between 30 and 31 of 31 over four runs, so one
 *  try cannot tell a change's effect from luck. An eval that asks real models reads it; the others ask once. */
type EvalArgs = { readonly cwd: string; readonly only: string | undefined; readonly tries?: number };

export type EvalSpec<M> = {
  readonly id: string;
  readonly casesPath: string;
  readonly defaultLimit: number;
  /** Metric columns only; `candidate` and `gate` are added by the kernel. */
  readonly columns: readonly Column[];
  readonly run: (cases: readonly EvalCase[], args: EvalArgs) => Promise<readonly Group<M>[]>;
  /** The last line: the gate in words — or, for an eval whose finding is only known once it has run (E19's
   *  dead weight, T28), the words read off the groups. */
  readonly footer: string | ((groups: readonly Group<M>[]) => string);
};

/** The shape every eval shares: args → cases → groups → samples on disk → table → red or green exit. */
export const runEval = async <M>(spec: EvalSpec<M>): Promise<void> => {
  // What the eval starts is its own, so a daemon's sweep stops what it left once it is gone (`workers/owned.ts`).
  ownChildren();
  const { values } = parseArgs({ options: { limit: { type: 'string' }, only: { type: 'string' }, cwd: { type: 'string' }, tries: { type: 'string' } } });
  const limit = values.limit === undefined ? spec.defaultLimit : Number(values.limit);
  const cases = (await loadCases(spec.casesPath)).slice(0, limit);
  const groups = await spec.run(cases, { cwd: values.cwd ?? process.cwd(), only: values.only, tries: Math.max(1, Math.floor(Number(values.tries ?? '1')) || 1) });
  const out = resultPath(spec.id, new Date());
  for (const g of groups) await writeSamples(out, g.samples);
  const columns: Column[] = [{ key: 'candidate', label: 'candidate', align: 'left' }, ...spec.columns, { key: 'gate', label: 'gate', align: 'left' }];
  write('');
  write(renderTable(columns, groups.map((g) => ({ ...g.row, candidate: g.candidate, gate: g.samples.length === 0 ? 'NO DATA' : g.pass ? 'PASS' : 'FAIL' }))));
  write(`${typeof spec.footer === 'string' ? spec.footer : spec.footer(groups)} · samples → ${out}`);
  exitWhenFlushed(groups.every((g) => g.pass) ? 'pass' : 'fail');
};
