// **An agent cannot rewrite, remove or add its CLI's hooks** (task row 119, 2026-10-10; the owner: "fix the side issue as
// well thinking from a developer perspective"). A CLI in the jail keeps its hook settings in its own home, which the jail
// writes — measured on this machine: a jailed process moved its whole home to /tmp under seatbelt, and under bubblewrap
// renamed the folder its home's mount lay in, each leaving room for fakes where the CLI reads its hooks. So a room's own
// hook files (`RoomDoor.held`) are made before its jail is drawn, and held: each file read-only, every folder from the
// home down to it pinned — written in, never moved, removed or replaced (`JailSpec.pinned`) — and a folder Briefy alone
// owns emptied of anything else at every start, so nothing an agent added there outlives its session. The settings the
// CLI writes itself — your model, your theme — stay yours to change: they are written afresh at every start.
import { readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { attempt } from '../core/result.js';
import type { HeldHook, RoomDoor } from './adapter.js';
import type { JailSpec } from './jail.js';
import { foldersDown, putAway, realFolders } from './room-home.js';

/** Every folder from `home` down to the one `file` lies in, `home` first. */
const foldersTo = (home: string, file: string): readonly string[] => foldersDown(home, dirname(file));

/** The held files made where the jail will find them, and each folder Briefy owns emptied of what is not Briefy's. */
const made = (home: string, held: readonly HeldHook[]): void => {
  for (const h of held) {
    realFolders(home, dirname(h.file));
    putAway(h.file, { file: true });
    writeFileSync(h.file, '', { flag: 'a' });
  }
  for (const owns of new Set(held.flatMap((h) => (h.owns === undefined ? [] : [h.owns])))) {
    const kept = new Set(held.filter((h) => h.owns === owns).map((h) => relative(owns, h.file).split(sep)[0]));
    const names = attempt(() => readdirSync(owns));
    for (const name of names.ok ? names.value : []) if (!kept.has(name)) rmSync(join(owns, name), { recursive: true, force: true });
  }
};

/** **What a jail holds of its CLI's hooks**: the files never written, the folders down to them never moved — made first,
 *  since a jail is drawn around what is there. `door`: a room's door, or a worker's adapter that holds hooks of its own
 *  (`WorkerAdapter.held`). Nothing for a home-less spawn or one that holds none. */
export const heldIn = (door: Pick<RoomDoor, 'held'> | undefined, home: string | null): { readonly guarded: readonly string[]; readonly pinned: NonNullable<JailSpec['pinned']> } => {
  const held = home === null ? [] : (door?.held?.(home) ?? []);
  if (home === null || held.length === 0) return { guarded: [], pinned: [] };
  made(home, held);
  return { guarded: held.map((h) => h.file), pinned: [...new Set(held.flatMap((h) => foldersTo(home, h.file)))] };
};
