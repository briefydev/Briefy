// E16 — tokens per finished task, and "did the summary drop anything" (pain 4): the verifier says when a report
// omits a changed path — a warning on the verdict, never a failed round (the owner's #74: a green build failed
// round 1 on "report omits: package-lock.json") — and the ledger says what the task cost. Scripted worker that
// edits and commits.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commitAll } from '../../workers/fixture.js';
import type { EvalCase, Sample, WorkerAdapter, WorkerEvent } from '../kit.js';
import { OK_COLUMN, adapterOf, allPass, countOf, observe, ratio, reportWith, runEval, runOne, sampleOf, sequential, taskState, toolEvent, write } from '../kit.js';

type Metrics = { readonly tokens: number; readonly warned: number; readonly finalState: string; readonly caughtDrop: boolean };

const FILES = ['src/a.ts', 'src/b.ts'];
const TOKENS = 700;
/** Cases whose report omits a changed file; the verdict must say so, once, and the task still ends done. */
const DROPS: ReadonlySet<string> = new Set(['e3-02']);

const report = (paths: readonly string[]): WorkerEvent => reportWith('added a and b', paths, 'added');

/** Writes two files and commits; reports both, or only one. */
const editor = (omit: number): WorkerAdapter =>
  adapterOf(
    (o) =>
      async function* send(): AsyncGenerator<WorkerEvent> {
        yield { type: 'usage', usage: { input: TOKENS, output: TOKENS, cacheRead: 0, cacheWrite: 0 }, contextTokens: TOKENS, costUsd: 0, window: null, model: null };
        await mkdir(join(o.cwd, 'src'), { recursive: true });
        for (const f of FILES) {
          await writeFile(join(o.cwd, f), `export const x = '${f}';\n`);
          yield toolEvent('Write', { file_path: f });
        }
        commitAll(o.cwd, 'add a and b');
        yield report(FILES.slice(0, FILES.length - omit));
      },
  );

const judge = async ({ id, input }: EvalCase): Promise<Sample<Metrics>> => {
  const drops = DROPS.has(id);
  const { b, seen } = await observe(editor(drops ? 1 : 0));
  await runOne(b, id, input);
  const finalState = taskState(b, id);
  const ledger = b.store.usage({ taskId: id });
  await b.stop();
  const tokens = ledger.ok ? ledger.value.reduce((n, r) => n + r.input + r.output, 0) : 0;
  const warned = countOf(seen, (e) => e.type === 'task.verified' && e.passed && e.checks.some((c) => c.name === 'summary' && c.warning === true && c.evidence.includes('report omits: src/b.ts')));
  const caughtDrop = drops ? warned === 1 : warned === 0;
  const ok = caughtDrop && finalState === 'done' && tokens > 0;
  write(`  ${id} ${ok ? 'ok ' : 'BAD'} tokens=${String(tokens)} summaryWarnings=${String(warned)} final=${finalState}`);
  return sampleOf({ evalId: 'e16', candidate: 'summary', caseId: id, ok, metrics: { tokens, warned, finalState, caughtDrop } });
};

await runEval<Metrics>({
  id: 'e16',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 2,
  columns: [
    OK_COLUMN,
    { key: 'tokens', label: 'tokens per finished task', align: 'right' },
    { key: 'drops', label: 'summary drops caught', align: 'right' },
  ],
  footer: 'gate: every report that omits a changed path is said on the verdict, and the task still ends done; tokens per finished task are on the ledger',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('summary', samples, { tokens: String(Math.round(samples.reduce((n, s) => n + s.metrics.tokens, 0) / Math.max(1, samples.length))), drops: ratio(samples.filter((s) => s.metrics.caughtDrop).length, samples.length) })];
  },
});
