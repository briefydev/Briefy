// **A worker is your own agent** (the owner, 2026-12-16): a headless worker starts with the instructions, skills,
// commands, agents and output styles you gave your own CLI, and with the settings that say how it works. It read none of
// them, so the same request met a lesser agent here than in your own terminal. Never the repo's: those sources stay
// closed (`claude-home.ts INSTRUCTIONS_ONLY`).
//
// **Your skills are read where they live, never copied** (`skill-links.ts`): each comes as a folder of links to what it
// holds, which the jail reads and never writes (`workerShares`), with its `SKILL.md` written from the text checked here.
// Measured on the CLI 2.1.325 with a stand-in config: of a skill it reads only its own `SKILL.md`, a link in it to a
// file or a folder is followed, and a `.claude-plugin` at its top switches it on as a plugin, hooks and all; one deeper
// switches nothing, and a `SKILL.md` deeper is no skill. So that entry is never linked, at a skill's top nor at the top
// of the folder of skills, and the CLI, which reloads a skill that changes, loads the text that was checked.
//
// **Your hooks run in the jail**, as do a plugin's, and those a skill, command or agent of yours declares; which hooks and
// servers those are is `own-programs.ts`'s to say, and what of them would start outside stays out. Your hooks' scripts in
// `~/.claude/hooks` are opened to the jail to read (`hookScripts`). A plugin you enabled comes as its skills, commands,
// agents and output styles, under a manifest of its name and its language servers (`plugin-languages.ts`) alone (`carryPlugin`): its folder holds nothing else,
// so nothing else the CLI would load from a plugin, today's or a later CLI's, can start outside the jail; what they name
// by `${CLAUDE_PLUGIN_ROOT}` is read where the plugin is installed. Its hooks and MCP servers are handed on beside it
// (`plugin-programs.ts`). A room takes it whole (`claude-room.ts`). A plugin kept in your skills folder comes as plain
// skills. What stays out is said: on the worker's first turn (`setup-said.ts`), and in the daemon's log. Each skill,
// command and agent is written from the text checked, never copied after the check. Of your other settings each comes but
// those `claude-settings.ts` names, which can hold a key, name a helper to run, answer a permission for you, or turn
// Briefy's hooks or jail off.
//
// **Why Briefy lays it out, and the CLI is not pointed at your own folder**: the CLI reads one config folder whole, or a
// plugin whole. Yours holds your allow rules, your `env` and hooks that start outside the jail, and no flag of its takes
// the rest without them (`--help`, 2.1.356: `--setting-sources`, `--plugin-dir`, `--bare`, `--safe-mode`).
//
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
import { cp, mkdir, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { log } from '../core/log.js';
import { OWNER_ONLY } from '../core/paths.js';
import { tryCatch } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { cliConfig, serversIn, trustedIn, type CliServer } from '../providers/claude-trust.js';
import { PLANS_DIR } from './claude-home.js';
import { rulesIn, settingsCarried, settingsLeftOut, type Open, type Rules } from './claude-settings.js';
import { commandOf, checkedHead, jailedHooks, joinedHooks, onlyHeadless, REWRITES, type Checked, type Hooks, type Origin } from './own-programs.js';
import { REPORTS } from './final-call.js';
import type { ServerStart } from './plugin-languages.js';
import { PLUGIN_ROOT, PLUGIN_SERVER, PROGRAMS, programsOf } from './plugin-programs.js';
import { CONFIG_DIR, KEYS, objectAt, objectIn, ownFolder, SETTINGS } from './own-config.js';
import { enabledPlugins, type OwnPlugin } from './own-plugins.js';
import { agentShared, clearReads } from './agent-homes.js';
import { heldOut, laySkills, skillShares } from './skill-links.js';
import { SKILL_DEEP, stampOf } from './setup-stamp.js';

const SKILLS = 'skills', AGENTS = 'agents';
/** What a plugin folder holds that starts no program, each replaced whole: one you removed goes with the next worker. */
const PARTS: readonly string[] = [SKILLS, 'commands', AGENTS, 'output-styles'];
/** Your instructions: the CLI starts nothing from their head, so it is not held to one. */
const INSTRUCTIONS = 'CLAUDE.md';
/** What you wrote for your own agent, copied: your skills are linked (`skill-links.ts`). */
const CARRIED: readonly string[] = [INSTRUCTIONS, ...PARTS.filter((part) => part !== SKILLS)];
/** The entry of a folder that makes the CLI load it as a plugin. */
const PLUGIN = '.claude-plugin';
/** The repo's copy in a worker's home, in a folder named as the one it came from: the CLI names a plugin by its folder,
 *  so the repo's skills keep their names. */
const REPO_COPY = join('repo', CONFIG_DIR);

/** Each line once while the daemon runs: every worker would say the same one again. */
const told = new Set<string>();
const said = (lines: readonly string[]): void => {
  for (const line of lines.filter((l) => l !== '' && !told.has(l))) { told.add(line); log(`your setup, in a worker: ${line}`); }
};

const MOVES = 'CLAUDE_CONFIG_DIR';
/** Your settings' hooks as a worker runs them. One that finds its script by the variable that moves the CLI's folder stays
 *  out: in a worker that names its private home, and a hook with no script can be taken for a refusal. */
const yourHooks = (own: Readonly<Record<string, unknown>> | null): ReturnType<typeof jailedHooks> =>
  jailedHooks(own?.['hooks'], { bars: (hook) => (commandOf(hook).includes(MOVES) ? `it names ${MOVES}, which in a worker is its private home` : null) });

/** Your settings as a worker's home holds them (see the file comment), for the headless session and the attached terminal
 *  both: your hooks but those that may change a call, which the headless session alone is handed (`carrySetup`). `open`: the
 *  worker has no sandbox (`claude-open.ts`); `folder`: where they are kept. */
export const workerSettings = (own: Readonly<Record<string, unknown>>, folder: string, open: Open = { open: false }): Readonly<Record<string, unknown>> => {
  const hooks = Object.fromEntries(Object.entries(yourHooks(own).kept).filter(([event]) => event !== REWRITES));
  return { ...settingsCarried(own, open, folder), ...(Object.keys(hooks).length === 0 ? {} : { hooks }) };
};

/** The folder your hooks' scripts are kept in, for the jail to read (`WorkerAdapter.shares`): none where no hook of yours
 *  runs in a worker. A hook inside the jail that cannot read its script fails, which the CLI takes for a refusal of the
 *  call it guards. */
export const hookScripts = (from?: string): readonly string[] =>
  (Object.keys(yourHooks(objectAt(join(ownFolder(from), SETTINGS))).kept).length > 0 ? [join(ownFolder(from), 'hooks')] : []);

/** Your CLI's own skills folder. */
export const ownSkills = (from?: string): string => join(ownFolder(from), SKILLS);

/** Your plugins as a worker finds them: those you enabled for your own CLI (`own-plugins.ts`). */
const yourPlugins = (from?: string): Promise<readonly OwnPlugin[]> => enabledPlugins(ownFolder(from));

/** The folders of yours a worker's jail reads: your hooks' scripts, and your skills and plugins where they live. */
export const workerShares = async (from?: string): Promise<readonly string[]> => {
  const plugins = await yourPlugins(from);
  const [skills, kept] = await Promise.all([skillShares([ownSkills(from)], plugins.map((p) => ({ root: join(p.dir, SKILLS), within: p.dir }))), clearReads(plugins.map((p) => p.dir))]);
  return [...hookScripts(from), ...skills, ...kept];
};

const missing = (e: Error): boolean => 'code' in e && e.code === 'ENOENT';

/** Each folder of a copy Briefy made, `at` among them; none where `at` is a file or is not there. The copy holds no link. */
const foldersIn = async (at: string): Promise<readonly string[]> => {
  const entries = await tryCatch(() => readdir(at, { withFileTypes: true }));
  if (!entries.ok) {
    if ('code' in entries.error && (entries.error.code === 'ENOTDIR' || missing(entries.error))) return [];
    throw entries.error;
  }
  const deeper = await Promise.all(entries.value.filter((e) => e.isDirectory()).map((e) => foldersIn(join(at, e.name))));
  return [at, ...deeper.flat()];
};

/** Where `at` lies on disk when no link inside `dir`'s entry it is in leads elsewhere: that entry's own place, and the
 *  rest of the way as written. */
const placed = async (dir: string, at: string): Promise<string> => {
  const [top = '', ...rest] = relative(dir, at).split(sep);
  return join(await realpath(join(dir, top)), ...rest);
};

/** Whether `real` lies outside the folder `within`, where one is given. */
const outside = (within: string | undefined, real: string): boolean => within !== undefined && real !== within && !real.startsWith(`${within}${sep}`);

/** Whether the jail keeps the file `at` of `dir`, on disk at `real`, from a worker (`Copying` `reads`): one the CLI loads
 *  only where it is reached through a link to what the jail does not read. */
const unreadBy = async (o: Copying, dir: string, at: string, file: { readonly real: string; readonly loads: boolean }): Promise<boolean> =>
  o.reads !== undefined && !o.reads(file.real) && (!file.loads || file.real !== (await placed(dir, at)));

/** How `copyIn` takes a folder: whose it is, as its lines name it, and as its heads are held (`own-programs.ts`); given `within`, what lies outside it on disk stays out;
 *  `rewrite`, how each file's text is written for the worker, before it is checked; given `reads`, the jail's own reading
 *  of a path, it is held to that as a skill is (`skill-links.ts`): a file the CLI loads comes but through a link to where
 *  the jail does not read, and any other only where the jail reads it where it lives. */
type Copying = { readonly whose: string; readonly from: Omit<Origin, 'agent'>; readonly within?: string; readonly rewrite?: (text: string) => string; readonly reads?: (path: string) => boolean };

/** A file the CLI loads, held to what a worker may start: your instructions start nothing. */
const checkedFile = (path: string, text: string, from: Copying['from']): Checked =>
  path === INSTRUCTIONS ? { text } : checkedHead(text, { ...from, agent: path.startsWith(`${AGENTS}${sep}`) });

/** **Each of `names` in `dir` copied into `to`**, replaced whole, less what starts a program of its own and what lies
 *  outside `within`. A `.md` file is written from the text checked, never copied after it; a link is copied as what it
 *  points at, since a worker cannot follow it; and the CLI switches on as a plugin any folder of the copy that holds a
 *  `PLUGIN`, so each is found and removed in the copy, where nothing else writes. Returns what could not be copied, and
 *  what stays out. */
const copyIn = async (dir: string, to: string, names: readonly string[], o: Copying): Promise<readonly string[]> => {
  const out: string[] = [], unread: string[] = [];
  const rides = async (at: string, dest: string): Promise<boolean> => {
    const found = await tryCatch(() => stat(at));
    if (!found.ok) return false;
    const real = await realpath(at);
    if (outside(o.within, real)) {
      out.push(`${o.whose}${relative(dir, at)} left out: it links outside the repo`);
      return false;
    }
    // The CLI may read `.MD` as its own: the extension is matched whatever its case.
    const loads = found.value.isFile() && extname(at).toLowerCase() === '.md';
    if (!found.value.isDirectory() && (await unreadBy(o, dir, at, { real, loads }))) {
      unread.push(relative(dir, at));
      return false;
    }
    if (!loads) return true;
    const text = (o.rewrite ?? ((t: string) => t))(await readFile(at, 'utf8'));
    const path = relative(dir, at), as = checkedFile(path, text, o.from);
    if ('why' in as) { out.push(`${o.whose}${path} left out: ${as.why}`); return false; }
    await writeFile(dest, as.text, { flag: 'wx' });
    if (as.note !== undefined) out.push(`${o.whose}${path} ${as.note}`);
    return false;
  };
  const copyOne = async (copy: string, name: string): Promise<readonly string[]> => {
    await rm(copy, { recursive: true, force: true });
    const copied = await tryCatch(() => cp(join(dir, name), copy, { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE, filter: rides }));
    const switched = (await Promise.all((await foldersIn(copy)).map(async (d) => (await heldOut(d, [PLUGIN])).map((e) => `${o.whose}${relative(to, join(d, e))} left out: it would switch its folder on as a plugin`)))).flat();
    return [...(copied.ok || missing(copied.error) ? [] : [`${o.whose}${name}: ${copied.error.message}`]), ...switched];
  };
  const each = await Promise.all(names.map(async (name): Promise<readonly string[]> => {
    const copy = join(to, name), done = await tryCatch(() => copyOne(copy, name));
    if (done.ok) return done.value;
    const gone = await tryCatch(() => rm(copy, { recursive: true, force: true }));
    return [gone.ok ? `${o.whose}${name} left out: ${done.error.message}` : `${o.whose}${name} stays as an earlier worker left it: ${gone.error.message}`];
  }));
  return [...each.flat(), ...out, ...(unread.length === 0 ? [] : [`${o.whose}${unread.sort().join(', ')} left out: the sandbox does not read them where they are kept`])];
};

/** Where a worker's copies of your plugins go in its home, replaced whole for each worker. */
const YOUR_PLUGINS = 'your-plugins';
/** A manifest's fields that say what the plugin is and load nothing. */
const ABOUT: ReadonlySet<string> = new Set(['$schema', 'name', 'version', 'description', 'author', 'homepage', 'repository', 'license', 'keywords']);
const MANIFEST = 'plugin.json';

/** The folder a plugin is laid out in: the CLI names a plugin's skills and commands by its name, the id's first part. */
const nameOf = (p: OwnPlugin): string => p.id.split('@')[0] ?? '';

/** A plugin's text as your own CLI reads it: its root named where the plugin is installed, as the CLI names it there. */
const rootedAt = (dir: string) => (text: string): string => text.replaceAll(PLUGIN_ROOT, () => dir);

/** What is said of the rest of a plugin's folder and manifest: what the jail does not read, and what loads nothing. */
const restSaid = (whose: string, p: { readonly rest: readonly string[]; readonly unread: readonly string[]; readonly manifest: Readonly<Record<string, unknown>> }): readonly string[] => {
  const shut = p.unread.filter((e) => !PROGRAMS.has(e));
  const left = [...p.rest.filter((e) => !p.unread.includes(e) && !PROGRAMS.has(e)), ...Object.keys(p.manifest).filter((k) => !ABOUT.has(k) && !PROGRAMS.has(k)).map((k) => `its manifest’s ${k}`)];
  return [
    ...(shut.length === 0 ? [] : [`${whose} comes without ${shut.join(', ')}: the sandbox does not read them where they are kept`]),
    ...(left.length === 0 ? [] : [`${whose} loads its skills, commands, agents, output styles, hooks, MCP servers and language servers alone in a worker; ${left.join(', ')} load nothing there`]),
  ];
};

/** **One plugin of yours in a worker's home, at `to`**: a manifest of its name and its language servers, its skills laid out and its commands,
 *  agents and output styles copied, each held to what a worker takes of yours, and nothing else (see the file comment);
 *  and, to be handed on beside it, its hooks and MCP servers that run inside the jail. */
const carryPlugin = async (p: OwnPlugin, to: string, reads: (path: string) => boolean, start: ServerStart): Promise<Carried> => {
  await mkdir(join(to, PLUGIN), { recursive: true });
  const whose = `your plugin ${p.id}`, rewrite = rootedAt(p.dir), entries = await readdir(p.dir);
  const rest = entries.filter((e) => !PARTS.includes(e) && e !== PLUGIN).sort(), unread = rest.filter((e) => !reads(join(p.dir, e)));
  const from = { yours: true, unread: unread.map((e) => join(p.dir, e)) }, manifest = (await objectIn(join(p.dir, PLUGIN, MANIFEST))) ?? p.manifest ?? {};
  const [copied, skills, programs] = await Promise.all([
    copyIn(p.dir, to, PARTS.filter((part) => part !== SKILLS), { whose: `${whose}’s `, from, rewrite, reads }),
    laySkills(join(p.dir, SKILLS), join(to, SKILLS), { reads, within: p.dir, vet: (text) => checkedHead(text, { ...from, agent: false }), unlinked: [PLUGIN], whose: `${whose}’s skill`, rewrite }),
    programsOf({ plugin: p, name: nameOf(p), manifest, unread }, start),
  ]);
  await writeFile(join(to, PLUGIN, MANIFEST), JSON.stringify({ name: nameOf(p), ...(Object.keys(programs.languages).length === 0 ? {} : { lspServers: programs.languages }) }), { flag: 'wx' });
  return {
    plugins: [to], hooks: programs.hooks, servers: programs.servers,
    said: [...copied, ...skills, ...programs.out, ...restSaid(whose, { rest, unread, manifest })],
  };
};

const NOTHING: Carried = { plugins: [], said: [], hooks: {}, servers: {} };
/** Several carried setups as one, in the order given. */
const together = (all: readonly Carried[]): Carried => ({
  plugins: all.flatMap((c) => c.plugins), said: all.flatMap((c) => c.said),
  hooks: joinedHooks(all.map((c) => c.hooks)), servers: Object.fromEntries(all.flatMap((c) => Object.entries(c.servers))),
});

/** **Your plugins in a worker's home**, each the plugin of its own name (`carryPlugin`); one whose name is no folder's,
 *  or is another's before it, stays out and is said, and all stay out where an earlier worker's copies cannot be cleared. */
const carryPlugins = async (home: string, reads: (path: string) => boolean, from: string | undefined, start: ServerStart): Promise<Carried> => {
  const root = join(home, YOUR_PLUGINS), plugins = await yourPlugins(from);
  const cleared = await tryCatch(() => rm(root, { recursive: true, force: true }));
  if (!cleared.ok) return { ...NOTHING, said: plugins.map((p) => `your plugin ${p.id} left out: ${cleared.error.message}`) };
  return together(await Promise.all(plugins.map(async (p, i): Promise<Carried> => {
    const name = nameOf(p), first = plugins.findIndex((q) => nameOf(q) === name) === i;
    if (name === '' || name.startsWith('.') || basename(name) !== name || !first) return { ...NOTHING, said: [`your plugin ${p.id} left out: ${first ? 'its name is no folder name' : 'a plugin of the same name comes'}`] };
    const carried = await tryCatch(() => carryPlugin(p, join(root, name), reads, start));
    return carried.ok ? carried.value : { ...NOTHING, said: [`your plugin ${p.id} left out: ${carried.error.message}`] };
  })));
};

/** **What a worker carries of your setup, and what stays out**: its CLI loads each of `plugins` as a plugin, starts
 *  their `servers`, and runs `hooks`, theirs and those of yours that may change a call; and `said` is shown on its first turn (`setup-said.ts`), as well as in the
 *  daemon's log. `rewrites`: a hook of yours may change a call after Briefy ruled on it (`final-call.ts`). */
export type Carried = { readonly plugins: readonly string[]; readonly said: readonly string[]; readonly hooks: Hooks; readonly servers: Readonly<Record<string, CliServer>>; readonly rewrites?: boolean };

/** Where your CLI keeps the skills, and the plugins, it synced from claude.ai: a folder for each account. */
const SYNCED = 'synced';
/** The entries of your skills folder the CLI keeps for itself. */
const CLI_OWN = [SYNCED, '.trash'];

/** A line naming each skill or plugin of yours synced from claude.ai, none where there is none. The CLI loads those itself,
 *  unchecked, so a worker's sync is off (`claude-settings.ts`). */
export const syncedSaid = async (dir: string, kind: 'skills' | 'plugins'): Promise<readonly string[]> => {
  const root = join(dir, kind, SYNCED), folders = async (at: string): Promise<readonly string[]> => {
    const entries = await tryCatch(() => readdir(at, { withFileTypes: true }));
    return entries.ok ? entries.value.filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name) : [];
  };
  const names = (await Promise.all((await folders(root)).map((account) => folders(join(root, account))))).flat();
  return names.length === 0 ? [] : [`your ${kind} synced from claude.ai left out: ${[...new Set(names)].sort().join(', ')}. The CLI would load them past Briefy’s checks; one you keep or install yourself comes`];
};

