// Three readings of the client's state the frame is built from, as pure functions of it (R7): the tree and its
// clock as every screen reads them, the action bar's whole line, and the goal in flight's estimate against
// its spend. Split from `session.ts` at the 300-line cap (R6); that file owns the state, this reads it.
import type { PreviewTask } from '../ui/task-previews.js';
import { WORK_ENDED } from '../core/task-takes.js';
import { basename } from 'node:path';
import { atBreakpoint, barSubject, holdingKeys } from '../ui/breakpoint.js';
import { cardAsks, cardHere } from '../ui/card-home.js';
import { typingShell } from '../ui/card-model.js';
import type { Question } from '../ui/state.js';
import { workerInFront } from '../ui/cockpit-tree.js';
import type { DeckRow } from '../ui/deck.js';
import { statusOf, waitingTasks } from '../ui/derive.js';
import type { LiveInput } from '../ui/screens/live.js';
import type { StatusLine } from '../ui/status.js';
import { closedRoom, namedOf, restingRoom, signedOutRoom, spentOnGoal, type TaskNode, type Tree } from '../ui/tree.js';
import { completeOf as completion, type Complete, type PreviewContext } from '../ui/complete.js';
import type { State } from './session.js';
import type { Stamped } from '../core/events.js';
import { workingWorkers } from '../ui/screens/crew.js';
import { taskChanges } from '../ui/tree-board.js';
import { titleOf, type Titles } from '../ui/work-title.js';

/** The tree and its clock as every screen reads them; `tick` is the frame's clock, held still when nothing moves. */
export const liveInputOf = (st: State, o: { readonly alive: boolean }, tick: number): LiveInput => ({ tree: st.tree, waiting: waitingTasks(st.screen.questions), stopping: st.watched.stopping, now: tick, selected: st.ui.selected, repo: basename(st.attached.folder), adapters: st.attached.adapters, alive: o.alive, flashes: st.motion.flashes });

/** The action bar's whole line, from one reading of the state (P2, R7). Its subject is the **focused pane's**
 *  worker — the one `ctrl+a a` would attach to, and the same pane the composer's placeholder reads — so the
 *  row and the line above it can never name two different workers. */
export const statusLineOf = (st: State, live: LiveInput): StatusLine => {
  const { subject: pane, held } = barSubject(st.ui);
  const here = st.extra.repos.find((r) => r.repo === st.attached.folder);
  const room = st.ui.attached === null ? undefined : st.tree.tasks[st.ui.attached];
  return statusOf({ day: st.extra.day, profile: st.ui.profile, shadowed: st.ui.shadow.state === 'shadow', elsewhere: st.ui.shadow.elsewhere, live, screen: st.screen, fronts: st.extra.fronts, branch: here?.branch ?? '', subject: pane, attached: st.ui.attached !== null && st.ui.attached === pane, held, asks: askedBy(asksOf(st), st), asksCard: asksOf(st)?.questionId, gone: st.extra.gone, stopped: st.extra.stopped, daemonBusy: st.extra.daemonBusy, signedOut: signedOutRoom(room), shell: typingShell(st.editor.text, st.ui, questionOf(st)), tour: st.ui.tour !== null, leave: st.ui.leave, update: st.extra.update ?? null });
};

const askedBy = (q: Question | null, st: State): string | undefined =>
  q === null ? undefined : q.taskId === undefined ? 'briefy' : titleOf(q.taskId, { tasks: st.tree.tasks, goals: st.screen.names }) || 'planned work';

/** At a breakpoint in the terminal whose keys you hold (`breakpoint.ts`): only then does the bar speak over it. */
const atBreakpointHere = (st: State): boolean => {
  if (!holdingKeys(st.ui) || st.ui.attached === null) return false;
  const node = st.tree.tasks[st.ui.attached];
  const room = node?.room === true ? { lastAction: node.lastAction } : null;
  return atBreakpoint({ now: st.now, typedAt: st.ui.typedAt ?? 0, room });
};

/** The card drawn where you are (`card-home.ts cardHere`): the frame, the dialogs and the keys all read this one. */
export const questionOf = (st: State): Question | null => cardHere(st.screen.questions, st.ui);

/** The card that waits for you and is not drawn where you are (`card-home.ts cardAsks`): the bar names it and `ctrl+q`
 *  opens it. One reading for the bar and the keys alike (R7). */
