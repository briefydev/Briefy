import { cachedCleanReviewHold } from './clean-review-record.js';
import { checkTaskReversal, restoreTaskCompletion } from './task-completion.js';
// The results loop (pain 9, R26): a finished task's work lives on its branch in a kept worktree; the developer
// sees the diff, merges it into the checkout (never onto a dirty tree), opens a PR, or drops it. Git and the
// board only — no model in this file.
import { err, ok, type Result } from '../core/result.js'; import { BUFFER_BYTES, git, saidBy } from '../core/git-output.js';
import { parseWorkerOutput } from '../workers/report.js';
import type { EventBus } from '../core/events.js';
import { taskIn, type Store } from '../memory/store.js';
import { forgetTaught, putBackLine } from '../memory/forget-task.js';
import { creditUndone, tookBack } from '../memory/undo-credit.js';
import { existsSync } from 'node:fs';
import { droppedLine, messageFor } from './merge-way.js';
import { landedLine, pushLanded, said } from './merge-after.js';
import { pushedAgain } from './merge-push.js';
import { landWhere, type Landed2 } from './merge-into.js';
import { caughtUp, evidenceBriefOf, fromQueue, hostBeforeQueue, markQueued, queueFor, queueRef } from './merge-queue.js';
import { landingOf, pastCheckout } from './lands-on.js';
import { laterFork } from './diff-base.js';
import { removeWorktree, uncommittedWork, type Worktree } from '../workers/worktree.js';
import { rulesEditedIn } from '../workers/rules-files.js';
import { advanceBranch } from '../workers/head.js';
import { daemonGit } from '../workers/daemon-git.js';
import { oneAtATime } from '../core/serialize.js';
import { isGoalRef } from '../core/goal.js';
import { mayBriefy, unattendedIf, type OwnDeps } from './judge.js';
import { findingsOf } from './findings.js';
import { clearForMerge, clearHooks, NOTHING_CLEARED, type Cleared } from './merge-card.js';
import { putAsideBack, stashCheckout, withRecoveredCheckout } from './merge-stash.js';
import { hookPathsIn } from './hook-paths.js';
import { declaredLine } from './declared-ratchet.js';
import { offerDeclared } from './declared-offer.js';
import { testsOf } from './digest.js';
import { taskUsage } from './spend.js';
import { taskUsageLines } from './spend-usage.js';
import { requestLines } from './request-spend.js';
import { timeLines, timeOf } from './task-time.js';
import { askCarried, carriedReviewHolds, mergeHeld, ownerMergeWord, reviewingNote, stillClear, type CarriedReview, type MergeBy } from './merge-wait.js';
import { checkoutBranch, label, landedOutside, markMerged, reconcileMerged, stillMerging, tipOf, whileMerging } from './landed.js';
import { refusedLanding } from './land-fix.js';
import { putBack, readThrough, setAsideMerged } from './set-aside.js';
import type { RowReview } from '../core/board-row.js';
import { rowSaved } from './row-news.js';
import { saveFinal } from './kept-saved.js';
import { exportsWritten } from './exports-guard.js';
import { reportText } from './report-text.js';

export const DIFF_MAX_CHARS = 60_000;
export const STAT_LINES = 12;

/** A task and a goal are the same thing to this file: work on a branch, in a checkout, with a report (A2). */
type Row = { readonly id: string; readonly state: string; readonly brief: string; readonly summary: string; readonly worktree: string | null; readonly branch: string | null; readonly report: string | null; readonly base: string | null; readonly repo: string | null; /** The commit that landed this row, where one has (T72). */ readonly landed: string | null };
type Work = Row & { readonly kind: 'task' | 'goal'; readonly goalId?: string | null; readonly review?: RowReview; /** The branch a task lands on (task row 123, `lands-on.ts`); absent for a goal, null on an older row. */ readonly landsOn?: string | null };

export { git, label };

/** git in a task's **checkout**, not the developer's repo: the worker's directory, so its git is the pinned one and
 *  runs no program the checkout names (§1.51, `daemonGit`) — said in the same words as `git`. `input` goes to git's
 *  stdin: a patch is never written to a temporary file that could outlive a crash. */
export const inCheckout = async (cwd: string, args: readonly string[], input?: string): Promise<Result<string, string>> => {
  const r = await daemonGit(cwd, args, { raw: true, maxBuffer: BUFFER_BYTES, ...(input === undefined ? {} : { input }) });
  return r.ok ? ok(r.value) : err(saidBy(r.error));
};

const goalOf = (store: Store, id: string): Result<Work, string> => {
  const goals = store.goals();
  const g = goals.ok ? goals.value.find((row) => row.id === id) : undefined;
  return g ? ok({ ...g, kind: 'goal', brief: g.line }) : err(`no goal ${id}`);
};

const rowOf = (store: Store, id: string): Result<Work, string> => {
  if (isGoalRef(id)) return goalOf(store, id);
  const row = taskIn(store, id);
  return row ? ok({ ...row, kind: 'task', goalId: row.goalId }) : err(`no task #${id}`);
};

