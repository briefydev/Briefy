import { completedOwner } from './retry-fixture.js';
import type { Gh } from './gh.js';
// What a restart says of the rows it found: one can sit `queued` on a plan card that died with the daemon that raised
// it, and one can be filed before its folder has a repo.
import { fakeCompletion, fakeDone, fakeGoalDone } from './completion-fixture.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_CONFIG } from '../core/config.js';
import { createBus, type Stamped } from '../core/events.js';
import { approveGoal, finishAcceptedParts } from './accepted-goal-fixture.js';
import { taskIn, type Store, type TaskRow } from '../memory/store.js';
import { bootHarness, freshStore, filedTask as seedTask, markRemoved, NO_DOORS, recording } from './fixture.js';
import { err, ok, type Result } from '../core/result.js';
import { afterRestart, goOn, goOnEverywhere, pausedForUpdate, queueAfterRestart, writerFence } from './restart.js';
import { fileReviewTask } from './review-session.js';
import type { TaskRunner } from './tasks.js';
import * as restart from './restart.js';
import { spawn } from 'node:child_process';
import { THIS_FENCE } from '../workers/owned.js';
import { markOf, OWNER } from '../workers/owner-mark.js';
import { ended, onHost, signalPid } from '../workers/jail-fixture.js';
import { announce, oneRun, pausedOutcome } from './legs.js';
import { createPrWatch } from './pr-watch.js';
import { createCurator } from '../memory/curator.js';
import { emptyReport } from '../workers/report.js';
import { answering } from './task-fixture.js';
import * as baseSync from './base-sync.js';
import * as results from './results.js';
import { RESTARTED } from './ask.js';
import { BY_A_RESTART, BY_YOUR_STOP, daemonWent, FOR_AN_UPDATE } from '../core/words.js';
import { heldLine, queuedLine } from '../core/limits.js';
import { waitFor } from '../core/wait.js';
import type { Rank } from '../core/semaphore.js';
import { join } from 'node:path';
import { commitFiles, decoyGit, gitIn, tempDir, tempRepo, until } from '../workers/fixture.js';
import { uncommittedWork } from '../workers/worktree.js';
import { gitWritableOf } from '../workers/checkout-common.js';
import { adapterOf, capabilityNamed, checkpointEvent, mustBoot, NO_AUTH, runningRows, toolEvent, untilEvent } from '../evals/kit.js';
import { reportEvent, SCRIPTED, SCRIPTED_MACHINE, scriptedWorker } from '../evals/scripted.js';
import { type AdapterId, type Worker, type WorkerAdapter, type WorkerEvent } from '../workers/adapter.js';
import { takenUp } from '../workers/session-carry.js';
import { REOPENED, resumeControls } from './reopen.js';
import { AWAITING_FEEDBACK, keptOn } from './kept-session.js';
import { randomUUID } from 'node:crypto';
import { appendFileSync, existsSync, mkdirSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { attachRepo, bootShared, type Booted, type Shared } from './boot.js';
import type { BootOptions } from './booted.js';
import { createSwitcher, type Wanted } from './task-switch.js';
import { filePlanTasks } from './goal-planning.js';
import * as choices from './choices.js';
import { createReview } from './review.js';
import { backToGoal, resumeOn } from './goal-waits.js';
import { LEFT_BEHIND } from '../memory/short-jobs.js';
import type { StartTask } from '../tools/types.js';
import { EMPTY_USAGE } from '../providers/types.js';
import * as workerEnv from '../workers/env.js';
import * as branchDiff from './branch-diff.js';
import { openDb } from '../memory/db.js';
import { answerLease, answerRunner, answerStandins, withoutHostDoors } from './model-fixture.js';
import { forRepo } from '../memory/store-repo.js';
import { ownedTaskRun, ownsWork, taskOwnership } from './work-owner.js';
import { claimNativeAssignment, withTaskOwner } from '../memory/task-owner.js';
import { reservationIdentity, closedProducer, openCall } from './spend-reservation-fixture.js';
import { reserveDayTokens } from './spend.js';
import { BUDGET } from '../core/budgets.js';
import { heldByTheDay } from './park.js';
import { refusedLogin } from './login-refused.js';
import { daemonRound, seededRuns } from './restart-crash-fixture.js';
import { CRASH_PARTS, runsOf } from './restart-crash-part-fixture.js';
import { auditTasks, countsOf, preservedAfterBoot, snapshot } from './restart-proof-fixture.js';
import { cancellationSignal, createCancellation } from '../core/abort.js';

const REPO = '/repos/a';
const quotaPause = (): string => {
  const held = refusedLogin(err('selected route exhausted its quota'), true);
  if (held.ok) throw new Error('quota refusal did not pause');
  return held.error;
};

beforeEach(withoutHostDoors);
afterEach(() => { vi.restoreAllMocks(); });
// Scripted adapters need no application server port.
beforeEach(() => { vi.spyOn(workerEnv, 'freePort').mockResolvedValue(0); });

const filed = (store: Store, brief: string, patch: Partial<Pick<TaskRow, 'state' | 'base' | 'lastAction' | 'goalId' | 'reviewOf' | 'workerId' | 'worktree' | 'room' | 'adapter' | 'summary' | 'repo' | 'heldBy'>>): string => {
  const id = store.addTask(brief, 'implement');
  if (!id.ok) throw id.error;
  const metadata = { repo: REPO, base: 'abc123', ...patch };
  const done = patch.state === 'done' ? fakeDone(store, id.value, metadata) : store.updateTask(id.value, metadata);
  if (!done.ok) throw done.error;
  return id.value;
};

/** A done task with a branch, and the brief of a short review of it. */
const readmeReview = (store: Store): { readonly reviewed: string; readonly brief: string } => {
  const reviewed = filed(store, 'add a README', { state: 'done' });
  store.updateTask(reviewed, { branch: 'feature/readme' });
  return { reviewed, brief: 'Review it.\n\nThis is a short reviewer job. Read only the supplied evidence.' };
};
const rowOf = (store: Store, id: string): TaskRow => {
  const row = taskIn(store, id);
  if (row === undefined) throw new Error(`no row ${id}`);
  return row;
};

const restartUnchanged = (store: Store, bus: Parameters<typeof afterRestart>[1], id: string): void => {
  const before = store.task(id);
  afterRestart(store, bus, REPO, {});
  expect(store.task(id)).toEqual(before);
};

it.each(['done', 'failed', 'paused'])('keeps an invalid recorded state visible instead of announcing task.%s', async (ending) => {
  const path = join(await tempDir(), 'refused.sqlite');
  let store = freshStore(path);
  const id = filed(store, 'isolated fake work', { state: 'running' });
  store.close();
  const raw = openDb(path);
  raw.prepare('UPDATE tasks SET state = ? WHERE id = ?').run('future-state', id);
  raw.close();
  store = freshStore(path);
  const { bus, seen } = recording(store);
  const curator = createCurator(store, bus, REPO);
  const ingest = vi.spyOn(curator, 'ingest');
  const before = store.task(id);
  try {
    announce({ store, bus, curator, repo: REPO }, id, ending === 'done' ? ok(emptyReport()) : err(ending === 'paused' ? pausedOutcome('by you') : 'fake work failed'), 'fake-worker');
    expect(store.task(id)).toEqual(before);
    expect(seen.some((e) => e.type === `task.${ending}`)).toBe(false);
    expect(seen.some((e) => e.type === 'task.alert' && e.detail.includes('invalid recorded task state: future-state'))).toBe(true);
    expect(ingest).not.toHaveBeenCalled();
    const beforeBoot = seen.length;
    restartUnchanged(store, bus, id);
    expect(seen.slice(beforeBoot)).toMatchObject([
      { type: 'task.alert', taskId: id, kind: 'declared', detail: 'could not save work state: invalid recorded task state: future-state' },
      { type: 'task.alert', taskId: id, kind: 'no-start', detail: 'invalid recorded task state "future-state" — kept as recorded; work cannot start until it is repaired' },
    ]);
  } finally { ingest.mockRestore(); store.close(); }
});

it.each(['saved', 'refused'] as const)('attempts only the update pause for an unstarted base-less row (%s)', (save) => {
  const store = freshStore();
  const id = filed(store, 'keep isolated update work', { state: 'queued', base: '', workerId: null, summary: pausedOutcome(FOR_AN_UPDATE) });
  const before = rowOf(store, id);
  const { bus, seen } = recording(store);
  const write = vi.spyOn(store, 'writeRowEvent');
  if (save === 'refused') write.mockReturnValue(err(new Error('pause save refused')));
  try {
    afterRestart(store, bus, REPO, {});
    expect(write).toHaveBeenCalledTimes(1);
    expect(rowOf(store, id)).toMatchObject({ state: save === 'saved' ? 'paused' : 'queued', summary: before.summary, base: before.base, workerId: null });
    expect(seen.filter((e) => e.type === 'task.paused')).toHaveLength(save === 'saved' ? 1 : 0);
    const failures = seen.filter((e) => e.type === 'task.alert' && e.detail.includes('could not save work state'));
    expect(failures).toHaveLength(save === 'saved' ? 0 : 1);
    expect(seen.some((e) => e.type === 'task.alert' && e.detail.includes('ownership repaired'))).toBe(false);
    if (save === 'refused') expect(rowOf(store, id)).toEqual(before);
  } finally { store.close(); }
});

it.each(['done', 'failed', 'paused', 'dropped', 'merged'])('does not overwrite %s work or announce a late runner outcome', (state) => {
  const store = freshStore();
  const id = filed(store, 'fake work whose owner already settled it', { state: 'running' });
  expect((state === 'done' ? fakeDone(store, id, { summary: 'settled by another path' }) : store.updateTask(id, { state, summary: 'settled by another path' })).ok).toBe(true);
  const { bus, seen } = recording(store);
  const before = store.task(id);
  const context = { store, bus, curator: createCurator(store, bus, REPO), repo: REPO };
  const ingest = vi.spyOn(context.curator, 'ingest');
  try {
    for (const outcome of [err('late worker failure'), ok(emptyReport({ summary: 'late completion' })), err(pausedOutcome('late pause'))]) announce(context, id, outcome, 'old-worker');
    expect(store.task(id)).toEqual(before);
    expect(seen.filter((e) => e.type === 'task.failed' || e.type === 'task.done' || e.type === 'task.paused')).toEqual([]);
    expect(seen.filter((e) => e.type === 'task.alert' && e.detail.includes('could not save work state'))).toHaveLength(3);
    expect(ingest).not.toHaveBeenCalled();
  } finally { store.close(); }
});

it.each(['verifying', 'paused', 'done', 'failed', 'dropped', 'merged'])('does not begin a run after acquisition raced with a row moving to %s', async (state) => {
  const h = bootHarness();
  answerStandins();
  const lease = answerLease(async function* () { yield await Promise.resolve({ type: 'output', output: emptyReport() }); });
  const { runner, acquire, park } = answerRunner(h, lease);
  acquire.mockImplementation(() => {
    if (state === 'verifying') expect(h.store.updateTask('1', { state: 'running' }).ok).toBe(true);
    expect((state === 'done' ? fakeDone(h.store, '1', { summary: 'settled during acquisition' }) : h.store.updateTask('1', { state, summary: 'settled during acquisition' })).ok).toBe(true);
    return Promise.resolve(ok(lease));
  });
  try {
    const result = await runner.run('1', 'fake reader', 'investigate', { answer: true });
    expect(result.ok).toBe(false);
    expect(acquire).toHaveBeenCalledOnce();
    expect(park).toHaveBeenCalledWith(lease);
    expect(h.store.task('1')).toMatchObject({ ok: true, value: { state, summary: 'settled during acquisition' } });
    expect(h.seen.some((e) => e.type === 'task.started' || e.type === 'task.failed')).toBe(false);
  } finally { runner.stop(); await runner.whenIdle(); h.store.close(); }
});

it('keeps one independent primary runner across store views and leaves its live row alone during repair', async () => {
  const h = bootHarness(REPO);
  answerStandins();
  const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>();
  const signals: (AbortSignal | undefined)[] = [];
  const lease = answerLease(async function* () { signals.push(cancellationSignal()); entered.resolve(undefined); await release.promise; yield { type: 'output', output: emptyReport() }; });
  const first = answerRunner(h, lease);
  const second = answerRunner({ ...h, store: forRepo(h.store, REPO) }, lease);
  filed(h.store, 'one primary reader', { state: 'queued' });
  const goalScope = createCancellation();
  const pending = goalScope.enter(() => first.runner.run('1', 'one primary reader', 'investigate', { answer: true }));
  try {
    await Promise.race([entered.promise, pending.then((result) => { throw new Error(`primary runner ended before entering its worker: ${result.ok ? 'unexpected success' : result.error}`); })]);
    goalScope.stop();
    expect(signals).toEqual([undefined]);
    const before = h.store.task('1');
    expect(ownsWork(h.store, 'task', '1')).toBe(true);
    expect(taskOwnership(forRepo(h.store, REPO), rowOf(h.store, '1'), { asker: h.asker }).owners.map((owner) => owner.kind)).toEqual(['worker']);
    expect(await second.runner.run('1', 'duplicate reader', 'investigate', { answer: true })).toMatchObject({ ok: false });
    expect(second.acquire).not.toHaveBeenCalled();
    expect(afterRestart(h.store, h.bus, REPO, {}).cut).toEqual([]);
    expect(h.store.task('1')).toEqual(before);
    release.resolve(undefined);
    await pending;
    expect(ownsWork(h.store, 'task', '1')).toBe(false);
  } finally { release.resolve(undefined); first.runner.stop(); second.runner.stop(); await pending; await Promise.all([first.runner.whenIdle(), second.runner.whenIdle()]); h.store.close(); }
});
// Interruption faults share crashMergeRun's store, seed, cuts and reopen; no second restart system.
const crashInterruption = ({ store, path, cut, repo, kind }: { readonly store: Store; readonly path: string; readonly cut: number; readonly repo: string; readonly kind: 'task' | 'goal' }): { readonly id: string; readonly state: string; readonly outcome: 'awaiting' | 'failed'; readonly events: number } => {
  const raw = openDb(path);
  const paused = store.addGoal('fake resumable work');
  if (!paused.ok) throw paused.error;
  expect(store.updateGoal(paused.value, { state: 'running', repo }).ok).toBe(true);
  // The same four cuts cover interruption row/event commits as well as the PR transaction below.
  if (cut === 1) raw.exec("CREATE TRIGGER refuse_pause BEFORE INSERT ON events WHEN NEW.type = 'goal.dropped' BEGIN SELECT RAISE(ABORT, 'crash after row before event'); END");
  const pauseState = kind === 'task' ? 'awaiting' : 'failed';
  if (cut !== 0) {
    const saved = store.writeRowEvent(
      { kind: 'goal', id: paused.value, expectedState: 'running', patch: { state: pauseState, summary: 'fake blocker — /resume to carry on' } },
      { type: 'goal.dropped', goalId: paused.value, state: pauseState, reason: 'fake blocker — /resume to carry on', at: Date.now(), repo },
      () => { if (cut === 2) throw new Error('crash after commit before delivery'); },
    );
    expect(saved.ok).toBe(cut !== 1);
  }
  if (cut === 1) raw.exec('DROP TRIGGER refuse_pause');
  raw.close();
  return { id: paused.value, state: cut >= 2 ? pauseState : 'running', outcome: pauseState, events: Number(cut >= 2) };
};

// g288: seeded faults in the real PR merge transaction, reopened through the existing restart harness.
// All stores and work are this test's. Fault injection covers rollback/reopen, not host process kills.
type MergeKind = 'task' | 'goal';
const MERGE_SHA = 'a'.repeat(40), MERGE_URL = 'https://github.com/fixture/restarts/pull/7';
const mergedGh: Gh = (_repo, args) => {
  if (args[0] === 'repo') return Promise.resolve(ok(JSON.stringify({ nameWithOwner: 'fixture/restarts', url: 'https://github.com/fixture/restarts' })));
  const remote = args[0] === 'api' && args[1] === '--hostname';
  return Promise.resolve(ok(JSON.stringify(remote ? {
    number: 7, html_url: MERGE_URL, body: '', state: 'closed', merged_at: '2026-11-10T00:00:00Z', merge_commit_sha: 'c'.repeat(40),
    head: { ref: 'fake-work', sha: MERGE_SHA, repo: { full_name: 'fixture/restarts' } },
    base: { ref: 'main', sha: 'd'.repeat(40), repo: { full_name: 'fixture/restarts' } },
  } : { data: { repository: { pullRequest: { state: 'MERGED', headRefOid: MERGE_SHA } } } })));
};

const seedMergeWork = (store: Store, repo: string, kind: MergeKind): { readonly id: string; readonly children: readonly string[] } => {
  const work = kind === 'task' ? store.addTask('fake work', 'implement') : store.addGoal('fake planned work');
  if (!work.ok) throw work.error;
  const id = work.value;
  const initial = kind === 'task' ? store.updateTask(id, { state: 'running', repo, branch: 'fake-work', workerId: 'fake-worker' }) : store.updateGoal(id, { state: 'running', repo, branch: 'fake-work' });
  expect(initial.ok).toBe(true);
  expect(store.keepPr(id, { repo, number: 7, url: MERGE_URL, branch: 'fake-work', base: 'main', pushed: MERGE_SHA, state: 'open' }).ok).toBe(true);
  // A goal's children are its accepted parts, approved through the real door.
  const children = kind === 'goal' ? approveGoal({ store, bus: createBus() }, id, ['fake carried work a', 'fake carried work b']) : [];
  for (const child of children) expect(fakeDone(store, child, { branch: `child-${child}`, repo }).ok).toBe(true);
  expect((kind === 'task' ? fakeDone(store, id) : fakeGoalDone(store, id, 'checked fake planned work')).ok).toBe(true);
  return { id, children };
};
const mergeRows = (store: Store, kind: MergeKind, id: string, children: readonly string[]): void => {
  expect(kind === 'task' ? store.task(id) : store.goal(id)).toMatchObject({ value: { state: 'merged' } });
  for (const child of children) expect(store.task(child)).toMatchObject({ value: { state: 'merged' } });
};
const mergeOutcome = ({ committed }: { readonly committed: boolean }, kind: MergeKind, children: number) => ({
  work: committed ? 'merged' : 'done', pr: committed ? 'merged' : 'open', child: committed ? 'merged' : 'done',
  events: committed ? 1 : 0, rows: committed ? children + Number(kind === 'task') : 0,
  recovered: committed ? 0 : 1,
});
const crashMergeRun = async ({ path, cut, kind }: { readonly path: string; readonly cut: number; readonly kind: MergeKind }): Promise<void> => {
  const repo = `${path}-fake-repo`;
  let store = freshStore(path);
  const { id, children } = seedMergeWork(store, repo, kind);
  const raw = openDb(path);
  raw.prepare('INSERT INTO tasks (id, at, updated_at, brief, state, repo) VALUES (?, 1, 1, ?, ?, ?)').run('bad', 'unknown work', 'future-state', repo);
  raw.prepare('INSERT INTO goals (id, at, updated_at, line, state, repo) VALUES (?, 1, 1, ?, ?, ?)').run('g-bad', 'unknown planned work', 'future-goal', repo);
  raw.prepare('INSERT INTO prs (work_id, repo, state) VALUES (?, ?, ?)').run('bad', repo, 'future-pr');
  raw.close();
  const pause = crashInterruption({ store, path, cut, repo, kind });
  const { bus, seen } = recording(store);
  const write = store.writeRowEvent.bind(store);
  const interrupted = vi.spyOn(store, 'writeRowEvent').mockImplementation((row, event, publish) => {
    if (row.patch.state !== 'merged') return write(row, event, publish);
    const isPr = row.kind === 'pr';
    if (isPr && cut === 0) throw new Error('injected crash before PR write');
    const saved = write(row, event, publish);
    if (isPr && cut === 1) throw new Error('injected crash after PR row/event');
    if (row.id === id && !isPr && cut === 2) throw new Error('injected crash after work row/event');
    return saved;
  });
  const notifications: string[] = [];
  store.onRow((_key, row, patch) => { if (row !== null && patch.state !== undefined) notifications.push(row.state); });
  const deps = {
    store, bus, cwd: repo, repo, asker: answering('not now').asker, curator: createCurator(store, bus, repo),
    start: () => { throw new Error('merged fake work must not start a worker'); }, auto: () => false, everyMs: 3_600_000,
    gh: mergedGh,
  };
  const watch = createPrWatch(deps);
  const outcome = mergeOutcome({ committed: cut === 3 }, kind, children.length);
  const merged = (events: readonly Stamped[]): readonly Stamped[] => events.filter((e) => e.type === 'task.merged' || e.type === 'goal.merged');
  try {
    await watch.tick();
    expect(kind === 'task' ? store.task(id) : store.goal(id)).toMatchObject({ ok: true, value: { state: outcome.work } });
    expect(store.prOf(id)).toMatchObject({ ok: true, value: { state: outcome.pr } });
    expect(merged(seen)).toHaveLength(outcome.events);
    for (const child of children) expect(store.task(child)).toMatchObject({ value: { state: outcome.child } });
    // GitHub status metadata may publish a running row; an uncommitted merged row must never reach a listener.
    expect(notifications.filter((state) => state === 'merged')).toHaveLength(outcome.rows);
  } finally { await watch.stop(); interrupted.mockRestore(); store.close(); }
  store = freshStore(path);
  try {
    const boot = recording(store);
    const unknown = [store.task('bad'), store.goal('g-bad'), store.prOf('bad')];
    afterRestart(store, boot.bus, repo, {});
    const first = store.tasks();
    afterRestart(store, boot.bus, repo, {});
    expect(store.tasks()).toEqual(first);
    expect(store.task('bad')).toMatchObject({ ok: true, value: { state: 'future-state' } });
    expect([store.task('bad'), store.goal('g-bad'), store.prOf('bad')]).toEqual(unknown);
    const diagnostics = [
      ...['task state: future-state', 'goal state: future-goal', 'pr state: future-pr'].map((state) =>
        ({ type: 'task.alert', kind: 'declared', detail: `could not save work state: invalid recorded ${state}` })),
      { type: 'task.alert', kind: 'no-start', detail: 'invalid recorded task state "future-state" — kept as recorded; work cannot start until it is repaired' },
    ];
    expect(boot.seen.filter((event) => event.type === 'task.alert' && event.detail.includes('invalid recorded'))).toMatchObject([...diagnostics, ...diagnostics]);
    expect(store.prOf(id)).toMatchObject({ ok: true, value: { state: outcome.pr } });
    expect(merged(boot.seen)).toEqual([]);
    const resumed = createPrWatch({ ...deps, store, bus: boot.bus, curator: createCurator(store, boot.bus, repo) });
    try {
      await resumed.tick();
      await resumed.tick();
      expect(store.prOf(id)).toMatchObject({ value: { state: 'merged' } });
      mergeRows(store, kind, id, children);
      const durable = store.recent(['task.merged', 'goal.merged'], 10);
      expect(durable.ok ? durable.value : []).toHaveLength(1);
      expect(merged(boot.seen)).toHaveLength(outcome.recovered);
    } finally { await resumed.stop(); }
    const persisted = store.recent(['goal.dropped'], 10, repo);
    if (!persisted.ok) throw persisted.error;
    expect(persisted.value).toHaveLength(pause.events);
    expect(store.goal(pause.id)).toMatchObject({ ok: true, value: { state: pause.state } });
    for (const event of persisted.value) expect(event).toMatchObject({ goalId: pause.id, state: pause.outcome });
  } finally { store.close(); }
};

const cutCompletion = (store: Store, path: string, id: string, cut: number): void => {
  const report = emptyReport({ summary: 'fake primary claim' });
  const raw = openDb(path);
  const save = cut === 0 ? vi.spyOn(store, 'keepReceipt').mockReturnValue(err(new Error('injected receipt crash'))) : null;
  try {
    let completion;
    try { completion = fakeCompletion(store, id, report, { id: 'fake-worker' }); } catch (error) { if (cut !== 0) throw error; }
    if (completion !== undefined) {
      if (cut === 2) raw.exec("CREATE TRIGGER completion_cut BEFORE INSERT ON events WHEN NEW.type = 'task.done' BEGIN SELECT RAISE(FAIL, 'injected event crash'); END");
      const saved = store.writeRowEvent({ kind: 'task', id, expectedState: cut === 1 ? 'queued' : 'running', patch: { state: 'done', report: JSON.stringify(report), summary: report.summary } }, { type: 'task.done', taskId: id, summary: report.summary, confidence: report.confidence, workerId: 'fake-worker', completion, kept: { facts: 0, decisions: 0 }, branch: '', firstDone: false, reviewOf: null, repo: REPO, at: 1 }, () => undefined);
      expect(saved.ok).toBe(cut === 3);
      if (cut === 2) raw.exec('DROP TRIGGER completion_cut');
    }
  } finally { save?.mockRestore(); raw.close(); }
};

const repairCompletionBoot = (store: Store, path: string, id: string, cut: number): ReturnType<typeof recording> => {
  const { bus, seen } = recording(store);
  const raw = openDb(path);
  if (cut === 1) raw.exec("CREATE TRIGGER refuse_boot BEFORE INSERT ON events WHEN NEW.type = 'task.paused' BEGIN SELECT RAISE(ABORT, 'boot save failed'); END");
  const delivery = cut === 2 ? vi.spyOn(bus, 'inject').mockImplementation(() => { throw new Error('crash after boot commit before delivery'); }) : null;
  try {
    const found = afterRestart(store, bus, REPO, {});
    if (cut === 1) {
      expect(found.cut).toEqual([]);
      expect(store.task(id)).toMatchObject({ value: { state: 'running' } });
      expect(seen.some((e) => e.type === 'task.paused')).toBe(false);
      const resume = vi.fn(() => Promise.resolve());
      goOn(found, { store, bus, resume, updated: [] });
      expect(resume).not.toHaveBeenCalled();
    }
  } finally {
    if (cut === 1) raw.exec('DROP TRIGGER refuse_boot');
    raw.close(); delivery?.mockRestore();
  }
  return { bus, seen };
};

// The same restart matrix also cuts completion at receipt, stale-row, event and committed boundaries.
const crashCompletionRun = (path: string, cut: number): void => {
  let store = freshStore(path);
  const id = filed(store, 'fake completion request', { state: 'running', workerId: 'fake-worker', repo: REPO });
  const held = ['work paused by its owner', 'Review it.\n\nThis is a short reviewer job. Read only the supplied evidence.'].map((brief) => filed(store, brief, { state: 'paused', summary: 'paused by you; /resume to continue', heldBy: 'user', repo: REPO }));
  const ownerPause = held.map((taskId) => store.task(taskId));
  const orphan = filed(store, 'fake ownerless blocked request', { state: 'blocked', repo: REPO });
  const beforeOrphan = rowOf(store, orphan);
  cutCompletion(store, path, id, cut);
  store.close();
  store = freshStore(path);
  try {
    const { bus } = repairCompletionBoot(store, path, id, cut);
    afterRestart(store, bus, REPO, {});
    expect(held.map((taskId) => store.task(taskId))).toEqual(ownerPause);
    const repaired = rowOf(store, orphan);
    expect(taskOwnership(store, repaired).owners).toHaveLength(1);
    expect(repaired).toEqual({ ...beforeOrphan, lastAction: repaired.lastAction, updatedAt: repaired.updatedAt });
    expect(repaired.lastAction).toContain(`/resume ${orphan}`);
    const repairs = store.events(orphan, 10, ['task.alert']);
    if (!repairs.ok) throw repairs.error;
    expect(repairs.value).toHaveLength(1);
    const news = repairs.value[0];
    if (news?.type !== 'task.alert') throw new Error('missing ownership repair event');
    expect(news.detail).toContain('ownership repaired');
    const row = rowOf(store, id), events = store.events(id, 10, ['task.done']);
    if (!events.ok) throw events.error;
    expect(events.value).toHaveLength(Number(cut === 3));
    if (cut === 3) {
      expect(row.state).toBe('done');
      const event = events.value[0];
      if (event?.type !== 'task.done' || event.completion === undefined) throw new Error('done without durable evidence');
      expect(store.findReceipt(event.completion.receipt)).toMatchObject({ ok: true, value: { name: 'task-completion' } });
    } else {
      // Restart replaces the dead worker with exactly one named waiting owner.
      const ownership = taskOwnership(store, row);
      expect(ownership.status).toBe('owned');
      expect(ownership.owners.map((owner) => owner.kind)).toEqual(['blocker']);
      expect(store.events(id, 10, ['task.paused'])).toMatchObject({ ok: true, value: [expect.objectContaining({ type: 'task.paused', taskId: id })] });
    }
    restartUnchanged(store, bus, id);
  } finally { store.close(); }
};

it('survives a transaction crash and restart at every boundary, of a task and of a goal, without false outcomes or lost recorded states', async () => {
  const root = await tempDir();
  const sync = vi.spyOn(baseSync, 'syncBase').mockResolvedValue('');
  const ancestry = vi.spyOn(results, 'git').mockImplementation((_repo, args) => {
    if (args[0] === 'remote') return Promise.resolve(ok('https://github.com/fixture/restarts.git'));
    if (args[0] === 'rev-parse') return Promise.resolve(ok(args.includes('--abbrev-ref') ? 'main' : MERGE_SHA));
    return Promise.resolve(ok(''));
  });
  try {
    for (const cut of [0, 1, 2, 3]) {
      for (const kind of ['task', 'goal'] as const) {
        await crashMergeRun({ path: join(root, `run-${kind}-${String(cut)}.sqlite`), cut, kind });
        crashCompletionRun(join(root, `completion-${kind}-${String(cut)}.sqlite`), cut);
      }
    }
  } finally { sync.mockRestore(); ancestry.mockRestore(); }
});

it.each([
  { kind: 'task', redo: false }, { kind: 'task', redo: true },
  { kind: 'goal', redo: false }, { kind: 'goal', redo: true },
] as const)('detects lost committed $kind state even when completed again (redo=$redo)', async ({ kind, redo }) => {
  const path = join(await tempDir(), 'committed.sqlite'), store = freshStore(path);
  // Keep the reused receipt identical, so only the lost state or replayed completion exposes the bug.
  vi.spyOn(Date, 'now').mockReturnValue(1_000);
  const created = kind === 'task' ? store.addTask('recorded fake work', 'implement') : store.addGoal('recorded fake work');
  if (!created.ok) throw created.error;
  const id = created.value;
  const settle = (): void => {
    expect((kind === 'task' ? fakeDone(store, id) : fakeGoalDone(store, id, 'recorded outcome')).ok).toBe(true);
  };
  try {
    if (kind === 'goal') {
      expect(store.updateGoal(id, { state: 'running' }).ok).toBe(true);
      approveGoal({ store, bus: createBus() }, id, ['recorded fake work']);
      finishAcceptedParts(store, id);
    }
    settle();
    const before = snapshot(path), unchanged = countsOf();
    preservedAfterBoot(before, before, unchanged);
    expect(unchanged).toMatchObject({ lostRecordedStates: 0, completionEvidenceViolations: 0 });
    expect((kind === 'task' ? store.updateTask(id, { state: 'queued' }) : store.updateGoal(id, { state: 'running' })).ok).toBe(true);
    if (redo) settle();
    const counts = countsOf();
    preservedAfterBoot(before, snapshot(path), counts);
    expect(counts.lostRecordedStates).toBeGreaterThan(0);
    // One check per terminal row: the work itself, and for a goal also its finished accepted part.
    expect(counts.terminalStateChecks).toBe(kind === 'goal' ? 2 : 1);
    expect(counts.completionEvidenceViolations).toBe(Number(redo));
  } finally { store.close(); }
});

it('permits a terminal checkout pointer to clear only after the checkout is gone', async () => {
  const root = await tempDir(), path = join(root, 'reclaimed.sqlite'), checkout = join(root, 'checkout');
  mkdirSync(checkout);
  const store = freshStore(path);
  try {
    const id = filed(store, 'finished fake work', { state: 'done', worktree: checkout });
    const before = snapshot(path);
    expect(store.updateTask(id, { worktree: '' }).ok).toBe(true);
    const lost = countsOf();
    preservedAfterBoot(before, snapshot(path), lost);
    expect(lost.lostRecordedStates).toBeGreaterThan(0);
    rmSync(checkout, { recursive: true });
    const reclaimed = countsOf();
    preservedAfterBoot(before, snapshot(path), reclaimed);
    expect(reclaimed).toMatchObject({ terminalStateChecks: 1, lostRecordedStates: 0, completionEvidenceViolations: 0 });
  } finally { store.close(); }
});

it('permits a terminal change count to be read only where none was read before the kill', async () => {
  const path = join(await tempDir(), 'counted.sqlite'), store = freshStore(path);
  try {
    const id = filed(store, 'finished fake work', { state: 'done' });
    const uncounted = snapshot(path);
    expect(store.updateTask(id, { change: { added: 0, removed: 0, files: 0 } }).ok).toBe(true);
    const first = countsOf();
    preservedAfterBoot(uncounted, snapshot(path), first);
    expect(first).toMatchObject({ terminalStateChecks: 1, lostRecordedStates: 0, completionEvidenceViolations: 0 });
    const counted = snapshot(path);
    expect(store.updateTask(id, { change: { added: 2, removed: 1, files: 1 } }).ok).toBe(true);
    const changed = countsOf();
    preservedAfterBoot(counted, snapshot(path), changed);
    expect(changed.lostRecordedStates).toBe(3);
  } finally { store.close(); }
});

onHost('names the step a daemon is stuck in, and what each step before it took, when its handshake times out', async () => {
  const root = await tempDir();
  await expect(daemonRound('kill', { path: join(root, 'held.sqlite'), home: root, held: 'seed' }, 'goal-uncommitted', 1))
    .rejects.toThrow(/handshake timed out in step seed \d+ ms; before it: start \d+ ms, repo \d+ ms, boot \d+ ms\n/u);
});

it('kills a daemon twice at each of the 11 points by name, and over the seeded hundred where asked for all', () => {
  const points = [
    'running', 'verifying', 'task-receipt', 'task-uncommitted', 'task-committed', 'goal-receipt', 'goal-uncommitted', 'goal-committed',
    'pr-uncommitted', 'pr-committed', 'shutdown',
  ];
  expect(CRASH_PARTS.map((part) => runsOf(part, '').map((run) => run.cut))).toEqual([points, points]);
  const whole = CRASH_PARTS.flatMap((part) => runsOf(part, 'all'));
  expect(whole).toEqual(seededRuns());
  expect(whole).toHaveLength(100);
  expect(points.every((point) => whole.filter((run) => run.cut === point).length >= 9)).toBe(true);
  expect(() => runsOf(1, 'full')).toThrow('BRIEFY_RESTARTS');
  expect(readdirSync(import.meta.dirname).filter((f) => /^restart-daemon-.*\.test\.ts$/u.test(f)).sort()).toEqual(CRASH_PARTS.map((part) => `restart-daemon-${String(part)}.test.ts`));
});

/** Keep the daemon's choices through all boots without reading or writing a developer's config. */
const keepChoices = (): void => {
  vi.spyOn(choices, 'choices').mockResolvedValue({ ...choices.liveConfig(DEFAULT_CONFIG, () => Promise.resolve()), saved: { policy: 'balanced', pin: '' } });
};

/** Nothing of an earlier life in any checkout, and the daemon's choices kept: what a boot-twice case stands on. */
const quietBoots = (): void => {
  vi.spyOn(THIS_FENCE, 'table').mockResolvedValue(ok([]));
  vi.spyOn(restart, 'writerFence').mockResolvedValue(null);
  keepChoices();
};

const alerts = (seen: readonly Stamped[]): readonly string[] => seen.flatMap((e) => (e.type === 'task.alert' || e.type === 'task.failed' || e.type === 'task.paused' ? [`${e.type}:${e.taskId}`] : []));

/** The pause as it was announced: the two halves every surface builds its sentence from. */
const pauseOf = (seen: readonly Stamped[], taskId: string): { readonly why: string; readonly lift: string } | undefined =>
  seen.flatMap((e) => (e.type === 'task.paused' && e.taskId === taskId ? [{ why: e.why, lift: e.lift }] : [])).at(0);

describe('task assignments across daemon boots (S243)', () => {
  it.each(['default', 'supplied'] as const)('starts scripted work without consulting the host’s door block (%s)', async (block) => {
    vi.spyOn(workerEnv, 'lookDoors').mockImplementation(() => { throw new Error('the host’s door block is unavailable'); });
    const look = vi.fn(() => null);
    const adapter = adapterOf(() => async function* () { yield await Promise.resolve(reportEvent('scripted work finished')); });
    const b = await mustBoot({ cwd: await tempRepo(), db: ':memory:', adapters: [adapter], auth: NO_AUTH, preferred: null, workers: 'cold', ...(block === 'supplied' ? { doors: { look, full: () => null } } : {}) });
    try {
      if (b.runner === null) throw new Error('this boot has no runner');
      const result = await b.runner.run('1', 'inspect the code', 'investigate');
      expect(result.ok ? result.value.summary : result.error).toBe('scripted work finished');
      if (block === 'supplied') expect(look).toHaveBeenCalledTimes(1);
    } finally { await b.stop(); }
  });

  // #2526/#2536/#2551/#2559 (2026-10-28): a live switch promised the next call on astra, but the update's
  // restart started them on sol again. A call already in flight can still report the model it ran on.
  it('resumes after a restart on the live-switched model, with the builder’s model on its row even when the previous call finished on the old model', async () => {
    const cwd = await tempRepo(), db = join(await tempDir(), 'live-switch.db');
    const original = 'gpt-6.1-sol', switched = 'gpt-6-astra';
    vi.spyOn(THIS_FENCE, 'table').mockResolvedValue(ok([]));
    vi.spyOn(restart, 'writerFence').mockResolvedValue(null);
    const config = choices.liveConfig(DEFAULT_CONFIG, () => Promise.resolve());
    vi.spyOn(choices, 'choices').mockResolvedValue({ ...config, saved: { policy: 'balanced', pin: '' } });
    let finishCall = (): void => undefined;
    const inFlight = new Promise<void>((resolve) => { finishCall = resolve; });
    let called = (): void => undefined;
    const calling = new Promise<void>((resolve) => { called = resolve; });
    let resumeReady = (): void => undefined, pauseResumed = (): void => undefined;
    const readyToResume = new Promise<void>((resolve) => { resumeReady = resolve; });
    const starts: (string | null | undefined)[] = [];
    const models: (string | undefined)[] = [], retargeted: string[] = [];
    let firstCall = true;
    const scripted = adapterOf((o) => async function* () {
      if (firstCall) { firstCall = false; called(); await inFlight; }
      else { await readyToResume; pauseResumed(); }
      yield { type: 'usage', usage: EMPTY_USAGE, contextTokens: 1, costUsd: 0, window: null, model: o.model ?? null };
      yield checkpointEvent('inspect the routing code', [], ['finish the investigation']);
    }, capabilityNamed('codex-native', 'plan', [original, switched]));
    const adapter = { ...scripted, spawn: (o: Parameters<typeof scripted.spawn>[0]) => {
      o.bus.subscribe((e) => {
        if (e.type === 'task.started' && e.workerId === o.workerId) { starts.push(e.model); models.push(o.model); }
      });
      return { ...scripted.spawn(o), retarget: (model: string) => { retargeted.push(model); return Promise.resolve(ok(model)); } };
    } };
    const boot = () => mustBoot({ cwd, db, auth: NO_AUTH, preferred: null, adapters: [adapter], workers: 'cold' });
    const first = await boot();
    try {
      await first.front.chooseRole('worker', `codex-native:${original}`);
      if (first.runner === null) throw new Error('the first boot has no runner');
      const running = first.runner.run('1', 'inspect the routing code', 'investigate');
      await calling;
      const moved = await first.front.run(`/switch 1 codex-native:${switched}`);
      expect(moved.ok ? moved.value.text : moved.error).toContain('from its next call — the same session, nothing redone');
      expect(retargeted).toEqual([switched]);
      expect(rowOf(first.store, '1')).toMatchObject({ adapter: 'codex-native', model: switched });
      expect(first.tasks.pause('1', FOR_AN_UPDATE).ok).toBe(true);
      finishCall();
      expect(await running).toEqual(err(pausedOutcome(FOR_AN_UPDATE)));
    } finally {
      finishCall();
      await first.stop();
    }

    const second = await boot();
    try {
      // An update-held task resumes automatically at boot. Let its first call checkpoint once the boot is back.
      pauseResumed = () => { second.tasks.pause('1'); };
      const paused = untilEvent(second, (e) => e.type === 'task.paused' && e.taskId === '1');
      resumeReady();
      await paused;
      expect.soft(starts, 'a live switch followed by restart and resume starts on the switched model').toEqual([original, switched]);
      expect.soft(models, 'the resumed builder is spawned with the switched model').toEqual([original, switched]);
      expect.soft(rowOf(second.store, '1'), 'the resumed builder’s model is the model on the task row').toMatchObject({ state: 'paused', adapter: 'codex-native', model: switched });
    } finally { resumeReady(); await second.stop(); }
  });

  it('starts pinned, switched and resumed work on its saved CLI and model, consumes switches and cleans up only the task that ends', async () => {
    // Scripted adapters start no worker processes; the real process fence is exercised by onHost below.
    vi.spyOn(THIS_FENCE, 'table').mockResolvedValue(ok([]));
    const cwd = await tempRepo();
    const db = join(await tempDir(), 'restart.db');
    const premium = 'gpt-5.5', standard = 'gpt-5.4', codex = 'gpt-6.1-sol';
    keepChoices();
    // Nothing of an earlier life runs in a checkout here: the machine's process table is the fence's own case (onHost,
    // below), and a jail refuses `ps`, which paused the third boot's resume into the checkout the second one left.
    vi.spyOn(restart, 'writerFence').mockResolvedValue(null);
    const tuned: { readonly worker: string; readonly effort: string | null }[] = [];
    const adapter = (id: AdapterId, models: readonly string[]) => {
      const scripted = adapterOf(() => async function* () {
        yield await Promise.resolve(checkpointEvent('finish the investigation', [], ['inspect the remaining code']));
      }, capabilityNamed(id, 'plan', models));
      return { ...scripted, spawn: (o: Parameters<typeof scripted.spawn>[0]) => ({ ...scripted.spawn(o), tune: ({ effort }: { readonly effort: string | null }) => { tuned.push({ worker: o.workerId, effort }); return Promise.resolve(); } }) };
    };
    const adapters = [adapter('codex-native', [codex]), adapter('codex', [premium, standard])];
    const started: { readonly id: string; readonly adapter: string; readonly model: string | null }[] = [];
    const reasons = new Map<string, string>();
    // The third boot resumes #2 in the checkout the second held. This host's fence reads `ps`, which the jail refuses,
    // so the resume paused and #2 never started there (g185's check): the fence is the next describe's subject, not this one's.
    const fence = { ...THIS_FENCE, table: () => Promise.resolve(ok([])) };
    const boot = async (): Promise<Booted> => {
      const b = await mustBoot({ cwd, db, adapters, auth: NO_AUTH, preferred: null, workers: 'cold', fence, dial: 'auto-edits' });
      if (b.runner === null) throw new Error('the restart boot has no runner');
      await b.tasks.setReviewMode('off');
      b.bus.subscribe((e) => {
        if (e.type !== 'task.started') return;
        started.push({ id: e.taskId, adapter: e.adapter, model: e.model ?? null });
        reasons.set(e.taskId, e.reason);
        b.tasks.pause(e.taskId);
      });
      return b;
    };
    const first = await boot();
    try {
      expect(first.tasks.pin('repo', 'codex-native').ok).toBe(true);
      for (const id of ['1', '2', '3', '5', '6']) {
        first.store.ensureTask(id, 'inspect the routing code', 'investigate');
        first.store.updateTask(id, { state: 'running', workerId: `old-${id}`, adapter: 'codex-native', model: codex });
      }
      first.store.updateTask('3', { adapter: 'codex', model: standard });
      expect(first.tasks.pin('1', `codex:${premium}`).ok).toBe(true);
      expect(first.tasks.pin('2', 'codex-native').ok).toBe(true);
      expect(first.tasks.pin('5', `codex:${standard}`).ok).toBe(true);
      expect(first.tasks.pin('missing', 'codex')).toEqual(err('no task #missing'));
      expect(first.tasks.pin('1', 'unknown-cli')).toEqual(err('no such adapter: unknown-cli'));
      expect(first.tasks.pin('1', 'codex:missing')).toEqual(err('no such model on codex: missing'));
      const refusedSwitch = await first.tasks.switch('2', { adapter: 'codex', model: 'missing' });
      expect(!refusedSwitch.ok && refusedSwitch.error).toContain('has no model missing');
      const saves = vi.spyOn(first.store, 'updateTask');
      saves.mockReturnValueOnce(err(new Error('disk is full')));
      expect(first.tasks.pin('1', `codex:${standard}`)).toEqual(err("task #1's pin could not be saved: disk is full"));
      saves.mockReturnValueOnce(err(new Error('disk is full')));
      expect(first.tasks.pin('5', '')).toEqual(err("task #5's pin could not be saved: disk is full"));
      expect(first.tasks.pins()).toEqual({ repo: 'codex-native', '1': `codex:${premium}`, '2': `codex-native:${codex}`, '5': `codex:${standard}` });
      const lease = { adapter: 'codex-native' as const, model: codex, worker: { id: 'old-2' } };
      const moved: string[] = [], switches = new Map<string, Wanted>();
      const liveLease = { adapter: 'codex' as const, model: standard, worker: { id: 'old-5', retarget: (model: string) => { moved.push(model); return Promise.resolve(ok(model)); } } };
      const switcher = createSwitcher({
        store: first.store, bus: first.bus, active: new Map<string, { readonly adapter: AdapterId; readonly model: string; readonly worker: Pick<Worker, 'id' | 'retarget'> }>([['2', lease], ['5', liveLease], ['6', lease]]), switches, told: new Map(),
        interrupt: () => ok('moves at its checkpoint'), board: (id, patch) => { first.store.updateTask(id, patch); },
      });
      expect((await switcher.switch('2', { adapter: 'codex', model: premium, effort: 'xhigh' })).ok).toBe(true);
      expect((await switcher.switch('6', { adapter: 'codex', model: standard })).ok).toBe(true);
      saves.mockReturnValueOnce(err(new Error('disk is full')));
      expect(await switcher.switch('2', { adapter: 'codex', model: standard, effort: 'low' })).toEqual(err("task #2's switch could not be saved: disk is full"));
      expect(rowOf(first.store, '2')).toMatchObject({ switchAdapter: 'codex', switchModel: premium, effort: 'xhigh' });
      expect(switches.get('2')).toEqual({ adapter: 'codex', model: premium });
      expect(switcher.held({ taskId: '2', lease, effort: '' }).effort).toBe('xhigh');
      expect((await switcher.switch('5', { adapter: 'codex-native', model: codex })).ok).toBe(true);
      expect((await switcher.switch('5', { adapter: 'codex', model: premium })).ok).toBe(true);
      expect(moved).toEqual([premium]);
      expect(switches.has('5')).toBe(false);
      expect(rowOf(first.store, '5')).toMatchObject({ adapter: 'codex', model: premium, taskPin: `codex:${premium}`, switchAdapter: '', switchModel: '' });
      expect(rowOf(first.store, '6')).toMatchObject({ switchAdapter: 'codex', switchModel: standard });
      const planned = filePlanTasks({ store: first.store, bus: first.bus, pin: first.tasks.pin }, null, {
        tasks: [{ line: 'inspect the planned code', mode: 'investigate', depends_on: [], adapter: `codex:${standard}` }],
      });
      expect(planned.ok && planned.value).toEqual(['7']);
      expect(first.store.updateTask('2', { state: 'failed' }).ok).toBe(true);
      expect(first.store.updateTask('6', { state: 'queued' }).ok).toBe(true);
      expect(first.store.updateTask('6', { state: 'blocked' }).ok).toBe(true);
      expect(first.store.updateTask('7', { state: 'blocked' }).ok).toBe(true);
    } finally { await first.stop(); }

    const second = await boot();
    try {
      expect(second.tasks.pins()).toEqual({ repo: 'codex-native', '1': `codex:${premium}`, '2': `codex-native:${codex}`, '5': `codex:${premium}`, '7': `codex:${standard}` });
      const listed = await second.front.run('/pin');
      expect(listed.ok && listed.value.text).toContain(`1 → codex:${premium}`);
      expect(rowOf(second.store, '2')).toMatchObject({ switchAdapter: 'codex', switchModel: premium, effort: 'xhigh' });
      expect(second.tasks.pin('7', `codex:${standard}`).ok).toBe(true);
      await second.front.chooseRole('worker', `codex-native:${codex}`);
      // The restart carries its cut work (#1, #3) on by itself (`restart.ts goOn`), each run on its recorded CLI and
      // model; #2 had failed before it, and is resumed by hand.
      await vi.waitFor(() => { expect(['1', '3'].map((id) => rowOf(second.store, id).summary)).toEqual([pausedOutcome('by you'), pausedOutcome('by you')]); }, 10_000);
      expect(await second.runner?.resume('2')).toEqual(err(pausedOutcome('by you')));
      const on = new Map(started.map((s) => [s.id, s]));
      expect(['1', '2', '3'].map((id) => on.get(id))).toEqual([
        { id: '1', adapter: 'codex', model: premium },
        { id: '2', adapter: 'codex', model: premium },
        { id: '3', adapter: 'codex', model: standard },
      ]);
      expect(reasons.get('3')).toContain('resumed on its recorded CLI and model');
      const switched = rowOf(second.store, '2');
      expect(switched).toMatchObject({ state: 'paused', adapter: 'codex', model: premium, switchAdapter: '', switchModel: '', taskPin: `codex:${premium}` });
      expect(tuned.filter((t) => t.worker === switched.workerId).map((t) => t.effort)).toEqual(['xhigh']);
      expect(second.tasks.pin('5', '').ok).toBe(true);
      expect(second.store.updateTask('1', { state: 'queued' }).ok).toBe(true);
      expect(second.store.updateTask('1', { state: 'running' }).ok).toBe(true);
      expect(fakeDone(second.store, '1').ok).toBe(true);
      expect(second.tasks.pins()).toEqual({ repo: 'codex-native', '2': `codex:${premium}`, '7': `codex:${standard}` });
      expect(rowOf(second.store, '6')).toMatchObject({ switchAdapter: 'codex', switchModel: standard });
      expect(second.store.updateTask('6', { state: 'queued' }).ok).toBe(true);
      expect(second.store.updateTask('6', { state: 'running' }).ok).toBe(true);
      expect(fakeDone(second.store, '6').ok).toBe(true);
      expect(rowOf(second.store, '6')).toMatchObject({ switchAdapter: '', switchModel: '' });
      second.store.ensureTask('8', 'inspect new code', 'investigate');
      await second.runner?.resume('8');
      expect(started.at(-1)).toEqual({ id: '8', adapter: 'codex-native', model: codex });
    } finally { await second.stop(); }

    const third = await boot();
    try {
      const runner = third.runner;
      if (runner === null) throw new Error('the third boot has no runner');
      expect(third.tasks.pins()).toEqual({ repo: 'codex-native', '2': `codex:${premium}`, '7': `codex:${standard}` });
      expect(rowOf(third.store, '2')).toMatchObject({ switchAdapter: '', switchModel: '' });
      expect(rowOf(third.store, '6')).toMatchObject({ switchAdapter: '', switchModel: '' });
      expect(await runner.resume('2')).toEqual(err(pausedOutcome('by you')));
      expect(started.at(-1)).toEqual({ id: '2', adapter: 'codex', model: premium });
      expect(third.store.updateTask('2', { state: 'failed' }).ok).toBe(true);
      expect(third.store.updateTask('7', { state: 'queued' }).ok).toBe(true);
      expect(third.store.updateTask('7', { state: 'running' }).ok).toBe(true);
      expect(fakeDone(third.store, '7').ok).toBe(true);
      expect(third.tasks.pins()).toEqual({ repo: 'codex-native', '2': `codex:${premium}` });
      expect(third.tasks.pin('2', 'codex-native').ok).toBe(true);
      expect(await runner.resume('2')).toEqual(err(pausedOutcome('by you')));
      expect(started.at(-1)).toEqual({ id: '2', adapter: 'codex-native', model: codex });
      expect(third.store.updateTask('2', { state: 'merged' }).ok).toBe(true);
      expect(third.tasks.pin('2', 'codex')).toEqual(err('task #2 is already merged'));
      expect(third.tasks.pin('7', 'codex')).toEqual(err('task #7 is already done'));
      expect(third.tasks.pins()).toEqual({ repo: 'codex-native' });
      expect(third.tasks.pin('repo', '').ok).toBe(true);
      const empty = await third.front.run('/pin');
      expect(empty.ok && empty.value.text).toBe('nothing is pinned');
    } finally { await third.stop(); }
  });
});

// 5a (2026-10-29): every resume started a cold session that read its way back into the code — 1.7B of 2.66B tokens in
// two days, most of it after updates. A task an update paused is taken up by the next daemon on its own session.
/** One life of the worker CLI below: its worker and home, its checkout, the session it wrote, the one it was started on
 *  again (null for a fresh one), and what it was sent. */
type Life = { readonly workerId: string; readonly home: string; readonly cwd: string; readonly session: string; readonly resume: string | null; readonly inputs: string[] };

/** The CLI's folder for a checkout's sessions, under its home, as it names one: the path with `/` and `.` as `-`. */
const sessionsIn = (home: string, cwd: string): string => join(home, 'projects', cwd.replace(/[^a-zA-Z0-9]/gu, '-'));
const FILED = { folder: 'projects', file: (session: string): string => `${session}.jsonl` };
/** What the CLI keeps in a session's own folder beside its transcript, and the link an agent planted there. */
const [RESULTS, RESULT, PLANTED] = ['tool-results', 'out.txt', 'planted.txt'];

/** A fresh life's session on disk: its transcript, and its own folder with a tool result and a link planted beside it. */
const filedBy = (life: Life): void => {
  const results = join(sessionsIn(life.home, life.cwd), life.session, RESULTS);
  mkdirSync(results, { recursive: true });
  appendFileSync(join(sessionsIn(life.home, life.cwd), `${life.session}.jsonl`), `${JSON.stringify({ type: 'user', cwd: life.cwd, sessionId: life.session })}\n`);
  writeFileSync(join(results, RESULT), 'a long output\n');
  symlinkSync(join(life.cwd, '.git'), join(results, PLANTED));
};

/** The worker CLI as it keeps a session: a transcript in its own home, under its checkout, that `--resume` reopens — or,
 *  `refuses`, one that will not start on it. The task's first session checkpoints; every one after it reports. */
const sessionCli = (lives: Life[], o: { readonly refuses?: true; readonly contextTokens?: number; readonly cold?: true; readonly interrupted?: Promise<undefined>; readonly adapter?: AdapterId; readonly unkept?: true; readonly commit?: true; readonly down?: true } = {}): WorkerAdapter => {
  const capability = capabilityNamed(o.adapter ?? 'codex', 'plan');
  return {
    capability,
    spawn: (given) => {
      const { o: s, carried } = takenUp(given, FILED);
      const inputs: string[] = [];
      let named = o.interrupted === undefined;
      const life: Life = { workerId: s.workerId, home: s.vendorHome ?? s.cwd, cwd: s.cwd, session: s.resume ?? randomUUID(), resume: s.resume ?? null, inputs };
      lives.push(life);
      if (life.resume === null && o.unkept !== true) filedBy(life);
      const commit = async (at: { readonly first: boolean }): Promise<void> => {
        if (o.commit === true && at.first) await commitFiles(s.cwd, { 'proof.txt': 'saved branch work\n' }, 'Keep checkpoint work');
      };
      const said = async function* (input: string): AsyncGenerator<WorkerEvent> {
        // As the CLI does, which starts only once the copy of its kept session is in its home.
        await (carried ?? Promise.resolve());
        inputs.push(input);
        if (o.down === true) { yield { type: 'error', message: 'saved adapter is down' }; return; }
        const first = sentTo(lives).find((l) => l.cwd === s.cwd) === life;
        await commit({ first });
        if (o.contextTokens !== undefined && first) yield { type: 'usage', usage: EMPTY_USAGE, contextTokens: o.contextTokens, costUsd: 0, window: null, model: null };
        named = true;
        if (o.interrupted !== undefined && first) {
          yield toolEvent('Read', { file_path: 'a.txt' });
          await o.interrupted;
          return;
        }
        if (o.refuses === true && life.resume !== null) yield { type: 'error', message: `No conversation found with session ID: ${life.resume}` };
        else yield await Promise.resolve(first ? checkpointEvent('make the proof', [], ['commit it']) : reportEvent('made the proof'));
      };
      return { ...scriptedWorker(s, said), capability, kept: () => named && o.unkept !== true ? { home: life.home, cwd: s.cwd, session: life.session } : null, ...(s.resume === undefined || o.cold === true ? {} : { resumed: s.resume }) };
    },
  };
};

/** The task's own lives, in order — a warm spare the pool keeps beside them is never sent anything. */
const sentTo = (lives: readonly Life[]): readonly Life[] => lives.filter((l) => l.inputs.length > 0);
/** The task's `i`th session, which the case has waited for. */
const lifeAt = (lives: readonly Life[], i: number): Life => {
  const life = sentTo(lives)[i];
  if (life === undefined) throw new Error(`the task ran on ${String(sentTo(lives).length)} sessions`);
  return life;
};

/** Task 1 run on a daemon an update then stops: paused at its checkpoint, as the update's safe point asks
 *  (`safe-update.ts`). The next daemon on `adapters` takes it up by itself (`restart.ts pausedForUpdate`). */
const acrossAnUpdate = async (adapters: () => readonly WorkerAdapter[], ids: readonly string[] = ['1']): Promise<Booted> => {
  quietBoots();
  const [cwd, db] = [await tempRepo(), join(await tempDir(), 'reopen.db')];
  const boot = async (): Promise<Booted> => {
    const b = await mustBoot({ cwd, db, adapters: [...adapters()], auth: NO_AUTH, preferred: null, workers: 'cold' });
    await b.tasks.setReviewMode('off');
    return b;
  };
  const updated = await boot();
  try {
    updated.bus.subscribe((e) => { if (e.type === 'task.started') updated.tasks.pause(e.taskId, FOR_AN_UPDATE); });
    for (const id of ids) expect(await updated.runner?.run(id, 'make the proof', 'implement')).toEqual(err(pausedOutcome(FOR_AN_UPDATE)));
  } finally { await updated.stop(); }
  return boot();
};

/** The reasons the next daemon's starts gave, oldest first, once task 1 is done there. Done, it keeps the session it
 *  finished on for its review's findings (decision 22, 2026-11-16) — never the one the update paused. */
const startsDone = async (next: Booted): Promise<readonly string[]> => {
  expect(await until(() => rowOf(next.store, '1').state === 'done', 10_000)).toBe(true);
  const done = rowOf(next.store, '1');
  expect(keptOn(done.reopen ?? '')).toMatchObject({ why: AWAITING_FEEDBACK, cwd: done.worktree });
  const started = next.store.events('1', 10, ['task.started']);
  return (started.ok ? started.value : []).flatMap((e) => (e.type === 'task.started' ? [e.reason] : []));
};

describe('a task an update paused, taken up by the next daemon', () => {
  it('reopens its own session in the checkout it ran in, carried into the new worker’s home, told why it stopped and never the brief again', async () => {
    const lives: Life[] = [];
    const next = await acrossAnUpdate(() => [sessionCli(lives)]);
    try {
      expect(await until(() => sentTo(lives).length === 2, 10_000)).toBe(true);
      const [was, now] = [lifeAt(lives, 0), lifeAt(lives, 1)];
      expect(now.resume).toBe(was.session);
      expect(now.cwd).toBe(was.cwd);
      expect(now.workerId).not.toBe(was.workerId);
      const carried = join(sessionsIn(now.home, now.cwd), now.session);
      expect(existsSync(`${carried}.jsonl`)).toBe(true);
      // The session's own folder came too — its tool result, never the link planted beside it.
      expect(readdirSync(join(carried, RESULTS))).toEqual([RESULT]);
      expect(now.inputs[0]).toBe(`Continue. You were paused ${FOR_AN_UPDATE}; this is the same session, taken up again in the same checkout.\nGo on from where you stopped.`);
      expect((await startsDone(next)).filter((r) => r.includes(REOPENED))).toHaveLength(1);
    } finally { await next.stop(); }
  });

  it('goes on fresh on the same CLI when that CLI will not reopen the session, and never hands it to another', async () => {
    const lives: Life[] = [];
    const elsewhere: string[] = [];
    const other = adapterOf(() => async function* (input: string) { elsewhere.push(input); yield await Promise.resolve(reportEvent('took it')); }, capabilityNamed('codex-native', 'plan'));
    const next = await acrossAnUpdate(() => (lives.length === 0 ? [sessionCli(lives, { refuses: true })] : [sessionCli(lives, { refuses: true }), other]));
    try {
      expect(await until(() => sentTo(lives).length === 3 || elsewhere.length > 0 || rowOf(next.store, '1').state === 'failed', 10_000)).toBe(true);
      // Neither failed on the CLI's refusal nor handed to the other CLI.
      expect([rowOf(next.store, '1').state === 'failed' ? rowOf(next.store, '1').summary : 'not failed', elsewhere]).toEqual(['not failed', []]);
      const [was, refused, fresh] = [lifeAt(lives, 0), lifeAt(lives, 1), lifeAt(lives, 2)];
      expect(refused.resume).toBe(was.session);
      expect(fresh.resume).toBeNull();
      expect(fresh.cwd).toBe(was.cwd);
      expect(fresh.inputs[0]).toContain('make the proof');
      const reasons = await startsDone(next);
      expect(reasons.filter((r) => r.includes('fresh session from its checkpoint: the kept session did not reopen (No conversation found with session ID'))).toHaveLength(1);
      expect(elsewhere).toEqual([]);
    } finally { await next.stop(); }
  });
});

// Front-door E4 (D18), on the machine: a worker an earlier daemon left running in a checkout is a real process with that
// daemon's mark; the row the restart paused does not stop it, and a resume there waits until it has gone.
/** A shared boot the test closes itself, so the store stays open past an attachment's stop, and a repo attached on it. */
const sharedOn = async (options: BootOptions): Promise<Shared> => { const shared = await bootShared(options); if (!shared.ok) throw new Error(shared.error); return shared.value; };
const attachedTo = async (shared: Shared, options: BootOptions): Promise<Booted> => { const attached = await attachRepo(shared, { doors: NO_DOORS, sweeper: SCRIPTED_MACHINE, ...options }); if (!attached.ok) throw new Error(attached.error); return attached.value; };

/** A worker mid-leg whose turn ends as the installed CLI's does when the daemon closes it. */
const closedUnder: WorkerAdapter = {
  capability: SCRIPTED,
  spawn: (o) => {
    let close = (): void => undefined;
    const closed = new Promise<never>((_, reject) => { close = () => { reject(new Error('The installed CLI chat is closed.')); }; });
    // A spare the pool closes never sent a turn: nothing awaits its end.
    closed.catch(() => undefined);
    return { ...scriptedWorker(o, async function* () { yield toolEvent('Read', { file_path: 'a.txt' }); await closed; }), kept: () => ({ home: '/vendor-home', cwd: o.cwd, session: 'kept-session' }), close: () => { close(); return Promise.resolve(); } };
  },
};

describe('a daemon stopped under a running task (stop means pause)', () => {
  // The 2026-10-29 02:40 reboot: its SIGTERM closed the pool under nine running tasks and each was written failed ("the
  // pool for this repo has closed"), where a daemon killed outright leaves them for the next boot to pause and resume (E58).
  it('leaves the task as a crash would, its session kept: never said failed, then paused by the restart', async () => {
    quietBoots();
    const cwd = await tempRepo();
    const options = { cwd, db: join(await tempDir(), 'stop.db'), adapters: [closedUnder], auth: NO_AUTH, preferred: null, workers: 'cold' } as const;
    const shared = await sharedOn(options);
    const seen: Stamped[] = [];
    shared.bus.subscribe((e) => { seen.push(e); });
    try {
      const b = await attachedTo(shared, options);
      const ended = b.runner?.run('1', 'add a README', 'implement');
      expect(await until(() => runningRows(b) === 1, 20_000)).toBe(true);
      // The daemon's stop (SIGTERM): the pool closes under the leg, and the store stays open while the runner settles.
      await b.stop();
      await ended;
      expect(seen.flatMap((e) => (e.type === 'task.failed' ? [e.message] : []))).toEqual([]);
      expect(rowOf(b.store, '1').state).toBe('running');
      // …with its session kept, so the resume reopens it rather than starting cold.
      expect(JSON.parse(rowOf(b.store, '1').reopen ?? '{}')).toMatchObject({ session: 'kept-session', why: 'paused by a restart; /resume to continue' });
      afterRestart(b.store, b.bus, cwd, {});
      expect(rowOf(b.store, '1')).toMatchObject({ state: 'paused', summary: 'paused by a restart — /resume 1' });
    } finally {
      await shared.close();
    }
  });
});

describe('a checkout an earlier worker still runs in', () => {
  onHost('pauses the resume while that process lives, never for this life’s own, and lets it go on once it has gone', async () => {
    const dir = await tempDir();
    const idle = ['-e', "console.log('up'); setInterval(() => undefined, 1000)"];
    const markedBy = (mark: string): ReturnType<typeof spawn> => spawn(process.execPath, idle, { cwd: dir, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, [OWNER]: mark } });
    const up = (p: ReturnType<typeof spawn>): Promise<unknown> => new Promise((resolve) => p.stdout?.once('data', resolve));
    const earlier = markedBy(markOf({ pid: 999_999, start: 1 }));
    const own = markedBy(markOf(THIS_FENCE.self));
    const once = { ...THIS_FENCE, reads: 1, everyMs: 0 };
    try {
      await Promise.all([up(earlier), up(own)]);
      const held = await writerFence(dir, once);
      expect(held).toContain(`while an earlier worker still runs in its checkout (pid ${String(earlier.pid)} `);
      expect(held).not.toContain(`pid ${String(own.pid)} `);
      signalPid(earlier.pid, 'SIGKILL');
      expect(await until(() => ended(earlier.pid), 5000)).toBe(true);
      expect(await writerFence(dir, once)).toBeNull();
    } finally {
      for (const p of [earlier, own]) if (!ended(p.pid)) signalPid(p.pid, 'SIGKILL');
    }
  });
});

