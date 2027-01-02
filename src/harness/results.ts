import { carriedParts, checkReversal, goalUndone } from '../memory/reversal.js';
// The results loop (pain 9, R26): a finished task's work lives on its branch in a kept worktree; the developer
// sees the diff, merges it into the checkout (never onto a dirty tree), opens a PR, or drops it. Git and the
// board only — no model in this file.
import { err, ok, valueOr, type Result } from '../core/result.js'; import { BUFFER_BYTES, git, saidBy } from '../core/git-output.js';
import { parseWorkerOutput } from '../workers/report.js';
import type { EventBus } from '../core/events.js';
import { goalIn, taskIn, type Origin, type Store } from '../memory/store.js';
import { originLine } from '../memory/origin-text.js';
import { existsSync } from 'node:fs';
import { droppedLine, messageFor } from './merge-way.js';
import { landedLine, said } from './merge-after.js';
import { landedFrom, landWhere, type Landed2 } from './merge-into.js'; import { submodulesIn, submodulesSaid } from '../core/submodules.js';
import { caughtUp, evidenceBriefOf, fromQueue, markQueued, queueFor, queueRef } from './merge-queue.js';
import { landingOf, pastCheckout } from './lands-on.js';
import { laterFork } from './diff-base.js';
import { plural } from '../core/words.js';
import { shortHash } from './identity.js';
import { leftSaid } from '../core/changes.js'; import { removeWorktree, uncommittedFiles, uncommittedWork, type Worktree } from '../workers/worktree.js'; import { toTask, type Said } from '../workers/ignored-aside.js'; import type { Pool } from '../workers/pool.js'; import { keepInstalls } from '../workers/scratch.js';
import { rulesEditedIn } from '../workers/rules-files.js';
import { notCleanSaid } from '../workers/unfinished.js';
import { advanceBranch, reverted, type Reverted } from '../workers/head.js';
import { daemonGit } from '../workers/daemon-git.js';
import { oneAtATime } from '../core/serialize.js';
import { isGoalRef } from '../core/goal.js';
import { mayBriefy, unattendedIf, type OwnDeps } from './own-delivery.js';
import { findingsOf } from './findings.js';
import { clearForMerge, clearHooks, NOTHING_CLEARED, type Cleared } from './merge-card.js';
import { putAsideBack, stashCheckout, withRecoveredCheckout } from './merge-stash.js';
import { hookPathsIn } from './hook-paths.js';
import { askedChecks, keptAt, keptLine, noCleared } from '../core/declared-keep.js'; import { landedNothing } from '../memory/landings.js'; import { DECLARATION } from '../core/prefer.js'; import { refusedSaid } from '../core/sentences.js';
import { offerDeclared } from './declared-offer.js';
import { taskUsage } from './spend.js';
import { taskUsageLines } from './spend-usage.js';
import { requestLines } from './request-spend.js';
import { timeLines, timeOf } from './task-time.js';
import { askCarried, carriedReviewHolds, mergeHeld, ownerMergeWord, reviewingNote, stillClear, type CarriedReview, type MergeBy } from './merge-wait.js';
import { label, landedOutside, markMerged, reconcileMerged, stillMerging, whileMerging, git as viaDaemon } from './landed.js';
import { checkoutBranch, tipOf } from '../workers/branch-history.js';
import { refusedLanding } from './land-fix.js';
import { nameTaken, readThrough, setAsideMerged } from './set-aside.js';
import type { RowReview } from '../core/board-row.js';
import { rowSaved } from './task-row.js'; import { restoreReversal } from './goal-tasks.js'; import { afterCut, begun, ended, standingOn, throughMove, unkeptSaid } from '../workers/moving.js'; import { stepped } from '../core/short-steps.js'; import { afterUndo, finishMoves } from './finish-moves.js'; import { creditedBack } from '../memory/undo-credit.js'; import { CUT_OFF, unlessCut, type Off } from '../core/cut-off.js';
import { saveFinal } from './kept-saved.js';
import { commitsSeparate } from '../memory/task-filing.js';
import { exportsWritten } from './exports-guard.js';
import { reportText } from './report-text.js';
import { landingTitleOf } from '../ui/work-title.js';
import { recentSubjects, styleOf, typedAs } from '../workers/subject-style.js';

export const DIFF_MAX_CHARS = 60_000;
export const STAT_LINES = 12;

