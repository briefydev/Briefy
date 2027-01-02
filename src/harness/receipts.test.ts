import { checksReachBy, reachingAs } from '../workers/check-door.js';
import * as deps from '../workers/deps.js';
import { mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { commitFiles, gitSync, tempDir, tempRepo } from '../workers/fixture.js';
import { err, ok, type Result } from '../core/result.js';
import { bootHarness, filedTask, freshStore, held, recording } from './fixture.js';
import { gateRecorder, greenGateAt, receipted, useReceipts, type ReceiptRequest } from './receipts.js';
import { flakyOf } from './steady.js';
import { clean, type Check } from './verify.js';
import { beforeCompletion, recordCompletion } from './task-completion.js';
import { checkReversal, goalUndone } from '../memory/reversal.js';
import { restoreReversal } from './goal-tasks.js';
import { takenBack } from './merge-wait.js';
import { createCompletions } from './completion-run.js';
import * as completionRun from './completion-run.js';
import { checklessRepo, legProgress, roomDoneAt } from './task-fixture.js';
import { unjailed } from '../workers/jail.js';
import { launchWith, terminalWith } from '../workers/terminal-env-fixture.js';
import { SCRIPTED } from '../evals/scripted.js';
import { LIFECYCLE } from '../core/lifecycle.js';
import { announce, pausedOutcome, reportLeg } from './legs.js';
import { goalCompletionBasis, goalRequest, keepGoalCompletion } from '../memory/goal-completion.js';
import { goalIn, taskIn, type Store } from '../memory/store.js';
import { createCurator } from '../memory/curator.js';
import { openDb } from '../memory/db.js';
import { emptyCheckpoint, emptyReport } from '../workers/report.js';
import { adapterOf, mustBoot, NO_AUTH, oneActAdapter } from '../evals/kit.js';
import type { Worker, WorkerAdapter, WorkerEvent } from '../workers/adapter.js';
import { approveGoal, approvedGoalDone, finishAcceptedParts, goalOf } from './accepted-goal-fixture.js';
import { fakeDone, fakeGoalDone } from './completion-fixture.js';
import { createBus } from '../core/events.js';
import { candidateOf } from './learned.js';
import * as workerAnswer from './worker-answer.js';
import * as daemonGit from '../workers/daemon-git.js';
import * as pools from '../workers/pool.js';
import { beforeGoalReport, saveGoalReport } from './goal-report.js';
import * as verifier from './verify.js';
import * as taskCompletion from './task-completion.js';
import * as browsers from './browsers.js';
import { completionRequest, keepCompletion } from '../memory/task-completion.js';
import { answerLease, answerRunner, fakeCompletionTree } from './model-fixture.js';
import * as workerEnv from '../workers/env.js';
import { forRepo } from '../memory/store-repo.js';
import { claimNativeAssignment, withTaskOwner, type NativeAssignment } from '../memory/task-owner.js';
import { requestTaskStop } from './task-stop.js';
import { requeueLight } from './relight.js';
import * as reclaim from './reclaim.js';
import { ownersWord } from './answers.js';
import { keptAfter, sessionReply } from './reopen.js';
import { floorSpec, withSpec } from './spec.js';
import { fixLineOf } from './fix-line.js';
import { fromTheUser, owedTo } from './early-ask.js';
import type { TaskRunner } from './tasks.js';
import { CLOSING_TELLS, keptOn } from './kept-session.js';
import type { Leased, Pool } from '../workers/pool.js';
import { BY_A_RESTART } from '../core/words.js';

const REQUEST: ReceiptRequest = { purpose: 'run', declared: { name: 'test', run: 'npm test' }, lines: ['npm test'], ms: 60_000, changed: null, base: '' };
const LOCAL = { backend: 'off', net: 'local' } as const;
const GREEN: Check = { name: 'test', ok: true, evidence: 'green' };
const valueOf = <T, E>(r: Result<T, E>): T => {
  if (!r.ok) throw new Error(String(r.error));
  return r.value;
};
const completionRunner = (cwd: string, worker: WorkerAdapter) =>
  mustBoot({ cwd, adapters: [worker], db: ':memory:', auth: NO_AUTH, preferred: null, workers: 'cold' });

const completedInvestigation = async (booted: Awaited<ReturnType<typeof completionRunner>>, report: ReturnType<typeof emptyReport>, options: { readonly answer?: true } = {}): Promise<void> => {
  if (booted.runner === null) throw new Error('runner missing');
  expect(await booted.runner.run('7', 'investigate existing code', 'investigate', options)).toEqual(ok(report));
};
const steeredInput = (inputs: readonly string[], message: string): void => {
  expect(inputs).toHaveLength(2);
  expect(inputs[0]).not.toContain(message);
};
const passingVerifier = () => vi.spyOn(verifier, 'verifyWorktree').mockResolvedValue({ passed: true, checks: [GREEN] });
/** Claim while acquiring, before the runner captures retry authority, just as the native pool does. */
const claimingAcquire = (pool: Pick<Pool, 'acquire'>, claim: (lease: Leased) => void): Pool['acquire'] => async (on) => {
  const lease = await pool.acquire(on);
  if (lease.ok) claim(lease.value);
  return lease;
};
/** Every pool made from here on claims as it acquires, with whatever else a case wraps around it. */
const claimingPools = (claim: (lease: Leased) => void, more: (pool: Pool) => Partial<Pool> = () => ({})): void => {
  const makePool = pools.createPool;
  vi.spyOn(pools, 'createPool').mockImplementation((o) => {
    const pool = makePool(o);
    return { ...pool, acquire: claimingAcquire(pool, claim), ...more(pool) };
  });
};

const completionWork = async () => {
  const dir = await tempRepo(), path = join(await tempDir(), 'completion.sqlite');
  const store = freshStore(path);
  const { bus, seen } = recording(store);
  const id = filedTask({ store }, 'the primary request', { state: 'running', workerId: 'primary', repo: dir, worktree: dir, branch: 'main', base: gitSync(dir, ['rev-parse', 'HEAD']).trim() });
  valueOf(store.updateTask(id, { state: 'verifying' }));
  const at = valueOf(await beforeCompletion(store, id, dir));
  const report = emptyReport({ summary: 'the primary worker claim', notes: 'primary evidence', confidence: 0.8 });
  return { store, bus, seen, id, dir, path, at, report, repo: dir, curator: createCurator(store, bus, dir) };
};
const checkedCompletionWork = async () => {
  const h = await completionWork();
  useReceipts(h.store);
  const c = counted();
  return { ...h, c, verification: { passed: true, checks: [await ask(h.dir, c)] } };
};

const completionProgress = (h: Awaited<ReturnType<typeof completionWork>>, mode: 'implement' | 'run' | 'investigate') => {
  const row = taskIn(h.store, h.id);
  if (row === undefined) throw new Error('missing fixture task');
  return { ...legProgress(h.id, {
    taskId: h.id, adapter: SCRIPTED.id, model: null, mode, warm: false, port: 0, jail: unjailed(),
    worktree: { path: h.dir, repo: h.dir, base: h.at.row.base ?? '', branch: 'main' },
    worker: { id: 'primary', capability: SCRIPTED, async *send() { await Promise.resolve(); }, interrupt: () => Promise.resolve(), close: () => Promise.resolve() },
  }), request: completionRequest(h.store, row) };
};

/** The writer's first turn on the lease it was prepared on, what that turn was shown, and another worker to take over. */
const firstTurn = (h: Awaited<ReturnType<typeof completionWork>>, input = h.at.row.brief) => {
  const first = answerLease(async function* () { yield await Promise.resolve({ type: 'output', output: h.report }); });
  const prepared = taskCompletion.preparedProgress(h.store, legProgress(h.id, first));
  return { prepared, sent: valueOf(taskCompletion.turnRequest(h.store, prepared, input, false)), replacement: { ...first, worker: { ...first.worker, id: 'replacement' } } };
};

const nativeCompletionWork = async () => {
  const h = await completionWork();
  const p = { ...completionProgress(h, 'implement'), stopRevision: 0 };
  const completions = createCompletions(h, () => true);
  const staged = Promise.withResolvers<undefined>();
  let retire: () => void = () => undefined, fail: () => void = () => undefined;
  const running = withTaskOwner(h.store, h.id, async () => {
    const claim = valueOf(claimNativeAssignment(h, h.id));
    retire = claim.retired; fail = claim.failed;
    const at = valueOf(await completions.before(p));
    expect(await completions.checked(p, { at, v: { passed: true, checks: [GREEN] } }, { outcome: ok(h.report) })).toEqual({ outcome: ok(h.report) });
    const next = await completions.finish(p, ok(h.report), { touched: true, killed: false });
    if (!('outcome' in next)) throw new Error('unexpected completion retry');
    claim.closing(); staged.resolve(undefined);
    return next.outcome;
  });
  await staged.promise;
  return { ...h, running, retire: () => { retire(); }, fail: () => { fail(); } };
};

it.each(['cleanup failure', 'late instructions'] as const)('holds completion before done when retirement finds %s', async (why) => {
  const h = await completionWork();
  const p = completionProgress(h, 'implement');
  const told = new Map<string, string[]>();
  const retire = vi.fn(async () => {
    await Promise.resolve();
    if (why === 'cleanup failure') throw new Error('owned process is still running');
    told.set(h.id, ['keep the new request']);
  });
  const completions = createCompletions(h, () => true, { ...owedTo(), told }, retire);
  try {
    const at = valueOf(await completions.before(p));
    expect(await completions.checked(p, { at, v: { passed: true, checks: [GREEN] } }, { outcome: ok(h.report) })).toEqual({ outcome: ok(h.report) });
    const result = await completions.finish(p, ok(h.report), { touched: true, killed: false });
    if (!('outcome' in result) || result.outcome.ok) throw new Error('cleanup published success or retried');
    expect(result.outcome.error).toMatch(/^paused /u);
    expect(taskIn(h.store, h.id)?.state).toBe('paused');
    expect(h.seen.filter((event) => event.type === 'task.done')).toHaveLength(0);
    expect(h.seen.filter((event) => event.type === 'task.paused')).toHaveLength(1);
    expect(retire).toHaveBeenCalledTimes(1);
    if (why === 'late instructions') expect(told.get(h.id)).toEqual(['keep the new request']);
  } finally { h.store.close(); }
});

// Words handed to a leg whose worker never answered ride the next turn as `## from the user` (`queuedTells`): a turn
// sent again on a changed request leaves them out of the user history it carries, as it leaves out the queue's.
it('resends a changed request without the words owed to its next turn', async () => {
  const h = await completionWork();
  const p = completionProgress(h, 'implement');
  try {
    expect([h.bus.emit({ type: 'task.told', taskId: h.id, text: 'use pnpm' }), h.bus.emit({ type: 'task.told', taskId: h.id, text: 'keep the API' })]).not.toContain(null);
    const next = await createCompletions(h, () => true, { ...owedTo(), unheard: new Map([[h.id, ['use pnpm']]]) }).answer(p, reportLeg(h.report));
    const retry = 'retry' in next ? next.retry : '';
    expect([retry.includes('you said: keep the API'), retry.includes('use pnpm')]).toEqual([true, false]);
  } finally { h.store.close(); }
});

/** Hold a real runner inside its primary worker's close, after its report or pause; `later` says a later turn's word. */
const retiringTask = async (first?: (runner: TaskRunner) => WorkerEvent, closing: Pick<Worker, 'closesLeg'> = {}, later?: (turn: number) => WorkerEvent | undefined) => {
  const cwd = await checklessRepo(), report = emptyReport({ summary: 'primary report' });
  const closingAt = Promise.withResolvers<string>(), release = Promise.withResolvers<undefined>();
  const counts = { turns: 0, closedTurns: 0, closes: 0 };
  const claims = new Map<string, NativeAssignment>();
  if (closing.closesLeg === true) claimingPools((lease) => { claims.set(lease.worker.id, valueOf(claimNativeAssignment(booted, lease.taskId))); });
  const inputs: { readonly text: string; readonly resumed: string | undefined }[] = [];
  let primary = '';
  const base = oneActAdapter((o, text) => {
    primary = o.workerId; counts.turns += 1; inputs.push({ text, resumed: o.kept?.session });
    return (counts.turns === 1 ? first?.(runner) : later?.(counts.turns)) ?? { type: 'output', output: report };
  });
  const worker: WorkerAdapter = { ...base, spawn: (o) => {
    const own = base.spawn(o);
    let closed = false;
    return { ...own, ...closing, ...(o.kept === undefined ? {} : { resumed: o.kept.session }), kept: () => ({ home: o.cwd, cwd: o.cwd, session: 'retiring-session' }), async *send(input, options) { if (closed) counts.closedTurns += 1; yield* own.send(input, options); }, close: async () => {
      const claim = claims.get(o.workerId); claim?.closing();
      if (o.workerId === primary) { counts.closes += 1; closingAt.resolve(o.cwd); await release.promise; }
      await own.close(); closed = true;
      claim?.retired();
    } };
  } };
  passingVerifier();
  const booted = await completionRunner(cwd, worker);
  const runner = valueOf(booted.runner === null ? err('runner missing') : ok(booted.runner));
  const seen: string[] = [];
  booted.bus.subscribe((event) => { if (event.type === 'task.done' || event.type === 'task.failed' || event.type === 'task.paused') seen.push(event.type); });
  const running = runner.run('7', 'report on the existing code', 'implement');
  const path = await Promise.race([closingAt.promise, running.then((result) => { throw new Error(`runner ended before closing: ${JSON.stringify(result)}`); })]);
  return { booted, runner, path, counts, seen, inputs, running, release: () => { release.resolve(undefined); } };
};
const tellCounts = (h: Awaited<ReturnType<typeof retiringTask>>, message: string): number[] => h.inputs.map(({ text }) => text.split(message).length - 1);
const unfinishedReport = (): WorkerEvent => ({ type: 'output', output: emptyCheckpoint({ goal: 'report on the existing code', remaining: ['finish the report'] }) });
const pausedRetiringTask = (closing: Pick<Worker, 'closesLeg'> = {}) => retiringTask((runner) => {
  expect(runner.pause('7').ok).toBe(true);
  return unfinishedReport();
}, closing);
const closeRetiringTask = async (h: Awaited<ReturnType<typeof retiringTask>>, next?: ReturnType<TaskRunner['resume']>): Promise<void> => {
  h.release(); await h.running; await next; await h.booted.stop();
};
const nativeAtClose = (h: Awaited<ReturnType<typeof retiringTask>>, state: string): void => {
  const row = taskIn(h.booted.store, '7');
  expect(row?.state).toBe(state);
  expect(row?.ownerToken).toBeTypeOf('string');
  expect(row?.ownerToken).not.toBe('');
};

describe('worker retirement races', () => {
  /** One turn, one close, no turn on the closed worker and no done; and how the task ended instead. */
  const heldAfterClose = async (h: Awaited<ReturnType<typeof retiringTask>>, ended: { readonly paused: number; readonly failed: number }): Promise<void> => {
    h.release();
    expect((await h.running).ok).toBe(false);
    expect(h.counts).toEqual({ turns: 1, closedTurns: 0, closes: 1 });
    expect(['task.done', 'task.paused', 'task.failed'].map((type) => h.seen.filter((seen) => seen === type).length)).toEqual([0, ended.paused, ended.failed]);
    expect(taskIn(h.booted.store, '7')?.ownerToken).toBeUndefined();
  };

  it.each([
    { whose: 'owner', by: undefined, closing: {} }, { whose: 'long rewritten', by: 'briefy', closing: {} },
    { whose: 'native owner', by: undefined, closing: { closesLeg: true } }, { whose: 'native long rewritten', by: 'briefy', closing: { closesLeg: true } },
  ] as const)('delivers a $whose tell from worker close to the reopened turn exactly once', async ({ by, whose, closing }) => {
    const h = await retiringTask(undefined, closing), part = 'Keep the boundary case in the reopened work', parts = whose.includes('long') ? 10 : 1, message = part.repeat(parts);
    try {
      if ('closesLeg' in closing) nativeAtClose(h, 'verifying');
      expect(h.runner.tell('7', message, by).ok).toBe(true);
      await heldAfterClose(h, { paused: 1, failed: 0 });
      expect(keptOn(taskIn(h.booted.store, '7')?.reopen ?? '')?.why).toBe(pausedOutcome(CLOSING_TELLS));
      expect((await h.runner.resume('7')).ok).toBe(true);
      expect(h.inputs).toHaveLength(2);
      expect(h.inputs[1]?.resumed).toBe('retiring-session');
      expect(h.inputs[1]?.text).toContain(message);
      expect(h.inputs[1]?.text).toContain(by === undefined ? 'you said:' : `## from the user\n- ${message}`);
      // Counted by its parts too, so that a clipped copy of a long tell shows.
      expect([message, part].map((words) => ownersWord(h.booted.store, '7').includes(words))).toEqual([by === undefined, by === undefined]);
      expect((await h.runner.resume('7')).ok).toBe(true);
      expect([tellCounts(h, message), tellCounts(h, part)]).toEqual([[0, 1, 0], [0, parts, 0]]);
      expect(h.counts).toEqual({ turns: 3, closedTurns: 0, closes: 3 });
    } finally { await closeRetiringTask(h); }
  });

  // Owed to the next run, not left to the kept session's steering alone: where that session does not reopen and the
  // run goes on fresh, the fresh worker is handed the tell once.
  it.each([{ whose: 'rewritten', by: 'briefy' }, { whose: 'owner', by: undefined }] as const)('hands a $whose tell from worker close to a fresh start once where the kept session does not reopen', async ({ by }) => {
    const h = await retiringTask(undefined, {}, (turn) => (turn === 2 ? { type: 'error', message: 'the agent exited with code 1' } : undefined));
    const message = 'Keep the boundary case in the reopened work';
    try {
      expect(h.runner.tell('7', message, by).ok).toBe(true);
      await heldAfterClose(h, { paused: 1, failed: 0 });
      expect((await h.runner.resume('7')).ok).toBe(true);
      expect(h.inputs.map((input) => input.resumed)).toEqual([undefined, 'retiring-session', undefined]);
      expect(tellCounts(h, message)).toEqual([0, 1, 1]);
    } finally { await closeRetiringTask(h); }
  });

  it('finishes a stop during close of an untouched native failure', async () => {
    const h = await retiringTask(() => ({ type: 'error', message: 'worker produced no events in its startup window' }), { closesLeg: true });
    try {
      nativeAtClose(h, 'running');
      expect(h.seen).toEqual([]);
      expect(h.runner.kill('7', 'user').ok).toBe(true);
      await heldAfterClose(h, { paused: 0, failed: 1 });
      expect(taskIn(h.booted.store, '7')).toMatchObject({ state: 'failed', stopReason: 'stopped from the board' });
      expect(valueOf(h.booted.store.events('7', 10, ['task.failed']))).toEqual([expect.objectContaining({ message: 'stopped by you: stopped from the board' })]);
      expect(valueOf(h.booted.store.events('7', 10, ['task.started']))).toHaveLength(1);
    } finally { await closeRetiringTask(h); }
  });

  it.each(['success', 'daemon shutdown'] as const)('keeps native %s unchanged when no tell arrives during close', async (ending) => {
    const h = await retiringTask(undefined, { closesLeg: true });
    try {
      expect(h.seen).toEqual([]);
      if (ending === 'daemon shutdown') h.runner.stop();
      h.release();
      expect((await h.running).ok).toBe(ending === 'success');
      expect(h.counts).toEqual({ turns: 1, closedTurns: 0, closes: 1 });
      expect(h.seen).toEqual(ending === 'success' ? ['task.done'] : []);
      if (ending === 'success') expect(taskIn(h.booted.store, '7')?.state).toBe('done');
      else expect(keptOn(taskIn(h.booted.store, '7')?.reopen ?? '')?.why).toBe(pausedOutcome(BY_A_RESTART));
    } finally { await closeRetiringTask(h); }
  });

  it.each([
    { ending: 'touched failure', reason: 'worker failed after inspecting the task', touched: true, state: 'failed', events: ['task.failed'] },
    { ending: 'said pause', reason: pausedOutcome('by you'), touched: true, state: 'paused', events: ['task.paused'] },
    { ending: 'usage wait', reason: 'worker produced no events in its startup window', touched: false, state: 'queued', events: [] },
  ])('keeps a native $ending unchanged through close', async ({ ending, reason, touched, state, events }) => {
    const h = await completionWork(), base = completionProgress(h, 'implement');
    const p = { ...base, lease: { ...base.lease, worker: { ...base.lease.worker, closesLeg: true as const } } };
    const retire = vi.fn(() => Promise.resolve());
    const completions = createCompletions(h, () => true, undefined, retire);
    try {
      if (ending === 'usage wait') valueOf(h.store.updateTask(h.id, { state: 'queued', fromStates: ['verifying'], lastAction: 'waiting for the usage window to reopen' }));
      expect(await completions.finish(p, err(reason), { touched, killed: false })).toEqual({ outcome: err(reason) });
      expect([taskIn(h.store, h.id)?.state, retire.mock.calls.length]).toEqual([state, 0]);
      expect(await completions.closeAfterPublication(p, err(reason))).toEqual(err(reason));
      expect(retire).toHaveBeenCalledTimes(1);
      expect(taskIn(h.store, h.id)?.state).toBe(state);
      expect(h.seen.filter((event) => ['task.done', 'task.failed', 'task.paused'].includes(event.type)).map((event) => event.type)).toEqual(events);
    } finally { h.store.close(); }
  });

  it.each(['briefy', undefined] as const)('delivers a tell marked %s before close on the open worker', async (by) => {
    const message = 'Explain this boundary before finishing';
    const h = await retiringTask((runner) => { expect(runner.tell('7', message, by).ok).toBe(true); return unfinishedReport(); });
    try {
      h.release();
      expect((await h.running).ok).toBe(true);
      expect(tellCounts(h, message)).toEqual([0, 1]);
      expect(h.inputs.map(({ resumed }) => resumed)).toEqual([undefined, undefined]);
      expect(h.counts).toEqual({ turns: 2, closedTurns: 0, closes: 1 });
      expect(h.seen).toEqual(['task.done']);
    } finally { await closeRetiringTask(h); }
  });

  it.each([
    { when: 'while', closing: {} }, { when: 'after', closing: {} },
    { when: 'while', closing: { closesLeg: true } }, { when: 'after', closing: { closesLeg: true } },
  ] as const)('finishes a stop received $when a paused worker closes ($closing)', async ({ when, closing }) => {
    const h = await pausedRetiringTask(closing);
    try {
      expect(taskIn(h.booted.store, '7')?.state).toBe('paused');
      expect(h.seen).toEqual(['task.paused']);
      if (when === 'after') { h.release(); await h.running; }
      expect(h.runner.kill('7', 'user').ok).toBe(true);
      await heldAfterClose(h, { paused: 1, failed: 1 });
      expect(taskIn(h.booted.store, '7')?.state).toBe('failed');
      expect(valueOf(h.booted.store.events('7', 10, ['task.started']))).toHaveLength(1);
      const failed = valueOf(h.booted.store.events('7', 10, ['task.failed']));
      expect(failed).toEqual([expect.objectContaining({ message: when === 'while' ? 'stopped by you: stopped from the board' : 'killed by you while paused' })]);
    } finally { await closeRetiringTask(h); }
  });

  it.each([{}, { closesLeg: true }] as const)('lets the user resume during paused close start once without an old-run failure (%j)', async (closing) => {
    const h = await pausedRetiringTask(closing);
    const resume = h.runner.resume.bind(h.runner);
    let next: ReturnType<TaskRunner['resume']> = Promise.resolve(err('resume was not requested'));
    vi.spyOn(h.runner, 'resume').mockImplementation((...args) => { next = resume(...args); return next; });
    try {
      expect(h.runner.kill('7', 'user').ok).toBe(true);
      expect((await h.booted.tasks.resume('7', '', undefined, true)).ok).toBe(true);
      const queued = taskIn(h.booted.store, '7');
      expect([queued?.state, queued?.stopReason ?? '']).toEqual(['queued', '']);
      h.release();
      await h.running;
      expect.soft((await next).ok).toBe(true);
      expect.soft(h.seen).toEqual(['task.paused', 'task.done']);
      expect.soft(taskIn(h.booted.store, '7')?.state).toBe('done');
      expect.soft(h.counts).toEqual({ turns: 2, closedTurns: 0, closes: 2 });
      expect(valueOf(h.booted.store.events('7', 10, ['task.started']))).toHaveLength(2);
    } finally { await closeRetiringTask(h, next); }
  });

  // What a leg that did not succeed says, and when, around its worker's close. Events: done, paused, failed.
  // - An untouched failure stays unannounced for the attempt loop to try another worker. A stop is said whatever the
  //   leg did, also one that lands while the worker closes: unannounced, its row would say `verifying` for good.
  // - A pause is said before the close, which a busy host can hold open; a close that then fails holds the run and
  //   the row keeps its pause. A failure waits for the close, and a close that fails makes it a hold.
  const HELD = /^paused because its worker could not be stopped: /u;
  it.each([
    { leg: 'an untouched failure', close: 'is quiet', began: 'verifying', events: [0, 0, 0], state: 'verifying', says: /^route unavailable before its first response$/u },
    { leg: 'an untouched failure', close: 'sees a stop', began: 'verifying', events: [0, 0, 1], state: 'failed', says: /^route unavailable before its first response$/u },
    { leg: 'a pause', close: 'is quiet', began: 'paused', events: [0, 1, 0], state: 'paused', says: /^paused the vendor stopped answering; / },
    { leg: 'a pause', close: 'fails', began: 'paused', events: [0, 1, 0], state: 'paused', says: HELD },
    { leg: 'a pause', close: 'fails after stop', began: 'paused', events: [0, 1, 0], state: 'paused', says: HELD },
    { leg: 'a failure', close: 'is quiet', began: 'verifying', events: [0, 0, 1], state: 'failed', says: /^the worker fell over$/u },
    { leg: 'a failure', close: 'fails', began: 'verifying', events: [0, 1, 0], state: 'paused', says: HELD },
  ] as const)('ends $leg as $state when its worker close $close, the row $began as that begins', async ({ leg, close, began, events, state, says }) => {
    const h = await completionWork();
    let atClose: string | undefined;
    const retire = vi.fn(() => {
      const row = taskIn(h.store, h.id);
      atClose = row?.state;
      if ((close === 'sees a stop' || close === 'fails after stop') && row !== undefined) valueOf(requestTaskStop(h, row, 'stopped from the board', 'user'));
      return close.startsWith('fails') ? Promise.reject(new Error('owned process is still running')) : Promise.resolve();
    });
    const completions = createCompletions(h, () => true, undefined, retire);
    const words = { 'an untouched failure': 'route unavailable before its first response', 'a pause': pausedOutcome('the vendor stopped answering'), 'a failure': 'the worker fell over' } as const;
    try {
      const next = await completions.finish(completionProgress(h, 'implement'), err(words[leg]), { touched: leg !== 'an untouched failure', killed: false });
      if (!('outcome' in next) || next.outcome.ok) throw new Error('a leg that did not succeed was retried or published as done');
      expect(next.outcome.error).toMatch(says);
      expect([atClose, retire.mock.calls.length]).toEqual([began, 1]);
      expect(['task.done', 'task.paused', 'task.failed'].map((type) => h.seen.filter((event) => event.type === type).length)).toEqual(events);
      expect(taskIn(h.store, h.id)?.state).toBe(state);
    } finally { h.store.close(); }
  });

  // A file left untracked after the checks changes nothing that lands, and never holds the work (`verify.ts` reads the tree first).
  it.each(['stop', 'committed checkout'] as const)('publishes no done after %s during worker close', async (change) => {
    const h = await retiringTask();
    try {
      expect(h.seen).toEqual([]);
      if (change === 'stop') expect(h.runner.kill('7', 'user').ok).toBe(true);
      else await commitFiles(h.path, { 'late-output.txt': 'unverified output' }, 'Late worker output');
      await heldAfterClose(h, change === 'stop' ? { paused: 0, failed: 1 } : { paused: 1, failed: 0 });
      const row = taskIn(h.booted.store, '7');
      expect(row?.state).toBe(change === 'stop' ? 'failed' : 'paused');
      if (change === 'stop') expect(row?.stopReason).toBe('stopped from the board');
    } finally { await closeRetiringTask(h); }
  });

  it('pauses once for steering queued after the retirement queue check, without using the closed worker', async () => {
    const create = completionRun.createCompletions;
    let retired = false, queued = false, tell = (): void => undefined;
    vi.spyOn(completionRun, 'createCompletions').mockImplementation((o, running, owed, retire) => {
      if (owed !== undefined) {
        const get = owed.told.get.bind(owed.told);
        vi.spyOn(owed.told, 'get').mockImplementation((id) => {
          const words = get(id);
          // This callback runs after retiredResult read an empty queue, before its caller publishes.
          if (retired && !queued) { queued = true; queueMicrotask(() => { tell(); }); }
          return words;
        });
      }
      return create(o, running, owed, async (p) => { await retire?.(p); retired = true; });
    });
    const h = await retiringTask(), message = 'Keep this instruction for the reopened session';
    const accepted: boolean[] = [];
    tell = () => { accepted.push(h.runner.tell('7', message).ok); };
    try {
      await heldAfterClose(h, { paused: 1, failed: 0 });
      expect(accepted).toEqual([true]);
      expect(taskIn(h.booted.store, '7')?.state).toBe('paused');
      expect(ownersWord(h.booted.store, '7')).toContain(message);
    } finally { await closeRetiringTask(h); }
  });
});

describe('native completion retirement', () => {
  it.each([false, true])('keeps idle and reclamation behind owner settlement (cleanup refused: %s)', async (refused) => {
    const cwd = await checklessRepo();
    const parked = Promise.withResolvers<undefined>();
    let claim: ReturnType<typeof claimNativeAssignment> | undefined;
    const makeBacks = reclaim.createGiveBacks;
    const reclaimed: string[] = [], recycled: string[] = [];
    claimingPools((lease) => { claim = claimNativeAssignment(booted, lease.taskId); valueOf(claim); }, (pool) => ({ recycle: (w) => { recycled.push(w.path); return pool.recycle?.(w) ?? Promise.resolve(false); }, park: (lease) => {
      if (claim?.ok === true) { claim.value.closing(); if (refused) claim.value.failed(); }
      parked.resolve(undefined);
      return refused ? Promise.reject(new Error('native close unconfirmed')) : pool.park(lease);
    } }));
    vi.spyOn(reclaim, 'createGiveBacks').mockImplementation((o) => {
      const backs = makeBacks(o);
      return { ...backs, ended: (id) => { reclaimed.push(taskIn(o.store, id)?.state ?? 'missing'); return backs.ended(id); } };
    });
    const worker = adapterOf(() => async function* (): AsyncGenerator<WorkerEvent> {
      yield await Promise.resolve<WorkerEvent>({ type: 'output', output: emptyReport({ summary: 'primary report' }) });
    });
    const booted = await completionRunner(cwd, worker);
    try {
      const runner = booted.runner;
      if (runner === null) throw new Error('missing runner');
      const running = runner.run('7', 'investigate existing code', 'investigate');
      // A refusal before parking must report its cause rather than leave this fixture on an unbounded latch.
      const endedBeforePark = (result: unknown): never => {
        const row = taskIn(booted.store, '7');
        throw new Error(`runner ended before owner settlement reached parking: ${JSON.stringify({ result, state: row?.state, lastAction: row?.lastAction, summary: row?.summary })}`);
      };
      await Promise.race([parked.promise, running.then(endedBeforePark, (cause: unknown) => endedBeforePark(String(cause)))]);
      const activeClaim = valueOf(claim ?? err('missing native claim'));
      if (refused) {
        expect((await running).ok).toBe(false);
        await runner.whenIdle();
        const row = taskIn(booted.store, '7');
        if (row === undefined) throw new Error('missing failed task');
        expect(row.state).toBe('paused');
        expect(row.summary).toContain('native close unconfirmed');
        expect(row.ownerToken).toBeTruthy();
        expect(row.worktree).toBeTruthy();
        expect(await reclaim.givenBack(booted.store, cwd, { recycle: () => Promise.resolve(false), bus: createBus() }, '7')).toBeNull();
        expect(await reclaim.reclaimSpent(booted.store, cwd)).toEqual({ swept: 0, kept: 0, checkouts: [] });
        expect(taskIn(booted.store, '7')?.worktree).toBe(row.worktree);
        expect(recycled).toEqual([]);
        expect(valueOf(booted.store.events('7', 10, ['task.done']))).toEqual([]);
        return;
      }
      let idle = false;
      const settling = runner.whenIdle().then(() => { idle = true; });
      expect((await runner.run('7', 'duplicate request', 'investigate')).ok).toBe(false);
      expect(idle).toBe(false);
      expect(reclaimed).toEqual([]);
      expect(valueOf(booted.store.events('7', 10, ['task.done']))).toEqual([]);
      activeClaim.retired();
      expect((await running).ok).toBe(true);
      await settling;
      expect(idle).toBe(true);
      expect(reclaimed).toEqual(['done']);
    } finally { parked.resolve(undefined); if (claim?.ok === true) claim.value.retired(); await booted.stop(); }
  });

  it('publishes success only after retirement with its owner already released', async () => {
    const h = await nativeCompletionWork();
    let dependentStarts = 0;
    const observed: { readonly owner: string | undefined; readonly state: string | undefined }[] = [];
    h.bus.subscribe((event) => {
      if (event.type !== 'task.done') return;
      const row = taskIn(h.store, h.id);
      observed.push({ owner: row?.ownerToken, state: row?.state });
      dependentStarts += 1;
    });
    expect(h.seen.filter((event) => event.type === 'task.done')).toHaveLength(0);
    expect(taskIn(h.store, h.id)?.state).toBe('verifying');
    expect(dependentStarts).toBe(0);
    h.retire();
    expect(await h.running).toEqual(ok(h.report));
    expect(h.seen.filter((event) => event.type === 'task.done')).toHaveLength(1);
    expect(dependentStarts).toBe(1);
    expect(observed).toEqual([{ owner: undefined, state: 'done' }]);
    h.store.close();
  });

  it.each(['retirement', 'release', 'completion'] as const)('keeps a held owner and publishes no success after failed %s', async (failure) => {
    const h = await nativeCompletionWork();
    const raw = openDb(h.path);
    let dependentStarts = 0;
    h.bus.subscribe((event) => { if (event.type === 'task.done') dependentStarts += 1; });
    try {
      if (failure === 'release') {
        raw.exec("CREATE TRIGGER reject_release BEFORE UPDATE OF owner_token ON tasks WHEN NEW.owner_token = '' BEGIN SELECT RAISE(ABORT, 'release unavailable'); END");
      }
      if (failure === 'completion') raw.exec("CREATE TRIGGER reject_completion BEFORE INSERT ON events WHEN NEW.type IN ('task.done', 'task.failed') BEGIN SELECT RAISE(ABORT, 'completion unavailable'); END");
      if (failure === 'retirement') h.fail(); else h.retire();
      await refusedNativeCompletion(h);
      expect(dependentStarts).toBe(0);
      const row = taskIn(h.store, h.id);
      expect(row?.state).toBe('verifying');
      expect(row?.ownerToken).toBeTruthy();
      expect(valueOf(h.store.events(h.id, 10, ['task.done']))).toEqual([]);
    } finally { raw.close(); h.store.close(); }
  });

  it.each(['request', 'stop'] as const)('refuses success when %s changes during retirement', async (change) => {
    const h = await nativeCompletionWork();
    if (change === 'request') h.bus.emit({ type: 'task.told', taskId: h.id, text: 'a revised request during retirement' });
    if (change === 'stop') {
      const row = valueOf(h.store.task(h.id));
      if (row === null) throw new Error('missing fixture task');
      valueOf(requestTaskStop(h, row, 'stop during retirement', 'user'));
    }
    h.retire();
    await refusedNativeCompletion(h);
    expect(taskIn(h.store, h.id)?.state).not.toBe('done');
    expect(taskIn(h.store, h.id)?.ownerToken).toBeUndefined();
    if (change === 'request') expect(valueOf(h.store.events(h.id, 1, ['task.told']))[0]).toMatchObject({ text: 'a revised request during retirement' });
    h.store.close();
  });
});

const refusedNativeCompletion = async (h: Awaited<ReturnType<typeof nativeCompletionWork>>): Promise<void> => {
  expect((await h.running).ok).toBe(false);
  expect(h.seen.filter((event) => event.type === 'task.done')).toHaveLength(0);
};

const mergedCompletionWork = async () => {
  const h = await completionWork();
  const completion = valueOf(await recordCompletion({ store: h.store, cwd: h.dir, at: h.at }, h.report, { passed: true, checks: [GREEN] }));
  valueOf(announce({ ...h, completion }, h.id, ok(h.report), 'primary'));
  valueOf(h.store.updateTask(h.id, { state: 'merged' }));
  return { ...h, completion };
};

/** The goal's accepted parts and its part's completion: referenced proofs too, kept beside the goal's own. */
const acceptedProofsOf = (store: Store, part: string): readonly string[] => {
  const approved = valueOf(store.recent(['goal.approved'], 1))[0], partDone = valueOf(store.events(part, 1, ['task.done']))[0];
  if (approved?.type !== 'goal.approved' || approved.planReceipt === undefined || partDone?.type !== 'task.done' || partDone.completion === undefined) throw new Error('missing accepted part proofs');
  return [approved.planReceipt, partDone.completion.receipt];
};

const doneSources = (moves: Readonly<Record<string, readonly string[]>>): readonly string[] => Object.entries(moves).filter(([, targets]) => targets.includes('done')).map(([state]) => state);
describe('durable goal completion evidence', () => {
  const goalJudgment = (state: string) => state === 'done' ? { verdict: 'met', gap: 'The integrated requirement is proven.' } as const : null;
  it.each(['done', 'failed'] as const)('keeps the %s row, event and judgment evidence together across reopen', async (state) => {
    const h = await completionWork();
    const id = valueOf(h.store.addGoal('the goal request', 'Done when the integrated requirement is proven'));
    valueOf(h.store.updateGoal(id, { state: 'running', repo: h.dir, worktree: h.dir, branch: 'main' }));
    approveGoal(h, id, ['the integrated requirement']);
    if (state === 'done') finishAcceptedParts(h.store, id);
    const row = valueOf(h.store.goal(id));
    if (row === null) throw new Error('missing fixture goal');
    const goal = { path: h.dir, repo: h.dir, branch: 'main', base: h.at.revision.head };
    const at = await beforeGoalReport(h.store, row, goal);
    const parent = valueOf(h.store.workRequest({ kind: 'goal', id, at: row.at }));
    expect(parent).toMatchObject({ origin: 'legacy-work' });
    const answer = valueOf(h.store.addTask('Judge the goal', 'review', { operation: 'answer', originalRequest: 'Read the goal evidence', goalId: id, targetId: null, fixId: null, repo: h.dir, evidence: '', inputState: {} }));
    valueOf(h.store.updateTask(answer, { state: 'failed', summary: 'judgment transport completed' }));
    expect(goalRequest(h.store, row)).toBe(at.request);
    const failed = Number(state === 'failed');
    const judgment = goalJudgment(state);
    let closed = false;
    try {
      await saveGoalReport({ ...h, goal, at, current: () => true, proof: {
        state, summary: `persisted ${state}`, report: JSON.stringify({ tasks: [], notes: [] }),
        done: 0, failed, notes: failed, checks: { passed: state === 'done', text: `test ${state}` }, judgment,
      } });
      const event = h.seen.find((e) => e.type === 'goal.done');
      expect(event).toMatchObject({ goalId: id, state, summary: `persisted ${state}`, failed });
      if (event?.type !== 'goal.done' || event.completion === undefined) throw new Error('completion receipt missing');
      h.store.close();
      closed = true;
      const reopened = freshStore(h.path);
      try {
        expect(valueOf(reopened.goal(id))).toMatchObject({ state, summary: event.summary });
        const receipt = valueOf(reopened.findReceipt(event.completion));
        if (receipt === null) throw new Error('completion receipt lost on reopen');
        expect(receipt).toMatchObject({ name: 'goal-completion', ...at.revision });
        expect(JSON.parse(receipt.body)).toMatchObject({ state, checks: { passed: state === 'done' }, judgment });
        expect(valueOf(reopened.recent(['goal.done'], 10))).toEqual([event]);
      } finally { reopened.close(); }
    } finally { if (!closed) h.store.close(); }
  });

  it('refuses a successful goal without its durable judgment receipt', () => {
    const store = freshStore(':memory:');
    const id = valueOf(store.addGoal('the goal request'));
    valueOf(store.updateGoal(id, { state: 'running' }));
    const { bus, seen } = recording(store);
    try {
      expect(store.writeRowEvent(
        { kind: 'goal', id, patch: { state: 'done' } },
        { type: 'goal.done', goalId: id, state: 'done', summary: '', done: 0, failed: 0, notes: 0, at: Date.now() },
        bus.inject,
      )).toMatchObject({ ok: false, error: { message: 'goal completion receipt required' } });
      expect(valueOf(store.goal(id))?.state).toBe('running');
      expect(seen).toEqual([]);
    } finally { store.close(); }
  });
});

describe('durable task completion evidence', () => {
  it.each([
    { name: 'browser/device', ok: false, evidence: 'no browser is paired' },
    { name: 'browser: the login works', ok: false, evidence: 'the password field is missing' },
  ])('finishes run findings as passing proof without discarding $evidence', async (finding) => {
    const cwd = await tempRepo(), report = emptyReport({ summary: 'reported the browser findings' });
    const browse = vi.fn(() => Promise.resolve([finding]));
    vi.spyOn(browsers, 'browseChecksOn').mockReturnValue(browse);
    const booted = await completionRunner(cwd, oneActAdapter(() => ({ type: 'output', output: report })));
    try {
      const outcome = await booted.runner?.run('7', 'run it and test the login', 'run');
      expect(outcome).toEqual(ok(report));
      expect(taskIn(booted.store, '7')).toMatchObject({ state: 'done', report: JSON.stringify(report) });
      const event = valueOf(booted.store.events('7', 1, ['task.done']))[0];
      if (event?.type !== 'task.done' || event.completion === undefined) throw new Error('missing completion proof');
      const receipt = valueOf(booted.store.findReceipt(event.completion.receipt));
      expect(JSON.parse(receipt?.body ?? '{}')).toMatchObject({
        disposition: 'passing', taskId: '7', report: JSON.stringify(report),
        verification: { passed: true, checks: [finding] },
      });
      expect(browse).toHaveBeenCalledTimes(1);
    } finally { await booted.stop(); }
  });

  it.each([false, true].flatMap((answer) => ['check', 'finish'].map((during) => ({ answer, during }))))('delivers steering during $during to the next leg without failing or rerunning green (answer: $answer)', async ({ answer, during }) => {
    const cwd = await tempRepo(), inputs: string[] = [], message = 'Also describe the empty-input behavior';
    const report = emptyReport({ summary: 'primary report' });
    const worker = oneActAdapter((_o, input) => {
      inputs.push(input);
      return { type: 'output', output: report };
    });
    const booted = await completionRunner(cwd, worker);
    useReceipts(booted.store);
    const seen: string[] = [];
    booted.bus.subscribe((event) => { if (event.type === 'task.done' || event.type === 'task.failed') seen.push(event.type); });
    let checks = 0, verifications = 0;
    let revisions = 0;
    const revision = taskCompletion.completionRevision;
    const reading = vi.spyOn(taskCompletion, 'completionRevision').mockImplementation(async (path) => {
      const result = await revision(path);
      revisions += 1;
      if (during === 'finish' && revisions === 1) expect(booted.runner?.tell('7', message).ok).toBe(true);
      return result;
    });
    const checked = vi.spyOn(verifier, 'verifyWorktree').mockImplementation(async (o) => {
      verifications += 1;
      const check = await receipted({ cwd: o.cwd, request: REQUEST, boundary: LOCAL, tidy: () => clean(o.cwd, undefined) }, () => {
        checks += 1;
        if (during === 'check') expect(booted.runner?.tell('7', message).ok).toBe(true);
        expect(seen).toEqual([]);
        return Promise.resolve(GREEN);
      });
      return { passed: true, checks: [check] };
    });
    try {
      await completedInvestigation(booted, report, answer ? { answer: true } : {});
      steeredInput(inputs, message);
      expect(inputs[1]?.split(message)).toHaveLength(2);
      expect([checks, verifications]).toEqual([1, 2]);
      expect(seen).toEqual(['task.done']);
      expect(taskIn(booted.store, '7')).toMatchObject({ state: 'done', report: JSON.stringify(report) });
    } finally { reading.mockRestore(); checked.mockRestore(); await booted.stop(); }
  });

  it.each(Object.entries(LIFECYCLE).flatMap(([kind, lifecycle]) => doneSources(lifecycle.moves).map((state) => ({ kind, state }))))('requires a receipt at the public $kind.$state completion door', ({ kind, state }) => {
    const store = freshStore();
    const id = kind === 'task' ? valueOf(store.addTask('fake request', 'run')) : valueOf(store.addGoal('fake plan'));
    if (kind === 'task') {
      if (state === 'verifying') valueOf(store.updateTask(id, { state: 'running' }));
      if (state !== 'queued') valueOf(store.updateTask(id, { state }));
      expect(store.updateTask(id, { state: 'done' }).ok).toBe(false);
      expect(store.updateTaskDeferred(id, { state: 'done' }).ok).toBe(false);
      expect(store.writeRowEvent({ kind: 'task', id, patch: { state: 'done' } }, { type: 'chat.cleared', at: 1 }, () => undefined).ok).toBe(false);
    } else {
      valueOf(store.updateGoal(id, { state }));
      expect(store.updateGoal(id, { state: 'done' }).ok).toBe(false);
      expect(store.writeRowEvent({ kind: 'goal', id, patch: { state: 'done' } }, { type: 'goal.done', goalId: id, summary: '', done: 0, failed: 0, notes: 0, at: 1 }, () => undefined).ok).toBe(false);
    }
    store.close();
  });

  it('binds goal completion to its durable request, revision and verdict', () => {
    const store = freshStore(), id = valueOf(store.addGoal('fake planned work', 'the owner request'));
    valueOf(store.updateGoal(id, { state: 'running', repo: '/fake', branch: 'goal/fake' }));
    approveGoal({ store, bus: createBus() }, id, ['fake planned work']);
    finishAcceptedParts(store, id);
    const row = valueOf(store.goal(id)); if (row === null) throw new Error('missing goal');
    const proof = { request: goalRequest(store, row), revision: { head: 'a'.repeat(40), tree: 'b'.repeat(40) }, state: 'done' as const, done: 0, failed: 0, notes: 0, report: 'primary task reports', summary: 'requirements met', checks: { passed: true, text: 'checks passed' }, judgment: { verdict: 'met' as const, gap: 'requirements proven' } };
    const save = vi.spyOn(store, 'keepReceipt').mockReturnValue(err(new Error('disk full')));
    expect(keepGoalCompletion(store, row, proof).ok).toBe(false);
    save.mockRestore();
    const completion = valueOf(keepGoalCompletion(store, row, proof));
    const finish = (ref = completion) => store.writeRowEvent({ kind: 'goal', id, expectedState: 'running', patch: { state: 'done', report: proof.report, summary: proof.summary } }, { type: 'goal.done', goalId: id, state: 'done', summary: proof.summary, done: 0, failed: 0, notes: 0, completion: ref, repo: '/fake', at: 1 }, () => undefined);
    const receipt = valueOf(store.findReceipt(completion)); if (receipt === null) throw new Error('missing proof');
    valueOf(store.keepReceipt({ ...receipt, head: 'f'.repeat(40) }));
    expect(finish().ok).toBe(false);
    valueOf(store.keepReceipt(receipt));
    valueOf(store.updateGoal(id, { owner: 'a different request' }));
    expect(finish().ok).toBe(false);
    valueOf(store.updateGoal(id, { owner: row.owner }));
    expect(finish().ok).toBe(true);
    expect(valueOf(store.goal(id))?.state).toBe('done');
    expect(store.updateGoal(id, { state: 'done' }).ok).toBe(false);
    store.close();
  });

  it.each(['error', 'report'] as const)('keeps the %s boundary strict when no request was delivered', async (kind) => {
    const h = await completionWork();
    const verified = vi.spyOn(workerAnswer, 'verifyAnswer');
    try {
      const p = legProgress(h.id, completionProgress(h, 'investigate').lease);
      const leg = kind === 'error' ? { ...reportLeg(h.report), output: null, error: 'read refused' } : reportLeg(h.report);
      const completions = createCompletions(h, () => true);
      expect(await completions.answer(p, leg)).toEqual({ outcome: err(kind === 'error' ? 'read refused' : 'worker report has no captured request') });
      expect(verified).toHaveBeenCalledTimes(0);
      expect(h.seen.filter((event) => event.type === 'task.done')).toEqual([]);
    } finally { verified.mockRestore(); h.store.close(); }
  });

  it('supplies only the declared synthetic answer checkout revision through the real preparation guard', async () => {
    const h = await completionWork();
    try {
      fakeCompletionTree({ cwd: '/stand-in' });
      const at = await beforeCompletion(h.store, h.id, '/stand-in', h.at.request);
      expect(at).toMatchObject({ ok: true, value: { request: h.at.request, revision: { head: 'a'.repeat(40), tree: 'b'.repeat(40) } } });
      expect(await daemonGit.daemonGit(h.dir, ['rev-parse', 'HEAD', 'HEAD^{tree}'])).toEqual(ok(gitSync(h.dir, ['rev-parse', 'HEAD', 'HEAD^{tree}'])));
      expect((await daemonGit.daemonGit('/stand-in', ['status', '--porcelain'])).ok).toBe(false);
    } finally { vi.restoreAllMocks(); h.store.close(); }
  });

  it('keeps unchanged continuation input intact on a known request basis', async () => {
    const h = await completionWork();
    try {
      const next = valueOf(taskCompletion.dispatchRequest(h.store, h.id, 'continue the current work', { request: h.at.request, told: 0, brief: h.at.row.brief }));
      expect(next.input).toBe('continue the current work');
      expect(next.request).toBe(h.at.request);
    } finally { h.store.close(); }
  });

  it.each(['unchanged', 'rules', 'tell'] as const)('preserves a trusted projection only on its exact current request (%s)', async (change) => {
    const h = await completionWork();
    try {
      const began = completionProgress(h, 'investigate');
      const p = { ...began, line: `${h.at.row.brief}\ntrusted context`, prepared: taskCompletion.inputBasis(h.store, h.id), preparedLease: began.lease };
      if (change === 'rules') valueOf(h.store.updateTask(h.id, { rulesHash: 'new rules' }));
      if (change === 'tell') expect(h.bus.emit({ type: 'task.told', taskId: h.id, text: 'Preserve the API.' })).not.toBeNull();
      const next = taskCompletion.preparedProgress(h.store, p);
      expect(next.line).toBe(change === 'unchanged' ? p.line : h.at.row.brief);
      expect(next.prepared?.request).toBe(taskCompletion.inputBasis(h.store, h.id).request);
    } finally { h.store.close(); }
  });

  it('publishes no start or worker dispatch when running metadata cannot commit', async () => {
    const h = bootHarness(), send = vi.fn(async function* () { yield await Promise.resolve({ type: 'output', output: emptyReport() } as const); });
    const transact = h.store.transaction.bind(h.store), update = h.store.updateTask.bind(h.store);
    let runningWritten = false;
    const write = vi.spyOn(h.store, 'updateTask').mockImplementation((id, patch) => { runningWritten ||= patch.state === 'running'; return update(id, patch); });
    const transaction = vi.spyOn(h.store, 'transaction').mockImplementation((work) => transact(() => { const result = work(); return runningWritten ? err(new Error('running commit refused')) : result; }));
    const { runner } = answerRunner(h, answerLease(send));
    try {
      const result = await runner.run('1', 'read the code', 'investigate', { answer: true });
      expect(result.ok ? '' : result.error).toContain('running commit refused');
      expect(h.seen.filter((event) => event.type === 'task.started')).toEqual([]);
      expect(send).toHaveBeenCalledTimes(0);
      expect(h.store.task('1')).toMatchObject({ ok: true, value: { state: 'queued' } });
    } finally { transaction.mockRestore(); write.mockRestore(); h.store.close(); }
  });

  it('cannot requeue a failed light attempt under a replaced owner', async () => {
    const h = await completionWork();
    try {
      const result = await withTaskOwner(h.store, h.id, () => {
        const claim = valueOf(claimNativeAssignment(h, h.id));
        valueOf(h.store.updateTask(h.id, { state: 'failed' }));
        const other = freshStore(h.path);
        try { valueOf(other.updateTask(h.id, { ownerRevision: 99, ownerToken: 'replacement' })); }
        finally { other.close(); }
        expect(requeueLight(h.store, h.id, 0).ok).toBe(false);
        expect(h.store.task(h.id)).toMatchObject({ ok: true, value: { state: 'failed', ownerToken: 'replacement' } });
        claim.retired();
        return Promise.resolve(err('replacement remains authoritative'));
      });
      expect(result.ok).toBe(false);
    } finally { h.store.close(); }
  });

  it.each(['unchanged', 'before identity', 'before begin'] as const)('carries compiler evidence across only its own identity metadata update (%s)', async (when) => {
    const h = await completionWork();
    try {
      const source = taskCompletion.inputBasis(h.store, h.id);
      if (when === 'before identity') valueOf(h.store.updateTask(h.id, { rulesHash: 'changed during compile' }));
      const carried = valueOf(taskCompletion.projectionAfterMetadata(h.store, h.id, { source, update: () => { valueOf(h.store.updateTask(h.id, { taskHash: 'intentional identity stamp' })); } }));
      if (when === 'before begin') expect(h.bus.emit({ type: 'task.told', taskId: h.id, text: 'New constraint during acquisition.' })).not.toBeNull();
      expect(carried.basis?.request === taskCompletion.inputBasis(h.store, h.id).request).toBe(when === 'unchanged');
      expect(taskIn(h.store, h.id)?.brief).toBe(h.at.row.brief);
    } finally { h.store.close(); }
  });

  it.each(['delivered', 'unknown', 'replaced'] as const)('keeps only an accepted same-lease basis with a paused session (%s)', async (kind) => {
    const h = await completionWork();
    try {
      const original = answerLease(async function* () { yield await Promise.resolve({ type: 'output', output: h.report }); });
      const lease = { ...original, worker: { ...original.worker, kept: () => ({ home: '/stand-in', cwd: '/stand-in', session: 'saved' }) } };
      const p = taskCompletion.preparedProgress(h.store, legProgress(h.id, lease));
      const basis = taskCompletion.inputBasis(h.store, h.id);
      const sent = kind === 'unknown' ? p : taskCompletion.progressAfterTurn(p, { ...reportLeg(h.report), requestDelivered: true, request: basis.request, requestBrief: basis.brief });
      const on = kind === 'replaced' ? { ...sent, lease: { ...lease, worker: { ...lease.worker, id: 'replacement' } } } : sent;
      const saved = keptAfter(on.lease, taskIn(h.store, h.id), { outcome: err('paused for an update'), basis: taskCompletion.reportedBasis(on) });
      expect(saved?.reopen).toContain('"session":"saved"');
      expect(saved?.reopen?.includes('"basis":')).toBe(kind === 'delivered');
      if (kind === 'delivered') expect(saved?.reopen).toContain(basis.request);
    } finally { h.store.close(); }
  });

  it('replays the request and earlier tells when recovery replaces the prepared lease', async () => {
    const h = await completionWork();
    try {
      expect(h.bus.emit({ type: 'task.told', taskId: h.id, text: 'Keep the existing API' })).not.toBeNull();
      const { prepared, sent, replacement } = firstTurn(h);
      const next = valueOf(taskCompletion.turnRequest(h.store, { ...prepared, lease: replacement, prepared: sent }, 'continue', false));
      expect(next.input).toContain(h.at.row.brief);
      expect(next.input).toContain('Keep the existing API');
      expect(next.request).toBe(sent.request);
    } finally { h.store.close(); }
  });

  it('does not replay a Briefy tell already delivered to an earlier session', async () => {
    const h = await completionWork(), text = 'Your spec has not been kept: reply with its missing line, then continue.';
    try {
      expect(h.bus.emit({ type: 'task.told', taskId: h.id, text, by: 'briefy' })).not.toBeNull();
      const { prepared, sent, replacement } = firstTurn(h, fromTheUser([text]));
      expect(sent.input).toContain(text);
      const delivered = taskCompletion.progressAfterTurn(prepared, { ...reportLeg(h.report), requestDelivered: true, request: sent.request, requestTold: sent.told, requestBrief: sent.brief });
      const next = valueOf(taskCompletion.turnRequest(h.store, { ...delivered, lease: replacement }, 'Continue in a new session.', false));
      expect(next.input).not.toContain(text);
      expect(next.input).not.toContain('Briefy passed on:');
    } finally { h.store.close(); }
  });

  it('replaces the close-time note on reply and never replays a later live tell on another turn or resume', async () => {
    const h = await completionWork(), late = 'Keep the close-time boundary', live = 'Keep the later live boundary';
    try {
      const { prepared, sent, replacement } = firstTurn(h);
      const lease = { ...prepared.lease, worker: { ...prepared.lease.worker, kept: () => ({ home: h.dir, cwd: h.dir, session: 'kept-session' }) } };
      const row = () => taskIn(h.store, h.id);
      const sessionOnRow = () => {
        const kept = keptOn(row()?.reopen ?? '');
        if (kept === null) throw new Error('expected a saved session on the row');
        return kept;
      };
      const patch = keptAfter(lease, row(), { outcome: err(pausedOutcome(CLOSING_TELLS)), basis: sent });
      valueOf(h.store.updateTask(h.id, { ...patch }));
      const saved = sessionOnRow();
      const told = h.bus.emit({ type: 'task.told', taskId: h.id, text: late, by: 'briefy' });
      expect([saved.why, saved.basis?.told]).toEqual([pausedOutcome(CLOSING_TELLS), sent.told]);
      expect(told?.seq).toBeGreaterThan(sent.told);
      const reopened = { ...lease, worker: { ...lease.worker, id: replacement.worker.id } };
      const p = taskCompletion.preparedProgress(h.store, legProgress(h.id, reopened), saved);
      const replayed = valueOf(taskCompletion.turnRequest(h.store, p, 'Continue the saved session.', false));
      const reply = sessionReply(h, reopened, row);
      const answered = (before: typeof p, turn: typeof replayed) => {
        reply({ type: 'text', text: 'Working on these instructions.' }, turn);
        return taskCompletion.progressAfterTurn(before, { ...reportLeg(h.report), requestDelivered: true, request: turn.request, requestTold: turn.told, requestBrief: turn.brief });
      };
      const accepted = answered(p, replayed);
      expect(sessionOnRow().why).toBe('daemon interrupted while running');
      const later = h.bus.emit({ type: 'task.told', taskId: h.id, text: live, by: 'briefy' });
      const delivered = valueOf(taskCompletion.turnRequest(h.store, accepted, fromTheUser([live]), false));
      const afterLive = answered(accepted, delivered);
      expect(sessionOnRow().basis?.told).toBe(later?.seq);
      const next = valueOf(taskCompletion.turnRequest(h.store, afterLive, 'Finish this work.', false));
      valueOf(h.store.updateTask(h.id, { ...keptAfter(reopened, row(), { outcome: ok(h.report), basis: taskCompletion.reportedBasis(afterLive) }) }));
      const finished = sessionOnRow();
      expect(finished.why).toBe('awaiting feedback');
      const resumed = taskCompletion.preparedProgress(h.store, legProgress(h.id, { ...reopened, worker: { ...reopened.worker, id: 'next-resume' } }), finished);
      const again = valueOf(taskCompletion.turnRequest(h.store, resumed, 'Take up the next request.', false));
      const turns = [replayed, delivered, next, again].map((turn) => turn.input);
      expect(turns.map((input) => input.split(late).length - 1)).toEqual([1, 0, 0, 0]);
      expect(turns.map((input) => input.split(live).length - 1)).toEqual([0, 1, 0, 0]);
    } finally { h.store.close(); }
  });

  // Decision 26 (2026-11-16): bench task #4's review correction went back into the writer's own session (decision 22)
  // with the request re-sent beside it, so the spec compiled beside the worker since arrived twice. A session shown the
  // request's words takes the findings alone; a replaced one, which cannot be shown to hold them, still gets it whole.
  it.each(['same', 'replaced'] as const)('re-sends the request with a correction only to a session not shown it (%s session)', async (session) => {
    const h = await completionWork();
    try {
      const { prepared, sent, replacement } = firstTurn(h);
      const spec = floorSpec({ line: h.at.row.brief, mode: 'implement', size: 'small', doneWhen: ['the export keeps every row'], checks: [], feedback: [] });
      valueOf(h.store.updateTask(h.id, { brief: withSpec(h.at.row.brief, spec) }));
      const correction = fixLineOf(taskIn(h.store, h.id) ?? h.at.row, [{ path: 'src/export.ts', line: 3, severity: 'must-fix', claim: 'the export drops its last row' }]);
      expect(h.bus.emit({ type: 'task.told', taskId: h.id, text: correction, by: 'briefy' })).not.toBeNull();
      const on = session === 'same' ? prepared : { ...prepared, lease: replacement };
      const next = valueOf(taskCompletion.turnRequest(h.store, { ...on, prepared: sent }, `Continue.${fromTheUser([correction])}`, false));
      expect(next.input).toContain('src/export.ts:3 the export drops its last row');
      expect(next.input.includes(h.at.row.brief)).toBe(session === 'replaced');
      expect(next.input.includes('Current task request:')).toBe(session === 'replaced');
    } finally { h.store.close(); }
  });

  it('prepares answer input from its canonical saved request instead of its short board label', async () => {
    const h = await completionWork();
    try {
      const original = 'Inspect all upload retry paths and return the requested evidence JSON.';
      const id = valueOf(h.store.addTask('short answer label', 'review', { originalRequest: original, operation: 'answer', targetId: null, fixId: null, goalId: null, repo: h.dir, evidence: '', inputState: {} }));
      const p = workerAnswer.preparedAnswer(h.store, legProgress(id, answerLease(async function* () { yield await Promise.resolve({ type: 'output', output: h.report }); })));
      const input = workerAnswer.answerInput(h.store, p, []);
      expect(input).toContain(original);
      expect(input).toContain('Do not edit files, commit, run checks, or delegate.');
      expect(input).not.toBe('short answer label');
      expect(p.prepared?.brief).toBe('short answer label');
    } finally { h.store.close(); }
  });

  it('prepares a direct answer from its durable full prompt, not a stale run line', async () => {
    const h = await completionWork();
    try {
      const original = 'Inspect upload retries.\nPreserve literal `$word` and 雪.';
      const id = valueOf(h.store.addTask(original, 'investigate'));
      const p = workerAnswer.preparedAnswer(h.store, legProgress(id, answerLease(async function* () { yield await Promise.resolve({ type: 'output', output: h.report }); })));
      expect(p.line).toBe(original);
      expect(workerAnswer.answerInput(h.store, p, [])).toBe(original);
      const row = valueOf(h.store.task(id)); if (row === null) throw new Error('missing direct answer');
      expect(p.prepared?.request).toBe(completionRequest(h.store, row));
    } finally { h.store.close(); }
  });

  it('refuses partial canonical answer metadata instead of falling back to its board label', async () => {
    const h = await completionWork();
    const read = vi.spyOn(h.store, 'task').mockReturnValue(ok({ ...h.at.row, operation: 'answer' }));
    try {
      expect(() => workerAnswer.preparedAnswer(h.store, legProgress(h.id, answerLease(async function* () { yield await Promise.resolve({ type: 'output', output: h.report }); })))).toThrow('originalRequest');
    } finally { read.mockRestore(); h.store.close(); }
  });

  it.each(['{broken JSON', JSON.stringify({ originalRequest: 'new format', unsupported: true })])('refuses an unreadable stored canonical answer request (%s)', async (rawRequest) => {
    const h = await completionWork();
    h.store.close();
    const raw = openDb(h.path);
    try { raw.prepare('UPDATE tasks SET short_request = ? WHERE id = ?').run(rawRequest, h.id); }
    finally { raw.close(); }
    const store = freshStore(h.path);
    try {
      expect(valueOf(store.task(h.id))?.unreadableRequest).toBe(true);
      expect(() => workerAnswer.preparedAnswer(store, legProgress(h.id, answerLease(async function* () { yield await Promise.resolve({ type: 'output', output: h.report }); })))).toThrow('saved answer request cannot be read');
    } finally { store.close(); }
  });

  it('keeps an unknown checkpoint basis from certifying an unseen request', async () => {
    const h = await completionWork();
    try {
      const lease = answerLease(async function* () { yield await Promise.resolve({ type: 'output', output: h.report }); });
      const p = { ...legProgress(h.id, lease), line: h.at.row.brief };
      const checkpoint = valueOf(taskCompletion.turnRequest(h.store, p, 'checkpoint control', true));
      expect(checkpoint.input).toBe('checkpoint control');
      expect(checkpoint.request).toBe('');
      const refused = taskCompletion.progressAfterTurn({ ...p, prepared: valueOf(taskCompletion.dispatchRequest(h.store, h.id, h.at.row.brief)), preparedLease: lease }, { ...reportLeg(h.report), output: null, error: 'start refused', requestDelivered: false });
      const afterRefusal = valueOf(taskCompletion.turnRequest(h.store, refused, 'checkpoint control', true));
      expect(afterRefusal.request).toBe('');
      const next = valueOf(taskCompletion.turnRequest(h.store, { ...p, prepared: checkpoint, preparedLease: lease }, 'continue', false));
      expect(next.input).toContain(h.at.row.brief);
      expect(taskCompletion.needsFreshInput({ basis: checkpoint })).toBe(true);
    } finally { h.store.close(); }
  });

  it('does not advance a kept session basis when new input is refused before a model response', async () => {
    const h = await completionWork();
    try {
      const base = answerLease(async function* () { yield await Promise.resolve({ type: 'output', output: h.report }); });
      const lease = { ...base, worker: { ...base.worker, kept: () => ({ home: '/same-home', cwd: '/same-checkout', session: 'same-session' }) } };
      const row = () => taskIn(h.store, h.id);
      const reply = sessionReply({ store: h.store }, lease, row);
      const before = taskCompletion.inputBasis(h.store, h.id);
      reply({ type: 'text', text: 'working' }, before);
      const saved = row()?.reopen;
      expect(saved).toBeDefined();
      expect(h.bus.emit({ type: 'task.told', taskId: h.id, text: 'Also preserve the caller contract' })).not.toBeNull();
      const next = valueOf(taskCompletion.dispatchRequest(h.store, h.id, 'continue', before));
      reply({ type: 'error', message: 'turn start refused' }, next);
      expect(row()?.reopen).toBe(saved);
      const replay = valueOf(taskCompletion.dispatchRequest(h.store, h.id, 'Continue.', before));
      expect(replay.input).toContain('Also preserve the caller contract');
    } finally { h.store.close(); }
  });

  it('hands over a user line whole where the input carries only its one-line rendering', async () => {
    const h = await completionWork();
    try {
      const text = `apply this:\n${'1. required boundary\n'.repeat(12).trim()}`;
      expect(h.bus.emit({ type: 'task.told', taskId: h.id, text })).not.toBeNull();
      const rendered = ownersWord(h.store, h.id);
      expect(rendered).not.toContain(text);
      expect(valueOf(taskCompletion.dispatchRequest(h.store, h.id, rendered)).input).toContain(text);
    } finally { h.store.close(); }
  });

  it.each([
    { kind: 'private', by: undefined }, { kind: 'long', by: undefined },
    { kind: 'private', by: 'briefy' }, { kind: 'long', by: 'briefy' },
  ] as const)('hands over $kind user history with secret values hidden, leaving Briefy history marked $by out of a fresh turn', async ({ kind, by }) => {
    const h = await completionWork();
    const secret = 'sk-never0replay0this0value';
    vi.stubEnv('OPENAI_API_KEY', secret);
    const text = kind === 'private' ? `token: ${secret}` : 'requirement '.repeat(40).trim();
    try {
      expect(h.bus.emit({ type: 'task.told', taskId: h.id, text, ...(by === undefined ? {} : { by }) })).not.toBeNull();
      const replay = valueOf(taskCompletion.dispatchRequest(h.store, h.id, 'previously prepared input')).input;
      expect(replay.includes(kind === 'private' ? 'token: [secret hidden]' : text)).toBe(by === undefined);
      expect(replay).not.toContain(secret);
      expect(taskCompletion.dispatchRequest(h.store, h.id, `directly supplied: ${text}`).ok).toBe(true);
    } finally { h.store.close(); }
  });

  it.each(['two tells', 'brief'] as const)('dispatches an authoritative input snapshot when %s changes after input preparation', async (change) => {
    const inputs: string[] = [], message = 'Include the boundary case', report = emptyReport({ summary: 'primary report' });
    const booted = await completionRunner(await tempRepo(), oneActAdapter((_o, input) => { inputs.push(input); return { type: 'output', output: report }; }));
    const dispatch = taskCompletion.turnRequest;
    const capture = vi.spyOn(taskCompletion, 'turnRequest').mockImplementationOnce((store, progress, input, checkpoint) => {
      const id = progress.taskId;
      expect(input).not.toContain(message);
      if (change !== 'brief') {
        expect(booted.bus.emit({ type: 'task.told', taskId: id, text: 'Never change the public API' })).not.toBeNull();
        expect(booted.bus.emit({ type: 'task.told', taskId: id, text: message })).not.toBeNull();
      }
      else expect(store.updateTask(id, { brief: message }).ok).toBe(true);
      return dispatch(store, progress, input, checkpoint);
    });
    const checks = passingVerifier();
    try {
      await completedInvestigation(booted, report);
      expect(inputs).toHaveLength(1);
      expect(inputs[0]).toContain(message);
      if (change === 'two tells') expect(inputs[0]).toContain('Never change the public API');
      expect(checks).toHaveBeenCalledTimes(1);
    } finally { capture.mockRestore(); checks.mockRestore(); await booted.stop(); }
  });

  it.each(['refused', 'thrown'] as const)('keeps a user stop intact when the task control resume-word save is %s', async (failure) => {
    const inputs: string[] = [];
    const booted = await completionRunner(await tempRepo(), oneActAdapter((_o, input) => { inputs.push(input); return { type: 'output', output: emptyReport() }; }));
    if (booted.runner === null) throw new Error('runner missing');
    valueOf(booted.store.ensureTask('7', 'stopped request', 'investigate'));
    expect(booted.runner.kill('7', 'user').ok).toBe(true);
    const before = booted.store.task('7'), original = booted.store.writeRowEvent.bind(booted.store);
    const write = vi.spyOn(booted.store, 'writeRowEvent').mockImplementation((row, event, publish) => {
      if (event.type !== 'task.told') return original(row, event, publish);
      if (failure === 'thrown') throw new Error('resume words not saved');
      return err(new Error('resume words not saved'));
    });
    try {
      expect((await booted.tasks.resume('7', 'new accepted requirement', undefined, true)).ok).toBe(false);
      expect(booted.store.task('7')).toEqual(before);
      expect(inputs).toHaveLength(0);
      expect(valueOf(booted.store.events('7', 10, ['task.told', 'task.resumed']))).toEqual([]);
    } finally { write.mockRestore(); await booted.stop(); }
  });

  it.each(['send', 'tune'] as const)('rejects an old leg after durable steering during %s and hands the request to a fresh leg', async (when) => {
    const cwd = await tempRepo(), inputs: string[] = [], message = 'Also explain empty input';
    const report = emptyReport({ summary: 'primary report' });
    let prepared = false, steered = false;
    const steer = (): void => { expect(booted.bus.emit({ type: 'task.told', taskId: '7', text: message })).not.toBeNull(); steered = true; };
    const worker = oneActAdapter((_o, input) => {
      inputs.push(input);
      if (inputs.length === 1 && when === 'send') {
        steer();
      }
      return { type: 'output', output: report };
    });
    const booted = await completionRunner(cwd, { ...worker, spawn: (options) => ({ ...worker.spawn(options), tune: () => { if (prepared && !steered && when === 'tune') steer(); return Promise.resolve(); } }) });
    const dispatch = taskCompletion.turnRequest;
    const capture = vi.spyOn(taskCompletion, 'turnRequest').mockImplementation((...args) => { const result = dispatch(...args); prepared = true; return result; });
    const checks = passingVerifier();
    try {
      // A leg is tuned only to an effort chosen here; with none, no tune call is made for words to arrive during.
      if (when === 'tune') await booted.tasks.setEffort('high', { askFast: false });
      await completedInvestigation(booted, report);
      steeredInput(inputs, message);
      expect(inputs[1]).toContain(message);
      expect(checks).toHaveBeenCalledTimes(1);
      expect(taskIn(booted.store, '7')?.state).toBe('done');
    } finally { capture.mockRestore(); checks.mockRestore(); await booted.tasks.setEffort(null); await booted.stop(); }
  });

  it('retains task and goal proofs while bounding unreferenced retries across restart', async () => {
    const h = await mergedCompletionWork(), { completion } = h;
    const goal = valueOf(h.store.addGoal('fake planned work'));
    valueOf(h.store.updateGoal(goal, { state: 'running' }));
    const [part = ''] = approvedGoalDone(h, goal, 'fake work checked');
    const event = valueOf(h.store.recent(['goal.done'], 1))[0];
    if (event?.type !== 'goal.done' || event.completion === undefined) throw new Error('missing goal proof');
    const goalProof = event.completion;
    const acceptedProofs = acceptedProofsOf(h.store, part);
    // Up to the limit they are written as rows, since every save prunes; those past it are saved, each kind in turn.
    const LIMIT = 2000, rows = openDb(h.path);
    try {
      const put = rows.prepare('INSERT INTO receipts (key, repo, tree, head, name, at, body) VALUES (?, ?, ?, ?, ?, ?, ?)');
      rows.exec('BEGIN');
      for (let i = 0; i < LIMIT; i += 1) put.run(`later-check:${String(i)}`, h.repo, completion.tree, completion.head, 'test', Date.now() + i + 1, '{}');
      rows.exec('COMMIT');
    } finally { rows.close(); }
    valueOf(h.store.transaction(() => {
      for (let i = LIMIT; i < LIMIT + 10; i += 1) {
        valueOf(h.store.keepReceipt({ key: `later-check:${String(i)}`, repo: h.repo, head: completion.head, tree: completion.tree, name: 'test', at: Date.now() + i + 1, body: '{}' }));
        valueOf(keepCompletion(h.store, h.at.row, {
          ...completion, request: h.at.request, workerId: 'primary', report: `abandoned report ${String(i)}`,
          verification: { passed: true, checks: [GREEN] },
        }));
      }
      return ok(undefined);
    }));
    h.store.close();
    const store = freshStore(h.path), { bus } = recording(store);
    try {
      const raw = openDb(h.path);
      // 2,000 unreferenced receipts kept, plus the four referenced: the task's and goal's proofs, the accepted parts and the part's proof.
      try { expect(raw.prepare('SELECT count(*) AS n FROM receipts').get()?.['n']).toBe(2004); }
      finally { raw.close(); }
      expect(valueOf(store.findReceipt('later-check:0'))).toBeNull();
      expect(valueOf(store.findReceipt(completion.receipt))).not.toBeNull();
      expect(valueOf(store.findReceipt(goalProof))).not.toBeNull();
      for (const key of acceptedProofs) expect(valueOf(store.findReceipt(key))).not.toBeNull();
      expect(restoreReversal(store, bus.inject, { kind: 'task', id: h.id }, h.repo).ok).toBe(true);
      expect(taskIn(store, h.id)?.state).toBe('done');
      expect(store.writeRowEvent({ kind: 'goal', id: goal, patch: { state: 'done' } }, { ...event, repo: event.repo ?? '' }, bus.inject).ok).toBe(true);
    } finally { store.close(); }
  });

  it('keeps reversal lessons about the original work while the board says its merge was undone', async () => {
    const h = await mergedCompletionWork(), merged = { type: 'task.merged' as const, taskId: h.id, branch: 'b', files: [], auto: true, at: 1, repo: h.repo };
    try {
      // Merged by Briefy: a reversal lesson is only about a merge it decided on (`learned.ts candidateOf`).
      h.store.appendEvent({ ...merged, seq: h.store.nextSeq(merged, { persist: false }) ?? 0 });
      valueOf(restoreReversal(h.store, h.bus.inject, { kind: 'task', id: h.id }, h.repo));
      const event = valueOf(h.store.events(h.id, 1, ['task.reverted']))[0];
      expect(event).toMatchObject({ type: 'task.reverted', summary: h.report.summary });
      if (event === undefined) throw new Error('missing reversal');
      expect(candidateOf(h.store, event)?.shall).toBe(`not land ${h.report.summary} the way #${h.id} did — its merge was undone`);
      expect(taskIn(h.store, h.id)?.summary).toBe(`merge undone: ${h.report.summary}`);
    } finally { h.store.close(); }
  });

  /** A goal settled done on its receipt with `parts`, then landed: the goal merged, and its tasks with it. */
  const landedGoal = (o: ReturnType<typeof recording> & { readonly store: Store }, parts: readonly string[]): readonly [string, readonly string[]] => {
    const goal = valueOf(o.store.addGoal('two parts'));
    valueOf(o.store.updateGoal(goal, { state: 'running' }));
    const ids = approvedGoalDone(o, goal, 'both landed', parts);
    valueOf(o.store.writeRowEvent({ kind: 'goal', id: goal, expectedState: 'done', patch: { state: 'merged', fromStates: ['done'], landed: 'abc' } },
      { type: 'goal.merged', goalId: goal, branch: '', sha: 'abc', carried: [...ids], repo: '', at: 1 }, o.bus.inject));
    for (const id of ids) valueOf(o.store.updateTask(id, { state: 'merged' }));
    return [goal, ids];
  };
  const refused = (goal: string, why = 'or a task of it changed since it was checked'): object => ({ ok: false, error: { message: `goal ${goal} ${why}, so Briefy does not put it back` } });
  /** A review of the goal's task `of`, as `/review` files one (`review-session.ts legacyLink`): running, or `finished`. */
  const reviewOn = (store: Store, goal: string, of: string, finished = false): string => {
    const id = valueOf(store.addTask(`Review #${of}`, 'review'));
    valueOf(store.updateTask(id, { reviewOf: of, goalId: goal, state: 'running' }));
    if (finished) valueOf(fakeDone(store, id, { summary: 'a blocking finding' }));
    return id;
  };

  // A goal's merge undone, as a task's is: the goal done again on its own `goal.done` receipt, each task its landing moved
  // done again on its own, in one write, and their summaries as the goal's receipt judged them.
  it('takes a goal’s merge back with the tasks its landing moved, on their own receipts', () => {
    const store = freshStore(), o = { store, ...recording(store) };
    const [goal, [a = '', b = '']] = landedGoal(o, ['part a', 'part b']), row = { kind: 'goal', id: goal } as const;
    const judged = valueOf(store.goalDone(goal))?.completion;
    // A summary changed since the goal was judged is no longer what its receipt vouches for: refused before git is touched.
    valueOf(store.updateGoal(goal, { summary: 'something else' }));
    expect(checkReversal(store, row, '')).toMatchObject(refused(goal));
    valueOf(store.updateGoal(goal, { summary: 'both landed' }));
    expect(checkReversal(store, row, '').ok).toBe(true);
    expect(valueOf(restoreReversal(store, o.bus.inject, row, ''))).toEqual([a, b]);
    const [after, partA, partB] = [goalIn(store, goal), taskIn(store, a), taskIn(store, b)];
    expect([after?.state, after?.landed, partA?.state, partB?.state, partA?.summary.startsWith('merge undone')]).toEqual(['done', '', 'done', 'done', false]);
    expect(valueOf(store.recent(['goal.reverted'], 1))[0]).toMatchObject({ goalId: goal, tasks: [a, b], summary: 'both landed', completion: judged });
    expect([valueOf(store.events(a, 1, ['task.reverted']))[0]?.type, valueOf(goalUndone(store, goal))]).toEqual(['task.reverted', true]);
    // Nothing unattended lands or publishes it again: only the user's word does.
    expect(takenBack(store, goal)).toBe('its merge was undone');
    // Merged again, its merge is no longer the undone one.
    valueOf(store.writeRowEvent({ kind: 'goal', id: goal, expectedState: 'done', patch: { state: 'merged', fromStates: ['done'] } }, { type: 'goal.merged', goalId: goal, branch: '', sha: 'def', repo: '', at: 3 }, o.bus.inject));
    expect(valueOf(goalUndone(store, goal))).toBe(false);
    store.close();
  });

  // A task that merged again by itself since its goal landed stays merged; the goal as judged no longer stands, so its
  // receipt no longer vouches for it, and the undo is refused before git is touched.
  it('refuses a goal’s undo where one of its tasks merged again by itself', () => {
    const store = freshStore(), o = { store, ...recording(store) };
    const [goal, [, own = '']] = landedGoal(o, ['part c', 'part d']);
    store.appendEvent({ type: 'task.merged', taskId: own, branch: '', files: [], auto: false, seq: store.lastSeq() + 1, at: 4 });
    expect(checkReversal(store, { kind: 'goal', id: goal }, '')).toMatchObject(refused(goal, `changed since it was checked: its task #${own} merged again by itself`));
    expect(taskIn(store, own)?.state).toBe('merged');
    store.close();
  });

  // The usual reason to undo: the goal landed by itself, the user reviews it and the review finds something. A review
  // changes nothing, so the goal still stands as judged; a fix filed on it is a change, and the undo is refused.
  it('undoes a goal’s merge after a review of it found something, and not once a fix is filed on it', () => {
    const store = freshStore(), o = { store, ...recording(store) };
    const [goal, [a = '']] = landedGoal(o, ['part e', 'part f']), row = { kind: 'goal', id: goal } as const;
    reviewOn(store, goal, a, true);
    expect(checkReversal(store, row, '').ok).toBe(true);
    valueOf(store.updateTask(valueOf(store.addTask('Fix what the review found', 'implement')), { goalId: goal }));
    expect(checkReversal(store, row, '')).toMatchObject(refused(goal));
    store.close();
  });

  // Before a landing the same receipt is read for `/pr gN`: a review filed after the judgment, or one running at it that
  // finished since, left the goal's pull request refused for good.
  it('publishes a done goal reviewed after its judgment, and one whose review running at it finished since', () => {
    const store = freshStore(), o = { store, ...recording(store) };
    const goal = valueOf(store.addGoal('one part'));
    valueOf(store.updateGoal(goal, { state: 'running' }));
    const [part = ''] = approveGoal(o, goal, ['part g']);
    finishAcceptedParts(store, goal);
    const running = reviewOn(store, goal, part);
    valueOf(fakeGoalDone(store, goal, 'part g landed'));
    const done = valueOf(store.goalDone(goal));
    const basis = (): unknown => done === null ? null : goalCompletionBasis(store, goalOf(store, goal), { ...done, repo: done.repo ?? '' });
    expect(basis()).toMatchObject({ ok: true, value: { head: 'a'.repeat(40) } });
    valueOf(fakeDone(store, running, { summary: 'a blocking finding' }));
    reviewOn(store, goal, part, true);
    expect(basis()).toMatchObject({ ok: true, value: { head: 'a'.repeat(40) } });
    // A receipt kept before reviews were left out holds those filed by its time, and none filed after.
    const later = valueOf(store.task(running))?.at ?? 0;
    expect([goalRequest(store, goalOf(store, goal), later - 1) === goalRequest(store, goalOf(store, goal)), goalRequest(store, goalOf(store, goal), later) === goalRequest(store, goalOf(store, goal))]).toEqual([true, false]);
    store.close();
  });

  it.each(['none', 'counts', 'ingest'])('publishes durable actual kept counts after done commits (learning failure: %s)', async (failure) => {
    const refused = failure !== 'none';
    const h = await completionWork();
    const report = { ...h.report, lessons: ['when: a checkout is fresh; cause: dependencies are absent; fix: run npm ci; check: npm ls succeeds'], decisions: ['Use indexed lookups over scans because 2000 receipts need bounded reads'] };
    const completion = valueOf(await recordCompletion({ store: h.store, cwd: h.dir, at: h.at }, report, { passed: true, checks: [GREEN] }));
    const raw = openDb(h.path);
    if (failure === 'counts') raw.exec("CREATE TRIGGER refuse_counts BEFORE UPDATE ON events WHEN NEW.type = 'task.done' BEGIN SELECT RAISE(FAIL, 'counts refused'); END");
    const ingest = h.curator.ingest.bind(h.curator);
    const learned = vi.spyOn(h.curator, 'ingest').mockImplementation((id, claim, publisher) => {
      // A second connection sees committed done before any learning starts.
      expect(raw.prepare('SELECT state FROM tasks WHERE id = ?').get(id)?.['state']).toBe('done');
      if (failure === 'ingest') throw new Error('learning unreadable');
      return ingest(id, claim, publisher);
    });
    try {
      valueOf(announce({ ...h, completion }, h.id, ok(report), 'primary'));
      expect(learned).toHaveBeenCalledOnce();
      expect(valueOf(h.store.task(h.id))?.state).toBe('done');
      const done = h.seen.filter((e) => e.type === 'task.done');
      // The report's lesson is kept no more (2026-12-13): the decision alone is learnt.
      expect(done).toMatchObject([{ kept: { facts: 0, decisions: Number(!refused) } }]);
      expect(valueOf(h.store.events(h.id, 10, ['task.done']))).toEqual(done);
      expect(valueOf(h.store.byKind('decision', h.repo))).toHaveLength(Number(!refused));
      expect(valueOf(h.store.byKind('project', h.repo)).filter((memory) => memory.source === `task:${h.id}`)).toHaveLength(0);
      expect(h.seen.filter((e) => e.type === 'memory.written')).toHaveLength(Number(!refused));
      if (failure === 'ingest') expect(h.seen.flatMap((event) => event.type === 'task.alert' ? [event.detail] : [])).toContain('could not save work state: learning unreadable');
    } finally { raw.close(); h.store.close(); }
    const reopened = freshStore(h.path);
    try { expect(valueOf(reopened.events(h.id, 10, ['task.done']))).toEqual(h.seen.filter((e) => e.type === 'task.done')); }
    finally { reopened.close(); }
  });

  it.each([false, true])('cleans up a verification preparation refusal (answer: %s)', async (answer) => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { '.briefy.json': '{"checks":[]}' }, 'Declare checks');
    const stopped = vi.fn(() => Promise.resolve()), parked = vi.fn();
    vi.spyOn(workerAnswer, 'headForAnswer').mockReturnValue({ stop: stopped });
    const make = pools.createPool;
    vi.spyOn(pools, 'createPool').mockImplementation((o) => {
      const pool = make(o);
      return { ...pool, park: (lease) => { parked(); return pool.park(lease); } };
    });
    const report = emptyReport({ summary: 'primary report' });
    const worker = adapterOf(() => async function* (): AsyncGenerator<WorkerEvent> { yield await Promise.resolve<WorkerEvent>({ type: 'output', output: report }); });
    const booted = await completionRunner(cwd, worker);
    const git = daemonGit.daemonGit;
    vi.spyOn(daemonGit, 'daemonGit').mockImplementation((at, args, options) => args.join(' ') === 'rev-parse HEAD HEAD^{tree}' ? Promise.resolve(err(new Error('revision refused'))) : git(at, args, options));
    try {
      if (booted.runner === null) throw new Error('missing runner');
      const result = await booted.runner.run('7', 'investigate existing code', 'investigate', answer ? { answer: true } : {});
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain('revision could not be read');
      expect(stopped).toHaveBeenCalledTimes(1);
      expect(parked).toHaveBeenCalledTimes(1);
      expect(booted.runner.pause('7').ok).toBe(false);
      expect(taskIn(booted.store, '7')?.state).toBe('failed');
      expect(valueOf(booted.store.events('7', 10, ['task.done']))).toEqual([]);
    } finally { await booted.stop(); }
  });

  it.each(['receipt', 'event', 'request'] as const)('keeps room completion atomic when its %s is refused', async (failure) => {
    const repo = await tempRepo(), store = freshStore();
    const base = gitSync(repo, ['rev-parse', 'HEAD']).trim();
    await commitFiles(repo, { 'fake.txt': 'fake room work' }, 'Fake room work');
    const write = store.writeRowEvent.bind(store);
    const saved = failure === 'receipt' ? vi.spyOn(store, 'keepReceipt').mockReturnValue(err(new Error('disk full'))) : vi.spyOn(store, 'writeRowEvent').mockImplementation((row, event, publish) => {
      if (failure === 'request') valueOf(store.updateTask(row.id, { brief: 'a revised request' }));
      return failure === 'event' ? err(new Error('disk full')) : write(row, event, publish);
    });
    try {
      const { done, emitted } = await roomDoneAt({ store, repo, branch: 'main', base, brief: 'fake room work', claimed: 'changed fake.txt' });
      expect(done.ok).toBe(false);
      expect(valueOf(store.tasks())[0]?.state).toBe('queued');
      expect(emitted.filter((e) => e.type === 'task.done')).toEqual([]);
      expect(valueOf(store.events('1', 10, ['task.done']))).toEqual([]);
    } finally { saved.mockRestore(); store.close(); }
  });

  it.each(['receipt', 'completion event', 'read-only receipt', 'all events'])('returns a runner failure when the %s cannot be saved', async (failure) => {
    const cwd = await tempRepo();
    const report = emptyReport({ summary: 'primary report' });
    let claims = 0;
    const { answer, ...session } = answerLease(async function* (): AsyncGenerator<WorkerEvent> {
      claims += 1;
      yield await Promise.resolve<WorkerEvent>({ type: 'output', output: report });
    });
    const h = bootHarness(cwd), booted = { ...h, store: forRepo(h.store, cwd) };
    const { runner } = answerRunner(booted, {
      ...session, taskId: '7', ...(failure === 'read-only receipt' ? { answer } : {}),
      worktree: { path: cwd, repo: cwd, base: gitSync(cwd, ['rev-parse', 'HEAD']).trim(), branch: 'main' },
    });
    // Receipt persistence must remain testable when the host has no worker ports left.
    const port = vi.spyOn(workerEnv, 'freePort').mockRejectedValue(new Error('no worker door available'));
    const write = booted.store.writeRowEvent.bind(booted.store);
    const saved = (failure === 'completion event' || failure === 'all events')
      ? vi.spyOn(booted.store, 'writeRowEvent').mockImplementation((row, event, publish) => (event.type === 'task.done' || failure === 'all events') ? err(new Error('disk full')) : write(row, event, publish))
      : vi.spyOn(booted.store, 'keepReceipt').mockReturnValue(err(new Error('disk full')));
    const said: string[] = [];
    booted.bus.subscribe((event) => { if (event.type === 'task.done') said.push(event.taskId); });
    try {
      const outcome = await runner.run('7', 'investigate the existing code', 'investigate', failure === 'read-only receipt' ? { answer: true } : {});
      expect(outcome.ok).toBe(false);
      if (!outcome.ok) expect(outcome.error).toContain('disk full');
      const row = taskIn(booted.store, '7');
      expect(row?.state).toBe(failure === 'all events' ? 'verifying' : 'failed');
      if (failure === 'all events') expect(row?.lastAction).toContain('completion blocked: disk full');
      expect(valueOf(booted.store.events('7', 10, ['task.failed']))).toHaveLength(Number(failure !== 'all events'));
      expect(said).toEqual([]);
      expect(claims).toBe(1);
      expect(port).not.toHaveBeenCalled();
    } finally {
      saved.mockRestore();
      runner.stop();
      await runner.whenIdle();
      booted.store.close();
      port.mockRestore();
    }
  });

  it('blocks receipt and done-event save failures, then finishes from the same proof after reopening without rerunning a green check', async () => {
    const h = await checkedCompletionWork(), { c, verification } = h;
    const ingest = vi.spyOn(h.curator, 'ingest');
    const saves = vi.spyOn(h.store, 'keepReceipt').mockReturnValue(err(new Error('disk full')));
    const refused = await recordCompletion({ store: h.store, cwd: h.dir, at: h.at }, h.report, verification);
    expect(refused).toEqual(err('completion receipt could not be saved: disk full'));
    expect(announce(h, h.id, ok(h.report), 'primary').ok).toBe(false);
    expect(taskIn(h.store, h.id)?.state).toBe('verifying');
    saves.mockRestore();
    const completion = valueOf(await recordCompletion({ store: h.store, cwd: h.dir, at: h.at }, h.report, verification));
    const raw = openDb(h.path);
    raw.exec("CREATE TRIGGER refuse_done BEFORE INSERT ON events WHEN NEW.type = 'task.done' BEGIN SELECT RAISE(FAIL, 'disk full'); END");
    expect(announce({ ...h, completion }, h.id, ok(h.report), 'primary').ok).toBe(false);
    expect(taskIn(h.store, h.id)).toMatchObject({ state: 'verifying', report: null });
    expect(h.seen.filter((e) => e.type === 'task.done')).toEqual([]);
    expect(valueOf(h.store.events(h.id, 10, ['task.done']))).toEqual([]);
    expect(ingest).not.toHaveBeenCalled();
    raw.exec('DROP TRIGGER refuse_done');
    raw.close();
    expect(h.store.transaction(() => {
      expect(announce({ ...h, completion }, h.id, ok(h.report), 'primary').ok).toBe(true);
      expect(ingest).not.toHaveBeenCalled();
      return err(new Error('injected outer rollback'));
    }).ok).toBe(false);
    expect(ingest).not.toHaveBeenCalled();
    expect(taskIn(h.store, h.id)?.state).toBe('verifying');
    h.store.close();
    const store = freshStore(h.path), { bus, seen } = recording(store);
    useReceipts(store);
    expect((await ask(h.dir, c)).reused).toBe(true);
    expect(announce({ ...h, store, bus, completion, curator: createCurator(store, bus, h.repo) }, h.id, ok(h.report), 'primary').ok).toBe(true);
    expect(taskIn(store, h.id)).toMatchObject({ state: 'done', report: JSON.stringify(h.report), workerId: 'primary' });
    expect(seen.filter((e) => e.type === 'task.done')).toMatchObject([{ completion, workerId: 'primary' }]);
    expect(valueOf(store.events(h.id, 10, ['task.done']))).toEqual(seen.filter((e) => e.type === 'task.done'));
    expect(c.runs()).toBe(1);
    store.close();
  });

  it('rejects wrong requests, revisions, reports and secondary workers without spending the saved checks', async () => {
    const h = await checkedCompletionWork(), { c, verification } = h;
    const completion = valueOf(await recordCompletion({ store: h.store, cwd: h.dir, at: h.at }, h.report, verification));
    const done = (ref = completion) => announce({ ...h, completion: ref }, h.id, ok(h.report), 'primary');
    for (const field of ['head', 'tree'] as const) expect(done({ ...completion, [field]: 'f'.repeat(40) }).ok).toBe(false);
    expect(done({ ...completion, receipt: 'missing' }).ok).toBe(false);
    valueOf(h.store.updateTask(h.id, { brief: 'a different request' }));
    expect(done().ok).toBe(false);
    valueOf(h.store.updateTask(h.id, { brief: h.at.row.brief }));
    expect(announce({ ...h, completion }, h.id, ok({ ...h.report, notes: 'the tester claim' }), 'primary').ok).toBe(false);
    expect(announce({ ...h, completion }, h.id, ok(h.report), 'tester').ok).toBe(false);
    const foreign = { ...h.report, brief: 'another brief' };
    const acceptedForeign = valueOf(await recordCompletion({ store: h.store, cwd: h.dir, at: h.at }, foreign, { passed: false, checks: [{ name: 'brief', ok: false, evidence: 'another request' }] }));
    expect(announce({ ...h, completion: acceptedForeign }, h.id, ok(foreign), 'primary').ok).toBe(false);
    const unread = vi.spyOn(h.store, 'findReceipt').mockReturnValue(err(new Error('read failed')));
    expect(done().ok).toBe(false);
    unread.mockRestore();
    h.bus.emit({ type: 'task.told', taskId: h.id, text: 'a revised request' });
    expect(done().ok).toBe(false);
    expect(taskIn(h.store, h.id)).toMatchObject({ state: 'verifying', report: null, workerId: 'primary' });
    expect((await ask(h.dir, c)).reused).toBe(true);
    expect(c.runs()).toBe(1);
    expect(h.seen.filter((e) => e.type === 'task.done')).toEqual([]);
    h.store.close();
  });

  it.each([{}, { warning: true as const }])('refuses a completion that claims a pass beside a red check: %j', async (mark) => {
    const h = await completionWork();
    const completion = valueOf(await recordCompletion({ store: h.store, cwd: h.dir, at: h.at }, h.report, { passed: true, checks: [GREEN, { ...GREEN, ok: false, ...mark }] }));
    const done = announce({ ...h, completion }, h.id, ok(h.report), 'primary');
    expect(done.ok ? '' : done.error.message).toBe('task completion verdict does not match its revision or disposition');
    expect(taskIn(h.store, h.id)).toMatchObject({ state: 'verifying', report: null });
    h.store.close();
  });

  it.each(['passing', 'accepted', 'ungated'] as const)('keeps %s distinct and preserves the primary report', async (disposition) => {
    const h = await completionWork();
    const verification = { passed: disposition !== 'accepted', checks: [{ ...GREEN, ok: disposition !== 'accepted' }], ...(disposition === 'ungated' ? { ungated: true as const } : {}) };
    const completion = valueOf(await recordCompletion({ store: h.store, cwd: h.dir, at: h.at }, h.report, verification));
    expect(completion.disposition).toBe(disposition);
    expect(announce({ ...h, completion }, h.id, ok(h.report), 'primary').ok).toBe(true);
    expect(taskIn(h.store, h.id)?.report).toBe(JSON.stringify(h.report));
    expect(h.store.updateTask(h.id, { state: 'done' }).ok).toBe(false);
    const receipt = valueOf(h.store.findReceipt(completion.receipt));
    expect(JSON.parse(receipt?.body ?? '{}')).toMatchObject({ disposition, verification, workerId: 'primary', report: JSON.stringify(h.report) });
    h.store.close();
  });

  it('refuses a moved revision, even an amend retaining the checked tree, and never a file a check left behind', async () => {
    const h = await completionWork();
    gitSync(h.dir, ['commit', '-q', '--allow-empty', '-m', 'same tree, new revision']);
    expect(await recordCompletion({ store: h.store, cwd: h.dir, at: h.at }, h.report, { passed: true, checks: [GREEN] })).toEqual(err('completion revision changed during verification'));
    const at = valueOf(await beforeCompletion(h.store, h.id, h.dir));
    // The verifier read the tree before its checks ran (`verify.ts`): what a check wrote after is not the work's.
    await writeFile(join(h.dir, 'left-by-a-check.txt'), 'not the work');
    expect((await recordCompletion({ store: h.store, cwd: h.dir, at }, h.report, { passed: true, checks: [GREEN] })).ok).toBe(true);
    h.store.close();
  });
});

