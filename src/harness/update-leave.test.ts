// A task left at an update's deadline (scale step 4, the owner 2026-10-23: "Checkpoint, then cut", "Re-check at boot"):
// its row paused for the update once, nothing more of it kept from the runner, and the report its checks were on read
// back by the next daemon once.
import { describe, expect, it, vi } from 'vitest';
import { createBus, type Stamped } from '../core/events.js';
import { FOR_AN_UPDATE } from '../core/words.js';
import { reportSchema } from '../workers/report.js';
import { gitSync, tempDir } from '../workers/fixture.js';
import { filedTask, freshStore, recording } from './fixture.js';
import { pausedForUpdate } from './restart.js';
import { createLeaving, recheckOf } from './update-leave.js';
import { adapterOf, observe, oneStepWorker, reportEvent } from '../evals/kit.js';
import { paths } from '../core/paths.js';
import * as verification from './verify.js';
import { join } from 'node:path';
import { openDb } from '../memory/db.js';
import { writeFile } from 'node:fs/promises';
import { err, ok } from '../core/result.js';
import { withTaskOwner, taskRetryRun } from '../memory/task-owner.js';
import { beginRetryDispatch, retryDispatchHold } from './retry-limits.js';
import { taskRequest } from '../memory/task-completion.js';
import type { Store } from '../memory/store.js';
import { identify } from './identity.js';
import type { Booted } from './boot.js';
import { board } from './task-row.js';
import { parseSpec, withSpec } from './spec.js';

const requestFor = (store: Store, id: string): string => { const request = taskRequest(store, id); if (!request.ok) throw request.error; return request.value; };
const REPORT = reportSchema.parse({ kind: 'report', summary: 'added the README', confidence: 0.9 });
/** What a run leaves in the store as it is cut in the checks of a correction it charged. */
const chargedCorrection = (store: Store, id: string): void => {
  const at = store.taskRetries(id);
  if (!at.ok) throw at.error;
  expect(store.keepTaskRetries(at.value.identity, at.value.state.revision, { ...at.value.state, retries: 1, refused: 'failing check', status: 'issued', grant: 'charged', sent: 'fix the failing check', activeRun: 'the run the update cut' }).ok).toBe(true);
};

