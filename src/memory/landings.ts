// When a task's work landed: merged where it was going, or on its goal's branch while the goal is still open.
import type { Store } from './store.js';

export type Landings = {
  /** The transition to merged, kept once until the task starts again; unknown on old rows without a merge event. */
  readonly mergedAt?: number;
  /** When finished work last landed on its goal's branch, read off the landing its goal recorded, or off that of the task
   *  which resolved its conflict: it is there, and not yet where the goal lands. Absent once merged, and where neither landed. */
  readonly goalLandedAt?: number;
  /** Finished with nothing to land: its newest verdict found its branch empty, as its report said. Absent where work stands. */
  readonly unchanged?: true;
};

/** v47: retain the actual merge time rather than presenting a later rename or dismissal as a fresh landing. */
export const TASKS_V47: readonly string[] = [
  'ALTER TABLE tasks ADD COLUMN merged_at INTEGER',
  "UPDATE tasks SET merged_at = (SELECT MAX(at) FROM events WHERE type = 'task.merged' AND task_id = tasks.id) WHERE state = 'merged'",
];

/** A task's newest landing. `+` keeps the read on the task's own events, never every goal's landings. */
const NEWEST = (id: string): string => `(SELECT n.seq FROM events n WHERE n.task_id = ${id} AND +n.type = 'goal.landed' ORDER BY n.seq DESC LIMIT 1)`;
/** A finished goal task's column (`w`): when its work went into the goal's branch, null while it has not. A conflict names
 *  the task filed to resolve it, whose landing brings the work in; that one may conflict once itself and name another. */
export const GOAL_LANDED = `CASE WHEN w.state = 'done' AND w.goal_id IS NOT NULL THEN (WITH RECURSIVE landing(seq) AS (SELECT ${NEWEST('w.id')} UNION SELECT ${NEWEST("json_extract(c.body, '$.fixTaskId')")} FROM landing JOIN events c ON c.seq = landing.seq WHERE json_extract(c.body, '$.outcome') = 'conflict') SELECT e.at FROM landing JOIN events e ON e.seq = landing.seq WHERE json_extract(e.body, '$.outcome') = 'landed') END AS goal_landed_at`;

/** The tasks a landing of `id` moves: itself, and the work whose conflict it was filed to resolve. */
export const landedWith = (id: string, originOf: (id: string) => { readonly kind: string; readonly ref: string } | undefined): readonly string[] => {
  const moved = [id];
  for (let from = originOf(id); from?.kind === 'merge-fix' && from.ref !== '' && !moved.includes(from.ref); from = originOf(from.ref)) moved.push(from.ref);
  return moved;
};

/** A finished task's column (`w`): 1 where the verdict of its last run marked the branch empty (`harness/verified-check.ts
 *  verifiedRows`). The count alone leaves out lock files and a merge that changes no file, so it only says which rows
 *  pay for the read. */
export const UNCHANGED = "CASE WHEN w.state = 'done' AND w.change_files = 0 THEN (SELECT EXISTS (SELECT 1 FROM json_each(e.body, '$.checks') c WHERE json_extract(c.value, '$.empty') = 1) FROM events e WHERE e.task_id = w.id AND +e.type IN ('task.verified', 'task.started', 'task.resumed') AND e.at >= w.at ORDER BY e.seq DESC LIMIT 1) END AS unchanged";

export const landingsIn = (row: Record<string, unknown>): Landings => ({
  ...(typeof row['merged_at'] === 'number' ? { mergedAt: row['merged_at'] } : {}),
  ...(typeof row['goal_landed_at'] === 'number' ? { goalLandedAt: row['goal_landed_at'] } : {}),
  ...(row['unchanged'] === 1 ? { unchanged: true as const } : {}),
});

/** The row's last merge carried no file (`harness/merge-into.ts landHere`): no commit of its own to take back. */
export const landedNothing = (store: Pick<Store, 'events'>, id: string): boolean => {
  const said = store.events(id, Number.MAX_SAFE_INTEGER, ['task.merged', 'goal.merged']), last = said.ok ? said.value.at(-1) : undefined;
  return (last?.type === 'task.merged' || last?.type === 'goal.merged') && last.nothing === true;
};

/** **Whether any of this task's work ever landed on its goal's branch**, itself or through the fix that carried it past a
 *  conflict: any landing, where `GOAL_LANDED` reads only the newest of finished work, so work that landed and then ran on,
 *  failed or conflicted is still in. Throws where its landings cannot be read. */
export const everLanded = (store: Pick<Store, 'events'>, task: { readonly id: string; readonly goalId: string | null }, seen: ReadonlySet<string> = new Set()): boolean => {
  const read = store.events(task.id, Number.MAX_SAFE_INTEGER, ['goal.landed']);
  if (!read.ok) throw read.error;
  const onward = new Set([...seen, task.id]);
  return read.value.some((e) => e.type === 'goal.landed' && e.goalId === task.goalId && e.taskId === task.id
    && (e.outcome === 'landed' || (e.fixTaskId !== '' && !onward.has(e.fixTaskId) && everLanded(store, { id: e.fixTaskId, goalId: task.goalId }, onward))));
};

