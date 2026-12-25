// A room's callbacks stay in the daemon; its spawn data travels to the holder without a disk copy.
import type { AdapterId, RoomSpawn, SpawnOptions } from './adapter.js';
import type { StoreAt } from './daemon-git.js';
import type { JailSpec } from './jail.js';
import { OPEN_PROTOCOL } from './keeper-place.js';
import type { KeeperOpen, KeeperSent } from './keeper-wire.js';

/** Nothing for a holder that starts every session in its sandbox. */
const openFor = ({ open, own }: RoomSpawn, protocol: number): Pick<KeeperSent, 'open'> => (open === undefined || protocol < OPEN_PROTOCOL ? {} : { open: { environment: open.environment?.variables() ?? null, own: own ?? null, joins: open.joins === true } });
/** Made for the holder it goes to, and at each call: an environment is not kept in the shape it is sent in. */
export const keeperPacket = (o: SpawnOptions, r: RoomSpawn, at: { readonly adapter: AdapterId; readonly jail: JailSpec; readonly protocol: number; readonly store?: StoreAt | null }): KeeperSent => ({
  workerId: o.workerId, adapter: at.adapter, cwd: o.cwd, mode: o.mode, jail: at.jail, store: at.store ?? null,
  vendorHome: o.vendorHome, port: o.port, profile: o.profile, model: o.model ?? null,
  ...openFor(r, at.protocol),
  fast: o.fast === true, ground: o.ground ?? null, context: [...(o.context ?? [])],
  room: {
    session: r.session, resume: r.resume, cli: r.cli, token: r.token, first: r.first ?? null,
    effort: r.effort ?? null, memory: r.memory ?? null, retune: r.retune === true, chat: r.chat === undefined ? null : [...r.chat],
  },
});

type RoomData = KeeperOpen['room'];
const historyOf = (r: RoomData): Pick<RoomSpawn, 'first' | 'memory' | 'chat'> => ({
  ...(r.first === null ? {} : { first: r.first }), ...(r.memory === null ? {} : { memory: r.memory }),
  ...(r.chat === null ? {} : { chat: r.chat }),
});
export const keeperRoom = (r: RoomData, told: RoomSpawn['told']): RoomSpawn => ({
  session: r.session, resume: r.resume, cli: r.cli, token: r.token, told, ...historyOf(r),
  ...(r.effort === null ? {} : { effort: r.effort }), ...(r.retune ? { retune: true } : {}),
});
