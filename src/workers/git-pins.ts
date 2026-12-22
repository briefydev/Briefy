// The pin registry is a leaf: environment construction must not load jail execution code.
import { resolve } from 'node:path';

/** The real git directories for a checkout, captured the one moment they are honest — see `pinCheckout` — and the
 *  checkout of the repo it was cut from, whose installed folders are linked into it (`deps.ts`). */
export type Pin = {
  readonly gitdir: string;
  readonly common: string;
  readonly from?: string;
  /** A tree cut for code nobody has read, in the scratch every jail writes: no jail is given its git dir. */
  readonly closed?: true;
  /** A checkout on a branch (a goal's), whose store is yours: a commit there moves a branch of yours, so it never has a
   *  store of its own (`checkout-common.ts commonNamed`). */
  readonly shared?: true;
};
/** Null is a checkout nobody could vouch for. Only daemon-git records or moves pins. */
export const pins = new Map<string, Pin | null>();
/** **What a repo's installed folders name in its own tree**, by its checkout: the folders its path files add (an editable
 *  install's source), read off the disk as its installs are placed (`deps.ts noteReached`). */
export const reached = new Map<string, readonly string[]>();

/** The recorded git dir for a checkout, or undefined — for callers that watch it (`followHead`) and must not
 *  learn it from the worker's own `.git`. */
export const pinnedGitdir = (path: string): string | undefined => pins.get(resolve(path))?.gitdir;
/** Both recorded git dirs for a checkout, or undefined where none were recorded or none could be vouched for —
 *  what the jail is built from (`gitWritableOf`), so a respawn never learns them from the worker's `.git`. */
export const pinnedDirs = (path: string): Pick<Pin, 'gitdir' | 'common'> | undefined => {
  const pin = pinOf(path);
  return pin === undefined || pin.closed === true ? undefined : { gitdir: pin.gitdir, common: pin.common };
};
/** The pin itself, a closed one's too: what a checkout reads of the repo it was cut from (`gitWritableOf`). */
export const pinOf = (path: string): Pin | undefined => pins.get(resolve(path)) ?? undefined;
