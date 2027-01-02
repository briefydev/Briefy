import { bootHarness, filedTask } from './fixture.js';
import { answerLease, answerRunner, switchesOnMove } from './model-fixture.js';
import { emptyReport } from '../workers/report.js';
import { resumeControls } from './reopen.js';
import { taskIn } from '../memory/store.js';
import { requestTaskStop } from './task-stop.js';
import { fileReviewTask } from './review-session.js';
import * as branchDiff from './branch-diff.js';
import { fakeDone } from './completion-fixture.js';
// A resume taken (row 41, 2026-10-01). `/resume N` wrote nothing on the row until a worker started — a slot, a compile
// and a boot later — so the board, every client and the one wait `briefy say --wait` and `briefy mcp` share read the
// task as paused, or stranded, in between; and its turn named no task, because a resume files none, so
// `briefy say --wait "/resume N"` — what the paused exit tells you to run — had nothing to wait on.
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../core/config.js';
import * as choices from './choices.js';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { FOR_AN_UPDATE } from '../core/words.js';
import { adapterOf, bootOn, capabilityNamed, checkpointEvent, MODEL_MOVED, observe, observeMany, oneStepWorker, quietWorker, reportEvent, reportWith, rowOf, toolEvent, untilEvent, type WorkerEvent } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import { ADAPTER_IDS, identityOf, type Capability, type SteeredLine, type WorkerAdapter } from '../workers/adapter.js';
import { commitFiles, fixtureRepo, gitSync, tempDir, until } from '../workers/fixture.js';
import type { Booted } from './boot.js';
import { OWNERS_PRECEDENCE } from './brief.js';
import { identify } from './identity.js';
import { pausedOutcome } from './legs.js';
import { withRetryOwner } from './retry-fixture.js';
import { keepRefusals } from './retry-limits.js';
import { UNDER_PLAN } from './task-controls.js';
import { keepStart } from './goal-waits.js';
import * as daemonGitModule from '../workers/daemon-git.js';

/** The subscription session adapter, by its place in the list: its name is not written outside `src/workers` (R18). */
const [SESSION = 'codex'] = ADAPTER_IDS;

/** Task 1 resumed on the daemon after a restart, run to its end, and that daemon stopped. */
const resumedToEnd = async (second: Booted): Promise<void> => {
  const over = untilEvent(second, (e) => (e.type === 'task.done' || e.type === 'task.failed') && e.taskId === '1');
  await second.tasks.resume('1');
  await over;
  await second.stop();
};

/** A repo and a store for a daemon to restart on. */
const restartable = async (): Promise<{ readonly repo: string; readonly db: string }> => ({ repo: await fixtureRepo({ 'README.md': 'base\n', '.briefy.json': '{"checks":[]}' }, 'base'), db: join(await tempDir(), 'store.sqlite') });

/** A worker that reads the readme and holds each leg until its `legs` entry is let go; `ending` runs as a leg ends. */
const heldReader = (inputs: string[], legs: readonly PromiseWithResolvers<undefined>[], ending: () => void = () => undefined): WorkerAdapter => adapterOf(() => async function* send(input: string) {
  const at = inputs.push(input) - 1;
  yield toolEvent('Read', { file_path: 'README.md' });
  await legs[at]?.promise;
  ending();
  yield checkpointEvent('read the readme', ['read it']);
});

/** Task 1 run on `first`, once its worker is reading. */
const reading = async (first: Booted): Promise<{ readonly runner: NonNullable<Booted['runner']>; readonly ran: Promise<unknown> }> => {
  if (first.runner === null) throw new Error('no runner');
  const ran = first.runner.run('1', 'read the readme', 'implement');
  await untilEvent(first, (e) => e.type === 'worker.tool');
  return { runner: first.runner, ran };
};

/** The daemon stopped while a leg is held, the leg then let go, and task 1 resumed on the next daemon, whose worker
 *  reports at once: the input of each leg that daemon ran. */
const restartedMidLeg = async (o: { readonly first: Booted; readonly ran: Promise<unknown>; readonly leg: PromiseWithResolvers<undefined> | undefined; readonly repo: string; readonly db: string }): Promise<readonly string[]> => {
  const stopping = o.first.stop();
  o.leg?.resolve(undefined);
  await stopping;
  await o.ran;
  const later: string[] = [];
  await resumedToEnd(await bootOn(o.repo, o.db, [adapterOf(() => async function* send(input: string) { later.push(input); yield await Promise.resolve(reportEvent('read it')); })]));
  return later;
};

/** Task 1 as a restart leaves one it found stopped: `paused` with the worker that died on it, or — taken by no worker
 *  before the daemon stopped — `queued` with none, and the words that say how it starts. */
const STOPPED = {
  paused: { state: 'paused', workerId: 'codex-9', lastAction: 'Bash', summary: 'paused by a restart — /resume 1' },
  stranded: { state: 'queued', lastAction: 'waiting — briefy restarted before anyone picked this up; /resume 1 starts it as you wrote it' },
} as const;

const stopped = async (how: keyof typeof STOPPED): Promise<{ readonly b: Booted; readonly seen: readonly Stamped[]; readonly over: Promise<void> }> => {
  const { b, seen } = await observe(quietWorker());
  b.store.ensureTask('1', 'write a note', 'implement');
  b.store.updateTask('1', STOPPED[how]);
  return { b, seen, over: untilEvent(b, (e) => e.type === 'task.done' || e.type === 'task.failed') };
};

