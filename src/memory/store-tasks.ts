import { ownerArguments, ownerFields, taskOwnerPatch } from './task-owner.js'; import { HELD_SET, heldArguments, heldIn, heldSetArguments, heldRefusal, TASK_HELD_WHERE, type HeldBy } from './held.js';
// The board half of the store (pain 5): one row per task, the state machine on disk so the tree survives restarts.
import { afterCommit, onRollback, transact, type Db } from './db.js';
import { rowChange, rowPlan, rowReview, type RowChange, type RowPlan, type RowReview } from '../core/board-row.js';
import { attempt, type Result } from '../core/result.js';
import { rowHead, rowWork, routingFields, str, type RowHead, type RowWork } from './rows.js';
import { taskState, type Outcomes } from './task-state.js';
import { guardLifecycle, lifecycleSources, LIFECYCLE, type LifecyclePatch } from '../core/lifecycle.js';
import type { TaskCount } from './task-counts.js';
import { jobFields, shortJobWriter, type JobFields, type ShortJobFiling, type ShortJobRequest } from './short-jobs.js';
import { GOAL_LANDED, landingsIn, type Landings, landedWith, UNCHANGED } from './landings.js';
import { mustPassOn, type WithMustPass } from './must-pass.js';
import { unbilledIn, unbilledUse, UNNAMED, type WithUnnamed } from './usage-asked.js';
import { originIn, originWriter, selectWithOrigin, type Origin } from './work-origin.js';

export type TaskRow = RowHead & WithMustPass & WithUnnamed & Landings &
  RowWork & JobFields & {
  readonly brief: string;
  /** Bounded listing metadata; full fields remain available through the row's indexed hydration. */
  readonly briefTitle?: string;
  readonly reported?: boolean;
  readonly mode: string;
  readonly state: string;
  /** Durable user stop; only an explicit resume of this generation clears its reason. */
  readonly workerId: string | null; readonly ownerRevision?: number; readonly ownerToken?: string; readonly stopRevision?: number; readonly stopReason?: string; /** Who asked for that stop (`core/undo.ts`): absent before it was kept, and wherever the reason is. */ readonly stopBy?: string; readonly heldBy?: HeldBy; readonly heldRevision?: number;
  readonly adapter: string | null;
  readonly model: string | null;
  /** S243: the task's explicit assignment and checkpoint switch live with its row, never in daemon memory alone. */
  readonly taskPin?: string;
  readonly switchAdapter?: string;
  readonly switchModel?: string;
  readonly effort?: string;
  readonly contextTokens: number;
  /** **The legs this task has run, over every run of it** (Dependable, part 15, v52): the rate its token budget is
   *  spent at (`watch.ts nearCap`), carried across a resume, a restart and a re-placement — a run's own watch began at
   *  0. A leg is the runner's (`watch.ts leg`), never a ledger row: a raw worker books a row per tool round and a
   *  checkpoint ask books its own. Absent while none has run, and on a row filed before v52. */
  readonly legs?: number;
  /** **The weighted tokens this task has spent, over every run of it** (Dependable, part 15, v53): its watch's own
   *  total (`watch.ts Before.kept`), which the board's details say. Absent while no leg has spent, and on a row filed before v53. */
  readonly tokensSpent?: number;
  readonly costUsd: number;
  readonly lastAction: string;
  /** The latest executor end, as bounded JSON evidence, retained across later activity and task outcomes. */
  readonly executorExit?: string;
  /** The row's reading of the declared check as the task runs: `test ✗✗✓` (M11.4). */
  readonly checks: string;
  /** What that check's last red run said, bounded (`harness/progress.ts`): absent while it is green, '' in a patch clears it. */
  readonly excerpt?: string;
  readonly checkpoint: string | null;
  readonly rulesHash: string;
  readonly cardHash: string;
  /** What made this task: repo · base · brief · rules · card, hashed (§5). Filing the same line on the same
   *  base is the same task, so this is what makes a second filing free. '' on every row filed before v19. */
  readonly taskHash: string;
  /** The goal that planned this task ('g1'), and the task ids it waits for, as a JSON array (A1). */
  readonly goalId: string | null;
  readonly dependsOn: string | null;
  /** The ids in `dependsOn` only a shared file made it wait on (S264, `takeTurns`), as a JSON array: a wait that lets
   *  go once that task stalls. Null on a row with none, and on every row filed before v45. */
  readonly sharesOn?: string | null;
  /** The commit this task's branch forked from — a goal's branch for a dependent, so /diff shows its work alone. */
  readonly base: string | null;
  /** The repo this task belongs to: one daemon serves many, and each client sees its own board (A8). */
  readonly repo: string | null;
  /** What the review loop made this task for: the task a review reviews, or the review a fix answers (A3). Null
   *  for work you asked for, which is exactly what "should this be reviewed" means. */
  readonly reviewOf: string | null;
  /** The tester's commits, as the range git reads (`<base>..<tip>`, P10): the files in it are what the builder
   *  may not edit, and its tip is where the builder's own work is judged from. A range and not a file list, so
   *  both are read from git rather than from a copy that could disagree with it. Null on every task that had no
   *  tester leg — a repo with no runner, a task with no acceptance lines, a tester that committed nothing — and
   *  on every row filed before v20. */
  readonly tested: string | null;
  /** **What the review of this task found**, as the JSON list the verdict filed (T57 row 2). A session review
   *  left its findings on its own row's report; a one-call review has no row, so its findings were carried by
   *  the event and nothing else — `/review`, `/report` and `/dismiss` all read empty and four `must-fix` on the
   *  developer drive reached nobody. Both shapes file the list here now, so the three commands read one list.
   *  Null on every row reviewed before v27, which still reads through the review row. */
  readonly reviewFindings: string | null;
  /** When the user removed this row from the crew, or 0 while it is in it — a finished row stays in the sidebar until
   *  they do, because each worker has a diff. A task started again is back in the crew, so the start writes 0 here.
   *  Nothing else reads it: `/tasks`, `/diff`, `/merge` see the row as ever. */
  readonly dismissedAt: number;
  /** **The vendor session a room owns** (rooms P1b, task row 4): the developer's own CLI on its own terminal in this
   *  task's worktree, taken up again by this id after a crash or a restart. '' for every task that is not a room —
   *  and for one whose CLI has not yet named the session it made. */
  readonly room: string;
  /** **Your name for it** (task row 66): a word of yours the sidebar, its tab and every command read beside its number —
   *  '' until you give one, and on every row filed before v35. Never the brief, which the checks and the review read. */
  readonly name: string;
  /** **The branch this work lands on** (task row 123): your `into` setting's, else the branch your checkout was on, kept when the
   *  work opens and changed only by you (`/into`) — what every screen names and what `/merge`, `/pr` and an undo act on.
   *  Null on a row filed before v37, which lands as it always did; '' where the work opened with your checkout on none. */
  readonly landsOn: string | null;
  /** **What the board says of the work beside its words** (board data, 2026-10-24, v46): its change counted off git
   *  when the row moves (`row-news.ts rowFacts`), its review's verdict, its worker's plan — each kept in small columns, so a
   *  listing reads them off the kept row and never parses a body or asks git. Change and plan are absent until counted. */
  readonly change?: RowChange;
  readonly review?: RowReview;
  readonly plan?: RowPlan;
  /** **What reopening its worker's session takes** (5a, v51): the JSON its runner kept for the next resume
   *  (`harness/reopen.ts`); absent where none is kept. */
  readonly reopen?: string;
  /** The door it was filed through and what caused it there (`work-origin.ts`). Absent on a row filed before origins
   *  were kept, or by an older Briefy: unknown, and never read back off its brief. */
  readonly origin?: Origin;
};

