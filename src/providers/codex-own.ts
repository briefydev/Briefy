// **The chat's model in Codex's own harness** (task row 99): its own shell, its own file edits and the web, as its maker
// runs them. The chat's thread asks of every call (`untrusted`) and each ask is answered here, on Briefy's dial
// (`harness/own-door.ts`). Codex's own sandbox stands behind none of it (2026-12-15: an allowed command then failed on
// the network, or on a file outside the folder, where the same CLI in its own terminal would have run it); Briefy's
// holds the whole process where this machine has one (`codex-jail.ts`).
//
// Measured on codex 0.160 (2026-10-08): under `untrusted` every command asks, `ls` and `cat` too, labelled by the CLI's
// own reading of it (read, list, search, or unknown); a file change starts its item, with its paths, before it asks, and
// is written only once accepted. So a command made only of reads runs silently, a plain git read too (`tools/own.ts`),
// every other call is put to the dial, and a file is kept as it was before the change is let through.
//
// Your own MCP servers are on, every call of theirs asked: on codex 0.166.0 a server in `prompt` mode asks before each
// call (`mcpServer/elicitation/request`, its kind `mcp_tool_call`), after its item started; a declined call never
// reaches the server. An older Codex asks the same as a question of the item; both are read by `codex-tool-asks.ts`.
//
// What stays off: what acts where no ask reaches (apps and plugins, whose tools ask nothing of the client), the CLI's
// own browser, computer use and pictures, its goals (one left open starts turn after turn that nobody asked for), its
// auto-reviewer (it would answer asks in Briefy's place), its hooks, and anything a newer CLI adds until it is read here
// (R23). Its sub-agents are no feature: the model's catalog hands them out, and `codex-agents.ts` counts and stops them.
import { resolve } from 'node:path';
import { z } from 'zod';
import { isObject } from '../core/schema.js';
import type { Answerer, AppServer, Notice } from './codex-app.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import { tellRefused, tellWaited } from './codex-refused.js';
import { toolAskOf, type ToolAsk } from './codex-tool-asks.js';
import { actionsOf, commandOf, deltaOf, list, onlyReads, pathOfAction, pathsOf } from './command-actions.js';
import { pictureAt } from './picture.js';
import { shownPath, type FileDoing, type OwnCall, type OwnDoor, type StreamEvent } from './types.js';
import { CODEX_SPEAKER, plainly, typeIn } from '../workers/plainly.js';

/** The features the chat's thread keeps on: its own tools, its wait (`clock.sleep`, which reaches nothing), and the host
 *  its code mode runs them in. */
export const KEPT_ON: ReadonlySet<string> = new Set(['code_mode_host', 'shell_tool', 'unified_exec', 'unified_exec_tty', 'shell_snapshot', 'skill_search', 'sleep_tool', 'view_image']);

/** What the thread is told of the harness it runs in, beside Briefy's own tools. */
export const HARNESS_SAID = 'You run inside Codex and use its tools.';

const MS_PER_SECOND = 1000;
const text = (v: unknown): string => (typeof v === 'string' ? v : '');

/** The calls a command is decided as: each read the CLI found in it where that is all it does, else the command —
 *  `jailed` where the process runs in Briefy's sandbox (`codex-jail.ts`), whose door refuses a publish at the request. */
const callsOf = (p: Readonly<Record<string, unknown>>, o: { readonly jailed: boolean }): readonly OwnCall[] => {
  const actions = actionsOf(p);
  return onlyReads(actions) ? actions.map((a): OwnCall => ({ kind: 'read', path: pathOfAction(a) || '.' })) : [{ kind: 'shell', command: commandOf(p), ...(o.jailed ? { jailed: true } : {}) }];
};

/** Each call put to the dial, in order, each by the id its row is drawn under (task row 100: its card names it); the
 *  first no is the answer, in its own words. */
const refusalOf = async (own: OwnDoor, calls: readonly (readonly [OwnCall, string])[]): Promise<string | null> => {
  for (const [call, id] of calls) {
    const said = await own.permit(call, undefined, id);
    if (said !== null) return said;
  }
  return null;
};

