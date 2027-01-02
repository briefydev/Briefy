// Task-owned correction limits outlive routes and runners; an issued correction is never a replay grant.
import { z } from 'zod';
import { attempt, type Result } from '../core/result.js';
import { transact, type Db } from './db.js';
import { taskRequest } from './task-completion.js';
import { taskOwnerPatch, taskRetryRun, guardTaskRetryOwner } from './task-owner.js';
import type { TaskPatch, TaskStore } from './store-tasks.js';
import type { EventLog } from './store-events.js';
import type { Store } from './store.js';

const stateSchema = z.object({ revision: z.number().int().nonnegative(), known: z.boolean(), retries: z.number().int().nonnegative(), refused: z.string(), startup: z.number().int().nonnegative(), startupRetried: z.boolean(), disputed: z.boolean(), rewritten: z.boolean(), reportRetried: z.boolean(), status: z.enum(['clear', 'failed', 'issued']), grant: z.string(), activeRun: z.string(), /** What the issued correction tells its worker beyond the task's own words; absent where no record keeps it. Optional, not
 *  defaulted: a row written before it must read back as the same text its update is compared with. */ sent: z.string().optional(),
  /** The judge's answer, by check, to whether the task asked for a check red before it began to pass, and the hash of what
   *  it read of the task (`harness/recourse.ts setApart`): one question while that stands. */
  wanted: z.object({ of: z.string(), asked: z.record(z.string(), z.boolean()) }).optional(),
  /** The headline of each round that left work on the branch, oldest first (`harness/readied.ts overRounds`). */
  rounds: z.array(z.string()).optional(),
  /** Reds not told apart from the same checks' reds before the task were sent back once (`harness/recourse.ts
   *  unreadOnce`): once in the task's life, so every round after it holds. */
  unreadSent: z.boolean().optional() });
