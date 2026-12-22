// The sidebar as the cockpit draws it, off what the client holds (`cockpit-live.ts`, split out at the 300-line cap,
// R7): the repos and the state each is in, then the crew — every worker and every task whose worker is still being
// made — sorted, counted and folded by `sidebar-crew.ts`.
import type { FrameInput } from './frame.js';
import { quietSaid, stageOf, stepLine } from './live-fact.js';
import { markOf, type Repo, type Sidebar, type State, type Worker } from './cockpit-sidebar.js';
import { movingStar } from '../paint/moving.js';
import { browserEntry } from './browser-row.js';
import { faceSaid, namedTask } from './worker-name.js';
import type { TaskNode, WorkerNode } from '../tree.js';
import { changedAt, liveWorkers, startingTask, startingTasks, wordFor, WORKER_STATE } from './crew.js';
import { crewShape } from './sidebar-crew.js';
import { spanOf } from '../paint/units.js';
import { plural, stepOf } from '../../core/words.js';
import { momentOf } from './live.js';
import { clockDue, withDue } from '../paint/living.js';
import { taskChanges } from '../tree-board.js';
import { isUnknown } from '../../core/schema.js';

/** A repo's state is the loudest of its workers': one blocked worker makes the repo blocked. A worker on its way
 *  out is quieter than one still working — the work that is left is what the repo's row is about. */
/** `paused` sits with `blocked`: both are rows that go no further until you say a word, and a repo where one
 *  task waits on you is not a repo that is idle. */
const LOUDEST: readonly State[] = ['blocked', 'paused', 'closed', 'failed', 'stopped', 'done', 'merged', 'working', 'stopping', 'starting', 'idle'];

const stateOf = (f: FrameInput): State => crewOf(f).state;

/** The second row of a worker entry: *what it is*, then *what it is holding*. P16 gave the first two halves — the
 *  adapter, and `light` for Briefy's own worker (the word rides `task.started`, so a raw adapter that merely won on
 *  quota never wears it). P15 adds the two things a row must say that cost nothing to look at: that the worker gave
 *  its process back while it waits on you (`parked`, then `resuming`), and the sub-agents it has running, each a
 *  unit of the fleet's ceiling (`+2 sub-agents`). One ` · ` between each, as the first row separates its fields. */
/** …and since the ratified spec (S1, S2): a **working** row names what the worker is on — its last call, in the
 *  timeline's words — in place of the adapter id, and a stream gone quiet says so, in words and no colour.
 *  **The gate outranks the call** (fix 5): `verify · test` while the checks run, `review` while the change is
 *  read — the one stage reading every surface shares (`stageOf`). */
/** …and since the design of 2026-10-22 (the owner's yes, 15:4x): a working row's second line is **its live step** — the
 *  pane's own live line, `Reading wheel.ts…` — where it was the worker's latest speech; a row a card holds says the
 *  question. The board and the dock's row keep the speech (`lastVerbOf`). */
const verbOf = (f: FrameInput, w: WorkerNode): string | null => {
  const asked = f.question?.taskId === w.taskId ? f.question.text : null;
  // Before its first call a working row still says who it is (P16): the adapter, `light` for Briefy's own.
  const stepping = WORKER_STATE[w.state] === 'working' && (f.watched.calls[w.taskId]?.length ?? 0) > 0;
  return stageOf(f.live.tree, w.taskId) ?? asked ?? (stepping ? stepLine(f.watched, w.taskId, f.live.now) : null);
};

const labelOf = (f: FrameInput, w: WorkerNode): string => {
  const verb = verbOf(f, w);
  // A room's reading is its news, not its worker's clock, which no reading moves: it said `quiet 28m` under every room.
  const quiet = WORKER_STATE[w.state] === 'working' && f.live.tree.tasks[w.taskId]?.room !== true ? quietSaid({ tree: f.live.tree, watched: f.watched, now: f.live.now, taskId: w.taskId }) : null;
  return [verb ?? faceSaid(f, w.adapter), w.light ? 'light' : '', w.held, w.running > 0 ? `+${plural(w.running, 'sub-agent')}` : '', quiet ?? ''].filter((part) => part !== '').join(' · ');
};

/** A row for a task whose worker is still being made (row 59): the step it is on and how long it has been at it —
 *  `writing its spec · 0m06s` — under the word `starting`, from the first second. */
const startingOf = (f: FrameInput, t: TaskNode): Worker => keptWorker(f, t, 'starting', () => ({
  taskId: t.taskId,
  host: '',
  repo: f.live.repo,
  ...namedTask(f.live.tree, t.taskId),
  tab: t.taskId,
  label: [stepOf(t.lastAction), spanOf(t, f.live.now)].filter((part) => part !== '').join(' · '),
  ...movingMark(f, 'starting'),
  focused: f.ui.selected === t.taskId,
}));

