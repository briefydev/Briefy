import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tempDir } from '../workers/fixture.js';
import { openStore, type Store } from './store.js';
import { forRepo } from './store-repo.js';

const opened = (path: string): Store => {
  const s = openStore(path);
  if (!s.ok) throw new Error(s.error.message);
  return s.value;
};

const kept = (store: Store, text: string): number => {
  const id = store.insertMemory({ text, kind: 'rule', source: 't' });
  if (!id.ok) throw new Error(id.error.message);
  return id.value;
};

describe('goal applicability in storage', () => {
  it('filters before recall limits, retains raw inspection and refuses unusable scope changes', () => {
    const store = opened(':memory:');
    try {
      const broad = kept(store, 'checksum');
      const own = store.insertMemory({ text: 'checksum checksum checksum', kind: 'rule', tags: ['goal:g19'], repo: '/r' });
      const foreign = store.insertMemory({ text: 'checksum', kind: 'rule', tags: ['goal:g77'], repo: '/r' });
      if (!own.ok) throw own.error;
      if (!foreign.ok) throw foreign.error;
      const ids = (result: ReturnType<Store['recall']>): readonly number[] => {
        if (!result.ok) throw result.error;
        return result.value.map((m) => m.id);
      };
      expect(ids(store.recall('checksum', 5, '/r')).toSorted((a, b) => a - b)).toEqual([broad, own.value, foreign.value]);
      expect(ids(store.recall('checksum', 5)).toSorted((a, b) => a - b)).toEqual([broad, own.value, foreign.value]);
      expect(ids(store.recall('checksum', 5, '/other'))).toEqual([broad]);
      expect(ids(store.recall('checksum', 1, '/r', { goalId: null }))).toEqual([broad]);
      expect(ids(store.recall('checksum', 5, '/r', { goalId: 'g19' })).toSorted((a, b) => a - b)).toEqual([broad, own.value]);
      expect(ids(store.recall('checksum', 1, '/r', { goalId: 'g19', exact: true }))).toEqual([own.value]);
      expect(ids(store.recall('checksum', 5, '/other', { goalId: 'g19' }))).toEqual([broad]);
      const view = forRepo(store, '/r');
      expect(ids(view.byKind('rule'))).toEqual([broad, own.value, foreign.value]);
      expect(ids(view.byKind('rule', undefined, null))).toEqual([broad]);
      expect(ids(view.byKind('rule', undefined, 'g19'))).toEqual([broad, own.value]);
      expect(store.insertMemory({ text: 'bad', kind: 'task', tags: ['goal:'] })).toMatchObject({ ok: false, error: { message: 'invalid goal scope: goal:' } });
      expect(store.recall('', 1, '/r', { goalId: 'not-a-goal' })).toMatchObject({ ok: false, error: { message: 'invalid goal scope: goal:not-a-goal' } });
      expect(store.setTags(own.value, [])).toMatchObject({ ok: false, error: { message: `m${String(own.value)}: tags cannot change goal applicability; replace the memory explicitly` } });
      expect(store.setTags(own.value, ['goal:g19', 'checked'])).toEqual({ ok: true, value: undefined });
      expect(store.memoryById(own.value)).toMatchObject({ ok: true, value: { tags: ['goal:g19', 'checked'], repo: '/r' } });
      expect(store.recall('absent', 1, '/r', { goalId: 'g19' })).toEqual({ ok: true, value: [] });
    } finally { store.close(); }
    expect(store.recall('checksum', 1)).toMatchObject({ ok: false, error: { message: 'database is not open' } });
  });
});

