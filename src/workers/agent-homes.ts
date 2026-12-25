// The agent CLIs' own homes, which the jail keeps from every worker (`jail.ts SECRET_DIRS`): each holds a login, and
// one vendor's worker must never see another's. Their instruction folders hold none, and the chat reads them.
import type { Dirent } from 'node:fs';
import { access, constants, readdir, readlink, stat } from 'node:fs/promises';
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { within } from '../core/files.js';
import { paths } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { riskOf } from '../core/secrets.js';
import { boundedLook } from './bounded-look.js';
import { besideItself, foundOnDisk, onDiskSoFar, under } from './jail-paths.js';

/** Under the home: each agent CLI's own folder. */
const AGENT_HOMES: readonly string[] = ['.claude', '.codex', '.gemini', '.copilot', '.cursor', '.local/share/opencode', '.config/opencode', '.local/share/amp', '.config/amp', '.config/kilo', '.local/share/kilo', '.local/share/kilo-uts', '.kilo', '.kilocode', '.pi', '.factory', '.qwen', '.kimi-code', '.kimi', '.grok', '.vibe', '.config/crush', '.local/share/crush', '.config/goose', '.local/share/goose'];
/** The variables that move one of those folders, and the folder's place in what each names: read off each CLI's own source
 *  or binary (its room's file says where, and Crush's and Vibe's source). */
const MOVES: readonly (readonly [name: string, at: string])[] = [
  ['CLAUDE_CONFIG_DIR', ''], ['CLAUDE_SECURESTORAGE_CONFIG_DIR', ''], ['CODEX_HOME', ''], ['COPILOT_HOME', ''], ['CURSOR_CONFIG_DIR', ''], ['CURSOR_DATA_DIR', ''],
  ['GEMINI_CLI_HOME', '.gemini'], ['QWEN_HOME', ''], ['KIMI_CODE_HOME', ''], ['GROK_HOME', ''], ['PI_CODING_AGENT_DIR', ''], ['FACTORY_HOME_OVERRIDE', '.factory'],
  ['OPENCODE_CONFIG_DIR', ''], ['KILO_CONFIG_DIR', ''], ['GOOSE_PATH_ROOT', ''], ['VIBE_HOME', ''], ['CRUSH_GLOBAL_CONFIG', ''], ['CRUSH_GLOBAL_DATA', ''],
  ...[['XDG_CONFIG_HOME', '.config/'], ['XDG_DATA_HOME', '.local/share/']].flatMap(([name = '', usual = '']) => AGENT_HOMES.filter((d) => d.startsWith(usual)).map((d) => [name, d.slice(usual.length)] as const)),
];

/** The agent CLIs' folders the daemon's environment, which is yours, moved. A relative path names no one folder. One that
 *  holds the home or Briefy's own is passed over: closed, it would take every checkout with it. So is one that names the
 *  usual folder: nothing moved. */
const movedHomes = (home: string): readonly string[] => {
  const moved = MOVES.flatMap(([name, at]) => { const to = process.env[name] ?? ''; return isAbsolute(to) ? [resolve(to, at)] : []; });
  const usual = under(home, AGENT_HOMES);
  return moved.filter((dir) => dir !== sep && !usual.includes(dir) && ![home, paths.home].some((p) => within(p, dir)));
};
/** **Each agent CLI's own folder, where it is**: under the home, and where a variable moved it. */
export const agentHomes = (home: string): readonly string[] => [...new Set([...under(home, AGENT_HOMES), ...movedHomes(home)])];

/** Where a program's package is on the disk, and where the PATH's link names it. */
export type Program = { readonly real: string; readonly named: string };
/** The CLIs you keep in a folder you moved, by their packages, as a jail opens them. */
export type Programs = { readonly programs?: readonly Program[] };
/** The file a package says what it is in: npm's, and Codex's own (`codex-package.json`). */
const isManifest = (name: string): boolean => name === 'package.json' || name.endsWith('-package.json');
/** Whether `path` lies in one of `homes`, and is none of them nor holds one. */
const inside = (path: string, homes: readonly string[]): boolean => homes.some((h) => within(path, h)) && !homes.some((h) => within(h, path));
/** **What starting `file` takes**: the nearest folder above it with a manifest, where all of it may be read (`clearReads`),
 *  else the file alone. Where a file lies says nothing of what lies beside it: only a manifest makes a folder a package. */