/** The brief is patchable: a task that waited for another starts with its predecessors' results in it (A1). */
export type TaskPatch = Partial<Omit<TaskRow, 'id' | 'at' | 'updatedAt' | 'briefTitle' | 'reported' | 'mergedAt' | 'goalLandedAt' | 'unchanged' | 'mustPass' | keyof JobFields>> & LifecyclePatch & { readonly expectedOwnerRevision?: number; readonly expectedOwnerToken?: string };

/** The most rows one page of a repo's tasks holds: one `board.list` answer holds the daemon for this many, never 10,000. */
const TASK_PAGE_MAX = 500;
/** Where a page of tasks starts: after the row `after` names (the last page's `next`), and at most `limit` rows. */
type TaskPageAsk = { readonly after?: string | undefined; readonly limit?: number | undefined; /** Only these tasks, applied before the limit; an empty list holds none. */ readonly ids?: readonly string[] | undefined };
/** One page in filing order, and where the next one starts — null on the last. */
export type TaskPage = { readonly rows: readonly TaskRow[]; readonly next: string | null };

type RowListener = (id: string, row: TaskRow | null, patch: TaskPatch) => void;

export type TaskStore = {
  /** Files a task under the next short id ("1", "2", …) with where it came from, and returns the id: the door every
   *  filing takes (`test-policy.test.ts`). */
  addTaskFrom(origin: Origin, brief: string, mode: string, job?: { readonly request?: ShortJobRequest | undefined; readonly replaces?: string | undefined; readonly mustPass?: readonly string[] | undefined }): Result<string, Error>;
  /** The same row with no origin kept, as an older Briefy filed it: for tests and their fixtures alone. */
  addTask(brief: string, mode: string, request?: ShortJobRequest, replaces?: string): Result<string, Error>;
  /** Files short jobs that are parts of one request (a review's batch) in one transaction: every row, or none. */
  addTasks(jobs: readonly ShortJobFiling[]): Result<readonly string[], Error>;
  /** Files a task under a caller-chosen id if it does not exist yet (evals, resumes). */
  ensureTask(id: string, brief: string, mode: string, origin?: Origin): Result<void, Error>;
  updateTask(id: string, patch: TaskPatch): Result<void, Error>;
  /** Write inside a caller's transaction without publishing uncommitted rows to retained listings or listeners.
   *  Invoke the returned, idempotent publication after commit; discard it on rollback. */
  updateTaskDeferred(id: string, patch: TaskPatch): Result<() => void, Error>;
  /** **Every row change, heard** (scale step 6b, R29): a row filed, changed or removed — its id, and the row as it now
   *  stands or null, and the fields written (empty on filing/removal) — told after the write, from the one place every
   *  write passes. Listeners can recognize a report without keeping its body. Returns the listener's removal. */
  onRow(listener: RowListener): () => void;
  /** Remove a persisted task and its kept lookup, count and outcome contributions. Missing ids are unchanged. */
  deleteTask(id: string): Result<void, Error>;
  tasks(): Result<readonly TaskRow[], Error>;
  /** Completed outcomes kept by the writer; placement never reads the task table. */
  taskOutcomes(repo: string): Result<Outcomes, Error>;
  /** **One task's row, read by its key**: null where the store holds none. `tasks()` read every row to find one. */
  task(id: string): Result<TaskRow | null, Error>;
  /** **One repo's tasks, read by the index and paged** (g52): the order `tasks()` lists them in, a page at a time. The
   *  cursor names the last row read (its filing moment and rowid), never a position, so a row filed or changed between
   *  two pages neither repeats one nor skips one. No limit reads the repo whole. A view reads its own repo whatever is
   *  named, as `recent` does. */
  tasksIn(repo: string, page?: TaskPageAsk): Result<TaskPage, Error>;
  /** **One goal's tasks, read by the goal's key** (scale step 1), in the order `tasks()` lists them: a goal's listener
   *  asked every row of the board to find its own on each of its tasks' events. A view reads its own repo's. */
  goalTasks(goalId: string): Result<readonly TaskRow[], Error>;
  /** **The tasks counted, not read** (g51 step 4b): one row per repo · state · review, in the order each was first
   *  filed — so the first spelling of a repo still comes first. `repos.list` read every whole row to count them, and
   *  at 10,000 rows under eight drivers that scan was one of the reads holding the daemon's loop. With a repo,
   *  reads only that repo's kept groups; a view always names its own. */
  taskCounts(repo?: string): Result<readonly TaskCount[], Error>;
};

