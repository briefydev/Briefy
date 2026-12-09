// Shared ownership and task setup for durable retry regressions.
import { expect, vi } from 'vitest';
import type { Stamped } from '../core/events.js';
import { ok, type Result } from '../core/result.js';
import type { Mode } from '../core/intent.js';
import type { Store } from '../memory/store.js';
import { withTaskOwner } from '../memory/task-owner.js';
import * as checks from './checks.js';
import { bootHarness, type TestHarness } from './fixture.js';
import * as legs from './legs.js';
import { loadedRefusals } from './retry-limits.js';

export const completedOwner = (work: () => void | Promise<void>): (() => Promise<Result<void, string>>) => async () => {
  await work();
  return ok(undefined);
};

export const withRetryOwner = (store: Store, taskId: string, work: (state: ReturnType<typeof loadedRefusals>) => void | Promise<void>): Promise<Result<void, string>> =>
  withTaskOwner(store, taskId, completedOwner(() => work(loadedRefusals({ store }, taskId))));

/** A leg's brief and its base stood in, with no checks of the repo's to run. */
export const standInLeg = (brief: string): void => {
  vi.spyOn(legs, 'briefFor').mockResolvedValue(brief);
  vi.spyOn(checks, 'taskChecks').mockResolvedValue(ok({ ref: '', checks: [] }));
  vi.spyOn(checks, 'taskDiffBase').mockResolvedValue(ok('base'));
};
export const withRetryTask = async (line: string, mode: Mode, work: (h: TestHarness) => Promise<void>): Promise<void> => {
  const h = bootHarness();
  expect(h.store.ensureTask('1', line, mode).ok).toBe(true);
  try { await work(h); } finally { h.store.close(); }
};

export const expectNoTaskFailures = (seen: readonly Stamped[]): void => {
  expect(seen.filter((event) => event.type === 'task.failed')).toEqual([]);
};