const packageOf = async (file: string, homes: readonly string[]): Promise<string> => {
  for (let dir = dirname(file); inside(dir, homes); dir = dirname(dir)) {
    const names = await tryCatch(() => readdir(dir));
    if (names.ok && names.value.some(isManifest)) return (await clearReads([dir]))[0] === dir ? dir : file;
  }
  return file;
};
/** Whether a file is a program: one that may be run, and is named as no key or credential. */
const isProgram = async (file: string): Promise<boolean> => {
  const [at, runs] = await Promise.all([tryCatch(() => stat(file)), tryCatch(() => access(file, constants.X_OK))]);
  return at.ok && at.value.isFile() && runs.ok && !kept(dirname(file), basename(file));
};
/** A program as `opened`, by one path that names it: the package where that path leads through a link to it, else the file. */
const namedBy = async (name: string, file: string, opened: string): Promise<Program> => {
  const up = relative(opened, file).split(sep).filter((part) => part !== '').reduce((at) => dirname(at), name);
  return up !== name && await foundOnDisk(up) === opened ? { real: opened, named: await besideItself(up) } : { real: file, named: await besideItself(name) };
};
const pathDirs = (): readonly string[] => [...new Set((process.env['PATH'] ?? '').split(delimiter).filter((dir) => isAbsolute(dir)))];
/** The paths on your PATH that may lead into `homes`: its links, and each entry of a folder of it that lies there. */
const pathEntries = async (homes: readonly string[]): Promise<readonly string[]> => {
  const entries = await Promise.all(pathDirs().map(async (dir) => {
    const [names, at] = await Promise.all([tryCatch(() => readdir(dir, { withFileTypes: true })), foundOnDisk(dir)]);
    return names.ok ? names.value.filter((e) => e.isSymbolicLink() || homes.some((h) => within(at, h))).map((e) => join(dir, e.name)) : [];
  }));
  return entries.flat();
};
/** **A program of yours kept in a folder you moved**: closed with the folder, a CLI installed there would not start. Found
 *  by your PATH, and opened with its package or alone (`packageOf`). Nothing is read where no folder is moved. */
const movedPrograms = async (home: string): Promise<readonly Program[]> => {
  const named = movedHomes(home);
  if (named.length === 0) return [];
  const usual = new Set(await Promise.all(under(home, AGENT_HOMES).map(foundOnDisk)));
  const moved = (await Promise.all(named.map(async (dir) => ({ dir, at: await foundOnDisk(dir) })))).filter(({ at }) => !usual.has(at));
  if (moved.length === 0) return [];
  const homes = moved.flatMap(({ dir, at }) => [dir, at]);
  const programs = await Promise.all((await pathEntries(homes)).map(async (entry): Promise<readonly Program[]> => {
    const file = await foundOnDisk(entry);
    if (!inside(file, homes) || !(await isProgram(file))) return [];
    const [opened, to] = await Promise.all([packageOf(file, homes), tryCatch(() => readlink(entry))]);
    const names = [entry, ...(to.ok ? [resolve(dirname(entry), to.value)] : [])].filter((name) => inside(name, homes));
    return [{ real: opened, named: opened }, ...await Promise.all(names.map((name) => namedBy(name, file, opened)))];
  }));
  return [...new Map(programs.flat().map((p) => [`${p.real}\0${p.named}`, p])).values()];
};

const looks = boundedLook<readonly Program[]>('a folder you moved an agent CLI to, or one on your PATH,', (last = []) =>
  last.length === 0 ? 'without the programs kept in it' : 'with the programs last found in it',
  'A folder you moved an agent CLI to, or one on your PATH, did not answer when Briefy last looked there: a CLI that reads as missing may be installed.');
/** **Looks for them**, as the daemon starts and before each worker: every link of your PATH is read, which a jail being
 *  made would hold the daemon up for. */
export const seePrograms = (home: string = homedir()): Promise<void> =>
  looks.look(home, () => movedPrograms(home), () => ['-L', ...pathDirs(), ...agentHomes(home), '-maxdepth', '1', '-perm', '-111']);
/** What a worker and its task are told where the last look for them was late. '' where it was not. */
export const movedLate = looks.said;
/** A jail's spec with the programs last found for its home, unless it names its own. */
export const withPrograms = <S extends Programs & { readonly home: string }>(spec: S): S => {
  const programs = spec.programs ?? looks.last(spec.home) ?? [];
  return programs.length === 0 ? spec : { ...spec, programs };
};

/** The folders of an agent CLI's home that hold instructions and tools, never a login: the skills, commands, agents,
 *  plugins and prompts a person installs and an agent reads to do its work. */
const SHARED: readonly string[] = ['skills', 'commands', 'agents', 'plugins', 'prompts', 'output-styles'];

