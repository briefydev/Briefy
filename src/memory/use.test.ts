// Row 52, item 3: a fact is reconfirmed by being used, not by being typed again. On the owner's store not one of 61
// worker facts was ever reconfirmed (2026-10-03): a worker repeating a lesson reworded it, and the curator only renews
// an exact repeat. The brief now prints each fact's id, and the report says which ids the work stood on.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MEMORY } from '../core/budgets.js';
import type { Stamped } from '../core/events.js';
import { freshStore, recording } from '../harness/fixture.js';
import { emptyReport } from '../workers/report.js';
import { createCurator } from './curator.js';
import type { Store } from './store.js';
import { legacyMemory } from './fixture.js';

const DAY = 86_400_000;
const REPO = '/r';

const world = (store: Store = freshStore()): { readonly store: Store; readonly seen: readonly Stamped[]; readonly ingest: (r: Parameters<ReturnType<typeof createCurator>['ingest']>[1], taskId?: string) => void; readonly fact: (text: string, provenance: 'worker' | 'user', kind?: 'project' | 'rule') => number } => {
  const { bus, seen } = recording();
  const curator = createCurator(store, bus, REPO);
  const fact = (text: string, provenance: 'worker' | 'user', kind: 'project' | 'rule' = 'project'): number => {
    const kept = curator.propose({ text, kind, source: provenance === 'user' ? 'you' : 'task:1', provenance, confidence: 0.9 });
    if (!kept.ok) throw new Error(kept.error);
    return kept.value.id;
  };
  return { store, seen, ingest: (r, taskId = '7') => curator.ingest(taskId, r), fact };
};

const row = (store: Store, id: number): { readonly expiresAt: number | null; readonly confirmed: number } | null => {
  const m = store.memoryById(id);
  return m.ok && m.value !== null ? { expiresAt: m.value.expiresAt, confirmed: m.value.confirmed } : null;
};

afterEach(() => {
  vi.useRealTimers();
});

