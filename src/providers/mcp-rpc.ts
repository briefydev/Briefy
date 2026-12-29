// MCP's JSON-RPC, answered in one place for both of Briefy's servers: the front's tools on loopback HTTP, for a front
// that runs as a program of its own (`mcp-http.ts`), and Briefy itself on stdio, for any agent that speaks MCP
// (`clients/mcp.ts`, plan step 2b). The protocol has two eras (spec 2026-07-28, "Versioning"): a client that opens
// with `initialize` is served as ever (legacy), and one that carries its version in every request's `_meta` is served
// with no handshake, `server/discover` saying what this answers (modern). The HTTP server answers the handshake
// alone: its one client is a front whose modern path nobody has driven.
import { isObject } from '../core/schema.js';
import { randomBytes } from 'node:crypto';
import type { FrontToolsCall } from '../core/rpc.js';
import { err, type Result } from '../core/result.js';
import { beside, shownIn } from '../core/tool-text.js';
import type { Dispatch, ToolAnswer, ToolSpec } from './types.js';

export type FrontTools = {
  readonly tools: (owner?: string) => { readonly tools: readonly ToolSpec[]; readonly turn: string | null; readonly mcpResults?: true };
  readonly callTool: (call: FrontToolsCall, signal?: AbortSignal) => Promise<ToolAnswer>;
};

/** A worker's MCP capability belongs to its first task lease, across all turns of that task. */
export type ToolLease = {
  readonly owner: string;
  readonly bind: (task: string) => void;
  readonly close: () => void;
  /** A call from the worker's own CLI link (2026-12-12): the door's checks — bound to its task, not closed — in-process. */
  readonly call: (name: string, input: unknown, signal?: AbortSignal) => Promise<Result<unknown, string>>;
};
export type ToolBridge = {
  readonly register: (tools: readonly ToolSpec[], dispatch: Dispatch) => ToolLease;
  readonly door: (owner: string | undefined) => FrontTools | null;
};

let fronts = 0;
const OWNER_BYTES = 32;

/** Only this front's current model turn may use its existing registry and dispatcher. */
export const createFrontTools = (o: { readonly tools: readonly ToolSpec[]; readonly dispatch: Dispatch; readonly folder: string; readonly mcpResults?: true; readonly turn: () => { readonly id: string; readonly owner?: string } | null }): FrontTools => {
  const identity = ++fronts;
  const token = (owner?: string): string | null => {
    const turn = o.turn();
    return turn === null || owner === undefined || owner !== turn.owner ? null : JSON.stringify([performance.timeOrigin, identity, o.folder, turn.id]);
  };
  return {
    tools: (owner) => ({ tools: o.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })), turn: token(owner), ...(o.mcpResults === true ? { mcpResults: true as const } : {}) }),
    callTool: (call, signal) => {
      if (signal?.aborted === true) return Promise.resolve(err('the caller has gone'));
      if (token(call.owner) !== call.turn) return Promise.resolve(err('this chat turn has ended or belongs to another folder'));
      return signal === undefined ? o.dispatch(call.name, call.input) : o.dispatch(call.name, call.input, signal);
    },
  };
};

/** Reuse the front's token and dispatch checks for task-owned registries on the same RPC door. */
export const createToolBridge = (folder: string): ToolBridge => {
  const owners = new Map<string, FrontTools>();
  return {
    door: (owner) => owner === undefined ? null : owners.get(owner) ?? null,
    register: (tools, dispatch) => {
      const owner = randomBytes(OWNER_BYTES).toString('hex');
      let task: string | null = null;
      let closed = false;
      const front = createFrontTools({ tools, dispatch, folder, mcpResults: true, turn: () => closed || task === null ? null : { id: task, owner } });
      owners.set(owner, front);
      const close = (): void => { closed = true; owners.delete(owner); };
      return {
        owner, close,
        call: (name, input, signal) => {
          const turn = front.tools(owner).turn;
          return turn === null ? Promise.resolve(err('this worker’s tools are not bound to a running task')) : front.callTool({ action: 'call', owner, turn, name, input }, signal);
        },
        bind: (id) => {
          if (closed) throw new Error('this worker tool lease has ended');
          if (id.trim() === '' || (task !== null && task !== id)) {
            close();
            throw new Error('worker tools cannot move to another task');
          }
          task = id;
        },
      };
    },
  };
};

