// Work that builds on an unmerged goal starts on that goal (play-test, 2026-09-30): the receipt fix was cut from main,
// where the coupon engine did not exist, and goal g2 planned hardening for a CLI only goal g1 had.
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { REPLAYED_EVENTS } from '../core/rpc.js';
import { err, ok } from '../core/result.js';
import { SCRIPTED } from '../evals/scripted.js';
import { goalIn, taskIn } from '../memory/store.js';
import { initial, reduce } from '../ui/state.js';
import { commitFiles, fixtureRepo, gitSync, NO_RULES } from '../workers/fixture.js';
import { unjailed } from '../workers/jail.js';
import { bootHarness, filedTask, freshStore, goalRunnerOn, noTasks, recordedHarness, reportDone, settled, workerStarted } from './fixture.js';
import { holderOf, joinGoal, openGoalBranch, type Joining } from './goal-stack.js';
import { delegated } from './delegated.js';
import { filePlanTasks, planParentGoal } from './goal-planning.js';
import type { Plan } from '../core/goal.js';
import { queuedAgain } from './goal-waits.js';
import { answerRunner } from './model-fixture.js';
import { withRetryOwner } from './retry-fixture.js';
import { keepRefusals } from './retry-limits.js';
import { removeRow } from './crew.js';
import { waitsOn } from './goal-block.js';
import { KILL } from '../core/budgets.js';
import { goOnWithout } from '../core/words.js';
import { ownerPaused } from './park.js';
import { approveGoal, approvedGoalDone, startedAre } from './accepted-goal-fixture.js';
import { createBus } from '../core/events.js';

const GOAL_BRANCH = 'goal/add-coupon-engine';

/** How many times a start here walked the machine's own door block: none, since `answerRunner` hands its gate the
 *  fake doors (#3104). */
const walked = vi.hoisted(() => ({ looks: 0 }));
vi.mock('../workers/env.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../workers/env.js')>();
  return { ...actual, lookDoors: () => { walked.looks += 1; return actual.lookDoors(); } };
});

/** A repo whose main has the cart, and a goal branch beside it that added the CLI; goal g1 on the store for it. */
const withOpenGoal = async (state: 'done' | 'merged' = 'done'): Promise<{ readonly h: ReturnType<typeof bootHarness>; readonly repo: string }> => {
  const repo = await fixtureRepo({ 'src/cart.js': 'export const total = 0;\n' }, 'base');
  gitSync(repo, ['checkout', '-q', '-b', GOAL_BRANCH]);
  await commitFiles(repo, { 'src/cli.js': 'console.log(1);\n', 'coupons.json': '[]\n' }, 'the goal');
  gitSync(repo, ['checkout', '-q', '-']);
  const h = bootHarness();
  const g = h.store.addGoal('add a coupon engine');
  if (!g.ok) throw g.error;
  if (state === 'done') expect(h.store.updateGoal(g.value, { state: 'running' }).ok).toBe(true);
  expect(h.store.updateGoal(g.value, { branch: GOAL_BRANCH }).ok).toBe(true);
  if (state === 'done') approvedGoalDone({ store: h.store, bus: createBus() }, g.value, '');
  else expect(h.store.updateGoal(g.value, { state }).ok).toBe(true);
  return { h, repo };
};

describe('which unmerged goal a line builds on', () => {
  it('is the goal whose branch holds a file the words name and HEAD lacks', async () => {
    const { h, repo } = await withOpenGoal();
    const on = await holderOf(h.store, repo, ['In src/cli.js, attribute each coupon’s line amount in engine order']);
    expect(on === null ? null : { id: on.goal.id, path: on.path }).toEqual({ id: 'g1', path: 'src/cli.js' });
    expect(await holderOf(h.store, repo, ['Add validation to `coupons.json` loading.'])).not.toBeNull();
  });

  it('is none where HEAD has the file, nothing is named, or the goal is merged', async () => {
    const open = await withOpenGoal();
    expect(await holderOf(open.h.store, open.repo, ['fix the rounding in src/cart.js'])).toBeNull();
    expect(await holderOf(open.h.store, open.repo, ['make the shop production ready'])).toBeNull();
    const merged = await withOpenGoal('merged');
    expect(await holderOf(merged.h.store, merged.repo, ['harden src/cli.js'])).toBeNull();
  });

  it('cuts a new goal from that goal’s branch, so its plan finds the files it names', async () => {
    const { h, repo } = await withOpenGoal();
    const opened = await openGoalBranch({ store: h.store, repo, rules: NO_RULES }, 'make the cli production ready', ['Add arg validation to src/cli.js']);
    expect(opened.ok && existsSync(join(opened.value.path, 'src/cli.js'))).toBe(true);
  });
});

