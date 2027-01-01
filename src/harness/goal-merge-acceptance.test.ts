// g161's merge must keep main's judgment/crew recovery and the branch's original approval feed.
// Commit ancestry, a clean checkout and the existing suite are verified after the build, never from a test.
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { REPLAYED_EVENTS } from '../core/rpc.js';
import { ok, type Result } from '../core/result.js';
import { goalIn, taskIn } from '../memory/store.js';
import { initial, reduce } from '../ui/state.js';
import { removeRow } from './crew.js';
import { filedTask, goalRunnerOn, recordedHarness, settled, type TestHarness } from './fixture.js';
import { ownerPaused } from './park.js';
import { approveGoal } from './accepted-goal-fixture.js';
import { fakeDone } from './completion-fixture.js';

const BRANCH = 'goal/approval-recovery';
const JUDGMENT = 'A recorded reproduction is needed — /recheck g1 to judge completion again';

/** An approved goal with no active worker: joining and crew removal use the real goal runner. */
const awaitingGoal = (summary: string, state: 'done' | 'failed' = 'done') => {
  const h = recordedHarness();
  const added = h.store.addGoal('recover the approved goal', 'Keep its original approval.');
  if (!added.ok) throw added.error;
  const [original = ''] = approveGoal(h, added.value, ['the originally approved work']);
  const settled = state === 'done' ? fakeDone(h.store, original, { summary: 'the original task report' }) : h.store.updateTask(original, { state, summary: 'the original task report' });
  if (!settled.ok) throw settled.error;
  h.store.updateGoal(added.value, { state: 'awaiting', summary, branch: BRANCH });
  return { ...goalRunnerOn(h, { plan: null, answer: null }), original };
};

/** The two readers of the same events: the open front and a newly attached front. */
const frontsOf = (h: TestHarness) => {
  const replay = h.store.recent(REPLAYED_EVENTS, 100);
  if (!replay.ok) throw replay.error;
  return [h.seen, replay.value].map((events) => ({ events, feed: events.reduce(reduce, initial('front')) }));
};

/** These main-side continuations keep legacy reopening state-only and retain the original approval. */
const approvalSurvives = (h: TestHarness, original: string): void => {
  for (const { events, feed } of frontsOf(h)) {
    expect(events.filter((e) => e.type === 'goal.approved' || e.type === 'goal.resumed')).toMatchObject([
      { type: 'goal.approved', goalId: 'g1', taskIds: [original] },
    ]);
    expect(feed.lines.find((line) => line.kind === 'pair' && line.key === 'approved:g1')).toMatchObject({ result: `#${original}` });
  }
};

describe('g161 merge acceptance', () => {
  it('WHEN a value crosses the joined-goal boundary, THE SYSTEM SHALL return a typed result and dispatch a goal awaiting judgment without rewriting approval', async () => {
    const { h, goals, started, original } = awaitingGoal(JUDGMENT);
    try {
      const joined = goals.join('g1', 'record the missing reproduction', 'implement');
      expectTypeOf(joined).toEqualTypeOf<Result<string, string>>();
      expect(joined).toEqual(ok(`→ implement #2 on goal g1 · starts from ${BRANCH}, lands back on it`));
      expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'running', summary: JUDGMENT });
      await vi.waitFor(() => { expect(started.map((row) => row.taskId)).toEqual(['2']); });
      expect(taskIn(h.store, '2')).toMatchObject({ goalId: 'g1', dependsOn: '[]', mode: 'implement' });
      approvalSurvives(h, original);
    } finally {
      goals.stop();
    }
  });

  it('WHEN joined work has nothing runnable under a user hold, THE SYSTEM SHALL tell the caller it awaits the user', async () => {
    const summary = ownerPaused('g1');
    const { h, goals, started, original } = awaitingGoal(summary);
    h.store.updateGoal('g1', { heldBy: 'user' });
    try {
      expect(goals.join('g1', 'record the missing reproduction', 'implement')).toEqual(ok(
        `→ implement #2 on goal g1 · starts from ${BRANCH} once g1 goes on — it awaits you, lands back on it`,
      ));
      await settled();
      expect(started).toEqual([]);
      expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'awaiting', summary });
      expect(taskIn(h.store, '2')).toMatchObject({ state: 'queued', goalId: 'g1' });
      approvalSurvives(h, original);
    } finally {
      goals.stop();
    }
  });

  it('WHEN the user has removed every part before its work landed, THE SYSTEM SHALL end the goal as not met, saying so, with no part counted as failed and nothing started', async () => {
    const { h, goals, started, original } = awaitingGoal('waiting on #1: the original task stopped', 'failed');
    try {
      const unrelated = filedTask(h, 'another stopped task', { goalId: 'g1', state: 'failed' });
      expect((await removeRow(h, unrelated)).ok).toBe(true);
      await settled();
      expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'awaiting', summary: 'waiting on #1: the original task stopped' });
      expect(h.seen.filter((e) => e.type === 'goal.done')).toEqual([]);
      const ids = (): readonly string[] => { const rows = h.store.tasks(); return rows.ok ? rows.value.map((r) => r.id) : []; };
      const filed = ids();
      expect((await removeRow(h, original)).ok).toBe(true);
      // It ends, never waits: its branch holds none of the work, so it is not met, and the note says why.
      const said = `every part was stopped or removed by you; none of its work is on the goal branch — /resume ${unrelated} puts it back`;
      await vi.waitFor(() => {
        expect(h.seen.filter((e) => e.type === 'goal.done')).toMatchObject([{ goalId: 'g1', state: 'failed', done: 0, failed: 0, notes: 0 }]);
      });
      expect([goalIn(h.store, 'g1')?.state, goalIn(h.store, 'g1')?.summary.startsWith(said)]).toEqual(['failed', true]);
      // Nothing of it was started or filed to close the gap: the user took every part away.
      await settled();
      expect([started, ids()]).toEqual([[], filed]);
      for (const { feed } of frontsOf(h)) {
        // Not met, with nothing failed and nothing wrong on its branch; the note says why, and no merge is offered.
        const line = feed.lines.find((l) => l.kind === 'pair' && l.key === 'goal-done:g1');
        expect(line).toMatchObject({ subject: 'not met', fact: '0 done · 0 failed' });
        const result = line?.kind === 'pair' ? line.result : '';
        expect([result.startsWith(said), result.endsWith('→ /report g1')]).toEqual([true, true]);
      }
      approvalSurvives(h, original);
    } finally {
      goals.stop();
    }
  });
});
