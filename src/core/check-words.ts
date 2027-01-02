// **What a failed check said, in words** (task row 102). A goal's check hung 300 s on a sandbox refusal and its verdict
// read `test ✗`; a node:test failure ends on a stack and a dumped error, and the verdict that kept its tail read
// `test ✗ (diff: 'simple')`. A check stopped at its limit says so first, and what failed is read off the whole output.
import { KILL, WORKER } from '../core/budgets.js';
import { createHash } from 'node:crypto';
import type { CheckExecution, TestRun } from '../core/events.js';
import { clipMiddle, clipWords } from '../ui/paint/lay.js';
import { shortClock } from '../ui/paint/units.js';
import type { Ran } from '../harness/nothing-ran.js';
import { withoutAnsi } from '../workers/filter.js';
import { COULD_NOT_START, couldNotStart, RAN_NOTHING } from './words.js';

/** **A check stopped at its limit says so first**, whatever it printed (task row 102): a goal's `test` hung 300 s on a
 *  sandbox refusal, its last lines read as a failing test, and the chat blamed the code. */
const pastTime = (ms: number): string => `stopped at ${shortClock(ms)}${PAST_TIME}`;
const PAST_TIME = ': it ran past its time';

/** **A run's words as two runs of one thing compare**: what a clock measured is masked — a time of day, a number with
 *  a time unit, any decimal — and nothing else. A count stays, in whatever words its runner says it: 12 failing then 1
 *  is another output (`red-since.ts failureKey`, `base-red.ts`). */
export const unclocked = (said: string): string => said.replace(/(?<![\d.])(?:\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?|\d+\.\d+(?:\s?m?s\b)?|\d+\s?m?s\b)/gu, '#');

/** **Late alone**: red only by running past its time, before it named a failing file — the user's to run again or take
 *  (`recourse.ts`: "Timeouts alone are no failure to judge"), never a failure the judge may end a task on. */
export const lateAlone = (c: { readonly timedOut?: boolean; readonly failing?: readonly string[] }): boolean => c.timedOut === true && (c.failing ?? []).length === 0;

const CUT_PART = 'its run was stopped at its time limit and not all of it ran';
/** A check that ran past its time, by name, with the files it named as failing before it was cut. */
const lateWords = (c: LateCheck): string => (lateAlone(c) ? c.name : `${c.name} (${CUT_PART}; it named ${(c.failing ?? []).join(', ')} as failing)`);
type LateCheck = { readonly name: string; readonly timedOut?: boolean; readonly failing?: readonly string[] };
/** The same for a verdict's red checks (`recourse.ts timedOut`): its checks, its card, and what a retry is told. Only
 *  where none named a failure did nothing fail. */
export const lateSaid = (red: readonly LateCheck[]): { readonly late: string; readonly text: string; readonly again: string } => {
  const late = red.map(lateWords).join(', ');
  const [text, again] = red.every(lateAlone) ? [' — not failed; nothing failed', 'nothing failed: '] : ['', ''];
  return { late, text: `\`${late}\` timed out${text}`, again: `${again}${late} timed out at its cap; report again as it stands so the checks run again` };
};

/** **A red run's whole output as one key**, so two runs compare in one form whatever each keeps to show: its folder, in
 *  each spelling given (the longest first, as one may hold another), and its clock taken out. A count and every other
 *  word stay. None for a capture cut short (its cap, its time, its own words said it was done): what is missing cannot be compared. */
export const redDigest = (ran: Pick<Ran, 'exit'> & { readonly killed: boolean; readonly cut?: true }, said: string, folders: readonly string[]): { readonly digest?: string } =>
  ran.exit === null || ran.killed || ran.cut === true ? {} : { digest: outputKey(said, folders) };
/** The key of words as they are held, folder and clock taken out: two outputs held in one form compare by it. */
export const outputKey = (said: string, folders: readonly string[]): string =>
  createHash('sha256').update(unclocked([...folders].sort((a, b) => b.length - a.length).reduce((text, folder) => text.replaceAll(folder, '.'), said)).trim()).digest('hex');

/** Whether a check's evidence says it was stopped at its time limit (`failedBy`), whatever limit its repo gave it. */
export const ranPastTime = (evidence: string): boolean => evidence.startsWith(STOPPED) && evidence.split('\n')[0]?.includes(PAST_TIME) === true;
const SAID_LAST = ' — it said last: ';
/** The limit such evidence starts with, without what the check said last; '' where it was not stopped at one. */
export const stopReason = (evidence: string): string => (ranPastTime(evidence) ? evidence.split(SAID_LAST, 1)[0] ?? '' : '');

