// **The goal's own branch, checked** — the integrated branch verified by the repo's own checks, and that verdict decides
// the goal's: a branch that fails the repo's tests is not "done" however well each task did on its own (R20 review, E9).
// No model judges whether the goal kept its word (wave 7): the goal finishes on its tasks' and its branch's declared
// checks, and a gap Briefy reads for itself is one more task, once, then a note.
import type { EventBus, Stamped } from '../core/events.js';
import { attempt, err, ok, type Result } from '../core/result.js';
import type { Jail } from '../workers/jail.js';
import type { Worktree } from '../workers/worktree.js';
import { goalIn, type GoalRow, type Store, type TaskRow } from '../memory/store.js';
import { requireCompletedGoalParts } from '../memory/goal-parts-completion.js';
import { gapTask, type GoalGapOptions } from './goal-gap.js';
import type { GoalsOptions } from './goals.js';
import { goalReport } from './integrate.js';
import { browserGoalChecks, goalFork, type GoalCheckRow } from './goal-report.js';
import { verdictSaid } from './merge-after.js';
import { git } from './results.js';
import { landedTaskOf } from './merge-way.js';
import { reinstallIn } from './throwaway.js';
import { changedIn, verifyWorktree } from './verify.js'; import { isTestFile } from './test-files.js';
import { GOAL_TESTS_COVERED, NOT_APPLICABLE, subsetNoted } from './verify-scope.js';
import type { GoalProof } from '../memory/goal-completion.js';

/** A goal awaiting its judge, as goals filed before wave 7 saved it: `/recheck gN` finishes it on its checks now. */
const judgmentRetry = (goalId: string): string => ` — /recheck ${goalId} to judge completion again`; export const awaitsGoalJudgment = (row: (Pick<GoalRow, 'id' | 'summary'> & { readonly state: string }) | null | undefined): boolean => row?.state === 'awaiting' && row.summary.endsWith(judgmentRetry(row.id)); /** Whether an awaiting goal starts nothing (`goals.ts step`): one awaiting you, its parks or its ceiling; one awaiting only its judge goes on (2026-10-29, #2958, #2989). */ export const holdsWork = (row: GoalRow | null | undefined): boolean => row?.state === 'awaiting' && !awaitsGoalJudgment(row);

/** How many of the log's verdicts since the goal was filed its test scope reads back, newest first. */
const EVIDENCE_READ = 500;
type Verified = Extract<Stamped, { type: 'task.verified' }>;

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

/** First-parent commits say which task actually changed each file on the integrated tree. A merge's changes that
 *  were not on its task's branch, and every goal-authored commit, still need a goal test run. */
const passedTaskTests = (o: { readonly store: Pick<Store, 'goal' | 'recent'>; readonly rows?: readonly Pick<TaskRow, 'id'>[] }, goalId: string): Result<ReadonlySet<string>, string> => {
  const row = goalIn(o.store, goalId);
  const events = o.store.recent(['task.verified'], EVIDENCE_READ, row?.repo ?? undefined, row === undefined ? undefined : { at: row.at });
  if (!events.ok) return err(`task test runs not read: ${events.error.message}`);
  const ids = new Set(o.rows?.map((r) => r.id) ?? []);
  const latest = new Map<string, Verified>();
  for (const e of events.value) if (e.type === 'task.verified' && ids.has(e.taskId)) latest.set(e.taskId, e);
  return ok(new Set([...latest].flatMap(([id, e]) => e.passed && e.ungated !== true && e.checks.some((c) => c.name === 'test' && c.ok && c.ungated !== true && !c.evidence.startsWith(NOT_APPLICABLE) && c.warning !== true) ? [id] : [])));
};

type CommitCoverage = { readonly id: string | undefined; readonly changed: readonly string[]; readonly own: readonly string[] | null };
const ownChanges = (goal: Worktree, task: Pick<TaskRow, 'base'> | undefined, second: string | undefined): Promise<readonly string[] | null> =>
  second === undefined || task?.base === undefined || task.base === null ? Promise.resolve(null) : changedIn(goal.path, `${task.base}..${second}`);
const commitCoverage = async (goal: Worktree, line: string, rows: ReadonlyMap<string, Pick<TaskRow, 'id' | 'base'>>): Promise<Result<CommitCoverage, string>> => {
  const [sha, parents, subject, traced] = line.split('\t');
  if (sha === undefined || parents === undefined || subject === undefined) return err('goal test scope not read: malformed commit history');
  const [first, second] = parents.split(' ');
  if (first === undefined) return err('goal test scope not read: commit has no first parent');
  const changed = await changedIn(goal.path, `${first}..${sha}`);
  if (changed === null) return err(`goal test scope not read: ${sha} files could not be read`);
  const id = landedTaskOf(subject, traced);
  const own = await ownChanges(goal, id === undefined ? undefined : rows.get(id), second);
  return ok({ id, changed, own });
};

