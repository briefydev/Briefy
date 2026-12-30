// What Briefy billed each of your keys this month (task row 125): its chat's calls and its workers', since the 1st — the
// vendor's CLI on it too (task row 126).
import { describe, expect, it } from 'vitest';
import { ok } from '../core/result.js';
import type { UsageRow } from '../memory/store.js';
import { KEYS } from '../providers/keys.js';
import { withSpend } from './key-spend.js';

const [FIRST, SECOND] = KEYS;
const NOW = new Date(2026, 9, 10, 12, 0).getTime();
const LAST_MONTH = new Date(2026, 8, 28, 12, 0).getTime();

const row = (o: Partial<UsageRow>): UsageRow => ({ at: NOW, taskId: null, workerId: '', path: 'worker', role: '', input: 0, output: 0, cacheRead: 0, cacheWrite: 0, costUsd: 0, model: '', toolCalls: null, ...o });

describe('a key’s spend this month', () => {
  it('counts the plan’s own CLI on the key for a leg admitted as work on a key, and not on the plan', () => {
    if (SECOND === undefined) throw new Error('two keys');
    const workerId = `${SECOND.plan.adapter}-2`, rows = [row({ workerId, costUsd: 1.25, claimed: true }), row({ workerId, costUsd: 4 })];
    const [key] = withSpend([{ vendor: SECOND.vendor, name: SECOND.name, state: 'on', source: 'sealed' }], { usage: () => ok(rows) }, NOW);
    expect(key?.spentUsd).toBe(1.25);
  });

  it('counts its chat’s calls and browser goals and its workers’ since the 1st, and nothing else', () => {
    if (FIRST === undefined || SECOND === undefined) throw new Error('two keys');
    const rows = [
      row({ path: `${FIRST.family}:model-a`, costUsd: 1.5 }),
      row({ workerId: `${FIRST.worker}-7`, costUsd: 2 }),
      row({ workerId: `${FIRST.cli ?? ''}-3`, costUsd: 0.25 }),
      row({ workerId: `${FIRST.cli ?? ''}-4`, path: 'chat-browse:t1', costUsd: 0.5 }),
      row({ workerId: `${FIRST.plan.adapter}-1`, path: 'chat-browse:t2', costUsd: 5 }),
      row({ workerId: 'other-1', costUsd: 3 }),
      row({ path: `${FIRST.family}:model-a`, costUsd: 9, at: LAST_MONTH }),
    ];
    const store = { usage: (f: { readonly since?: number }) => ok(rows.filter((r) => r.at >= (f.since ?? 0))) };
    const keys = [
      { vendor: FIRST.vendor, name: FIRST.name, state: 'on' as const, source: 'sealed' as const },
      { vendor: SECOND.vendor, name: SECOND.name, state: 'none' as const, source: '' as const },
    ];
    const [first, second] = withSpend(keys, store, NOW);
    expect(first?.spentUsd).toBe(4.25);
    expect(second?.spentUsd).toBeUndefined();
  });
});
