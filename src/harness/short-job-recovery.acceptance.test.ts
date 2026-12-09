// A short job's caller dies with its daemon. Its durable request must tell the
// next daemon what to ask, including the branch state the first caller saw.
import { describe, expect, it, vi } from 'vitest';
import { join } from 'node:path';
import { freshStore, recording } from './fixture.js';
import { tempDir } from '../workers/fixture.js';
import { fileReviewTask } from './review-session.js';
import { afterRestart, goOn } from './restart.js';
import { answerInWorker } from './worker-answer.js';
import type { Store, TaskRow } from '../memory/store.js';
import { err } from '../core/result.js';
import { fakeDone } from './completion-fixture.js';

const REPO = '/repos/recovery';

const add = (store: Store, brief: string, mode: string, patch: Partial<Pick<TaskRow, 'state' | 'reviewOf' | 'goalId' | 'branch' | 'base' | 'workerId'>> = {}): string => {
  const made = store.addTask(brief, mode);
  if (!made.ok) throw made.error;
  const metadata = { repo: REPO, ...patch };
  const written = patch.state === 'done' ? fakeDone(store, made.value, metadata) : store.updateTask(made.value, metadata);
  if (!written.ok) throw written.error;
  return made.value;
};

const row = (store: Store, id: string): TaskRow => {
  const found = store.task(id);
  if (!found.ok || found.value === null) throw new Error(`missing task #${id}`);
  return found.value;
};

