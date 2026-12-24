// What the chat handed out is read off the rows its turn filed, so it is followed whatever the turn's own answer listed.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { createBus, type Event } from '../core/events.js';
import { fakeDone } from './completion-fixture.js';
import { freshStore } from './fixture.js';
import { handedOut } from './front-follow.js';
import { FRONT_ONLY } from '../core/words.js';
import { taskIn, type Origin, type Store } from '../memory/store.js';

const followed = (): { readonly store: Store; readonly handed: ReturnType<typeof handedOut> } => {
  const store = freshStore();
  onTestFinished(() => { store.close(); });
  return { store, handed: handedOut({ store }) };
};

/** …and a goal turn t1 filed there. */
const withGoal = (): ReturnType<typeof followed> & { readonly goal: string } => {
  const at = followed(), goal = at.store.addGoalFrom({ kind: 'delegated', ref: 't1' }, 'ship search');
  if (!goal.ok) throw goal.error;
  return { ...at, goal: goal.value };
};

describe('the work a turn handed out', () => {
  it('is a goal the turn filed with no task yet, followed until that goal rests', () => {
    const { store, handed, goal } = withGoal();
    // The turn's answer listed no task: the plan card files them after it.
    handed.add([]);
    handed.by('t1');
    expect([store.updateGoal(goal, { state: 'planning' }).ok, handed.any(), handed.rested({ news: true }) !== null]).toEqual([true, true, false]);
    const task = store.addTaskFrom({ kind: 'goal', ref: goal }, 'add the index', 'implement');
    if (!task.ok) throw task.error;
    expect([store.updateTask(task.value, { goalId: goal, state: 'running' }).ok, store.updateGoal(goal, { state: 'running' }).ok, handed.rested({ news: true }) !== null]).toEqual([true, true, false]);
    expect([store.updateGoal(goal, { state: 'failed' }).ok, handed.rested({ news: true }) !== null, handed.rested({ news: false }) !== null, handed.any()]).toEqual([true, true, false, false]);
  });

  it('is the turn’s own filings alone, with the ids its answer named: another turn’s work is not waited on', () => {
    const { store, handed } = followed();
    const doors: readonly Origin[] = [{ kind: 'delegated', ref: 't1' }, { kind: 'delegated', ref: 't2' }, { kind: 'typed', ref: 't0' }];
    const [mine, other, resumed] = doors.map((origin) => {
      const filed = store.addTaskFrom(origin, 'work', 'implement');
      if (!filed.ok) throw filed.error;
      store.updateTask(filed.value, { state: 'running' });
      return filed.value;
    });
    handed.by('t1');
    handed.add([resumed ?? '']);
    expect(handed.rested({ news: true })).toBeNull();
    store.updateTask(mine ?? '', { state: 'failed' });
    expect(handed.rested({ news: true })).toBeNull();
    store.updateTask(resumed ?? '', { state: 'failed' });
    expect(taskIn(store, other ?? '')?.state).toBe('running');
    expect([handed.rested({ news: true }) !== null, handed.rested({ news: false }) !== null, handed.any()]).toEqual([true, false, false]);
  });

  /** A task turn t1 filed, and the line of each turn the chat is due as it moves through `states`, each with news unread. */
  const dueOver = (states: readonly string[]): { readonly due: readonly (string | null)[]; readonly handed: ReturnType<typeof handedOut> } => {
    const { store, handed } = followed();
    const task = store.addTaskFrom({ kind: 'delegated', ref: 't1' }, 'work', 'implement');
    if (!task.ok) throw task.error;
    handed.by('t1');
    const due = states.map((state) => {
      const moved = state === 'done' ? fakeDone(store, task.value) : store.updateTask(task.value, { state });
      if (!moved.ok) throw moved.error;
      return handed.rested({ news: true });
    });
    return { due, handed };
  };

  /** The turn's line, off the row's own state. */
  const line = (stands: string, state: string): string => `${FRONT_ONLY}event: the work you handed out ${stands} — #1: ${state} — go on with what the user asked for, or say in a few lines how it stands`;

  it('is told once as it waits on you, and again at its end once it went on', () => {
    // More news while it waits says nothing new of it.
    const { due, handed } = dueOver(['running', 'paused', 'paused', 'queued', 'running', 'done']);
    expect(due).toEqual([null, line('has stopped before its end', 'paused'), null, null, null, line('has ended', 'done')]);
    expect([handed.rested({ news: false }) !== null, handed.any()]).toEqual([false, false]);
  });

  it('is told once more where it merged under the answer that said it was done, and then let go', () => {
    const { due, handed } = dueOver(['running', 'done', 'merged', 'merged']);
    expect([due, handed.any()]).toEqual([[null, line('has ended', 'done'), line('has ended', 'merged'), null], false]);
  });

  it('is still going while it is being checked', () => {
    expect(dueOver(['running', 'verifying', 'done']).due).toEqual([null, null, line('has ended', 'done')]);
  });

  /** A task turn t1 filed, in `state`, on a store that keeps what its bus carries, a moment before what comes next. */
  const keptWork = (state: 'running' | 'paused'): { readonly store: Store; readonly bus: ReturnType<typeof createBus>; readonly id: string } => {
    const { store } = followed(), bus = createBus((e) => store.nextSeq(e));
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const task = store.addTaskFrom({ kind: 'delegated', ref: 'r1:t1' }, 'work', 'implement');
    if (!task.ok || !store.updateTask(task.value, { state }).ok) throw new Error('not filed');
    vi.advanceTimersByTime(5);
    return { store, bus, id: task.value };
  };

  /** A task turn t1 filed, running, then what the chat said of it, and whether a Briefy started after that follows it. */
  const followedAfter = (said: readonly Event[]): boolean => {
    const { store, bus } = keptWork('running');
    for (const e of said) bus.emit(e);
    return handedOut({ store }).any();
  };

  it.each([
    ['nothing more', [], true],
    ['that a turn failed', [{ type: 'turn.error', turnId: 't2', message: 'the vendor is down' }], true],
    ['that the person stopped it', [{ type: 'turn.error', turnId: 't2', message: 'stopped', stopped: true }], false],
    ['that it was cleared', [{ type: 'chat.cleared' }], false],
  ] satisfies readonly (readonly [string, readonly Event[], boolean])[])('is followed by the next Briefy where the chat last said %s', (_said, events, follows) => {
    expect(followedAfter(events)).toBe(follows);
  });

  /** Paused work the chat told of, then what came after, and whether a Briefy started then follows it and tells it. */
  const pausedThen = (after: (store: Store, bus: ReturnType<typeof createBus>, id: string) => void): readonly [boolean, boolean] => {
    const { store, bus, id } = keptWork('paused');
    bus.emit({ type: 'chat.followed', work: [{ id, state: 'paused' }] });
    vi.advanceTimersByTime(5);
    after(store, bus, id);
    const next = handedOut({ store });
    return [next.any(), next.rested({ news: true }) !== null];
  };

  it.each([
    ['nothing', () => undefined, [true, false]],
    ['a write that moved nothing', (store, _bus, id) => { expect(store.updateTask(id, { name: 'Search' }).ok).toBe(true); }, [true, false]],
    ['its resume, another pause and an answer to a worker’s question', (_store, bus, id) => {
      bus.emit({ type: 'task.resumed', taskId: id });
      bus.emit({ type: 'turn.started', turnId: 't9', kind: 'event', input: '' });
      bus.emit({ type: 'turn.done', turnId: 't9', usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, ttftMs: null, totalMs: 1 });
    }, [true, true]],
    ['its dismissal', (store, _bus, id) => { expect(store.updateTask(id, { dismissedAt: Date.now() }).ok).toBe(true); }, [false, false]],
    ['a clear, then more turns than one read holds', (_store, bus) => {
      bus.emit({ type: 'chat.cleared' });
      for (let i = 0; i < 2001; i += 1) bus.emit({ type: 'turn.error', turnId: `t${String(i)}`, message: 'the vendor is down' });
    }, [false, false]],
  ] satisfies readonly (readonly [string, Parameters<typeof pausedThen>[0], readonly [boolean, boolean]])[])('told as paused, is followed and told again by the next Briefy as it should be after %s', (_what, after, expected) => {
    expect(pausedThen(after)).toEqual(expected);
  });

  it('says what of a goal is done and what waits, each state once', () => {
    const { store, handed, goal } = withGoal();
    const ids = ['one', 'two', 'three'].map((brief) => {
      const task = store.addTaskFrom({ kind: 'goal', ref: goal }, brief, 'implement');
      if (!task.ok || !store.updateTask(task.value, { goalId: goal, state: 'running' }).ok) throw new Error('not filed');
      return task.value;
    });
    for (const id of ids.slice(0, 2)) expect(fakeDone(store, id).ok).toBe(true);
    expect([store.updateTask(ids[2] ?? '', { state: 'paused' }).ok, store.updateGoal(goal, { state: 'awaiting' }).ok]).toEqual([true, true]);
    handed.add(ids);
    expect(handed.rested({ news: true })).toContain(' has stopped before its end — g1: awaiting · #1, #2: done · #3: paused — ');
  });
});
