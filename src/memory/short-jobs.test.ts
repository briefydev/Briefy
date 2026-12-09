import { describe, expect, it } from 'vitest';
import { freshStore } from '../harness/fixture.js';
import { LEFT_BEHIND, pendingJob, type ShortJobFiling, type ShortJobRequest } from './short-jobs.js';

const request = (): ShortJobRequest => ({
  originalRequest: 'Read this original diff', operation: 'review', targetId: 'target', fixId: null,
  goalId: null, repo: '/repo', evidence: '+original()', inputState: { branch: 'branch', base: 'base' },
});

describe('atomic short job filing', () => {
  it('copies the input before publishing a row and links replacements before their row notification', () => {
    const store = freshStore();
    try {
      const input = request();
      const first = store.addTask('review', 'review', input);
      if (!first.ok) throw first.error;
      input.inputState.branch = 'changed-after-filing';
      const original = store.task(first.value);
      if (!original.ok || original.value === null) throw new Error('original request disappeared');
      expect(original.value.shortRequest?.inputState.branch).toBe('branch');
      store.updateTask(first.value, { state: 'failed', summary: LEFT_BEHIND });
      const links: (string | undefined)[] = [];
      store.onRow((id) => {
        if (id === first.value) return;
        const prior = store.task(first.value);
        if (!prior.ok) throw prior.error;
        links.push(prior.value?.replacementId);
      });
      const replacement = store.addTask('review again', 'review', request(), first.value);
      if (!replacement.ok) throw replacement.error;
      expect(links).toEqual([replacement.value]);
      const linked = store.task(first.value);
      expect(linked.ok && linked.value?.replacementId).toBe(replacement.value);
      expect(linked.ok && linked.value !== null && pendingJob(linked.value)).toBe(false);
    } finally { store.close(); }
  });

  it('rolls back an incompatible or duplicate replacement without losing the pending request', () => {
    const store = freshStore();
    try {
      const made = store.addTask('original', 'review', request());
      if (!made.ok) throw made.error;
      store.updateTask(made.value, { state: 'failed', summary: LEFT_BEHIND });
      expect(store.addTask('wrong fix', 'review', { ...request(), originalRequest: 'different' }, made.value).ok).toBe(false);
      const pending = store.task(made.value);
      expect(pending.ok && pending.value !== null && pendingJob(pending.value)).toBe(true);
      const linked = store.addTask('replacement', 'review', request(), made.value);
      if (!linked.ok) throw linked.error;
      expect(store.addTask('duplicate', 'review', request(), made.value).ok).toBe(false);
      const rows = store.tasks();
      expect(rows.ok && rows.value.map((r) => r.id)).toEqual([made.value, linked.value]);
    } finally { store.close(); }
  });

  it('files a batch whole or not at all, so a restart never finds part of one', () => {
    const store = freshStore();
    try {
      const part = (n: number): ShortJobFiling => ({ brief: `part ${String(n)}`, mode: 'review', request: { ...request(), originalRequest: `part ${String(n)}`, inputState: { branch: 'branch', base: 'base', batchId: 'batch', batchSize: 2 } } });
      expect(store.addTasks([]).ok).toBe(false);
      expect(store.addTasks([part(1), { ...part(2), request: { ...part(2).request, operation: 'recheck' } }]).ok).toBe(false);
      const none = store.tasks();
      expect(none.ok && none.value).toEqual([]);
      const filed = store.addTasks([part(1), part(2)]);
      if (!filed.ok) throw filed.error;
      expect(filed.value.map((id) => { const row = store.task(id); return row.ok ? row.value?.shortRequest?.originalRequest : row.error.message; })).toEqual(['part 1', 'part 2']);
    } finally { store.close(); }
  });
});