describe('joining a goal', () => {
  /** The goal as the store writes it, in the state the case needs. */
  const rowIn = (state: NonNullable<Joining['row']>['state'], summary = '', h = bootHarness()): Joining['row'] => {
    expect(h.store.addGoal('add a coupon engine')).toEqual(ok('g1'));
    if (state === 'done') {
      expect(h.store.updateGoal('g1', { state: 'running', branch: GOAL_BRANCH }).ok).toBe(true);
      approvedGoalDone({ store: h.store, bus: createBus() }, 'g1', summary);
    } else if (state === 'failed') {
      approveGoal({ store: h.store, bus: createBus() }, 'g1', ['the accepted work']);
      expect(h.store.updateGoal('g1', { state, branch: GOAL_BRANCH, summary }).ok).toBe(true);
    } else expect(h.store.updateGoal('g1', { state, branch: GOAL_BRANCH, summary }).ok).toBe(true);
    const rows = h.store.goals();
    return rows.ok ? (rows.value[0] ?? null) : null;
  };
  const joining = (state: NonNullable<Joining['row']>['state'], calls: string[], summary = ''): Joining => ({
    row: rowIn(state, summary),
    file: () => { calls.push('file'); return ok('12'); },
    reopen: () => calls.push('reopen'),
    advance: () => calls.push('advance'),
  });

  it('files onto the goal, runs a goal that had reported again, and says where it lands', () => {
    const calls: string[] = [];
    const joined = joinGoal(joining('done', calls), 'g1', 'fix the receipt', 'implement');
    expect(joined).toEqual(ok(`→ implement #12 on goal g1 · starts from ${GOAL_BRANCH}, lands back on it`));
    expect(calls).toEqual(['file', 'reopen', 'advance']);
  });

  // #2348 joined g171, awaiting its judgment, was told it starts, and sat queued all day (2026-10-28).
  it('runs a goal awaiting its judgment again, and says a goal awaiting you for anything else holds the task', () => {
    const calls: string[] = [];
    const judged = joinGoal(joining('awaiting', calls, 'a recorded reproduction is needed — /recheck g1 to judge completion again'), 'g1', 'record it', 'implement');
    expect(judged).toEqual(ok(`→ implement #12 on goal g1 · starts from ${GOAL_BRANCH}, lands back on it`));
    expect(calls).toEqual(['file', 'reopen', 'advance']);
    const parked: string[] = [];
    const held = joinGoal(joining('awaiting', parked, 'two of its tasks are parked'), 'g1', 'fix it', 'implement');
    expect(held).toEqual(ok(`→ implement #12 on goal g1 · starts from ${GOAL_BRANCH} once g1 goes on — it awaits you, lands back on it`));
    expect(parked).toEqual(['file', 'advance']);
  });

  it('refuses a goal already merged or dropped, and files nothing', () => {
    for (const state of ['merged', 'dropped', 'planning'] as const) {
      const calls: string[] = [];
      expect(joinGoal(joining(state, calls), 'g1', 'fix it', 'implement').ok).toBe(false);
      expect(calls).toEqual([]);
    }
  });

  it.each([ownerPaused('g1'), 'parked at its ceiling', 'paused this goal: 2 of its tasks are parked'])('keeps the existing hold when joined: %s', (summary) => {
    const calls: string[] = [];
    expect(joinGoal(joining('awaiting', calls, summary), 'g1', 'fix it', 'implement').ok).toBe(true);
    expect(calls).toEqual(['file', 'advance']);
  });

  it.each(['done', 'failed'] as const)('preserves the %s report and approval when joined', (state) => {
    const h = bootHarness();
    rowIn(state, 'the original report', h);
    const s = goalRunnerOn(h, { plan: null, answer: null });
    try {
      expect(s.goals.join('g1', 'fix the receipt', 'implement').ok).toBe(true);
      expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'running', summary: 'the original report' });
      // The joined task is kept as an accepted addition; no approval, resume or report is rewritten.
      expect(h.seen.filter((e) => e.type.startsWith('goal.'))).toMatchObject([{ type: 'goal.parts-recorded', goalId: 'g1', source: 'addition' }]);
    } finally {
      s.goals.stop();
    }
  });
});

