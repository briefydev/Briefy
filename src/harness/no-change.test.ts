// #153 (2026-10-07): "Hello", typed into the `+` box, was compiled, handed to a worker that rightly committed nothing,
// and failed the verifier. The judge's sizing call now says when a line asks for no change (`arbiter.ts`, S205), before
// the expansion is read (`spec-expand.ts nothingToDo`): no worker starts and the row is dropped. With own calls in
// workers, the worker explains the no-change intent instead; the verifier refuses it and recourse pauses for the owner.
import { describe, expect, it, vi } from 'vitest';
import { ok } from '../core/result.js';
import type { OwnCallsWord } from '../core/config.js';
import type { Store } from '../memory/store.js';
import { adapterOf, mustBoot, NO_AUTH, rowOf } from '../evals/kit.js';
import type { WorkerAdapter, WorkerEvent } from '../workers/adapter.js';
import { fixtureRepo } from '../workers/fixture.js';
import { emptyReport } from '../workers/report.js';
import type { Once } from './answerer.js';
import { pausedOutcome } from './legs.js';

/** A worker that keeps every line it is sent, calls `heard`, and reports at once. */
const recording = (sent: string[], heard: () => void): WorkerAdapter =>
  adapterOf(() => async function* send(input: string): AsyncGenerator<WorkerEvent> {
    sent.push(input);
    heard();
    yield await Promise.resolve<WorkerEvent>({ type: 'output', output: emptyReport({ summary: 'nothing to do here: the line is a greeting and asks for no repo change' }) });
  }, undefined, 'skips', false);

/** The spec's model held until the worker's first input or `after` ms, whichever is first (S205). */
type Held = { readonly after?: number; readonly ownCalls?: OwnCallsWord; readonly sizeHeld?: true; readonly goal?: true };

/** Where `held` says so, task 1 filed first as the one part of a running goal of `line`. */
const asGoalPart = (store: Pick<Store, 'addGoal' | 'updateGoal' | 'ensureTask' | 'updateTask'>, line: string, held: Held | undefined): void => {
  if (held?.goal !== true) return;
  const goal = store.addGoal(line, line);
  if (!goal.ok) throw goal.error;
  store.updateGoal(goal.value, { state: 'running' });
  store.ensureTask('1', line, 'implement');
  store.updateTask('1', { goalId: goal.value });
};

/** `line` run as task 1, the spec's model answering `expanded` and the judge `sized`: what the worker was sent and where
 *  the row ended. */
const ranWith = async (expanded: string, line: string, sized = '{"size":"small","nothing":""}', held?: Held): Promise<{ readonly sent: readonly string[]; readonly state: string; readonly summary: string; readonly brief: string; readonly sizeCalls: number; readonly failedChecks: readonly string[] }> => {
  const cwd = await fixtureRepo({ 'a.txt': 'a\n' }, 'base');
  const sent: string[] = [];
  let heard: () => void = () => undefined;
  const written = held?.after === undefined ? Promise.resolve() : new Promise<void>((resolve) => { heard = resolve; setTimeout(resolve, held.after); });
  const sizeOnce = vi.fn<Once>(() => held?.sizeHeld === true ? new Promise(() => undefined) : Promise.resolve(ok(sized)));
  const once: Once = (prompt, tokens, ms) => prompt.includes('A task line was just filed. Say how big it is.') ? sizeOnce(prompt, tokens, ms) : Promise.resolve(ok(sized));
  const b = await mustBoot({ adapters: [recording(sent, () => { heard(); })], supervisor: [{ name: 'cheapest', ask: () => written.then(() => ok(expanded)) }], once, cwd, db: ':memory:', auth: NO_AUTH, preferred: null, workers: 'cold' });
  const failedChecks: string[] = [];
  b.bus.subscribe((e) => { if (e.type === 'task.verified') failedChecks.push(...e.checks.filter((c) => !c.ok).map((c) => c.evidence)); });
  // The judge's sizing call and the spec's own model are the old way, said off: own calls are on by default since
  // 2026-11-16, and a case that names no word would pass by its worker's road without testing what it names.
  await b.tasks.setOwnCalls(held?.ownCalls ?? 'off');
  if (b.runner === null) throw new Error('this boot has no runner');
  asGoalPart(b.store, line, held);
  await b.runner.run('1', line, 'implement');
  const row = rowOf(b, '1');
  await b.stop();
  if (row === null) throw new Error('the run left no task row');
  return { sent, state: row.state, summary: row.summary, brief: row.brief, sizeCalls: sizeOnce.mock.calls.length, failedChecks };
};

