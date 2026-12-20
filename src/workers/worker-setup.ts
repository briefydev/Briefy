// **A worker is your own agent** (the owner, 2026-12-16): a headless worker starts with the instructions, skills,
// commands, agents and output styles you gave your own CLI, and with the settings that say how it works. It read none of
// them, so the same request met a lesser agent here than in your own terminal. Never the repo's: those sources stay
// closed (`claude-home.ts INSTRUCTIONS_ONLY`).
//
// **Nothing of yours that starts a program comes along.** The CLI itself runs outside the jail, and only a command it
// starts through its shell prefix goes in: a hook written with `args` skips the prefix, as a plugin's language server
// does, and a hook inside the jail cannot read its own script, which the CLI takes for a refusal. So your hooks and your
// plugins stay in your rooms (`claude-room.ts`), a plugin kept in your skills folder comes as plain skills, and a skill,
// command or agent that declares `hooks` or `mcpServers` of its own stays out and is said. Of your settings only `KEPT` is read: the rest can hold a key, name a helper to run,
// answer a permission for you, or turn Briefy's hooks or jail off. Your deny and ask rules come along. A skill can allow
// its own commands, so `stillAsks` sends every command and edit to Briefy's gate whatever the CLI would have let through, and a command
// written into its text, which the CLI runs past that gate, is not run (`disableSkillShellExecution`).
//
// **In a folder you trusted your CLI in, the repo's own setup comes too**, through the SDK's options: its skills, commands
// and agents as a plugin, which reads none of the repo's settings, and the MCP servers your CLI starts there. Every hook
// from a file stays off (`NO_FILE_HOOKS`), so neither yours nor the repo's runs; `briefy doctor` names them. The CLI starts
// each server through its shell prefix, inside the jail (`jail-prefix.ts`).
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { constants } from 'node:fs';
import { cp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { log } from '../core/log.js';
import { OWNER_ONLY } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { cliConfig, serversIn, trustedIn, type CliServer } from '../providers/claude-trust.js';
import { PLANS_DIR } from './claude-home.js';
import { CONFIG_DIR, objectAt, SETTINGS } from './own-config.js';

/** What you wrote for your own agent, each replaced whole: one you removed goes with the next worker. */
const CARRIED: readonly string[] = ['CLAUDE.md', 'skills', 'commands', 'agents', 'output-styles'];
/** The settings a worker reads, none of which runs a program, holds a key or answers a permission. */
const KEPT: ReadonlySet<string> = new Set(['model', 'outputStyle', 'language', 'attribution', 'includeCoAuthoredBy', 'respectGitignore', 'theme', 'editorMode']);

/** Your settings as a worker reads them (see the file comment). */
export const workerSettings = (own: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const { deny, ask } = isObject(own['permissions']) ? own['permissions'] : {};
  return {
    ...Object.fromEntries(Object.entries(own).filter(([key]) => KEPT.has(key))),
    disableSkillShellExecution: true,
    permissions: { ...(deny === undefined ? {} : { deny }), ...(ask === undefined ? {} : { ask }) },
  };
};

/** The head of a skill, command or agent: what stands between its two `---` lines. */
const headOf = (text: string): string => (/^﻿?---[ \t]*\r?\n/u.test(text) ? text.split(/^---[ \t]*\r?$/mu)[1] ?? '' : '');
const STARTS_A_PROGRAM = /^[ \t]*["']?(?:hooks|mcpServers)["']?[ \t]*:/mu;

/** Your setup copied into a worker's `home`. Nothing here stops a worker: what could not be copied, and what stays out, is
 *  said in the log, and it starts without it. A link is copied as what it points at, since a worker cannot follow it. */
export const carrySetup = async (home: string, from: string = homedir()): Promise<void> => {
  const dir = join(from, CONFIG_DIR), out: string[] = [];
  const rides = async (at: string): Promise<boolean> => {
    const found = await tryCatch(() => stat(at));
    // The CLI switches on any folder here that holds one, with its hooks and servers.
    if (!found.ok || basename(at) === '.claude-plugin') return false;
    if (!found.value.isFile() || !at.endsWith('.md') || !STARTS_A_PROGRAM.test(headOf(await readFile(at, 'utf8')))) return true;
    out.push(`${relative(dir, at)} left out: it starts a program of its own, which would run outside the jail`);
    return false;
  };
  const carried = await Promise.all(CARRIED.map(async (name) => {
    await rm(join(home, name), { recursive: true, force: true });
    const copied = await tryCatch(() => cp(join(dir, name), join(home, name), { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE, filter: rides }));
    return copied.ok || ('code' in copied.error && copied.error.code === 'ENOENT') ? '' : `${name}: ${copied.error.message}`;
  }));
  const settings = await tryCatch(() => writeFile(join(home, SETTINGS), JSON.stringify(workerSettings(objectAt(join(dir, SETTINGS)) ?? {})), { mode: OWNER_ONLY }));
  said([...carried, ...out, settings.ok ? '' : settings.error.message]);
};

/** Each line once while the daemon runs: every worker would say the same one again. */
const told = new Set<string>();
const said = (lines: readonly string[]): void => {
  for (const line of lines.filter((l) => l !== '' && !told.has(l))) { told.add(line); log(`your setup, in a worker: ${line}`); }
};

/** The tools that change something from inside the CLI: Briefy's gate rules on each, whatever a skill of yours allows. */
const RULED_ON: ReadonlySet<string> = new Set(['Bash', 'Monitor', 'Edit', 'Write', 'NotebookEdit']);
/** The plan the CLI itself writes on the plan dial, in the one folder of its home opened for it (`claude-home.ts`). */
const ownPlan = (home: string, tool: string, input: unknown): boolean => {
  const path = (tool === 'Write' || tool === 'Edit') && isObject(input) ? input['file_path'] : undefined;
  const at = typeof path === 'string' && isAbsolute(path) ? relative(join(home, PLANS_DIR), resolve(path)) : '';
  return at !== '' && !at.startsWith('..');
};
/** **Every command and edit still reaches Briefy's gate** (`claude-stream.ts permissionGate`): the CLI takes `ask` over any
 *  allow, as the chat's session does (`claude-own.ts asksHook`). */
export const stillAsks = (home: string): HookCallback => (input) =>
  Promise.resolve(input.hook_event_name === 'PreToolUse' && RULED_ON.has(input.tool_name) && !ownPlan(home, input.tool_name, input.tool_input) ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } } : {});

