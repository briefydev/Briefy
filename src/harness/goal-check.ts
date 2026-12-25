// **The goal's own branch, checked** — the integrated branch verified by the repo's own checks, and that verdict decides
// the goal's: a branch that fails the repo's tests is not "done" however well each task did on its own (R20 review, E9).
// No model judges whether the goal kept its word (wave 7): the goal finishes on its tasks' and its branch's declared
// checks, and a gap Briefy reads for itself is one more task, once, then a note.
import type { EventBus } from '../core/events.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Jail } from '../workers/jail.js';
import type { Worktree } from '../workers/worktree.js';
import { goalIn, type GoalRow, type Store } from '../memory/store.js';
import { requireCompletedGoalParts } from '../memory/goal-parts-completion.js';
import { gapTask, type GoalGapOptions } from './goal-gap.js';
import type { GoalsOptions } from './goals.js';
import { goalReport } from './integrate.js';
import { browserGoalChecks, goalFork, type GoalCheckRow } from './goal-report.js';
import { verdictSaid } from './merge-after.js';
import { lacking, onPackages, stoodOn } from '../workers/check-packages.js';
import { reachingAs } from '../workers/check-door.js';
import type { Git } from '../workers/deps.js';
import { openCheckout, type Throwaway } from '../workers/shared-checks.js';
import { git } from './results.js';
import { freshIn, reinstallIn } from './throwaway.js';
import { changedIn, verifyWorktree } from './verify.js';
import { GOAL_UNCHANGED } from './verify-scope.js';
import type { GoalProof } from '../memory/goal-completion.js';

/** A goal awaiting its judge, as goals filed before wave 7 saved it: `/recheck gN` finishes it on its checks now. */
const judgmentRetry = (goalId: string): string => ` — /recheck ${goalId} to judge completion again`; export const awaitsGoalJudgment = (row: (Pick<GoalRow, 'id' | 'summary'> & { readonly state: string }) | null | undefined): boolean => row?.state === 'awaiting' && row.summary.endsWith(judgmentRetry(row.id)); /** Whether an awaiting goal starts nothing (`goals.ts step`): one awaiting you, its parks or its ceiling; one awaiting only its judge goes on (2026-10-29, #2958, #2989). */ export const holdsWork = (row: GoalRow | null | undefined): boolean => row?.state === 'awaiting' && !awaitsGoalJudgment(row);

/** What a finishing goal reads: its rows, how many of them failed, its branch's red checks ('' where none), and the
 *  note a gap is said in. */
type GoalEnd = GoalGapOptions & Pick<GoalsOptions, 'store'> & { readonly failed: number; readonly red: string; readonly noted: (gap: string) => void };

/** **A goal finishes on its declared checks, never on a model's opinion** (wave 7). Work of it failed or not integrated:
 *  failed. Its branch's own checks red — a gap a task of code can close — files that one task on the goal, once, and it
 *  runs on (`awaiting` the report); red again after it, the goal fails with the red check said, as a red declared check
 *  may. A retained part with no current proof (`requireCompletedGoalParts`) is said as its note, and it fails: the store
 *  keeps no done goal without that proof. Otherwise done. */
export const goalCompletion = (o: GoalEnd, row: GoalRow | null): 'done' | 'failed' | 'awaiting' => {
  if (o.failed > 0) return 'failed';
  if (row === null) return 'awaiting';
  if (o.red !== '') return gapTask(o, row, o.red) ? 'awaiting' : 'failed';
  const parts = attempt(() => { requireCompletedGoalParts(o.store, row); });
  if (parts.ok) return 'done';
  o.noted(parts.error.message);
  return 'failed';
};

/** **Every file the goal changed is in its test scope**, on the combined branch where its tasks' changes first meet:
 *  a task's own passing run says nothing of how its change works with another's. */
const goalTestScope = async (goal: Worktree, base: string): Promise<Result<readonly string[], string>> => {
  const changed = await changedIn(goal.path, `${base}..HEAD`);
  return changed === null ? err('goal test scope not read: its changed files could not be read') : ok(changed);
};

/** Where a goal's branch is checked, and in what jail: a throwaway of its own where its checks run with no sandbox, else its
 *  checkout in `sandboxed`, with the packages its own lockfile names (`throwaway.ts reinstallIn`). */
const goalCheckout = async (run: Git<string>, goal: Worktree, sandboxed: () => Jail): Promise<Throwaway & { readonly jail: Jail }> => {
  const open = await openCheckout(run, goal.repo, goal.branch, freshIn);
  if (open !== null) return open;
  return { dir: goal.path, has: await reinstallIn(run, goal.repo, goal.path), jail: sandboxed(), drop: () => Promise.resolve() };
};

export const verifiedGoal = async (o: { readonly store: Pick<Store, 'goal' | 'recent'>; readonly bus: EventBus; readonly jail: (w: Worktree) => Jail; readonly rows?: readonly GoalCheckRow[] }, goalId: string, goal: Worktree, summary: string): Promise<NonNullable<GoalProof['checks']>> => {
  const row = goalIn(o.store, goalId);
  // Said as it starts: a check can take minutes, and nothing else on the screen says what the goal waits for.
  o.bus.emit({ type: 'goal.checking', goalId, branch: goal.branch, line: row?.line ?? '' });
  const browser = browserGoalChecks(row?.plan, o.rows, goal);
  if (browser !== null) return browser;
  const report = await goalReport(goal, summary, o.rows);
  // The landing checkout's current contract reaches older goals too; the fork still scopes their diffs.
  const tip = await git(goal.repo, ['rev-parse', 'HEAD']);
  if (!tip.ok) return { passed: false, text: `checks not read: ${tip.error}` };
  const base = await goalFork(goal);
  // Unread, the declared full form runs.
  const scope = await goalTestScope(goal, base);
  const { v, packages } = await reachingAs(goal.repo, goalId, async () => {
    const at = await goalCheckout(git, goal, () => o.jail(goal));
    try {
      return { packages: at.has, v: await verifyWorktree({ cwd: at.dir, repo: goal.repo, base, checksRef: tip.value.trim(), mode: 'implement', report, packages: { on: stoodOn(at.has).on === 'checks' ? 'goal' : 'borrowed' }, sentBack: () => true, jail: at.jail, ...(scope.ok ? { goalTests: scope.value } : { full: true as const }) }) };
    } finally { await at.drop(); }
  });
  // The tests reaching the goal's files run in the check's own scoped form: red there is the declared check's red, and
  // only a run cut at its time that named no failure is left to the merge's full run (`verdictSaid`).
  // What fails for want of packages is unknown, as a check cut at its time is: the merge's own run decides it.
  const checks = v.checks.map((c) => (c.declared === true ? onPackages(c, packages) : c)), said = verdictSaid({ ...v, checks }), unknown = packages.without && checks.every((c) => c.ok || c.warning === true || lacking(c));
  const empty = v.checks.some((c) => c.tests === true && c.evidence === GOAL_UNCHANGED) ? GOAL_UNCHANGED : '';
  return { passed: said.passed || unknown, text: [said.words, empty, said.words.includes(packages.said) ? '' : packages.said].filter((part) => part !== '').join(' · '), checks };
};
