// The agent CLIs' own homes, which the jail keeps from every worker (`jail.ts SECRET_DIRS`): each holds a login, and
// one vendor's worker must never see another's. Their instruction folders hold none, and the chat reads them.
import type { Dirent } from 'node:fs';
import { readdir } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { homedir } from 'node:os';
import { paths } from '../core/paths.js';
import { riskOf } from '../core/secrets.js';
import { onDiskSoFar, under } from './jail-paths.js';

/** Under the home: each agent CLI's own folder. */
const AGENT_HOMES: readonly string[] = ['.claude', '.codex', '.gemini', '.copilot', '.cursor', '.local/share/opencode', '.config/opencode', '.local/share/amp', '.config/amp', '.config/kilo', '.local/share/kilo', '.kilo', '.kilocode', '.pi', '.factory', '.qwen', '.kimi-code', '.kimi', '.grok', '.vibe', '.config/crush', '.local/share/crush', '.config/goose', '.local/share/goose'];
/** The variables that move one of those folders, and the folder's place in what each names: read off each CLI's own source
 *  or binary (its room's file says where, and Crush's and Vibe's source). */
const MOVES: readonly (readonly [name: string, at: string])[] = [
  ['CLAUDE_CONFIG_DIR', ''], ['CLAUDE_SECURESTORAGE_CONFIG_DIR', ''], ['CODEX_HOME', ''], ['COPILOT_HOME', ''], ['CURSOR_CONFIG_DIR', ''], ['CURSOR_DATA_DIR', ''],
  ['GEMINI_CLI_HOME', '.gemini'], ['QWEN_HOME', ''], ['KIMI_CODE_HOME', ''], ['GROK_HOME', ''], ['PI_CODING_AGENT_DIR', ''], ['FACTORY_HOME_OVERRIDE', '.factory'],
  ['OPENCODE_CONFIG_DIR', ''], ['KILO_CONFIG_DIR', ''], ['GOOSE_PATH_ROOT', ''], ['VIBE_HOME', ''], ['CRUSH_GLOBAL_CONFIG', ''], ['CRUSH_GLOBAL_DATA', ''],
  ...[['XDG_CONFIG_HOME', '.config/'], ['XDG_DATA_HOME', '.local/share/']].flatMap(([name = '', usual = '']) => AGENT_HOMES.filter((d) => d.startsWith(usual)).map((d) => [name, d.slice(usual.length)] as const)),
];

/** **Each agent CLI's own folder, where it is**: under the home, and where the daemon's environment, which is yours, moved
 *  it. A relative path names no one folder. One that holds the home or Briefy's own is passed over: closed, it would take
 *  every checkout with it. */
export const agentHomes = (home: string): readonly string[] => {
  const holds = (dir: string): boolean => [home, paths.home].some((p) => p === dir || p.startsWith(dir.endsWith(sep) ? dir : `${dir}${sep}`));
  const moved = MOVES.flatMap(([name, at]) => { const to = process.env[name] ?? ''; return isAbsolute(to) ? [resolve(to, at)] : []; });
  return [...new Set([...under(home, AGENT_HOMES), ...moved.filter((dir) => !holds(dir))])];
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
/** Folders kept closed whole: a plugin's own data, and a git store (a marketplace's clone holds its remote's login). */
const closedDir = (root: string, rel: string): boolean => rel.split(sep).includes('.git') || (basename(root) === 'plugins' && (rel === 'data' || rel.startsWith(`data${sep}`)));
/** Whether a file of an instruction folder stays closed: by its name, or the folder it lies in. */
const kept = (root: string, rel: string): boolean => riskOf(rel) === 'secret' || SECRET_NAME.test(basename(rel)) || closedDir(root, dirname(rel));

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
