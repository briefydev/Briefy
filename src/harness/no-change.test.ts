// #153 (2026-10-07): "Hello", typed into the `+` box, was compiled, handed to a worker that rightly committed nothing,
// and failed the verifier. The worker explains the no-change intent; the verifier refuses the empty branch, and
// recourse ends the task done as its report said, the summary's first line quoted in a note.
import { describe, expect, it } from 'vitest';
import type { Store } from '../memory/store.js';
import { adapterOf, mustBoot, NO_AUTH, rowOf } from '../evals/kit.js';
import type { WorkerAdapter, WorkerEvent } from '../workers/adapter.js';
import { fixtureRepo } from '../workers/fixture.js';
import { emptyReport } from '../workers/report.js';

/** A worker that keeps every line it is sent, calls `heard`, and reports at once. */
const recording = (sent: string[], heard: () => void): WorkerAdapter =>
  adapterOf(() => async function* send(input: string): AsyncGenerator<WorkerEvent> {
    sent.push(input);
    heard();
    yield await Promise.resolve<WorkerEvent>({ type: 'output', output: emptyReport({ summary: 'nothing to do here: the line is a greeting and asks for no repo change' }) });
  }, undefined, 'skips', false);

/** `goal`: task 1 filed as the one part of a running goal. */
type Held = { readonly goal?: true };

/** Where `held` says so, task 1 filed first as the one part of a running goal of `line`. */
const asGoalPart = (store: Pick<Store, 'addGoal' | 'updateGoal' | 'ensureTask' | 'updateTask'>, line: string, held: Held | undefined): void => {
  if (held?.goal !== true) return;
  const goal = store.addGoal(line, line);
  if (!goal.ok) throw goal.error;
  store.updateGoal(goal.value, { state: 'running' });
  store.ensureTask('1', line, 'implement');
  store.updateTask('1', { goalId: goal.value });
};

/** `line` run as task 1: what the worker was sent and where the row ended. */
const ranWith = async (line: string, held?: Held): Promise<{ readonly sent: readonly string[]; readonly state: string; readonly summary: string; readonly brief: string; readonly failedChecks: readonly string[] }> => {
  const cwd = await fixtureRepo({ 'a.txt': 'a\n' }, 'base');
  const sent: string[] = [];
  const b = await mustBoot({ adapters: [recording(sent, () => undefined)], cwd, db: ':memory:', auth: NO_AUTH, preferred: null, workers: 'cold' });
  const failedChecks: string[] = [];
  b.bus.subscribe((e) => { if (e.type === 'task.verified') failedChecks.push(...e.checks.filter((c) => !c.ok).map((c) => c.evidence)); });
  if (b.runner === null) throw new Error('this boot has no runner');
  asGoalPart(b.store, line, held);
  await b.runner.run('1', line, 'implement');
  const row = rowOf(b, '1');
  await b.stop();
  if (row === null) throw new Error('the run left no task row');
  return { sent, state: row.state, summary: row.summary, brief: row.brief, failedChecks };
};

describe('a line that asks for no change', () => {
  it('starts on its floor spec, then ends an honest no-change report done after verifier refusal', async () => {
    const out = await ranWith('Hello');
    // The floor is the spec, kept before the worker starts: no spec is asked of it, and no second turn either.
    expect(out.sent.slice(1).map((line) => line.split('\n')[0])).toEqual([]);
    expect(out.sent.length).toBeGreaterThan(0);
    expect(out.sent[0]).toContain('Spec:\n');
    expect(out.sent[0]).not.toMatch(/^(?:Size|Legs): /mu);
    expect(out.brief).toContain('Size: small');
    expect(out.sent[0]).not.toContain('write your own short spec');
    expect(out.state).toBe('done');
    expect(out.summary).toBe('nothing to do here: the line is a greeting and asks for no repo change');
    expect(out.failedChecks).toContainEqual(expect.stringContaining('nothing was committed'));
  });

  // The owner, 2026-12-05: a filed task is never dropped as "nothing to change"; it runs, with a note.
  // The plan's second review (S5): a dropped row is no state a goal settles in, so a goal's part dropped here left its
  // goal waiting for good with no reason said.
  it.each([
    ['reaches its worker all the same: the row is never dropped for it', undefined],
    ['never drops a goal’s part that asks for no change: it goes to its worker like any part of the plan', { goal: true }],
  ] as const)('%s', async (_name, held) => {
    const { sent, state, summary } = await ranWith('Hello', held);
    expect([sent.length > 0, state === 'dropped', summary.startsWith('nothing to change in')]).toEqual([true, false, false]);
  }, 30_000);

  it('a short line that asks for work still goes to its worker', async () => {
    const { sent, state } = await ranWith('add hello.txt');
    expect(sent.length).toBeGreaterThan(0);
    expect(state).not.toBe('dropped');
  }, 30_000);

});