const TERMINAL: ReadonlySet<string> = new Set(['done', 'merged', 'failed', 'dropped']);

/** For everything that acts on the *branch*: the diff, the PR, the undo. None of them need a checkout, and
 *  since a merged task gives its checkout back (A14) demanding one turned `/diff`, `/pr` and `^Z` into "has no
 *  work yet" the moment the work actually landed — `revertMerge` only runs on `merged`, so it had become
 *  unreachable in every case it exists for (R20 review). The branch is the work; the checkout was a place to do
 *  it. */
export const withBranch = async <T = string>(store: Store, id: string, then: (row: Work & { readonly branch: string; readonly named?: string }) => Promise<Result<T, string>>): Promise<Result<T, string>> => {
  const row = rowOf(store, id);
  if (!row.ok) return row;
  const { branch } = row.value;
  if (branch === null || branch === '') return err(`${label(row.value)} has no work yet`);
  // A merged task's branch may be set aside, out of your branch list: its work is read through Briefy's ref, and named by
  // the branch it was (task row 107).
  return then({ ...row.value, ...(await readThrough(git, { ...row.value, branch })) });
};

/** For the one thing that needs the checkout itself: `/open`. Everything else acts on the branch. */
export const withWork = (store: Store, id: string, then: (row: Work & { readonly worktree: string; readonly branch: string }) => Promise<Result<string, string>>): Promise<Result<string, string>> =>
  withBranch(store, id, async (row) => {
    const { worktree } = row;
    if (worktree === null || worktree === '') return err(`${label(row)} has no checkout — its work is on ${row.branch}`);
    return then({ ...row, worktree });
  });

/** Where this branch forked. The row knows it (it was recorded when the branch was made) — a task that started
 *  from its goal's branch has no other way to say so — unless the branch has taken in newer work of the branch it
 *  lands on since (`diff-base.ts laterFork`); the merge base is only the fallback, and it is asked of the repo rather
 *  than the checkout so it still answers once the checkout has been reclaimed (A14). */
export const baseOf = async (repo: string, row: Work & { readonly branch: string }): Promise<string> => {
  const current = await git(repo, ['rev-parse', '--abbrev-ref', 'HEAD']);
  const here = current.ok ? current.value.trim() : '';
  if (row.base !== null && row.base !== '') return laterFork(repo, { branch: row.branch, landing: row.landsOn === null || row.landsOn === undefined || row.landsOn === '' ? here : row.landsOn, rowBase: row.base });
  const base = current.ok ? await git(repo, ['merge-base', row.branch, here]) : current;
  return base.ok && base.value.trim() !== '' ? base.value.trim() : 'HEAD~1';
};

/** A checkout that still exists may hold work the branch does not: say so, once, and only while there is one to
 *  ask (a merged task's checkout has been reclaimed). */
export const uncommittedNote = async (worktree: string | null): Promise<readonly string[]> => {
  if (worktree === null || worktree === '') return [];
  const dirty = await inCheckout(worktree, ['status', '--porcelain']);
  return dirty.ok && dirty.value.trim() !== '' ? ['(uncommitted changes in the worktree are not shown)'] : [];
};

/** The range a task's change is read over, with its branch advanced to the worker's last commit first. */
export const rangeOf = async (repo: string, row: Work & { readonly branch: string }): Promise<string> => {
  // The branch first, then the read. A running task's worker commits on a detached HEAD (1.40), so the branch
  // is only as current as the last time somebody moved it — and this reads *through the branch*, deliberately,
  // so that a finished task still answers once its checkout is gone (A14). Advancing here is what makes that
  // choice safe while the task is still running, and it is not only about what is shown: `rejectHunk` takes a
  // hunk from this diff and reverse-applies it to the **worktree**, so a branch behind the worktree takes back
  // the wrong hunk, or fails with "that hunk no longer applies" and reads as the developer's mistake.
  if (row.worktree !== null && row.worktree !== '') await advanceBranch({ path: row.worktree, branch: row.branch, repo });
  // Read through the repo at the branch, not through the checkout: the diff of finished work must still answer
  // after the checkout has been reclaimed, which is every merged task (A14, R20 review).
  return `${await baseOf(repo, row)}..${row.branch}`;
};

/** How many landed paths the merge line names before it folds the rest into a count. */
/** The board says a merge happened, in the words of whatever was merged (a task, or a whole goal). The commit
 *  it made is written on the row and carried by the event in the same breath (T72, R29): the undo reads the
 *  column, and a client that was watching already has the sha without asking for it. */

/** A merged task's checkout is spent: its commits are in the developer's history now, so the directory is cost
 *  with no reader — and until this landed nothing removed it. `pruneSlots` force-removes only `briefy/slot-*`,
 *  the warm pool's spares; a *task* worktree is `briefy/task-N` and was reached only by a typed `/drop`. 1,481
 *  directories for 22 tasks had built up on the owner's machine (A14, plan.md 25.13). The branch always stays —
 *  it is the work; only the checkout goes.
 *
 *  **Only committed work is on the branch, so only a clean checkout goes** (R20 pass 7, B3). A goal stopped with
 *  `/kill g1` is told its worktrees stay, and a worker stopped mid-leg has written what it never committed; the
 *  sweep seven days later took that with `--force`. Whatever the task's or goal's state, a checkout holding
 *  uncommitted work is `kept`, with the row still pointing at it: getting that space back is the owner's to decide. */