export const asksOf = (st: State): Question | null => cardAsks(st.screen.questions, st.ui, { breakpoint: atBreakpointHere(st) });

/** The goal in flight's estimate against what its tasks' workers have spent (T19 row 6): the estimate is the
 *  screen's — it arrived in the conversation — and the spend is the tree's. Null while no such goal runs. */
export const estimateOf = (st: Pick<State, 'screen' | 'tree'>): { readonly tokens: number; readonly spent: number } | null => {
  const of = st.screen.estimate;
  // A goal that waits is not running: its numbers stood under every answer for days (`est 404k · spent 0k`, 2026-12-16).
  const runs = of !== null && Object.values(st.tree.tasks).some((t) => t.goal === of.goalId && t.state === 'running');
  return of === null || !runs ? null : { tokens: of.tokens, spent: spentOnGoal(st.tree, of.goalId) };
};

/** What `/` and `@` rank and preview by (T19 row 3): the record of use, the selected row and its worker's touched
 *  files, and the state a command's preview names — the model that answers, the dial, the branch, the crew. */
export const completeOf = (st: State, rows: readonly { readonly taskId: string; readonly state: string }[]): Complete => {
  const selected = rows.find((r) => r.taskId === st.ui.selected) ?? null;
  // "This worker" is the one in front of you — the focused pane's, the same reading the action bar and the
  // composer's placeholder make (`session.ts statusLine`) — and the selection where no pane has a worker.
  const worker = workerInFront(st.ui.cockpit, st.ui.selected);
  const own = worker === null ? { calls: [], hunks: [] } : { calls: st.watched.calls[worker] ?? [], hunks: st.extra.diff?.taskId === worker ? st.extra.diff.hunks : [] };
  return completion({ recent: st.extra.recent, now: st.now, selected, ...own, preview: previewOf(st) });
};

/** A task as its preview reads it, with the review task still reading it as `harness/findings.ts runningReview` finds it. */
const previewTask = (tree: State['tree'], taskId: string): PreviewTask | null => {
  const t = tree.tasks[taskId];
  if (t === undefined) return null;
  const reviewer = Object.values(tree.tasks).find((r) => r.reviewOf === taskId && r.mode === 'review' && !WORK_ENDED.has(r.row));
  return { row: t.row, goal: t.goal, mode: t.mode, branch: t.branch, room: t.room, reviewing: reviewer?.taskId ?? '', reviewed: t.review?.state === 'reviewed' };
};

/** The state a command's preview names: the model that answers, the dial, the branch, how many are working. */
const previewOf = (st: State): Omit<PreviewContext, 'selected'> => ({
  model: modelOf(st),
  profile: st.ui.profile,
  branch: st.extra.repos.find((r) => r.repo === st.attached.folder)?.branch ?? '',
  landsOn: (taskId) => st.tree.tasks[taskId]?.landsOn ?? '',
  task: (taskId) => previewTask(st.tree, taskId),
  running: workingWorkers(st.tree).length,
  theme: st.theme,
  motion: st.ui.motion,
  details: st.ui.details,
});

/** **A reading of the tree's tasks, walked again only when its order or a task moves** (E171, 2026-10-19): every
 *  streamed `worker.text` is a new state but moves only `tree.workers`, and walking 2,000 tasks for each was a whole
 *  core per client while a click waited 10 s. One per session; `also` is whatever else the reading reads. */
export const onTasks = <A, T>(read: (t: Tree, also: A) => T, same?: (a: TaskNode | undefined, b: TaskNode | undefined) => boolean): ((t: Tree, also: A) => T) => {
  let kept: { readonly tree: Tree; readonly also: A; readonly value: T } | null = null;
  return (t, also) => {
    if (kept?.tree.order === t.order && kept.also === also) {
      if (kept.tree.tasks === t.tasks) return kept.value;
      const ids = same === undefined ? null : taskChanges(kept.tree.tasks, t.tasks);
      if (ids?.every((id) => same?.(kept?.tree.tasks[id], t.tasks[id]))) {
        kept = { ...kept, tree: t };
        return kept.value;
      }
    }
    kept = { tree: t, also, value: read(t, also) };
    return kept.value;
  };
};

