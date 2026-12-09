import type { RequestIdentity } from '../memory/invocation-usage.js';
// **Work that builds on a goal nobody has merged yet starts on that goal** (play-test, 2026-09-30). The coupon engine
// and its CLI lived on goal g1's branch, unmerged; "fix the receipt on the goal" was filed with no goal and cut
// from main, where its tester found no engine and its builder wrote a second one from stubs. Then "make the shop
// production ready" planned hardening for `src/cli.js` and `src/coupons.js` as goal g2 — cut from main too, where
// neither file exists, so its README task documented that the CLI does not exist.
//
// The files the work names are the evidence: one that is not at HEAD but is on an open goal's branch says where
// the work has to start. A task joins that goal (its branch in, its landing back on it); a new goal is cut from
// that goal's branch. The front may also name the goal itself (`delegate`'s `onGoal`).
import type { GoalRow, Store, TaskRow } from '../memory/store.js';
import { gitIn } from '../workers/worktree.js';
import type { Mode } from '../core/intent.js';
import { isGoalId } from '../core/goal.js';
import { openGoal } from './integrate.js';
import type { Compiled } from '../memory/compile.js';
import { err, ok, type Result } from '../core/result.js';
import type { Dialled } from './ceiling.js';
import { goalBase } from './goal-base.js';
import { awaitsGoalJudgment } from './goal-check.js';
import { workNamed } from './review-name.js';
import { waitsOn } from './goal-block.js';
import { goalShut } from './goal-waits.js';
import { outOfCrew } from './crew.js';

export type JoinOptions = { readonly dependsOn: readonly string[]; readonly parentRequest?: RequestIdentity };
export type JoinAfter = readonly string[] | JoinOptions;
export const joinOptions = (after: JoinAfter = []): JoinOptions => 'dependsOn' in after ? after : { dependsOn: after };
export type JoinTask = (goalId: string, brief: string, mode: Mode, after?: JoinAfter) => Result<string, string>;
const prerequisiteWork = (row: TaskRow): boolean => row.reviewOf === null && row.room === '' && !outOfCrew(row);

export { fileGoalAddition as fileGoalTask } from './goal-part-addition.js';

/** Chat dependencies use the goal runner's task IDs and shared branch, just as filed plan tasks do.
 * Refuse a missing or foreign prerequisite before filing: launch only reads rows of its own goal. */
export const dependencyGoal = (store: Pick<Store, 'task'>, named: string | undefined, ids: readonly string[]): Result<string | undefined, string> => {
  let goalId = named;
  for (const id of ids) {
    if (!/^[1-9]\d*$/u.test(id)) return err(`invalid prerequisite task ID: ${id}`);
    const read = store.task(id);
    if (!read.ok) return err(`cannot read prerequisite #${id}: ${read.error.message}`);
    const row = read.value;
    if (row === null) return err(`no prerequisite task #${id}`);
    if (row.goalId === null) return err(`prerequisite #${id} has no shared goal branch — file dependent work together as a goal`);
    goalId ??= row.goalId;
    if (row.goalId !== goalId) return err(`prerequisite #${id} belongs to ${row.goalId}, not ${goalId} — dependencies must land on the same goal branch`);
    if (!prerequisiteWork(row)) return err(`prerequisite #${id} is not work in ${goalId}'s crew`);
  }
  return ok(goalId);
};

