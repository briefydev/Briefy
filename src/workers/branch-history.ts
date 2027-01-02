// **Which of one branch's commits another branch holds, read off git alone**: as they are, picked under new names, or
// rewritten by a rebase — and whether any was taken back since; and where a branch points. What the answer means is the
// caller's.
import type { Result } from '../core/result.js';
import { daemonGit } from './daemon-git.js';

/** The branch the checkout at `repo` is on — '' where it is on none (a detached checkout). */
export const checkoutBranch = async (repo: string): Promise<string> => {
  const read = await daemonGit(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  return read.ok ? read.value.trim() : '';
};

/** Where `ref` points, or '' where it points nowhere — or, with a base, has no commits of its own beyond it.
 *  The base range replaces the tip lookup, never adding a git call for a row. */
export const tipOf = async (repo: string, ref: string, base?: string | null): Promise<string> => {
  if (base === null || base === '') return '';
  const read = await daemonGit(repo, base === undefined ? ['rev-parse', ref] : ['rev-list', '--max-count=1', '--topo-order', `${base}..${ref}`]);
  return read.ok ? read.value.trim() : '';
};

/** git's own words in a revert's message, naming the commit it took back. */
const REVERTS = /This reverts commit ([0-9a-f]{40})/gu;
const lines = (r: Result<string, Error>): readonly string[] => (r.ok ? r.value.split('\n').filter((l) => l !== '') : []);
/** The commit `ref` names, or '' where it names none: what a comparison by sha needs where it was handed a name. */
const commitOf = async (repo: string, ref: string): Promise<string> =>
  ref === '' ? '' : (lines(await daemonGit(repo, ['rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`]))[0] ?? '');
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
const inHistory = async (repo: string, { base, tip }: { readonly base: string; readonly tip: string }, onto: string): Promise<boolean> => {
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

/** The paths two commits differ in, each whole as git names it (`-z`): a rename as its two paths, a change of mode or of a
 *  link's target included. No pathspec is given, so no name is read as a pattern. Null where git could not say. */
const differ = async (repo: string, from: string, to: string): Promise<ReadonlySet<string> | null> => {
  const said = await daemonGit(repo, ['diff-tree', '-r', '-z', '--no-renames', '--name-only', from, to]);
  return said.ok ? new Set(said.value.split('\0').filter((p) => p !== '')) : null;
};

/** **Work whose content is on `onto` without its commits**: every path `base..tip` changed reads in `onto`'s tip as at
 *  `tip`, a file it deleted absent there too — a squash by hand, or a merge undone and then put back. Some of that content
 *  must be the branch's own: a path of its own commits (first parent, no merges), so a branch that only took `onto` in
 *  never counts. Work whose net change is nothing never counts, and git failing is not known, so no. */
const contentIn = async (repo: string, { base, tip }: { readonly base: string; readonly tip: string }, onto: string): Promise<boolean> => {
  if (tip === '' || tip === base) return false;
  const work = await differ(repo, base, tip), made = work === null || work.size === 0 ? [] : await ownPaths(repo, base, tip);
  const apart = made.some((p) => work?.has(p) === true) ? await differ(repo, tip, onto) : null;
  return work !== null && apart !== null && ![...work].some((p) => apart.has(p));
};
/** The paths the branch's own commits of `base..tip` changed, merges left out: none where git could not say. */
const ownPaths = async (repo: string, base: string, tip: string): Promise<readonly string[]> => {
  const said = await daemonGit(repo, ['log', '--first-parent', '--no-merges', '--no-renames', '--name-only', '--format=', '-z', `${base}..${tip}`]);
  return said.ok ? said.value.split('\0').filter((p) => p !== '') : [];
};

/** How the commits of `base..tip` reached `onto`: in its history or picked (`inHistory`), else by content (`contentIn`),
 *  said in words true of every way content alone gets there; null where neither is known. */
export const BY_CONTENT = 'squashed or put back by hand';
export type Landed = 'merged' | typeof BY_CONTENT;
export const landedIn = async (repo: string, at: { readonly base: string; readonly tip: string }, onto: string): Promise<Landed | null> => {
  // `tookIn` finds the tip among the parents git lists by sha, so a branch's name is read as its commit first.
  const range = { base: at.base, tip: await commitOf(repo, at.tip) };
  if (await inHistory(repo, range, onto)) return 'merged';
  return (await contentIn(repo, range, onto)) ? BY_CONTENT : null;
};

/** **Whether a pull request of `tip` into `base` would carry nothing**: no commit of it that origin's `base` lacks, as last
 *  fetched, where GitHub opens none. `merged` where its own commits past `fork` are on that base and none was taken back;
 *  `none` where it has no commit of its own, or a revert there took them back. Null where that is not known here: origin
 *  fetches from another place than it pushes to, its `base` was never fetched, or git failed. */
export const nothingNew = async (repo: string, at: { readonly base: string; readonly fork: string; readonly tip: string }): Promise<'merged' | 'none' | null> => {
  const [fetches, pushes] = await Promise.all([daemonGit(repo, ['remote', 'get-url', 'origin']), daemonGit(repo, ['remote', 'get-url', '--push', 'origin'])]);
  // The branch read as one commit, so the count and the look at what holds it read the same work.
  const tip = await commitOf(repo, at.tip);
  if (tip === '' || !fetches.ok || !pushes.ok || fetches.value.trim() !== pushes.value.trim()) return null;
  const onto = `refs/remotes/origin/${at.base}`, beyond = await daemonGit(repo, ['rev-list', '--count', `${onto}..${tip}`, '--']);
  if (!beyond.ok || beyond.value.trim() !== '0') return null;
  return at.fork !== '' && (await landedIn(repo, { base: at.fork, tip }, onto)) === 'merged' ? 'merged' : 'none';
};

/** A `/pr` refused before anything is pushed (`nothingNew`): what was compared, what is the case, and how
 *  to get past a base that changed on origin since it was fetched. */
export const nothingNewSaid = (how: 'merged' | 'none', at: { readonly work: string; readonly base: string; readonly id: string }): string =>
  `${at.work} has no commit that origin/${at.base} lacks, as last fetched, so GitHub would open no PR for it, and nothing was pushed — ${how === 'merged' ? `its commits are on ${at.base} already` : `it has no commit of its own, or a revert on ${at.base} took its commits back: a new commit, such as a revert of that revert, opens one`} · \`git fetch\` first if ${at.base} has changed on origin since, then /pr ${at.id}`;
