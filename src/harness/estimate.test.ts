import { describe, expect, it } from 'vitest';
import { KILL } from '../core/budgets.js';
import { ok } from '../core/result.js';
import { estimateLine, estimatePlan, fitMark, outcomeFor, sizeFor } from './estimate.js';
import { arbiterOn } from './arbiter.js';
import type { TaskRow } from '../memory/store.js';

const MINUTE = 60_000;
const row = (over: Partial<TaskRow>): TaskRow => ({
  id: '1',
  at: 0,
  updatedAt: MINUTE,
  brief: 'b',
  name: '',
  landsOn: null,
  landed: null,
  gated: null,
  reviewFindings: null,
  mode: 'implement',
  state: 'done',
  taskHash: '',
  tested: null,
  workerId: null,
  adapter: 'raw-openai',
  model: null,
  contextTokens: 1000,
  costUsd: 0,
  lastAction: '', checks: '',
  checkpoint: null,
  rulesHash: '',
  cardHash: '',
  summary: '',
  worktree: null,
  branch: null,
  report: null,
  goalId: null,
  dependsOn: null,
  base: null,
  reviewOf: null,
  dismissedAt: 0,
  room: '',
  repo: null,
  ...over,
});

const history: readonly TaskRow[] = [
  row({ id: '1', at: 0, updatedAt: 2 * MINUTE, costUsd: 0.2 }),
  row({ id: '2', at: 0, updatedAt: 4 * MINUTE, costUsd: 0.4 }),
  row({ id: '3', at: 0, updatedAt: 6 * MINUTE, costUsd: 0.6 }),
  row({ id: '4', at: 0, updatedAt: 10 * MINUTE, mode: 'review', costUsd: 1 }),
  row({ id: '5', at: 0, updatedAt: MINUTE, state: 'running' }),
];

describe('the estimate', () => {
  it('is the median of what this repo has actually finished, not a guess', () => {
    // Three implement tasks of 2, 4 and 6 minutes: the median is four, and the one still running is ignored.
    expect(outcomeFor(history, { mode: 'implement', adapter: null }).ms).toBe(4 * MINUTE);
    // One review is not enough of its own kind, so the repo's overall median stands in.
    expect(outcomeFor(history, { mode: 'review', adapter: null }).ms).toBe(5 * MINUTE);
  });

  it('measures the longest chain, because tasks that wait on nothing run together', () => {
    const parallel = { tasks: [{ line: 'a', mode: 'implement' as const, depends_on: [] }, { line: 'b', mode: 'implement' as const, depends_on: [] }] };
    const chained = { tasks: [{ line: 'a', mode: 'implement' as const, depends_on: [] }, { line: 'b', mode: 'implement' as const, depends_on: [0] }] };
    expect(estimatePlan(parallel, history).ms).toBe(4 * MINUTE);
    expect(estimatePlan(chained, history).ms).toBe(8 * MINUTE);
    // Parallelism buys time, never money: both cost the same.
    expect(estimatePlan(parallel, history).costUsd).toBeCloseTo(estimatePlan(chained, history).costUsd);
  });

  it('says what it is worth: dollars where this repo was charged, window share where it was not, and admits a guess', () => {
    const priced = estimatePlan({ tasks: [{ line: 'a', mode: 'implement', depends_on: [] }] }, history);
    expect(estimateLine(priced, 200_000)).toContain('~$0.40');
    expect(estimateLine(priced, 200_000)).toContain('from 4 finished tasks in this repo');
    const blind = estimatePlan({ tasks: [{ line: 'a', mode: 'implement', depends_on: [] }] }, []);
    expect(estimateLine(blind, 200_000)).toContain('no finished tasks here yet, so this is a guess');
    expect(estimateLine(blind, 200_000)).toContain('% of your window');
  });
});

// The owner, 2026-10-15: #250, #316 and #321 each ran 13 legs against the 12-leg cap and waited on a person. The
// planner is told two thirds of the cap the tasks run under.
describe('the leg cap a task is planned inside', () => {
  it('marks two thirds of whatever cap it runs under, never a number of its own', () => {
    expect(fitMark(KILL.maxLegs)).toBe(8);
    expect(fitMark(6)).toBe(4);
  });
});

// The owner's plan, wave 4: word-count sizing is replaced by nothing. With own calls in workers every task is filed
// `small`, however long its brief; with them off the judge's model says the size.
describe('the size a task is filed at', () => {
  const LONG = Array.from({ length: 400 }, (_, i) => `word${String(i)}`).join(' ');
  it('is small for a long brief with own calls on: no word count sizes it', () => {
    expect(sizeFor({ config: () => ({ ownCalls: { '/r': 'on' } }), repo: '/r' }, { line: LONG, card: '', checks: [] })).toEqual({ size: 'small', nothing: '' });
  });
  it('is the judge’s word with own calls off', async () => {
    const judge = arbiterOn(() => Promise.resolve(ok('{"size":"large","nothing":""}')));
    expect(await sizeFor({ config: () => ({ ownCalls: { '/r': 'off' } }), repo: '/r', judge }, { line: 'add an MIT LICENSE', card: '', checks: [] })).toEqual({ size: 'large', nothing: '' });
  });
});
