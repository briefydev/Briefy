// The secrets Briefy knows, told by the daemon to the holder of its sessions with no sandbox, which then recognises them while
// the daemon does not answer (`core/known-digests.ts`).
import { randomBytes } from 'node:crypto';
import { digestsOf, dropDigests, holdDigests } from '../core/known-digests.js';
import { err, ok, type Result } from '../core/result.js';
import { onKeptOut } from '../core/secrets.js';
import { keyVariables, onKeysChanged, secretsKnown } from '../providers/keys.js';
import type { KeeperPeer } from './keeper-peer.js';

export const KNOWN = 'known';
const KEY_BYTES = 32;

type Holder = Pick<KeeperPeer, 'call' | 'live'>;
const keys = new WeakMap<Holder, string>();
const keyFor = (holder: Holder): string => {
  const key = keys.get(holder) ?? randomBytes(KEY_BYTES).toString('base64');
  keys.set(holder, key);
  return key;
};
const tell = (holder: Holder): void => { void holder.call(KNOWN, digestsOf(secretsKnown(), keyVariables(), keyFor(holder))); };

/** The holder of each session with no sandbox, by whether that session still runs. */
const sessions = new Map<() => boolean, Holder>();
const running = (): ReadonlySet<Holder> => {
  for (const [runs, holder] of sessions) if (!runs() || !holder.live()) sessions.delete(runs);
  return new Set(sessions.values());
};
const tellAll = (): void => { for (const holder of running()) tell(holder); };
onKeysChanged(tellAll);
onKeptOut(tellAll);
/** Tells the holder of a session with no sandbox, now and at each change for as long as the session `runs`. */
export const tellKnown = (holder: Holder, runs: () => boolean): void => { running(); sessions.set(runs, holder); tell(holder); };

/** The holder's side. `wanted`: a session with no sandbox is held, or a program one left running can still push. */
export const knownHeld = (wanted: () => boolean): { readonly take: (value: unknown) => Result<string, string>; readonly look: () => void } => ({
  take: (value) => {
    if (!wanted()) return err('no session here runs without a sandbox');
    return holdDigests(value) ? ok('held') : err('this is no list of known secrets');
  },
  /** Drops the list once the last session without a sandbox has ended and nothing it left running can still push. */
  look: () => { if (!wanted()) dropDigests(); },
});
