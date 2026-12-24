// Test-only: a repo with a submodule, for the git a shell line can reach past the jail (`harness/git-shut.ts`) and for a landing.
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { tempRepo } from './fixture.js';

const git = (dir: string, ...args: readonly string[]): void => { execFileSync('git', ['-C', dir, '-c', 'protocol.file.allow=always', '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]); };

/** A submodule added to `repo` at `at`, and committed. */
export const submoduleAdded = async (repo: string, at: string): Promise<void> => {
  const inner = await tempRepo();
  git(inner, 'commit', '-q', '--allow-empty', '-m', 'inner');
  git(repo, 'submodule', 'add', '-q', inner, at);
  git(repo, 'commit', '-q', '-m', 'the submodule');
};

/** The submodule at `at` filled in `checkout`, a commit made in it, and `checkout` moved to that commit. */
export const submoduleMoved = (checkout: string, at: string): void => {
  git(checkout, 'submodule', 'update', '-q', '--init', '--', at);
  git(join(checkout, at), 'commit', '-q', '--allow-empty', '-m', 'made in the submodule');
  git(checkout, 'commit', '-q', '-m', 'move the submodule', '--', at);
};

/** A repo with one submodule at `sub`, committed: what a shell line may replace the `.git` of (`harness/git-shut.ts`). */
export const submoduled = async (): Promise<string> => {
  const outer = await tempRepo();
  await submoduleAdded(outer, 'sub');
  return outer;
};
