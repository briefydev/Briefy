import { describe, expect, it, vi } from 'vitest';
import type { Result } from '../core/result.js';
import { openStore, taskRows, type Store } from './store.js';
import { join } from 'node:path';
import { tempDir } from '../workers/fixture.js';
import { openDb } from './db.js';
import { rewind } from './fixture.js';
import { fakeCompletion, fakeDone } from '../harness/completion-fixture.js';
import { emptyReport } from '../workers/report.js';

/** What a read answered, or the error thrown. */
const kept = <T>(r: Result<T, Error>): T => {
  if (!r.ok) throw r.error;
  return r.value;
};

const opened = (): Store => kept(openStore(':memory:'));

/** One task with a row in every table a task id keys: its events, a sealed tape, its spend, its PR. */
const filed = (store: Store, seq: number): string => {
  const id = store.addTask('a task', 'implement');
  if (!id.ok) throw id.error;
  store.appendEvent({ type: 'task.created', taskId: id.value, brief: 'a task', compiled: null, seq, at: seq });
  store.appendEvent({ type: 'worker.text', taskId: id.value, workerId: 'w', text: 'reading', seq: seq + 1, at: seq + 1 });
  store.seal(id.value);
  store.addUsage({ taskId: id.value, workerId: 'w', path: 'worker', role: 'worker', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0 });
  store.keepPr(id.value, { repo: '/r', number: seq });
  return id.value;
};