/** A task and a goal are the same thing to this file: work on a branch, in a checkout, with a report (A2). */
type Row = { readonly id: string; readonly state: string; readonly brief: string; readonly summary: string; readonly worktree: string | null; readonly branch: string | null; readonly report: string | null; readonly base: string | null; readonly repo: string | null; /** The commit that landed this row, where one has (T72). */ readonly landed: string | null; readonly origin?: Origin };
export type Work = Row & { readonly kind: 'task' | 'goal'; readonly goalId?: string | null; readonly review?: RowReview; /** The branch a task lands on (task row 123, `lands-on.ts`); absent for a goal, null on an older row. */ readonly landsOn?: string | null };

export { git, label };

/** git in a task's **checkout**, not the developer's repo: the worker's directory, so its git is the pinned one and
 *  runs no program the checkout names (§1.51, `daemonGit`) — said in the same words as `git`. `input` goes to git's
 *  stdin: a patch is never written to a temporary file that could outlive a crash. */
export const inCheckout = async (cwd: string, args: readonly string[], input?: string): Promise<Result<string, string>> => {
  const r = await daemonGit(cwd, args, { raw: true, maxBuffer: BUFFER_BYTES, ...(input === undefined ? {} : { input }) });
  return r.ok ? ok(r.value) : err(saidBy(r.error));
};

const goalOf = (store: Store, id: string): Result<Work, string> => {
  const g = goalIn(store, id);
  return g ? ok({ ...g, kind: 'goal', brief: g.line }) : err(`no goal ${id}`);
};

export const rowOf = (store: Store, id: string): Result<Work, string> => {
  if (isGoalRef(id)) return goalOf(store, id);
  const row = taskIn(store, id);
  return row ? ok({ ...row, kind: 'task', goalId: row.goalId }) : err(`no task #${id}`);
};

/** The row read now, handed on; a missing one is said. */
export const withRow = async <T>(store: Store, id: string, then: (row: Work) => Promise<Result<T, string>>): Promise<Result<T, string>> => { const row = rowOf(store, id); return row.ok ? then(row.value) : row; };

/** For everything that acts on the *branch*: the diff, the PR, the undo. None of them need a checkout, and
 *  since a merged task gives its checkout back (A14) demanding one turned `/diff`, `/pr` and `^Z` into "has no
 *  work yet" the moment the work actually landed — `revertMerge` only runs on `merged`, so it had become
 *  unreachable in every case it exists for (R20 review). The branch is the work; the checkout was a place to do
 *  it. */
export type Branched = Work & { readonly branch: string; readonly named?: string };
export const withBranch = <T = string>(store: Store, id: string, then: (row: Branched) => Promise<Result<T, string>>): Promise<Result<T, string>> => withRow(store, id, async (row) => {
  const { branch } = row;
  if (branch === null || branch === '') return err(`${label(row)} has no work yet`);
  // A merged task's branch may be set aside, out of your branch list: its work is read through Briefy's ref, and named by
  // the branch it was (task row 107).
  return then({ ...row, ...(await readThrough(git, { ...row, branch })) });
});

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

/** The files a checkout that still exists holds and its branch does not: none where there is no checkout to ask (a
 *  merged task's has been reclaimed). */
export const uncommittedIn = async (worktree: string | null): Promise<readonly string[]> =>
  (worktree ?? '') === '' ? [] : uncommittedFiles(worktree ?? '').then((left) => (left.ok ? left.value : []));

/** The range a task's change is read over, with its branch advanced to the worker's last commit first. */
export const rangeOf = async (repo: string, row: Work & { readonly branch: string }): Promise<string> => {
  // A running task's worker commits on a detached HEAD, so its branch is only as current as its last move. A hunk taken back
  // is taken from this diff and applied to the checkout (`rejectHunk`), which must hold the same commits.
  // The name is taken to its commit once and the read goes by that: a room renames its branch at its first prompt, and a
  // name read a second time may be gone. Where it is gone, HEAD is the work (`head.ts advanceBranch`).
  const at = row.worktree !== null && row.worktree !== '' ? await advanceBranch({ path: row.worktree, branch: row.branch, repo }) : null;
  const head = at?.ok === true && at.value !== '' ? at.value : row.branch;
  // Through the repo at the branch: the diff of finished work still answers once its checkout is given back.
  return `${await baseOf(repo, { ...row, branch: head })}..${head}`;
};

