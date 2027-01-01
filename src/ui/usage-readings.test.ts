import { describe, expect, it } from 'vitest';
import { emptyTree, reduceTree, type Tree } from './tree.js';
import type { Meter } from '../core/meter.js';
import { allowanceFor, latestReadings, planWindowLines } from './usage-readings.js';

const NOW = 1000000;
const reading = (used: number, at: number): Meter => ({ allowanceScope: 'default', limitsAt: at, limits: [{ used, resets: NOW + 10000, minutes: 300 }] });
const add = (tree: Tree, taskId: string, meter: Meter): Tree => {
  const workerId = `w-${taskId}`;
  const started = reduceTree(tree, { type: 'task.started', taskId, workerId, adapter: 'agent-x', cwd: '', rulesHash: '', cardHash: '', reason: '', light: false, seq: 1, at: NOW, repo: '' });
  return reduceTree(started, { type: 'worker.meter', taskId, workerId, meter, seq: 2, at: NOW, repo: '' });
};

describe('allowance connection identity and freshness', () => {
  it('uses allowance time rather than task order or the context timestamp', () => {
    const newer = reading(20, NOW);
    const older = { ...reading(99, NOW - 1), contextAt: NOW + 1000 };
    const tree = add(add(emptyTree(), '1', newer), '2', older);
    expect(latestReadings(tree).map((r) => r.worker.taskId)).toEqual(['1']);
    expect(allowanceFor(tree, tree.workers['w-2'] ?? null, undefined)?.limits[0]?.used).toBe(20);
  });

  it('does not collapse unidentified connections just because their provider matches', () => {
    const tree = add(add(emptyTree(), '1', { limits: reading(20, NOW).limits }), '2', { limits: reading(99, NOW).limits });
    expect(latestReadings(tree)).toHaveLength(2);
    expect(allowanceFor(tree, null, 'agent-x')).toBeUndefined();
  });

  it('does not replace an account reading with a newly started conversation awaiting telemetry', () => {
    const tree = add(add(emptyTree(), '1', reading(99, NOW)), '2', { limits: [], allowanceState: 'awaiting', allowanceScope: 'default', limitsAt: NOW + 1 });
    expect(latestReadings(tree)[0]?.worker.taskId).toBe('1');
  });

  it('keeps different known connections separate', () => {
    const tree = add(add(emptyTree(), '1', reading(20, NOW)), '2', { ...reading(99, NOW + 1), allowanceScope: 'other' });
    expect(latestReadings(tree)).toHaveLength(2);
    expect(allowanceFor(tree, null, 'agent-x')?.limits[0]?.used).toBe(20);
  });
});

it('combines partial observations per window rather than hiding an older weekly warning', () => {
  const weekly = { ...reading(99, NOW - 1000), limits: [{ used: 99, resets: NOW + 10000, minutes: 10080 }] };
  const tree = add(add(emptyTree(), '1', weekly), '2', reading(20, NOW));
  expect(allowanceFor(tree, null, 'agent-x')?.limits).toEqual([
    { used: 20, resets: NOW + 10000, minutes: 300, at: NOW },
    { used: 99, resets: NOW + 10000, minutes: 10080, at: NOW - 1000 },
  ]);
});

describe('native account readings shared by the bar and modal', () => {
  const usage = { input: 12, output: 0, since: NOW, weekReset: NOW + 10000, accountUsed: 90, observed: NOW, stopAt: null, stopped: false, enabled: true };

  it('keeps weekly and short limits with their own ages, choosing the newest weekly report', () => {
    const older = { ...reading(20, NOW - 1000), limits: [...reading(20, NOW - 1000).limits, { used: 10, resets: NOW + 10000, minutes: 10080 }] };
    const tree = add(emptyTree(), '1', older);
    expect(allowanceFor(tree, tree.workers['w-1'] ?? null, undefined, usage)?.limits).toEqual([
      { used: 20, resets: NOW + 10000, minutes: 300, at: NOW - 1000 },
      { used: 90, resets: NOW + 10000, minutes: 10080, at: NOW },
    ]);
    const newer = { ...older, limitsAt: NOW + 1000 };
    const fresh = add(emptyTree(), '1', newer);
    expect(allowanceFor(fresh, fresh.workers['w-1'] ?? null, undefined, usage)?.limits.find((limit) => limit.minutes === 10080)?.used).toBe(10);
  });

  it('does not invent readings, dates or API allowance', () => {
    for (const native of [{ ...usage, enabled: false }, { ...usage, accountUsed: null }, { ...usage, weekReset: null }]) {
      expect(allowanceFor(emptyTree(), null, undefined, native)).toBeUndefined();
    }
    expect(allowanceFor(emptyTree(), null, undefined, { ...usage, observed: null })?.limitsAt).toBeUndefined();
    const tree = add(emptyTree(), '1', { ...reading(20, NOW), billing: 'api' });
    expect(allowanceFor(tree, tree.workers['w-1'] ?? null, undefined, usage)).toBeUndefined();
  });
});

describe('the plan windows /status details lists', () => {
  const DAYS_LEFT = 3, DAY = 86_400_000;
  const fronts = [{ model: 'm1', selected: false }, { model: 'm1', selected: true }];
  const week = { status: 'allowed', utilization: 0.31, resetsAt: NOW + DAYS_LEFT * DAY, window: 'seven_day', at: NOW } as const;

  it('says each window with a share and a reset, in the usage card words, and none without one', () => {
    const lines = planWindowLines(fronts, (f) => (f.selected ? { heard: [week, { ...week, window: 'five_hour', resetsAt: null }] } : {}), NOW);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatch(/^plan · .+ · 31% used · Resets /u);
  });

  it('says nothing for a chat off a plan, or with no chat selected', () => {
    expect(planWindowLines(fronts, () => ({}), NOW)).toEqual([]);
    expect(planWindowLines([{ model: 'm1', selected: false }], () => ({ heard: [week] }), NOW)).toEqual([]);
  });
});
