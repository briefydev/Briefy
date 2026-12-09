import { approveGoal, finishAcceptedParts } from './accepted-goal-fixture.js';
// S151/S178: a goal that failed stayed failed until new work was filed on it. A goal failed on load timeouts (g23:
// cli.test 26.5 s, 21/21 alone) had no way to run its own checks again, and a task of it resumed and landed (#535 on
// g27) went onto its branch with the goal still saying failed. `/recheck gN` and `goal.recheck` run them again, and a
// task landing on a failed goal does too — its tasks as they are, nothing new filed.
import { afterEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { sleep } from '../core/time.js';
import type { GoalRow } from '../memory/store.js';
import { bootHarness, goalRunnerOn, offlineFront, reportDone, turnText, workerStarted, type GoalSession } from './fixture.js';
import { handlersFor } from './handlers.js';
import { unfinishedWhy } from './merge-wait.js';
import { ok } from '../core/result.js';
import * as daemonGit from '../workers/daemon-git.js';
import * as goalCheck from './goal-check.js';
import * as landing from './landing.js';
import { fakeCompletionTree } from './model-fixture.js';

const WAIT = { timeout: 15_000 } as const;
/** Long enough for a second report to have been written, were one coming. */
const SETTLE_MS = 200;

const PLAN = '{"tasks":[{"line":"add the auth middleware","depends_on":[]},{"line":"add the login route","depends_on":[]}]}';
const RED = 'its branch fails its own checks: test ✗';
/** A goal's checkout no git touches here: landing and its branch's checks are stand-ins (`branchChecks`). */
const STAND_IN = { branch: 'goal/auth', worktree: '/stand-in-goal', base: 'base' } as const;
/** The reply names the work by its own words (`workNamed`), never `goal gN`. */
const AUTH = '“add auth to the api”';
const again = (named: string): string => `${named} checks its branch again — its tasks as they are, nothing new filed; it reports when that is done`;

/** The scheduler is asynchronous by design (landing is git): what `read` gives, once it gives `want`. */
const reach = (read: () => unknown, want: unknown): Promise<void> => vi.waitFor(() => { expect(read()).toEqual(want); }, WAIT);
const reports = (s: GoalSession): number => s.h.seen.filter((e) => e.type === 'goal.done').length;
const goal = (s: GoalSession): GoalRow | undefined => { const g = s.h.store.goals(); return g.ok ? g.value[0] : undefined; };
const taskStates = (s: GoalSession): readonly string[] => { const t = s.h.store.tasks(); return t.ok ? t.value.map((r) => r.state) : []; };
/** No more reports than `n`, a while after the last one: nothing ran twice. */
const quiet = async (s: GoalSession, n: number): Promise<void> => {
  await sleep(SETTLE_MS);
  expect(reports(s)).toBe(n);
  expect(s.h.seen.filter((e) => e.type === 'goal.approved')).toHaveLength(1);
  expect(s.h.seen.filter((e) => e.type === 'goal.resumed')).toEqual([]);
  s.goals.stop();
};

afterEach(() => { vi.restoreAllMocks(); });

/** Its branch's own checks red for the first `red` reports, then green; nothing lands or integrates by git, and the
 *  `unlanded` work is what the landing says is not on the branch. */
const branchChecks = (red: number, text = 'test ✗', unlanded: readonly string[] = []): MockInstance<typeof goalCheck.verifiedGoal> => {
  fakeCompletionTree();
  const real = landing.createLanding;
  vi.spyOn(landing, 'createLanding').mockImplementation((o) => ({ ...real(o), land: () => Promise.resolve(), docs: () => Promise.resolve(false), notIntegrated: () => Promise.resolve(unlanded) }));
  const checks = vi.spyOn(goalCheck, 'verifiedGoal').mockResolvedValue({ passed: true, text: 'test ✓' });
  for (let i = 0; i < red; i += 1) checks.mockResolvedValueOnce({ passed: false, text });
  return checks;
};
const bothDone = (s: GoalSession): void => { reportDone(s.h, '1'); reportDone(s.h, '2'); };

/** The goal filed and both its tasks started; `then` is what happens to them, and the goal reports `ends`. */
const goalWith = async (then?: (s: GoalSession) => void, ends?: string): Promise<GoalSession> => {
  const s = goalRunnerOn(bootHarness(), { plan: PLAN, answer: 'y' });
  s.goals.plan('add auth to the api');
  await reach(() => s.started.length, 2);
  if (then === undefined) return s;
  then(s);
  await reach(() => goal(s)?.state, ends);
  return s;
};
const reportedDone = (): Promise<GoalSession> => goalWith(bothDone, 'done');
/** What a load timeout leaves (g23): every task done, the branch's own check red once. A goal is failed by its branch
 *  alone: a task that failed is waited on, and one removed from the crew is no failure of it (g171). */
const failedOnLoad = async (): Promise<GoalSession> => {
  const s = await reportedDone();
  s.h.store.updateGoal('g1', { state: 'running' });
  s.h.store.updateGoal('g1', { state: 'failed', summary: RED });
  return s;
};

/** The re-check asked by hand, answered, and its report in. */
const rechecked = async (s: GoalSession): Promise<void> => {
  const summary = goal(s)?.summary;
  expect(s.goals.recheck('g1')).toEqual({ ok: true, value: again(AUTH) });
  expect(goal(s)?.summary).toBe(summary);
  await reach(() => reports(s), 2);
};

describe('a goal whose work has not reached its branch', () => {
  // g217 (2026-10-29): a task's fix sat off the branch behind its review, and the goal ran its branch's tests five times
  // in an hour on old code — each could only fail on what had not changed.
  it('fails as not integrated and runs no branch check', async () => {
    const checks = branchChecks(0, 'test ✓', ['#2 (feat/login)']);
    const s = await goalWith((started) => { started.h.store.updateGoal('g1', STAND_IN); bothDone(started); }, 'failed');
    expect(goal(s)?.summary.startsWith('not integrated: #2 (feat/login)')).toBe(true);
    expect(checks).not.toHaveBeenCalled();
    await quiet(s, 1);
  });
});

describe('a failed goal checked again by hand', () => {
  it('clears its failure when the checks pass now, and files and starts nothing', async () => {
    const s = await failedOnLoad();
    const created = s.h.seen.filter((e) => e.type === 'task.created').length;
    await rechecked(s);
    expect([goal(s)?.state, goal(s)?.summary.includes(RED)]).toEqual(['done', false]);
    expect([s.started.length, s.h.seen.filter((e) => e.type === 'task.created').length, taskStates(s)]).toEqual([2, created, ['done', 'done']]);
    await quiet(s, 2);
  });

  it('records the new failure and stays failed when the checks fail again', async () => {
    branchChecks(1);
    const s = await failedOnLoad();
    s.h.store.updateGoal('g1', { ...STAND_IN, summary: 'an older report' });
    await rechecked(s);
    expect([goal(s)?.state, goal(s)?.summary.startsWith(RED)]).toEqual(['failed', true]);
    expect(s.h.seen.findLast((e) => e.type === 'goal.done')).toMatchObject({ done: 2, failed: 1 });
    expect(taskStates(s)).toEqual(['done', 'done']);
    await quiet(s, 2);
  });

  it('refuses what is not a failed goal, and says why', async () => {
    const s = await reportedDone();
    const refusals = (): readonly unknown[] => ['', '3', 'g9', 'g1'].map((id) => s.goals.recheck(id));
    expect(refusals()).toEqual([
      { ok: false, error: 'name the goal to check again: /recheck g1' },
      { ok: false, error: '3 is not a goal — a goal is gN, as /recheck g1' },
      { ok: false, error: 'no goal g9' },
      { ok: false, error: `${AUTH} is done — its checks passed; only failed work is checked again` },
    ]);
    s.h.store.updateGoal('g1', { state: 'merged' });
    expect(s.goals.recheck('g1')).toEqual({ ok: false, error: `${AUTH} is merged — only failed work is checked again` });
    await quiet(s, 1);
  });

  it('reuses a run already under way: no second check, one report', async () => {
    const s = await goalWith();
    expect(s.goals.recheck('g1')).toEqual({ ok: true, value: `${AUTH} is running already — the run under way checks its branch and reports; nothing more started` });
    bothDone(s);
    await reach(() => goal(s)?.state, 'done');
    await quiet(s, 1);
  });

  it('runs once for two requests back to back', async () => {
    const s = await failedOnLoad();
    const answers = [s.goals.recheck('g1'), s.goals.recheck('g1')].map((r) => (r.ok ? r.value.split(' — ')[0] : r.error));
    expect(answers).toEqual([`${AUTH} checks its branch again`, `${AUTH} is running already`]);
    await reach(() => reports(s), 2);
    await quiet(s, 2);
  });
});

// 2026-10-27, g169: its branch reached main inside g173, and its re-check read its change from main's tip, which held it:
// "nothing was committed — the branch is exactly its base", failed. A goal whose branch is in main is merged.
describe('a goal checked again once its branch is already in main', () => {
  it('is merged, as landed work is, and never judged from main’s tip', async () => {
    const judged = branchChecks(1, 'committed ✗ (nothing was committed — the branch is exactly its base)');
    const s = await failedOnLoad();
    s.h.store.updateGoal('g1', STAND_IN);
    // git says: main is the landing branch, the goal's own commit is past its base, and main holds it.
    vi.spyOn(daemonGit, 'daemonGit').mockImplementation((_repo, args) => Promise.resolve(ok(args[0] === 'symbolic-ref' ? 'origin/main' : args[0] === 'rev-list' ? 'work-commit' : '')));
    expect(s.goals.recheck('g1')).toEqual({ ok: true, value: again(AUTH) });
    await reach(() => goal(s)?.state === 'merged' || reports(s) === 2, true);
    expect([goal(s)?.state, reports(s), judged.mock.calls.length]).toEqual(['merged', 1, 0]);
    await quiet(s, 1);
  });
});

describe('a task landing on a failed goal', () => {
  it('reopens it after a resume: the goal reports again, done once the task is in', async () => {
    const s = await failedOnLoad();
    workerStarted(s.h.bus, '1');
    reportDone(s.h, '1');
    await reach(() => [reports(s), goal(s)?.state], [2, 'done']);
    expect(s.started).toHaveLength(2);
    await quiet(s, 2);
  });

  it('and a re-check asked as it lands make one run, not two', async () => {
    const s = await failedOnLoad();
    reportDone(s.h, '1');
    expect(s.goals.recheck('g1').ok).toBe(true);
    await reach(() => goal(s)?.state, 'done');
    await quiet(s, 2);
  });
});

describe('a failed goal that will not merge', () => {
  it('names the way to check it again', () => {
    const report = JSON.stringify({ notes: [RED], tasks: [] });
    expect(unfinishedWhy(bootHarness().store, { id: 'g3', kind: 'goal', state: 'failed', report })).toBe(`goal g3 failed — ${RED} · /report g3 reads it all; /recheck g3 checks its branch again, as work filed on it or a task of it landing does`);
  });
});

describe('the typed command and the RPC', () => {
  it('are one re-check: the same answers, each run reporting', async () => {
    const b = await offlineFront();
    const call = handlersFor(b).handlers.get('goal.recheck');
    const g = b.store.addGoal('ship it');
    if (!g.ok) throw new Error('no goal');
    approveGoal(b, g.value, ['the accepted work']);
    finishAcceptedParts(b.store, g.value);
    b.store.updateGoal(g.value, { state: 'failed', summary: RED });
    const heard: string[] = [];
    b.bus.subscribe((e) => { if (e.type === 'goal.done') heard.push(e.goalId); });
    const byRpc = await call?.({ goalId: g.value });
    await reach(() => heard, [g.value]);
    const typed = turnText(await b.front.run(`/recheck ${g.value}`));
    await reach(() => heard, [g.value, g.value]);
    expect([byRpc, typed]).toEqual([{ ok: true, value: again('“ship it”') }, again('“ship it”')]);
    expect([await call?.({ goalId: 'g9' }), turnText(await b.front.run('/recheck g9'))]).toEqual([{ ok: false, error: 'no goal g9' }, 'no goal g9']);
    expect(await call?.({})).toEqual({ ok: false, error: 'goal.recheck needs {goalId}' });
    await b.stop();
  });
});
