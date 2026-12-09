// g161's merge must keep main's judgment/crew recovery and the branch's original approval feed.
// Commit ancestry, a clean checkout and the existing suite are verified after the build, never from a test.
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { REPLAYED_EVENTS } from '../core/rpc.js';
import { err, ok, type Result } from '../core/result.js';
import { goalIn, taskIn } from '../memory/store.js';
import { initial, reduce } from '../ui/state.js';
import type { Once } from './answerer.js';
import { removeRow } from './crew.js';
import { filedTask, goalRunnerOn, recordedHarness, settled, type TestHarness } from './fixture.js';
import type { GoalsOptions } from './goals.js';
import { ownerPaused } from './park.js';
import { approveGoal } from './accepted-goal-fixture.js';
import { fakeDone } from './completion-fixture.js';

const BRANCH = 'goal/approval-recovery';
const JUDGMENT = 'A recorded reproduction is needed — /recheck g1 to judge completion again';
const RETRY = ' — /recheck g1 to judge completion again';

/** An approved goal with no active worker: joining and crew removal use the real goal runner. */
const awaitingGoal = (summary: string, state: 'done' | 'failed' = 'done', rungs?: GoalsOptions['rungs']) => {
  const h = recordedHarness();
  const added = h.store.addGoal('recover the approved goal', 'Keep its original approval.');
  if (!added.ok) throw added.error;
  const [original = ''] = approveGoal(h, added.value, ['the originally approved work']);
  const settled = state === 'done' ? fakeDone(h.store, original, { summary: 'the original task report' }) : h.store.updateTask(original, { state, summary: 'the original task report' });
  if (!settled.ok) throw settled.error;
  h.store.updateGoal(added.value, { state: 'awaiting', summary, branch: BRANCH });
  return { ...goalRunnerOn(h, { plan: null, answer: null, ...(rungs === undefined ? {} : { rungs }) }), original };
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

  it('WHEN joined work has nothing runnable under an owner hold, THE SYSTEM SHALL tell the caller it awaits the owner', async () => {
    const summary = ownerPaused('g1');
    const { h, goals, started, original } = awaitingGoal(summary);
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

  it('WHEN crew removal leaves nothing to run, THE SYSTEM SHALL show a completion line with zero failures in live and replayed feeds', async () => {
    const { h, goals, started, original } = awaitingGoal('waiting on #1: the original task stopped', 'failed');
    try {
      const unrelated = filedTask(h, 'another stopped task', { goalId: 'g1', state: 'failed' });
      expect((await removeRow(h, unrelated)).ok).toBe(true);
      await settled();
      expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'awaiting', summary: 'waiting on #1: the original task stopped' });
      expect(h.seen.filter((e) => e.type === 'goal.done')).toEqual([]);
      expect((await removeRow(h, original)).ok).toBe(true);
      await vi.waitFor(() => {
        expect(h.seen.filter((e) => e.type === 'goal.done')).toMatchObject([{ goalId: 'g1', done: 0, failed: 0, notes: 0 }]);
      });
      expect(goalIn(h.store, 'g1')?.state).toBe('done');
      expect(started).toEqual([]);
      for (const { feed } of frontsOf(h)) {
        expect(feed.lines.find((line) => line.kind === 'pair' && line.key === 'goal-done:g1')).toMatchObject({
          subject: 'done', fact: '0 done · 0 failed', ink: 'accent',
        });
      }
      approvalSurvives(h, original);
    } finally {
      goals.stop();
    }
  });

  it.each([
    { line: 'WHEN the continued path fails, THE SYSTEM SHALL report the reviewer error where the caller can see it', answer: err('the reviewer is unavailable'), detail: 'the reviewer is unavailable' },
    { line: 'WHEN the continued path receives unusable input, THE SYSTEM SHALL refuse the invalid judgment and say why', answer: ok('{"verdict":"not met","gap":42}'), detail: 'the reviewer did not answer met or not met with a gap' },
  ])('$line', async ({ answer, detail }) => {
    const ask = vi.fn<Once>().mockResolvedValue(answer);
    const { h, goals, started, original } = awaitingGoal('waiting on #1: the original task stopped', 'failed', () => [{ name: 'scripted:reviewer', ask }]);
    try {
      expect((await removeRow(h, original)).ok).toBe(true);
      const reason = `Goal completion could not be judged: ${detail}${RETRY}`;
      await vi.waitFor(() => {
        expect(h.seen.filter((e) => e.type === 'goal.waiting')).toMatchObject([{ goalId: 'g1', taskId: '', reason }]);
      });
      expect(ask).toHaveBeenCalledOnce();
      expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'awaiting', summary: reason });
      expect(started).toEqual([]);
      expect(h.seen.filter((e) => e.type === 'goal.done')).toEqual([]);
      const feed = h.seen.reduce(reduce, initial('front'));
      expect(feed.lines.find((line) => line.kind === 'pair' && line.subject === 'waits')).toMatchObject({ result: reason });
      approvalSurvives(h, original);
    } finally {
      goals.stop();
    }
  });
});