/** Your setup carried into a worker's `home`, your skills and plugins laid out as its jail reads them (`reads`), a plugin's
 *  language servers started in that jail (`start`). `from`: the folder of your setup, your CLI's own where it is not given;
 *  `open`: the worker has no sandbox. Nothing
 *  here stops a worker: it starts without what could not be carried, and what stays out is said. */
export const carrySetup = async (home: string, reads: (path: string) => boolean, start: ServerStart, { from, open = false }: { readonly from?: string } & Partial<Open> = {}): Promise<Carried> => {
  const dir = ownFolder(from), own = objectAt(join(dir, SETTINGS)) ?? {};
  const yours = { yours: true, unread: reads(join(dir, 'hooks')) ? [] : [`${join(basename(dir), 'hooks')}${sep}`] };
  // Your commands, agents and output styles are held to what the chat reads of them (`agentShared`): a file named as a
  // key stays out of the home the jail reads.
  const [copied, keys, skills, plugins, ...synced] = await Promise.all([
    copyIn(dir, home, CARRIED, { whose: '', from: yours, reads: (path) => agentShared(path, from) }),
    // For the terminal you may open on this home.
    copyIn(dir, home, [KEYS], { whose: '', from: yours }),
    laySkills(ownSkills(from), join(home, SKILLS), { reads, vet: (text) => checkedHead(text, { ...yours, agent: false }), unlinked: [PLUGIN], apart: CLI_OWN }),
    carryPlugins(home, reads, from, start), syncedSaid(dir, SKILLS), syncedSaid(dir, 'plugins'),
  ]);
  const hooks = yourHooks(own), changing = REWRITES in hooks.kept ? { [REWRITES]: hooks.kept[REWRITES] ?? [] } : {};
  const settings = await tryCatch(() => writeFile(join(home, SETTINGS), JSON.stringify(workerSettings(own, dir, { open })), { mode: OWNER_ONLY }));
  const lines = [
    ...copied, ...keys, ...skills, ...synced.flat(), ...hooks.out, ...(REWRITES in changing ? [onlyHeadless('your')] : []),
    ...settingsLeftOut(own, { open }), ...plugins.said, ...(settings.ok ? [] : [settings.error.message]),
  ].filter((line) => line !== '');
  said(lines);
  const handed = joinedHooks([changing, plugins.hooks]);
  return { ...plugins, hooks: handed, said: lines, rewrites: REWRITES in handed };
};

