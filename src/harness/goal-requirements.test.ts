import { describe, expect, it, vi } from 'vitest';
import { err } from '../core/result.js';
import { protectedTaskGoal } from './goal-requirements.js';
import { BRIEF } from '../core/budgets.js';
import { buildBrief } from './brief.js';
import { OWNERS_SEGMENT } from '../core/brief.js';
import { goalRequest } from '../memory/goal-completion.js';
import { goalRequirements, taskGoalRequirements } from '../memory/goal-requirements.js';
import { fileParentGoal } from './accounting-parent.js';
import { keepOwner } from './plan-card.js';
import { recordedHarness } from './fixture.js';

/** A goal in `goalRepo` with one protected task in `/protected-goal`. */
const fixture = (goalRepo = '/protected-goal') => {
  const h = recordedHarness();
  const constraint = `${'Preserve compatibility and keyboard behavior. '.repeat(5)}Never deploy this goal.`;
  const request = h.store.takeRequest('', 'original-input', 'Build export and import with every constraint.');
  if (!request.ok) throw request.error;
  const made = fileParentGoal(h.store, { origin: { kind: 'typed', ref: 'original-input' }, line: 'Build export and import', owner: constraint, parent: { repo: '', ref: 'original-input', at: request.value.request.at, origin: 'front' } });
  if (!made.ok) throw made.error;
  const goal = h.store.goal(made.value);
  if (!goal.ok || goal.value === null) throw new Error('missing goal');
  const task = h.store.addTask(`Build import\nDone when: reject malformed data\nConstraint: ${constraint}`, 'implement');
  if (!task.ok) throw task.error;
  expect(h.store.updateGoal(made.value, { repo: goalRepo }).ok).toBe(true);
  expect(h.store.updateTask(task.value, { goalId: made.value, repo: '/protected-goal' }).ok).toBe(true);
  const original = h.store.task(task.value);
  if (!original.ok || original.value === null) throw new Error('missing task');
  h.bus.emit({ type: 'task.created', taskId: task.value, brief: original.value.brief, compiled: null });
  return { ...h, goal: goal.value, taskId: task.value, constraint, original: original.value.brief };
};

