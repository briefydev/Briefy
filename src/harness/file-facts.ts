// Before a brief is written (row 52, item a): the facts tied to a file are read against git, in one call, at the
// commit the worker starts from — so a fact about a file somebody has since changed is not handed to the next worker
// as though it still held, and one whose task has landed lives until its file changes. `memory/anchors.ts` decides;
// this asks git.
import { anchoredIn, logArgs, settleAnchored } from '../memory/anchors.js';
import type { Store } from '../memory/store.js';
import { git } from './results.js';

/** `repo`: whose facts; `cwd`: where git runs; `base`: the commit the worker's checkout starts from ('' reads HEAD). */
type At = { readonly repo: string; readonly cwd: string; readonly base: string };

/** How many facts lapsed. A git that cannot answer settles nothing: the facts keep the life they have. */
export const lapseChanged = async (store: Store, at: At, run: typeof git = git): Promise<number> => {
  const anchored = anchoredIn(store, at.repo);
  if (anchored.length === 0) return 0;
  const log = await run(at.cwd, logArgs(anchored, at.base === '' ? 'HEAD' : at.base));
  return log.ok ? settleAnchored(store, anchored, log.value, Date.now()) : 0;
};
