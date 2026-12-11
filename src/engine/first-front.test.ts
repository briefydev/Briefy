// The first run with a plan sign-in (owner, 2026-10-01): no picker, the ticked row kept and said once. What
// still asks: a default on an api key or on this machine, and a list already chosen is left alone.
import { describe, expect, it } from 'vitest';
import { keepSignedIn } from './picks.js';
import { frontList } from '../evals/frame-fixture.js';
import { ok } from '../core/result.js';
import type { FrontListResult } from '../core/rpc.js';

const fresh = (quota: 'plan' | 'api' | 'local'): FrontListResult => {
  const list = frontList({ worker: 'v:small', by: 'follows the model you chose', chosen: false });
  return { ...list, fronts: list.fronts.map((f) => (f.selected ? { ...f, quota } : f)) };
};

const client = (): { readonly calls: unknown[][]; readonly call: (method: string, params?: unknown) => Promise<ReturnType<typeof ok<string>>> } => {
  const calls: unknown[][] = [];
  return { calls, call: (method, params) => (calls.push([method, params]), Promise.resolve(ok('small answers you'))) };
};

describe('the first run keeps a signed-in default', () => {
  it('selects the ticked plan row, marks the list chosen and names it with the way to change', async () => {
    const c = client();
    const kept = await keepSignedIn(c, fresh('plan'));
    expect(c.calls).toEqual([['front.select', { id: 'v:small' }]]);
    expect(kept.list?.chosen).toBe(true);
    expect(kept.note).toBe('on small via your plan sign-in · /model to change');
  });

  // Outside test, 2026-12-11: a CLI its own status calls signed out was kept unasked and said ready; the picker shows it so.
  it('asks when the ticked plan row is signed out by its own CLI', async () => {
    const c = client();
    const plan = fresh('plan');
    const list = { ...plan, fronts: plan.fronts.map((f) => (f.selected ? { ...f, login: { signedIn: false, billing: null, plan: null } } : f)) };
    expect(await keepSignedIn(c, list)).toEqual({ list, note: null });
    expect(c.calls).toEqual([]);
  });

  it('asks as before when the default is an api key or local, or the list is already chosen', async () => {
    for (const list of [fresh('api'), fresh('local'), frontList(), null]) {
      const c = client();
      const kept = await keepSignedIn(c, list);
      expect(c.calls).toEqual([]);
      expect(kept).toEqual({ list, note: null });
    }
  });
});
