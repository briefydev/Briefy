// The main watch's reading of the default branch's tip (`main-watch.ts`), on the jobs thread (scale step 1, design 4.1:
// "never on the main loop: git"): which branch is the default, a fetch of it, its tip, and for a tip not checked yet
// the checks it declares there. The checks themselves run where every check runs (`merge-after.ts ranIn`): in the
// daemon's one check lane, under the machine's byte budget, their passes kept in the store — never on a thread that
// has neither.
import { declaredChecks, type Declared } from './checks.js';
import { git } from './results.js';
import { defaultBranch } from '../workers/daemon-git.js';

/** What the watch asks: its checkout, and the tip it last checked. */
export type TipAsk = { readonly cwd: string; readonly checked: string };

/** The default branch and its tip — null where git could not say — and, for a tip not checked yet, its declaration. */
export type TipRead = { readonly branch: string; readonly sha: string | null; readonly contract: Declared | null };

export const readTip = async (ask: TipAsk): Promise<TipRead> => {
  const branch = await defaultBranch(ask.cwd);
  await git(ask.cwd, ['fetch', '--quiet', 'origin', branch]);
  const tip = await git(ask.cwd, ['rev-parse', `origin/${branch}`]);
  if (!tip.ok) return { branch, sha: null, contract: null };
  const sha = tip.value.trim();
  return { branch, sha, contract: sha === ask.checked ? null : await declaredChecks(ask.cwd, sha) };
};
