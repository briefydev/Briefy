// **A task's branch moved by Briefy moves its checkout with it.** A task's branch follows its checkout's HEAD
// (`workers/head.ts`), so moved alone it would be moved back. A checkout on other work is left there: the branch moves alone.
import { existsSync } from 'node:fs';
import { err, ok, type Result } from '../core/result.js';
import { daemonGit } from '../workers/daemon-git.js';
import { awayOf } from '../workers/head.js';
import type { Said } from '../workers/ignored-aside.js';
import { withRulesAside } from '../workers/rules-files.js';
import { oneAtATime } from '../core/serialize.js';
import { git } from './results.js';

export type Carried = { readonly worktree: string | null; readonly branch: string; /** Told where the checkout is left. */ readonly said: Said };

/** Whether the checkout is on other work, or on a branch that is not the task's. */
const elsewhere = async (path: string, branch: string): Promise<boolean> => {
  const on = await daemonGit(path, ['symbolic-ref', '--quiet', 'HEAD']);
  return on.ok ? on.value !== `refs/heads/${branch}` : (await awayOf({ path, branch })) !== null;
};
type Move = { readonly sha: string; readonly tip: string };
/** The checkout on the fix, or true where it is left on other work. An attached branch stays so (a goal's), and so does a detached
 *  checkout. Git refuses to move onto a fix of a rules file with Briefy's block in it, so that block is set aside. */
const checkoutLeft = async (at: string, branch: string, { sha, tip }: Move): Promise<Result<boolean, string>> => {
  if (await elsewhere(at, branch)) return (await daemonGit(at, ['merge-base', '--is-ancestor', tip, sha])).ok ? ok(true) : err(`the fix does not hold every commit of ${branch}`);
  const moved = await withRulesAside(at, async () => daemonGit(at, (await daemonGit(at, ['symbolic-ref', '--quiet', 'HEAD'])).ok ? ['merge', '--ff-only', sha] : ['checkout', '--quiet', '--detach', sha]));
  return moved.ok ? ok(false) : err(`its checkout did not move: ${moved.error.message}`);
};
/** The branch on the fix, over the tip that was read. The checkout's own move, or a look at it since, may have put it there. */
const branchTo = async (inRepo: (args: readonly string[]) => Promise<Result<string, string>>, ref: string, { sha, tip }: Move): Promise<Result<string, string>> => {
  const moved = await inRepo(['update-ref', ref, sha, tip]), now = moved.ok ? ok(sha) : await inRepo(['rev-parse', ref]);
  return now.ok && now.value === sha ? now : moved;
};
export const carryTo = (repo: string, { worktree, branch, said }: Carried, sha: string): Promise<Result<string, string>> => oneAtATime(worktree ?? repo, async () => {
  const inRepo = async (args: readonly string[]): Promise<Result<string, string>> => { const said = await git(repo, args); return said.ok ? ok(said.value.trim()) : said; }, ref = `refs/heads/${branch}`, tip = await inRepo(['rev-parse', '--verify', ref]);
  if (!tip.ok) return tip;
  const move = { sha, tip: tip.value }, left = worktree !== null && existsSync(worktree) ? await checkoutLeft(worktree, branch, move) : ok(false);
  if (!left.ok) return left;
  const moved = await branchTo(inRepo, ref, move);
  if (left.value && moved.ok) said(`the fix is on ${branch}. Its own checkout is left where you have it, and \`git switch --detach ${branch}\` there goes to the fix`);
  return moved;
});
