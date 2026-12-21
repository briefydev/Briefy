// Whether Briefy may deliver work on its own: a merge, a pull request, a push or a deploy it took up unasked. With the
// jail off the workers ran unconfined, so nothing they wrote is delivered unless someone typed the act.
import { err, ok, type Result } from '../core/result.js';
import type { Store } from '../memory/store.js';
import type { Asker } from './ask.js';
import { detectJailBackend } from '../workers/jail-backend.js';

/** The acts Briefy performs itself. */
export type OwnVerb = 'merge' | 'pr' | 'push' | 'deploy';

/** What a delivery carries: the store its rows live in, the client to ask where one is attached, and `unattended` where
 *  Briefy took the act up on its own (full-auto's disposition, the PR watch) and nobody typed it. */
export type OwnDeps = { readonly store: Store; readonly asker?: Asker; readonly unattended?: true };

/** These deps, marked `unattended` where the act is `auto`. */
export const unattendedIf = <D extends Pick<OwnDeps, 'unattended'>>(deps: D, by: { readonly auto?: boolean }): D => (by.auto === true ? { ...deps, unattended: true } : deps);

const PAST: Readonly<Record<OwnVerb, string>> = { merge: 'merged', pr: 'opened', push: 'pushed', deploy: 'deployed' };

/** An unattended act while the jail is off, or while its state cannot be established, is refused in these words; the
 *  caller holds the work as it holds any refusal. A typed act goes ahead. */
export const mayBriefy = (deps: Pick<OwnDeps, 'unattended'>, verb: OwnVerb): Result<void, string> => {
  if (deps.unattended !== true) return ok(undefined);
  const jail = detectJailBackend();
  if (!jail.ok) return err(`nothing was ${PAST[verb]} on its own: the jail backend cannot be established`);
  return jail.value === 'off' ? err(`nothing was ${PAST[verb]} on its own: the jail is off (BRIEFY_JAIL=off), so this daemon's workers run unconfined — the same command typed yourself still runs`) : ok(undefined);
};
