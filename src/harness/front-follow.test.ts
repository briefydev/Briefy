// What the chat handed out is read off the rows its turn filed, so it is followed whatever the turn's own answer listed.
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { fakeDone } from './completion-fixture.js';
import { freshStore, keptLine, markCutOff } from './fixture.js';
import { handedOut } from './front-follow.js';
import { createBus, type Event, type EventBus } from '../core/events.js';
import { FRONT_ONLY } from '../core/words.js';
import { taskIn, type Origin, type Store } from '../memory/store.js';

const followed = (): { readonly store: Store; readonly bus: EventBus; readonly handed: ReturnType<typeof handedOut> } => {
  const store = freshStore(), bus = createBus();
  onTestFinished(() => { store.close(); });
  return { store, bus, handed: handedOut({ store, bus }) };
};

/** …and a goal turn t1 filed there. */
const withGoal = (): ReturnType<typeof followed> & { readonly goal: string } => {
  const at = followed(), goal = at.store.addGoalFrom({ kind: 'delegated', ref: 't1' }, 'ship search');
  if (!goal.ok) throw goal.error;
  return { ...at, goal: goal.value };
};

/** A task that goal filed. */
const indexTask = (store: Store, goal: string): string => {
  const task = store.addTaskFrom({ kind: 'goal', ref: goal }, 'add the index', 'implement');
  if (!task.ok) throw task.error;
  return task.value;
};

/** A resume queues that task again, and says so. */
const resumes = ({ store, bus }: Pick<ReturnType<typeof followed>, 'store' | 'bus'>, task: string): void => {
  expect(store.updateTask(task, { state: 'queued' }).ok).toBe(true);
  bus.emit({ type: 'task.resumed', taskId: task });
};