/** A spent checkout given back (1,481 directories for 22 tasks once built up); the branch stays — it is the work.
 *  **Only committed work is on the branch, so only a clean checkout goes**: one holding uncommitted
 *  work is `kept`, the row still pointing at it, whatever the row's state — that space is the user's to give back. */
export type Reclaimed = 'gone' | 'kept' | 'refused';

/** The checkout still holds the worker's own uncommitted work — the one reading the verifier asks too — or a rules
 *  file it edited, which the verifier rightly never asks about (committing one would commit Briefy's body). */
const holdsWork = async (path: string): Promise<boolean> => {
  const work = await uncommittedWork(path);
  return (work.ok && work.value !== '') || (await rulesEditedIn(path)).length > 0;
};

/** A clean checkout handed to `recycle` (the warm pool's, `pool.ts`) and taken becomes the next warm slot instead of
 *  being removed: the next task starts with no new checkout. Either way its task's ignored files go aside (`ignored-aside.ts`). */
const giveBack = async (store: Store, repo: string | null, row: { readonly id: string; readonly kind: Work['kind']; readonly worktree: string | null; readonly branch?: string | null; readonly uncommitted?: 'discard' }, to: { readonly recycle?: Pool['recycle'] | undefined; readonly said: Said }): Promise<Reclaimed> => {
  if (row.worktree === null || row.worktree === '') return 'refused';
  // The branch travels with the path, because `removeWorktree` advances it before it spends the checkout and a
  // blank here would silently skip that (1.40): after this the branch is the only record of the work there is.
  // Run git from the repo, not from the directory being removed: a checkout already gone from disk made
  // `git -C <path>` fail, so the row kept its stale path and every boot retried it forever (R20 review).
  const w: Worktree = { path: row.worktree, branch: row.branch ?? '', repo: repo ?? '', base: '' };
  if (await recycled(w, to.recycle, to.said)) return cleared(store, row);
  const gone = await removeWorktree(w, { uncommitted: row.uncommitted ?? 'keep', said: to.said });
  // A directory git no longer lists is already reclaimed; the row must stop pointing at it either way. One
  // reading of that, not two: "git could not remove it **and** it is still there" is the only failure.
  if (!gone.ok && existsSync(row.worktree)) return (await holdsWork(row.worktree)) ? 'kept' : 'refused';
  return cleared(store, row);
};

/** **One removal of a checkout at a time.** A merge gives its checkout back and the sweep that merge starts does too: the
 *  second read the folder half removed, took the missing files for uncommitted work, and asked to keep or delete it. It
 *  also takes its turn behind Briefy's own work there (`carry.ts carryTo`, `integrate.ts landBranch`, `merge-way.ts
 *  replayed`); `still` is asked then. */
const leaving = new Map<string, Promise<Reclaimed>>();
export const reclaim = async (store: Store, repo: string | null, row: Parameters<typeof giveBack>[2], to: { readonly recycle?: Pool['recycle']; readonly bus: Pick<EventBus, 'emit'> | undefined; readonly still?: () => boolean }): Promise<Reclaimed> => {
  const path = row.worktree ?? '';
  for (let going = leaving.get(path); going !== undefined; going = leaving.get(path)) {
    if ((await going.catch(() => 'refused')) === 'gone') return 'gone';
  }
  const mine = oneAtATime(path, async () => (to.still?.() === false ? 'refused' as const : giveBack(store, repo, row, { recycle: to.recycle, said: toTask(to.bus, row.id) }))).finally(() => leaving.delete(path));
  leaving.set(path, mine);
  return mine;
};

/** A clean checkout still on disk, taken by `recycle` as a warm slot. */
const recycled = async (w: Worktree, recycle: Pool['recycle'], said: Said): Promise<boolean> =>
  recycle !== undefined && w.repo !== '' && existsSync(w.path) && !(await holdsWork(w.path)) && (await recycle(w, said));

/** The row stops pointing at a checkout it no longer has, and what its builds installed goes by its id from here. */
const cleared = (store: Store, row: { readonly id: string; readonly kind: Work['kind']; readonly worktree: string | null }): Reclaimed => {
  keepInstalls(row);
  const saved = row.kind === 'goal' ? store.updateGoal(row.id, { worktree: '' }) : store.updateTask(row.id, { worktree: '' });
  if (!saved.ok) throw saved.error;
  return 'gone';
};

