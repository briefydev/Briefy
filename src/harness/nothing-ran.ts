// **A test run that ran nothing** is neither the work's failure nor a pass, so it is said `ungated` — by the gate's
// verdict (`verify.ts command`) and the row's progress watch (`progress.ts`) alike. Each runner in its own words:
//  · pytest 8.4 and 9.1 exit 5 saying "no tests ran";
//  · go 1.26 exits 0 with every package `[no test files]` or `[no tests to run]`; in a module with no package at all it
//    exits 1, saying only `no packages to test` after a warning for each pattern that matched none;
//  · cargo 1.98 exits 0 with every target's `test result: ok. 0 passed; 0 failed`;
//  · vitest 4.1, given filters that match no test file, says `No test files found, exiting with code 1` and what it read,
//    and exits 1 — or 0 under `--passWithNoTests`, a green that ran nothing;
//  · a check its jail never started: macOS refuses a seatbelt inside a seatbelt, as when Briefy's own suite runs in a
//    Briefy jail.
// Past pytest, a run counts as nothing only when every line it printed is the runner's own word for it: any other line
// means something ran.
import type { Stamped } from '../core/events.js';
import { acceptedOverRed, redAsBefore, saidLines, UNGATED, UNGATED_OWN } from '../core/words.js';
import type { Store } from '../memory/store.js';
import { newestWhere } from '../memory/events-back.js';
import { valuesOf } from '../core/result.js';

/** A check's run: the code it exited with — null where it never exited with one (killed, never started) — and what
 *  it printed. */
export type Ran = { readonly exit: number | null; readonly stdout: string; readonly stderr: string };

const PYTEST_COLLECTED_NOTHING = 5;
const PYTEST_SAID = /\bno tests ran\b/u;

/** One runner's report of a run with no test in it: `says` is a line that says so, one at least; `around` the lines it
 *  prints beside them. */
type Silent = { readonly says: RegExp; readonly around: RegExp };
const SILENT: readonly Silent[] = [
  // go's package lines; `-v` adds the warning and the PASS.
  { says: /^(?:\?\s+\S+\s+\[no test files\]|ok\s+\S+\s+\S+ \[no tests to run\])$/u, around: /^(?:testing: warning: no tests to run|PASS)$/u },
  // cargo's result per target; an ignored test is listed, or marked `i` under `-q`, and does not run. A line of ignored
  // tests is read to its end once before its last `... ignored` is looked for (row 41): as `.+ … .*$`, a line holding
  // many with a return at its end was read on from each, and cost the square of it.
  { says: /^test result: ok\. 0 passed; 0 failed;/u, around: /^(?:running \d+ tests?$|test (?=.*$).+ \.\.\. ignored|i+$)/u },
];

/** go's own word for a module with no package to test, and the exit it gives it. */
const GO_NO_PACKAGES: Silent = { says: /^no packages to test$/u, around: /^go: warning: ".+" matched no packages$/u };
const GO_FATAL = 1;

/** vitest's word for filters that matched no test file, with the code it exits with, and the lines it prints beside it. */
const VITEST_NO_FILES: Silent = { says: /^No test files found, exiting with code [01]$/u, around: /^(?:RUN\s+v\d\S*\s.+|(?:filter|include|exclude):\s.*)$/u };

/** seatbelt's word for a jail it could not apply, and the code it exits with (EX_OSERR) — after `nice(1)`'s, which the
 *  jail's wrapper puts in front of it (`jail.ts gentle`) and which says it could not lower the priority there either
 *  (measured: macOS 26.5, sandbox-exec nested in a worker's jail). */
const JAIL_REFUSED: Silent = { says: /^sandbox-exec: sandbox_apply: Operation not permitted$/u, around: /^nice: setpriority: Operation not permitted$/u };
const JAIL_EXIT = 71;

/** Every line is the runner's own, and one of them says nothing ran. */
const only = (r: Silent, lines: readonly string[]): boolean => lines.some((l) => r.says.test(l)) && lines.every((l) => r.says.test(l) || r.around.test(l));

const silent = (stdout: string): boolean => SILENT.some((r) => only(r, saidLines(stdout)));

