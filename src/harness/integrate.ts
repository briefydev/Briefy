// Integration is git, not a model (A2): a goal owns a branch and a checkout; every finished task's branch lands on
// it with --no-ff; a merge that conflicts is aborted — the goal checkout is never left half-merged — and becomes
// one fix task whose brief is the conflict. What the developer finally reviews, verifies and merges is that branch.
import { DEFAULT_DONE, briefLine, parseBriefLine, type Intent } from '../core/intent.js';
import { guarded } from '../core/guard.js';
import { emptyReport, parseWorkerOutput } from '../workers/report.js';
import { err, ok, type Result } from '../core/result.js';
import type { Compiled } from '../memory/compile.js';
import { goalBranchOf } from '../core/branch.js';
import { oneAtATime } from '../core/serialize.js';
import { daemonGit } from '../workers/daemon-git.js';
import { RULES_FILES, withRulesAside } from '../workers/rules-files.js';
import { createWorktree, type Worktree } from '../workers/worktree.js';
import type { Report } from '../workers/report.js';
import type { TaskRow } from '../memory/store.js';

/** landed: the branch is in the goal branch · conflict: nothing was merged, these paths disagree. */
export type Landing = { readonly kind: 'landed' } | { readonly kind: 'conflict'; readonly files: readonly string[] };

const ERROR_TAIL = 2;
const FILES_SHOWN = 12;

/** The goal's own checkout, branched at the repo's HEAD when the plan is approved: every task starts from here, so
 *  a dependent inherits its predecessors' commits and not only their summary (§11m). Its branch is named after
 *  what the goal *is* — `goal/checkout-flow` — and its tasks nest under that name, not under this one: git
 *  cannot hold a ref and a directory of refs at the same name (`core/branch.ts`). Two goals that say the same
 *  thing get `-2` rather than one of them failing: the name must be new, and git is what decides that. */
export const openGoal = (repo: string, line: string, rules: Compiled, from?: string): Promise<Result<Worktree, Error>> => createWorktree(repo, goalBranchOf(line), rules, { fresh: true, ...(from === undefined ? {} : { from }) });

/** git in the goal's checkout, pinned (§1.51): the goal's branch is
 *  verified there by its tasks' own checks, which run jailed but may write the checkout, `.git` included. */
const inGoal = (goal: Worktree, args: readonly string[]): ReturnType<typeof daemonGit> => daemonGit(goal.path, args);

/** git is the record of what is integrated: a branch already merged is an ancestor of the goal branch. */
export const isLanded = async (goal: Worktree, branch: string): Promise<boolean> => (await inGoal(goal, ['merge-base', '--is-ancestor', branch, `refs/heads/${goal.branch}`])).ok;

const unmerged = async (goal: Worktree): Promise<readonly string[]> => {
  const listed = await inGoal(goal, ['diff', '--name-only', '--diff-filter=U']);
  return listed.ok ? listed.value.split('\n').filter((p) => p !== '') : [];
};

/** Tracked changes only. Files the checks left behind (a `.build/`, a cache) are nobody's work: git's own merge refuses
 *  only where landing would overwrite one (owner, 2026-12-05: Briefy's own leftovers never hold work). */
const dirty = async (goal: Worktree): Promise<boolean> => {
  const status = await inGoal(goal, ['status', '--porcelain', '--untracked-files=no']);
  return status.ok && status.value.trim() !== '';
};

/** A failed merge is undone, never overwritten: `merge --abort` puts the tree back, and anything still dirty is
 *  someone's work — it is reported, not destroyed (R20 review: a hard reset here would delete it). */
const restore = async (goal: Worktree): Promise<void> => {
  await inGoal(goal, ['merge', '--abort']);
};

/** Earlier PR fixes detached the goal checkout (`carry.ts`). Recover only a fast-forward of its own branch:
 *  switching first and fast-forwarding to the saved HEAD keeps every detached commit on that branch. */
