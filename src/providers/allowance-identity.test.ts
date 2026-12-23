import { expect, it } from 'vitest';
import { frontAllowance } from './index.js';
import { planHeard } from './plan-limits.js';

it('shares allowance only for fronts using the corresponding default plan connection', () => {
  expect(frontAllowance({ id: 'claude-session:model', quota: 'plan' })).toEqual({ allowanceAdapter: 'claude-code' });
  expect(frontAllowance({ id: 'claude-binary:cli', quota: 'plan' })).toEqual({ allowanceAdapter: 'claude-code' });
  expect(frontAllowance({ id: 'codex-thread:model', quota: 'plan' })).toEqual({ allowanceAdapter: 'codex' });
  expect(frontAllowance({ id: 'claude-session:model', quota: 'api' })).toEqual({});
  expect(frontAllowance({ id: 'other:model', quota: 'plan' })).toEqual({});
  expect(frontAllowance({ id: 'ollama:model', quota: 'local' })).toEqual({});
});

it('gives a client that connects later what the chat’s own CLI last said of each window, and no one else’s word', () => {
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
