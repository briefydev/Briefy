import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { freshStore } from '../harness/fixture.js';
import { fileTask } from '../harness/identity.js';
import { accountingParent } from '../harness/accounting-parent.js';
import { tempDir } from '../workers/fixture.js';
import { openDb } from './db.js';
import type { InvocationStart } from './invocation-usage.js';
import { rewind } from './fixture.js';

const RETRY_UNCOUNTED = 'provider retry has no proven aggregate usage coverage';
/** The last version whose calls kept neither their tries nor their dollars. */
const BEFORE_TRIES = 68;

const root = (store: ReturnType<typeof freshStore>, ref = 'root') => {
  const saved = store.takeRequest('/repo', ref, 'original words');
  if (!saved.ok) throw saved.error;
  return { repo: '/repo', ref, at: saved.value.request.at };
};
const start = (parent: ReturnType<typeof root>): InvocationStart => ({ id: 'one', parent, dispatchId: null, requestHash: 'request', taskId: null, goalId: null, workerId: 'front', path: 'test', role: 'front', model: 'test' });
/** A store with two calls begun and neither ended: `one` and `two`. */
const twoBegun = (path?: string): ReturnType<typeof freshStore> => {
  const store = freshStore(path), parent = root(store);
  for (const id of ['one', 'two']) expect(store.beginInvocation({ ...start(parent), id }).ok).toBe(true);
  return store;
};

describe('the model an invocation is booked under', () => {
  it('is the one its vendor named, whenever it did, and never the one it was sent to', () => {
    const store = twoBegun();
    const usage = { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 };
    const rows = (): unknown => { const read = store.usage({}); return read.ok && read.value.map((r) => [r.model, r.askedModel]); };
    expect(store.observeInvocation('one', { usage, completeness: 'partial', terminal: false }).ok).toBe(true);
    expect(rows()).toEqual([['', 'test']]);
    expect(store.observeInvocation('one', { usage, completeness: 'complete', terminal: true, model: 'served' }).ok).toBe(true);
    expect(store.observeInvocation('two', { usage, completeness: 'complete', terminal: true, askedModel: 'its thread’s own' }).ok).toBe(true);
    expect(rows()).toEqual([['served', undefined], ['', 'its thread’s own']]);
    store.close();
  });
});

