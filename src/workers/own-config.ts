// Your own agent's config, on the terminal you drive (task row 7, 2026-09-26). The attach terminal is the developer
// at the vendor's own CLI, so it reads *their* user-level settings, skills, commands, agents and memory, and their
// user-scope MCP servers — and still never the repo's: the security pass of 2026-09-25 found a repo's settings
// approving commands before the gate was asked, running its own hooks, and pointing the login at a host of the
// repo's choosing, so the repo's project and local sources stay closed and its `.mcp.json` never loads. The private
// home is the CLI's whole config directory, and the jail keeps the developer's own from every worker, so what is
// theirs is copied in at each attach — cloned, where the disk can — but their skills, which are read where they live
// (`skill-links.ts`). A headless worker's copy is `worker-setup.ts`.
//
// Left out, and said here: the plugin registry, whose paths name the developer's own config directory that the jail
// hides, so a copy would load none of them — a room names your plugins to its CLI by `--plugin-dir` instead
// (`own-plugins.ts`, task row 87); and how the CLI signs in, because the worker runs on the login Briefy seeded
// (`vendor-home.ts`), never on a helper of the developer's that the jail would stop anyway.
import { randomUUID } from 'node:crypto';
import { constants, cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdir, readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { OWNER_ONLY, OWNER_ONLY_DIR, paths, TOKEN_FILES } from '../core/paths.js';
import { attempt, tryCatch, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { claudeHome } from '../providers/login-homes.js';
import { configFile } from '../providers/claude-trust.js';
import { pidThere } from '../pid.js';
import { permissionsFrom } from './claude-settings.js';

export const CONFIG_DIR = '.claude';
/** Your own CLI's config folder, found as the CLI finds it (`CLAUDE_CONFIG_DIR`, run on 2.1.325 and 2.1.357: moved, it reads
 *  nothing of `~/.claude`). `from` names a home outright instead. */
export const ownFolder = (from?: string): string => (from === undefined ? claudeHome() : join(from, CONFIG_DIR));
/** The developer's own file of user-scope MCP servers, beside a config directory in its usual place rather than in it. */
const SERVERS_FILE = '.claude.json';
export const SETTINGS = 'settings.json';
/** …and the user's own beside them in a project, which git leaves out. */
export const LOCAL_SETTINGS = 'settings.local.json';
/** The settings a project folder gives the CLI, each time it opens there: their `env` and hooks run as the person. */
export const FOLDER_SETTINGS: readonly string[] = [SETTINGS, LOCAL_SETTINGS].map((name) => join(CONFIG_DIR, name));
/** The servers a project folder names for the CLI: it starts them each time it opens there, and fills the headers of one
 *  on the web from its own environment, logins included. */
export const FOLDER_SERVERS = '.mcp.json';
export const KEYS = 'keybindings.json';
/** Carried whole: what a developer writes for their own agent. */
const CARRIED: readonly string[] = ['CLAUDE.md', 'commands', 'agents', 'output-styles', KEYS];
/** Settings a copy leaves out (see the file comment): how the CLI signs in, and the plugins it cannot load here. */
const LEFT_OUT: ReadonlySet<string> = new Set(['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'enabledPlugins', 'extraKnownMarketplaces']);

/** A JSON file as an object, or null where it is missing or is not one. */
export const objectAt = (path: string): Record<string, unknown> | null => objectOf(attempt((): unknown => JSON.parse(readFileSync(path, 'utf8'))));
/** `objectAt`, off the daemon's loop. */
export const objectIn = async (path: string): Promise<Record<string, unknown> | null> => objectOf(await tryCatch(async (): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'))));
/** `objectAt`, of a text already read. */
export const objectFrom = (text: string): Record<string, unknown> | null => objectOf(attempt((): unknown => JSON.parse(text)));
/** What a file read as JSON holds, where it is an object. */
const objectOf = (read: Result<unknown, Error>): Record<string, unknown> | null => (read.ok && isObject(read.value) ? read.value : null);

/** One setting of the developer's own, as their settings file has it, or undefined. */
export const ownSetting = (key: string, from?: string): unknown => objectAt(join(ownFolder(from), SETTINGS))?.[key];

/** The settings a terminal of the developer's own reads: all but `LEFT_OUT`, each path rule with the paths it has in
 *  `folder`, where they are kept. */
export const terminalSettings = (own: Readonly<Record<string, unknown>>, folder: string): Readonly<Record<string, unknown>> => ({
  ...Object.fromEntries(Object.entries(own).filter(([key]) => !LEFT_OUT.has(key))),
  ...(isObject(own['permissions']) ? { permissions: permissionsFrom(own['permissions'], folder) } : {}),
});

/** A file written for its owner alone: `wx` refuses one already there. */
const ownerOnly = (path: string, text: string, flag: 'w' | 'wx'): void => { writeFileSync(path, text, { mode: OWNER_ONLY, flag }); };

/** A CLI's MCP servers as a file: its path and the flags naming it, none where there are no servers, and what removes it. */
export type McpFile = { readonly path: string | null; readonly flags: readonly string[]; readonly remove: () => Promise<void> };

const serversDir = join(paths.home, TOKEN_FILES.servers);
/** The folder of those files, made for its owner alone before the first is written. */
export const mcpFolder = async (): Promise<void> => { await mkdir(serversDir, { recursive: true, mode: OWNER_ONLY_DIR }); };

/** **MCP servers reach a CLI as a file only you can read**, in Briefy's home, which no jail reads, never as JSON on its
 *  command line. Named by the process that holds the session, and removed once the session ends. */
export const mcpConfigFile = (servers: Readonly<Record<string, unknown>> | null): McpFile => {
  if (servers === null || Object.keys(servers).length === 0) return { path: null, flags: [], remove: () => Promise.resolve() };
  const path = join(serversDir, `${String(process.pid)}-${randomUUID()}.json`);
  ownerOnly(path, JSON.stringify({ mcpServers: servers }), 'wx');
  return { path, flags: ['--mcp-config', path], remove: () => rm(path, { force: true }) };
};

/** Whether the process that wrote a file is gone: its pid names none, or names this one, which came after the file. */
const ownerGone = (name: string): boolean => { const pid = Number.parseInt(name, 10); return pid === process.pid || !pidThere(pid); };
/** Where the files lie, and which of them a sweep may take. An older build wrote them in the home itself, with no owner. */
const SERVER_FILES: readonly (readonly [dir: string, mayGo: (name: string) => boolean])[] = [[serversDir, ownerGone], [paths.home, (name) => /^mcp-[0-9a-f-]+\.json$/u.test(name)]];
/** Server files that a process that ended left behind, written before `since`. A session's holder outlives a daemon, and its
 *  files stay. */
export const sweepMcpConfigs = async (since: number): Promise<void> => {
  for (const [dir, mayGo] of SERVER_FILES) {
    const names = await tryCatch(() => readdir(dir));
    for (const name of names.ok ? names.value.filter(mayGo) : []) {
      const at = join(dir, name), made = await tryCatch(() => stat(at));
      if (made.ok && made.value.mtimeMs < since) await rm(at, { force: true });
    }
  }
};

/** The developer's own config copied into `home`, their settings as `read` gives them; the MCP servers they added for
 *  themselves, for `mcpConfigFile`, or null when they have none. Their skills are laid out apart, where they live
 *  (`skill-links.ts`). */
export const seedOwnConfig = (home: string, from?: string, read = terminalSettings): Readonly<Record<string, unknown>> | null => {
  const dir = ownFolder(from);
  for (const name of CARRIED) {
    const at = join(dir, name);
    if (existsSync(at)) cpSync(at, join(home, name), { recursive: true, force: true, mode: constants.COPYFILE_FICLONE });
  }
  const settings = objectAt(join(dir, SETTINGS));
  // Written for its owner alone: a developer's settings can carry an `env` of their own secrets.
  if (settings !== null) ownerOnly(join(home, SETTINGS), JSON.stringify(read(settings, dir)), 'w');
  const servers = objectAt(from === undefined ? configFile() : join(from, SERVERS_FILE))?.['mcpServers'];
  return isObject(servers) && Object.keys(servers).length > 0 ? servers : null;
};