type WorkerTools = {
  readonly door: ToolBridge;
  readonly forWorker: (worker: string) => Pick<ToolBridge, 'register'>;
  readonly bind: (worker: string, task: string) => void;
  readonly revoke: (worker: string) => void;
};

/** The pool's lifecycle binds a warm capability once and revokes every registration when its worker leaves. */
export const createWorkerTools = (folder: string, taskOf: (worker: string) => string | null): WorkerTools => {
  const door = createToolBridge(folder);
  const leases = new Map<string, Set<ToolLease>>();
  return {
    door,
    forWorker: (worker) => ({
      register: (tools, dispatch) => {
        const lease = door.register(tools, dispatch);
        const held = leases.get(worker) ?? new Set<ToolLease>();
        held.add(lease); leases.set(worker, held);
        const task = taskOf(worker);
        if (task !== null) lease.bind(task);
        return lease;
      },
    }),
    bind: (worker, task) => { for (const lease of leases.get(worker) ?? []) lease.bind(task); },
    revoke: (worker) => {
      for (const lease of leases.get(worker) ?? []) lease.close();
      leases.delete(worker);
    },
  };
};

/** The handshake's revisions, newest first; the client's own is echoed when it is one of them. */
const LEGACY = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const LATEST_LEGACY = LEGACY[0] ?? '2025-11-25';
/** The revisions whose version rides every request. */
const MODERN = ['2026-07-28'];
const META = { version: 'io.modelcontextprotocol/protocolVersion', capabilities: 'io.modelcontextprotocol/clientCapabilities', server: 'io.modelcontextprotocol/serverInfo' } as const;
export const RPC = { parse: -32700, method: -32601, params: -32602, version: -32022 } as const;
const SERVER_VERSION = '1';
/** A modern list's caching hint, required on `server/discover` and `tools/list` ("Caching"): the tools never change
 *  while a server runs, and they are the same for everyone. A real host refused the list without it (2026-09-26). */
const CACHED = { ttlMs: 3_600_000, cacheScope: 'public' } as const;

/** Which eras a server answers: both, or the handshake alone. */
type Eras = 'both' | 'legacy';

/** What a server serves: its tools, the way into them, its name, its eras, and a word for the model on how to use it. */
export type Served = { readonly tools: readonly ToolSpec[]; readonly dispatch: Dispatch; readonly name: string; readonly eras: Eras; readonly instructions?: string; /** Pass supplied arguments to the tool's validator, preserving the legacy servers' coercion otherwise. */ readonly rawArguments?: boolean; /** An explicitly registered MCP tool result, including images; other dispatchers retain JSON text. */ readonly result?: (value: unknown) => Record<string, unknown> };

type Id = string | number;
type Rpc = { readonly jsonrpc?: string; readonly id?: Id | null; readonly method?: string; readonly params?: unknown };
export type Reply = { readonly jsonrpc: '2.0'; readonly id: Id | null } & ({ readonly result: unknown } | { readonly error: { readonly code: number; readonly message: string; readonly data?: unknown } });

export const failed = (id: Id | null, code: number, message: string, data?: unknown): Reply => ({ jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } });

/** One call's answer, as a tool result: the value as JSON text, which another program reads (`briefy mcp`), or the error, flagged. */
const argumentsOf = (s: Served, params: unknown): unknown => {
  const args = isObject(params) ? params['arguments'] : undefined;
  return s.rawArguments === true ? (args === undefined ? {} : args) : (isObject(args) ? args : {});
};
const called = async (s: Served, params: unknown): Promise<Record<string, unknown>> => {
  const name = isObject(params) && typeof params['name'] === 'string' ? params['name'] : '';
  if (!s.tools.some((t) => t.name === name)) return { content: [{ type: 'text', text: `no tool named ${name}` }], isError: true };
  const r = await s.dispatch(name, argumentsOf(s, params));
  const said = r.ok && s.result !== undefined ? s.result(r.value) : { content: [{ type: 'text', text: r.ok ? JSON.stringify(r.value) : r.error }], isError: !r.ok };
  const extra = [...beside(r).map((text) => ({ type: 'text', text })), ...shownIn(r)], own: unknown = said['content'];
  return extra.length === 0 ? said : { ...said, content: (Array.isArray(own) ? own : []).concat(extra) };
};