describe('invocation and work request identities', () => {
  it('does not grant an existing invocation again and refuses changed identity', () => {
    const store = freshStore(), asked = start(root(store));
    expect(store.beginInvocation(asked)).toMatchObject({ ok: true, value: { inserted: true } });
    expect(store.beginInvocation(asked)).toMatchObject({ ok: true, value: { inserted: false } });
    expect(store.beginInvocation({ ...asked, workerId: 'other' }).ok).toBe(false);
    expect(store.invocation('one')).toMatchObject({ ok: true, value: { workerId: 'front' } });
    store.close();
  });

  // First-time walk, 2026-11-28: one chat turn cut off before its usage came back (no task) was charged to the report
  // of every task as theirs. A task's accounting holds that task's calls; admission still holds every untied call.
  it('keeps a call tied to no task out of a task\'s accounting, and in admission', () => {
    const store = twoBegun();
    expect(store.markInvocationIncomplete('two', RETRY_UNCOUNTED).ok).toBe(true);
    expect(store.invocationIssues({ taskId: '7' })).toEqual({ ok: true, value: [] });
    expect(store.invocationIssues({})).toMatchObject({ ok: true, value: [expect.any(String), expect.any(String)] });
    expect(store.invocationIssues({ taskId: '7', allowReservedPending: true })).toMatchObject({ ok: true, value: [expect.stringContaining('two')] });
    store.close();
  });

  it('keeps unresolved siblings visible even outside the current time window', () => {
    const store = twoBegun();
    expect(store.invocationIssues({ since: Number.MAX_SAFE_INTEGER })).toMatchObject({ ok: true, value: [expect.any(String), expect.any(String)] });
    store.close();
  });

  it('lets admission pass a call still running here, and holds it for an orphaned or problem call', async () => {
    const path = join(await tempDir(), 'store.sqlite');
    const store = twoBegun(path);
    expect(store.invocationIssues({ allowReservedPending: true })).toEqual({ ok: true, value: [] });
    expect(store.invocationIssues({})).toMatchObject({ ok: true, value: [expect.any(String), expect.any(String)] });
    expect(store.markInvocationIncomplete('two', RETRY_UNCOUNTED).ok).toBe(true);
    expect(store.invocationIssues({ allowReservedPending: true })).toMatchObject({ ok: true, value: [expect.stringContaining('two')] });
    expect(store.endInvocation('one', { outcome: 'closed' }).ok).toBe(true);
    expect(store.invocationIssues({ allowReservedPending: true })).toMatchObject({ ok: true, value: [expect.stringContaining('one'), expect.stringContaining('two')] });
    store.close();
    const reopened = freshStore(path);
    expect(reopened.invocationIssues({ allowReservedPending: true })).toMatchObject({ ok: true, value: [expect.any(String), expect.any(String)] });
    reopened.close();
  });

  it('lets admission pass an ended call that reserved its most and never reported, its request still holding it', () => {
    const store = freshStore(), parent = root(store), RESERVED = 500;
    for (const id of ['refused', 'retried']) expect(store.beginInvocation({ ...start(parent), id }, () => RESERVED).ok).toBe(true);
    expect(store.markInvocationIncomplete('retried', RETRY_UNCOUNTED).ok).toBe(true);
    for (const id of ['refused', 'retried']) expect(store.endInvocation(id, { outcome: 'error' }).ok).toBe(true);
    expect(store.invocationIssues({ allowReservedPending: true })).toMatchObject({ ok: true, value: [expect.stringContaining('retried')] });
    expect(store.invocationIssues({ taskId: '7', allowReservedPending: true })).toMatchObject({ ok: true, value: [expect.stringContaining('retried')] });
    expect(store.reservedCalls(parent)).toMatchObject({ ok: true, value: [{ reserved: RESERVED, usageState: 'incomplete' }, { reserved: RESERVED, usageState: 'incomplete' }] });
    store.close();
  });

  it('closes a reserved call a gone process left open, once, and lets admission pass it', async () => {
    const path = join(await tempDir(), 'cut.sqlite'), store = freshStore(path), parent = root(store), RESERVED = 500;
    expect(store.beginInvocation({ ...start(parent), id: 'cut' }, () => RESERVED, 0).ok).toBe(true);
    expect(store.beginInvocation({ ...start(parent), id: 'unreserved' }).ok).toBe(true);
    // Both are still running in this process: no start of it may close either.
    expect(store.abandonInvocations()).toEqual({ ok: true, value: [] });
    expect(store.invocation('cut')).toMatchObject({ ok: true, value: { consumerOutcome: null, usageState: 'pending' } });
    store.close();
    const after = freshStore(path);
    expect(after.invocationIssues({ allowReservedPending: true })).toMatchObject({ ok: true, value: [expect.stringContaining('cut'), expect.stringContaining('unreserved')] });
    expect(after.abandonInvocations()).toMatchObject({ ok: true, value: [{ id: 'cut', role: 'front', reserved: RESERVED, cut: true }] });
    expect(after.invocation('cut')).toMatchObject({ ok: true, value: { consumerOutcome: 'abandoned', usageState: 'incomplete' } });
    // One that reserved nothing has nothing to keep counted: it is left open, and holds admission as it did.
    expect(after.invocation('unreserved')).toMatchObject({ ok: true, value: { consumerOutcome: null, usageState: 'pending' } });
    expect(after.invocationIssues({ allowReservedPending: true })).toMatchObject({ ok: true, value: [expect.stringContaining('unreserved')] });
    expect(after.abandonInvocations()).toEqual({ ok: true, value: [] });
    expect(after.reservedCalls(parent)).toMatchObject({ ok: true, value: [{ reserved: RESERVED, usageState: 'incomplete', usd: 0, cut: true }] });
    after.close();
  });

  it('lowers an ended call’s reservation to the most it can have spent, and never raises it', () => {
    const store = freshStore(), parent = root(store);
    for (const id of ['cut', 'small']) expect(store.beginInvocation({ ...start(parent), id }, () => 500).ok).toBe(true);
    expect(store.endInvocation('cut', { outcome: 'error', most: { tokens: 120, usd: null } }).ok).toBe(true);
    expect(store.endInvocation('small', { outcome: 'error', most: { tokens: 9_000, usd: null } }).ok).toBe(true);
    expect(store.reservedCalls(parent)).toMatchObject({ ok: true, value: [{ reserved: 120 }, { reserved: 500 }] });
    store.close();
  });

  it('lets admission pass an ended call whose every retry was counted, never one still running or with another problem', () => {
    const store = freshStore(), parent = root(store), all = ['counted', 'running', 'other'];
    const holding = (): readonly string[] => { const held = store.invocationIssues({ allowReservedPending: true }); return held.ok ? held.value.map((line) => line.replace(/:.*$/u, '')) : ['unreadable']; };
    all.forEach((id) => { expect(store.beginInvocation({ ...start(parent), id }, () => 500).ok).toBe(true); });
    expect(store.markInvocationIncomplete('other', 'its helpers were cut off').ok).toBe(true);
    ['counted', ...all].forEach((id) => { expect(store.invocationRetried(id, 1).ok).toBe(true); });
    ['counted', 'other'].forEach((id) => { expect(store.endInvocation(id, { outcome: 'success' }).ok).toBe(true); });
    expect(holding()).toEqual(['running', 'other']);
    expect(store.reservedCalls(parent)).toMatchObject({ ok: true, value: [{ retries: 2, usageState: 'incomplete', cut: false }, { retries: 1 }, { retries: 1 }] });
    expect(store.invocation('other')).toMatchObject({ ok: true, value: { issue: 'its helpers were cut off' } });
    // A retry nobody could count, said after the counted ones, holds as it always did.
    expect(store.markInvocationIncomplete('counted', RETRY_UNCOUNTED).ok).toBe(true);
    expect([holding(), store.invocation('counted')]).toMatchObject([all, { ok: true, value: { issue: RETRY_UNCOUNTED } }]);
    store.close();
  });

  it('reads a call reserved before its tries and dollars were kept, and closes it as any other', async () => {
    const path = join(await tempDir(), 'older.sqlite'), store = freshStore(path), parent = root(store);
    expect(store.beginInvocation(start(parent), () => 500).ok).toBe(true);
    store.close();
    const db = openDb(path);
    rewind(db, BEFORE_TRIES);
    expect(Object.keys(db.prepare('SELECT * FROM invocations').get() ?? {})).not.toContain('retries');
    db.close();
    const upgraded = freshStore(path);
    expect(upgraded.reservedCalls(parent)).toMatchObject({ ok: true, value: [{ reserved: 500, retries: 0, usd: null, cut: false }] });
    expect(upgraded.abandonInvocations()).toMatchObject({ ok: true, value: [{ id: 'one', usd: null, cut: true }] });
    expect(upgraded.invocationIssues({ allowReservedPending: true })).toEqual({ ok: true, value: [] });
    upgraded.close();
  });

  it('binds newly filed work and refuses reparenting without changing its original root', () => {
    const store = freshStore(), parent = root(store);
    const filed = fileTask(store, { origin: { kind: 'typed', ref: parent.ref }, repoRoot: '/repo', base: 'base', brief: 'the work', cardHash: 'card', rulesHash: 'rules', parentRequest: parent }, 'implement');
    if (!filed.ok) throw filed.error;
    const row = store.task(filed.value.id);
    if (!row.ok || row.value === null) throw new Error('missing work');
    const work = { kind: 'task', id: row.value.id, at: row.value.at } as const;
    expect(store.workRequest(work)).toMatchObject({ ok: true, value: parent });
    expect(store.bindWorkRequest(work, root(store, 'other')).ok).toBe(false);
    expect(store.workRequest(work)).toMatchObject({ ok: true, value: parent });
    store.close();
  });

  it('reuses one labeled legacy root across independent store views and restart', async () => {
    const path = join(await tempDir(), 'legacy-parent.sqlite'), first = freshStore(path), second = freshStore(path);
    const id = first.addTask('legacy work', 'implement');
    if (!id.ok) throw id.error;
    const [one, two] = await Promise.all([Promise.resolve().then(() => accountingParent(first, '/repo', { taskId: id.value })), Promise.resolve().then(() => accountingParent(second, '/repo', { taskId: id.value }))]);
    expect(one).toEqual(two);
    expect(one.ok ? one.value.origin : null).toBe('legacy-work');
    expect(one.ok ? one.value.ref : '').toMatch(/^legacy-work:/u);
    expect(first.requestsIn('/repo', {})).toMatchObject({ ok: true, value: { rows: [expect.objectContaining({ input: 'legacy work' })] } });
    first.close(); second.close();
    const reopened = freshStore(path);
    expect(accountingParent(reopened, '/repo', { taskId: id.value })).toEqual(one);
    reopened.close();
  });

  it('rolls back the legacy request when binding fails', async () => {
    const path = join(await tempDir(), 'refused-parent.sqlite'), store = freshStore(path);
    const id = store.addTask('legacy work', 'implement');
    if (!id.ok) throw id.error;
    const db = openDb(path);
    db.exec("CREATE TRIGGER refuse_parent BEFORE UPDATE OF request_ref ON tasks BEGIN SELECT RAISE(ABORT, 'parent refused'); END");
    expect(accountingParent(store, '/repo', { taskId: id.value }).ok).toBe(false);
    expect(store.requestsIn('/repo', {})).toEqual({ ok: true, value: { rows: [], next: null } });
    db.close(); store.close();
  });
});
