// A goal finishes on its declared checks, never on a model's opinion (wave 7): its tasks, its branch's own checks and
// its accepted parts decide; a red branch is one more task, once, then the goal fails with the red said.
import { checksReachBy, reachNow } from '../workers/check-door.js';
import { joinOptions, type JoinTask } from './goal-stack.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { singlePlan, type Plan } from '../core/goal.js';
import { requestHandlers } from './request-look.js';
import { attempt, ok } from '../core/result.js';
import { goalIn, taskRows } from '../memory/store.js';
import * as diffBase from './diff-base.js';
import { bootHarness, recordedHarness, type TestHarness } from './fixture.js';
import { goalCompletion, verifiedGoal } from './goal-check.js';
import { beforeGoalReport, goalStatus, saveGoalReport } from './goal-report.js';
import { publicationEvidence } from './pr-publication-evidence.js';
import * as results from './results.js';
import { commitFiles, fixtureRepo, gitSync, headSha, NO_RULES, workedCheckout } from '../workers/fixture.js';
import { unjailed } from '../workers/jail.js';
import * as checkLane from './check-lane.js';
import * as throwaway from './throwaway.js';
import { DECLARATION, declarationOf, declarationText } from './checks.js';
import * as integration from './integrate.js';
import * as verification from './verify.js';
import { emptyReport } from '../workers/report.js';
import { frameInput } from '../evals/frame-fixture.js';
import { reduceWatched } from '../ui/screens/live-worker.js';
import { boardOf } from '../ui/screens/board-model.js';
import { boardPane } from '../ui/screens/cockpit-board.js';
import { fakeDone } from './completion-fixture.js';
import { approveGoal } from './accepted-goal-fixture.js';
import { createBus } from '../core/events.js';
import { verifiedRows } from './verified-check.js';
import { GOAL_UNCHANGED, QUEUE_DECIDES } from './verify-scope.js';

afterEach(() => { vi.restoreAllMocks(); });

const OWNER = 'Keep the answer window at five seconds.\nDone when: a regression test pins ANSWER_MS at 5000, and test, lint and typecheck pass with a clear review.';

type Check = { readonly name: string; readonly ok: boolean; readonly evidence: string; readonly rule: string; readonly ungated?: true };
const passed = (name: string, evidence = ''): Check => ({ name, ok: true, evidence, rule: '' });
const verifiedTask = (h: TestHarness, o: { readonly repo: string; readonly goalId: string; readonly taskId: string; readonly base: string }): void => {
  const done = fakeDone(h.store, o.taskId, { goalId: o.goalId, base: o.base, repo: o.repo });
  if (!done.ok) throw done.error;
  h.bus.forRepo(o.repo).emit({ type: 'task.verified', taskId: o.taskId, passed: true, checks: [passed('test', TESTS)] });
};
const TESTS = ' Test Files  1 passed (1)\n      Tests  20 passed (20)';

/** Goal g1 of `line` and `owner`, running, on a harness whose store keeps what is said. */
const runningGoal = (line: string, owner: string): { readonly h: TestHarness; readonly goal: { readonly value: string } } => {
  const h = recordedHarness();
  const goal = h.store.addGoal(line, owner);
  if (!goal.ok) throw goal.error;
  h.store.updateGoal(goal.value, { state: 'running' });
  return { h, goal };
};

/** How the goal finishes, on what Briefy holds: its rows, its failures, its branch's red check, and the one task a gap
 *  may file. No model is handed anything: there is no judge to hand it to. */
const finished = (h: TestHarness, goalId: string, o: { readonly failed?: number; readonly red?: string; readonly join?: JoinTask } = {}) => {
  const rows = h.store.goalTasks(goalId), notes: string[] = [];
  if (!rows.ok) throw rows.error;
  const state = goalCompletion({ store: h.store, bus: h.bus, rows: rows.value, failed: o.failed ?? 0, red: o.red ?? '', noted: (gap) => notes.push(gap), ...(o.join === undefined ? {} : { join: o.join }) }, goalIn(h.store, goalId) ?? null);
  return { state, note: notes.join('') };
};

const browserGoal = async (plan: Plan = singlePlan('Read the receipt in the browser', 'browse')) => {
  const { h, goal: filed } = runningGoal('Read the receipt', 'Return the exact text displayed in the browser.');
  const { w: goal } = await workedCheckout('goal/browser');
  expect(h.store.updateGoal(filed.value, { repo: goal.repo, base: goal.base, worktree: goal.path, branch: goal.branch }).ok).toBe(true);
  const ids = approveGoal({ store: h.store, bus: createBus() }, filed.value, plan);
  const jail = vi.fn(() => unjailed());
  const check = async () => {
    const rows = h.store.goalTasks(filed.value);
    if (!rows.ok) throw rows.error;
    return verifiedGoal({ ...h, rows: rows.value, jail }, filed.value, goal, 'Read the receipt');
  };
  return { h, goal, id: filed.value, ids, check, jail };
};

