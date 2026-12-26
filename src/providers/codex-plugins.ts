// **The tool servers of the user's Codex plugins in a chat on the installed Codex.** The chat runs with Codex's plugins
// off, since a plugin brings hooks and connected apps as well: each server a plugin names is given to the thread as an
// entry of its own, as Codex reads it from the plugin's files. An entry in a form not known here is left out and named.
import { lstat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { z } from 'zod';
import { isObject } from '../core/schema.js';
import { tryCatch } from '../core/result.js';
import { objectIn } from '../workers/own-config.js';
import { pluginAt } from '../workers/codex-skills.js';
import type { AppServer } from './codex-app.js';
import { tableAt, valueAt, type ConfigLayers, type Table } from './codex-imposed.js';

/** `entry`: the server as its plugin starts it. `plugin`: the plugin's id. */
type PluginServer = { readonly plugin: string; readonly entry: Table };
type Left = { /** Null where it is of them all. */ readonly plugin: string | null; readonly line: string };
/** `left`: what the chat is told of a plugin's that it does not run. */
export type PluginServers = { readonly servers: Readonly<Record<string, PluginServer>>; readonly left: readonly Left[] };
export const NO_PLUGINS: PluginServers = { servers: {}, left: [] };

const WORDS = z.array(z.string()), PAIRS = z.record(z.string(), z.string());
const SHARED = {
  type: z.enum(['http', 'streamable_http', 'streamable-http', 'stdio']).optional(), name: z.string().optional(), enabled: z.boolean().optional(), required: z.boolean().optional(),
  startup_timeout_sec: z.number().positive().optional(), startup_timeout_ms: z.int().positive().optional(), tool_timeout_sec: z.number().positive().optional(),
  supports_parallel_tool_calls: z.boolean().optional(), enabled_tools: WORDS.optional(), disabled_tools: WORDS.optional(), default_tools_approval_mode: z.string().optional(),
  tools: z.record(z.string(), z.strictObject({ approval_mode: z.string().optional(), output_token_limit: z.int().positive().optional() })).optional(),
};
const COMMAND = z.strictObject({
  ...SHARED, command: z.string(), args: WORDS.optional(), env: PAIRS.optional(), cwd: z.string().optional(),
  env_vars: z.array(z.union([z.string(), z.strictObject({ name: z.string(), source: z.literal('local').optional() })])).optional(),
});
const ADDRESS = z.strictObject({
  ...SHARED, url: z.string(), http_headers: PAIRS.optional(), env_http_headers: PAIRS.optional(), bearer_token_env_var: z.string().optional(), scopes: WORDS.optional(), oauth_resource: z.string().optional(),
  oauth: z.strictObject({ client_id: z.string().optional(), client_secret: z.string().optional(), callback_url: z.string().optional(), callback_port: z.int().optional() }).optional(),
});

/** Codex takes these spellings in a plugin's file, and its own where a file has both. */
const SPELLED: Readonly<Record<string, string>> = { clientId: 'client_id', clientSecret: 'client_secret', callbackUrl: 'callback_url', callbackPort: 'callback_port' };
const respelled = (oauth: Table): Table => ({
  ...Object.fromEntries(Object.entries(oauth).flatMap(([key, value]) => (SPELLED[key] === undefined ? [] : [[SPELLED[key], value]]))),
  ...Object.fromEntries(Object.entries(oauth).filter(([key]) => SPELLED[key] === undefined)),
});

const unknownIn = (error: z.ZodError): string => {
  const [issue] = error.issues;
  return issue?.code === 'unrecognized_keys' ? issue.keys.join(', ') : issue?.path.join('.') ?? '';
};
/** What a plugin's file may say that Codex starts no server by: the kind, which it tells from the rest, and a name to show. */
const UNUSED: ReadonlySet<string> = new Set(['type', 'name']);
/** A server as Codex starts it from the plugin in `dir`, or the setting of it that is not known here. */
const entryOf = (raw: unknown, dir: string): Table | string => {
  const said = isObject(raw) && isObject(raw['oauth']) ? { ...raw, oauth: respelled(raw['oauth']) } : raw;
  const read = (isObject(raw) && 'url' in raw ? ADDRESS : COMMAND).safeParse(said);
  if (!read.success) return unknownIn(read.error);
  const entry: Table = Object.fromEntries(Object.entries<unknown>(read.data).filter(([key]) => !UNUSED.has(key))), cwd = entry['cwd'];
  return typeof cwd === 'string' ? { ...entry, cwd: resolve(dir, cwd) } : entry;
};

/** What the user's config sets of a plugin's server: whether it is on, and which of its tools. */
const POLICY = z.strictObject({
  enabled: z.boolean().optional(), enabled_tools: WORDS.optional(), disabled_tools: WORDS.optional(), default_tools_approval_mode: z.string().optional(), tools: SHARED.tools,
});
type Policy = z.infer<typeof POLICY>;
const under = (entry: Table, { enabled, enabled_tools, disabled_tools, tools = {} }: Policy): Table => {
  const limited = Object.entries(tools).map(([tool, { output_token_limit: limit }]) => {
    const set = tableAt(entry, ['tools', tool]), limits = [limit, set['output_token_limit']].filter((n) => typeof n === 'number');
    return [tool, { ...set, ...(limits.length === 0 ? {} : { output_token_limit: Math.min(...limits) }) }] as const;
  });
  return {
    ...entry, ...(enabled === undefined ? {} : { enabled }), ...(enabled_tools === undefined ? {} : { enabled_tools }), ...(disabled_tools === undefined ? {} : { disabled_tools }),
    tools: { ...tableAt(entry, ['tools']), ...Object.fromEntries(limited) },
  };
};

const there = async (path: string): Promise<'file' | 'other' | null> => { const at = await tryCatch(() => lstat(path)); return at.ok ? (at.value.isFile() ? 'file' : 'other') : null; };
/** The folders a plugin's manifest lies in, in the order Codex looks. */
const MANIFESTS = ['.codex-plugin', '.claude-plugin', '.cursor-plugin'];
/** The plugin's manifest, or null where Codex reads it in a way not known here. */
const manifestOf = async (dir: string): Promise<Table | null> => {
  // One at the root with a schema of its own is another kind of plugin, with rules of its own.
  const root = await there(join(dir, 'plugin.json'));
  if (root !== null && (root === 'other' || typeof (await objectIn(join(dir, 'plugin.json')))?.['$schema'] === 'string')) return null;
  for (const folder of MANIFESTS) {
    const at = join(dir, folder, 'plugin.json'), kind = await there(at);
    if (kind !== null) return kind === 'file' ? objectIn(at) : null;
  }
  return null;
};

/** The object a manifest's field names: in the manifest itself, by a path below the plugin, or in its usual file. Undefined
 *  where the plugin has none, null where it cannot be read. */
const fieldOf = async (dir: string, said: unknown, usual: string): Promise<Table | null | undefined> => {
  if (isObject(said)) return said;
  if (said === undefined) return await there(join(dir, usual)) === null ? undefined : objectIn(join(dir, usual));
  return typeof said === 'string' && said.startsWith('./') && !said.split('/').includes('..') ? objectIn(join(dir, said)) : null;
};
const serversOf = (file: Table): Table | null => { const inner = file['mcpServers']; return inner === undefined ? file : isObject(inner) ? inner : null; };

type Read = { readonly name: string; readonly plugin: string; readonly entry: Table | null; readonly line: string };
type Plugin = { readonly servers: readonly Read[]; readonly left: readonly Left[]; readonly parts: readonly string[] };
const unread = (plugin: string): Left => ({ plugin, line: `the tool servers of your Codex plugin ${plugin} are off here: its files are in a form Briefy does not know` });
/** The servers of one plugin, and what of it a chat leaves off. */
const readPlugin = async (home: string, id: string, policies: Table): Promise<Plugin> => {
  const found = await pluginAt(home, id);
  if (typeof found === 'string') return { servers: [], left: [{ plugin: id, line: found }], parts: [] };
  const { dir } = found, manifest = await manifestOf(dir), skills = (await Promise.all(found.skills.map(there))).some((at) => at !== null);
  const parts = [...found.left.filter((part) => part !== 'mcpServers'), ...(skills ? ['skills'] : [])];
  const file = manifest === null ? null : await fieldOf(dir, manifest['mcpServers'], '.mcp.json'), named = file === undefined ? {} : file === null ? null : serversOf(file);
  if (named === null) return { servers: [], left: [unread(id)], parts };
  // Codex answers for such a server by the app of its name, and a chat has no apps.
  const apps = tableAt(await fieldOf(dir, manifest?.['apps'], '.app.json'), ['apps']);
  const servers = Object.entries(named).map(([name, raw]): Read => {
    const off = (why: string): Read => ({ name, plugin: id, entry: null, line: `the tool server “${name}” of your Codex plugin ${id} is off here: ${why}` });
    if (Object.hasOwn(apps, name)) return off('Codex uses the plugin’s connected app of that name, and a chat has no apps');
    const entry = entryOf(raw, dir), policy = POLICY.safeParse(policies[name] ?? {});
    if (typeof entry === 'string') return off(`its entry has a setting Briefy does not know (${entry})`);
    return policy.success ? { name, plugin: id, entry: under(entry, policy.data), line: '' } : off(`your Codex config has a setting of it that Briefy does not know (${unknownIn(policy.error)})`);
  });
  return { servers, left: servers.flatMap((s) => (s.entry === null ? [{ plugin: id, line: s.line }] : [])), parts };
};

/** The plugins that the settings Codex runs under have on, in the order in which Codex takes their servers. */
const pluginsOn = ({ config }: ConfigLayers): readonly string[] => {
  const usual = valueAt(config, ['plugins', '_default', 'enabled']) ?? true;
  if (valueAt(config, ['features', 'plugins']) === false) return [];
  return Object.entries(tableAt(config, ['plugins'])).filter(([id, set]) => id !== '_default' && (valueAt(set, ['enabled']) ?? usual) === true).map(([id]) => id).sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
};
/** Whether an administrator has a say in Codex here. Codex does not report what they allow of a plugin. */
const administered = async (server: AppServer, { above }: ConfigLayers): Promise<boolean> => {
  const read = await server.call('configRequirements/read', {});
  return !read.ok || !isObject(read.value) || read.value['requirements'] !== null || above.some((l) => valueAt(l.config, ['plugins']) !== undefined || valueAt(l.config, ['features', 'plugins']) !== undefined);
};

/** What else a plugin can have, as the chat names it. */
const PARTS: Readonly<Record<string, string>> = { hooks: 'hooks', apps: 'connected apps', skills: 'skills' };
/** One line for the plugins together: of each kind of part a chat leaves off, whose. */
const partsLeft = (plugins: readonly { readonly id: string; readonly parts: readonly string[] }[]): readonly Left[] => {
  const each = Object.entries(PARTS).flatMap(([part, said]) => { const whose = plugins.filter((p) => p.parts.includes(part)).map((p) => p.id); return whose.length === 0 ? [] : [`the ${said} of ${whose.join(', ')}`]; });
  const [last = '', ...before] = each.toReversed();
  return each.length === 0 ? [] : [{ plugin: null, line: `of your Codex plugins a chat runs the tool servers alone: ${before.length === 0 ? last : `${before.toReversed().join(', ')} and ${last}`} are off here, and a Codex tab with no sandbox has them` }];
};

/** The servers of the user's plugins, read once: of two with one name the first plugin's, and none that a plugin has off. */
export const pluginServers = async (server: AppServer, read: ConfigLayers, home: string): Promise<PluginServers> => {
  const ids = pluginsOn(read);
  if (ids.length === 0) return NO_PLUGINS;
  if (await administered(server, read)) return { servers: {}, left: [{ plugin: null, line: `the tool servers of your Codex plugins (${ids.join(', ')}) are off here: an administrator has settings for Codex on this computer, and Codex does not say which plugins they allow; a Codex tab with no sandbox runs those` }] };
  const plugins = await Promise.all(ids.map(async (id) => {
    const plugin = await tryCatch(() => readPlugin(home, id, tableAt(read.config, ['plugins', id, 'mcp_servers'])));
    return { id, ...(plugin.ok ? plugin.value : { servers: [], left: [unread(id)], parts: [] }) };
  }));
  const servers: Record<string, PluginServer> = {}, off = new Set<string>();
  for (const { name, plugin, entry } of plugins.flatMap((p) => p.servers)) {
    if (entry?.['enabled'] === false) off.add(name);
    else if (entry !== null && !Object.hasOwn(servers, name)) servers[name] = { plugin, entry };
  }
  return {
    servers: Object.fromEntries(Object.entries(servers).filter(([name]) => !off.has(name))),
    left: [...plugins.flatMap((p) => p.left), ...partsLeft(plugins)],
  };
};

/** Those of plugins that are still on: one the user turns off goes off, and one they turn on starts with the next chat. */
export const stillOn = ({ servers, left }: PluginServers, read: ConfigLayers): PluginServers => {
  const on = new Set(pluginsOn(read));
  return { servers: Object.fromEntries(Object.entries(servers).filter(([, s]) => on.has(s.plugin))), left: left.filter((l) => (l.plugin === null ? on.size > 0 : on.has(l.plugin))) };
};
