// **Red together, green alone?** (#184, 2026-10-13; the owner's rule 9.5: "a red under load — re-run the red test files
// alone"). On 10-13 nine of ten heals of a red main failed: their tests were red in the whole suite on a loaded machine
// and green on their own, and each heal's worker ran all 6,111 tests to find out. `merge-after.ts ranIn` already runs a
// red check twice; this asks the next question of what stayed red — each failing file (`check-words.ts failingFiles`)
// run alone, one after another, by the check's own command with the file named, jailed in a checkout of its own as every
// gate here is. Every file runs alone, however many the batch left red (S253).
import { inSeries } from '../core/series.js';
import { loadedRunOf, ranNoTest } from './check-words.js';
import type { DeclaredCheck } from './checks.js';
import type { Git } from '../workers/deps.js';
import { withoutAnsi } from '../workers/filter.js';
import { runnerIn } from './merge-after.js';
import { checkoutAt } from './throwaway.js';
import type { Check } from './verify.js';

/** A package script hands on what follows `--`; a runner named directly takes the files as they are. */
const SCRIPT = /^(?:npm|pnpm|yarn)\s/u;
const quoted = (file: string): string => `'${file.replaceAll("'", "'\\''")}'`;

/** Explicit files replace Vitest's changed-only selection too: on the base nothing differs from that ref. */
export const withFiles = (run: string, files: readonly string[]): string => {
  const line = run.trim();
  const changed = /\bvitest(?:[/\\]vitest)?(?:\.mjs)?(?:\s|$)/u.test(line) && /(?:^|\s)--changed(?:[=\s]|$)/u.test(line);
  return `${line}${SCRIPT.test(line) ? ' --' : ''}${changed ? ' --no-changed' : ''} ${files.map(quoted).join(' ')}`;
};
/** Every affected file gets an isolated run, with no probe or batch-size cutoff. */
export const aloneGroups = (files: readonly string[]): readonly (readonly string[])[] => [...new Set(files)].map((f) => [f]);

export type RedCase = { readonly file: string; readonly name?: string; readonly timeout?: true };
/** vitest's ` FAIL  <file> > <case>`, or ` FAIL  <file> [ <file> ]` for a file that failed outside a case (its import, a
 *  hook), and the first line of the error under it. vitest 4 puts the case's place after the file in a jailed check's run
 *  (` FAIL  <file>:378:24 > <case>`): read as no case, ten tasks in a week were held "inconclusive" on a file red on the
 *  base with the same case (#2349, 2026-10-28). */
const FAIL_LINE = /^\s*FAIL\s+(\S+\.(?:test|spec)\.[cm]?[jt]sx?)(?::\d+){0,2}(?: > (.+?))?(?: \[ \S+ \])?$/u;
const ERROR_LINE = /^\s*(?:\w*Error:|Test timed out in )/u;
/** Read before the evidence is shortened: a case timeout gets its full name; other failures need the whole file.
 *  Keeping both targets for a mixed file prevents a recovered timeout from hiding an assertion beside it. */
export const redCasesOf = (said: string): readonly RedCase[] => {
  let pending: RedCase[] = [];
  const cases: RedCase[] = [];
  for (const line of said.split('\n')) {
    const named = FAIL_LINE.exec(line);
    if (named?.[1] !== undefined) pending.push({ file: named[1], ...(named[2] === undefined ? {} : { name: named[2].replaceAll(' > ', ' ') }) });
    else if (ERROR_LINE.test(line)) {
      const timeout = /^\s*(?:Error: )?Test timed out in \d+ms\b/u.test(line);
      cases.push(...pending.map((c): RedCase => timeout ? { ...c, timeout: true } : { file: c.file }));
      pending = [];
    }
  }
  return [...cases, ...pending.map((c) => ({ file: c.file }))];
};

/** vitest's ` ❯ <file>:<line>:<col>` (or ` ❯ <function> <file>:<line>:<col>`) under the error: where it was thrown. */
const PLACE_LINE = /^\s*❯\s.*:\d+:\d+$/u;
/** **What failed, as the run said it** (S263, 2026-10-22: a heal told to read the gate's host log was refused it three
 *  times and paused; with these lines pasted into its brief it fixed all three reds in six minutes). Each FAIL line, and
 *  under it the first error and the place it was thrown, indented; FAIL lines that share one error share the pair. */
