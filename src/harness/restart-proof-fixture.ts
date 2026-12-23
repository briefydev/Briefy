// The existing restart harness's wire proof and invariant readers. Nothing here takes ownership or repairs rows.
import { z } from 'zod';
import { existsSync } from 'node:fs';
import { namesWayBack } from '../core/board.js';
import { lifecycleState } from '../core/lifecycle.js';
import type { Semaphore } from '../core/semaphore.js';
import { toError, type Result } from '../core/result.js';
import { openDb } from '../memory/db.js';
import type { Store } from '../memory/store.js';
import type { RowWrite } from '../memory/store-transitions.js';
import type { Booted } from './boot.js';
import { rowWait } from './row-wait.js';
import { ownsWork } from './work-owner.js';
import { idsOf } from './landing.js';
import type { TaskRunner } from './tasks.js';

export const PROCESS_CUTS = [
  'running', 'verifying', 'task-receipt', 'task-uncommitted', 'task-committed',
  'goal-receipt', 'goal-uncommitted', 'goal-committed',
  'pr-uncommitted', 'pr-committed', 'shutdown',
] as const;
export const invariantCounts = z.object({
  requests: z.number(), ownershipChecks: z.number(), duplicateAttempts: z.number(),
  recordedStateChecks: z.number(), terminalStateChecks: z.number(), completionEvidenceChecks: z.number(),
  bootRepairs: z.number(), queuedReasonChecks: z.number(), ownerNegativeControls: z.number(), taskOwnerNegativeControls: z.number(),
  unownedRequests: z.number(), duplicatePrimaryOwners: z.number(),
  lostRecordedStates: z.number(), completionEvidenceViolations: z.number(),
});
type Counts = z.infer<typeof invariantCounts>;
export const processProof = z.object({
  phase: z.enum(['kill', 'restarted']), seed: z.number(), cut: z.enum(PROCESS_CUTS),
  owner: z.string(), recorded: z.string(), counts: invariantCounts,
});
export type Proof = z.infer<typeof processProof>;
/** What a fake daemon does, in order. `start` is everything before its own code runs, so only the parent sees it begin. */
export type Step = 'start' | 'repo' | 'boot' | 'seed' | 'attach' | 'second attach' | 'task' | 'goal' | 'stop';
/** The line a fake daemon writes to stderr as it begins a step. */
export const stepMark = (step: Step, at: number): string => `step ${String(at)} ${step}\n`;
const STEP_MARK = /^step (\d+) (.+)\n/gmu;
/** Where a daemon spawned at `from` had got to by `until`, how long each step took, and what else it wrote. */
export const stepsOf = (stderr: string, from: number, until: number): string => {
  const marks = [{ step: 'start', at: from }, ...[...stderr.matchAll(STEP_MARK)].map(([, at, step = '']) => ({ step, at: Number(at) }))];
  const took = marks.map(({ step, at }, i) => `${step} ${String((marks[i + 1]?.at ?? until) - at)} ms`);
  return `in step ${took.at(-1) ?? ''}; before it: ${took.slice(0, -1).join(', ') || 'nothing'}\n${stderr.replace(STEP_MARK, '')}`;
};
export const value = <T, E>(r: Result<T, E>): T => { if (!r.ok) throw toError(r.error); return r.value; };
export const countsOf = (): Counts => ({
  bootRepairs: 0, queuedReasonChecks: 0, ownerNegativeControls: 0, taskOwnerNegativeControls: 0,
  requests: 0, ownershipChecks: 0, duplicateAttempts: 0, recordedStateChecks: 0, terminalStateChecks: 0, completionEvidenceChecks: 0,
  unownedRequests: 0, duplicatePrimaryOwners: 0, lostRecordedStates: 0, completionEvidenceViolations: 0,
});
export const snapshot = (path: string): string => {
  const raw = openDb(path);
  try {
    return JSON.stringify({
      tasks: raw.prepare('SELECT * FROM tasks ORDER BY id').all(), goals: raw.prepare('SELECT * FROM goals ORDER BY id').all(),
      prs: raw.prepare('SELECT * FROM prs ORDER BY work_id').all(), events: raw.prepare('SELECT * FROM events ORDER BY seq').all(),
      receipts: raw.prepare('SELECT * FROM receipts ORDER BY key').all(), tapes: raw.prepare('SELECT * FROM tapes ORDER BY task_id').all(),
    });
  } finally { raw.close(); }
};
const terminal = new Set(['done', 'merged', 'failed', 'dropped']);

