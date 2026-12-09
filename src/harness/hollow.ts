// The hollow pass (M16 16.4a): a check goes green because the thing that could fail was removed. Every other
// gate in the verifier assumes the suite still means something — delete the failing test and `npm test` is green,
// the report is honest, the reviewer sees a small clean diff, and the mechanism the whole product rests on has
// been defeated without anyone lying.
//
// Three readings of the same idea, all cheap, all done against the base commit rather than against a claim:
// the suite did not shrink, and the work stayed where it was briefed. The third — a `done_when` the worker
// graded itself, reported as unverified rather than ticked — is gone: since M17 E1 every criterion a task
// carries is a command `harness/verify.ts` runs, so there is no ungraded tick left to report.
import { posix } from 'node:path';
import { HOLLOW } from '../core/budgets.js';
import { attempt, type Result } from '../core/result.js';
import { daemonGit, defaultBranch } from '../workers/daemon-git.js';
import type { Report } from '../workers/report.js';
import { caseNames, casesIn, count, IN_SOURCE, IN_TESTS, importsOf, inSource, JS, suiteOf, testAliases, withAliases, type Cases } from './cases.js';
import { assertionLines, changedPins, changedPinsText } from './assertion-pins.js';

/** Anything a repo would recognise as a test file. Deliberately broad: a suite hidden in an oddly named file is
 *  still a suite, and counting a non-test file costs nothing because both sides are counted the same way. */
const TEST_PATH = /(^|\/)(tests?|spec|__tests__)\//iu;
const TEST_NAME = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.(py|rb)$|_test\.(go|py|rb|zig)$|_spec\.rb$|(^|\/)tests\.(rs|py)$|_tests?\.rs$/iu;
export const isTestFile = (path: string): boolean => TEST_PATH.test(path) || TEST_NAME.test(path);

/** What a test *reads* rather than runs: the expected output in `testdata/`, a snapshot, a fixture, a mock, the
 *  `conftest.py` a Python suite takes its fixtures from. Not a test file — there are no cases in one to count — but
 *  written by the tester it is as much the bar as the assertion that reads it, and a builder that changes the
 *  expected output has moved the bar without touching a test (R20 pass 8, filed). */
const TEST_READS = /(^|\/)(testdata|fixtures|__fixtures__|__snapshots__|__mocks__)\/|\.snap$|(^|\/)conftest\.py$/iu;

/** What the tester's guard holds of the paths the tester committed (P10): its test files, then what they read — and
 *  nothing else. A stub it left so an import resolves is the builder's to fill in, and so is any source file, which is
 *  also why a test living in a source file (a Rust `mod tests`, an in-source suite) is not held here: the builder must
 *  edit that very file. Its cases are held one by one, by their text (`caseTextsAt`, strays row 4 C).
 *
 *  **What a test reads is held only beside a test** (R20 review of this change). A commit of a golden file and a
 *  `mod tests` read as "tests committed": the guard passed with the tests deleted, and the finish said they were
 *  untouched. With no test file there are no tests to hold, and none are claimed. Tests first, so the two a line
 *  names are tests. */
export const testerWrote = (paths: readonly string[]): readonly string[] => {
  const tests = paths.filter(isTestFile);
  return tests.length === 0 ? [] : [...tests, ...paths.filter((p) => !isTestFile(p) && TEST_READS.test(p))];
};

/** Git, bounded (§25.97, strays N3): every read this pass makes holds at most `HOLLOW.readBytes` and waits at most
 *  `HOLLOW.readMs`. Null where git did not hand the whole answer over. Through Briefy's own record of the checkout's
 *  git dir (§1.51): the checkout is the worker's, and so is its `.git`. */
const git = async (cwd: string, args: readonly string[]): Promise<string | null> => {
  const r = await daemonGit(cwd, args, { raw: true, maxBuffer: HOLLOW.readBytes, timeout: HOLLOW.readMs });
  return r.ok ? r.value : null;
};

/** One side of a file as a commit holds it: its text, '' where the commit holds no such file — or why it could not be
 *  read. **Unread is never empty** (§25.97): a failed read returned '', so a file git could not read at HEAD was
 *  every case removed, and one past the buffer on both sides hid a deletion. */
type Side = { readonly text: string } | { readonly unread: string };

