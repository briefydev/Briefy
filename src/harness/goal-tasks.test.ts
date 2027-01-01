// The 5-of-66 study (2026-09-30): g4's and g5's tasks landed on their goal branch, the goal merged, and every one of
// them still read `done` — the store said they never went out.
import { describe, expect, it, vi } from 'vitest';
import { git as gitAsync } from './results.js';
import { goalTasksMerged, taskFixesMerged } from './goal-tasks.js';
import { board, git, readyTask, type Ready } from './task-fixture.js';
import { fakeDone } from './completion-fixture.js';
import { latestCompletion } from '../memory/task-completion.js';
import { err } from '../core/result.js';
import { recording } from './fixture.js';
import { reconcileMerged } from './landed.js';
import { rowSaved } from './task-row.js';

/** The ready task under a goal whose branch is cut from `from`: the task's own branch (landed) or main (never). */
const inGoal = async (from: (r: Ready) => string): Promise<Ready & { readonly goal: { readonly id: string; readonly branch: string } }> => {
  const r = await readyTask();
  const goal = r.store.addGoal('a goal');
  if (!goal.ok) throw new Error('no goal');
  r.store.updateTask(r.id, { goalId: goal.value });
  git(r.repo, ['branch', 'goal/g', from(r)]);
  return { ...r, goal: { id: goal.value, branch: 'goal/g' } };
};

const stateOf = (r: Ready): string | undefined => {
  const rows = r.store.tasks();
  return rows.ok ? rows.value.find((t) => t.id === r.id)?.state : undefined;
};

describe('a goal that merged', () => {
  it('leaves a refused parent to its caller to report after rolling back its carried tasks', async () => {
    const r = await inGoal((x) => `feat/task-${x.id}`);
    expect(r.store.updateGoal(r.goal.id, { state: 'running', branch: r.goal.branch, repo: r.repo }).ok).toBe(true);
    const { bus, seen } = recording(r.store);
    const before = r.store.lastSeq();
    const notifications: string[] = [];
    const off = r.store.onRow((_id, row) => notifications.push(row?.state ?? 'removed'));
    const write = r.store.writeRowEvent.bind(r.store);
    const refused = vi.spyOn(r.store, 'writeRowEvent').mockImplementation((row, event, publish) =>
      row.kind === 'goal' ? err(new Error('parent save refused')) : write(row, event, publish));
    const options = { files: [], auto: false, sha: 'landed', into: 'main' };
    try {
      const saved = await reconcileMerged({ store: r.store, bus }, r.repo, { ...r.goal, kind: 'goal' }, options);
      expect(saved.ok ? '' : saved.error.message).toContain('parent save refused');
      expect(stateOf(r)).toBe('done');
      expect(r.store.goal(r.goal.id)).toMatchObject({ value: { state: 'running' } });
      expect([notifications, seen, r.store.lastSeq()]).toEqual([[], [], before]);
      // The merge caller reports only after the enclosing transaction has returned.
      expect(rowSaved(bus, r.goal.id, saved)).toBe(false);
      refused.mockRestore();
      expect(await reconcileMerged({ store: r.store, bus }, r.repo, { ...r.goal, kind: 'goal' }, options)).toEqual({ ok: true, value: undefined });
      expect(stateOf(r)).toBe('merged');
      expect(seen.map((event) => event.seq)).toEqual([before + 1, before + 2]);
      expect(seen).toMatchObject([{ type: 'task.alert', kind: 'declared' }, { type: 'goal.merged' }]);
      const kept = r.store.recent(['task.alert', 'goal.merged'], 10);
      expect(kept.ok ? kept.value.toSorted((a, b) => a.seq - b.seq) : kept).toEqual(seen);
    } finally { refused.mockRestore(); off(); r.store.close(); }
  });

  it('marks its tasks merged whose branch is in the goal branch', async () => {
    const r = await inGoal((x) => `feat/task-${x.id}`);
    const before = r.store.lastSeq();
    await expect(goalTasksMerged(r.store, () => Promise.resolve(err('git interrupted')), r.repo, r.goal)).rejects.toThrow('git interrupted');
    expect(stateOf(r)).toBe('done');
    expect(r.store.lastSeq()).toBe(before);
    expect(await goalTasksMerged(r.store, gitAsync, r.repo, r.goal)).toEqual([r.id]);
    expect(stateOf(r)).toBe('merged');
    expect(r.store.lastSeq()).toBe(before);
    expect(await goalTasksMerged(r.store, gitAsync, r.repo, r.goal)).toEqual([]);
    expect(r.store.lastSeq()).toBe(before);
  });
  it('leaves a task that never landed on it done', async () => {
    const r = await inGoal(() => 'main');
    expect(await goalTasksMerged(r.store, gitAsync, r.repo, r.goal)).toEqual([]);
    expect(stateOf(r)).toBe('done');
  });
  it('leaves a task of another goal alone', async () => {
    const r = await inGoal((x) => `feat/task-${x.id}`);
    expect(await goalTasksMerged(r.store, gitAsync, r.repo, { ...r.goal, id: 'g99' })).toEqual([]);
    expect(stateOf(r)).toBe('done');
  });
});

