// A goal's task between its plan and its worker (row 59): what it says while it waits on the tasks it builds on, and
// the brief it starts with once they have landed. Out of `goals.ts` at the 300-line rule (R6) — the goal's lifecycle
// stays there; these are the two things a dependent is handed on the way in.
import { PLAN } from '../core/budgets.js';
import { waitFor, type Wait } from '../core/wait.js';
import { afterOf, CORRECTION_HELD, noResume, pauseLift } from '../core/words.js';
import type { EventBus } from '../core/events.js';
import { type Result, err, ok } from '../core/result.js';
import { goalIn, taskIn, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import { GOAL_FILES, goalFilesOf } from '../workers/scratch.js';
import { daemonGit } from '../workers/daemon-git.js';
import { unstamped } from './diff-base.js';
import { clip } from './landing.js';
import { pausedOutcome, pauseIdle, waiting, type TaskRunnerOptions } from './legs.js';
import { overBudget } from './spend.js';
import type { TaskRunner } from './tasks.js';
import { rowSaved } from './row-news.js';
import { resumeVerdict, settledCarry } from './retry-limits.js';
import { resumeWithWords } from './task-stop.js';
import { reportIn } from '../workers/report.js';

const PREDECESSORS = 'Already done for this goal:';
/** Where a goal's task hands files on to the next (`scratch.ts GOAL_FILES`), said in every brief of a goal's task. */
export const GOAL_FILES_LINE = `Goal files: what a later task of this goal needs from you that is not for the repo (frame dumps, renders, fixtures) goes in $${GOAL_FILES}, kept until the goal ends; your $TMPDIR is gone when you finish. An earlier task's files are there.`;

/** One finished predecessor as a dependent reads it: its summary and the decisions its report made (actions carry
 *  implicit decisions, and a summary cut at 400 lost them), then references, not prose: its branch, the commit it
 *  landed in and the paths it changed, for the worker to read itself. Bounded by `PLAN.handoffChars` and `handoffFiles`. */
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
  const said = clip([d.summary, ...decisions.map((x) => `  decided: ${x}`)].join('\n'), PLAN.handoffChars);
  return `- task #${d.id}: ${said}${filesOf([...new Set((report?.changes ?? []).map((c) => c.path))])}${whereOf(d)}`;
};

/** **Started without it** (owner, 2026-12-05: only money, publishing, deleting, secrets and the project's own red check
 *  hold work): a predecessor that failed on its own, or never landed, holds no dependent. It starts from the goal branch
 *  as it stands, told what is missing and where that work is, and decides itself what to do about it. */
const MISSED = 'Planned before this task, but not on the goal branch: it did not finish, or never landed. Where your task needs its work, do that part too, or say plainly what is missing:';
const missedOf = (d: TaskRow): string => `- task #${d.id}: ${clip(d.summary, PLAN.handoffChars)}${whereOf(d)}`;
/** The note on the row of a dependent started without `missed`. */
export const startsWithout = (missed: readonly TaskRow[]): string => `starts without ${missed.map((d) => `#${d.id}`).join(', ')}, which did not reach the goal branch — its brief says what is missing`;

/** What a dependent starts with: its own brief, where the goal's files are, what the tasks it waited for reported
 *  (R14 handoff, `handoffOf`), and what of them it starts without (`MISSED`). */
export const withPredecessors = (row: TaskRow, deps: readonly TaskRow[], missed: readonly TaskRow[] = []): string => {
  const brief = row.brief.includes(GOAL_FILES_LINE) ? row.brief : `${row.brief}\n\n${GOAL_FILES_LINE}`;
  if (brief.includes(PREDECESSORS) || brief.includes(MISSED)) return brief;
  const done = deps.filter((d) => !missed.includes(d));
  return [brief, ...(done.length === 0 ? [] : [`${PREDECESSORS}\n${done.map(handoffOf).join('\n')}`]), ...(missed.length === 0 ? [] : [`${MISSED}\n${missed.map(missedOf).join('\n')}`])].join('\n\n');
};

/** Where a task's goal files folder is: null for a task of no goal. */
export const goalFilesOfTask = (store: Pick<Store, 'task'>, taskId: string): string | null => {
  const goalId = taskIn(store, taskId)?.goalId ?? null;
  return goalId === null ? null : goalFilesOf(goalId);
};

/** What a task of the goal waits on, said on its row once: `after #131` while its predecessors run or land, `starting`
 *  the moment it is launched. It said `queued` — a slot's word — through the whole of their run, so a goal of five
 *  read as five tasks waiting for a slot that was free. Said again only when the line changes: every step of the
 *  goal walks its queued rows, and a row that rewrites the same sentence looks like it is doing something. */
export const says = (o: { readonly store: Pick<Store, 'updateTask'>; readonly bus: EventBus }, row: TaskRow, line: string, wait?: Wait): void => {
  // An `after #N` is a dependency on those tasks landing (E4): typed here, where every goal's wait is said.
  const after = afterOf(line);
  if (row.lastAction !== line) waiting(o, row.id, line, { wait: wait ?? (after.length > 0 ? waitFor.dependency(after) : undefined) });
};

