// **What counts as landed, read off git** (task row 102). The chat merged goal g3 by hand from its shell and its
// `Merge? [m]` stood under it for good; `/merge` then said "nothing to merge" and left it `done`. Work already in your
// landing branch, with commits of its own, is merged — at `/merge`, and after each turn that moved that branch. So is work
// cherry-picked onto it by hand (S101): its commits are there under new names, each the same patch as one of its own.
//
// Read as narrowly as it must be (the review of row 102): only your landing branch — your setting's, else the repo's default
// — never a branch you cut from the work to try it; only work no worker is on, never one still on it; never work merged and
// then reverted, by Briefy's own re-gate or by hand, which is in the history and not in the tree; and never work a merge
// of Briefy's is landing this moment, whose re-gate may still take it back.
import type { EventBus } from '../core/events.js';
import { isGoalId } from '../core/goal.js';
import { attempt, err, mapErr, mapOk, ok, orThrow, tryCatch, valueOr, type Result } from '../core/result.js';
import { settingIn } from '../core/setting.js';
import { latestCompletion } from '../memory/task-completion.js';
import { goalRows, taskIn, taskRows, type GoalRow, type Origin, type Store, type TaskRow } from '../memory/store.js';
import { branchHolds, inHistory } from '../workers/branch-history.js';
import { daemonGit } from '../workers/daemon-git.js';
import { goalTasksMerged } from './goal-tasks.js';
import { elsewhereOf } from './merge-into.js';
import type { Gated } from './merge-after.js';
import { moveTask } from './task-row.js';
import { newestVerdict, onBaseOf, saysUngated, verdictGate } from './nothing-ran.js';

/** Enough of a task or a goal to land it, as `results.ts` reads one. */
export type Landable = { readonly id: string; readonly kind: 'task' | 'goal'; readonly branch: string };
/** …and what the fixer and the sweep read of it besides. */
export type Work = Landable & {
  readonly state: string;
  readonly summary: string;
  readonly landed: string | null;
  readonly base: string | null;
  readonly worktree: string | null;
  readonly brief: string;
  /** The branch it lands on, kept when it opened (task row 123, `lands-on.ts`): absent for a goal, null on an older row. */
  readonly landsOn?: string | null; readonly origin?: Origin;
};

export const label = (work: Pick<Landable, 'kind' | 'id'>): string => (work.kind === 'goal' ? `goal ${work.id}` : `task #${work.id}`);
/** **Work no worker is on is finished for landing, whatever its row ended as** (wave 5): work the chat or you merged by
 *  hand while its row said failed, paused or blocked — or its goal's said awaiting its judgment — stayed unmerged for good.
 *  A task's states here; a goal also at rest awaiting. Never work you dropped: its name may be another task's (`heldNames`). */
const AT_REST = ['done', 'failed', 'paused', 'blocked'] as const;

export const git = async (repo: string, args: readonly string[]): Promise<Result<string, string>> => mapErr(await daemonGit(repo, args), (e) => e.message);

/** The row merged and every client told: a goal and a task each by its own event. `sha` '' where Briefy made no commit.
 *  `gated` is the gate's record of that commit (`merge-after.ts Gated`, S2), kept on the row — '' where no gate vouched for
 *  it, so a re-merge, or work that landed outside Briefy, never keeps an older merge's record.
 *  Callers report refusals after their enclosing transaction returns; an alert here could be delivered and rolled back. */
export const markMerged = (deps: { readonly store: Store; readonly bus: EventBus }, row: Landable, o: { readonly files: readonly string[]; readonly auto: boolean; readonly sha: string; readonly into: string; readonly gated?: Gated | undefined; readonly note?: string; readonly submodules?: readonly string[]; readonly nothing?: true }): Result<void, Error> => {
  const saved = deps.store.transaction(() => saveMerged(deps, row, o, o.gated === undefined ? '' : JSON.stringify(o.gated)));
  if (!saved.ok) return err(new Error(`${label(row)} landed in git, but its merged state could not be saved: ${saved.error.message}`));
  return saved;
};