/** A finished fix of the ready task on a branch of its own, cut at `from`: one commit past it, or none where `empty`.
 *  Its completion records that commit, as a real fix's does. Says its row and the commit. */
const fixOf = (r: Ready, from: string, o: { readonly empty?: boolean; readonly of?: string; readonly name: string }): { readonly id: string; readonly sha: string } => {
  const sha = o.empty === true ? from : git(r.repo, ['commit-tree', git(r.repo, ['rev-parse', `${from}^{tree}`]).trim(), '-p', from, '-m', `the fix ${o.name}`]).trim();
  git(r.repo, ['update-ref', `refs/heads/fix/${o.name}`, sha]);
  const filed = r.store.addTask(`Fix what the review of task #${r.id} found. Blockers:\n- one`, 'implement');
  if (!filed.ok) throw new Error('no fix');
  expect(r.store.updateTask(filed.value, { reviewOf: o.of ?? r.id, repo: r.repo }).ok).toBe(true);
  const saved = fakeDone(r.store, filed.value, { branch: `fix/${o.name}`, base: from, summary: 'fixed it', repo: r.repo });
  if (!saved.ok) throw saved.error;
  expect(latestCompletion(r.store, filed.value)?.head).toBe(sha);
  return { id: filed.value, sha };
};
const tipOf = (r: Ready): string => git(r.repo, ['rev-parse', `feat/task-${r.id}`]).trim();
/** The task's own merge, saved as its PR's landing saves it before any fix is read. */
const landed = (r: Ready, bus: ReturnType<typeof recording>['bus']): void => {
  const saved = r.store.writeRowEvent({ kind: 'task', id: r.id, patch: { state: 'merged', fromStates: ['done'] } }, { type: 'task.merged', taskId: r.id, branch: `feat/task-${r.id}`, files: [], auto: false, repo: r.repo, at: 1 }, bus.inject);
  expect(saved.ok).toBe(true);
};

