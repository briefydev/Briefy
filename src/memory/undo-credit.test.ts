// Step 1 of the learning plan (2026-10-06): credit settles at the real outcome. A task's merge undone takes back what
// it decided and disputes the facts it renewed — given at `task.done`, on an outcome that did not hold.
import { describe, expect, it } from 'vitest';
import type { Stamped } from '../core/events.js';
import { freshStore, keptFact, recording } from '../harness/fixture.js';
import { creditUndone, tookBack } from './undo-credit.js';
import type { Store } from './store.js';

const DAY = 86_400_000;
const REPO = '/r';

const keep = keptFact;
const renewed = (id: number, source: string, seq: number): Stamped => ({ type: 'memory.duplicate', id, text: '', source, seq, at: Date.now(), repo: '' });
const memo = (store: Store, id: number): { readonly expiresAt: number | null } | null => {
  const m = store.memoryById(id);
  return m.ok && m.value !== null ? { expiresAt: m.value.expiresAt } : null;
};

describe('a merge undone settles the task’s credit', () => {
  it('takes back its decisions, keeps its lessons, and disputes the facts it renewed — no one else’s', () => {
    const store = freshStore();
    const { bus, seen } = recording();
    const decided = keep(store, 'unknown codes are skipped', { kind: 'decision', source: 'task:7', provenance: 'worker' });
    const lesson = keep(store, 'tmpdir is a symlink on macOS', { kind: 'project', source: 'task:7', provenance: 'worker' });
    const leaned = keep(store, 'the cart total is in cents', { kind: 'project', source: 'task:3', provenance: 'worker' });
    const yours = keep(store, 'the API speaks JSON', { kind: 'project', source: 'you', provenance: 'user' });
    const other = keep(store, 'tests run on node 24', { kind: 'project', source: 'task:4', provenance: 'worker' });
    for (const e of [renewed(leaned, 'task:7', 1), renewed(yours, 'task:7', 2), renewed(other, 'task:8', 3), renewed(leaned, 'task:7', 4)]) store.appendEvent(e);
    const now = Date.now();
    expect(creditUndone(store, bus, '7', { repo: REPO, now })).toEqual({ forgot: 1, back: 0, disputed: 2 });
    expect(memo(store, decided)).toBeNull();
    expect(memo(store, lesson)).not.toBeNull();
    // A worker's fact it leaned on keeps a day; a person's stands, and is said; another task's renewal is not touched.
    expect(memo(store, leaned)?.expiresAt).toBeLessThanOrEqual(now + DAY);
    expect(memo(store, yours)).toEqual({ expiresAt: null });
    expect(memo(store, other)?.expiresAt).toBeGreaterThan(now + DAY);
    expect(seen.flatMap((e) => (e.type === 'memory.disputed' ? [[e.id, e.why]] : []))).toEqual([
      [leaned, "#7's merge was undone"],
      [yours, "#7's merge was undone"],
    ]);
  });

  it('says what it took back, and nothing where there was nothing', () => {
    expect(tookBack({ forgot: 1, back: 0, disputed: 2 })).toBe(' · took back 1 decision it made · disputed 2 facts it renewed');
    expect(tookBack({ forgot: 0, back: 0, disputed: 0 })).toBe('');
  });
});