const creditCommit = (commit: CommitCoverage, passed: ReadonlySet<string>, owners: Map<string, Set<string>>, uncovered: Set<string>): void => {
  for (const file of commit.own ?? []) {
    if (commit.id === undefined || !passed.has(commit.id)) { uncovered.add(file); continue; }
    const by = owners.get(file) ?? new Set<string>();
    by.add(commit.id);
    owners.set(file, by);
  }
  for (const file of commit.changed) if (commit.own?.includes(file) !== true) uncovered.add(file);
};

const goalTestScope = async (o: { readonly store: Pick<Store, 'goal' | 'recent'>; readonly rows?: readonly Pick<TaskRow, 'id' | 'report' | 'base'>[] }, goalId: string, goal: Worktree, base: string): Promise<Result<readonly string[], string>> => {
  const history = await git(goal.path, ['log', '--first-parent', '--format=%H%x09%P%x09%s%x09%(trailers:key=Briefy-Task,valueonly,separator=%x20)', `${base}..HEAD`]);
  if (!history.ok) return err(`goal test scope not read: ${history.error}`);
  const passed = passedTaskTests(o, goalId);
  if (!passed.ok) return passed;
  const rows = new Map(o.rows?.map((r) => [r.id, r]) ?? []);
  const owners = new Map<string, Set<string>>();
  const uncovered = new Set<string>();
  for (const line of history.value.split('\n').filter((part) => part !== '')) {
    const commit = await commitCoverage(goal, line, rows);
    if (!commit.ok) return commit;
    creditCommit(commit.value, passed.value, owners, uncovered);
  }
  // **The goal's own tests always run** (2026-10-29, g197): a task's passing run credited the test file it changed, a later
  // task's commit broke two of its cases, and no pick reached the file: the goal said done, and the merge queue's full
  // run sent it back red. Every test file the branch adds or changes is in the scope, ahead of what its files reach.
  return ok([...new Set([...((await changedIn(goal.path, `${base}..HEAD`)) ?? []).filter(isTestFile), ...uncovered, ...[...owners].filter(([, by]) => by.size > 1).map(([file]) => file)])]);
};

export const verifiedGoal = async (o: { readonly store: Pick<Store, 'goal' | 'recent'>; readonly bus: EventBus; readonly jail: (w: Worktree) => Jail; readonly rows?: readonly GoalCheckRow[] }, goalId: string, goal: Worktree, summary: string): Promise<NonNullable<GoalProof['checks']>> => {
  const row = goalIn(o.store, goalId);
  // **Said as it starts** (task row 102): every task read `merge`, the goal read `running`, and for the five minutes a
  // check took nothing on the screen said what the goal was waiting on.
  o.bus.emit({ type: 'goal.checking', goalId, branch: goal.branch, line: row?.line ?? '' });
  const browser = browserGoalChecks(row?.plan, o.rows, goal);
  if (browser !== null) return browser;
  const report = await goalReport(goal, summary, o.rows);
  // …with the packages the branch's own lockfile names, never what its checkout was made with (`throwaway.ts`).
  await reinstallIn(git, goal.repo, goal.path);
  // The landing checkout's current contract reaches older goals too; the fork still scopes their diffs.
  const checks = await git(goal.repo, ['rev-parse', 'HEAD']);
  if (!checks.ok) return { passed: false, text: `checks not read: ${checks.error}` };
  const base = await goalFork(goal);
  // Which tests the goal still needs is Briefy's own reading (owner, 2026-12-05): unread, the declared full form runs.
  const scope = await goalTestScope(o, goalId, goal, base);
  const v = await verifyWorktree({ cwd: goal.path, repo: goal.repo, base, checksRef: checks.value.trim(), mode: 'implement', report, sentBack: () => true, jail: o.jail(goal), ...(scope.ok ? { goalTests: scope.value } : { full: true as const }) });
  const { ran, note } = subsetNoted(v), said = verdictSaid({ passed: [...ran, ...(v.own ?? [])].every((c) => c.ok), checks: ran });
  const empty = v.checks.some((c) => c.tests === true && c.evidence === GOAL_TESTS_COVERED) ? GOAL_TESTS_COVERED : '';
  return { passed: said.passed, text: [said.words, empty, note].filter((part) => part !== '').join(' · '), checks: [...ran] };
};
