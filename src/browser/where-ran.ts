// Whose window a goal or a read ran in, for the model that reads its answer. A page signed in to nothing is no answer unless
// that is said.
import type { Outcome } from '../drive/drive.js';
import { IN_OWN, IN_OWN_TOLD, type Backend } from './backend.js';

/** Where the last call ran. `inOwn` tells the user themselves that it was Briefy's own window: absent, the answer says so
 *  each time. */
export const ranAt = (link: Pick<Backend, 'where'>, inOwn: (() => void) | undefined): string => {
  const at = link.where?.() ?? '';
  if (at !== IN_OWN || inOwn === undefined) return at;
  inOwn();
  return IN_OWN_TOLD;
};

/** A goal's line with where it ran, when that was not the user's browser. A goal that was reached missed no sign-in. */
export const whereSaid = (at: string, o: Outcome): Outcome => (at === '' || (at === IN_OWN_TOLD && o.done) ? o : { ...o, line: `${o.line} · ${at}` });