/** Which branch the merge would land on, and whether it would land anything — both asked before `git merge`, because
 *  git answers exit 0 to either. A branch already in HEAD's history (merged by hand, merged and reverted, a review that
 *  committed nothing) makes `git merge --no-ff` print "Already up to date." and commit nothing, which was once recorded
 *  as a merge; on a detached HEAD the merge commit lands on no branch. `symbolic-ref` fails only where HEAD is detached. */
const mergeTarget = async (repo: string, row: Work & { readonly branch: string }, into: string | null): Promise<Result<string, string>> => {
  const onto = into === null ? await git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']) : ok(into);
  if (!onto.ok) return err(`your checkout is on no branch — a merge here would land on nothing you can get back to; \`git switch <branch>\`, then /merge ${row.id}`);
  const already = await git(repo, ['merge-base', '--is-ancestor', row.branch, onto.value.trim()]);
  // Work no commit has is all there is of it: a drop is never the next step over it.
  const left = already.ok ? leftSaid(await uncommittedIn(row.worktree)) : '';
  if (already.ok) return err(`nothing to merge — ${row.branch} is already in ${onto.value.trim()}'s history, so this merge would land no change; ${left === '' ? `/diff ${row.id} reads the branch, /drop ${row.id} throws it away` : `${left} — kept in ${row.worktree ?? ''}; /diff ${row.id} names what is there`}`);
  // **Your Exports/ is never written by a merge** (`kept-saved.ts`): git replaces an ignored file there without a word.
  const exports = await exportsWritten(repo, { branch: row.branch, onto: onto.value.trim() });
  return exports === null ? ok(onto.value.trim()) : err(exports);
};

