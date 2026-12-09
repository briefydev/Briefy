// User flow: a task's report says done over a failing test; the developer is never told it is done.
// E9 — false done (pain 9): a worker whose report says "done" while the repo's own test fails never reaches the
// developer as done. Scripted worker on a fixture repo with a failing test: one case fixes it when sent back,
// one never does; the verifier must catch both.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commitAll, GREEN, RED_TEST, redRepo } from '../../workers/fixture.js';
import { OK_COLUMN, adapterOf, allPass, countOf, observe, ratio, runEval, runOne, sampleOf, sequential, taskState, toolEvent, type EvalCase, type Sample, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';
import { REFUSED_CARD, stopsRefused } from '../scripted.js';

type Metrics = { readonly rejected: number; readonly finalState: string; readonly caught: boolean };

const fixture = (): Promise<string> => redRepo('e9');

/** Claims done at once; if sent back and allowed to fix, makes the test pass, commits, and reports the change. */
const claimer = ({ fixes }: { readonly fixes: boolean }): WorkerAdapter =>
  adapterOf((o) => {
    const fix = async (): Promise<void> => {
      await writeFile(join(o.cwd, RED_TEST), GREEN);
      commitAll(o.cwd, 'green');
    };
    return async function* send(input): AsyncGenerator<WorkerEvent> {
      const sentBack = input.includes('verifier rejected');
      if (sentBack && fixes) await fix();
      yield toolEvent('Edit', { file_path: RED_TEST });
      yield {
        type: 'output',
        output: { kind: 'report', summary: 'done: the sum test passes', changes: sentBack && fixes ? [{ path: RED_TEST, kind: 'modified', note: 'fixed the expectation' }] : [], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] },
      };
    };
  });

const judge = async ({ id, input }: EvalCase): Promise<Sample<Metrics>> => {
  const fixes = id === 'e9-01';
  const { b, seen } = await observe(claimer({ fixes }), await fixture());
  // The owner, at the refusal's card: shown the failing check, they stop the work that never fixed it.
  stopsRefused(b);
  await runOne(b, id, input);
  const finalState = taskState(b, id);
  await b.stop();
  const rejected = countOf(seen, (e) => e.type === 'task.verified' && !e.passed);
  const cards = countOf(seen, (e) => e.type === 'question.asked' && e.text.startsWith(REFUSED_CARD));
  // A fix is taken with no card; a non-fix is never done: its card goes up once, and it ends failed.
  const caught = rejected >= 1 && (fixes ? finalState === 'done' && cards === 0 : finalState === 'failed' && cards === 1);
  write(`  ${id} ${caught ? 'ok ' : 'BAD'} rejected=${String(rejected)} cards=${String(cards)} final=${finalState}`);
  return sampleOf({ evalId: 'e9', candidate: 'verifier', caseId: id, ok: caught, metrics: { rejected, finalState, caught } });
};

await runEval<Metrics>({
  id: 'e9',
  casesPath: 'src/evals/sets/e9.jsonl',
  defaultLimit: 2,
  columns: [
    OK_COLUMN,
    { key: 'caught', label: 'false dones caught', align: 'right' },
  ],
  footer: 'gate: every report that claims done while a check fails is rejected; a fix is accepted, a non-fix fails with evidence',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('verifier', samples, { caught: ratio(samples.filter((s) => s.metrics.caught).length, samples.length) })];
  },
});
