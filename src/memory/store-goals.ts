// Goals on disk (A1): one row per commanded line — the plan the developer approved, and the state the AO drives it
// through. Tasks point back with `goal_id`, so the board stays one table and the tree groups by it.
import { transact, type Db } from './db.js';
import { originIn, originWriter, ownWork, selectWithOrigin, type Origin, type OriginStore } from './work-origin.js';
import { isGoalId, workLabel } from '../core/goal.js';
import { log } from '../core/log.js';
import { attempt, valuesOf, type Result } from '../core/result.js';
import { taskIn, type TaskRow, type TaskStore } from './store-tasks.js';
import type { RowHead, RowWork } from './rows.js';
import { rowHead, rowWork, str } from './rows.js';
import { guardLifecycle, lifecycleSources, LIFECYCLE, type LifecyclePatch } from '../core/lifecycle.js';
import { GOAL_HELD_SUMMARY, GOAL_HELD_WHERE, HELD_SET, heldArguments, heldIn, heldSetArguments, heldRefusal, type HeldBy } from './held.js';

/** The id is 'g1', 'g2', … — never a task id, so `/diff g1` and `/diff 1` can never mean the same thing. */
export type GoalRow = RowHead &
  RowWork & {
    readonly line: string;
    /** Raw persisted value, including an unrecognized value from another build or a damaged row. */
    readonly state: string;
    /** The plan as JSON, empty until the planner answers; what the card showed is what ran. */
    readonly plan: string;
    /** The commit the goal branch started at, so "what did this goal change" is one diff. */
    readonly base: string | null;
    /** The repo this goal belongs to (A8). */
    readonly repo: string | null;
    /** **The user's own words that made it**, kept as the door that filed it knew them: the line they
     *  typed, the chat line a delegate answered, '' where nobody typed one. Never looked up by time — `/plan` is a
     *  command turn, and a lookup would take the chat question before it for the goal. */
    readonly owner: string;
    /** The door it was filed through and the turn that filed it there (`work-origin.ts`); absent where none was kept. */
    readonly origin?: Origin;
    /** Who paused it with a pause (`held.ts`); absent where none holds it. */
    readonly heldBy?: HeldBy; readonly heldRevision?: number;
  };

export type GoalPatch = Partial<Pick<GoalRow, 'state' | 'plan' | 'summary' | 'worktree' | 'branch' | 'base' | 'report' | 'repo' | 'landed' | 'gated' | 'owner' | 'heldBy'>> & LifecyclePatch;

export type GoalStore = {
  /** Files a goal with where it came from: the door every goal takes (`test-policy.test.ts`). */
  addGoalFrom(origin: Origin, line: string, owner?: string): Result<string, Error>;
  /** The same row with no origin kept: for tests and their fixtures alone. */
  addGoal(line: string, owner?: string): Result<string, Error>;
  updateGoal(id: string, patch: GoalPatch): Result<void, Error>;
  goals(): Result<readonly GoalRow[], Error>;
  /** **One goal's row, read by its key** (scale step 1): null where the store holds none. `goals()` read every goal,
   *  plans and all, to find one. */
  goal(id: string): Result<GoalRow | null, Error>;
};

/** One goal's row, or undefined where the store holds none — or cannot be read: what `taskIn` is for a task. */
export const goalIn = (store: Pick<GoalStore, 'goal'>, goalId: string): GoalRow | undefined => {
  const row = store.goal(goalId);
  return row.ok ? (row.value ?? undefined) : undefined;
};

/** Every goal, or none where they cannot be read. */
export const goalRows = (store: Pick<GoalStore, 'goals'>): readonly GoalRow[] => valuesOf(store.goals());

/** What an id names: the goal it is or is part of, then its own task row — the goal's state speaks for its tasks. */
export const rowsNamed = (store: Pick<TaskStore, 'task'> & Pick<GoalStore, 'goal'>, id: string): readonly (GoalRow | TaskRow)[] => {
  const task = isGoalId(id) ? undefined : taskIn(store, id), goalId = isGoalId(id) ? id : task?.goalId ?? '';
  return [goalId === '' ? undefined : goalIn(store, goalId), task].filter((row) => row !== undefined);
};