type Item = Readonly<Record<string, unknown>>;
/** Whether the item failed: anything but completed — declined, failed, stopped. */
const failedOf = (item: Item): boolean => item['status'] !== 'completed';
/** …and a command, by its exit code too. */
const commandFailed = (item: Item): boolean => failedOf(item) || (typeof item['exitCode'] === 'number' && item['exitCode'] !== 0);

/** What a change does to its file where that is more than an update of its text: a delete, or a move and where to. */
const doingOf = (change: Item): FileDoing | undefined => {
  const kind = isObject(change['kind']) ? change['kind'] : {}, from = text(change['path']), to = text(kind['move_path']);
  if (kind['type'] === 'delete') return 'delete';
  if (from === '' || to === '') return undefined;
  const { added, removed } = deltaOf(change);
  return { move: from, to, ...(added + removed > 0 ? { changed: true } : {}) };
};
/** The edits a file change is put to the dial as: each file it names, then each place it moves one to. */
const editsOf = (item: Item): readonly OwnCall[] => {
  const each = list(item['changes']).map((c) => ({ from: text(c['path']), to: isObject(c['kind']) ? text(c['kind']['move_path']) : '', does: doingOf(c) }));
  const edit = (path: string, does: FileDoing | undefined): readonly OwnCall[] => (path === '' ? [] : [{ kind: 'edit', path, ...(does === undefined ? {} : { does }) }]);
  return [...each.flatMap((c) => edit(c.from, c.does)), ...each.flatMap((c) => edit(c.to, c.does))];
};

/** Server tool calls from their start to their end, and those drawn: only a call that asks is, since Briefy's own
 *  tools never ask and their dispatcher draws them. */
type ServerCalls = { readonly started: Map<string, Item>; readonly drawn: Set<string> };

/** What a server's call gave back: its error, else its content. */
const outcomeOf = (item: Item): unknown => (isObject(item['error']) ? item['error']['message'] : isObject(item['result']) ? item['result']['content'] : undefined);

/** What each kind of item the CLI runs puts in the chat pane, at its start and at its end. */
const SHOWN: Readonly<Record<string, (own: OwnDoor, item: Item, o: { readonly done: boolean; readonly refused: string; readonly changes: Map<string, readonly OwnCall[]>; readonly calls: ServerCalls; readonly cwd: string; readonly jailed: boolean }) => void>> = {
  commandExecution: (own, item, { done, refused, jailed }) => {
    const id = text(item['id']);
    if (!done) own.seen(id, { kind: 'shell', command: commandOf(item), ...(jailed ? { jailed: true } : {}) }, { name: 'shell', input: { command: commandOf(item) } });
    else own.said(id, text(item['aggregatedOutput']) || refused, commandFailed(item), item['status'] === 'declined');
  },
  // Each file of a change is a row of its own, kept as it was before the change is let through.
  fileChange: (own, item, { done, changes, cwd }) => {
    const id = text(item['id']);
    const paths = pathsOf(item);
    if (done) changes.delete(id);
    else changes.set(id, editsOf(item));
    paths.forEach((path, i) => {
      if (done) own.said(`${id}:${String(i)}`, failedOf(item) ? item['status'] : deltaOf(list(item['changes'])[i]), failedOf(item));
      else own.seen(`${id}:${String(i)}`, { kind: 'edit', path }, { name: 'edit', input: { path: shownPath(cwd, path) } });
    });
  },
  // Drawn when it asks (`serverAnswer`); said at its end only where it was drawn.
  mcpToolCall: (own, item, { done, refused, calls }) => {
    const id = text(item['id']);
    if (!done) { calls.started.set(id, item); return; }
    calls.started.delete(id);
    if (calls.drawn.delete(id)) own.said(id, refused || outcomeOf(item), failedOf(item));
  },
  sleep: (own, item, { done }) => {
    const id = text(item['id']), seconds = Number(item['durationMs']) / MS_PER_SECOND;
    if (done) own.said(id, '', false);
    else own.seen(id, { kind: 'other', name: 'wait', input: { seconds } }, { name: 'wait', input: { seconds } });
  },
  // The CLI says only which file its model looked at: read here, it is said as any other tool's picture.
  imageView: (own, item, { done, cwd }) => {
    const id = text(item['id']), path = resolve(cwd, text(item['path']));
    if (!done) return;
    own.seen(id, { kind: 'read', path }, { name: 'read_file', input: { path: shownPath(cwd, path) } });
    void tryCatch(() => pictureAt(path)).then((r) => { own.said(id, r.ok && r.value !== null ? [{ type: 'image', mimeType: r.value.mediaType, data: r.value.data }] : 'a picture Briefy could not read', false); });
  },
  // Its query is known only once it is done.
  webSearch: (own, item, { done }) => {
    if (!done) return;
    own.seen(text(item['id']), { kind: 'other', name: 'web', input: {} }, { name: 'web', input: { query: text(item['query']) } });
    own.said(text(item['id']), text(item['query']), false);
  },
};

