// **A plugin's own hooks and MCP servers, in a worker.** The CLI is never handed the plugin's folder, where it would start
// all of it, much of it outside the jail (`worker-setup.ts`). Briefy reads what the folder declares and hands on what runs
// inside: its hooks as flag settings, and its servers in the session's own list, by the name the CLI gives a plugin's
// server, so a skill that names one of its tools finds it. Measured on the CLI 2.1.356: `plugin:kit:docs` in that list
// gives the tool `mcp__plugin_kit_docs__…`, started through the shell prefix, each call asked.
//
// **A server's secret stays where it was.** What a process in the jail is started with, another there can read, and a
// worker cannot read a plugin's server list where it lives. No reading of a name or a value tells a password from a setting,
// so a server that sets a variable stays out, as does one that takes a value from your environment; and one on the web,
// which the CLI itself would reach, past the jail's proxy. A key in its command's own words is known by its format alone.
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { tryCatch } from '../core/result.js';
import { onPathAsync } from '../providers/cli-bins.js';
import { isCredential } from '../core/secrets.js';
import { isObject } from '../core/schema.js';
import { quoted } from '../core/shell.js';
import { serversIn, type CliServer } from '../providers/claude-trust.js';
import { objectIn } from './own-config.js';
import type { OwnPlugin } from './own-plugins.js';
import type { ServerStart } from './plugin-languages.js';
import { barsUnread, commandOf, jailedHooks, onlyHeadless, REWRITES, type Hooks } from './own-programs.js';

/** The CLI's names for the folder a plugin is installed in, and for the one it may write. */
const ROOT = 'CLAUDE_PLUGIN_ROOT', DATA = 'CLAUDE_PLUGIN_DATA';
/** The CLI's name, in a plugin's skills, commands, agents and servers, for the folder it is installed in. */
export const PLUGIN_ROOT = `\${${ROOT}}`;
/** How the CLI's names for a plugin's servers begin. */
export const PLUGIN_SERVER = 'plugin:';
/** The files a plugin declares each in where its manifest names none, by the manifest's own field. */
const DECLARED = { hooks: join('hooks', 'hooks.json'), mcpServers: '.mcp.json', lspServers: '.lsp.json' } as const;
/** The entries of a plugin's folder and the fields of its manifest read here: what of them stays out is said here. */
export const PROGRAMS: ReadonlySet<string> = new Set(['hooks', '.mcp.json', 'mcpServers', '.lsp.json', 'lspServers']);

/** What a worker runs of a plugin's own programs, and a line for each it does not. */
export type Programs = { readonly hooks: Hooks; readonly servers: Readonly<Record<string, CliServer>>; /** Its language servers, for the manifest of the worker's copy. */ readonly languages: Readonly<Record<string, Table>>; readonly out: readonly string[] };
/** The plugin, its name, its manifest, and the entries of its folder the jail does not read. */
export type Declares = { readonly plugin: OwnPlugin; readonly name: string; readonly manifest: Readonly<Record<string, unknown>>; readonly unread: readonly string[] };

type Table = Readonly<Record<string, unknown>>;
/** A value that should be a list, as one: anything else is none. */
const listed = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);

/** Each table a plugin declares under `field`: its default file's, then each its manifest writes out or names a file for. */
const tablesOf = async ({ plugin, manifest }: Declares, field: keyof typeof DECLARED): Promise<{ readonly tables: readonly Table[]; readonly unread: readonly string[] }> => {
  const said: unknown = manifest[field], named = Array.isArray(said) ? listed(said) : [said];
  const usual = resolve(plugin.dir, DECLARED[field]);
  const files = [...new Set([usual, ...named.filter((s) => typeof s === 'string').map((s) => resolve(plugin.dir, s))])];
  const read = await Promise.all(files.map(async (file) => ({ file, table: file.startsWith(`${plugin.dir}${sep}`) ? await objectIn(file) : null })));
  const inner = (table: Table): Table => (isObject(table[field]) ? table[field] : table);
  return {
    tables: [...read.flatMap((r) => (r.table === null ? [] : [r.table])), ...named.filter(isObject)].map(inner),
    unread: read.filter((r) => r.table === null && r.file !== usual).map((r) => r.file),
  };
};