export type Reclaimed = 'gone' | 'kept' | 'refused';

/** The checkout still holds the worker's own uncommitted work — the one reading the verifier asks too — or a rules
 *  file it edited, which the verifier rightly never asks about (committing one would commit Briefy's body). */
const holdsWork = async (path: string): Promise<boolean> => {
  const work = await uncommittedWork(path);
  return (work.ok && work.value !== '') || (await rulesEditedIn(path)).length > 0;
};

/** A clean checkout handed to `recycle` (the warm pool's, `pool.ts`) and taken becomes the next warm slot instead of
 *  being removed: the next task starts with no new checkout (2026-10-20, the disk the checkouts filled). */
export const reclaim = async (store: Store, repo: string | null, row: { readonly id: string; readonly kind: Work['kind']; readonly worktree: string | null; readonly branch?: string | null; readonly uncommitted?: 'discard' }, recycle?: (w: Worktree) => Promise<boolean>): Promise<Reclaimed> => {
  if (row.worktree === null || row.worktree === '') return 'refused';
  // The branch travels with the path, because `removeWorktree` advances it before it spends the checkout and a
  // blank here would silently skip that (1.40): after this the branch is the only record of the work there is.
  // Run git from the repo, not from the directory being removed: a checkout already gone from disk made
  // `git -C <path>` fail, so the row kept its stale path and every boot retried it forever (R20 review).
  const w: Worktree = { path: row.worktree, branch: row.branch ?? '', repo: repo ?? '', base: '' };
  if (await recycled(w, recycle)) return cleared(store, row);
  const gone = await removeWorktree(w, { uncommitted: row.uncommitted ?? 'keep' });
  // A directory git no longer lists is already reclaimed; the row must stop pointing at it either way. One
  // reading of that, not two: "git could not remove it **and** it is still there" is the only failure.
  if (!gone.ok && existsSync(row.worktree)) return (await holdsWork(row.worktree)) ? 'kept' : 'refused';
  return cleared(store, row);
};

/** A clean checkout still on disk, taken by `recycle` as a warm slot. */
const recycled = async (w: Worktree, recycle: ((w: Worktree) => Promise<boolean>) | undefined): Promise<boolean> =>
  recycle !== undefined && w.repo !== '' && existsSync(w.path) && !(await holdsWork(w.path)) && (await recycle(w));

/** The row stops pointing at a checkout it no longer has. */
const cleared = (store: Store, row: { readonly id: string; readonly kind: Work['kind'] }): Reclaimed => {
  const saved = row.kind === 'goal' ? store.updateGoal(row.id, { worktree: '' }) : store.updateTask(row.id, { worktree: '' });
  if (!saved.ok) throw saved.error;
  return 'gone';
};

/** Which branch the merge would land on, and whether it would land anything — both asked before `git merge`,
 *  because git's answer to either is exit 0.
 *
 *  A branch already reachable from HEAD (you merged it by hand, you merged it and reverted it, a review branch
 *  that committed nothing) makes `git merge --no-ff` print "Already up to date." and create no commit. Exit 0
 *  was read as a merge: the answer was "merged task #4 … 1 files landed: P4.md" — the list is `HEAD^1..HEAD`,
 *  which was whatever the previous commit happened to be — the row went to `merged`, `task.merged` was emitted
 *  and the checkout was reclaimed, with HEAD never having moved and the named file in the tree neither before
 *  nor after. And on a detached HEAD the merge commit is real but lands on no branch, unreachable the moment you
 *  switch back, while the line said "into your current branch" (2026-09-05, R17/R29). `symbolic-ref` rather than
 *  `rev-parse --abbrev-ref`: it fails only where HEAD really is detached, which is the one case that is true. */
const mergeTarget = async (repo: string, row: Work & { readonly branch: string }, into: string | null): Promise<Result<string, string>> => {
  const onto = into === null ? await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']) : ok(into);
  if (!onto.ok) return err(`your checkout is on no branch — a merge here would land on nothing you can get back to; \`git switch <branch>\`, then /merge ${row.id}`);
  const already = await git(repo, ['merge-base', '--is-ancestor', row.branch, onto.value.trim()]);
  if (already.ok) return err(`nothing to merge — ${row.branch} is already in ${onto.value.trim()}'s history, so this merge would land no change; /diff ${row.id} reads the branch, /drop ${row.id} gives its checkout back`);
  // **Your Exports/ is never written by a merge** (`kept-saved.ts`): git replaces an ignored file there without a word.
  const exports = await exportsWritten(repo, { branch: row.branch, onto: onto.value.trim() });
  return exports === null ? ok(onto.value.trim()) : err(exports);
};

/** `git merge --no-ff` of the branch into the checkout's current branch; refuses a dirty checkout.
 *  `by.auto` marks a merge disposition performed (M16 16.4) rather than a typed /merge — same gates, same
 *  refusals, and the event says which it was. */