describe('a line that asks for no change', () => {
  it('starts without a size call, then pauses an honest no-change report after verifier refusal', async () => {
    const out = await ranWith('{"accept":[]}', 'Hello', undefined, { ownCalls: 'on', sizeHeld: true });
    expect(out.sizeCalls).toBe(0);
    // The floor is the spec, kept before the worker starts: no spec is asked of it, and no second turn either.
    expect(out.sent.slice(1).map((line) => line.split('\n')[0])).toEqual([]);
    expect(out.sent.length).toBeGreaterThan(0);
    expect(out.sent[0]).toContain('Spec:\n');
    expect(out.sent[0]).not.toMatch(/^(?:Size|Legs): /mu);
    expect(out.brief).toContain('Size: small');
    expect(out.sent[0]).not.toContain('write your own short spec');
    expect(out.state).toBe('paused');
    expect(out.summary).toBe(pausedOutcome('nothing to do here: the line is a greeting and asks for no repo change — /resume 1 with what you meant, or /drop 1'));
    expect(out.failedChecks).toContainEqual(expect.stringContaining('nothing was committed'));
  });

  // The owner, 2026-12-05: a filed task is never dropped for the judge's "nothing to change"; it runs, with a note.
  it('reaches its worker all the same: the row is never dropped for it', async () => {
    const { sent, state, summary } = await ranWith(JSON.stringify({ accept: [] }), 'Hello', JSON.stringify({ size: 'trivial', nothing: 'a greeting' }));
    expect([sent.length > 0, state === 'dropped', summary.startsWith('nothing to change in')]).toEqual([true, false, false]);
  }, 30_000);

  // The plan's second review (S5): a dropped row is no state a goal settles in, so a goal's part dropped here left its
  // goal waiting for good with no reason said. A goal's part goes to its worker as own-calls tasks do.
  it('never drops a goal’s part sized as no change: it goes to its worker like any part of the plan', async () => {
    const { sent, state, summary } = await ranWith(JSON.stringify({ accept: [] }), 'Hello', JSON.stringify({ size: 'trivial', nothing: 'a greeting' }), { goal: true });
    expect([sent.length > 0, state === 'dropped', summary.startsWith('nothing to change in')]).toEqual([true, false, false]);
  }, 30_000);

  it('a short line that asks for work still goes to its worker', async () => {
    const { sent, state } = await ranWith(JSON.stringify({ accept: [{ when: 'the file is read', shall: 'say hello' }] }), 'add hello.txt');
    expect(sent.length).toBeGreaterThan(0);
    expect(state).not.toBe('dropped');
  }, 30_000);

  // S205: before, no worker started until the spec was written — the 3 s fallback let that path end, and fail here.
  it('starts its worker once sized, then keeps the spec for its checks and never sends an early report back', async () => {
    const { sent, brief } = await ranWith(JSON.stringify({ accept: [{ when: 'the file is read', shall: 'say hello' }] }), 'add hello.txt', undefined, { after: 3_000 });
    expect(sent[0]).toContain('## spec\nSpec:\n');
    expect(sent[0]).not.toContain('say hello');
    expect(sent.some((s) => s.includes("Your report came before this task's spec reached you."))).toBe(false);
    expect(brief).toContain('say hello');
  }, 30_000);
});
