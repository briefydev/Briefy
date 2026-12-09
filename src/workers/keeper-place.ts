// Where a room holder of each protocol lives under the home (scale step 3, the owner 2026-10-22: "Move each at idle").
// A holder runs its own frozen copy of the code (`keeper-snapshot.ts`), so an older one can outlive an update; it keeps
// the files of its protocol, and the new daemon starts the current one beside it — never two programs on one room's
// session: each room moves from the old holder at its idle (`keeper-client.ts`). Protocol 1 kept the names it always had.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { paths } from '../core/paths.js';

/** The holder this daemon starts. 4 puts a room's permission dialog to the daemon as a card (`room-permit.ts`, owner
 *  2026-12-02); 3 loads checked startup model catalogs. A frozen older holder would keep the dialog at the Mac alone;
 *  existing rooms move at idle through the established protocol handoff. */
export const PROTOCOL = 4;
const PREVIOUS_PROTOCOL = 3;
const CATALOG_PROTOCOL = 2;
/** The protocols a daemon still reads and moves rooms from: the room calls (`open`, `view`, `close` and the screen's)
 *  are the same in each; only the claim differs (`claimOf`). A protocol whose room calls change is not added here. */
export const OLDER: readonly number[] = [PREVIOUS_PROTOCOL, CATALOG_PROTOCOL, 1];

export type Place = { readonly protocol: number; readonly socket: string; readonly lock: string; readonly pid: string; readonly token: string };

export const placeOf = (protocol: number, home: string = paths.home): Place => {
  const name = protocol === 1 ? 'rooms' : `rooms-v${String(protocol)}`;
  return { protocol, socket: join(home, `${name}.sock`), lock: join(home, `${name}.lock`), pid: join(home, `${name}.pid`), token: join(home, `${name}.token`) };
};

/** A daemon's generation: when it started, so the older of two daemons that both reach a holder — the one an update is
 *  replacing — cannot take it from the newer one. */
export const GENERATION = Math.floor(performance.timeOrigin);

const TOKEN_BYTES = 32;
export const newToken = (): string => randomBytes(TOKEN_BYTES).toString('hex');

/** What a daemon says to claim a holder of `protocol`: protocol 1 knew no token. */
export const claimOf = (protocol: number, token: string): Readonly<Record<string, unknown>> => (protocol === 1 ? { protocol } : { protocol, token, generation: GENERATION });
