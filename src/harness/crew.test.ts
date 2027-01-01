// A task waiting on one you removed goes with it.
import { describe, expect, it, vi } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { taskIn, type Store } from '../memory/store.js';
import { removeRow, sweepWaiters } from './crew.js';
import { bootHarness, freshStore, goalRunnerOn, keepingIn } from './fixture.js';
import { fakeDone } from './completion-fixture.js';

type Row = { readonly state: string; readonly dependsOn?: readonly string[]; readonly dismissed?: boolean; readonly summary?: string };

const STOPPED = 'killed by you: stopped from the board';

/** A store holding `rows` as tasks #1, #2, … in order, and a bus that keeps every removal it hears. */
const setUp = (rows: readonly Row[]): { store: Store; bus: ReturnType<typeof createBus>; heard: string[] } => {
  const store = freshStore();
  for (const r of rows) {
    const t = store.addTask('a task', 'implement');
    if (!t.ok) throw t.error;
    const patch = { summary: r.summary ?? '', dependsOn: JSON.stringify(r.dependsOn ?? []), dismissedAt: r.dismissed === true ? 1 : 0 };
    expect((r.state === 'done' ? fakeDone(store, t.value, patch) : store.updateTask(t.value, { ...patch, state: r.state })).ok).toBe(true);
  }
  const bus = createBus();
  const heard: string[] = [];
  bus.subscribe((e: Stamped) => {
    if (e.type === 'task.dismissed') heard.push(e.taskId);
  });
  return { store, bus, heard };
};

/** #1 stopped, #2 waits on it and #3 on #2; #4 stopped too and #5 waits on it. */
const CHAIN = (first: Row): readonly Row[] => [
  first,
  { state: 'blocked', dependsOn: ['1'] },
  { state: 'blocked', dependsOn: ['2'] },
  { state: 'failed' },
  { state: 'blocked', dependsOn: ['4'] },
];

const inCrew = (store: Store): readonly string[] => {
  const rows = store.tasks();
  return rows.ok ? rows.value.filter((r) => r.dismissedAt === 0).map((r) => r.id) : [];
};

describe('removing a task that stopped', () => {
  it('takes every task waiting on it, and what waits on those, and nothing else', async () => {
    const { store, bus, heard } = setUp(CHAIN({ state: 'failed' }));
    const said = await removeRow({ store, bus }, '1');
    expect(said).toEqual({ ok: true, value: '#1 left the crew with the 2 tasks waiting for it (#2, #3) — /report 1 and /diff 1 still know it' });
    expect(heard).toEqual(['1', '2', '3']);
    expect(inCrew(store)).toEqual(['4', '5']);
    // They never ran, and stay as they were: should the first be resumed and finish, they run, back in the crew.
    const rows = store.tasks();
    expect(rows.ok && rows.value.filter((r) => r.id === '2' || r.id === '3').map((r) => r.state)).toEqual(['blocked', 'blocked']);
  });

  // A dropped row is over: it used to be sent to /kill, which refuses it, so nothing took it off the board.
  it('takes a dropped row off the board, as a finished one', async () => {
    const { store, bus } = setUp([{ state: 'dropped' }, { state: 'failed' }]);
    const said = await removeRow({ store, bus }, '1');
    expect([said.ok, inCrew(store), taskIn(store, '1')?.state]).toEqual([true, ['2'], 'dropped']);
  });

  it('leaves the tasks after a finished one alone: they still run', async () => {
    const { store, bus, heard } = setUp([{ state: 'done' }, { state: 'queued', dependsOn: ['1'] }]);
    expect(await removeRow({ store, bus }, '1')).toEqual({ ok: true, value: '#1 left the crew — /report 1 and /diff 1 still know it' });
    expect(heard).toEqual(['1']);
    expect(inCrew(store)).toEqual(['2']);
  });
});

