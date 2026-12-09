// A stored short-job request is one row's data. A row whose request no longer validates — a key a later release
// added, a downgrade — is refused on its own: the store still opens, every other replayable request is still
// there, and the short job a restart ended is still asked again for what it was for.
import { describe, expect, expectTypeOf, it } from 'vitest';
import { join } from 'node:path';
import { openDb } from './db.js';
import { openStore, taskIn, type Store } from './store.js';
import { jobFields, LEFT_BEHIND, type ShortJobRequest } from './short-jobs.js';
import { originalReviewer } from '../harness/reviewer-answer.js';
import { ok } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';

const RECHECK: ShortJobRequest = {
  originalRequest: 'Re-check fix #2593 against the review of task #2568.',
  operation: 'recheck',
  targetId: '2568',
  fixId: '2593',
  goalId: 'g194',
  repo: '/repos/briefy',
  evidence: 'diff --git a/src/harness/review.ts',
  inputState: { head: 'fix-2593-head', targetHead: 'task-2568-head' },
};
const UNREADABLE: ShortJobRequest = { ...RECHECK, fixId: '2601', inputState: { head: 'fix-2601-head', targetHead: 'task-2568-head' } };
const QUEUED: ShortJobRequest = { ...RECHECK, operation: 'review', fixId: null, inputState: { head: 'task-2568-head' } };
const STARTED: ShortJobRequest = { ...RECHECK, operation: 'answer', targetId: null, fixId: null, originalRequest: 'Judge goal g194 against its Done when', inputState: { from: 'goal-tip' } };
/** What a later release writes into `inputState`: valid JSON this version's strict schema cannot read. */
const LATER_RELEASE = JSON.stringify({ ...UNREADABLE, inputState: { ...UNREADABLE.inputState, release: 'v51' } });

type Board = { readonly store: Store; readonly ids: Readonly<Record<'queued' | 'started' | 'recheck' | 'unreadable', string>> };

const file = (store: Store, mode: string, request: ShortJobRequest, patch: Parameters<Store['updateTask']>[1]): string => {
  const filed = store.addTask(request.originalRequest, mode, request);
  if (!filed.ok) throw filed.error;
  const written = store.updateTask(filed.value, patch);
  if (!written.ok) throw written.error;
  return filed.value;
};

const opened = (path: string): Store => {
  const store = openStore(path);
  if (!store.ok) throw store.error;
  return store.value;
};

/** Four short jobs on a reopened board — one queued, one started, one the restart ended, and one whose stored
 *  request this version cannot validate. The last is corrupted through a second connection, because filing
 *  validates: only a store written by another release can hold it. */
const board = async (): Promise<Board> => {
  const path = join(await tempDir(), 'stored-requests.sqlite');
  const first = opened(path);
  const ids = {
    queued: file(first, 'review', QUEUED, { repo: QUEUED.repo }),
    started: file(first, 'review', STARTED, { state: 'running', workerId: 'lost-worker' }),
    recheck: file(first, 'review', RECHECK, { state: 'failed', summary: LEFT_BEHIND }),
    unreadable: file(first, 'review', UNREADABLE, { state: 'failed', summary: LEFT_BEHIND }),
  };
  first.close();
  const db = openDb(path);
  db.prepare('UPDATE tasks SET short_request = ? WHERE id = ?').run(LATER_RELEASE, ids.unreadable);
  db.close();
  return { store: opened(path), ids };
};

describe('a stored request this version cannot read', () => {
  it('reopening the store preserves the replayable requests of its queued and started jobs', async () => {
    const { store, ids } = await board();
    try {
      expect(taskIn(store, ids.queued)?.shortRequest).toEqual(QUEUED);
      expect(taskIn(store, ids.started)?.shortRequest).toEqual(STARTED);
      expect([taskIn(store, ids.queued)?.state, taskIn(store, ids.started)?.workerId]).toEqual(['queued', 'lost-worker']);
    } finally { store.close(); }
  });

  it('refuses the one request it cannot validate and keeps every other row readable', async () => {
    const { store, ids } = await board();
    try {
      expect(taskIn(store, ids.unreadable)?.shortRequest).toBeUndefined();
      expect(taskIn(store, ids.unreadable)?.summary).toBe(LEFT_BEHIND);
      const rows = store.tasks();
      expect(rows.ok ? rows.value.map((r) => r.id) : [rows.error.message]).toEqual([ids.queued, ids.started, ids.recheck, ids.unreadable]);
      expect(rows.ok ? rows.value.map((r) => r.shortRequest?.fixId ?? null) : []).toEqual([null, null, '2593', null]);
    } finally { store.close(); }
  });

  it('asks the short job a restart ended again for its own fix, beside the row it refused', async () => {
    const { store, ids } = await board();
    try {
      const found = originalReviewer(store, RECHECK);
      expect(found.ok ? found.value?.id : found.error).toBe(ids.recheck);
      expect(found.ok ? found.value?.shortRequest : undefined).toEqual(RECHECK);
    } finally { store.close(); }
  });

  it('shows a request it refused as nothing to replay, never as an error', async () => {
    const { store } = await board();
    try {
      expect(originalReviewer(store, UNREADABLE)).toEqual(ok(undefined));
    } finally { store.close(); }
  });

  it('carries a typed request or none across the row boundary', () => {
    const fields = jobFields({ short_request: LATER_RELEASE, replacement_id: '2666' });
    expect(fields.shortRequest).toBeUndefined();
    expect(fields.unreadableRequest).toBe(true);
    expect(fields.replacementId).toBe('2666');
    expect(jobFields({ short_request: JSON.stringify(RECHECK) }).shortRequest).toEqual(RECHECK);
    expect(jobFields({ short_request: JSON.stringify(RECHECK) }).unreadableRequest).toBeUndefined();
    expect(jobFields({ short_request: null })).toEqual({});
    expect(jobFields({})).toEqual({});
    expectTypeOf(fields.shortRequest).toEqualTypeOf<ShortJobRequest | undefined>();
    expectTypeOf(fields.replacementId).toEqualTypeOf<string | undefined>();
  });
});