/** Items the chat reads elsewhere: its words and thought (`codex-heard.ts`), your line, Briefy's tools' calls, and
 *  its sub-agents (`codex-agents.ts`). */
const READ_ITEMS: ReadonlySet<string> = new Set(['agentMessage', 'reasoning', 'userMessage', 'dynamicToolCall', 'subAgentActivity']);
/** An item the chat neither shows nor reads, said plainly once it is done. */
export const unreadItem = (n: Notice): readonly StreamEvent[] => {
  const type = typeIn(n.params['item']);
  return n.method !== 'item/completed' || READ_ITEMS.has(type) || type in SHOWN ? [] : [plainly(CODEX_SPEAKER, `item/${type}`, n.params['item'])];
};

/** The chat's thread, in its own harness: what answers its asks, and what reads its notices into the chat pane. */
/** `server`, where one is given, is told why a call was refused, and of a card's wait a failed command had. */
export type CodexHarness = { readonly answer: (...ask: [...Parameters<Answerer>, server?: AppServer]) => ReturnType<Answerer>; readonly observe: (n: Notice, server?: AppServer) => void };

const MCP_CONFIG = z.object({ mcp_servers: z.record(z.string(), z.object({ tools: z.record(z.string(), z.unknown()).optional() }).loose()).optional() });
const MCP_LAYERS = z.object({ config: MCP_CONFIG, layers: z.array(z.object({ name: z.object({ type: z.string() }).loose(), config: MCP_CONFIG })) });
type McpLayers = z.infer<typeof MCP_LAYERS>;
type McpConfig = z.infer<typeof MCP_CONFIG>;
const configsOf = (read: McpLayers): readonly McpConfig[] => [read.config, ...read.layers.map((l) => l.config)];
const namesIn = (configs: readonly McpConfig[]): readonly string[] => configs.flatMap((c) => Object.keys(c.mcp_servers ?? {}));
type Servers = Readonly<Record<string, unknown>>;
const off = (names: readonly string[]): Servers => Object.fromEntries(names.map((name) => [name, { enabled: false }]));
/** The folder's own servers: the installed chat opens it untrusted, and a server named without its launch is refused. */
const folderServers = (read: McpLayers): readonly string[] => namesIn(read.layers.filter((l) => l.name.type === 'project').map((l) => l.config));
/** Every configured server, each tool of it asking before every call. Measured on 0.166.0: a tool's own
 *  `approval_mode` outranks its server's default, so each tool any layer names is set too; and the ask needs a policy
 *  other than `never`. */
const askingServers = (read: McpLayers): Servers => {
  const configs = configsOf(read);
  const named = (server: string): readonly string[] => configs.flatMap((c) => Object.keys(c.mcp_servers?.[server]?.tools ?? {}));
  const asking = (server: string) => ({ default_tools_approval_mode: 'prompt', tools: Object.fromEntries(named(server).map((tool) => [tool, { approval_mode: 'prompt' }])) });
  return Object.fromEntries(namesIn(configs).map((server) => [server, asking(server)]));
};
/** The person's servers as a thread in its own harness runs them (`codex-thread.ts installedSettings`): on, every call
 *  asked, but the folder's. */
const harnessServers = (read: McpLayers): Servers => ({ ...askingServers(read), ...off(folderServers(read)) });
/** Every server off, where Briefy's tools are all a thread holds: nobody answers its asks. */
const serversOff = (read: McpLayers): Servers => off(namesIn(configsOf(read)));

/** **The person's MCP servers, as a chat thread runs them**, read off every layer of the config its process loads:
 *  `asked`, in its own harness, each call asks whatever that config approves, and is put to the same card as every
 *  other call; else they are off. */
