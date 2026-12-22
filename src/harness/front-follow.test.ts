// What the chat handed out is read off the rows its turn filed, so it is followed whatever the turn's own answer listed.
import { describe, expect, it, onTestFinished } from 'vitest';
import { freshStore } from './fixture.js';
import { handedOut } from './front-follow.js';
import { taskIn, type Origin, type Store } from '../memory/store.js';

const followed = (): { readonly store: Store; readonly handed: ReturnType<typeof handedOut> } => {
  const store = freshStore();
  onTestFinished(() => { store.close(); });
  return { store, handed: handedOut({ store }) };
};

describe('the work a turn handed out', () => {
  it('is a goal the turn filed with no task yet, followed until that goal rests', () => {
    const { store, handed } = followed();
    const goal = store.addGoalFrom({ kind: 'delegated', ref: 't1' }, 'ship search');
    if (!goal.ok) throw goal.error;
    // The turn's answer listed no task: the plan card files them after it.
    handed.add([]);
    handed.by('t1');
    expect([store.updateGoal(goal.value, { state: 'planning' }).ok, handed.any(), handed.rested()]).toEqual([true, true, false]);
    const task = store.addTaskFrom({ kind: 'goal', ref: goal.value }, 'add the index', 'implement');
    if (!task.ok) throw task.error;
    expect([store.updateTask(task.value, { goalId: goal.value, state: 'running' }).ok, store.updateGoal(goal.value, { state: 'running' }).ok, handed.rested()]).toEqual([true, true, false]);
    expect([store.updateGoal(goal.value, { state: 'failed' }).ok, handed.rested(), handed.any()]).toEqual([true, true, false]);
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
    expect(handed.rested()).toBe(false);
    store.updateTask(mine ?? '', { state: 'failed' });
    expect(handed.rested()).toBe(false);
    store.updateTask(resumed ?? '', { state: 'failed' });
    expect(taskIn(store, other ?? '')?.state).toBe('running');
    expect(handed.rested() && !handed.any()).toBe(true);
  });
});