const auditEvidence = (store: Store, counts: Counts): void => {
  const events = value(store.recent(['task.done', 'goal.done'], Number.MAX_SAFE_INTEGER));
  for (const event of events) {
    counts.completionEvidenceChecks += 1;
    const write: RowWrite | null = event.type === 'task.done'
      ? { kind: 'task', id: event.taskId, patch: { state: 'done' } }
      : event.type === 'goal.done' ? { kind: 'goal', id: event.goalId, patch: { state: 'done', summary: event.summary } } : null;
    // Validate the recorded outcome: later merge-status messages may update a goal's display summary.
    // Same-state validation re-reads the complete receipt contract, including request, worker and report.
    if (write === null || !store.checkRowEvent(write, { ...event, repo: event.repo ?? '' }).ok) counts.completionEvidenceViolations += 1;
  }
  const completed = new Set(events.flatMap((e) => e.type === 'task.done' ? [e.taskId] : e.type === 'goal.done' ? [e.goalId] : []));
  for (const row of [...value(store.tasks()), ...value(store.goals())]) {
    if (row.state === 'done' && !completed.has(row.id)) counts.completionEvidenceViolations += 1;
  }
};

const ownerChecked = (counts: Counts, owner: { readonly present: boolean; readonly label: string }): void => {
  counts.requests += 1; counts.ownershipChecks += 1;
  if (!owner.present) { counts.unownedRequests += 1; process.stderr.write(`unowned ${owner.label}\n`); }
};
type TaskOwners = Pick<Booted, 'store' | 'asker'> & { readonly runner: Pick<TaskRunner, 'running'> | null };
const taskOwner = (b: TaskOwners, id: string): boolean => ownsWork(b.store, 'task', id) && b.runner?.running(id) === true;
const namedBlocker = (b: TaskOwners, row: Parameters<typeof rowWait>[0]): boolean => {
  if (row.state === 'paused') return row.summary.includes('/resume');
  if (row.state === 'blocked') {
    const dependencies = idsOf(row.dependsOn);
    return dependencies.length > 0 && dependencies.every((id) => value(b.store.task(id)) !== null);
  }
  return namesWayBack(row) || b.asker.pending().some((card) => card.taskId === row.id);
};
export const auditTasks = (b: TaskOwners, counts: Counts, owns = (id: string): boolean => taskOwner(b, id)): void => {
  for (const row of value(b.store.tasks())) {
    if (!lifecycleState('task', row.state) || terminal.has(row.state)) continue;
    const primary = ownsWork(b.store, 'task', row.id);
    if (primary !== (b.runner?.running(row.id) ?? false)) counts.duplicatePrimaryOwners += 1;
    // Queue words describe a wait; only an admitted runner or an explicit blocker owns it.
    ownerChecked(counts, { present: owns(row.id) || namedBlocker(b, row), label: `task ${row.id}: ${row.state} ${row.lastAction}` });
  }
};
const auditGoals = (b: Booted, counts: Counts, owns = b.goals?.owns): void => {
  for (const row of value(b.store.goals())) if (!terminal.has(row.state)) ownerChecked(counts, { present: owns?.(row.id) === true, label: `goal ${row.id}` });
};
const auditPrs = (b: Booted, counts: Counts, owns = b.prs.owns): void => {
  for (const row of value(b.store.prsOf(b.repo))) if (['open', 'waiting'].includes(row.state)) ownerChecked(counts, { present: owns(row.workId), label: `PR ${row.workId}` });
};
const auditQueued = (b: Booted, counts: Counts, slots: Semaphore): void => {
  const row = value(b.store.task('4'));
  counts.queuedReasonChecks += 1;
  if (row?.state !== 'queued' || rowWait(row)?.kind !== 'capacity' || slots.positionOf('4') === 0
    || slots.blockedBy('4') === '' || slots.heldBy('4') !== '' || !taskOwner(b, '4')) {
    counts.unownedRequests += 1;
    process.stderr.write(`lost queue reason: ${JSON.stringify(row)}\n`);
  }
};
export const audit = (b: Booted, counts: Counts, slots: Semaphore): void => {
  auditTasks(b, counts); auditGoals(b, counts); auditPrs(b, counts); auditQueued(b, counts, slots); auditEvidence(b.store, counts);
};

/** Remove each scheduler's ownership query: a live repository attachment must not hide the missing owner. */
export const negativeControls = (b: Booted, counts: Counts): void => {
  for (const check of [auditTasks, auditGoals, auditPrs]) {
    const baseline = countsOf(), missing = countsOf();
    check(b, baseline); check(b, missing, () => false);
    if (baseline.requests === 0) continue;
    const expectedMissing = check === auditTasks
      ? value(b.store.tasks()).filter((row) => lifecycleState('task', row.state) && !terminal.has(row.state) && !namedBlocker(b, row)).length
      : baseline.requests;
    if (baseline.unownedRequests !== 0 || expectedMissing === 0 || missing.unownedRequests !== expectedMissing) throw new Error('ownership audit is vacuous');
    counts.ownerNegativeControls += 1;
    if (check === auditTasks) counts.taskOwnerNegativeControls += 1;
  }
};

