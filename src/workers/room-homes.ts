// **An ended room's home is given back** (task row 82, 2026-10-07). Each room runs its CLI on a home of its own,
// `$BRIEFY_HOME/vendor/room-<id>` (`workers/pool-room.ts`): its login, its sessions, and the CLI's own caches — a
// Codex room's plugin catalog and bundles alone are ~60 MB, fetched again by every room. Nothing removed one: twelve
// rooms killed between 1 and 6 October held ~600 MB on the 7th.
//
// A room comes back only from `running` or `done` (`rooms-api.ts reviveAll`), and `/resume` of a killed one runs a
// plain task on a worker of its own, never the room's session — so a killed or merged room's home is read by nothing.
// It waits the window a dropped goal's checkout waits (`WORKER.reclaimAfterDays`), then goes, at boot, before any room
// is revived. A home whose row is not in the store, or is not a room's, is not known to be spent, and stays.
//
// A room carried on in another CLI (task row 113) never shares a home between two CLIs — their hooks' folder has one
// name in every CLI's home, and a request one left would be read as the next one's: the home its CLI ran on is set aside
// as `room-<id>~<cli>`, kept for the room's life, and goes with the room's own.
import { existsSync } from 'node:fs';
import { readdir, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { WORKER } from '../core/budgets.js';
import { plural } from '../core/words.js';
import { paths } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { taskRows, type Store } from '../memory/store.js';
import { there } from './kept-install.js';
import { roomWorkerId } from './pool-room.js';

const DAY_MS = 86_400_000;
/** Between a room's home and the CLI a home set aside ran: `room-12~codex`. */
const ASIDE = '~';

/** A room's own home: the one its CLI runs on now. */
export const homeOf = (taskId: string, vendor: string = join(paths.home, 'vendor')): string => join(vendor, roomWorkerId(taskId));

/** The home a room's CLI ran on, set aside before another CLI takes the room up (task row 113) — one set aside for that
 *  CLI before, from an earlier switch, gives way to it. */
export const homeAside = async (taskId: string, cli: string, vendor: string = join(paths.home, 'vendor')): Promise<void> => {
  const home = homeOf(taskId, vendor);
  if (!existsSync(home)) return;
  const aside = `${home}${ASIDE}${cli}`;
  await rm(aside, { recursive: true, force: true });
  await tryCatch(() => rename(home, aside));
};

/** That undone: `cli`'s home the room's own again, and the one `other` was to run on set aside. */
export const homeBack = async (taskId: string, { cli, other }: { readonly cli: string; readonly other: string }, vendor: string = join(paths.home, 'vendor')): Promise<void> => {
  await homeAside(taskId, other, vendor);
  const home = homeOf(taskId, vendor), aside = `${home}${ASIDE}${cli}`;
  // A CLI that never had a home of the room left none aside.
  if (await there(aside)) await rename(aside, home);
};

/** A room's homes: its own, and every one set aside by a switch. */
const homesOf = async (vendor: string, taskId: string): Promise<readonly string[]> => {
  const own = roomWorkerId(taskId);
  const listed = await tryCatch(() => readdir(vendor));
  return (listed.ok ? listed.value : []).filter((name) => name === own || name.startsWith(`${own}${ASIDE}`));
};

/** The states no room comes back from: killed (`rooms.ts close`) or landed. */
const ENDED: ReadonlySet<string> = new Set(['failed', 'merged']);

/** Remove the home of every room that ended `WORKER.reclaimAfterDays` ago; the homes it removed, by name. `vendor` is
 *  the directory the homes live in (`$BRIEFY_HOME/vendor`). */
export const sweepRoomHomes = async (store: Pick<Store, 'tasks'>, vendor: string, now: number = Date.now()): Promise<readonly string[]> => {
  const cutoff = now - WORKER.reclaimAfterDays * DAY_MS;
  const removed: string[] = [];
  for (const row of taskRows(store).filter((r) => r.room !== '' && ENDED.has(r.state) && r.updatedAt <= cutoff))
    for (const name of await homesOf(vendor, row.id)) if ((await tryCatch(() => rm(join(vendor, name), { recursive: true, force: true }))).ok) removed.push(name);
  return removed;
};

/** Boot reports reclaimed homes through its usual log, before rooms revive. */
export const logRoomHomes = async (o: { readonly store: Pick<Store, 'tasks'>; readonly vendor: string; readonly log: (line: string) => void }): Promise<void> => {
  const homes = await sweepRoomHomes(o.store, o.vendor);
  if (homes.length > 0) o.log(`boot: removed the homes of ${plural(homes.length, 'ended room')} (${homes.join(', ')}) — killed or merged a week ago or more`);
};