/** One task's row, or undefined where the store holds none — or cannot be read. */
export const taskIn = (store: Pick<TaskStore, 'task'>, taskId: string): TaskRow | undefined => {
  const row = store.task(taskId);
  return row.ok ? (row.value ?? undefined) : undefined;
};

/** v42 (g52): one repo's rows found by the index in filing order, so a board reads its own rows and not every repo's. */
export const TASKS_V42: readonly string[] = ['CREATE INDEX IF NOT EXISTS tasks_repo_at ON tasks (repo, at)'];

/** v44 (S243): task routing survives a restart independently of the repo's current role settings. */
export const TASKS_V44: readonly string[] = ['task_pin', 'switch_adapter', 'switch_model', 'effort'].map((column) => `ALTER TABLE tasks ADD COLUMN ${column} TEXT NOT NULL DEFAULT ''`);

/** v45 (S264): which of a task's waits only a shared file made, so a stalled predecessor holds back only real users. */
export const TASKS_V45: readonly string[] = ['ALTER TABLE tasks ADD COLUMN shares_on TEXT'];

/** v51 (5a): the session a stopped task's next worker takes up again, '' for none, so a restart keeps it. */
export const TASKS_V51: readonly string[] = ["ALTER TABLE tasks ADD COLUMN reopen TEXT NOT NULL DEFAULT ''"];

/** v52 (Dependable, part 15): the legs a task has run over all its runs (`TaskRow.legs`). */
export const TASKS_V52: readonly string[] = ['ALTER TABLE tasks ADD COLUMN legs INTEGER NOT NULL DEFAULT 0'];
/** v53 (Dependable, part 15): the weighted tokens a task has spent over all its runs (`TaskRow.tokensSpent`). */
export const TASKS_V53: readonly string[] = ['ALTER TABLE tasks ADD COLUMN tokens_spent INTEGER NOT NULL DEFAULT 0'];
/** v54: executor lifetime evidence survives a turn ending, lease replacement and a daemon restart. */
export const TASKS_V54: readonly string[] = ["ALTER TABLE tasks ADD COLUMN executor_exit TEXT NOT NULL DEFAULT ''"];

/** v57: user stop survives interruption, queue recovery and process replacement. */
export const TASKS_V57: readonly string[] = ["ALTER TABLE tasks ADD COLUMN stop_revision INTEGER NOT NULL DEFAULT 0", "ALTER TABLE tasks ADD COLUMN stop_reason TEXT NOT NULL DEFAULT ''"];
/** Who asked for a task's stop, beside its reason: '' on a row from before, read as no one said. */
export const TASKS_V80: readonly string[] = ["ALTER TABLE tasks ADD COLUMN stop_by TEXT NOT NULL DEFAULT ''"];
export const TASKS_V58: readonly string[] = ["ALTER TABLE tasks ADD COLUMN owner_revision INTEGER NOT NULL DEFAULT 0", "ALTER TABLE tasks ADD COLUMN owner_token TEXT NOT NULL DEFAULT ''"];