/** The repo's skills, commands and agents copied into a worker's `home`: the plugin its CLI loads in place of the repo's
 *  folder (see the file comment). A link out of the checkout stays out, since the copy is read inside the jail. */
export const carryRepo = async (home: string, project: ProjectSetup): Promise<ProjectSetup> => {
  if (project.plugin === null) return project;
  const from = project.plugin, to = join(home, REPO_COPY);
  const ready = await tryCatch(async () => { await mkdir(to, { recursive: true }); return realpath(dirname(from)); });
  if (!ready.ok) { said([`the repo’s skills, commands and agents left out: ${ready.error.message}`]); return { ...project, plugin: null }; }
  said(await copyIn(from, to, PARTS, { whose: 'the repo’s ', from: { yours: false }, within: ready.value }));
  return { ...project, plugin: to };
};

/** The tools that change something from inside the CLI: Briefy's gate rules on each, whatever a skill of yours allows. */
const RULED_ON: ReadonlySet<string> = new Set(['Bash', 'Monitor', 'Edit', 'Write', 'NotebookEdit']);
/** The plan the CLI itself writes on the plan dial, in the one folder of its home opened for it (`claude-home.ts`). */
export const ownPlan = (home: string, tool: string, input: unknown): boolean => {
  const path = (tool === 'Write' || tool === 'Edit') && isObject(input) ? input['file_path'] : undefined;
  const at = typeof path === 'string' && isAbsolute(path) ? relative(join(home, PLANS_DIR), resolve(path)) : '';
  return at !== '' && !at.startsWith('..');
};
/** **Every command and edit still reaches Briefy's gate** (`claude-stream.ts permissionGate`): the CLI takes `ask` over any
 *  allow, as the chat's session does (`claude-own.ts asksHook`). While a hook of yours may change a call (`rewrites`), so
 *  does every call but a report (`final-call.ts`). */