/** Each way a command may spell a place in the plugin's folder. */
const spelled = (dir: string, entries: readonly string[]): readonly string[] =>
  entries.flatMap((entry) => [PLUGIN_ROOT, `$${ROOT}`, dir].flatMap((root) => [`${root}/${entry}`, `${root}"/${entry}`]));

/** A plugin's hook as your settings may hold it. The CLI gives a plugin's folders to a plugin's hooks alone, and passes
 *  over any other that spells one as it does there: they are set here, and read in the shell's own longer spelling. */
const rooted = (hook: Readonly<Record<string, unknown>>, p: Declares): Readonly<Record<string, unknown>> => {
  if (hook['type'] !== 'command') return hook;
  const command = [ROOT, DATA].reduce((words, name) => words.replaceAll(`\${${name}}`, () => `\${${name}-}`), commandOf(hook));
  const folders = `export ${ROOT}=${quoted(p.plugin.dir)} ${DATA}="\${TMPDIR:-/tmp}"/${quoted(`plugin-${p.name}`)}; mkdir -p "$${DATA}"`;
  return { ...hook, command: `${folders}\n${command}` };
};

const hooksOf = async (p: Declares, whose: string): Promise<Pick<Programs, 'hooks' | 'out'>> => {
  const { tables, unread } = await tablesOf(p, 'hooks'), bars = barsUnread(spelled(p.plugin.dir, p.unread));
  const events = [...new Set(tables.flatMap((table) => Object.keys(table)))];
  const all = Object.fromEntries(events.map((event) => [event, tables.flatMap((table) => listed(table[event]))]));
  const { kept, out } = jailedHooks(all, { whose, bars: (hook) => bars(commandOf(hook)) });
  const ready = (group: unknown): unknown => (isObject(group) && Array.isArray(group['hooks']) ? { ...group, hooks: group['hooks'].filter(isObject).map((h) => rooted(h, p)) } : group);
  return {
    hooks: Object.fromEntries(Object.entries(kept).map(([event, groups]) => [event, groups.map(ready)])),
    out: [...out, ...unread.map((file) => `${whose} hooks in ${file} left out: it holds none that could be read`),
      ...(REWRITES in kept ? [onlyHeadless(whose)] : []),
      ...(JSON.stringify(kept).includes(DATA) ? [`${whose} hooks find ${DATA} empty in a worker: it is a folder of the sandbox’s own, not the one your CLI keeps`] : [])],
  };
};

/** `\${NAME}` as the CLI fills one in, but where it carries a value of its own for a name that is not set. */
const TAKEN = /\$\{(?![^}]*:-)([^}]+)\}/u;

/** Why a server stays out of a worker, or null where it comes. */
const barsServer = (server: CliServer, dir: string, bars: (words: string) => string | null): string | null => {
  if ('url' in server) return 'the CLI itself would reach its site, past the sandbox’s proxy';
  const env = Object.entries(server.env ?? {}), words = [server.command, ...(server.args ?? []), ...env.map(([, value]) => value)];
  const taken = TAKEN.exec(words.join('\n'))?.[1];
  if (taken === DATA) return `it keeps files in ${DATA}, a folder a worker does not have`;
  if (taken !== undefined) return `it takes ${taken} from your own setup, which a worker does not hold`;
  const set = env.find(([, value]) => value !== '' && value !== dir && !value.startsWith(`${dir}${sep}`))?.[0];
  if (set !== undefined) return `it sets ${set}, which anything in the sandbox could then read, and Briefy cannot tell a setting from a password`;
  return words.some(isCredential) ? 'it holds a key, which anything in the sandbox could then read' : bars(words.join('\n'));
};

const inDir = (text: string, p: Declares): string => text.replaceAll(PLUGIN_ROOT, () => p.plugin.dir);
/** A server the CLI starts, with the plugin's folder where it names it. */
const placedIn = (server: CliServer, p: Declares): CliServer => 'url' in server ? server : {
  ...server, command: inDir(server.command, p), args: (server.args ?? []).map((arg) => inDir(arg, p)),
  env: { ...Object.fromEntries(Object.entries(server.env ?? {}).map(([name, value]) => [name, inDir(value, p)])), [ROOT]: p.plugin.dir },
  ...(typeof server['cwd'] === 'string' ? { cwd: inDir(server['cwd'], p) } : {}),
};