/** Every row of the crew, sorted by need and shaped for this client (`sidebar-crew.ts crewShape`): its filter, and
 *  the settled rows folded unless it opened them. The menu reads the same answer, so a right click names the row
 *  that was drawn under it (R7). */
type CrewView = Pick<Sidebar, 'workers' | 'fold' | 'counts' | 'filter'>;
export const workersOf = (f: FrameInput): CrewView => crewOf(f).view;

type Reading<T> = { readonly deps: readonly unknown[]; readonly since: number; readonly asked: number; readonly value: T };
const workerReadings = new WeakMap<TaskNode | WorkerNode, Reading<Worker>>();
const matches = <T>(r: Reading<T> | undefined, deps: readonly unknown[], now: number): r is Reading<T> =>
  r !== undefined && r.since <= now && now < r.asked && r.deps.length === deps.length && deps.every((v, i) => r.deps[i] === v);

/** Keep the presentation on its task/worker identities; clock-only labels retain their own due times. */
const keptWorker = (f: FrameInput, node: TaskNode | WorkerNode, state: State, read: () => Worker): Worker => {
  const id = node.taskId;
  const deps = [f.live.tree.tasks[id], state, f.live.repo, f.live.alive, f.fronts, f.ui.selected === id, f.watched.calls[id], f.watched.calling?.[id], f.watched.progress?.[id], f.watched.thinking?.[id], f.watched.writing?.[id], f.question?.taskId === id ? f.question.text : null];
  const kept = workerReadings.get(node);
  if (matches(kept, deps, f.live.now)) { clockDue(kept.asked); return kept.value; }
  const part = withDue(read);
  workerReadings.set(node, { deps, since: f.live.now, ...part });
  return part.value;
};

type CrewValue = { readonly view: CrewView; readonly state: State };
type CrewReading = Reading<CrewValue> & { readonly frame: FrameInput; readonly workers: ReadonlyMap<string, WorkerNode | null>; readonly positions: ReadonlyMap<string, number> };
const crews = new WeakMap<FrameInput['live']['tree']['order'], CrewReading>();
const sameMembers = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => a.size === b.size && [...a].every((id) => b.has(id));
const sameCrew = (kept: CrewReading, deps: readonly unknown[], f: FrameInput): boolean =>
  matches(kept, deps, f.live.now) && sameMembers(kept.frame.live.waiting, f.live.waiting) && sameMembers(kept.frame.live.stopping, f.live.stopping);
const sameCrewTask = (f: FrameInput, kept: CrewReading, id: string): boolean =>
  kept.frame.live.tree.tasks[id]?.dismissed === f.live.tree.tasks[id]?.dismissed &&
  startingTask(kept.frame.live.tree.tasks[id]) === startingTask(f.live.tree.tasks[id]) &&
  changedAt(kept.frame.live.tree, id) === changedAt(f.live.tree, id);
const crewPatch = (f: FrameInput, kept: CrewReading, id: string): { readonly pos: number; readonly row: Worker } | null | undefined => {
  const task = f.live.tree.tasks[id];
  if (task === undefined || !sameCrewTask(f, kept, id)) return null;
  const worker = kept.workers.get(id);
  if (worker === null) return null;
  const state = worker === undefined ? 'starting' : wordFor(f, worker);
  if (worker !== undefined && state !== wordFor(kept.frame, worker)) return null;
  const pos = kept.positions.get(id);
  if (pos === undefined) return undefined;
  return { pos, row: worker === undefined ? startingOf(f, task) : workerOf(f, worker, state) };
};
/** Same membership, words and rank: update only the changed entries. A duplicate worker, changed lane or
 *  unknown batch keeps crewShape's complete reading, including its counts and folded rows. */
const patchedCrew = (f: FrameInput, kept: CrewReading, ids: readonly string[]): CrewValue | null => {
  const updates: { readonly pos: number; readonly row: Worker }[] = [];
  for (const id of ids) {
    const update = crewPatch(f, kept, id);
    if (update === null) return null;
    if (update !== undefined) updates.push(update);
  }
  if (updates.length === 0) return kept.value;
  const workers = kept.value.view.workers.slice();
  for (const { pos, row } of updates) workers[pos] = row;
  return { ...kept.value, view: { ...kept.value.view, workers } };
};
const uniqueWorkers = (workers: readonly WorkerNode[]): ReadonlyMap<string, WorkerNode | null> => {
  const byTask = new Map<string, WorkerNode | null>();
  for (const w of workers) byTask.set(w.taskId, byTask.has(w.taskId) ? null : w);
  return byTask;
};
const crewOf = (f: FrameInput): CrewValue => {
  const deps = [f.live.tree.tasks, f.live.tree.workers, f.live.repo, f.live.alive, f.fronts, f.ui.selected, f.ui.crewFilter, f.ui.settledOpen, f.watched.calls, f.watched.calling, f.watched.progress, f.watched.thinking, f.watched.writing, f.question?.taskId, f.question?.text];
  const kept = crews.get(f.live.tree.order);
  if (kept !== undefined && sameCrew(kept, deps, f)) { clockDue(kept.asked); return kept.value; }
  if (kept !== undefined && sameCrew(kept, [kept.deps[0], ...deps.slice(1)], f)) {
    const ids = taskChanges(kept.frame.live.tree.tasks, f.live.tree.tasks);
    const part = withDue(() => ids === null ? null : patchedCrew(f, kept, ids));
    if (part.value !== null) {
      const next = { ...kept, value: part.value, asked: Math.min(kept.asked, part.asked), frame: f, deps, since: f.live.now };
      crews.set(f.live.tree.order, next);
      clockDue(next.asked);
      return next.value;
    }
  }
  const workers = liveWorkers(f);
  const part = withDue(() => {
    const rows = allWorkersOf(f, workers);
    return {
      view: crewShape(rows, { filter: f.ui.crewFilter ?? null, open: f.ui.settledOpen ?? false, at: (id) => changedAt(f.live.tree, id) }),
      state: LOUDEST.find((s) => rows.some((r) => r.state === s)) ?? 'idle',
    };
  });
  crews.set(f.live.tree.order, { deps, since: f.live.now, frame: f, ...part, workers: uniqueWorkers(workers), positions: new Map(part.value.view.workers.map((w, pos) => [w.taskId ?? '', pos])) });
  return part.value;
};