const onGoalBranch = async (goal: Worktree): Promise<Result<string, string>> => {
  const ref = `refs/heads/${goal.branch}`;
  const current = await inGoal(goal, ['symbolic-ref', '--quiet', 'HEAD']);
  if (current.ok) return current.value === ref ? ok('') : err(`the goal checkout is on ${current.value}, expected ${ref}; nothing was merged`);
  const head = await inGoal(goal, ['rev-parse', '--verify', 'HEAD']);
  if (!head.ok) return err(head.error.message);
  const tip = await inGoal(goal, ['rev-parse', '--verify', ref]);
  if (!tip.ok) return err(`the goal branch ${ref} is unavailable: ${tip.error.message}`);
  if (!(await inGoal(goal, ['merge-base', '--is-ancestor', tip.value, head.value])).ok) return err(`the detached goal checkout is not a fast-forward of ${ref}; nothing was merged`);
  const switched = await inGoal(goal, ['switch', '--no-guess', '--', goal.branch]);
  if (!switched.ok) return err(`the goal checkout could not return to ${ref}: ${switched.error.message}`);
  const advanced = await inGoal(goal, ['merge', '--ff-only', head.value]);
  return advanced.ok ? ok('') : err(`the goal branch could not take the detached commits: ${advanced.error.message}`);
};

/** `git merge --no-ff` of one task branch into the goal branch. Idempotent (a branch already in is "landed"), and
 *  a failed merge is aborted. Recovery and landing share one lock with PR carries, including the branch check. */
export const landBranch = (goal: Worktree, branch: string, message: string): Promise<Result<Landing, string>> => oneAtATime(goal.path, async () => {
  // An interrupted landing left a merge in progress: undo that. A tree dirty for any other reason is someone's
  // work, and git will refuse the merge — which is the honest outcome to report.
  if (await dirty(goal)) await restore(goal);
  if (await dirty(goal)) return err(`the goal checkout has uncommitted changes (${goal.path}); nothing was merged`);
  // With no program the tree names (`daemonGit` carries `CLOSED`): this checkout is Briefy's, and what it holds is the
  // workers' code — a tracked `.husky/pre-merge-commit` a task edited ran here as the owner, unjailed (measured). The
  // developer's own hooks run where their own branch takes the goal (`merge-card.ts clearHooks` asks first if it
  // changes them). Briefy's block in a rules file the repo tracks is set aside for the merge and put back after it,
  // aborted or not (`withRulesAside`, row 53): git refused to land any task that changed that file.
  return withRulesAside(goal.path, async (): Promise<Result<Landing, string>> => {
    const attached = await onGoalBranch(goal);
    if (!attached.ok) return attached;
    if (await isLanded(goal, branch)) return ok({ kind: 'landed' });
    const merged = await inGoal(goal, ['merge', '--no-ff', '-m', message, branch]);
    if (merged.ok) return (await isLanded(goal, branch)) ? ok({ kind: 'landed' }) : err(`the goal branch ${goal.branch} does not hold ${branch}; landing was not recorded`);
    const files = await unmerged(goal);
    await restore(goal);
    if (files.length > 0) return ok({ kind: 'conflict', files: files.slice(0, FILES_SHOWN) });
    return err(merged.error.message.split('\n').slice(-ERROR_TAIL).join(' ').trim());
  });
});

/** The line that makes a fix task recognisable without a column of its own: one fix per conflict, never a loop. */
export const FIX_MARKER = 'Resolve the merge into the goal branch';

/** The conflict-resolution task's brief. Everything load-bearing goes in the *task* line or on a prefixed row,
 *  because `parseBriefLine` reads line 0 and the prefixed rows and drops the rest — so the conflicting paths and
 *  what the original task was for used to vanish the moment anything downstream re-parsed this brief (A4's
 *  carried half). Rendered from an intent for the same reason the review's fix task is (A12). */
/** **A conflict in a file Briefy keeps its rules in, beside the repo's own text** (row 53): git is told to leave that
 *  file alone in every checkout Briefy cuts, the fix's too, so the fix's own `git merge` was refused ("would be
 *  overwritten by merge"), and the block's own note says never to clear that. The one task that must is told how — the
 *  repo's text back, git watching the file again — and Briefy writes its rules back at the next spawn. */
