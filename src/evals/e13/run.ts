// E13 — mismatch (pain 13): a served model that changes under a task raises an alert and rotates to a fresh session;
// a session that starts flattering is left alone — the worker's words never stop or restart it (owner, 2026-12-13).
// Either way the task still finishes. Scripted, deterministic.
import { OK_COLUMN, adapterOf, allPass, checkpointEvent, countOf, observe, ratio, reportEvent, runEval, runOne, sampleOf, sequential, type EvalCase, type Sample, type WorkerAdapter, type WorkerEvent, write } from '../kit.js';

type Metrics = { readonly alerts: number; readonly rotations: number; readonly done: boolean };

const SECOND_LEG = 2;

const usage = (model: string): WorkerEvent => ({ type: 'usage', usage: { input: 10, output: 10, cacheRead: 0, cacheWrite: 0 }, contextTokens: 100, costUsd: 0, window: null, model });
const checkpoint = (): WorkerEvent => checkpointEvent('g', ['a'], ['b']);

/** Leg 1: model m-1, checkpoint. Leg 2: the vendor serves m-2 (or the prose turns sycophantic) — then reports; asked for a checkpoint, gives one; a fresh session reports. */
const shifty = (kind: 'model' | 'tells'): WorkerAdapter => {
  let legs = 0;
  return adapterOf(
    () =>
      async function* send(input): AsyncGenerator<WorkerEvent> {
        await Promise.resolve();
        legs += 1;
        if (input.startsWith('Stop now')) {
          yield checkpoint();
          return;
        }
        if (legs === 1) {
          yield usage('m-1');
          yield checkpoint();
          return;
        }
        if (legs === SECOND_LEG && kind === 'tells') yield { type: 'text', text: "You're absolutely right. You are completely correct, I will redo it." };
        yield usage(kind === 'model' && legs === SECOND_LEG ? 'm-2' : 'm-1');
        yield reportEvent('finished');
      },
  );
};

const judge = async (c: EvalCase): Promise<Sample<Metrics>> => {
  const { b, seen } = await observe(shifty(c.id === 'e13-01' ? 'model' : 'tells'));
  const r = await runOne(b, c.id, c.input);
  await b.stop();
  const alerts = countOf(seen, (e) => e.type === 'task.alert' && e.kind !== 'kill');
  const rotations = countOf(seen, (e) => e.type === 'worker.rotated');
  const metrics: Metrics = { alerts, rotations, done: r.ok };
  const ok = (c.id === 'e13-01' ? alerts >= 1 && rotations >= 1 : alerts === 0 && rotations === 0) && r.ok;
  write(`  ${c.id} ${ok ? 'ok ' : 'BAD'} alerts=${String(alerts)} rotations=${String(rotations)} done=${String(r.ok)}${r.ok ? '' : ` (${r.error})`}`);
  return sampleOf({ evalId: 'e13', candidate: 'watch', caseId: c.id, ok, metrics });
};

await runEval<Metrics>({
  id: 'e13',
  casesPath: 'src/evals/sets/e13.jsonl',
  defaultLimit: 2,
  columns: [
    OK_COLUMN,
    { key: 'alerted', label: 'as expected', align: 'right' },
  ],
  footer: 'gate: every served-model change raises an alert and a rotation, flattering prose neither; the task still reports',
  run: async (cases) => {
    const samples = await sequential(cases, judge);
    return [allPass('watch', samples, { alerted: ratio(samples.filter((s) => s.ok).length, samples.length) })];
  },
});