it.each([
  ['waiting on #4668, #4741: #4668 paused by a restart · #4741 paused by you — /resume 4668 · /resume 4741', 'paused'],
  ['waiting on #7: paused — held by its request’s allowance: 1M of 1M; its work is kept — answer “Carry on for another 1M?”', 'paused'],
  ['waiting on #7: planner reading the conflict against the goal, repository rules and current main', 'awaiting'],
] as const)('tells a client that waits on planned work whether a person is owed: %s', (summary, state) => {
  const h = bootHarness('/repo'), added = h.store.addGoal('ship the login');
  if (!added.ok) throw added.error;
  h.store.updateGoal(added.value, { state: 'awaiting', summary, repo: '/repo' });
  expect(goalStatus(h.store, '/repo', added.value, [])).toMatchObject({ ok: true, value: { state, text: summary, card: null } });
  h.store.close();
});

it('finds a goal in its own repo though the line that filed it was saved while the folder was bare', () => {
  const h = bootHarness('/static-page'), added = h.store.addGoal('make a tip calculator');
  if (!added.ok) throw added.error;
  h.store.updateGoal(added.value, { state: 'running', repo: '/static-page' });
  const bare = { ...h.store, workRequest: () => ok({ repo: '', ref: 'say-line', at: 1, origin: 'front' as const }) };
  expect(goalStatus(bare, '/static-page', added.value, [])).toMatchObject({ ok: true, value: { id: added.value, state: 'running' } });
  expect(goalStatus(bare, '', added.value, [])).toEqual({ ok: true, value: null });
  h.store.close();
});