/** Serialised per checkout: one working tree, one index lock, and disposition now merges unattended, so two
 *  merges racing is routine rather than exotic (R20 review). */
/** On the branch, not on the checkout: the branch is the work, and demanding a checkout made `/merge` refuse for
 *  ever once one was given back — `/revert` puts a task back to `done` with its checkout already reclaimed, and
 *  `/drop` reclaims one on purpose, so both were one-way doors out of the results loop (2026-09-05). */
/** **The owner's standing rules hold on briefy too** (P11): every path into this function — a typed `/merge`, a
 *  disposition merge, `/pr`'s push — asks the same judge a worker's `git merge` is asked, so "don't merge to
 *  main without my permission" raises a card here as well. The judge is built from `deps.store`, which every
 *  caller already has, so there is no way to call this and skip the table; the asker is what turns an `ask`
 *  rule into a card, and without one an `ask` refuses rather than proceeds. */
/** What still stands on every carried task, less reviews settled by the clear newest fix at this exact tip. */
export const clearCarried = (deps: Pick<MergeDeps, 'store'>, repo: string, row: Pick<Work, 'id' | 'kind'> & { readonly branch: string }): Promise<readonly CarriedReview[]> => carriedReviewHolds(deps.store, { id: row.id, label: label(row) }, {
  head: (branch) => git(repo, ['rev-parse', branch]),
  lands: async (fix) => (await git(repo, ['merge-base', '--is-ancestor', fix, row.branch])).ok,
  clean: (task, claimed) => cachedCleanReviewHold(deps.store, repo, task, claimed ? { claimed: true, delivery: true } : { delivery: true }),
});

/** **Everything that is asked before git is touched**, in the order the answers have to arrive in, and the branch
 *  the merge will land on when they all say yes. Its own function since the merge grew a second half (T72/T73):
 *  what is refused, what the merge does, and what happens after it are three things to read, not one (R8).
 *
 *  `auto` is a disposition merge, which runs unattended (M16 16.4): every card here becomes a refusal instead,
 *  because a card raised where nobody is looking holds this checkout's lock until the last client leaves. */
const clearedToMerge = async (deps: MergeDeps, repo: string, row: Work & { readonly branch: string }, how: { readonly auto?: boolean; readonly into: string | null; readonly reviews: readonly CarriedReview[] }): Promise<Result<{ readonly onto: string; readonly cleared: Cleared }, string>> => {
  const wait = mergeHeld(deps.store, row, { ...how, ...(deps.reviewing === undefined ? {} : { reviewing: deps.reviewing }) });
  if (wait !== null) return err(wait);
  const asker = how.auto === true ? undefined : deps.asker;
  // **What the review found is said before anything else is asked** (T57 row 4). A developer who answers
  // "leave it" should not first have been asked about their checkout, and a merge that lands over standing
  // `must-fix` is the defect this row exists to stop.
  const standing = await askCarried(how.reviews, asker, { auto: how.auto === true, weighed: (id) => id === row.id || taskIn(deps.store, id)?.goalId === row.id });
  if (!standing.ok) return standing;
  const onto = await mergeTarget(repo, row, how.into);
  if (!onto.ok) return onto;
  // Asked *after* the branch is known and before anything is written: a rule about `main` needs to know the
  // merge is into `main`, and the answer must arrive while nothing has happened yet.
  const allowed = await mayBriefy(unattendedIf(deps, how), 'merge', `${row.branch} into ${onto.value}`);
  if (!allowed.ok) return err(allowed.error);
  // **Hooks the branch changed wait for you on every dial** (the owner, 2026-09-25): the one card the unattended
  // merge still raises, so it is asked on the asker there is, not on `asker`.
  const hooks = await clearHooks({ asker: deps.asker, id: row.id, label: label(row), paths: await hookPathsIn(git, repo, row.branch) });
  if (!hooks.ok) return hooks;
  // Landing past your checkout (task row 93, `merge-into.ts`) leaves it as it is: nothing in it to clear.
  if (how.into !== null) return ok({ onto: onto.value, cleared: NOTHING_CLEARED });
  // **A dirty checkout is a question, not a refusal** (pass 4 §1). It used to answer with a sentence naming
  // two commands you then had to type, and the merge you had asked for was gone; the card offers commit,
  // stash or cancel with the consequence under each, and carries this merge on with the answer.
  const cleared = await clearForMerge({ asker, status: () => checkout(repo, { to: '/merge', needs: 'any' }), touched: () => writtenBy(repo, row.branch), label: label(row), onto: onto.value, commit: (message, keep) => commitCheckout(repo, message, keep), stash: () => stashCheckout(git, repo, label(row)) });
  return cleared.ok ? ok({ onto: onto.value, cleared: cleared.value }) : err(cleared.error);
};

/** The paths a merge of `branch` writes in your checkout: what it changed since it left `HEAD`, a rename as both of its
 *  paths. */
