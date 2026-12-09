// **A red check runs once more before it counts** (task row 105). On express, a task's `test` went red on a correct fix:
// another app's server, on the same port as the suite's own, answered the suite's calls. The worker spent minutes
// chasing a failure that was never its own, and the task failed. Green on the re-run, the check holds as a warning that
// says `flaky` and what the red run said. A timeout gets its named cases alone, never the batch again.
//
// **A green declared check is never turned red by Briefy's own re-runs** (owner, 2026-12-05: "Briefy may add proof, never
// replace what the agent knows"). A green first run stands as it is; a red one green on its re-run is a note, `flaky`.
//
// **Red in every run, so each failing file alone** (S176, the owner's rule 9.5: "a red under load — re-run the red test
// files alone"). Where both runs leave a red the worker would hear, each test file a red run named runs alone first
// (`Runs.alone`): a timeout green alone was the load, not the change, and the check holds as a warning that counts the
// red runs against the runs. An assertion or a file still red alone goes back to the worker, with the lone run's words.
import { ALONE_RUN, ranNoTest, ranPastTime } from './check-words.js';
import { redCasesOf } from './red-alone.js';
import type { Check } from './verify.js';

/** A test file, by the names the usual runners find: `*.test.*` and `*.spec.*`, a `__tests__`, `tests` or `test`
 *  folder, pytest's `test_*.py`, Go's and Python's `*_test`. */
export const TEST_FILE = /(?:^|\/)(?:__tests__|tests?)\/|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)test_[^/]+\.py$|_test\.(?:py|go)$/u;
/** The runs a red check has had when its re-run is red too: run 1 and run 2. */
const RED_THEN_GREEN = 2;

/** A check that runs the tests, by the name the contract gives it — `test`, `test:unit`, `unit tests`. */
const runsTests = (name: string): boolean => /test/iu.test(name);

/** How a flaky check's evidence begins. A warning, as every warning's evidence is (`verifierPrompt` cuts `warning: `). */
const FLAKY = 'warning: flaky — red on run 1, green on run 2. Run 1 said:';

/** A check that went red, then green when run again: it holds, says it is flaky, and keeps what the red run said. */
export const flakyOf = (red: Check, green: Check): Check => ({ ...green, warning: true, evidence: `${FLAKY}\n${red.evidence}` });

/** **A red Briefy's own choice made, kept as a note** (owner, 2026-12-05): a command or subset Briefy picked, or its own
 *  machinery failing, is no red of the project's declared check. It holds as a warning that says `why` and the red. */
export const noted = (c: Check, why: string): Check => (c.ok ? c : { ...c, ok: true, warning: true, evidence: `warning: ${why}:\n${c.evidence}` });

/** How a check held because its red files went green alone begins (S176): a warning, as `FLAKY`'s is. */
const LOAD = 'warning: load, not the change — ';

/** A check that holds only because a re-run went green (`flakyOf`), or its red files did alone (`alone`). */
export const isFlaky = (c: Check): boolean => c.ok && (c.evidence.startsWith(FLAKY) || c.evidence.startsWith(LOAD));

/** One test file run alone: the check's own command with the file named (`red-alone.ts withFiles`). */
export type Alone = (file: string, name?: string) => Promise<Check>;
/** `alone` absent, a red stays red. */
type Runs = { readonly first: Check; readonly again: () => Promise<Check>; readonly alone?: Alone };

/** A run stopped at its time limit (`failedBy`): killed before it could say pass or fail, it proved nothing either way. */
export const stopped = (c: Check): boolean => c.timedOut === true || ranPastTime(c.evidence);

/** Stopped and reporting no failure: a run killed at its cap still names the files that failed before the kill
 *  (`verify.ts` failingOf, redCasesOf), and those are a red, run alone as any other. */
export const cutClean = (c: Check): boolean => stopped(c) && (c.failing?.length ?? 0) === 0 && (c.redCases?.length ?? 0) === 0;

/** Every distinct timeout case, plus a whole-file run where another kind of failure occurred. Only timeouts can
 *  recover here; a green whole-file run cannot erase a batch assertion. Base-red attribution stays at the probe. */