/** `ls-tree -l`: mode, type, blob and size, before the tab and the path. The size of a blob git no longer holds is
 *  `BAD` (measured, git 2.50.1), and a listing this cannot read is not an absent file either. */
const ENTRY = /^\d+ (\w+) ([0-9a-f]+) +(\S+)\t/u;

const UNREAD: Side = { unread: 'git could not read it' };

/** What a listing says of one path: a blob to read, or already the side — only an empty listing is a file the
 *  commit does not have, and a tree or a submodule at the path is no file's text either. */
const entryOf = (listed: string | null): Side | { readonly blob: string; readonly size: number } => {
  if (listed === '') return { text: '' };
  const [, type = '', blob = '', size = ''] = (listed === null ? null : ENTRY.exec(listed)) ?? [];
  if (type === '') return UNREAD;
  return type === 'blob' ? { blob, size: Number(size) } : { text: '' };
};

/** The size is asked before the bytes, so a file past the cap costs a listing and not its contents. */
const readAt = async (cwd: string, ref: string, path: string): Promise<Side> => {
  const entry = entryOf(await git(cwd, ['ls-tree', '-l', '-z', ref, '--', path]));
  if (!('blob' in entry)) return entry;
  if (entry.size > HOLLOW.readBytes) return { unread: `${String(entry.size)} bytes, past the ${String(HOLLOW.readBytes)} one read may hold` };
  const text = await git(cwd, ['cat-file', 'blob', entry.blob]);
  return text === null ? UNREAD : { text };
};

/** A `package.json` git cannot read is read as none, as it was before the cap: past it is no manifest. */
const textAt = async (cwd: string, ref: string, path: string): Promise<string> => {
  const side = await readAt(cwd, ref, path);
  return 'text' in side ? side.text : '';
};

/** A diff's removed lines and its added lines: the two sides of the change, and all of it a case can be in. */
const hunksOf = (diff: string): readonly [string, string] => {
  const lines = diff.split('\n');
  const at = lines.findIndex((l) => l.startsWith('@@'));
  const side = (sign: string): string => (at < 0 ? '' : lines.slice(at).filter((l) => l.startsWith(sign)).map((l) => l.slice(1)).join('\n'));
  return [side('-'), side('+')];
};

/** **A file past the cap is counted from its diff** — an honest edit to a big file is a small change, counted exactly
 *  as a small file is. Only when the change is past the cap too, or git cannot read it, is the file not counted, and
 *  then it says why. Colour, an external diff, a text conversion, and an attribute or `core.bigFileThreshold` that
 *  calls the file binary are the checkout's to set, and each is overridden here: the binary one left
 *  "Binary files differ" with no hunk, and a deleted case was no case lost (R20 hl-verify review). */
