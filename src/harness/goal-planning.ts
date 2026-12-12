// A goal's row, filed with the pieces the chat listed (wave 7: the chat plans, Briefy files), and the rest of a task
// stopped at its cap, handed on as one task that starts from its commits — never a planner's turn.
import { fileParentGoal } from './accounting-parent.js';
import { filePlanTasks, goalApprovalBasis, taskContinuationBasis } from './goal-plan-filing.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { BRIEF, PLAN } from '../core/budgets.js';
import { singlePlan, type Plan } from '../core/goal.js';
import { asMode } from '../core/intent.js';
import { err, ok, type Result } from '../core/result.js';
import { log } from '../core/log.js';
import { WORK_OVER, taskIn, taskRows, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import { handoff } from '../workers/handoff.js';
import { emptyCheckpoint } from '../workers/report.js';
import { gitIn } from '../workers/worktree.js';
import { causeOf } from './cause.js';
import { outOfCrew } from './crew.js';
import { CARRIES_ON, CARRIES_WHOLE, handedOn, mayHandOn } from './goal-block.js';
import { fileAloneRemainder } from './alone-remainder.js';
import type { GoalsOptions } from './goals.js';
import { clip } from './landing.js';
import { parseCheckpoint } from './legs.js';
import { STAT_LINES } from './results.js';
import { CAP_HANDOFF, overItsCap } from './watch.js';
import { rowSaved } from './row-news.js';

/** A card already up cannot be stopped; its answer cannot revive a goal that is over (S240). */
export const discardGoalPlan = (store: Pick<Store, 'goals'>, goalId: string): boolean => {
  const rows = store.goals();
  const goal = rows.ok ? rows.value.find((g) => g.id === goalId) : undefined;
  if (goal === undefined || !WORK_OVER.has(goal.state)) return false;
  log(`goal ${goalId} is ${goal.state}: dropped late plan`);
  return true;
};

export { filePlanTasks } from './goal-plan-filing.js';

/** Its diff as `--stat` says it: the first files and the line that totals them, never a list as long as the change. */
const statOf = async (at: string, row: TaskRow): Promise<string> => {
  const ends = [row.base ?? '', row.branch ?? ''];
  if ([at, ...ends].includes('')) return 'its diff: it has no branch, so nothing of it was committed';
  const range = ends.join('..');
  const stat = await gitIn(at, ['diff', '--stat', range]);
  if (!stat.ok) return `its diff, ${range}, could not be read: ${stat.error.message}`;
  const lines = stat.value.split('\n');
  return `its diff, ${range}:\n${[...lines.slice(0, Math.min(STAT_LINES, lines.length - 1)), ...lines.slice(-1)].join('\n')}`;
};

/** **What a task stopped at its cap hands on** (Dependable, part 15): what it did and what it left, short — its last
 *  checkpoint and its diff — so the tasks that carry it on start in fresh sessions, never in its conversation again.
 *  The line naming it leads (`goal-block.ts CARRIES_ON`), and the checkpoint is cut to a brief's handoff segment. */
const capHandoff = async (repo: string, row: TaskRow): Promise<string> => {
  const line = row.brief.split('\n')[0] ?? '';
  const cp = parseCheckpoint(row.checkpoint) ?? emptyCheckpoint({ goal: line, remaining: [line] });
  const head = `${CARRIES_ON}${row.id}, stopped at its cap (${clip(row.summary, PLAN.predecessorChars)}). You start from its branch ${row.branch ?? ''}, which holds its commits: build on them, never redo them.`;
  return [head, await statOf(repo === '' ? row.worktree ?? '' : repo, row), clip(handoff(cp, null).text, BRIEF.handoff)].join('\n');
};


type Options = Pick<GoalsOptions, 'store' | 'bus' | 'pin' | 'repo' | 'start'> & {
  readonly rowOf: (id: string) => GoalRow | null;
  readonly rowsOf: (id: string) => readonly TaskRow[];
  readonly stateOf: (row: TaskRow) => string;
  readonly advance: (id: string) => void;
};

/** What a goal waiting on a capped task's rest says: `/resume gN` takes it up again (`resume`). */
const REMAINDER = 'remaining work: ';

export const createGoalPlanning = (o: Options): {
  readonly resume: (id: string) => Result<string, string> | null;
  /** A task stopped at its cap: file its rest on the goal, or as a standalone task — and whether a rest is left to hand on
   *  in the goal's next step, which is then taken before anything behind it is started or blocked. */
  readonly handOn: (g: GoalRow | null, taskId?: string) => Promise<boolean>;
  /** Whether one of these rows stopped at its cap with its rest still to hand on. */
  readonly capped: (rows: readonly TaskRow[]) => boolean;
} => {
  const waitForRemainder = (g: GoalRow, why: string): void => {
    const reason = `${REMAINDER}${why} — /resume ${g.id} to try again`;
    if (!rowSaved(o.bus, g.id, o.store.updateGoal(g.id, { state: 'awaiting', fromStates: ['planning', 'awaiting', 'running'], summary: reason }))) return;
    o.bus.emit({ type: 'goal.waiting', goalId: g.id, taskId: '', reason, words: g.line });
  };
  /** A task of the goal its leg cap or token budget stopped (`cause.ts` 'budget') whose rest nothing carries on yet, and
   *  may still be handed on (`mayHandOn`). */
  const cappedTask = (rows: readonly TaskRow[], r: TaskRow): boolean =>
    r.reviewOf === null && o.stateOf(r) === 'failed' && causeOf(r.summary) === 'budget' && overItsCap(r.summary) && !outOfCrew(r) && !handedOn(rows, r.id) && mayHandOn(rows, r);
  const cappedOf = (rows: readonly TaskRow[]): TaskRow | undefined => rows.find((r) => cappedTask(rows, r));
  /** **A capped task hands its rest on, never resumed with its whole history** (Dependable, part 15): its rest is filed
   *  on its goal as one task, with the handoff and from its branch (`goals.ts launch`), and that task's worker plans it. */
  const handOn = async (g: GoalRow | null, taskId?: string): Promise<boolean> => {
    if (g === null && taskId !== undefined) { await handOnAlone(taskId); return false; }
    const rows = runningRows(g);
    const row = cappedOf(rows);
    if (g === null || row === undefined || handing.has(row.id)) return false;
    handing.add(row.id);
    try { await carryOn(g, row); } finally { handing.delete(row.id); }
    return leftToHandOn(g.id, row.id);
  };
  const runningRows = (g: GoalRow | null): readonly TaskRow[] => (g?.state === 'running' ? o.rowsOf(g.id) : []);
  /** The capped tasks whose rest was handed on from a goal, or a row, that changed meanwhile. */
  const replanned = new Set<string>();
  /** Another capped task is next; this one, its rest unfiled as the goal changed meanwhile, is handed on once more. A
   *  second change waits for you. */
  const leftToHandOn = (goalId: string, handedId: string): boolean => {
    const g = o.rowOf(goalId), left = cappedOf(runningRows(g));
    if (g === null || left === undefined) return false;
    if (left.id !== handedId) return true;
    if (replanned.has(left.id)) { waitForRemainder(g, `#${left.id} stopped at its cap and the goal changed each time its rest was handed on`); return false; }
    replanned.add(left.id);
    log(`goal ${goalId}: changed while the rest of #${left.id} was handed on: handed on once more`);
    return true;
  };
  /** The capped tasks being handed on now: a second pass meanwhile files nothing again. */
  const handing = new Set<string>();
  /** A task of no goal that ended on its near-cap closing turn (`parking.ts nearCapEnd`), also one that crossed a cap
   *  as it committed, read as a goal's capped task is (`cappedTask`). */
  const handOnAlone = async (taskId: string): Promise<void> => {
    const row = taskIn(o.store, taskId);
    if (row?.goalId !== null || !row.summary.startsWith(CAP_HANDOFF) || handing.has(taskId)) return;
    const rows = taskRows(o.store).filter((r) => r.repo === row.repo);
    if (!cappedTask(rows, row)) return;
    handing.add(taskId);
    try { await fileAloneRemainder({ ...o, file: filePlanTasks, handoff: capHandoff }, row); } finally { handing.delete(taskId); }
  };
  const continuationHeld = (g: GoalRow, row: TaskRow, expected: string, expectedSource: string): boolean => {
    const current = o.rowOf(g.id);
    const source = taskIn(o.store, row.id);
    return source !== undefined && taskContinuationBasis(source) === expectedSource && current !== null && goalApprovalBasis(o.store, current) === expected && !handedOn(o.rowsOf(g.id), row.id);
  };
  const carryOn = async (g: GoalRow, row: TaskRow): Promise<void> => {
    const expected = goalApprovalBasis(o.store, g), expectedSource = taskContinuationBasis(row);
    const handed = await capHandoff(o.repo, row);
    // A pass that overlapped this one's waits — a runner from before a restart — may have filed the rest already
    // (review of #2818): read again, and file in the same synchronous step, so it is filed once.
    if (discardGoalPlan(o.store, g.id) || !continuationHeld(g, row, expected, expectedSource)) return;
    const plan = singlePlan(row.brief.split('\n')[0] ?? '', asMode(row.mode));
    const filed = filePlanTasks({ ...o, expected, expectedSource, continuedFrom: `${row.id}@${String(row.at)}` }, g.id, plan, `${handed}\n${CARRIES_WHOLE}`);
    if (!filed.ok && continuationHeld(g, row, expected, expectedSource)) waitForRemainder(g, `#${row.id} stopped at its cap and its rest could not be filed (${filed.error})`);
  };
  return {
    handOn,
    capped: (rows) => cappedOf(rows) !== undefined,
    resume: (id) => {
      const g = o.rowOf(id);
      if (g?.state !== 'awaiting' || !g.summary.startsWith(REMAINDER)) return null;
      if (!rowSaved(o.bus, id, o.store.updateGoal(id, { state: 'running', fromStates: ['awaiting'], summary: '' }))) return err('could not save work state');
      o.advance(id);
      return ok(`goal ${id} carries on: handing on its remaining work again`);
    },
  };
};

/** **A goal is filed with the pieces the chat listed** (wave 7): its row keeps them, so a restart before its card puts
 *  the same list up again, and nothing is planned behind the ack. */
export const planParentGoal = (store: Store, input: { readonly line: string; readonly plan: Plan; readonly owner: string; readonly parent?: RequestIdentity }, start: (id: string) => void, o: { readonly unattended?: boolean } = {}): Result<{ readonly goalId: string; readonly ack: string }, string> => {
  const filed = store.transaction(() => {
    const made = fileParentGoal(store, input);
    if (!made.ok) return made;
    const kept = store.updateGoal(made.value, { plan: JSON.stringify(input.plan) });
    return kept.ok ? made : kept;
  });
  if (!filed.ok) return err(filed.error.message);
  start(filed.value);
  const tasks = `${String(input.plan.tasks.length)} linked tasks`;
  return ok({ goalId: filed.value, ack: `→ goal ${filed.value}: ${tasks} for "${clip(input.line, PLAN.predecessorChars)}" — ${o.unattended === true ? 'full-auto runs them with no card' : 'the plan card follows'}` });
};