const targets = (reds: readonly Check[], file: string): { readonly names: readonly (string | undefined)[]; readonly timeout: boolean } => {
  const cases = reds.flatMap((c) => c.redCases ?? redCasesOf(c.evidence)).filter((c) => c.file === file);
  return { names: cases.length === 0 ? [undefined] : [...new Set(cases.map((c) => c.name))], timeout: cases.length > 0 && cases.every((c) => c.timeout === true) };
};

type RedRuns = { readonly reds: readonly Check[]; readonly runs: number; readonly green: Check; readonly red: Check };
/** A recovered timeout retains the batch evidence and counts, even when its isolated runs are green. */
const loadOf = (p: RedRuns, files: readonly string[]): Check => {
  const last = p.reds.at(-1)?.evidence ?? '';
  return { ...p.green, ok: true, warning: true, evidence: `${LOAD}red on ${String(p.reds.length)} of ${String(p.runs)} runs, green alone: ${files.join(', ')}. The last red run said:\n${last}` };
};

/** **Each test file the red runs named, run alone** (S176), one after another: only timeouts, all green alone, let
 *  `green` hold as a warning that says the red runs of `runs`. Other failures still block, as does any not green alone
 *  — red, or a run that ran no test — with every isolated failure. No runner or no named file leaves `red` as it is. */
const alone = async (o: Runs, p: RedRuns): Promise<Check> => {
  const files = [...new Set(p.reds.flatMap((c) => c.failing ?? []))];
  if (o.alone === undefined || files.length === 0) return p.red;
  const failed: string[] = [];
  let blocked = false;
  for (const file of files) {
    const cases = targets(p.reds, file);
    blocked ||= !cases.timeout;
    for (const name of cases.names) {
      const ran = await o.alone(file, name);
      // Red alone rules out the load and nothing more: whose the red is, the base's run says (`throw-probe.ts`). These words
      // called it "the change's" of cases red before the change began (2026-11-15/16: three send-backs, one failed task).
      if (!ran.ok || ranNoTest(ran)) failed.push(`${ALONE_RUN}${file}:\n${ran.evidence}`);
    }
  }
  if (failed.length > 0) return { ...p.red, evidence: `${p.red.evidence}${failed.join('')}` };
  if (blocked) return p.red;
  return loadOf(p, files);
};

/** A red check, run once more: green, it holds as a flaky note; red again, its named files alone (`alone`). */
const redAgain = async (o: Runs): Promise<Check> => {
  if (stopped(o.first)) return o.first;
  const next = await o.again();
  if (next.ok) return flakyOf(o.first, next);
  return isolates(o) ? alone(o, { reds: [o.first, next], runs: RED_THEN_GREEN, green: next, red: o.first }) : o.first;
};

/** A completed batch's named failures can run alone. A killed batch may have unfinished files: its named failures
 *  alone cannot vouch for those. */
const isolates = (o: Runs): boolean => o.alone !== undefined && (o.first.failing?.length ?? 0) > 0 && !stopped(o.first);

/** A red run whose every named failing file failed on a case's own timeout, and those files, each run alone. */
const timedOutOnly = (o: Runs): boolean => isolates(o) && (o.first.failing ?? []).every((file) => targets([o.first], file).timeout);
const aloneOnce = (o: Runs): Promise<Check> => alone(o, { reds: [o.first], runs: 1, green: { name: o.first.name, ok: true, evidence: '' }, red: o.first });

/** **A goal's once-run, its timeouts alone** (2026-10-29, g217): the goal's final check runs its selection once, so a
 *  case cut by its own 40 s timeout at load ~45 failed the goal twice, its task having shown the file green alone. Such
 *  files run alone as a task's do; any other red stands, and the batch never runs again. */
export const timeoutsAlone = (o: Runs): Promise<Check> => (runsTests(o.first.name) && !o.first.ok && timedOutOnly(o) ? aloneOnce(o) : Promise.resolve(o.first));

/** A test check as it stands after its re-runs: a green one as it stands, a red one once more (`redAgain`). Only a
 *  test check: lint, types and a build go red the same way twice, and a red round would cost twice its time (row 105's
 *  review). */
export const steadied = async (o: Runs): Promise<Check> => {
  if (!runsTests(o.first.name) || o.first.ok) return o.first;
  return timedOutOnly(o) ? aloneOnce(o) : redAgain(o);
};