const takenBack = (files: readonly string[]): readonly string[] => {
  const kept = files.filter((f) => RULES_FILES.some((name) => name === f));
  if (kept.length === 0) return [];
  const names = kept.join(' ');
  return [`${kept.join(', ')} ${kept.length === 1 ? 'keeps' : 'keep'} Briefy's rules beside the repo's own text, and git is told to leave ${kept.length === 1 ? 'it' : 'them'} alone, so the merge is refused until you take ${kept.length === 1 ? 'it' : 'them'} back: run \`git update-index --no-skip-worktree ${names} && git checkout HEAD -- ${names}\` first (this task only; Briefy writes its rules back after).`];
};

export const fixBrief = (o: { readonly goalId: string; readonly taskId: string; readonly branch: string; readonly files: readonly string[]; readonly intent: string; /** The original task's brief, so its typed constraints are inherited rather than folded into prose (16.2a). */ readonly was?: string; /** A fix of another landing's (`land-fix.ts`): its own first words, whose work it carries, and the tip of the branch it brings in. */ readonly marker?: string; readonly whose?: string; readonly at?: string }): string =>
  briefLine(
    guarded(asIntent(o.was ?? ''), {
      task: [
        `${o.marker ?? FIX_MARKER}: \`git merge ${o.branch}\`${o.at === undefined ? '' : ` (at ${o.at})`} in this checkout conflicts.`,
        `Conflicting paths: ${o.files.join(', ')}.`,
        `What ${o.whose ?? `task #${o.taskId}`} was for: ${o.intent}`,
        ...takenBack(o.files),
        "Run that merge here, resolve every conflict so both intents survive, run the repo's own checks, and commit the merge with `git commit -m '<what it brings in, in words>'`: never git's own `Merge branch '…'` subject, which names a branch (a repo's commit hook may refuse a subject that names a branch or an id).",
      ].join('\n'),
      constraints: ['change nothing beyond what the resolution needs'],
      doneWhen: ['the merge commit is on this branch and the working tree is clean', 'existing tests still pass'],
      mode: 'implement',
    }).intent,
  );

/** The original ask, as an intent, keeping only what the developer actually *typed*. The guard cannot tell a
 *  typed clause from a compiler default, so restoring the done-when wholesale put `the change is committed on
 *  the task branch` onto a conflict task whose branch is the goal's — a criterion nobody wrote, about the wrong
 *  branch (R20 review). Constraints are always typed; a done-when equal to the mode's default is not. */
const asIntent = (brief: string): Intent => {
  const asked = parseBriefLine(brief);
  const defaulted = asked.doneWhen.length === DEFAULT_DONE.implement.length && asked.doneWhen.every((d, i) => d === DEFAULT_DONE.implement[i]);
  return { ...asked, doneWhen: defaulted ? [] : asked.doneWhen, mode: 'implement' };
};

/** What the verifier checks the integrated branch against: git names the changed paths; the goal's tasks,
 *  including reviews and fixes, supply their explanations for those paths (S237). */
export const goalReport = async (goal: Worktree, summary: string, rows: readonly Pick<TaskRow, 'report'>[] = []): Promise<Report> => {
  const changed = await inGoal(goal, ['diff', '--name-only', `${goal.base}..HEAD`]);
  const paths = changed.ok ? changed.value.split('\n').filter((p) => p !== '') : [];
  const notes = new Map<string, string[]>();
  for (const row of rows) {
    const report = parseWorkerOutput(row.report);
    if (report?.kind !== 'report') continue;
    for (const change of report.changes) {
      if (change.note.trim() !== '') notes.set(change.path, [...(notes.get(change.path) ?? []), change.note]);
    }
  }
  return emptyReport({ summary, changes: paths.map((path) => ({ path, kind: 'modified', note: notes.get(path)?.join(' · ') ?? 'integrated from a task branch' })) });
};