const writtenBy = async (repo: string, branch: string): Promise<Result<readonly string[], string>> => {
  const changed = await git(repo, ['diff', '--name-only', '--no-renames', `HEAD...${branch}`]);
  return changed.ok ? ok(changed.value.split('\n').filter((l) => l !== '')) : changed;
};

/** `reviewing` is the review loop's (`review.ts`): absent — a test, an eval — nothing is ever in flight. */
type MergeDeps = OwnDeps & { readonly reviewing?: (taskId: string) => boolean };

/** A take's notes, and what the owner's /merge says of a review still running on the work (`merge-wait.ts reviewingNote`). */
const mergeNote = (deps: MergeDeps, id: string, by: MergeBy): string => [by.note ?? '', by.auto === true ? '' : reviewingNote(deps.store, id, deps.reviewing)].filter((n) => n !== '').join(' · ');
export const mergeTask = (deps: MergeDeps & { readonly bus: EventBus }, repo: string, id: string, by: MergeBy = {}): Promise<Result<string, string>> =>
  whileMerging(id, () => oneAtATime(repo, () => withBranch(deps.store, id, (row) => pushedAgain(deps, repo, row) ?? withRecoveredCheckout(git, repo, label(row), async () => {
    const onWord = (reply: Result<string, string>): Result<string, string> => reply.ok ? ok(`${ownerMergeWord(row, by)}${reply.value}`) : reply;
    // **Where it lands is the work's own** (task row 123, `lands-on.ts`): the branch kept when it opened — your rule's, else
    // the one your checkout was on — never the one your checkout happens to stand on now. Off your checkout's branch it
    // lands without your checkout moving (`merge-into.ts`, task row 93) — a full-auto merge included.
    const landing = await landingOf({ store: deps.store, repo }, row);
    if (!landing.ok) return landing;
    const into = await pastCheckout(repo, landing.value);
    // Already in with commits of its own: it landed outside Briefy, and is merged — never offered again (task row 102).
    const outside = await landedOutside(deps, repo, { ...row, vouched: ownerMergeWord(row, by) !== '' }, landing.value); if (!outside.ok) return err(outside.error.message);
    if (outside.value) return ok(`${label(row)} is already in ${landing.value}: it landed outside Briefy, so it is marked merged now`);
    // **The merge queue** (root-fix step 1, `merge-queue.ts`): with the repo's queue on, main moves only to a commit the
    // whole suite passed. Work the queue holds is landed or sent back by it, and never queued twice.
    const queue = await queueFor({ ...deps, git }, repo, row, landing.value);
    if (queue.waiting !== null) return onWord(await fromQueue({ ...deps, git }, repo, { row, label: label(row), branch: row.branch, ref: queueRef(row), sha: queue.waiting, onto: landing.value }, async (files, sha) => { const tip = await tipOf(repo, row.branch); const landed = await landedRow(deps, repo, row, { files, auto: false, sha, into: landing.value }); if (landed.ok) await saveFinal(deps, repo, row, { tip }); return landed; }));
    // What the last read compares with the merge's start: the reviews, the branch's tip and — automatic — the dial (`by.dial`).
    const reviews = { before: await clearCarried(deps, repo, row), now: () => clearCarried(deps, repo, row), tip: { began: await tipOf(repo, row.branch), now: () => tipOf(repo, row.branch) } };
    const still = stillClear(deps.store, { id: row.id, label: label(row) }, { ...reviews, ...by }, deps.reviewing);
    const clear = await clearedToMerge(deps, repo, row, { ...by, into, reviews: reviews.before });
    if (!clear.ok) return clear;
    const { onto, cleared } = clear.value;
    const host = await hostBeforeQueue({ ...deps, git }, repo, row, { base: () => baseOf(repo, row), still, reviews: reviews.now });
    if (!host.ok) {
      return err(`${host.error}${said(await putAsideBack(git, repo, cleared.stash))}`);
    }
    // Queued work is tried on the newest main: your checkout follows origin's, fast-forward only.
    const behind = await caughtUp(git, repo, { onto: landing.value, queued: queue.ref !== null });
    // Cleared, and only then: **how it lands is the repo's own choice, then yours** (§5, `merge-way.ts wayFor`) — a task
    // squashes, a goal keeps `--no-ff` — and the paths it landed come back with it, with the commit and the repo's own
    // gate on the merged tree (T72), run on a trial of the merge before the branch moves (S121): a red check, or a blocker
    // filed meanwhile (`still`), leaves the branch where it was and the row `done`, the state a second `/merge` needs.
    const landed = await landWhere({ store: deps.store, gits: { repo: git, checkout: inCheckout }, repo, into, still, queue: queue.ref, message: await messageFor((args) => git(repo, args), row, landing.value) }, { ...row, label: label(row), brief: evidenceBriefOf(deps.store, row) });
    // What the card set aside goes back as soon as the merge is over, landed or not (S20): nothing touched your checkout
    // before the fast-forward, so it goes back on whatever the merge left.
    const back = await putAsideBack(git, repo, cleared.stash);
    if (!landed.ok) return err(`${await refusedLanding(deps, { repo, onto }, row, landed.error)}${said(back)}`);
    const note = mergeNote(deps, row.id, by);
    const was = { onto, into: landing.value, auto: by.auto === true, ...(note === '' ? {} : { note }), said: [cleared.said, host.value, back], landed: landed.value, tip: reviews.tip.began };
    if (queue.ref !== null) return onWord(await queuedSaid(deps, repo, row, { ...was, ref: queue.ref, said: [behind, ...was.said] }));
    return onWord(await mergedSaid(deps, repo, row, was));
  }))));

