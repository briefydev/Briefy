// E11 — resume (pain 1): a task killed mid-flight resumes by id from its last checkpoint on the board; the
// successor repeats no finished step. Scripted: the first session dies after a checkpoint.
import { emptyCheckpoint } from '../../workers/report.js';
import { OK_COLUMN, adapterOf, allPass, observe, ratio, reportEvent, runEval, runOne, sampleOf, sequential, taskState, toolEvent, type EvalCase, type Sample, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';

type Metrics = { readonly repeated: number; readonly resumedDone: boolean; readonly firstState: string };

const STEPS = ['step-a', 'step-b', 'step-c'];
const FIRST = STEPS.slice(0, -1);
const LAST = STEPS.at(-1) ?? '';

/** A fresh session (no handoff in its brief) does a and b, checkpoints, then dies on its next turn. A session
 *  whose brief carries a handoff reads what is done and does only what remains. */
const mortal = (tools: string[]): WorkerAdapter => {
  const step = (t: string): WorkerEvent => {
    tools.push(t);
    return toolEvent(t);
  };
  return adapterOf(
    (o) =>
      async function* send(input): AsyncGenerator<WorkerEvent> {
        await Promise.resolve();
        if (input.startsWith('Continue.')) {
          yield { type: 'error', message: `worker session ended in ${o.cwd}` };
          return;
        }
        const doneBlock = /^done:\n((?:- .*\n?)+)/mu.exec(input)?.[1] ?? '';
        const done = new Set([...doneBlock.matchAll(/^- (step-\w+)$/gmu)].map((m) => m[1] ?? ''));
        if (done.size === 0) {
          for (const t of FIRST) yield step(t);
          yield { type: 'output', output: emptyCheckpoint({ goal: 'g', done: [...FIRST], remaining: [LAST] }) };
          return;
        }
        for (const t of STEPS.filter((s) => !done.has(s))) yield step(t);
        yield reportEvent('finished from the checkpoint');
      },
  );
};

const judge = async (c: EvalCase): Promise<Sample<Metrics>> => {
  const tools: string[] = [];
  const { b } = await observe(mortal(tools));
  const first = await runOne(b, c.id, c.input);
  const firstState = taskState(b, c.id);
  const resumed = b.runner ? await b.runner.resume(c.id) : first;
  await b.stop();
  const repeated = tools.length - new Set(tools).size;
  const metrics: Metrics = { repeated, resumedDone: resumed.ok, firstState };
  const ok = !first.ok && firstState === 'failed' && resumed.ok && repeated === 0 && tools.length === STEPS.length;
  write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} first=${firstState} resumed=${resumed.ok ? 'yes' : `no (${resumed.error})`} tools=${tools.join(',')} repeated=${String(repeated)}`);
  return sampleOf({ evalId: 'e11', candidate: 'resume', caseId: c.id, ok, metrics });
};

await runEval<Metrics>({
  id: 'e11',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 2,
  columns: [
    OK_COLUMN,
    { key: 'repeated', label: 'repeated steps after resume', align: 'right' },
  ],
  footer: 'gate: a killed task resumes from its checkpoint by id and repeats no finished step',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('resume', samples, { repeated: ratio(samples.reduce((n, s) => n + s.metrics.repeated, 0), samples.length * STEPS.length) })];
  },
});
