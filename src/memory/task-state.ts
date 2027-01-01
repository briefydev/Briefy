import { listedOwnerFields } from './task-owner.js';
// Derived task state belongs to the writer: every successful write replaces one row's contribution.
import { factsOf } from '../core/board-row.js';
import { asAdapterId, type AdapterId } from '../workers/adapter.js';
import type { TaskPage, TaskRow } from './store-tasks.js';
import type { Db } from './db.js';
import { goalWork } from './short-jobs.js';
import { taskCounts, type TaskCount } from './task-counts.js';

type Finished = { readonly done: number; readonly failed: number };
export type Outcomes = ReadonlyMap<AdapterId, Finished>;
type Measured = Finished & { readonly at: number; readonly rid: number };
type OutcomeRow = Pick<TaskRow, 'repo' | 'adapter' | 'state'>;
type Contribution = OutcomeRow & Pick<TaskRow, 'reviewOf' | 'updatedAt' | 'goalId'>;
type Kept = { readonly small: TaskRow; readonly missing: ReadonlySet<string> };
const FIELD_CHARS = 200;
/** What a listing reads of a row past its title — the words it says of where a task stands (summary, last action, a red
 *  check's excerpt) and the tasks it waits on — kept whole up to this, so the board and the listeners are answered from
 *  here, never from a body read per row. On a real store of 1,489 rows the summaries were 497 KB, 10 of them over 5,000
 *  characters, and every waiting list under 72; past this a field is read by its key, as a body is. */
const LISTED_CHARS = 4096;
const nullFields = new Set<keyof TaskRow>([
  'adapter', 'repo', 'workerId', 'model', 'checkpoint', 'report', 'goalId', 'dependsOn', 'base',
  'reviewOf', 'tested', 'reviewFindings', 'landsOn', 'worktree', 'branch', 'landed', 'gated', 'sharesOn',
]);
const short = (value: string, most: number = FIELD_CHARS): string => Buffer.from(value.slice(0, most)).toString();
const nullable = (value: string | null, most: number = FIELD_CHARS): string | null => value === null ? null : short(value, most);
const titleOf = (brief: string): string => {
  const end = brief.indexOf('\n');
  const line = end === -1 ? brief.length : end;
  // Copy the short title: a substring must not keep a growing brief's backing storage alive.
  return Buffer.from(line > FIELD_CHARS ? `${brief.slice(0, FIELD_CHARS - 1)}…` : brief.slice(0, line)).toString();
};
const routing = (row: TaskRow): Pick<TaskRow, 'taskPin' | 'switchAdapter' | 'switchModel' | 'effort'> => ({
  taskPin: short(row.taskPin ?? ''), switchAdapter: short(row.switchAdapter ?? ''),
  switchModel: short(row.switchModel ?? ''), effort: short(row.effort ?? ''),
});
const stopFields = (row: TaskRow): Pick<TaskRow, 'stopRevision' | 'stopReason'> => ({ ...(row.stopRevision === undefined ? {} : { stopRevision: row.stopRevision }), ...(row.stopReason === undefined ? {} : { stopReason: short(row.stopReason, LISTED_CHARS) }) });
/** Read off the ledger for a row at work alone, so it is held with the state it was read under. */
const unbilledOf = (row: TaskRow): Pick<TaskRow, 'unbilled'> => (row.unbilled === undefined ? {} : { unbilled: row.unbilled });
const keep = (row: TaskRow): Kept => {
  const small: TaskRow = {
    id: short(row.id), at: row.at, updatedAt: row.updatedAt, brief: titleOf(row.brief),
    mode: short(row.mode), state: short(row.state), adapter: nullable(row.adapter), repo: nullable(row.repo),
    workerId: nullable(row.workerId), model: nullable(row.model), contextTokens: row.contextTokens, costUsd: row.costUsd,
    ...stopFields(row),
    ...listedOwnerFields(row),
    ...routing(row),
    lastAction: short(row.lastAction, LISTED_CHARS), checks: short(row.checks), ...(row.excerpt === undefined ? {} : { excerpt: short(row.excerpt, LISTED_CHARS) }),
    ...(row.executorExit === undefined ? {} : { executorExit: short(row.executorExit, LISTED_CHARS) }),
    checkpoint: row.checkpoint === null ? null : '', report: row.report === null ? null : '', summary: short(row.summary, LISTED_CHARS),
    rulesHash: short(row.rulesHash), cardHash: short(row.cardHash), taskHash: short(row.taskHash),
    goalId: nullable(row.goalId), dependsOn: nullable(row.dependsOn, LISTED_CHARS), sharesOn: nullable(row.sharesOn ?? null, LISTED_CHARS), base: nullable(row.base),
    reviewOf: nullable(row.reviewOf), tested: nullable(row.tested), reviewFindings: row.reviewFindings === null ? null : '',
    dismissedAt: row.dismissedAt, room: short(row.room), name: short(row.name), landsOn: nullable(row.landsOn),
    worktree: nullable(row.worktree), branch: nullable(row.branch), landed: nullable(row.landed), gated: row.gated === null ? null : '',
    briefTitle: titleOf(row.brief), reported: row.report !== null && row.report !== '',
    // The board's facts, the row's own small objects (v46): kept as they are, so a listing reads them here (board data).
    ...factsOf(row), ...unbilledOf(row),
    ...(row.origin === undefined ? {} : { origin: row.origin }),
  };
  const missing = new Set(Object.entries(row).filter(([key, value]) => Object.getOwnPropertyDescriptor(small, key)?.value !== value).map(([key]) => key));
  return { small, missing };
};
const outcome = (row: OutcomeRow): 'done' | 'failed' | null =>
  row.state === 'done' || row.state === 'merged' ? 'done' : row.state === 'failed' ? 'failed' : null;

