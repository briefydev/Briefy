// Step 2 of the learning plan (2026-10-06): a worker's lesson lives by what it was useful for. Handed to five or more
// tasks that ended, it expires when fewer than half of them merged and stayed merged; a fact you wrote never does.
import { describe, expect, it } from 'vitest';
import { freshStore, keptFact, recording } from '../harness/fixture.js';
import { pruneLessons } from './lesson-prune.js';
import type { Store } from './store.js';

const fact = (store: Store, text: string, provenance: 'worker' | 'user'): number => keptFact(store, text, { kind: 'project', source: provenance === 'user' ? 'you' : 'task:1', provenance });

/** A task handed `lessons` at its compile, ended as `end` says: merged, merged then undone, failed, or still done. */
const task = (store: Store, lessons: readonly number[], end: 'merged' | 'undone' | 'failed' | 'done', seq: number): void => {
  const filed = store.addTask('a task', 'implement');
  if (!filed.ok) throw new Error(filed.error.message);
  const id = filed.value;
  store.appendEvent({ type: 'task.compiled', taskId: id, acceptance: 1, assumed: 0, asked: 0, size: 'small', lessons: [...lessons], seq, at: Date.now(), repo: '' });
  store.updateTask(id, { state: end === 'failed' ? 'failed' : end === 'done' || end === 'undone' ? 'done' : 'merged' });
  if (end === 'undone') store.appendEvent({ type: 'task.reverted', taskId: id, branch: 'b', summary: 's', seq: seq + 1000, at: Date.now(), repo: '' });
};

const expiry = (store: Store, id: number): number | null | undefined => {
  const m = store.memoryById(id);
  return m.ok ? m.value?.expiresAt : undefined;
};

describe('a lesson weighed by what it was useful for', () => {
  it('expires one handed to five ended tasks of which fewer than half merged and stayed merged, and says why', () => {
    const store = freshStore();
    const { bus, seen } = recording();
    const misled = fact(store, 'run the tests with --no-cache', 'worker');
    const ends = ['merged', 'merged', 'undone', 'failed', 'failed'] as const;
    ends.forEach((end, i) => { task(store, [misled], end, i + 1); });
    const now = Date.now();
    expect(pruneLessons(store, bus, now)).toBe(1);
    expect(expiry(store, misled)).toBe(now);
    expect(seen.flatMap((e) => (e.type === 'memory.disputed' ? [e.why] : []))).toEqual(['merged and stayed merged in 2 of the 5 tasks it was handed to']);
  });

  it('keeps one that half its ended tasks merged with, one not tried five times, and does not count tasks still at work', () => {
    const store = freshStore();
    const { bus } = recording();
    const half = fact(store, 'the build needs node 24', 'worker');
    const young = fact(store, 'vite needs esbuild approved', 'worker');
    (['merged', 'merged', 'merged', 'failed', 'failed', 'failed'] as const).forEach((end, i) => { task(store, [half], end, i + 1); });
    (['failed', 'failed', 'failed', 'failed', 'done', 'done'] as const).forEach((end, i) => { task(store, [young], end, i + 20); });
    expect(pruneLessons(store, bus, Date.now())).toBe(0);
    expect(expiry(store, half)).toBeGreaterThan(Date.now());
    expect(expiry(store, young)).toBeGreaterThan(Date.now());
  });

  it('never touches a fact you wrote, however its tasks ended', () => {
    const store = freshStore();
    const { bus } = recording();
    const yours = fact(store, 'the API speaks JSON', 'user');
    (['failed', 'failed', 'failed', 'failed', 'failed'] as const).forEach((end, i) => { task(store, [yours], end, i + 1); });
    expect(pruneLessons(store, bus, Date.now())).toBe(0);
    expect(expiry(store, yours)).toBeNull();
  });
});
