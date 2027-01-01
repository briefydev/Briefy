import type { Result } from '../core/result.js';
import { daemonGit } from './daemon-git.js';
import { GIT_PROBE_MS } from './worker-git.js';

type Git = (path: string, args: readonly string[], io: { readonly timeout: number }) => Promise<Result<string, Error>>;

/** The blob `branch` holds at `path`: null where the branch has no such path, undefined where git could not say. */
const onBranch = async (git: Git, checkout: string, at: { readonly branch: string; readonly path: string }): Promise<string | null | undefined> => {
  const listed = await git(checkout, ['ls-tree', at.branch, '--', at.path], { timeout: GIT_PROBE_MS });
  if (!listed.ok) return undefined;
  return listed.value === '' ? null : (listed.value.split(/\s/u)[2] ?? undefined);
};

/** One path's fact, or '' where any read failed or ran out of time. */
const pathFact = async (git: Git, checkout: string, at: { readonly branch: string; readonly path: string }): Promise<string> => {
  const blob = await onBranch(git, checkout, at);
  if (blob === undefined) return '';
  if (blob === null) return `${at.path} is not on ${at.branch}`;
  const [last, copy] = await Promise.all([
    git(checkout, ['log', '-1', '--format=%h', at.branch, '--', at.path], { timeout: GIT_PROBE_MS }),
    git(checkout, ['hash-object', '--', at.path], { timeout: GIT_PROBE_MS }),
  ]);
  if (!last.ok || !copy.ok || last.value === '') return '';
  return `${at.path} is on ${at.branch}, last changed there in ${last.value}, and this checkout's copy ${copy.value === blob ? 'is the same' : 'differs'}`;
};

/** **What the landing branch holds of the paths a checkout keeps uncommitted**, as facts: on it or not, the commit that
 *  last changed it there, and whether the checkout's copy is the same. A read that fails or runs out of time adds
 *  nothing, so the card never waits on it. */
export const landingCopies = async (checkout: string, branch: string, paths: readonly string[], git: Git = daemonGit): Promise<readonly string[]> =>
  (await Promise.all(paths.map((path) => pathFact(git, checkout, { branch, path }).catch(() => '')))).filter((f) => f !== '');