/** A landing once it is in, by the merge itself or queued, and what its line ends on. */
type Was = { readonly onto: string; readonly into: string; readonly auto: boolean; readonly note?: string; readonly said: readonly string[]; readonly landed: Landed2; /** The branch's tip the merge took: the version whose completion is kept as final. */ readonly tip: string };
type MergedDeps = MergeDeps & { readonly bus: EventBus };
type Landing = Work & { readonly branch: string };

/** **The worker's declaration** (`declared-ratchet.ts`): a version kept out is kept in git and offered on a card nothing
 *  waits for. */
const offerTheirs = async (deps: MergedDeps, repo: string, row: Work, landed: Landed2): Promise<void> => {
  if (landed.theirs !== '') await offerDeclared({ git, repo, asker: deps.asker, bus: deps.bus }, row.id, landed.theirs);
};

/** **The row merged**, by the merge itself or by the queue: marked, a goal's tasks with it (`goal-tasks.ts`) — or they read
 *  `done` for good — and its checkout given back, which has no reader left now (A14). A failure there is not a failed
 *  merge: the sweep at the next boot picks it up. Then the branch leaves your list (task row 107). */
const landedRow = async (deps: { readonly store: Store; readonly bus: EventBus }, repo: string, row: Landing, o: Parameters<typeof markMerged>[2]): Promise<Result<void, string>> => {
  const saved = await reconcileMerged(deps, repo, row, o);
  if (!rowSaved(deps.bus, row.id, saved)) return err(saved.error.message);
  await setAsideMerged(git, repo, row, { reclaimed: await reclaim(deps.store, repo, row), sha: o.sha }); return ok(undefined);
};

/** Queued (`merge-queue.ts`): the commit kept on the row, and the line says where it waits. */
const queuedSaid = async (deps: MergedDeps, repo: string, row: Landing, was: Was & { readonly ref: string }): Promise<Result<string, string>> => {
  markQueued(deps, row, { sha: was.landed.sha, ref: was.ref });
  await offerTheirs(deps, repo, row, was.landed);
  return ok(`${label(row)} (${row.branch}) waits in the merge queue as ${was.ref}: main moves to it once the whole suite passes with it, and it is merged then${said(was.note ?? '')}${was.said.map((part) => said(part)).join('')}${said(was.landed.line)}`);
};

const mergedSaid = async (deps: MergedDeps, repo: string, row: Landing, was: Was): Promise<Result<string, string>> => {
  const { landed } = was; const saved = await landedRow(deps, repo, row, { files: landed.files, auto: was.auto, sha: landed.sha, into: was.into, gated: landed.gated, ...(was.note === undefined ? {} : { note: was.note }) }); if (!saved.ok) return saved;
  // **The files its checks kept, into your project's Exports/** (`kept-saved.ts`), still inside the merge's lock: the line
  // ends on where they went, or why not, and the merge stands either way.
  const exported = await saveFinal(deps, repo, row, { tip: was.tip });
  // **And out, where a rule says so** (T73). A push that does not happen says nothing; one that fails says so
  // on the end of the merge's own line, because the merge itself did land and the row is right either way. What it
  // pushes is the commit this merge's gate passed, its record handed over here and from nowhere else (S4).
  const pushed = await pushLanded(deps, git, repo, { onto: was.onto, gated: landed.gated });
  // **The worker's declaration**: a tightening is named on this line — and, on full-auto, where the room draws it.
  const declared = declaredLine(landed.moved);
  await offerTheirs(deps, repo, row, landed);
  if (was.auto && declared !== '') deps.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: declared });
  return ok(`merged ${label(row)} (${row.branch}) into ${was.onto}${landedLine(landed.files)}${was.said.map((part) => said(part)).join('')}${said(landed.line)}${said(pushed.ok ? pushed.value : pushed.error)}${said(declared)}${said(droppedLine(landed))}${said(landed.omitted)}${said(exported)}`);
};

/** One read of your checkout, for everything that has to know about it (R7): an undo needs it clean, a commit
 *  needs it not to be, and the merge card needs only to know (`any`) — it asks rather than refuses.
 *  What comes back either way is the paths that changed. */
const checkout = async (repo: string, want: { readonly to: string; readonly needs: 'clean' | 'changes' | 'any' }): Promise<Result<readonly string[], string>> => {
  const dirty = await git(repo, ['status', '--porcelain']);
  if (!dirty.ok) return dirty;
  // Never trimmed at the front: porcelain's first column is a space for a change not staged (` M MINE.md`), and the
  // card reads each path from the fourth character on.
  const paths = dirty.value.split('\n').filter((l) => l !== '');
  // The merge has a card of its own (`merge-card.ts`); the undo, the only other caller, has git.
  if (want.needs === 'clean' && paths.length > 0) return err(`your checkout has uncommitted changes, and ${want.to} needs a clean one — commit them or set them aside first`);
  return want.needs === 'changes' && paths.length === 0 ? err(`nothing to ${want.to} — your checkout is clean`) : ok(paths);
};

