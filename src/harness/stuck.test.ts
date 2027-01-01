// Finished work full-auto neither took nor spoke of is said anyway, once (`stuck.ts`).
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { waitFor } from '../core/wait.js';
import { taskIn } from '../memory/store.js';
import { bootHarness, filedTask } from './fixture.js';
import type { Profile } from './modes.js';
import { stuckLine, watchStuck } from './stuck.js';

const MINUTE = 60_000;

const stand = (profile: Profile = 'full-auto', goalId: string | null = null, brief = 'add a README', origin = true): { readonly h: ReturnType<typeof bootHarness>; readonly id: string; readonly clock: { now: number }; readonly watch: ReturnType<typeof watchStuck>; readonly said: () => readonly string[] } => {
  const h = bootHarness();
  const id = filedTask(h, brief, { branch: 'briefy/task-1', state: 'done', ...(goalId === null ? {} : { goalId }) });
  const clock = { now: 0 };
  const watch = watchStuck({ store: h.store, bus: h.bus, profile: () => profile, origin: () => Promise.resolve(origin), now: () => clock.now });
  h.bus.emit({ type: 'task.done', taskId: id, summary: 'done', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'briefy/task-1', firstDone: true, reviewOf: null });
  const said = (): readonly string[] => h.seen.flatMap((e: Stamped) => (e.type === 'task.alert' && e.kind === 'no-take' ? [e.detail] : []));
  return { h, id, clock, watch, said };
};

/** At `minutes`, one read, and nothing said; the watch is put away. */
const silentAt = async (s: ReturnType<typeof stand>, minutes: number): Promise<void> => {
  s.clock.now = minutes * MINUTE;
  await s.watch.tick();
  expect(s.said()).toEqual([]);
  s.watch.stop();
};

/** What was said once ten minutes were up; the watch is put away. */
const saidAtTen = async (s: ReturnType<typeof stand>): Promise<readonly string[]> => {
  s.clock.now = 10 * MINUTE;
  await s.watch.tick();
  s.watch.stop();
  return s.said();
};

describe('finished work nothing took or spoke of', () => {
  it('is said once, ten minutes on, on the row and to the chat', async () => {
    const s = stand();
    s.clock.now = 9 * MINUTE;
    await s.watch.tick();
    expect(s.said()).toEqual([]);
    s.clock.now = 10 * MINUTE;
    await s.watch.tick();
    await s.watch.tick();
    expect(s.said()).toEqual([stuckLine(s.id, 10, { origin: true })]);
    s.watch.stop();
  });

  it('offers no pull request in a repo with no origin to open one on', async () => {
    const s = stand('full-auto', null, 'add a README', false);
    expect(await saidAtTen(s)).toEqual([`stuck — finished 10 min ago, and nothing has taken it or said why · /merge ${s.id} lands it here`]);
  });

  // A merge into a goal branch is a goal's own task: a lone one that holds the words is work like any other.
  it('is said of a lone task whose request holds the merge repair’s words', async () => {
    const s = stand('full-auto', null, 'Keep "Resolve the merge into the goal branch" as the opening');
    expect(await saidAtTen(s)).toEqual([stuckLine(s.id, 10, { origin: true })]);
  });

  // Said once quietly on its row (`shadow-held`, as the restart's "finished earlier" is): the road is closed, not stuck.
  it.each([{ kind: 'pr', detail: 'opened PR #3' }, { kind: 'shadow-held', detail: 'finished earlier, and full-auto does not take it on its own' }] as const)('is not said when the loop took it or spoke of it ($kind)', async ({ kind, detail }) => {
    const s = stand();
    s.h.bus.emit({ type: 'task.alert', taskId: s.id, kind, detail });
    await silentAt(s, 11);
  });

  // Its /pr and /merge are the goal's: a goal member a review never reads was told to take both, ten minutes on.
  it('is not said of a goal’s own task, whose landing is the goal’s', async () => {
    await silentAt(stand('full-auto', 'g1'), 11);
  });

  it('is not said while its finished task waits in the merge queue', async () => {
    const s = stand();
    s.h.bus.emit({ type: 'task.alert', taskId: s.id, kind: 'queued', detail: 'waiting for the merge queue', wait: waitFor.evidence(`queue/task-${s.id}`) });
    await silentAt(s, 30);
  });

  it('resumes checking a finished task when the merge queue sends it back', async () => {
    const s = stand();
    s.h.store.updateTask(s.id, { landed: 'queued-commit' });
    s.h.bus.emit({ type: 'task.alert', taskId: s.id, kind: 'queued', detail: 'waiting for the merge queue', wait: waitFor.evidence(`queue/task-${s.id}`) });
    s.clock.now = 10 * MINUTE;
    await s.watch.tick();
    expect(s.said()).toEqual([]);

    s.h.store.updateTask(s.id, { landed: '' });
    s.h.bus.emit({ type: 'task.alert', taskId: s.id, kind: 'queue-out', detail: 'the merge queue sent it back' });
    s.clock.now = 11 * MINUTE;
    await s.watch.tick();
    expect(s.said()).toEqual([`stuck — finished 11 min ago, and nothing has taken it or said why · /pr ${s.id} opens its PR · /merge ${s.id} lands it here`]);
    s.watch.stop();
  });

  it('waits while a fix of it still runs, and on any other dial says nothing', async () => {
    const s = stand();
    filedTask(s.h, 'fix what the review found', { state: 'running', reviewOf: s.id });
    await silentAt(s, 30);
    await silentAt(stand('auto-edits'), 30);
  });

  it('keeps a timed-out review’s retry line instead of overwriting it with "stuck"', async () => {
    const s = stand();
    const retryLine = `review: task #9 gave no verdict — it timed out · this change is not reviewed · /review ${s.id} again buys another`;
    // The #2577 shape: the review ran past STUCK_MS before it failed, so the overwrite risk is on the very next tick.
    s.clock.now = 16 * MINUTE;
    s.h.store.updateTask(s.id, { lastAction: retryLine });
    s.h.bus.emit({ type: 'task.alert', taskId: s.id, kind: 'declared', detail: retryLine });
    await s.watch.tick();
    expect(s.said()).toEqual([]);
    expect(taskIn(s.h.store, s.id)?.lastAction).toBe(retryLine);
    s.watch.stop();
  });
});
