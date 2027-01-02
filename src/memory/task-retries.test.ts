import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { freshStore, recording } from '../harness/fixture.js';
import type { Store } from './store.js';
import type { RetryState } from './task-retries.js';
import { requestTaskStop } from '../harness/task-stop.js';
import { openDb } from './db.js';
import { rewind } from './fixture.js';
import { LEFT_BEHIND } from './short-jobs.js';

const loaded = (store: Store, taskId = '1') => {
  const created = store.ensureTask(taskId, 'correct this work', 'implement');
  if (!created.ok) throw created.error;
  const read = store.taskRetries(taskId);
  if (!read.ok) throw read.error;
  return read.value;
};
const issue = (state: RetryState): RetryState => ({ ...state, retries: state.retries + 1, status: 'issued', grant: 'grant-one', sent: 'name the file' });

const onDisk = (check: (path: string) => void): void => {
  const dir = mkdtempSync(join(tmpdir(), 'briefy-retry-'));
  try { check(join(dir, 'store.db')); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const readReopened = (path: string, check: (store: Store) => void): void => {
  const reopened = freshStore(path);
  try { check(reopened); } finally { reopened.close(); }
};

describe('durable task correction counters', () => {
  it('keeps a replacement chain spent after reopening without inventing another charge', () => {
    onDisk((path) => {
      const store = freshStore(path);
      const request = { originalRequest: 'Review the division change', operation: 'review', targetId: null, fixId: null, goalId: null, repo: null, evidence: 'division diff', inputState: { answer: 'findings' } } as const;
      const first = store.addTask('review', 'review', request);
      if (!first.ok) throw first.error;
      const at = store.taskRetries(first.value);
      if (!at.ok) throw at.error;
      expect(store.keepTaskRetries(at.value.identity, at.value.state.revision, { ...at.value.state, reportRetried: true }).ok).toBe(true);
      store.updateTask(first.value, { state: 'failed', summary: LEFT_BEHIND });
      const next = store.addTask('review', 'review', request, first.value);
      if (!next.ok) throw next.error;
      store.close();
      readReopened(path, (after) => {
        expect(after.reportRetrySpent(next.value)).toEqual({ ok: true, value: true });
        const current = after.taskRetries(next.value);
        if (!current.ok) throw current.error;
        expect(current.value.state.reportRetried).toBe(false);
        expect(after.keepTaskRetries(current.value.identity, current.value.state.revision, { ...current.value.state, reportRetried: true }).ok).toBe(false);
        expect(loaded(after, '3').state.reportRetried).toBe(false);
        expect(after.reportRetrySpent('3')).toEqual({ ok: true, value: false });
      });
    });
  });

  it('keeps counters and pending grant across store restart, without copying to new work', () => {
    onDisk((path) => {
      const before = freshStore(path), first = loaded(before);
      expect(before.keepTaskRetries(first.identity, first.state.revision, issue(first.state)).ok).toBe(true);
      before.close();
      readReopened(path, (after) => {
        expect(loaded(after).state).toMatchObject({ retries: 1, status: 'issued', grant: 'grant-one', sent: 'name the file' });
        expect(loaded(after, '2').state).toMatchObject({ retries: 0, status: 'clear' });
      });
    });
  });

  it('serializes competing correction decisions with a revision CAS', () => {
    onDisk((path) => {
      const first = freshStore(path);
      loaded(first);
      const second = freshStore(path);
      try {
        const a = loaded(first), b = loaded(second);
        expect(first.keepTaskRetries(a.identity, a.state.revision, issue(a.state)).ok).toBe(true);
        expect(second.keepTaskRetries(b.identity, b.state.revision, issue(b.state)).ok).toBe(false);
        expect(loaded(first).state.retries).toBe(1);
      } finally { first.close(); second.close(); }
    });
  });

  it.each(['request', 'owner', 'stop'] as const)('refuses stale %s authority without consuming a correction', (changed) => {
    const store = freshStore(), at = loaded(store);
    try {
      if (changed === 'request') expect(store.updateTask('1', { brief: 'different requirements' }).ok).toBe(true);
      if (changed === 'owner') expect(store.updateTask('1', { ownerRevision: 1, ownerToken: 'replacement' }).ok).toBe(true);
      if (changed === 'stop') {
        const row = store.task('1');
        if (!row.ok || row.value === null) throw new Error('fixture task missing');
        expect(requestTaskStop({ store, bus: recording().bus }, row.value, 'stop', 'user').ok).toBe(true);
      }
      expect(store.keepTaskRetries(at.identity, at.state.revision, issue(at.state)).ok).toBe(false);
    } finally { store.close(); }
  });

  // A state saved before either was kept holds neither, and is read and started over as it stands.
  it.each<{ readonly what: string; readonly kept: Pick<RetryState, 'wanted' | 'rounds' | 'unreadSent'> }>([
    { what: 'the judge’s answer to whether the task asked for a check to pass', kept: { wanted: { of: 'read', asked: { test: true } } } },
    { what: 'each round’s headline', kept: { rounds: ['Add the parser', 'Declare its check'] } },
    { what: 'that reds not told apart went back once, which is once in the task’s life', kept: { unreadSent: true } },
    { what: 'neither, where the saved state has none', kept: {} },
  ])('keeps across a reopen and a fresh start: $what', ({ kept }) => {
    onDisk((path) => {
      const keptOf = ({ wanted, rounds, unreadSent }: RetryState): object => ({ ...(wanted === undefined ? {} : { wanted }), ...(rounds === undefined ? {} : { rounds }), ...(unreadSent === undefined ? {} : { unreadSent }) });
      const store = freshStore(path), at = loaded(store);
      const saved = store.keepTaskRetries(at.identity, at.state.revision, { ...at.state, ...kept });
      if (!saved.ok) throw saved.error;
      store.close();
      readReopened(path, (after) => {
        const read = loaded(after), fresh = after.freshTaskRetries(read.identity, read.state.revision);
        expect([keptOf(read.state), fresh.ok ? keptOf(fresh.value) : fresh.error]).toEqual([kept, kept]);
        expect(keptOf(loaded(after).state)).toEqual(kept);
      });
    });
  });

  it('cannot roll counters or one-shot flags back after an issued correction', () => {
    const store = freshStore(), at = loaded(store);
    try {
      const saved = store.keepTaskRetries(at.identity, at.state.revision, { ...issue(at.state), rewritten: true });
      if (!saved.ok) throw saved.error;
      expect(store.keepTaskRetries(at.identity, saved.value.revision, { ...saved.value, retries: 0 }).ok).toBe(false);
      expect(store.keepTaskRetries(at.identity, saved.value.revision, { ...saved.value, rewritten: false }).ok).toBe(false);
      expect(loaded(store).state).toMatchObject({ retries: 1, rewritten: true });
    } finally { store.close(); }
  });

  it('keeps legacy remaining allowance unknown and initializes genuinely new work', () => {
    onDisk((path) => {
      const before = freshStore(path);
      loaded(before);
      before.close();
      const db = openDb(path);
      rewind(db, 61);
      db.close();
      readReopened(path, (after) => {
        const old = loaded(after);
        expect(old.state.known).toBe(false);
        expect(after.keepTaskRetries(old.identity, old.state.revision, issue(old.state)).ok).toBe(false);
        expect(loaded(after, '2').state.known).toBe(true);
      });
    });
  });

  it('cannot return a dispatch grant from an uncommitted outer transaction', () => {
    const store = freshStore(), at = loaded(store);
    try {
      expect(store.transaction(() => store.keepTaskRetries(at.identity, at.state.revision, issue(at.state))).ok).toBe(false);
      expect(loaded(store).state.retries).toBe(0);
    } finally { store.close(); }
  });
});