export const redLinesOf = (said: string): readonly string[] => {
  const lines: string[] = [];
  let want: 'error' | 'place' | null = null;
  for (const line of withoutAnsi(said).split('\n')) {
    if (FAIL_LINE.test(line)) {
      lines.push(line.trim());
      want = 'error';
    } else if (want === 'error' && ERROR_LINE.test(line)) {
      lines.push(`  ${line.trim()}`);
      want = 'place';
    } else if (want === 'place' && PLACE_LINE.test(line)) {
      lines.push(`  ${line.trim()}`);
      want = null;
    }
  }
  return lines;
};

/** node's test runner under `✖ failing tests:`: `test at <file>:<line>:<col>`, its path from the run's folder, and on
 *  the next line `✖ <case> (<time>)`. Read as `file > case`. **A red already on the base was charged to the task**
 *  (the 17-job matrix, 2026-11-30: `node --test` red the same way before and after; no case was read on either side, so
 *  the throw-probe held it "inconclusive" and the verifier's card blamed the task). An absolute path differs between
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
 *  FAIL names only its file: which of its cases failed cannot be told then (the throw-probe's `based`, S259). */
export const failedCasesOf = (said: string): readonly string[] | null => {
  const lines = said.split('\n');
  const named = lines.map((line) => FAIL_LINE.exec(line)).filter((m) => m !== null);
  const node = nodeCasesOf(lines);
  return named.some((m) => m[2] === undefined) || node === null ? null : [...new Set([...named.map((m) => `${m[1] ?? ''} > ${m[2] ?? ''}`), ...node])];
};

/** A literal full case name, never a pattern supplied by a test's words. */
export const withCase = (run: string, name: string): string =>
  `${run} --testNamePattern ${quoted(`^${name.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}$`)}`;

/** A case's name as a run's name filter takes it: what follows its file, suites and case said with spaces, as vitest
 *  joins a full name (`redCasesOf`). */
const nameOf = (c: string): string => c.slice(c.indexOf(' > ') + ' > '.length).replaceAll(' > ', ' ');

/** How many failing cases one file runs alone by name on the base, each a run of its own; past them, inconclusive. */
const BY_NAME_MAX = 8;

/** Each failing case run alone by its full name on the base (`withCase`), one after another, until one is green there:
 *  that case, the change's (the throw-probe's, `throw-probe.ts onBase`). Null where none was — every one red alone
 *  proves nothing of the file's run, so is never based — or a run counted anything but that one case: a runner that took
 *  no name filter, or a name the base has no test for. */
export const byName = async (cases: readonly string[], o: { readonly run: (c: DeclaredCheck) => Promise<Check>; readonly check: DeclaredCheck }): Promise<string | null> => {
  for (const c of cases.slice(0, BY_NAME_MAX)) {
    const ran = await o.run({ ...o.check, run: withCase(o.check.run, nameOf(c)) });
    const counted = loadedRunOf(ran.evidence);
    if (counted === null || counted.passed + counted.failed !== 1) return null;
    if (ran.ok && counted.passed === 1) return c;
    if (ran.ok || counted.failed !== 1) return null;
  }
  return null;
};

/** The failing files still red when each runs alone, at `sha`: [] where all of them pass so. A checkout or a jail that
 *  cannot be had proves nothing, and every file stays red; so does a run that ran no test, green or not — it did not
 *  load (`check-words.ts ranNoTest`); a green run whose count no dialect here reads is green. `repo` is any checkout of
 *  the repo: the one run in is cut from the main one, whose packages the jail can read (`throwaway.ts checkoutAt`). */
export const stillRed = async (git: Git<string>, repo: string, o: { readonly sha: string; readonly check: DeclaredCheck; readonly files: readonly string[] }): Promise<readonly string[]> => {
  const out = await checkoutAt(git, repo, o.sha);
  if (!out.ok) return o.files;
  try {
    const run = runnerIn(out.value.dir, { whole: true });
    if (!run.ok) return o.files;
    const groups = aloneGroups(o.files);
    const ran = await inSeries(
      groups.map((files) => ({ ...o.check, run: withFiles(o.check.run, files) })),
      run.value,
    );
    return groups.flatMap((files, i) => {
      const was = ran[i];
      return was?.ok === true && !ranNoTest(was) ? [] : files;
    });
  } finally {
    await out.value.drop();
  }
};