/** Whether its goal starts this row: a review, and the fix a review asks for, are started by the review loop that filed
 *  them (A3) — never by the goal's step, nor handed back to the goal on a `/resume` (S262). */
export const goalStarts = (row: Pick<TaskRow, 'reviewOf'>): boolean => row.reviewOf === null;

/** A goal's task paused before it ever ran: no branch of its own to resume on. */
export const neverRan = (row: TaskRow): row is TaskRow & { readonly goalId: string } => row.goalId !== null && row.state === 'paused' && (row.branch ?? '') === '';

/** A task that never ran, queued again by its `/resume`: the pause is said nowhere on its row any more — #1338 sat
 *  queued 7 h under `paused for an update; /resume to continue` (S262). */
export const queuedAgain = (o: { readonly store: Pick<Store, 'updateTask'>; readonly bus: EventBus }, taskId: string): void => {
  if (!rowSaved(o.bus, taskId, o.store.updateTask(taskId, { state: 'queued', fromStates: ['queued', 'paused'], lastAction: '', summary: '' }))) return;
  o.bus.emit({ type: 'task.resumed', taskId });
};

/** `/resume` of a task of a goal that was paused before it ever ran (S197, #649 review) — still `after #N`, or held in
 *  the slot queue: run on its own it started at once, off HEAD and without its predecessors' reports. It is queued
 *  again and `relaunch` hands it to its goal, which starts it once they have landed, from the goal branch. Null for
 *  any other task: no goal, one its goal does not start (`goalStarts`), not paused, or with a branch to resume on. */
export const backToGoal = (o: { readonly store: Pick<Store, 'goal' | 'tasks' | 'updateTask'>; readonly bus: EventBus }, taskId: string, relaunch: (goalId: string) => void): string | null => {
  const rows = o.store.tasks();
  const row = rows.ok ? rows.value.find((r) => r.id === taskId) : undefined;
  if (row === undefined || !neverRan(row) || !goalStarts(row)) return null;
  // One of a dropped goal stays where it stands, and says why (`goalShut`).
  const shut = shutFor(o.store, row.goalId);
  if (shut !== null) return notResumed(taskId, shut);
  queuedAgain(o, taskId);
  relaunch(row.goalId);
  return `task #${taskId} is back in goal ${row.goalId}: it starts when the tasks it builds on have landed`;
};

/** The commit a run was asked to start from, kept on its row before it queues (#1483): a review paused in the slot queue
 *  for an update was cut from main by the next daemon, as its `from` lived in that run alone. `base` is where a task is
 *  cut from, as a delegated contract's (`delegated.ts`); only an `unstamped` row is written, as any other's is its own. */
export const keepStart = (o: { readonly store: Pick<Store, 'updateTask'>; readonly repo: string }, row: TaskRow | undefined, from: string | undefined): Promise<void> => {
  if (from === undefined || row === undefined || !unstamped(row)) return Promise.resolve();
  return daemonGit(o.repo, ['rev-parse', '--verify', '--quiet', `${from}^{commit}`]).then((sha) => { if (sha.ok && sha.value !== '') o.store.updateTask(row.id, { base: sha.value }); });
};

/** What `keepStart` kept on a row, read back until the row cuts a branch: undefined where it kept nothing. Not only while
 *  `unstamped`: `identify` stamps the row before its branch is cut (`tasks.ts attempt`), and a row stopped between the two
 *  was cut from main (the #1509 re-check). */
const keptStart = (row: TaskRow): string | undefined => {
  const base = row.base ?? '';
  return (row.branch ?? '') === '' && base !== '' ? base : undefined;
};

/** Where a resumed task starts: the branch it already has, else — a goal's task that never cut one, blocked or stranded
 *  by a restart — its goal's branch, so it sees what the goal's earlier tasks landed (S165: #426 was cut from main).
 *  Else the commit its run was asked to start from (`keepStart`). Undefined for any other task, which keeps the base it
 *  always had. Goals that cannot be read are an error, never "no goal branch": that cut the task from main again,
 *  silently — S165 hidden (#797 review). */
export const startsFrom = (store: Pick<Store, 'goals'>, row: TaskRow): Result<string | undefined, string> => {
  const own = row.branch ?? '';
  const queued = keptStart(row);
  if (own !== '' || row.goalId === null) return ok(own === '' ? queued : own);
  const goals = store.goals();
  if (!goals.ok) return err(`task #${row.id} cannot resume: goal ${row.goalId}'s branch could not be read (${goals.error.message}), and cut from main it would not see the goal's earlier work`);
  const branch = goals.value.find((g) => g.id === row.goalId)?.branch ?? '';
  return ok(branch === '' ? queued : branch);
};

