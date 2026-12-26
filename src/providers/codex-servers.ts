// **The tool servers a thread finds in the Codex settings it runs under**: the user's, the folder's and an
// administrator's. One beside Codex is outside every sandbox, so each call of it asks or it is off; a sandboxed worker has
// its servers in its own environment, where its sandbox holds them.
import { resolve } from 'node:path';
import { isObject } from '../core/schema.js';
import { credentialsHidden } from '../core/secrets.js';
import { err, ok, type Result } from '../core/result.js';
import type { AppServer } from './codex-app.js';
import { configLayers, fileOf, imposedOn, nativeUnder, valueAt, type ConfigLayers, type Table } from './codex-imposed.js';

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
const asking = (configs: readonly unknown[], server: string): Table => {
  const tools = configs.flatMap((c) => keys(valueAt(c, ['mcp_servers', server, 'tools'])));
  return { default_tools_approval_mode: ASKS, tools: Object.fromEntries(tools.map((tool) => [tool, { approval_mode: ASKS }])) };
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

type Found = { readonly name: string; readonly above: ReturnType<typeof setAbove>; readonly helper: string | null; /** The folder's own: off, since the folder is opened untrusted. */ readonly folders: boolean };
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

/** The servers of a thread, off where a setting above it would take them out of Briefy's hold. `unasked`: why the asks of
 *  those beside Codex do not come to Briefy, or null. */
export const serversFor = (read: ConfigLayers, on: ServersOn, unasked: string | null = null): ThreadServers => {
  const project = read.layers.filter((l) => l.name.type === 'project').map((l) => l.config), folder = new Set(names(project));
  const configs = [read.config, ...read.layers.map((l) => l.config)], others = read.layers.filter((l) => l.name.type !== 'project').map((l) => l.config);
  const each = names(configs).map((name) => {
    const found: Found = { name, above: setAbove(read, name), helper: helperIn(read.layers, name), folders: folder.has(name) };
    const why = found.folders ? null : offFor(found, on, unasked), runs = on !== 'off' && why === null && !found.folders;
    // Codex refuses a thread that names a server no loaded file launches, off or not.
    const launch = found.folders && Object.keys(launchOf(others, name)).length === 0 ? launchOf(project, name) : {};
    const config = !runs ? { ...launch, ...offBy(found.above) } : on === 'asking' ? asking(configs, name) : insideOf(configs, name, on.inside);
    return { ...found, config, kept: !runs && keptOn(found.above), said: saidOf(found, on, why) };
  });
  return {
    servers: Object.fromEntries(each.map((s) => [s.name, s.config])),
    said: each.flatMap((s) => (s.kept ? [] : s.said)),
    kept: each.flatMap((s) => (s.kept ? [`the tool server “${s.name}” stays on here and its calls do not ask Briefy: ${s.above.file} sets that for every Codex on this computer`] : [])),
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
export const entriesHidden = ({ config, layers }: ConfigLayers): ((said: string) => string) => {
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
 *  other call; else they are off. `unasked`: why such an ask would not come to Briefy. */
export const personServers = async (server: AppServer, cwd: string, o: { readonly asked: boolean; readonly unasked: string | null }): Promise<Result<ThreadUnder, string>> => {
  const read = await configLayers(server, cwd);
  if (!read.ok) return err(`cannot inspect MCP configuration: ${read.error}`);
  const { servers, said, kept } = serversFor(read.value, o.asked ? 'asking' : 'off', o.unasked);
  return ok({ config: { mcp_servers: servers }, said: [...said, ...kept], hidden: entriesHidden(read.value) });
};

/** A thread whose one hold on this computer is Briefy's tools: whatever else its settings give it is off, and what stays
 *  is said. */
export const toolsAlone = async (server: AppServer, cwd: string): Promise<Result<ThreadUnder, string>> => {
  const read = await imposedOn(server, cwd);
  if (!read.ok) return err(`cannot inspect its settings: ${read.error}`);
  const { config, said } = await nativeUnder(server, cwd, read.value), { servers, kept } = serversFor(read.value, 'off');
  return ok({ config: { ...config, mcp_servers: servers }, said: [...said, ...kept] });
};
