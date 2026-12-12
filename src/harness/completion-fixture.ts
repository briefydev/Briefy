// Scripted tests and evals have synthetic workers and revisions, but still need durable evidence.
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import type { CompletionRef } from '../core/completion.js';
import { goalIn, type Store, type TaskPatch, type TaskRow } from '../memory/store.js';
import { legacyGoal, saveGoalParts } from '../memory/goal-parts.js';
import { outOfCrew } from './crew.js';
import { attempt, type Result } from '../core/result.js';
import type { EventBus } from '../core/events.js';
import { goalDelivery, goalRequest, keepGoalCompletion } from '../memory/goal-completion.js';
import { completionRequest, keepCompletion } from '../memory/task-completion.js';
import { emptyReport, parseWorkerOutput, type Report } from '../workers/report.js';
import type { Verification } from './verify.js';

const SHA_LENGTH = 40;
/** A fixture with a real branch records the commit it stands on, as the runner does; one without stays synthetic. */
const revisionOf = (row: Pick<TaskRow, 'repo' | 'branch'>): Pick<CompletionRef, 'head' | 'tree'> => {
  const synthetic = { head: 'a'.repeat(SHA_LENGTH), tree: 'b'.repeat(SHA_LENGTH) };
  if (row.repo === null || row.branch === null || row.branch === '' || !existsSync(row.repo)) return synthetic;
  const read = spawnSync('git', ['-C', row.repo, 'rev-parse', `${row.branch}^{commit}`, `${row.branch}^{tree}`], { encoding: 'utf8' });
  const [head, tree] = read.status === 0 ? read.stdout.trim().split('\n') : [];
  return head === undefined || tree === undefined ? synthetic : { head, tree };
};
export const fakeCompletion = (store: Store, taskId: string, report: Report, worker: { readonly id: string; readonly verification?: Verification; readonly reportBody?: string }): CompletionRef => {
  const saved = store.updateTask(taskId, { workerId: worker.id });
  if (!saved.ok) throw saved.error;
  const read = store.task(taskId);
  if (!read.ok) throw read.error;
  if (read.value === null) throw new Error(`no task #${taskId}`);
  const row = read.value;
  const verification = worker.verification ?? { passed: true, checks: [] };
  const kept = keepCompletion(store, row, {
    request: completionRequest(store, row), ...revisionOf(row), workerId: worker.id,
    report: worker.reportBody ?? JSON.stringify(report), verification: { ...verification, checks: [...verification.checks] },
    disposition: verification.passed ? 'passing' : 'accepted',
  });
  if (!kept.ok) throw kept.error;
  return kept.value;
};

const claimOf = (row: TaskRow, summary: string | undefined): { readonly report: Report; readonly reportBody: string } => {
  const parsed = parseWorkerOutput(row.report);
  const report = parsed?.kind === 'report' ? { ...parsed, ...(summary === undefined ? {} : { summary }) } : emptyReport({ summary: row.summary, confidence: 1 });
  return { report, reportBody: parsed === null && row.report !== null ? row.report : JSON.stringify(report) };
};

/** What a fake finish writes on the row, and the verification its completion records — a passing one with no checks
 *  unless the test says what its checks ran and kept (`kept-saved.ts` reads them off the record). */
type DonePatch = TaskPatch & { readonly verification?: Verification };

/** Stage synthetic evidence before measuring the real guarded completion write. */
export const preparedDone = (store: Store, id: string, patch: DonePatch = {}, bus?: EventBus): ((at?: number) => Result<void, Error>) => {
  const { state, verification, ...metadata } = patch;
  if (state !== undefined && state !== 'done') throw new Error('fakeDone only seeds completion');
  const saved = store.updateTask(id, metadata);
  if (!saved.ok) throw saved.error;
  const read = store.task(id);
  if (!read.ok) throw read.error;
  if (read.value === null) throw new Error(`no task #${id}`);
  const row = read.value;
  const { report, reportBody } = claimOf(row, patch.summary);
  const workerId = row.workerId ?? 'w1';
  const completion = fakeCompletion(store, id, report, { id: workerId, reportBody, ...(verification === undefined ? {} : { verification }) });
  return (at) => attempt(() => {
    const written = store.writeRowEvent({ kind: 'task', id, patch: { state: 'done', report: reportBody, summary: report.summary } }, {
      type: 'task.done', taskId: id, summary: report.summary, confidence: report.confidence, workerId, completion,
      branch: row.branch ?? '', kept: { facts: 0, decisions: 0 }, firstDone: false, reviewOf: row.reviewOf, repo: row.repo ?? '', at: at ?? Date.now(),
    }, (event) => { bus?.inject(event); });
    if (!written.ok) throw written.error;
  });
};

