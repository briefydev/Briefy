// What is known red ahead of a `/merge`: the gate's own answer where its last try met the same two commits.
import type { Stamped } from '../core/events.js';
import { valuesOf } from '../core/result.js';
import { redAgain } from '../core/words.js';
import { tipOf } from '../workers/branch-history.js';
import type { Store } from './store.js';

/** The newest red merge of `id`, said where both tips it was found at still stand: the same checks on the same two
 *  commits gave that answer. '' for a merge red at other tips or at tips it did not keep. */
export const redAhead = (reds: readonly Stamped[], id: string, at: { readonly tip: string; readonly from: string }): string => {
  const newest = reds.findLast((e) => e.type === 'merge.red' && e.taskId === id);
  return newest?.type === 'merge.red' && at.tip !== '' && newest.tip === at.tip && newest.from === at.from ? redAgain(id, newest.checks) : '';
};

/** …read now: the repo's kept red merges and the two tips as they stand. */
export const redKnown = async (store: Pick<Store, 'recent'>, repo: string, row: { readonly id: string; readonly branch: string; readonly into: string }): Promise<string> =>
  redAhead(valuesOf(store.recent(['merge.red'], Number.MAX_SAFE_INTEGER, repo)), row.id, { tip: await tipOf(repo, row.into), from: await tipOf(repo, row.branch) });
