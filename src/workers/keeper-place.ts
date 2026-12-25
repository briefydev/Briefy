// Where a room holder of each protocol lives under the home (scale step 3, the owner 2026-10-22: "Move each at idle").
// A holder runs its own frozen copy of the code (`keeper-snapshot.ts`), so an older one can outlive an update; it keeps
// the files of its protocol, and the new daemon starts the current one beside it — never two programs on one room's
// session: each room moves from the old holder at its idle (`keeper-client.ts`). Protocol 1 kept the names it always had.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { paths } from '../core/paths.js';

/** The holder this daemon starts. 6 can start a session with no sandbox and says how each one runs (`open`), and puts a
 *  session's push to the daemon (`push`); 5 takes a room's keys as bytes (`keys`), so a key no text can carry reaches the
 *  program unchanged; 4 puts a room's permission dialog to the daemon as a card (`room-permit.ts`); 3 loads checked
 *  startup model catalogs. Existing rooms move at idle through the established protocol handoff. */
export const PROTOCOL = 6;
/** The first holder that is asked for a session with no sandbox: an older one reads nothing of it and is never sent it. */
export const OPEN_PROTOCOL = 6;
/** The first holder that takes keys as bytes. */
export const KEYS_PROTOCOL = 5;
const DIALOG_PROTOCOL = 4;
const PREVIOUS_PROTOCOL = 3;
const CATALOG_PROTOCOL = 2;
/** The protocols a daemon still reads and moves rooms from: the room calls (`open`, `view`, `close` and the screen's)
 *  are the same in each, but that one older than 5 is typed text (`type`) where it has no `keys`, and one older than 6
 *  starts every session in its sandbox; only the claim
 *  differs (`claimOf`). A protocol whose room calls change otherwise is not added here. */
export const OLDER: readonly number[] = [KEYS_PROTOCOL, DIALOG_PROTOCOL, PREVIOUS_PROTOCOL, CATALOG_PROTOCOL, 1];

/** `flock` is the file a holder keeps locked for its whole life (`keeper-lock.ts`): who holds this protocol's rooms. Never
 *  removed. `lock` is the pid file a holder from before that lock made instead, and `pid` names the holder for people
 *  and for the boot's reaping: information, never the decision. */
export type Place = { readonly protocol: number; readonly socket: string; readonly flock: string; readonly lock: string; readonly pid: string; readonly token: string };

export const placeOf = (protocol: number, home: string = paths.home): Place => {
  const name = protocol === 1 ? 'rooms' : `rooms-v${String(protocol)}`;
  return { protocol, socket: join(home, `${name}.sock`), flock: join(home, `${name}.flock`), lock: join(home, `${name}.lock`), pid: join(home, `${name}.pid`), token: join(home, `${name}.token`) };
};

/** A daemon's generation: when it started, so the older of two daemons that both reach a holder — the one an update is
 *  replacing — cannot take it from the newer one. */
export const GENERATION = Math.floor(performance.timeOrigin);

const TOKEN_BYTES = 32;
export const newToken = (): string => randomBytes(TOKEN_BYTES).toString('hex');

/** What a daemon says to claim a holder of `protocol`: protocol 1 knew no token. */
export const claimOf = (protocol: number, token: string): Readonly<Record<string, unknown>> => (protocol === 1 ? { protocol } : { protocol, token, generation: GENERATION });
