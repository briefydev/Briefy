// **Was this red here before the task began?** One plain fact, read by running: a refused check is run once more, as it
// is declared, in a checkout of the commit the task's change is read from. Red there the same way, it is no fault of
// the work, and the report is taken apart from it (`recourse.ts`). Anything else — green there, a new failing case, a
// failing test the task itself changed, a run that could not be read, a check the task was filed to turn green — is the
// worker's to answer: it knows its own change best, so nothing here looks for whose fault a failure is.
import { inSeries } from '../core/series.js';
import { tryCatch, type Result } from '../core/result.js';
import { taskRows, type Store, type TaskRow } from '../memory/store.js';
import { reachingAs } from '../workers/check-door.js';
import { loadedRunOf, unclocked } from '../core/check-words.js';
import { declaredChecks, taskChecks, taskDiffBase, type DeclaredCheck } from './checks.js';
import { runnerIn } from './merge-after.js';
import { failedCasesOf, withFiles } from './red-alone.js';
import { git } from './results.js';
import { checkoutAt } from './throwaway.js';
import type { Check } from './verify.js';

/** The checks already red before the change, by name and the command run on the base, with how many cases each fails —
 *  0 where its run counts none — and the branch they were red on. */
export type BaseRed = { readonly branch: string; readonly red: readonly { readonly name: string; readonly run: string; readonly tests: number }[] };
/** What reads it: a test seam, the real one below. */
export type ReadBase = (taskId: string, red: readonly Check[]) => Promise<BaseRed>;
/** What runs a check in a checkout: jailed, every line it printed kept. */
export type Runs = (dir: string) => Result<(c: DeclaredCheck) => Promise<Check>, string>;
const jailed: Runs = (dir) => runnerIn(dir, { whole: true });

const NONE: BaseRed = { branch: '', red: [] };

/** The test files a red check named it failed in. */
const filesOf = (c: Check): readonly string[] => [...new Set([...(c.failing ?? []), ...(c.execution?.setupFailed ?? [])])];

/** What a run printed, with what differs between two runs of the same thing taken out: its folder, its clock. */
const plain = (said: string, dir: string): string => unclocked(said.replaceAll(dir, '.')).trim();

type Ran = { readonly check: Pick<Check, 'ok' | 'evidence' | 'failedCases'>; readonly dir: string };
/** The cases a run failed, by full name; null where it did not count them or names fewer than it counted. */
const casesOf = (c: Pick<Check, 'evidence' | 'failedCases'>): readonly string[] | null => {
  const failed = loadedRunOf(c.evidence)?.failed ?? 0, cases = c.failedCases === undefined ? failedCasesOf(c.evidence) : c.failedCases;
  return failed > 0 && cases !== null && cases.length >= failed ? cases : null;
};
/** How many cases fail with the change, where the base fails the same way: every one of them by its full name, or, where
 *  a run names no cases or never started, the same words whole. Null where that is not shown. */
export const sameRed = (head: Ran, base: Ran): number | null => {
  if (head.check.ok || base.check.ok) return null;
  const failed = loadedRunOf(head.check.evidence)?.failed ?? 0;
  const [now, before] = [casesOf(head.check), casesOf(base.check)];
  if (now !== null && before !== null) return now.every((c) => before.includes(c)) ? failed : null;
  return plain(head.check.evidence, head.dir) === plain(base.check.evidence, base.dir) ? failed : null;
};

/** The branch the work lands on, in words: a planned work's own, else the default one. */
const landsOn = (store: Pick<Store, 'goal'>, row: TaskRow): string => {
  if ((row.landsOn ?? '') !== '') return row.landsOn ?? '';
  const goal = row.goalId === null ? null : store.goal(row.goalId);
  return goal?.ok === true ? (goal.value?.branch ?? 'main') : 'main';
};

type Asked = { readonly check: Check; readonly run: DeclaredCheck };
/** The refused checks worth a run on the base, on their failing files alone; none the task was filed to turn green (`mustPass`) or whose failing file is its own. One the branch declares itself runs on the base all the same. */
const askable = async (row: TaskRow, red: readonly Check[]): Promise<{ readonly cwd: string; readonly base: string; readonly asked: readonly Asked[] } | null> => {
  const cwd = row.worktree ?? '', from = row.base ?? '';
  if (cwd === '' || from === '') return null;
  const lease = { worktree: { path: cwd, base: from } };
  const [base, declared, branch] = [await taskDiffBase(lease, row), await taskChecks(lease, row), await declaredChecks(cwd, 'HEAD')];
  const changed = base.ok ? await git(cwd, ['diff', '--name-only', '-z', `${base.value}..HEAD`]) : base;
  if (!base.ok || !declared.ok || !changed.ok) return null;
  const own = new Set(changed.value.split('\0'));
  const asked = red.flatMap((check) => {
    const run = [...declared.value.checks, ...branch.checks].find((d) => d.name === check.name), files = filesOf(check);
    return run === undefined || row.mustPass?.includes(run.name) === true || files.some((f) => own.has(f)) ? [] : [{ check, run: files.length === 0 ? run : { ...run, run: withFiles(run.run, files) } }];
  });
  return asked.length === 0 ? null : { cwd, base: base.value, asked };
};

/** The task's refused checks, read against the commit its diff starts at; one never checked failed nothing to compare. */
export const baseRedOn = (store: Pick<Store, 'tasks' | 'goal'>, runs: Runs = jailed): ReadBase => async (taskId, red) => {
  const row = taskRows(store).find((r) => r.id === taskId);
  return row === undefined ? NONE : reachingAs(row.repo ?? '', taskId, () => redOnBase(store, { runs, row, red: red.filter((c) => c.notChecked !== true) }));
};
const redOnBase = async (store: Pick<Store, 'goal'>, { runs, row, red }: { readonly runs: Runs; readonly row: TaskRow; readonly red: readonly Check[] }): Promise<BaseRed> => {
  const ask = await askable(row, red);
  if (ask === null) return NONE;
  const { cwd } = ask;
  // Cut from the repo the task belongs to: a checkout under Briefy's home links packages the jail cannot read (S156).
  const out = await checkoutAt(git, row.repo === null || row.repo === '' ? cwd : row.repo, ask.base, { shared: true });
  if (!out.ok) return NONE;
  try {
    if (out.value.has.without) return NONE;
    const runner = runs(out.value.dir);
    if (!runner.ok) return NONE;
    const each = await inSeries(ask.asked, async ({ check, run }) => {
      const ran = await tryCatch(() => runner.value(run));
      // Two runs are compared only where both had what the task's commands have, or neither had.
      const tests = ran.ok && ran.value.open === check.open ? sameRed({ check, dir: cwd }, { check: ran.value, dir: out.value.dir }) : null;
      return tests === null ? [] : [{ name: check.name, run: run.run, tests }];
    });
    return { branch: landsOn(store, row), red: each.flat() };
  } finally {
    await out.value.drop();
  }
};
