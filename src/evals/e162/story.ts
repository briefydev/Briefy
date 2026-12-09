// One run's file read back as the run itself would have said it (`compare.ts` with one file). A run that is killed
// leaves only its `.live.jsonl` and no summary: on 2026-11-16 a stopped run's story had to be read out of SQLite by
// hand. Here is the table a run prints at its end, then every run with its tokens by kind — input the vendor did not
// serve from cache, cache read, cache write, output — and its list-price dollars where the row has them, a total over
// the rows that have each, and each run's account (`what-happened.ts`). Reading a file costs nothing.
import { hiddenResult, outcomeLines, passed, scored } from './outcomes.js';
import type { z } from 'zod';
import { renderTable, type Column, type Row } from '../report.js';
import { COLUMNS, readSchema, row, runsPerTask } from './summary.js';
import { armLine, happenedLines, stopLine } from './what-happened.js';
import { reportedTotal } from './usage-tokens.js';

type Read = Pick<z.infer<typeof readSchema>, 'candidate' | 'ok' | 'metrics'>;

const UNKNOWN = 'not reported';
const CENTS = 2;
const whole = (n: number): string => Math.round(n).toLocaleString('en-US');
const dollars = (n: number): string => `$${n.toFixed(CENTS)}`;

/** What a run's row is counted in, each under the name its column has. */
const COUNTED: Readonly<Record<string, { readonly label: string; readonly of: (m: Read['metrics']) => number | null; readonly said: (n: number) => string }>> = {
  tokens: { label: 'tokens', of: (m) => m.tokens, said: whole },
  input: { label: 'input', of: (m) => m.usage.input, said: whole },
  cacheRead: { label: 'cache read', of: (m) => m.usage.cacheRead, said: whole },
  cacheWrite: { label: 'cache write', of: (m) => m.usage.cacheWrite, said: whole },
  output: { label: 'output', of: (m) => m.usage.output, said: whole },
  usd: { label: 'list $', of: (m) => m.usd, said: dollars },
  seconds: { label: 's', of: (m) => m.seconds, said: whole },
};
const RUN_COLUMNS: readonly Column[] = [
  { key: 'run', label: 'run', align: 'left' }, { key: 'oracle', label: 'hidden', align: 'left' }, { key: 'done', label: 'initial done', align: 'left' },
  ...Object.entries(COUNTED).map(([key, c]): Column => ({ key, label: c.label, align: 'right' })),
];

/** Each run under the name the bench gave it: its task and which run of it this is, in the file's order. */
const runNames = (all: readonly Read[]): readonly string[] => {
  const seen = new Map<string, number>();
  return all.map((s) => {
    const n = (seen.get(s.metrics.task) ?? 0) + 1;
    seen.set(s.metrics.task, n);
    return `${s.metrics.task}-${String(n)}`;
  });
};

const runRow = (name: string, s: Read): Row => ({
  run: name, oracle: hiddenResult(s) ?? 'unknown', done: s.metrics.verified ? 'yes' : 'no',
  ...Object.fromEntries(Object.entries(COUNTED).map(([key, c]) => {
    const n = c.of(s.metrics);
    return [key, n === null ? UNKNOWN : c.said(n)];
  })),
});

const totalRow = (all: readonly Read[]): Row => ({
  run: 'total', oracle: `${String(all.filter(passed).length)}/${String(all.filter(scored).length)}`, done: `${String(all.filter((s) => s.metrics.verified).length)}/${String(all.length)}`,
  ...Object.fromEntries(Object.entries(COUNTED).map(([key, c]) => [key, reportedTotal(all.map((s) => c.of(s.metrics)), c.said)])),
});

/** How the file ends: at a limit, said with its numbers, or with nothing in it that says the run was cut short —
 *  which a live file of a killed run cannot say of itself. */
const ending = (all: readonly Read[]): string => {
  const stop = all.map((s) => s.metrics.happened?.stopped ?? null).find((at) => at !== null);
  return stop === undefined ? `${String(all.length)} run(s) in this file; none says the run stopped at a limit` : `${String(all.length)} run(s) in this file — ${stopLine(stop)}`;
};

export const storyLines = (all: readonly Read[]): readonly string[] => {
  const arm = all[0]?.candidate;
  if (arm === undefined) return ['no runs in this file'];
  const names = runNames(all);
  const k = runsPerTask(all);
  const levels = [...Map.groupBy(all, (s) => s.metrics.level)];
  return [
    renderTable([{ key: 'arm', label: 'arm', align: 'left' }, ...COLUMNS(k)], levels.map(([level, mine]) => ({ ...row(mine, k), arm: `${arm} ${level}`.trim() }))),
    '',
    renderTable(RUN_COLUMNS, [...all.map((s, i) => runRow(names[i] ?? '', s)), totalRow(all)]),
    '',
    ...all.flatMap((s, i) => (s.metrics.happened === null ? [] : happenedLines(names[i] ?? '', { ...s.metrics.happened, stopped: null }))),
    ...outcomeLines(arm, all),
    armLine(arm, all),
    ending(all),
  ];
};