/** The branch a merge landed on, its note and its submodules, as both merged events carry them: nothing where there is none. */
const madeOf = ({ into, note, submodules = [], nothing }: Parameters<typeof markMerged>[2]): { readonly into?: string; readonly note?: string; submodules?: string[]; nothing?: true } => ({ ...(nothing === true ? { nothing } : {}), ...(into === '' ? {} : { into }), ...(note === undefined ? {} : { note }), ...(submodules.length === 0 ? {} : { submodules: [...submodules] }) });

const saveMerged = (deps: { readonly store: Store; readonly bus: EventBus }, row: Landable, o: Parameters<typeof markMerged>[2], gated: string): Result<void, Error> => {
  const read = deps.store[row.kind](row.id);
  if (!read.ok) return read;
  if (read.value === null || (read.value.branch ?? '') !== row.branch) throw new Error(`${label(row)} changed during merge reconciliation`);
  if (read.value.state === 'merged') return ok(undefined);
  const stamp = { repo: read.value.repo ?? '', at: Date.now() };
  const saved = row.kind === 'goal'
    ? deps.store.writeRowEvent(
      { kind: 'goal', id: row.id, expectedState: read.value.state, patch: { state: 'merged', fromStates: ['planning', 'awaiting', 'running', 'done', 'failed', 'dropped'], landed: o.sha, gated } },
      { type: 'goal.merged', goalId: row.id, branch: row.branch, sha: o.sha, ...madeOf(o), ...stamp }, deps.bus.inject)
    : moveTask(deps, { id: row.id, expectedState: read.value.state }, { state: 'merged', fromStates: [...AT_REST], landed: o.sha, gated },
      { type: 'task.merged', branch: row.branch, files: [...o.files], auto: o.auto, sha: o.sha, ...madeOf(o), ...stamp });
  return saved.ok ? ok(undefined) : saved;
};

/** All git reads precede the transaction; a failure leaves the parent eligible for the next sweep. */
export const reconcileMerged = async (deps: { readonly store: Store; readonly bus: EventBus }, repo: string, row: Landable, o: Parameters<typeof markMerged>[2]): Promise<Result<void, Error>> => {
  return tryCatch(async () => {
    const finish = (): Result<void, Error> => markMerged(deps, row, o);
    if (row.kind === 'goal') await goalTasksMerged(deps.store, git, repo, { ...row, finish });
    else orThrow(finish());
  });
};

/** The branch a merge lands on now: your `into` setting's, else the one your checkout stands on — '' where
 *  it stands on none. */
const ontoOf = async (repo: string): Promise<string> => {
  const into = await elsewhereOf(git, repo);
  return into.ok && into.value !== null ? into.value : checkoutBranch(repo);
};

