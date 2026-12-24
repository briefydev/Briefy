// **The line the person typed, where their task was filed from one** (`typedBy`). The chat's hand-over is
// its own reading of that line, so the line rides the task's filing event and is read back here for every brief and
// review that reads the owner's word (`answers.ts ownersWord`), as a goal's words are (`answers.ts goalWord`).
import type { Stamped } from '../core/events.js';
import { isGoalId } from '../core/goal.js';
import { taskIn, type Store } from '../memory/store.js';

/** **The line the person typed, kept with the task the chat filed from it**: the chat's hand-over is its own reading, and
 *  a worker and its reviewer judge by the person's words. Only a person's line, and only where the brief is not it. */
export const typedBy = (input: string, said: { readonly person?: true; readonly owner?: string }): { readonly owner?: string } => {
  const typed = said.person === true ? (said.owner ?? '').trim() : '';
  return typed === '' || typed === input.trim() ? {} : { owner: typed };
};

/** How the typed line is said above a task filed from it — said to the chat, as it was: "you typed" told its worker it had said "do not edit it yourself", which it obeyed (2026-12-12) — and what the task under it is beside it. */
const FILED_FROM = 'When this task was filed, the owner typed this to Briefy’s chat:';
const FILED_NOTE = 'The chat, which had read the conversation before it, wrote the task below from that line for a worker. Where the task goes against the line, the line wins. What the line asks beyond the task is other work, not this task’s.';

/** Events of a task read to find its filing: it is among a task's first few. */
export const FILED_READ = 50;
/** This row's own filing event, never one an older task of the same number left; null where it has none. */
export const filedEvent = (store: Pick<Store, 'events' | 'task'>, taskId: string, limit: number): Extract<Stamped, { type: 'task.created' }> | null => {
  const task = store.task(taskId);
  if (!task.ok) throw task.error;
  const row = task.value;
  if (row === null) return null;
  const rows = store.events(taskId, limit, ['task.created']);
  if (!rows.ok) throw rows.error;
  const created = rows.value.find((e) => e.type === 'task.created' && e.at >= row.at);
  return created?.type === 'task.created' ? created : null;
};

/** Whether separate commits were asked for: on a task's own filing, on any task of a goal, and on the work a conflict's fix
 *  carries, since the fix lands in that work's place. */
export const commitsSeparate = (store: Pick<Store, 'events' | 'task' | 'goalTasks'>, id: string): boolean => {
  if (isGoalId(id)) {
    const tasks = store.goalTasks(id);
    if (!tasks.ok) throw tasks.error;
    return tasks.value.some((t) => commitsSeparate(store, t.id));
  }
  if (filedEvent(store, id, FILED_READ)?.commits === 'separate') return true;
  const origin = taskIn(store, id)?.origin;
  return origin?.kind === 'land' && !isGoalId(origin.ref) && commitsSeparate(store, origin.ref);
};

/** Whole, as a goal's words are, since it is the request itself, read off the filing event; left out where it looks
 *  like a secret (`secret`), because the owner's word is repeated into every later brief and review. '' for a task
 *  nobody typed a line for. */
export const filedWord = (store: Pick<Store, 'events' | 'task'>, taskId: string, o: { readonly limit: number; readonly hide: (text: string) => string }): string => {
  const typed = (filedEvent(store, taskId, o.limit)?.owner ?? '').trim();
  return typed === '' ? '' : `${FILED_FROM}\n${o.hide(typed)}\n${FILED_NOTE}`;
};
