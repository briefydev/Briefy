// What an agent has left, in words, and on the tree (task row 115): the vendors' own words for a share used, a window by
// its length and when it starts over; and a worker's node taking its CLI's reading without its clock moving.
import { describe, expect, it } from 'vitest';
import { openLimits, tightest } from '../core/meter.js';
import { cacheWords, lengthWords, levelOf, limitName, limitUsed, resetWords, sharePercent } from './usage.js';
import { emptyTree, reduceTree, restoreTree } from './tree.js';
import { chatHeard } from './usage-readings.js';
import type { BoardRow } from '../core/rpc.js';

const MINUTE = 60_000;
const at = (h: number, m: number, dayOffset = 0): number => {
  const d = new Date(2026, 9, 10 + dayOffset, h, m);
  return d.getTime();
};

it('gives a chat the limits on every model and on its own, and all of them where its CLI chooses the model', () => {
  const heard = ['seven_day', 'seven_day_opus', 'seven_day_sonnet', 'monthly_pool'].map((window) => ({ window, status: 'allowed' as const, utilization: 0.5, resetsAt: 9, at: 1 }));
  const on = (model: string): readonly string[] => {
    const front = { id: 'a', model, mark: '', short: '', quota: 'plan' as const, selected: true, priced: true, heard };
    return chatHeard({ chosen: true, fronts: [front], roles: [] }, 'a').map((h) => h.window);
  };
  expect(on('opus-5-5')).toEqual(['seven_day', 'seven_day_opus', 'monthly_pool']);
  expect(on('sonnet-5')).toEqual(['seven_day', 'seven_day_sonnet', 'monthly_pool']);
  expect(on('haiku-4-5')).toEqual(['seven_day', 'monthly_pool']);
  expect(on('default')).toEqual(heard.map((h) => h.window));
});

describe('the words', () => {
  it('a share’s level: quiet, then yellow from three quarters, red from nine tenths', () => {
    expect([levelOf(74), levelOf(75), levelOf(89), levelOf(90), levelOf(100)]).toEqual(['ok', 'warn', 'warn', 'fail', 'fail']);
  });

  it('a window by its length, as the plans name theirs', () => {
    expect([limitName(300), limitName(10_080), limitName(1440), limitName(120), limitName(45)]).toEqual(['5-hour limit', 'Weekly limit', '1-day limit', '2-hour limit', '45-minute limit']);
  });

  it('when it starts over: the time today, the weekday and time further off', () => {
    const now = at(13, 5);
    expect(resetWords(at(15, 40), now)).toBe('resets 3:40 pm');
    expect(resetWords(at(0, 15, 1), now)).toBe('resets Sun 12:15 am');
    expect(resetWords(at(9, 0, 3), now)).toBe('resets Tue 9:00 am');
  });

  it('a share used, and a window all gone', () => {
    expect(limitUsed({ used: 7.4, resets: 0, minutes: 300 })).toBe('7% used');
    expect(limitUsed({ used: 100, resets: 0, minutes: 300 })).toBe('limit reached');
  });

  it('a share beside its bar: a little is never 0%, and nearly all is never 100%', () => {
    expect([0, 0.2, 38, 99.6, 100].map(sharePercent)).toEqual(['0%', '<1%', '38%', '>99%', '100%']);
  });

  it('the cache: warm for how long yet, or cold', () => {
    const now = at(13, 0);
    expect(cacheWords({ until: now + 4 * MINUTE }, now)).toBe('warm for 4 more min');
    expect(cacheWords({ until: now + 20_000 }, now)).toBe('warm for under a minute');
    expect(cacheWords({ until: now - 1 }, now)).toBe('cold');
    expect(cacheWords({ until: null }, now)).toBe('cold');
  });

  it('how long an agent has run', () => {
    expect([lengthWords(18 * MINUTE + 5_000), lengthWords(80 * MINUTE)]).toEqual(['18 min', '1 h 20 min']);
  });

  it('the window that stops you first is the most used of those still open', () => {
    const limits = [{ used: 90, resets: 10, minutes: 300 }, { used: 40, resets: 1000, minutes: 10_080 }];
    expect(tightest({ limits }, 5)?.minutes).toBe(300);
    expect(tightest({ limits }, 50)?.minutes).toBe(10_080);
    expect(openLimits({ limits }, 2000)).toEqual([]);
  });
});

describe('a worker’s node', () => {
  const started = reduceTree(emptyTree(), { type: 'task.started', taskId: '9', workerId: 'w-9', adapter: 'codex', cwd: '/x', rulesHash: '', cardHash: '', reason: '', light: false, seq: 1, at: 1_000, repo: '' });
  const meter = { context: { used: 14_468, window: 258_400 }, limits: [{ used: 7, resets: 9e12, minutes: 300 }] };

  it('takes its CLI’s reading for the gauge, and its clock stays where the worker last did something', () => {
    const t = reduceTree(started, { type: 'worker.meter', taskId: '9', workerId: 'w-9', meter, seq: 2, at: 500_000, repo: '' });
    expect(t.workers['w-9']).toMatchObject({ meter, contextTokens: 14_468, window: 258_400, lastAt: 1_000 });
  });

  it('a fill not known since a compaction leaves the count it had', () => {
    const t1 = reduceTree(started, { type: 'worker.meter', taskId: '9', workerId: 'w-9', meter, seq: 2, at: 2_000, repo: '' });
    const t2 = reduceTree(t1, { type: 'worker.meter', taskId: '9', workerId: 'w-9', meter: { context: { window: 258_400 }, limits: [] }, seq: 3, at: 3_000, repo: '' });
    expect(t2.workers['w-9']?.contextTokens).toBe(14_468);
  });

  it('a worker the tree has never met is not made up from a reading', () => {
    expect(reduceTree(started, { type: 'worker.meter', taskId: '9', workerId: 'w-nobody', meter, seq: 2, at: 2_000, repo: '' }).workers['w-nobody']).toBeUndefined();
  });

  it('a client that connects later has the reading off the board', () => {
    const row: BoardRow = { id: '9', at: 1, updatedAt: 2, brief: 'b', mode: 'implement', state: 'running', workerId: 'w-9', adapter: 'codex', model: 'gpt-x', contextTokens: 14_468, costUsd: 0, lastAction: '', checks: '', checkpoint: null, rulesHash: '', cardHash: '', summary: '', worktree: null, branch: null, report: null, goalId: null, dependsOn: null, base: null, reviewOf: null, dismissedAt: 0, room: 's', name: '', meter };
    expect(restoreTree([row]).workers['w-9']).toMatchObject({ meter, window: 258_400, contextTokens: 14_468 });
  });
});
