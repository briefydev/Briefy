// **What a run said failed**: each failing case with the first error under it, so two runs of one case can be told apart.
import { numbersMasked } from './arbiter.js';
import { redLinesOf } from './red-alone.js'; import { failedCasesOf } from '../core/check-words.js';

/** Each case a run said failed, by full name, with the first error line under it — its numbers masked, as two rounds
 *  of one failure are compared (`red-since.ts failureKey`): a pid in a temp path is no other failure. FAIL lines that
 *  share one error share it (`red-alone.ts redLinesOf`), and one with none under it has ''. */
export const failuresOf = (said: string): ReadonlyMap<string, string> => {
  const errors = new Map<string, string>();
  let open: readonly string[] = [];
  const under = (error: string): void => {
    for (const c of open) if (!errors.has(c)) errors.set(c, error);
    open = [];
  };
  // A line `redLinesOf` indented is the error under the FAIL lines before it, or the place it was thrown, after it.
  for (const line of redLinesOf(said)) {
    if (line.startsWith(' ')) under(numbersMasked(line.trim()));
    else open = [...open, ...(failedCasesOf(line) ?? [])];
  }
  under('');
  return errors;
};
