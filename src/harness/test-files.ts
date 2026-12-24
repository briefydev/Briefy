// Which files hold tests, and what a change did to the ones its base had: said on the verdict and to the reviewer, never a refusal.
import type { Result } from '../core/result.js';
import { daemonGit } from '../workers/daemon-git.js';

/** Anything a repo would recognise as a test file. Deliberately broad: a suite hidden in an oddly named file is still one. */
const TEST_PATH = /(^|\/)(tests?|spec|__tests__)\//iu;
const TEST_NAME = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.(py|rb)$|_test\.(go|py|rb|zig)$|_spec\.rb$|(^|\/)tests\.(rs|py)$|_tests?\.rs$/iu;
export const isTestFile = (path: string): boolean => TEST_PATH.test(path) || TEST_NAME.test(path);

/** Whether git answered no — exited 1, as `merge-base --is-ancestor` says it — rather than failed to answer. */
export const saidNo = (r: Result<string, Error>): boolean => !r.ok && 'code' in r.error && r.error.code === 1;

/** The verdict's check on them, by a name that is true whether lines went in or out; then the one an older verdict gave it. */
export const TEST_FILES = 'test files', TEST_FILES_NAMES: readonly string[] = [TEST_FILES, 'tests cut'];

/** `git diff --numstat -z` read as one line a file: `added⇥removed⇥path`, or for a moved file `added⇥removed⇥` and then
 *  its two paths. A binary file has `-` for both counts. */
const COUNTED = /(?<=^|\0)(?<added>\d+|-)\t(?<removed>\d+|-)\t(?:(?<file>[^\0]+)|\0(?<from>[^\0]+)\0(?<to>[^\0]+))\0/gu;
const countedIn = (out: string): readonly string[] => [...out.matchAll(COUNTED)].map(({ groups: g = {} }) => {
  const lines = g['added'] === '-' ? 'changed (binary)' : `-${g['removed'] ?? ''} +${g['added'] ?? ''}`;
  return g['file'] === undefined ? `${g['from'] ?? ''} moved to ${g['to'] ?? ''}, ${lines}` : `${g['file']} ${lines}`;
});

/** **Every test file the base had that the change touched**, from git's own facts and no reading of what the lines
 *  say: each one deleted, moved, or modified at all, with its line counts. `touched` holds both names of a moved file
 *  (`verify.ts touchedIn`); '' where there are none. Read through Briefy's own record of the checkout's git dir. */
export const testsTouched = async (cwd: string, base: string, touched: readonly string[]): Promise<string> => {
  const files = touched.filter(isTestFile);
  if (files.length === 0) return '';
  const at = (args: readonly string[]): ReturnType<typeof daemonGit> => daemonGit(cwd, ['diff', '--no-ext-diff', '--no-textconv', '-M', '-z', ...args, base, 'HEAD', '--', ...files.map((f) => `:(top,literal)${f}`)], { raw: true });
  const [deleted, counted] = await Promise.all([at(['--name-only', '--diff-filter=D']), at(['--numstat', '--diff-filter=MR'])]);
  if (!deleted.ok || !counted.ok) return 'git could not read what the change did to its test files';
  return [...deleted.value.split('\0').filter((f) => f !== '').map((f) => `${f} deleted`), ...countedIn(counted.value)].join(' · ');
};

/** What a verdict said of the tests that a reviewer weighs (`review-session.ts reviewLineOf`), '' where it said nothing. */
export const testsSaid = (checks: readonly { readonly name: string; readonly evidence: string; readonly warning?: boolean | undefined }[]): string =>
  checks.filter((c) => TEST_FILES_NAMES.includes(c.name) && c.warning === true).map((c) => c.evidence).join(' · ');