/** Seed finished fake work through the real evidence door, never a test-only store bypass. */
export const fakeDone = (store: Store, id: string, patch: DonePatch = {}, bus?: EventBus): Result<void, Error> => attempt(() => {
  const written = preparedDone(store, id, patch, bus)();
  if (!written.ok) throw written.error;
});

/** A concurrent fake goal settlement, carrying evidence just like the real scheduler's. */
export const fakeGoalDone = (store: Store, id: string, summary: string): Result<void, Error> => attempt(() => {
  const read = store.goal(id);
  if (!read.ok) throw read.error;
  if (read.value === null) throw new Error(`no goal ${id}`);
  const row = read.value;
  const saved = keepGoalCompletion(store, row, { request: goalRequest(store, row), delivery: goalDelivery(store, row), revision: revisionOf(row), state: 'done', done: 0, failed: 0, notes: 0, report: row.report ?? '', summary, checks: { passed: true, text: 'synthetic goal checks' }, judgment: { verdict: 'met', gap: 'synthetic goal judgment' } });
  if (!saved.ok) throw saved.error;
  const written = store.writeRowEvent({ kind: 'goal', id, patch: { state: 'done', summary, report: row.report ?? '' } }, { type: 'goal.done', goalId: id, state: 'done', summary, done: 0, failed: 0, notes: 0, completion: saved.value, repo: row.repo ?? '', at: Date.now() }, () => undefined);
  if (!written.ok) throw written.error;
});

const resumeFake = (store: Store, row: TaskRow): void => {
  if (['blocked', 'dropped', 'paused', 'failed'].includes(row.state)) store.updateTask(row.id, { state: 'queued' });
};
/** Finish or resume scripted fake workers without replacing their reports with test headlines. */
export const fakeWorkerDone = (store: Store, id: string, bus: EventBus): Result<void, Error> => {
  const row = store.task(id);
  if (!row.ok) return row;
  if (row.value !== null) resumeFake(store, row.value);
  return fakeDone(store, id, row.value?.report === null ? { summary: `${id} landed` } : {}, bus);
};

/** A goal approved before Briefy kept its parts, its current work recorded as its required parts, as an older Briefy's
 *  parts card did. Such a goal is now judged from its tasks as they are (`goal-parts.ts partsOrRows`); tests and evals
 *  that need recorded parts on one record them here. */
export const recordLegacyParts = (o: { readonly store: Store; readonly bus: Pick<EventBus, 'inject'> }, goalId: string): number => {
  const row = goalIn(o.store, goalId), crew = o.store.goalTasks(goalId);
  if (row === undefined || !crew.ok || !legacyGoal(o.store, row)) throw new Error(`${goalId} has no legacy approval to record`);
  const work = crew.value.filter((task) => task.operation !== 'answer' && task.reviewOf === null && !outOfCrew(task));
  const parent = o.store.ensureWorkRequest({ kind: 'goal', id: row.id, at: row.at }, { repo: row.repo ?? '', input: row.line });
  if (!parent.ok) throw parent.error;
  const planReceipt = saveGoalParts(o.store, { kind: 'goal-parts', goal: { id: row.id, at: row.at, repo: row.repo ?? '' }, parent: parent.value, owner: row.owner,
    basis: `recovery:${row.id}`, source: 'recovery', previous: [], parts: work.map((task) => ({ text: task.brief, task: { id: task.id, at: task.at }, spec: { line: task.brief, mode: task.mode } })) });
  const kept = o.store.writeRowEvent({ kind: 'goal', id: row.id, patch: {} }, { type: 'goal.parts-recorded', goalId: row.id, planReceipt, source: 'recovery', repo: row.repo ?? '', at: Date.now() }, o.bus.inject);
  if (!kept.ok) throw kept.error;
  return work.length;
};
