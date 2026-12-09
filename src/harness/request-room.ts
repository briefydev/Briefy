// **One request, one budget** (the architecture plan, "Budget and context": "One request has one total budget … A fresh
// session, new child task or changed request revision does not create a fresh allowance"; decisions 18-20, 2026-11-16).
// Here: which request a task spends, the allowance fixed on it, and what happens at its line — no new leg on any dial,
// the work kept and the row paused, one "carry on" card where somebody is asked, and the digest's line where nobody is.
import { isGoalId } from '../core/goal.js';
import { NO_DEADLINE } from './park.js';
import { err, ok, type Result } from '../core/result.js';
import type { Limits } from '../core/limits.js';
import type { EventBus, Stamped } from '../core/events.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import type { Store, TaskRow } from '../memory/store.js';
import { accountingParent, fileChild } from './accounting-parent.js';
import type { Asker } from './ask.js';
import { humanTokens } from './front-format.js';
import { carriesOn } from './goal-block.js';
import { log } from '../core/log.js';
import { requestRoomNow } from './spend-reservations.js';
import { allowanceUnavailable } from './spend.js';

/** The words a dispatch its request's allowance held is paused with (after `paused ` on its row). */
export const REQUEST_HELD = 'held by its request’s allowance';
const heldByTheRequest = (over: string): string => `— ${REQUEST_HELD}: ${over}; its work is kept`;
/** How far back the log is read for a level already said: a request's line is said once per level, restart or not. */
const LEVELS_READ = 500;
const LINE_CHARS = 80;

/** The work a task answers to, where it was filed before requests were bound at filing: a review's or a fix's task, a
 *  remainder's carried task, a goal. Null where it answers to none, or where that work is gone. */
type Parent = { readonly id: string; readonly repo?: string | null };
const taskParent = (store: Store, row: TaskRow): Parent | null => {
  const upId = row.reviewOf !== null && !row.reviewOf.startsWith('pr:') ? row.reviewOf : carriesOn(row);
  const up = upId === null ? null : store.task(upId);
  return up?.ok === true && up.value !== null ? { id: up.value.id, repo: up.value.repo } : null;
};
const goalParent = (store: Store, goalId: string | null): Parent | null => {
  const goal = goalId === null || !isGoalId(goalId) ? null : store.goal(goalId);
  return goal?.ok === true && goal.value !== null ? { id: goal.value.id, repo: goal.value.repo } : null;
};
const parentOf = (store: Store, row: TaskRow): Parent | null => taskParent(store, row) ?? goalParent(store, row.goalId);
const boundNow = (store: Store, work: TaskRow): Result<RequestIdentity, Error> => {
  const read = store.workRequest({ kind: 'task', id: work.id, at: work.at });
  if (!read.ok) return read;
  return read.value === null ? err(new Error('the task’s request did not bind')) : ok(read.value);
};

/** **The request a task spends**, established before its leg: the one bound to it when it was filed; else the request of
 *  the work it answers to, bound to it now (`accounting-parent.ts fileChild`, for rows filed before that); else a labelled
 *  root of its own. A request that cannot be read or bound is the error, and no leg starts: the plan's "if trusted state
 *  cannot be read or committed, deny new billable work". */
const requestOfTask = (store: Store, taskId: string): Result<RequestIdentity, Error> => {
  const row = store.task(taskId);
  if (!row.ok) return row;
  if (row.value === null) return err(new Error(`no task #${taskId} to charge`));
  const work = row.value, bound = store.workRequest({ kind: 'task', id: work.id, at: work.at });
  if (!bound.ok) return bound;
  if (bound.value !== null) return ok(bound.value);
  const parent = parentOf(store, work);
  if (parent === null) return accountingParent(store, work.repo ?? '', { taskId: work.id, taskAt: work.at });
  const tied = fileChild(store, parent, () => ok(work.id));
  return tied.ok ? boundNow(store, work) : tied;
};

/** The request with its allowance fixed (the stored one, or its kind's now) and one "carry on"'s amount. */
export type Admitted = { readonly request: RequestIdentity; readonly allowance: number; readonly step: number };
export const admittedRequest = (store: Store, taskId: string, limits: Pick<Limits, 'taskRequestTokens' | 'goalRequestTokens'>): Result<Admitted, Error> => {
  const request = requestOfTask(store, taskId);
  if (!request.ok) return request;
  const fixed = store.fixRequestAllowance(request.value, (kind) => (kind === 'goal' ? limits.goalRequestTokens : limits.taskRequestTokens));
  return fixed.ok ? ok({ request: request.value, ...fixed.value }) : fixed;
};

/** `asker` and `nobodyAsked`: who is asked "carry on" at a request's line, and whether nobody is (full-auto, a kept
 *  "never ask me"); absent, nobody is asked and the row waits as full-auto's does. `resumeHeld`: a task its request's
 *  allowance paused, carried on once you raised it (`tasks.ts resume`). The gate takes these three as its options. */
