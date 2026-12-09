import { expect, it } from 'vitest';
import { frontAllowance } from './index.js';

it('shares allowance only for fronts using the corresponding default plan connection', () => {
  expect(frontAllowance({ id: 'claude-session:model', quota: 'plan' })).toEqual({ allowanceAdapter: 'claude-code' });
  expect(frontAllowance({ id: 'codex-thread:model', quota: 'plan' })).toEqual({ allowanceAdapter: 'codex' });
  expect(frontAllowance({ id: 'claude-session:model', quota: 'api' })).toEqual({});
  expect(frontAllowance({ id: 'other:model', quota: 'plan' })).toEqual({});
  expect(frontAllowance({ id: 'ollama:model', quota: 'local' })).toEqual({});
});
