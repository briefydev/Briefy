// **A task's branch moved by Briefy moves its checkout with it** (2026-09-25). A task's branch mirrors its
// checkout's HEAD, whichever way that goes (`workers/head.ts advanceBranch`), so a branch moved alone — a fix pushed
// to its PR, a re-checked fix taken into the task it fixed — was moved back by the next `/diff` or by the reclaim,
// and the next `/pr` pushed behind what the PR already held. The checkout goes first, then the branch.
import { existsSync } from 'node:fs';
import { err, ok, type Result } from '../core/result.js';
import { daemonGit } from '../workers/daemon-git.js';
import { withRulesAside } from '../workers/rules-files.js';
import { oneAtATime } from '../core/serialize.js';
import { git } from './results.js';

export type Carried = { readonly worktree: string | null; readonly branch: string };

export const carryTo = (repo: string, row: Carried, sha: string): Promise<Result<string, string>> => oneAtATime(row.worktree ?? repo, async () => {
  const at = row.worktree ?? '';
  if (at !== '' && existsSync(at)) {
    // Briefy's block in a rules file the repo tracks is set aside for the move and put back after it (`withRulesAside`,
    // row 53): git refused to move the checkout onto a fix that changed that file, and neither the checkout nor the
    // branch took the fix.
    const moved = await withRulesAside(at, async () => {
      const current = await daemonGit(at, ['symbolic-ref', '--quiet', 'HEAD']);
      if (current.ok && current.value !== `refs/heads/${row.branch}`) return err(new Error(`the checkout is on ${current.value}, expected ${row.branch}`));
      // Goal PR conflict/merge-main fixes use this path too. Keep their branch attached; only task checkouts
      // that were already detached stay detached, so the next goal landing moves its branch naturally.
      return daemonGit(at, current.ok ? ['merge', '--ff-only', sha] : ['checkout', '--quiet', '--detach', sha]);
    });
    if (!moved.ok) return err(`its checkout did not move: ${moved.error.message}`);
  }
  const ref = await git(repo, ['update-ref', `refs/heads/${row.branch}`, sha]);
  return ref.ok ? ok(sha) : ref;
});
