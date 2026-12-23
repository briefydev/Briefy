import { describe, expect, it } from 'vitest';
import { openedAt } from '../workers/fixture.js';
import { FLOWS_PER_SITE, goalKey, type FlowInput, type FlowRow } from './store-flows.js';
import type { Store } from './store.js';

const opened = (): Promise<Store> => openedAt('flows.sqlite');

const flow = (goal: string, steps = '[{"step":"wait","signal":"idle"}]'): FlowInput => ({ hands: 'browser', origin: 'https://app.example', goalKey: goalKey(goal), goal, start: 'https://app.example/list', steps, fingerprint: '[null]', requests: '[]' });

describe('flows on disk (T8)', () => {
  it('normalises a goal to its key: case, spaces and the end punctuation, never the words', () => {
    expect(goalKey('Add  milk to the list.')).toBe('add milk to the list');
    expect(goalKey('  Add "Milk"!  ')).toBe('add "milk"');
    expect(goalKey('is it saved?')).toBe('is it saved');
  });

  /** The live row for the one goal, or null. */
  const live = (s: Store): FlowRow | null => {
    const row = s.flowOf('browser', 'https://app.example', 'add milk');
    return row.ok ? row.value : null;
  };

  it('keeps a flow, finds it by its key, and counts its runs', async () => {
    const s = await opened();
    expect(s.keepFlow(flow('Add milk'), 1000)).toEqual({ ok: true, value: 1 });
    expect(live(s)).toEqual(expect.objectContaining({ id: 1, okRuns: 1, lastOk: 1000, module: null, supersededBy: null }));
    expect(s.flowRan(1, 2000).ok).toBe(true);
    expect(s.setFlowModule(1, 'app.example.ts').ok).toBe(true);
    expect(live(s)).toEqual(expect.objectContaining({ okRuns: 2, lastOk: 2000, module: 'app.example.ts' }));
    // A row that never said whether its goal pays reads as unknown, apart from a no.
    const said = [live(s)?.pays];
    for (const pays of [false, true]) {
      s.keepFlow({ ...flow('Add milk'), pays }, 3000);
      said.push(live(s)?.pays);
    }
    expect(said).toEqual([null, false, true]);
    s.close();
  });

  it('supersedes a flow in place when its goal is kept again — the module carried over — and keeps other goals and hands apart', async () => {
    const s = await opened();
    s.keepFlow(flow('add milk'), 1000);
    s.setFlowModule(1, 'app.example.ts');
    // Healed: the new row is the flow now, the old one says who replaced it, and the module comes along.
    expect(s.keepFlow(flow('add milk', '[{"step":"click","role":"button","name":"Add"}]'), 3000)).toEqual({ ok: true, value: 2 });
    expect(live(s)).toEqual(expect.objectContaining({ id: 2, module: 'app.example.ts', steps: '[{"step":"click","role":"button","name":"Add"}]' }));
    const all = s.flowsOf('browser', 'https://app.example');
    expect(all.ok && all.value.map((f) => f.id)).toEqual([2]);
    // Another goal, another hands: their own rows.
    s.keepFlow({ ...flow('open settings'), hands: 'device', origin: 'com.app' }, 4000);
    const mine = s.flowsOf('browser', 'https://app.example');
    expect(mine.ok && mine.value.length).toBe(1);
    expect(s.flowOf('browser', 'https://app.example', 'open settings')).toEqual({ ok: true, value: null });
    s.close();
  });

  it('lists one goal\'s live flow on every site, oldest first — the same hands only, never a superseded row (T9)', async () => {
    const s = await opened();
    s.keepFlow(flow('add milk'), 1000);
    s.keepFlow({ ...flow('Add milk.'), origin: 'https://other.example' }, 2000);
    s.keepFlow({ ...flow('add milk'), hands: 'device', origin: 'com.app' }, 3000);
    s.keepFlow(flow('add milk', '[{"step":"click","role":"button","name":"Add"}]'), 4000);
    const rows = s.flowsOfGoal('browser', 'add milk');
    expect(rows.ok && rows.value.map((f) => [f.id, f.origin])).toEqual([[2, 'https://other.example'], [4, 'https://app.example']]);
    expect(s.flowsOfGoal('browser', 'open settings')).toEqual({ ok: true, value: [] });
    s.close();
  });

  it('retires a flow that stopped: nothing replaces it, and its goal plans afresh', async () => {
    const s = await opened();
    s.keepFlow(flow('add milk'), 1000);
    expect(s.retireFlow(1).ok).toBe(true);
    expect(s.flowOf('browser', 'https://app.example', 'add milk')).toEqual({ ok: true, value: null });
    // Kept again after: a new row, the retired one left as it is.
    expect(s.keepFlow(flow('add milk'), 2000)).toEqual({ ok: true, value: 2 });
    const now = s.flowOf('browser', 'https://app.example', 'add milk');
    expect(now.ok && now.value?.id).toBe(2);
    s.close();
  });

  it('keeps FLOWS_PER_SITE live flows a site at most: past it, the one run to done least lately is retired (2026-09-24)', async () => {
    const s = await opened();
    for (let i = 0; i < FLOWS_PER_SITE; i += 1) s.keepFlow(flow(`goal ${String(i)}`), 1000 + i);
    s.flowRan(1, 99_999);
    s.keepFlow(flow('one more'), 100_000);
    const rows = s.flowsOf('browser', 'https://app.example');
    expect(rows.ok && rows.value.length).toBe(FLOWS_PER_SITE);
    const goals = rows.ok ? rows.value.map((r) => r.goal) : [];
    expect(goals).toContain('goal 0');
    expect(goals).toContain('one more');
    expect(goals).not.toContain('goal 1');
    s.close();
  });
});