const serversOf = async (p: Declares, whose: string): Promise<Pick<Programs, 'servers' | 'out'>> => {
  const { tables, unread } = await tablesOf(p, 'mcpServers'), bars = barsUnread(spelled(p.plugin.dir, p.unread));
  const read = tables.map((table) => serversIn({ mcpServers: table }));
  const ruled = read.flatMap(({ servers }) => Object.entries(servers)).map(([name, server], i, all) => {
    const placed = placedIn(server, p), first = all.findIndex(([other]) => other === name) === i;
    return { name, server: placed, why: first ? barsServer(placed, p.plugin.dir, bars) : 'the plugin declares another of that name before it' };
  });
  return {
    servers: Object.fromEntries(ruled.filter((r) => r.why === null).map((r) => [`${PLUGIN_SERVER}${p.name}:${r.name}`, r.server])),
    out: [
      ...ruled.flatMap((r) => (r.why === null ? [] : [`${whose} MCP server ${r.name} left out: ${r.why}`])),
      ...read.flatMap((r) => r.unread).map((name) => `${whose} MCP server ${name} left out: its entry names no command or url`),
      ...unread.map((file) => `${whose} MCP servers in ${file} left out: it holds none that could be read`),
    ],
  };
};

/** Every text in a value, however deep. */
const textsIn = (v: unknown): readonly string[] => (typeof v === 'string' ? [v] : v !== null && typeof v === 'object' ? Object.values(v).flatMap(textsIn) : []);

/** Why a language server stays out, or null: what bars an MCP server, asked of its settings too, and a program not there. */
const barsLanguage = async (entry: Table, command: string, dir: string, bars: (words: string) => string | null): Promise<string | null> => {
  if (entry['transport'] === 'socket') return 'it speaks over a socket, which the sandbox does not pass on';
  const env = Object.fromEntries(Object.entries(isObject(entry['env']) ? entry['env'] : {}).map(([name, value]) => [name, String(value)]));
  const why = barsServer({ command, args: [...textsIn(entry)], env }, dir, bars);
  if (why !== null) return why;
  const there = isAbsolute(command) ? (await tryCatch(() => access(command, constants.X_OK))).ok : (await onPathAsync(command)) !== null;
  return there ? null : `${command} is not installed`;
};

const languagesOf = async (p: Declares, whose: string, start: ServerStart): Promise<Pick<Programs, 'languages' | 'out'>> => {
  const { tables, unread } = await tablesOf(p, 'lspServers'), bars = barsUnread(spelled(p.plugin.dir, p.unread));
  const ruled = await Promise.all(tables.flatMap((table) => Object.entries(table)).map(async ([name, declared], i, all) => {
    const entry: unknown = JSON.parse(JSON.stringify(declared), (_, value: unknown) => (typeof value === 'string' ? inDir(value, p) : value));
    if (!isObject(entry) || typeof entry['command'] !== 'string') return { name, why: 'its entry names no command' };
    if (all.findIndex(([other]) => other === name) !== i) return { name, why: 'the plugin declares another of that name before it' };
    const command = entry['command'], why = await barsLanguage(entry, command, p.plugin.dir, bars);
    return why === null ? { name, server: { ...entry, command: start(name, command, listed(entry['args']).map(String)), args: [], env: { ...(isObject(entry['env']) ? entry['env'] : {}), [ROOT]: p.plugin.dir } } } : { name, why };
  }));
  return {
    languages: Object.fromEntries(ruled.flatMap((r) => (r.server === undefined ? [] : [[r.name, r.server]]))),
    out: [
      ...ruled.flatMap((r) => (r.why === undefined ? [] : [`${whose} language server ${r.name} left out: ${r.why}`])),
      ...unread.map((file) => `${whose} language servers in ${file} left out: it holds none that could be read`),
    ],
  };
};

/** The hooks, MCP servers and language servers of a plugin of yours that run inside a worker's jail, and why each other
 *  stays out. */
export const programsOf = async (p: Declares, start: ServerStart): Promise<Programs> => {
  const whose = `your plugin ${p.plugin.id}’s`;
  const [hooks, servers, languages] = await Promise.all([hooksOf(p, whose), serversOf(p, whose), languagesOf(p, whose, start)]);
  return { hooks: hooks.hooks, servers: servers.servers, languages: languages.languages, out: [...hooks.out, ...servers.out, ...languages.out] };
};