describe('a resume taken (row 41)', () => {
  it.each(['', pausedOutcome('by you')])('refuses a queued active run in a usage wait, even with an old summary %j', async (summary) => {
    const h = bootHarness(), id = filedTask(h, 'read the request', { state: 'running', summary });
    expect(h.store.updateTask(id, { state: 'queued', fromStates: ['running'], lastAction: 'waiting for the usage window to reopen' }).ok).toBe(true);
    const lease = answerLease(async function* () { await Promise.resolve(); });
    const held = Promise.withResolvers<Result<ReturnType<typeof emptyReport>, string>>(), going = new Map([[id, held.promise]]);
    const run = vi.fn().mockResolvedValue(ok(emptyReport()));
    const controls = resumeControls(answerRunner(h, lease).options, { going, active: new Map([[id, lease]]), run, rowOf: (taskId) => taskIn(h.store, taskId), held: () => undefined, busy: () => 'the task is already starting' });
    const resumed = controls.resume(id);
    try {
      // A busy refusal resolves without releasing the running task; no timer or usage-window expiry is needed.
      expect(await Promise.race([resumed, Promise.resolve('waited on the run')])).toEqual(err('the task is already starting'));
      expect(h.seen.filter((event) => event.type === 'task.resumed')).toHaveLength(0);
      expect(taskIn(h.store, id)?.lastAction).toBe('waiting for the usage window to reopen');
    } finally { going.delete(id); held.resolve(ok(emptyReport())); await resumed; h.store.close(); }
    expect(run).toHaveBeenCalledTimes(0);
  });

  it('joins a retiring paused run once before admitting competing resumes', async () => {
    const h = bootHarness();
    expect(h.store.ensureTask('1', 'read the request', 'investigate').ok).toBe(true);
    expect(h.store.updateTask('1', { state: 'paused' }).ok).toBe(true);
    const retired = Promise.withResolvers<Result<ReturnType<typeof emptyReport>, string>>();
    const finished = Promise.withResolvers<Result<ReturnType<typeof emptyReport>, string>>();
    const entered = Promise.withResolvers<undefined>();
    const going = new Map([['1', retired.promise]]);
    const run = vi.fn(() => {
      expect(h.store.updateTask('1', { state: 'running' }).ok).toBe(true);
      going.set('1', finished.promise);
      entered.resolve(undefined);
      return finished.promise;
    });
    const { options } = answerRunner(h, answerLease(async function* () { await Promise.resolve(); }));
    const controls = resumeControls(options, { going, active: new Map(), run, rowOf: (id) => taskIn(h.store, id), held: () => undefined, busy: (id) => `task #${id} is already starting` });
    const first = controls.resume('1'), second = controls.resume('1');
    try {
      expect(run).not.toHaveBeenCalled();
      expect(taskIn(h.store, '1')?.state).toBe('paused');
      going.delete('1');
      retired.resolve(ok(emptyReport()));
      await Promise.race([entered.promise, first.then((result) => { throw new Error(`resume ended before admission: ${result.ok ? 'unexpected success' : result.error}`); })]);
      expect(await second).toEqual(err('task #1 is already starting'));
      expect(run).toHaveBeenCalledTimes(1);
      expect(h.seen.filter((event) => event.type === 'task.resumed')).toHaveLength(1);
      finished.resolve(ok(emptyReport()));
      expect((await first).ok).toBe(true);
    } finally {
      retired.resolve(ok(emptyReport())); finished.resolve(ok(emptyReport()));
      await Promise.allSettled([first, second]); h.store.close();
    }
  });

  it('is work about to start on the row and on the bus from that moment, not from its worker’s start', async () => {
    for (const how of ['paused', 'stranded'] as const) {
      const { b, seen, over } = await stopped(how);
      // The run is asked for before anything the reply adds is read from git.
      const asked = b.runner === null ? null : vi.spyOn(b.runner, 'resume');
      const taken = b.tasks.resume('1');
      expect([rowOf(b, '1'), asked?.mock.calls.length]).toMatchObject([{ state: 'queued', lastAction: '' }, 1]);
      expect(seen.flatMap((e) => (e.type === 'task.resumed' ? [e.taskId] : []))).toEqual(['1']);
      expect(seen.some((e) => e.type === 'task.started')).toBe(false);
      expect((await taken).ok).toBe(true);
      await over;
      await b.stop();
    }
  });

  // The fourth walk, 2026-11-29: a task its checks had ended, its refused report unsettled on record, was held again at
  // once by every resume. It starts now, words or none (2026-12-15).
  it('runs a task its checks had held on your own words, told once', async () => {
    // What its worker is given: the settled words once; its count of corrections starts over.
    const inputs: string[] = [];
    const { b, seen } = await observe(adapterOf(() => async function* send(input: string): AsyncGenerator<WorkerEvent> { inputs.push(input); yield await Promise.resolve(reportWith('did the piece it was given', [])); }));
    b.store.ensureTask('1', 'mend the note', 'implement');
    await withRetryOwner(b.store, '1', (l) => { keepRefusals(b, { taskId: '1' }, l, { refused: 'failure', status: 'failed', grant: '' }); });
    b.store.updateTask('1', { state: 'failed', summary: 'held: test unresolved — the planted run did not load' });
    const over = untilEvent(b, (e) => e.type === 'task.done' || e.type === 'task.failed' || e.type === 'task.paused');
    expect((await b.tasks.resume('1', 'fix the import test')).ok).toBe(true);
    await over;
    const kept = b.store.taskRetries('1');
    await b.stop();
    expect(seen.flatMap((e) => (e.type === 'task.started' || e.type === 'task.paused' ? [e.type] : []))).toEqual(['task.started']);
    expect(kept.ok ? kept.value.state.retries : kept.error.message).toBe(0);
    expect(inputs.join('\n').split('Since then the owner said: fix the import test')).toHaveLength(2);
  });

  it('is named in the answer of the turn that took it, as a filed task is', async () => {
    const { b, over } = await stopped('paused');
    const r = await b.front.run('/resume 1');
    expect(r.ok ? r.value.filed : r.error).toEqual(['1']);
    await over;
    await b.stop();
  });

  // One resume is one move: lifting the user's stop queues the row, and the runner's own requeue does not move it again.
  it.each(['their /resume', 'their yes on the card', 'a pause alone'] as const)('says task.resumed once for %s', async (door) => {
    const { b, seen, over } = await stopped('paused');
    const before = taskIn(b.store, '1');
    if (before === undefined) throw new Error('no task 1');
    if (door !== 'a pause alone') expect(requestTaskStop({ store: b.store, bus: b.bus }, before, 'stopped from the board', 'user').ok).toBe(true);
    const row = taskIn(b.store, '1');
    const authority = door === 'their yes on the card' ? { stop: row?.stopRevision ?? 0, hold: row?.heldRevision ?? 0 } : true;
    expect((await b.tasks.resume('1', '', undefined, authority)).ok).toBe(true);
    await over;
    expect(seen.filter((e) => e.type === 'task.resumed' && e.taskId === '1')).toHaveLength(1);
    await b.stop();
  });

  // Row 41: a resume was refused only for a task a worker held, and a resume taken has none until a slot, a compile
  // and a boot later — so a second `/resume`, a board drag or a plan card answered `start` in that while started a
  // second run on the same task and its checkout.
  it('is one run: asked again before its worker is up, by any door, it starts nothing more', async () => {
    const { b, seen } = await stopped('paused');
    if (b.runner === null) throw new Error('no runner');
    const one = b.runner.resume('1');
    // `/resume` and a board drag come through the controls; a plan card's `start` is a run asked for directly.
    expect(await b.tasks.resume('1')).toEqual(err('task #1 is already starting'));
    const [first, again, started] = await Promise.all([one, b.runner.resume('1'), b.runner.run('1', 'write a note', 'implement')]);
    expect(first.ok).toBe(true);
    expect([again, started]).toEqual([err('task #1 is already starting'), err('task #1 is already starting')]);
    expect(seen.filter((e) => e.type === 'task.resumed' || e.type === 'task.started').map((e) => e.type)).toEqual(['task.resumed', 'task.started']);
    await b.stop();
  });

  // S165: a goal's task with no branch of its own, blocked and resumed, was cut from main (#426 base 38aaa49a), so it
  // could not see what the goal's earlier tasks had landed. It starts from its goal's branch.
  it('of a goal’s task with no branch of its own starts from the goal branch, with what the goal already landed', async () => {
    const repo = await fixtureRepo({ 'README.md': 'base\n' }, 'base');
    gitSync(repo, ['checkout', '-q', '-b', 'goal/login']);
    await commitFiles(repo, { 'auth.js': 'export const auth = 1;\n' }, 'the goal’s first task');
    gitSync(repo, ['checkout', '-q', '-']);
    const saw: boolean[] = [];
    const { b } = await observe(oneStepWorker(async function* (o) {
      saw.push(existsSync(join(o.cwd, 'auth.js')));
      yield await Promise.resolve(toolEvent('Read', { file_path: 'auth.js' }));
    }), repo);
    const goal = b.store.addGoal('ship the login', '');
    if (!goal.ok) throw goal.error;
    b.store.updateGoal(goal.value, { branch: 'goal/login' });
    b.store.ensureTask('1', 'add the login route', 'implement');
    b.store.updateTask('1', { goalId: goal.value, state: 'blocked', lastAction: 'blocked' });
    const [resumed] = await Promise.all([b.tasks.resume('1'), untilEvent(b, (e) => e.type === 'task.done' || e.type === 'task.failed')]);
    await b.stop();
    expect(resumed.ok).toBe(true);
    expect(saw).toEqual([true]);
  });

  // #1483, 2026-10-22 16:38: a review queued to start from #1482's branch was paused in the slot queue for an update,
  // and the next daemon cut it from main (117fa63b): its `from` lived only in the first daemon's run, never on its row.
  // The #1500 review: a review queued `against` the identity that wrote the branch keeps that too, so the next daemon
  // never places it on the model it reviews (A3, A11). The #1509 re-check: `identify` stamps a row's identity before its
  // branch is cut (`tasks.ts attempt`), and a row stopped between the two was cut from main all the same.
  // A review has places of its own, which a repo's count of workers never holds: one is queued behind the daemon's one
  // review place, held by another review.
  it.each([
    { kind: 'work you asked for', mode: 'implement', reviewOf: null, placed: undefined, stamped: false, held: '1 of 1 running here' },
    { kind: 'a review filed against its writer', mode: 'review', reviewOf: '9', placed: 'model-a', stamped: false, held: '1 of 1 reviews running' },
    { kind: 'work stopped once its identity was stamped, before its branch was cut', mode: 'implement', reviewOf: null, placed: undefined, stamped: true, held: '1 of 1 running here' },
  ] as const)('of $kind, queued from a branch and paused there for an update, starts from that branch on the next daemon', async ({ mode, reviewOf, placed, stamped, held }) => {
    if (mode === 'review') vi.spyOn(choices, 'choices').mockResolvedValue({ ...choices.liveConfig({ ...DEFAULT_CONFIG, limits: { workers: 1 } }, () => Promise.resolve()), saved: { policy: 'balanced', pin: '' } });
    try { await startsFromItsBranch({ mode, reviewOf, placed, stamped, held }); } finally { vi.restoreAllMocks(); }
  });

  /** Task 1 queued from `feat/x` behind task 0, paused there for an update, and resumed on the next daemon. Task 9, which
   *  wrote `feat/x`, may land meanwhile and take its branch with it: where `feat/x` stood is read before anything runs. */
  const startsFromItsBranch = async ({ mode, reviewOf, placed, stamped, held }: { readonly mode: 'implement' | 'review'; readonly reviewOf: string | null; readonly placed: string | undefined; readonly stamped: boolean; readonly held: string }): Promise<void> => {
    const repo = await fixtureRepo({ 'README.md': 'base\n', '.briefy.json': '{"checks":[],"limits":{"here":1}}' }, 'base');
    gitSync(repo, ['checkout', '-q', '-b', 'feat/x']);
    await commitFiles(repo, { 'auth.js': 'export const auth = 1;\n' }, 'the reviewed work');
    gitSync(repo, ['checkout', '-q', '-']);
    const [branchTip, mainTip] = [gitSync(repo, ['rev-parse', 'feat/x']), gitSync(repo, ['rev-parse', 'HEAD'])];
    const db = join(await tempDir(), 'store.sqlite');
    let release = (): void => undefined;
    const ahead = new Promise<void>((r) => { release = r; });
    // The repo's own limit leaves one slot, and task 0 holds it until released.
    const first = await bootOn(repo, db, [oneStepWorker(async function* () { await ahead; yield toolEvent('Read', { file_path: 'README.md' }); })]);
    if (first.runner === null) throw new Error('no runner');
    // Task 9 wrote feat/x on model-b, the one a review placed with nothing to run against takes: a review of it runs
    // against that identity (`fix-line.ts reviewAt`), so on model-a.
    first.store.ensureTask('9', 'add the auth work', 'implement');
    expect(fakeDone(first.store, '9', { branch: 'feat/x', adapter: 'codex', model: 'model-b' }).ok).toBe(true);
    first.store.ensureTask('1', 'review the auth work', mode);
    first.store.updateTask('1', { reviewOf });
    const holding = first.runner.run('0', 'read the readme', mode);
    await untilEvent(first, (e) => e.type === 'task.started' && e.taskId === '0');
    const queued = untilEvent(first, (e) => e.type === 'task.alert' && e.taskId === '1' && e.detail.includes(held));
    const ran = first.runner.run('1', 'review the auth work', mode, { from: 'feat/x', ...(reviewOf === null ? {} : { against: identityOf('codex', 'model-b') }) });
    await queued;
    first.runner.pause('1', FOR_AN_UPDATE);
    await ran;
    if (stamped) identify({ store: first.store, repo }, { taskId: '1', line: 'review the auth work', mode }, rowOf(first, '1') ?? undefined);
    release();
    await holding;
    await first.stop();
    const heads: string[] = [];
    const models: (string | null | undefined)[] = [];
    const second = await bootOn(repo, db, [adapterOf((o) => async function* send() { heads.push(gitSync(o.cwd, ['rev-parse', 'HEAD'])); yield await Promise.resolve(reportWith('read it', [])); }, capabilityNamed('codex', 'plan', ['model-a', 'model-b']))]);
    second.bus.subscribe((e) => { if (e.type === 'task.started' && e.taskId === '1') models.push(e.model); });
    await resumedToEnd(second);
    expect([heads[0], heads[0] === mainTip]).toEqual([branchTip, false]);
    if (placed !== undefined) expect(models[0]).toBe(placed);
  };

  // The #797 review: goals that could not be read were taken as "no goal branch", and the task was cut from main with
  // nothing said — S165 again, hidden. `/resume` refuses, saying why, and the row says it too; no worker starts.
  it('of a goal’s task whose goals cannot be read is refused, saying why, never cut from main', async () => {
    const { b, seen } = await stopped('paused');
    expect(b.store.updateTask('1', { state: 'queued' }).ok).toBe(true);
    expect(b.store.updateTask('1', { goalId: 'g7', state: 'blocked' }).ok).toBe(true);
    Object.assign(b.store, { goals: () => err(new Error('database is locked')) });
    const r = await b.front.run('/resume 1');
    const why = "task #1 cannot resume: goal g7's branch could not be read (database is locked), and cut from main it would not see the goal's earlier work";
    expect(r.ok ? r.value.text : r.error).toContain(why);
    expect(rowOf(b, '1')).toMatchObject({ state: 'blocked', lastAction: why });
    expect(seen.some((e) => e.type === 'task.started' || e.type === 'task.resumed')).toBe(false);
    await b.stop();
  });
});

