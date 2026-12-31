import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createBus } from '../core/events.js';
import { freshStore } from '../harness/fixture.js';
import { tempDir } from '../workers/fixture.js';
import { openDb } from './db.js';
import type { InvocationStart } from './invocation-usage.js';
import type { EventWindow } from './store-events.js';

const REPO = '/repo';
const USAGE = { input: 10, output: 5, cacheRead: 3, cacheWrite: 0 };
const FROM_THE_START = [{ seq: 0, at: 0 }];
type Store = ReturnType<typeof freshStore>;

/** One call begun, and ended where `usage` says what it used; null for one that ended without saying. */
const call = (store: Store, id: string, o: { readonly start?: Partial<InvocationStart>; readonly repo?: string; readonly origin?: 'legacy-work'; readonly usage?: typeof USAGE | null }): void => {
  const repo = o.repo ?? REPO, saved = store.takeRequest(repo, id, 'words');
  if (!saved.ok) throw saved.error;
  const parent = { repo, ref: id, at: saved.value.request.at, ...(o.origin === undefined ? {} : { origin: o.origin }) };
  expect(store.beginInvocation({ id, parent, dispatchId: null, requestHash: id, taskId: null, goalId: null, workerId: 'front', path: 'fake:a', role: 'front', model: 'a', ...o.start }).ok).toBe(true);
  if (o.usage === undefined) return;
  if (o.usage !== null) expect(store.observeInvocation(id, { usage: o.usage, completeness: 'complete', terminal: true }).ok).toBe(true);
  expect(store.endInvocation(id, { outcome: 'success' }).ok).toBe(true);
};
const PLENTY = 100;
const read = (store: Store, repo = REPO, from: readonly EventWindow[] = FROM_THE_START) => {
  const used = store.chatUsage(repo, from, PLENTY);
  if (!used.ok) throw used.error;
  return used.value?.calls ?? null;
};

/** Whether the chat's calls can be read at all: not where a mark of its stretches is gone. */
const readable = (store: Store, from: readonly EventWindow[]): boolean => store.chatUsage(REPO, from, PLENTY).ok;

describe('what one chat used', () => {
  it('is its folder’s own calls: no worker’s, no task’s, no other folder’s, none still on its way', () => {
    const store = freshStore();
    call(store, 'mine', { usage: USAGE });
    call(store, 'worker', { usage: USAGE, start: { workerId: 'w-1' } });
    call(store, 'elsewhere', { usage: USAGE, repo: '/other' });
    call(store, 'running', {});
    expect(read(store)).toEqual([{ id: 'mine', path: 'fake:a', model: 'a', served: '', mine: true, whole: true, usage: USAGE, costUsd: 0 }]);
    store.close();
  });

  it('names Briefy’s own calls apart, and keeps a call that never said what it used', () => {
    const store = freshStore();
    call(store, 'own', { usage: USAGE, origin: 'legacy-work' });
    call(store, 'silent', { usage: null });
    expect(new Set(read(store)?.map((c) => [c.mine, c.whole, c.usage === null].join()))).toEqual(new Set(['false,true,false', 'true,false,true']));
    store.close();
  });

  it('starts at the clear it is given, and refuses a start it cannot find', async () => {
    const store = freshStore(), bus = createBus((event) => store.nextSeq(event));
    call(store, 'before', { usage: USAGE });
    await new Promise((r) => setTimeout(r, 2));
    const cleared = bus.emit({ type: 'chat.cleared' })?.seq ?? 0;
    await new Promise((r) => setTimeout(r, 2));
    expect(read(store, REPO, [{ seq: cleared, at: 0 }])).toEqual([]);
    call(store, 'after', { usage: USAGE });
    expect(read(store, REPO, [{ seq: cleared, at: 0 }])).toHaveLength(1);
    expect(read(store)).toHaveLength(2);
    expect(readable(store, [{ seq: cleared + 1, at: 0 }])).toBe(false);
    store.close();
  });

  it('of a chat gone back to is its own stretches’ calls, none of the chat between, and is not read where a mark is gone', async () => {
    const store = freshStore(), bus = createBus((event) => store.nextSeq(event)), tick = () => new Promise((r) => setTimeout(r, 2));
    call(store, 'first', { usage: USAGE });
    await tick();
    const between = bus.emit({ type: 'chat.cleared' })?.seq ?? 0;
    await tick();
    call(store, 'between', { usage: USAGE });
    await tick();
    const back = bus.emit({ type: 'chat.restored', from: 0, apart: true })?.seq ?? 0;
    await tick();
    call(store, 'after', { usage: USAGE });
    expect(read(store, REPO, [{ seq: 0, before: between, at: 0 }, { seq: back, at: 0 }])?.map((c) => c.id)).toEqual(['first', 'after']);
    expect(read(store, REPO, [{ seq: between, before: back, at: 0 }])?.map((c) => c.id)).toEqual(['between']);
    expect(readable(store, [{ seq: 0, before: back + 1, at: 0 }])).toBe(false);
    store.close();
  });

  it('reads the newest calls alone past what it is asked for, says so, and walks no other call of the repo', async () => {
    const path = join(await tempDir(), 'b.db'), store = freshStore(path);
    for (const id of ['a', 'b', 'c']) call(store, id, { usage: USAGE });
    const ids = (most: number) => { const used = store.chatUsage(REPO, FROM_THE_START, most); return used.ok && used.value !== null ? [used.value.calls.map((c) => c.id), used.value.older] : null; };
    expect([ids(3), ids(2)]).toEqual([[['a', 'b', 'c'], false], [['b', 'c'], true]]);
    const plan = openDb(path).prepare("EXPLAIN QUERY PLAN SELECT id FROM invocations WHERE request_repo = ? AND at >= ? AND worker_id = 'front' AND task_id IS NULL ORDER BY at DESC, id DESC LIMIT 2").all(REPO, 0);
    expect(plan.map((r) => String(r['detail'])).join()).toMatch(/INDEX invocations_chat/u);
    store.close();
  });

  it('says nothing for a folder with no repository, whose calls share one key', () => {
    const store = freshStore();
    call(store, 'bare', { usage: USAGE, repo: '' });
    expect(read(store, '')).toBeNull();
    store.close();
  });
});
