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
// Your MCP servers are named for workers with `/context add` (`context-servers.ts`).
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { constants } from 'node:fs';
import { cp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { log } from '../core/log.js';
import { OWNER_ONLY } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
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