// Plan step 3 (2026-10-13): #166 stopped on a line Briefy's own brief added, and nothing could put the brief right — a tell
// reaches only a running task, and `/resume` took an id alone.
/** The CLIs a task is resumed on when its row recorded one (1345 was on codex-native-41). None of them sets its own
 *  `render` — only `raw.ts` does — so `legs.ts` draws their brief with `asMarkdown`, as it does here. */
const RECORDED = ['codex-native', 'codex', SESSION] as const;

/** Task 1 paused on `brief`, its worker recording each input it is handed and reporting `summary` — or, with `on`, its
 *  row naming `on` as the CLI it last ran on, beside a worker of every RECORDED CLI, so the row is what picks one. */
const pausedOn = async (brief: string, summary: string, on?: Capability['id']): Promise<{ readonly b: Booted; readonly seen: readonly Stamped[]; readonly told: readonly string[]; readonly over: Promise<void> }> => {
  const told: string[] = [];
  const recording = (capability: Capability): WorkerAdapter => adapterOf(() => async function* send(input: string) {
    told.push(input);
    yield await Promise.resolve(reportWith(summary, []));
  }, capability);
  const { b, seen } = await (on === undefined ? observe(recording(SCRIPTED)) : observeMany(RECORDED.map((id) => recording(capabilityNamed(id, 'plan')))));
  b.store.ensureTask('1', brief, 'implement');
  b.store.updateTask('1', on === undefined ? STOPPED.paused : { ...STOPPED.paused, workerId: `${on}-40`, adapter: on });
  return { b, seen, told, over: untilEvent(b, (e) => e.type === 'task.done' || e.type === 'task.failed') };
};

