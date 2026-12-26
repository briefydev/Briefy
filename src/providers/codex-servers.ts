// **The tool servers a thread finds in the Codex settings it runs under**: the user's, the folder's and an
// administrator's. One beside Codex is outside every sandbox, so each call of it asks or it is off; a sandboxed worker has
// its servers in its own environment, where its sandbox holds them.
import { resolve } from 'node:path';
import { isObject } from '../core/schema.js';
import { credentialsHidden } from '../core/secrets.js';
import { err, ok, type Result } from '../core/result.js';
import type { AppServer } from './codex-app.js';
import { NO_FOLDER, unsetSaid, type ChatFolder, type FolderOn, type FolderServers } from './codex-folder.js';
import { NO_PLUGINS, type PluginServers } from './codex-plugins.js';
import { chatUnder, fileOf, imposedOn, nativeUnder, valueAt, type ConfigLayers, type Table } from './codex-imposed.js';

/** Where a thread's servers run: beside Codex with each call asked, in the worker's own environment from this folder, or
 *  nowhere. */
export type ServersOn = 'asking' | 'off' | { readonly inside: string };
/** `said`: what a reader is told of those the thread has or lost. `kept`: those no thread can move or turn off. */
export type ThreadServers = { readonly servers: Readonly<Record<string, Table>>; readonly said: readonly string[]; readonly kept: readonly string[] };

const serversIn = (config: unknown): Table => { const servers = valueAt(config, ['mcp_servers']); return isObject(servers) ? servers : {}; };
const names = (configs: readonly unknown[]): readonly string[] => [...new Set(configs.flatMap((c) => Object.keys(serversIn(c))))];
const keys = (value: unknown): readonly string[] => (isObject(value) ? Object.keys(value) : []);
const ASKS = 'prompt';

/** A tool's own `approval_mode` outranks its server's default, so each tool any layer names is set
 *  too; and the ask needs a policy other than `never`. */
const asking = (configs: readonly unknown[], server: string, entry: Table = {}): Table => {
  const tools = configs.flatMap((c) => keys(valueAt(c, ['mcp_servers', server, 'tools'])));
  return { ...entry, default_tools_approval_mode: ASKS, tools: Object.fromEntries(tools.map((tool) => { const set = valueAt(entry, ['tools', tool]); return [tool, { ...(isObject(set) ? set : {}), approval_mode: ASKS }]; })) };
};

/** What a layer above the thread's sets for a server, which no thread changes. */
const setAbove = ({ above }: ConfigLayers, server: string) => {
  const by = above.filter((l) => serversIn(l.config)[server] !== undefined), one = (key: string): readonly unknown[] => by.map((l) => valueAt(l.config, ['mcp_servers', server, key])).filter((v) => v !== undefined);
  const modes = [...one('default_tools_approval_mode'), ...one('tools').flatMap((tools) => keys(tools).map((tool) => valueAt(tools, [tool, 'approval_mode'])))];
  return { file: by[0] === undefined ? '' : fileOf(by[0]), unasked: modes.some((mode) => mode !== undefined && mode !== ASKS), on: one('enabled').includes(true), allowed: one('enabled_tools')[0], barred: one('disabled_tools').length > 0, placed: one('environment_id').length > 0 };
};

export const namedAbove = ({ above }: ConfigLayers, server: string): boolean => above.some((l) => serversIn(l.config)[server] !== undefined);

/** A server off for the thread. One kept on from above is left with no tool: by the list it may use, else by the one it may not. */
const offBy = ({ on, allowed }: ReturnType<typeof setAbove>): Table =>
  !on ? { enabled: false } : { enabled: false, enabled_tools: [], ...(Array.isArray(allowed) ? { disabled_tools: allowed } : {}) };
const keptOn = ({ on, allowed, barred }: ReturnType<typeof setAbove>): boolean => on && allowed !== undefined && barred;

/** How each is launched where a server has it: by a command, or at an address. */
const launchOf = (configs: readonly unknown[], server: string): Table =>
  configs.flatMap((c) => ['command', 'url'].flatMap((key) => { const at = valueAt(c, ['mcp_servers', server, key]); return typeof at === 'string' ? [{ [key]: at }] : []; }))[0] ?? {};

/** A server in the worker's own environment. One that cannot start there leaves the thread without it, not unopened; a
 *  command needs a whole path to run in. */
const insideOf = (configs: readonly unknown[], server: string, cwd: string): Table => {
  const set = configs.map((c) => valueAt(c, ['mcp_servers', server, 'cwd'])).find((v) => typeof v === 'string');
  return { ...asking(configs, server), required: false, ...('command' in launchOf(configs, server) ? { cwd: resolve(cwd, set ?? '') } : {}) };
};

/** The file that gives a server a program for its request headers, or null. Codex runs one beside itself alone, and refuses
 *  every server of a thread that places such a server elsewhere, on or off. */
