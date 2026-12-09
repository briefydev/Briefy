// **Tests that would notice** (task row 32, lever 6). The tester writes the acceptance tests before the builder starts
// (P10) and the verifier proves they pass — but a test that passes on the change may pass on a broken change too.
// Mutation testing asks the sharper question: break the work on purpose, and see whether a test goes red. Meta's ACH
// (FSE 2025) ran it with LLM-written mutants and engineers kept 73 % of the tests it wrote; SWT-bench (NeurIPS 2024)
// found generated tests that discriminate double a coding agent's precision. Here the mutants are deterministic and
// few: one operator flipped on a line the builder added (`<` → `<=`, `===` → `!==`, `&&` → `||`, `+` → `-`,
// `true` → `false`), at most `MAX` of them spread over the change, each run against the repo's own test check and put
// back. A mutant every test survives is a line no test pins: said on the verdict as a warning — never a refusal, the
// work is green — and handed to the reviewer, whose missing-test finding is then about a named line.
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { daemonGit } from '../workers/daemon-git.js';
import { TEST_FILE } from './steady.js';
import type { Store } from '../memory/store.js';
import type { Check } from './verify.js';

export type Mutant = { readonly path: string; readonly line: number; readonly from: string; readonly to: string; readonly text: string };

/** At most this many mutants per verification: each one is a full run of the test check. */
const MAX = 3;
const MUTANTS = 'mutants';
const CODE = /\.(?:[cm]?[jt]sx?|py|go|rb|java|rs|kt|swift)$/u;
const COMMENT = /^\s*(?:\/\/|#|\*|\/\*)/u;
const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;

/** Operator flips, tried in order on a line; the first that applies makes its mutant. Spaced where the bare token
 *  would also match an arrow (`=>`) or a sign, and whole words for the booleans. */
const FLIPS: readonly (readonly [RegExp, string, string])[] = [
  [/===/u, '===', '!=='],
  [/!==/u, '!==', '==='],
  [/<=/u, '<=', '<'],
  [/>=/u, '>=', '>'],
  [/ < /u, '<', '<='],
  [/ > /u, '>', '>='],
  [/&&/u, '&&', '||'],
  [/\|\|/u, '||', '&&'],
  [/ \+ /u, '+', '-'],
  [/ - /u, '-', '+'],
  [/\btrue\b/u, 'true', 'false'],
  [/\bfalse\b/u, 'false', 'true'],
];

const flipped = (path: string, line: number, text: string): Mutant | null => {
  const flip = FLIPS.find(([re]) => re.test(text));
  if (flip === undefined) return null;
  const [re, from, to] = flip;
  return { path, line, from, to, text: text.replace(re, (hit) => hit.replace(from, to)) };
};

/** A line worth breaking: added to a source file that is not a test, and not a comment. */
const breakable = (path: string, text: string): boolean => CODE.test(path) && !TEST_FILE.test(path) && !COMMENT.test(text);

/** Where a diff line moves the reading: the file it names, the line a hunk starts at. */
const NEW_FILE = '+++ ';
const fileOf = (l: string): string => (l.startsWith(`${NEW_FILE}b/`) ? l.slice(`${NEW_FILE}b/`.length) : '');

/** Every mutant the added lines of a `git diff -U0` allow, one per line, in source files that are not tests. */
export const mutantsOf = (diff: string): readonly Mutant[] => {
  const found: Mutant[] = [];
  let path = '';
  let at = 0;
  for (const l of diff.split('\n')) {
    const hunk = HUNK.exec(l);
    if (l.startsWith(NEW_FILE)) path = fileOf(l);
    else if (hunk !== null) at = Number(hunk[1]);
    else if (l.startsWith('+') && path !== '') {
      const m = breakable(path, l.slice(1)) ? flipped(path, at, l.slice(1)) : null;
      if (m !== null) found.push(m);
      at += 1;
    }
  }
  return found;
};

/** `MAX` of them, spread over the change rather than the first few lines of its first file. */
export const spread = (all: readonly Mutant[]): readonly Mutant[] => (all.length <= MAX ? all : Array.from({ length: MAX }, (_, i) => all[Math.floor((i * all.length) / MAX)]).filter((m): m is Mutant => m !== undefined));

export const said = (m: Mutant): string => `${m.path}:${String(m.line)} \`${m.from}\` → \`${m.to}\``;

/** One mutant in place, the tests run, the file put back whatever happened: whether a test went red. */
const killed = async (cwd: string, m: Mutant, testsPass: () => Promise<boolean>): Promise<boolean> => {
  const file = join(cwd, m.path);
  const was = await readFile(file, 'utf8');
  const lines = was.split('\n');
  lines[m.line - 1] = m.text;
  try {
    await writeFile(file, lines.join('\n'));
    return !(await testsPass());
  } finally {
    await writeFile(file, was);
  }
};

/** The check: null where there is nothing to mutate — no tester, no test check, no flippable line. */
export const mutantsCheck = async (o: { readonly cwd: string; readonly from: string; readonly testsPass: () => Promise<boolean> }): Promise<Check | null> => {
  const diff = await daemonGit(o.cwd, ['diff', '-U0', '--no-color', `${o.from}..HEAD`]);
  const chosen = spread(diff.ok ? mutantsOf(diff.value) : []);
  if (chosen.length === 0) return null;
  const lived: Mutant[] = [];
  for (const m of chosen) if (!(await killed(o.cwd, m, o.testsPass))) lived.push(m);
  const of = `${String(chosen.length - lived.length)} of ${String(chosen.length)}`;
  if (lived.length === 0) return { name: MUTANTS, ok: true, evidence: `the tests caught ${of} deliberate breaks of the change` };
  return { name: MUTANTS, ok: true, warning: true, evidence: `warning: the tests caught ${of} deliberate breaks — no test pins:\n${lived.map(said).join('\n')}` };
};

/** When the check runs at all: a tester wrote first (`tested`), everything else is already green, and the repo has a
 *  test check to run — without one, every mutant would "survive" a suite that never ran. */
export const mutantsFor = async (o: { readonly cwd: string; readonly from: string; readonly tested: string; readonly green: boolean; readonly tests: readonly (() => Promise<boolean>)[] }): Promise<readonly Check[]> => {
  if (o.tested === '' || !o.green || o.tests.length === 0) return [];
  const c = await mutantsCheck({ cwd: o.cwd, from: o.from, testsPass: async () => (await Promise.all(o.tests.map((t) => t()))).every(Boolean) });
  return c === null ? [] : [c];
};

/** The breaks the task's newest verdict says no test caught, one `path:line` line each — what the reviewer is handed
 *  (`review.ts reviewLineOf`). Read off the stored `task.verified`, so a review filed after a restart still has them. */
export const untestedOf = (store: Pick<Store, 'events'>, taskId: string): readonly string[] => {
  const seen = store.events(taskId, 1, ['task.verified']);
  const last = seen.ok ? seen.value.at(-1) : undefined;
  const c = last?.type === 'task.verified' ? last.checks.find((x) => x.name === MUTANTS && x.warning === true) : undefined;
  return c === undefined ? [] : c.evidence.split('\n').slice(1);
};

/** What the reviewer is asked about them: what the verdict says of them (the header), a warning on a named line — a nit,
 *  never a must-fix, unless the request itself asks for that test (decision 21, 2026-11-16: two of the six must-fix that
 *  filed bench fix rounds that day were this line). */
export const pinsAsked = (untested: readonly string[]): readonly string[] =>
  untested.length === 0 ? [] : [`The tests still pass with these lines deliberately broken, so no test pins them — a warning, never a refusal: a missing test there is a nit on that line unless the request itself asks for that test: ${untested.join(' · ')}`];