describe('browser-only goal completion', () => {
  it('finishes a browser goal on its saved answer at the original commit, with no judge, and produces no publishable code', async () => {
    const s = await browserGoal();
    const [task] = s.ids;
    if (task === undefined) throw new Error('missing browser task');
    const other = { questionId: 'other', taskId: 'unrelated', text: 'Another job', options: ['yes'] };
    const card = { questionId: 'child', taskId: task, text: 'Continue?', options: ['yes'] };
    expect(goalStatus(s.h.store, s.goal.repo, s.id, [other])).toMatchObject({ ok: true, value: { card: null } });
    expect(goalStatus(s.h.store, s.goal.repo, s.id, [other, card])).toMatchObject({ ok: true, value: { card } });
    const answer = { verdict: 'met' as const, gap: '' };
    const report = emptyReport({ summary: 'Receipt displayed', notes: 'The page returned RECEIPT-48.' });
    expect(fakeDone(s.h.store, task, { report: JSON.stringify(report) }).ok).toBe(true);
    const row = goalIn(s.h.store, s.id) ?? null;
    const at = await beforeGoalReport(s.h.store, row, s.goal);
    const install = vi.spyOn(throwaway, 'reinstallIn');
    const checks = await s.check();
    expect(checks).toMatchObject({ passed: true, reportOnly: true });
    expect(install).toHaveBeenCalledTimes(0);
    expect(s.jail).toHaveBeenCalledTimes(0);
    expect(finished(s.h, s.id)).toEqual({ state: 'done', note: '' });
    await saveGoalReport({ ...s.h, at, goal: s.goal, current: () => true, proof: {
      state: 'done', summary: report.summary, report: JSON.stringify(report), done: 1, failed: 0, notes: 0, checks, judgment: answer,
    } });
    expect(goalIn(s.h.store, s.id)?.state).toBe('done');
    expect(goalStatus(s.h.store, s.goal.repo, s.id, [card])).toMatchObject({ ok: true, value: {
      id: s.id, state: 'done', branch: '', card: null, text: `Browser task #${task} report\nReceipt displayed\nThe page returned RECEIPT-48.`,
    } });
    const receipt = { input: 'read the receipt', at: 1, goal: s.id, answer: JSON.stringify(ok({ text: 'planning', filed: [] })) };
    const lookup = requestHandlers({ ...s.h.store, findRequest: () => ok(receipt) }, s.goal.repo, { holds: () => false }).find(([name]) => name === 'action.get')?.[1];
    expect(await lookup?.({ ref: 'original-request' })).toMatchObject({ ok: true, value: { phase: 'answered', goal: s.id, answer: `Browser task #${task} report\nReceipt displayed\nThe page returned RECEIPT-48.` } });
    expect(publicationEvidence(s.h.store, s.id, s.goal.base)).toMatchObject({ ok: false, error: { message: 'this browser goal produced a report and has no code artifact to publish' } });
  });

  it('ends an unfinished browser part failed, said so in its note, even when its checkout is clean', async () => {
    const s = await browserGoal();
    const checks = await s.check();
    expect(checks.passed).toBe(true);
    const ended = finished(s.h, s.id);
    expect(ended.state).toBe('failed');
    expect(ended.note).toContain('has no current completion evidence');
    expect(s.h.seen.filter((e) => e.type === 'goal.waiting')).toEqual([]);
  });

  it('rejects both an uncommitted edit and an unexpected commit in a browser checkout', async () => {
    const s = await browserGoal();
    await writeFile(join(s.goal.path, 'unexpected.txt'), 'unexpected change');
    const dirty = await s.check();
    const tree = dirty.checks?.find((c) => c.name === 'working tree clean');
    expect(dirty.passed).toBe(false);
    expect(tree?.ok).toBe(false);
    expect(tree?.evidence).toContain('unexpected.txt');
    await commitFiles(s.goal.path, { 'unexpected.txt': 'unexpected change' }, 'unexpected commit');
    const committed = await s.check();
    const head = committed.checks?.find((c) => c.name === 'repository unchanged');
    expect(committed.passed).toBe(false);
    expect(head?.ok).toBe(false);
    expect(head?.evidence).toContain(s.goal.base);
  });

  it.each(['planned edit', 'joined code task', 'declared file'])('keeps the code commit requirement for a %s', async (kind) => {
    const plan = singlePlan('Read the receipt', kind === 'planned edit' ? 'implement' : 'browse');
    const s = await browserGoal(kind === 'declared file' ? { tasks: plan.tasks.map((task) => ({ ...task, files: ['receipt.txt'] })) } : plan);
    if (kind === 'planned edit') expect(s.h.store.updateTask(s.ids[0] ?? '', { mode: 'browse' }).ok).toBe(true);
    if (kind === 'joined code task') {
      const added = s.h.store.addTask('Save it to a file', 'implement');
      if (!added.ok) throw added.error;
      expect(s.h.store.updateTask(added.value, { goalId: s.id }).ok).toBe(true);
    }
    const checks = await s.check();
    expect(checks.reportOnly).toBeUndefined();
    expect(checks.passed).toBe(false);
    expect(checks.checks?.find((c) => c.name === 'committed')?.ok).toBe(false);
  });
});

