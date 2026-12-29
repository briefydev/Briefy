import { describe, expect, it } from 'vitest';
import { goalClock } from '../drive/clock.js';
import { outcomeOf } from '../drive/drive.js';
import { IN_DOOR, IN_OWN, IN_OWN_TOLD } from './backend.js';
import { ranAt, whereSaid } from './where-ran.js';

const reached = outcomeOf({ done: true, line: 'the goal', findings: [], turns: 1, usd: 0, ms: 1, why: '', clock: goalClock().read() }), missed = { ...reached, done: false };

describe('where a call ran', () => {
  it('leaves Briefy’s own window to the user’s note, but for a goal that was not reached', () => {
    let told = 0;
    const at = ranAt({ where: () => IN_OWN }, () => { told += 1; });
    expect([told, whereSaid(at, reached).line, whereSaid(at, missed).line]).toEqual([1, 'the goal', `the goal · ${IN_OWN_TOLD}`]);
  });

  it('is said each time to a caller that cannot tell the user, and never of the user’s own browser', () => {
    let told = 0;
    const tell = (): void => { told += 1; };
    expect(whereSaid(ranAt({ where: () => IN_OWN }, undefined), reached).line).toBe(`the goal · ${IN_OWN}`);
    expect(whereSaid(ranAt({ where: () => IN_DOOR }, tell), reached).line).toBe(`the goal · ${IN_DOOR}`);
    expect([whereSaid(ranAt({ where: () => '' }, tell), reached).line, told]).toEqual(['the goal', 0]);
  });
});
