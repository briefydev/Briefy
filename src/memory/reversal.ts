// A merge undone: the row done again on the receipt it was done on, read again, never a fresh one. A goal's undo takes
// back with it the tasks its landing moved, each as a task's undo, in one write.
import type { PendingEvent, Stamped } from '../core/events.js';
import { attempt, err, mapOk, orThrow, valueOr, type Result } from '../core/result.js';
import { reversalStands } from './goal-completion.js';
import type { Store, TaskPatch, TaskRow } from './store.js';
import type { GoalPatch } from './store-goals.js';

type Book = Parameters<typeof reversalStands>[0] & Pick<Store, 'goal' | 'goalDone' | 'checkRowEvent' | 'writeRowEvent' | 'transaction'>;
type Said<T extends Stamped['type']> = Extract<PendingEvent, { readonly type: T }>;
type Move = { readonly row: TaskRow; readonly patch: TaskPatch; readonly event: Said<'task.reverted'> };

/** A task's undo, on its own `task.done` receipt. A goal's part keeps its summary: the goal's receipt judged that one. */
const taskMove = (store: Book, id: string, repo: string, part = false): Move => {
  const row = orThrow(store.task(id)); if (row === null) throw new Error(`no task #${id}`);
  const last = orThrow(store.events(id, 1, ['task.done']))[0], completion = last?.type === 'task.done' ? last.completion : undefined;
  return {
    row, patch: { state: 'done', fromStates: ['merged'], landed: '', ...(part ? {} : { summary: `merge undone: ${row.summary}` }) },
    event: { type: 'task.reverted', taskId: id, branch: row.branch ?? '', summary: row.summary, ...(completion === undefined ? {} : { completion }), repo, at: Date.now() },
  };
};

/** The tasks a goal's landing moved, as it left them: merged, of the goal, with no merge of their own since. A review never went. */
const mergedOwn = (store: Pick<Store, 'events'>, id: string): boolean => orThrow(store.events(id, 1, ['task.merged', 'task.reverted']))[0]?.type === 'task.merged';
export const carriedParts = (store: Pick<Store, 'goalTasks' | 'events'>, goalId: string): readonly TaskRow[] =>
  orThrow(store.goalTasks(goalId)).filter((r) => r.state === 'merged' && r.mode !== 'review' && !mergedOwn(store, r.id));

const goalMove = (store: Book, id: string, repo: string): { readonly parts: readonly Move[]; readonly patch: GoalPatch; readonly event: Said<'goal.reverted'> } => {
  const row = orThrow(store.goal(id)); if (row === null) throw new Error(`no goal ${id}`);
  const done = orThrow(store.goalDone(id)), parts = carriedParts(store, id).map((r) => taskMove(store, r.id, repo, true));
  return {
    parts, patch: { state: 'done', fromStates: ['merged'], landed: '', gated: '' },
    event: { type: 'goal.reverted', goalId: id, branch: row.branch ?? '', summary: row.summary, tasks: parts.map((p) => p.row.id), ...(done?.completion === undefined ? {} : { completion: done.completion }), repo, at: Date.now() },
  };
};

/** Whether a goal's newest outcome is its merge undone: its summary stays the one judged, so this is where that is read. */
export const goalUndone = (store: Pick<Store, 'recent'>, id: string): Result<boolean, Error> =>
  mapOk(store.recent(['goal.done', 'goal.merged', 'goal.reverted'], 1, undefined, { goalId: id }), (e) => e[0]?.type === 'goal.reverted');

/** Whether the undo can be saved, asked before git changes anything: a goal's receipt read with its parts as the write leaves them. */
export const checkReversal = (store: Book, row: { readonly kind: 'task' | 'goal'; readonly id: string }, repo: string): Result<void, Error> => {
  const checked = checkMoves(store, row, repo);
  return checked.ok || row.kind === 'task' ? checked : err(new Error(changedSince(store, row.id)));
};

/** Why a goal's undo is refused, in the user's words: the receipt it was done on no longer vouches for it as it stands. */
const changedSince = (store: Book, id: string): string => {
  const done = valueOr(store.goalDone(id), null), own = valueOr(store.goalTasks(id), []).find((r) => r.state === 'merged' && mergedOwn(store, r.id));
  if (done?.completion === undefined) return `goal ${id} was finished by a Briefy that kept no record of it to put it back by, so Briefy does not put it back`;
  return `goal ${id} ${own === undefined ? 'or a task of it changed since it was checked' : `changed since it was checked: its task #${own.id} merged again by itself`}, so Briefy does not put it back`;
};

const checkMoves = (store: Book, row: { readonly kind: 'task' | 'goal'; readonly id: string }, repo: string): Result<void, Error> => attempt(() => {
  const goal = row.kind === 'goal' ? goalMove(store, row.id, repo) : null, parts = goal?.parts ?? [taskMove(store, row.id, repo)];
  for (const p of parts) orThrow(store.checkRowEvent({ kind: 'task', id: p.row.id, expectedState: 'merged', patch: p.patch }, p.event));
  if (goal === null) return;
  const back = new Set(goal.event.tasks), read = orThrow(store.goal(row.id));
  if (read === null) throw new Error(`no goal ${row.id}`);
  reversalStands({ ...store, goalTasks: (id) => mapOk(store.goalTasks(id), (rows) => rows.map((t) => (back.has(t.id) ? { ...t, state: 'done' } : t))) }, { ...read, ...goal.patch }, goal.event);
});

/** The undo saved: each part, then the goal, or none of it. The ids of the tasks that went back with a goal. */
export const restoreReversal = (store: Book, publish: (e: Stamped) => void, row: { readonly kind: 'task' | 'goal'; readonly id: string }, repo: string): Result<readonly string[], Error> => store.transaction(() => attempt(() => {
  const goal = row.kind === 'goal' ? goalMove(store, row.id, repo) : null, parts = goal?.parts ?? [taskMove(store, row.id, repo)];
  for (const p of parts) orThrow(store.writeRowEvent({ kind: 'task', id: p.row.id, expectedState: 'merged', patch: p.patch }, p.event, publish));
  if (goal !== null) orThrow(store.writeRowEvent({ kind: 'goal', id: row.id, expectedState: 'merged', patch: goal.patch }, goal.event, publish));
  return goal?.event.tasks ?? [];
}));
