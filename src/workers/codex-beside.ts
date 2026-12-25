// What a Codex session's home holds beside its config. With no sandbox it links to what the user keeps in their own Codex
// folder, so what Codex saves there in the session is saved for them; their sign-in is not among it.
import { access, lstat, mkdir, readdir, readFile, readlink, realpath, rename, rm, rmdir, symlink, unlink } from 'node:fs/promises';
import { basename, isAbsolute, join, normalize, relative, sep } from 'node:path';
import { tryCatch } from '../core/result.js';
import { codexHome } from '../providers/login-homes.js';
import { CONFIG, configAt, tableOf, VARIABLES, type Table } from './codex-own.js';
import { wholeWritten } from './jail-written.js';
import { memorySeeded } from './own-memory.js';
import type { OwnStart } from './own-start.js';
import { writeMade } from './room-home.js';

/** Codex keeps what it allows for good in this folder, and makes it on the first yes. */
const RULES = 'rules';
/** What Codex reads beside its config, by its name in a Codex home. */
const BESIDE: readonly string[] = ['agents', 'plugins', 'prompts', RULES, 'themes'];
const SKILLS = 'skills';
/** The skills a Codex brings itself, which each home has its own of. */
const BROUGHT = '.system';
/** Codex's memory folders, one for each version of its memory. */
const MEMORIES: readonly string[] = ['memories', 'memories_v2'];
/** Never linked, whatever a config names. */
const APART: ReadonlySet<string> = new Set([CONFIG, 'auth.json', '.credentials.json', VARIABLES, 'hooks.json', 'sessions', SKILLS, ...MEMORIES]);

/** The files a config names from the folder it lies in, each by its first folder there. */
const namedBeside = (config: Table): readonly string[] => {
  const agents = Object.values(tableOf(config['agents'])).map((agent) => tableOf(agent)['config_file']);
  return [config['model_instructions_file'], config['experimental_compact_prompt_file'], ...agents]
    .filter((path) => typeof path === 'string').filter((path) => !isAbsolute(path) && !path.startsWith('~'))
    .map((path) => normalize(path).split(sep)[0] ?? '').filter((name) => name !== '' && name !== '.' && name !== '..');
};

const isThere = async (path: string): Promise<boolean> => (await tryCatch(() => access(path))).ok;
const namesIn = async (dir: string): Promise<readonly string[]> => {
  const names = await tryCatch(() => readdir(dir));
  return names.ok ? names.value : [];
};
/** Each link gone from a folder of the home; what the session's own Codex made there stays. */
const unlinked = async (dir: string): Promise<void> => {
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
/** What the session's Codex made at `at` moved to `to`, the user's own place for it. Nothing there is written over: answers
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

/** One name of the home on the user's own, with what Codex had made in its place moved there first. */
const linked = async (from: string, to: string, name: string): Promise<readonly string[]> => {
  const made = await tryCatch(async () => {
    // The user may keep this folder of theirs elsewhere, on a link.
    const here = await isThere(join(to, name)), theirs = await tryCatch(() => realpath(join(from, name)));
    const kept = here ? await moved(join(to, name), theirs.ok ? theirs.value : join(from, name)) : [];
    if (kept.length > 0) return [`your Codex’s ${name} is left out: this tab has ${kept.map((file) => relative(to, file)).join(', ')} of its own, which could not be joined with it`];
    await symlink(join(from, name), join(to, name));
    return here ? [`what Codex had saved under ${name} in this tab is now in your own Codex folder`] : [];
  });
  return made.ok ? made.value : [`your Codex’s ${name} is left out: ${made.error.message}`];
};

const LEARNT = 'what Codex learns in this session stays with this tab: its memory here is a copy of yours';
/** Says that a home holds a copy of the user's memory. */
const COPIED = 'briefy-memory-copied';
/** **The user's memory as this session has it: a copy.** It is Codex's one memory for all their repositories. Codex keeps the
 *  record behind these files in its state database, which the session does not share, so with a link a consolidation in the
 *  session would remove the user's own summaries. A folder the session has already stays. */
const memoryCopied = async (from: string, home: string): Promise<readonly string[]> => {
  const left: string[] = [];
  for (const name of MEMORIES) if (!await isThere(join(home, name))) left.push(...await memorySeeded(join(from, name), join(home, name)));
  if ((await Promise.all(MEMORIES.map((name) => isThere(join(home, name))))).includes(true)) writeMade(join(home, COPIED), '');
  const on = tableOf((await configAt(join(from, CONFIG)))['features'])['memories'] === true;
  return on ? [...left, LEARNT] : left;
};
const NOT_KEPT = 'what Codex learned in this tab before it moved to the sandbox was not kept: its copy of your memory could not be set aside and was removed. Your own memory is as it was';
/** That copy moved out of the home, which a sandboxed session reads. It lies where the tab's other homes do, and goes with them.
 *  One that cannot be moved is removed; a start that could still read it fails. */
const memoryOut = async (home: string): Promise<readonly string[]> => {
  if (!await isThere(join(home, COPIED))) return [];
  const out = `${home}~memory-${String(Date.now())}`, made = await tryCatch(() => mkdir(out));
  let kept = true;
  for (const at of MEMORIES.map((name) => join(home, name))) {
    if (!await isThere(at)) continue;
    if (made.ok && (await tryCatch(() => rename(at, join(out, basename(at))))).ok) continue;
    kept = false;
    const gone = await tryCatch(() => rm(at, { recursive: true, force: true }));
    if (!gone.ok) throw new Error(`the copy of your Codex memory in ${at} can be neither moved nor removed, and the sandbox would read it: ${gone.error.message}`);
  }
  await rm(join(home, COPIED), { force: true });
  return kept ? [] : [NOT_KEPT];
};

/** **A session's home made ready beside its config**: with no sandbox it links to what the user keeps in theirs, and in the
 *  sandbox it links to nothing and holds nothing of their memory. Answers what is left out, moved or not kept. */
export const codexBeside = async (home: string, own: OwnStart | undefined): Promise<readonly string[]> => {
  const skills = join(home, SKILLS);
  await unlinked(home);
  await unlinked(skills);
  if (own === undefined) return memoryOut(home);
  const from = codexHome(), wanted = new Set([...BESIDE, ...namedBeside(await configAt(join(from, CONFIG)))]);
  await mkdir(skills, { recursive: true });
  const ruled = await tryCatch(() => mkdir(join(from, RULES), { recursive: true }));
  const either = async (one: string, other: string): Promise<readonly string[]> => [...new Set([...await namesIn(one), ...await namesIn(other)])];
  const said = [...own.said, ...(ruled.ok ? [] : [`a command you allow for good in this tab is not kept in your own Codex: ${ruled.error.message}`]), ...await memoryCopied(from, home)];
  for (const name of await either(from, home)) if (wanted.has(name) && !APART.has(name)) said.push(...await linked(from, home, name));
  for (const name of await either(join(from, SKILLS), skills)) if (name !== BROUGHT) said.push(...await linked(join(from, SKILLS), skills, name));
  return said;
};