/** vitest found no test file: its word, with the very code it exited with. Its lines are indented, so read trimmed. */
const vitestFoundNone = (r: Ran): boolean => {
  const lines = saidLines(`${r.stdout}\n${r.stderr}`).map((l) => l.trim());
  return r.exit !== null && lines.includes(`No test files found, exiting with code ${String(r.exit)}`) && only(VITEST_NO_FILES, lines);
};

export const ranNothing = (r: Ran): boolean =>
  (r.exit === PYTEST_COLLECTED_NOTHING && PYTEST_SAID.test(`${r.stdout}\n${r.stderr}`)) ||
  (r.exit === 0 && silent(r.stdout)) ||
  (r.exit === GO_FATAL && only(GO_NO_PACKAGES, saidLines(`${r.stdout}\n${r.stderr}`))) ||
  (r.exit === JAIL_EXIT && only(JAIL_REFUSED, saidLines(`${r.stdout}\n${r.stderr}`))) ||
  vitestFoundNone(r);

type Verified = Extract<Stamped, { type: 'task.verified' }>;
/** The task's newest verdicts, oldest first — read off the stored `task.verified`, so a restart still knows them. */
export const newestVerdicts = (store: Pick<Store, 'events'>, taskId: string, count: number): readonly Verified[] => valuesOf(store.events(taskId, count, ['task.verified'])).filter((e): e is Verified => e.type === 'task.verified');
export const newestVerdict = (store: Pick<Store, 'events'>, taskId: string): Verified | undefined => newestVerdicts(store, taskId, 1).at(-1);

type OnBase = NonNullable<Extract<Stamped, { type: 'task.alert' }>['onBase']>;
/** **Where the newest verdict's only red was already red on the base** (`recourse.ts unrelated`): the take said so after
 *  that verdict, on its alert. Undefined where it did not, or where the store cannot say. */
export const onBaseOf = (store: Pick<Store, 'events'>, taskId: string): OnBase | undefined => {
  // The newest verdict, or a take over it, past any other alert: a PR's steps pile up on done work after its take.
  const read = newestWhere(store, taskId, { types: ['task.verified', 'task.alert'], keep: (e) => e.type === 'task.verified' || (e.type === 'task.alert' && e.onBase !== undefined), want: 1 });
  const last = read.ok ? read.value.rows.at(-1) : undefined;
  return last?.type === 'task.alert' ? last.onBase : undefined;
};

/** A red as its rows say it: a check that never ran in its own words, the rest as taken over. */
const overRed = (red: Extract<Stamped, { type: 'task.verified' }>['checks']): string => {
  const notRun = red.filter((c) => c.notChecked === true), ran = red.filter((c) => c.notChecked !== true);
  const taken = ran.length > 0 || notRun.length === 0 ? [acceptedOverRed(ran.map((c) => c.name))] : [];
  return [...taken, ...notRun.map((c) => `${c.name} ${c.evidence.split('\n')[0] ?? ''}`)].join(' · ');
};
/** What a verdict says beside a finished task's state: `ungated` where it ran nothing (row 41) — that none of the
 *  project's checks ran where the task's own did, as its contract row says it (`verify.ts gatedBy`) — `accepted over red
 *  checks: …` where it refused and the judge took the report anyway, a check that never ran in its row's own words; null for a pass. The disposition
 *  holds such a task rather than take it (`disposition.ts`), the board the front reads says it on its line
 *  (`tools/board.ts`), and the front's news says it on the done line (`front-wake.ts`): one reading for all (R7). */
export const verdictGate = (v: Pick<Extract<Stamped, { type: 'task.verified' }>, 'passed' | 'ungated' | 'checks'> | undefined, onBase?: OnBase): string | null => {
  if (v === undefined) return null;
  const red = v.checks.filter((c) => !c.ok && c.empty !== true);
  // Red for its empty branch alone, a report that claims no change was right: nothing was taken over anything.
  if (!v.passed && (red.length > 0 || v.checks.every((c) => c.empty !== true))) return onBase === undefined ? overRed(red) : redAsBefore(onBase);
  if (v.ungated !== true) return null;
  return v.checks.some((c) => c.name === 'checks' && c.evidence.startsWith(UNGATED_OWN)) ? UNGATED_OWN : UNGATED;
};
/** Whether what `verdictGate` said is that nothing of the project's vouched: no check ran, or only the task's own. */
export const saysUngated = (gate: string | null): boolean => gate === UNGATED || gate === UNGATED_OWN;
