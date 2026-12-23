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
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { OWNER_ONLY, paths } from '../core/paths.js';
import { attempt, tryCatch, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';

export const CONFIG_DIR = '.claude';
/** The developer's own file of user-scope MCP servers, beside the config directory rather than in it. */
const SERVERS_FILE = '.claude.json';
export const SETTINGS = 'settings.json';
/** The settings a project folder gives the CLI, each time it opens there: their `env` and hooks run as the person. */
export const FOLDER_SETTINGS: readonly string[] = [SETTINGS, 'settings.local.json'].map((name) => join(CONFIG_DIR, name));
/** The servers a project folder names for the CLI: it starts them each time it opens there, and fills the headers of one
 *  on the web from its own environment, logins included. */
export const FOLDER_SERVERS = '.mcp.json';
const KEYS = 'keybindings.json';
/** Carried whole: what a developer writes for their own agent. */
const CARRIED: readonly string[] = ['CLAUDE.md', 'commands', 'agents', 'output-styles', KEYS];
/** Settings a copy leaves out (see the file comment): how the CLI signs in, and the plugins it cannot load here. */
const LEFT_OUT: ReadonlySet<string> = new Set(['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'enabledPlugins', 'extraKnownMarketplaces']);

/** A JSON file as an object, or null where it is missing or is not one. */
export const objectAt = (path: string): Record<string, unknown> | null => objectOf(attempt((): unknown => JSON.parse(readFileSync(path, 'utf8'))));
/** `objectAt`, off the daemon's loop. */
export const objectIn = async (path: string): Promise<Record<string, unknown> | null> => objectOf(await tryCatch(async (): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'))));
/** What a file read as JSON holds, where it is an object. */
const objectOf = (read: Result<unknown, Error>): Record<string, unknown> | null => (read.ok && isObject(read.value) ? read.value : null);

/** One setting of the developer's own, as their settings file has it, or undefined. */
export const ownSetting = (key: string, from: string = homedir()): unknown => objectAt(join(from, CONFIG_DIR, SETTINGS))?.[key];

/** The settings a terminal of the developer's own reads: all but `LEFT_OUT`. */
const terminalSettings = (own: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => Object.fromEntries(Object.entries(own).filter(([key]) => !LEFT_OUT.has(key)));

/** A file written for its owner alone: `wx` refuses one already there. */
const ownerOnly = (path: string, text: string, flag: 'w' | 'wx'): void => { writeFileSync(path, text, { mode: OWNER_ONLY, flag }); };

/** A CLI's MCP servers as a file: its path and the flags naming it, none where there are no servers, and what removes it. */
export type McpFile = { readonly path: string | null; readonly flags: readonly string[]; readonly remove: () => Promise<void> };

/** **MCP servers reach a CLI as a file only you can read**, in Briefy's home, which no jail reads, never as JSON on its
 *  command line. Removed once the session ends. */
export const mcpConfigFile = (servers: Readonly<Record<string, unknown>> | null): McpFile => {
  if (servers === null || Object.keys(servers).length === 0) return { path: null, flags: [], remove: () => Promise.resolve() };
  const path = join(paths.home, `mcp-${randomUUID()}.json`);
  ownerOnly(path, JSON.stringify({ mcpServers: servers }), 'wx');
  return { path, flags: ['--mcp-config', path], remove: () => rm(path, { force: true }) };
};

/** Server files a daemon that stopped left behind: any written before `since`. */
export const sweepMcpConfigs = async (since: number): Promise<void> => {
  const names = await tryCatch(() => readdir(paths.home));
  for (const name of names.ok ? names.value.filter((n) => /^mcp-[0-9a-f-]+\.json$/u.test(n)) : []) {
    const at = join(paths.home, name), made = await tryCatch(() => stat(at));
    if (made.ok && made.value.mtimeMs < since) await rm(at, { force: true });
  }
};

/** Your own keys, in a worker's home its terminal opens on: the rest of your setup is there already (`worker-setup.ts`). */
export const carryKeys = (home: string, from: string = homedir()): void => {
  const at = join(from, CONFIG_DIR, KEYS);
  if (existsSync(at)) cpSync(at, join(home, KEYS), { force: true, mode: constants.COPYFILE_FICLONE });
};

/** The developer's own config copied into `home`, their settings as `read` gives them; the MCP servers they added for
 *  themselves, for `mcpConfigFile`, or null when they have none. Their skills are laid out apart, where they live
 *  (`skill-links.ts`). */
export const seedOwnConfig = (home: string, from: string = homedir(), read = terminalSettings): Readonly<Record<string, unknown>> | null => {
  const dir = join(from, CONFIG_DIR);
  for (const name of CARRIED) {
    const at = join(dir, name);
    if (existsSync(at)) cpSync(at, join(home, name), { recursive: true, force: true, mode: constants.COPYFILE_FICLONE });
  }
  const settings = objectAt(join(dir, SETTINGS));
  // Written for its owner alone: a developer's settings can carry an `env` of their own secrets.
  if (settings !== null) ownerOnly(join(home, SETTINGS), JSON.stringify(read(settings)), 'w');
  const servers = objectAt(join(from, SERVERS_FILE))?.['mcpServers'];
  return isObject(servers) && Object.keys(servers).length > 0 ? servers : null;
};
