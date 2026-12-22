// **Your skills, read where they live.** Every CLI here that reads skills keeps one as a folder with its `SKILL.md` at
// the top, and reads that file to load it. A worker's or a room's home gets each of your skills as a folder of its own:
// its `SKILL.md` written from the text read here, so what a check passed is what the CLI loads however the skill changes
// after, and every other entry a link to where it lives. The jail reads, and never writes, the parts of each skill's
// real folder that hold no file named as a key or a credential (`agent-homes.ts clearReads`): an entry it does not read
// is not linked, and is said.
import { lstat, mkdir, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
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
export type Laying = { readonly reads: (path: string) => boolean; readonly vet?: (text: string) => string | null; readonly unlinked?: readonly string[]; /** Whose a skill is, as its lines name it: `your skill` where absent. */ readonly whose?: string };

/** What the disk holds at `path` itself, a link as the link: null where nothing is. The entry the CLI opens by a name is
 *  this one however the disk spells it, so it is matched by what it is, never by how its name is written. */
const entryAt = async (path: string): Promise<string | null> => {
  const at = await tryCatch(() => lstat(path));
  return at.ok ? `${String(at.value.dev)}:${String(at.value.ino)}` : null;
};

/** Whether `path` is the entry the disk opens as `name` beside it, however either is spelled. */
export const isEntry = async (path: string, name: string): Promise<boolean> => {
  const [at, named] = await Promise.all([entryAt(path), entryAt(join(dirname(path), name))]);
  return at !== null && at === named;
};

/** **The entries of the folder `real` linked into `to` where they live**, but those the CLI would open by one of `held`'s
 *  names and those the jail does not read (`reads`). Returns the ones it does not read, and which of `held` are there. */
export const linkIn = async (real: string, to: string, o: { readonly reads: Laying['reads']; readonly held: readonly string[] }): Promise<{ readonly unread: readonly string[]; readonly held: readonly string[] }> => {
  const entries = await readdir(real);
  const [held, each] = await Promise.all([Promise.all(o.held.map((name) => entryAt(join(real, name)))), Promise.all(entries.map((e) => entryAt(join(real, e))))]);
  const linked = entries.filter((_, i) => { const at = each[i] ?? null; return at === null || !held.includes(at); });
  const unread = linked.filter((e) => !o.reads(join(real, e)));
  await Promise.all(linked.filter((e) => !unread.includes(e)).map((e) => symlink(join(real, e), join(to, e))));
  return { unread, held: o.held.filter((_, i) => held[i] !== null) };
};

/** A skill's `SKILL.md`, read here as the CLI opens it; null where it has none, or why it is not read: a link to where
 *  the jail does not read is no part of the skill. */
const skillText = async (file: string, reads: Laying['reads']): Promise<{ readonly text: string } | { readonly why: string } | null> => {
  const at = await tryCatch(() => realpath(file));
  if (!at.ok) return missing(at.error) ? null : { why: at.error.message };
  return at.value !== file && !reads(at.value) ? { why: `its ${SKILL} links to ${at.value}, which the sandbox does not read` } : { text: await readFile(at.value, 'utf8') };
};

type Read = Awaited<ReturnType<typeof skillText>>;
/** Why a skill read so stays out, or null where it comes. */
const barred = (read: Read, o: Laying): string | null => (read === null ? null : 'why' in read ? read.why : (o.vet?.(read.text) ?? null));

/** One skill laid out in `to`; returns what stays out of it, and why. */
const layOut = async ({ name, real }: Found, to: string, o: Laying): Promise<readonly string[]> => {
  const read = await skillText(join(real, SKILL), o.reads);
  const why = barred(read, o);
  const whose = `${o.whose ?? 'your skill'} ${name}`;
  if (why !== null) return [`${whose} left out: ${why}`];
  await mkdir(join(to, name));
  if (read !== null && 'text' in read) await writeFile(join(to, name, SKILL), read.text);
  const { unread } = await linkIn(real, join(to, name), { reads: o.reads, held: [SKILL, ...(o.unlinked ?? [])] });
  return unread.length === 0 ? [] : [`${whose} comes without ${unread.join(', ')}: the sandbox does not read them where they are kept`];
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
    return laid.ok ? laid.value : [`${o.whose ?? 'your skill'} ${found.name} left out: ${laid.error.message}`];
  }));
  return [...listed.out, ...lines.flat()];
};
