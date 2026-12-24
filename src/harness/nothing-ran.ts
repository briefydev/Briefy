// **A test run that ran nothing** (row 41, 2026-10-01): neither the work's failure nor a pass, so it is said `ungated`
// — by the gate's verdict (`verify.ts command`) and by the row's progress watch (`progress.ts`) alike, one reading of
// a run (R7). Each runner in its own words, measured on this machine: pytest 8.4 and 9.1 exit 5 saying "no tests
// ran"; go 1.26's `go test ./...` exits 0 with every package `[no test files]` or `[no tests to run]`; cargo 1.98's
// `cargo test` exits 0 with every target's `test result: ok. 0 passed; 0 failed`. A go or cargo run counts as nothing
// only when every line it printed is one of those: a line of a run that tested something (`ok  example.com/calc
// 0.55s`, `1 passed`) or any other tool's line means something ran. In a module with no package at all — a `go.mod`
// alone — go 1.26.4 exits 1 instead, saying on stderr only `no packages to test` after a warning for each pattern that
// matched none (`base.Fatalf` in its own `test.go`): a failed check, by its exit, that ran nothing. vitest 4.1, given
// filters that match no test file, prints its `RUN` line, then on stderr `No test files found, exiting with code 1`
// and the filter, include and exclude it read, and exits 1 — or 0 under `--passWithNoTests`, a green that ran
// nothing (2026-10-14, a task's scoped test form): either is nothing ran, and only where every line is vitest's own.
// A check its jail never started ran nothing either (S168, 2026-10-16): macOS refuses a seatbelt inside a seatbelt
// (`jail-fixture.ts`), so Briefy's own suite run in a Briefy jail — a goal's check, a worker's test — wraps each check
// the verifier runs in a jail that cannot start, and that
// refusal was once an unresolved red test: an owner's card a scripted eval waited on for ten minutes.
import type { Stamped } from '../core/events.js';
import { acceptedOverRed, redAsBefore, saidLines, UNGATED, UNGATED_OWN } from '../core/words.js';
import type { Store } from '../memory/store.js';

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

/** The task's newest verdict — read off the stored `task.verified`, so a restart still knows it — or none yet. */
export const newestVerdict = (store: Pick<Store, 'events'>, taskId: string): Extract<Stamped, { type: 'task.verified' }> | undefined => {
  const newest = store.events(taskId, 1, ['task.verified']);
  const v = newest.ok ? newest.value[0] : undefined;
  return v?.type === 'task.verified' ? v : undefined;
};

type OnBase = NonNullable<Extract<Stamped, { type: 'task.alert' }>['onBase']>;
/** How many events back a task's take over its newest verdict is looked for. */
const TAKE_READ = 20;
/** **Where the newest verdict's only red was already red on the base** (`recourse.ts unrelated`): the take said so after
 *  that verdict, on its alert. Undefined where it did not, or where the store cannot say. Read newest first: the store gives oldest first. */
export const onBaseOf = (store: Pick<Store, 'events'>, taskId: string): OnBase | undefined => {
  const read = store.events(taskId, TAKE_READ, ['task.verified', 'task.alert']);
  if (!read.ok) return undefined;
  for (const e of [...read.value].reverse()) {
    if (e.type === 'task.verified') return undefined;
    if (e.type === 'task.alert' && e.onBase !== undefined) return e.onBase;
  }
  return undefined;
};

/** What a verdict says beside a finished task's state: `ungated` where it ran nothing (row 41) — that none of the
 *  project's checks ran where the task's own did, as its contract row says it (`verify.ts gatedBy`) — `accepted over red
 *  checks: …` where it refused and the judge took the report anyway (step 4, #179); null for a pass. The disposition
 *  holds such a task rather than take it (`disposition.ts`), the board the front reads says it on its line
 *  (`tools/board.ts`), and the front's news says it on the done line (`front-wake.ts`): one reading for all (R7). */
export const verdictGate = (v: Pick<Extract<Stamped, { type: 'task.verified' }>, 'passed' | 'ungated' | 'checks'> | undefined, onBase?: OnBase): string | null => {
  if (v === undefined) return null;
  const red = v.checks.filter((c) => !c.ok && c.empty !== true);
  // Red for its empty branch alone, a report that claims no change was right: nothing was taken over anything.
  if (!v.passed && (red.length > 0 || v.checks.every((c) => c.empty !== true))) return onBase === undefined ? acceptedOverRed(red.map((c) => c.name)) : redAsBefore(onBase);
  if (v.ungated !== true) return null;
  return v.checks.some((c) => c.name === 'checks' && c.evidence.startsWith(UNGATED_OWN)) ? UNGATED_OWN : UNGATED;
};
/** Whether what `verdictGate` said is that nothing of the project's vouched: no check ran, or only the task's own. */
export const saysUngated = (gate: string | null): boolean => gate === UNGATED || gate === UNGATED_OWN;