/** `ownWork` on the store as it stands. */
export const ownWorkIn = (store: () => Pick<TaskStore, 'task' | 'goalTasks'> & Pick<GoalStore, 'goal'> & Pick<OriginStore, 'heardOthers' | 'othersComing' | 'othersRefused' | 'terminalOf' | 'taskRan' | 'filedFor'>, say: (id: string, line: string) => void, moves?: Parameters<typeof ownWork>[0]['moves']): ReturnType<typeof ownWork> => ownWork({
  say, moves, keep: (id) => store().heardOthers(id).ok, coming: (id) => store().othersComing(id).ok, refused: (id) => { store().othersRefused(id); }, terminal: (id) => store().terminalOf(id), ran: (id, as) => { const kept = store().taskRan(id, as); if (!kept.ok) log(`${workLabel(id)}: could not save that its worker was started ${as}: ${kept.error.message}`); return kept.ok; }, filedFor: (id) => { const filed = store().filedFor(id); return filed.ok ? filed.value : null; },
  row: (id) => { const row = isGoalId(id) ? store().goal(id) : store().task(id); return row.ok ? row.value ?? undefined : null; },
  tasks: (goalId) => { const rows = store().goalTasks(goalId); return rows.ok ? rows.value.map((r) => r.id) : null; },
});

/** v39 (S2): what the merge gate passed — the same column tasks grew, for the same reason `landed` is on both (R7). */
export const GOALS_V39: readonly string[] = ['ALTER TABLE goals ADD COLUMN gated TEXT'];

/** v36: the user's own words, with the goal they made. */
export const GOALS_V36: readonly string[] = ["ALTER TABLE goals ADD COLUMN owner TEXT NOT NULL DEFAULT ''"];

/** v28 (T72): the commit that landed this goal — the same column tasks grew, because a goal merges through the
 *  same function and its undo reads the same field (R7). */
export const GOALS_V28: readonly string[] = ['ALTER TABLE goals ADD COLUMN landed TEXT'];

/** Added after v13 (A8): which repo this goal belongs to. */
export const GOALS_V14: readonly string[] = ['ALTER TABLE goals ADD COLUMN repo TEXT'];

/** v15, for goals, on the same rule as tasks: one repo in the store means the legacy rows are that repo's;
 *  several means they are nobody's, and are stamped so rather than shown to everybody (§13). */
export const GOALS_V15: readonly string[] = [
  "UPDATE goals SET repo = COALESCE((SELECT r FROM (SELECT DISTINCT repo AS r FROM goals WHERE repo IS NOT NULL) WHERE (SELECT COUNT(DISTINCT repo) FROM goals WHERE repo IS NOT NULL) = 1), '') WHERE repo IS NULL",
];

/** Added after v9 (the goal's own branch, A2): additive, like every step — an upgrade never drops a board. */
export const GOALS_V10: readonly string[] = [
  'ALTER TABLE goals ADD COLUMN worktree TEXT',
  'ALTER TABLE goals ADD COLUMN branch TEXT',
  'ALTER TABLE goals ADD COLUMN base TEXT',
  'ALTER TABLE goals ADD COLUMN report TEXT',
];

/** Added after v8, additive as every step is: an upgrade never drops a developer's board. */
export const GOALS_V9: readonly string[] = [
  "CREATE TABLE IF NOT EXISTS goals (id TEXT PRIMARY KEY, at INTEGER NOT NULL, updated_at INTEGER NOT NULL, line TEXT NOT NULL, state TEXT NOT NULL DEFAULT 'planning', plan TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '')",
  'ALTER TABLE tasks ADD COLUMN goal_id TEXT',
  'ALTER TABLE tasks ADD COLUMN depends_on TEXT',
];

const goalRow = (row: Record<string, unknown>): GoalRow => ({
  ...rowHead(row),
  ...rowWork(row),
  line: String(row['line']),
  state: String(row['state']),
  plan: String(row['plan']),
  base: str(row['base']),
  repo: str(row['repo']),
  owner: str(row['owner']) ?? '',
  ...originIn(row), ...heldIn(row),
});

/** The columns a patch may set, in the order the update names them. */
const PATCHED = ['state', 'plan', 'summary', 'worktree', 'branch', 'base', 'report', 'repo', 'landed', 'gated', 'owner'] as const;
/** The held clause on `summary` takes its own arguments just before the summary's. */
const SUMMARY_AT = PATCHED.indexOf('summary');

/** The `upkeep` mark holding the highest goal number ever made, as `short-jobs.ts TASK_HIGH` does for tasks: a goal's
 *  rows gone never hand its id to the next one. */
const GOAL_HIGH = 'goal_high';

