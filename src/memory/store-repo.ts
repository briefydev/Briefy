// One store, several repos (A8): this view files everything with the repo it happened in and shows back only
// what belongs there. Rows written before a daemon served more than one repo carried no repo and were visible
// everywhere; v15 stamps them once — with the single repo the store served, or with none when it served several
// and nothing could honestly say whose they were — so nothing is shown to an attachment it has nothing to do
// with, and nothing is guessed either (§13).
import type { Stamped } from '../core/events.js';
import { mapOk, ok, type Result } from '../core/result.js';
import type { Memory, Store } from './store.js';
import type { FlowRow } from './store-flows.js';
import { saidHere } from './store-memories.js';
import { filedWhere } from './work-origin.js';
import type { GoalRow } from './store-goals.js';
import type { TaskRow } from './store-tasks.js';
import type { ShortJobRequest } from './short-jobs.js';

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
 *  opened on every repo's transcript (2026-09-21). One key for what the bus stamps and what the view replays (R7).
 *
 *  `mayOpen`: whether the person's own work may open in this repo now, which each root filed here keeps. */
export const forRepo = (store: Store, repo: string, stamp: string = repo, mayOpen?: () => boolean): Store => {
  // `from` passes through: a view that drops it reads "this week" as all time.
  const recent: Store['recent'] = (types, limit, _repo, from) => store.recent(types, limit, stamp, from);
  // **A memory list names its repo, or reads this one's** (row 53): this repo's facts and the global ones, so a rule
  // `/import` kept for one repo reaches that repo's workers alone. A search still names its own scope.
  const byKind: Store['byKind'] = (kind, of, goalId) => store.byKind(kind, of ?? repo, goalId);
  // **A bare folder lists no task and no goal**. Nothing is filed there (`delegated.ts beforeFiling`),
  // and `''` is every bare folder at once: read as this folder's, one folder's failed goal would sit on the board of
  // every bare folder opened after it.
  if (repo === '') return { ...store, tasks: () => ok([]), task: () => ok(null), tasksIn: () => ok({ rows: [], next: null }), goalTasks: () => ok([]), taskCounts: () => ok([]), taskOutcomes: () => ok(new Map()), goals: () => ok([]), goal: () => ok(null), recent, byKind };
  // **A view's tasks are read by the index**: `WHERE repo = ?` finds this repo's rows, where reading every
  // repo's 10,000 and filtering them here held the daemon's loop on each of the hundred callers of `tasks()`.
  const tasksIn: Store['tasksIn'] = (_repo, page) => store.tasksIn(repo, page);
  // A row filed through this view is this repo's, and so is the request it spends.
  const mineOf = (request: ShortJobRequest | undefined): ShortJobRequest | undefined => (request === undefined ? undefined : { ...request, repo });
  const inRepo = (filed: Result<string, Error>): Result<string, Error> => { if (filed.ok) store.updateTask(filed.value, { repo }); return filed; };
  const goalInRepo = (filed: Result<string, Error>): Result<string, Error> => { if (filed.ok) store.updateGoal(filed.value, { repo }); return filed; };
  return {
    ...store,
    addTask: (brief, mode, request, replaces) => inRepo(store.addTask(brief, mode, mineOf(request), replaces)),
    addTaskFrom: (origin, brief, mode, job = {}) => inRepo(store.addTaskFrom(filedWhere(origin, mayOpen), brief, mode, { ...job, request: mineOf(job.request) })),
    addTasks: (jobs) => {
      const filed = store.addTasks(jobs.map((j) => ({ ...j, request: { ...j.request, repo } })));
      if (filed.ok) for (const id of filed.value) store.updateTask(id, { repo });
      return filed;
    },
    ensureTask: (id, brief, mode, origin) => {
      const filed = store.ensureTask(id, brief, mode, origin);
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
    addGoalFrom: (origin, line, owner) => goalInRepo(store.addGoalFrom(filedWhere(origin, mayOpen), line, owner)),
    addGoal: (line, owner) => goalInRepo(store.addGoal(line, owner)),
    goals: (): Result<readonly GoalRow[], Error> => mine(store.goals(), repo),
    // One goal by its key, shown only where it is this repo's: the view `goals()` is, for one id.
    goal: (id) => own(store.goal(id), repo),
    recent,
    byKind,
  };
};

/** `of`, asked once an id within one read: a goal's part reads its goal and every task of it to answer. */
const askedOnce = (of: (id: string) => boolean): ((id: string) => boolean) => {
  const said = new Map<string, boolean>();
  return (id) => {
    const known = said.get(id);
    if (known !== undefined) return known;
    const now = of(id);
    said.set(id, now);
    return now;
  };
};
/** The work an event is about: the task it names, or its goal where it names no task. */
const namedBy = (e: Stamped): unknown => ('taskId' in e ? e.taskId : undefined) ?? ('goalId' in e ? e.goalId : undefined);
const idsOf = <T extends { readonly id: string }>(rows: Result<readonly T[], Error>, mine: (id: string) => boolean): Result<readonly string[], Error> => (rows.ok ? ok(rows.value.map((r) => r.id).filter(mine)) : rows);

/** **The same store, showing only the work `of` says yes to**: its rows, and the events about it. What a turn the chat takes
 *  by itself for the person reads (`harness/front.ts`), by whichever tool or command. `of` says yes only to rows this
 *  store shows, as a row it cannot read leads back to nobody.
 *
 *  A read is filtered as it comes back. Only a read that came back full and lost rows to the filter can have missed older
 *  ones: that read is made again with the ids of their work in it, before its limit. `of` is asked at each read, so a row
 *  that stops being theirs during a turn is gone from the next one. */
export const onlyWork = (store: Store, of: (id: string) => boolean): Store => {
  const some = <T extends { readonly id: string }>(rows: Result<readonly T[], Error>): Result<readonly T[], Error> => (rows.ok ? ok(rows.value.filter((r) => of(r.id))) : rows);
  const recent: Store['recent'] = (types, limit, repo, from = {}) => {
    const mine = askedOnce(of);
    if (from.about !== undefined) return store.recent(types, limit, repo, { ...from, about: from.about.filter(mine) });
    const read = store.recent(types, limit, repo, from);
    if (!read.ok) return read;
    const kept = read.value.filter((e) => { const id = namedBy(e); return typeof id === 'string' && mine(id); });
    if (read.value.length < limit || kept.length === read.value.length) return ok(kept);
    const tasks = idsOf(store.tasks(), mine), goals = idsOf(store.goals(), mine);
    if (!tasks.ok) return tasks;
    return goals.ok ? store.recent(types, limit, repo, { ...from, about: [...tasks.value, ...goals.value] }) : goals;
  };
  const tasksIn: Store['tasksIn'] = (repo, page = {}) => {
    const mine = askedOnce(of);
    if (page.ids !== undefined) return store.tasksIn(repo, { ...page, ids: page.ids.filter(mine) });
    const read = store.tasksIn(repo, page);
    if (!read.ok) return read;
    const rows = read.value.rows.filter((r) => mine(r.id));
    if (read.value.next === null || rows.length === read.value.rows.length) return ok({ ...read.value, rows });
    // The rows from this page on, asked once each, and the page read again with those that are theirs.
    const rest = store.tasksIn(repo, { after: page.after }), ids = idsOf(rest.ok ? ok(rest.value.rows) : rest, mine);
    return ids.ok ? store.tasksIn(repo, { ...page, ids: ids.value }) : ids;
  };
  return {
    ...store,
    workOnly: true,
    tasks: () => some(store.tasks()),
    tasksIn,
    goalTasks: (goalId) => some(store.goalTasks(goalId)),
    goals: () => some(store.goals()),
    task: (id) => (of(id) ? store.task(id) : ok(null)),
    goal: (id) => (of(id) ? store.goal(id) : ok(null)),
    goalDone: (goalId) => (of(goalId) ? store.goalDone(goalId) : ok(null)),
    events: (id, ...how) => (of(id) ? store.events(id, ...how) : ok([])),
    recent,
    // No limit can cut a count: it reads every task with a decision once, and the parks still waiting, never every row.
    decidedCount: (repo) => store.decidedCount(repo, askedOnce(of)),
    parksWaiting: (repo, now) => { const mine = askedOnce(of); return mapOk(store.parksWaiting(repo, now), (rows) => rows.filter((e) => { const id = namedBy(e); return typeof id === 'string' && mine(id); })); },
  };
};

const views = new WeakMap<Store, Map<string | undefined, Store>>();
/** **The same store, showing only the memories the person kept** (`store-memories.ts Memory.owner`): all the chat reads of
 *  them while it runs as the person. One view a store, so what is compiled from it is kept (`compile.ts`).
 *
 *  `openIn`: only what open work in that repo is told instead, which is what they kept since that was asked, and what the
 *  repo's own files say. The reason, source and tags on a row the files alone say may be another sender's, so they are left out,
 *  all but the goal it is for: that tag only narrows who is told the row. A browser or phone goal there runs the flows such work
 *  left, by their own steps: a site's module is one file for everybody's. An element's kept name may be another sender's words,
 *  so such a goal looks at the element again. */
export const keptHere = (store: Store, openIn?: string): Store => {
  const made = views.get(store) ?? new Map<string | undefined, Store>(), kept = made.get(openIn);
  if (kept !== undefined) return kept;
  const read = (m: Memory): readonly Memory[] => {
    if (openIn === undefined || saidHere(m)) return m.owner === true ? [m] : [];
    return m.declaredIn?.includes(openIn) === true ? [{ ...m, why: '', source: '', tags: m.tags.filter((tag) => tag.startsWith('goal:')) }] : [];
  };
  const ownFlow = (f: FlowRow): readonly FlowRow[] => (f.own ? [{ ...f, module: null }] : []);
  const flows: Partial<Store> = openIn === undefined ? {} : {
    keepFlow: (f, at) => store.keepFlow({ ...f, own: true }, at),
    flowOf: (...asked) => mapOk(store.flowOf(...asked), (f) => (f === null ? null : ownFlow(f)[0] ?? null)),
    flowsOf: (...asked) => mapOk(store.flowsOf(...asked), (rows) => rows.flatMap(ownFlow)),
    flowsOfGoal: (...asked) => mapOk(store.flowsOfGoal(...asked), (rows) => rows.flatMap(ownFlow)),
    looksOf: () => ok([]),
  };
  const view: Store = {
    ...store, ...flows,
    byKind: (...asked) => mapOk(store.byKind(...asked), (rows) => rows.flatMap(read)),
    memoryById: (id) => mapOk(store.memoryById(id), (m) => (m === null ? null : read(m)[0] ?? null)),
    recall: (query, limit, repo, scope) => mapOk(store.recall(query, limit, repo, { ...scope, ...(openIn === undefined ? { owner: true } : { openIn }) }), (rows) => rows.flatMap(read)),
  };
  views.set(store, made.set(openIn, view));
  return view;
};

/** **The memories work is told**: those of `keptHere` for its repo where what it reads is the person's alone
 *  (`work-origin.ts ownContext`), and every one the repo has for any other. `id`: a task or a goal. `lease`: the worker told,
 *  which gets the first of them while it runs open, whatever its work has become. */
export const toldFor = (o: { readonly store: Store; readonly repo: string; readonly ownContext?: ((id: string) => boolean) | undefined }, id: string, lease?: { readonly open?: true }): Store =>
  lease?.open === true || o.ownContext?.(id) === true ? keptHere(o.store, o.repo) : o.store;

/** **The memories a checkout's rules are written from**: every one only where work holds it and none of that work is the
 *  user's own alone. */
export const toldIn = (o: Parameters<typeof toldFor>[0], dir: string): Store => {
  const tasks = o.store.tasks(), goals = o.store.goals();
  const held = [...(tasks.ok ? tasks.value : []), ...(goals.ok ? goals.value : [])].filter((w) => w.worktree === dir);
  return held.length > 0 && held.every(({ id }) => o.ownContext?.(id) !== true) ? o.store : keptHere(o.store, o.repo);
};