const workerOf = (f: FrameInput, w: WorkerNode, state: State): Worker => keptWorker(f, w, state, () => ({
    taskId: w.taskId,
    host: '',
    repo: f.live.repo,
    ...namedTask(f.live.tree, w.taskId),
    tab: w.taskId,
    label: labelOf(f, w),
    ...movingMark(f, state),
    focused: f.ui.selected === w.taskId,
  }));
const allWorkersOf = (f: FrameInput, workers: readonly WorkerNode[]): readonly Worker[] => [
  ...workers.map((w) => workerOf(f, w, wordFor(f, w))),
  ...startingTasks(f).map((t) => startingOf(f, t)),
];

/** A row that is work in progress — working, starting — breathes its mark in its own hue, as the board's row does (R7):
 *  the crew's rows were the last still marks for something under way (the alive design, 2026-10-23). */
const MOVES: ReadonlySet<State> = new Set(['working', 'starting']);
const movingMark = (f: FrameInput, state: State): Pick<Worker, 'state' | 'mark'> =>
  MOVES.has(state) && f.live.alive === true ? { state, mark: movingStar(markOf(state).ink, momentOf(f.live)) } : { state };

// `f.repo` is the room's *header lines*, not a list of repos — driving it by hand put a row of commit
// subjects in the sidebar (R27). The daemon's own summaries carry the name and the branch.
//
// **One repo is focused, ever: the one this client is in** (§0, defect 1). `r.attached` is the *daemon's* flag —
// it is true for every repo some client somewhere has open, so two terminals on two repos lit two rows in both
// of them, and the crew below belonged to only one. `f.repoPath` is this connection's own attachment, which is
// the thing the sidebar is actually saying.
/** Which names more than one row carries. Two repos named `f2` were two paths shown by basename alone, with the
 *  same branch under both — the owner could not tell which row was which project (§P4). The parent is added to
 *  **each** of the rows that share a name and to no other row: a folder said where it does not have to be is
 *  noise on every row that never needed it. */
const sharedNames = (repos: readonly { readonly name: string }[]): ReadonlySet<string> => {
  const seen = new Set<string>();
  const twice = new Set<string>();
  for (const r of repos) (seen.has(r.name) ? twice : seen).add(r.name);
  return twice;
};

export const sidebarOf = (f: FrameInput): Sidebar => {
  const shared = sharedNames(f.extra.repos);
  return {
    reposFrom: f.ui.cockpitAt.repos,
    workersFrom: f.ui.cockpitAt.workers,
    // The repo you are in is **focused**, not selected: selection is a thing you moved a cursor to, and
    // `selectionBg` is the accent as a ground — far too loud for "this is simply where you are".
    repos: [
      ...f.extra.repos.map((r): Repo => {
        const here = r.repo === f.repoPath;
        // A folder whose host failed past its restarts wears the failure on its row (`repos.list` `host`), here or not.
        const failed = r.host === 'failed';
        return { name: r.name, path: r.repo, branch: r.branch, ...(r.git === 'repo' ? {} : { git: isUnknown(r.git) ? 'unknown' as const : r.git }), ...(failed ? { host: 'failed' as const } : {}), ...(shared.has(r.name) ? { parent: r.parent } : {}), state: failed ? 'failed' : here ? stateOf(f) : 'idle', focused: here };
      }),
      // The paired Chrome, last (T3): only once the daemon has said a word about it, so a fixture with no daemon
      // draws the half exactly as it always did.
      ...(f.conversation.screen.browser === null ? [] : [browserEntry(f.conversation.screen.browser)]),
    ],
    ...workersOf(f),
    style: f.ui.marks,
  };
};