/** What Claude Code reads on a listed tool to keep it out of its tool search. */
const ALWAYS_LOADED = 'anthropic/alwaysLoad';
/** What it reads there of the longest answer it hands on whole, and the most it takes: past its own 50,000 characters it
 *  puts an answer into a file, which a session with no tool to read files cannot open. */
const MAX_ANSWER = 'anthropic/maxResultSizeChars', MAX_ANSWER_CHARS = 500_000;
export const toolMeta = (t: Pick<ToolSpec, 'alwaysLoaded' | 'longAnswers'>): { readonly _meta?: Record<string, unknown> } => {
  const meta = { ...(t.alwaysLoaded === true ? { [ALWAYS_LOADED]: true } : {}), ...(t.longAnswers === true ? { [MAX_ANSWER]: MAX_ANSWER_CHARS } : {}) };
  return Object.keys(meta).length === 0 ? {} : { _meta: meta };
};
const listed = (s: Served): Record<string, unknown> => ({ tools: s.tools.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, ...toolMeta(t) })) });
const said = (s: Served): Record<string, unknown> => (s.instructions === undefined ? {} : { instructions: s.instructions });
const initialized = (s: Served, asked: string): Record<string, unknown> => ({ protocolVersion: LEGACY.includes(asked) ? asked : LATEST_LEGACY, capabilities: { tools: { listChanged: false } }, serverInfo: { name: s.name, version: SERVER_VERSION }, ...said(s) });

/** The same handshake answers, cached in the installed CLI's initialize to avoid startup round trips. */
export const mcpManifest = (s: Served): { readonly initializeResult: Record<string, unknown>; readonly toolsListResult: Record<string, unknown> } =>
  ({ initializeResult: initialized(s, LATEST_LEGACY), toolsListResult: listed(s) });

/** A request of the handshake's era: `initialize`, then the tools. */
const legacy = async (s: Served, id: Id, m: Rpc): Promise<Reply> => {
  const result = (value: unknown): Reply => ({ jsonrpc: '2.0', id, result: value });
  const method = m.method ?? '';
  if (method === 'initialize') {
    const asked = isObject(m.params) && typeof m.params['protocolVersion'] === 'string' ? m.params['protocolVersion'] : '';
    return result(initialized(s, asked));
  }
  if (method === 'ping') return result({});
  if (method === 'tools/list') return result(listed(s));
  if (method === 'tools/call') return result(await called(s, m.params));
  return failed(id, RPC.method, `no method ${method}`);
};

/** The `_meta` a modern request carries, or null for one of the handshake's era. */
const metaOf = (params: unknown): Record<string, unknown> | null => {
  const meta = isObject(params) && isObject(params['_meta']) ? params['_meta'] : null;
  return meta !== null && typeof meta[META.version] === 'string' ? meta : null;
};

/** A request that carries its own version: refused unless this answers that version and the client said what it
 *  can do; then served whole, every result marked complete and signed with the server's name. */