/** One verdict's findings, in json_each over `review_findings`: an object with a claim, and not overruled (S146). */
const STANDING = "FROM json_each(tasks.review_findings) WHERE type = 'object' AND json_type(value, '$.claim') = 'text' AND json_type(value, '$.superseded') IS NULL";
/** `severity.ts isBlocking`: every word but '' and `nit` blocks. */
const QUIET_WORD = "lower(trim(COALESCE(json_extract(value, '$.severity'), ''))) IN ('', 'nit')";
/** v46 (board data, 2026-10-24): the board's facts of a row (`TaskRow.change`, `.review`, `.plan`); NULL where none
 *  was counted. A row reviewed before v46 reads its verdict's counts off the list it filed, its head unknown. */
export const TASKS_V46: readonly string[] = [
  ...['change_added', 'change_removed', 'change_files', 'review_blocking', 'review_other', 'plan_done', 'plan_total'].map((column) => `ALTER TABLE tasks ADD COLUMN ${column} INTEGER`),
  'ALTER TABLE tasks ADD COLUMN review_state TEXT', 'ALTER TABLE tasks ADD COLUMN review_confidence REAL', 'ALTER TABLE tasks ADD COLUMN review_up_to TEXT',
  `UPDATE tasks SET review_state = 'reviewed', review_up_to = '', review_blocking = (SELECT COUNT(*) ${STANDING} AND NOT ${QUIET_WORD}), review_other = (SELECT COUNT(*) ${STANDING} AND ${QUIET_WORD}) WHERE json_valid(review_findings) AND json_type(review_findings) = 'array'`,
];

/** A cursor is the `at:rowid` of the last row a page held; anything else names no row and is refused, never read as
 *  "from the start" — a page that silently began again would show rows twice as if the list were complete. */
const CURSOR = /^(\d+):(\d+)$/;
const pageBounds = (page: TaskPageAsk): { readonly at: number; readonly rid: number; readonly limit: number; readonly ids: string | null } => {
  const cursor = page.after === undefined ? ['', '0', '0'] : CURSOR.exec(page.after);
  if (cursor === null) throw new Error(`no page starts after '${String(page.after)}': ask again from the first page`);
  const limit = page.limit ?? -1;
  if (page.limit !== undefined && !(Number.isInteger(limit) && limit > 0 && limit <= TASK_PAGE_MAX)) throw new Error(`a page holds 1 to ${String(TASK_PAGE_MAX)} tasks, not ${String(page.limit)}`);
  return { at: Number(cursor[1]), rid: Number(cursor[2]), limit, ids: page.ids === undefined ? null : JSON.stringify(page.ids) };
};

/** v39 (S2): what the merge gate passed, on the exact commit it ran on (`rows.ts RowWork.gated`). */
export const TASKS_V39: readonly string[] = ['ALTER TABLE tasks ADD COLUMN gated TEXT'];

/** v38: what the row's check said on its last red run, so the board shows which test is red, not only that one is. */
export const TASKS_V38: readonly string[] = ["ALTER TABLE tasks ADD COLUMN excerpt TEXT NOT NULL DEFAULT ''"];

/** v37 (task row 123): the branch the work lands on, kept with it so it never follows your checkout around. */
export const TASKS_V37: readonly string[] = ['ALTER TABLE tasks ADD COLUMN lands_on TEXT'];

/** v35 (task row 66): your name for a worker, kept with its task so every client and a restart read the same one. */
export const TASKS_V35: readonly string[] = ["ALTER TABLE tasks ADD COLUMN name TEXT NOT NULL DEFAULT ''"];

/** v34 (rooms P1b, task row 4): the session a room owns, so a room survives the daemon's restart. */
export const TASKS_V34: readonly string[] = ["ALTER TABLE tasks ADD COLUMN room TEXT NOT NULL DEFAULT ''"];

/** v28 (T72): the commit that landed this task, written by the merge that made it. `^Z` reverts *this* sha
 *  instead of whatever the history's newest `Merge <label>` line happens to be, and a row merged before v28
 *  still falls back to that search rather than losing its undo. */
export const TASKS_V28: readonly string[] = ['ALTER TABLE tasks ADD COLUMN landed TEXT'];

/** v27 (T57 row 2): the review's findings on the task they are about, so a one-call review — which has no row
 *  of its own — is read by `/review`, `/report` and `/dismiss` exactly as a session review is. */
export const TASKS_V27: readonly string[] = ['ALTER TABLE tasks ADD COLUMN review_findings TEXT'];

/** v22 (row 20): when a finished row was removed from the crew; 0 while it is in it, and 0 again when the task
 *  starts again. `NOT NULL DEFAULT 0` rather than a nullable time so one COALESCE update can put a row back. */