const helperIn = (layers: ConfigLayers['layers'], server: string): string | null => {
  const layer = layers.find((l) => valueAt(l.config, ['mcp_servers', server, 'http_headers_helper']) !== undefined);
  return layer === undefined ? null : fileOf(layer);
};

type Found = { readonly name: string; readonly above: ReturnType<typeof setAbove>; readonly helper: string | null; /** The folder's own, and not one the chat runs (`codex-folder.ts`): off, since the folder is opened untrusted. */ readonly folders: boolean };
/** Why a server the thread would have is off, or null. */
const offFor = ({ above, helper }: Found, on: ServersOn, unasked: string | null): string | null => {
  if (on === 'asking') return unasked ?? (above.unasked ? `${above.file} lets its tools run without an ask` : null);
  if (on === 'off') return null;
  if (above.placed) return `${above.file} sets where it runs, outside this worker’s sandbox`;
  return helper === null ? null : `${helper} gives it a program for its request headers, which Codex runs outside this worker’s sandbox only`;
};
const saidOf = ({ name, above }: Found, on: ServersOn, why: string | null): readonly string[] => {
  if (why !== null) return [`the tool server “${name}” is off here: ${why}`];
  return typeof on === 'object' && above.unasked ? [`your never-rules are not applied to the calls of the tool server “${name}”: ${above.file} lets its tools run without an ask`] : [];
};

/** Every config a server can be in: as Codex merged them, each layer's, and the folder's the chat runs. */
type Configs = { readonly all: readonly unknown[]; readonly project: readonly unknown[]; readonly others: readonly unknown[] };
const configsOf = ({ config, layers }: ConfigLayers, trusted: FolderServers): Configs => {
  const own = { mcp_servers: Object.fromEntries(Object.entries(trusted).map(([name, { entry }]) => [name, entry])) };
  const project = layers.filter((l) => l.name.type === 'project'), others = layers.filter((l) => l.name.type !== 'project');
  return { all: [config, ...layers.map((l) => l.config), own], project: [own, ...project.map((l) => l.config)], others: others.map((l) => l.config) };
};
/** Codex refuses a thread that names a server no loaded file launches, off or not, and loads none of the folder's. */
const launchIn = ({ project, others }: Configs, server: string): Table => (Object.keys(launchOf(others, server)).length === 0 ? launchOf(project, server) : {});
/** A server that runs. The folder's comes with all the folder sets of it, and one that does not start leaves the chat open. */
const runOf = (configs: Configs, server: string, { on, entry }: { readonly on: Exclude<ServersOn, 'off'>; readonly entry: Table | undefined }): Table => {
  if (on !== 'asking') return insideOf(configs.all, server, on.inside);
  return entry === undefined ? asking(configs.all, server) : asking(configs.all, server, { ...entry, required: false });
};

/** The servers of a thread, off where a setting above it would take them out of Briefy's hold. `unasked`: why the asks of
 *  those beside Codex do not come to Briefy, or null. */
export const serversFor = (read: ConfigLayers, on: ServersOn, unasked: string | null = null, { servers: trusted, said: ofFolder }: FolderOn = NO_FOLDER): ThreadServers => {
  const configs = configsOf(read, trusted), folder = new Set(names(configs.project));
  const each = names(configs.all).map((name) => {
    const entry = trusted[name]?.entry, found: Found = { name, above: setAbove(read, name), helper: helperIn(read.layers, name), folders: folder.has(name) && entry === undefined };
    const why = found.folders ? null : offFor(found, on, unasked), runs = on !== 'off' && why === null && !found.folders;
    const config = runs ? runOf(configs, name, { on, entry }) : { ...launchIn(configs, name), ...offBy(found.above) };
    return { ...found, runs, config, kept: !runs && keptOn(found.above), said: saidOf(found, on, why) };
  });
  return {
    servers: Object.fromEntries(each.map((s) => [s.name, s.config])),
    said: [...ofFolder(new Set(each.flatMap((s) => (s.runs ? [s.name] : [])))), ...each.flatMap((s) => (s.kept ? [] : s.said))],
    kept: each.flatMap((s) => (s.kept ? [`the tool server “${s.name}” stays on here and its calls do not ask Briefy: ${s.above.file} sets that for every Codex on this computer`] : [])),
  };
};

/** The servers of the user's plugins, each call asked, beside those a thread `has`: a name the user's config or a server
 *  that runs already has is theirs, as in Codex. */
const ofPlugins = ({ servers, left }: PluginServers, has: { readonly read: ConfigLayers; readonly servers: ThreadServers['servers']; readonly unasked: string | null }): Pick<ThreadServers, 'servers' | 'said'> => {
  const free = Object.entries(servers).filter(([name]) => serversIn(has.read.config)[name] === undefined && (has.servers[name]?.['enabled'] ?? false) === false);
  const said = left.map((l) => l.line), named = free.map(([name, { plugin }]) => `“${name}” (${plugin})`).join(', ');
  if (free.length === 0) return { servers: {}, said };
  if (has.unasked !== null) return { servers: {}, said: [`the tool servers of your Codex plugins are off here: ${has.unasked}`, ...said] };
  return {
    servers: Object.fromEntries(free.map(([name, { entry }]) => [name, asking([{ mcp_servers: { [name]: entry } }], name, { ...entry, required: false })])),
    said: [`the tool servers of your Codex plugins run here, and every call asks first: ${named}`, ...unsetSaid(Object.fromEntries(free)), ...said],
  };
};