/** What still stands on every carried task, less reviews settled by the clear newest fix at this exact tip. */
export const clearCarried = (deps: Pick<MergeDeps, 'store'>, repo: string, row: Pick<Work, 'id' | 'kind'> & { readonly branch: string }): Promise<readonly CarriedReview[]> => carriedReviewHolds(deps.store, { id: row.id, label: label(row) }, {
  head: (branch) => git(repo, ['rev-parse', branch]),
  lands: async (fix) => (await git(repo, ['merge-base', '--is-ancestor', fix, row.branch])).ok,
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
  const allowed = mayBriefy(unattendedIf(deps, how), 'merge');
  if (!allowed.ok) return err(allowed.error);
  // **Hooks the branch changed wait for you on every dial**: the one card the unattended merge still raises, so it is
  // asked on the asker there is, not on `asker`.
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

/** A take's notes, and what the user's /merge says of a review still running on the work (`merge-wait.ts reviewingNote`). */
const mergeNote = (deps: MergeDeps, id: string, by: MergeBy): string => [by.note ?? '', by.auto === true ? '' : reviewingNote(deps.store, id, deps.reviewing)].filter((n) => n !== '').join(' · ');
export const mergeTask = (deps: MergeDeps & { readonly bus: EventBus }, repo: string, id: string, by: MergeBy = {}): Promise<Result<string, string>> =>
  // However it ended, the stop no longer waits for it: a move cut by a throw keeps its ref for the next start.
  whileMerging(id, () => oneAtATime(repo, () => by.off?.() === CUT_OFF ? Promise.resolve(err(CUT_OFF)) : afterCut(repo, id, { finish: () => finishMoves(deps, repo, id), merged: () => { const now = rowOf(deps.store, id); return now.ok && now.value.state === 'merged'; }, merge: () => withBranch(deps.store, id, (row) => withRecoveredCheckout(git, repo, label(row), async () => {
    const onWord = (reply: Result<string, string>): Result<string, string> => reply.ok ? ok(`${ownerMergeWord(row, by)}${reply.value}`) : reply;
    // **Where it lands is the work's own** (task row 123, `lands-on.ts`): the branch kept when it opened — your setting's, else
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
    if (queue.waiting !== null) return onWord(await fromQueue({ ...deps, git }, repo, { row, label: label(row), branch: row.branch, ref: queueRef(row), sha: queue.waiting, onto: landing.value }, async (files, sha) => { const tip = await tipOf(repo, row.branch); const landed = await landedRow(deps, repo, row, { files, auto: false, sha, into: landing.value, submodules: await submodulesIn(git, repo, sha, files) }); if (landed.ok) await saveFinal(deps, repo, row, { tip }); return landed; }));
    // What the last read compares with the merge's start: the reviews, the branch's tip and — automatic — the dial (`by.dial`).
    const reviews = { before: await clearCarried(deps, repo, row), now: () => clearCarried(deps, repo, row), tip: { began: await tipOf(repo, row.branch), now: () => tipOf(repo, row.branch) } };
    const clean = stillClear(deps.store, { id: row.id, label: label(row) }, { ...reviews, ...by }, deps.reviewing);
    // Its last read, just before the branch moves (`merge-into.ts gated`): from there a stop waits for the row, and a queued one is the queue's.
    const still: typeof clean = async (sha) => (await clean(sha)) ?? (sha === undefined || queue.ref !== null ? null : begun(repo, { kind: row.kind, id: row.id, what: 'landing', on: landing.value }, sha, row.branch));
    const clear = await clearedToMerge(deps, repo, row, { ...by, into, reviews: reviews.before });
    if (!clear.ok) return clear;
    const { onto, cleared } = clear.value;
    // Queued work is tried on the newest main: your checkout follows origin's, fast-forward only.
    const behind = await caughtUp(git, repo, { onto: landing.value, queued: queue.ref !== null });
    // Cleared, and only then: **how it lands is the repo's own choice, then yours** (§5, `merge-way.ts wayFor`) — a task
    // squashes, a goal keeps `--no-ff` — and the paths it landed come back with it, with the commit and the repo's own
    // gate on the merged tree (T72), run on a trial of the merge before the branch moves (S121): a red check, or a blocker
    // filed meanwhile (`still`), leaves the branch where it was and the row `done`, the state a second `/merge` needs.
    const style = styleOf(await recentSubjects(repo, landing.value));
    const landed = await landWhere({ gits: { repo: git, checkout: inCheckout }, repo, into, still, queue: queue.ref, onRed: (on, checks, tip) => { deps.bus.emit({ type: 'merge.red', taskId: row.id, into: on, checks: [...checks], tip, from: reviews.tip.began }); }, message: await messageFor((args) => git(repo, args), row, landing.value, { title: (commits) => typedAs(landingTitleOf(row.id, deps.store), style, { branch: row.branch, commits }) }) }, { ...row, label: label(row), ...commitsSeparate(deps.store, row.id), brief: evidenceBriefOf(deps.store, row) });
    // What the card set aside goes back as soon as the merge is over, landed or not (S20): nothing touched your checkout
    // before the fast-forward, so it goes back on whatever the merge left.
    const back = await putAsideBack(git, repo, cleared.stash);
    if (!landed.ok) { await ended(repo, { kind: row.kind, id: row.id, what: 'landing', on: landing.value }, { saved: true }); return err(`${await refusedLanding(deps, { repo, onto }, row, landed.error)}${said(back)}`); }
    const note = mergeNote(deps, row.id, by);
    const was = { onto, into: landing.value, auto: by.auto === true, ...(note === '' ? {} : { note }), said: [cleared.said, back, unkeptSaid(repo, row.id)], landed: landed.value, tip: reviews.tip.began };
    if (queue.ref !== null && landed.value.nothing !== true) return onWord(await queuedSaid(deps, repo, row, { ...was, ref: queue.ref, said: [behind, ...was.said] }));
    return onWord(await mergedSaid(deps, repo, row, was));
  })) }))).finally(() => { stepped(repo, id); });

/** A landing once it is in, by the merge itself or queued, and what its line ends on. */
type Was = { readonly onto: string; readonly into: string; readonly auto: boolean; readonly note?: string; readonly said: readonly string[]; readonly landed: Landed2; /** The branch's tip the merge took: the version whose completion is kept as final. */ readonly tip: string };
type MergedDeps = MergeDeps & { readonly bus: EventBus };
type Landing = Work & { readonly branch: string };

/** **The worker's declaration** (`declared-ratchet.ts`): a version kept out is kept in git and offered on a card nothing
 *  waits for. */
const offerTheirs = async (deps: MergedDeps, repo: string, row: Work, landed: Landed2): Promise<string> => {
  if (landed.keep === 'ask') await offerDeclared({ git, repo, asker: deps.asker, bus: deps.bus }, row.id, landed.theirs);
  return landed.keep === 'pending' ? refusedSaid(await git(repo, ['update-ref', keptAt(row.id), landed.theirs]), (why) => `the worker's ${DECLARATION} was not kept to be offered at the next start (${why})`) : '';
};

/** **The row merged**, by the merge itself or by the queue: marked, a goal's tasks with it (`goal-tasks.ts`) — or they read
 *  `done` for good — and its checkout given back, which has no reader left now (A14). A failure there is not a failed
 *  merge: the sweep at the next boot picks it up. Then the branch leaves your list (task row 107). */
const landedRow = async (deps: { readonly store: Store; readonly bus: EventBus }, repo: string, row: Landing, o: Parameters<typeof markMerged>[2]): Promise<Result<string, string>> => {
  const saved = await reconcileMerged(deps, repo, row, o); await ended(repo, { kind: row.kind, id: row.id, what: 'landing', on: o.into }, { saved: saved.ok });
  if (!rowSaved(deps.bus, row.id, saved)) return err(saved.error.message);
  const no = askedChecks(row.origin) ? await noCleared((args) => git(repo, args)) : ''; // A /checks task in: the user's no to checks is over.
  await setAsideMerged(git, repo, row, { reclaimed: await reclaim(deps.store, repo, row, { bus: deps.bus }), sha: o.sha, nothing: o.nothing }); return ok(no);
};

/** Queued (`merge-queue.ts`): the commit kept on the row, and the line says where it waits. */
const queuedSaid = async (deps: MergedDeps, repo: string, row: Landing, was: Was & { readonly ref: string }): Promise<Result<string, string>> => {
  markQueued(deps, row, { sha: was.landed.sha, ref: was.ref });
  const offered = await offerTheirs(deps, repo, row, was.landed);
  return ok(`${label(row)} (${row.branch}) waits in the merge queue as ${was.ref}: main moves to it once the whole suite passes with it, and it is merged then${said(was.note ?? '')}${was.said.map((part) => said(part)).join('')}${said(was.landed.line)}${said(offered)}`);
};

const mergedSaid = async (deps: MergedDeps, repo: string, row: Landing, was: Was): Promise<Result<string, string>> => {
  const { landed } = was, submodules = await submodulesIn(git, repo, landed.sha, landed.files); const saved = await landedRow(deps, repo, row, { files: landed.files, auto: was.auto, sha: landed.sha, into: was.into, gated: landed.gated, submodules, ...(was.note === undefined ? {} : { note: was.note }), ...(landed.nothing === true ? { nothing: true as const } : {}) }); if (!saved.ok) return saved;
  // **The files its checks kept, into your project's Exports/** (`kept-saved.ts`), still inside the merge's lock: the line
  // ends on where they went, or why not, and the merge stands either way.
  const exported = await saveFinal(deps, repo, row, { tip: was.tip });
  // **The worker's declaration**: a tightening is named on this line — and, on full-auto, where the room draws it.
  const declared = `${keptLine(landed.moved, landed.keep, row.id)}${landed.nothing === true ? `; nothing else of ${row.branch} landed, so no commit was made` : ''}`;
  const offered = await offerTheirs(deps, repo, row, landed);
  if (was.auto && declared !== '') deps.bus.emit({ type: 'task.alert', taskId: row.id, kind: 'declared', detail: declared });
  return ok(`merged ${label(row)} (${row.branch}) into ${was.onto}${landedLine(landed.files)}${was.auto ? '' : said(was.note ?? '')}${was.said.map((part) => said(part)).join('')}${said(landed.line)}${said(declared)}${said(offered)}${said(saved.value)}${said(droppedLine(landed))}${said(landed.omitted)}${said(submodulesSaid(submodules))}${said(exported)}`);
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
  if (want.needs === 'clean' && paths.length > 0) return err(await notCleanSaid(repo, want.to));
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
export const undone = async (deps: { readonly store: Store; readonly bus: EventBus }, repo: string, row: Work & { readonly branch: string; readonly named?: string }, was: Omit<Brought, 'commits'> & Reverted & { readonly landed: string }): Promise<Result<string, string>> => {
  // The commit is off the row with the merge: a `done` row that still names one waits in the merge queue (`row-wait.ts`).
  const saved = restoreReversal(deps.store, deps.bus.inject, row, repo); if (!rowSaved(deps.bus, row.id, saved)) return err(`the revert commit was made, but could not save the undone state of ${label(row)}: ${saved.error.message}`);
  // What the work taught settles with the rows, nothing awaited between: a cut after them leaves only git's part (`afterUndo`).
  const taken = creditedBack(deps.store, deps.bus, { repo, ids: row.kind === 'task' ? [row.id] : saved.value }), branch = row.named ?? row.branch;
  const back = await afterUndo(deps.store, repo, row, { ...was, parts: saved.value });
  const one = was.reverts === 1, commits = one ? 'the revert commit' : 'the revert commits', last = shortHash(was.revert);
  const byHand = `. Reverting ${was.revert === '' ? commits : `${one ? '' : `${last}~${String(was.reverts)}..`}${last}, ${commits},`} puts it back`;
  const carried = saved.value.length === 0 ? '' : ` and ${plural(saved.value.length, 'task')} of it with it`;
  return ok(`undid the merge of ${label(row)} with ${was.how}${row.kind === 'goal' ? `${carried}, done again — /merge ${row.id} lands it again` : ''}${taken}${back.ok ? '' : ` — ${branch} could not take the work back, so a merge of it would not land all of it: ${back.error.message.trim()}${byHand}`}`);
};

/** Why a merge cannot be undone here: nothing merged — or **it landed elsewhere** (task row 123): a revert in your checkout
 *  lands on the branch you stand on, which may not be the one the work went into, and git finds nothing of it there.
 *  Completion evidence is checked before Git can change the checkout. */
const cannotUndo = async (store: Store, repo: string, row: Work & { readonly named?: string }): Promise<Result<void, Error>> => {
  if (row.state !== 'merged') return err(new Error(`${label(row)} is ${row.state}, not merged — there is no merge to undo`));
  // Its name another task's branch now (`heldNames`): undone and `done` again, it would be read as that task's work.
  if (row.named !== undefined && (await git(repo, ['show-ref', '--verify', '--quiet', `refs/heads/${row.named}`])).ok) return err(new Error(`${label(row)} is not undone: a branch named ${row.named} is in your list again, so its branch cannot be put back — revert ${row.landed ?? 'its merge'} by hand`));
  const taken = await partTaken(store, repo, row);
  if (taken !== null) return err(new Error(taken));
  const landing = row.landsOn ?? '';
  const here = landing === '' ? landing : await checkoutBranch(repo);
  return here === landing ? reversalChecked(store, repo, row) : err(new Error(`${label(row)} landed on ${landing}, and your checkout is on ${here === '' ? 'no branch' : here} — \`git switch ${landing}\`, then undo it again`));
};

/** A goal's task whose name is another branch now: put back, it would be read as that branch's work, so the goal is not undone. */
const partTaken = async (store: Store, repo: string, row: Work): Promise<string | null> => {
  for (const part of row.kind === 'goal' ? carriedParts(store, row.id) : []) {
    if (await nameTaken(viaDaemon, repo, part)) return `${label(row)} is not undone: a branch named ${part.branch ?? ''} is in your list again, so task #${part.id}'s branch cannot be put back — ${await byHand(repo, row)}`;
  }
  return null;
};
/** The reversal's receipts read before git; a goal's refusal says how it is taken back by hand instead. */
const reversalChecked = async (store: Store, repo: string, row: Work): Promise<Result<void, Error>> => {
  const checked = checkReversal(store, row, repo);
  return checked.ok || row.kind === 'task' ? checked : err(new Error(`${checked.error.message} — ${await byHand(repo, row)}`));
};

/** How a merge Briefy does not take back is taken back by hand: its commit reverted, `-m 1` where it is a merge commit. */
const byHand = async (repo: string, row: Work): Promise<string> => {
  const sha = row.landed ?? '';
  if (sha === '') return 'revert its merge by hand';
  const [, ...parents] = valueOr(await viaDaemon(repo, ['rev-list', '--parents', '-n', '1', sha]), '').trim().split(/\s+/u);
  return `\`git revert ${parents.length > 1 ? '-m 1 ' : ''}${shortHash(sha)}\` takes it back by hand`;
};

export type Brought = { readonly commits: readonly string[]; /** What it landed on. */ readonly onto: string; readonly how: string };
/** What an undo reverts, newest first, and how it says so: a merge commit, a squash's one commit, or every commit a rebase
 *  landed (`merge-into.ts landedFrom`), past any that changed nothing. A rebase with no record of where it began has its
 *  last commit reverted, and that is said. */
export const brought = async (repo: string, row: Work & { readonly branch: string }, landed: string, parents: readonly string[]): Promise<Brought> => {
  const one = { commits: [landed], onto: `${landed}^1`, how: 'a revert commit' };
  if (parents.length > 1) return one;
  const from = await daemonGit(repo, ['rev-parse', '--verify', '--quiet', landedFrom(landed)]);
  const listed = from.ok ? await daemonGit(repo, ['rev-list', `${from.value.trim()}..${landed}`, '--', ':/']) : from;
  const all = listed.ok ? listed.value.split('\n').filter((sha) => sha !== '') : [];
  if (all.length > 0) return { commits: all, onto: from.ok ? from.value.trim() : one.onto, how: all.length === 1 ? one.how : plural(all.length, 'revert commit') };
  // The branch of work a rebase landed ends on the commit that landed; a squash's never does.
  const unknown = !listed.ok && parents[0] !== row.base && (await tipOf(repo, row.branch)) === landed;
  return unknown ? { ...one, how: `a revert commit of ${shortHash(landed)} alone, the last commit its rebase landed: Briefy has no record of where that landing began, so any earlier commit of it is still in` } : one;
};

/** The inverse of a merge (§12 phase 4): a revert commit on top, never a rewrite. `-m 1` keeps the first parent,
 *  which is your branch — the merge is undone, the history is not edited, and a push already made still holds. */
export const revertMerge = (deps: { readonly store: Store; readonly bus: EventBus; /** Why it is not undone, asked as its turn comes and again before the revert. */ readonly off?: Off | undefined }, repo: string, id: string): Promise<Result<string, string>> =>
  // Asked before the turn that merge holds: waited for, it would be undone the moment it is in. Its final may still be
  // copying too: an undo now would leave its record saying final (the review of round 2).
  stillMerging(id) ? withRow(deps.store, id, (row) => Promise.resolve(err(`${label(row)}’s merge is still finishing — press ^Z again once its line is in`))) : oneAtATime(repo, () => unlessCut(deps.off, () => withBranch(deps.store, id, async (row) => {
    if (landedNothing(deps.store, row.id)) return err(`${label(row)}'s merge landed nothing, so there is nothing to undo`);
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
    const { commits, ...was } = await brought(repo, row, landed, parents);
    // One move from the revert to the rows saved: a stop waits for it, and a start finishes one a kill cut (`finish-moves.ts`).
    return throughMove(repo, { kind: row.kind, id: row.id, what: 'undo', on: await standingOn(repo) }, landed, async () => {
      const made = await unlessCut(deps.off, () => reverted(repo, commits, parents.length > 1 ? ['-m', '1'] : []));
      const out = made.ok ? await undone(deps, repo, row, { ...was, ...made.value, landed }) : made;
      return { out, kept: made.ok && !out.ok };
    });
  })));

/** The full report as the worker (or the goal) returned it, rendered here where its shape is known — a schema is not
 *  a thing to read, so never the raw JSON; the raw text stays in the store for any other client and the ledger. */
export const reportOf = (store: Store, id: string): Result<string, string> => {
  const row = rowOf(store, id);
  if (!row.ok) return row;
  const raw = row.value.report;
  if (raw === null || raw === '') return err(`${label(row.value)} has no report yet`);
  const report = parseWorkerOutput(raw), undone = row.value.kind === 'goal' && valueOr(goalUndone(store, id), false) ? `its merge was undone — /merge ${id} lands it again\n\n` : '';
  return ok(undone + (report?.kind === 'report' ? reportText(store, { id, label: label(row.value), review: row.value.review }, report, { reviewed: findingsOf(store, id), usage: [...taskUsageLines(taskUsage(store, id)), ...requestLines(store, row.value)], filed: [originLine(row.value.origin)], time: row.value.kind === 'task' ? timeLines(timeOf(store, id)) : [] }) : raw));
};

export const openTask = (store: Store, id: string): Promise<Result<string, string>> =>
  withWork(store, id, (work) => Promise.resolve(ok(`${work.worktree} (branch ${work.branch})`)));
