// Test-only: a repo with a submodule, for the git a shell line can reach past the jail (`harness/git-shut.ts`).
import { execFileSync } from 'node:child_process';
import { tempRepo } from './fixture.js';

/** A repo with one submodule at `sub`, committed: what a shell line may replace the `.git` of (`harness/git-shut.ts`). */
export const submoduled = async (): Promise<string> => {
  const [inner, outer] = [await tempRepo(), await tempRepo()];
  execFileSync('git', ['-C', inner, 'commit', '-q', '--allow-empty', '-m', 'inner']);
  execFileSync('git', ['-C', outer, 'commit', '-q', '--allow-empty', '-m', 'outer']);
  execFileSync('git', ['-C', outer, '-c', 'protocol.file.allow=always', 'submodule', 'add', '-q', inner, 'sub']);
  execFileSync('git', ['-C', outer, 'commit', '-q', '-m', 'the submodule']);
  return outer;
};