export const TASKS_V22: readonly string[] = ['ALTER TABLE tasks ADD COLUMN dismissed_at INTEGER NOT NULL DEFAULT 0'];

/** v20 (P10): the tester's commits, so the verifier can refuse a builder that edited what they hold. */
export const TASKS_V20: readonly string[] = ['ALTER TABLE tasks ADD COLUMN tested TEXT'];

/** v19 (§5): the identity a task is filed under, so a second filing of the same line on the same base finds it. */
export const TASKS_V19: readonly string[] = ["ALTER TABLE tasks ADD COLUMN task_hash TEXT NOT NULL DEFAULT ''", 'CREATE INDEX IF NOT EXISTS tasks_hash ON tasks (task_hash)'];

/** v16 (M11.4): what the repo's own check says about the branch while the task runs, on the row. */
export const TASKS_V16: readonly string[] = ["ALTER TABLE tasks ADD COLUMN checks TEXT NOT NULL DEFAULT ''"];

/** Added after v13 (A8): which repo this task belongs to. */
export const TASKS_V14: readonly string[] = ['ALTER TABLE tasks ADD COLUMN repo TEXT'];

/** v15 — rows from before repos were told apart carry no repo, and a row with no repo was shown in *every*
 *  attachment's board on purpose ("your board, as it was"). That promise is kept where it can be: if this store
 *  has only ever served one repo, its legacy rows unambiguously belong to that one and are stamped with it. If
 *  it has served several, they belong to nobody a migration can name, and are stamped as belonging to no repo
 *  rather than left to appear on everyone's board (§13, the store's fail-open). Nothing is guessed either way.
 *  `''` is a real value, so after this no row is NULL and the view no longer has to fail open for one. */
export const TASKS_V15: readonly string[] = [
  "UPDATE tasks SET repo = COALESCE((SELECT r FROM (SELECT DISTINCT repo AS r FROM tasks WHERE repo IS NOT NULL) WHERE (SELECT COUNT(DISTINCT repo) FROM tasks WHERE repo IS NOT NULL) = 1), '') WHERE repo IS NULL",
];

/** Added after v11 (A3): the task a review reviews, or the review a fix answers. */
export const TASKS_V12: readonly string[] = ['ALTER TABLE tasks ADD COLUMN review_of TEXT'];

/** Added after v10 (A2): where this task's branch forked, which no later git state can recompute. */
export const TASKS_V11: readonly string[] = ['ALTER TABLE tasks ADD COLUMN base TEXT'];

/** Added after v7: applied with ALTER TABLE so a developer's board survives the upgrade. */
export const TASKS_V8: readonly string[] = ['ALTER TABLE tasks ADD COLUMN worktree TEXT', 'ALTER TABLE tasks ADD COLUMN branch TEXT', 'ALTER TABLE tasks ADD COLUMN report TEXT'];

export const TASKS_SCHEMA =
  "CREATE TABLE tasks (id TEXT PRIMARY KEY, at INTEGER NOT NULL, updated_at INTEGER NOT NULL, brief TEXT NOT NULL, mode TEXT NOT NULL DEFAULT 'implement', state TEXT NOT NULL DEFAULT 'queued', worker_id TEXT, adapter TEXT, model TEXT, context_tokens INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0, last_action TEXT NOT NULL DEFAULT '', checkpoint TEXT, rules_hash TEXT NOT NULL DEFAULT '', card_hash TEXT NOT NULL DEFAULT '', summary TEXT NOT NULL DEFAULT '');";

/** No review on record: one object every such row shares, so 10,000 kept rows hold one. */
const NO_REVIEW: RowReview = Object.freeze({ state: 'none', blocking: 0, other: 0, confidence: null, upTo: '' });
const counted = (n: unknown): number => (typeof n === 'number' || typeof n === 'bigint' ? Number(n) : 0);
const REVIEW_STATES: readonly RowReview['state'][] = ['reviewed', 'failed'];
const reviewFrom = (row: Record<string, unknown>): RowReview => {
  // A v46 store written before the rename called a completed review `done`.
  const state = row['review_state'] === 'done' ? 'reviewed' : REVIEW_STATES.find((s) => s === row['review_state']);
  const sure = row['review_confidence'];
  return state === undefined ? NO_REVIEW : { state, blocking: counted(row['review_blocking']), other: counted(row['review_other']), confidence: typeof sure === 'number' ? sure : null, upTo: str(row['review_up_to']) ?? '' };
};
const factsIn = (row: Record<string, unknown>): Pick<TaskRow, 'change' | 'review' | 'plan'> => ({
  ...(row['change_files'] === null || row['change_files'] === undefined ? {} : { change: { added: counted(row['change_added']), removed: counted(row['change_removed']), files: counted(row['change_files']) } }),
  review: reviewFrom(row),
  ...(row['plan_total'] === null || row['plan_total'] === undefined ? {} : { plan: { done: counted(row['plan_done']), total: counted(row['plan_total']) } }),
});

/** Each fact's columns in `updateTask`'s order, NULL to every one where the patch leaves the fact out. A review's
 *  confidence may be written back to null: the state bound beside it says the review was written at all. */