export const stillAsks = (home: string, rewrites: () => boolean = () => false): HookCallback => (input) => {
  const asks = input.hook_event_name === 'PreToolUse' && (rewrites() ? !REPORTS.has(input.tool_name) : RULED_ON.has(input.tool_name) && !ownPlan(home, input.tool_name, input.tool_input));
  return Promise.resolve(asks ? { hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask' } } : {});
};

export type ProjectSetup = { readonly plugin: string | null; readonly servers: Readonly<Record<string, CliServer>> };

const namesIn = (...lists: readonly unknown[]): ReadonlySet<string> => new Set(lists.flatMap((v) => (Array.isArray(v) ? v.filter((n): n is string => typeof n === 'string') : [])));
/** The field of a server that names a command for its headers, which the CLI runs itself, past its shell prefix. */
const HELPER = 'headersHelper';
/** How the CLI names a plugin's servers (`plugin-programs.ts`): no server of yours or a repo's may stand in for one. */
const isPlugins = (name: string): boolean => name.startsWith(PLUGIN_SERVER);
/** A table's servers; one no CLI could start, that would start a command outside the jail, or that is named as a plugin's,
 *  is said once in the log. */
const tableOf = (v: unknown): Readonly<Record<string, CliServer>> => {
  const { servers, unread } = serversIn(v);
  const why = (name: string, server: CliServer): string | null => (HELPER in server ? `its ${HELPER} is run by the CLI itself, outside the jail` : isPlugins(name) ? 'its name is one a plugin’s server has' : null);
  const ruled = Object.entries(servers).map(([name, server]) => ({ name, server, why: why(name, server) }));
  said([...unread.map((name) => `MCP server ${name} left out: its entry names no command or url`), ...ruled.flatMap((r) => (r.why === null ? [] : [`MCP server ${r.name} left out: ${r.why}`]))]);
  return Object.fromEntries(ruled.flatMap((r) => (r.why === null ? [[r.name, r.server]] : [])));
};
const jsonAt = async (file: string): Promise<Readonly<Record<string, unknown>>> => (await objectIn(file)) ?? {};

/** What your CLI loads for `cwd` (see the file comment): your MCP servers everywhere; where you trusted the folder, also
 *  the folder's own, the repo's `.mcp.json` ones you approved, and the repo's skills, commands and agents. None you turned off. */
export const projectSetup = async (cwd: string, env: NodeJS.ProcessEnv = process.env, from?: string): Promise<ProjectSetup> => {
  const config = await cliConfig(env), yours = tableOf(config), trusted = await trustedIn(config, cwd);
  if (trusted === null) return { plugin: null, servers: yours };
  const { dir, kept } = trusted, own = await jsonAt(join(ownFolder(from), SETTINGS));
  const approved = namesIn(kept['enabledMcpjsonServers'], own['enabledMcpjsonServers']), refused = namesIn(kept['disabledMcpjsonServers']), off = namesIn(kept['disabledMcpServers']);
  const all = kept['enableAllProjectMcpServers'] === true || own['enableAllProjectMcpServers'] === true;
  const repo = Object.entries(tableOf(await jsonAt(join(dir, '.mcp.json')))).filter(([name]) => (all || approved.has(name)) && !refused.has(name));
  const plugin = join(cwd, CONFIG_DIR);
  return {
    plugin: (await tryCatch(() => stat(plugin))).ok ? plugin : null,
    servers: Object.fromEntries([...Object.entries(yours), ...repo, ...Object.entries(tableOf(kept))].filter(([name]) => !off.has(name))),
  };
};

/** The permission rules of the settings a checkout commits, with the paths they have in `cwd`: nothing else of that file is
 *  read. */
export const repoRules = async (checkout: string, cwd = checkout): Promise<Rules> => rulesIn(await jsonAt(join(checkout, CONFIG_DIR, SETTINGS)), cwd);

/** How deep the folders that are copied whole are looked through. */
const COPY_DEEP = 5;
/** The stamp of all a worker's home is laid out from here (`WorkerAdapter.setup`): `carrySetup`'s, and `projectSetup`'s. */
export const setupStamp = async (cwd: string, from?: string, env: NodeJS.ProcessEnv = process.env): Promise<string> => {
  const dir = ownFolder(from), [own, plugins, project] = await Promise.all([objectIn(join(dir, SETTINGS)), yourPlugins(from), projectSetup(cwd, env, from)]);
  const repo = project.plugin === null ? [] : PARTS.map((part) => join(cwd, CONFIG_DIR, part));
  return stampOf([own, plugins, project], [
    { at: ownSkills(from), deep: SKILL_DEEP }, ...[...CARRIED, KEYS].map((part) => join(dir, part)).concat(plugins.map((p) => p.dir), repo).map((at) => ({ at, deep: COPY_DEEP })),
  ]);
};

const hooksIn = async (file: string): Promise<readonly string[]> => { const hooks = (await jsonAt(file))['hooks']; return isObject(hooks) ? Object.keys(hooks) : []; };

/** Doctor's row: what a worker here takes of your setup, and the hooks left out, with why. */
export const workerSetupCheck = async (cwd: string, env: NodeJS.ProcessEnv = process.env, from?: string): Promise<{ readonly name: string; readonly ok: boolean; readonly detail: string; readonly more?: readonly string[] }> => {
  const setup = await projectSetup(cwd, env, from);
  const repo = setup.plugin === null ? [] : (await Promise.all([SETTINGS, 'settings.local.json', join('hooks', 'hooks.json')].map((f) => hooksIn(join(setup.plugin ?? '', f))))).flat();
  const own = yourHooks(await jsonAt(join(ownFolder(from), SETTINGS)));
  const servers = Object.keys(setup.servers);
  const more = [...(Object.keys(own.kept).length === 0 ? [] : ['your hooks run in the sandbox']), ...own.out, ...(repo.length === 0 ? [] : [`the repo’s hooks stay off in workers: ${repo.join(', ')}`])];
  return {
    name: 'workers', ok: true,
    detail: `your skills and instructions${setup.plugin === null ? '' : ', this repo’s skills, commands and agents'}, ${servers.length === 0 ? 'no MCP servers' : `MCP servers ${servers.join(', ')}`}`,
    ...(more.length === 0 ? {} : { more }),
  };
};
