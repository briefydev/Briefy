// **A folder's own tool servers in a chat on the installed Codex**: those its `.codex` folders name, where the user trusts
// the folder in Codex. The thread is opened with the folder untrusted, so its hooks, rules and other settings stay off,
// and each server is given to it as an entry of its own.
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isObject } from '../core/schema.js';
import type { AppServer } from './codex-app.js';
import { tableAt, type ConfigLayers, type Table } from './codex-imposed.js';
import { pluginServers, stillOn, type PluginServers } from './codex-plugins.js';
import { codexHome } from './login-homes.js';

/** `folder`: the `.codex` folder that names it. `entry`: what the folder sets of it, as Codex merged it. */
type FolderServer = { readonly folder: string; readonly entry: Table; readonly on: boolean };
export type FolderServers = Readonly<Record<string, FolderServer>>;
/** `said`: what the chat is told of them, given which run. */
export type FolderOn = { readonly servers: FolderServers; readonly said: (runs: ReadonlySet<string>) => readonly string[] };
export const NO_FOLDER: FolderOn = { servers: {}, said: () => [] };

type Trusted = { readonly folder: string; readonly servers: Table };
/** Codex gives a reason with each layer it leaves out, and leaves the folder's out where the user does not trust it. */
const trustedLayers = ({ layers }: ConfigLayers): readonly Trusted[] =>
  layers.flatMap(({ name, config, disabledReason }) => (name.type === 'project' && typeof disabledReason !== 'string' ? [{ folder: name.dotCodexFolder ?? '', servers: tableAt(config, ['mcp_servers']) }] : []));

/** Codex takes a server's `cwd` from its own process's folder, which in the user's terminal is the one the chat is in. */
const placed = (entry: Table, cwd: string): Table => (typeof entry['cwd'] === 'string' ? { ...entry, cwd: resolve(cwd, entry['cwd']) } : entry);

const serversNow = (read: ConfigLayers, cwd: string): FolderServers => {
  const layers = trustedLayers(read), merged = tableAt(read.config, ['mcp_servers']);
  return Object.fromEntries([...new Set(layers.flatMap(({ servers }) => Object.keys(servers)))].flatMap((name) => {
    const whole = merged[name], by = layers.filter(({ servers }) => isObject(servers[name]));
    if (!isObject(whole) || by[0] === undefined) return [];
    const set = new Set(by.flatMap(({ servers }) => Object.keys(tableAt(servers, [name]))));
    const entry = Object.fromEntries(Object.entries(whole).filter(([key]) => set.has(key)));
    return [[name, { folder: by[0].folder, entry: placed(entry, cwd), on: whole['enabled'] !== false }] as const];
  }));
};

/** The variables an entry has Codex take from its own environment, but one it sets itself; one of another machine's is not
 *  looked for here. */
const variablesOf = (entry: Table): readonly string[] => {
  const forwarded = Array.isArray(entry['env_vars']) ? entry['env_vars'].flatMap((v: unknown) => (isObject(v) ? (v['source'] === 'remote' ? [] : [v['name']]) : [v])) : [];
  const set = tableAt(entry, ['env']);
  return [...forwarded.filter((v) => typeof v !== 'string' || !Object.hasOwn(set, v)), entry['bearer_token_env_var'], ...Object.values(tableAt(entry, ['env_http_headers']))].filter((v) => typeof v === 'string');
};

const startedSaid = (servers: FolderServers): readonly string[] =>
  [...new Set(Object.values(servers).map((s) => s.folder))].map((folder) =>
    `this folder’s own tool servers run here, since you trust it in Codex: ${Object.entries(servers).filter(([, s]) => s.folder === folder).map(([name]) => `“${name}”`).join(', ')} (${folder})`);
/** Those `env` does not hold, by server; none for a server that is switched off. */
export const unsetIn = (servers: Table, env: Readonly<Record<string, string | undefined>>): readonly { readonly name: string; readonly variables: readonly string[] }[] =>
  Object.entries(servers).flatMap(([name, entry]) => {
    const variables = isObject(entry) && entry['enabled'] !== false ? [...new Set(variablesOf(entry))].filter((v) => env[v] === undefined) : [];
    return variables.length === 0 ? [] : [{ name, variables }];
  });
export const unsetSaid = (servers: Readonly<Record<string, { readonly entry: Table }>>, env: NodeJS.ProcessEnv = process.env): readonly string[] =>
  unsetIn(Object.fromEntries(Object.entries(servers).map(([name, { entry }]) => [name, entry])), env).flatMap(({ name, variables }) =>
    variables.map((v) => `the tool server “${name}” reads the variable ${v}, which is not set where Briefy runs`));
const laterSaid = (now: FolderServers, kept: FolderServers): readonly string[] =>
  [...new Set([...Object.keys(now), ...Object.keys(kept)])].filter((name) => !isDeepStrictEqual(now[name], kept[name])).map((name) =>
    `the folder’s tool server “${name}” changed after this chat opened: the change counts from your next chat (${(now[name] ?? kept[name])?.folder ?? ''})`);

/** One chat's: `told` is what it was told, `on` its folder's servers under the settings as they are now, and `plugins`
 *  those of the user's plugins, as the chat's first read had them. */
export type ChatFolder = {
  readonly told: Set<string>;
  readonly on: (read: ConfigLayers, cwd: string) => FolderOn;
  readonly plugins: (server: AppServer, read: ConfigLayers) => Promise<PluginServers>;
};

/** The servers are those of the chat's first read, whatever the files say later; one whose folder the user trusts no more is off. */
const chatFolder = (env: NodeJS.ProcessEnv): ChatFolder => {
  let first: FolderServers | null = null, plugins: Promise<PluginServers> | null = null;
  return {
    told: new Set(),
    plugins: async (server, read) => stillOn(await (plugins ??= pluginServers(server, read, codexHome(env))), read),
    on: (read, cwd) => {
      const now = serversNow(read, cwd), kept = first ??= now;
      const barred = new Set(read.layers.flatMap(({ name, disabledReason }) => (name.type === 'project' && typeof disabledReason === 'string' ? [name.dotCodexFolder ?? ''] : [])));
      const servers = Object.fromEntries(Object.entries(kept).filter(([, s]) => !barred.has(s.folder)));
      return {
        servers,
        said: (runs) => {
          const on = Object.fromEntries(Object.entries(servers).filter(([name, s]) => s.on && runs.has(name)));
          return [...startedSaid(on), ...unsetSaid(on, env), ...(barred.size > 0 ? [] : laterSaid(now, kept))];
        },
      };
    },
  };
};

/** One of its own, for a thread opened beside the chat: what the chat's threads start stays as it is. */
export const folderAlone = (): ChatFolder => chatFolder(process.env);

const chats = new Map<string, ChatFolder>();
/** The chat in `cwd`: the one it had where it `goesOn` in this process, whatever its thread was opened again for, else a
 *  new one, which reads its folder's servers as they are then. */
export const folderOf = (cwd: string, { goesOn }: { readonly goesOn: boolean }): ChatFolder => {
  const chat = (goesOn ? chats.get(cwd) : undefined) ?? chatFolder(process.env);
  chats.set(cwd, chat);
  return chat;
};