describe('durable short job requests', () => {
  it('reopening the store preserves the queued review request and its immutable target and evidence', async () => {
    const path = join(await tempDir(), 'short-jobs.sqlite');
    const first = freshStore(path);
    const target = add(first, 'Fix the empty page', 'implement', { state: 'done', branch: 'feature/page', base: 'base-commit' });
    const goal = first.addGoal('Make reviews dependable');
    if (!goal.ok) throw goal.error;
    first.updateTask(target, { goalId: goal.value });
    const { bus } = recording(first);
    const request = 'Review the empty-page change.\n\nThis is a short reviewer job. Read only the supplied evidence.';
    const evidence = 'diff --git a/src/page.ts b/src/page.ts\n+renderEmptyState()';
    const filed = fileReviewTask(
      { store: first, bus, start: () => undefined },
      `${request}\n\nThe diff:\n${evidence}`,
      'review',
      { of: row(first, target), from: 'feature/page', against: 'writer:model-a', persist: true },
    );
    if (!filed.ok) throw new Error(filed.error);
    // A later change to the target cannot rewrite what this review was asked to read.
    first.updateTask(target, { branch: 'feature/page-next', base: 'later-commit' });
    first.close();

    const reopened = freshStore(path);
    try {
      expect(row(reopened, filed.value)).toMatchObject({
        originalRequest: `${request}\n\nThe diff:\n${evidence}`,
        operation: 'review',
        targetId: target,
        fixId: null,
        goalId: goal.value,
        evidence,
        inputState: { branch: 'feature/page', base: 'base-commit' },
      });
    } finally { reopened.close(); }
  });

  it('keeps a started re-check of fix #2593 for task #2568 recoverable after the #2600 restart', async () => {
    const path = join(await tempDir(), 'recheck.sqlite');
    const first = freshStore(path);
    const target = add(first, 'task #2568', 'implement', { state: 'done', branch: 'feature/original' });
    const fix = add(first, 'fix #2593', 'implement', { state: 'done', reviewOf: target, branch: 'feature/fix' });
    const { bus: filingBus } = recording(first);
    const filed = fileReviewTask(
      { store: first, bus: filingBus, start: () => undefined },
      'Re-check the fix.\n\nThis is a short reviewer job. Read only the supplied evidence.',
      'review',
      { of: row(first, fix), from: 'feature/fix', persist: true },
    );
    if (!filed.ok) throw new Error(filed.error);
    const job = filed.value;
    first.updateTask(job, { state: 'running', workerId: 'lost-reviewer' });
    first.close();

    const reopened = freshStore(path);
    try {
      const { bus } = recording(reopened);
      const cut = afterRestart(reopened, bus, REPO, undefined);
      const asked: unknown[] = [];
      goOn(cut, { store: reopened, bus, dial: () => 'manual', updated: [], resume: () => Promise.resolve(), review: (...request: unknown[]) => { asked.push(request); } });
      expect(asked).toEqual([[{ operation: 'recheck', jobId: job, targetId: target, fixId: fix, inputState: { branch: 'feature/fix' } }]]);
    } finally { reopened.close(); }
  });

  it('retains pending recovery across another restart until a replacement is durably linked', () => {
    const store = freshStore();
    try {
      const target = add(store, 'Review the changed page', 'implement', { state: 'done' });
      const { bus } = recording(store);
      const filed = fileReviewTask(
        { store, bus, start: () => undefined },
        'Read the diff.\n\nThis is a short reviewer job. Read only the supplied evidence.',
        'review',
        { of: row(store, target), persist: true },
      );
      if (!filed.ok) throw new Error(filed.error);
      const first = afterRestart(store, bus, REPO, undefined);
      const firstAsked: string[] = [];
      goOn(first, { store, bus, dial: () => 'manual', updated: [], resume: () => Promise.resolve(), review: (id) => { firstAsked.push(id); } });
      expect(firstAsked).toEqual([target]);

      const second = afterRestart(store, bus, REPO, undefined);
      const secondAsked: string[] = [];
      goOn(second, { store, bus, dial: () => 'manual', updated: [], resume: () => Promise.resolve(), review: (id) => { secondAsked.push(id); } });
      expect(secondAsked).toEqual([target]);
    } finally { store.close(); }
  });

  it('a restarted goal caller can recover the exact answer request it was awaiting', async () => {
    const path = join(await tempDir(), 'goal-answer.sqlite');
    const first = freshStore(path);
    const goal = first.addGoal('Make reviews dependable');
    if (!goal.ok) throw goal.error;
    const { bus } = recording(first);
    const prompt = 'Judge goal g194 using the review of #2568 and the re-check of fix #2593';
    const runner = { run: vi.fn(() => new Promise<never>(() => undefined)) };
    void answerInWorker({ store: first, bus, runner })(prompt, { mode: 'review', goalId: goal.value, from: 'goal-commit' });
    first.close();

    const reopened = freshStore(path);
    try {
      const jobs = reopened.tasks();
      if (!jobs.ok) throw jobs.error;
      expect(jobs.value).toContainEqual(expect.objectContaining({
        brief: `Review goal ${goal.value} against its Done when`,
        originalRequest: prompt,
        operation: 'answer',
        goalId: goal.value,
        inputState: { from: 'goal-commit' },
      }));
    } finally { reopened.close(); }
  });

  it('reports a failed recovery read to the caller instead of treating it as no jobs', () => {
    const store = freshStore();
    try {
      const { bus } = recording(store);
      vi.spyOn(store, 'tasks').mockReturnValue(err(new Error('recovery database cannot be read')));
      expect(() => afterRestart(store, bus, REPO, undefined)).toThrow('recovery database cannot be read');
    } finally { store.close(); }
  });

  it('refuses a short job whose original request is empty before filing a row', () => {
    const store = freshStore();
    try {
      const { bus } = recording(store);
      const target = add(store, 'Review the page', 'implement', { state: 'done' });
      const filed = fileReviewTask(
        { store, bus, start: () => undefined },
        ' \n\nThis is a short reviewer job. Read only the supplied evidence.',
        'review',
        { of: row(store, target), persist: true },
      );
      expect(filed.ok).toBe(false);
      const rows = store.tasks();
      if (!rows.ok) throw rows.error;
      expect(rows.value.map((r) => r.id)).toEqual([target]);
    } finally { store.close(); }
  });
});
