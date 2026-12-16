// **A worker is your own agent** (the owner, 2026-12-16): a headless worker starts with the settings, instructions,
// skills, commands, agents, hooks and plugins you gave your own CLI, as a room does (`own-config.ts`, `own-plugins.ts`).
// It read none of them, so the same request met a lesser agent here than in your own terminal. Never the repo's: those
// sources stay closed (`claude-home.ts INSTRUCTIONS_ONLY`).
//
// Nobody is at this terminal, and what the worker runs can read its home. So three things of your settings stay out:
// - `env`: it can hold your keys, and can name another shell prefix or proxy, which is a way out of the jail;
// - what answers a permission for you: your allow rules, and a PreToolUse or PermissionRequest hook — as a plugin with one
//   stays out of a room. Your deny and ask rules come along. A skill can allow its own commands, so `stillAsks` sends every
//   command and edit to Briefy's gate whatever the CLI would have let through;
// - what would turn Briefy's own hooks or jail off: `disableAllHooks`, and the CLI's own sandbox, which cannot nest in it.
// Your MCP servers are named for workers with `/context add` (`context-servers.ts`): a server can hold a key as well.
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { constants } from 'node:fs';
import { cp, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { log } from '../core/log.js';
import { OWNER_ONLY } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { CONFIG_DIR, LEFT_OUT, objectAt, SETTINGS } from './own-config.js';
import { enabledPlugins, leftOutNote, pluginFolders, vetPlugins } from './own-plugins.js';

/** What you wrote for your own agent, each replaced whole: one you removed goes with the next worker. */
const CARRIED: readonly string[] = ['CLAUDE.md', 'skills', 'commands', 'agents', 'output-styles'];
const NOT_A_WORKERS: ReadonlySet<string> = new Set([...LEFT_OUT, 'env', 'disableAllHooks', 'sandbox', 'statusLine']);
const ANSWERING: ReadonlySet<string> = new Set(['PreToolUse', 'PermissionRequest']);

const without = (value: unknown, left: ReadonlySet<string>): Readonly<Record<string, unknown>> => (isObject(value) ? Object.fromEntries(Object.entries(value).filter(([key]) => !left.has(key))) : {});

/** Your settings as a headless worker reads them (see the file comment). */
export const workerSettings = (own: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const { deny, ask } = isObject(own['permissions']) ? own['permissions'] : {};
  return {
    ...without(own, new Set([...NOT_A_WORKERS, 'permissions', 'hooks'])),
    permissions: { ...(deny === undefined ? {} : { deny }), ...(ask === undefined ? {} : { ask }) },
    hooks: without(own['hooks'], ANSWERING),
  };
};

/** Your setup copied into a worker's `home`, and the folders of the plugins it takes. Nothing here stops a worker: what
 *  could not be copied is said in the log, and it starts without it. `cli` vets the plugins (`own-plugins.ts`). */
export const carrySetup = async (home: string, cli: string | null, from: string = homedir()): Promise<readonly string[]> => {
  const dir = join(from, CONFIG_DIR);
  const carried = await Promise.all(CARRIED.map(async (name) => {
    await rm(join(home, name), { recursive: true, force: true });
    const copied = await tryCatch(() => cp(join(dir, name), join(home, name), { recursive: true, mode: constants.COPYFILE_FICLONE }));
    return copied.ok || ('code' in copied.error && copied.error.code === 'ENOENT') ? '' : `${name}: ${copied.error.message}`;
  }));
  const settings = await tryCatch(() => writeFile(join(home, SETTINGS), JSON.stringify(workerSettings(objectAt(join(dir, SETTINGS)) ?? {})), { mode: OWNER_ONLY }));
  if (cli === null || enabledPlugins(dir).length === 0) { said([...carried, settings.ok ? '' : settings.error.message]); return []; }
  const vetted = await tryCatch(() => vetPlugins(cli, { dir }));
  said([...carried, settings.ok ? '' : settings.error.message, vetted.ok ? leftOutNote(vetted.value) : vetted.error.message]);
  return vetted.ok ? pluginFolders(home, vetted.value.carried) : [];
};

/** Each line once while the daemon runs: every worker would say the same one again. */
const told = new Set<string>();
const said = (lines: readonly string[]): void => {
  for (const line of lines.filter((l) => l !== '' && !told.has(l))) { told.add(line); log(`your setup, in a worker: ${line}`); }
};

/** The tools that change something from inside the CLI: Briefy's gate rules on each, whatever a skill of yours allows. */
const RULED_ON: ReadonlySet<string> = new Set(['Bash', 'Monitor', 'Edit', 'Write', 'NotebookEdit']);
/** **Every command and edit still reaches Briefy's gate** (`claude-stream.ts permissionGate`): the CLI takes `ask` over any
 *  allow, as the chat's session does (`claude-own.ts asksHook`). */
export const stillAsks: HookCallback = (input) =>
  Promise.resolve(input.hook_event_name === 'PreToolUse' && RULED_ON.has(input.tool_name) ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } } : {});
