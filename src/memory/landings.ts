// When a task's work landed: merged where it was going, or on its goal's branch while the goal is still open.

export type Landings = {
  /** The transition to merged, kept once until the task starts again; unknown on old rows without a merge event. */
  readonly mergedAt?: number;
  /** When finished work last landed on its goal's branch, read off the landing its goal recorded, or off that of the task
   *  which resolved its conflict: it is there, and not yet where the goal lands. Absent once merged, and where neither landed. */
  readonly goalLandedAt?: number;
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

export const landingsIn = (row: Record<string, unknown>): Landings => ({
  ...(typeof row['merged_at'] === 'number' ? { mergedAt: row['merged_at'] } : {}),
  ...(typeof row['goal_landed_at'] === 'number' ? { goalLandedAt: row['goal_landed_at'] } : {}),
});