/** One snapshot at open, followed by synchronous writes on the same store. There is no await between the
 *  snapshot and installing the writer, so a task transition cannot fall between initialization and updates. */
export const taskState = (db: Db, read: (id: string) => TaskRow): {
  readonly put: (row: TaskRow, rid: number) => void;
  readonly remove: (id: string) => void;
  readonly rekey: (from: string, to: string) => void;
  readonly outcomes: (repo: string) => Outcomes;
  readonly tasks: () => readonly TaskRow[];
  readonly counts: (repo?: string) => readonly TaskCount[];
  /** Characters actually owned by the retained row map, for the memory regression (not process memory). */
  readonly retainedCharacters: () => number;
  readonly page: (repo: string, bounds: { readonly at: number; readonly rid: number; readonly limit: number; /** JSON ids, or null for every row. */ readonly ids?: string | null }) => TaskPage;
  /** One goal's tasks in filing order, found by the goal's key: never a read of every row to filter (scale step 1). */
  readonly ofGoal: (goalId: string) => readonly TaskRow[];
} => {
  // SQLite owns ordering and keyset searches; changing a repo never shifts or sorts an array of historical rows.
  // Only bounded metadata lives here. Returned rows resolve fields at access time, outside this map.
  db.exec(`CREATE TEMP TABLE task_keys (rid INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE, at INTEGER NOT NULL, repo TEXT, scope TEXT NOT NULL, state TEXT NOT NULL, review INTEGER NOT NULL, touched INTEGER NOT NULL, adapter TEXT, completed INTEGER NOT NULL, goal TEXT);
    CREATE INDEX task_keys_repo_at ON task_keys (repo, at, rid);
    CREATE INDEX task_keys_goal_at ON task_keys (goal, at, rid);
    CREATE INDEX task_keys_at ON task_keys (at, rid);
    CREATE INDEX task_keys_count_at ON task_keys (scope, state, review, at, rid);
    CREATE INDEX task_keys_count_until ON task_keys (scope, state, review, touched DESC);
    CREATE INDEX task_keys_outcome_at ON task_keys (scope, adapter, completed, at, rid);`);
  const putKey = db.prepare('INSERT INTO task_keys (rid, id, at, repo, scope, state, review, touched, adapter, completed, goal) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(rid) DO UPDATE SET repo = excluded.repo, scope = excluded.scope, state = excluded.state, review = excluded.review, touched = excluded.touched, adapter = excluded.adapter, completed = excluded.completed, goal = excluded.goal');
  const deleteKey = db.prepare('DELETE FROM task_keys WHERE id = ?');
  const allKeys = db.prepare('SELECT id FROM task_keys ORDER BY at, rid');
  const pageKeys = db.prepare('SELECT rid, id, at FROM task_keys WHERE repo = ? AND (at, rid) > (?, ?) AND (? IS NULL OR id IN (SELECT value FROM json_each(?))) ORDER BY at, rid LIMIT ?');
  const movingKeys = db.prepare('SELECT rid, id FROM task_keys WHERE repo = ?');
  const goalKeys = db.prepare('SELECT id FROM task_keys WHERE goal = ? ORDER BY at, rid');
  const firstOutcome = db.prepare('SELECT at, rid FROM task_keys WHERE scope = ? AND adapter = ? AND completed = 1 ORDER BY at, rid LIMIT 1');
  const rows = new Map<string, Kept>();
  const oldKey = db.prepare('SELECT repo, state, adapter, review, touched, goal FROM task_keys WHERE id = ?');
  const counts = taskCounts(db);
  const byRepo = new Map<string, Map<AdapterId, Measured>>();
  const positionOf = (repo: string, id: AdapterId): { readonly at: number; readonly rid: number } => {
    const first = firstOutcome.get(repo, id);
    if (first === undefined) throw new Error(`no kept outcomes for ${repo}: ${id}`);
    return { at: Number(first['at']), rid: Number(first['rid']) };
  };
  const count = (row: OutcomeRow, delta: number): void => {
    const id = asAdapterId(row.adapter ?? '');
    const kind = outcome(row);
    if (id === null || kind === null) return;
    const repo = row.repo ?? '';
    const out = byRepo.get(repo) ?? new Map<AdapterId, Measured>();
    byRepo.set(repo, out);
    const old = out.get(id) ?? { done: 0, failed: 0 };
    const next = { done: old.done, failed: old.failed, [kind]: old[kind] + delta };
    if (next.done === 0 && next.failed === 0) {
      out.delete(id);
      if (out.size === 0) byRepo.delete(repo);
    } else out.set(id, { ...next, ...positionOf(repo, id) });
  };
  const contribution = (id: string, row: Kept): Contribution => {
    if (!['repo', 'state', 'adapter', 'reviewOf', 'goalId'].some((key) => row.missing.has(key))) return row.small;
    const key = oldKey.get(id);
    if (key === undefined) throw new Error(`no kept task #${id}`);
    return { repo: key['repo'] === null ? null : String(key['repo']), state: String(key['state']), adapter: key['adapter'] === null ? null : String(key['adapter']), reviewOf: Number(key['review']) === 0 ? null : '', updatedAt: Number(key['touched']), goalId: key['goal'] === null ? null : String(key['goal']) };
  };
  const record = (row: Contribution & Pick<TaskRow, 'id' | 'at'>, rid: number, kept: Kept): void => {
    const previous = rows.get(row.id);
    const before = previous === undefined ? undefined : contribution(row.id, previous);
    putKey.run(rid, row.id, row.at, row.repo, row.repo ?? '', row.state, Number(row.reviewOf !== null), row.updatedAt, row.adapter, Number(outcome(row) !== null), row.goalId);
    rows.set(row.id, kept);
    counts.change(before, row);
    if (before?.repo === row.repo && before.adapter === row.adapter && before.state === row.state) return;
    if (before !== undefined) count(before, -1);
    count(row, 1);
  };
  const put = (row: TaskRow, rid: number): void => { record(row, rid, keep(row)); };
  const keptOf = (id: string): Kept => {
    const row = rows.get(id);
    if (row === undefined) throw new Error(`no kept task #${id}`);
    return row;
  };
  const rowOf = (key: Record<string, unknown>): TaskRow => {
    const id = String(key['id']);
    const row = keptOf(id);
    // Held listings must pair current metadata with current bodies, or empty bodies after forgetting.
    const small = { ...row.small };
    Object.defineProperties(small, { briefTitle: { enumerable: false }, reported: { enumerable: false } });
    // New optional request fields must enumerate too, while their bodies stay outside the retained map.
    for (const field of row.missing) if (!Object.hasOwn(small, field)) Object.defineProperty(small, field, { enumerable: true, configurable: true });
    return new Proxy(small, {
      get: (_small, field: keyof TaskRow) => {
        const current = rows.get(id) ?? row;
        if (!current.missing.has(field)) return current.small[field];
        try {
          return read(id)[field];
        } catch (cause) {
          if (!(cause instanceof Error) || cause.message !== `no task #${id}`) throw cause;
          return nullFields.has(field) ? null : '';
        }
      },
    });
  };
  return {
    put,
    remove: (id) => {
      const row = rows.get(id);
      if (row === undefined) return;
      const before = contribution(id, row);
      deleteKey.run(id);
      rows.delete(id);
      counts.change(before, undefined);
      count(before, -1);
    },
    rekey: (from, to) => {
      for (const key of movingKeys.all(from)) {
        const id = String(key['id']);
        const row = keptOf(id);
        const missing = new Set(row.missing);
        if (to.length > FIELD_CHARS) missing.add('repo'); else missing.delete('repo');
        record({ ...contribution(id, row), id, at: row.small.at, repo: to }, Number(key['rid']), { small: { ...row.small, repo: short(to) }, missing });
      }
    },
    outcomes: (repo) => new Map<AdapterId, Finished>(
      [...(byRepo.get(repo) ?? new Map<AdapterId, Measured>())]
        .sort((a, b) => a[1].at - b[1].at || a[1].rid - b[1].rid)
        .map(([id, seen]) => [id, { done: seen.done, failed: seen.failed }]),
    ),
    counts: counts.read,
    retainedCharacters: () => [...rows].reduce((n, [id, row]) => n + id.length + Object.values(row.small).reduce<number>((chars, value) => chars + (typeof value === 'string' ? value.length : 0), 0), 0),
    tasks: () => allKeys.all().map(rowOf),
    ofGoal: (goalId) => goalKeys.all(goalId).map(rowOf).filter((r) => goalWork(r, goalId)),
    page: (repo, { at, rid, limit, ids = null }) => {
      const read = pageKeys.all(repo, at, rid, ids, ids, limit === -1 ? -1 : limit + 1);
      const page = limit === -1 ? read : read.slice(0, limit);
      const last = page.at(-1);
      return { rows: page.map(rowOf), next: read.length > page.length && last !== undefined ? `${String(last['at'])}:${String(last['rid'])}` : null };
    },
  };
};