describe('a task an update leaves at its deadline', () => {
  it('refuses late correction grants after leaving', () => {
    const store = freshStore(), { bus } = recording();
    const id = filedTask({ store }, 'work with durable limits');
    const at = store.taskRetries(id);
    if (!at.ok) throw at.error;
    const keep = vi.spyOn(store, 'keepTaskRetries');
    const leaving = createLeaving({ store, bus });
    try {
      leaving.stop();
      expect(leaving.guard.store.keepTaskRetries(at.value.identity, at.value.state.revision, { ...at.value.state, retries: 1, status: 'issued', grant: 'late' }).ok).toBe(false);
      expect(keep).toHaveBeenCalledTimes(0);
      const after = store.taskRetries(id);
      expect(after.ok && after.value.state.retries).toBe(0);
    } finally { keep.mockRestore(); store.close(); }
  });

  it('keeps exact terminal attempt evidence writable during the beforeLeave checkpoint', async () => {
    const store = freshStore(), { bus } = recording();
    const id = filedTask({ store }, 'checkpoint this work', { state: 'running' });
    const leaving = createLeaving({ store, bus, beforeLeave: () => {
      const at = store.taskRetries(id);
      if (!at.ok) return Promise.reject(at.error);
      const ended = leaving.guard.store.endTaskRetryAttempt(at.value.identity, taskRetryRun(store, id));
      expect(ended.ok).toBe(true);
      return Promise.resolve();
    } });
    try {
      await withTaskOwner(store, id, async () => {
        expect(beginRetryDispatch(store, id)).toBe('');
        await leaving.leave(id);
        expect(retryDispatchHold(store, id)).toBe('');
        return ok(undefined);
      });
      expect(retryDispatchHold(store, id)).toBe('');
      const state = store.taskRetries(id);
      expect(state.ok && state.value.state.retries).toBe(0);
    } finally { store.close(); }
  });

  it('delivers a refused row save alert through the guard when event persistence also fails', () => {
    const store = freshStore();
    const id = filedTask({ store }, 'keep the recorded work', { state: 'running' });
    const before = store.task(id);
    const bus = createBus(() => { throw new Error('event save refused'); });
    const heard: Stamped[] = [];
    bus.subscribe((event) => heard.push(event));
    const leaving = createLeaving({ store, bus });
    const refused = err(new Error('row save refused'));
    const save = vi.spyOn(store, 'updateTask').mockReturnValueOnce(refused);
    try {
      expect(board(leaving.guard, id, { state: 'paused' })).toEqual(refused);
      expect(store.task(id)).toEqual(before);
      expect(heard).toEqual([expect.objectContaining({
        type: 'task.alert', taskId: id, kind: 'declared',
        detail: 'could not save work state: row save refused',
      })]);
      leaving.stop();
      expect(leaving.guard.bus.emit({ type: 'task.alert', taskId: id, kind: 'declared', detail: 'late alert' }, { onPersistError: 'deliver' })).toBeNull();
      expect(heard).toHaveLength(1);
    } finally { save.mockRestore(); store.close(); }
  });

  it('keeps an owner pause recorded while shutdown waits for the checkpoint', async () => {
    const store = freshStore(), { bus, seen } = recording(store);
    const id = filedTask({ store }, 'hold the checkpoint', { state: 'running' });
    const checkpoint = Promise.withResolvers<undefined>();
    const leaving = createLeaving({ store, bus, beforeLeave: () => checkpoint.promise });
    const pending = leaving.leave(id);
    expect(store.updateTask(id, { state: 'paused', summary: 'paused by you; /resume to continue' }).ok).toBe(true);
    const before = store.task(id);
    checkpoint.resolve(undefined);
    try {
      await pending;
      expect(store.task(id)).toEqual(before);
      expect(seen.some((e) => e.type === 'task.paused')).toBe(false);
    } finally { store.close(); }
  });

  it('rolls back a refused pause event and blocks late atomic endings after shutdown', async () => {
    const path = join(await tempDir(), 'leaving.sqlite'), store = freshStore(path);
    const { bus, seen } = recording(store);
    const id = filedTask({ store }, 'keep the recorded state', { state: 'running', summary: 'primary worker checkpoint' });
    const before = store.task(id);
    const raw = openDb(path);
    raw.exec("CREATE TRIGGER refuse_pause BEFORE INSERT ON events WHEN NEW.type = 'task.paused' BEGIN SELECT RAISE(ABORT, 'pause save failed'); END");
    try {
      const refused = createLeaving({ store, bus });
      await expect(refused.leave(id)).rejects.toThrow('pause save failed');
      expect(store.task(id)).toEqual(before);
      expect(seen.some((e) => e.type === 'task.paused')).toBe(false);
      raw.exec('DROP TRIGGER refuse_pause');
      const leaving = createLeaving({ store, bus });
      await leaving.leave(id);
      leaving.stop();
      const paused = store.task(id);
      const saved = leaving.guard.store.writeRowEvent({ kind: 'task', id, patch: { state: 'failed', summary: 'late failure' } }, { type: 'task.failed', taskId: id, message: 'late failure', at: Date.now() }, bus.inject);
      expect(saved.ok).toBe(false);
      expect(store.task(id)).toEqual(paused);
      expect(store.events(id, 10, ['task.paused', 'task.failed'])).toMatchObject({ ok: true, value: [expect.objectContaining({ type: 'task.paused' })] });
    } finally { raw.close(); store.close(); }
  });

  it.each(['work', 'report'] as const)('publishes no pause when preserving its %s fails', async (failure) => {
    const store = freshStore(), { bus, seen } = recording();
    const id = filedTask({ store }, 'save interrupted work', { state: 'running' });
    const home = join(await tempDir(), 'not-a-directory');
    await writeFile(home, 'a file cannot hold saved reports');
    const leaving = createLeaving({ store, bus, home, ...(failure === 'work' ? { beforeLeave: () => Promise.reject(new Error('commit hook refused the saved work')) } : {}) });
    leaving.checking(id, REPORT, requestFor(store, id));
    await expect(leaving.leave(id)).rejects.toThrow(failure === 'work' ? 'commit hook refused the saved work' : 'ENOTDIR');
    expect(store.task(id)).toMatchObject({ ok: true, value: { state: 'running' } });
    expect(seen.some((e) => e.type === 'task.paused')).toBe(false);
    store.close();
  });

  it.each([{ checks: true }, { checks: false }])('is paused for the update, says no more, and keeps its checks’ report: $checks', async ({ checks }) => {
    const [store, bus, home] = [freshStore(), createBus(), await tempDir()];
    const heard: Stamped[] = [];
    bus.subscribe((e) => heard.push(e));
    const id = filedTask({ store }, 'add a README', { state: 'running' });
    if (checks) expect(store.updateTask(id, { state: 'verifying' }).ok).toBe(true);
    const leaving = createLeaving({ store, bus, home });
    if (checks) leaving.checking(id, REPORT, requestFor(store, id));
    await leaving.leave(id);
    // What the runner says of it after — its checks cut as the daemon went — is not kept.
    leaving.guard.store.updateTask(id, { state: 'failed' });
    leaving.guard.bus.emit({ type: 'task.failed', taskId: id, message: 'the checks were cut' });
    expect([pausedForUpdate(store), heard.map((e) => e.type)]).toEqual([[id], ['task.paused']]);
    expect(heard[0]).toMatchObject({ why: FOR_AN_UPDATE });
    expect(await recheckOf(id, home, requestFor(store, id))).toEqual(checks ? { report: REPORT, request: requestFor(store, id) } : undefined);
    expect(await recheckOf(id, home, requestFor(store, id))).toBeUndefined();
  });
});

