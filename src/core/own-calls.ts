// Calls Briefy makes on the chat's model for no line sent are booked with every other turn. They stay in the counts and
// are named apart, so a count of turns never reads as lines answered.
import type { Result } from './result.js';

/** What the chat's own calls are called wherever they are counted apart (`/usage`, `/status details`). */
export const OWN_CALLS = 'Briefy’s own calls';
const MADE_FOR = 'made for no line you sent (such as whether a picked model answers, or which variable names hold secrets)';

/** **Briefy's own share of `all` turns**, `own` of them: '' where it has none, or where the count could not be read. */
export const ownShare = (all: number, own: Result<number, Error>): string => {
  if (!own.ok || own.value === 0) return '';
  return own.value < all ? `${String(own.value)} of them ${OWN_CALLS}, ${MADE_FOR}` : `${all === 1 ? 'that one' : `all ${String(all)}`} ${OWN_CALLS}, ${MADE_FOR}`;
};

/** The share over every turn ever booked: where all are Briefy's own, no line has had a turn yet. */
export const ownShareEver = (all: number, own: Result<number, Error>): string => {
  const share = ownShare(all, own);
  return share !== '' && own.ok && own.value >= all ? `${share}; no turn for a line of yours yet` : share;
};