export type LimitDeps = { readonly store: Store; readonly bus: EventBus; readonly asker?: Asker | undefined; readonly nobodyAsked?: (() => boolean) | undefined; readonly resumeHeld?: ((taskId: string) => void) | undefined };
/** One level of one request, as the log says it (the digest lists it), and the one card that asks about it. */
const levelOf = (at: Admitted): string => `its request ${at.request.ref} reached its ${humanTokens(at.allowance)}-token allowance`;
const cardsOf = (request: RequestIdentity): string => `request-${request.ref}-`;
const cardOf = (at: Admitted): string => `${cardsOf(at.request)}${String(at.allowance)}`;
/** How the id of the card that carries this row on opens, where its request's allowance holds it; null for any other. */
export const requestCard = (store: Pick<Store, 'workRequest'>, row: Pick<TaskRow, 'id' | 'at' | 'summary'>): string | null => {
  if (!row.summary.includes(REQUEST_HELD)) return null;
  const bound = store.workRequest({ kind: 'task', id: row.id, at: row.at });
  return bound.ok && bound.value !== null ? cardsOf(bound.value) : null;
};
/** Whether the log already holds it: a level is said once and asked once, across restarts. An unreadable log says yes. */
const logged = (store: Store, type: 'supervisor.decided' | 'question.asked', test: (e: Stamped) => boolean): boolean => {
  const read = store.recent([type], LEVELS_READ);
  return !read.ok || read.value.some(test);
};
const lineOf = (store: Store, request: RequestIdentity): string => {
  const kept = store.findRequest(request.repo, request.ref);
  const words = kept.ok && kept.value !== null ? kept.value.input.split('\n')[0] ?? '' : '';
  return words.length > LINE_CHARS ? `${words.slice(0, LINE_CHARS)}…` : words;
};

/** The owner's "carry on": the allowance raised by one step from the level it was asked at — an answer to an older level
 *  raises nothing — and every task of the request this line paused carried on. */
const carriedOn = (o: LimitDeps, at: Admitted & { readonly taskId: string }): void => {
  const raised = o.store.grantRequestAllowance(at.request, { from: at.allowance, to: at.allowance + at.step });
  if (!raised.ok || !raised.value) return;
  o.bus.emit({ type: 'supervisor.decided', taskId: at.taskId, what: `${levelOf(at)}: you carried it on for another ${humanTokens(at.step)}`, outcome: 'allowed', rule: '', lift: '', until: 0, routine: false });
  const tasks = o.store.requestTasks(at.request);
  for (const id of tasks.ok ? tasks.value : []) {
    const row = o.store.task(id);
    if (row.ok && row.value?.state === 'paused' && row.value.summary.includes(REQUEST_HELD)) o.resumeHeld?.(id);
  }
};

/** A route whose usage nobody reports holds no claim (`worker-invocation.ts`); no leg of it starts past its request's line.
 *  An unreadable room starts none either. */
export const unreportedHold = (o: LimitDeps, at: Admitted & { readonly taskId: string }): string => {
  const room = requestRoomNow(o.store, at.taskId);
  if (!room.ok) return allowanceUnavailable(room.error);
  return room.value.room >= 1 ? '' : atRequestLimit(o, { ...at, over: room.value.over });
};

/** **At a request's line** (decision 20): the dispatch is held — no new leg on any dial, its row paused and its work kept —
 *  and said once per level to the log (the digest lists it), and asked once per level on one card, the first time
 *  somebody is asked. Full-auto, or a kept "never ask me", stays paused; its `/resume` with the dial attended asks. */
export const atRequestLimit = (o: LimitDeps, at: Admitted & { readonly taskId: string; readonly over: string }): string => {
  const what = levelOf(at), held = heldByTheRequest(at.over), id = cardOf(at);
  if (!logged(o.store, 'supervisor.decided', (e) => e.type === 'supervisor.decided' && e.what === what)) {
    o.bus.emit({ type: 'supervisor.decided', taskId: at.taskId, what, outcome: 'parked', rule: '', lift: `“carry on” on its card raises it by ${humanTokens(at.step)}; on full-auto, /resume ${at.taskId} with the dial below full-auto asks it`, until: NO_DEADLINE, routine: false });
  }
  if (o.asker === undefined || o.nobodyAsked?.() === true || logged(o.store, 'question.asked', (e) => e.type === 'question.asked' && e.questionId === id)) return held;
  const line = lineOf(o.store, at.request), named = line === '' ? `Task #${at.taskId}'s request` : `“${line}”`;
  const asked = o.asker.ask(`${named} has spent ${at.over}. Carry on for another ${humanTokens(at.step)}?`, ['y', 'n'], { id, kind: 'question', consequences: { y: `raises it by ${humanTokens(at.step)} and carries its paused work on`, n: 'stays paused, its work kept — /kill stops it' } });
  void asked.then((answer) => { if (answer === 'y' || answer === 'allow') carriedOn(o, at); }).catch((error: unknown) => { log(`request allowance question failed: ${String(error)}`); });
  return held;
};
