// **Which of one branch's commits another branch holds, read off git alone**: as they are, picked under new names, or
// rewritten by a rebase — and whether any was taken back since. What the answer means is the caller's.
import type { Result } from '../core/result.js';
import { daemonGit } from './daemon-git.js';

/** git's own words in a revert's message, naming the commit it took back. */
const REVERTS = /This reverts commit ([0-9a-f]{40})/gu;
const lines = (r: Result<string, Error>): readonly string[] => (r.ok ? r.value.split('\n').filter((l) => l !== '') : []);
const isIn = async (repo: string, commit: string, ref: string): Promise<boolean> => (await daemonGit(repo, ['merge-base', '--is-ancestor', commit, ref])).ok;

/** The merges on `onto` that took `tip` in. */
const tookIn = async (repo: string, tip: string, onto: string): Promise<readonly string[]> =>
  lines(await daemonGit(repo, ['rev-list', '--parents', `${tip}..${onto}`])).filter((l) => l.split(' ').slice(1).includes(tip)).map((l) => l.split(' ')[0] ?? '');

/** Whether `onto` holds every commit of `base..tip` as the same patch: `git cherry` marks each `-` where it does, `+`
 *  where it does not. No commits there is no. */
const allPicked = async (repo: string, base: string, tip: string, onto: string): Promise<boolean> => {
  const marks = lines(await daemonGit(repo, ['cherry', onto, tip, base]));
  return marks.length > 0 && marks.every((l) => l.startsWith('- '));
};

/** The commits on `onto` that carry those of `base..tip` as picks: none where any of them has no pick there. */
const pickedIn = async (repo: string, base: string, tip: string, onto: string): Promise<readonly string[]> => {
  if (!(await allPicked(repo, base, tip, onto))) return [];
  // `=` is git's mark for a commit of onto's whose patch the other side holds too.
  return lines(await daemonGit(repo, ['log', '--cherry-mark', '--right-only', '--no-merges', '--format=%m %H', `${tip}...${onto}`])).flatMap((l) => (l.startsWith('= ') ? [l.slice('= '.length)] : []));
};

/** Who wrote each commit past `base`, when, and its first line: what a rebase keeps of one. */
const written = async (repo: string, base: string, tip: string): Promise<readonly string[]> =>
  lines(await daemonGit(repo, ['log', '--no-merges', '--format=%at %ae %s', `${base}..${tip}`]));

/** Whether `branch` still holds the commits of `base..own`: `own` is its tip or below it, or — rebased since — every one
 *  of them is on it as the same patch, or by its author, second and first line: a rebase keeps
 *  them where the patch changes with the lines around it, and so does an amend of the content. A squash by hand does not.
 *  An `own` already in `base` leaves none to hold. */
export const branchHolds = async (repo: string, row: { readonly branch: string; readonly base: string }, own: string): Promise<boolean> => {
  if (await isIn(repo, own, row.base)) return false;
  if (await isIn(repo, own, row.branch)) return true;
  if (await allPicked(repo, row.base, own, row.branch)) return true;
  const [mine, there] = [await written(repo, row.base, own), new Set(await written(repo, row.base, row.branch))];
  return mine.length > 0 && mine.every((w) => there.has(w));
};

/** Whether the commits of `base..tip` are in `onto` — in its history, or picked onto it — and none was taken back: no
 *  revert after them names one of them, nor a merge that took them in, nor a pick that carried one. */
export const inHistory = async (repo: string, { base, tip }: { readonly base: string; readonly tip: string }, onto: string): Promise<boolean> => {
  if (tip === '' || tip === base) return false;
  const own = lines(await daemonGit(repo, ['rev-list', `${base}..${tip}`]));
  // A tip behind its base has no commit of its own, whatever onto holds.
  if (own.length === 0) return false;
  const inLine = await isIn(repo, tip, onto);
  const carried = inLine ? await tookIn(repo, tip, onto) : await pickedIn(repo, base, tip, onto);
  if (!inLine && carried.length === 0) return false;
  const said = await daemonGit(repo, ['log', '--format=%B', `${tip}..${onto}`]);
  const reverted = new Set([...(said.ok ? said.value : '').matchAll(REVERTS)].map((m) => m[1] ?? ''));
  return ![...own, ...carried].some((sha) => reverted.has(sha));
};