describe('the work a turn handed out', () => {
  it('is a goal the turn filed with no task yet, followed until that goal rests', () => {
    const { store, handed, goal } = withGoal();
    // The turn's answer listed no task: the plan card files them after it.
    handed.add([]);
    handed.by('t1');
    expect([store.updateGoal(goal, { state: 'planning' }).ok, handed.any(), handed.rested({ news: true }) !== null]).toEqual([true, true, false]);
    const task = indexTask(store, goal);
    expect([store.updateTask(task, { goalId: goal, state: 'running' }).ok, store.updateGoal(goal, { state: 'running' }).ok, handed.rested({ news: true }) !== null]).toEqual([true, true, false]);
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

  it('is followed again once a resume takes it up after it was told as over, and told at its new end', () => {
    const { store, bus, handed } = followed();
    const origins: readonly Origin[] = [{ kind: 'delegated', ref: 't1' }, { kind: 'typed', ref: 't0' }];
    const filed = origins.map((origin) => store.addTaskFrom(origin, 'work', 'implement'));
    const [mine = '', typed = ''] = filed.map((task) => { if (!task.ok) throw task.error; return task.value; });
    handed.by('t1');
    const moved = (state: string): string | null => { expect(store.updateTask(mine, { state }).ok).toBe(true); return handed.rested({ news: true }); };
    expect([moved('failed'), handed.rested({ news: false }), handed.any()]).toEqual([line('has ended', 'failed'), null, false]);
    // Work the chat never handed out is none of its to follow.
    bus.emit({ type: 'task.resumed', taskId: typed });
    expect(handed.any()).toBe(false);
    bus.emit({ type: 'task.resumed', taskId: mine });
    expect([handed.any(), moved('queued'), moved('running'), moved('merged'), handed.rested({ news: false }), handed.any()]).toEqual([true, null, null, line('has ended', 'merged'), null, false]);
    // …and none of it once the person stopped the chat's own turn.
    handed.drop();
    bus.emit({ type: 'task.resumed', taskId: mine });
    expect(handed.any()).toBe(false);
  });

  it.each(['once its goal was told as over and let go', 'while the chat was still saying how its goal ended'])('is followed by its own row where a resume took a task up %s', (when) => {
    const { store, bus, handed, goal } = withGoal(), task = indexTask(store, goal), letGo = when.startsWith('once');
    handed.by('t1');
    expect([store.updateTask(task, { goalId: goal, state: 'failed' }).ok, store.updateGoal(goal, { state: 'failed' }).ok, handed.rested({ news: true }) !== null]).toEqual([true, true, true]);
    if (letGo) expect([handed.rested({ news: false }), handed.any()]).toEqual([null, false]);
    // The goal's own row still says how it ended while its task is at work again.
    resumes({ store, bus }, task);
    expect([handed.rested({ news: false }), handed.any()]).toEqual([null, true]);
    expect([store.updateTask(task, { state: 'merged' }).ok, handed.rested({ news: true })?.includes(`#${task}: merged`)]).toEqual([true, true]);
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
    return handedOut({ store, bus }).any();
  };

  it.each([
    ['nothing more', [], true],
    ['that a turn failed', [{ type: 'turn.error', turnId: 't2', message: 'the vendor is down' }], true],
    ['that the person stopped it', [{ type: 'turn.error', turnId: 't2', message: 'stopped', stopped: true }], false],
    ['that it was cleared', [{ type: 'chat.cleared' }], false],
    ['that another chat was gone back to', [{ type: 'chat.restored', from: 0, apart: true }], false],
    ['that ^Z put its chat back after leaving', [{ type: 'chat.restored', from: 0 }], true],
  ] satisfies readonly (readonly [string, readonly Event[], boolean])[])('is followed by the next Briefy where the chat last said %s', (_said, events, follows) => {
    expect(followedAfter(events)).toBe(follows);
  });

  /** Paused work the chat told of, then what came after, and whether a Briefy started then follows it and tells it. */
  const pausedThen = (after: (store: Store, bus: ReturnType<typeof createBus>, id: string) => void): readonly [boolean, boolean] => {
    const { store, bus, id } = keptWork('paused');
    bus.emit({ type: 'chat.followed', work: [{ id, state: 'paused' }] });
    vi.advanceTimersByTime(5);
    after(store, bus, id);
    const next = handedOut({ store, bus });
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

  it('is followed by the next Briefy where a resume took a task up after its goal was told as over', () => {
    const { store, goal } = withGoal(), bus = createBus((e) => store.nextSeq(e)), task = indexTask(store, goal);
    expect([store.updateTask(task, { goalId: goal, state: 'failed' }).ok, store.updateGoal(goal, { state: 'failed' }).ok]).toEqual([true, true]);
    bus.emit({ type: 'chat.followed', work: [{ id: goal, state: 'failed' }] });
    expect(handedOut({ store, bus }).any()).toBe(false);
    resumes({ store, bus }, task);
    const next = handedOut({ store, bus });
    expect([next.any(), next.rested({ news: true })]).toEqual([true, null]);
    expect([store.updateTask(task, { state: 'merged' }).ok, next.rested({ news: true })?.includes(`#${task}: merged`), next.rested({ news: false }), next.any()]).toEqual([true, true, null, false]);
  });

  it.each([true, false])('is told without the piece a cut-off phone started, which is followed again once a resume takes it up (cut off: %s)', (cut) => {
    const { store, bus, handed } = followed();
    const [theirs = '', own = ''] = ['add split', 'add join'].map((brief) => {
      const filed = store.addTaskFrom({ kind: 'delegated', ref: 't1' }, brief, 'implement');
      if (!filed.ok || !store.updateTask(filed.value, { state: 'running' }).ok) throw new Error('not filed');
      return filed.value;
    });
    handed.by('t1');
    if (cut) markCutOff(store, theirs);
    expect(store.updateTask(theirs, { state: 'failed' }).ok).toBe(true);
    expect([handed.any(), handed.rested({ news: true })]).toEqual([true, null]);
    expect(store.updateTask(own, { state: 'failed' }).ok).toBe(true);
    const line = handed.rested({ news: true }) ?? '';
    expect([line.includes(`#${own}`), line.includes(`#${theirs}`), handed.told().map((w) => w.id)]).toEqual([true, !cut, cut ? [own] : [theirs, own]]);
    expect([handed.rested({ news: false }), handed.any()]).toEqual([null, false]);
    keptLine(store, `/resume ${theirs}`, 'typed');
    resumes({ store, bus }, theirs);
    expect([handed.any(), handed.all()]).toEqual([true, [theirs]]);
  });

  it('reads the whole task list once a pass, however much it follows', () => {
    const passes = [5, 20].map((count) => {
      const { store, bus } = followed(), tasks = vi.spyOn(store, 'tasks'), next = handedOut({ store, bus });
      for (let i = 0; i < count; i += 1) {
        const filed = store.addTaskFrom({ kind: 'delegated', ref: 't1' }, `piece ${String(i)}`, 'implement');
        expect(filed.ok && store.updateTask(filed.value, { state: 'running' }).ok).toBe(true);
      }
      next.by('t1');
      const read = <T>(ask: () => T): readonly [number, T] => { tasks.mockClear(); const got = ask(); return [tasks.mock.calls.length, got]; };
      const ids = next.all();
      return [ids.length, read(next.any), read(() => next.all().length), read(() => next.rested({ news: true, ids }))];
    });
    expect(passes).toEqual([5, 20].map((count) => [count, [1, true], [1, count], [0, null]]));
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
