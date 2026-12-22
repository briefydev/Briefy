// The pin registry is a leaf: environment construction must not load jail execution code.
import { resolve } from 'node:path';

/** The real git directories for a checkout, captured the one moment they are honest — see `pinCheckout` — and the
 *  checkout of the repo it was cut from, whose installed folders are linked into it (`deps.ts`). */
export type Pin = {
  readonly gitdir: string; readonly common: string; readonly from?: string;
  /** A tree cut for code nobody has read, in the scratch every jail writes: no jail is given its git dir. */ readonly closed?: true;
};
/** Null is a checkout nobody could vouch for. Only daemon-git records or moves pins. */
export const pins = new Map<string, Pin | null>();
/** **A checkout cut for checks alone** (`harness/throwaway.ts checkoutAt`): no git dir of it is written, so it has no pin,
 *  but its jail reads the store it shares and the packages linked in, as recorded when it was cut. */
export const cuts = new Map<string, { readonly common?: string; readonly from: string }>();
/** **What a repo's installed folders name in its own tree**, by its checkout: the folders its path files add (an editable
 *  install's source), read off the disk as its installs are placed (`deps.ts noteReached`). */
export const reached = new Map<string, readonly string[]>();

/** The recorded git dir for a checkout, or undefined — for callers that watch it (`followHead`) and must not
 *  learn it from the worker's own `.git`. */
export const pinnedGitdir = (path: string): string | undefined => pins.get(resolve(path))?.gitdir;
/** Both recorded git dirs for a checkout, or undefined where none were recorded or none could be vouched for —
 *  what the jail is built from (`gitWritableOf`), so a respawn never learns them from the worker's `.git`. */
export const pinnedDirs = (path: string): Pin | undefined => {
  const pin = pins.get(resolve(path)) ?? undefined;
  return pin === undefined || pin.closed === true ? undefined : pin;
};
