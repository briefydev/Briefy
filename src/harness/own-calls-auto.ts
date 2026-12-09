// **Where no login may carry Briefy's own calls, they run in your agents** (the owner, 2026-11-12: "fix it so that it
// can handle … alone").
//
// A machine whose only login is its coding CLI's plan has no login for Briefy's own calls (`providers/own-route.ts`
// says which, and why): a goal built and reviewed its work, then waited on "no reviewer model is available", and no
// clean review could run its check, so nothing merged itself. The road that needs no such login already exists —
// Briefy's own calls in workers (`core/config.ts ownCallsInWorkers`, `/own-calls`) — and was off until someone said
// the word.
//
// So a folder that never said either way, on such a machine, is switched to it — **kept in the config, like the word
// itself**, because every reader of the switch reads the config and nothing else, some of them in other processes
// (`clients/mcp.ts`). It is said once, with the way back. A folder that said `off` stays off; a machine with a route
// is not touched; a scripted or login-less boot is not either. No new route is opened by this.
//
// Own calls became the default on 2026-11-16 (the owner's decision 1), so such a folder already reads on. The word is
// still kept for it: no login there may carry the other way at all, so that folder must not follow the default if it
// is ever turned back, and the one line tells its owner why.
import { ownCallsKept, type Config, type OwnCallsWord } from '../core/config.js';
import type { AuthStatus } from '../providers/auth.js';
import { OWN_CALLS_MOVED, planLoginOnly } from '../providers/own-route.js';
import { EVENT_PREFIX } from './front-state.js';
import type { Front } from './front.js';

type Settling = { readonly config: () => Config; readonly save: (patch: Pick<Config, 'ownCalls'>) => Promise<void>; readonly folder: string; readonly auth: AuthStatus; readonly cwd: string; /** This boot's own word (`BootOptions.ownCalls`), kept as said and told to nobody. */ readonly said?: OwnCallsWord | undefined };

/** Switch a folder that never said to own calls in workers, where the plan login is the only one. True where it did. */
export const settleOwnCalls = async (o: Settling): Promise<boolean> => {
  if (o.said !== undefined && o.folder !== '') await o.save(ownCallsKept(o.config(), o.folder, o.said));
  if (o.folder === '' || o.config().ownCalls[o.folder] !== undefined || !planLoginOnly(o.auth, o.cwd)) return false;
  await o.save(ownCallsKept(o.config(), o.folder, 'on'));
  return true;
};

/** Said on the front's ordinary model-free news line, as a saved choice's notice is (`choices.ts`). */
export const saidOwnCalls = async (o: { readonly switched: boolean; readonly front: Pick<Front, 'wake'> }): Promise<void> => {
  if (o.switched) await o.front.wake(`${EVENT_PREFIX}${OWN_CALLS_MOVED}`, { routine: true });
};
