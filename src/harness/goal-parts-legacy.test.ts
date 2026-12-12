// A goal approved before parts were kept (plan S5): judged from its tasks as they are, never held for its parts.
import { createBus } from '../core/events.js';
import { describe, expect, it, vi } from 'vitest';
import type { Plan } from '../core/goal.js';
import { ok } from '../core/result.js';
import type { Store } from '../memory/store.js';
import { LEGACY_PARTS, legacyGoal, partsOrRows, requireGoalParts } from '../memory/goal-parts.js';
import { fakeDone, recordLegacyParts } from './completion-fixture.js';
import { bootHarness, freshStore, goalRunnerOn } from './fixture.js';
import { goalOf, partsFinished, partsUnfinished } from './accepted-goal-fixture.js';
import { filePlanTasks, goalApprovalBasis } from './goal-plan-filing.js';

const REPO = '/legacy-parts';
/** A goal as an older Briefy left it: its tasks filed on it, its approval naming no part receipt. */
const filedGoal = (store: Store, line: string, owner: string): string => {
  const made = store.addGoal(line, owner);
  expect(made.ok && store.updateGoal(made.value, { repo: REPO }).ok).toBe(true);
  return made.ok ? made.value : '';
};
const legacy = (briefs: readonly string[] = ['Build export', 'Build import'], on: { readonly store: Store; readonly bus: ReturnType<typeof createBus> } = { store: freshStore(), bus: createBus() }) => {
  const { store, bus } = on;
  const id = filedGoal(store, 'Build export and import', 'Keep metadata; reject malformed input.');
  const tasks = briefs.map((brief) => {
    const task = store.addTask(brief, 'implement');
    if (!task.ok) throw task.error;
    expect(store.updateTask(task.value, { goalId: id, repo: REPO }).ok).toBe(true);
    return task.value;
  });
  expect(store.writeRowEvent({ kind: 'goal', id, patch: { state: 'running' } }, { type: 'goal.approved', goalId: id, taskIds: tasks, repo: REPO, at: Date.now() }, bus.inject).ok).toBe(true);
  return { store, bus, id, tasks };
};
describe('a goal approved before parts were kept', () => {
  // Owner, 2026-12-05: Briefy's own bookkeeping never holds work. The goal runner asked a parts card of every such goal,
  // and its completion waited on the answer; it is judged from its tasks as they are now, and nothing is asked.
  it('runs on judged from its tasks, done only once they are, and asks nothing', async () => {
    const h = bootHarness(), f = legacy(['Build export'], h);
    const s = goalRunnerOn(h, { plan: null, answer: null });
    try {
      expect(legacyGoal(h.store, goalOf(h.store, f.id))).toBe(true);
      expect(partsOrRows(h.store, goalOf(h.store, f.id))).toEqual({ parts: [], unread: LEGACY_PARTS });
      partsUnfinished(h.store, f.id);
      s.goals.resume();
      await vi.waitFor(() => { expect(s.started.map((t) => t.taskId)).toEqual(f.tasks); });
      expect(h.asker.pending()).toEqual([]);
      expect(fakeDone(h.store, f.tasks[0] ?? '').ok).toBe(true);
      partsFinished(h.store, f.id);
    } finally { s.goals.stop(); h.store.close(); }
  });

  it('requires each recorded part done, and a worker taking one off the goal does not complete it', () => {
    const f = legacy();
    try {
      expect(() => requireGoalParts(f.store, goalOf(f.store, f.id))).toThrow(LEGACY_PARTS);
      expect(recordLegacyParts(f, f.id)).toBe(2);
      const history = requireGoalParts(f.store, goalOf(f.store, f.id));
      expect(history.map((entry) => [entry.value.source, entry.value.parts.map((p) => [p.task.id, p.text])])).toEqual([['recovery', [[f.tasks[0], 'Build export'], [f.tasks[1], 'Build import']]]]);
      expect(legacyGoal(f.store, goalOf(f.store, f.id))).toBe(false);
      expect(fakeDone(f.store, f.tasks[0] ?? '').ok).toBe(true);
      partsUnfinished(f.store, f.id);
      const off = f.store.updateTask(f.tasks[1] ?? '', { goalId: null });
      partsUnfinished(f.store, f.id);
      expect([off.ok, f.store.updateTask(f.tasks[1] ?? '', { goalId: f.id }).ok, fakeDone(f.store, f.tasks[1] ?? '').ok]).toEqual([true, true, true]);
      partsFinished(f.store, f.id);
    } finally { f.store.close(); }
  });

  it('is no legacy goal where its approval kept its parts, and refuses a legacy approval after its parts were recorded', () => {
    const store = freshStore(), bus = createBus();
    try {
      const made = store.addGoal('Build export', 'Keep metadata.');
      if (!made.ok) throw made.error;
      const plan: Plan = { tasks: [{ line: 'Build export', mode: 'implement', depends_on: [] }] };
      expect(store.updateGoal(made.value, { state: 'awaiting', repo: REPO, plan: JSON.stringify(plan) }).ok).toBe(true);
      const filed = filePlanTasks({ store, bus, pin: () => ok('pinned'), approval: { expected: goalApprovalBasis(store, goalOf(store, made.value)), accepted: plan, report: '' } }, made.value, plan);
      expect([filed.ok, legacyGoal(store, goalOf(store, made.value))]).toEqual([true, false]);
    } finally { store.close(); }
    const f = legacy(['Build export']);
    try {
      recordLegacyParts(f, f.id);
      expect(requireGoalParts(f.store, goalOf(f.store, f.id))).toHaveLength(1);
      expect(f.store.writeRowEvent({ kind: 'goal', id: f.id, patch: {} }, { type: 'goal.approved', goalId: f.id, taskIds: f.tasks, repo: REPO, at: Date.now() }, f.bus.inject).ok).toBe(true);
      expect(() => requireGoalParts(f.store, goalOf(f.store, f.id))).toThrow('unknown legacy approval');
    } finally { f.store.close(); }
  });
});