// S48, 2026-10-15: rule #621 was forgotten at 15:13 and a new memory was #621 at 16:33; on 10-16 a new rule was #679
// fourteen seconds after #679 was forgotten. FTS5 hands out max(rowid)+1, so the newest fact's id went to the next.
describe('memory ids', () => {
  it('never gives a forgotten newest id to the next memory, so forgetting it again cannot reach the new one', () => {
    const store = opened(':memory:');
    kept(store, 'never push to main');
    const newest = kept(store, 'never run the evals by hand');
    expect(store.deleteMemory(newest).ok).toBe(true);
    const next = kept(store, 'always cite the rule');
    expect(next).toBeGreaterThan(newest);
    store.setRatchet(next, 'judge', [{ at: 1, from: 'always cite the rule' }]);
    // A card or a `/forget` still naming the old id finds nothing, and takes nothing with it.
    expect(store.memoryById(newest)).toEqual({ ok: true, value: null });
    expect(store.deleteMemory(newest).ok).toBe(true);
    expect(store.deleteMemory(newest).ok).toBe(true);
    const still = store.memoryById(next);
    expect(still.ok && still.value?.text).toBe('always cite the rule');
    const ratchet = store.ratchetOf(next);
    expect(ratchet.ok && ratchet.value?.target).toBe('judge');
    store.close();
  });

  it('keeps the mark through a close and a reopen, after the highest memory was forgotten', async () => {
    const path = join(await tempDir(), 'store.sqlite');
    const first = opened(path);
    kept(first, 'one');
    kept(first, 'two');
    const highest = kept(first, 'three');
    first.deleteMemory(highest);
    first.close();

    const second = opened(path);
    const after = kept(second, 'four');
    expect(after).toBe(highest + 1);
    // Every fact gone, then a reopen: the mark is the store's own, not a reading of the rows that are left.
    const rows = second.byKind('rule');
    for (const m of rows.ok ? rows.value : []) second.deleteMemory(m.id);
    expect(second.byKind('rule')).toEqual({ ok: true, value: [] });
    second.close();

    const third = opened(path);
    expect(kept(third, 'five')).toBe(after + 1);
    const hit = third.recall('five', 5);
    expect(hit.ok && hit.value.map((m) => m.id)).toEqual([after + 1]);
    third.close();
  });
});

// Scale step 1: `status` compiled the card, the queue read the rules and the settings read them again — each a scan of
// the facts table, on every call. A kind's list is kept until something could have changed it.
describe('what a kind holds, kept', () => {
  const live = (store: Store, kind: 'rule' | 'project' = 'rule', repo?: string): readonly string[] => {
    const rows = store.byKind(kind, repo);
    if (!rows.ok) throw new Error(rows.error.message);
    return rows.value.map((m) => m.text);
  };

  it('is read once while nothing moves, and again after a write here, a write by another process, an expiry or a move', async () => {
    const path = join(await tempDir(), 'briefy.sqlite');
    const store = opened(path);
    const other = opened(path);
    try {
      kept(store, 'never push to main');
      // The same list, not one read again: the kept one is handed back.
      const [first, again] = [store.byKind('rule'), store.byKind('rule')];
      expect(first.ok && again.ok && first.value === again.value).toBe(true);
      kept(store, 'never run the evals by hand');
      expect(live(store)).toEqual(['never push to main', 'never run the evals by hand']);
      // Another process's write: SQLite's data_version moves, so this one reads again.
      kept(other, 'always cite the rule');
      expect(live(store)).toHaveLength(3);
      // A fact that expires leaves the list once its time comes, with nothing written.
      vi.useFakeTimers({ toFake: ['Date'] });
      const soon = store.insertMemory({ text: 'the demo is on port 3000', kind: 'project', source: 't', expiresAt: Date.now() + 60_000 });
      expect(soon.ok && live(store, 'project')).toEqual(['the demo is on port 3000']);
      vi.setSystemTime(Date.now() + 60_000);
      expect(live(store, 'project')).toEqual([]);
      // A repo's facts moved to another path move with their kept lists.
      expect(store.insertMemory({ text: 'the api lives in src/api', kind: 'project', source: 't', repo: '/a' }).ok).toBe(true);
      expect([live(store, 'project', '/a'), live(store, 'project', '/b')]).toEqual([['the api lives in src/api'], []]);
      expect(store.rekeyRepo('/a', '/b').ok).toBe(true);
      expect([live(store, 'project', '/a'), live(store, 'project', '/b')]).toEqual([[], ['the api lives in src/api']]);
    } finally {
      vi.useRealTimers();
      other.close();
      store.close();
    }
  });
});