describe('the goal’s final test check', () => {
  it('uses the landing contract for an older goal: selected tests run once, other checks stay scoped', async () => {
    const near = 'src/answer.test.ts';
    const outside = 'src/outside.test.ts';
    const checks = [
      { name: 'test', run: 'near-tests', scoped: 'tests {tests}', select: 'pick {files}', of: ['.ts'] },
      { name: 'lint', run: 'lint-all', full: 'lint-whole', scoped: 'lint {files}', of: ['.ts'] },
      { name: 'types', run: 'types-all', scoped: 'types {files}', of: ['.ts'] },
    ];
    const repo = await fixtureRepo({
      [DECLARATION]: declarationText(checks),
      'src/answer.ts': 'export const answer = 4000;\n',
      [near]: 'it("near", () => {});\n',
      [outside]: 'it("outside near", () => { throw new Error("outside-near red"); });\n',
    }, 'goal-check');
    const { w: goal } = await workedCheckout('goal/answer', { repo });
    await commitFiles(repo, {
      [DECLARATION]: declarationText(checks.map((check) => check.name === 'test' ? { ...check, full: 'all-tests' } : check)),
      'src/landing.ts': 'export const landed = true;\n',
    }, 'declare the full test suite after the goal forked');
    await commitFiles(goal.path, { 'src/answer.ts': 'export const answer = 5000;\n' }, 'all tasks landed');
    const install = vi.spyOn(throwaway, 'reinstallIn').mockResolvedValue({ said: '', without: false });
    let lintTimeout = false;
    // Load (g217): the test run cut once by its case's own timeout, then that file's lone run, green.
    let [slowOnce, lone] = [false, false];
    const slowRun = (line: string): ReturnType<typeof checkLane.runCheck> | null => {
      if (!line.startsWith('tests ') || !(slowOnce || lone)) return null;
      [slowOnce, lone] = [false, slowOnce];
      return Promise.resolve({ exit: lone ? 1 : 0, stdout: lone ? ` FAIL  ${near} > near\nError: Test timed out in 40000ms.\n1 failed` : '      Tests  1 passed (1)', stderr: '', timedOut: false, peakBytes: 0, ranMs: 0 });
    };
    const ran = vi.spyOn(checkLane, 'runCheck').mockImplementation((cwd, jailed) => {
      const line = jailed.args.at(-1) ?? '';
      if (line.startsWith('pick ')) return Promise.resolve({ exit: 0, stdout: JSON.stringify([near]), stderr: '', timedOut: false, peakBytes: 0, ranMs: 0 });
      const slow = slowRun(line);
      if (slow !== null) return slow;
      if (line.startsWith('lint ')) return Promise.resolve({ exit: lintTimeout ? 1 : 0, stdout: '', stderr: '', timedOut: lintTimeout, peakBytes: 0, ranMs: 0 });
      const files = line === 'all-tests' ? [near, outside] : line === 'near-tests' || line.startsWith('tests ') ? [near] : [];
      const failures = files.flatMap((file) => {
        const result = attempt((): void => { runInNewContext(readFileSync(join(cwd, file), 'utf8'), { it: (_name: string, test: () => void) => { test(); } }); });
        return result.ok ? [] : [` FAIL  ${file} > ${result.error.message}`];
      });
      return Promise.resolve({ exit: failures.length === 0 ? 0 : 1, stdout: failures.join('\n'), stderr: '', timedOut: false, peakBytes: 0, ranMs: 0 });
    });
    const { store, bus, seen } = bootHarness();
    const verdict = await verifiedGoal({ store, bus, jail: () => unjailed() }, 'g1', goal, 'answer window kept');
    expect(verdict.passed).toBe(true);
    expect(ran.mock.calls.map(([, jailed]) => jailed.args.at(-1))).toEqual(["pick 'src/answer.ts'", "tests 'src/answer.test.ts'", "lint 'src/answer.ts'", "types 'src/answer.ts'"]);
    expect(install).toHaveBeenCalledExactlyOnceWith(results.git, repo, goal.path);
    expect(seen.filter((event) => event.type === 'goal.checking')).toMatchObject([{ goalId: 'g1', branch: goal.branch }]);
    expect(declarationOf(readFileSync(DECLARATION, 'utf8'))?.checks.find((check) => check.name === 'test')?.full).toBe('npm run -s test');
    // A check that ran past its time is unknown, never red (speed plan principle 2; g165, 2026-10-28): the queue decides.
    lintTimeout = true;
    const lintSlow = await verifiedGoal({ store, bus, jail: () => unjailed() }, 'g1', goal, 'answer window kept');
    expect(lintSlow.passed).toBe(true);
    expect(lintSlow.text).toBe("lint ⧖ (timed out, not failed; the merge queue's full run decides it)");
    // A case cut by its own timeout runs alone before it counts (g217, 2026-10-29): the goal's once-run never ran it
    // again, and a file its task had shown green alone failed the goal twice at load ~45. Never the batch again.
    [lintTimeout, slowOnce] = [false, true];
    const before = ran.mock.calls.length;
    expect((await verifiedGoal({ store, bus, jail: () => unjailed() }, 'g1', goal, 'answer window kept')).passed).toBe(true);
    expect(ran.mock.calls.slice(before).map(([, jailed]) => jailed.args.at(-1))).toEqual(["pick 'src/answer.ts'", "tests 'src/answer.test.ts'", "tests 'src/answer.test.ts'", "lint 'src/answer.ts'", "types 'src/answer.ts'"]);
  });

  // g197 (2026-10-29): a task's passing run credited the test file it changed, a later commit broke two of its cases, and the
  // goal check never ran the file — the merge queue's full run sent the goal back red. The goal's own test files always run.
  // A file changed by one task whose own tests passed was dropped from the goal's scope, so how its tasks' changes work
  // together went untested: on the combined branch, the tests that reach every file the goal changed run.
  it('picks the tests reaching every file the goal changed, whatever its tasks’ own runs said, and notes a cut run', async () => {
    const checks = [{ name: 'test', run: 'near-tests', full: 'all-tests', scoped: 'tests {tests}', select: 'pick {files}', of: ['.ts'] }];
    const repo = await fixtureRepo({ [DECLARATION]: declarationText(checks), 'src/overlap.ts': 'export const n = 0;\n', 'src/overlap.test.ts': 'it("overlap", () => {});\n', 'src/landing.test.ts': 'it("landing", () => {});\n' }, 'goal-check');
    // Cut as a goal's checkout is cut (`openGoal`): on its branch, keeping your store, the merges below made there.
    const opened = await integration.openGoal(repo, 'scope', NO_RULES);
    if (!opened.ok) throw opened.error;
    const goal = opened.value;
    const h = recordedHarness();
    const g = h.store.addGoal('Check the integrated goal', 'Done when: its tests pass');
    if (!g.ok) throw g.error;
    h.store.updateGoal(g.value, { repo, state: 'running' });
    const rows: { id: string; base: string; report: null }[] = [];
    for (const [i, name] of ['alpha', 'beta'].entries()) {
      const base = headSha(goal.path), path = `${repo}-${name}`;
      gitSync(repo, ['worktree', 'add', '-q', '-b', `task/${name}`, path, base]);
      await commitFiles(path, { [`src/${name}.ts`]: `export const ${name} = true;\n`, ...(i === 0 ? { 'src/alpha.test.ts': 'it("alpha", () => {});\n' } : { 'src/overlap.ts': 'export const n = 2;\n' }) }, `task ${name}`);
      gitSync(goal.path, ['merge', '-q', '--no-ff', '-m', `Land task #${String(i + 1)} on ${goal.branch}`, `task/${name}`]);
      const id = h.store.addTask(`task ${name}`, 'implement');
      if (!id.ok) throw id.error;
      verifiedTask(h, { repo, goalId: g.value, taskId: id.value, base });
      rows.push({ id: id.value, base, report: null });
    }
    vi.spyOn(throwaway, 'reinstallIn').mockResolvedValue({ said: '', without: false });
    let printed = TESTS, timedOut = false, exit = 0, picked = ['src/overlap.test.ts'], left = 1;
    const ran = vi.spyOn(checkLane, 'runCheck').mockImplementation((_cwd, jailed) => {
      const line = jailed.args.at(-1) ?? '';
      if (line.startsWith('pick ')) return Promise.resolve({ exit: 0, stdout: JSON.stringify({ picked, left }), stderr: '', timedOut: false, peakBytes: 0, ranMs: 0 });
      return Promise.resolve({ exit, stdout: printed, stderr: '', timedOut, peakBytes: 0, ranMs: 0 });
    });
    const lines = async (summary: string): Promise<{ readonly passed: boolean; readonly text: string; readonly red: string; readonly ran: readonly (string | undefined)[] }> => {
      const from = ran.mock.calls.length, v = await verifiedGoal({ store: h.store, bus: h.bus, jail: () => unjailed(), rows }, g.value, goal, summary);
      return { passed: v.passed, text: v.text, red: (v.checks ?? []).filter((c) => !c.ok).map((c) => `${c.name}: ${c.evidence}`).join('\n'), ran: ran.mock.calls.slice(from).map(([, jailed]) => jailed.args.at(-1)) };
    };
    const all = "pick 'src/alpha.test.ts' 'src/alpha.ts' 'src/beta.ts' 'src/overlap.ts'";
    expect(await lines('task runs passed')).toMatchObject({ passed: true, ran: [all, "tests 'src/overlap.test.ts'"] });
    const alpha = rows[0];
    if (alpha === undefined) throw new Error('the first task was not filed');
    h.bus.forRepo(repo).emit({ type: 'task.verified', taskId: alpha.id, passed: false, checks: [{ name: 'test', ok: false, evidence: 'failed', rule: '' }] });
    expect((await lines('a task test failed')).ran[0]).toBe(all);
    await commitFiles(goal.path, { 'src/landing.ts': 'export const landed = true;\n' }, 'goal landing adjustment');
    // The tests run are the declared check's own scoped form on the files reaching the goal's change: a failing one is
    // the check's red and fails the goal, whether the run finished or was cut after it named the failure. Only a run
    // cut at its time that named none is unknown, and left to the merge's full run.
    const both = ["pick 'src/alpha.test.ts' 'src/alpha.ts' 'src/beta.ts' 'src/landing.ts' 'src/overlap.ts'", "tests 'src/overlap.test.ts' 'src/landing.test.ts'"];
    [exit, picked] = [1, ['src/overlap.test.ts', 'src/landing.test.ts']];
    for (const cut of [false, true]) {
      [printed, timedOut] = [' FAIL  src/overlap.test.ts > overlap\nAssertionError: expected 1 to be 2', cut];
      const red = await lines('task runs passed');
      expect([red.passed, red.text.includes('test ✗'), red.red.includes('src/overlap.test.ts > overlap'), red.ran]).toEqual([false, true, true, both]);
    }
    // With no packages to run on, the same failure says nothing of the goal's work: the merge's own run decides it.
    timedOut = false;
    vi.spyOn(throwaway, 'reinstallIn').mockResolvedValueOnce({ said: 'none here', without: true });
    const lacking = await lines('task runs passed');
    expect([lacking.passed, lacking.text.includes('test not checked'), lacking.text.includes('could not be checked for want of packages: none here')]).toEqual([true, true, true]);
    [printed, timedOut] = ['reached a test', true];
    const late = await lines('task runs passed');
    expect([late.passed, late.text.includes(`test ⧖ (${QUEUE_DECIDES}`), late.ran]).toEqual([true, true, both]);
    exit = 0;
    picked = [];
    for (const n of [1, 0]) {
      left = n;
      const none = await lines('no test picked');
      expect([none.passed, none.text.includes('no test files fit the near budget'), none.ran.length]).toEqual([false, true, 1]);
    }
  });

  it('runs the tests reaching a file one task changed, though that task’s own tests passed', async () => {
    const repo = await fixtureRepo({ [DECLARATION]: declarationText([{ name: 'test', run: 'near-tests', scoped: 'tests {tests}', select: 'pick {files}', of: ['.ts'] }]), 'src/covered.test.ts': 'it("covered", () => {});\n' }, 'goal-check');
    const { w: goal } = await workedCheckout('goal/covered', { repo });
    const base = headSha(goal.path);
    const task = `${repo}-covered`;
    gitSync(repo, ['worktree', 'add', '-q', '-b', 'task/covered', task, base]);
    await commitFiles(task, { 'src/covered.ts': 'export const covered = true;\n' }, 'cover it');
    const h = recordedHarness();
    const g = h.store.addGoal('Cover it', 'Done when: the task test passed');
    const id = h.store.addTask('Cover it', 'implement');
    if (!g.ok || !id.ok) throw new Error('goal and task must be filed');
    h.store.updateGoal(g.value, { repo, state: 'running' });
    verifiedTask(h, { repo, goalId: g.value, taskId: id.value, base });
    gitSync(goal.path, ['merge', '-q', '--no-ff', '-m', 'Cover it', '-m', `Briefy-Task: ${id.value}`, 'task/covered']);
    vi.spyOn(throwaway, 'reinstallIn').mockResolvedValue({ said: '', without: false });
    const ran = vi.spyOn(checkLane, 'runCheck').mockImplementation((_cwd, jailed) => Promise.resolve({ exit: 0, stdout: (jailed.args.at(-1) ?? '').startsWith('pick ') ? JSON.stringify({ picked: ['src/covered.test.ts'], left: 0 }) : TESTS, stderr: '', timedOut: false, peakBytes: 0, ranMs: 0 }));
    const result = await verifiedGoal({ store: h.store, bus: h.bus, jail: () => unjailed(), rows: [{ id: id.value, base, report: null }] }, g.value, goal, 'task test passed');
    expect([result.passed, ran.mock.calls.filter(([cwd]) => cwd === goal.path).map(([, jailed]) => jailed.args.at(-1))]).toEqual([true, ["pick 'src/covered.ts'", "tests 'src/covered.test.ts'"]]);
  });

  // The read of the second build: a check a task's own `.briefy.json` added under the name `test` passed, so the goal took
  // the task's files as tested, and its own test check, `unit`, said there was nothing left to run on them.
  it('never lets a check of a task’s own named test stand in for the goal’s test check', async () => {
    // Its unit check runs whole on the task, where no test sits beside the file it changed.
    const unit = { name: 'unit', run: 'echo "Tests  1 passed (1)"', scoped: 'tests {tests}', of: ['.ts'] }, lint = { name: 'lint', run: 'true' };
    const repo = await fixtureRepo({ [DECLARATION]: declarationText([unit, lint]) }, 'goal-check');
    const { w: goal } = await workedCheckout('goal/own-test', { repo });
    const base = headSha(goal.path), task = `${repo}-own-test`;
    gitSync(repo, ['worktree', 'add', '-q', '-b', 'task/own-test', task, base]);
    await commitFiles(task, { 'src/own.ts': 'export const own = true;\n', [DECLARATION]: declarationText([unit, lint, { name: 'test', run: 'echo "Tests  1 passed (1)"' }]) }, 'its own test');
    const h = recordedHarness(), g = h.store.addGoal('Its own test', 'Done when: it is tested'), id = h.store.addTask('Its own test', 'implement');
    if (!g.ok || !id.ok) throw new Error('the goal and its task were not filed');
    h.store.updateGoal(g.value, { state: 'running', repo });
    const done = fakeDone(h.store, id.value, { goalId: g.value, base, repo });
    if (!done.ok) throw done.error;
    // The task's verdict as its runner makes and keeps it: `unit` had no test of src/own.ts to run, `lint` vouched, and
    // the task's own `test` passed.
    const v = await verification.verifyWorktree({ cwd: task, base, mode: 'implement', report: emptyReport({ summary: 'its own test', changes: [{ path: 'src/own.ts', kind: 'added', note: '' }] }), jail: unjailed() });
    h.bus.forRepo(repo).emit({ type: 'task.verified', taskId: id.value, passed: v.passed, ungated: v.ungated === true, ...verifiedRows(v) });
    gitSync(goal.path, ['merge', '-q', '--no-ff', '-m', 'Its own test', '-m', `Briefy-Task: ${id.value}`, 'task/own-test']);
    vi.spyOn(throwaway, 'reinstallIn').mockResolvedValue({ said: '', without: false });
    const result = await verifiedGoal({ store: h.store, bus: h.bus, jail: () => unjailed(), rows: [{ id: id.value, base, report: null }] }, g.value, goal, 'its own test');
    expect([v.passed, v.own?.map((c) => [c.name, c.ok]), result.text.includes(GOAL_UNCHANGED), result.checks?.find((c) => c.name === 'unit')?.evidence === GOAL_UNCHANGED]).toEqual([true, [['test', true]], false, false]);
  });
});