describe('a resume with what holds now', () => {
  it('tells the worker what was settled since it stopped, beside its checkpoint, and says so', async () => {
    const { b, told, over } = await pausedOn('write a note', 'kept the setup rows');
    const said = await b.tasks.resume('1', 'the repo’s picker test holds: keep the setup rows');
    expect(said.ok ? said.value : said.error).toBe('task #1 resumes from its last checkpoint, told: the repo’s picker test holds: keep the setup rows');
    await over;
    expect(told.join('\n')).toContain('This task stopped before. Since then it was settled: the repo’s picker test holds: keep the setup rows');
    await b.stop();
  });

  // The walk, 2026-11-30: under the plan dial a resumed task's edits are refused; the resume's answer says so, once.
  it('says on resume that the plan dial refuses its edits', async () => {
    const { b, over } = await pausedOn('write a note', 'kept the setup rows');
    b.tasks.setProfile('plan');
    const said = await b.tasks.resume('1');
    const text = said.ok ? said.value : said.error;
    expect(text).toBe(`task #1 resumes from its last checkpoint · ${UNDER_PLAN}`);
    expect(text.split('read only').length - 1).toBe(1);
    await over;
    await b.stop();
  });

  // A `/resume 279 Take your option (a), I authorise it` authorises a test edit: were its words to sit below the
  // brief's "never edit a test", the worker would fail again on an edit only the user can authorise.
  it('puts the user’s typed /resume words above the brief, saying they win over its line', async () => {
    const { b, seen, told, over } = await pausedOn('fix the hook\nConstraint: never edit a test', 'edited the test as authorised');
    await b.front.run('/resume 1 Take your option (a), I authorise it');
    await over;
    const input = told[0] ?? '';
    expect(input.indexOf(OWNERS_PRECEDENCE)).toBeGreaterThan(0);
    expect(input.indexOf(OWNERS_PRECEDENCE)).toBeLessThan(input.indexOf('Take your option (a), I authorise it'));
    expect(input.indexOf('Take your option (a), I authorise it')).toBeLessThan(input.indexOf('never edit a test'));
    expect(seen.flatMap((e) => (e.type === 'task.told' ? [[e.text, e.by, e.atResume]] : []))).toEqual([['Take your option (a), I authorise it', undefined, true]]);
    await b.stop();
  });

  // S220, 2026-10-17 20:58: `/resume 776 <what holds>` on a task held at its checks was told "report as before", so its
  // worker re-reported with no commit and the same test held it again five minutes later.
  it('to a task held at its checks, asks for work and a commit on those words before the checks run again', async () => {
    const held = 'held: test unresolved — test: inconclusive — it named no failing test file, so nothing was probed';
    for (const summary of [held, 'verifier: test failed — the same check refused it twice with the same output']) {
      const { b, told, over } = await pausedOn('fix the client', 'fixed the listen');
      b.store.updateTask('1', { state: 'failed', summary });
      await b.tasks.resume('1', 'listen on $PORT, not a port of its own');
      await over;
      const input = told[0] ?? '';
      expect(input).toContain(`This task was held at its checks: ${summary}\nSince then the owner said: listen on $PORT, not a port of its own`);
      expect(input).toContain('Act on that in this turn, and commit what it changes, before you report');
      expect(input).not.toContain('report as before');
      await b.stop();
    }
  });

  // 1345, 2026-10-22 15:16: `/resume 1345 <words>` on a task held at its checks started codex-native-41, "resumed on its
  // recorded CLI and model": a fresh session on a fresh brief (a `/resume` reopens no vendor session), whose worker
  // re-reported without acting on the words and was held again (459361). What it was sent is recorded nowhere, so why
  // is a reading, not a finding: the carry was written below the checkpoint's handoff, the lowest lines of a capped
  // segment, and a handoff that filled the cap left the carry out of the brief.
  it.each(RECORDED)('to a task held at its checks, resumed on its recorded %s, hands that worker the words and the carry above a long checkpoint', async (id) => {
    const summary = 'held: test unresolved — red on the base too';
    const words = 'merge main first: the base is red without it';
    const { b, seen, told, over } = await pausedOn('fix the client', 'merged main', id);
    // ~17 tokens a line, so the checkpoint alone is over the handoff's 1500-token cap (`BRIEF.handoff`).
    const remaining = Array.from({ length: 100 }, (_, i) => `step ${String(i)}: read the gate log, the failing test and the base once more`);
    b.store.updateTask('1', { state: 'failed', summary, checkpoint: JSON.stringify({ kind: 'checkpoint', goal: 'fix the client', remaining }) });
    await b.front.run(`/resume 1 ${words}`);
    await over;
    const started = seen.flatMap((e) => (e.type === 'task.started' ? [e] : []));
    expect(started.map((e) => e.adapter)).toEqual([id]);
    expect(started[0]?.reason).toContain('resumed on its recorded CLI and model');
    const input = told[0] ?? '';
    expect(input).toContain(`you said: ${words}`);
    expect(input).toContain(`This task was held at its checks: ${summary}\nSince then the owner said: ${words}`);
    expect(input).toContain('- step 0: read the gate log');
    expect(input.indexOf('Since then the owner said')).toBeLessThan(input.indexOf('- step 0: read the gate log'));
    await b.stop();
  });
});

