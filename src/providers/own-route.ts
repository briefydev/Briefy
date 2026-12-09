// **Whether any login here may carry a call of Briefy's own** (the owner, 2026-11-12).
//
// A call of Briefy's own — the plan, a spec, a review's check, the judgement that a goal is finished — goes out on a
// login whose terms allow it: a key, the sealed ChatGPT plan, Codex's own login, an endpoint of yours. The Claude plan
// login allows none (`index.ts forOwnPrompts`). On a machine whose only login is Claude Code every such call therefore
// had nowhere to go: a goal built and reviewed its work, then waited on "no reviewer model is available", and no clean
// review could run its check, so nothing merged itself. `harness/own-calls-auto.ts` reads this and switches such a
// folder to the road that needs no such login.
import { err } from '../core/result.js';
import { endpointsNow, keysOf, type AuthStatus } from './auth.js';
import { forOwnPrompts, legacyCandidates } from './index.js';

/** A login that could carry one, by the machine's own facts. Read beside the listing below because a listing needs the
 *  model catalog, and a key whose models are not listed yet is still a key: only where **neither** reading finds a
 *  route is there none. */
const loginFor = (auth: AuthStatus): boolean => {
  const keys = keysOf(auth);
  return keys.responsesKey !== null || keys.messagesKey !== null || keys.codexLogin || auth.nativeCodex?.ok === true || endpointsNow().length > 0;
};

/** What the front's own ladder is built from (`harness/front.ts ladder`): every candidate with a sealed door left
 *  open, a local model apart — or a login that could (`loginFor`). Listing opens nothing. */
export const ownPromptRoute = (auth: AuthStatus, cwd: string): boolean =>
  loginFor(auth) || legacyCandidates(auth, { prefix: '', cwd, tools: [], dispatch: () => Promise.resolve(err('listing only')) }).map(forOwnPrompts).some((c) => c.sealed !== null && c.quota !== 'local');

/** The machine this is for: the Claude Code login, and no login for Briefy's own calls. Never a scripted boot. */
export const planLoginOnly = (auth: AuthStatus, cwd: string): boolean => auth.scripted !== true && auth.sessionLogin && !ownPromptRoute(auth, cwd);

/** What the folder is told, once, when its own calls are kept in its workers for that reason. In the words of the
 *  person reading it, and with no way out named (2026-11-28): it read "no login here may carry Briefy's own calls …
 *  /own-calls off changes it" to someone on their first line, and that command, on this machine, leaves the chat
 *  with no model until the plan-chat switch is turned too, and its goals waiting on a reviewer no login can be. */
/** **One short row** (walk 3, 2026-11-28: it ran three rows on the first screen, before anything was chosen): the fact a
 *  person must know — whose login Briefy's planning and reviews use — and nothing else. Why is the Claude plan's terms
 *  (`index.ts forOwnPrompts`, the head of this file). */
export const OWN_CALLS_MOVED = 'Briefy’s plans and reviews run in your agents, on your Claude Code login';