/** A goal's branch no git touches here. */
const standInBranch = (): Parameters<typeof verifiedGoal>[2] => {
  vi.spyOn(integration, 'goalReport').mockResolvedValue(emptyReport());
  vi.spyOn(throwaway, 'reinstallIn').mockResolvedValue({ said: '', without: false });
  vi.spyOn(results, 'git').mockImplementation((_cwd, args) => Promise.resolve(ok(args[0] === 'log' ? '' : 'main')));
  vi.spyOn(diffBase, 'diffBase').mockResolvedValue(ok('base'));
  // The goal's own changed files, which its check now always reads for their tests: none on this stand-in branch.
  vi.spyOn(verification, 'changedIn').mockResolvedValue([]);
  return { path: '/goal', repo: '/repo', branch: 'goal/answer-window', base: 'base' };
};
const checkingShowsWords = async ({ passed }: { readonly passed: boolean }): Promise<void> => {
  const h = bootHarness();
  const filed = h.store.addGoal('Keep the answer window at five seconds', OWNER);
  if (!filed.ok) throw filed.error;
  const goal = standInBranch();
  const checks = passed ? [] : [{ name: 'types', ok: false, evidence: 'types failed' }];
  vi.spyOn(verification, 'verifyWorktree').mockImplementation(() => {
    expect(h.seen.find((e) => e.type === 'goal.checking')).toMatchObject({
      goalId: filed.value, branch: goal.branch, line: 'Keep the answer window at five seconds',
    });
    return Promise.resolve({ passed, checks });
  });

  expect(await verifiedGoal({ ...h, jail: unjailed }, filed.value, goal, 'checks passed')).toEqual(
    { passed, text: passed ? '' : 'types ✗ (types failed)', checks },
  );
  const base = frameInput();
  const f = {
    ...base,
    watched: h.seen.reduce(reduceWatched, base.watched),
    live: { ...base.live, now: Date.now() + 18 * 60_000, alive: true },
  };
  const board = boardOf(f, { focused: true });
  const pane = boardPane(board, { x: 0, y: 0, w: 80, h: 24 });
  const drawn = pane.lines.slice(0, pane.lines.length).map((cells) => cells.map((cell) => cell.text).join('')).join('\n');
  expect(drawn).toContain('Keep the answer window at five seconds');
  expect(board.rows.find((row) => row.key === filed.value)).toMatchObject({
    section: 'running', title: 'Keep the answer window at five seconds', word: { text: 'testing' },
  });
};

