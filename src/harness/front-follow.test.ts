// What the chat handed out is read off the rows its turn filed, so it is followed whatever the turn's own answer listed.
import { describe, expect, it, onTestFinished } from 'vitest';
import { fakeDone } from './completion-fixture.js';
import { freshStore } from './fixture.js';
import { handedOut } from './front-follow.js';
import { createBus, type EventBus } from '../core/events.js';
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

  it('is a goal let go, followed again with the task of it a resume took up', () => {
    const { store, bus, handed, goal } = withGoal();
    const task = indexTask(store, goal);
    handed.by('t1');
    expect([store.updateTask(task, { goalId: goal, state: 'failed' }).ok, store.updateGoal(goal, { state: 'failed' }).ok]).toEqual([true, true]);
    expect([handed.rested({ news: true }) !== null, handed.rested({ news: false }), handed.any()]).toEqual([true, null, false]);
    bus.emit({ type: 'task.resumed', taskId: task });
    // The goal's own row still says how it ended while its task is at work again.
    expect([store.updateTask(task, { state: 'queued' }).ok, handed.rested({ news: true })]).toEqual([true, null]);
    expect([store.updateTask(task, { state: 'merged' }).ok, handed.rested({ news: true })]).toEqual([true, `${FRONT_ONLY}event: the work you handed out has ended — ${goal}: failed · #${task}: merged — go on with what the user asked for, or say in a few lines how it stands`]);
  });

  it('is still followed where the resume came while the chat was saying how its goal ended', () => {
    const { store, bus, handed, goal } = withGoal();
    const task = indexTask(store, goal);
    handed.by('t1');
    expect([store.updateTask(task, { goalId: goal, state: 'failed' }).ok, store.updateGoal(goal, { state: 'failed' }).ok, handed.rested({ news: true }) !== null]).toEqual([true, true, true]);
    bus.emit({ type: 'task.resumed', taskId: task });
    expect([store.updateTask(task, { state: 'running' }).ok, handed.rested({ news: false }), handed.any()]).toEqual([true, null, true]);
    expect([store.updateTask(task, { state: 'merged' }).ok, handed.rested({ news: true })?.includes(`#${task}: merged`)]).toEqual([true, true]);
  });

  it('is still going while it is being checked', () => {
    expect(dueOver(['running', 'verifying', 'done']).due).toEqual([null, null, line('has ended', 'done')]);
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
