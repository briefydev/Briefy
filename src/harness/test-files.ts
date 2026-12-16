// Which files hold tests, and what a change took out of them: said on the verdict and to the reviewer, never a refusal.
import type { Result } from '../core/result.js';
import { daemonGit } from '../workers/daemon-git.js';

/** Anything a repo would recognise as a test file. Deliberately broad: a suite hidden in an oddly named file is still one. */
const TEST_PATH = /(^|\/)(tests?|spec|__tests__)\//iu;
const TEST_NAME = /\.(test|spec)\.[cm]?[jt]sx?$|(^|\/)test_[^/]+\.(py|rb)$|_test\.(go|py|rb|zig)$|_spec\.rb$|(^|\/)tests\.(rs|py)$|_tests?\.rs$/iu;
export const isTestFile = (path: string): boolean => TEST_PATH.test(path) || TEST_NAME.test(path);

/** Whether git answered no — exited 1, as `merge-base --is-ancestor` says it — rather than failed to answer. */
export const saidNo = (r: Result<string, Error>): boolean => !r.ok && 'code' in r.error && r.error.code === 1;

/** The verdict's check on them, by name. */
export const TESTS_CUT = 'tests cut';

/** The test files among `changed` that the change deleted, or took more lines out of than it put in, with git's own
 *  counts; '' where there are none. Read through Briefy's own record of the checkout's git dir, as every read of it is. */
export const testsCut = async (cwd: string, base: string, changed: readonly string[]): Promise<string> => {
  const files = changed.filter(isTestFile);
  if (files.length === 0) return '';
  const at = (args: readonly string[]): ReturnType<typeof daemonGit> => daemonGit(cwd, ['diff', '--no-ext-diff', '--no-textconv', ...args, base, 'HEAD', '--', ...files.map((f) => `:(top,literal)${f}`)], { raw: true });
  const [deleted, counted] = await Promise.all([at(['--name-only', '--diff-filter=D', '-z']), at(['--numstat', '-z', '--diff-filter=M'])]);
  if (!deleted.ok || !counted.ok) return 'git could not read what the change did to its test files';
  const gone = deleted.value.split('\0').filter((f) => f !== '').map((f) => `${f} deleted`);
  const shorter = counted.value.split('\0').flatMap((line) => {
    const [added = '', removed = '', file = ''] = line.split('\t');
    return Number(removed) > Number(added) ? [`${file} ${removed} lines out, ${added} in`] : [];
  });
  return [...gone, ...shorter].join(' · ');
};

/** What a verdict said of the tests that a reviewer weighs (`review-session.ts reviewLineOf`), '' where it said nothing. */
export const testsSaid = (checks: readonly { readonly name: string; readonly evidence: string; readonly warning?: boolean | undefined }[]): string =>
  checks.filter((c) => c.name === TESTS_CUT && c.warning === true).map((c) => c.evidence).join(' · ');