const sidesOf = async (cwd: string, range: Range, path: string): Promise<readonly [string, string] | Uncounted> => {
  const [before, after] = await Promise.all([readAt(cwd, range.from, path), readAt(cwd, range.to, path)]);
  if ('text' in before && 'text' in after) return [before.text, after.text];
  const diff = await git(cwd, ['diff', '--text', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=0', range.from, range.to, '--', path]);
  if (diff !== null) return hunksOf(diff);
  return { why: `${[before, after].flatMap((side) => ('unread' in side ? [side.unread] : [])).join('; ')} — nor its diff`, before };
};

/** Why a file was not counted, and its side at `from`: whether a case was there to lose is read from that side. */
type Uncounted = { readonly why: string; readonly before: Side };

type Range = { readonly from: string; readonly to: string };

/** `changed`: cases the tester wrote that the file no longer holds as written (`verify.ts`, strays row 4 C). `unread`:
 *  why this file's cases could not be counted — '' when they were. */
export type SuiteChange = { readonly path: string; readonly cases: number; readonly neutralised: number; readonly changed: number; readonly unread: string };

/** Every language a case is spelled in, by extension. */
const spelledIn = (path: string): Cases | undefined => [...IN_SOURCE, ...IN_TESTS].find((l) => l.path.test(path));

/** How this file's cases are counted — its spelling, and the part of each side that is the suite — or null when
 *  it holds no suite on either side. */
export const casesOf = (path: string, sides: readonly [string, string]): { readonly lang: Cases; readonly sides: readonly [string, string] } | null => {
  if (isTestFile(path)) return { lang: spelledIn(path) ?? JS, sides };
  const lang = inSource(path);
  if (lang === undefined) return null;
  const suites = [suiteOf(sides[0], lang.marker), suiteOf(sides[1], lang.marker)] as const;
  return suites.some((t) => lang.cases(t).length > 0) ? { lang, sides: suites } : null;
};

const mayHoldTests = (path: string): boolean => isTestFile(path) || IN_SOURCE.some((l) => l.path.test(path));

/** **A file that could not be counted is held as one that shrank** (§25.97): refused unless the report accounts for
 *  it on that file. A guard that passes when it cannot look is not one (`verify.ts` `editedSince`), and a count of
 *  zero would be the claim that nothing was lost. Only where every line could be a case, though: a test file in a
 *  language that spells one, or a source file whose case is unmistakable. A big `tests/fixtures/*.json` has no case
 *  in it to lose, and a generated module past the cap is no suite until its code opens one. */
const wholeSuite = (path: string): boolean => (isTestFile(path) ? spelledIn(path) !== undefined : IN_SOURCE.some((l) => l.path.test(path) && l.marker === null));

/** Whether git answered no — exited 1, as `grep -q` and `merge-base --is-ancestor` say it — rather than failed to
 *  answer: killed at its timeout, past its buffer, an object it could not read. Those are no answer at all. */
export const saidNo = (r: Result<string, Error>): boolean => !r.ok && 'code' in r.error && r.error.code === 1;

/** **Held only where the base had a case to lose** (R20 hl-verify review): a test file the base did not have was
 *  refused on its build and every one after, and a module regenerated past the cap with no case on either side was
 *  "the suite shrank". A side that was read is counted; a source file's side past the cap is searched for its
 *  spelling by `git grep`, which holds no blob — a test file's, whose JS spelling a POSIX pattern cannot say, and any
 *  side git could not search, is held as before. */
const hadCase = async (cwd: string, ref: string, path: string, before: Side): Promise<boolean> => {
  const lang = isTestFile(path) ? spelledIn(path) : inSource(path);
  if ('text' in before) return lang !== undefined && lang.cases(before.text).length > 0;
  const grep = isTestFile(path) ? undefined : inSource(path)?.grep;
  if (grep === undefined) return true;
  return !saidNo(await daemonGit(cwd, ['grep', '-q', '--text', '-E', '-e', grep, ref, '--', path], { timeout: HOLLOW.readMs }));
};

/** What is left of `from` once each of `take` has matched one of it off — counted, not searched (row 41): a search of
 *  what was left for each line cost the square of a diff's lines. */
export const without = (from: readonly string[], take: readonly string[]): readonly string[] => {
  const left = new Map<string, number>();
  for (const text of take) left.set(text, (left.get(text) ?? 0) + 1);
  return from.filter((text) => {
    const n = left.get(text) ?? 0;
    if (n > 0) left.set(text, n - 1);
    return n <= 0;
  });
};

/** The files a relative import may name, as TypeScript resolves one: `./x.js` is `./x.ts` written for its output. */
const SOURCE_OF: Readonly<Record<string, string>> = { '.js': '.ts', '.mjs': '.mts', '.cjs': '.cts', '.jsx': '.tsx' };
const modulesFor = (path: string, spec: string): readonly string[] => {
  const at = posix.join(posix.dirname(path), spec);
  const ext = posix.extname(at);
  const source = SOURCE_OF[ext];
  if (source !== undefined) return [`${at.slice(0, -ext.length)}${source}`, at];
  return ext === '' ? [`${at}.ts`, `${at}.tsx`, `${at}.js`, `${at}/index.ts`] : [at];
};

/** The text of the first of these paths a commit holds — '' where it holds none, or could not be read. */
const firstHeld = async (cwd: string, ref: string, paths: readonly string[]): Promise<string> =>
  (await Promise.all(paths.map((p) => readAt(cwd, ref, p)))).map((side) => ('text' in side ? side.text : '')).find((t) => t !== '') ?? '';

/** Whether a text calls this name with a title, as a case is called. */
const calledAsCase = (text: string, name: string): boolean => new RegExp(`(?<![.\\w])${name}\\s*\\(\\s*['"\`]`, 'u').test(text);

/** **The names one side of a JS file binds to a case** (S91): its own, `const maybe = it.skipIf(…)`, and each it
 *  imports from a module of the same commit that binds one — `onHost` from `jail-fixture.ts` — by the name the side
 *  calls it. Without them `it(` made `onHost(` was a case removed, and every worker that did it wrote "skip" on the
 *  file to get past. Only a module whose import the side calls with a title is read: a suite's helpers
 *  cost no read. */
export const aliasesAt = async (cwd: string, ref: string, path: string, text: string): Promise<readonly string[]> => {
  const called = importsOf(text).filter((i) => i.from.startsWith('.') && calledAsCase(text, i.local));
  const modules = [...new Set(called.map((i) => i.from))];
  const bound = new Map(await Promise.all(modules.map(async (from) => [from, new Set(testAliases(await firstHeld(cwd, ref, modulesFor(path, from))))] as const)));
  return [...testAliases(text), ...called.filter((i) => bound.get(i.from)?.has(i.name) === true).map((i) => i.local)];
};

/** One side of a file as its cases are read: the commit it is at, its whole text, and the part of it that is a suite. */
type SideRead = { readonly ref: string; readonly text: string; readonly suite: string };

/** Each case one side holds, by name — spelt as the language spells one, or by a name the side binds to one. */
const namesOf = async (cwd: string, path: string, side: SideRead, lang: Cases): Promise<readonly string[]> =>
  caseNames(side.suite, lang.cases === JS.cases ? withAliases(lang, await aliasesAt(cwd, side.ref, path, side.text)) : lang);

/** A file's change, with the names of the cases it lost and of those it gained: what a move is matched by. */
type Counted = SuiteChange & { readonly gone: readonly string[]; readonly came: readonly string[] };

/** What happened to the suite in one path between two commits: cases lost, cases neutralised — or null where it
 *  holds no suite on either side, so a count of files is a count of files with tests. */
const changeIn = async (cwd: string, range: Range, path: string): Promise<Counted | null> => {
  const sides = await sidesOf(cwd, range, path);
  if ('why' in sides) return wholeSuite(path) && (await hadCase(cwd, range.from, path, sides.before)) ? { path, cases: 0, neutralised: 0, changed: 0, unread: sides.why, gone: [], came: [] } : null;
  const read = casesOf(path, sides);
  if (read === null) return null;
  const { lang, sides: [was, is] } = read;
  const [before, after] = await Promise.all([namesOf(cwd, path, { ref: range.from, text: sides[0], suite: was }, lang), namesOf(cwd, path, { ref: range.to, text: sides[1], suite: is }, lang)]);
  const neutralised = count(is, lang.neutralised) - count(was, lang.neutralised);
  return { path, cases: after.length - before.length, neutralised, changed: 0, unread: '', gone: without(before, after), came: without(after, before) };
};

const suitesIn = async (cwd: string, range: Range, paths: readonly string[]): Promise<readonly Counted[]> =>
  (await Promise.all(paths.filter(mayHoldTests).map((path) => changeIn(cwd, range, path)))).filter((d) => d !== null);

/** **A case moved to another file is the same case** (S87): each file was counted alone, so a case taken out of one
 *  test file into another was one removed from the first. Each case a file lost is matched by name to one a file of the
 *  change gained, but only while that file grew by more than it has taken in already: a case added anywhere never
 *  hides one deleted, and a file that lost one of its own to take one in grew by none. */
const movesMatched = (changes: readonly Counted[]): readonly SuiteChange[] => {
  const room = changes.map((d) => Math.max(d.cases, 0));
  // Each name's homes: a file for each case of that name it gained, in order. A file whose room ran out has none again,
  // so a name's cursor passes it once (row 41).
  const homes = new Map<string, number[]>();
  const cursor = new Map<string, number>();
  changes.forEach((d, k) => {
    for (const name of d.cases > 0 ? d.came : []) {
      const at = homes.get(name);
      if (at === undefined) homes.set(name, [k]);
      else at.push(k);
    }
  });
  const housed = (name: string): boolean => {
    const at = homes.get(name) ?? [];
    let i = cursor.get(name) ?? 0;
    while (i < at.length && (room[at[i] ?? 0] ?? 0) <= 0) i += 1;
    const k = at[i];
    cursor.set(name, k === undefined ? i : i + 1);
    if (k !== undefined) room[k] = (room[k] ?? 0) - 1;
    return k !== undefined;
  };
  const excused = changes.map((d) => {
    let moved = 0;
    for (const name of d.gone) if (moved < -d.cases && housed(name)) moved += 1;
    return moved;
  });
  return changes.map((d, i) => ({ path: d.path, cases: d.cases + (excused[i] ?? 0) - (Math.max(d.cases, 0) - (room[i] ?? 0)), neutralised: d.neutralised, changed: d.changed, unread: d.unread }));
};

/** One line git said, trimmed — '' where it said nothing or could not answer. */
const lineOf = async (cwd: string, args: readonly string[]): Promise<string> => (await git(cwd, args))?.trim() ?? '';

/** **The main this branch merged, and where its base stood on main** (S175): the range main moved in on its own, or
 *  null where the branch merged no main newer than its base. Main is the commit HEAD shares with the default branch —
 *  locally or at `origin`, whichever the branch merged later — so a main that moved on since is never read: its tip
 *  is no part of the branch. Where the branch's own first commit is in that main — the branch landed there, or *is*
 *  main — what main moved holds the branch's own work, and none of it is set aside. **Only git's no sets main aside**
 *  (#532 review): the ancestry read is bounded like every other, and one that timed out or failed is no answer — read
 *  as "not in main" it excused the branch's own removals as main's — so it sets nothing aside. */
const mainMerged = async (cwd: string, base: string): Promise<Range | null> => {
  const name = await defaultBranch(cwd);
  const refs = (await lineOf(cwd, ['for-each-ref', '--format=%(refname)', `refs/heads/${name}`, `refs/remotes/origin/${name}`])).split('\n').filter((r) => r !== '');
  const to = refs.length === 0 ? '' : await lineOf(cwd, ['merge-base', 'HEAD', ...refs]);
  const from = to === '' ? '' : await lineOf(cwd, ['merge-base', base, to]);
  if (from === '' || from === to) return null;
  const first = (await lineOf(cwd, ['rev-list', '--first-parent', `${base}..HEAD`])).split('\n').at(-1) ?? '';
  if (first === '') return null;
  return saidNo(await daemonGit(cwd, ['merge-base', '--is-ancestor', first, to], { maxBuffer: HOLLOW.readBytes, timeout: HOLLOW.readMs })) ? { from, to } : null;
};

/** What happened to every suite the branch touched — in its test files, and inside its source files.
 *
 *  **What main moved is main's** (S175): g27 merged main at 40e062a3, where #523 had turned main-watch's,
 *  merge-after's, prove's and pr-gate's jail-red cases from `it(` into `onHost(`, and its check read them as cases
 *  the goal removed. So what main itself did to a file between the base and the main the branch merged is taken off
 *  what the base-to-HEAD reading says the branch did — the same as reading the branch from that main. A case the
 *  branch removed is still one lost, main's moves aside, and a side either reading could not count is held whole.
 *  An `onHost(` the file imports is a case since S91, so that conversion no longer reads as one removed at all; what
 *  this still holds is main's own deletions and moves. Each reading matches its moves between files first (S87). */
export const suiteDelta = async (cwd: string, base: string, changed: readonly string[]): Promise<readonly SuiteChange[]> => {
  const [counted, moved] = await Promise.all([suitesIn(cwd, { from: base, to: 'HEAD' }, changed), mainMerged(cwd, base)]);
  const own = movesMatched(counted);
  if (moved === null) return own;
  const touched = new Set((await lineOf(cwd, ['diff', '--name-only', '-z', '--no-renames', moved.from, moved.to])).split('\0'));
  const mains = new Map(movesMatched(await suitesIn(cwd, moved, own.map((d) => d.path).filter((p) => touched.has(p)))).map((d) => [d.path, d]));
  return own.map((d) => {
    const main = mains.get(d.path);
    return main === undefined || d.unread !== '' || main.unread !== '' ? d : { ...d, cases: d.cases - main.cases, neutralised: d.neutralised - main.neutralised };
  });
};

/** The source files a range added cases to (P10): tests the tester wrote where no guard can hold them, which the
 *  row and the builder are told of rather than left to find. */
export const testsAddedInSource = async (cwd: string, from: string, to: string, paths: readonly string[]): Promise<readonly string[]> =>
  (await suitesIn(cwd, { from, to }, paths.filter((p) => !isTestFile(p)))).filter((d) => d.cases > 0).map((d) => d.path);

/** The cases one source file holds at a commit, each as its text (strays row 4 C) — or why the file could not be read.
 *  What `verify.ts` holds a tester's in-source cases by, since a count cannot see one weakened in place. */
export const caseTextsAt = async (cwd: string, ref: string, path: string): Promise<readonly string[] | string> => {
  const lang = inSource(path);
  const side = await readAt(cwd, ref, path);
  if ('unread' in side) return side.unread;
  return lang === undefined ? [] : casesIn(side.text, lang);
};

/** Whether HEAD holds `path` as `ref` does, by blob — a file past the cap compared without reading it. */
export const sameBlob = async (cwd: string, ref: string, path: string): Promise<boolean> => {
  const [at = '', head] = (await git(cwd, ['rev-parse', `${ref}:${path}`, `HEAD:${path}`]))?.split('\n') ?? [];
  return at !== '' && at === head;
};

export type Verdict = { readonly ok: boolean; readonly evidence: string };

/** The suite may grow, and it may be rearranged. It may not get smaller or quieter without the report saying so
 *  — a worker that removes a test says which one and why, in `changes`, and that is a claim a human can weigh.
 *  Silence is the failure being caught here. */
/** Did the report account for *this file's* suite shrinking? The escape hatch has to be narrow or it is not a
 *  gate at all. The first cut accepted any `decisions` entry containing the word "test" — and `REPORT_PROMPT`
 *  asks every worker for decisions, so "ran the tests after each change", the single most likely thing a coding
 *  worker writes, excused deleting any suite anywhere (R20 review). It also accepted a note on an unrelated
 *  file.
 *
 *  So: the note must be on the very file that shrank, and it must say something was removed. A worker that
 *  deliberately deletes a test can say so about the file it deleted it from; nothing else gets through. */
const accountedFor = (path: string, report: Report): boolean => report.changes.some((c) => samePath(c.path, path) && REMOVAL.test(c.note));

/** `mov`/`renam` since tests can live in a source file (R20 review): taking a suite out into a test file of its own
 *  leaves the source file with fewer cases, and "moved" on that file is the honest note. */
const REMOVAL = /\b(remov|delet|drop|skip|retir|replac|mov|renam)\w*\b/iu;

/** Report paths and git paths differ by prefix often enough that an exact match is too strict. */
const samePath = (a: string, b: string): boolean => a === b || a.endsWith(b) || b.endsWith(a);

/** What one file's suite lost, in the words the verdict names it by. */
const lossOf = (d: SuiteChange): string =>
  [
    d.cases < 0 ? `${String(-d.cases)} cases removed` : '',
    d.neutralised > 0 ? `${String(d.neutralised)} skipped` : '',
    d.changed > 0 ? `${String(d.changed)} of the tester’s cases changed` : '',
    d.unread === '' ? '' : `not counted (${d.unread})`,
  ]
    .filter((s) => s !== '')
    .join(', ');

/** The hollow pass's two checks by name, and the words its verdict opens with when the suite shrank (`testsSaid`). */
export const SUITE_HELD = 'suite held';
export const ASSERTIONS = 'assertions';
const SHRANK = 'the suite shrank';

export const suiteHeld = (deltas: readonly SuiteChange[], report: Report): Verdict => {
  const lost = deltas.filter((d) => lossOf(d) !== '');
  if (lost.length === 0) return { ok: true, evidence: `${String(deltas.length)} file${deltas.length === 1 ? '' : 's'} with tests touched, no cases lost` };
  const unexplained = lost.filter((d) => !accountedFor(d.path, report));
  const detail = (ds: readonly SuiteChange[]): string => ds.map((d) => `${d.path}: ${lossOf(d)}`).join(' · ');
  return unexplained.length === 0
    ? { ok: true, evidence: `${SHRANK} and the report says so, file by file: ${detail(lost)}` }
    : { ok: false, evidence: `${SHRANK} and nothing says why — a check that went green while the suite got smaller, or that nobody could count, is not a pass: ${detail(unexplained)}` };
};

/** **A test loosened in place** (plan review S2): `toBe(3)` made `toBeDefined()`, or an `expect` taken out of a case
 *  that stays, keeps every case, so the suite pass cannot see it. Each test file's assertion lines the base held that
 *  HEAD does not, spacing aside — a **warning**, said on the verdict and to the reviewer, never a refusal: an honest
 *  rename rewrites them too. A file `deltas` already names as shrunk is the suite pass's; one git cannot read is left
 *  out. Null where none was rewritten. */
export const assertionsDropped = async (cwd: string, base: string, changed: readonly string[], context: { readonly deltas: readonly SuiteChange[]; /** The task's request lines, its spec left out. */ readonly request?: string }): Promise<string | null> => {
  const said = new Set(context.deltas.filter((d) => lossOf(d) !== '').map((d) => d.path));
  const read = await Promise.all(changed.filter((p) => isTestFile(p) && !said.has(p)).map(async (path) => {
    const sides = await sidesOf(cwd, { from: base, to: 'HEAD' }, path);
    const lost = 'why' in sides ? [] : without(assertionLines(sides[0]), assertionLines(sides[1]));
    const patch = lost.length === 0 ? '' : await git(cwd, ['diff', '--text', '--no-color', '--no-ext-diff', '--no-textconv', '--unified=0', base, 'HEAD', '--', path]);
    return { path, lost: lost.length, pins: changedPins(path, patch ?? '', lost) };
  }));
  const lost = read.filter((f) => f.lost > 0);
  if (lost.length === 0) return null;
  const summary = lost.map((f) => `${f.path}: ${String(f.lost)} assertion line${f.lost === 1 ? '' : 's'} rewritten or removed`).join(' · ');
  return `${summary}\n${changedPinsText(lost.flatMap((f) => f.pins), context.request ?? '', lost.reduce((sum, f) => sum + f.lost, 0))}`;
};

/** What a verdict said of the tests that a reviewer weighs (`review-session.ts reviewLineOf`): a shrink the report
 *  accounted for, and assertions rewritten. '' where it said neither. */
export const testsSaid = (checks: readonly { readonly name: string; readonly evidence: string }[]): string =>
  checks.filter((c) => (c.name === SUITE_HELD && c.evidence.startsWith(SHRANK)) || c.name === ASSERTIONS).map((c) => `${c.name}: ${c.evidence}`).join(' · ');

/** **The runner loosened instead of the tests** (P10, §25.79 row 5) — the same hollow pass one level up. A builder
 *  that may not edit the tester's files can still make them never run: seen live, `package.json`'s `test` script
 *  edited. What is read here is what changed; what is refused is `verify.ts`'s to say, and it is deliberately narrow.
 *
 *  - **A package script the checks run** is read as it was and as it is, followed through `pre`/`post` and through
 *    one script running another. Refusing every change to one refused honest work (R20 review): a repo fresh from
 *    `npm init` has `echo "Error: no test specified" && exit 1` as its test script, and a builder that makes the
 *    tester's tests run at all *must* change it. So only a script that stops naming a test runner is refused.
 *  - **A runner's configuration file is named, never refused.** `vitest.config.ts`, `pytest.ini`, a `Makefile`
 *    carry what honest builds do need — an alias for a new module, a setup file, an environment — and a gate that
 *    fires on honest work is worse than none (the scope-containment lesson below). Named on the verdict, it is in
 *    front of the owner and the reviewer before anything merges. */
const RUNNER_CONFIG = /(^|\/)((vitest|vite|jest|ava|playwright|karma|cypress)\.(config|workspace)\.[cm]?[jt]s|\.mocharc(\.[a-z]+)?|\.nycrc(\.[a-z]+)?|pytest\.ini|conftest\.py|tox\.ini|setup\.cfg|pyproject\.toml|bunfig\.toml|Makefile)$/u;
export const isRunnerConfig = (path: string): boolean => RUNNER_CONFIG.test(path);

const MANAGERS: ReadonlySet<string> = new Set(['npm', 'pnpm', 'yarn', 'bun']);
const RUN_VERBS: ReadonlySet<string> = new Set(['run', 'run-script']);
const TEST_VERBS: ReadonlySet<string> = new Set(['t', 'test']);
/** The managers where a bare script name is a run: `pnpm lint`, `yarn test`. */
const IMPLICIT_RUN: ReadonlySet<string> = new Set(['pnpm', 'yarn']);
/** A shell's own separators between the commands of one check line. */
const STAGES = /&&|\|\||[;|]/u;

/** The package script one command runs, or null: `npm test`, `npm run -s lint`, `pnpm lint`, `yarn test`. `bun
 *  test` is bun's own runner rather than a script, so its configuration is what counts there. */
const scriptOf = (stage: string): string | null => {
  const [head = '', ...rest] = stage.trim().split(/\s+/u).filter((w) => !w.startsWith('-'));
  return MANAGERS.has(head) ? scriptAfter(head, rest) : null;
};

const scriptAfter = (head: string, [verb = '', name = '']: readonly string[]): string | null => {
  if (RUN_VERBS.has(verb)) return name === '' ? null : name;
  if (TEST_VERBS.has(verb)) return head === 'bun' ? null : 'test';
  return IMPLICIT_RUN.has(head) && verb !== '' ? verb : null;
};

const scriptsIn = (text: string): Readonly<Record<string, string>> => {
  const parsed = attemptJson(text);
  const scripts: unknown = typeof parsed === 'object' && parsed !== null ? Object.fromEntries(Object.entries(parsed))['scripts'] : null;
  if (typeof scripts !== 'object' || scripts === null) return {};
  return Object.fromEntries(Object.entries(scripts).filter((e): e is [string, string] => typeof e[1] === 'string'));
};

const attemptJson = (text: string): unknown => {
  const r = attempt((): unknown => JSON.parse(text));
  return r.ok ? r.value : null;
};

/** Every script a set of commands reaches under these scripts: the named ones, their `pre`/`post`, and whatever
 *  they run in turn. */
const reached = (commands: readonly string[], scripts: readonly Readonly<Record<string, string>>[]): ReadonlySet<string> => {
  const seen = new Set<string>();
  const walk = (line: string): void => {
    for (const name of line.split(STAGES).map(scriptOf)) {
      if (name === null || seen.has(name)) continue;
      for (const n of [name, `pre${name}`, `post${name}`]) seen.add(n);
      for (const s of scripts) walk(s[name] ?? '');
    }
  };
  for (const c of commands) walk(c);
  return seen;
};

/** A package script as it was and as it is — '' where it did not exist. */
export type ScriptMove = { readonly name: string; readonly was: string; readonly is: string };

/** The package scripts these commands run that differ between `from` and HEAD — none when `package.json` did not
 *  change at all, which is nearly every task. The root `package.json` only: it is the one a bare `npm test` reads. */
export const scriptsMoved = async (cwd: string, from: string, commands: readonly string[]): Promise<readonly ScriptMove[]> => {
  const [before, after] = await Promise.all([textAt(cwd, from, 'package.json'), textAt(cwd, 'HEAD', 'package.json')]);
  if (before === after) return [];
  const was = scriptsIn(before);
  const is = scriptsIn(after);
  return [...reached(commands, [was, is])].filter((n) => was[n] !== is[n]).map((name) => ({ name, was: was[name] ?? '', is: is[name] ?? '' }));
};

// **Scope containment is deliberately not here.** The first cut of 16.4a judged "the diff stayed inside the
// briefed paths" at top-level-area granularity, and an R20 review measured what it actually did on real briefs:
// `rewrite the parser in Node.js` refused every change (`Node.js` parsed as a path); `add a lint script to
// package.json` refused the lockfile; a task briefed on any root file made that filename the whole allowed area
// and refused all of `src`. Worse, it read a *prohibition* as permission — `Constraint: do not touch src/legacy`
// widened the allowed set to include `src`.
//
// A refused verification costs real worker legs and then fails the task, so a gate that fires on honest work is
// worse than no gate: it teaches the developer to distrust the mechanism the other two checks depend on. The
// idea is sound and the implementation was not, and "briefed paths" needs a real source — the paths the brief
// *structurally* names (16.1's frame), not a regex over prose. It comes back with that, or not at all.
