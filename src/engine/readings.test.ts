// What the status row reads off the session (`readings.ts`).
import { describe, expect, it } from 'vitest';
import { boardRow } from '../evals/board-fixture.js';
import { initial } from '../ui/state.js';
import { restoreTree } from '../ui/tree.js';
import { estimateOf } from './readings.js';

describe('the goal’s estimate on the status row', () => {
  // The owner, 2026-12-16: `est 404k · spent 0k` stood under answers that had nothing to do with a goal paused days before.
  it('is read only while a task of that goal runs', () => {
    const screen = { ...initial('x'), estimate: { goalId: 'g2', tokens: 404_000, costUsd: 3 } };
    const tree = (state: 'running' | 'done', goalId: string) => restoreTree([{ ...boardRow(0, state), goalId }]);
    expect(estimateOf({ screen, tree: tree('running', 'g2') })).toEqual({ tokens: 404_000, spent: 0 });
    expect(estimateOf({ screen, tree: tree('done', 'g2') })).toBeNull();
    expect(estimateOf({ screen, tree: tree('running', 'g9') })).toBeNull();
    expect(estimateOf({ screen: initial('x'), tree: tree('running', 'g2') })).toBeNull();
  });
});
