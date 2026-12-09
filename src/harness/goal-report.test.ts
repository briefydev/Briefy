// The goals a room reads on attach as waiting on your merge (`status.ready`): the first-time walk, 2026-11-28, said
// "Needs you 0" while the one thing left to do was `/merge g1`.
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { approvedGoalDone } from './accepted-goal-fixture.js';
import { freshStore } from './fixture.js';
import { goalAsks, readyGoals } from './goal-report.js';

describe('the goals waiting on your merge', () => {
  it('are this repo’s goals done with nothing failed, by their own words — never another repo’s, nor one still at work', () => {
    const store = freshStore();
    try {
      const goalIn = (line: string, repo: string): string => {
        const made = store.addGoal(line);
        if (!made.ok) throw made.error;
        expect(store.updateGoal(made.value, { state: 'running', repo }).ok).toBe(true);
        return made.value;
      };
      const ready = goalIn('add search and export', '/linkbox');
      approvedGoalDone({ store, bus: createBus() }, ready, 'both landed');
      approvedGoalDone({ store, bus: createBus() }, goalIn('another repo’s goal', '/elsewhere'), 'landed');
      const working = goalIn('still at work', '/linkbox');
      expect(readyGoals(store, '/linkbox')).toEqual([{ goalId: ready, line: 'add search and export' }]);
      // Every goal of the repo by its ask, done or not: what a room titles a goal by (`status.asks`).
      expect(goalAsks(store, '/linkbox')).toEqual([{ goalId: ready, line: 'add search and export' }, { goalId: working, line: 'still at work' }]);
    } finally { store.close(); }
  });
});