// A finished fix must not read `done` for good once the task it fixes has merged, or the board lists it as waiting on a
// merge.
describe('a task whose PR merged', () => {
  /** A task landed at the head one finished fix verified, and the bus its news went on. */
  const withFix = async () => {
    const r = await readyTask();
    const fix = fixOf(r, tipOf(r), { name: 'in-the-pr' }), { bus, seen } = recording(r.store);
    landed(r, bus);
    const task = { id: r.id, head: fix.sha };
    return { r, fix, seen, task, marked: (g: typeof gitAsync = gitAsync) => taskFixesMerged({ store: r.store, bus }, g, r.repo, task) };
  };

  it('takes the finished fix whose verified commit is in the head that merged — and no other, whatever a branch is named', async () => {
    const r = await readyTask();
    const inPr = fixOf(r, tipOf(r), { name: 'in-the-pr' });
    // The independent read's cases: a round finished after the head that merged, taken into the task's branch since —
    // the branch's name now holds it, the merged head never did; a fix that committed nothing; another task's fix.
    const late = fixOf(r, inPr.sha, { name: 'after-the-merge' });
    git(r.repo, ['update-ref', `refs/heads/feat/task-${r.id}`, late.sha]);
    const empty = fixOf(r, inPr.sha, { name: 'empty', empty: true });
    const elsewhere = fixOf(r, tipOf(r), { name: 'elsewhere', of: '9999' });
    const task = { id: r.id, head: inPr.sha };
    const { bus, seen } = recording(r.store);
    try {
      landed(r, bus);
      expect(await taskFixesMerged({ store: r.store, bus }, gitAsync, r.repo, task)).toEqual([inPr.id]);
      expect([inPr, late, empty, elsewhere].map((fix) => board(r.store, fix.id)?.state)).toEqual(['merged', 'done', 'done', 'done']);
      // Only the task itself landed: a carried fix gets no merge event of its own, so no undo and no learned rule.
      expect(seen.filter((e) => e.type === 'task.merged')).toMatchObject([{ taskId: r.id }]);
      // A second reading finds nothing left to mark, and no head is no proof.
      expect(await taskFixesMerged({ store: r.store, bus }, gitAsync, r.repo, task)).toEqual([]);
      expect(await taskFixesMerged({ store: r.store, bus }, gitAsync, r.repo, { id: r.id, head: '' })).toEqual([]);
    } finally { r.store.close(); }
  });

  it('says a fix that landed but whose row could not be saved: it landed, and only the board still reads it done', async () => {
    const { r, fix, seen, marked } = await withFix();
    try {
      const save = r.store.updateTask.bind(r.store);
      vi.spyOn(r.store, 'updateTask').mockImplementation((id, patch) => (id === fix.id && patch.state === 'merged' ? err(new Error('row changed')) : save(id, patch)));
      expect(await marked()).toEqual([]);
      expect(seen.find((e) => e.type === 'task.alert' && e.taskId === fix.id)).toMatchObject({ kind: 'declared', detail: `#${fix.id} landed with #${r.id}, but its row could not be saved, so the board still reads it done: row changed` });
      expect(board(r.store, fix.id)?.state).toBe('done');
    } finally { vi.restoreAllMocks(); r.store.close(); }
  });

  it('is never in the way of the merge already saved: git unread, or a fix that changed while git was read', async () => {
    const { r, fix, marked } = await withFix();
    try {
      // Git cannot be read, or throws: the fix is left unmarked and nothing is thrown.
      expect(await marked(() => Promise.resolve(err('git interrupted')))).toEqual([]);
      expect(await marked(() => Promise.reject(new Error('git gone')))).toEqual([]);
      expect(board(r.store, fix.id)?.state).toBe('done');
      // A fix that changed while git was read — here it now answers to another row — is left as it stands.
      const changed: typeof gitAsync = (cwd, args) => {
        expect(r.store.updateTask(fix.id, { reviewOf: '9999' }).ok).toBe(true);
        return gitAsync(cwd, args);
      };
      expect(await marked(changed)).toEqual([]);
      expect(board(r.store, fix.id)).toMatchObject({ state: 'done', reviewOf: '9999' });
    } finally { r.store.close(); }
  });
});

describe('goal merge confirmation', () => {
  it('keeps every carried child as it was where the goal itself could not be recorded', async () => {
    const r = await inGoal((x) => `feat/task-${x.id}`);
    try {
      await expect(goalTasksMerged(r.store, gitAsync, r.repo, { ...r.goal, finish: () => err(new Error('the goal changed')) })).rejects.toThrow('the goal changed');
      expect(stateOf(r)).toBe('done');
    } finally { r.store.close(); }
  });
});
