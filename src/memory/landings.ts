// When a task's work landed: merged where it was going, or on its goal's branch while the goal is still open.

export type Landings = {
  /** The transition to merged, kept once until the task starts again; unknown on old rows without a merge event. */
  readonly mergedAt?: number;
  /** When finished work last landed on its goal's branch, read off the landing its goal recorded: it is there, and not yet
   *  where the goal lands. Absent once merged, and where its last landing conflicted. */
  readonly goalLandedAt?: number;
};

/** v47: retain the actual merge time rather than presenting a later rename or dismissal as a fresh landing. */
export const TASKS_V47: readonly string[] = [
  'ALTER TABLE tasks ADD COLUMN merged_at INTEGER',
  "UPDATE tasks SET merged_at = (SELECT MAX(at) FROM events WHERE type = 'task.merged' AND task_id = tasks.id) WHERE state = 'merged'",
];

/** A finished goal task's column (`w`): when its newest landing on the goal's branch went in, null where that one
 *  conflicted. `+` keeps the read on the task's own events, never every goal's landings. */
export const GOAL_LANDED = "CASE WHEN w.state = 'done' AND w.goal_id IS NOT NULL THEN (SELECT CASE WHEN json_extract(e.body, '$.outcome') = 'landed' THEN e.at END FROM events e WHERE e.task_id = w.id AND +e.type = 'goal.landed' ORDER BY e.seq DESC LIMIT 1) END AS goal_landed_at";

export const landingsIn = (row: Record<string, unknown>): Landings => ({
  ...(typeof row['merged_at'] === 'number' ? { mergedAt: row['merged_at'] } : {}),
  ...(typeof row['goal_landed_at'] === 'number' ? { goalLandedAt: row['goal_landed_at'] } : {}),
});
