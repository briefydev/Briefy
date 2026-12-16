// Your own agent's config, on the terminal you drive (task row 7, 2026-09-26). The attach terminal is the developer
// at the vendor's own CLI, so it reads *their* user-level settings, skills, commands, agents and memory, and their
// user-scope MCP servers — and still never the repo's: the security pass of 2026-09-25 found a repo's settings
// approving commands before the gate was asked, running its own hooks, and pointing the login at a host of the
// repo's choosing, so the repo's project and local sources stay closed and its `.mcp.json` never loads. The private
// home is the CLI's whole config directory, and the jail keeps the developer's own from every worker, so what is
// theirs is copied in at each attach — cloned, where the disk can. A headless worker's copy is `worker-setup.ts`.
//
// Left out, and said here: the plugin registry, whose paths name the developer's own config directory that the jail
// hides, so a copy would load none of them — a room names your plugins to its CLI by `--plugin-dir` instead
// (`own-plugins.ts`, task row 87); and how the CLI signs in, because the worker runs on the login Briefy seeded
// (`vendor-home.ts`), never on a helper of the developer's that the jail would stop anyway.
import { constants, cpSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { OWNER_ONLY } from '../core/paths.js';
import { attempt } from '../core/result.js';
import { isObject } from '../core/schema.js';

export const CONFIG_DIR = '.claude';
/** The developer's own file of user-scope MCP servers, beside the config directory rather than in it. */
const SERVERS_FILE = '.claude.json';
export const SETTINGS = 'settings.json';
/** Carried whole: what a developer writes for their own agent. */
const CARRIED: readonly string[] = ['CLAUDE.md', 'skills', 'commands', 'agents', 'output-styles', 'keybindings.json'];
/** Settings a copy leaves out (see the file comment): how the CLI signs in, and the plugins it cannot load here. */
const LEFT_OUT: ReadonlySet<string> = new Set(['apiKeyHelper', 'awsAuthRefresh', 'awsCredentialExport', 'enabledPlugins', 'extraKnownMarketplaces']);

/** A JSON file as an object, or null where it is missing or is not one. */
export const objectAt = (path: string): Record<string, unknown> | null => {
  const read = attempt((): unknown => JSON.parse(readFileSync(path, 'utf8')));
  return read.ok && isObject(read.value) ? read.value : null;
};

/** One setting of the developer's own, as their settings file has it, or undefined. */
export const ownSetting = (key: string, from: string = homedir()): unknown => objectAt(join(from, CONFIG_DIR, SETTINGS))?.[key];

/** The settings a terminal of the developer's own reads: all but `LEFT_OUT`. */
const terminalSettings = (own: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => Object.fromEntries(Object.entries(own).filter(([key]) => !LEFT_OUT.has(key)));

/** The developer's own config copied into `home`, their settings as `read` gives them; the MCP servers they added for themselves, as the one
 *  `--mcp-config` the terminal is started with, or null when they have none. */
export const seedOwnConfig = (home: string, from: string = homedir(), read = terminalSettings): string | null => {
  const dir = join(from, CONFIG_DIR);
  for (const name of CARRIED) {
    const at = join(dir, name);
    if (existsSync(at)) cpSync(at, join(home, name), { recursive: true, force: true, mode: constants.COPYFILE_FICLONE });
  }
  const settings = objectAt(join(dir, SETTINGS));
  // Written for its owner alone: a developer's settings can carry an `env` of their own secrets.
  if (settings !== null) writeFileSync(join(home, SETTINGS), JSON.stringify(read(settings)), { mode: OWNER_ONLY });
  const servers = objectAt(join(from, SERVERS_FILE))?.['mcpServers'];
  return isObject(servers) && Object.keys(servers).length > 0 ? JSON.stringify({ mcpServers: servers }) : null;
};
