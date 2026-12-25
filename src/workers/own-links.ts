// What the user keeps beside their CLI's settings, linked into the home of a session with no sandbox, so what the CLI saves
// there in the session is saved for them.
import { access, lstat, readdir, readFile, readlink, realpath, rename, rmdir, symlink, unlink } from 'node:fs/promises';
import { join, relative } from 'node:path';
import { tryCatch } from '../core/result.js';
import { wholeWritten } from './jail-written.js';

export const isThere = async (path: string): Promise<boolean> => (await tryCatch(() => access(path))).ok;
export const namesIn = async (dir: string): Promise<readonly string[]> => {
  const names = await tryCatch(() => readdir(dir));
  return names.ok ? names.value.sort() : [];
};
/** The names in either of two folders. */
export const inEither = async (one: string, other: string): Promise<readonly string[]> => [...new Set([...await namesIn(one), ...await namesIn(other)])];
/** Each link gone from a folder of the home; what the session's own CLI made there stays. */
export const unlinked = async (dir: string): Promise<void> => {
  for (const name of await namesIn(dir)) if ((await tryCatch(() => readlink(join(dir, name)))).ok) await unlink(join(dir, name));
};

/** `one` is the session's, `other` the user's, which may be a link. */
const sameFile = async (one: string, other: string): Promise<boolean> => {
  const [a, b] = await Promise.all([tryCatch(() => wholeWritten(one)), tryCatch(() => readFile(other))]);
  return a.ok && b.ok && a.value.equals(b.value);
};
/** What has this name itself, for a link is never followed: `other` is a link too, and what cannot be read. */
const kindOf = async (path: string): Promise<'folder' | 'file' | 'other' | null> => {
  const is = await tryCatch(() => lstat(path));
  if (!is.ok) return 'code' in is.error && is.error.code === 'ENOENT' ? null : 'other';
  if (is.value.isDirectory()) return 'folder';
  return is.value.isFile() ? 'file' : 'other';
};
/** What the session's CLI made at `at` moved to `to`, the user's own place for it. Nothing there is written over: answers
 *  what is in both and differs, and each link, which stay where they are. Safe only because a session that has run in the
 *  sandbox never goes back to a start without it. */
const moved = async (at: string, to: string): Promise<readonly string[]> => {
  const here = await kindOf(at), there = await kindOf(to);
  if (here === 'other') return [at];
  if (there === null) { await rename(at, to); return []; }
  if (here === 'file' && there === 'file' && await sameFile(at, to)) { await unlink(at); return []; }
  if (here !== 'folder' || there !== 'folder') return [at];
  const kept: string[] = [];
  for (const name of (await readdir(at)).sort()) kept.push(...await moved(join(at, name), join(to, name)));
  if (kept.length === 0) await rmdir(at);
  return kept;
};

/** One name of the home on the user's own, with what `cli` had made in its place moved there first. */
export const linked = async (cli: string, { from, to }: { readonly from: string; readonly to: string }, name: string): Promise<readonly string[]> => {
  const made = await tryCatch(async () => {
    // The user may keep this folder of theirs elsewhere, on a link.
    const here = await isThere(join(to, name)), theirs = await tryCatch(() => realpath(join(from, name)));
    const kept = here ? await moved(join(to, name), theirs.ok ? theirs.value : join(from, name)) : [];
    if (kept.length > 0) return [`your ${cli}’s ${name} is left out: this tab has ${kept.map((file) => relative(to, file)).join(', ')} of its own, which could not be joined with it`];
    await symlink(join(from, name), join(to, name));
    return here ? [`what ${cli} had saved under ${name} in this tab is now in your own ${cli} folder`] : [];
  });
  return made.ok ? made.value : [`your ${cli}’s ${name} is left out: ${made.error.message}`];
};
