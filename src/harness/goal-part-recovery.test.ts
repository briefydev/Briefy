// A goal approved before parts were kept holds until its owner records them on one card (plan S5).
import { createBus } from '../core/events.js';
import { describe, expect, it, vi } from 'vitest';
import type { Plan } from '../core/goal.js';
import { ok } from '../core/result.js';
import type { Store } from '../memory/store.js';
import { LEGACY_HELD, legacyGoal, requireGoalParts } from '../memory/goal-parts.js';
import { fakeDone } from './completion-fixture.js';
import { bootHarness, freshStore, goalRunnerOn } from './fixture.js';
import { goalOf, partsFinished, partsUnfinished } from './accepted-goal-fixture.js';
import { askGoalParts, RECORD } from './goal-part-recovery.js';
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
/** An asker that keeps each card up until the test answers it. */
const cards = () => {
  const up: { questionId: string; text: string; options: readonly string[]; answer: (said: string) => void }[] = [];
  const asker = {
    ask: (text: string, options: readonly string[], extra?: { readonly id?: string }) => new Promise<string>((resolve) => { up.push({ questionId: extra?.id ?? '', text, options, answer: resolve }); }),
    pending: () => up.map((q) => ({ questionId: q.questionId, text: q.text, options: q.options, kind: 'question' as const, at: 0 })),
  };
  return { up, asker };
};
const settle = (): Promise<void> => new Promise((resolve) => { setTimeout(resolve, 0); });

describe('recovering the parts of a goal approved before parts were kept', () => {
  it('holds until the owner records its current tasks, then requires each of them done', async () => {
    const f = legacy(), c = cards(), said: string[] = [];
    try {
      expect(legacyGoal(f.store, goalOf(f.store, f.id))).toBe(true);
      expect(() => requireGoalParts(f.store, goalOf(f.store, f.id))).toThrow(LEGACY_HELD);
      askGoalParts({ store: f.store, bus: f.bus, asker: c.asker }, f.id, (line) => { said.push(line); });
      askGoalParts({ store: f.store, bus: f.bus, asker: c.asker }, f.id, (line) => { said.push(line); });
      expect(c.up).toHaveLength(1);
      expect(c.up[0]?.text).toContain('Keep metadata; reject malformed input.');
      expect(c.up[0]?.text).toContain(`#${f.tasks[0] ?? ''} Build export\n#${f.tasks[1] ?? ''} Build import`);
      c.up[0]?.answer(RECORD);
      await settle();
      expect(said).toEqual([`2 required parts recorded for ${f.id} — /recheck ${f.id} judges it`]);
      const history = requireGoalParts(f.store, goalOf(f.store, f.id));
      expect(history.map((entry) => [entry.value.source, entry.value.parts.map((p) => [p.task.id, p.text])])).toEqual([['recovery', [[f.tasks[0], 'Build export'], [f.tasks[1], 'Build import']]]]);
      expect(legacyGoal(f.store, goalOf(f.store, f.id))).toBe(false);
      expect(fakeDone(f.store, f.tasks[0] ?? '').ok).toBe(true);
      partsUnfinished(f.store, f.id);
      // A worker that takes a recorded task off the goal does not thereby complete it.
      const off = f.store.updateTask(f.tasks[1] ?? '', { goalId: null });
      partsUnfinished(f.store, f.id);
      expect([off.ok, f.store.updateTask(f.tasks[1] ?? '', { goalId: f.id }).ok, fakeDone(f.store, f.tasks[1] ?? '').ok]).toEqual([true, true, true]);
      partsFinished(f.store, f.id);
    } finally { f.store.close(); }
  });

  it('records nothing on a no, or when the goal or its tasks changed after the card was shown', async () => {
    const f = legacy(), c = cards(), said: string[] = [];
    const recovery = { store: f.store, bus: f.bus, asker: c.asker };
    try {
      askGoalParts(recovery, f.id, (line) => { said.push(line); });
      c.up[0]?.answer('leave it held');
      await settle();
      expect(legacyGoal(f.store, goalOf(f.store, f.id))).toBe(true);
      c.up.length = 0;
      askGoalParts(recovery, f.id, (line) => { said.push(line); });
      expect(f.store.updateTask(f.tasks[1] ?? '', { brief: 'Build import, and drop validation' }).ok).toBe(true);
      c.up[0]?.answer(RECORD);
      await settle();
      expect(said).toEqual([`${f.id}'s parts were not recorded: the goal or its tasks changed after its parts card was shown`]);
      expect(() => requireGoalParts(f.store, goalOf(f.store, f.id))).toThrow(LEGACY_HELD);
    } finally { f.store.close(); }
  });

  // The daemon's log, 2026-11-11 to -19, ten times: "the daemon crashed, exiting with 70 to be started again: Error:
  // planned work stopped for shutdown". The stop ended the card's wait with that error, the card said so on a bus that
  // refuses every call after a stop with the same error, and nothing caught what its handler then threw.
  it('leaves no rejection unhandled, and says no failure, when its goal runner stops with the card still up', async () => {
    const h = bootHarness(), f = legacy(['Build export'], h), heard = vi.fn();
    const s = goalRunnerOn(h, { plan: null, answer: null });
    process.on('unhandledRejection', heard);
    try {
      s.goals.resume();
      await vi.waitFor(() => { expect(h.asker.pending().map((q) => q.questionId)).toEqual([`goal-parts-${f.id}`]); });
      s.goals.stop();
      await s.goals.whenIdle?.();
      await settle();
      expect(heard).not.toHaveBeenCalled();
      expect(h.seen.filter((e) => e.type === 'task.alert' && e.detail.includes('parts card failed'))).toHaveLength(0);
    } finally { process.off('unhandledRejection', heard); s.goals.stop(); h.store.close(); }
  });

  it('asks nothing of a goal whose parts its approval kept, and refuses a legacy approval after a recovery', async () => {
    const store = freshStore(), bus = createBus(), c = cards();
    try {
      const made = store.addGoal('Build export', 'Keep metadata.');
      if (!made.ok) throw made.error;
      const plan: Plan = { tasks: [{ line: 'Build export', mode: 'implement', depends_on: [] }] };
      expect(store.updateGoal(made.value, { state: 'awaiting', repo: REPO, plan: JSON.stringify(plan) }).ok).toBe(true);
      const filed = filePlanTasks({ store, bus, pin: () => ok('pinned'), approval: { expected: goalApprovalBasis(store, goalOf(store, made.value)), accepted: plan, report: '' } }, made.value, plan);
      expect(filed.ok).toBe(true);
      askGoalParts({ store, bus, asker: c.asker }, made.value, () => undefined);
      expect([legacyGoal(store, goalOf(store, made.value)), c.up.length]).toEqual([false, 0]);
    } finally { store.close(); }
    const f = legacy(['Build export']), later = cards();
    try {
      askGoalParts({ store: f.store, bus: f.bus, asker: later.asker }, f.id, () => undefined);
      later.up[0]?.answer(RECORD);
      await settle();
      expect(requireGoalParts(f.store, goalOf(f.store, f.id))).toHaveLength(1);
      expect(f.store.writeRowEvent({ kind: 'goal', id: f.id, patch: {} }, { type: 'goal.approved', goalId: f.id, taskIds: f.tasks, repo: REPO, at: Date.now() }, f.bus.inject).ok).toBe(true);
      expect(() => requireGoalParts(f.store, goalOf(f.store, f.id))).toThrow('unknown legacy approval');
    } finally { f.store.close(); }
  });
});