describe('a goal’s branch check', () => {
  it('tells its gate its pass is the goal’s own, never a merge’s, and one on borrowed packages none’s', async () => {
    const h = bootHarness(), filed = h.store.addGoal('Port it', OWNER), stood: unknown[] = [];
    if (!filed.ok) throw filed.error;
    const goal = standInBranch(), given = vi.spyOn(throwaway, 'reinstallIn');
    vi.spyOn(verification, 'verifyWorktree').mockImplementation((o) => { stood.push(o.packages); return Promise.resolve({ passed: true, checks: [] }); });
    for (const said of ['', 'the main checkout’s']) {
      given.mockResolvedValue({ said, without: false });
      await verifiedGoal({ ...h, jail: unjailed }, filed.value, goal, 'done');
    }
    expect(stood).toEqual([{ on: 'goal' }, { on: 'borrowed' }]);
  });

  it('runs as the goal’s, so what it reaches is the goal’s to say, and names what a red one was refused in its gap', async () => {
    const h = bootHarness(), filed = h.store.addGoal('Port it', OWNER);
    if (!filed.ok) throw filed.error;
    const off = checksReachBy('/repo', (work) => ({ allows: () => Promise.resolve(false), answers: () => work })), goal = standInBranch();
    vi.spyOn(verification, 'verifyWorktree').mockImplementation(() => Promise.resolve({ passed: false, checks: [{ name: 'forge', ok: false, evidence: `red for ${reachNow()}`, refused: ['solc.example'] }] }));
    try {
      const v = await verifiedGoal({ ...h, jail: unjailed }, filed.value, goal, 'ported');
      expect([v.passed, v.text]).toEqual([false, `forge ✗ (while it ran it was refused solc.example; red for ${filed.value})`]);
    } finally { off(); }
  });

  it('shows the stored goal words while checking before any planning event', async () => {
    await checkingShowsWords({ passed: true });
  });

  it('announces the goal’s words before its branch check and reports the failing verdict', async () => {
    await checkingShowsWords({ passed: false });
  });
});