/** `src/cli.js`, `coupons.json`, `README.md`: a name with an extension, bounded by space, quote or bracket. */
const PATH = /(?<=^|[\s`'"(])((?:[\w.-]+\/)*[\w-]+\.[a-z][a-z0-9]{0,5})(?=$|[\s`'"),:;]|\.(?:\s|$))/giu;
/** Enough to find the file a line is about; a brief that names more is read by its first few. */
const PATHS_READ = 12;
/** A goal whose branch is still apart from yours: its work lands only through `/merge g<n>`. */
const OPEN: ReadonlySet<string> = new Set(['awaiting', 'running', 'done', 'failed']);

export type Holder = { readonly goal: GoalRow & { readonly branch: string }; readonly path: string };

const exists = async (repo: string, ref: string, path: string): Promise<boolean> => (await gitIn(repo, ['cat-file', '-e', `${ref}:${path}`])).ok;

/** The newest open goal whose branch holds a file these words name and HEAD lacks, with that file. */
export const holderOf = async (store: Pick<Store, 'goals'>, repo: string, texts: readonly string[]): Promise<Holder | null> => {
  const rows = store.goals();
  const open = (rows.ok ? rows.value : []).filter((g): g is Holder['goal'] => OPEN.has(g.state) && g.branch !== null && g.branch !== '').reverse();
  if (repo === '' || open.length === 0) return null;
  const named = [...new Set(texts.flatMap((t) => [...t.matchAll(PATH)].map((m) => m[1] ?? '')))].filter((p) => p !== '');
  for (const path of named.slice(0, PATHS_READ)) {
    if (await exists(repo, 'HEAD', path)) continue;
    for (const goal of open) if (await exists(repo, goal.branch, path)) return { goal, path };
  }
  return null;
};

/** The plan card's note, with the sentence that says where the goal starts when it builds on another — so nobody
 *  wonders why the work is not on their branch. */
export const noteWithStack = async (store: Pick<Store, 'goals'>, repo: string, texts: readonly string[], note: string): Promise<string> => {
  const on = await holderOf(store, repo, texts);
  const stacked = on === null ? '' : `builds on goal ${on.goal.id}, not merged yet (${on.path} is only there): it starts from ${on.goal.branch}`;
  return [note, stacked].filter((n) => n !== '').join(' · ');
};

/** What joining needs of the goal runner: the row, its filing, and the step that starts what is ready. */
export type Joining = {
  readonly row: GoalRow | null;
  readonly file: (brief: string, mode: Mode) => Result<string, string>;
  /** False refuses continuation; other callback return values are ignored. */
  readonly reopen: () => unknown;
  readonly advance: () => void;
};

/** Why a goal takes no more tasks, or null where it does: a dropped one says it as every door does (`goalShut`). */
const joinRefused = (g: GoalRow, goalId: string): string | null => {
  if (g.state === 'merged') return `${workNamed(goalId, g.line)} is merged — its work is on your branch already; file this without onGoal`;
  const shut = goalShut(g);
  if (shut !== null) return shut;
  return g.state === 'planning' || g.branch === null || g.branch === '' ? `${workNamed(goalId, g.line)} has no branch yet — answer its plan card first` : null;
};
/** A goal that runs again for a task joined to it: one that had reported, or one awaiting a stopped task of its or its
 *  completion judgment. */
const runsAgain = (g: GoalRow): boolean => g.state === 'done' || g.state === 'failed' || waitsOn(g) || awaitsGoalJudgment(g);

/** One more task on a goal: it starts from the goal's branch and lands back on it. A goal that had reported is
 *  running again, and reports again when this is in; so is one awaiting a stopped task of its, or its completion
 *  judgment, whose missing evidence this task is — #2348 joined g171 so (2026-10-28 02:28), was told it starts, and sat
 *  queued all day: an awaiting goal starts nothing. One awaiting you for anything else holds it, and says so. A merged
 *  goal's work is already yours. */
export const joinGoal = (j: Joining, goalId: string, brief: string, mode: Mode): Result<string, string> => {
  const g = j.row;
  if (g === null) return err(`no goal ${goalId}`);
  const no = joinRefused(g, goalId);
  if (no !== null) return err(no);
  const filed = j.file(brief, mode);
  if (!filed.ok) return filed;
  const held = g.state === 'awaiting' && !runsAgain(g);
  if (runsAgain(g) && j.reopen() === false) return err('could not save the resumed state');
  j.advance();
  return ok(`→ ${mode} #${filed.value} on goal ${goalId} · starts from ${g.branch ?? ''}${held ? ` once ${goalId} goes on — it awaits you` : ''}, lands back on it`);
};

/** A failed goal's checks or an awaiting completion judgment can be tried again (S151/S178, S248):
 *  its tasks as they are, nothing filed. It is running from this call on, so a second ask finds the run under way and
 *  reuses it; `/recheck gN` and `goal.recheck` both come here. */
export const recheckGoal = (j: Pick<Joining, 'row' | 'reopen' | 'advance'>, goalId: string): Result<string, string> => {
  if (goalId === '') return err('name the goal to check again: /recheck g1');
  if (!isGoalId(goalId)) return err(`${goalId} is not a goal — a goal is gN, as /recheck g1`);
  const g = j.row;
  if (g === null) return err(`no goal ${goalId}`);
  if (g.state === 'running') return ok(`${workNamed(goalId, g.line)} is running already — the run under way checks its branch and reports; nothing more started`);
  if (g.state === 'done') return err(`${workNamed(goalId, g.line)} is done — its checks passed; only failed work is checked again`);
  if (g.state !== 'failed' && !awaitsGoalJudgment(g)) return err(`${workNamed(goalId, g.line)} is ${g.state} — only failed work is checked again`);
  if (j.reopen() === false) return err('could not save the resumed state');
  j.advance();
  return ok(`${workNamed(goalId, g.line)} checks its branch again — its tasks as they are, nothing new filed; it reports when that is done`);
};

/** The goal's own branch, cut from the open goal its plan builds on where there is one, else — where `fresh` names the
 *  goal and how to ask — from the upstream when the checkout is behind it and that is the answer (`goal-base.ts`), else
 *  from HEAD. */
export const openGoalBranch = async (o: { readonly store: Store; readonly repo: string; readonly rules: Compiled; readonly fresh?: Omit<Dialled, 'store' | 'repo'> & { readonly goalId: string } }, line: string, texts: readonly string[]): Promise<Result<{ readonly path: string; readonly branch: string; readonly base: string }, Error>> => {
  const on = await holderOf(o.store, o.repo, texts);
  const fresh = on === null && o.fresh !== undefined ? await goalBase({ ...o.fresh, store: o.store, repo: o.repo }, o.fresh.goalId) : undefined;
  return openGoal(o.repo, line, o.rules, on?.goal.branch ?? fresh);
};