// A tell said as the task starts must not sit in its first brief — the brief the user's word is read into is built
// after it — as well as in `## from the user` at the next leg.
describe('a tell to a running task', () => {
  const TOLD = 'use jose, not jsonwebtoken';
  /** A worker recording every input it is handed: a checkpoint on each of its first `checkpoints` legs, after `before`
   *  (`MODEL_MOVED`: one a person switches the task on), then a report. */
  const recording = (inputs: string[], checkpoints: number, before: readonly WorkerEvent[] = []) => adapterOf(() => async function* send(input: string) {
    inputs.push(input);
    if (inputs.length <= checkpoints) { yield toolEvent('Read', { file_path: 'routes.ts' }); yield* before; }
    yield await Promise.resolve(inputs.length <= checkpoints ? checkpointEvent('add auth', ['read the routes']) : reportEvent('added auth with jose'));
  });
  const toldOf = (seen: readonly Stamped[]): readonly string[] => seen.flatMap((e) => (e.type === 'task.told' ? [e.text] : []));
  /** A run of two legs told TOLD as it starts: the next leg has it once, in `## from the user`, and the bus once. */
  const toldAtStart = async (before: readonly WorkerEvent[]): Promise<readonly Stamped[]> => {
    const inputs: string[] = [];
    const { b, seen } = await observe(recording(inputs, 1, before));
    switchesOnMove(b);
    const tell = b.bus.subscribe((e) => { if (e.type === 'worker.tool') { tell(); b.tasks.tell(e.taskId, TOLD); } });
    const ran = await b.runner?.run('1', 'add auth to the api', 'implement');
    await b.stop();
    expect(ran?.ok).toBe(true);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]).not.toContain(TOLD);
    expect(inputs[1]).toContain(`## from the user\n- ${TOLD}`);
    expect(inputs[1]?.split(TOLD)).toHaveLength(2);
    expect(toldOf(seen)).toEqual([TOLD]);
    return seen;
  };

  it('reaches the worker at its next leg in the user’s words and is on the bus once, never in the brief it started on', async () => {
    expect((await toldAtStart([])).some((e) => e.type === 'worker.rotated')).toBe(false);
  });

  // The review of the fix above: a leg that rotates hands its tell over in `## from the user` too, and the rotated brief
  // read it off the bus as well — the worker taking over was told it twice, once above the task.
  it('reaches a worker taking over at a rotation once, in `## from the user`, never in its brief as well', async () => {
    expect((await toldAtStart(MODEL_MOVED)).filter((e) => e.type === 'worker.rotated')).toHaveLength(1);
  });

  /** Task 1 run to its end, told as it ends by `tell`, and resumed: every input its worker was handed, and the bus. */
  const toldAsItEnds = async (tell: (b: Booted) => void): Promise<{ readonly inputs: readonly string[]; readonly seen: readonly Stamped[] }> => {
    const inputs: string[] = [];
    const { b, seen } = await observe(recording(inputs, 0));
    const once = b.bus.subscribe((e) => { if (e.type === 'task.done') { once(); tell(b); } });
    expect((await b.runner?.run('1', 'add auth to the api', 'implement'))?.ok).toBe(true);
    expect((await b.runner?.resume('1'))?.ok).toBe(true);
    await b.stop();
    return { inputs, seen };
  };

  it('said as its run ended, before any leg read it, rides the next run’s brief above the task — once, not at a leg it may never reach', async () => {
    const { inputs, seen } = await toldAsItEnds((b) => b.tasks.tell('1', TOLD));
    expect(toldOf(seen)).toEqual([TOLD]);
    expect(inputs).toHaveLength(2);
    const next = inputs[1] ?? '';
    expect(next.indexOf(OWNERS_PRECEDENCE)).toBeGreaterThan(0);
    expect(next.indexOf(OWNERS_PRECEDENCE)).toBeLessThan(next.indexOf(`you said: ${TOLD}`));
    expect(next).not.toContain('## from the user');
  });

  // Briefy's own words are in no user history, so the run's end must not drop them: the next run's first leg is handed
  // them.
  it('said by Briefy as its run ended, before any leg read it, reaches the next run’s first leg once, in `## from the user`', async () => {
    const { inputs } = await toldAsItEnds((b) => b.runner?.tell('1', 'the answer is yes', 'briefy'));
    expect(inputs.map((input) => input.split('the answer is yes').length - 1)).toEqual([0, 1]);
    expect(inputs[1]).toContain('## from the user\n- the answer is yes');
  });

  // A tell kept for a running task's next leg lived in the runner's memory alone, and the daemon after a restart never
  // handed it on: the person's words came back only as history, and Briefy's own were gone.
  it('not yet read when the daemon restarts, reaches the next daemon’s first leg once; one a leg read is not handed again', async () => {
    const { repo, db } = await restartable();
    const inputs: string[] = [];
    const legs = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    const first = await bootOn(repo, db, [heldReader(inputs, legs)]);
    const { runner, ran } = await reading(first);
    expect(first.tasks.tell('1', TOLD).ok).toBe(true);
    legs[0]?.resolve(undefined);
    await untilEvent(first, (e) => e.type === 'worker.tool' && inputs.length === 2);
    expect([first.tasks.tell('1', 'keep it short').ok, runner.tell('1', 'the answer is yes', 'briefy').ok]).toEqual([true, true]);
    const later = await restartedMidLeg({ first, ran, leg: legs[1], repo, db });
    expect(inputs[1]).toContain(`## from the user\n- ${TOLD}`);
    expect(later).toHaveLength(1);
    const next = later[0] ?? '';
    expect(next.slice(next.indexOf('## from the user'))).toBe('## from the user\n- keep it short\n- the answer is yes');
    expect(['keep it short', 'the answer is yes', TOLD].map((words) => next.split(words).length - 1)).toEqual([1, 1, 1]);
  });

  // Were the words a leg's input carries said heard as the input is made, or taken to be in its run's brief, a daemon
  // stopped before that leg's worker answers would lose them: Briefy's own words are in no user history to read back.
  it('told while paused, in a resumed leg its worker never answered when the daemon stops, reach the next daemon’s first leg once', async () => {
    const { repo, db } = await restartable();
    const inputs: string[] = [], leg = Promise.withResolvers<undefined>();
    const first = await bootOn(repo, db, [adapterOf(() => async function* send(input: string) { inputs.push(input); await leg.promise; yield* []; })]);
    first.store.ensureTask('1', 'read the readme', 'implement');
    first.store.updateTask('1', { state: 'paused' });
    expect([first.tasks.tell('1', 'use pnpm').ok, first.runner?.tell('1', 'the answer is yes', 'briefy').ok]).toEqual([true, true]);
    const ran = first.tasks.resume('1');
    await until(() => inputs.length === 1, 10_000);
    const later = await restartedMidLeg({ first, ran, leg, repo, db });
    expect(inputs[0]).toContain('## from the user\n- use pnpm\n- the answer is yes');
    expect(later.map((input) => input.slice(input.indexOf('## from the user')))).toEqual(['## from the user\n- use pnpm\n- the answer is yes']);
    expect(['use pnpm', 'the answer is yes'].map((words) => (later[0] ?? '').split(words).length - 1)).toEqual([1, 1]);
  });

  it('told while running, in the next leg its worker never answered when the daemon stops, reach the next daemon’s first leg once', async () => {
    const { repo, db } = await restartable();
    const inputs: string[] = [], legs = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    const first = await bootOn(repo, db, [adapterOf(() => async function* send(input: string) {
      const at = inputs.push(input) - 1;
      if (at > 0) { await legs[at]?.promise; return; }
      yield toolEvent('Read', { file_path: 'README.md' });
      await legs[0]?.promise;
      yield checkpointEvent('read the readme', ['read it']);
    })]);
    const { runner, ran } = await reading(first);
    expect(runner.tell('1', 'the answer is yes', 'briefy').ok).toBe(true);
    legs[0]?.resolve(undefined);
    await until(() => inputs.length === 2, 10_000);
    const later = await restartedMidLeg({ first, ran, leg: legs[1], repo, db });
    expect(inputs[1]).toContain('## from the user\n- the answer is yes');
    expect(later.map((input) => input.split('the answer is yes').length - 1)).toEqual([1]);
  });

  // Were a line steered into the running turn said heard as soon as the CLI queues it, a daemon stop, which ends the
  // turn before it begins the line, would lose it. Briefy's own words are used: they are in no user history to read
  // back.
  it.each([
    ['no turn began it', false, 1],
    ['a turn began it', true, 0],
  ])('steered into the running turn when the daemon restarts and %s, reaches the next daemon’s first leg only where no turn began it', async (_when, begun, times) => {
    const { repo, db } = await restartable();
    const leg = Promise.withResolvers<undefined>(), unbegun: SteeredLine[] = [];
    const scripted = heldReader([], [leg], () => { for (const line of unbegun.splice(0)) line.back(); });
    const steering: WorkerAdapter = { ...scripted, spawn: (o) => ({ ...scripted.spawn(o), steer: (_text: string, line: SteeredLine) => { if (begun) line.taken(); else unbegun.push(line); return true; } }) };
    const first = await bootOn(repo, db, [steering]);
    const { runner, ran } = await reading(first);
    expect(runner.tell('1', 'the answer is yes', 'briefy')).toEqual(ok('task #1 reads your message in the turn it is running'));
    const later = await restartedMidLeg({ first, ran, leg, repo, db });
    expect(later.map((input) => input.split('the answer is yes').length - 1)).toEqual([times]);
  });
});

