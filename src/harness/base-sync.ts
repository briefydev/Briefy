// **The base, as GitHub has it** (the owner's speed drive, 2026-09-25). Briefy merged PR #1 and PR #2 on GitHub and
// never brought the owner's `main` back: the checkout sat on its first commit, "ahead 1, behind 5", and the filmer —
// which looked for the app in that checkout and cut its "before" from that `main` — found nothing to film and said
// nothing either, twice. Two moves, both here:
//
//   1. `remoteBase`: what a PR's diff and its "before" are read against is `origin/<base>` once it is fetched — the
//      base the PR is actually opened on, whatever the local branch of that name holds.
//   2. `syncBase`: after a merge on GitHub the local branch follows, the way `git pull` would: fast-forward where it
//      can, and a merge where the checkout carries commits of its own (Briefy's `.briefy.json` declaration is one).
//      Git's own guard stands — a merge that would touch the owner's uncommitted work is refused, never forced.
import { err, type Result } from '../core/result.js';
import { git } from './results.js';

/** `origin/<base>` freshly fetched, or `base` itself where there is no remote to ask (a repo that does not publish). */
export const remoteBase = async (cwd: string, base: string): Promise<string> => {
  const fetched = await git(cwd, ['fetch', '--quiet', 'origin', base]);
  if (!fetched.ok) return base;
  const known = await git(cwd, ['rev-parse', '--verify', '--quiet', `origin/${base}`]);
  return known.ok ? `origin/${base}` : base;
};

/** Recheck current delivery permission synchronously at each write, after preceding network and branch reads. */
const syncWrite = (cwd: string, args: readonly string[], guard: (() => Result<void, string>) | undefined): Promise<Result<string, string>> => {
  const allowed = guard?.();
  return allowed === undefined || allowed.ok ? git(cwd, args) : Promise.resolve(err(`local sync held: ${allowed.error}`));
};

/** Bring the local `base` up to `origin/<base>` after a merge on GitHub. '' when it followed; else the sentence that
 *  says why not, for the row — a checkout on another branch has its `base` fast-forwarded without being touched.
 *  A merge commit in the owner's own checkout is full-auto's alone (`mayMerge`); every other dial fast-forwards only. */
export const syncBase = async (cwd: string, base: string, o: { readonly mayMerge: boolean; readonly guard?: () => Result<void, string> }): Promise<string> => {
  const fetched = await syncWrite(cwd, ['fetch', '--quiet', 'origin', base], o.guard);
  if (!fetched.ok) return `${base} was not brought up to date: ${fetched.error}`;
  const head = await git(cwd, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
  if (!head.ok || head.value.trim() !== base) {
    const moved = await syncWrite(cwd, ['fetch', '--quiet', 'origin', `${base}:${base}`], o.guard);
    return moved.ok ? '' : `${base} was not brought up to date: ${moved.error}`;
  }
  const forward = await syncWrite(cwd, ['merge', '--ff-only', '--quiet', `origin/${base}`], o.guard);
  if (forward.ok) return '';
  if (forward.error.startsWith('local sync held:')) return `${base} was not brought up to date: ${forward.error}`;
  if (!o.mayMerge) return `${base} has commits of its own here — \`git pull\` brings origin/${base} in`;
  const merged = await syncWrite(cwd, ['merge', '--no-edit', '--quiet', `origin/${base}`], o.guard);
  if (merged.ok) return '';
  if (merged.error.startsWith('local sync held:')) return `${base} was not brought up to date: ${merged.error}`;
  await git(cwd, ['merge', '--abort']);
  return `${base} is checked out and could not take origin/${base}: ${merged.error}`;
};

/** **How the branch your checkout is on stands to its upstream** (plan step 2, 2026-10-13), the upstream fetched first —
 *  offline, what is known. `at` is the upstream's commit: a goal cut from a sha tracks nothing, where one cut from
 *  `origin/dev` by name would track it (git's `autoSetupMerge`, measured). Null where there is nothing to compare: no
 *  branch, no upstream, or counts git would not give. */
export type Freshness = { readonly branch: string; readonly upstream: string; readonly at: string; readonly ahead: number; readonly behind: number };

/** The upstream fetched, where it is a remote's: a branch whose upstream is another local one (`.`) has nothing to fetch. */
const fetchUpstream = async (repo: string, branch: string): Promise<void> => {
  const [remote, merge] = await Promise.all([git(repo, ['config', '--get', `branch.${branch}.remote`]), git(repo, ['config', '--get', `branch.${branch}.merge`])]);
  if (remote.ok && merge.ok && remote.value.trim() !== '.') await git(repo, ['fetch', '--quiet', remote.value.trim(), merge.value.trim()]);
};

export const freshness = async (repo: string): Promise<Freshness | null> => {
  const [branch, upstream] = await Promise.all([git(repo, ['symbolic-ref', '--quiet', '--short', 'HEAD']), git(repo, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{upstream}'])]);
  if (!branch.ok || !upstream.ok) return null;
  await fetchUpstream(repo, branch.value.trim());
  const [counts, at] = await Promise.all([git(repo, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}']), git(repo, ['rev-parse', '@{upstream}'])]);
  const [ahead = NaN, behind = NaN] = counts.ok ? counts.value.trim().split(/\s+/u).map(Number) : [];
  return at.ok && Number.isInteger(ahead) && Number.isInteger(behind) ? { branch: branch.value.trim(), upstream: upstream.value.trim(), at: at.value.trim(), ahead, behind } : null;
};