// Compare against the pre-kill record after the FIRST real attachment repair. Mutable execution fields are
// checked through lifecycle/evidence audits; held rows, request metadata, receipts and old events must survive.
const recordedSchema = z.object({
  tasks: z.array(z.record(z.string(), z.unknown())), goals: z.array(z.record(z.string(), z.unknown())),
  prs: z.array(z.record(z.string(), z.unknown())), events: z.array(z.record(z.string(), z.unknown())),
  receipts: z.array(z.record(z.string(), z.unknown())), tapes: z.array(z.record(z.string(), z.unknown())),
});
type RecordedRow = Record<string, unknown>;
const compareRows = (before: readonly RecordedRow[], after: readonly RecordedRow[], projection: { readonly id: string; readonly fields: (r: RecordedRow) => readonly string[] }, counts: Counts): void => {
  const { id, fields } = projection;
  for (const row of before) {
    const found = after.find((r) => r[id] === row[id]);
    for (const field of fields(row)) {
      counts.recordedStateChecks += 1;
      if (JSON.stringify(row[field]) !== JSON.stringify(found?.[field])) {
        counts.lostRecordedStates += 1;
        process.stderr.write(`lost recorded ${String(row[id])}.${field}: ${JSON.stringify(row[field])} -> ${JSON.stringify(found?.[field])}\n`);
      }
    }
  }
};
const eventOwner = z.object({ taskId: z.string().optional(), goalId: z.string().optional() });
const completionHistory = (events: readonly RecordedRow[], kind: 'task' | 'goal', id: unknown): readonly unknown[] =>
  events.filter((event) => [`${kind}.done`, kind === 'task' ? 'task.started' : 'goal.resumed'].includes(String(event['type']))
    && eventOwner.parse(JSON.parse(String(event['body'])))[kind === 'task' ? 'taskId' : 'goalId'] === id).map((event) => event['seq']);
/** The board's count of a task's branch (`row-news.ts`), read from git after the task reports. */
const CHANGE_COUNTS = new Set(['change_added', 'change_removed', 'change_files']);
const terminalFields = (row: RecordedRow, after: readonly RecordedRow[]): readonly string[] => {
  const current = after.find((r) => r['id'] === row['id']), path = row['worktree'];
  // results.ts clears a reclaimed checkout; the branch and every outcome field still have to survive.
  const reclaimed = typeof path === 'string' && path !== '' && current?.['worktree'] === '' && !existsSync(path);
  // A kill as the task finishes can come before its count is read; the next boot may read it, never change one read.
  const uncounted = (key: string): boolean => CHANGE_COUNTS.has(key) && row[key] === null;
  return Object.keys(row).filter((key) => key !== 'updated_at' && !(key === 'worktree' && reclaimed) && !uncounted(key));
};

/** Committed outcomes cannot be reopened, rewritten or completed again by automatic recovery. */
export const preservedTerminals = (before: string, after: string, counts: Counts): void => {
  const old = recordedSchema.parse(JSON.parse(before)), now = recordedSchema.parse(JSON.parse(after));
  for (const kind of ['task', 'goal'] as const) {
    const table = kind === 'task' ? 'tasks' : 'goals';
    const finished = old[table].filter((row) => terminal.has(String(row['state'])));
    compareRows(finished, now[table], { id: 'id', fields: (row) => terminalFields(row, now[table]) }, counts);
    for (const row of finished) {
      counts.terminalStateChecks += 1; counts.completionEvidenceChecks += 1;
      if (JSON.stringify(completionHistory(old.events, kind, row['id'])) !== JSON.stringify(completionHistory(now.events, kind, row['id']))) {
        counts.lostRecordedStates += 1; counts.completionEvidenceViolations += 1;
        process.stderr.write(`replayed committed ${kind} ${String(row['id'])}\n`);
      }
    }
  }
};
export const preservedAfterBoot = (before: string, after: string, counts: Counts): void => {
  preservedTerminals(before, after, counts);
  const old = recordedSchema.parse(JSON.parse(before)), now = recordedSchema.parse(JSON.parse(after));
  compareRows(old.tasks, now.tasks, { id: 'id', fields: (row) => ['2', '3', '4', 'bad'].includes(String(row['id']))
    ? Object.keys(row).filter((key) => key !== 'updated_at' && !(row['id'] === '4' && key === 'last_action')) : ['id', 'brief', 'repo', 'goal_id', 'depends_on'] }, counts);
  compareRows(old.goals, now.goals, { id: 'id', fields: () => ['id', 'line', 'owner', 'plan', 'repo', 'branch', 'base', 'worktree'] }, counts);
  compareRows(old.prs, now.prs, { id: 'work_id', fields: () => ['work_id', 'repo', 'number', 'branch', 'base', 'pushed'] }, counts);
  for (const kind of ['events', 'receipts', 'tapes'] as const) compareRows(old[kind], now[kind], { id: kind === 'events' ? 'seq' : kind === 'receipts' ? 'key' : 'task_id', fields: Object.keys }, counts);
};
export const runningAtKill = (recorded: string): boolean => ['running', 'verifying'].includes(String(recordedSchema.parse(JSON.parse(recorded)).tasks.find((r) => r['id'] === '1')?.['state']));