describe('a fact reconfirmed by use', () => {
  it('surfaces invalid legacy scope without confirming the cited instruction', async () => {
    const { store, id } = await legacyMemory({ text: 'carry the instruction into future tasks', kind: 'task', tags: ['goal:'], source: 'legacy' });
    const w = world(store);
    expect(() => { w.ingest(emptyReport({ facts_used: [id] })); }).toThrow(`m${String(id)}: invalid goal scope: goal:`);
    expect(row(w.store, id)?.confirmed).toBe(0);
    expect(w.seen.filter((e) => e.type === 'memory.duplicate')).toEqual([]);
  });

  it('renews and disputes goal facts only through a task stored in that goal and repo', () => {
    const w = world();
    const until = Date.now() + 100 * DAY;
    const goal = w.store.insertMemory({
      text: 'draw real sidebar frames for this goal', kind: 'task', tags: ['goal:g19'],
      source: 'tool:t27', provenance: 'worker', expiresAt: until,
    });
    if (!goal.ok) throw goal.error;
    const broad = w.fact('project reports include a concise verification receipt', 'user');
    for (const [id, goalId, repo] of [
      ['scope-other', 'g77', REPO],
      ['scope-alone', null, REPO],
      ['scope-wrong-repo', 'g19', '/other'],
      ['scope-own', 'g19', REPO],
    ] as const) {
      const filed = w.store.ensureTask(id, 'check the implementation', 'implement');
      if (!filed.ok) throw filed.error;
      const updated = w.store.updateTask(id, { goalId, repo });
      if (!updated.ok) throw updated.error;
      w.ingest(emptyReport({ facts_used: [goal.value, broad] }), id);
      if (id !== 'scope-own') {
        w.ingest(emptyReport({ facts_wrong: [{ id: goal.value, why: 'not needed for this task' }] }), id);
        expect(row(w.store, goal.value)).toEqual({ confirmed: 0, expiresAt: until });
      }
    }
    expect(row(w.store, broad)?.confirmed).toBe(4);
    expect(row(w.store, goal.value)?.confirmed).toBe(1);
    expect(w.seen.filter((e) => e.type === 'memory.disputed')).toEqual([]);
    w.ingest(emptyReport({ facts_wrong: [{ id: goal.value, why: 'the requirement has changed' }] }), 'scope-own');
    expect(row(w.store, goal.value)?.expiresAt).toBeLessThanOrEqual(Date.now() + DAY);
    expect(w.seen.flatMap((e) => (e.type === 'memory.disputed' ? [e.id] : []))).toEqual([goal.value]);
  });

  it('lives on from the day a passing task used it, and the use is counted', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const w = world();
    const lesson = w.fact('the test runner needs node 24 on PATH', 'worker');
    const said = w.fact('the API speaks JSON over a unix socket', 'user');
    const born = row(w.store, lesson)?.expiresAt ?? 0;
    vi.setSystemTime(Date.now() + 10 * DAY);
    w.ingest(emptyReport({ facts_used: [lesson, said] }));
    expect(row(w.store, lesson)).toEqual({ expiresAt: Date.now() + MEMORY.workerTtlMs, confirmed: 1 });
    expect(row(w.store, lesson)?.expiresAt).toBeGreaterThan(born);
    // A person's fact never expired; its use is still counted.
    expect(row(w.store, said)).toEqual({ expiresAt: null, confirmed: 1 });
    // Said the way every reconfirmation is: quiet in the room, on the ledger.
    expect(w.seen.flatMap((e) => (e.type === 'memory.duplicate' ? [[e.id, e.source]] : []))).toEqual([[lesson, 'task:7'], [said, 'task:7']]);
  });

  it('a fact found wrong: a worker’s lapses within a day, a person’s stands and is only said', () => {
    const w = world();
    const lesson = w.fact('vite builds without approving the esbuild install script', 'worker');
    const said = w.fact('the API speaks JSON over a unix socket', 'user');
    w.ingest(emptyReport({ facts_wrong: [{ id: lesson, why: 'vite build failed until esbuild was approved' }, { id: said, why: 'it speaks msgpack now' }] }));
    expect(row(w.store, lesson)?.expiresAt).toBeLessThanOrEqual(Date.now() + DAY);
    expect(row(w.store, lesson)?.confirmed).toBe(0);
    expect(row(w.store, said)).toEqual({ expiresAt: null, confirmed: 0 });
    const disputed = w.seen.flatMap((e) => (e.type === 'memory.disputed' ? [{ id: e.id, why: e.why, held: e.until === null }] : []));
    expect(disputed).toEqual([
      { id: lesson, why: 'vite build failed until esbuild was approved', held: false },
      { id: said, why: 'it speaks msgpack now', held: true },
    ]);
  });

  it('a fact said both used and wrong is taken as wrong, never renewed', () => {
    const w = world();
    const lesson = w.fact('the test runner needs node 24 on PATH', 'worker');
    w.ingest(emptyReport({ facts_used: [lesson], facts_wrong: [{ id: lesson, why: 'node 22 runs it' }] }));
    expect(row(w.store, lesson)?.confirmed).toBe(0);
    expect(row(w.store, lesson)?.expiresAt).toBeLessThanOrEqual(Date.now() + DAY);
  });

  it('touches nothing a brief could not have shown: a rule, another repo’s fact, a lapsed one, an id nobody holds', () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const w = world();
    const born = Date.now();
    const rule = w.fact('never push to main', 'user', 'rule');
    const elsewhere = w.store.insertMemory({ text: 'the cache lives in redis', kind: 'project', provenance: 'worker', expiresAt: born + 100 * DAY, repo: '/other' });
    const lapsing = w.fact('the docs build with mkdocs', 'worker');
    vi.setSystemTime(born + MEMORY.workerTtlMs + 1);
    const other = elsewhere.ok ? elsewhere.value : 0;
    w.ingest(emptyReport({ facts_used: [rule, other, lapsing, 999], facts_wrong: [{ id: other, why: 'x' }, { id: rule, why: 'y' }] }));
    expect([row(w.store, rule)?.confirmed, row(w.store, other)?.confirmed, row(w.store, lapsing)?.confirmed]).toEqual([0, 0, 0]);
    expect(row(w.store, other)?.expiresAt).toBe(born + 100 * DAY);
    expect(w.seen.filter((e) => e.type === 'memory.duplicate' || e.type === 'memory.disputed')).toEqual([]);
  });
});