/** A stack frame, a brace, a field of a dumped error, a runner's own tally (node:test's `ℹ fail 1`), and a test that
 *  passed — `✔ returns an error for bad input`, vitest's `✓`, TAP's `ok 3 -`, a `PASS` line — which says nothing about
 *  what failed however its name reads (task row 102's review). */
const NOISE = /^(?:at\s|[{}]|ℹ|✔|✓|√|ok \d|PASS\b|[\w$]+: .*,$)/u;
/** The words that say what failed, in every runner's dialect, the surest first: a check stopped at its limit; the error
 *  or the assertion itself (node's `AssertionError`, vitest's `expected 1 to be 2`, tsc's `error TS2322`); then the
 *  marks a runner puts on what failed (`✖`, `FAIL`, go's `--- FAIL`, TAP's `not ok`). */
const STOPPED = 'stopped at ';
/** The error or the assertion itself: what a failed test's first line under its name says (`testRunOf`). */
const ASSERT = /Error\b|\berror\b|\bexpected\b|\bassert/iu;
/** Timestamped application logs can interleave a runner's header and its assertion. */
const LOG = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/u;
const RED: readonly RegExp[] = [/^stopped at /u, ASSERT, /✖|✗|×|\bFAIL|\bfailed\b|^not ok\b/iu];
const RED_LINES = 2;
const RED_CHARS = 200;
/** A test run's failed tests the pane is handed, each with its assertion line found within `WHY_LINES` rows of its name;
 *  the pane says how many more failed than it names (`tool-rows.ts runRows`), and a name too long is cut with `…`. */
const TEST_FAILURES = 8;
const WHY_LINES = 4;

/** **How many tests failed, in the runner's own count** (task row 105). node:test's tally is noise above, so a goal where
 *  4 of 33 tests failed kept only its first failure, and the chat said "1 test fails". Each runner says it its own way:
 *  this file's own line read again; jest's and vitest's `Tests:` line (never `Test Suites` or `Test Files`, which count
 *  files); node:test's `ℹ fail 4` and TAP's `# fail 4`; mocha's `4 failing`; pytest's `== 4 failed, 29 passed in 0.12s ==`
 *  and cargo's `test result: FAILED. 29 passed; 4 failed;`. **Each only as a line of its own**: read anywhere, `4 failed,`
 *  counted jest's suites that failed to run, and a test's own words (`got 2 failed, want 0`), as failed tests (row 105's
 *  review). */