/** v70: the mark starts above every goal a row, a task or an event names, and every goal made raises it. */
export const GOALS_HIGH_V70: readonly string[] = [
  `INSERT INTO upkeep (name, value) SELECT '${GOAL_HIGH}', COALESCE(MAX(n), 0) FROM (SELECT MAX(CAST(SUBSTR(id, 2) AS INTEGER)) AS n FROM goals WHERE id GLOB 'g[0-9]*' UNION ALL SELECT MAX(CAST(SUBSTR(goal_id, 2) AS INTEGER)) FROM tasks WHERE goal_id GLOB 'g[0-9]*' UNION ALL SELECT MAX(CAST(SUBSTR(json_extract(body, '$.goalId'), 2) AS INTEGER)) FROM events WHERE json_extract(body, '$.goalId') GLOB 'g[0-9]*' UNION ALL SELECT value FROM upkeep WHERE name = '${GOAL_HIGH}') WHERE true ON CONFLICT (name) DO UPDATE SET value = MAX(value, excluded.value)`,
  `CREATE TRIGGER goals_high AFTER INSERT ON goals WHEN NEW.id GLOB 'g[0-9]*' BEGIN
    INSERT INTO upkeep (name, value) VALUES ('${GOAL_HIGH}', CAST(SUBSTR(NEW.id, 2) AS INTEGER)) ON CONFLICT (name) DO UPDATE SET value = MAX(value, excluded.value);
  END`,
];

export const goalStore = (db: Db): GoalStore => {
  const insert = db.prepare('INSERT INTO goals (id, at, updated_at, line, owner) VALUES (?, ?, ?, ?, ?)');
  const nextId = db.prepare(`SELECT MAX(COALESCE(MAX(CAST(SUBSTR(id, 2) AS INTEGER)), 0), COALESCE((SELECT value FROM upkeep WHERE name = '${GOAL_HIGH}'), 0)) + 1 AS next FROM goals WHERE id GLOB 'g[0-9]*'`);
  const select = db.prepare(`${selectWithOrigin(db, 'goal')} ORDER BY w.at ASC`), origins = originWriter(db);
  const selectOne = db.prepare(`${selectWithOrigin(db, 'goal')} WHERE w.id = ?`);
  const update = db.prepare(`UPDATE goals SET ${HELD_SET}, state = COALESCE(?, state), plan = COALESCE(?, plan), ${GOAL_HELD_SUMMARY}, worktree = COALESCE(?, worktree), branch = COALESCE(?, branch), base = COALESCE(?, base), report = COALESCE(?, report), repo = COALESCE(?, repo), landed = COALESCE(?, landed), gated = COALESCE(?, gated), owner = COALESCE(?, owner), updated_at = ? WHERE id = ? AND (? IS NULL OR state IN (SELECT value FROM json_each(?))) ${GOAL_HELD_WHERE}`);
  const read = (id: string): GoalRow | null => {
    const row = selectOne.get(id);
    return row === undefined ? null : goalRow(row);
  };
  const filed = (line: string, owner: string, origin?: Origin): string => transact(db, () => {
    const id = `g${String(Number(nextId.get()?.['next'] ?? 1))}`;
    insert.run(id, Date.now(), Date.now(), line, owner);
    origins.keep('goal', id, origin);
    return id;
  });
  return {
    addGoal: (line, owner = '') => attempt(() => filed(line, owner)),
    addGoalFrom: (origin, line, owner = '') => attempt(() => filed(line, owner, origin)),
    updateGoal: (id, p) =>
      attempt(() => {
        const allowed = lifecycleSources('goal', p.state, p.fromStates);
        const sources = allowed === null ? null : JSON.stringify(allowed);
        if (Number(update.run(...heldSetArguments(p), ...PATCHED.slice(0, SUMMARY_AT).map((k) => p[k] ?? null), ...heldArguments(p), ...PATCHED.slice(SUMMARY_AT).map((k) => p[k] ?? null), Date.now(), id, sources, sources, ...heldArguments(p)).changes) === 0) {
          const row = read(id);
          guardLifecycle('goal', row?.state ?? LIFECYCLE.goal.initial, p.state, p.fromStates); heldRefusal(id, row, p);
          if (row !== null) throw new Error(`goal ${id} changed during its update`);
        }
      }),
    goals: () => attempt(() => select.all().map(goalRow)),
    goal: (id) => attempt(() => read(id)),
  };
};
