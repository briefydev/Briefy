// A child of existing work spends that work's request (the architecture plan, "Budget and context": a new child task does
// not create a fresh allowance). Each filer that files work from other work binds the child in its filing commit.
import { describe, expect, it } from 'vitest';
import { singlePlan } from '../core/goal.js';
import { ok, type Result } from '../core/result.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Store, TaskRow } from '../memory/store.js';
import { fileChild, fileUnder } from './accounting-parent.js';
import { freshStore, noTasks, recording } from './fixture.js';
import { filePlanTasks } from './goal-plan-filing.js';
import { startRace } from './race.js';
import type { AdapterId } from '../workers/adapter.js';
import { fileReviewTask } from './review-session.js';
import { prepareReviewers } from './review-filing.js';
import { reviewerHarness } from './review-fixture.js';

const value = <T>(r: Result<T, Error | string>): T => {
  if (!r.ok) throw r.error instanceof Error ? r.error : new Error(r.error);
  return r.value;
};
const rowOf = (store: Store, id: string): TaskRow => {
  const row = value(store.task(id));
  if (row === null) throw new Error(`no task #${id}`);
  return row;
};
const requestOf = (store: Store, id: string): RequestIdentity | null => value(store.workRequest({ kind: 'task', id, at: rowOf(store, id).at }));
/** A line the person typed, and the task it filed under it. */
const typed = (store: Store): { readonly line: RequestIdentity; readonly root: string } => {
  const taken = value(store.takeRequest('/repo', 'line-1', 'add a dark mode toggle'));
  const line: RequestIdentity = { repo: '/repo', ref: 'line-1', at: taken.request.at, origin: 'front' };
  return { line, root: value(fileUnder(store, () => ok(line), () => store.addTask('add a dark mode toggle', 'implement'))) };
};
const session = (store: Store) => ({ store, bus: recording(store).bus, start: () => undefined });
const inStore = (run: (store: Store) => void): void => {
  const store = freshStore();
  try { run(store); } finally { store.close(); }
};
const RACERS: readonly AdapterId[] = ['codex', 'raw-openai'];

describe('a child of existing work spends its request', () => {
  it('files a review, its fix and the fix’s review under the request of the work they answer to', () => { inStore((store) => {
    const { line, root } = typed(store);
    const review = value(fileReviewTask(session(store), 'Review the change', 'review', { of: rowOf(store, root), persist: true }));
    const fix = value(fileReviewTask(session(store), 'Fix what the review found', 'implement', { of: rowOf(store, root), from: 'feat/x' }));
    const again = value(fileReviewTask(session(store), 'Review the fix', 'review', { of: rowOf(store, fix), persist: true }));
    expect([root, review, fix, again].map((id) => requestOf(store, id))).toEqual([line, line, line, line]);
  }); });

  it('files a batched review’s parts under the request of the work they review, in one commit', () => {
    const r = reviewerHarness({ word: 'on', answer: '{"findings":[]}' });
    const { line, root } = typed(r.h.store);
    const job = { ...r.job, of: rowOf(r.h.store, root) };
    const parts = value(prepareReviewers([1, 2].map((n) => ({ job, prompt: `Review part ${String(n)} of the change`, tokens: 500 }))));
    expect(parts?.map((id) => requestOf(r.h.store, id))).toEqual([line, line]);
  });

  it('gives work filed with no request one labelled root, kept by it and every child', () => { inStore((store) => {
    const root = value(store.addTask('older work, filed before requests', 'implement'));
    expect(requestOf(store, root)).toBeNull();
    const review = value(fileReviewTask(session(store), 'Review the change', 'review', { of: rowOf(store, root), persist: true }));
    const kept = requestOf(store, root);
    expect(kept).toMatchObject({ origin: 'legacy-work' });
    expect(requestOf(store, review)).toEqual(kept);
    const fix = value(fileChild(store, { id: review }, () => store.addTask('fix it', 'implement')));
    expect(requestOf(store, fix)).toEqual(kept);
  }); });

  it('files nothing when the parent’s request cannot be read', () => { inStore((store) => {
    const { root } = typed(store);
    const before = value(store.tasks()).length;
    expect(fileChild(store, { id: '999' }, () => store.addTask('a child of nothing', 'implement')).ok).toBe(false);
    const gone = { ...rowOf(store, root), id: '998' };
    expect(fileReviewTask(session(store), 'Review the change', 'review', { of: gone, persist: true }).ok).toBe(false);
    expect(value(store.tasks())).toHaveLength(before);
  }); });

  it('files a lone task’s rest under the request of the task it carries on', () => { inStore((store) => {
    const { line, root } = typed(store);
    const handed = `Carries on task #${root}, stopped at its cap (over its budget). You start from its branch feat/x.`;
    const [rest] = value(filePlanTasks({ store, bus: recording(store).bus, pin: () => ok('pinned') }, null, singlePlan('finish the toggle', 'implement'), handed));
    expect(rest === undefined ? null : requestOf(store, rest)).toEqual(line);
  }); });

  it.each([true, false])('files every attempt of a race under one request (a typed line: %s)', (fromLine) => { inStore((store) => {
    const { line } = typed(store);
    const tasks = { ...noTasks, adapters: () => RACERS, pin: () => ok('') };
    const said = value(startRace({ store, bus: recording(store).bus, tasks, ...(fromLine ? { parentRequest: line } : {}) }, 'add a dark mode toggle'));
    const ids = [...said.matchAll(/#(\d+)/gu)].map((m) => m[1] ?? '');
    expect(ids).toHaveLength(2);
    const [first, second] = ids.map((id) => requestOf(store, id));
    expect(second).toEqual(first);
    expect(first).toMatchObject(fromLine ? line : { origin: 'legacy-work' });
  }); });
});