describe('a goal awaiting a task whose checks refused it', () => {
  /** `ended`: how the task stopped; `before`: what is on record of it first; `lift`: what the goal then names. */
  const waitingGoal = async (ended = 'checks refused: lint failed', before: (h: ReturnType<typeof recordedHarness>, id: string) => Promise<unknown> = () => Promise.resolve(), lift = (id: string): string => `/resume ${id}, or /resume ${id} <what holds>`) => {
    const h = recordedHarness();
    h.store.addGoal('add a coupon engine');
    h.store.updateGoal('g1', { state: 'running', branch: GOAL_BRANCH });
    const [refused = ''] = approveGoal(h, 'g1', ['fix the coupon check']);
    expect(h.store.updateTask(refused, { state: 'failed', summary: ended }).ok).toBe(true);
    await before(h, refused);
    const lease = {
      worker: { id: 'unused', capability: SCRIPTED, send: vi.fn(), interrupt: () => Promise.resolve(), close: () => Promise.resolve() },
      worktree: { path: '/stand-in', repo: '', base: 'base', branch: 'feat/unused' },
      adapter: SCRIPTED.id, model: null, taskId: refused, mode: 'implement', jail: unjailed(), port: 0, warm: true,
    } as const;
    const run = answerRunner(h, lease);
    const s = goalRunnerOn(h, { plan: null, answer: null, running: (id) => run.runner.running(id), whenIdle: (id) => run.runner.whenIdle(id) });
    h.bus.emit({ type: 'task.failed', taskId: refused, message: ended });
    await vi.waitFor(() => {
      expect(goalIn(h.store, 'g1')).toMatchObject({ state: 'awaiting', summary: `waiting on #${refused}: ${ended} — ${lift(refused)}` });
    });
    const queued = filedTask(h, 'write the receipt', { goalId: 'g1' });
    const dependent = filedTask(h, 'use the checked coupon', { goalId: 'g1', dependsOn: JSON.stringify([refused]) });
    return { h, s, refused, queued, dependent, ...run };
  };

  // The fourth walk, 2026-11-29: the goal named `/resume 32, or /resume 32 <what holds>` for a step whose refused report
  // was unsettled on record. No plain resume of it was ever admitted, and the chat resumed it twice for nothing.
  /** Its refused report unsettled on record, `retries` corrections spent. */
  const unsettled = (retries: number) => (h: ReturnType<typeof recordedHarness>, id: string) => withRetryOwner(h.store, id, (l) => { keepRefusals(h, { taskId: id }, l, { refused: 'failure', status: 'failed', grant: '', retries }); });
  // …and a check hold ("held: …") is no day hold, which a bare /resume would lift (the second read, 2026-11-29).
  it.each(['verifier: lint failed', 'held: test unresolved'])('names your word alone for a step that ended “%s”, its report unsettled', async (ended) => {
    const { s } = await waitingGoal(ended, unsettled(0), (id) => `/resume ${id} <what holds>`);
    s.goals.stop();
  });

  // Truth review, 2026-11-29: a step no resume carries on was told to ask for the work again — filed outside the goal,
  // which waited on the step still. What moves the goal on without it is its removal from the crew.
  it('names the removal that lets the goal go on past a step nothing carries on, and that removal carries it on', async () => {
    const { h, s, refused } = await waitingGoal('verifier: lint failed', unsettled(KILL.verifyRetries), (id) => goOnWithout('/remove', id));
    expect((await removeRow(h, refused)).ok).toBe(true);
    await s.goals.whenIdle?.();
    expect(waitsOn(goalIn(h.store, 'g1') ?? null, refused)).toBe(false);
    s.goals.stop();
  });

  it.each(['resume', 'join'] as const)('runs on and dispatches queued work after %s, clearing its old reason', async (trigger) => {
    const { h, s, refused, queued, dependent, runner, slots } = await waitingGoal();
    await slots.take('held');
    let resumed;
    try {
      let joined = '';
      if (trigger === 'resume') {
        resumed = runner.resume(refused);
        expect(await runner.resume(refused)).toEqual(err(`task #${refused} is already starting`));
        expect(h.seen.filter((e) => e.type === 'task.resumed')).toMatchObject([{ taskId: refused }]);
      } else {
        const filed = s.goals.join('g1', 'fix the receipt', 'implement');
        expect(filed.ok).toBe(true);
        const rows = h.store.goalTasks('g1');
        joined = rows.ok ? rows.value.find((r) => r.brief === 'fix the receipt')?.id ?? '' : '';
        expect(taskIn(h.store, joined)).toMatchObject({ goalId: 'g1', mode: 'implement', dependsOn: '[]' });
      }
      expect.soft(goalIn(h.store, 'g1')).toMatchObject({ state: 'running', summary: '', branch: GOAL_BRANCH });
      expect.soft(h.seen.filter((e) => e.type === 'goal.approved')).toMatchObject([{ goalId: 'g1', taskIds: [refused] }]);
      const replay = h.store.recent(REPLAYED_EVENTS, 100);
      expect(replay.ok).toBe(true);
      for (const events of [h.seen, replay.ok ? replay.value : []]) {
        const feed = events.reduce(reduce, initial('front'));
        expect.soft(feed.lines.find((line) => line.kind === 'pair' && line.key === 'approved:g1')).toMatchObject({ result: `#${refused}` });
        expect.soft(feed.lines.filter((line) => line.kind === 'pair' && line.key.startsWith('resumed:g1:'))).toMatchObject([{ verb: 'g1', subject: 'resumed' }]);
      }
      expect.soft(h.seen.filter((e) => e.type === 'goal.resumed')).toMatchObject([{ goalId: 'g1' }]);
      // Joined, the goal runs on without the refused task: what waited on it starts too, told so.
      await startedAre(s, trigger === 'resume' ? [queued] : [queued, dependent, joined]);
      if (trigger === 'resume') {
        // The resumed task is already owned by its runner, and its result still gates its dependent.
        expect(taskIn(h.store, dependent)).toMatchObject({ state: 'queued', lastAction: `after #${refused}` });
        expect(walked.looks).toBe(0);
        reportDone(h, refused);
        await startedAre(s, [queued, dependent]);
      }
    } finally {
      s.goals.stop();
      runner.pause(refused);
      await resumed;
      slots.release(undefined, 'held');
    }
  });

  it('keeps waiting on the named task through an unrelated real resume', async () => {
    const { h, s, refused, runner, slots } = await waitingGoal();
    h.store.ensureTask(`${refused}1`, 'an unrelated goal task', 'implement');
    h.store.updateTask(`${refused}1`, { goalId: 'g1', state: 'failed' });
    const before = goalIn(h.store, 'g1');
    await slots.take('held');
    const resumed = runner.resume(`${refused}1`);
    try {
      await settled();
      expect(goalIn(h.store, 'g1')).toEqual(before);
      workerStarted(h.bus, `${refused}1`);
      await settled();
      expect(goalIn(h.store, 'g1')).toEqual(before);
      expect(h.seen.filter((e) => e.type === 'goal.waiting')).toHaveLength(1);
      expect({ resumed: h.seen.filter((e) => e.type === 'goal.resumed'), started: s.started }).toEqual({ resumed: [], started: [] });
    } finally {
      s.goals.stop();
      runner.pause(`${refused}1`);
      await resumed;
      slots.release(undefined, 'held');
    }
  });

  it('launches queued work after its real resumed run was refused', async () => {
    const { h, s, refused, queued, dependent, runner, compile, acquire } = await waitingGoal();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof compile>>>();
    compile.mockReturnValue(pending.promise);
    const resumed = runner.resume(refused);
    try {
      await vi.waitFor(() => {
        expect(compile).toHaveBeenCalledOnce();
        expect(s.started.map((r) => r.taskId)).toEqual([queued]);
      });
      expect(runner.running(refused)).toBe(true);
      pending.resolve({ brief: '', refused: 'the compile was closed', closed: true });
      expect(await resumed).toEqual(err('the compile was closed'));
      expect(taskIn(h.store, refused)).toMatchObject({ state: 'queued', workerId: null });
      await startedAre(s, [queued, refused]);
      expect(runner.running(refused)).toBe(false);
      expect(taskIn(h.store, dependent)).toMatchObject({ state: 'queued', lastAction: `after #${refused}` });
      expect(acquire).not.toHaveBeenCalled();
    } finally {
      s.goals.stop();
      pending.resolve({ brief: '', refused: 'the compile was closed', closed: true });
      await resumed;
    }
  });

  it.each(['awaiting', 'dropped'] as const)('does not revive a goal explicitly %s by the owner when a task resumes', async (state) => {
    const { h, s, refused } = await waitingGoal();
    const summary = state === 'awaiting' ? ownerPaused('g1') : 'stopped by you';
    h.store.updateGoal('g1', { state, summary });
    queuedAgain(h, refused);
    expect(goalIn(h.store, 'g1')).toMatchObject({ state, summary });
    expect(h.seen.filter((e) => e.type === 'goal.approved')).toMatchObject([{ goalId: 'g1', taskIds: [refused] }]);
    expect({ resumed: h.seen.filter((e) => e.type === 'goal.resumed'), started: s.started }).toEqual({ resumed: [], started: [] });
    s.goals.stop();
  });

  // The owner, 2026-10-30: `/resume 3520` queued a task of g233 again 31 s after it was dropped, and g231's own landing
  // filed merge fixes #3548 and #3550 after its drop. A dropped goal takes no new work, by any door, and says why.
  it('takes no new work once dropped: no task of it is resumed, handed back, joined or planned', async () => {
    const { h, s, refused, runner } = await waitingGoal();
    h.store.updateGoal('g1', { state: 'dropped', summary: 'stopped by you: 1 of 1 live tasks asked to stop' });
    const why = 'goal g1 was dropped — it takes no new work; file this on its own';
    try {
      expect(runner.resumable(refused)).toEqual(err(`task #${refused} is not resumed: ${why}`));
      expect(await runner.resume(refused)).toEqual(err(`task #${refused} is not resumed: ${why}`));
      expect(s.goals.join('g1', 'fix the receipt', 'implement')).toEqual(err(why));
      // The rest of the doors say the same: a never-ran task's `/resume` handed back to its goal stays where it stands,
      // and a plan for it — approved, or a capped task's rest — files nothing.
      const parked = filedTask(h, 'write the coupon docs', { goalId: 'g1', state: 'paused' });
      expect(s.goals.relaunch(parked)).toBe(`task #${parked} is not resumed: ${why}`);
      const planned = filePlanTasks({ store: h.store, bus: h.bus, pin: () => ok('') }, 'g1', { tasks: [{ line: 'plan more for it', mode: 'implement', depends_on: [] }] });
      expect(planned).toEqual(err(why));
      await settled();
      expect([taskIn(h.store, refused), taskIn(h.store, parked)]).toMatchObject([{ state: 'failed', goalId: 'g1' }, { state: 'paused' }]);
      const rows = h.store.tasks();
      expect(rows.ok ? rows.value.filter((r) => r.brief === 'fix the receipt' || r.brief.startsWith('plan more')) : null).toEqual([]);
      // Nothing queued it again, and the goal started nothing.
      expect([h.seen.filter((e) => e.type === 'task.resumed'), s.started]).toEqual([[], []]);
    } finally {
      s.goals.stop();
    }
  });
});

