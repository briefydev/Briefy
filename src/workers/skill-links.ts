// **Your skills, read where they live.** Every CLI here that reads skills keeps one as a folder with its `SKILL.md` at
// the top, and reads that file to load it. A worker's or a room's home gets each of your skills as a folder of its own:
// its `SKILL.md` written from the text read here, so what a check passed is what the CLI loads however the skill changes
// after, and every other entry a link to where it lives. The jail reads, and never writes, the parts of each skill's
// real folder that hold no file named as a key or a credential (`agent-homes.ts clearReads`): an entry it does not read
// is not linked, and is said.
import { lstat, mkdir, readdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { tryCatch } from '../core/result.js';
import { clearReads } from './agent-homes.js';
import type { Checked } from './own-programs.js';

const SKILL = 'SKILL.md';

/** One skill: its name in your skills folder, and the real folder it lives in. */
type Found = { readonly name: string; readonly real: string };
type Listed = { readonly found: readonly Found[]; readonly out: readonly string[] };

const missing = (e: Error): boolean => 'code' in e && e.code === 'ENOENT';

/** A folder of skills; `within`: the folder each must really lie in, wherever a link of its leads. */
export type Root = { readonly root: string; readonly within?: string; readonly whose?: string };

/** Whether `path` really lies in `dir`, or is it: each read through its links. */
const liesIn = async (dir: string, path: string): Promise<boolean> => {
  const [top, at] = await Promise.all([realpath(dir), realpath(path)]);
  return at === top || at.startsWith(`${top}${sep}`);
};

/** The skill `name` in `root` by its real folder, or null where it is none: a link that leads nowhere, or to a file. */
const skillAt = async ({ root, within, whose = 'your skill' }: Root, name: string): Promise<Listed> => {
  const real = await tryCatch(async () => {
    const at = await realpath(join(root, name));
    if (within !== undefined && !(await liesIn(within, at))) throw new Error('it links out of the plugin’s folder');
    return (await stat(at)).isDirectory() ? at : null;
  });
  if (real.ok) return { found: real.value === null ? [] : [{ name, real: real.value }], out: [] };
  return { found: [], out: missing(real.error) ? [] : [`${whose} ${name} left out: ${real.error.message}`] };
};

/** The skills in each of `roots`, and why any could not be read. */
const skillsIn = async (roots: readonly Root[]): Promise<Listed> => {
  const each = await Promise.all(roots.map(async (at): Promise<readonly Listed[]> => {
    const { root } = at;
    const names = await tryCatch(() => readdir(root));
    if (!names.ok) return [{ found: [], out: missing(names.error) ? [] : [`your skills in ${root} left out: ${names.error.message}`] }];
    return Promise.all(names.value.map((name) => skillAt(at, name)));
  }));
  const all = each.flat();
  return { found: all.flatMap((l) => l.found), out: all.flatMap((l) => l.out) };
};

/** **The folders a jail reads of the skills in `roots`** (`WorkerAdapter.shares`): the clear parts of each skill's real
 *  folder. `plugins`: those of your plugins, each held to its plugin's folder. A skill that cannot be read here is said where
 *  it is laid out (`laySkills`). */
export const skillShares = async (roots: readonly string[], plugins: readonly Root[] = []): Promise<readonly string[]> => clearReads((await skillsIn([...roots.map((root) => ({ root })), ...plugins])).found.map((f) => f.real));

/** How a home takes your skills: the jail's own reading of a path; and, for a CLI that runs outside the jail, why a
 *  skill's `SKILL.md` keeps it out, or the text it comes as (`vet`), the entries that would switch more of it on, held out of
 *  each skill's top and of the folder of skills itself (`unlinked`), and how its text is written for that home
 *  (`rewrite`), before it is checked. */
export type Laying = {
  readonly reads: (path: string) => boolean; readonly vet?: (text: string) => Checked; readonly unlinked?: readonly string[];
  readonly rewrite?: (text: string) => string;
  /** The plugin's folder, which each skill must really lie in. */ readonly within?: string;
  /** Entries of the folder of skills that are the CLI's own, and no skill: never laid out. */ readonly apart?: readonly string[];
  /** Whose a skill is, as its lines name it: `your skill` where absent. */ readonly whose?: string;
};

/** **Each of `names` the disk opens in `dir`, removed**; returns those it found. `dir` is one Briefy alone writes, so what
 *  it holds is matched by what the disk opens there, however either name is spelled, and cannot change under the check. */
export const heldOut = async (dir: string, names: readonly string[]): Promise<readonly string[]> => {
  const found = await Promise.all(names.map(async (name) => ((await tryCatch(() => lstat(join(dir, name)))).ok ? [name] : [])));
  await Promise.all(found.flat().map((name) => rm(join(dir, name), { recursive: true, force: true })));
  return found.flat();
};

/** **The entries of the folder `real` linked into `to` where they live**, but those the jail does not read (`reads`), and
 *  none at any of `held`'s names in `to`. Returns the ones it does not read, but `held`'s, which no reading decides, in
 *  one order on every disk. */
const linkIn = async (real: string, to: string, o: { readonly reads: Laying['reads']; readonly held: readonly string[] }): Promise<readonly string[]> => {
  const entries = (await readdir(real)).sort();
  const unread = entries.filter((e) => !o.reads(join(real, e)));
  await Promise.all(entries.filter((e) => !unread.includes(e)).map((e) => symlink(join(real, e), join(to, e))));
  await heldOut(to, o.held);
  return unread.filter((e) => !o.held.includes(e));
};

/** A skill's `SKILL.md`, read here as the CLI opens it; null where it has none, or why it is not read: a link to where
 *  the jail does not read is no part of the skill. */
const skillText = async (file: string, reads: Laying['reads'], rewrite: (text: string) => string): Promise<{ readonly text: string } | { readonly why: string } | null> => {
  const at = await tryCatch(() => realpath(file));
  if (!at.ok) return missing(at.error) ? null : { why: at.error.message };
  return at.value !== file && !reads(at.value) ? { why: `its ${SKILL} links to ${at.value}, which the sandbox does not read` } : { text: rewrite(await readFile(at.value, 'utf8')) };
};

/** A skill where it lives: the file its CLI would open, and that file's text. */
export type SkillFile = { readonly name: string; readonly file: string; readonly text: string };
/** The skills in `roots` as files the jail reads (`reads`), for a worker told of them where a home takes them laid out
 *  (`laySkills`), and why any stays out. */
export const skillFiles = async (roots: readonly Root[], reads: Laying['reads']): Promise<{ readonly files: readonly SkillFile[]; readonly out: readonly string[] }> => {
  const each = await Promise.all(roots.map(async (root) => {
    const { found, out } = await skillsIn([root]);
    const read = await Promise.all(found.map(async ({ name, real }): Promise<SkillFile | string | null> => {
      const file = join(real, SKILL), whose = `${root.whose ?? 'your skill'} ${name}`;
      const said = await tryCatch(() => skillText(file, reads, (text) => text));
      if (!said.ok) return `${whose} left out: ${said.error.message}`;
      if (said.value === null) return null;
      if ('why' in said.value) return `${whose} left out: ${said.value.why}`;
      return reads(file) ? { name, file, text: said.value.text } : `${whose} left out: the sandbox does not read its ${SKILL}`;
    }));
    return { files: read.filter((r) => r !== null && typeof r !== 'string'), out: [...out, ...read.filter((r) => typeof r === 'string')] };
  }));
  return { files: each.flatMap((e) => e.files), out: each.flatMap((e) => e.out) };
};

type Read = Awaited<ReturnType<typeof skillText>>;
/** A skill as it is laid out: its text checked (`Laying.vet`), or why it stays out; null where it has none. */
const checked = (read: Read, o: Laying): Checked | null => (read === null || 'why' in read || o.vet === undefined ? read : o.vet(read.text));

/** One skill laid out in `to`; returns what stays out of it, and why. */
const layOut = async ({ name, real }: Found, to: string, o: Laying): Promise<readonly string[]> => {
  const skill = checked(await skillText(join(real, SKILL), o.reads, o.rewrite ?? ((text) => text)), o);
  const whose = `${o.whose ?? 'your skill'} ${name}`;
  if (skill !== null && 'why' in skill) return [`${whose} left out: ${skill.why}`];
  await mkdir(join(to, name));
  const unread = await linkIn(real, join(to, name), { reads: o.reads, held: [SKILL, ...(o.unlinked ?? [])] });
  // Written new, never through a link: what the check passed is what the CLI opens.
  if (skill !== null) await writeFile(join(to, name, SKILL), skill.text, { flag: 'wx' });
  return [...(skill?.note === undefined ? [] : [`${whose} ${skill.note}`]), ...(unread.length === 0 ? [] : [`${whose} comes without ${unread.join(', ')}: the sandbox does not read them where they are kept`])];
};

/** **Your skills in `root`, laid out again in `to`** (see the file comment): one you removed goes, one you changed is
 *  read as it now is. Returns what stays out, and why; nothing here stops the home from opening. */
export const laySkills = async (root: string, to: string, o: Laying): Promise<readonly string[]> => {
  const gone = await tryCatch(() => rm(to, { recursive: true, force: true }));
  if (!gone.ok) return [`your skills left out: ${gone.error.message}`];
  const all = await skillsIn([{ root, ...(o.within === undefined ? {} : { within: o.within }), ...(o.whose === undefined ? {} : { whose: o.whose }) }]), listed = { ...all, found: all.found.filter((f) => !(o.apart ?? []).includes(f.name)) };
  if (listed.found.length === 0) return listed.out;
  const made = await tryCatch(() => mkdir(to, { recursive: true }));
  if (!made.ok) return [`your skills left out: ${made.error.message}`];
  const lines = await Promise.all(listed.found.map(async (found) => {
    const laid = await tryCatch(() => layOut(found, to, o));
    return laid.ok ? laid.value : [`${o.whose ?? 'your skill'} ${found.name} left out: ${laid.error.message}`];
  }));
  await heldOut(to, o.apart ?? []);
  return [...listed.out, ...lines.flat(), ...(await rootHeld(to, o))];
};

/** **The folder of skills held as each skill's is**: a skill laid out at one of `unlinked`'s names, however the disk
 *  spells it, would put that entry at the folder's top, so it is removed there too. Returns what it removed, and why. */
const rootHeld = async (to: string, o: Laying): Promise<readonly string[]> => {
  const held = await tryCatch(() => heldOut(to, o.unlinked ?? []));
  if (!held.ok) return [`your skills folder may keep ${(o.unlinked ?? []).join(', ')}: ${held.error.message}`];
  return held.value.map((name) => `${o.whose ?? 'your skill'} ${name} left out: it would switch the folder of skills on as a plugin`);
};