/** **A file of an agent CLI's skills, commands, agents, plugins or prompts** (the 17-job matrix, 2026-11-30: "read
 *  ~/.claude/skills/…/xlsx? It holds secrets." on three jobs, where a plain agent CLI reads its own skills unasked),
 *  by the path the disk has — a link there to a login is the login — and never one whose own name is a key's or a
 *  credential's (`secrets.ts riskOf`). A note (`.md`) anywhere in that home is no login either (2026-12-16: most
 *  of 328 cards were a memory note); a transcript, a setting and a login stay closed. The chat reads these as any file; its own read of the rest stays a card. */
export const agentShared = (path: string, home: string = homedir()): boolean => {
  const at = onDiskSoFar(path);
  const below = (dirs: readonly string[]): string | undefined => dirs.map(onDiskSoFar).find((d) => at.startsWith(`${d}${sep}`));
  const dir = below(sharedDirs(home)) ?? (at.endsWith('.md') ? below(agentHomes(home)) : undefined), rel = dir === undefined ? '' : at.slice(dir.length + 1);
  return dir !== undefined && !kept(dir, rel);
};

/** **Names a login or a key goes by** (the review of #572): past `secrets.ts riskOf`, any name with token, auth, oauth,
 *  credential, secret or apikey in it, an MCP server list (it carries their keys) and a settings file. */
const SECRET_NAME = /token|auth|credential|secret|api[-_]?key|^\.mcp\.json$|^settings.*\.json$/iu;
/** Whether a file is named as a login or a key is, wherever it lies. */
export const loginNamed = (path: string): boolean => riskOf(path) === 'secret' || SECRET_NAME.test(basename(path));
/** Folders kept closed whole: a plugin's own data, and a git store (a marketplace's clone holds its remote's login). */
const closedDir = (root: string, rel: string): boolean => rel.split(sep).includes('.git') || (basename(root) === 'plugins' && (rel === 'data' || rel.startsWith(`data${sep}`)));
/** Whether a file of an instruction folder stays closed: by its name, or the folder it lies in. */
const kept = (root: string, rel: string): boolean => loginNamed(rel) || closedDir(root, dirname(rel));

/** Each agent CLI's instruction folders, as written. */
const sharedDirs = (home: string): readonly string[] => agentHomes(home).flatMap((d) => SHARED.map((s) => join(d, s)));

/** How many entries the folders may hold in all and still be opened to a jail: past it, what is left stays closed. */
const READ_ENTRIES = 20_000;

/** The folders under `dir` that hold no file named as a key or a credential (`secrets.ts riskOf`), as few as cover the
 *  rest: `dir` itself where it holds none, else each of its folders, asked again. A file beside a secret is left shut
 *  with it. Null where the budget ran out: the caller opens nothing of it. */
const clearParts = async (root: string, dir: string, budget: { left: number }): Promise<{ readonly clear: boolean; readonly parts: readonly string[] } | null> => {
  const entries: readonly Dirent[] = await readdir(dir, { withFileTypes: true }).catch(() => []);
  budget.left -= entries.length;
  if (budget.left < 0) return null;
  let clear = !entries.some((e) => !e.isDirectory() && kept(root, relative(root, join(dir, e.name))));
  const parts: string[] = [];
  for (const e of entries.filter((f) => f.isDirectory())) {
    if (closedDir(root, relative(root, join(dir, e.name)))) { clear = false; continue; }
    const below = await clearParts(root, join(dir, e.name), budget);
    if (below === null) return null;
    clear &&= below.clear;
    parts.push(...below.parts);
  }
  return clear ? { clear, parts: [dir] } : { clear, parts };
};

/** **The agent CLIs' instruction folders, for a jail to read** (the coordinator, 2026-11-30: the chat's shell could not
 *  list `~/.claude/skills`, "Operation not permitted"): read, never written (`jail.ts JailSpec.shared`). A file there named
 *  as a key or a credential stays closed, with the files beside it; what is too large to read whole stays closed. */
export const agentReads = async (home: string = homedir()): Promise<readonly string[]> => {
  const there = await Promise.all(sharedDirs(home).map(async (dir) => (await readdir(dir).then(() => true, () => false) ? [dir] : [])));
  return clearReads(there.flat());
};

/** **What a jail may read of `dirs`**, one budget for them all: each folder's parts that hold no file named as a key or a
 *  credential (`clearParts`), the files beside one shut with it. A folder past the budget stays closed whole. */
export const clearReads = async (dirs: readonly string[]): Promise<readonly string[]> => {
  const budget = { left: READ_ENTRIES };
  const open: string[] = [];
  for (const dir of dirs) open.push(...((await clearParts(dir, dir, budget))?.parts ?? []));
  return open;
};
