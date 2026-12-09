// A goal is not done while a task's review is still out (play-test, 2026-09-30): g1 read `done — merge it`, and
// the fix its last review filed came after, onto a goal that had already reported.
import { describe, expect, it, vi } from 'vitest';
import { sleep } from '../core/time.js';
import { bootHarness, goalRunnerOn, reportDone } from './fixture.js';

const WAIT = { timeout: 15_000 } as const;
const ONE = '{"tasks":[{"line":"add the login route","depends_on":[]}]}';
const SETTLE_MS = 300;

describe('a goal waits for its tasks’ reviews', () => {
  it('reports only once the review has let go of its last task', async () => {
    const h = bootHarness();
    const out = new Set<string>(['1']);
    const { started, goals } = goalRunnerOn(h, { plan: ONE, answer: 'y', reviewing: (id) => out.has(id) });
    goals.plan('add the login route');
    await vi.waitFor(() => {
      expect(started).toHaveLength(1);
    }, WAIT);
    reportDone(h, '1');
    await sleep(SETTLE_MS);
    expect(h.seen.some((e) => e.type === 'goal.done')).toBe(false);
    out.delete('1');
    goals.reviewed('1');
    await vi.waitFor(() => {
      expect(h.seen.some((e) => e.type === 'goal.done')).toBe(true);
    }, WAIT);
    goals.stop();
  });
});