describe('protected goal requirements', () => {
  it('keeps full original parts when summaries, replacement plans and checkpoints omit them', () => {
    const f = fixture();
    try {
      expect(f.store.updateTask(f.taskId, { brief: 'Only export remains', summary: 'all complete', state: 'failed' }).ok).toBe(true);
      expect(f.store.updateGoal(f.goal.id, { plan: '{"tasks":[]}' }).ok).toBe(true);
      const protectedWords = goalRequirements(f.store, f.goal);
      expect(protectedWords).toContain(f.original);
      expect(protectedWords).toContain(f.constraint);
      expect(protectedWords).not.toContain('Only export remains');
      expect(protectedWords).toContain('original-input');
      const brief = buildBrief(f.store, { repo: '/protected-goal', taskId: f.taskId, line: 'Only export remains', handoff: 'done: import does not matter' });
      expect(brief.text).toContain(f.constraint);
      expect(brief.text.split(f.constraint)).toHaveLength(2);
      expect(brief.text).toContain('Original goal line:\nBuild export and import');
      expect(brief.droppedItems["owner's word"]).toEqual([]);
    } finally { f.store.close(); }
  });

  it('keeps owner steering and removal explicit and invalidates the previous completion basis', () => {
    const f = fixture();
    try {
      const before = goalRequest(f.store, f.goal);
      expect(keepOwner(f.store, f.goal, 'Import is no longer required; export alone is now the goal.', f.bus).ok).toBe(true);
      expect(f.store.updateTask(f.taskId, { state: 'failed', dismissedAt: 42 }).ok).toBe(true);
      const current = f.store.goal(f.goal.id);
      if (!current.ok || current.value === null) throw new Error('missing steered goal');
      expect(goalRequest(f.store, current.value)).not.toBe(before);
      expect(taskGoalRequirements(f.store, f.taskId)).toContain('Import is no longer required');
      expect(goalRequirements(f.store, current.value)).toContain('removed by owner');
      expect(goalRequirements(f.store, current.value)).toContain(f.original);
    } finally { f.store.close(); }
  });

  it('holds a real repository mismatch but preserves blank legacy identities and canonical aliases', () => {
    const f = fixture();
    try {
      expect(f.store.updateGoal(f.goal.id, { repo: '' }).ok).toBe(true);
      expect(f.store.updateTask(f.taskId, { repo: '' }).ok).toBe(true);
      const legacy = f.store.addTask('legacy import', 'implement');
      if (!legacy.ok) throw legacy.error;
      expect(f.store.updateTask(legacy.value, { goalId: f.goal.id }).ok).toBe(true);
      expect(taskGoalRequirements(f.store, legacy.value)).toContain(f.constraint);
      expect(taskGoalRequirements(f.store, f.taskId)).toContain(f.constraint);
      expect(f.store.updateGoal(f.goal.id, { repo: '/protected-goal/' }).ok).toBe(true);
      expect(f.store.updateTask(f.taskId, { repo: '/protected-goal' }).ok).toBe(true);
      expect(taskGoalRequirements(f.store, f.taskId)).toContain(f.constraint);
      expect(f.store.updateTask(f.taskId, { repo: '/different-repository' }).ok).toBe(true);
      expect(() => taskGoalRequirements(f.store, f.taskId)).toThrow('different repositories');
    } finally { f.store.close(); }
  });

  it('builds briefs through repository aliases and holds a true mismatch without disclosure', () => {
    const f = fixture('/protected-goal/');
    try {
      const reference = f.store.insertMemory({ kind: 'reference', text: 'Import compatibility reference', repo: '/protected-goal', tags: [`goal:${f.goal.id}`], source: 'fixture' });
      if (!reference.ok) throw reference.error;
      const input = { taskId: f.taskId, line: 'Build import' };
      const direct = buildBrief(f.store, { ...input, repo: '/protected-goal' });
      const alias = buildBrief(f.store, { ...input, repo: '/protected-goal/' });
      expect(alias).toEqual(direct);
      expect(alias.recalled).toContain(reference.value);
      expect(alias.text).toContain(f.constraint);
      expect(alias.text.split(f.constraint)).toHaveLength(2);
      expect(alias.text).toContain('Original goal line:\nBuild export and import');
      const mismatch = () => buildBrief(f.store, { ...input, repo: '/different-repository' });
      expect(mismatch).toThrow('protected task belongs to a different repository; no brief was built');
      expect(mismatch).not.toThrow(f.constraint);
      const blank = buildBrief(f.store, { ...input, repo: '' });
      expect(blank.text).not.toContain(f.constraint);
      expect(blank.text).not.toContain('Original goal line:');
    } finally { f.store.close(); }
  });

  // The owner, 2026-12-05: oversized owner requirements are carried whole, never failed or dropped.
  it('carries requirements that name secrets with only a key Briefy holds hidden, and oversized ones whole', () => {
    const f = fixture();
    try {
      const key = `sk-${'a1'.repeat(10)}`;
      vi.stubEnv('OPENAI_API_KEY', key);
      expect(f.store.updateGoal(f.goal.id, { owner: `login: redirect loop · read the database URL from .env · rename GITHUB_TOKEN · key ${key}` }).ok).toBe(true);
      const words = protectedTaskGoal(f.store, f.taskId);
      expect([words.includes('login: redirect loop · read the database URL from .env · rename GITHUB_TOKEN · key [secret hidden]'), words.includes(key)]).toEqual([true, false]);
      const owner = 'Preserve every required part. '.repeat(BRIEF.total);
      expect(f.store.updateGoal(f.goal.id, { owner }).ok).toBe(true);
      const brief = buildBrief(f.store, { repo: '/protected-goal', taskId: f.taskId, line: 'Build import' });
      expect(brief.text).toContain(owner.trim());
      expect(brief.droppedItems[OWNERS_SEGMENT]).toEqual([]);
    } finally { f.store.close(); vi.unstubAllEnvs(); }
  });

  it('holds unreadable or replaced original references instead of trusting a checkpoint', () => {
    const f = fixture();
    try {
      const found = vi.spyOn(f.store, 'findRequest');
      found.mockReturnValueOnce(err(new Error('original unavailable')));
      expect(() => taskGoalRequirements(f.store, f.taskId)).toThrow('original unavailable');
      found.mockReturnValueOnce({ ok: true, value: null });
      expect(() => taskGoalRequirements(f.store, f.taskId)).toThrow('missing or replaced');
    } finally { f.store.close(); }
  });
});