/** The card's commit (`clearForMerge`), one of two ways to clear your checkout with `merge-stash.ts stashCheckout`: all
 *  but `keep`, untracked paths the merge does not write, which stay where they are. */
const commitCheckout = async (repo: string, message: string, keep: readonly string[]): Promise<Result<string, string>> => {
  const paths = await checkout(repo, { to: 'commit', needs: 'changes' });
  if (!paths.ok) return paths;
  const added = await git(repo, ['add', '-A', '--', '.', ...keep.map((p) => `:(exclude,literal)${p}`)]);
  if (!added.ok) return added;
  const committed = await git(repo, ['commit', '-m', message]);
  return committed.ok ? ok(`committed ${String(paths.value.length - keep.length)} changed paths`) : err(committed.error);
};

/** A merge undone: the row `done` again, and mergeable — its branch back where it was set aside (task row 107). */
const undone = async (deps: { readonly store: Store; readonly bus: EventBus }, repo: string, row: Work & { readonly branch: string; readonly named?: string }): Promise<Result<string, string>> => {
  // The commit is off the row with the merge: a `done` row that still names one waits in the merge queue (`row-wait.ts`).
  const saved = restoreTaskCompletion(deps, row.id, repo); if (!rowSaved(deps.bus, row.id, saved)) return err(`the revert commit was made, but could not save the undone state of ${label(row)}: ${saved.error.message}`);
  if (row.named !== undefined) await putBack(git, repo, { id: row.id, branch: row.named });
  const taken = creditUndone(deps.store, deps.bus, row.id, { repo, now: Date.now() });
  return ok(`undid the merge of ${label(row)} with a revert commit${tookBack(taken)}`);
};

/** Why a merge cannot be undone here: nothing merged — or **it landed elsewhere** (task row 123): a revert in your checkout
 *  lands on the branch you stand on, which may not be the one the work went into, and git finds nothing of it there.
 *  Completion evidence is checked before Git can change the checkout. */
const cannotUndo = async (store: Store, repo: string, row: Work & { readonly named?: string }): Promise<Result<void, Error>> => {
  if (row.state !== 'merged') return err(new Error(`${label(row)} is ${row.state}, not merged — there is no merge to undo`));
  // Its final may still be copying: an undo now would leave its record saying final (the review of round 2).
  if (stillMerging(row.id)) return err(new Error(`${label(row)}’s merge is still finishing — press ^Z again once its line is in`));
  // Its name another task's branch now (`heldNames`): undone and `done` again, it would be read as that task's work.
  if (row.named !== undefined && (await git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${row.named}`])).ok) return err(new Error(`${label(row)} is not undone: a branch named ${row.named} is in your list again, so its branch cannot be put back — revert ${row.landed ?? 'its merge'} by hand`));
  const landing = row.landsOn ?? '';
  const here = landing === '' ? landing : await checkoutBranch(repo);
  return here === landing ? checkTaskReversal(store, row.id, repo) : err(new Error(`${label(row)} landed on ${landing}, and your checkout is on ${here === '' ? 'no branch' : here} — \`git switch ${landing}\`, then undo it again`));
};

/** The inverse of a merge (§12 phase 4): a revert commit on top, never a rewrite. `-m 1` keeps the first parent,
 *  which is your branch — the merge is undone, the history is not edited, and a push already made still holds. */
export const revertMerge = (deps: { readonly store: Store; readonly bus: EventBus }, repo: string, id: string): Promise<Result<string, string>> =>
  withBranch(deps.store, id, async (row) => {
    const allowed = await cannotUndo(deps.store, repo, row);
    if (!allowed.ok) return err(allowed.error.message);
    const clean = await checkout(repo, { to: 'undo', needs: 'clean' });
    if (!clean.ok) return clean;
    // Whatever landed it, merge commit or not: a squash lands one ordinary commit, so `--merges` found nothing and
    // `^Z` answered "no merge commit … any more" for every task merged the way a task is now merged by default
    // (§5). The parents say which it was, and `-m 1` is only meaningful for the one that has two.
    //
    // **The row's own sha first** (T72). The search below finds the *newest* commit whose message contains
    // `Merge task #4`, which is the right commit only until something else on this branch says those words —
    // a second merge of the same label, an amend, a developer's own message. The merge wrote down which commit
    // it made; a row merged before the column existed still falls back to the search rather than losing its undo.
    const merge = row.landed === null || row.landed === '' ? await git(repo, ['log', '-1', '--format=%H %P', `--grep=Merge ${label(row)}`]) : await git(repo, ['log', '-1', '--format=%H %P', row.landed]);
    if (!merge.ok || merge.value.trim() === '') return err(`nothing that landed ${label(row)} is on this branch any more`);
    const [landed = '', ...parents] = merge.value.trim().split(/\s+/u);
    const reverted = await git(repo, ['revert', '--no-edit', ...(parents.length > 1 ? ['-m', '1'] : []), landed]);
    if (!reverted.ok) {
      await git(repo, ['revert', '--abort']);
      return err(`the revert did not apply and was aborted: ${reverted.error}`);
    }
    return undone(deps, repo, row);
  });

