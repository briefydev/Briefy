import { expect, it } from 'vitest';
import { frontAllowance } from './index.js';
import { planHeard, planTold } from './plan-limits.js';

it('shares allowance only for fronts using the corresponding default plan connection', () => {
  expect(frontAllowance({ id: 'claude-session:model', quota: 'plan' })).toEqual({ allowanceAdapter: 'claude-code' });
  expect(frontAllowance({ id: 'claude-binary:cli', quota: 'plan' })).toEqual({ allowanceAdapter: 'claude-code' });
  expect(frontAllowance({ id: 'codex-thread:model', quota: 'plan' })).toEqual({ allowanceAdapter: 'codex' });
  expect(frontAllowance({ id: 'claude-session:model', quota: 'api' })).toEqual({});
  expect(frontAllowance({ id: 'other:model', quota: 'plan' })).toEqual({});
  expect(frontAllowance({ id: 'ollama:model', quota: 'local' })).toEqual({});
});

it('gives a client that connects later what the chat’s own CLI last said of each window, and no key’s or room’s word', () => {
  const limit = { adapter: 'claude-code', utilization: null, resetsAt: null } as const;
  const heard = (): readonly unknown[] => frontAllowance({ id: 'claude-session:model', quota: 'plan' }).heard?.map((h) => [h.window, h.status]) ?? [];
  planHeard({ ...limit, status: 'rejected', window: 'api usage limit' });
  expect(heard()).toEqual([]);
  planHeard({ ...limit, status: 'allowed', window: 'five_hour', chat: true });
  planHeard({ ...limit, status: 'allowed', window: 'seven_day', chat: true });
  planHeard({ ...limit, status: 'allowed_warning', window: 'five_hour', chat: true });
  expect(heard()).toEqual([['five_hour', 'allowed_warning'], ['seven_day', 'allowed']]);
  expect(frontAllowance({ id: 'claude-binary:cli', quota: 'plan' }).heard?.map((h) => h.window)).toEqual(['five_hour', 'seven_day']);
  expect(frontAllowance({ id: 'codex-thread:model', quota: 'plan' }).heard).toBeUndefined();
});

it('gives a client that connects later a worker’s newer word on the same plan', () => {
  const resetsAt = Date.now() + 3_600_000;
  const week = (): readonly (number | null)[] => frontAllowance({ id: 'claude-session:model', quota: 'plan' }).heard?.filter((h) => h.window === 'seven_day').map((h) => h.utilization) ?? [];
  const limit = { adapter: 'claude-code', status: 'allowed_warning', resetsAt, window: 'seven_day' } as const;
  planHeard({ ...limit, utilization: 0.86, chat: true });
  expect(week()).toEqual([0.86]);
  planTold({ ...limit, utilization: 0.91 }, Date.now());
  expect(week()).toEqual([0.91]);
  planTold({ ...limit, adapter: 'claude-code-key', utilization: 0.2 }, Date.now());
  expect(week()).toEqual([0.91]);
  // A chat on the other CLI's plan gets what that CLI's workers heard, and nothing of this one.
  planTold({ ...limit, adapter: 'codex', utilization: 0.4 }, Date.now());
  expect(frontAllowance({ id: 'codex-thread:model', quota: 'plan' }).heard?.map((h) => h.utilization)).toEqual([0.4]);
  expect(week()).toEqual([0.91]);
});
