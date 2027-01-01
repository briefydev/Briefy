// A goal's task between its plan and its worker: what it says while it waits on the tasks it builds on, the brief it
// starts with once they have landed, and its resume. The goal's lifecycle stays in `goals.ts`.
import { PLAN } from '../core/budgets.js';
import { waitFor, type Wait } from '../core/wait.js';
import { afterOf } from '../core/words.js';
import type { EventBus } from '../core/events.js';
import { type Result, err, ok } from '../core/result.js';
import { goalIn, taskIn, taskRows, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import { asMode } from '../core/intent.js';
import { unstartedFiled } from './fix-line.js'; import { queuedByClear } from '../memory/held.js';
import { letGoSaid, type LetGo } from '../memory/removed.js';
import { isFrom } from '../memory/work-origin.js';
import { GOAL_FILES, goalFilesOf } from '../workers/scratch.js';
import { daemonGit } from '../workers/daemon-git.js';
import { unstamped } from './diff-base.js';
import { waiting } from './legs.js';
import type { TaskRunner } from './tasks.js';
import { moveTask, rowSaved, type TaskMoves } from './task-row.js';
import { settledCarry } from './retry-limits.js';
import { reportIn } from '../workers/report.js';

const PREDECESSORS = 'Already done for this goal:';
/** Where a goal's task hands files on to the next (`scratch.ts GOAL_FILES`), said in every brief of a goal's task. */
const GOAL_FILES_LINE = `Goal files: what a later task of this goal needs from you that is not for the repo (frame dumps, renders, fixtures) goes in $${GOAL_FILES}, kept until the goal ends; your $TMPDIR is gone when you finish. An earlier task's files are there.`;

/** One finished predecessor as a dependent reads it: its summary and the decisions its report made (actions carry
 *  implicit decisions, and a summary cut at 400 lost them), then references, not prose: its branch, the commit it
 *  landed in and the paths it changed, for the worker to read itself: `PLAN.handoffFiles` of them, and how many more. */
const SHA_CHARS = 12;
const filesOf = (paths: readonly string[]): string => {
  if (paths.length === 0) return '';
  const more = paths.length > PLAN.handoffFiles ? ` and ${String(paths.length - PLAN.handoffFiles)} more` : '';
  return `\n  changed: ${paths.slice(0, PLAN.handoffFiles).join(', ')}${more}`;
};
const whereOf = (d: TaskRow): string => {
  const branch = d.branch ?? '', landed = d.landed ?? '';
  const refs = [branch === '' ? '' : `branch ${branch}`, landed === '' ? '' : `landed in ${landed.slice(0, SHA_CHARS)}`].filter((x) => x !== '');
  return refs.length === 0 ? '' : `\n  its work: ${refs.join(', ')}; read its diff there for detail`;
};
const handoffOf = (d: TaskRow): string => {
  const report = reportIn(d.report);
  const decisions = (report?.decisions ?? []).filter((x) => x.trim() !== '');
  const said = [d.summary, ...decisions.map((x) => `  decided: ${x}`)].join('\n');
  return `- task #${d.id}: ${said}${filesOf([...new Set((report?.changes ?? []).map((c) => c.path))])}${whereOf(d)}`;
};

/** **Started without it**, since only money, publishing, deleting, secrets and the project's own red check hold work: a
 *  predecessor that failed on its own, or never landed, holds no dependent. It starts from the goal branch
 *  as it stands, told what is missing and where that work is, and decides itself what to do about it. */
const MISSED = 'Planned before this task, but not on the goal branch: it did not finish, or never landed, or the user let it go. Where your task needs its work, do that part too, or say plainly what is missing:';
/** Why a predecessor will not reach the branch where the goal knows more than that it did not: '' where it does not. */
export type MissedWhy = (d: TaskRow) => string;
/** **Every part the user let go, and none of their work landed**: nothing of the goal is on its branch, so it is not met.
 *  A part meant to change nothing (an answer) or a landing's fix is no part of that question. */
export const allLetGo = (mine: readonly TaskRow[], gone: ReadonlyMap<string, LetGo | null>): string => {
  const work = mine.filter((r) => r.operation !== 'answer' && !isFrom(r, 'merge-fix'));
  const last = work.findLast((r) => gone.get(r.id) !== null);
  if (last === undefined || !work.every((r) => { const g = gone.get(r.id); return g !== null && g !== undefined && 'why' in g; })) return '';
  return `every part was stopped or removed by you; none of its work is on the goal branch — /resume ${last.id} puts it back`;
};
export const missedBecause = (state: string, gone: LetGo | null): string => (state === 'dropped' ? 'dropped' : gone === null ? '' : letGoSaid(gone));
const becauseOf = (d: TaskRow, why: MissedWhy): string => (why(d) === '' ? '' : ` (${why(d)})`);
const missedOf = (d: TaskRow, why: MissedWhy): string => `- task #${d.id}${becauseOf(d, why)}, planned as: ${d.brief.split('\n', 1)[0] ?? ''}\n  ${d.summary}${whereOf(d)}`;
/** The note on the row of a dependent started without `missed`. */
export const startsWithout = (missed: readonly TaskRow[], why: MissedWhy): string => `starts without ${missed.map((d) => `#${d.id}${becauseOf(d, why)}`).join(', ')}, which did not reach the goal branch — its brief says what is missing`;

/** What a dependent starts with: its own brief, where the goal's files are, what the tasks it waited for reported
 *  (R14 handoff, `handoffOf`), and what of them it starts without (`MISSED`). */
export const withPredecessors = (row: TaskRow, deps: readonly TaskRow[], missed: readonly TaskRow[] = [], why: MissedWhy = () => ''): string => {
  const brief = row.brief.includes(GOAL_FILES_LINE) ? row.brief : `${row.brief}\n\n${GOAL_FILES_LINE}`;
  if (brief.includes(PREDECESSORS) || brief.includes(MISSED)) return brief;
  const done = deps.filter((d) => !missed.includes(d));
  return [brief, ...(done.length === 0 ? [] : [`${PREDECESSORS}\n${done.map(handoffOf).join('\n')}`]), ...(missed.length === 0 ? [] : [`${MISSED}\n${missed.map((d) => missedOf(d, why)).join('\n')}`])].join('\n\n');
};

/** Where a task's goal files folder is: null for a task of no goal. */
export const goalFilesOfTask = (store: Pick<Store, 'task'>, taskId: string): string | null => {
  const goalId = taskIn(store, taskId)?.goalId ?? null;
  return goalId === null ? null : goalFilesOf(goalId);
};

/** What a task of the goal waits on, said on its row once: `after #131` while its predecessors run or land, `starting`
 *  the moment it is launched, never a slot's `queued`. Said again only when the line changes: every step of the goal
 *  walks its queued rows, and a row that rewrites the same sentence looks like it is doing something. */
export const says = (o: { readonly store: Pick<Store, 'updateTask'>; readonly bus: EventBus }, row: TaskRow, line: string, wait?: Wait): void => {
  // An `after #N` is a dependency on those tasks landing (E4): typed here, where every goal's wait is said.
  const after = afterOf(line);
  if (row.lastAction !== line) waiting(o, row.id, line, { wait: wait ?? (after.length > 0 ? waitFor.dependency(after) : undefined) });
};

/** Whether its goal starts this row: a review, and the fix it asks for, start in the review loop that filed them. */
export const goalStarts = (row: Pick<TaskRow, 'reviewOf'>): boolean => row.reviewOf === null;

/** A task no worker ever ran: no branch of its own to resume on, paused or still queued with no worker. */
export const unrun = (row: TaskRow): boolean => (row.branch ?? '') === '' && (row.state === 'paused' || (row.state === 'queued' && row.workerId === null));
/** A goal's task paused before it ever ran. */
const neverRan = (row: TaskRow): row is TaskRow & { readonly goalId: string } => row.goalId !== null && unrun(row);

/** A task that never ran, queued again by its `/resume`: the pause is said nowhere on its row any more. The refusal
 *  where the row refused the move: the user's hold, or a write that failed. */
export const queuedAgain = (o: TaskMoves & { readonly bus: EventBus }, taskId: string, cleared?: number): Result<void, string> => {
  if (queuedByClear(taskIn(o.store, taskId), cleared)) return ok(undefined);
  const saved = moveTask(o, taskId, { state: 'queued', fromStates: ['queued', 'paused'], lastAction: '', summary: '' }, { type: 'task.resumed' });
  return rowSaved(o.bus, taskId, saved) ? ok(undefined) : err(saved.error.message);
};

/** `/resume` of a goal's task paused before it ever ran: queued again, and `relaunch` hands it to its goal, which starts
 *  it from the goal branch once its predecessors have landed, never off HEAD without their reports. Null for any other
 *  task: no goal, one its goal does not start (`goalStarts`), not paused, or with a branch to resume on. */
export const backToGoal = (o: { readonly store: Pick<Store, 'goal' | 'tasks' | 'task' | 'writeRowEvent'>; readonly bus: EventBus }, taskId: string, relaunch: (goalId: string) => void, cleared?: number): Result<string, string> | null => {
  const row = taskIn(o.store, taskId);
  if (row === undefined || !neverRan(row) || !goalStarts(row)) return null;
  // One of a dropped goal stays where it stands, and says why (`goalShut`).
  const open = resumableRow(o, taskId, row);
  if (!open.ok) return open;
  const queued = queuedAgain(o, taskId, cleared);
  if (!queued.ok) return err(notResumed(taskId, queued.error));
  relaunch(row.goalId);
  return ok(`task #${taskId} is back in goal ${row.goalId}: it starts when the tasks it builds on have landed`);
};

const COMMIT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

/** **A fix nothing else starts whose start was not kept** (not its goal, not the review loop): cut from main it would not
 *  hold what it fixes, so it waits, saying why, and no resume cuts it there. Null for any other row. */
export const lostStart = (store: Pick<Store, 'tasks'>, row: TaskRow): string | null => {
  if (row.reviewOf === null || row.goalId !== null || asMode(row.mode) === 'review' || keptStart(row) !== undefined) return null;
  return (row.branch ?? '') === '' && unstartedFiled(() => taskRows(store), row) === null ? `task #${row.id} cannot start: where it was to start from was not kept, and cut from main it would not hold what it fixes` : null;
};

/** The commit a run was asked to start from, kept on its row before it queues, so a later daemon cuts it from there and
 *  not from main. Only an `unstamped` row is written, as any other's base is its own. */
export const keepStart = (o: { readonly store: Pick<Store, 'task' | 'updateTask'>; readonly repo: string }, row: TaskRow | undefined, from: string | undefined): Promise<void> => {
  if (from === undefined || row === undefined || !unstamped(row)) return Promise.resolve();
  // Asked again on the row as it is at the write: a branch name's commit may come back after the row cut its branch.
  const keep = (base: string): void => { const now = taskIn(o.store, row.id); if (now !== undefined && unstamped(now)) o.store.updateTask(row.id, { base }); };
  // A commit id is kept at once: a start refused as Briefy stops must not lose it to a store that closes meanwhile.
  if (COMMIT_ID.test(from)) { keep(from); return Promise.resolve(); }
  return daemonGit(o.repo, ['rev-parse', '--verify', '--quiet', `${from}^{commit}`]).then((sha) => { if (sha.ok && sha.value !== '') keep(sha.value); });
};

/** What `keepStart` kept on a row, read back until the row cuts a branch, even once `identify` has stamped it (`tasks.ts
 *  attempt`): undefined where it kept nothing. */
export const keptStart = (row: TaskRow): string | undefined => {
  const base = row.base ?? '';
  return (row.branch ?? '') === '' && base !== '' ? base : undefined;
};

/** Where a resumed task starts: the branch it already has, else (a goal's task that never cut one) its goal's branch,
 *  so it sees what the goal's earlier tasks landed, else the commit its run was asked to start from (`keepStart`).
 *  Undefined for any other task. Goals that cannot be read are an error, never "no goal branch", which would cut the
 *  task from main without a word. */
export const startsFrom = (store: Pick<Store, 'goals'>, row: TaskRow): Result<string | undefined, string> => {
  const own = row.branch ?? '';
  const queued = keptStart(row);
  if (own !== '' || row.goalId === null) return ok(own === '' ? queued : own);
  const goals = store.goals();
  if (!goals.ok) return err(`task #${row.id} cannot resume: goal ${row.goalId}'s branch could not be read (${goals.error.message}), and cut from main it would not see the goal's earlier work`);
  const branch = goals.value.find((g) => g.id === row.goalId)?.branch ?? '';
  return ok(branch === '' ? queued : branch);
};

/** **A dropped goal takes no new work**, or its landing goes on filing merge fixes after the drop, and a `/resume`
 *  queues its tasks again. Every door that files, starts or queues again a goal's task asks this one: why the goal
 *  takes none, or null where it does. */
export const goalShut = (goal: Pick<GoalRow, 'id' | 'state'> | null | undefined): string | null =>
  goal?.state === 'dropped' ? `goal ${goal.id} was dropped — it takes no new work; file this on its own` : null;
/** The same of a row's goal, read by its key: null for a row of no goal. */
export const shutFor = (store: Pick<Store, 'goal'>, goalId: string | null | undefined): string | null =>
  goalId === null || goalId === undefined ? null : goalShut(goalIn(store, goalId));
/** What a resume refused that way says, at every resume door. */
export const notResumed = (taskId: string, shut: string): string => `task #${taskId} is not resumed: ${shut}`;

/** **The row a resume may start, if any** (Dependable, part 15): none for no task, and none of a dropped goal (`goalShut`). */
export const resumableRow = (o: { readonly store: Pick<Store, 'goal'> }, taskId: string, row: TaskRow | undefined): Result<TaskRow, string> => {
  if (row === undefined) return err(`no task #${taskId}`);
  const shut = shutFor(o.store, row.goalId);
  if (shut !== null) return err(notResumed(taskId, shut));
  return ok(row);
};

/** A `/resume` taken: a goal's task that never ran goes back to its goal (`backToGoal`), a review or its fix to the
 *  review loop that filed it (`refile`); any other resumes from its last checkpoint with what was settled since it
 *  stopped (`retry-limits.ts settledCarry`), read beside its row's summary. `from` says which it took; `clearedAt`, the stop generation it cleared. */
export const resumeOn = (o: { readonly runner: Pick<TaskRunner, 'resume' | 'resumable'>; readonly relaunch: ((taskId: string, cleared?: number) => Result<string, string> | null) | undefined; readonly refile?: (taskId: string, cleared?: number) => Result<string, string> | null }, taskId: string, settled: string, clearedAt?: number): Result<{ readonly said: string; readonly from: 'checkpoint' | 'elsewhere' }, string> => {
  const back = o.relaunch?.(taskId, clearedAt) ?? o.refile?.(taskId, clearedAt) ?? null;
  if (back !== null) return back.ok ? ok({ said: back.value, from: 'elsewhere' }) : back;
  const row = o.runner.resumable(taskId);
  void o.runner.resume(taskId, settledCarry(settled, row.ok ? row.value.summary : '').carry, undefined, clearedAt);
  return ok({ said: `task #${taskId} resumes from its last checkpoint${settled.trim() === '' ? '' : `, told: ${settled.trim()}`}`, from: 'checkpoint' });
};