export type RetryState = z.infer<typeof stateSchema>;
export type RetryIdentity = { readonly taskId: string; readonly taskAt: number; readonly stopRevision: number; readonly ownerRevision: number; readonly ownerToken: string; readonly request: string };
export type TaskRetryStore = {
  readonly taskRetries: (taskId: string) => Result<{ readonly identity: RetryIdentity; readonly state: RetryState }, Error>;
  readonly reportRetrySpent: (taskId: string) => Result<boolean, Error>;
  readonly endTaskRetryAttempt: (identity: RetryIdentity, run: string) => Result<void, Error>;
  /** A resumed task's corrections, started over; the one review follow-up a request has stays spent, and the judge's answers and the rounds' headlines stay. */
  readonly freshTaskRetries: (identity: RetryIdentity, expected: number) => Result<RetryState, Error>;
  readonly keepTaskRetries: (identity: RetryIdentity, expected: number, state: RetryState) => Result<RetryState, Error>;
};
const initial = ({ known }: { readonly known: boolean }): RetryState => ({ revision: 0, known, retries: 0, refused: '', startup: 0, startupRetried: false, disputed: false, rewritten: false, reportRetried: false, status: 'clear', grant: '', activeRun: '' });
const empty = JSON.stringify(initial({ known: true })), legacy = JSON.stringify(initial({ known: false }));
export const TASK_RETRIES_V62: readonly string[] = [
  'CREATE TABLE task_retry_state (task_id TEXT NOT NULL, task_at INTEGER NOT NULL, state TEXT NOT NULL, PRIMARY KEY(task_id, task_at))',
  `INSERT INTO task_retry_state SELECT id, at, '${legacy}' FROM tasks`,
  `CREATE TRIGGER task_retry_birth AFTER INSERT ON tasks BEGIN INSERT INTO task_retry_state VALUES (NEW.id, NEW.at, '${empty}'); END`,
];
type Deps = Pick<TaskStore, 'task'> & Pick<EventLog, 'events'> & Pick<Store, 'close'>;
const stateOf = (row: Record<string, unknown> | undefined): RetryState => {
  if (typeof row?.['state'] !== 'string') throw new Error('task correction limits are missing');
  const parsed: unknown = JSON.parse(row['state']);
  return stateSchema.parse(parsed);
};
const FLAGS = ['startupRetried', 'disputed', 'rewritten', 'reportRetried', 'unreadSent'] as const;
const IDENTITY = ['taskId', 'taskAt', 'stopRevision', 'ownerRevision', 'ownerToken', 'request'] as const;
const monotone = (before: RetryState, after: RetryState): boolean => after.known === before.known && after.retries >= before.retries && after.startup >= before.startup && FLAGS.every((key) => !before[key] || after[key]);
const guardIdentity = (identity: RetryIdentity, live: RetryIdentity, authority: TaskPatch): void => {
  if (!IDENTITY.every((key) => live[key] === identity[key])) throw new Error('task correction authority changed');
  if ((authority.expectedOwnerToken !== undefined && authority.expectedOwnerToken !== live.ownerToken) || (authority.expectedOwnerRevision !== undefined && authority.expectedOwnerRevision !== live.ownerRevision)) throw new Error('task correction owner changed');
};
export const taskRetryStore = (db: Db, stores: Deps): TaskRetryStore => {
  const read = db.prepare('SELECT state FROM task_retry_state WHERE task_id = ? AND task_at = ?');
  const related = db.prepare(`WITH RECURSIVE chain(id, at, replaces, replacement_id, short_request) AS (
    SELECT id, at, replaces, replacement_id, short_request FROM tasks WHERE id = ?
    UNION SELECT t.id, t.at, t.replaces, t.replacement_id, t.short_request FROM tasks t JOIN chain c
      ON ((t.id = c.replaces AND t.replacement_id = c.id) OR (t.replaces = c.id AND c.replacement_id = t.id))
      AND t.short_request = c.short_request
    ) SELECT r.state FROM chain c LEFT JOIN task_retry_state r ON r.task_id = c.id AND r.task_at = c.at`);
  // Replacement links preserve the request's allowance. Keep the charge on its actual task so diagnostics count it once.
  const reportSpent = (taskId: string): boolean => {
    const states = related.all(taskId).map(stateOf);
    if (states.some((state) => state.reportRetried)) return true;
    if (states.length === 0 || states.some((state) => !state.known)) throw new Error('the review follow-up allowance is unknown');
    return false;
  };
  const guardReportRetry = (taskId: string, before: RetryState, next: RetryState): void => {
    if (next.reportRetried && !before.reportRetried && reportSpent(taskId)) throw new Error('the review follow-up was already spent on this request');
  };
  const stopped = db.prepare('SELECT stop_reason FROM tasks WHERE id = ?');
  const save = db.prepare('UPDATE task_retry_state SET state = ? WHERE task_id = ? AND task_at = ? AND state = ?');
  const identityOf = (taskId: string): RetryIdentity => {
    const row = stores.task(taskId), request = taskRequest(stores, taskId);
    if (!row.ok) throw row.error;
    if (row.value === null) throw new Error('task correction identity is missing');
    if (!request.ok) throw request.error;
    return { taskId, taskAt: row.value.at, stopRevision: row.value.stopRevision ?? 0, ownerRevision: row.value.ownerRevision ?? 0, ownerToken: row.value.ownerToken ?? '', request: request.value };
  };
  const write = (identity: RetryIdentity, expected: number, nextOf: (before: RetryState) => RetryState): RetryState => {
    guardTaskRetryOwner(stores, identity.taskId);
    if (db.inTransaction()) throw new Error('correction admission requires its own durable commit');
    return transact(db, () => {
      if (stopped.get(identity.taskId)?.['stop_reason'] !== '') throw new Error('task correction is stopped');
      const live = identityOf(identity.taskId), authority = taskOwnerPatch(stores.close, identity.taskId, {});
      guardIdentity(identity, live, authority);
      const before = stateOf(read.get(identity.taskId, identity.taskAt)), state = nextOf(before);
      if (before.revision !== expected) throw new Error('task correction limits changed');
      const updated = { ...state, revision: before.revision + 1 };
      if (Number(save.run(JSON.stringify(updated), identity.taskId, identity.taskAt, JSON.stringify(before)).changes) !== 1) throw new Error('task correction update was refused');
      return updated;
    });
  };
  return {
    reportRetrySpent: (taskId) => attempt(() => reportSpent(taskId)),
    taskRetries: (taskId) => attempt(() => { const identity = identityOf(taskId); return { identity, state: stateOf(read.get(taskId, identity.taskAt)) }; }),
    endTaskRetryAttempt: (identity, run) => attempt(() => {
      if (db.inTransaction()) throw new Error('attempt closure requires its own durable commit');
      transact(db, () => {
        const live = identityOf(identity.taskId), before = stateOf(read.get(identity.taskId, identity.taskAt));
        if (run === '' || run !== taskRetryRun(stores, identity.taskId)) throw new Error('attempt closure has no live owner');
        if (live.taskAt !== identity.taskAt || live.ownerRevision !== identity.ownerRevision || live.ownerToken !== identity.ownerToken) throw new Error('attempt closure owner changed');
        if (before.status !== 'clear' || before.activeRun !== run) return;
        const next = { ...before, revision: before.revision + 1, activeRun: '' };
        if (Number(save.run(JSON.stringify(next), identity.taskId, identity.taskAt, JSON.stringify(before)).changes) !== 1) throw new Error('attempt closure was refused');
      });
    }),
    freshTaskRetries: (identity, expected) => attempt(() => write(identity, expected, (before) => ({ ...initial({ known: true }), reportRetried: before.reportRetried, ...(before.wanted === undefined ? {} : { wanted: before.wanted }), ...(before.rounds === undefined ? {} : { rounds: before.rounds }), ...(before.unreadSent === true ? { unreadSent: true } : {}) }))),
    keepTaskRetries: (identity, expected, next) => attempt(() => write(identity, expected, (before) => {
      const state = stateSchema.parse(next);
      guardReportRetry(identity.taskId, before, state);
      if (!before.known && state.status === 'issued') throw new Error('historic correction allowance is unknown');
      if (!monotone(before, state)) throw new Error('task correction limits changed');
      return state;
    })),
  };
};
