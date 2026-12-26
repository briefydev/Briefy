// Whether a tab needs no key or sign-in given to Briefy: it opens with no sandbox, on the sign-ins the user's own CLI has
// (`RoomDoor.ownLogin`). Nothing of those is read here, and whether there are any is the CLI's to find out.
import { PTY } from '../core/budgets.js';
import { tryCatch } from '../core/result.js';
import type { RoomDoor, RoomSpawn, Worker, WorkerAdapter } from './adapter.js';
import { detectJailBackend } from './jail-backend.js';
import { NEEDS_LOGIN } from './keeper-wire.js';
import { couldOpen } from './sandbox-for.js';

/** What pays for such a tab, as the `+` form says it. */
export const OWN_SIGN_INS = 'your own sign-ins';

/** What tells whether the user's work may open with no sandbox here. */
type Here = { readonly repo?: string; readonly adapters?: readonly Pick<WorkerAdapter, 'capability'>[] };
/** Where a login is looked for: in what Briefy keeps, and for a tab that may open with no sandbox in the user's own CLI. */
export type LoginAsks<S> = Here & { readonly store: S };
/** `o` for a tab of which `mayOpen` holds, and what Briefy keeps alone for one that runs in the sandbox. */
export const loginAsks = <O extends LoginAsks<unknown>>(o: O, mayOpen: () => boolean): O | Pick<O, 'store'> => (mayOpen() ? o : { store: o.store });
/** Whether a tab's program runs with no sandbox now. */
export const runsOpen = (h: { readonly lease: { readonly worker: Pick<Worker, 'open'> } | null } | undefined): boolean => h?.lease?.worker.open?.() === true;

/** Whether a CLI's version needs no sandbox. Asking may start the CLI, and the `+` form asks each time it is shown. */
const mayOpen = new WeakMap<RoomDoor, { readonly at: number; readonly said: Promise<boolean> }>();
const versionOpens = (door: RoomDoor): Promise<boolean> => {
  const kept = mayOpen.get(door);
  if (kept !== undefined && Date.now() - kept.at < PTY.ownLoginMs) return kept.said;
  const said = tryCatch(() => door.ready()).then((cli) => cli.ok && cli.value.ok && cli.value.value.boxed === undefined);
  mayOpen.set(door, { at: Date.now(), said });
  // An answer that it cannot run is asked for again: the CLI may be installed or updated meanwhile.
  void said.then((opens) => { if (!opens) mayOpen.delete(door); });
  return said;
};
/** With no `repo` or `adapters` the tab is known to run in the sandbox. */
export const paysItself = async (door: RoomDoor | undefined, { repo, adapters }: Here): Promise<boolean> =>
  repo !== undefined && adapters !== undefined && door?.ownLogin?.() === true && couldOpen({ jail: detectJailBackend(), repo, adapters: () => adapters }) && versionOpens(door);
/** Whether a key given to Briefy is left out of the sessions with no sandbox. */
export const keepsOwnKeys = (door: Pick<RoomDoor, 'asStarted' | 'ownKeys'>): boolean => door.asStarted === true || door.ownKeys === true;
/** The same where Briefy keeps a `key` for it: that one pays, but for a CLI that keeps to its own. */
export const paysFirst = async (door: RoomDoor | undefined, here: Here, key: string | null): Promise<boolean> =>
  (key === null || (door !== undefined && keepsOwnKeys(door) && door.paysOwn?.(process.env) !== false)) && paysItself(door, here);

type Start = { readonly cli: string; readonly open: boolean; readonly token: RoomSpawn['token']; readonly first: string | null; /** What its row says of the start. */ readonly notes: readonly string[] };
/** Why a start that has the sandbox starts no program: its CLI runs there on a key given to Briefy alone, and none was. A CLI with
 *  a sign-in of its own starts signed out and asks for it. */
export const loginMissing = (door: RoomDoor, { cli, open, token, first, notes }: Start): string | null => {
  if (open || token !== null || door.ownLogin === undefined || door.login === undefined || door.signedIn !== undefined) return null;
  return [`${NEEDS_LOGIN}: /drive login ${cli} asks for ${door.login.asks}`, ...(first === null ? [] : [`the text for it was not sent, so send it again: ${first}`]), ...notes].join(' · ');
};