/** **A dropped goal takes no new work** (the owner, 2026-10-30): g231, dropped at 14:35:16, went on landing and filed
 *  merge fixes #3548 two seconds later and #3550 a minute after, and `/resume 3520` queued a task of g233 again 31 s
 *  after it was dropped. Every door that files, starts or queues again a goal's task asks this one: why the goal
 *  takes none, or null where it does. */
export const goalShut = (goal: Pick<GoalRow, 'id' | 'state'> | null | undefined): string | null =>
  goal?.state === 'dropped' ? `goal ${goal.id} was dropped — it takes no new work; file this on its own` : null;
/** The same of a row's goal, read by its key: null for a row of no goal. */
export const shutFor = (store: Pick<Store, 'goal'>, goalId: string | null | undefined): string | null =>
  goalId === null || goalId === undefined ? null : goalShut(goalIn(store, goalId));
/** What a resume refused that way says, at every resume door. */
export const notResumed = (taskId: string, shut: string): string => `task #${taskId} is not resumed: ${shut}`;

type Door = { readonly store: Store; readonly bus: EventBus };
/** **A resume at the door, for every caller**: refused where the admission would hold it, with what carries it on instead
 *  (`retry-limits.ts resumeVerdict`) — never "resumes" over a task that then stays as it was (the fourth walk,
 *  2026-11-29) — else its words kept (`task-stop.ts resumeWithWords`). `owed`: those words settle a hold, and reach the
 *  worker through the correction they charge (`owedCorrection`), so the run is given no carry of them (`resumeOn`). */
export const admitResume = (o: Door, row: Result<TaskRow, string>, words: Parameters<typeof resumeWithWords>[2]): Result<{ readonly row: TaskRow; readonly owed: boolean }, string> => {
  if (!row.ok) return row;
  const { bar, settles } = resumeVerdict(o.store, row.value, { text: words.text, owners: words.by === undefined });
  if (bar?.kind === 'none') heldOnRow(o, row.value);
  if (bar !== null) return err(notResumed(row.value.id, `${bar.why} — ${bar.lift}`));
  const allowed = resumeWithWords(o, row, words);
  return allowed.ok ? ok({ row: allowed.value, owed: settles }) : allowed;
};
/** **A paused row no resume carries on says so** (truth review, 2026-11-29): refused at the door, Briefy's own resume of
 *  a row paused for an update left it reading "/resume to continue", so its goal never rested and every boot asked
 *  again. It is written as its run would have ended (`legs.ts announceFailure`); a failed row, and one that waits on
 *  your word, keep their own ending, which is what its next resume reads. */
const heldOnRow = (o: Door, row: TaskRow): void => {
  if (row.state !== 'paused' || noResume(row.summary)) return;
  rowSaved(o.bus, row.id, o.store.writeRowEvent({ kind: 'task', id: row.id, patch: { state: 'paused', fromStates: ['paused'], summary: pausedOutcome(CORRECTION_HELD), lastAction: '' } }, { type: 'task.paused', taskId: row.id, why: CORRECTION_HELD, lift: pauseLift(CORRECTION_HELD, row.id), repo: row.repo ?? '', at: Date.now() }, o.bus.inject));
};

/** **The row a resume may start, if any** (Dependable, part 15): none for no task, none of a dropped goal
 *  (`goalShut`), and none for one at its caps (`spend.ts overBudget`), which is split, never resumed — every door says
 *  why on its row, a queued one paused where it stands, and the one that asked hears what it spent and the split
 *  offered. */
export const resumableRow = (o: TaskRunnerOptions, taskId: string, row: TaskRow | undefined): Result<TaskRow, string> => {
  if (row === undefined) return err(`no task #${taskId}`);
  const shut = shutFor(o.store, row.goalId);
  if (shut !== null) return err(notResumed(taskId, shut));
  const over = overBudget(o, row);
  if (over === '') return ok(row);
  if (pauseIdle(o, row, over) === null) waiting(o, taskId, over);
  return err(`task #${taskId} is ${over}`);
};

/** A `/resume` taken, and what it says: a goal's task that never ran goes back to its goal (`backToGoal`), or — a review
 *  or its fix — to the review loop that filed it (`refile`, S262); any other resumes from its last checkpoint, with what
 *  was settled since it stopped (`retry-limits.ts settledCarry`) — read beside its row's summary, so one held at its
 *  checks acts on the words before they run again (S220). Words `owed` through the correction they settle are not
 *  carried as well: the worker read them twice. */
export const resumeOn = (o: { readonly runner: Pick<TaskRunner, 'resume' | 'resumable'>; readonly relaunch: ((taskId: string) => string | null) | undefined; readonly refile?: (taskId: string) => string | null }, taskId: string, settled: string, owed = false): string => {
  const back = o.relaunch?.(taskId) ?? o.refile?.(taskId) ?? null;
  if (back !== null) return back;
  const row = o.runner.resumable(taskId);
  void o.runner.resume(taskId, owed ? undefined : settledCarry(settled, row.ok ? row.value.summary : '').carry);
  return `task #${taskId} resumes from its last checkpoint${settled.trim() === '' ? '' : `, told: ${settled.trim()}`}`;
};
