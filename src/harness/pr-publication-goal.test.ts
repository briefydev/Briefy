// A released goal checkout still delivers the exact checked artifact, using the goal's own newest outcome.
import { describe, expect, it, onTestFinished } from 'vitest';
import { createBus } from '../core/events.js';
import { existingGoalDone } from './accepted-goal-fixture.js';
import { fakeGoalDone } from './completion-fixture.js';
import { publicationEvidence } from './pr-publication-evidence.js';
import { git, readyTask } from './task-fixture.js';

const judgedGoal = async () => {
  const r = await readyTask();
  onTestFinished(() => { r.store.close(); });
  const added = r.store.addGoal('ship the complete change');
  if (!added.ok) throw added.error;
  const id = added.value, branch = `feat/task-${r.id}`;
  expect(r.store.updateTask(r.id, { goalId: id }).ok).toBe(true);
  expect(r.store.updateGoal(id, { state: 'running', branch, repo: r.repo, worktree: r.path }).ok).toBe(true);
  await existingGoalDone({ store: r.store, bus: createBus() }, id, 'checked change');
  return { ...r, goalId: id, head: git(r.path, ['rev-parse', 'HEAD']).trim() };
};

describe('goal publication evidence', () => {
  it('reads the newest outcome for this goal even though goal events carry no taskId', async () => {
    const r = await judgedGoal();
    expect(r.store.events(r.goalId, 1, ['goal.done'])).toEqual({ ok: true, value: [] });
    const first = r.store.goalDone(r.goalId);
    expect(first).toMatchObject({ value: { goalId: r.goalId, summary: 'checked change' } });
    expect(r.store.goalDone('g404')).toEqual({ ok: true, value: null });
    expect(r.store.updateGoal(r.goalId, { state: 'running' }).ok).toBe(true);
    expect(fakeGoalDone(r.store, r.goalId, 'newest judgment').ok).toBe(true);
    expect(r.store.goalDone(r.goalId)).toMatchObject({ value: { summary: 'newest judgment' } });
    expect(publicationEvidence(r.store, r.goalId, r.head)).toMatchObject({ ok: true, value: { disposition: 'passing' } });
  });

  it('retains its complete proof through checkout cleanup and rejects another commit', async () => {
    const r = await judgedGoal();
    const before = publicationEvidence(r.store, r.goalId, r.head);
    expect(before.ok).toBe(true);
    expect(r.store.updateGoal(r.goalId, { worktree: `${r.path}-replacement` }).ok).toBe(true);
    expect(publicationEvidence(r.store, r.goalId, r.head).ok).toBe(false);
    expect(r.store.updateGoal(r.goalId, { worktree: '' }).ok).toBe(true);
    expect(publicationEvidence(r.store, r.goalId, r.head)).toEqual(before);
    expect(publicationEvidence(r.store, r.goalId, 'c'.repeat(40)).ok).toBe(false);
  });

  // A hold on a finished goal is written after its summary (`dispose-goal.ts holdGoal`), and `/pr gN` was then refused
  // for good: "goal completion evidence no longer matches its outcome".
  it('keeps its proof through Briefy’s own hold note, once or twice, and through no other change of the summary', async () => {
    const { store, goalId, head } = await judgedGoal();
    const proofWith = (summary: string): ReturnType<typeof publicationEvidence> => {
      expect(store.updateGoal(goalId, { summary }).ok).toBe(true);
      return publicationEvidence(store, goalId, head);
    };
    const judged = proofWith('checked change');
    expect(judged).toMatchObject({ ok: true });
    for (const held of ['checked change · not taken — its review is not clean', 'checked change · not taken — its review is not clean · not taken — full-auto is off']) expect(proofWith(held)).toEqual(judged);
    for (const other of ['another change · not taken — its review is not clean', 'checked change, and more', 'not taken — its review is not clean', 'checked change not taken — joined on']) expect([other, proofWith(other).ok]).toEqual([other, false]);
  });

  it('rejects a replacement child with the same request and report', async () => {
    const r = await judgedGoal();
    const crew = r.store.goalTasks(r.goalId);
    if (!crew.ok) throw crew.error;
    const replaced = { ...r.store, goalTasks: () => ({ ok: true as const, value: crew.value.map((row) => ({ ...row, at: row.at + 1 })) }) };
    expect(publicationEvidence(r.store, r.goalId, r.head).ok).toBe(true);
    expect(publicationEvidence(replaced, r.goalId, r.head).ok).toBe(false);
  });

  it.each(['owner words', 'child request', 'receipt header'])('rejects changed %s after cleanup', async (change) => {
    const r = await judgedGoal();
    expect(r.store.updateGoal(r.goalId, { worktree: '' }).ok).toBe(true);
    if (change === 'owner words') expect(r.store.updateGoal(r.goalId, { owner: 'also ship another feature' }).ok).toBe(true);
    if (change === 'child request') expect(r.store.updateTask(r.id, { brief: 'changed child request' }).ok).toBe(true);
    if (change === 'receipt header') {
      const done = r.store.goalDone(r.goalId);
      if (!done.ok || done.value?.completion === undefined) throw new Error('missing goal completion');
      const receipt = r.store.findReceipt(done.value.completion);
      if (!receipt.ok || receipt.value === null) throw new Error('missing receipt');
      expect(r.store.keepReceipt({ ...receipt.value, head: 'd'.repeat(40) }).ok).toBe(true);
    }
    expect(publicationEvidence(r.store, r.goalId, r.head).ok).toBe(false);
  });
});
