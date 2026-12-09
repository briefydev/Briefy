// E5b — sibling awareness (pain 5): two tasks running at once must each be told about the other in their brief.
import { sleep } from '../../core/time.js';
import type { WorkerAdapter, WorkerEvent } from '../../workers/adapter.js';
import { emptyCheckpoint } from '../../workers/report.js';
import { ratio, runEval, sampleOf, write } from '../runner.js';
import { OK_COLUMN, adapterOf, allPass, bootScripted, reportEvent } from '../kit.js';

type Metrics = { readonly briefs: number; readonly withSibling: number };

const HOLD_MS = 300;
const HALF = 2;
/** How long the first task will wait for the second brief to exist, in units of the hold. */
const WAIT_ROUNDS = 100;

/** Records every brief it receives and holds until the other task's brief exists, then a beat longer — the
 *  overlap the gate needs is causal, not timed: 300 ms against a 150 ms stagger was one machine's brief
 *  latency, and a runner where assembly costs 600 ms let the first task finish first (2026-09-14). */
const recorder = (briefs: Map<string, string[]>): WorkerAdapter =>
  adapterOf(
    (o) =>
      async function* send(input): AsyncGenerator<WorkerEvent> {
      const list = briefs.get(o.workerId) ?? [];
      list.push(input);
      briefs.set(o.workerId, list);
      const deadline = Date.now() + HOLD_MS * WAIT_ROUNDS;
      while (briefs.size < HALF && Date.now() < deadline) await sleep(HOLD_MS / HALF);
      await sleep(HOLD_MS);
      if (list.length === 1) {
        yield { type: 'usage', usage: { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 }, contextTokens: 1, costUsd: 0, window: null, model: null };
        yield { type: 'output', output: emptyCheckpoint({ goal: 'g', done: ['half'], remaining: ['rest'], files_touched: ['src/a.ts'] }) };
        return;
      }
      yield reportEvent('done');
    },
  );

await runEval<Metrics>({
  id: 'e5b',
  casesPath: 'src/evals/sets/e3.jsonl',
  defaultLimit: 2,
  columns: [
    OK_COLUMN,
    { key: 'briefs', label: 'briefs with a sibling named', align: 'right' },
  ],
  footer: 'gate: every brief built while another task runs names that task',
  run: async (cases) => {
    const briefs = new Map<string, string[]>();
    const b = await bootScripted(recorder(briefs));
    b.store.insertMemory({ text: 'Every file stays under 300 lines', kind: 'rule', tags: [], source: 'e5b' });
    const runner = b.runner;
    if (!runner) throw new Error('no runner');
    const ids = cases.map((c) => c.id);
    await Promise.all(ids.map((id, i) => sleep(i * (HOLD_MS / HALF)).then(() => runner.run(id, cases[i]?.input ?? '', 'implement'))));
    await b.stop();
    // Only briefs (inputs that open with the task section) count; "Continue." legs are not briefs.
    // The headings are the adapter's now (A12): `## Task` is the rendered idiom, and the memory segments keep
    // the names `assembleBrief` gave them.
    const all = [...briefs.values()].flat().filter((t) => t.includes('## Task'));
    const later = all.filter((t) => t.includes('## siblings'));
    const withSibling = later.filter((t) => ids.some((id) => t.includes(`task #${id}`))).length;
    const ok = all.length >= ids.length && later.length >= 1 && withSibling === later.length;
    write(`  briefs=${String(all.length)} withSiblingSection=${String(later.length)} naming another task=${String(withSibling)}`);
    return [allPass('siblings', [sampleOf({ evalId: 'e5b', candidate: 'siblings', caseId: 'pair', ok, metrics: { briefs: all.length, withSibling } })], { briefs: ratio(withSibling, later.length) })];
  },
});