describe('forgetting tasks', () => {
  it('forgets committed, abandoned and historical completion proofs atomically', async () => {
    const path = join(await tempDir(), 'forget-proofs.sqlite'), store = kept(openStore(path));
    const demo = filed(store, 1), mine = filed(store, 10);
    const abandoned = (id: string) => fakeCompletion(store, id, emptyReport({ summary: 'an abandoned retry' }), { id: 'worker' });
    const pendingDemo = abandoned(demo), pendingMine = abandoned(mine);
    kept(fakeDone(store, demo));
    kept(fakeDone(store, mine));
    const done = kept(store.events(demo, 1, ['task.done']))[0];
    if (done?.type !== 'task.done' || done.completion === undefined) throw new Error('missing completion event');
    // Older receipts identify their task only through the event; their bodies have no taskId.
    const legacy = { key: 'historical-proof', repo: '', head: done.completion.head, tree: done.completion.tree, name: 'task-completion', at: 1, body: '{"report":"historical claim"}' };
    kept(store.keepReceipt(legacy));
    kept(store.appendEvent({ ...done, seq: store.lastSeq() + 1, completion: { ...done.completion, receipt: legacy.key } }));
    const forgotten = [pendingDemo.receipt, done.completion.receipt, legacy.key];
    const raw = openDb(path);
    try {
      raw.exec("CREATE TRIGGER refuse_forgetting BEFORE DELETE ON tasks BEGIN SELECT RAISE(FAIL, 'forget refused'); END");
      expect(store.forgetTasks([demo])).toMatchObject({ ok: false, error: { message: 'forget refused' } });
      for (const key of forgotten) expect(kept(store.findReceipt(key))).not.toBeNull();
      expect(kept(store.task(demo))?.state).toBe('done');
      raw.exec('DROP TRIGGER refuse_forgetting');
      kept(store.forgetTasks([demo]));
    } finally { raw.close(); store.close(); }
    const reopened = kept(openStore(path));
    try {
      for (const key of forgotten) expect(kept(reopened.findReceipt(key))).toBeNull();
      expect(kept(reopened.findReceipt(pendingMine.receipt))).not.toBeNull();
      expect(kept(reopened.events(mine, 1, ['task.done']))).toHaveLength(1);
    } finally { reopened.close(); }
  });

  it('takes every row of theirs from every table, leaves the others whole, and frees their ids', () => {
    const store = opened();
    const [demo, review, mine] = [filed(store, 1), filed(store, 10), filed(store, 20)];
    expect(store.forgetTasks([demo, review]).ok).toBe(true);
    expect(taskRows(store).map((r) => r.id)).toEqual([mine]);
    for (const id of [demo, review]) {
      expect(store.events(id, 10)).toEqual({ ok: true, value: [] });
      expect(store.tapeOf(id)).toEqual({ ok: true, value: null });
      expect(store.usage({ taskId: id })).toEqual({ ok: true, value: [] });
      expect(store.prOf(id)).toEqual({ ok: true, value: null });
    }
    expect(kept(store.tapeOf(mine))).not.toBeNull();
    expect(kept(store.events(mine, 10))).toHaveLength(2);
    expect(kept(store.usage({ taskId: mine }))).toHaveLength(1);
    expect(kept(store.prOf(mine))?.number).toBe(20);
    store.close();
  });

  it('leaves no asked model for the next call booked under a freed number', () => {
    const store = opened();
    const call = { workerId: 'w', path: 'worker', role: 'worker', input: 1, output: 1, cacheRead: 0, cacheWrite: 0, costUsd: 0 } as const;
    const demo = store.ensureTask('demo', 'a task', 'implement'), mine = store.ensureTask('mine', 'a task', 'implement');
    store.addUsage({ ...call, taskId: 'demo', askedModel: 'gpt-x' });
    expect([demo.ok, mine.ok, kept(store.usage({ taskId: 'demo' }))[0]?.askedModel, store.forgetTasks(['demo']).ok]).toEqual([true, true, 'gpt-x', true]);
    store.addUsage({ ...call, taskId: 'mine' });
    expect(kept(store.usage({ taskId: 'mine' })).map((u) => u.askedModel)).toEqual([undefined]);
    store.close();
  });

  // The first-time walk (2026-11-28): the tour's task was #18, its rows were forgotten when the tour ended, and the next
  // agent opened was #18 as well — one number, two tasks, both shown to the person.
  it('never hands a forgotten id out again, nor one a named filing took', () => {
    const store = opened();
    const ids = [filed(store, 1), filed(store, 10)];
    kept(store.ensureTask('history', 'unrelated history', 'implement'));
    expect(store.forgetTasks(ids)).toEqual({ ok: true, value: undefined });
    expect(store.addTask('the first of mine', 'implement')).toEqual({ ok: true, value: '3' });
    kept(store.ensureTask('9', 'a task filed by its id', 'implement'));
    expect(store.forgetTasks(['9'])).toEqual({ ok: true, value: undefined });
    expect(store.addTask('the next of mine', 'implement')).toEqual({ ok: true, value: '10' });
    expect(taskRows(store).map((r) => r.id)).toEqual(['history', '3', '10']);
    store.close();
  });

  it('gives a goal a number no forgotten goal had', async () => {
    const path = join(await tempDir(), 'goal-high.sqlite'), store = kept(openStore(path));
    expect([kept(store.addGoal('one')), kept(store.addGoal('two'))]).toEqual(['g1', 'g2']);
    const raw = openDb(path);
    try { raw.exec("DELETE FROM goals WHERE id = 'g2'"); } finally { raw.close(); }
    expect(store.addGoal('three')).toEqual({ ok: true, value: 'g3' });
    store.close();
  });

  // A store from before the mark: its numbers start above every one its rows or its event log ever named.
  it('starts the marks of an older store above every id it names', async () => {
    const path = join(await tempDir(), 'high-v69.sqlite');
    kept(openStore(path)).close();
    const raw = openDb(path);
    try {
      rewind(raw, 69);
      raw.exec("DELETE FROM upkeep WHERE name IN ('task_high', 'goal_high')");
      raw.exec(`INSERT INTO events (seq, at, type, body) VALUES (1, 1, 'task.created', '{"type":"task.created","taskId":"40","brief":"a forgotten task","compiled":null}'), (2, 2, 'goal.planned', '{"type":"goal.planned","goalId":"g7"}')`);
    } finally { raw.close(); }
    const upgraded = kept(openStore(path));
    expect([upgraded.addTask('mine', 'implement'), upgraded.addGoal('mine')]).toEqual([{ ok: true, value: '41' }, { ok: true, value: 'g8' }]);
    upgraded.close();
  });

  // A full run on 2026-11-21: `UNIQUE constraint failed: task_retry_state.task_id, task_retry_state.task_at`. The
  // forgotten task's correction limits stayed, keyed by its id and filing time; the clock is held so the next task
  // with that id is filed in the same millisecond every time, not once in many runs.
  it('files the next task in the same millisecond a forgotten one was filed in', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000 });
    const store = opened();
    try {
      const ids = [filed(store, 1), filed(store, 10)];
      expect(store.forgetTasks(ids)).toEqual({ ok: true, value: undefined });
      expect(store.addTask('filed in the same millisecond', 'implement')).toEqual({ ok: true, value: '3' });
      expect(taskRows(store).map((r) => r.at)).toEqual([1_000]);
    } finally {
      store.close();
      vi.useRealTimers();
    }
  });
});