const modern = async (s: Served, id: Id, o: { readonly m: Rpc; readonly meta: Record<string, unknown> }): Promise<Reply> => {
  const version = String(o.meta[META.version]);
  if (!MODERN.includes(version)) return failed(id, RPC.version, 'Unsupported protocol version', { supported: [...MODERN, ...LEGACY], requested: version });
  if (!isObject(o.meta[META.capabilities])) return failed(id, RPC.params, `a request needs ${META.capabilities} in its _meta`);
  const result = (value: Record<string, unknown>): Reply => ({ jsonrpc: '2.0', id, result: { resultType: 'complete', ...value, _meta: { [META.server]: { name: s.name, version: SERVER_VERSION } } } });
  const method = o.m.method ?? '';
  if (method === 'server/discover') return result({ supportedVersions: MODERN, capabilities: { tools: {} }, ...said(s), ...CACHED });
  if (method === 'ping') return result({});
  if (method === 'tools/list') return result({ ...listed(s), ...CACHED });
  if (method === 'tools/call') return result(await called(s, o.m.params));
  return failed(id, RPC.method, `no method ${method}`);
};

/** The answer to one message; null for a notification, which is answered with nothing. */
const answer = async (s: Served, m: Rpc): Promise<Reply | null> => {
  if (m.id === undefined || m.id === null) return null;
  const meta = s.eras === 'both' ? metaOf(m.params) : null;
  return meta === null ? legacy(s, m.id, m) : modern(s, m.id, { m, meta });
};

/** What one message — a request, a notification, or a batch of them — is answered with: a reply, a list of them, or
 *  nothing at all when every one was a notification. */
const repliesTo = async (parsed: unknown, one: (m: Rpc) => Promise<Reply | null>): Promise<Reply | readonly Reply[] | null> => {
  const all: readonly unknown[] = Array.isArray(parsed) ? parsed : [parsed];
  const replies = (await Promise.all(all.filter(isObject).map(one))).filter((r): r is Reply => r !== null);
  if (replies.length === 0) return null;
  return Array.isArray(parsed) ? replies : (replies[0] ?? null);
};

export type McpSession = {
  readonly reply: (parsed: unknown, signal?: AbortSignal) => Promise<Reply | readonly Reply[] | null>;
  readonly close: () => void;
};

/** Cancellation belongs to this transport's active requests. Unknown or finished IDs grant no future cancellation. */
export const mcpSession = (s: Served): McpSession => {
  const active = new Map<Id, { readonly stop: AbortController; readonly cancellable: boolean }>();
  let closed = false;
  const notified = (m: Rpc): void => {
    if (m.id !== undefined || m.jsonrpc !== '2.0' || m.method !== 'notifications/cancelled' || !isObject(m.params)) return;
    const id = m.params['requestId'];
    const request = typeof id === 'string' || typeof id === 'number' ? active.get(id) : undefined;
    if (request?.cancellable === true) request.stop.abort();
  };
  const run = async (m: Rpc, id: Id, signal?: AbortSignal): Promise<Reply | null> => {
    const stop = new AbortController();
    const request = { stop, cancellable: m.method !== 'initialize' };
    active.set(id, request);
    const abort = (): void => { stop.abort(); };
    signal?.addEventListener('abort', abort, { once: true });
    const cancelled = Promise.withResolvers<null>();
    const stopped = (): void => { cancelled.resolve(null); };
    stop.signal.addEventListener('abort', stopped, { once: true });
    const served: Served = { ...s, dispatch: (name, input) => stop.signal.aborted ? Promise.resolve(err('MCP request was cancelled')) : s.dispatch(name, input, stop.signal) };
    try {
      const reply = await Promise.race([answer(served, m), cancelled.promise]);
      return stop.signal.aborted ? null : reply;
    } finally {
      signal?.removeEventListener('abort', abort);
      stop.signal.removeEventListener('abort', stopped);
      if (active.get(id) === request) active.delete(id);
    }
  };
  const one = async (m: Rpc, signal?: AbortSignal): Promise<Reply | null> => {
    if (m.id === undefined || m.id === null) {
      notified(m);
      return null;
    }
    if (closed || signal?.aborted === true) return null;
    if (active.has(m.id)) return failed(m.id, RPC.params, 'request ID is already running');
    return run(m, m.id, signal);
  };
  return {
    reply: (parsed, signal) => repliesTo(parsed, (m) => one(m, signal)),
    close: () => {
      closed = true;
      for (const request of active.values()) request.stop.abort();
      active.clear();
    },
  };
};
