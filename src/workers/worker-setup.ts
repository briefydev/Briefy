// **A worker is your own agent** (the owner, 2026-12-16): a headless worker starts with the instructions, skills,
// commands, agents and output styles you gave your own CLI, and with the settings that say how it works. It read none of
// them, so the same request met a lesser agent here than in your own terminal. Never the repo's: those sources stay
// closed (`claude-home.ts INSTRUCTIONS_ONLY`).
//
// **Your skills are read where they live, never copied** (`skill-links.ts`): each comes as a folder of links to what it
// holds, which the jail reads and never writes (`workerShares`), with its `SKILL.md` written from the text checked here.
// Measured on the CLI 2.1.325 with a stand-in config: of a skill it reads only its own `SKILL.md`, a link in it to a
// file or a folder is followed, and a `.claude-plugin` at its top switches it on as a plugin, hooks and all; one deeper
// switches nothing, and a `SKILL.md` deeper is no skill. So that entry is never linked, and the CLI, which reloads a
// skill that changes, loads the text that was checked.
//
// **Your hooks run in the jail.** The CLI itself runs outside it, and only a command it starts through its shell prefix
// goes in: a bash command hook with no `args` (`inJail`). One with `args` or run by PowerShell is started directly, and
// an http, agent or MCP tool hook runs from the CLI's own process, so those stay out and are said. Their scripts in
// `~/.claude/hooks` are opened to the jail to read (`hookScripts`). A plugin you enabled comes as its skills, commands,
// agents and output styles, under a manifest of its name alone, with what they use linked where it lives
// (`carryPlugin`): its hooks, servers and the rest of its manifest would start outside the jail, so they stay out and
// are said; a room takes it whole (`claude-room.ts`). A plugin kept in your skills folder comes as plain skills, and a
// skill, command or agent that declares `hooks` or `mcpServers` of its own, or whose head does not parse, stays out and
// is said: on the worker's first turn (`setup-said.ts`), and in the daemon's log. Of your other settings only `KEPT` is
// read: the rest can hold a key, name a helper to run, answer a permission for you, or turn Briefy's hooks or jail off.
// Your deny and ask rules come along. A skill can allow its own commands, so `stillAsks` sends every command and edit
// to Briefy's gate whatever the CLI would have let through, and a command written into its text, which the CLI runs
// past that gate, is not run (`disableSkillShellExecution`).
//
// **In a folder you trusted your CLI in, the repo's own setup comes too**: a copy of its skills, commands and agents,
// loaded as a plugin (`carryRepo`), and the MCP servers your CLI starts there. The folder itself is never the plugin: its
// hooks, servers and language servers would start outside the jail, and the repo's settings are never read, so none of
// the repo's hooks runs; `briefy doctor` names them. The CLI starts each server through its shell prefix, inside the
// jail (`jail-prefix.ts`).
import type { HookCallback } from '@anthropic-ai/claude-agent-sdk';
import { constants } from 'node:fs';
import { cp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { log } from '../core/log.js';
import { OWNER_ONLY } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { cliConfig, serversIn, trustedIn, type CliServer } from '../providers/claude-trust.js';
import { PLANS_DIR } from './claude-home.js';
import { headKeys } from './front-matter.js';
import { CONFIG_DIR, objectAt, objectIn, SETTINGS } from './own-config.js';
import { enabledPlugins, type OwnPlugin } from './own-plugins.js';
import { clearReads } from './agent-homes.js';
import { isEntry, laySkills, linkIn, skillShares } from './skill-links.js';

const SKILLS = 'skills';
/** What a plugin folder holds that starts no program, each replaced whole: one you removed goes with the next worker. */
const PARTS: readonly string[] = [SKILLS, 'commands', 'agents', 'output-styles'];
/** What you wrote for your own agent, copied: your skills are linked (`skill-links.ts`). */
const CARRIED: readonly string[] = ['CLAUDE.md', ...PARTS.filter((part) => part !== SKILLS)];
/** The entry of a folder that makes the CLI load it as a plugin. */
const PLUGIN = '.claude-plugin';
/** The settings a worker reads as they are, none of which runs a program, holds a key or answers a permission. */
const KEPT: ReadonlySet<string> = new Set(['model', 'outputStyle', 'language', 'attribution', 'includeCoAuthoredBy', 'respectGitignore', 'theme', 'editorMode']);
/** The repo's copy in a worker's home, in a folder named as the one it came from: the CLI names a plugin by its folder,
 *  so the repo's skills keep their names. */
const REPO_COPY = join('repo', CONFIG_DIR);

/** Each line once while the daemon runs: every worker would say the same one again. */
const told = new Set<string>();
const said = (lines: readonly string[]): void => {
  for (const line of lines.filter((l) => l !== '' && !told.has(l))) { told.add(line); log(`your setup, in a worker: ${line}`); }
};

/** Why the CLI would run this hook outside the jail, or null where it runs inside: only a bash command with no `args`
 *  goes through its shell prefix, and a prompt hook starts no program. */
const inJail = (h: unknown): string | null => {
  if (!isObject(h)) return 'it is not a hook';
  if (h['type'] === 'prompt') return null;
  if (h['type'] !== 'command') return `a hook of type ${JSON.stringify(h['type'] ?? null)} runs from the CLI itself, outside the jail`;
  if ('args' in h) return 'a command with `args` is started directly, outside the jail';
  return (h['shell'] ?? 'bash') === 'bash' ? null : 'a PowerShell command is started outside the jail';
};

/** Your hooks a worker runs, by event, and a line for each one left out. */
export const jailedHooks = (hooks: unknown): { readonly kept: Readonly<Record<string, unknown>>; readonly out: readonly string[] } => {
  const out: string[] = [];
  const kept = Object.entries(isObject(hooks) ? hooks : {}).flatMap(([event, groups]) => {
    const left = (Array.isArray(groups) ? groups : []).flatMap((group: unknown) => {
      const all: readonly unknown[] = isObject(group) && Array.isArray(group['hooks']) ? group['hooks'] : [];
      const runs = all.filter((h) => {
        const why = inJail(h);
        if (why !== null) out.push(`your ${event} hook ${JSON.stringify(isObject(h) ? h['command'] ?? h['url'] ?? h['prompt'] ?? h : h)} left out: ${why}`);
        return why === null;
      });
      return runs.length === 0 || !isObject(group) ? [] : [{ ...group, hooks: runs }];
    });
    return left.length === 0 ? [] : [[event, left] as const];
  });
  return { kept: Object.fromEntries(kept), out };
};

/** Your settings as a worker reads them (see the file comment). */
export const workerSettings = (own: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => {
  const { deny, ask } = isObject(own['permissions']) ? own['permissions'] : {};
  const hooks = jailedHooks(own['hooks']);
  said(hooks.out);
  return {
    ...Object.fromEntries(Object.entries(own).filter(([key]) => KEPT.has(key))),
    ...(Object.keys(hooks.kept).length === 0 ? {} : { hooks: hooks.kept }),
    disableSkillShellExecution: true,
    permissions: { ...(deny === undefined ? {} : { deny }), ...(ask === undefined ? {} : { ask }) },
  };
};

/** The folder your hooks' scripts are kept in, for the jail to read (`WorkerAdapter.shares`): none where no hook of yours
 *  runs in a worker. A hook inside the jail that cannot read its script fails, which the CLI takes for a refusal of the
 *  call it guards. */
export const hookScripts = (from: string = homedir()): readonly string[] =>
  (Object.keys(jailedHooks(objectAt(join(from, CONFIG_DIR, SETTINGS))?.['hooks']).kept).length > 0 ? [join(from, CONFIG_DIR, 'hooks')] : []);

/** Your CLI's own skills folder. */
export const ownSkills = (from: string = homedir()): string => join(from, CONFIG_DIR, SKILLS);

/** Your plugins as a worker finds them: those you enabled for your own CLI (`own-plugins.ts`). */
const yourPlugins = (from: string): Promise<readonly OwnPlugin[]> => enabledPlugins(join(from, CONFIG_DIR));

/** The folders of yours a worker's jail reads: your hooks' scripts, and your skills and plugins where they live. */
export const workerShares = async (from: string = homedir()): Promise<readonly string[]> => {
  const plugins = await yourPlugins(from);
  const [skills, kept] = await Promise.all([skillShares([ownSkills(from), ...plugins.map((p) => join(p.dir, SKILLS))]), clearReads(plugins.map((p) => p.dir))]);
  return [...hookScripts(from), ...skills, ...kept];
};

/** The head of a skill, command or agent: what stands between its two `---` lines. */
const headOf = (text: string): string => (/^﻿?---[ \t]*\r?\n/u.test(text) ? text.split(/^---[ \t]*\r?$/mu)[1] ?? '' : '');
/** The keys of a head that start a program of their own. */
const PROGRAM_KEYS: readonly string[] = ['hooks', 'mcpServers'];
/** **Why a skill's, command's or agent's head keeps it out of a worker**, or null where it comes: it declares a program
 *  of its own, read as YAML, so a key quoted, escaped, in a flow mapping or merged in is the same key; or it does not
 *  parse, an alias bomb among them, and what the CLI makes of it is not known. */
const headBars = (text: string): string | null => {
  const keys = headKeys(headOf(text));
  if (keys === null) return 'its head does not parse as YAML, so what it would start cannot be read';
  return keys.some((key) => PROGRAM_KEYS.includes(key)) ? 'it starts a program of its own, which would run outside the jail' : null;
};

/** Each of `names` in `dir` copied into `to`, replaced whole, less what starts a program of its own and, given `within`,
 *  what lies outside it on disk. A link is copied as what it points at, since a worker cannot follow it. Returns what
 *  could not be copied, and what stays out. */
const copyIn = async (dir: string, to: string, names: readonly string[], o: { readonly whose: string; readonly within?: string }): Promise<readonly string[]> => {
  const out: string[] = [];
  const rides = async (at: string): Promise<boolean> => {
    const found = await tryCatch(() => stat(at));
    // The CLI switches on any folder here that holds one, with its hooks and servers.
    if (!found.ok || await isEntry(at, PLUGIN)) return false;
    const real = o.within === undefined ? '' : await realpath(at);
    if (o.within !== undefined && real !== o.within && !real.startsWith(`${o.within}${sep}`)) {
      out.push(`${o.whose}${relative(dir, at)} left out: it links outside the repo`);
      return false;
    }
    // The CLI may read `.MD` as its own: the extension is matched whatever its case.
    const why = found.value.isFile() && extname(at).toLowerCase() === '.md' ? headBars(await readFile(at, 'utf8')) : null;
    if (why !== null) out.push(`${o.whose}${relative(dir, at)} left out: ${why}`);
    return why === null;
  };
  const failed = await Promise.all(names.map(async (name) => {
    await rm(join(to, name), { recursive: true, force: true });
    const copied = await tryCatch(() => cp(join(dir, name), join(to, name), { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE, filter: rides }));
    return copied.ok || ('code' in copied.error && copied.error.code === 'ENOENT') ? '' : `${o.whose}${name}: ${copied.error.message}`;
  }));
  return [...failed, ...out];
};

/** Where a worker's copies of your plugins go in its home, replaced whole for each worker. */
const YOUR_PLUGINS = 'your-plugins';
/** What the CLI loads of a plugin from the top of its folder past `PARTS`, by its own list (2.1.325): each starts a
 *  program of its own or is the CLI's alone, and stays out of a worker. */
const PLUGIN_LOADS: readonly string[] = ['hooks', 'themes', 'monitors', 'workflows', 'settings.json', 'SKILL.md', '.mcp.json', '.lsp.json'];
/** A manifest's fields that say what the plugin is and load nothing. */
const ABOUT: ReadonlySet<string> = new Set(['$schema', 'name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords']);
const MANIFEST = 'plugin.json';

/** The folder a plugin is laid out in: the CLI names a plugin's skills and commands by its name, the id's first part. */
const nameOf = (p: OwnPlugin): string => p.id.split('@')[0] ?? '';

/** **One plugin of yours in a worker's home, at `to`**: its skills laid out and its commands, agents and output styles
 *  copied, each held to what a worker takes of yours, every other entry linked where it lives for what they use (a
 *  script beside them), and a manifest of its name alone. Returns what stays out, and why. */
const carryPlugin = async (p: OwnPlugin, to: string, reads: (path: string) => boolean): Promise<readonly string[]> => {
  await mkdir(join(to, PLUGIN), { recursive: true });
  await writeFile(join(to, PLUGIN, MANIFEST), JSON.stringify({ name: nameOf(p) }));
  const whose = `your plugin ${p.id}`;
  const [links, copied, skills, manifest] = await Promise.all([
    linkIn(p.dir, to, { reads, held: [...PARTS, ...PLUGIN_LOADS, PLUGIN] }),
    copyIn(p.dir, to, PARTS.filter((part) => part !== SKILLS), { whose: `${whose}’s ` }),
    laySkills(join(p.dir, SKILLS), join(to, SKILLS), { reads, vet: headBars, unlinked: [PLUGIN], whose: `${whose}’s skill` }),
    objectIn(join(p.dir, PLUGIN, MANIFEST)),
  ]);
  const left = [...links.held.filter((e) => PLUGIN_LOADS.includes(e)), ...Object.keys(manifest ?? p.manifest ?? {}).filter((k) => !ABOUT.has(k)).map((k) => `its manifest’s ${k}`)];
  return [
    ...copied, ...skills,
    ...(links.unread.length === 0 ? [] : [`${whose} comes without ${links.unread.join(', ')}: the sandbox does not read them where they are kept`]),
    ...(left.length === 0 ? [] : [`${whose} comes without ${left.join(', ')}: a worker takes its skills, commands, agents and output styles alone, as it takes yours`]),
  ];
};

/** **Your plugins in a worker's home**, each the plugin of its own name (`carryPlugin`); one whose name is no folder's,
 *  or is another's before it, stays out and is said. */
const carryPlugins = async (home: string, reads: (path: string) => boolean, from: string): Promise<Carried> => {
  const root = join(home, YOUR_PLUGINS);
  await rm(root, { recursive: true, force: true });
  const plugins = await yourPlugins(from);
  const each = await Promise.all(plugins.map(async (p, i): Promise<Carried> => {
    const name = nameOf(p), first = plugins.findIndex((q) => nameOf(q) === name) === i;
    if (name === '' || name.startsWith('.') || basename(name) !== name || !first) return { plugins: [], said: [`your plugin ${p.id} left out: ${first ? 'its name is no folder name' : 'a plugin of the same name comes'}`] };
    const carried = await tryCatch(() => carryPlugin(p, join(root, name), reads));
    return carried.ok ? { plugins: [join(root, name)], said: carried.value } : { plugins: [], said: [`your plugin ${p.id} left out: ${carried.error.message}`] };
  }));
  return { plugins: each.flatMap((c) => c.plugins), said: each.flatMap((c) => c.said) };
};

/** **What a worker carries of your setup, and what stays out**: its CLI loads each of `plugins` as a plugin, and `said`
 *  is shown on its first turn (`setup-said.ts`), as well as in the daemon's log. */
export type Carried = { readonly plugins: readonly string[]; readonly said: readonly string[] };

/** Your setup carried into a worker's `home`, your skills and plugins laid out as its jail reads them (`reads`). Nothing
 *  here stops a worker: it starts without what could not be carried, and what stays out is said. */
export const carrySetup = async (home: string, reads: (path: string) => boolean, from: string = homedir()): Promise<Carried> => {
  const dir = join(from, CONFIG_DIR);
  const [copied, skills, plugins] = await Promise.all([copyIn(dir, home, CARRIED, { whose: '' }), laySkills(ownSkills(from), join(home, SKILLS), { reads, vet: headBars, unlinked: [PLUGIN] }), carryPlugins(home, reads, from)]);
  const settings = await tryCatch(() => writeFile(join(home, SETTINGS), JSON.stringify(workerSettings(objectAt(join(dir, SETTINGS)) ?? {})), { mode: OWNER_ONLY }));
  const lines = [...copied, ...skills, ...plugins.said, ...(settings.ok ? [] : [settings.error.message])].filter((line) => line !== '');
  said(lines);
  return { plugins: plugins.plugins, said: lines };
};

/** The repo's skills, commands and agents copied into a worker's `home`: the plugin its CLI loads in place of the repo's
 *  folder (see the file comment). A link out of the checkout stays out, since the copy is read inside the jail. */
export const carryRepo = async (home: string, project: ProjectSetup): Promise<ProjectSetup> => {
  if (project.plugin === null) return project;
  const from = project.plugin, to = join(home, REPO_COPY);
  const ready = await tryCatch(async () => { await mkdir(to, { recursive: true }); return realpath(dirname(from)); });
  if (!ready.ok) { said([`the repo’s skills, commands and agents left out: ${ready.error.message}`]); return { ...project, plugin: null }; }
  said(await copyIn(from, to, PARTS, { whose: 'the repo’s ', within: ready.value }));
  return { ...project, plugin: to };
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

export type ProjectSetup = { readonly plugin: string | null; readonly servers: Readonly<Record<string, CliServer>> };

const namesIn = (...lists: readonly unknown[]): ReadonlySet<string> => new Set(lists.flatMap((v) => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string') : [])));
/** A table's servers; a name no CLI could start is said once in the log. */
const tableOf = (v: unknown): Readonly<Record<string, CliServer>> => {
  const { servers, unread } = serversIn(v);
  said(unread.map((name) => `MCP server ${name} left out: its entry names no command or url`));
  return servers;
};
const jsonAt = async (file: string): Promise<Readonly<Record<string, unknown>>> => (await objectIn(file)) ?? {};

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

/** Doctor's row: what a worker here takes of your setup, and the hooks left out, with why. */
export const workerSetupCheck = async (cwd: string, env: NodeJS.ProcessEnv = process.env, from: string = homedir()): Promise<{ readonly name: string; readonly ok: boolean; readonly detail: string; readonly more?: readonly string[] }> => {
  const setup = await projectSetup(cwd, env, from);
  const repo = setup.plugin === null ? [] : (await Promise.all([SETTINGS, 'settings.local.json', join('hooks', 'hooks.json')].map((f) => hooksIn(join(setup.plugin ?? '', f))))).flat();
  const own = jailedHooks((await jsonAt(join(from, CONFIG_DIR, SETTINGS)))['hooks']);
  const servers = Object.keys(setup.servers);
  const more = [...(Object.keys(own.kept).length === 0 ? [] : ['your hooks run in the sandbox']), ...own.out, ...(repo.length === 0 ? [] : [`the repo’s hooks stay off in workers: ${repo.join(', ')}`])];
  return {
    name: 'workers', ok: true,
    detail: `your skills and instructions${setup.plugin === null ? '' : ', this repo’s skills, commands and agents'}, ${servers.length === 0 ? 'no MCP servers' : `MCP servers ${servers.join(', ')}`}`,
    ...(more.length === 0 ? {} : { more }),
  };
};