const FAILED: readonly RegExp[] = [/^tests: (\d+) failed/mu, /^[ \t]*Tests:?[ \t]+(\d+) failed/mu, /^[ℹ#] fail (\d+)[ \t]*$/mu, /^[ \t]*(\d+) failing\b/mu, /^[ \t]*(\d+) fail[ \t]*$/mu, /^=*[ \t]*(\d+) failed(?:,| in )/mu, /^test result: \w+\. \d+ passed; (\d+) failed;/mu];
const PASSED: readonly RegExp[] = [/^tests: \d+ failed, (\d+) passed/mu, /^[ \t]*Tests:?[ \t].*?\b(\d+) passed/mu, /^[ℹ#] pass (\d+)[ \t]*$/mu, /^[ \t]*(\d+) passing\b/mu, /^[ \t]*(\d+) pass[ \t]*$/mu, /^=*[ \t]*(?:\d+ failed, )?(\d+) passed(?:,| in )/mu, /^test result: \w+\. (\d+) passed;/mu];

/** The count the first of `ways` that finds any says: every line of it added up, as cargo prints one `test result:` per
 *  test binary — its unit tests first, often `0 failed`, then the ones that failed (row 105's review). */
const countIn = (text: string, ways: readonly RegExp[]): number | null => {
  for (const way of ways) {
    const all = [...text.matchAll(new RegExp(way.source, `g${way.flags}`))];
    if (all.length > 0) return all.reduce((sum, m) => sum + Number(m[1] ?? '0'), 0);
  }
  return null;
};

/** **What `steady.ts alone` puts before a failing file's run alone**: the check's evidence holds the whole run with the
 *  change, then each failing file run again by itself. Those reruns are the same tests counted again, so a count read
 *  across them said `tests: 2 failed, 7 passed` where the run had 1 failed and 5 passed (the third 17-job matrix,
 *  2026-11-30). */
export const ALONE_RUN = '\n· not green alone either, so not the load\'s — ';
/** The run with the change, without the reruns of its failing files alone that follow it. */
const firstRun = (text: string): string => text.split(ALONE_RUN, 1)[0] ?? text;

/** `tests: 4 failed, 29 passed`, or null where the output counts no failed test. Only the run with the change counts. */
const tallyOf = (all: string): string | null => {
  const text = firstRun(all);
  const failed = countIn(text, FAILED);
  if (failed === null || failed === 0) return null;
  const passed = countIn(text, PASSED);
  return `tests: ${String(failed)} failed${passed === null ? '' : `, ${String(passed)} passed`}`;
};

/** **A test run, read off its output and never its command** (design #286 slice 9, block 5): a runner's own count line
 *  above says it is one — vitest's `Tests  2 failed | 18 passed (20)`, jest's `Tests:`, node's `ℹ pass`, pytest's and
 *  cargo's summaries — and the pane draws its counts and the tests that failed, not a head without its totals. */
const MS_PER_S = 1000;
/** How long it took, where the runner says: vitest's `Duration  64.42s`, jest's `Time:  0.173 s`, node's
 *  `ℹ duration_ms 54.19`, pytest's `== 1 failed, 1 passed in 0.02s ==`, cargo's `…; finished in 0.00s`. */
const TOOK: readonly RegExp[] = [
  /^[ \t]*Duration[ \t]+(?<n>\d+(?:\.\d+)?)(?<u>ms|s)\b/u,
  /^Time:[ \t]+(?<n>\d+(?:\.\d+)?) ?(?<u>ms|s)\b/u,
  /^ℹ duration_ms (?<n>\d+(?:\.\d+)?)$/u,
  /^=+ \d+ (?:passed|failed)\b[^=]* in (?<n>\d+(?:\.\d+)?)(?<u>s) =+$/u,
  /^test result: [^;]*;[^\n]*; finished in (?<n>\d+(?:\.\d+)?)(?<u>s)$/u,
];
/** node:test's name row for a test that failed, `✖ name (0.4ms)`. */
const NODE_FAILED = /^[ \t]*✖ (?<name>\S.*) \(\d[\d.]*ms\)$/u;
/** A failed test's name row: vitest's ` FAIL  file > suite > name` (a file alone is no test), jest's `● suite › name`
 *  (never its `● Console`), node's `✖ name (0.4ms)`, cargo's `---- name stdout ----`, and pytest's
 *  `FAILED file::name - why`, which says why on the same row. */
const FAILURE: readonly RegExp[] = [
  /^[ \t]*FAIL[ \t]+(?<name>\S[^>\n]* > .*)$/u,
  /^[ \t]*● (?!Console$)(?<name>\S.*)$/u,
  NODE_FAILED,
  /^---- (?<name>\S+) stdout ----$/u,
  /^FAILED (?<name>\S+)(?: - (?<why>.*))?$/u,
];

const tookIn = (lines: readonly string[]): number | undefined => {
  for (const line of lines) {
    const took = TOOK.map((way) => way.exec(line)?.groups).find((g) => g?.['n'] !== undefined);
    if (took !== undefined) return Number(took['n']) * (took['u'] === 's' ? MS_PER_S : 1);
  }
  return undefined;
};

const nameIn = (line: string): { readonly name: string; readonly why: string } | null => {
  const g = FAILURE.map((way) => way.exec(line)?.groups).find((m) => m?.['name'] !== undefined);
  return g === undefined ? null : { name: g['name'] ?? '', why: g['why'] ?? '' };
};

/** The first assertion line under a failed test's name, within a few rows of it and before the next name. */
const whyUnder = (lines: readonly string[], from: number): string => {
  let read = 0;
  for (let i = from + 1; i < lines.length && read < WHY_LINES; i += 1) {
    const line = (lines[i] ?? '').trim();
    if (line !== '' && nameIn(line) !== null) return '';
    if (LOG.test(line)) continue;
    if (line !== '' && ASSERT.test(line)) return line;
    if (line !== '') read += 1;
  }
  return '';
};

/** Each failed test once, where it was first named, with the first why any of its rows had: node names a failure
 *  twice, inline with no why and again under `✖ failing tests:` with its assertion. */
const failuresIn = (lines: readonly string[]): TestRun['failures'] => {
  const found = new Map<string, string>();
  for (const [i, line] of lines.entries()) {
    const named = nameIn(line);
    if (named === null || found.get(named.name)) continue;
    found.set(named.name, named.why === '' ? whyUnder(lines, i) : named.why);
  }
  return [...found].slice(0, TEST_FAILURES).map(([name, why]) => ({ name: clipMiddle(name, WORKER.resultLineChars), why: clipWords(why, WORKER.resultLineChars) }));
};

/** **Python's own unittest counts its run too** (the 17-job matrix, 2026-11-30): a plain folder has no pytest, and two
 *  reviews' checks ran `python3 -m unittest`, whose `Ran 1 test in 0.003s` above `OK` or `FAILED (failures=1, errors=1)`
 *  no line above read, so a check that ran and passed was held as one that loaded nothing. It names a failed test as
 *  `FAIL: test_x (mod.Case.test_x)` or `ERROR: …`. */
const UNITTEST_RAN = /^Ran (\d+) tests? in (\d+(?:\.\d+)?)s[ \t]*$/mu;
const UNITTEST_END = /^(?:OK|FAILED)(?: \(([^)\n]*)\))?[ \t]*$/mu;
const UNITTEST_FAILED = /^(?:FAIL|ERROR): (\S.*)$/gmu;
const unittestRunOf = (text: string): TestRun | null => {
  const ran = UNITTEST_RAN.exec(text);
  const end = ran === null ? null : UNITTEST_END.exec(text.slice(ran.index));
  if (ran === null || end === null) return null;
  const said = new Map((end[1] ?? '').split(',').map((pair) => pair.trim().split('=')).map(([key, n]) => [key ?? '', Number(n ?? '0')]));
  const n = (key: string): number => said.get(key) ?? 0;
  const failed = n('failures') + n('errors') + n('unexpected_successes');
  const passed = Math.max(0, Number(ran[1]) - failed - n('skipped') - n('expected_failures'));
  const failures = [...text.matchAll(UNITTEST_FAILED)].slice(0, TEST_FAILURES).map((m) => ({ name: clipMiddle(m[1] ?? '', WORKER.resultLineChars), why: '' }));
  return { passed, failed, ms: Number(ran[2]) * MS_PER_S, failures };
};

/** The run a command's whole output was, or null where no runner counted anything in it. */
export const testRunOf = (all: string): TestRun | null => {
  const text = firstRun(all);
  const failed = countIn(text, FAILED);
  const passed = countIn(text, PASSED);
  if (failed === null && passed === null) return unittestRunOf(text);
  const lines = text.split('\n');
  const ms = tookIn(lines);
  return { passed: passed ?? 0, failed: failed ?? 0, ...(ms === undefined ? {} : { ms }), failures: failed === null || failed === 0 ? [] : failuresIn(lines) };
};

/** The run a command's output was where it counted a test; null where it counted none. **A run that counted no test
 *  did not load**, whatever it exited (S156, 2026-10-16): a runner that found nothing to run exits 0, and its green
 *  proves nothing of the files it was named. */
export const loadedRunOf = (text: string): TestRun | null => {
  const n = testRunOf(text);
  return n === null || n.passed + n.failed === 0 ? null : n;
};

/** A green run's words, with its count in them. Bun and jest count their tests on stderr: with stdout alone such a run
 *  showed no count and read as one that loaded no test (the quick review's check, 2026-11-11). Stdout alone stays
 *  wherever it holds the count, so a counted runner's stderr noise stays out. `said` is stdout and stderr together. */
export const countedOutput = (stdout: string, said: string): string => (loadedRunOf(stdout) === null && loadedRunOf(said) !== null ? said : stdout);

const markedFiles = (lines: readonly string[], prefix: string): string[] => [...new Set(lines.filter((line) => line.startsWith(prefix)).map((line) => line.slice(prefix.length)))];
const RAN_MARKER = 'briefy-test-ran ';
/** **A run that tested nothing, as its check's row**, its last words `last`: one its runner says ran no test (`nothing`,
 *  `harness/nothing-ran.ts`) is a note. One whose program never started, where no test was counted before it, is not
 *  checked and still holds the work; with a count it is the red it is. Null for any other run. */
export const idleRow = (r: Ran, last: string, nothing: (r: Ran) => boolean): { readonly ok: boolean; readonly ungated?: true; readonly notChecked?: true; readonly exit?: number | null; readonly evidence: string; readonly lead?: string } | null => {
  if (nothing(r)) return { ok: true, ungated: true, evidence: `${RAN_NOTHING}: ${last}` };
  const said = `${r.stdout}\n${r.stderr}`, counted = loadedRunOf(said) !== null || executionOf(said).ran.length > 0;
  return couldNotStart(r.exit) && !counted ? { ok: false, notChecked: true, exit: r.exit, ...led(`${COULD_NOT_START}: `, last) } : null;
};

/** Read whole runner output before its tail is cut. A module start or a picked file proves no case ran. */
export const executionOf = (text: string): CheckExecution => {
  const lines = withoutAnsi(text).split('\n');
  const ran = markedFiles(lines, RAN_MARKER);
  return { ran, setupFailed: markedFiles(lines, 'briefy-test-setup ').filter((file) => !ran.includes(file)), leftOut: [] };
};
/** The files whose cases a review's own check printed, also where its runner indents what a test prints: blanks before
 *  the marker on its own line, nothing else. Apart from `executionOf`, whose list lets green tests refute a finding. */
export const printedCases = (text: string): readonly string[] => markedFiles(withoutAnsi(text).split('\n').map((line) => line.replace(/^[ \t]+/u, '')), RAN_MARKER);

/** The lists a check's run recorded, on the report and the task row. **No list recorded is no line**: a runner without
 *  the marker (`node --test`) has three empty lists, and `tests run: none recorded` then stood under a card that said
 *  `11 passed` (2026-11-27). `tests run:` leads whenever a line is said, since the board's detail splits on it; an
 *  empty setup or left-out list is left unsaid. */
export const executionLines = (checks: readonly { readonly execution?: CheckExecution | undefined }[]): readonly string[] => {
  const known = checks.flatMap((c) => c.execution === undefined ? [] : [c.execution]);
  const list = (key: keyof CheckExecution): string => [...new Set(known.flatMap((e) => e[key]))].join(', ');
  const ran = list('ran'), setup = list('setupFailed'), left = list('leftOut');
  if (ran === '' && setup === '' && left === '') return [];
  return [`tests run: ${ran === '' ? 'none' : ran}`, ...(setup === '' ? [] : [`setup failed: ${setup}`]), ...(left === '' ? [] : [`left out: ${left}`])];
};

/** **A program that died on an uncaught error says so in a shape of its own**: node's caret under the throwing line and
 *  then the error by its name, python's `Traceback (most recent call last):` and then the same. A line that only holds
 *  the word, or an error a passing test logged, has neither shape. The worker pane reads it off a command's output the
 *  way it reads a test run (`worker-rows.ts`): `node --test money.test.js 2>&1 | head -20` exits 0 whatever node did,
 *  and its crash on a missing module stood under a green dot (2026-11-27). */
const ERROR_NAMED = /^[\w.]*(?:Error|Exception)(?: \[\w+\])?: \S/u;
const CARET = /^\s*\^+\s*$/u;
const TRACEBACK = /^Traceback \(most recent call last\):\s*$/u;
/** Where in `said` — the lines of a run that say anything — the error it died on stands, in that shape; -1 where none. */
const crashLine = (said: readonly string[]): number =>
  said.findIndex((line, i) => ERROR_NAMED.test(line) && (CARET.test(said[i - 1] ?? '') || said.slice(0, i).some((above) => TRACEBACK.test(above))));
export const crashedIn = (lines: readonly string[]): boolean => crashLine(lines.filter((line) => line.trim() !== '')) !== -1;

/** **Whether a check's run ran no test**: its runner said so (`ungated`, `nothing-ran.ts ranNothing`), it counted none
 *  (`loadedRunOf`), or it said nothing at all. A run in a dialect no count here reads — go's `ok pkg 0.01s`,
 *  playwright's `3 passed (2s)`, rspec's `3 examples, 0 failures` — that says neither is no proof it ran none, and is
 *  read by its exit (task #471's review: a file green alone under one stayed red, and was healed). */
export const ranNoTest = (c: { readonly evidence: string; readonly ungated?: true }): boolean => {
  if (c.ungated === true) return true;
  const n = testRunOf(c.evidence);
  return n === null ? c.evidence.trim() === '' : n.passed + n.failed === 0;
};

/** A run that never reached an assertion: the test is what failed, not the code. */
export const UNLOADED = /Cannot find module|ERR_MODULE_NOT_FOUND|SyntaxError|No test files? found|ModuleNotFoundError|ImportError|command not found|Failed to load|error TS\d{4}/u;

/** Jest's `Test Suites:` and vitest's `Test Files` line: a count of files, which the tally says better where there is one;
 *  where there is none (a suite that failed to run), the line is what failed. */
const SUITES = /^Test (?:Suites:|Files)\s/u;
/** A runner's own count line: said once, as the tally, never again as what failed. */
const counts = (line: string): boolean => !line.startsWith(STOPPED) && (SUITES.test(line) || FAILED.some((way) => way.test(line)));

/** consoleFull puts both locations immediately after each header, before snippets and its summary table. */
const CLONE_LINES = 3;
const CLONE_LOCATION = /^(?:- )?[^\n]+ \[\d+:\d+ - \d+:\d+\](?: \(\d+ lines, \d+ tokens\))?$/u;

/** Keep a runner's test header beside its assertion, before unrelated errors or counts. */
const namedLines = (rows: readonly string[], most: number): readonly string[] => {
  const found = new Map<string, readonly string[]>();
  for (const [i, line] of rows.entries()) {
    const named = nameIn(line);
    if (named === null) continue;
    const why = named.why || whyUnder(rows, i);
    if (why !== '') found.set(named.name, [line, ...(named.why === '' ? [why] : [])]);
  }
  return [...found.values()].slice(0, most).flat();
};

/** **The lines that say what failed, wherever in a check's output they are** (task row 102): a node:test failure ends
 *  on a stack and a dumped error, so its last 600 characters held no word of the assertion, and a verdict kept
 *  `test ✗ (diff: 'simple')`. Every complete clone pair is one line, without the short failure-line caps. `most`: how
 *  many failed tests, or failure lines where none is named, in place of those caps. */
export const failureLines = (all: string, most?: number): readonly string[] => {
  const text = firstRun(all);
  const tally = tallyOf(text);
  const rows = text.split('\n').map((l) => l.trim());
  const clones = rows.flatMap((line, i) => {
    if (!line.startsWith('Clone found (')) return [];
    const block = rows.slice(i, i + CLONE_LINES);
    return block.length === CLONE_LINES && block.slice(1).every((place) => CLONE_LOCATION.test(place)) ? [block.join(' ')] : [];
  });
  const named = namedLines(rows, most ?? TEST_FAILURES);
  // Without a named failure, timestamped errors may be the only diagnostic.
  const lines = [...new Set(rows.filter((l) => !named.includes(l)).map((l) => l.slice(0, RED_CHARS)))].filter((l) => l !== '' && !NOISE.test(l) && (named.length === 0 || !LOG.test(l)) && (tally === null || !counts(l)));
  const red = (named.length === 0 ? RED : [ASSERT]).flatMap((way) => lines.filter((l) => way.test(l))).filter((l, i, all) => all.indexOf(l) === i).slice(0, most ?? RED_LINES);
  if (named.length > 0) return [...rows.filter((l) => l.startsWith(STOPPED)), ...named, ...(tally === null ? [] : [tally]), ...red.filter((l) => !l.startsWith(STOPPED)), ...clones];
  // The count comes after a time limit's line and before what failed (task row 105).
  return tally === null ? [...clones, ...red] : [...red.filter((l) => l.startsWith(STOPPED)), tally, ...red.filter((l) => !l.startsWith(STOPPED)), ...clones];
};

/** Its last words, after the lines that say what failed where those are earlier than the last words reach. */
const withRed = (last: string, red: readonly string[]): string => (red.every((l) => last.includes(l)) ? last : `${red.join('\n')}\n…\n${last}`);

/** **vitest's Startup Error, whole** (task #2859, 2026-10-29: `reviveInvokeError`, then silence to the 5-minute cap).
 *  vitest 4.1 prints its banner, the error, two blank lines, then calls `process.exit()` (`vitest/dist/chunks/cac.*.js
 *  start`); a run that printed that and still sits there has said all it will. The banner is its divider line alone
 *  (`⎯… Startup Error …⎯`), so a test named "Startup Error" never ends a run. The error, once printed whole; else null. */
const STARTUP_BANNER = ' Startup Error ';
const STARTUP = /^(?=.*⎯)⎯* Startup Error ⎯*\n([\s\S]*?)\n\n\n/mu;
export const vitestStartupError = (said: string): string | null => {
  if (!said.includes(STARTUP_BANNER)) return null;
  const error = STARTUP.exec(withoutAnsi(said))?.[1]?.trim();
  return error === undefined || error === '' ? null : error;
};
/** What a check ended at vitest's Startup Error says before the error. */
const STARTUP_SAID = 'vitest could not start (Startup Error), ended there, not at its cap: ';
/** A red check's words: all it says (`evidence`); of them `lead`, what Briefy says before the run's own, which a line
 *  quoted from the run keeps in front; and `words`, the run's own, as kept, whatever is later said before or after them. */
type Led = { readonly evidence: string; readonly lead?: string; readonly words?: string };
const led = (lead: string, words: string): Led => ({ evidence: `${lead}${words}`, words, ...(lead === '' ? {} : { lead }) });
/** Of a failed check, the lines the refusal card shows: up to ten of the failures it named, else its last ten lines. The judge reads twenty. */
const CARD_TAIL = 10;
/** The refusal card's words (`recourse.ts cardOf`): the checks that failed, then each with its lines and what else `said`
 *  of its run. No task number and no word about the keys: the dialog's chip and each of its rows say those. */
export const refusalCard = <C extends Failed & { readonly name: string }>(refused: readonly C[], said: (c: C) => string): string =>
  [`the verifier refused the report — ${refused.map((c) => `\`${c.name}\``).join(', ')} failed`, ...refused.map((c) => [`${c.name}:`, ...failedLines(c, CARD_TAIL), said(c)].filter((line) => line !== '').join('\n'))].join('\n');
/** A check as a receipt keeps it: without `words`, `lead` and `caseKeys`, which the failed row, the card and the round's key read, never a receipt. */
export const keptBody = (c: object): string => JSON.stringify(c, (key, value: unknown) => (key === 'words' || key === 'lead' || key === 'caseKeys' ? undefined : value));
/** `front` said before a check's words, and before its lead with them, so a line quoted from the run keeps it in front. */
export const ledWith = <C extends Led>(c: C, front: string): C => ({ ...c, evidence: `${front}${c.evidence}`, lead: `${front}${c.lead ?? ''}` });

const STARTUP_CHARS = 600;

/** Why a check failed: what it said failed and its own last words, after the limit where it hit one. One that failed
 *  saying nothing is said by its exit: the error's own message is the whole jailed command line, the sandbox's profile
 *  and all — a page of the jail where one word of the check belonged (rooms task row 4). */
export const failedBy = (ran: Ran & { readonly killed: boolean; readonly cut?: true }, said: string, last: string, ms: number = KILL.verifyTimeoutMs): Led => {
  // Ended at vitest's Startup Error (`check-lane.ts until`): that error is what it said, not its tail.
  const startup = ran.cut === true ? vitestStartupError(said) : null;
  if (startup !== null) return led(STARTUP_SAID, startup.slice(0, STARTUP_CHARS));
  const told = withRed(last, failureLines(said));
  if (ran.killed) return told === '' ? led(pastTime(ms), '') : led(`${pastTime(ms)}${SAID_LAST}`, told);
  return told === '' ? { evidence: `${ran.exit !== null ? `exited ${String(ran.exit)}` : 'did not run'}, saying nothing` } : led('', told);
};

const SHA_CHARS = 8;
/** **A failed check newer than the branch it judges** (S109, 2026-10-15): it landed on the landing branch after the task
 *  forked, so the branch may lack what it runs — #253's `screens` said only "exited 1, saying nothing". Said with the
 *  commit that added it, the fork point, and what to do; what the check itself said stays after. */
export const landedAfter = (o: { readonly name: string; readonly added: string; readonly fork: string }): string =>
  `${o.name} was added to the landing branch at ${o.added.slice(0, SHA_CHARS)}, after this branch forked at ${o.fork.slice(0, SHA_CHARS)}, so this branch may lack what it runs — merge the landing branch into this branch and report again · it said: `;

/** **Which test files failed, in the runner's own words** (#184, 2026-10-13: a red main's brief kept 1 of its 14 failing
 *  files, and its worker ran all 6,111 tests to find the rest). vitest's and jest's ` FAIL  <file> > …`, one line per
 *  failed test (read off this repo's own run, 2026-10-14); node's `test at <file>:<line>:<col>` under its failing tests
 *  (node 24.18). vitest names some only as ` ❯ <file>:<line>:<col>` under the error or, for an unhandled error,
 *  `This error originated in "<file>" test file` (#776, S211): both were held on "named no failing test file". Another
 *  runner names none here, and its check is read as it always was. */
const TEST_FILE = String.raw`(\S+\.(?:test|spec)\.[cm]?[jt]sx?)`;
const FAILED_FILE: readonly RegExp[] = [
  new RegExp(String.raw`^\s*FAIL\s+${TEST_FILE}(?:\s|$)`, 'u'),
  /^test at (\S+\.[cm]?[jt]sx?):\d+:\d+$/u,
  new RegExp(String.raw`^\s*❯\s+${TEST_FILE}(?::\d+){0,2}(?:\s|$)`, 'u'),
  new RegExp(String.raw`This error originated in "${TEST_FILE}" test file`, 'u'),
];
export const failingFiles = (said: string): readonly string[] => [...new Set(said.split('\n').flatMap((line) => FAILED_FILE.flatMap((way) => way.exec(line)?.[1] ?? [])))];
/** A red check's failing files as a field of the check, absent where it named none. */
export const failingOf = (said: string): { readonly failing?: readonly string[] } => {
  const failing = failingFiles(said);
  return failing.length === 0 ? {} : { failing };
};

/** vitest's ` FAIL  <file> > <case>`, or ` FAIL  <file> [ <file> ]` for a file that failed outside a case (its import, a
 *  hook), and the first line of the error under it. vitest 4 puts the case's place after the file in a jailed check's run
 *  (` FAIL  <file>:378:24 > <case>`): read as no case, ten tasks in a week were held "inconclusive" on a file red on the
 *  base with the same case (#2349, 2026-10-28). */
export const FAIL_LINE = /^\s*FAIL\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?)(?::\d+){0,2}(?: > (.+?))?(?: \[ \S+ \])?$/u;

/** node's test runner under `✖ failing tests:`: `test at <file>:<line>:<col>`, its path from the run's folder, and on
 *  the next line `✖ <case> (<time>)`. Read as `file > case`. **A red already on the base was charged to the task**
 *  (the 17-job matrix, 2026-11-30: `node --test` red the same way before and after; no case was read on either side, so
 *  the verifier's card blamed the task). An absolute path differs between
 *  the two checkouts, so it is no name to compare: null, as a FAIL line with no case is, and as a file that did not load. */
const NODE_AT = /^\s*test at (\S+?):\d+:\d+$/u;
const NODE_CASE = /^\s*✖ (.+?) \(\d[\d.]*m?s\)$/u;
/** The case a `test at` line and the line under it name: '' where they name none, null where its name cannot be told. A
 *  file node could not load is counted as a test named by its own path: no case of it, as a FAIL line of a file alone. */
const nodeCaseAt = (line: string, next: string): string | null => {
  const at = NODE_AT.exec(line)?.[1];
  const name = at === undefined ? undefined : NODE_CASE.exec(next)?.[1];
  if (at === undefined || name === undefined) return '';
  return at.startsWith('/') || at.startsWith('file:') || name === at ? null : `${at} > ${name}`;
};
const nodeCasesOf = (lines: readonly string[]): readonly string[] | null => {
  const cases = lines.map((line, i) => nodeCaseAt(line, lines[i + 1] ?? ''));
  return cases.includes(null) ? null : cases.filter((c): c is string => c !== null && c !== '');
};

/** Every case a run said failed, once, by its full name — `file > suite > case` — whatever it failed of. Null where a
 *  FAIL names only its file: which of its cases failed cannot be told then (S259). */
export const failedCasesOf = (said: string): readonly string[] | null => {
  const lines = said.split('\n');
  const named = lines.map((line) => FAIL_LINE.exec(line)).filter((m) => m !== null);
  const node = nodeCasesOf(lines);
  return named.some((m) => m[2] === undefined) || node === null ? null : [...new Set([...named.map((m) => `${m[1] ?? ''} > ${m[2] ?? ''}`), ...node])];
};

/** The line vitest puts after each failure's block, counting the failures (`⎯…[1/2]⎯`), and before each section. */
const SEPARATOR = '⎯';
/** A line that ends a case's block: the runner's separator or its tally. */
const endsBlock = (line: string): boolean => line.trimStart().startsWith(SEPARATOR) || counts(line.trim());
/** **Each failed case's block, as one key**: all the run printed under its FAIL line, to the runner's separator, the next
 *  case or its tally, with only the clock masked (`unclocked`). The separator and the tally count the failures, old ones
 *  too, so they stay out. FAIL lines with only blank lines between them share the block under them (`redLinesOf`); a case
 *  with nothing printed under it has no key, so a later block of it counts. A hash per case, so nothing
 *  large travels with the check; the same case named twice keeps its first block. */
export const caseBlocks = (said: string): ReadonlyMap<string, string> => {
  const keys = new Map<string, string>(), open: string[] = [], body: string[] = [];
  let printed = false;
  const close = (): void => {
    const key = printed ? createHash('sha256').update(unclocked(body.join('\n')).trim()).digest('hex') : null;
    for (const c of open) if (key !== null && !keys.has(c)) keys.set(c, key);
    [open.length, body.length, printed] = [0, 0, false];
  };
  for (const line of withoutAnsi(said).split('\n')) {
    const named = FAIL_LINE.test(line) ? (failedCasesOf(line) ?? []) : null;
    if (named !== null && printed) close();
    if (named !== null) open.push(...named);
    else if (endsBlock(line)) close();
    else if (open.length > 0) { body.push(line); printed ||= line.trim() !== ''; }
  }
  close();
  return keys;
};

type Failed = Led & { readonly failedCases?: readonly string[] | null };
const oneLine = (text: string): string => text.split('\n').map((line) => line.trim()).filter((line) => line !== '').join(' · ');
/** What a red check failed, in one line: Briefy's lead, then the run's first named failure with how many more, else the
 *  last line the run printed. A check with no words of a run's own, red by Briefy's word alone, says its first line. */
export const failedLine = (c: Failed): string => {
  const names = c.failedCases ?? [], [first] = names, words = c.words?.trim();
  if (first !== undefined) return oneLine(`${c.lead ?? ''}${first}${names.length > 1 ? ` and ${String(names.length - 1)} more` : ''}`);
  return words === undefined ? (c.evidence.split('\n')[0] ?? '') : oneLine(`${c.lead ?? ''}${words.split('\n').at(-1) ?? ''}`);
};
/** The same as lines: Briefy's lead, then each named failure up to `shown` with how many more, else the last `shown`
 *  lines of the run's own words. A check with no words of a run's own says the last `shown` lines of all it says. */
export const failedLines = (c: Failed, shown: number): readonly string[] => {
  const names = c.failedCases ?? [], lead = c.lead === undefined || c.words === undefined ? [] : c.lead.trimEnd().split('\n');
  const words = (c.words ?? c.evidence).trim();
  if (names.length === 0) return [...lead, ...(words === '' ? [] : words.split('\n').slice(-shown))];
  return [...lead, ...(names.length <= shown ? names : [...names.slice(0, shown), `and ${String(names.length - shown)} more failing cases`])];
};