/** Remove the kept worktree; the branch stays. Not routed through `withWork`, because "there is no checkout"
 *  is the one case this command must answer rather than refuse: a merged task gives its checkout back on the
 *  merge itself now (A14), so by the time anyone types `/drop` there is often nothing left to remove. That is
 *  the state `/drop` asks for, so it reports it as done instead of "has no work yet". */
/** Only a merged task can honestly be said to have been reclaimed; anything else simply never had a checkout —
 *  it failed before one was made, or `/drop` already ran. Saying "reclaimed when its work landed" for those
 *  asserts a history that did not happen (R20 review). */
const nothingToDrop = (row: Work, branch: string): string =>
  row.state === 'merged' ? `${label(row)} has no checkout to drop — it was reclaimed when its work landed${branch}` : `${label(row)} has no checkout to drop${branch}`;

const dropCheckout = async (store: Store, id: string): Promise<Result<string, string>> => {
  const found = rowOf(store, id);
  if (!found.ok) return found;
  const row = found.value;
  // Dropping a running goal's checkout would silently switch its integration off (R20 review).
  if (!TERMINAL.has(row.state)) return err(`${label(row)} is ${row.state}; /drop removes the checkout of finished work only`);
  const branch = row.branch === null || row.branch === '' ? '' : `; branch ${row.branch} stays`;
  const worktree = row.worktree;
  if (worktree === null || worktree === '') return ok(nothingToDrop(row, branch));
  // Through the same reclaim `/merge` uses (R7), for the two things it already knows: run git from the repo, and
  // treat a directory that is gone as reclaimed. Removing it from the directory itself meant a checkout deleted
  // by hand answered with a raw `git -C … fatal: cannot change to …`, and the row went on pointing at the
  // missing path afterwards — the very state `/drop` is typed to clear (2026-09-05, R17).
  const already = !existsSync(worktree);
  const reclaimed = await reclaim(store, row.repo, row);
  if (reclaimed === 'kept') return err(`kept the checkout of ${label(row)} — ${worktree} holds uncommitted work; commit it or discard it there, then /drop again${branch}`);
  if (reclaimed === 'refused') return err(`could not remove the checkout of ${label(row)} — ${worktree} is still there; remove it yourself${branch}`);
  return ok(already ? `${label(row)} had no checkout left on disk; the row has stopped pointing at ${worktree}${branch}` : `dropped the worktree of ${label(row)}${branch}`);
};

/** `/drop`: the checkout back, and — for work that never landed — the decisions its worker taught (`forget-task.ts`). */
export const dropTask = async (d: { readonly store: Store; readonly bus: EventBus }, id: string): Promise<Result<string, string>> => {
  const dropped = await dropCheckout(d.store, id);
  const row = rowOf(d.store, id);
  if (!dropped.ok || !row.ok || row.value.kind !== 'task' || row.value.state === 'merged') return dropped;
  const { forgot, back } = forgetTaught(d, id);
  if (forgot === 0) return dropped;
  const restored = putBackLine(back);
  return ok(`${dropped.value} · forgot the ${forgot === 1 ? 'decision' : `${String(forgot)} decisions`} it taught${restored === '' ? '' : ` · ${restored}`}`);
};

/** The full report, schema-shaped, as the worker (or the goal) returned it. */
/** A report is a schema, and a schema is not a thing to read. `/report` used to print the JSON verbatim, which
 *  is complaint 7 arriving through a different door (R27 session): the same wall of braces, just asked for on
 *  purpose. It is rendered here, where the shape is known, and the raw text stays in the store for any other client
 *  and the ledger. */
export const reportOf = (store: Store, id: string): Result<string, string> => {
  const row = rowOf(store, id);
  if (!row.ok) return row;
  const raw = row.value.report;
  if (raw === null || raw === '') return err(`${label(row.value)} has no report yet`);
  const report = parseWorkerOutput(raw);
  return ok(report?.kind === 'report' ? reportText(store, { id, label: label(row.value), review: row.value.review }, report, { tests: testsOf(store, id), reviewed: findingsOf(store, id), usage: [...taskUsageLines(taskUsage(store, id)), ...requestLines(store, row.value)], time: row.value.kind === 'task' ? timeLines(timeOf(store, id)) : [] }) : raw);
};

export const openTask = (store: Store, id: string): Promise<Result<string, string>> => {
  const row = rowOf(store, id);
  if (!row.ok) return Promise.resolve(row);
  if (row.value.worktree === '') return Promise.resolve(err(`${label(row.value)} has no checkout any more (dropped); branch ${row.value.branch ?? '?'} stays`));
  return withWork(store, id, (work) => Promise.resolve(ok(`${work.worktree} (branch ${work.branch})`)));
};