describe('how a goal finishes, with no judge (wave 7)', () => {
  /** A running goal of two linked parts, both done with their own proof. */
  const twoDone = () => {
    const { h, goal } = runningGoal('Add the cache, then use it', OWNER);
    const ids = approveGoal({ store: h.store, bus: createBus() }, goal.value, ['add the cache', 'make the client use it']);
    for (const id of ids) expect(fakeDone(h.store, id, { summary: 'done' }).ok).toBe(true);
    return { h, id: goal.value, ids };
  };
  const joinedOn = (h: TestHarness) => {
    const briefs: string[] = [];
    const join: JoinTask = (goalId, brief, mode, after) => {
      briefs.push(brief);
      const id = h.store.addTaskFrom(joinOptions(after).origin ?? { kind: 'goal', ref: goalId }, brief, mode);
      if (!id.ok) throw id.error;
      expect(h.store.updateTask(id.value, { goalId }).ok).toBe(true);
      return ok(`→ implement #${id.value} on goal ${goalId}`);
    };
    return { briefs, join };
  };

  it('finishes a goal of linked tasks done on their proof alone: no judge task is filed and nothing is asked of a model', () => {
    const { h, id } = twoDone();
    expect(finished(h, id)).toEqual({ state: 'done', note: '' });
    expect(taskRows(h.store).filter((r) => r.goalId === id)).toHaveLength(2);
  });

  it('fails where a task of it failed, filing nothing', () => {
    const { h, id } = twoDone();
    const { briefs, join } = joinedOn(h);
    expect(finished(h, id, { failed: 1, red: 'its branch fails its own checks: test ✗', join }).state).toBe('failed');
    expect(briefs).toEqual([]);
  });

  it('files one task for a red branch, once; red again after it, the goal fails with the red check said', () => {
    const { h, id } = twoDone();
    const { briefs, join } = joinedOn(h);
    const red = 'its branch fails its own checks: test ✗ (1 failed)';
    expect(finished(h, id, { red, join }).state).toBe('awaiting');
    expect(briefs).toHaveLength(1);
    expect(briefs[0]).toContain(red);
    expect(h.seen.filter((e) => e.type === 'task.alert' && e.detail.includes(red))).toHaveLength(1);
    expect(finished(h, id, { red, join }).state).toBe('failed');
    expect(briefs).toHaveLength(1);
  });

  it('fails a red branch at once where no task can be joined', () => {
    const { h, id } = twoDone();
    expect(finished(h, id, { red: 'its branch fails its own checks: lint ✗' }).state).toBe('failed');
  });

  it('says a part with no proof in its note and fails, as the store keeps no done goal without it', () => {
    const { h, id, ids } = twoDone();
    expect(h.store.updateTask(ids[1] ?? '', { state: 'failed' }).ok).toBe(true);
    const ended = finished(h, id);
    expect(ended.state).toBe('failed');
    expect(ended.note).toContain('has no current completion evidence');
  });
});