// These restarts are on auto-edits, where work a restart finds waits for `/resume`; full-auto, the default, carries on.
describe('rows a restart finds queued', () => {
  it('visibly repairs a stranded held line into a named resume blocker once', () => {
    const store = freshStore();
    const id = filed(store, 'fake work waiting for its release', { state: 'queued', lastAction: heldLine('release after the fake worker') });
    try {
      const { bus, seen } = recording(store);
      expect(afterRestart(store, bus, REPO, {})).toMatchObject({ cut: [], queued: [] });
      const detail = `waiting — briefy restarted before anyone picked this up; /resume ${id} starts it as you wrote it`;
      expect(rowOf(store, id)).toMatchObject({ state: 'queued', lastAction: detail });
      expect(seen.filter((e) => e.type === 'task.alert')).toMatchObject([{ taskId: id, detail }]);
      expect(store.events(id, 100, ['task.alert'])).toMatchObject({ ok: true, value: [{ taskId: id, detail }] });
      restartUnchanged(store, bus, id);
      expect(seen.filter((e) => e.type === 'task.alert')).toHaveLength(1);
    } finally { store.close(); }
  });
  it.each(['capacity', 'held'] as const)('rejects %s queue words without a live runner owner', async (kind) => {
    const h = bootHarness(REPO);
    const line = kind === 'held' ? heldLine('release after the fake worker') : 'queued · build · next for a slot · this machine holds 1';
    const id = filed(h.store, 'queued fake work', { state: 'queued', lastAction: line });
    const b = { ...h, runner: { running: (taskId: string) => ownsWork(h.store, 'task', taskId) } };
    try {
      const missing = countsOf();
      auditTasks(b, missing);
      expect(missing).toMatchObject({ requests: 1, unownedRequests: 1, duplicatePrimaryOwners: 0 });
      await ownedTaskRun(h.store, id, 'busy', completedOwner(() => {
        const owned = countsOf(), removed = countsOf();
        auditTasks(b, owned); auditTasks(b, removed, () => false);
        expect(owned.unownedRequests).toBe(0);
        expect(removed.unownedRequests).toBe(1);
      }));
    } finally { h.store.close(); }
  });
  it('starts admission immediately with ownership already held, rejecting a second run until it ends', async () => {
    const going = new Map<string, Promise<Result<string, string>>>();
    const finish = Promise.withResolvers<Result<string, string>>();
    const duplicate = vi.fn(() => Promise.resolve(ok('ran twice')));
    let refused: Promise<Result<string, string>> | undefined;
    let owned: Promise<Result<string, string>> | undefined;
    const start = vi.fn(() => {
      owned = going.get('1');
      refused = oneRun(going, '1', 'already starting', duplicate);
      return finish.promise;
    });
    const pending = oneRun(going, '1', 'already starting', start);
    try {
      expect(start).toHaveBeenCalledTimes(1);
      expect(owned).toBe(pending);
      expect(await refused).toEqual(err('already starting'));
      expect(duplicate).not.toHaveBeenCalled();
    } finally {
      finish.resolve(ok('finished'));
      await pending;
    }
    expect(going.has('1')).toBe(false);
    expect(await oneRun(going, '1', 'already starting', duplicate)).toEqual(ok('ran twice'));
    expect(duplicate).toHaveBeenCalledTimes(1);
  });

  it('clears ownership when admission throws, allowing the next run', async () => {
    const going = new Map<string, Promise<Result<string, string>>>();
    const failure = new Error('cannot admit this run');
    const pending = oneRun(going, '1', 'already starting', () => { throw failure; });
    await expect(pending).rejects.toBe(failure);
    expect(going.has('1')).toBe(false);
    expect(await oneRun(going, '1', 'already starting', () => Promise.resolve(ok('recovered')))).toEqual(ok('recovered'));
  });

  it.each([
    { hold: 'plain', repoCap: false }, { hold: 'queued', repoCap: false }, { hold: 'paused', repoCap: false },
    { hold: 'plain', repoCap: true },
  ] as const)('carries slot waiters in their old order once, without /resume ($hold update hold, repo cap $repoCap)', async ({ hold, repoCap }) => {
    const cwd = await tempRepo();
    const db = join(await tempDir(), 'queue.db');
    // A queue bound of one waiting: every carried wait had its place, so all three queue past it.
    vi.spyOn(choices, 'choices').mockResolvedValue({ ...choices.liveConfig({ ...DEFAULT_CONFIG, limits: { workers: 1, queued: 1 }, review: 'off' }, () => Promise.resolve()), saved: { policy: 'balanced', pin: '' } });
    const store = freshStore(db);
    const base = gitIn(cwd, ['rev-parse', 'HEAD']).trim();
    const queueLine = (place: number, rank: Rank = 'build'): string => queuedLine({ here: { running: 1, limit: 1 }, all: { taken: 1, limit: repoCap ? 2 : 1 }, place, holds: 2, rank });
    const later = filed(store, 'inspect the later change', { repo: cwd, base, lastAction: queueLine(3) });
    const first = filed(store, 'inspect the first change', { repo: cwd, base, lastAction: queueLine(1, 'first') });
    const middle = filed(store, 'inspect the middle change', { repo: cwd, base, lastAction: queueLine(2, repoCap ? 'first' : 'build') });
    const card = filed(store, 'wait for permission', { repo: cwd, base, lastAction: queueLine(4) });
    const running = filed(store, 'inspect the interrupted change', { repo: cwd, base, state: 'running', workerId: 'old-worker' });
    const stopped = filed(store, 'leave this paused', { repo: cwd, base, state: 'paused', summary: pausedOutcome('by you') });
    if (hold !== 'plain') [first, card].forEach((id) => store.updateTask(id, { state: hold, summary: pausedOutcome(FOR_AN_UPDATE) }));
    for (const id of [later, first, middle, running]) store.updateTask(id, { mode: 'investigate' });
    const before = recording(store).bus.forRepo(cwd);
    [middle, later, first].forEach((id) => before.emit({ type: 'task.alert', taskId: id, kind: 'no-start', detail: queueLine(3) }));
    if (repoCap) for (let i = 0; i < 2001; i += 1) before.emit({ type: 'task.alert', taskId: 'other', kind: 'no-start', detail: 'queued · build · waiting for a slot' });
    // /first joins behind earlier promotions, regardless of original enqueue or filing order.
    [first, middle, first].forEach((id) => before.emit({ type: 'task.alert', taskId: id, kind: 'no-start', detail: rowOf(store, id).lastAction }));
    before.emit({ type: 'question.asked', questionId: 'lost-permission', taskId: card, kind: 'permission', text: 'May this task start?', options: ['yes', 'no'] });
    store.close();

    const adapter = adapterOf(() => async function* () {
      yield await Promise.resolve(checkpointEvent('investigated', [], ['continue investigating']));
    }, capabilityNamed('codex', 'plan'));
    const options = { cwd, db, adapters: [adapter], auth: NO_AUTH, preferred: null, workers: 'cold', dial: 'auto-edits' } as const;
    const shared = await sharedOn(options);
    await shared.slots.take('busy', cwd);
    const seen: Stamped[] = [];
    let b: Booted | null = null;
    shared.bus.subscribe((e) => {
      seen.push(e);
      if (e.type === 'task.started') b?.tasks.pause(e.taskId);
    });
    try {
      b = await attachedTo(shared, options);
      // The three carried waits, and the task the restart cut, which goes on by itself on every dial (`restart.ts goOn`).
      expect(shared.slots.state().waiting).toBe(4);
      expect(rowOf(b.store, first).lastAction).toContain('put first by you');
      expect(rowOf(b.store, card).lastAction).toBe(`waiting — briefy restarted before anyone picked this up; /resume ${card} starts it as you wrote it`);
      expect(rowOf(b.store, stopped)).toMatchObject({ state: 'paused', summary: pausedOutcome('by you') });
      expect(rowOf(b.store, running).state).toBe('queued');
      for (const id of [first, middle, later]) expect(rowOf(b.store, id).summary).toBe('');
      const finished = untilEvent(b, (e) => e.type === 'task.paused' && e.taskId === later), cutDone = untilEvent(b, (e) => e.type === 'task.paused' && e.taskId === running);
      shared.slots.release(cwd, 'busy');
      await finished;
      await cutDone;
      expect(seen.flatMap((e) => e.type === 'task.started' ? [e.taskId] : [])).toEqual([first, middle, later, running]);
      const notices = seen.filter((e) => e.type === 'task.alert' && e.detail === 'carried over the restart — waiting for a worker');
      expect(notices.map((e) => 'taskId' in e ? e.taskId : '')).toEqual([first, middle, later]);
      afterRestart(b.store, b.bus, cwd, {});
      expect(seen.filter((e) => e.type === 'task.alert' && e.detail === 'carried over the restart — waiting for a worker')).toHaveLength(3);
    } finally {
      await b?.stop();
      await shared.close();
    }
  });

  it.each([
    { was: 'review', rank: 'review' }, { was: 'build', rank: undefined },
  ] as const)('resumes a started task a restart caught queued as $was in that rank', async ({ was, rank }) => {
    const h = bootHarness();
    const lastAction = queuedLine({ here: { running: 1, limit: 1 }, all: { taken: 1, limit: 1 }, place: 3, holds: 2, rank: was });
    // A finished task its review sent back: a worker had it before, and the daemon stopped while it waited for a slot.
    const id = filed(h.store, 'add a settings screen', { state: 'queued', workerId: 'old-worker', lastAction });
    const run = vi.fn<TaskRunner['run']>(() => Promise.resolve(ok(emptyReport())));
    try {
      expect(afterRestart(h.store, h.bus, REPO, {}).cut).toEqual([id]);
      expect(rowOf(h.store, id)).toMatchObject({ state: 'paused', lastAction });
      const { options } = answerRunner(h, answerLease(async function* () { await Promise.resolve(); }));
      const { resume } = resumeControls(options, { going: new Map(), active: new Map(), run, rowOf: (taskId) => rowOf(h.store, taskId), held: () => undefined, busy: () => 'starting' });
      expect((await resume(id)).ok).toBe(true);
      expect(run.mock.calls.map((call) => call[3]?.rank)).toEqual([rank]);
    } finally { h.store.close(); }
  });

  it.each(['plain', 'update'] as const)('retains a %s queued task’s lost permission after the card history exceeds one page', (hold) => {
    const store = freshStore();
    const { bus, seen } = recording(store);
    const queued = filed(store, 'run the requested change', {
      state: 'queued',
      lastAction: queuedLine({ here: { running: 1, limit: 1 }, all: { taken: 1, limit: 1 }, place: 1, holds: 1, rank: 'build' }),
      ...(hold === 'update' ? { summary: pausedOutcome(FOR_AN_UPDATE) } : {}),
    });
    bus.emit({ type: 'question.asked', questionId: 'old-permission', taskId: queued, kind: 'permission', text: 'May this task start?', options: ['yes', 'no'] });
    for (let i = 0; i < 2001; i += 1) bus.emit({ type: 'task.resumed', taskId: `other-${String(i)}` });
    bus.emit({ type: 'question.answered', questionId: 'old-permission', answer: RESTARTED });

    const found = afterRestart(store, bus, REPO, {});
    expect(found.queued.map((r) => r.id)).toEqual([]);
    expect(rowOf(store, queued).lastAction).toBe(`waiting — briefy restarted before anyone picked this up; /resume ${queued} starts it as you wrote it`);
    expect(seen.flatMap((e) => e.type === 'task.alert' && e.taskId === queued ? [e.detail] : [])).toEqual([rowOf(store, queued).lastAction]);
    expect(pausedForUpdate(store)).toEqual([]);
    store.close();
  });

  it('recovers an answered queued task using its own card history when global asks cannot be read', () => {
    const store = freshStore();
    const { bus } = recording(store);
    const line = queuedLine({ here: { running: 1, limit: 1 }, all: { taken: 1, limit: 1 }, place: 1, holds: 2, rank: 'build' });
    const answered = filed(store, 'start after the answer', { state: 'queued', lastAction: line });
    const lost = filed(store, 'wait for permission again', { state: 'queued', lastAction: line, summary: pausedOutcome(FOR_AN_UPDATE) });
    bus.emit({ type: 'question.asked', questionId: 'answered-card', taskId: answered, kind: 'permission', text: 'Start?', options: ['yes', 'no'] });
    bus.emit({ type: 'question.asked', questionId: 'lost-card', taskId: lost, kind: 'permission', text: 'Start?', options: ['yes', 'no'] });
    for (let i = 0; i < 2001; i += 1) bus.emit({ type: 'task.resumed', taskId: `other-${String(i)}` });
    bus.emit({ type: 'question.answered', questionId: 'answered-card', answer: 'yes' });
    bus.emit({ type: 'question.answered', questionId: 'lost-card', answer: RESTARTED });
    const recent = store.recent.bind(store);
    vi.spyOn(store, 'recent').mockImplementation((types, limit, repo, from) =>
      types.includes('question.asked') ? err(new Error('global asks unavailable')) : recent(types, limit, repo, from));

    const updated = pausedForUpdate(store);
    expect(afterRestart(store, bus, REPO, {}).queued.map((r) => r.id)).toEqual([answered]);
    expect(rowOf(store, lost).lastAction).toBe(`waiting — briefy restarted before anyone picked this up; /resume ${lost} starts it as you wrote it`);
    expect(updated).toEqual([]);
    store.close();
  });

  it.each(['carry', 'pause', 'stop'] as const)('carries a vendor window when due while respecting a later %s', (action) => {
    const now = 1_000_000;
    vi.useFakeTimers({ now });
    try {
      const store = freshStore();
      const { bus } = recording(store);
      const reopened = filed(store, 'start once the window reopened', { state: 'queued', lastAction: 'quota: waiting 4 min' });
      const shut = filed(store, 'start once the window reopens', { state: 'queued', lastAction: 'quota: waiting 1 min' });
      const unsaid = filed(store, 'start past a spend limit', { state: 'queued', lastAction: 'quota: waiting 2 min' });
      bus.emit({ type: 'task.alert', taskId: reopened, kind: 'no-start', detail: 'quota: waiting 4 min', wait: waitFor.quota(now - 1) });
      bus.emit({ type: 'task.alert', taskId: shut, kind: 'no-start', detail: 'quota: waiting 1 min', wait: waitFor.quota(now + 60_000) });
      const found = afterRestart(store, bus, REPO, {});
      const queued: string[] = [];
      expect(found.queued.flatMap((r) => r.id)).toEqual([reopened, shut, unsaid]);
      const restarting = goOn(found, { store, bus, resume: () => Promise.resolve(), queue: (id) => Promise.resolve(void queued.push(id)), updated: [] }, now);
      expect(queued).toEqual([reopened, unsaid]);
      expect(rowOf(store, shut).lastAction).toBe('quota: waiting 1 min');
      if (action === 'pause') store.updateTask(shut, { state: 'paused', summary: 'paused by you; /resume to continue' });
      if (action === 'stop') restarting.stop();
      const before = store.task(shut);
      vi.advanceTimersByTime(60_000);
      expect(queued).toEqual(action === 'carry' ? [reopened, unsaid, shut] : [reopened, unsaid]);
      if (action === 'carry') expect(rowOf(store, shut).lastAction).toBe('carried over the restart — waiting for a worker');
      else expect(store.task(shut)).toEqual(before);
      store.close();
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(['stranded', 'carry'] as const)('keeps a %s row intact when its boot event cannot be saved', async (kind) => {
    const path = join(await tempDir(), 'boot-wait.sqlite'), store = freshStore(path);
    const id = filed(store, 'keep the saved queue place', { state: 'queued', base: kind === 'carry' ? 'base' : '' });
    const before = store.task(id), { bus, seen } = recording(store);
    const raw = openDb(path);
    raw.exec("CREATE TRIGGER refuse_wait BEFORE INSERT ON events WHEN NEW.type = 'task.alert' BEGIN SELECT RAISE(ABORT, 'wait save failed'); END");
    try {
      const queue = vi.fn(() => Promise.resolve());
      const found = afterRestart(store, bus, REPO, {});
      goOn(found, { store, bus, resume: () => Promise.resolve(), queue, updated: [] });
      expect(queue).not.toHaveBeenCalled();
      expect(store.task(id)).toEqual(before);
      expect(seen.some((e) => e.type === 'task.alert' && (e.kind === 'no-start' || e.detail.startsWith('carried over')))).toBe(false);
    } finally { raw.close(); store.close(); }
  });

  // The daemon read the user's stop before it took the mark away; a repo attached after that still says so, and the
  // work goes on by itself exactly as after a restart.
  it('pauses work cut by the user’s stop of Briefy in those words, and carries it on by itself', () => {
    const { store, bus, seen } = bootHarness(REPO);
    const running = filed(store, 'still going', { state: 'running', workerId: 'w1' });
    const found = afterRestart(store, bus, REPO, { went: BY_YOUR_STOP });
    const resumed: string[] = [];
    goOn(found, { store, bus, resume: (id) => Promise.resolve(void resumed.push(id)), updated: [] });
    expect([rowOf(store, running).summary, pauseOf(seen, running), found.cut, resumed]).toEqual([`paused by your stop of Briefy — /resume ${running}`, { why: BY_YOUR_STOP, lift: `/resume ${running}` }, [running], [running]]);
    expect(daemonWent(BY_YOUR_STOP) && daemonWent(BY_A_RESTART) && !daemonWent('by you')).toBe(true);
  });

  it('tells a row nothing will start how it starts, fails one filed before its folder was a repo, and leaves the rest alone', () => {
    const { store, bus, seen } = bootHarness(REPO);
    const goal = store.addGoal('the existing planner owns this step');
    if (!goal.ok) throw goal.error;
    const waiting = filed(store, 'what counts as done?', { state: 'queued', lastAction: 'plan profile: what counts as done? — answer the card to start' });
    const beforeRepo = filed(store, 'build a todo app', { state: 'queued', base: '', lastAction: 'not started — briefy could not set its name for commits in this project: …, then `/resume 67`' });
    const parked = filed(store, 'add a license', { state: 'queued', lastAction: 'not started — .briefy.json does not parse: fix it and commit it, then `/resume 3`' });
    const ofGoal = filed(store, 'step one', { state: 'queued', goalId: goal.value });
    const running = filed(store, 'still going', { state: 'running', workerId: 'w1' });
    // The user asked this one to pause; the restart came before its checkpoint: the pause it leaves is theirs.
    const asked = filed(store, 'asked to pause', { state: 'running', workerId: 'w2', heldBy: 'user' });

    afterRestart(store, bus, REPO, {});

    expect(rowOf(store, waiting).lastAction).toBe(`waiting — briefy restarted before anyone picked this up; /resume ${waiting} starts it as you wrote it`);
    expect(rowOf(store, waiting).state).toBe('queued');
    expect(rowOf(store, beforeRepo)).toMatchObject({ state: 'failed', summary: 'this was asked before the folder was a git project — type it again and briefy will set the project up first' });
    // A row whose line already names a way back keeps its own reason.
    expect(rowOf(store, parked).lastAction).toContain('.briefy.json does not parse');
    expect(rowOf(store, ofGoal).lastAction).toBe('');
    expect(taskOwnership(store, rowOf(store, ofGoal)).owners.map((owner) => owner.kind)).toEqual(['blocker']);
    expect(rowOf(store, running).state).toBe('paused');
    // R29, and the 2026-09-22 drive's row 3: the row was written and nothing was said, so every client that
    // attached afterwards replayed the `task.started` of a worker that had died and drew it as still working.
    expect(rowOf(store, running).summary).toBe(`paused by a restart — /resume ${running}`);
    expect(pauseOf(seen, running)).toEqual({ why: 'by a restart', lift: `/resume ${running}` });
    expect([rowOf(store, asked).summary, pauseOf(seen, asked)]).toEqual([`paused by you — /resume ${asked}`, { why: 'by you', lift: `/resume ${asked}` }]);
    expect(alerts(seen)).toEqual([`task.alert:${waiting}`, `task.failed:${beforeRepo}`, `task.paused:${running}`, `task.paused:${asked}`]);

    // A second restart says nothing new: the row it finds is `paused`, not `running`.
    afterRestart(store, bus, REPO, {});
    expect(alerts(seen)).toHaveLength(4);
  });
});

// Row 41: a resume is queued on its row the moment it is taken, with the worker that last ran it still named there.
// A daemon that stops before a new worker takes it leaves the row neither running nor stranded — and it sat `queued`
// for good, nothing said, with a `say --wait` on it waiting for ever.
describe('a resumed task the daemon stopped under before its worker came back', () => {
  it('is paused again by the restart, as the restart before left it, and goes on by itself where nobody is asked', () => {
    const store = freshStore();
    const { bus, seen } = recording();
    const resumed = filed(store, 'write a note', { state: 'queued', workerId: 'codex-9', lastAction: '' });
    const cut = afterRestart(store, bus, REPO, {});
    expect(rowOf(store, resumed)).toMatchObject({ state: 'paused', summary: `paused by a restart — /resume ${resumed}` });
    expect(pauseOf(seen, resumed)).toEqual({ why: 'by a restart', lift: `/resume ${resumed}` });
    expect(cut.cut).toEqual([resumed]);
  });
});

describe('a room a restart found still opening (2026-10-01)', () => {
  it('is over, and says how to open another — never a /resume that would start it as a headless task', () => {
    const store = freshStore();
    const { bus, seen } = recording();
    const room = filed(store, 'room · codex', { state: 'queued', room: 'session-1', adapter: 'codex' });
    afterRestart(store, bus, REPO, {});
    expect(rowOf(store, room)).toMatchObject({ state: 'failed', summary: 'the CLI did not open — briefy stopped while it was opening; /drive codex opens another' });
    expect(alerts(seen)).toEqual([`task.failed:${room}`]);
  });
});

// R20 review of repo-identity, row 9: the front's `delegate` tool files with `store.addTask` and never writes a
// base — the base is stamped when a worker is leased — so a row it filed and the WIP cap held sat queued with no
// base, and the restart read "no base" as "filed before the folder was a repo": failed, with a sentence about a
// project that had always been one, and the line dead on the board. What was asked before the folder could fork
// a branch is told by the row's own line, never by the base alone.
describe('a queued row the delegate tool filed', () => {
  it('waits for /resume after a restart like any other, in a repo that was always one', () => {
    const store = freshStore();
    const { bus, seen } = recording();
    const delegated = filed(store, 'add a README', { state: 'queued', base: '', lastAction: 'queued · 3 of 3 running here' });
    const fresh = filed(store, 'add a LICENSE', { state: 'queued', base: '' });

    afterRestart(store, bus, REPO, {});

    for (const id of [delegated, fresh]) {
      expect(rowOf(store, id).state).toBe('queued');
      expect(rowOf(store, id).lastAction).toBe(`waiting — briefy restarted before anyone picked this up; /resume ${id} starts it as you wrote it`);
    }
    expect(alerts(seen)).toEqual([`task.alert:${delegated}`, `task.alert:${fresh}`]);
  });
});

// §1.51: a checkout cut by a daemon that is gone has no pin in this one, so every git the daemon ran there after the
// restart — the boot's own reclaim, a `/diff`, the jail of a resume — followed its `.git`, the worker's to rewrite.
describe('the checkouts a restart finds on the board', () => {
  it('are pinned from their repo: an honest one keeps its git, a bent one — a task’s or a goal’s — is refused and runs nothing', async () => {
    const repo = await tempRepo();
    const at = async (): Promise<string> => {
      const wt = join(await tempDir(), 'wt');
      gitIn(repo, ['worktree', 'add', '-q', '--detach', wt]);
      return wt;
    };
    const [honest, bent, goal] = [await at(), await at(), await at()];
    const d = await decoyGit();
    for (const wt of [bent, goal]) d.bend(wt);
    const store = freshStore();
    for (const wt of [honest, bent]) filed(store, 'left by the last daemon', { state: 'paused', worktree: wt });
    const g = store.addGoal('a goal left by the last daemon');
    if (!g.ok) throw g.error;
    store.updateGoal(g.value, { worktree: goal });

    const found = afterRestart(store, recording().bus, repo, {});

    // Until its git folder is laid out a jail built there writes no git and keeps its guards; once the boot's wait is
    // over, it is granted its own.
    expect(gitWritableOf(honest).writable).toEqual([]);
    expect(gitWritableOf(honest).guarded).toContain(realpathSync(join(repo, '.git')));
    await found.laidOut;
    expect(gitWritableOf(honest).writable).not.toEqual([]);
    expect((await uncommittedWork(honest)).ok).toBe(true);
    for (const wt of [bent, goal]) expect((await uncommittedWork(wt)).ok).toBe(false);
    expect(gitWritableOf(bent)).toEqual({ writable: [], guarded: [] });
    expect(d.fired()).toBe(false);
  });
});

// **Crash-only**: a daemon updated or killed mid-goal must not leave every task paused for a `/resume`.
describe('work a restart interrupted', () => {
  it('is handed back as what goes on, on every dial', () => {
    const store = freshStore();
    const { bus } = recording();
    const running = filed(store, 'add a README', { state: 'running', workerId: 'w-1' });
    filed(store, 'what counts as done?', { state: 'queued', lastAction: 'plan profile — answer the card to start' });
    const cut = afterRestart(store, bus, REPO, {});
    expect(cut.cut).toEqual([running]);
    const resumed: string[] = [];
    const resume = (id: string): Promise<void> => {
      resumed.push(id);
      return Promise.resolve();
    };
    // …and a command the person had answered as taken, a `/merge`, goes on on any dial: they asked for it already.
    let again = 0;
    goOn(cut, { store, bus, resume, updated: [], again: () => { again += 1; } });
    expect([resumed, again]).toEqual([[running], 1]);
  });

  // #2344 (2026-10-28): an update paused a short reviewer job, the next daemon resumed it, and its answer reached nobody.
  it.each([
    pausedOutcome(FOR_AN_UPDATE), pausedOutcome(BY_A_RESTART),
    pausedOutcome(heldByTheDay('daily budget', 'raise the daily limit')),
    quotaPause(), pausedOutcome('— nobody answered its card, kept to ask again'),
  ])('ends short jobs with %s, preserves user holds, and asks the review again', (summary) => {
    const store = freshStore();
    const { bus, seen } = recording();
    const answerOf = (goalId: string | null) => ({ operation: 'answer', originalRequest: 'plan it', goalId, targetId: null, fixId: null, repo: null, evidence: 'plan it', inputState: {} } as const);
    const { reviewed, brief } = readmeReview(store);
    const job = filed(store, brief, { state: 'paused', reviewOf: reviewed, summary });
    // …and a goal's planner (g188, 10:56 the same day: resumed beside the planner the goal's own boot started).
    const planner = store.addTask('Read the code and plan goal g188', 'investigate', answerOf('g188'));
    if (!planner.ok) throw planner.error;
    store.updateTask(planner.value, { repo: REPO, base: 'abc123', state: 'paused', summary, workerId: 'w1' });
    const ownerReview = filed(store, brief, { state: 'paused', reviewOf: reviewed, summary: pausedOutcome('by you'), heldBy: 'user' });
    const ownerAnswer = store.addTask('Read the code and plan held work', 'investigate', answerOf(null));
    if (!ownerAnswer.ok) throw ownerAnswer.error;
    store.updateTask(ownerAnswer.value, { repo: REPO, base: 'abc123', state: 'paused', summary: pausedOutcome('by you'), heldBy: 'user' });
    const held = [ownerReview, ownerAnswer.value].map((id) => store.task(id));
    const cut = afterRestart(store, bus, REPO, {});
    expect([rowOf(store, job).state, seen.some((e) => e.type === 'task.failed' && e.taskId === job), rowOf(store, planner.value).state]).toEqual(['failed', true, 'failed']);
    const resumed: string[] = [];
    const reviews: string[] = [];
    goOn(cut, { store, bus, resume: (id) => { resumed.push(id); return Promise.resolve(); }, review: (id) => { reviews.push(id); }, updated: pausedForUpdate(store) });
    expect([resumed, reviews]).toEqual([[], [reviewed]]);
    expect([ownerReview, ownerAnswer.value].map((id) => store.task(id))).toEqual(held);
    expect(seen.filter((e) => e.type === 'task.failed').map((e) => e.taskId)).toEqual([job, planner.value]);
  });

  // #2600 (g194, 2026-10-28 17:41): the re-check of fix #2593 against #2568's review was cut by a restart, and the boot read
  // #2592, the review on record from before the fix, as the answer: nothing asked it again.
  // Wave 7: no model reads a fix again. The re-check a restart cut ends the fix's round at the next boot: the task takes the
  // fix, and what stood is a note — once, across another restart too.
  it.each(['one call', 'session'] as const)('ends a fix’s re-check a restart cut at the next boot, taking the fix, and once across another restart (reviewed by: %s)', async (by) => {
    vi.spyOn(THIS_FENCE, 'table').mockResolvedValue(ok([]));
    keepChoices();
    const cwd = await tempRepo();
    const originalBase = gitIn(cwd, ['rev-parse', 'HEAD']);
    const db = join(await tempDir(), 'restart.db');
    const commit = (branch: string): string => {
      gitIn(cwd, ['checkout', '-q', '-b', branch]);
      gitIn(cwd, ['commit', '-q', '--allow-empty', '-m', branch]);
      return gitIn(cwd, ['rev-parse', 'HEAD']);
    };
    const [older, fixCommit] = [commit('task'), commit('fix')];
    gitIn(cwd, ['checkout', '-q', 'main']);
    const boot = (): Promise<Booted> => mustBoot({ cwd, db, adapters: [], auth: NO_AUTH, preferred: null, workers: 'cold' });
    const first = await boot();
    let target = '', fix = '', job = '';
    try {
      const blocker = { path: 'src/a.ts', line: 1, severity: 'must-fix', claim: 'standing blocker' };
      target = seedTask(first, 'change a', { state: 'done', branch: 'task', base: originalBase, reviewFindings: JSON.stringify([blocker]), review: { state: 'reviewed', blocking: 1, other: 0, confidence: null, upTo: older } });
      const read = by === 'session' ? seedTask(first, 'Review the change', { mode: 'review', reviewOf: target, state: 'done' }) : target;
      fix = seedTask(first, 'fix what the review found', { state: 'done', branch: 'fix', reviewOf: read });
      const ended = fakeDone(first.store, fix);
      if (!ended.ok) throw ended.error;
      job = seedTask(first, `Review prefix\n\nRe-check fix #${fix} of task #${target}: what it changed\n\nThis is a short reviewer job. Read only the supplied evidence.`, { mode: 'review', reviewOf: target, base: fixCommit, state: 'running', workerId: 'lost-worker' });
    } finally { await first.stop(); }

    const second = await boot();
    let noted: string | null = null;
    try {
      expect(await until(() => rowOf(second.store, target).review?.upTo === fixCommit, 10_000)).toBe(true);
      expect([gitIn(cwd, ['rev-parse', 'task']), rowOf(second.store, target).review?.blocking]).toEqual([fixCommit, 0]);
      expect(await until(() => rowOf(second.store, job).summary === LEFT_BEHIND, 10_000)).toBe(true);
      noted = rowOf(second.store, target).reviewFindings;
    } finally { await second.stop(); }

    const third = await boot();
    try {
      expect([rowOf(third.store, target).reviewFindings, rowOf(third.store, job).summary]).toEqual([noted, LEFT_BEHIND]);
    } finally { await third.stop(); }
  });

  // A restart must not end a review that never started and ask it again from the back of the queue. A job no worker
  // took keeps its row, id and place.
  it.each(['queued', 'paused'] as const)('keeps a %s short reviewer job no worker took, in its queue place, and starts it as it was filed', async (hold) => {
    vi.spyOn(branchDiff, 'reviewChanges').mockResolvedValue(ok([{ file: 'README.md', added: 1, removed: 0 }]));
    const store = freshStore();
    const { bus, seen } = recording(store);
    const line = (place: number): string => queuedLine({ here: { running: 1, limit: 1 }, all: { taken: 1, limit: 1 }, place, holds: 4, rank: 'build' });
    const waiters = [1, 2, 3].map((place) => filed(store, `slot waiter ${String(place)}`, { state: 'queued', lastAction: line(place) }));
    const { reviewed, brief } = readmeReview(store);
    const job = fileReviewTask({ store, bus, start: () => undefined }, brief, 'review', { of: rowOf(store, reviewed), from: 'feature/readme', against: 'writer:model-a', persist: true, inputState: { head: 'saved-head' } });
    if (!job.ok) throw new Error(job.error);
    store.updateTask(job.value, { state: hold, lastAction: line(4), ...(hold === 'paused' ? { summary: pausedOutcome(FOR_AN_UPDATE) } : {}) });
    const found = afterRestart(store, bus, REPO, {});
    expect([rowOf(store, job.value).state, found.queued.map((r) => r.id), found.refiled]).toEqual([hold, [...waiters, job.value], []]);
    const started: string[] = [];
    const run = vi.fn<TaskRunner['run']>((id) => {
      started.push(id);
      if (id === job.value) {
        bus.emit({ type: 'task.started', taskId: id, workerId: 'review-worker', adapter: 'codex', cwd: REPO, model: null, reason: 'queued reviewer started', rulesHash: '', cardHash: '', light: false });
        bus.emit({ type: 'worker.text', taskId: id, workerId: 'review-worker', text: 'reviewing' });
      }
      return new Promise(() => undefined);
    });
    const resume = vi.fn<TaskRunner['resume']>((id) => { started.push(id); return new Promise(() => undefined); });
    const reviews: unknown[] = [];
    goOn(found, { store, bus, resume: () => Promise.resolve(), review: (request) => { reviews.push(request); }, updated: pausedForUpdate(store), ...queueAfterRestart({ runner: { run, resume }, assign: { rank: () => [], pin: () => ok('') }, offers: () => [] }, { store, bus }) });
    await vi.waitFor(() => { expect(started).toEqual([...waiters, job.value]); });
    expect(run).toHaveBeenCalledWith(job.value, brief, 'review', { from: 'saved-head', against: 'writer:model-a' });
    expect([rowOf(store, job.value).state, seen.some((e) => e.type === 'task.failed' && e.taskId === job.value), reviews]).toEqual(['queued', false, [reviewed]]);
    expect(seen.flatMap((e) => e.type === 'task.alert' && e.detail.startsWith('resumed after an update') ? [e.detail] : []))
      .toEqual(hold === 'paused' ? ['resumed after an update · started a fresh session'] : []);
  });

  it('leaves a filed review that ran and was paused to resume from its checkpoint, never filed anew', () => {
    const store = freshStore(), { bus } = recording(store);
    const loop = createReview({ store, bus, repo: REPO, start: vi.fn<StartTask>(), reviewerFor: () => '', saved: 'off', save: () => Promise.resolve() });
    try {
      const target = filed(store, 'blocked handoff', { state: 'done' });
      store.updateTask(target, { branch: 'handoff' });
      const job = fileReviewTask({ store, bus, start: () => undefined }, 'Review the handoff', 'review', { of: rowOf(store, target), from: 'handoff', inputState: { head: 'empty-head' }, persist: true });
      if (!job.ok) throw new Error(job.error);
      store.updateTask(job.value, { state: 'paused', branch: 'review/handoff', workerId: 'codex-9', summary: pausedOutcome(FOR_AN_UPDATE) });
      expect(loop.resumeFiled(job.value)).toBeNull();
    } finally { loop.stop(); store.close(); }
  });

  it.each([
    { short: true, readable: true }, { short: false, readable: true },
    { short: true, readable: false }, { short: false, readable: false },
  ].flatMap((input) => ['restart', 'resume'].map((via) => ({ ...input, via }))))('ends a historical review without starting a worker on $via (short: $short, readable: $readable)', async ({ short, readable, via }) => {
    const store = freshStore();
    const { bus, seen } = recording(store);
    const goal = store.addGoal('batch renewal then table');
    if (!goal.ok) throw goal.error;
    const target = filed(store, 'blocked handoff', { state: 'done', goalId: goal.value });
    store.updateTask(target, { branch: 'handoff' });
    const brief = short ? 'Read the handoff.\n\nThis is a short reviewer job. Read only the supplied evidence.' : 'Review the handoff';
    const job = fileReviewTask({ store, bus, start: () => undefined }, brief, 'review', { of: rowOf(store, target), from: 'handoff', inputState: { head: 'empty-head' }, persist: true });
    if (!job.ok) throw new Error(job.error);
    const read = vi.spyOn(branchDiff, 'reviewChanges').mockResolvedValue(readable ? ok([]) : err('saved diff unavailable'));
    const run = vi.fn<TaskRunner['run']>(() => new Promise(() => undefined));
    const start = vi.fn<StartTask>();
    const loop = createReview({ store, bus, repo: REPO, start, reviewerFor: () => '', saved: 'off', save: () => Promise.resolve() });
    try {
      const restartReview = (): void => {
        goOn(afterRestart(store, bus, REPO, {}), { store, bus, updated: [], resume: () => Promise.resolve(), refile: loop.resumeFiled, ...queueAfterRestart({ runner: { run, resume: vi.fn() }, assign: { rank: () => [], pin: () => ok('') }, offers: () => [] }, { store, bus, repo: REPO }) });
      };
      if (via === 'restart') restartReview();
      else {
        store.updateTask(job.value, { state: 'paused', summary: pausedOutcome(FOR_AN_UPDATE) });
        expect(loop.resumeFiled(job.value)).toEqual(ok(`task #${job.value} is checking changes before restarting from handoff, as it was filed`));
        expect(loop.resumeFiled(job.value)).toEqual(ok(`task #${job.value} is already starting as it was filed`));
      }
      const detail = readable ? 'review: none · no changes to review' : 'cannot read the diff: saved diff unavailable';
      await vi.waitFor(() => { expect(rowOf(store, job.value)).toMatchObject({ state: 'failed', summary: detail }); });
      expect([run.mock.calls, start.mock.calls]).toEqual([[], []]);
      expect(rowOf(store, job.value)).toMatchObject({ id: job.value, brief, reviewOf: target });
      expect(read.mock.calls[0]?.[1]).toBe(REPO);
      if (readable) expect(rowOf(store, target).lastAction).toContain(detail);
      expect(seen.filter((e) => e.type === 'task.reviewed' || e.type === 'task.unreviewed')).toEqual([]);
      const alertsBeforeRestart = alerts(seen);
      restartReview();
      expect(rowOf(store, job.value)).toMatchObject({ state: 'failed', summary: detail });
      expect(read).toHaveBeenCalledTimes(1);
      expect(alerts(seen)).toEqual(alertsBeforeRestart);
      expect(seen.filter((e) => e.type === 'task.failed' && e.taskId === job.value)).toMatchObject([{ message: detail }]);
    } finally { loop.stop(); store.close(); }
  });

  // Bug B (2026-10-28): g187's full review #2423, filed queued as the fallback for a short job an update paused, sat with
  // no worker through nine restarts — the review loop that filed it died with its daemon — until a person's /resume.
  it('starts a review filed and never started, on any dial, as /resume does', () => {
    const { store, bus, seen } = bootHarness(REPO);
    const reviewed = filed(store, 'add a README', { state: 'done' });
    expect(store.updateTask(reviewed, { branch: 'reviewed-change' }).ok).toBe(true);
    const asked = fileReviewTask({ store, bus, start: () => undefined }, 'Review the README change', 'review', { of: rowOf(store, reviewed), from: 'reviewed-change', persist: true });
    if (!asked.ok) throw new Error(asked.error);
    const review = asked.value;
    filed(store, 'Review a change already under review', { state: 'running', reviewOf: reviewed, workerId: 'w-2' });
    const refiled: string[] = [];
    const before = store.task(review);
    expect(taskOwnership(store, rowOf(store, review)).owners).toEqual([
      { kind: 'blocker', key: review, reason: `waiting for the review loop to restart #${review} as it was filed` },
    ]);
    const restarted = afterRestart(store, bus, REPO, {});
    expect(store.task(review)).toEqual(before);
    expect(seen.filter((event) => event.type === 'task.alert' && event.taskId === review)).toEqual([]);
    goOn(restarted, { store, bus, resume: () => Promise.resolve(), refile: (id) => { refiled.push(id); }, updated: [] });
    expect(refiled).toEqual([review]);
  });

  // Front-door E4: a restart closed 23 of #2085's cards and its row said only "paused by a restart". The pause names
  // the decisions its cards were waiting on, once each.
  it('says on the pause the decisions its cards were waiting on, once each', () => {
    const store = freshStore();
    const { bus, seen } = recording(store);
    const running = filed(store, 'research merge queues', { state: 'running', workerId: 'w-1' });
    for (const [questionId, text] of [['q1', `#${running} wants to reach graphite.dev`], ['q2', `#${running} wants to reach graphite.dev`]]) bus.emit({ type: 'question.asked', questionId: questionId ?? '', text: text ?? '', options: ['allow', 'deny'], taskId: running });
    afterRestart(store, bus, REPO, {});
    const why = 'by a restart with 1 decision open (wants to reach graphite.dev), asked again when it resumes';
    expect(rowOf(store, running).summary).toBe(`paused ${why} — /resume ${running}`);
    expect(pauseOf(seen, running)).toEqual({ why, lift: `/resume ${running}` });
  });

  // Task row 128: an update paused each task at its checkpoint, for itself, and nobody but Briefy stopped them.
  it.each(['paused', 'queued'])('takes up update-held %s work on any dial, and leaves user pauses, stops and stranded work alone', (state) => {
    const store = freshStore();
    const { bus, seen } = recording();
    const checkpoint = JSON.stringify({ done: ['read the code'], next: ['fix recovery'] });
    const forUpdate = filed(store, 'add a README', { state, summary: pausedOutcome(FOR_AN_UPDATE), goalId: 'g1', workerId: 'w-1' });
    store.updateTask(forUpdate, { checkpoint, branch: 'feat/recovery' });
    const userPaused = filed(store, 'what counts as done?', { state: 'paused', summary: pausedOutcome('by you') });
    const stopped = filed(store, 'leave this stopped', { state: 'failed', summary: pausedOutcome(FOR_AN_UPDATE) });
    const stranded = filed(store, 'answer its lost card', { state: 'queued', lastAction: 'plan profile — answer the card to start' });
    const cut = afterRestart(store, bus, REPO, {});
    expect(cut.cut).toEqual([]);
    const updated = pausedForUpdate(store);
    expect(updated).toEqual([forUpdate]);
    const resumed: string[] = [];
    goOn(cut, { store, bus, resume: (id) => Promise.resolve(void resumed.push(id)), updated });
    expect(resumed).toEqual([forUpdate]);
    expect(rowOf(store, forUpdate)).toMatchObject({ state: 'paused', summary: pausedOutcome(FOR_AN_UPDATE), checkpoint, branch: 'feat/recovery', goalId: 'g1' });
    expect(rowOf(store, userPaused)).toMatchObject({ state: 'paused', summary: pausedOutcome('by you') });
    expect(rowOf(store, stopped)).toMatchObject({ state: 'failed', summary: pausedOutcome(FOR_AN_UPDATE) });
    expect(alerts(seen).filter((e) => e.startsWith('task.alert:'))).toEqual([`task.alert:${stranded}`]);
    expect(rowOf(store, stranded).lastAction).toContain(`/resume ${stranded}`);
    if (state === 'queued') expect(pauseOf(seen, forUpdate)).toEqual({ why: FOR_AN_UPDATE, lift: `/resume ${forUpdate}` });
  });

  // S262: #1338, g133's review of #1313, was paused for an update before it ran and taken up by the next daemon — back
  // to its goal, which never starts a review, so it sat queued 7 h. Each starts once, from where it was filed.
  it.each(['paused', 'queued'])('starts a goal’s review and fixes held %s for an update from where they were filed, and hands the goal its own task', async (state) => {
    vi.spyOn(branchDiff, 'reviewChanges').mockResolvedValue(ok([{ file: 'src/login.ts', added: 1, removed: 0 }]));
    const store = freshStore();
    const { bus } = recording();
    const g = store.addGoal('ship the login');
    if (!g.ok) throw g.error;
    const forUpdate = { goalId: g.value, state, summary: pausedOutcome(FOR_AN_UPDATE) } as const;
    const [x, y] = [filed(store, 'add the login', { goalId: g.value, state: 'done', adapter: 'codex' }), filed(store, 'add the logout', { goalId: g.value, state: 'done' })];
    store.updateTask(x, { branch: 'feat/x', model: 'gpt-5.5' });
    store.updateTask(y, { branch: 'feat/y' });
    const review = store.addTask('review #x', 'review');
    if (!review.ok) throw review.error;
    store.updateTask(review.value, { repo: REPO, reviewOf: x, ...forUpdate });
    store.updateTask(filed(store, 'fix round one', { goalId: g.value, reviewOf: review.value, state: 'done' }), { branch: 'feat/fix-1' });
    const fixAfterLanded = filed(store, 'fix round two', { reviewOf: review.value, ...forUpdate });
    const fixOfOneCall = filed(store, 'fix the logout', { reviewOf: y, ...forUpdate });
    filed(store, 'add the signup', forUpdate);
    const starts: Parameters<StartTask>[] = [];
    const relaunched: string[] = [];
    let resumes = 0;
    const loop = createReview({ store, bus, start: (...a) => { starts.push(a); }, reviewerFor: () => '', saved: 'off', save: () => Promise.resolve(), repo: '' });
    const runner = { resume: () => { resumes += 1; return Promise.resolve(err('not a checkpoint')); }, resumable: (id: string) => ok(rowOf(store, id)) };
    afterRestart(store, bus, REPO, {});
    const updated = pausedForUpdate(store);

    goOn({ cut: [], queued: [] }, { store, bus, updated, resume: (id) => Promise.resolve(resumeOn({ runner, relaunch: (t) => backToGoal({ store, bus }, t, (goal) => { relaunched.push(goal); }), refile: loop.resumeFiled }, id, '')) });

    await vi.waitFor(() => { expect(starts).toHaveLength(3); });
    expect(starts).toEqual([
      [fixAfterLanded, 'fix round two', 'implement', { from: 'feat/fix-1' }],
      [fixOfOneCall, 'fix the logout', 'implement', { from: 'feat/y' }],
      [review.value, 'review #x', 'review', { from: 'feat/x', against: 'codex:gpt-5.5' }],
    ]);
    expect(relaunched).toEqual([g.value]);
    expect(resumes).toBe(0);
    for (const id of updated) expect(rowOf(store, id)).toMatchObject({ state: 'queued', summary: '' });
    loop.stop();
  });

  // #775: an update paused work outside the first folder, and it stayed paused until a client opened that repo.
  it('attaches update-paused work in other repos once, skips attached repos and reports an attach that failed', async () => {
    const store = freshStore();
    const updated = { state: 'paused', summary: pausedOutcome(FOR_AN_UPDATE) } as const;
    filed(store, 'add a README', { ...updated, state: 'queued', repo: '/repos/b' });
    filed(store, 'what counts as done?', { state: 'paused', summary: pausedOutcome('by you'), repo: '/repos/c' });
    const held = new Set([REPO]);
    const attached: string[] = [];
    const said: string[] = [];
    const log = (line: string): void => { said.push(line); };
    const repos = {
      of: (repo: string) => (held.has(repo) ? {} : null),
      attach: (repo: string) => {
        attached.push(repo);
        if (repo === '/repos/d') return Promise.resolve(err('no such folder'));
        held.add(repo);
        return Promise.resolve(ok({}));
      },
    };
    expect(goOnEverywhere(store, repos, log)).toEqual(['/repos/b']);
    expect(attached).toEqual(['/repos/b']);

    // B is now attached; another row there does not boot it again. Two rows in the missing repo ask only once.
    for (const [brief, repo] of [['add a LICENSE', '/repos/b'], ['add a CHANGELOG', '/repos/d'], ['add a notice', '/repos/d']] as const) filed(store, brief, { ...updated, repo });
    expect(goOnEverywhere(store, repos, log)).toEqual(['/repos/d']);
    await Promise.resolve();
    expect(attached).toEqual(['/repos/b', '/repos/d']);
    expect(said).toEqual(['the work an update paused in /repos/d did not go on: no such folder']);
    // …and a repo where a `/merge` answered as taken was left boots too: nobody need walk in for it to go on.
    store.keepLater('cut-1', '/repos/e', '/merge 5');
    expect(goOnEverywhere(store, repos, log)).toEqual(['/repos/d', '/repos/e']);
  });

  it('logs a rejected boot attach once with its repo and cause', async () => {
    const store = freshStore();
    filed(store, 'add a README', { state: 'paused', summary: pausedOutcome(FOR_AN_UPDATE) });
    const said: string[] = [];
    goOnEverywhere(store, {
      of: () => null,
      attach: () => Promise.reject(new Error('boot failed')),
    }, (line) => { said.push(line); });
    await Promise.resolve();
    await Promise.resolve();
    expect(said).toEqual(['the work an update paused in /repos/a did not go on: Error: boot failed']);
  });
});

// 2026-11-20: a crash while two native runs waited for their vendor's window left both tasks claimed by runs that had
// never started an agent. Every boot paused and resumed them, and each resume queued the row, was refused and said
// nothing: neither ran again.
describe('a task the last daemon left claimed by its native run', () => {
  const START = { workerId: 'native-1', leg: 'leg-1', runtime: { version: '1.0.0', sha256: 'a'.repeat(64) } };
  /** Task 1 as a daemon that ended under it leaves it — running, its claim saved with the startup attempts its assignment
   *  recorded — and the daemon after it. */
  const leftClaimed = async (attempts: number): Promise<{ readonly next: Booted; readonly sent: readonly string[] }> => {
    quietBoots();
    const sent: string[] = [];
    const adapter = adapterOf(() => async function* (input: string) { sent.push(input); yield await Promise.resolve(reportEvent('inspected it')); });
    const options = { cwd: await tempRepo(), db: join(await tempDir(), 'claimed.db'), adapters: [adapter], auth: NO_AUTH, preferred: null, workers: 'cold', dial: 'auto-edits' } as const;
    const first = await mustBoot(options);
    first.store.ensureTask('1', 'inspect the code', 'investigate');
    first.store.updateTask('1', { state: 'running', workerId: START.workerId });
    const ended = await withTaskOwner(first.store, '1', () => {
      const claim = claimNativeAssignment(first, '1', START);
      if (!claim.ok || claim.value.evidence === undefined) throw new Error('the run was not claimed');
      for (let attempt = 0; attempt < attempts; attempt += 1) expect(claim.value.evidence.begin('request').ok).toBe(true);
      return Promise.resolve(err('the daemon ended'));
    });
    expect(ended.ok).toBe(false);
    await first.stop();
    return { next: await mustBoot(options), sent };
  };

  it.each([
    ['runs again by itself after a restart where its record proves no agent was ever started', 0],
    ['is taken over where an agent may have started: the sweep at start stopped what the last daemon left', 1],
  ])('%s', async (_name, attempts) => {
    const { next, sent } = await leftClaimed(attempts);
    try {
      expect(await until(() => rowOf(next.store, '1').state === 'done', 10_000)).toBe(true);
      expect([rowOf(next.store, '1').ownerToken ?? '', sent.length]).toEqual(['', 1]);
    } finally { await next.stop(); }
  });
});

// A leg lost to a restart left its claim on the day's key tokens open, and every other task met it for a day.
describe('spend reservations a restart finds', () => {
  const claimed = (store: Store, taskId: string): number => {

    // A day wide enough for four whole task budgets: this is about what a restart finds, not who fitted.
    const made = reserveDayTokens(store, reservationIdentity(store, taskId), BUDGET.perDayUsd * 2, Date.now());
    if (!made.ok || made.value.id === null) throw new Error('no reservation was made');
    return made.value.id;
  };
  const open = (store: Store): readonly string[] => { const rows = store.spendReservations(); if (!rows.ok) throw rows.error; return rows.value.map((r) => r.taskId); };

  /** A daemon's start over the store file `db`, with no repo attached yet. */
  const started = async (db: string): Promise<Shared> => { quietBoots(); return sharedOn({ cwd: await tempDir(), db, auth: NO_AUTH, workers: 'none', preferred: null }); };

  // A claim whose leg never installed a producer made no call, yet a restart closed it as unknown and counted it all day.
  it('settles exact closed producer evidence and a claim no call opened under, and closes every other as unknown, still counted', async () => {
    const db = join(await tempDir(), 'claims.db'), before = freshStore(db);
    claimed(before, 'lost'); claimed(before, 'unaccounted'); claimed(before, 'live'); claimed(before, 'gone'); claimed(before, 'idle');
    closedProducer(before, reservationIdentity(before, 'lost'));
    for (const taskId of ['unaccounted', 'live', 'gone']) { expect(before.beginSpendDispatch(reservationIdentity(before, taskId)).ok).toBe(true); openCall(before, reservationIdentity(before, taskId)); }
    before.close();
    for (let boot = 0; boot < 2; boot += 1) {
      const shared = await started(db);
      try {
        const unknown = shared.store.unknownReservations();
        expect([open(shared.store), unknown.ok && unknown.value.map((r) => r.taskId)]).toEqual([[], ['unaccounted', 'live', 'gone']]);
      } finally { await shared.close(); }
    }
  });

  // A repo attached beside running work closed the claims of the legs the daemon ran, so each one's next call was refused.
  it('leaves the claims of the work this daemon runs open when another repo attaches', async () => {
    const db = join(await tempDir(), 'live.db'), shared = await started(db);
    try {
      claimed(shared.store, 'running');
      const attached = await attachedTo(shared, { cwd: await tempRepo(), db, auth: NO_AUTH, workers: 'none', preferred: null });
      expect([open(shared.store), shared.store.unknownReservations()]).toEqual([['running'], ok([])]);
      await attached.stop();
    } finally { await shared.close(); }
  });
});

// A fix nothing else starts (not its goal, not the review loop) is carried back by itself only from the start it kept
// and while the work it fixes is not let go of; a review is never carried back, and a fix whose start was lost waits.
describe('a fix a stop left queued, at the next start', () => {
  const SHA = 'c0ffee'.padEnd(40, '0');
  it('is carried back from its kept start unless its work was removed, its start was lost, or it is a review', () => {
    const store = freshStore();
    const { bus } = recording(store);
    try {
      const work = filed(store, 'the work the PR holds', { state: 'done' });
      const kept = filed(store, 'fix what the comment asks', { reviewOf: 'pr:12', base: SHA });
      const ofRemoved = filed(store, 'fix the PR of removed work', { reviewOf: work, base: SHA });
      const lost = filed(store, 'fix what another comment asks', { reviewOf: 'pr:13', base: '' });
      const review = store.addTask('review the gone task', 'review');
      if (!review.ok) throw review.error;
      store.updateTask(review.value, { repo: REPO, base: SHA, reviewOf: '999' });
      markRemoved(store, work);
      expect(afterRestart(store, bus, REPO, {}).queued.map((r) => r.id)).toEqual([kept]);
      expect([ofRemoved, lost, review.value].map((id) => rowOf(store, id).lastAction)).toEqual([
        `not started — task #${ofRemoved} is not resumed: you removed it from the board — /merge ${work} lands it`,
        `not started — task #${lost} cannot start: where it was to start from was not kept, and cut from main it would not hold what it fixes`,
        `waiting — briefy restarted before anyone picked this up; /resume ${review.value} starts it as you wrote it`,
      ]);
    } finally { store.close(); }
  });
});