describe('removing a finished part of a goal', () => {
  const part = (goal: 'landed' | 'not landed'): { store: Store; bus: ReturnType<typeof createBus> } => {
    const { store, bus } = setUp([{ state: 'done' }]);
    expect(store.updateTask('1', { goalId: 'g1' }).ok).toBe(true);
    if (goal === 'landed') keepingIn(store).emit({ type: 'goal.landed', goalId: 'g1', taskId: '1', outcome: 'landed', detail: '', fixTaskId: '' });
    return { store, bus };
  };
  it('says its work is not in the goal and will not be carried there, and the way back', async () => {
    expect(await removeRow(part('not landed'), '1')).toEqual({ ok: true, value: '#1 left the crew · its work is not in g1 and will not be carried into it — /resume 1 brings it back — /report 1 and /diff 1 still know it' });
  });
  it('already landed on the goal branch: says no more than any removal', async () => {
    expect(await removeRow(part('landed'), '1')).toEqual({ ok: true, value: '#1 left the crew — /report 1 and /diff 1 still know it' });
  });
  it('a review, with no work to carry: says no more than any removal', async () => {
    const { store, bus } = part('not landed');
    expect(store.updateTask('1', { mode: 'review' }).ok).toBe(true);
    expect(await removeRow({ store, bus }, '1')).toEqual({ ok: true, value: '#1 left the crew — /report 1 and /diff 1 still know it' });
  });
});

describe('sweepWaiters at boot', () => {
  it('lets go the tasks left waiting on a task removed before this rule', () => {
    const { store, bus, heard } = setUp(CHAIN({ state: 'failed', dismissed: true }));
    expect(sweepWaiters({ store, bus })).toEqual(['2', '3']);
    expect(heard).toEqual(['2', '3']);
    expect(inCrew(store)).toEqual(['4', '5']);
    expect(sweepWaiters({ store, bus })).toEqual([]);
  });
});

// A task you stopped is gone from the board as one you removed is, so what waits on it goes too.
describe('a task you stopped', () => {
  it('takes what waits on it at boot, where a task that failed on its own keeps its waiters', () => {
    const { store, bus } = setUp([
      { state: 'failed', summary: STOPPED },
      { state: 'blocked', dependsOn: ['1'] },
      { state: 'failed', summary: 'conflict' },
      { state: 'blocked', dependsOn: ['3'] },
    ]);
    expect(sweepWaiters({ store, bus })).toEqual(['2']);
    expect(inCrew(store)).toEqual(['1', '3', '4']);
  });

  /** #2 of a two-task goal once #1 failed with `summary`, when its row reads `settled`. */
  const behind = async (summary: string, settled: string): Promise<{ state: string; dismissedAt: number } | undefined> => {
    const { h, started, goals } = goalRunnerOn(bootHarness(), { plan: '{"tasks":[{"line":"add the auth middleware","depends_on":[]},{"line":"add the login route","depends_on":[0]}]}', answer: 'y' });
    goals.plan('add auth to the api');
    await vi.waitFor(() => {
      expect(started).toHaveLength(1);
    }, { timeout: 15_000 });
    h.store.updateTask('1', { state: 'failed', summary });
    h.bus.emit({ type: 'task.failed', taskId: '1', message: summary });
    const second = (): { state: string; dismissedAt: number } | undefined => {
      const rows = h.store.tasks();
      return rows.ok ? rows.value.find((r) => r.id === '2') : undefined;
    };
    await vi.waitFor(() => {
      expect(second()?.state).toBe(settled);
    }, { timeout: 15_000 });
    goals.stop();
    return second();
  };

  it('takes the task behind one you stopped off the board the moment it is blocked, and starts the one behind a task that failed on its own', async () => {
    expect((await behind(STOPPED, 'blocked'))?.dismissedAt).toBeGreaterThan(0);
    // One that failed on its own holds nothing: the follower starts without it, told so (`goal-waits.ts startsWithout`).
    expect(await behind('worker gave up', 'queued')).toMatchObject({ dismissedAt: 0 });
  });
});