/** The branch your checkout is on — '' where it is on none (a detached checkout). */
export const checkoutBranch = async (repo: string): Promise<string> => valueOr(await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']), '').trim();

/** **Your landing branch**: your setting's, else the repo's default — `origin`'s, else `main` or `master`. '' where it has none. */
const homeOf = async (repo: string): Promise<string> => {
  const set = settingIn('into', repo);
  if (set !== null) return set.value;
  const origin = await git(repo, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD']);
  if (origin.ok && origin.value.trim() !== '') return origin.value.trim().replace(/^origin\//u, '');
  for (const name of ['main', 'master']) if ((await git(repo, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).ok) return name;
  return '';
};

/** Where `ref` points, or '' where it points nowhere — or, with a base, has no commits of its own beyond it.
 *  The base range replaces the tip lookup, never adding a git call for a row. */
export const tipOf = async (repo: string, ref: string, base?: string | null): Promise<string> => {
  if (base === null || base === '') return '';
  const read = await git(repo, base === undefined ? ['rev-parse', ref] : ['rev-list', '--max-count=1', '--topo-order', `${base}..${ref}`]);
  return read.ok ? read.value.trim() : '';
};

/** The commit the work recorded as its own: the one its completion verified, else the head its PR was pushed at; '' where
 *  it recorded neither (a row older than both, a goal with no PR). */
const ownHead = (store: Store, row: Pick<Landable, 'id' | 'kind'>): Result<string, Error> => attempt(() => {
  const done = row.kind === 'task' ? latestCompletion(store, row.id)?.head : undefined;
  if (done !== undefined) return done;
  return orThrow(store.prOf(row.id))?.pushed ?? '';
});

/** **A branch's name is not the work** (2026-11-24): #4116 and #4129, their branches gone, were marked merged on 11 November
 *  when newer tasks were cut at main's tip under their names. The branch holds this work only while it holds the commit it
 *  recorded (`branchHolds`). One that recorded no commit of its own holds nothing a branch could have landed; a row that
 *  recorded none at all is read by its branch, as before. */
const holdsOwn = async (store: Store, repo: string, row: Landable & { readonly base: string }): Promise<Result<boolean, Error>> => {
  const own = ownHead(store, row);
  return own.ok ? ok(own.value === '' || (await branchHolds(repo, row, own.value))) : own;
};

/** Whether no worker is on the work, so what of it is in its landing branch has landed (`AT_REST`). */
export const finishedForMerge = (row: Pick<Work, 'state'>): boolean => row.state === 'awaiting' || AT_REST.some((state) => state === row.state);

/** `vouched`: your `/merge` of a goal awaiting its judgment (`merge-wait.ts ownerMergeWord`), or the judgment of a goal
 *  whose tasks all settled (`judgedInHome`). A goal's branch can reach main inside another goal's: without this,
 *  `/merge` would say "nothing to merge … /drop" while the goal waits for good. */
type Outside = Landable & Pick<Work, 'base' | 'state' | 'landsOn' | 'summary' | 'landed'> & { readonly vouched?: boolean };
const mayCount = (row: Outside, onto: string, home: string): boolean =>
  (finishedForMerge(row) || row.vouched === true) && (row.base ?? '') !== '' && onto !== '' && onto === home;

/** No check ran on work landed outside Briefy: where its newest verdict holds it, the merge says so in that verdict's words.
 *  A task with a pull request is left out: GitHub's own checks decided that merge. */
const heldNote = (store: Store, row: Landable): { readonly note?: string } => {
  const gate = row.kind === 'task' && valueOr(store.prOf(row.id), null) === null ? verdictGate(newestVerdict(store, row.id), onBaseOf(store, row.id)) : null;
  return gate === null || saysUngated(gate) ? {} : { note: gate };
};
/** **Work already in your landing branch landed outside Briefy**, and is merged now. Said so where it was: true. */
export const landedOutside = async (deps: { readonly store: Store; readonly bus: EventBus }, repo: string, row: Outside, onto: string): Promise<Result<boolean, Error>> => {
  const base = row.base ?? '';
  // The branch the work lands on is its landing branch (task row 123): kept with it, it is the one meant, whichever it is.
  const home = row.landsOn ?? (await homeOf(repo));
  if (!mayCount(row, onto, home) || !(await inHistory(repo, { base, tip: await tipOf(repo, row.branch, base) }, onto))) return ok(false);
  const own = await holdsOwn(deps.store, repo, { ...row, base });
  if (!own.ok || !own.value) return own.ok ? ok(false) : own;
  const saved = await reconcileMerged(deps, repo, row, { files: [], auto: false, sha: '', into: onto, ...heldNote(deps.store, row) });
  return saved.ok ? ok(true) : saved;
};

/** **A goal judged once its branch is already in its landing branch is merged**, never judged from there: g169's recheck
 *  (2026-10-27) read its change from main's tip, which held its branch, and failed it — "nothing was committed — the
 *  branch is exactly its base". Said where it was: true. */
export const judgedInHome = async (deps: { readonly store: Store; readonly bus: EventBus; readonly repo: string }, goalId: string): Promise<boolean> => {
  const work = workOf(deps.store, goalId);
  if (work === null) return false;
  return orThrow(await landedOutside(deps, deps.repo, { ...work, vouched: true }, work.landsOn ?? (await homeOf(deps.repo))));
};

/** What a merge of Briefy's is landing this moment: the sweep leaves it to that merge, whose re-gate may take it back. */
const merging = new Set<string>();

/** Whether a merge of this work is still finishing — its final still copying among it (`results.ts revertMerge`). */
export const stillMerging = (id: string): boolean => merging.has(id);

export const whileMerging = async <T>(id: string, work: () => Promise<T>): Promise<T> => {
  merging.add(id);
  try {
    return await work();
  } finally {
    merging.delete(id);
  }
};

/** A row as work: null where it has no branch to land. The one shape a lookup and the sweep both read it as. */
const asWork = (row: TaskRow | (GoalRow & { readonly brief: string })): Work | null => {
  const branch = row.branch ?? '';
  if (branch === '') return null;
  const kind = isGoalId(row.id) ? 'goal' : 'task';
  return { id: row.id, kind, branch, state: row.state, summary: row.summary, landed: row.landed, base: row.base, worktree: row.worktree, brief: row.brief, ...('landsOn' in row ? { landsOn: row.landsOn } : {}), ...(row.origin === undefined ? {} : { origin: row.origin }) };
};

const goalWork = (g: GoalRow): Work | null => asWork({ ...g, brief: g.line });

/** A task or a goal by its id: one row read by its key, never the table — and a read that failed said so, never taken
 *  for a row that is not there. */
const workRead = (store: Store, id: string): Result<Work | null, Error> => {
  if (!isGoalId(id)) return mapOk(store.task(id), (row) => (row === null ? null : asWork(row)));
  return mapOk(store.goal(id), (goal) => (goal === null ? null : goalWork(goal)));
};

/** What `/merge` and `/drop` take for a task: its goal where it is part of one, which merges as one. */
export const heldWorkId = (store: Store, taskId: string): string => taskIn(store, taskId)?.goalId ?? taskId;
/** A task or a goal by its id, null where there is none or it cannot be read. */
export const workOf = (store: Store, id: string): Work | null => valueOr(workRead(store, id), null);

/** Finished work that could land, no merge of Briefy's on it: tasks of no goal, and goals. Built from the rows read here,
 *  once — never a lookup per row, which read the whole table again for each of them. */
const finished = (store: Store): readonly Work[] => {
  const tasks = taskRows(store).filter((r) => finishedForMerge(r) && r.goalId === null && r.mode !== 'review').map((r) => asWork(r));
  const whole = goalRows(store).filter(finishedForMerge).map(goalWork);
  return [...tasks, ...whole].flatMap((w) => (w === null || merging.has(w.id) ? [] : [w]));
};

/** After a turn, where a landing branch moved: what landed outside Briefy, merged. Each finished row is read against the
 *  branch it lands on (task row 123) — one kept with it, else yours — and `seen` is those branches' tips as last read.
 *  A row that cannot be read stops the sweep with its error, and the tips stay unseen so the next turn reads them again. */
export const sweptOnto = async (deps: { readonly store: Store; readonly bus: EventBus; readonly repo: string }, seen: string): Promise<Result<string, Error>> => {
  const onto = await ontoOf(deps.repo);
  const rows = finished(deps.store).map((row) => ({ row, onto: row.landsOn ?? onto }));
  const branches = [...new Set([onto, ...rows.map((r) => r.onto)])].filter((b) => b !== '');
  const tips = await Promise.all(branches.map(async (b) => `${b}@${await tipOf(deps.repo, b)}`));
  const now = tips.join(' ');
  if (now === seen) return ok(seen);
  // Only a row on a branch whose tip moved since `seen` can have landed there: git is spent on those, never on the store.
  const was = new Set(seen.split(' '));
  const moved = new Set(branches.filter((_, i) => !was.has(tips[i] ?? '')));
  // Where a row names no branch of its own its home is yours, read once for the sweep and not once per row (task row 123).
  let home: Promise<string> | undefined;
  const homeOnce = (): Promise<string> => (home ??= homeOf(deps.repo));
  // Its checkout is given back as any merged row's is (`reclaim.ts reclaimOnMerge`).
  for (const r of rows) {
    if (!moved.has(r.onto)) continue;
    // The rows above were read before the awaits of the rows ahead of this one: a merge since then has marked it, or is
    // landing it now, and is not read against git again — one row read by its key, only for a row a moved branch concerns.
    const read = workRead(deps.store, r.row.id);
    if (!read.ok) return read;
    const work = read.value;
    if (work === null || !finishedForMerge(work) || merging.has(work.id)) continue;
    const saved = await landedOutside(deps, deps.repo, { ...work, landsOn: work.landsOn ?? (await homeOnce()) }, r.onto);
    if (!saved.ok) return saved;
  }
  return ok(now);
};
