// Your own CLI's memory for a repo, read by that repo's rooms (task row 52). A room kept a memory of its own in its
// private home (`projects/<room id>/memory`), so what you had taught your CLI about the repo never reached a room. A
// room is pointed at your folder instead (`claude-room.ts`), and its jail opens that folder alone, to read and never to
// write (`jail.ts sharedRules`; your word, 2026-10-03): your CLI loads it as your own memory outside any jail, and a
// note a room was fooled into writing there would stand as yours (R20 review).
//
// Read from the 2.1.287 bundle (2026-10-03): the folder is `<config dir>/projects/<key>/memory`, the key made from the
// repo's canonical root — for a linked worktree, the main checkout its store's `commondir` leads back to — and the
// `autoMemoryDirectory` setting moves it, read first from the flag settings a room is started with. Proven against a
// stand-in for the API on loopback, no model: the CLI read the note in the folder it was pointed at, inside the room's
// jail as outside it, and a note it tried to save in a folder it could not write was refused with the session going on.
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join } from 'node:path';
import { pinnedDirs } from './daemon-git.js';
import { real } from './jail.js';
import { ownFolder, ownSetting } from './own-config.js';

/** How much of a key is kept whole; a longer one is cut there and ends in the path's hash (`Jx` in the bundle). */
const KEY_CHARS = 200;
const HASH_FACTOR = 31;
const HASH_RADIX = 36;

/** The CLI's hash of a path: Java's string hash over its UTF-16 units, in 32 bits. */
const hashOf = (path: string): number => {
  let h = 0;
  for (let i = 0; i < path.length; i += 1) h = (Math.imul(h, HASH_FACTOR) + path.charCodeAt(i)) | 0;
  return h;
};

/** The folder name the CLI gives a path under `projects/`: every character but a letter or a digit a dash, and a path
 *  past 200 of them cut there, with a dash and its hash in base 36 after. */
export const projectKey = (path: string): string => {
  const key = path.replaceAll(/[^a-zA-Z0-9]/gu, '-');
  return key.length <= KEY_CHARS ? key : `${key.slice(0, KEY_CHARS)}-${Math.abs(hashOf(path)).toString(HASH_RADIX)}`;
};

/** The main checkout a checkout of Briefy's belongs to — the root the CLI keys a repo's memory by — from the pin Briefy
 *  took when it cut the checkout, never from a `.git` the worker can rewrite (§1.51). Its real path: the CLI keys a
 *  checkout by the path the kernel gives its working directory (`/tmp/x` was `-private-tmp-x`, measured). */
const mainCheckoutOf = (checkout: string): string | null => {
  const common = pinnedDirs(checkout)?.common;
  return common === undefined ? null : real(basename(common) === '.git' ? dirname(common) : common);
};
/** That checkout where it may be taken for a project: the user's home folder holds their own settings, and is none. */
export const projectOf = (checkout: string): string | null => {
  const main = mainCheckoutOf(checkout);
  return main === real(homedir()) ? null : main;
};

const inHome = (path: string): string => (path.startsWith('~/') ? join(homedir(), path.slice('~/'.length)) : path);
/** The folder the user's own CLI keeps its memory of the repository in, there or not: the one their settings name, else its usual place. */
export const ownMemoryOf = (checkout: string, from?: string): string | null => {
  const named = ownSetting('autoMemoryDirectory', from), at = typeof named === 'string' ? inHome(named) : '', main = mainCheckoutOf(checkout);
  if (isAbsolute(at)) return at;
  return main === null ? null : join(ownFolder(from), 'projects', projectKey(main), 'memory');
};

/** **The memory your own CLI keeps for the repo a checkout belongs to**, for a room to read. Null where you keep none
 *  for it yet — a room only reads, so nothing is made in your home — where Briefy holds no pin for the checkout, or where
 *  your settings keep your memory in a folder of their own: the room then keeps its own, as before. */
export const sharedMemoryOf = (checkout: string, from?: string): string | null => {
  const memory = ownSetting('autoMemoryDirectory', from) === undefined ? ownMemoryOf(checkout, from) : null;
  return memory !== null && existsSync(memory) ? memory : null;
};
