// A room on a holder of an older protocol moves to this daemon's holder at its idle (scale step 3; the owner
// 2026-10-22: "Move each at idle"). The daemon drives it where it runs until its program waits for you and nothing has
// been typed into it for a while, then asks for the move (`RoomNews` 'move'): the rooms close it there and open it on
// its session in the new holder (`harness/rooms.ts`). A turn is never cut, and a session never has two programs.
// The old holder is told to stop once the last room this daemon drove there has left it.
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import type { RoomNews, RoomSpawn } from './adapter.js';
import { hearKeeperOn } from './keeper-callbacks.js';
import { contactKeeper } from './keeper-contact.js';
import { linkKeeper, linkOlder } from './keeper-link.js';
import type { KeeperPeer } from './keeper-peer.js';
import { OLDER, OPEN_PROTOCOL, placeOf, PROTOCOL } from './keeper-place.js';

/** How long nothing is typed into an idle room before it moves: a line half-written in its prompt is not lost to a move. */
const QUIET_MS = 30_000;
const LOOK_MS = 5000;

export type Holder = { readonly protocol: number; readonly link: Promise<Result<KeeperPeer, string>> };
const current = (): Holder => ({ protocol: PROTOCOL, link: linkKeeper(hearKeeperOn(PROTOCOL)) });

/** The rooms this daemon drives on each older holder, by worker id. */
const onOlder = new Map<number, Set<string>>();

/** The older holder that still holds `workerId`'s room. */
const olderOf = async (workerId: string): Promise<Holder | null> => {
  for (const protocol of OLDER) {
    const link = linkOlder(protocol, hearKeeperOn(protocol));
    const linked = await link;
    if (linked.ok && (await linked.value.call('view', { workerId })).ok) {
      onOlder.set(protocol, (onOlder.get(protocol) ?? new Set()).add(workerId));
      return { protocol, link };
    }
  }
  return null;
};
/** The holder `workerId`'s room runs on: an older one that still holds it, else this daemon's own. */
export const holderOf = async (workerId: string): Promise<Holder> => (await olderOf(workerId)) ?? current();

/** This daemon's own holder, where an older one would not take the room up again. */
export const ownHolder = current;

/** This daemon's holder where one runs, so that what a closed session left running has someone to ask. Starts none. */
export const takeUpHolder = async (): Promise<KeeperPeer | null> => {
  const runs = await contactKeeper(placeOf(PROTOCOL), 'identity'), linked = runs.ok && runs.value !== null ? await current().link : null;
  return linked?.ok === true ? linked.value : null;
};
const runsShape = z.enum(['open', 'sandboxed']).nullable();
/** How the live session of `workerId` was started, by the holder that started it; null where none has one. Starts no holder. */
export const liveAs = async (workerId: string): Promise<Result<z.infer<typeof runsShape>, string>> => {
  const older = await olderOf(workerId);
  // Every session of a holder older than `OPEN_PROTOCOL` is sandboxed.
  if (older !== null && older.protocol < OPEN_PROTOCOL) return ok('sandboxed');
  const there = older === null ? await contactKeeper(placeOf(PROTOCOL), 'identity') : ok(older);
  if (!there.ok) return there;
  if (there.value === null) return ok(null);
  const linked = await (older ?? current()).link, said = linked.ok ? await linked.value.call('runs', { workerId }) : linked;
  if (!said.ok) return said;
  const read = runsShape.safeParse(said.value);
  return read.success ? ok(read.data) : err('the room holder gave an unreadable answer');
};
/** Ends the session of `workerId` where this daemon's holder runs it with no sandbox. */
export const endOpen = async (workerId: string): Promise<void> => { await (await takeUpHolder())?.call('endOpen', { workerId }); };

/** The room has left the older holder: the last one this daemon drove there tells it to stop. It refuses where any
 *  room it holds still runs — one no row of this daemon names — and then ends by itself once it has none. */
export const leftOlder = async (h: Holder, workerId: string): Promise<void> => {
  const rooms = onOlder.get(h.protocol);
  if (h.protocol === PROTOCOL || rooms?.delete(workerId) !== true || rooms.size > 0) return;
  const linked = await h.link;
  if (linked.ok) await linked.value.call('stop', { force: false });
};

/** Watches a room on an older holder for its idle; `typed` is every key or draft put into it. Nothing for this
 *  daemon's own holder. */
export const moveAtIdle = (h: Holder, told: RoomSpawn['told']): { readonly heard: (news: RoomNews) => void; readonly typed: () => void; readonly stop: () => void } => {
  if (h.protocol === PROTOCOL) return { heard: () => undefined, typed: () => undefined, stop: () => undefined };
  let idle = false;
  let last = Date.now();
  const look = setInterval(() => {
    if (!idle || Date.now() - last < QUIET_MS) return;
    clearInterval(look);
    void told({ kind: 'move' });
  }, LOOK_MS);
  look.unref();
  return {
    heard: (news) => { if (news.kind === 'reading') idle = news.state === 'idle'; },
    typed: () => { last = Date.now(); },
    stop: () => { clearInterval(look); },
  };
};