/** A task's row as the keymap and the composer read it: its last worker's adapter and its own fields, nothing else. */
const rowOf = (t: Tree, taskId: string) => {
  const task = t.tasks[taskId];
  return { taskId, adapter: t.workers[task?.workers.at(-1) ?? '']?.adapter ?? '', state: task?.state ?? 'queued', ...namedOf(task), room: task?.room === true, closed: closedRoom(task), signedOut: signedOutRoom(task), resting: restingRoom(task) };
};
const ROW_FIELDS = ['brief', 'name', 'state', 'room', 'workers'] as const;
const sameRow = (a: TaskNode | undefined, b: TaskNode | undefined): boolean =>
  ROW_FIELDS.every((key) => a?.[key] === b?.[key]) && [closedRoom, signedOutRoom, restingRoom].every((read) => read(a) === read(b));

/** The rows, each built once per node of its task: a task event replaces that one task's node, so only its row is
 *  built again. A worker's adapter is set only where its task's node is too (`tree.ts` `task.started`,
 *  `worker.rotated`), so the node keys the whole row. */
export const keptRows = (): ((t: Tree) => readonly ReturnType<typeof rowOf>[]) => {
  const byTask = new WeakMap<TaskNode, ReturnType<typeof rowOf>>();
  const kept = onTasks((t: Tree) => t.order.map((taskId) => {
    const task = t.tasks[taskId];
    const row = (task === undefined ? undefined : byTask.get(task)) ?? rowOf(t, taskId);
    if (task !== undefined) byTask.set(task, row);
    return row;
  }), sameRow);
  return (t) => kept(t, undefined);
};

/** **Off the board is off the deck** (the walk, 2026-12-08: Briefy's own dropped check was offered as `queued · #2`).
 *  A removed row is no longer fetched, so its state here is the one it left with; the board hides it by the same rule
 *  (`board-model.ts listedKind`), and a merge stays. */
const offBoard = (t: TaskNode | undefined): boolean => t?.dismissed === true && t.state !== 'merged';

/** The deck's rows (`/` and `@`), with canonical titles and the tasks a card holds. Titles can read another task
 *  (a review's subject or a goal's first task), so any changed naming field invalidates the whole projection. */
export const keptDeckRows = (): ((t: Tree, questions: readonly Question[], goals?: Titles['goals']) => readonly DeckRow[]) => {
  type Context = { readonly questions: readonly Question[]; readonly goals: Titles['goals'] };
  const fields = ['state', 'brief', 'goal', 'name', 'reviewOf', 'dismissed'] as const;
  let context: Context | undefined;
  const kept = onTasks((t: Tree, at: Context) => {
    const waiting = waitingTasks(at.questions);
    const titles: Titles = { tasks: t.tasks, goals: at.goals };
    return t.order.filter((taskId) => !offBoard(t.tasks[taskId])).map((taskId) => {
      const { state = 'queued', brief = '', goal = '' } = t.tasks[taskId] ?? {};
      const goalId = goal || null;
      return { taskId, state, brief, waiting: waiting.has(taskId), goalId, title: titleOf(taskId, titles) || 'planned work', goalTitle: goalId === null ? '' : titleOf(goalId, titles) || 'planned work' };
    });
  }, (a, b) => fields.every((key) => a?.[key] === b?.[key]));
  return (t, questions, goals) => {
    if (context?.questions !== questions || context.goals !== goals) context = { questions, goals };
    return kept(t, context);
  };
};


/** The model answering you, by its short name where it has one; '' until the daemon has said. */
const modelOf = (st: State): string => {
  const front = st.extra.fronts?.fronts.find((f) => f.selected);
  return front === undefined ? '' : front.short === '' ? front.model : front.short;
};

/** How many events this client has seen that can move the checkout (a turn ended, a merge): the count `effects.ts`
 *  reads the repo row again on. Moved from `session.ts` at the 300-line cap. */
const CHECKOUT_EVENTS: ReadonlySet<string> = new Set(['turn.done', 'turn.error', 'task.merged', 'goal.merged']);
export const checkoutNews = (st: State, e: Stamped, o: { readonly foreign: boolean; readonly replayed?: boolean }): number =>
  st.checkoutNews + Number(!o.foreign && o.replayed !== true && CHECKOUT_EVENTS.has(e.type));