/** A check that counts its runs and answers `said`. */
const counted = (said: Check = GREEN): { readonly runs: () => number; readonly run: () => Promise<Check> } => {
  let n = 0;
  return { runs: () => n, run: () => { n += 1; return Promise.resolve(said); } };
};

/** `request` asked of the checkout at `cwd`, on `boundary`. */
const ask = (cwd: string, c: { readonly run: () => Promise<Check> }, request: ReceiptRequest = REQUEST, boundary: Parameters<typeof receipted>[0]['boundary'] = LOCAL): Promise<Check> =>
  receipted({ cwd, request, boundary, tidy: () => clean(cwd, undefined) }, c.run);

afterEach(() => {
  vi.restoreAllMocks();
  useReceipts();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

const HOUR = 3_600_000;

/** A fresh repo and counted check, with a store whose reads and writes are counted. */
const watched = async (): Promise<{ readonly dir: string; readonly c: ReturnType<typeof counted>; readonly book: () => readonly number[] }> => {
  const store = freshStore();
  const book = { findReceipt: vi.fn(store.findReceipt), keepReceipt: vi.fn(store.keepReceipt) };
  useReceipts(book);
  return { dir: await tempRepo(), c: counted(), book: () => [book.findReceipt.mock.calls.length, book.keepReceipt.mock.calls.length] };
};

describe('a check that passed on the exact same tree is not run again', () => {
  it('runs again once what its work may reach has changed, before the run or during it', async () => {
    const { dir, c } = await watched();
    const site = { answers: 'none' }, off = checksReachBy(dir, () => ({ allows: () => Promise.resolve(false), answers: () => site.answers }));
    const asWork = (run: typeof c.run): Promise<Check> => reachingAs(dir, '4', () => ask(dir, { run }));
    try {
      await asWork(c.run);
      expect((await asWork(c.run)).reused).toBe(true);
      site.answers = 'one site';
      // Answered while it ran: the pass is kept under neither.
      expect((await asWork(() => { site.answers = 'two sites'; return c.run(); })).reused).toBeUndefined();
      expect((await asWork(c.run)).reused).toBeUndefined();
      site.answers = 'one site';
      expect((await asWork(c.run)).reused).toBeUndefined();
      expect(c.runs()).toBe(4);
      // Nobody's work reaches nothing, and no pass that could reach a site stands for it.
      expect((await ask(dir, c)).reused).toBeUndefined();
    } finally { off(); }
  });

  it('is not given to another asking the same meanwhile, where an answer was given while it ran', async () => {
    const { dir, c } = await watched();
    const answers = new Map<string, string>(), off = checksReachBy(dir, (work) => ({ allows: () => Promise.resolve(false), answers: () => answers.get(work) ?? 'none' }));
    const asWork = (work: string, run: typeof c.run): Promise<Check> => reachingAs(dir, work, () => ask(dir, { run }));
    /** Two tasks asking the same, the second while the first's run is on; `then` is what happens before that run ends. */
    const meanwhile = async (then: () => void): Promise<void> => {
      const second: Promise<Check>[] = [];
      await asWork('4', async () => {
        second.push(asWork('5', c.run));
        // Long enough for the second to have read its key and joined.
        await new Promise((r) => setTimeout(r, 1_000));
        then();
        return c.run();
      });
      await Promise.all(second);
    };
    try {
      await meanwhile(() => { answers.set('4', 'a site'); });
      expect(c.runs()).toBe(2);
      // Nothing answered while it ran: the one run stands for both.
      answers.clear();
      useReceipts(freshStore());
      await meanwhile(() => undefined);
      expect(c.runs()).toBe(3);
    } finally { off(); }
  });

  it('reuses it in another checkout of the same commit or another commit of its tree, and runs it again on a new tree', async () => {
    useReceipts(freshStore());
    const dir = await tempRepo();
    const other = join(await tempDir(), 'other');
    gitSync(dir, ['worktree', 'add', '-q', '--detach', other, 'HEAD']);
    const execution = { ran: ['sum.test.ts'], setupFailed: [], leftOut: ['other.test.ts'] };
    const c = counted({ ...GREEN, picked: ['sum.test.ts'], execution });
    expect(await ask(dir, c)).toEqual({ ...GREEN, picked: ['sum.test.ts'], execution });
    const again = await ask(other, c);
    expect([c.runs(), again.ok, again.reused]).toEqual([1, true, true]);
    expect([again.picked, again.execution]).toEqual([['sum.test.ts'], execution]);
    expect(again.evidence).toMatch(/^green\n· reused: passed on tree [0-9a-f]{8} at \d{4}-.+Z, not run again$/u);
    // The review of #899: the key held HEAD, so a merge commit, an amend or a squash of the same tree ran it again.
    gitSync(other, ['commit', '-q', '--allow-empty', '-m', 'the same tree']);
    expect([(await ask(other, c)).reused, c.runs()]).toEqual([true, 1]);
    await commitFiles(other, { 'feature.txt': 'the work' }, 'the work');
    expect((await ask(other, c)).reused).toBeUndefined();
    expect(c.runs()).toBe(2);
  });

  it('runs again when the command, its configuration, what it was chosen on, its boundary or its environment differs', async () => {
    useReceipts(freshStore());
    const dir = await tempRepo();
    const c = counted();
    await ask(dir, c);
    const differs: readonly ReceiptRequest[] = [
      { ...REQUEST, lines: ['npm test -- a.test.ts'] },
      { ...REQUEST, declared: { name: 'test', run: 'npm test', minutes: 2 } },
      { ...REQUEST, ms: 120_000 },
      { ...REQUEST, purpose: 'checked' },
      { ...REQUEST, changed: ['a.ts'] },
      { ...REQUEST, base: 'main' },
    ];
    for (const r of differs) await ask(dir, c, r);
    expect(c.runs()).toBe(1 + differs.length);
    await ask(dir, c, REQUEST, { backend: 'off', net: 'none' });
    expect(c.runs()).toBe(2 + differs.length);
    vi.stubEnv('PATH', `${process.env['PATH'] ?? ''}:/nowhere`);
    await ask(dir, c);
    expect(c.runs()).toBe(3 + differs.length);
    vi.unstubAllEnvs();
    // Each of them, asked again in the environment it ran in, is the receipt it left.
    for (const r of differs) expect((await ask(dir, c, r)).reused).toBe(true);
    expect(c.runs()).toBe(3 + differs.length);
  });

  it('keeps a pass of a task’s own gate for a task’s, a goal’s for the goal’s, a merge check’s for a merge check’s, and one on borrowed packages for none', async () => {
    useReceipts(freshStore());
    const dir = await tempRepo(), c = counted();
    const on = async (kind?: 'checks' | 'goal' | 'borrowed'): Promise<readonly [boolean, number]> => {
      const ran = await receipted({ cwd: dir, request: REQUEST, boundary: LOCAL, tidy: () => clean(dir, undefined), packages: kind === undefined ? undefined : { on: kind } }, c.run);
      return [ran.reused === true, c.runs()];
    };
    expect([await on(), await on()]).toEqual([[false, 1], [true, 1]]);
    expect([await on('goal'), await on('goal')]).toEqual([[false, 2], [true, 2]]);
    expect([await on('checks'), await on('checks')]).toEqual([[false, 3], [true, 3]]);
    expect([await on('borrowed'), await on('borrowed'), await on()]).toEqual([[false, 4], [false, 5], [true, 5]]);
  });

  it('is reused in the same terminal’s environment alone, of which the store holds no value', async () => {
    const store = freshStore(), kept: unknown[] = [];
    useReceipts({ findReceipt: store.findReceipt, keepReceipt: (receipt) => { kept.push(receipt); return store.keepReceipt(receipt); } });
    const dir = await tempRepo(), c = counted(), held = 'only-the-terminal-holds-this';
    const reused = async (more?: Readonly<Record<string, string>>): Promise<boolean> => (await ask(dir, c, REQUEST, more === undefined ? LOCAL : { ...LOCAL, opened: { terminal: terminalWith(more), asYou: launchWith() } })).reused === true;
    expect([await reused({ DEPLOY_TOKEN: held }), await reused({ DEPLOY_TOKEN: held }), await reused({ DEPLOY_TOKEN: 'another' }), await reused()]).toEqual([false, true, false, false]);
    expect([kept.length, JSON.stringify(kept).includes(held)]).toEqual([3, false]);
    // Another window of the same terminal, and one another program is told by.
    const window = (n: string, more: Readonly<Record<string, string>> = {}): Promise<boolean> => reused({ TERM_SESSION_ID: n, SHLVL: n, ...more });
    expect([await window('1'), await window('2'), await window('2', { TMUX_PANE: '%1' }), await window('2', { TMUX_PANE: '%2' })]).toEqual([false, true, false, false]);
  });

  it('is not kept where its work left for the sandbox while it ran', async () => {
    const { dir, c, book } = await watched();
    for (const leaves of [true, false]) {
      let left = false;
      const boundary = { ...LOCAL, get opened() { return left ? undefined : { terminal: terminalWith(), asYou: launchWith() }; } };
      expect((await ask(dir, { run: () => { left = leaves; return c.run(); } }, REQUEST, boundary)).ok).toBe(true);
    }
    expect([c.runs(), book()[1]]).toEqual([2, 1]);
  });

  it('runs again once the install it ran on is reinstalled', async () => {
    useReceipts(freshStore());
    const dir = await tempRepo();
    await commitFiles(dir, { '.gitignore': 'node_modules/\n' }, 'ignore installs');
    await mkdir(join(dir, 'node_modules', 'left-pad'), { recursive: true });
    const c = counted();
    await ask(dir, c);
    // A cache a run writes is not a new install.
    await mkdir(join(dir, 'node_modules', '.vite'));
    expect((await ask(dir, c)).reused).toBe(true);
    const later = new Date(Date.now() + 60_000);
    await utimes(join(dir, 'node_modules', 'left-pad'), later, later);
    await ask(dir, c);
    expect(c.runs()).toBe(2);
  });

  // A tree hash proves nothing of the network, the clock or a database: the repo says.
  it('runs a check declared `reuse: false` every time, and one whose pass is older than its reuse allows, a day unsaid', async () => {
    const { dir, c, book } = await watched();
    const live: ReceiptRequest = { ...REQUEST, declared: { name: 'test', run: 'npm test', reuse: false } };
    await ask(dir, c, live);
    await ask(dir, c, live);
    expect([c.runs(), ...book()]).toEqual([2, 0, 0]);
    vi.useFakeTimers({ toFake: ['Date'] });
    const twoHours: ReceiptRequest = { ...REQUEST, declared: { name: 'test', run: 'npm test', reuse: 2 } };
    await ask(dir, c, twoHours);
    vi.setSystemTime(Date.now() + 2 * HOUR);
    expect((await ask(dir, c, twoHours)).reused).toBe(true);
    vi.setSystemTime(Date.now() + 1);
    const late = await ask(dir, c, twoHours);
    expect([c.runs(), late.reused, late.evidence]).toEqual([4, undefined, 'green\n· receipt older than 2 h, so it ran again']);
    await ask(dir, c);
    vi.setSystemTime(Date.now() + 24 * HOUR);
    expect((await ask(dir, c)).reused).toBe(true);
    vi.setSystemTime(Date.now() + 1);
    expect((await ask(dir, c)).reused).toBeUndefined();
    expect(c.runs()).toBe(6);
  });

  it('keeps no receipt for a red, a timeout, a warning, a flaky pass or a run that ran nothing', async () => {
    useReceipts(freshStore());
    const dir = await tempRepo();
    const red: Check = { name: 'test', ok: false, evidence: 'red' };
    const none: readonly Check[] = [red, { ...red, timedOut: true }, { ...GREEN, warning: true }, flakyOf(red, GREEN), { ...GREEN, ungated: true }];
    for (const said of none) {
      const c = counted(said);
      await ask(dir, c);
      await ask(dir, c);
      expect([said.evidence, c.runs()]).toEqual([said.evidence, 2]);
    }
  });

  it('neither reads nor keeps one for a dirty tree, or a tree the run left dirty', async () => {
    const { dir, c, book } = await watched();
    await writeFile(join(dir, 'stray.txt'), 'not committed');
    await ask(dir, c);
    await ask(dir, c);
    expect([c.runs(), ...book()]).toEqual([2, 0, 0]);
    await rm(join(dir, 'stray.txt'));
    const dirties = { run: async (): Promise<Check> => { await writeFile(join(dir, 'made.txt'), 'by the run'); return GREEN; } };
    await ask(dir, dirties);
    expect(book()).toEqual([1, 0]);
  });

  it('says on the evidence when the store could not be read or written, and runs, the pass still a pass', async () => {
    useReceipts({ findReceipt: () => err(new Error('disk gone')), keepReceipt: () => err(new Error('read-only')) });
    const dir = await tempRepo();
    const c = counted();
    const ran = await ask(dir, c);
    expect([c.runs(), ran.ok, ran.evidence]).toEqual([1, true, 'green\n· receipt not read: disk gone\n· receipt not kept: read-only']);
  });

  it('runs a check whose receipt does not hold a pass, and says so', async () => {
    const dir = await tempRepo();
    for (const body of ['not json', '{"name":"test","ok":false,"evidence":"red"}', '{"name":"test","ok":true}']) {
      const kept = vi.fn(() => ok(undefined));
      useReceipts({ findReceipt: () => ok({ key: 'k', repo: 'r', tree: 't'.repeat(40), head: 'h', name: 'test', at: Date.now(), body }), keepReceipt: kept });
      const c = counted();
      const ran = await ask(dir, c);
      expect([body, c.runs(), ran.reused, ran.evidence, kept.mock.calls.length]).toEqual([body, 1, undefined, 'green\n· receipt unreadable, so it ran again', 1]);
    }
  });

  it('runs the same request asked twice at once only once', async () => {
    useReceipts(freshStore());
    const dir = await tempRepo();
    const slow = held(GREEN), stamp = vi.spyOn(deps, 'installStamp');
    const both = Promise.all([ask(dir, { run: slow.call }), ask(dir, { run: slow.call })]);
    // The install stamp is the last thing a request waits for before it joins a run: two read, and both are at that run.
    const arrived = (): number => stamp.mock.settledResults.filter((r) => r.type === 'fulfilled').length;
    await vi.waitFor(() => { expect([arrived(), slow.calls()]).toEqual([2, 1]); });
    slow.land();
    expect(await both).toEqual([GREEN, GREEN]);
    expect(slow.calls()).toBe(1);
  });

  it('runs every check where no store is in use, reading nothing', async () => {
    const dir = await tempRepo();
    const c = counted();
    await ask(dir, c);
    await ask(dir, c);
    expect(c.runs()).toBe(2);
  });

  it('vouches only for complete gates on a stable tree, under the same unexpired reusable contract', async () => {
    useReceipts(freshStore());
    const cwd = await tempRepo();
    const checks = [{ name: 'test', run: 'test' }, { name: 'lint', run: 'lint' }];
    const where = { cwd, boundary: LOCAL, tidy: () => clean(cwd, undefined), checks };
    const head = gitSync(cwd, ['rev-parse', 'HEAD']).trim();
    const tree = gitSync(cwd, ['rev-parse', 'HEAD^{tree}']).trim();
    const lint: Check = { name: 'lint', ok: true, evidence: 'lint held' };
    const incomplete: readonly (readonly Check[])[] = [[GREEN], [GREEN, GREEN], [GREEN, { ...lint, ok: false }], [{ ...GREEN, scoped: true }, lint], [{ ...GREEN, ungated: true }, lint], [flakyOf({ ...GREEN, ok: false }, GREEN), lint]];
    for (const kind of ['checked', 'full'] as const) {
      const incompleteGate = await gateRecorder({ ...where, kind });
      for (const ran of incomplete) {
        expect(await incompleteGate(ran)).toBeNull();
        expect(await greenGateAt({ ...where, head })).toBeNull();
      }
    }
    const keep = await gateRecorder({ ...where, kind: 'full' });
    const full = (await keep([GREEN, lint]))?.proof;
    expect(full).toMatchObject({ kind: 'full', tree });
    expect((await greenGateAt({ ...where, head }))?.reused).toBe(true);
    expect(await greenGateAt({ ...where, head, checks: checks.map((c) => ({ ...c, run: 'changed' })) })).toBeNull();
    expect(await greenGateAt({ ...where, head, checks: checks.map((c) => ({ ...c, reuse: false as const })) })).toBeNull();
    if (full === undefined) throw new Error('the full gate kept no proof');
    await commitFiles(cwd, { 'merge.txt': 'target-side change' }, 'merge difference');
    const merged = await gateRecorder({ ...where, kind: 'merge', baseline: { sha: head, tree, proof: full } });
    expect((await merged([{ ...GREEN, scoped: true }, lint]))?.proof).toMatchObject({ kind: 'merge', baseline: { sha: head, tree }, validUntil: full.validUntil, tree: gitSync(cwd, ['rev-parse', 'HEAD^{tree}']).trim() });
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 24 * HOUR + 1);
    expect(await greenGateAt({ ...where, head })).toBeNull();
    vi.useRealTimers();
    const started = await gateRecorder({ ...where, kind: 'checked' });
    await commitFiles(cwd, { 'changed.txt': 'after the gate began' }, 'tree moved');
    expect(await started([GREEN, lint])).toBeNull();
    expect(await greenGateAt({ ...where, head: gitSync(cwd, ['rev-parse', 'HEAD']).trim() })).toBeNull();
  });
});