it.each(['unchanged', 'steered', 'legacy'] as const)('replays a saved report only against its captured request: %s', async (state) => {
  const store = freshStore(), { bus } = recording(store), home = await tempDir();
  const id = filedTask({ store }, 'original request', { state: 'running' });
  const request = requestFor(store, id), leaving = createLeaving({ store, bus, home });
  try {
    leaving.checking(id, REPORT, request);
    await leaving.leave(id);
    if (state === 'steered') expect(bus.emit({ type: 'task.told', taskId: id, text: 'new acceptance condition' })).not.toBeNull();
    if (state === 'legacy') await writeFile(join(home, 'rechecks', `${id}.json`), JSON.stringify(REPORT));
    expect(await recheckOf(id, home, requestFor(store, id))).toEqual(state === 'unchanged' ? { report: REPORT, request } : undefined);
    expect(await recheckOf(id, home, requestFor(store, id))).toBeUndefined();
  } finally { store.close(); }
});

describe('a task resumed after an update cut its checks', () => {
  type Resumed = Awaited<ReturnType<NonNullable<Booted['runner']>['resume']>>;
  /** Task `id` as the runner compiled it, on a branch of its own. Ids no other test file uses: every file's runner
   *  shares one home, and so its rechecks folder. */
  const compiledTask = (b: Booted, id: string, branch: string, goalId?: string): void => {
    // Verification was interrupted after compilation; its saved request includes that same worker-authored spec.
    const spec = parseSpec(`Spec:\nWriter: worker ${id}\nSize: small`);
    if (spec === null) throw new Error('missing compiled spec');
    b.store.ensureTask(id, withSpec('add a README', spec), 'implement');
    const base = gitSync(b.repo, ['rev-parse', 'HEAD']);
    gitSync(b.repo, ['branch', branch]);
    b.store.updateTask(id, { ...(goalId === undefined ? {} : { goalId }), repo: b.repo, branch, base });
  };
  /** The identity the runner stamps as it starts, stamped first, so the resume reads the request its report was saved under. */
  const stamped = (b: Booted, id: string): void => {
    const row = b.store.task(id); if (!row.ok || row.value === null) throw new Error('missing recheck task');
    const identity = identify({ store: b.store, repo: b.repo }, { taskId: id, line: 'add a README', mode: 'implement' }, row.value);
    b.store.updateTask(id, { rulesHash: identity.rulesHash, cardHash: identity.cardHash });
  };
  /** Its checks begun on the saved report, and the update's deadline reached; `meanwhile` runs between the two. */
  const leftInChecks = async (b: Booted, id: string, meanwhile: () => void = () => undefined): Promise<void> => {
    const leaving = createLeaving({ store: b.store, bus: b.bus, home: paths.home });
    leaving.checking(id, REPORT, requestFor(b.store, id));
    meanwhile();
    await leaving.leave(id);
  };
  /** Resumed with its checks passing: `then` reads what came of it, and how many legs had run at each check. */
  const resumedPassing = async (b: Booted, id: string, legs: () => number, then: (resumed: Resumed | undefined, atChecks: readonly number[]) => Promise<void>): Promise<void> => {
    const atChecks: number[] = [];
    b.bus.subscribe((e) => { if (e.type === 'task.verifying' && e.taskId === id) atChecks.push(legs()); });
    const checks = vi.spyOn(verification, 'verifyWorktree').mockResolvedValue({ passed: true, checks: [] });
    try {
      await then(await b.runner?.resume(id), atChecks);
    } finally {
      checks.mockRestore();
      await b.stop();
    }
  };

  // The saved report is checked before any worker step, even with an earlier goal-red refusal on the row.
  // Recovery probing belongs to the path that opens a leg, so this recheck must not pay for it.
  it.each([{ id: '7301', earlier: 'goal-red refusal' }, { id: '7302', earlier: 'charged correction' }])('checks that report again before any leg, without probing or charging again (an earlier $earlier)', async ({ id, earlier }) => {
    const corrected = earlier === 'charged correction';
    let legs = 0;
    const { b } = await observe(oneStepWorker(async function* step() { legs += 1; await Promise.resolve(); yield* []; }));
    const goal = b.store.addGoal('ship the README');
    if (!goal.ok) throw goal.error;
    b.store.updateGoal(goal.value, { branch: 'main' });
    compiledTask(b, id, 'feat/recheck-readme', goal.value);
    stamped(b, id);
    b.bus.emit({ type: 'task.verified', taskId: id, passed: false, checks: [{ name: 'test', ok: false, evidence: 'FAIL client.test.ts', rule: '' }] });
    await leftInChecks(b, id, () => { if (corrected) chargedCorrection(b.store, id); });
    if (!corrected) b.store.updateTask(id, { state: 'failed', summary: 'held: test unresolved — it reached the change, but it is red on the base too' });
    await resumedPassing(b, id, () => legs, async (resumed, atChecks) => {
      expect([resumed?.ok, legs, atChecks, await recheckOf(id)]).toEqual([true, 0, [0], undefined]);
      expect(resumed?.ok === true && resumed.value.summary).toBe(REPORT.summary);
      const after = b.store.taskRetries(id);
      expect(after.ok && after.value.state).toMatchObject({ retries: Number(corrected), status: 'clear' });
    });
  });

  // A tell said before the checks began, and read by no leg, leaves the saved report's request standing, so the resume
  // goes on from the checks; it was left where only a first leg's brief draws, and the task finished without it. The
  // checks pass, and the words go to the worker's next turn, as a tell said during checks does.
  it('hands a tell no leg read to the turn that follows its passing checks', async () => {
    const id = '7303', told = 'keep the old API name';
    const inputs: string[] = [];
    const { b } = await observe(adapterOf(() => async function* send(input: string) { inputs.push(input); yield await Promise.resolve(reportEvent('kept the name')); }));
    compiledTask(b, id, 'feat/recheck-told');
    expect(b.runner?.tell(id, told).ok).toBe(true);
    stamped(b, id);
    b.store.updateTask(id, { state: 'verifying' });
    await leftInChecks(b, id);
    await resumedPassing(b, id, () => inputs.length, (_resumed, atChecks) => {
      expect([atChecks, inputs.map((input) => input.split(told).length - 1)]).toEqual([[0, 1], [1]]);
      return Promise.resolve();
    });
  });
});