export const personServers = async (server: AppServer, cwd: string, o: { readonly asked: boolean }): Promise<Result<Servers, string>> => {
  const read = await server.call('config/read', { cwd, includeLayers: true });
  if (!read.ok) return err(`cannot inspect MCP configuration: ${read.error}`);
  const layers = MCP_LAYERS.safeParse(read.value);
  if (!layers.success) return err('cannot inspect MCP configuration: missing or invalid layers');
  return ok(o.asked ? harnessServers(layers.data) : serversOff(layers.data));
};

/** `jailed`: whether the thread's process runs in Briefy's sandbox, read at each call. */
export const codexHarness = (own: OwnDoor, cwd: string, jailed: () => boolean = () => false): CodexHarness => {
  /** Each file change's edits, by its item, from its start until its ask is answered. */
  const changes = new Map<string, readonly OwnCall[]>();
  const calls: ServerCalls = { started: new Map(), drawn: new Set() };
  /** Why each refused item was refused, until its end is read: the CLI's own notice of it carries no words. */
  const refusals = new Map<string, string>();
  const decide = async (method: string, p: Readonly<Record<string, unknown>>): Promise<string | null> => {
    const item = text(p['itemId']);
    if (method === 'item/commandExecution/requestApproval') {
      if (p['kind'] !== undefined && p['kind'] !== 'command') return own.permit({ kind: 'other', name: 'stdin', input: { command: commandOf(p) } }, undefined, item);
      return refusalOf(own, callsOf(p, { jailed: jailed() }).map((call) => [call, item] as const));
    }
    const edits = changes.get(item) ?? [];
    if (edits.length === 0) return 'Briefy could not read which file this changes';
    return refusalOf(own, edits.map((edit, i) => [edit, `${item}:${String(i)}`] as const));
  };
  /** A server's call, drawn and put to the dial by the name every other route gives it. */
  const serverAnswer = async (ask: ToolAsk, tell: (why: string) => Promise<void>): Promise<Readonly<Record<string, unknown>> | null> => {
    const item = ask.item === null ? undefined : calls.started.get(ask.item);
    if (ask.item === null || item === undefined) return ask.reply('Briefy could not read which tool this call runs');
    const call: OwnCall = { kind: 'other', name: `mcp__${text(item['server'])}__${text(item['tool'])}`, input: item['arguments'] };
    own.seen(ask.item, call, { name: call.name, input: call.input });
    calls.drawn.add(ask.item);
    const refused = await refusalOf(own, [[call, ask.item]]);
    if (refused !== null) {
      refusals.set(ask.item, refused);
      await tell(refused);
    }
    return ask.reply(refused);
  };
  /** A command that failed, held meanwhile by a card for a site: a time limit of its own reads as a site that is down. */
  const held = (item: Item, params: Notice['params'], server: AppServer): void => {
    const said = item['type'] === 'commandExecution' && commandFailed(item) ? own.waited?.(text(item['id'])) ?? null : null;
    if (said !== null) void tellWaited(server, params, { item, said });
  };
  return {
    // Any other request of a server (a form of its own) is refused by the process's own answer.
    answer: async (method, p, server) => {
      const tell = async (why: string): Promise<void> => { if (server !== undefined) await tellRefused(server, p, why); };
      const tool = toolAskOf(method, p, [...calls.started].filter(([id]) => !calls.drawn.has(id)));
      if (tool !== null) return serverAnswer(tool, tell);
      if (method !== 'item/commandExecution/requestApproval' && method !== 'item/fileChange/requestApproval') return null;
      const refused = await decide(method, p);
      if (refused !== null) {
        refusals.set(text(p['itemId']), refused);
        await tell(refused);
      }
      return { decision: refused === null ? 'accept' : 'decline' };
    },
    observe: (n, server) => {
      const item = n.params['item'];
      if (!isObject(item) || (n.method !== 'item/started' && n.method !== 'item/completed')) return;
      const id = text(item['id']), done = n.method === 'item/completed';
      SHOWN[text(item['type'])]?.(own, item, { done, refused: refusals.get(id) ?? '', changes, calls, cwd, jailed: jailed() });
      if (done) refusals.delete(id);
      if (done && server !== undefined) held(item, n.params, server);
    },
  };
};