// 2026-11-09: the row was written before the reason was read, so every first start said it `resumed`, and the rule that
// chose its CLI was never named.
it('never says a first start resumed', async () => {
  const { b, seen } = await observe(quietWorker());
  try {
    await b.runner?.run('1', 'write a note', 'review');
    const reasons = seen.flatMap((e) => (e.type === 'task.started' ? [e.reason] : []));
    expect(reasons).toHaveLength(1);
    expect(reasons[0]).not.toContain('resumed');
  } finally { await b.stop(); }
});

// A card asks only where a yes can be followed: a task that cannot start gets no card, and the resume says why.
describe('the chat’s card on a task the user stopped', () => {
  const BOARD = { stopRevision: 1, stopReason: 'stopped from the board' } as const;

  it('is not raised once its goal is dropped, and the resume says so', async () => {
    const { b } = await observe(quietWorker());
    try {
      const goal = b.store.addGoal('add auth');
      if (!goal.ok) throw goal.error;
      b.store.ensureTask('1', 'write a note', 'implement');
      expect(b.store.updateTask('1', { state: 'failed', goalId: goal.value, ...BOARD }).ok).toBe(true);
      expect(b.tasks.refusedResume?.('1', 'hold')).toMatchObject({ act: 'resume', id: '1', revision: { stop: 1 } });
      expect(b.store.updateGoal(goal.value, { state: 'dropped' }).ok).toBe(true);
      expect(b.tasks.refusedResume?.('1', 'hold')).toBeNull();
      expect(await b.tasks.resume('1', '', 'briefy', 'hold')).toEqual(err(`task #1 is not resumed: goal ${goal.value} was dropped — it takes no new work; file this on its own`));
    } finally { await b.stop(); }
  });

  // A resume is asked before anything of it is kept: while Briefy stops, the run it would start is refused, so the
  // user's words are not kept for it and their stop stays as it was.
  it('is refused while Briefy stops, keeping no words and clearing no stop', async () => {
    const { b, seen } = await observe(quietWorker());
    try {
      b.store.ensureTask('1', 'write a note', 'implement');
      expect(b.store.updateTask('1', { state: 'failed', ...BOARD }).ok).toBe(true);
      b.runner?.stop();
      expect(await b.tasks.resume('1', 'also fix the import test', undefined, true)).toEqual(err('task #1 is not resumed: Briefy is stopping; /resume it again once Briefy is back'));
      expect(seen.filter((e) => (e.type === 'task.told' || e.type === 'task.resumed') && e.taskId === '1')).toEqual([]);
      expect(taskIn(b.store, '1')).toMatchObject({ state: 'failed', ...BOARD });
    } finally { await b.stop(); }
  });

  // A start Briefy's own stop refuses keeps where it was to start and says so on its row, at either silent exit: the
  // runner halted before the start was asked, or halted while the start waited for the task's earlier checkout. It
  // promises a start when Briefy is back only to a row the boot carries back: a review is its loop's, never carried.
  const STOPPED = 'queued · Briefy was stopping; this task ';
  const SHA = 'c0ffee'.padEnd(40, '0');
  const commentFix = (b: Booted): string => {
    const fix = b.store.addTask('fix what the comment asks', 'implement');
    if (!fix.ok) throw fix.error;
    return fix.value;
  };
  it.each([
    { when: 'before it is asked', mode: 'implement', said: 'starts when Briefy is back' },
    { when: 'while it waits to enter', mode: 'implement', said: 'starts when Briefy is back' },
    { when: 'before it is asked', mode: 'review', said: 'did not start' },
  ] as const)('refused as Briefy stops $when, a $mode row keeps its start and says it $said', async ({ when, mode, said }) => {
    const { b } = await observe(quietWorker());
    try {
      if (!b.runner) throw new Error('no runner');
      const row = b.store.addTask('work on what the comment asks', mode);
      if (!row.ok) throw row.error;
      expect(b.store.updateTask(row.value, { reviewOf: 'pr:12' }).ok).toBe(true);
      if (when === 'before it is asked') b.runner.stop();
      b.tasks.start(row.value, 'work on what the comment asks', mode, { from: SHA });
      if (when !== 'before it is asked') b.runner.stop();
      // Kept before anything awaits: a store closed right after still holds it.
      expect(taskIn(b.store, row.value)?.base).toBe(SHA);
      await vi.waitFor(() => { expect(taskIn(b.store, row.value)).toMatchObject({ state: 'queued', lastAction: `${STOPPED}${said}` }); });
    } finally { await b.stop(); }
  });

  // A branch name's commit can come back after the row has cut its own branch: that row's base is its own by then.
  it('keeps a start read late only on a row that has not cut its branch since', async () => {
    const { b } = await observe(quietWorker());
    const read = Promise.withResolvers<Result<string, Error>>();
    const real = daemonGitModule.daemonGit, asked = 'feature/comment^{commit}';
    const git = vi.spyOn(daemonGitModule, 'daemonGit').mockImplementation((at, args, io) => (args.includes(asked) ? read.promise : real(at, args, io)));
    try {
      const fix = commentFix(b);
      const kept = keepStart({ store: b.store, repo: '' }, taskIn(b.store, fix), 'feature/comment');
      expect(b.store.updateTask(fix, { branch: 'briefy/task-fix', base: 'own-base' }).ok).toBe(true);
      read.resolve(ok(SHA));
      await kept;
      expect([git.mock.calls.filter(([, args]) => args.includes(asked)).length, taskIn(b.store, fix)?.base]).toEqual([1, 'own-base']);
    } finally { vi.restoreAllMocks(); await b.stop(); }
  });

  it('of a fix whose start was never kept is refused, keeping no words, and never cut from main', async () => {
    const { b, seen } = await observe(quietWorker());
    try {
      const fix = commentFix(b);
      expect(b.store.updateTask(fix, { reviewOf: 'pr:12', base: '' }).ok).toBe(true);
      expect(await b.tasks.resume(fix, 'also read the tests', undefined, true)).toEqual(err(`task #${fix} cannot start: where it was to start from was not kept, and cut from main it would not hold what it fixes`));
      expect(seen.filter((e) => (e.type === 'task.told' || e.type === 'task.resumed') && e.taskId === fix)).toEqual([]);
    } finally { await b.stop(); }
  });

  // A filed review whose start is under way refuses a second resume, asked before the words are kept: a user who reads
  // the refusal and types them again must not leave them on the task twice. A `/pause` put on it meanwhile would refuse
  // that start, so there the resume queues it again, keeps the words once, and the start goes on. One paused before any
  // start is checked for changes as it was filed, goal or no goal.
  const filedReview = async (): Promise<{ readonly b: Booted; readonly seen: readonly Stamped[]; readonly job: string; readonly diff: PromiseWithResolvers<Awaited<ReturnType<typeof branchDiff.reviewChanges>>>; readonly runs: () => readonly string[] }> => {
    const { b, seen } = await observe(quietWorker());
    const diff = Promise.withResolvers<Awaited<ReturnType<typeof branchDiff.reviewChanges>>>();
    vi.spyOn(branchDiff, 'reviewChanges').mockReturnValue(diff.promise);
    if (!b.runner) throw new Error('no runner');
    const run = vi.spyOn(b.runner, 'run').mockReturnValue(new Promise(() => undefined));
    const target = b.store.addTask('blocked handoff', 'implement');
    if (!target.ok) throw target.error;
    // A base and a head the preflight can read its saved range from (`review-size.ts savedRange`).
    expect(fakeDone(b.store, target.value, { branch: 'handoff', base: 'abc123' }).ok).toBe(true);
    const of = taskIn(b.store, target.value);
    if (of === undefined) throw new Error('no reviewed task');
    const job = fileReviewTask({ store: b.store, bus: b.bus, start: () => undefined }, 'Review the handoff', 'review', { of, from: 'handoff', inputState: { head: 'empty-head' }, persist: true });
    if (!job.ok) throw new Error(job.error);
    return { b, seen, job: job.value, diff, runs: () => run.mock.calls.map((call) => call[0]) };
  };
  const checking = (job: string): string => `task #${job} is checking changes before restarting from handoff`;
  // A preflight still waiting on its diff would hold the stop's drain: every test settles it before stopping.
  const over = (diff: { readonly resolve: (read: Result<never, string>) => void }): void => { diff.resolve(err('the test is over')); };
  const endingsOf = (seen: readonly Stamped[], ids: readonly string[]): readonly unknown[] =>
    seen.flatMap((e) => (e.type === 'task.unreviewed' && ids.includes(e.taskId) ? [[e.type, e.taskId, e.why]] : e.type === 'task.failed' && ids.includes(e.taskId) ? [[e.type, e.taskId, e.noChanges]] : []));

  it.each([false, true])('of a filed review already starting answers what is true (paused meanwhile: %s)', async (pausedMeanwhile) => {
    const { b, seen, job, diff, runs } = await filedReview();
    try {
      // Queued as it was filed, with no goal: `/resume` takes it to the review loop, whose preflight then holds the diff.
      const first = await b.tasks.resume(job, '', undefined, true);
      expect(first.ok && first.value.startsWith(checking(job))).toBe(true);
      if (pausedMeanwhile) expect(b.runner?.pause(job)).toMatchObject({ ok: true });
      const again = await b.tasks.resume(job, 'also read the tests', undefined, true);
      const told = seen.filter((e) => e.type === 'task.told' && e.taskId === job);
      if (!pausedMeanwhile) {
        expect([again, told]).toEqual([err(`task #${job} is already starting as it was filed`), []]);
        return;
      }
      expect(again.ok && again.value.startsWith(`task #${job} is already starting as it was filed`)).toBe(true);
      expect([told.length, taskIn(b.store, job)?.state]).toEqual([1, 'queued']);
      diff.resolve(ok([{ file: 'README.md', added: 1, removed: 0 }]));
      await vi.waitFor(() => { expect(runs()).toEqual([job]); });
    } finally { over(diff); vi.restoreAllMocks(); await b.stop(); }
  });

  // Paused before any start, then resumed: the preflight finds no change, and the row and its reviewed task end.
  it.each([
    { what: 'a base git does not have, so git gives no reason and that task gets no word', real: false, endings: (job: string) => [['task.failed', job, true]] },
    { what: 'a real branch standing where it started, so that task is said unchanged first', real: true, endings: (job: string, of: string) => [['task.unreviewed', of, 'unchanged'], ['task.failed', job, true]] },
  ])('of a filed review paused before any start, checks for changes as it was filed and ends with none: $what', async ({ real, endings }) => {
    const { b, seen, job, diff, runs } = await filedReview();
    try {
      const of = taskIn(b.store, job)?.reviewOf ?? '';
      if (real) {
        gitSync(b.repo, ['branch', 'handoff']);
        expect(b.store.updateTask(of, { base: gitSync(b.repo, ['rev-parse', 'HEAD']) }).ok).toBe(true);
      }
      expect(b.runner?.pause(job)).toMatchObject({ ok: true });
      expect(taskIn(b.store, job)?.state).toBe('paused');
      const resumed = await b.tasks.resume(job, '', undefined, true);
      expect(resumed.ok && resumed.value.startsWith(checking(job))).toBe(true);
      diff.resolve(ok([]));
      await vi.waitFor(() => { expect(taskIn(b.store, job)).toMatchObject({ state: 'failed', summary: 'review: none · no changes to review' }); });
      expect([runs(), endingsOf(seen, [job, of])]).toEqual([[], endings(job, of)]);
    } finally { over(diff); vi.restoreAllMocks(); await b.stop(); }
  });

  it('is not raised while its run still goes, and the resume says so', async () => {
    const legs = [Promise.withResolvers<undefined>()];
    const { b } = await observe(heldReader([], legs));
    b.store.ensureTask('1', 'read the readme', 'implement');
    const { runner, ran } = await reading(b);
    try {
      expect(b.store.updateTask('1', BOARD).ok).toBe(true);
      expect(b.tasks.refusedResume?.('1', 'hold')).toBeNull();
      const busy = runner.resumable('1');
      expect(busy.ok).toBe(false);
      expect(await b.tasks.resume('1', '', 'briefy', 'hold')).toEqual(busy.ok ? ok('') : err(busy.error));
    } finally { legs[0]?.resolve(undefined); await ran; await b.stop(); }
  });
});