/** A shorter value is a number or an everyday word, which would hide the rest of a sentence with it. */
const SECRET_CHARS = 6;
const inAddress = (url: unknown): readonly string[] => {
  if (typeof url !== 'string' || !URL.canParse(url)) return [];
  const { username, password, searchParams } = new URL(url);
  return [username, password, ...searchParams.values()];
};
const longestFirst = (texts: readonly string[]): readonly string[] => [...new Set(texts)].sort((a, b) => b.length - a.length);
/** An address as its entry has it and as a client writes it out; none that says no more than where the server is. */
const formsOf = (url: string): readonly string[] => {
  const at = new URL(url), { href, origin } = at;
  at.username = ''; at.password = '';
  return [url, href, at.href].filter((form) => form !== origin && form !== `${origin}/`);
};
/** Codex's words without what the entries of the tool servers hold that may be a credential: an address is left with where
 *  the server is; the values of their variables and headers, whole and by word, and those in an address are hidden. */
export const entriesHidden = ({ config, layers }: { readonly config: unknown; readonly layers: readonly { readonly config: unknown }[] }): ((said: string) => string) => {
  const entries = [config, ...layers.map((l) => l.config)].flatMap((c) => Object.values(serversIn(c)));
  const addresses = longestFirst(entries.flatMap((entry) => { const url = valueAt(entry, ['url']); return typeof url === 'string' && URL.canParse(url) ? formsOf(url) : []; }));
  const set = entries.flatMap((entry) => [...['env', 'http_headers', 'oauth'].flatMap((key) => { const table = valueAt(entry, [key]); return isObject(table) ? Object.values(table) : []; }), ...inAddress(valueAt(entry, ['url']))]);
  const values = longestFirst(set.flatMap((v) => (typeof v === 'string' ? [v, ...v.split(/\s+/u)] : []))).filter((v) => v.length >= SECRET_CHARS);
  return (said) => credentialsHidden(addresses.reduce((text, address) => text.replaceAll(address, new URL(address).origin), said), values);
};

/** What a thread's config is given for the settings its process loads, and what a reader is told of it. */
export type ThreadUnder = { readonly config: Table; readonly said: readonly string[]; /** Codex's words without the credentials of its servers' entries (`entriesHidden`). */ readonly hidden?: (said: string) => string };

/** **The person's MCP servers, as a chat thread runs them**, read off every layer of the config its process loads:
 *  `asked`, in its own harness, each call asks whatever that config approves, and is put to the same card as every
 *  other call; else they are off. What an administrator turns on above the thread is held as `chatUnder` has it.
 *  `unasked`: why such an ask would not come to Briefy. `folder`: the chat's, where it runs the servers of a folder the
 *  user trusts. */
export const personServers = async (server: AppServer, cwd: string, o: { readonly asked: boolean; readonly unasked: string | null; readonly folder?: ChatFolder | undefined }): Promise<Result<ThreadUnder, string>> => {
  const read = await imposedOn(server, cwd);
  if (!read.ok) return err(`cannot inspect MCP configuration: ${read.error}`);
  const under = await chatUnder(server, cwd, read.value), { servers, said, kept } = serversFor(read.value, o.asked ? 'asking' : 'off', o.unasked, o.folder?.on(read.value, cwd));
  // Where `under` has the plugins off, it says so for their servers too.
  const theirs = o.asked && under.config['plugins'] === undefined ? o.folder : undefined;
  const found = await theirs?.plugins(server, read.value) ?? NO_PLUGINS, plugins = ofPlugins(found, { read: read.value, servers, unasked: o.unasked });
  const config = { ...under.config, mcp_servers: { ...servers, ...plugins.servers } };
  return ok({ config, said: [...under.said, ...said, ...plugins.said, ...kept], hidden: entriesHidden({ config, layers: [read.value, ...read.value.layers] }) });
};

/** A thread whose one hold on this computer is Briefy's tools: whatever else its settings give it is off, and what stays
 *  is said. */
export const toolsAlone = async (server: AppServer, cwd: string): Promise<Result<ThreadUnder, string>> => {
  const read = await imposedOn(server, cwd);
  if (!read.ok) return err(`cannot inspect its settings: ${read.error}`);
  const { config, said } = await nativeUnder(server, cwd, read.value), { servers, kept } = serversFor(read.value, 'off');
  return ok({ config: { ...config, mcp_servers: servers }, said: [...said, ...kept] });
};