const changeColumns = (c: RowChange | undefined): readonly (number | null)[] => (c === undefined ? [null, null, null] : [c.added, c.removed, c.files]);
const reviewColumns = (r: RowReview | undefined): readonly (string | number | null)[] => (r === undefined ? [null, null, null, null, null, null] : [r.state, r.blocking, r.other, r.state, r.confidence, r.upTo]);
const planColumns = (p: RowPlan | undefined): readonly (number | null)[] => (p === undefined ? [null, null] : [p.done, p.total]);
/** A patch's facts as `updateTask` binds them, each checked before it is kept: one it cannot read is refused, never stored. */
const factColumns = (p: TaskPatch): readonly (string | number | null)[] => {
  for (const [fact, schema] of [[p.change, rowChange], [p.review, rowReview], [p.plan, rowPlan]] as const) if (fact !== undefined) schema.parse(fact);
  return [...changeColumns(p.change), ...reviewColumns(p.review), ...planColumns(p.plan)];
};

/** What the task's watch kept over all its runs (v52, v53): each absent until it counts one. */
const spentIn = (row: Record<string, unknown>): Pick<TaskRow, 'legs' | 'tokensSpent'> => ({
  ...(counted(row['legs']) > 0 ? { legs: counted(row['legs']) } : {}),
  ...(counted(row['tokens_spent']) > 0 ? { tokensSpent: counted(row['tokens_spent']) } : {}),
});

/** The kept session (v51), only where one is kept. */
const reopenIn = (row: Record<string, unknown>): Pick<TaskRow, 'reopen'> => (typeof row['reopen'] === 'string' && row['reopen'] !== '' ? { reopen: row['reopen'] } : {});
const executorExitIn = (row: Record<string, unknown>): Pick<TaskRow, 'executorExit'> => (typeof row['executor_exit'] === 'string' && row['executor_exit'] !== '' ? { executorExit: row['executor_exit'] } : {}); const stopFields = (row: Record<string, unknown>): Pick<TaskRow, 'stopRevision' | 'stopReason'> => ({ ...(Number(row['stop_revision'] ?? 0) === 0 ? {} : { stopRevision: Number(row['stop_revision']) }), ...(typeof row['stop_reason'] === 'string' && row['stop_reason'] !== '' ? { stopReason: row['stop_reason'] } : {}), ...(typeof row['stop_by'] === 'string' && row['stop_by'] !== '' ? { stopBy: row['stop_by'] } : {}) });
const taskRow = (row: Record<string, unknown>): TaskRow => ({
  ...rowHead(row),
  ...rowWork(row),
  ...factsIn(row),
  ...jobFields(row),
  ...landingsIn(row),
  ...reopenIn(row),
  ...originIn(row),
  brief: String(row['brief']),
  mode: String(row['mode']),
  state: String(row['state']),
  workerId: str(row['worker_id']),
  adapter: str(row['adapter']),
  model: str(row['model']),
  ...routingFields(row),
  contextTokens: Number(row['context_tokens']),
  ...spentIn(row), ...unbilledIn(row),
  costUsd: Number(row['cost_usd']),
  lastAction: String(row['last_action']),
  ...executorExitIn(row), ...ownerFields(row), ...stopFields(row), ...heldIn(row),
  checks: typeof row['checks'] === 'string' ? row['checks'] : '',
  ...(typeof row['excerpt'] === 'string' && row['excerpt'] !== '' ? { excerpt: row['excerpt'] } : {}),
  checkpoint: str(row['checkpoint']),
  rulesHash: String(row['rules_hash']),
  cardHash: String(row['card_hash']),
  taskHash: typeof row['task_hash'] === 'string' ? row['task_hash'] : '',
  tested: str(row['tested']),
  reviewFindings: str(row['review_findings']),
  dismissedAt: typeof row['dismissed_at'] === 'number' ? row['dismissed_at'] : 0,
  room: typeof row['room'] === 'string' ? row['room'] : '',
  name: typeof row['name'] === 'string' ? row['name'] : '',
  landsOn: str(row['lands_on']),
  goalId: str(row['goal_id']),
  dependsOn: str(row['depends_on']),
  sharesOn: str(row['shares_on']),
  base: str(row['base']),
  reviewOf: str(row['review_of']),
  repo: str(row['repo']),
});