describe('the filing door', () => {
  it('files a line about a file only an unmerged goal has onto that goal, and says so', async () => {
    const { h, repo } = await withOpenGoal();
    const joins: string[] = [];
    const tasks = { ...noTasks, join: (goalId: string) => { joins.push(goalId); return ok(`→ implement #12 on goal ${goalId}`); } };
    const said = await delegated({ cwd: repo, repo, store: h.store, bus: h.bus, tasks, asker: h.asker, offer: () => Promise.resolve(err('no offer in this test')) }, 'In src/cli.js, attribute each coupon line in engine order', { spec: { doneWhen: [], constraints: [] } });
    expect(joins).toEqual(['g1']);
    expect(said).toBe('→ implement #12 on goal g1 — src/cli.js is only on goal g1, not merged yet');
  });
});

// The developer drive, 2026-12-10: on full-auto the plan runs with no card (`plan-card.ts unattended`), and the line
// that filed it said "the plan card follows".
describe('the line that files planned work', () => {
  it('promises the plan card only where one will be shown', () => {
    const store = freshStore();
    const plan: Plan = { tasks: [{ line: 'add the index', mode: 'implement', depends_on: [] }, { line: 'add the search box', mode: 'implement', depends_on: [0] }] };
    const acks = [{}, { unattended: true }].map((o) => { const r = planParentGoal(store, { line: 'add search', plan, owner: 'add search' }, () => undefined, o); return r.ok ? r.value.ack : r.error; });
    expect(acks.map((a) => a.split(' — '))).toEqual([['→ goal g1: 2 linked tasks for "add search"', 'the plan card follows'], ['→ goal g2: 2 linked tasks for "add search"', 'full-auto runs them with no card']]);
    store.close();
  });
});
