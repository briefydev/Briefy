// What the daemon answers a command sent again (scale step 6c, design §4.6 "a re-sent command never runs twice"): one
// memory for every door — the socket's clients and the phone through the relay — kept in the store, so a re-send after
// a restart is still known. A store that cannot say (a disk gone, a store closed) leaves the command unknown and
// refuses to run it: its earlier send may already have run.
import { randomUUID } from 'node:crypto';
import type { Store } from '../memory/store.js';
import type { CommandSeen } from '../memory/store-commands.js';
import { CUT_ALREADY, RAN_ALREADY, RUNNING_ALREADY, UNKNOWN_ALREADY } from '../core/relay.js';
import { attempt, err, ok, type Result } from '../core/result.js';

export type Once = {
  readonly begin: (cid: string) => CommandSeen | { readonly state: 'unknown' };
  /** It ran: its answer kept to say again. */
  readonly end: (cid: string, answer: unknown) => void;
  /** It was refused, and did nothing: a later send of it may run. */
  readonly forget: (cid: string) => void;
};

/** This daemon's own name in the memory: a command it began and did not end is one its end cut. */
const LIFE = randomUUID();

export const onceIn = (store: Pick<Store, 'commandBegin' | 'commandEnd' | 'commandForget'>, o: { readonly life?: string; readonly now?: () => number } = {}): Once => {
  const life = o.life ?? LIFE;
  const now = o.now ?? Date.now;
  return {
    begin: (cid) => {
      const seen = store.commandBegin(cid, life, now());
      return seen.ok ? seen.value : { state: 'unknown' };
    },
    end: (cid, answer) => { void store.commandEnd(cid, JSON.stringify(answer ?? null)); },
    forget: (cid) => { void store.commandForget(cid); },
  };
};

/** A command sent again: what it said the first time where that is kept, else the words the phone reads too. */
const againOf = (seen: Exclude<ReturnType<Once['begin']>, { readonly state: 'new' }>): Result<unknown, string> => {
  if (seen.state === 'unknown') return err(UNKNOWN_ALREADY);
  if (seen.state === 'ran' && seen.answer !== null) {
    const kept = attempt((): unknown => JSON.parse(seen.answer ?? 'null'));
    return ok(kept.ok ? kept.value : null);
  }
  return err(seen.state === 'running' ? RUNNING_ALREADY : seen.state === 'cut' ? CUT_ALREADY : RAN_ALREADY);
};

/** **A call under its command id** (a socket's `cid`): answered as it stands where it was sent before, else run, its
 *  answer kept to say again — and a refusal forgotten, since it did nothing and a later send of it may run. No id, or
 *  no memory, is a call run as every call ran before ids. */
export const underId = async (once: Once | undefined, cid: string | undefined, run: () => Promise<Result<unknown, string>>): Promise<Result<unknown, string>> => {
  if (once === undefined || cid === undefined) return run();
  const seen = once.begin(cid);
  if (seen.state !== 'new') return againOf(seen);
  const result = await run();
  if (result.ok) once.end(cid, result.value);
  else once.forget(cid);
  return result;
};
