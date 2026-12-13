import { bootHarness, filedTask } from './fixture.js';
import { answerLease, answerRunner } from './model-fixture.js';
import { emptyReport } from '../workers/report.js';
import { resumeControls } from './reopen.js';
import { taskIn } from '../memory/store.js';
import { fakeDone } from './completion-fixture.js';
// A resume taken (row 41, 2026-10-01). `/resume N` wrote nothing on the row until a worker started — a slot, a compile
// and a boot later — so the board, every client and the one wait `briefy say --wait` and `briefy mcp` share read the
// task as paused, or stranded, in between; and its turn named no task, because a resume files none, so
// `briefy say --wait "/resume N"` — what the paused exit tells you to run — had nothing to wait on.
import { describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { FOR_AN_UPDATE } from '../core/words.js';
import { adapterOf, bootOn, capabilityNamed, checkpointEvent, MODEL_MOVED, observe, observeMany, oneStepWorker, quietWorker, reportEvent, reportWith, rowOf, toolEvent, untilEvent, type WorkerEvent } from '../evals/kit.js';
import { SCRIPTED } from '../evals/scripted.js';
import { ADAPTER_IDS, identityOf, type Capability, type WorkerAdapter } from '../workers/adapter.js';
import { commitFiles, fixtureRepo, gitSync, tempDir } from '../workers/fixture.js';
import type { Booted } from './boot.js';
import { OWNERS_PRECEDENCE } from './brief.js';
import { identify } from './identity.js';
import * as throwProbe from './throw-probe.js';
import { pausedOutcome } from './legs.js';
import { withRetryOwner } from './retry-fixture.js';
import { keepRefusals } from './retry-limits.js';
import { UNDER_PLAN } from './task-controls.js';

/** The subscription session adapter, by its place in the list: its name is not written outside `src/workers` (R18). */
const [SESSION = 'codex'] = ADAPTER_IDS;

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
      const taken = b.tasks.resume('1');
      expect(rowOf(b, '1')).toMatchObject({ state: 'queued', lastAction: '' });
      expect(seen.flatMap((e) => (e.type === 'task.resumed' ? [e.taskId] : []))).toEqual(['1']);
      expect(seen.some((e) => e.type === 'task.started')).toBe(false);
      expect((await taken).ok).toBe(true);
      await over;
      await b.stop();
    }
  });

  // The fourth walk, 2026-11-29: a task its checks had ended, its refused report unsettled on record, was "resumed" by
  // the chat twice and by the chip once. Each run was held at once, and nothing said what would carry it on.
  it('tells a resume of a task that ended waiting on your word what carries it on, and runs on your own words', async () => {
    // What its worker is given: the settled words once, as the correction they charge — never that and a carry as well.
    const inputs: string[] = [];
    const { b, seen } = await observe(adapterOf(() => async function* send(input: string): AsyncGenerator<WorkerEvent> { inputs.push(input); yield await Promise.resolve(reportWith('did the piece it was given', [])); }));
    b.store.ensureTask('1', 'mend the note', 'implement');
    await withRetryOwner(b.store, '1', (l) => { keepRefusals(b, { taskId: '1' }, l, { refused: 'failure', status: 'failed', grant: '' }); });
    b.store.updateTask('1', { state: 'failed', summary: 'held: test unresolved — the planted run did not load' });
    const over = untilEvent(b, (e) => e.type === 'task.done' || e.type === 'task.failed' || e.type === 'task.paused');
    const waits = err('task #1 is not resumed: it waits for your word — /resume 1 <what holds>');
    // Bare, or in Briefy's own words: evidence nothing settled is never sent back on Briefy's word.
    expect([await b.tasks.resume('1'), await b.tasks.resume('1', 'carry on', 'briefy')]).toEqual([waits, waits]);
    expect([rowOf(b, '1')?.state, seen.some((e) => e.type === 'task.resumed')]).toEqual(['failed', false]);
    expect((await b.tasks.resume('1', 'fix the import test')).ok).toBe(true);
    await over;
    const kept = b.store.taskRetries('1');
    await b.stop();
    expect(seen.flatMap((e) => (e.type === 'task.started' || e.type === 'task.paused' ? [e.type] : []))).toEqual(['task.started']);
    expect(kept.ok ? kept.value.state.retries : kept.error.message).toBe(1);
    expect(inputs.join('\n').split('Since then the owner said: fix the import test')).toHaveLength(2);
  });

  it('is named in the answer of the turn that took it, as a filed task is', async () => {
    const { b, over } = await stopped('paused');
    const r = await b.front.run('/resume 1');
    expect(r.ok ? r.value.filed : r.error).toEqual(['1']);
    await over;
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
  it.each([
    { kind: 'work you asked for', mode: 'implement', reviewOf: null, placed: undefined, stamped: false },
    { kind: 'a review filed against its writer', mode: 'review', reviewOf: '9', placed: 'model-a', stamped: false },
    { kind: 'work stopped once its identity was stamped, before its branch was cut', mode: 'implement', reviewOf: null, placed: undefined, stamped: true },
  ] as const)('of $kind, queued from a branch and paused there for an update, starts from that branch on the next daemon', async ({ mode, reviewOf, placed, stamped }) => {
    const repo = await fixtureRepo({ 'README.md': 'base\n' }, 'base');
    gitSync(repo, ['checkout', '-q', '-b', 'feat/x']);
    await commitFiles(repo, { 'auth.js': 'export const auth = 1;\n' }, 'the reviewed work');
    gitSync(repo, ['checkout', '-q', '-']);
    const db = join(await tempDir(), 'store.sqlite');
    let release = (): void => undefined;
    const ahead = new Promise<void>((r) => { release = r; });
    // A loaded machine leaves one slot (`core/pressure.ts admission`), and task 0 holds it until released.
    const first = await bootOn(repo, db, [oneStepWorker(async function* () { await ahead; yield toolEvent('Read', { file_path: 'README.md' }); })], { load: () => ({ avg: 64, cores: 1 }) });
    if (first.runner === null) throw new Error('no runner');
    // Task 9 wrote feat/x on model-b, the one a review placed with nothing to run against takes: a review of it runs
    // against that identity (`fix-line.ts reviewAt`), so on model-a.
    first.store.ensureTask('9', 'add the auth work', 'implement');
    expect(fakeDone(first.store, '9', { branch: 'feat/x', adapter: 'codex', model: 'model-b' }).ok).toBe(true);
    first.store.ensureTask('1', 'review the auth work', mode);
    first.store.updateTask('1', { reviewOf });
    const holding = first.runner.run('0', 'read the readme', 'implement');
    await untilEvent(first, (e) => e.type === 'task.started' && e.taskId === '0');
    const queued = untilEvent(first, (e) => e.type === 'task.alert' && e.taskId === '1' && e.detail.includes('for a slot'));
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
    const over = untilEvent(second, (e) => (e.type === 'task.done' || e.type === 'task.failed') && e.taskId === '1');
    await second.tasks.resume('1');
    await over;
    await second.stop();
    expect(heads[0]).toBe(gitSync(repo, ['rev-parse', 'feat/x']));
    expect(heads[0]).not.toBe(gitSync(repo, ['rev-parse', 'HEAD']));
    if (placed !== undefined) expect(models[0]).toBe(placed);
  });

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
  it('hands an unowned goal red’s repair, evidence and introducing commit to the resumed worker', async () => {
    const { b, told, over } = await pausedOn('fix the client', 'repaired the goal red');
    const goal = b.store.addGoal('ship the client');
    if (!goal.ok) throw goal.error;
    const branch = rowOf(b, '1')?.landsOn ?? 'main';
    b.store.updateGoal(goal.value, { branch });
    b.store.updateTask('1', { goalId: goal.value, state: 'failed', summary: 'held: test unresolved — it reached the change, but it is red on the base too' });
    b.bus.emit({ type: 'task.verified', taskId: '1', passed: false, checks: [{ name: 'test', ok: false, evidence: 'FAIL client.test.ts', rule: '' }] });
    const introduced = 'c'.repeat(40);
    const probe = vi.fn<throwProbe.Probe>(() => Promise.resolve([{ kind: 'goal', file: 'client.test.ts', goalId: goal.value, branch, base: 'b'.repeat(40), introduced, owner: null, evidence: 'FAIL client.test.ts\nAssertionError: Expected a frame, received blank', run: 'vitest' }]));
    const mocked = vi.spyOn(throwProbe, 'probeOn').mockReturnValue(probe);
    try {
      const resumed = await b.tasks.resume('1');
      await over;
      expect(resumed.ok).toBe(true);
      expect(probe.mock.calls).toEqual([['1', [{ name: 'test', failing: ['client.test.ts'] }]]]);
      expect(told[0]).toContain(`goal ${goal.value} (${branch})`);
      expect(told[0]).toContain(`introduced by ${introduced}`);
      expect(told[0]).toContain('Repair client.test.ts as your own responsibility; commit the repair before reporting');
      expect(told[0]).toContain('Expected a frame, received blank');
    } finally {
      mocked.mockRestore();
      await b.stop();
    }
  });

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

  // S97, 2026-10-15 16:44: `/resume 279 Take your option (a), I authorise it` authorised a test edit, and its worker (slot 10)
  // failed again on "a test edit only the owner can authorise" — the words sat below the brief's "never edit a test".
  it('puts the owner’s typed /resume words above the brief, saying they win over its line', async () => {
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

// E26 (red since 2026-10-15 18:16): a tell said as the task started sat in its first brief — the brief S97's owner's word
// is read into was built after it — as well as in `## from the user` at the next leg, so "at the next leg" failed.
describe('a tell to a running task', () => {
  const TOLD = 'use jose, not jsonwebtoken';
  /** A worker recording every input it is handed: a checkpoint on each of its first `checkpoints` legs, after `before`
   *  (`MODEL_MOVED`: one the next leg rotates on), then a report. */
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

  it('reaches the worker at its next leg in the owner’s words and is on the bus once, never in the brief it started on', async () => {
    expect((await toldAtStart([])).some((e) => e.type === 'worker.rotated')).toBe(false);
  });

  // The review of the fix above: a leg that rotates hands its tell over in `## from the user` too, and the rotated brief
  // read it off the bus as well — the worker taking over was told it twice, once above the task.
  it('reaches a worker taking over at a rotation once, in `## from the user`, never in its brief as well', async () => {
    expect((await toldAtStart(MODEL_MOVED)).filter((e) => e.type === 'worker.rotated')).toHaveLength(1);
  });

  it('said as its run ended, before any leg read it, rides the next run’s brief above the task — once, not at a leg it may never reach', async () => {
    const inputs: string[] = [];
    const { b, seen } = await observe(recording(inputs, 0));
    const once = b.bus.subscribe((e) => { if (e.type === 'task.done') { once(); b.tasks.tell(e.taskId, TOLD); } });
    expect((await b.runner?.run('1', 'add auth to the api', 'implement'))?.ok).toBe(true);
    expect((await b.runner?.resume('1'))?.ok).toBe(true);
    await b.stop();
    expect(toldOf(seen)).toEqual([TOLD]);
    expect(inputs).toHaveLength(2);
    const next = inputs[1] ?? '';
    expect(next.indexOf(OWNERS_PRECEDENCE)).toBeGreaterThan(0);
    expect(next.indexOf(OWNERS_PRECEDENCE)).toBeLessThan(next.indexOf(`you said: ${TOLD}`));
    expect(next).not.toContain('## from the user');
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