/** Hooks from settings files and plugins off; Briefy's own, given to the session in code, still run. */
export const NO_FILE_HOOKS = { disableAllHooks: true } as const;

export type ProjectSetup = { readonly plugin: string | null; readonly servers: Readonly<Record<string, CliServer>> };

const namesIn = (...lists: readonly unknown[]): ReadonlySet<string> => new Set(lists.flatMap((v) => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string') : [])));
/** A table's servers; a name no CLI could start is said once in the log. */
const tableOf = (v: unknown): Readonly<Record<string, CliServer>> => {
  const { servers, unread } = serversIn(v);
  said(unread.map((name) => `MCP server ${name} left out: its entry names no command or url`));
  return servers;
};
const jsonAt = async (file: string): Promise<Readonly<Record<string, unknown>>> => {
  const read = await tryCatch(async (): Promise<unknown> => JSON.parse(await readFile(file, 'utf8')));
  return read.ok && isObject(read.value) ? read.value : {};
};

/** What your CLI loads for `cwd` (see the file comment): your MCP servers everywhere; where you trusted the folder, also
 *  the folder's own, the repo's `.mcp.json` ones you approved, and the repo's skills, commands and agents. None you turned off. */
export const projectSetup = async (cwd: string, env: NodeJS.ProcessEnv = process.env, from: string = homedir()): Promise<ProjectSetup> => {
  const config = await cliConfig(env), yours = tableOf(config), trusted = await trustedIn(config, cwd);
  if (trusted === null) return { plugin: null, servers: yours };
  const { dir, kept } = trusted, own = await jsonAt(join(from, CONFIG_DIR, SETTINGS));
  const approved = namesIn(kept['enabledMcpjsonServers'], own['enabledMcpjsonServers']), refused = namesIn(kept['disabledMcpjsonServers']), off = namesIn(kept['disabledMcpServers']);
  const all = kept['enableAllProjectMcpServers'] === true || own['enableAllProjectMcpServers'] === true;
  const repo = Object.entries(tableOf(await jsonAt(join(dir, '.mcp.json')))).filter(([name]) => (all || approved.has(name)) && !refused.has(name));
  const plugin = join(cwd, CONFIG_DIR);
  return {
    plugin: (await tryCatch(() => stat(plugin))).ok ? plugin : null,
    servers: Object.fromEntries([...Object.entries(yours), ...repo, ...Object.entries(tableOf(kept))].filter(([name]) => !off.has(name))),
  };
};

const hooksIn = async (file: string): Promise<readonly string[]> => { const hooks = (await jsonAt(file))['hooks']; return isObject(hooks) ? Object.keys(hooks) : []; };

/** Doctor's row: what a worker here takes of your setup, and the hooks that stay off, with why. */
export const workerSetupCheck = async (cwd: string, env: NodeJS.ProcessEnv = process.env, from: string = homedir()): Promise<{ readonly name: string; readonly ok: boolean; readonly detail: string; readonly more?: readonly string[] }> => {
  const setup = await projectSetup(cwd, env, from);
  const repo = setup.plugin === null ? [] : (await Promise.all([SETTINGS, 'settings.local.json', join('hooks', 'hooks.json')].map((f) => hooksIn(join(setup.plugin ?? '', f))))).flat();
  const off = [...(await hooksIn(join(from, CONFIG_DIR, SETTINGS))).map((e) => `your ${e}`), ...repo.map((e) => `the repo's ${e}`)];
  const servers = Object.keys(setup.servers);
  return {
    name: 'workers', ok: true,
    detail: `your skills and instructions${setup.plugin === null ? '' : ', this repo’s skills, commands and agents'}, ${servers.length === 0 ? 'no MCP servers' : `MCP servers ${servers.join(', ')}`}`,
    ...(off.length === 0 ? {} : { more: [`hooks off in workers, since one can run outside Briefy’s jail: ${off.join(', ')}`] }),
  };
};
