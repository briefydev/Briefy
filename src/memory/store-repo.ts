// One store, several repos (A8): this view files everything with the repo it happened in and shows back only
// what belongs there. Rows written before a daemon served more than one repo carried no repo and were visible
// everywhere; v15 stamps them once — with the single repo the store served, or with none when it served several
// and nothing could honestly say whose they were — so nothing is shown to an attachment it has nothing to do
// with, and nothing is guessed either (§13).
import { ok, type Result } from '../core/result.js';
import type { Store } from './store.js';
import type { GoalRow } from './store-goals.js';
import type { TaskRow } from './store-tasks.js';

/** v15 stamped every legacy row with the one repo the store served, or with '' when it served several and nothing
 *  could honestly say whose it was. A row a bare view files is still NULL (below). Both belong to no repo, so this
 *  asks one question and no longer has to keep every unstamped row visible everywhere (§13, the store's fail-open). */
const mine = <T extends { readonly repo: string | null }>(rows: Result<readonly T[], Error>, repo: string): Result<readonly T[], Error> =>
  rows.ok ? ok(rows.value.filter((r) => (r.repo ?? '') === repo)) : rows;

/** One row read by its key, shown only where it is this repo's: what `mine` is for a list. */
const own = <T extends { readonly repo: string | null }>(row: Result<T | null, Error>, repo: string): Result<T | null, Error> =>
  row.ok && row.value !== null && (row.value.repo ?? '') !== repo ? ok(null) : row;

/** The same store, bound to one repo: what it files carries the repo, what it lists is that repo's.
 *  An attachment outside any repo files rows that belong to no repo, so it writes them unstamped — but it still
 *  reads a view, never the raw store: reading everyone's rows is how one finished task was picked up by an
 *  attachment that had nothing to do with it (§13, complaint 11).
 *
 *  **Events are read by `stamp`, the key the attachment's bus writes** (`boot.ts`: the folder, which is the repo
 *  where there is one). The bare view kept the raw `recent`, and `''` read as no filter, so a folder with no git
 *  opened on every repo's transcript (2026-09-21). One key for what the bus stamps and what the view replays (R7). */
export const forRepo = (store: Store, repo: string, stamp: string = repo): Store => {
  // `from` passes through: a view that dropped it read "this week" as all time (found on the owner's store, 2026-09-25).
  const recent: Store['recent'] = (types, limit, _repo, from) => store.recent(types, limit, stamp, from);
  // **A memory list names its repo, or reads this one's** (row 53): this repo's facts and the global ones. The judge
  // and the verifier's rule checks list rules naming none (`judge.ts`, `tasks.ts`, `room-done.ts`), and read every
  // repo's, so a rule `/import` kept for one repo held every repo's workers. A search still names its own scope.
  const byKind: Store['byKind'] = (kind, of, goalId) => store.byKind(kind, of ?? repo, goalId);
  // **A bare folder lists no task and no goal** (2026-10-01). Nothing is filed there (`delegated.ts beforeFiling`),
  // and `''` is every bare folder at once: read as this folder's, one folder's failed goal sat on the board of every
  // bare folder opened after it — the owner's `ni1` showed another folder's g2, two weeks old.
  if (repo === '') return { ...store, tasks: () => ok([]), task: () => ok(null), tasksIn: () => ok({ rows: [], next: null }), goalTasks: () => ok([]), taskCounts: () => ok([]), taskOutcomes: () => ok(new Map()), goals: () => ok([]), goal: () => ok(null), recent, byKind };
  // **A view's tasks are read by the index**: `WHERE repo = ?` finds this repo's rows, where reading every
  // repo's 10,000 and filtering them here held the daemon's loop on each of the hundred callers of `tasks()`.
  const tasksIn: Store['tasksIn'] = (_repo, page) => store.tasksIn(repo, page);
  return {
    ...store,
    addTask: (brief, mode, request, replaces) => {
      const filed = store.addTask(brief, mode, request === undefined ? undefined : { ...request, repo }, replaces);
      if (filed.ok) store.updateTask(filed.value, { repo });
      return filed;
    },
    addTasks: (jobs) => {
      const filed = store.addTasks(jobs.map((j) => ({ ...j, request: { ...j.request, repo } })));
      if (filed.ok) for (const id of filed.value) store.updateTask(id, { repo });
      return filed;
    },
    ensureTask: (id, brief, mode) => {
      const filed = store.ensureTask(id, brief, mode);
      store.updateTask(id, { repo });
      return filed;
    },
    tasks: (): Result<readonly TaskRow[], Error> => {
      const whole = tasksIn(repo);
      return whole.ok ? ok(whole.value.rows) : whole;
    },
    tasksIn,
    taskOutcomes: () => store.taskOutcomes(repo),
    // One row by its key, shown only where it is this repo's: the view `tasks()` is, for one id.
    task: (id) => own(store.task(id), repo),
    goalTasks: (goalId) => mine(store.goalTasks(goalId), repo),
    taskCounts: () => store.taskCounts(repo),
    addGoal: (line, owner) => {
      const filed = store.addGoal(line, owner);
      if (filed.ok) store.updateGoal(filed.value, { repo });
      return filed;
    },
    goals: (): Result<readonly GoalRow[], Error> => mine(store.goals(), repo),
    // One goal by its key, shown only where it is this repo's: the view `goals()` is, for one id.
    goal: (id) => own(store.goal(id), repo),
    recent,
    byKind,
  };
};
