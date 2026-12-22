// **Your skills, read where they live.** Every CLI here that reads skills keeps one as a folder with its `SKILL.md` at
// the top, and reads that file to load it. A worker's or a room's home gets each of your skills as a folder of its own:
// its `SKILL.md` written from the text read here, so what a check passed is what the CLI loads however the skill changes
// after, and every other entry a link to where it lives. The jail reads, and never writes, the parts of each skill's
// real folder that hold no file named as a key or a credential (`agent-homes.ts clearReads`): an entry it does not read
// is not linked, and is said.
import { mkdir, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tryCatch } from '../core/result.js';
import { clearReads } from './agent-homes.js';

const SKILL = 'SKILL.md';

/** One skill: its name in your skills folder, and the real folder it lives in. */
type Found = { readonly name: string; readonly real: string };
type Listed = { readonly found: readonly Found[]; readonly out: readonly string[] };

const missing = (e: Error): boolean => 'code' in e && e.code === 'ENOENT';

/** The skill `name` in `root` by its real folder, or null where it is none: a link that leads nowhere, or to a file. */
const skillAt = async (root: string, name: string): Promise<Listed> => {
  const real = await tryCatch(async () => { const at = await realpath(join(root, name)); return (await stat(at)).isDirectory() ? at : null; });
  if (real.ok) return { found: real.value === null ? [] : [{ name, real: real.value }], out: [] };
  return { found: [], out: missing(real.error) ? [] : [`your skill ${name} left out: ${real.error.message}`] };
};

/** The skills in each of `roots`, and why any could not be read. */
const skillsIn = async (roots: readonly string[]): Promise<Listed> => {
  const each = await Promise.all(roots.map(async (root): Promise<readonly Listed[]> => {
    const names = await tryCatch(() => readdir(root));
    if (!names.ok) return [{ found: [], out: missing(names.error) ? [] : [`your skills in ${root} left out: ${names.error.message}`] }];
    return Promise.all(names.value.map((name) => skillAt(root, name)));
  }));
  const all = each.flat();
  return { found: all.flatMap((l) => l.found), out: all.flatMap((l) => l.out) };
};

/** **The folders a jail reads of the skills in `roots`** (`WorkerAdapter.shares`): the clear parts of each skill's real
 *  folder. A skill that cannot be read here is said where it is laid out (`laySkills`). */
export const skillShares = async (roots: readonly string[]): Promise<readonly string[]> => clearReads((await skillsIn(roots)).found.map((f) => f.real));

/** How a home takes your skills: the jail's own reading of a path; and, for a CLI that runs outside the jail, why a
 *  skill's `SKILL.md` keeps it out (`vet`, null where it comes), and the entries that would switch more of it on. */
export type Laying = { readonly reads: (path: string) => boolean; readonly vet?: (text: string) => string | null; readonly unlinked?: readonly string[] };

/** A skill's `SKILL.md`, read here, or why it is not: a link to where the jail does not read is no part of the skill. */
const skillText = async (file: string, reads: Laying['reads']): Promise<{ readonly text: string } | { readonly why: string }> => {
  const at = await realpath(file);
  return at !== file && !reads(at) ? { why: `its ${SKILL} links to ${at}, which the sandbox does not read` } : { text: await readFile(at, 'utf8') };
};

/** One skill laid out in `to`; returns what stays out of it, and why. */
const layOut = async ({ name, real }: Found, to: string, o: Laying): Promise<readonly string[]> => {
  const entries = await readdir(real);
  const read = entries.includes(SKILL) ? await skillText(join(real, SKILL), o.reads) : null;
  const why = read === null ? null : 'why' in read ? read.why : (o.vet?.(read.text) ?? null);
  if (why !== null) return [`your skill ${name} left out: ${why}`];
  const linked = entries.filter((e) => e !== SKILL && !(o.unlinked ?? []).includes(e));
  const unread = linked.filter((e) => !o.reads(join(real, e)));
  await mkdir(join(to, name));
  await Promise.all([
    ...(read === null || 'why' in read ? [] : [writeFile(join(to, name, SKILL), read.text)]),
    ...linked.filter((e) => !unread.includes(e)).map((e) => symlink(join(real, e), join(to, name, e))),
  ]);
  return unread.length === 0 ? [] : [`your skill ${name} comes without ${unread.join(', ')}: the sandbox does not read them where they are kept`];
};

/** **Your skills in `root`, laid out again in `to`** (see the file comment): one you removed goes, one you changed is
 *  read as it now is. Returns what stays out, and why; nothing here stops the home from opening. */
export const laySkills = async (root: string, to: string, o: Laying): Promise<readonly string[]> => {
  const gone = await tryCatch(() => rm(to, { recursive: true, force: true }));
  if (!gone.ok) return [`your skills left out: ${gone.error.message}`];
  const listed = await skillsIn([root]);
  if (listed.found.length === 0) return listed.out;
  const made = await tryCatch(() => mkdir(to, { recursive: true }));
  if (!made.ok) return [`your skills left out: ${made.error.message}`];
  const lines = await Promise.all(listed.found.map(async (found) => {
    const laid = await tryCatch(() => layOut(found, to, o));
    return laid.ok ? laid.value : [`your skill ${found.name} left out: ${laid.error.message}`];
  }));
  return [...listed.out, ...lines.flat()];
};