export const taskStore = (db: Db, ownerKey?: () => void): TaskStore & {
  readonly rekeyTasks: (from: string, to: string) => void;
  readonly removeTask: (id: string) => void;
  /** Reads a row again whose facts an event changed, and tells it as any row change is. */
  readonly refreshLanded: (id: string) => void;
} => {
  const insertTask = db.prepare('INSERT OR IGNORE INTO tasks (id, at, updated_at, brief, mode) VALUES (?, ?, ?, ?, ?)');
  const deleteTask = db.prepare('DELETE FROM tasks WHERE id = ?');
  // The next id read and taken in one statement, under the write lock (scale step 1): read apart from the insert, two
  // processes adding a task at once (the daemon and `briefy memory`, say) read one id, and the second insert, ignored, still
  // handed that id back as its own: 38–59 of 120 ids handed out twice, three processes adding 40 each.
  const insertNext = shortJobWriter(db);
  const selectTasks = db.prepare('SELECT rowid AS rid, id FROM tasks ORDER BY at ASC, rowid ASC');
  const selectTask = db.prepare(`${selectWithOrigin(db, 'task', `${UNNAMED}, ${GOAL_LANDED}, ${UNCHANGED}, ${unbilledUse(db)}`)} WHERE w.id = ?`), origins = originWriter(db), mustPass = mustPassOn(db);
  // The merge clock changes only on a state transition, in the same write and row news as the state.
  // Other columns are COALESCEd, so one statement serves every partial update without building SQL from keys.
  const updateTask = db.prepare(
    `UPDATE tasks SET ${HELD_SET}, merged_at = CASE WHEN ? = 'merged' AND state <> 'merged' THEN ? WHEN ? IS NOT NULL AND ? <> 'merged' THEN NULL ELSE merged_at END, brief = COALESCE(?, brief), goal_id = COALESCE(?, goal_id), depends_on = COALESCE(?, depends_on), base = COALESCE(?, base), review_of = COALESCE(?, review_of), repo = COALESCE(?, repo), mode = COALESCE(?, mode), state = COALESCE(?, state), worker_id = COALESCE(?, worker_id), adapter = COALESCE(?, adapter), model = COALESCE(?, model), context_tokens = COALESCE(?, context_tokens), cost_usd = COALESCE(?, cost_usd), last_action = COALESCE(?, last_action), executor_exit = COALESCE(?, executor_exit), owner_revision = COALESCE(?, owner_revision), owner_token = COALESCE(?, owner_token), stop_revision = COALESCE(?, stop_revision), stop_reason = COALESCE(?, stop_reason), stop_by = COALESCE(?, stop_by), checks = COALESCE(?, checks), excerpt = COALESCE(?, excerpt), checkpoint = COALESCE(?, checkpoint), rules_hash = COALESCE(?, rules_hash), card_hash = COALESCE(?, card_hash), task_hash = COALESCE(?, task_hash), tested = COALESCE(?, tested), review_findings = COALESCE(?, review_findings), dismissed_at = COALESCE(?, dismissed_at), summary = COALESCE(?, summary), worktree = COALESCE(?, worktree), branch = COALESCE(?, branch), report = COALESCE(?, report), landed = COALESCE(?, landed), gated = COALESCE(?, gated), room = COALESCE(?, room), name = COALESCE(?, name), lands_on = COALESCE(?, lands_on), task_pin = COALESCE(?, task_pin), switch_adapter = COALESCE(?, switch_adapter), switch_model = COALESCE(?, switch_model), effort = COALESCE(?, effort), shares_on = COALESCE(?, shares_on), legs = COALESCE(?, legs), tokens_spent = COALESCE(?, tokens_spent), reopen = COALESCE(?, reopen), change_added = COALESCE(?, change_added), change_removed = COALESCE(?, change_removed), change_files = COALESCE(?, change_files), review_state = COALESCE(?, review_state), review_blocking = COALESCE(?, review_blocking), review_other = COALESCE(?, review_other), review_confidence = CASE WHEN ? IS NULL THEN review_confidence ELSE ? END, review_up_to = COALESCE(?, review_up_to), plan_done = COALESCE(?, plan_done), plan_total = COALESCE(?, plan_total), updated_at = ? WHERE id = ? AND (? IS NULL OR state IN (SELECT value FROM json_each(?))) AND (? IS NULL OR owner_revision = ?) AND (? IS NULL OR owner_token = ?) ${TASK_HELD_WHERE}`,
  );
  const read = (id: string): TaskRow => {
    const row = selectTask.get(id);
    if (row === undefined) throw new Error(`no task #${id}`);
    return mustPass.on(taskRow(row));
  };
  const find = (id: string): TaskRow | null => {
    const row = selectTask.get(id);
    return row === undefined ? null : mustPass.on(taskRow(row));
  };
  const kept = taskState(db, read);
  for (const row of selectTasks.all()) {
    const now = read(String(row['id']));
    kept.put(now, Number(row['rid']));
  }
  const listeners = new Set<RowListener>();
  const told = (id: string, row: TaskRow | null, patch: TaskPatch = {}): void => {
    for (const l of listeners) attempt(() => { l(id, row, patch); });
  };
  const refresh = (id: string, patch: TaskPatch = {}): void => {
    afterCommit(db, () => {
      const row = selectTask.get(id);
      if (row === undefined) return;
      const now = mustPass.on(taskRow(row));
      kept.put(now, Number(row['rid']));
      told(id, now, patch);
    });
  };
  const removed = (id: string): void => {
    afterCommit(db, () => {
      kept.remove(id);
      origins.release(id);
      told(id, null);
    });
  };
  const publication = (id: string, patch: TaskPatch): (() => void) => {
    let published = false;
    return () => { if (!published) { published = true; refresh(id, patch); } };
  };
  const write = (id: string, input: TaskPatch): (() => void) => {
    const patch = taskOwnerPatch(ownerKey, id, input);
    const allowed = lifecycleSources('task', patch.state, patch.fromStates);
    const sources = allowed === null ? null : JSON.stringify(allowed);
    const p = ['done', 'merged'].includes(patch.state ?? '') ? { ...patch, taskPin: '', switchAdapter: '', switchModel: '', reopen: patch.reopen ?? '' } : patch;
    const nextState = p.state ?? null;
    const now = Date.now();
    const cols = [p.brief, p.goalId, p.dependsOn, p.base, p.reviewOf, p.repo, p.mode, p.state, p.workerId, p.adapter, p.model, p.contextTokens, p.costUsd, p.lastAction, p.executorExit, p.ownerRevision, p.ownerToken, p.stopRevision, p.stopReason, p.stopBy, p.checks, p.excerpt, p.checkpoint, p.rulesHash, p.cardHash, p.taskHash, p.tested, p.reviewFindings, p.dismissedAt, p.summary, p.worktree, p.branch, p.report, p.landed, p.gated, p.room, p.name, p.landsOn, p.taskPin, p.switchAdapter, p.switchModel, p.effort, p.sharesOn, p.legs, p.tokensSpent, p.reopen, ...factColumns(p)];
    if (Number(updateTask.run(...heldSetArguments(p), nextState, now, nextState, nextState, ...cols.map((v) => v ?? null), now, id, sources, sources, ...ownerArguments(patch), ...heldArguments(p)).changes) === 0) {
      const before = find(id);
      guardLifecycle('task', before?.state ?? LIFECYCLE.task.initial, patch.state, patch.fromStates); heldRefusal(id, before, patch);
      if (before === null) return () => undefined;
      throw new Error(`task #${id} changed during its update`);
    }
    return publication(id, p);
  };
  // The row and its origin are one write; listeners hear the row once it is committed.
  const filed = (origin: Origin | undefined, brief: string, mode: string, job: Parameters<TaskStore['addTaskFrom']>[3] = {}): string => {
    const id = transact(db, () => { const made = insertNext(brief, mode, job.request, job.replaces); origins.keep('task', made, origin); mustPass.keep(made, job.mustPass); return made; });
    for (const row of [id, job.replaces]) if (row !== undefined) refresh(row);
    return id;
  };
  return {
    // A repo's folder moved (`store.ts rekey`): its rows' keys follow; its clients attach again at the new folder.
    rekeyTasks: kept.rekey,
    removeTask: removed,
    refreshLanded: (id) => { for (const row of landedWith(id, (at) => find(at)?.origin)) refresh(row); },
    onRow: (listener) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    addTask: (brief, mode, request, replaces) => attempt(() => filed(undefined, brief, mode, { request, replaces })),
    addTaskFrom: (origin, brief, mode, job) => attempt(() => filed(origin, brief, mode, job)),
    addTasks: (jobs) =>
      attempt(() => {
        if (jobs.length === 0) throw new Error('there are no short jobs to file');
        const ids = transact(db, () => jobs.map((j) => insertNext(j.brief, j.mode, j.request)));
        for (const id of ids) refresh(id);
        return ids;
      }),
    ensureTask: (id, brief, mode, origin) => attempt(() => {
      if (transact(db, () => { const made = Number(insertTask.run(id, Date.now(), Date.now(), brief, mode).changes) > 0; if (made) origins.keep('task', id, origin); return made; })) refresh(id);
    }),
    updateTask: (id, patch) => attempt(() => { write(id, patch)(); }),
    updateTaskDeferred: (id, patch) => attempt(() => write(id, patch)),
    deleteTask: (id) => attempt(() => { if (Number(deleteTask.run(id).changes) > 0) { origins.forget('task', id); mustPass.forget(id); removed(id); } }),
    tasks: () => attempt(kept.tasks),
    taskOutcomes: (repo) => attempt(() => kept.outcomes(repo)),
    task: (id) => attempt(() => find(id)),
    tasksIn: (repo, page = {}) => attempt(() => kept.page(repo, pageBounds(page))),
    goalTasks: (goalId) => attempt(() => kept.ofGoal(goalId)),
    taskCounts: (repo) => attempt(() => kept.counts(repo)),
  };
};

/** Existing row updates share one commit. Nested commit and rollback hooks follow their outermost outcome. */
export const taskTransactions = (db: Db): { readonly transaction: <T>(work: () => Result<T, Error>, committed?: (value: T) => void, rolledBack?: () => void) => Result<T, Error> } => ({
  transaction: (work, committed, rolledBack) => attempt(() => transact(db, () => {
    if (rolledBack !== undefined) onRollback(db, rolledBack);
    const result = work(); if (!result.ok) throw result.error;
    if (committed !== undefined) afterCommit(db, () => { committed(result.value); });
    return result.value;
  })),
});
