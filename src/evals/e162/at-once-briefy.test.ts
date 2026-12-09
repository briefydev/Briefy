// Script the worker/review boundary; keep the real store and bus, and assert one shared boot and concurrent dispatch.
import { afterEach, expect, it, vi } from 'vitest';
import { ok } from '../../core/result.js';
import { tempRepo } from '../../workers/fixture.js';
import { taskRows } from '../../memory/store.js';
import { emptyReport } from '../../workers/report.js';
import * as boots from '../../harness/boot.js';
import * as lanes from '../../harness/check-lane.js';
import * as scripted from '../scripted.js';
import * as door from './door-chat.js';
import { mechanismsOf } from './briefy-settings.js';
import { briefyTogether } from './at-once-briefy.js';
import { experienceOf } from './at-once-observation.js';
import { machineLoad, machineMemory } from '../../harness/pressure.js';

afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); });

/** Each boot the batch attaches, handed over as it is attached. */
const onAttach = (each: (b: boots.Booted) => void): void => {
  const attach = boots.attachRepo;
  vi.spyOn(boots, 'attachRepo').mockImplementation(async (root, options) => {
    const b = await attach(root, options);
    if (b.ok) each(b.value);
    return b;
  });
};
/** Each attached boot's stop, with something done before the real one or after it. */
const aroundStop = (around: { readonly before?: (b: boots.Booted) => void; readonly after?: () => void }): void => {
  onAttach((b) => {
    const stop = b.stop.bind(b);
    vi.spyOn(b, 'stop').mockImplementation(async () => { around.before?.(b); await stop(); around.after?.(); });
  });
};
/** A scripted worker's end: its task done, and an empty report. */
const workerEnd = (b: Pick<boots.Booted, 'store'>, taskId: string) => { b.store.updateTask(taskId, { state: 'done' }); return ok(emptyReport()); };
/** No model, no worker pool, a store in memory. */
const SCRIPTED: Parameters<typeof briefyTogether>[1] = {
  timeoutMs: 60_000, tokenLimit: null,
  boot: { auth: scripted.NO_AUTH, workers: 'none', supervisor: [], ownCalls: 'off', db: ':memory:' },
  prepare: async (b) => { await Promise.resolve(undefined); return { ownCalls: false, pins: [], tests: 'off', effort: 'medium', mechanisms: mechanismsOf(b.tasks, {}), line: '' }; },
};
/** One task through a batch: its worker ends at once and its review is settled. */
const oneTask = async (): ReturnType<typeof briefyTogether> => {
  vi.spyOn(scripted, 'unattended').mockResolvedValue(undefined);
  vi.spyOn(scripted, 'runOne').mockImplementation(async (b, taskId) => { await Promise.resolve(undefined); return workerEnd(b, taskId); });
  vi.spyOn(door, 'settled').mockResolvedValue(true);
  return briefyTogether([{ repo: await tempRepo(), id: 'a', line: 'a' }], SCRIPTED);
};

it('files every task into one boot, overlaps workers, and includes the pending review before settling', async () => {
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(1000);
  const boot = vi.spyOn(boots, 'bootShared');
  const attached: boots.Booted[] = [];
  onAttach((b) => {
    const file = b.store.addTask.bind(b.store);
    vi.spyOn(b.store, 'addTask').mockImplementation((...args) => { vi.setSystemTime(2000); return file(...args); });
    vi.spyOn(b.tasks, 'setReviewMode'); attached.push(b);
  });
  vi.spyOn(scripted, 'unattended').mockResolvedValue(undefined);
  const ready = Promise.withResolvers<undefined>(), reviews = Promise.withResolvers<undefined>(), reviewing = Promise.withResolvers<undefined>();
  let running = 0, peak = 0, reviewCount = 0;
  vi.spyOn(scripted, 'runOne').mockImplementation(async (b, taskId) => {
    running += 1; peak = Math.max(peak, running);
    b.bus.emit({ type: 'task.started', taskId, workerId: taskId, adapter: 'scripted', cwd: b.folder, rulesHash: '', cardHash: '', reason: '', light: false });
    if (running === 2) ready.resolve(undefined);
    await ready.promise; running -= 1;
    return workerEnd(b, taskId);
  });
  vi.spyOn(door, 'settled').mockImplementation(async (b) => {
    reviewCount += 1; if (reviewCount === 2) reviewing.resolve(undefined);
    await reviews.promise;
    const attachment = attached.find((a) => a.store === b.store), row = taskRows(b.store)[0];
    if (attachment === undefined || row === undefined) throw new Error('missing review fixture');
    attachment.bus.emit({ type: 'task.reviewed', taskId: row.id, reviewTaskId: 'review', adapter: 'scripted', blockers: 0, blocking: 0, fixTaskId: '', findings: [] });
    return true;
  });
  const jobs = await Promise.all(['a', 'b'].map(async (id) => ({ repo: await tempRepo(), id, line: id })));
  const run = briefyTogether(jobs, SCRIPTED);
  let finished = false; void run.then(() => { finished = true; });
  await Promise.race([reviewing.promise, run.then(() => { throw new Error('batch ended before review'); })]);
  expect(finished).toBe(false); expect(peak).toBe(2);
  vi.setSystemTime(3000); reviews.resolve(undefined);
  const measured = await run;
  expect(measured.end).toMatchObject({ filedAt: 2000, endedAt: 3000 });
  expect(boot).toHaveBeenCalledTimes(1);
  expect(boot.mock.calls[0]?.[0]).toMatchObject({ load: machineLoad, memory: machineMemory });
  expect(attached.map((b) => vi.mocked(b.tasks.setReviewMode).mock.calls[0]?.[0])).toEqual(['on', 'on']);
  expect(experienceOf(measured.events, { ...measured.end, state: 'settled' }).peak).toBe(2);
  expect(measured.outcomes).toHaveLength(2); expect(scripted.unattended).toHaveBeenCalledTimes(2);
});

// The batch of 2026-11-22: a worker's processes outlived the deadline stop, the stop threw, and eight tasks' results
// were never written. Their checks had also run at once, outside the line the daemon keeps.
it('keeps the results when a stop cannot confirm its cleanup, and runs checks in the daemon\'s one line', async () => {
  const UNRESOLVED = 'Native leg cleanup remains unresolved; tracked processes are still present.';
  const own = vi.spyOn(lanes, 'ownCheckLane'), released = vi.spyOn(lanes, 'useCheckLane');
  aroundStop({ after: () => { throw new Error(UNRESOLVED); } });
  const measured = await oneTask();
  expect(measured.outcomes).toHaveLength(1);
  expect(measured.usageIssues.filter((issue) => issue.startsWith('cleanup unresolved'))).toEqual([`cleanup unresolved; later usage may be missing: ${UNRESOLVED}`]);
  expect(own).toHaveBeenCalledTimes(1);
  expect(released.mock.calls).toEqual([[]]);
});

it('grades a task that landed after it settled at the commit it landed as', async () => {
  const LANDED = 'a04ef4a6dc358058ce695aedd8c10a3daaa4b808';
  aroundStop({ before: (b) => { for (const row of taskRows(b.store)) b.store.updateTask(row.id, { landed: LANDED }); } });
  const measured = await oneTask();
  expect(measured.outcomes.map((o) => o.branch)).toEqual([LANDED]);
});
