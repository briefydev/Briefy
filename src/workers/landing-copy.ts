import { lstat } from 'node:fs/promises';
import { shownPath } from '../core/changes.js';
import { join } from 'node:path';
import type { Result } from '../core/result.js';
import { daemonGit } from './daemon-git.js';
import { GIT_PROBE_MS } from './worker-git.js';

type Git = (path: string, args: readonly string[], io: { readonly timeout: number }) => Promise<Result<string, Error>>;
type At = { readonly branch: string; readonly path: string };

/** Git reading the path as written: a name with `:`, `*` or `[` in it is a file, never a pattern. */
const literal = (git: Git, checkout: string, args: readonly string[]): Promise<Result<string, Error>> =>
  git(checkout, ['--literal-pathspecs', ...args], { timeout: GIT_PROBE_MS });

/** A file's modes in a tree: a link, a folder or a submodule holds no copy to compare. */
const FILE_MODES: ReadonlySet<string> = new Set(['100644', '100755']);

/** The blob `branch` holds at `path`: null where the branch has no such path, undefined where git could not say or
 *  the branch holds no regular file there. */
const onBranch = async (git: Git, checkout: string, at: At): Promise<string | null | undefined> => {
  const listed = await literal(git, checkout, ['ls-tree', at.branch, '--', at.path]);
  if (!listed.ok) return undefined;
  if (listed.value === '') return null;
  const [mode, , blob] = listed.value.split(/\s/u);
  return mode !== undefined && FILE_MODES.has(mode) ? blob : undefined;
};

/** One path's fact, or '' where the checkout's path is no regular file, or any read failed or ran out of time. The
 *  checkout is the worker's to write: a link there would have a file outside it read as its copy. */
const pathFact = async (git: Git, checkout: string, at: At): Promise<string> => {
  if (!(await lstat(join(checkout, at.path))).isFile()) return '';
  const blob = await onBranch(git, checkout, at);
  if (blob === undefined) return '';
  if (blob === null) return `${shownPath(at.path)} is not on ${at.branch}`;
  const [last, copy] = await Promise.all([
    literal(git, checkout, ['log', '-1', '--format=%h', at.branch, '--', at.path]),
    literal(git, checkout, ['hash-object', '--', at.path]),
  ]);
  if (!last.ok || !copy.ok || last.value === '') return '';
  return `${shownPath(at.path)} is on ${at.branch}, last changed there in ${last.value}, and this checkout's copy ${copy.value === blob ? 'is the same' : 'differs'}`;
};

/** **What the landing branch holds of the paths a checkout keeps uncommitted**, as facts: on it or not, the commit that
 *  last changed it there, and whether the checkout's copy is the same. The card waits for these reads, each within
 *  `GIT_PROBE_MS`; one that fails or runs out of time adds nothing to the line. */
export const landingCopies = async (checkout: string, branch: string, paths: readonly string[], git: Git = daemonGit): Promise<readonly string[]> =>
  (await Promise.all(paths.map((path) => pathFact(git, checkout, { branch, path }).catch(() => '')))).filter((f) => f !== '');
