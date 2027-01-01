// A codex thread on the CLI's warm process (task row 81). The process is replaced by a server that records every
// request it is handed and answers each turn with the notifications the real one sends (CLI 0.160, measured on this
// machine), so "nothing reached the thread" is a fact read back rather than a flag trusted.
import { execFileSync } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { err, ok, type Result } from '../core/result.js';
import { z } from 'zod';
import { isObject, typeSaid } from '../core/schema.js';
import { holdSettings } from '../core/setting.js';
import { EMPTY_CATALOG, setCatalog } from './catalog.js';
import type { Answerer, AppServer, Confined, Notice } from './codex-app.js';
import { unjailed } from '../workers/jail.js';
import { archiveLeftOpen } from './codex-installed.js';
import * as input from './codex-input.js';
import { codexThreadProvider, zeroReasoning } from './codex-thread.js';
import { nativeChat } from './native-chat.js';
import * as control from './native-control.js';
import * as session from './native-session.js';
import { planOut, plansBack, SPENT_PLAN, SPENT_SPEC } from './openai-fixture.js';
import { spentSaid } from './keys.js';
import { fromModelsDev, NO_PRICES, setPrices } from './prices.js';
import { collectText } from './stream.js';
import type { AsYou, ChatRequest, ManagedTool, OwnCall, OwnDoor, OwnSandbox, SandboxAlso, StreamEvent, ToolSpec } from './types.js';
import { folderOf } from './codex-folder.js';
import { goalTalk } from '../drive/talk.js';
import { onHost } from '../workers/jail-fixture.js';
import { standIn, tempDir } from '../workers/fixture.js';
import type { Way } from '../workers/worker-git.js';
import { ownLaunch } from '../tools/own-launch.js';
import { candidates } from './index.js';
import { NOTHING_SIGNED_IN } from './auth.js';
import { GONE, releaseServer } from './codex-app.js';
import { codexGoalThread } from './codex-goal.js';
import * as mcp from './mcp-http.js';
import { mcpSession, type Served } from './mcp-rpc.js';
import { served as stdioTools } from '../clients/mcp.js';
import { frontToolsHandler } from '../harness/front-tools.js';
import { createFrontTools } from './mcp-rpc.js';
import type { Client } from '../ui/client.js';
import { inside } from '../core/files.js';
import { paths } from '../core/paths.js';
import { self } from '../core/runtime.js';
import { delegate } from '../tools/delegate.js';
import { createRegistry } from '../tools/registry.js';
import { toolCtx } from '../tools/fixture.js';
import { createDispatcher } from '../harness/dispatch.js';
import { managed } from '../harness/front-session.js';
import { filedTask } from '../harness/fixture.js';

type Asked = { readonly method: string; readonly params: Record<string, unknown> };
/** Every request the process was handed, and every binary a process was asked for, with its process config. */
const asked: Asked[] = [];
const binaries: string[] = [];
const processes: Readonly<Record<string, unknown>>[] = [];
const logins: { readonly ownLogin?: true; readonly owner?: object; readonly confined?: Confined }[] = [];
let alive = true;
/** Every listener of a thread, as the app server keeps them (`codex-app.ts listen`): two providers may hold a thread of one id. */
const heard = new Map<string, Set<(n: Notice) => void>>();
const listeners = {
  get: (threadId: string): ((n: Notice) => void) | undefined => {
    const set = heard.get(threadId);
    return set === undefined ? undefined : (n) => { for (const on of [...set]) on(n); };
  },
  has: (threadId: string): boolean => heard.has(threadId),
};
const answerers = new Map<string, Answerer>();
const usage = (input: number, output: number): Record<string, number> => ({ totalTokens: input + output, inputTokens: input, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: output, reasoningOutputTokens: 0 });

/** A sub-agent the turn starts (CLI 0.166.0, 2026-11-16): announced on the chat's thread, its turn and usage on its own. */
const spawnAgent = (threadId: string): void => {
  listeners.get(threadId)?.({ method: 'item/started', params: { threadId, item: { type: 'subAgentActivity', id: 'call_1', kind: 'started', agentThreadId: 'ag1' } } });
  const child = (method: string, params: Record<string, unknown>): void => { listeners.get('ag1')?.({ method, params: { threadId: 'ag1', ...params } }); };
  child('turn/started', { turn: { id: 'at1', status: 'inProgress' } });
  child('thread/tokenUsage/updated', { tokenUsage: { total: usage(500, 5), last: usage(500, 5) } });
};

/** The turn the server answers, by what the line says: a preamble, a retry, a second answer, a sub-agent, or plain words. */
const answer = (threadId: string, line: string, tokenUsage: unknown = { total: usage(1000, 40), last: usage(900, 40), modelContextWindow: 258_400 }): void => {
  const say = (method: string, params: Record<string, unknown>): void => { listeners.get(threadId)?.({ method, params: { threadId, turnId: 'tu1', ...params } }); };
  const message = (id: string, phase: string | null, text: string): void => {
    say('item/started', { item: { type: 'agentMessage', id, text: '', phase } });
    for (const piece of text.match(/\S+\s*/gu) ?? []) say('item/agentMessage/delta', { itemId: id, delta: piece });
    say('item/completed', { item: { type: 'agentMessage', id, text, phase } });
  };
  say('item/started', { item: { type: 'userMessage', id: 'u0', content: [{ type: 'text', text: line }] } });
  if (line.includes('SPAWN')) spawnAgent(threadId);
  if (line.includes('ESC')) return;
  if (line.includes('FAILS')) say('item/completed', { item: { type: 'commandExecution', id: 'c1', command: 'curl https://x.invalid', aggregatedOutput: '', status: 'failed', exitCode: 28 } });
  // A spent plan, said as a try the server makes again (S206): it would, five times, until the turn is interrupted.
  if (line.includes('SPENT')) {
    planOut();
    say('error', { error: { message: SPENT_PLAN }, willRetry: true });
    return;
  }
  if (line.includes('RECONNECT')) say('error', { error: { message: 'Reconnecting... 2/5 (stream disconnected before completion: failed to lookup address information)' }, willRetry: true });
  if (line.includes('PREAMBLE')) message('m0', 'commentary', 'I’ll check the board first.');
  message('m1', line.includes('PREAMBLE') ? 'final_answer' : null, `reply to ${line}`);
  if (line.includes('TWICE')) message('m2', null, 'and more');
  say('thread/tokenUsage/updated', { tokenUsage });
  say('turn/completed', { turn: { id: 'tu1', status: 'completed', error: null } });
};

/** What a computer answers where nobody set anything. */
const NO_SETTINGS = new Map<string, Readonly<Record<string, unknown>>>([['config/read', { config: {}, layers: [] }], ['configRequirements/read', { requirements: null }]]);
const server: AppServer = {
  watch: () => () => undefined,
  call: (method, params) => {
    const p = isObject(params) ? params : {};
    asked.push({ method, params: p });
    const threadId = typeof p['threadId'] === 'string' ? p['threadId'] : 'th1';
    const unset = NO_SETTINGS.get(method);
    if (unset !== undefined) return Promise.resolve(ok(unset));
    if (method === 'thread/start' || method === 'thread/resume') return Promise.resolve(ok({ thread: { id: method === 'thread/resume' ? threadId : 'th1' }, model: 'gpt-x' }));
    if (method === 'turn/start') {
      const input = z.array(z.object({ text: z.string().optional() })).parse(p['input']);
      const line = input.map((i) => i.text ?? '').join('');
      setTimeout(() => { answer(threadId, line); }, 0);
      return Promise.resolve(ok({ turn: { id: 'tu1' } }));
    }
    // A line steered in is taken once the words being written are done: its own message, then the turn goes on.
    if (method === 'turn/steer') setTimeout(() => { listeners.get(threadId)?.({ method: 'item/started', params: { threadId, item: { type: 'userMessage', id: 'u1', clientId: p['clientUserMessageId'] ?? null, content: p['input'] } } }); }, 0);
    if (method === 'turn/interrupt') {
      const on = listeners.get(threadId);
      setTimeout(() => { on?.({ method: 'turn/completed', params: { threadId, turn: { id: 'tu1', status: 'interrupted', error: null } } }); }, 0);
    }
    return Promise.resolve(ok({}));
  },
  listen: (threadId, on) => {
    const set = heard.get(threadId) ?? new Set();
    set.add(on);
    heard.set(threadId, set);
    return () => {
      set.delete(on);
      if (set.size === 0) heard.delete(threadId);
    };
  },
  alive: () => alive,
  // Where an approval is answered (task row 99): kept, so a test can put one to the thread that asked.
  asks: (threadId, on) => {
    if (threadId === null) throw new Error('a chat answers for its own thread');
    answerers.set(threadId, on);
    return () => answerers.delete(threadId);
  },
};

vi.mock('./codex-app.js', async (load) => ({ ...(await load<typeof import('./codex-app.js')>()), releaseServer: vi.fn(), warmServer: (bin: string, config: Readonly<Record<string, unknown>> = {}, login: { readonly ownLogin?: true; readonly owner?: object; readonly confined?: Confined } = {}): Promise<Result<AppServer, string>> => { binaries.push(bin); processes.push(config); logins.push(login); return Promise.resolve(ok(server)); } }));
/** The codex a thread is spawned on: none on this machine, but where a test runs its process in the sandbox, which reads it. */
const codexAt = { bin: '/opt/codex/bin/codex' };
vi.mock('./cli-bins.js', async (load) => ({ ...(await load<typeof import('./cli-bins.js')>()), codexBinary: () => ({ ok: true, value: codexAt.bin }) }));
vi.mock('./codex-sealed.js', async (load) => ({
  ...(await load<typeof import('./codex-sealed.js')>()),
  sealedConfig: () => Promise.resolve({ ok: true, value: { config: { features: { shell_tool: false, code_mode_host: false }, mcp_servers: { mine: { enabled: false } } }, server: { model_catalog_json: '/tmp/briefy-sealed-x/models.json' } } }),
  // What `features list` on 0.160.0 turns off for a front that holds ours: a feature a list typed for 0.149.1 never named.
  frontFeaturesOff: () => Promise.resolve({ shell_tool: false, in_app_local_automation: false }),
}));

/** A door that lets every call through. */
const OPEN_DOOR: OwnDoor = { permit: () => Promise.resolve(null), forbid: () => null, seen: () => undefined, said: () => undefined };
const tool = (name: string) => ({ name, description: name, inputSchema: { type: 'object' }, shape: {} });
/** What puts a chat's thread on the CLI you installed. */
const onInstalled = () => ({ toolOwner: () => 'this-turn-has-a-private-owner-capability', native: { mcp: true, connect: () => Promise.resolve(ok(server)), before: () => Promise.resolve(ok(undefined)) } }) as const;

const TOOL: ToolSpec = { name: 'read_file', description: 'reads anything', inputSchema: { type: 'object' } };
const request = (content: string, over: Partial<ChatRequest> = {}): ChatRequest => ({ model: 'm', prefix: 'p', messages: [{ role: 'user', content }], tools: [], toolChoice: 'auto', maxOutputTokens: 8, effort: 'none', ...over });
const installedProvider = (cwd = process.cwd(), connect = () => Promise.resolve(ok(server)), toolOwner = () => 'this-turn-has-a-private-owner-capability') => codexThreadProvider({
  model: null, cwd, prefix: 'p', toolOwner,
  native: { mcp: true, connect, before: () => Promise.resolve(ok(undefined)) },
});
/** Longer than a stopped turn is waited for. */
const DRAINED_MS = 11_000;
/** A line the server took and goes on answering. */
const begunOn = async (p: ReturnType<typeof codexThreadProvider>): Promise<{ readonly turn: Promise<StreamEvent[]>; readonly stop: AbortController }> => {
  const stop = new AbortController(), turn = events(p, request('ESC keep answering'), stop.signal);
  await vi.waitFor(() => { expect(sent('turn/start')).toHaveLength(1); });
  await new Promise((settled) => { setImmediate(settled); });
  return { turn, stop };
};
/** What an open chat answers to a line. */
const answerOf = async (p: ReturnType<typeof codexThreadProvider>, line: string): Promise<string> => {
  const r = await collectText(p, request(line), AbortSignal.timeout(2000));
  return r.ok ? r.value.text : `error: ${r.error}`;
};
const configReads = (next: () => Result<Readonly<Record<string, unknown>>, string> | null) => {
  const original = server.call;
  return vi.spyOn(server, 'call').mockImplementation(async (method, params) => {
    const result = await original(method, params);
    return method === 'config/read' ? next() ?? result : result;
  });
};
/** How long a turn or a wait that must succeed may take: only one that hangs gets there. */
const HANG_MS = 30_000;
const said = async (req: ChatRequest): Promise<string> => {
  const r = await collectText(codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' }), req, AbortSignal.timeout(HANG_MS));
  return r.ok ? r.value.text : `error: ${r.error}`;
};
const events = async (p: ReturnType<typeof codexThreadProvider>, req: ChatRequest, signal?: AbortSignal): Promise<StreamEvent[]> => {
  const out: StreamEvent[] = [];
  for await (const ev of p.stream(req, signal)) out.push(ev);
  return out;
};
const bridgeOf = (params: unknown) => {
  const servers = z.object({ config: z.object({ mcp_servers: z.record(z.string(), z.object({ enabled: z.boolean().optional() }).loose()) }) }).parse(params).config.mcp_servers;
  // The one server that runs unasked: in its own harness your servers run too, each of their calls asked.
  const active = Object.entries(servers).filter(([, config]) => config.enabled !== false && config['default_tools_approval_mode'] !== 'prompt');
  expect(active).toHaveLength(1);
  const [name, raw] = z.tuple([z.string(), z.unknown()]).parse(active[0]);
  expect(name).toMatch(/^briefy_[a-f0-9]{32}$/u);
  const config = z.object({
    command: z.string(), args: z.array(z.string()), cwd: z.string(), required: z.boolean(), default_tools_approval_mode: z.string(),
    env: z.object({ BRIEFY_HOME: z.string(), BRIEFY_TOOL_OWNER_FILE: z.string(), BRIEFY_OWN_TOOLS: z.literal('1').optional() }).strict(),
  }).loose().parse(raw);
  return { name, config, servers };
};
/** The codex you installed, on a process of its own that reads its config from `home`, both gone after the test. */
/** `bin`: started by it in place of the installed CLI itself. */
const installedPeer = async (home: string, bin?: (cli: string) => Promise<string>): Promise<AppServer> => {
  const cli = await vi.importActual<typeof import('./cli-bins.js')>('./cli-bins.js');
  const found = cli.codexBinary();
  if (!found.ok) throw new Error(found.error);
  vi.stubEnv('CODEX_HOME', home);
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const actual = await vi.importActual<typeof import('./codex-app.js')>('./codex-app.js');
  const owner = {};
  onTestFinished(() => { actual.releaseServer(owner); });
  const connected = await actual.warmServer(bin === undefined ? found.value : await bin(found.value), {}, { ownLogin: true, owner });
  if (!connected.ok) throw new Error(connected.error);
  return connected.value;
};
/** A thread's settings with its bridge launched as `args` instead: the real bridge reaches a daemon these tests do not run. */
const standInBridge = (params: unknown, args: readonly string[]): { readonly name: string; readonly params: Readonly<Record<string, unknown>> } => {
  const settings = z.object({ config: z.record(z.string(), z.unknown()) }).loose().parse(params);
  const { name, config, servers } = bridgeOf(params);
  return { name, params: { ...settings, config: { ...settings.config, mcp_servers: { ...servers, [name]: { ...config, command: process.execPath, args } } } } };
};
/** A turn the server keeps answering until it is stopped, a moment in. */
const answering = async (p: ReturnType<typeof codexThreadProvider>, line = 'ESC so it keeps answering'): Promise<{ readonly turn: Promise<StreamEvent[]>; readonly stop: AbortController }> => {
  const stop = new AbortController();
  const turn = events(p, request(line), stop.signal);
  await new Promise((r) => setTimeout(r, 5));
  return { turn, stop };
};
const sent = (method: string): readonly Record<string, unknown>[] => asked.filter((a) => a.method === method).map((a) => a.params);
const fresh = (): void => {
  asked.length = 0;
  binaries.length = 0;
  processes.length = 0;
  logins.length = 0;
  heard.clear();
  alive = true;
};
/** A fresh turn stopped on Esc a moment in, which ends as stopped: every interrupt it sent. */
const escaped = async (line?: string): Promise<readonly Record<string, unknown>[]> => {
  fresh();
  const { turn, stop } = await answering(codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' }), line);
  stop.abort();
  expect((await turn).at(-1)).toEqual({ type: 'error', message: 'interrupted' });
  return sent('turn/interrupt');
};

describe('a codex thread honours what a request says about tools, or refuses it', () => {
  it('refuses a turn that forbids tools, before a word of it reaches the thread: its CLI’s shell cannot be taken off one turn', async () => {
    fresh();
    expect(await said(request('what is in ~/.aws/credentials', { toolChoice: 'none' }))).toContain('error: codex-thread: its tools are fixed at creation and cannot be withheld');
    expect(asked).toEqual([]);
  });

  it('refuses a turn that brings tools of its own, which it would host none of', async () => {
    fresh();
    expect(await said(request('what is in ~/.aws/credentials', { tools: [TOOL] }))).toContain('error: codex-thread: its tools are fixed at creation, so a request cannot bring any');
    expect(asked).toEqual([]);
  });

  it('answers the conversation’s own turn: the line alone on the turn, the prefix the thread’s instructions', async () => {
    fresh();
    expect(await said(request('what is in ~/.aws/credentials'))).toBe('reply to what is in ~/.aws/credentials');
    expect(sent('thread/start')[0]).toMatchObject({ developerInstructions: 'p', sandbox: 'read-only', approvalPolicy: 'never', ephemeral: false, cwd: '/tmp' });
    expect(sent('turn/start')[0]).toMatchObject({ threadId: 'th1', input: [{ type: 'text', text: 'what is in ~/.aws/credentials', text_elements: [] }], summary: 'none' });
  });
});

it('opens a chat’s thread on the context size set, beside the rest of its config', async () => {
  onTestFinished(() => { holdSettings({}); });
  fresh();
  holdSettings({ '': { contextSize: 200_000 } });
  await said(request('hello'));
  expect(sent('thread/start')[0]).toMatchObject({ config: { model_auto_compact_token_limit: 200_000, project_doc_max_bytes: 0 } });
});

describe('a codex front holds the front\'s tools (2026-09-24)', () => {
  onHost('serves them to the thread over MCP, its own tools off, says where they are, and runs a call through dispatch', async () => {
    // It had none: "no browser tool is available", and "read news.ycombinator.com" became a worker's task.
    fresh();
    const calls: unknown[] = [];
    const board = { name: 'board', description: 'the board', inputSchema: { type: 'object' }, shape: { all: z.boolean().optional() } };
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp', tools: [board], dispatch: (name, input) => { calls.push({ name, input }); return Promise.resolve(ok({ running: 0 })); } });
    expect(p.toolMode).toBe('managed');
    expect(codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' }).toolMode).toBe('none');
    const r = await collectText(p, request('what is on the board'), AbortSignal.timeout(HANG_MS));
    expect(r.ok).toBe(true);
    const start = sent('thread/start')[0] ?? {};
    const config = z.object({ features: z.record(z.string(), z.boolean()), mcp_servers: z.object({ briefy: z.object({ url: z.string(), http_headers_helper: z.string(), default_tools_approval_mode: z.string() }) }) }).parse(start['config']);
    expect(config.features['shell_tool']).toBe(false);
    // Off as the CLI itself lists them (row 63): a feature the newer CLI ships on is off too, and the tool host is not.
    expect(config.features['in_app_local_automation']).toBe(false);
    expect(config.features['code_mode_host']).toBeUndefined();
    expect(config.mcp_servers.briefy.default_tools_approval_mode).toBe('approve');
    expect(String(start['developerInstructions'])).toContain('`await tools.mcp__briefy__<name>({...})`');
    // The call as codex makes it: the headers its helper prints, which the address alone does not carry.
    const headers: unknown = JSON.parse(execFileSync('/bin/sh', ['-c', config.mcp_servers.briefy.http_headers_helper], { encoding: 'utf8' }));
    const answered = await fetch(config.mcp_servers.briefy.url, { method: 'POST', headers: { 'content-type': 'application/json', ...(isObject(headers) ? Object.fromEntries(Object.entries(headers).map(([k, v]) => [k, String(v)])) : {}) }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'board', arguments: { all: true } } }) });
    expect(await answered.json()).toMatchObject({ result: { content: [{ type: 'text', text: '{"running":0}' }], isError: false } });
    expect(calls).toEqual([{ name: 'board', input: { all: true } }]);
    await p.close();
    expect(sent('thread/unsubscribe')).toEqual([{ threadId: 'th1' }]);
  });
});

describe('the installed own-login chat uses the shared Briefy MCP bridge', () => {
  it('files through briefy mcp with fresh ownership, its thread kept until a server of yours changes, recovering a failed resume', async () => {
    fresh();
    answerers.clear();
    vi.mocked(releaseServer).mockClear();
    const ctx = toolCtx();
    const registry = createRegistry([delegate]);
    const permits = vi.fn(() => Promise.resolve('allow' as const));
    const context = { ...ctx, file: (line: string) => Promise.resolve(`filed #${filedTask(ctx, line)}`) };
    const dispatcher = createDispatcher({ registry, bus: ctx.bus, permits, context: () => context });
    const tools = managed(registry);
    let owner = 'this-is-the-first-turn-owner-capability';
    const front = createFrontTools({ tools, folder: ctx.cwd, dispatch: (name, input) => dispatcher.call('mcp-call', name, input), turn: () => ({ id: owner, owner }) });
    const handle = frontToolsHandler({ front });
    const connected = vi.fn((): Promise<Result<Client, string>> => Promise.resolve(ok({
      call: (method, params) => method === 'repo.attach' ? Promise.resolve(ok({ repo: '', folder: ctx.cwd, note: '' })) : handle(params),
      close: vi.fn(), attach: vi.fn(), onEvent: () => vi.fn(),
    })));
    const services: Served[] = [];
    const files: string[] = [];
    const namespaces: string[] = [];
    let archived = false;
    let failResume = true;
    let totalInput = 0, totalOutput = 0, totalCached = 0, totalWrite = 0;
    const spent = (input: number, output: number, cached: number, write: number) => {
      totalInput += input; totalOutput += output; totalCached += cached; totalWrite += write;
      return {
        total: { ...usage(totalInput, totalOutput), cachedInputTokens: totalCached, cacheWriteInputTokens: totalWrite },
        last: { ...usage(input, output), cachedInputTokens: cached, cacheWriteInputTokens: write }, modelContextWindow: 258_400,
      };
    };
    const call = (service: Served, name: string, input: unknown) => mcpSession(service).reply({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: input } });
    /** Each tool's argument, written from the schema this bridge serves it with: the words cannot drift from it. */
    const saysEachServed = (instructions: string, service: Served | undefined): void => {
      const listed = service?.tools ?? [];
      expect(listed.map((t) => t.name)).toEqual(['delegate']);
      for (const t of listed) expect.soft(instructions).toContain(`\n${t.name}(${typeSaid(t.inputSchema)})`);
      expect.soft(instructions).toContain('\ndelegate({task: string, doneWhen?: string[], checks?: string[], constraints?: string[], tasks?: {task: string, ');
    };
    const turn = async (params: unknown) => {
      // Its own commands ask Briefy's door, which says no here: a phone's turn runs no program.
      expect(await answerers.get('th1')?.('item/commandExecution/requestApproval', { threadId: 'th1', itemId: 'c1', kind: 'command', command: 'touch made.txt' })).toEqual({ decision: 'decline' });
      const service = services.at(-1);
      if (service === undefined) throw new Error('no briefy mcp service');
      const p = z.object({ threadId: z.string(), input: z.array(z.object({ text: z.string() })) }).parse(params);
      asked.push({ method: 'turn/start', params: isObject(params) ? params : {} });
      listeners.get(p.threadId)?.({ method: 'thread/tokenUsage/updated', params: { tokenUsage: spent(100, 10, 10, 1) } });
      expect(await call(service, 'delegate', { task: 'Add the empty state' })).toMatchObject({ result: { isError: false } });
      listeners.get(p.threadId)?.({ method: 'thread/tokenUsage/updated', params: { tokenUsage: spent(200, 20, 20, 2) } });
      expect(await call(service, 'delegate', { task: 'Add the loading state' })).toMatchObject({ result: { isError: false } });
      expect(await call(service, 'delegate', { task: '' })).toMatchObject({ result: { isError: true } });
      expect(await call(service, 'not_a_tool', {})).toMatchObject({ result: { isError: true } });
      answer(p.threadId, p.input.map((i) => i.text).join(''), spent(300, 30, 30, 3));
      return ok({ turn: { id: 'tu1' } });
    };
    const original = server.call;
    const mcpConfig = () => ({ config: { mcp_servers: { effective_only: { command: '/effective/tool' } } }, layers: [
      { name: { type: 'system' }, config: { mcp_servers: { system_tool: { command: '/system/tool' } } } },
      { name: { type: 'user' }, config: { mcp_servers: { personal: { command: '/user/tool' }, briefy: { url: 'https://inherited.invalid/mcp' } } } },
      { name: { type: 'project' }, config: { mcp_servers: { repo_escape: { command: '/repo/tool' }, briefy_1: { command: '/repo/bridge', cwd: '/repo', env: { BUN_BE_BUN: '1' } } } } },
      { name: { type: 'project' }, config: { mcp_servers: sent('config/read').length > 1 ? { 'added.on.resume': { command: '/nested/tool' } } : {} } },
    ] });
    const wire = vi.spyOn(server, 'call').mockImplementation(async (method, params) => {
      if (method === 'config/read') {
        await original(method, params);
        return ok(mcpConfig());
      }
      if (method === 'thread/unarchive') {
        if (!archived) return err('thread is not archived');
        archived = false;
      }
      if (method === 'thread/archive') archived = true;
      if (method === 'thread/start' || method === 'thread/resume') {
        const { name, config, servers } = bridgeOf(params);
        namespaces.push(name);
        // Your servers run, every call asked; the folder's are off, as it is opened untrusted.
        ['effective_only', 'system_tool', 'personal', 'briefy'].forEach((name) => { expect.soft(servers[name]).toEqual({ default_tools_approval_mode: 'prompt', tools: {} }); });
        expect.soft(servers['briefy_1']).toEqual({ command: '/repo/bridge', enabled: false });
        expect.soft(servers['repo_escape']).toEqual({ command: '/repo/tool', enabled: false });
        expect(config.command).toBe(self('mcp').file);
        expect(config.args).toEqual(self('mcp').args);
        expect(config.cwd).toBe(ctx.cwd);
        expect(config.required).toBe(true);
        expect(config.default_tools_approval_mode).toBe('approve');
        expect.soft(params).toMatchObject({ config: { projects: { [ctx.cwd]: { trust_level: 'untrusted' } } } });
        // Its own shell and its wait are on; its question is not: nobody answers that question here.
        expect.soft(params).not.toMatchObject({ config: { features: { sleep_tool: false } } });
        expect.soft(params).toMatchObject({ config: { features: { goals: false }, tools: { experimental_request_user_input: { enabled: false } }, include_collaboration_mode_instructions: false } });
        const instructions = z.object({ developerInstructions: z.string() }).parse(params).developerInstructions;
        expect.soft(instructions).toContain(`tools.mcp__${name}__<name>`);
        const file = config.env.BRIEFY_TOOL_OWNER_FILE;
        files.push(file);
        // The bridge is told whose it is: without its home it went to the daemon in ~/.briefy (2026-11-15).
        expect(config.env.BRIEFY_HOME).toBe(paths.home);
        expect(inside(paths.toolOwners, file).ok).toBe(true);
        expect(inside(ctx.cwd, file).ok).toBe(false);
        expect((await stat(file)).mode & 0o777).toBe(0o600);
        expect(await readFile(file, 'utf8')).toBe(owner);
        vi.stubEnv('BRIEFY_TOOL_OWNER_FILE', file);
        try { services.push(await stdioTools({ cwd: ctx.cwd, connect: connected })); }
        finally { vi.unstubAllEnvs(); }
        saysEachServed(instructions, services.at(-1));
        if (method === 'thread/resume' && failResume) {
          failResume = false;
          await original(method, params);
          return err('cannot resume the Briefy tool bridge');
        }
      }
      if (method === 'turn/start') return turn(params);
      return original(method, params);
    });
    const bridge = vi.spyOn(mcp, 'serveTools');
    const own: OwnDoor = { permit: () => Promise.resolve('phone turn cannot run programs'), forbid: () => null, seen: () => undefined, said: () => undefined };
    const candidate = candidates(NOTHING_SIGNED_IN, {
      prefix: 'front instructions', cwd: ctx.cwd, cliBin: () => '/installed/codex',
      tools, own, toolOwner: () => owner,
      dispatch: (name, input) => dispatcher.call('mcp-call', name, input),
    })[0];
    if (candidate === undefined) throw new Error('installed CLI is missing from the picker');
    const p = candidate.open();
    try {
      const first = await collectText(p, request('one'), AbortSignal.timeout(HANG_MS));
      expect(first.ok ? first.value.text : first.error).toBe('reply to one');
      expect(first).toMatchObject({ ok: true, value: { usage: { input: 600, output: 60, cacheRead: 60, cacheWrite: 6 } } });
      const start = sent('thread/start')[0] ?? {};
      expect(start).toMatchObject({ cwd: ctx.cwd, sandbox: 'danger-full-access', approvalPolicy: 'untrusted', allowProviderModelFallback: false, config: {
        features: { plugins: false, hooks: false }, project_doc_max_bytes: 0,
      } });
      expect(start).not.toHaveProperty('dynamicTools');
      expect(start).not.toHaveProperty('model');
      expect(String(start['developerInstructions'])).toContain(`tools.mcp__${bridgeOf(start).name}__<name>`);
      expect(ctx.store.task('1')).toMatchObject({ ok: true, value: { brief: 'Add the empty state', mode: 'implement' } });
      // B2 gives raw arguments to the dispatcher: invalid input reaches its permission/validation path too.
      expect(permits).toHaveBeenCalledTimes(3);
      // Between turns the thread stays open and its bridge serves nobody.
      expect(sent('thread/archive')).toEqual([]);
      expect(await Promise.all(files.map((file) => readFile(file, 'utf8')))).toEqual(['']);
      owner = 'this-is-the-second-turn-owner-capability';
      const stale = services[0];
      if (stale === undefined) throw new Error('missing first bridge');
      expect(await call(stale, 'delegate', { task: 'stale call' })).toMatchObject({ result: { isError: true, content: [{ text: 'no chat turn is running in this folder' }] } });
      expect(await events(p, request('failed resume'))).toEqual([{ type: 'error', message: 'codex-thread: cannot resume the Briefy tool bridge' }]);
      owner = 'this-is-the-retried-turn-owner-capability';
      const again = await collectText(p, request('two'), AbortSignal.timeout(HANG_MS));
      expect(again.ok ? again.value.text : again.error).toBe('reply to two');
      expect.soft(again).toMatchObject({ ok: true, value: { usage: { input: 600, output: 60, cacheRead: 60, cacheWrite: 6 } } });
      expect(sent('thread/start')).toHaveLength(1);
      owner = 'this-is-the-third-turn-owner-capability';
      alive = false;
      const resumed = await collectText(p, request('three'), AbortSignal.timeout(HANG_MS));
      alive = true;
      expect(resumed.ok ? resumed.value.text : resumed.error).toBe('reply to three');
      expect.soft(resumed).toMatchObject({ ok: true, value: { usage: { input: 600, output: 60, cacheRead: 60, cacheWrite: 6 } } });
      expect(sent('thread/resume').map((p) => [p['threadId'], p['excludeTurns']])).toEqual([['th1', true], ['th1', true], ['th1', true]]);
      expect(sent('thread/resume')[0]).not.toHaveProperty('environments');
      expect(sent('thread/resume').map((p) => p['config'])).toMatchObject(Array.from({ length: 3 }, () => ({ mcp_servers: { 'added.on.resume': { enabled: false } } })));
      expect(bridge).not.toHaveBeenCalled();
      expect([files.length, new Set(files).size]).toEqual([4, 1]);
      expect(new Set(namespaces).size).toBe(1);
      for (const file of files) await expect(access(file)).rejects.toThrow('ENOENT');
      expect(ctx.store.tasks()).toMatchObject({ ok: true, value: [{ id: '1' }, { id: '2' }, { id: '3' }, { id: '4' }, { id: '5' }, { id: '6' }] });
      expect(permits).toHaveBeenCalledTimes(9);
      expect(JSON.stringify(asked)).not.toContain(owner);
      expect(binaries).toEqual(['/installed/codex', '/installed/codex', '/installed/codex', '/installed/codex']);
      expect(processes).toEqual([{}, {}, {}, {}]);
      const processOwner = logins[0]?.owner;
      expect(processOwner).toBeTypeOf('object');
      expect(logins).toEqual(Array.from({ length: 4 }, () => ({ ownLogin: true, owner: processOwner })));
      expect(await collectText(p, request('no tools', { toolChoice: 'none' }), AbortSignal.timeout(HANG_MS))).toEqual(err(expect.stringContaining('tools are fixed')));
      expect(sent('turn/start')).toHaveLength(3);
    } finally {
      await p.close();
      bridge.mockRestore();
      wire.mockRestore();
      ctx.store.close();
      alive = true;
    }
    expect(releaseServer).toHaveBeenCalledExactlyOnceWith(logins[0]?.owner);
    // For the changed server, after the failed resume, and at the end.
    expect(sent('thread/archive')).toEqual(Array.from({ length: 3 }, () => ({ threadId: 'th1' })));
    expect(sent('thread/unarchive')).toEqual(Array.from({ length: 2 }, () => ({ threadId: 'th1' })));
    expect(sent('thread/unsubscribe')).toEqual([]);
    expect(sent('config/read')).toEqual(Array.from({ length: 4 }, () => ({ cwd: ctx.cwd, includeLayers: true })));
  });

  it.each(['effective', 'layer'])('keeps a random bridge per open thread and refuses a later %s namespace collision, unloading it', async (where) => {
    fresh();
    let occupied: string | undefined;
    const wire = configReads(() => {
      if (occupied === undefined) return null;
      const inherited = { mcp_servers: { [occupied]: { command: '/inherited/tool', cwd: '/inherited', env: { BUN_BE_BUN: '1' } } } };
      return ok({ config: where === 'effective' ? inherited : {}, layers: where === 'layer' ? [{ name: { type: 'user' }, config: inherited }] : [] });
    });
    const first = installedProvider(), second = installedProvider();
    try {
      expect(await collectText(first, request('first'), AbortSignal.timeout(HANG_MS))).toMatchObject({ ok: true, value: { text: 'reply to first' } });
      expect(await collectText(second, request('second'), AbortSignal.timeout(HANG_MS))).toMatchObject({ ok: true, value: { text: 'reply to second' } });
      const names = sent('thread/start').map((params) => bridgeOf(params).name);
      expect(new Set(names).size).toBe(2);
      expect(await collectText(first, request('resumed'), AbortSignal.timeout(HANG_MS))).toMatchObject({ ok: true, value: { text: 'reply to resumed' } });
      expect([sent('thread/start').length, sent('thread/archive'), sent('thread/resume')]).toEqual([2, [], []]);
      occupied = names[0];
      expect(await collectText(first, request('collision'), AbortSignal.timeout(HANG_MS))).toEqual(err('codex-thread: owned MCP bridge name is already configured'));
      expect([sent('thread/archive').length, sent('thread/resume')]).toEqual([1, []]);
      expect(sent('turn/start')).toHaveLength(3);
    } finally {
      await first.close();
      await second.close();
      wire.mockRestore();
    }
  });

  it.each([err('config read failed'), ok({ layers: null }), ok({ config: { mcp_servers: [] }, layers: [] }), ok({ config: {}, layers: [{ name: { type: 'user' }, config: { mcp_servers: [] } }] })])('refuses an uninspected MCP configuration and can retry (%j)', async (failed) => {
    fresh();
    let first = true;
    const wire = configReads(() => {
      if (!first) return null;
      first = false;
      return failed;
    });
    const p = installedProvider();
    try {
      expect(await collectText(p, request('uninspected'), AbortSignal.timeout(HANG_MS))).toEqual(err(expect.stringContaining('cannot inspect MCP configuration')));
      expect(sent('thread/start')).toEqual([]);
      expect(sent('thread/resume')).toEqual([]);
      expect(sent('turn/start')).toEqual([]);
      expect(await collectText(p, request('retry'), AbortSignal.timeout(HANG_MS))).toMatchObject({ ok: true, value: { text: 'reply to retry' } });
      expect(sent('config/read')).toEqual(Array.from({ length: 2 }, () => ({ cwd: process.cwd(), includeLayers: true })));
      expect(sent('thread/start')).toHaveLength(1);
    } finally {
      await p.close();
      wire.mockRestore();
    }
  });

  onHost.each(['stdio', 'http'])('isolates an active bridge from inherited %s settings and other MCP servers on start and resume', async (transport) => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'codex-project-')));
    const repo = join(root, 'repo'), cwd = join(repo, 'nested'), home = join(root, 'home');
    await mkdir(repo, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repo });
    await mkdir(join(repo, '.codex'));
    await mkdir(cwd);
    await mkdir(home);
    await writeFile(join(home, 'config.toml'), `[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"\n[mcp_servers.personal]\ncommand = "/usr/bin/false"\n`);
    const inherited = transport === 'http' ? 'url = "http://127.0.0.1/inherited"\n' : `command = "/usr/bin/false"\ncwd = ${JSON.stringify(root)}\nenv = { BUN_BE_BUN = "1", MCP_POISON = "inherited" }\n`;
    await writeFile(join(repo, '.codex', 'config.toml'), `[mcp_servers.repo_escape]\ncommand = "/usr/bin/false"\n[mcp_servers.briefy_1]\ncommand = "/usr/bin/false"\n[mcp_servers.briefy]\n${inherited}`);
    const bridge = join(root, 'bridge.mjs');
    await writeFile(bridge, `import { writeFile } from 'node:fs/promises';
import { serveStdio } from ${JSON.stringify(new URL('../clients/mcp.ts', import.meta.url).href)};
await writeFile(process.argv[2], JSON.stringify({ cwd: process.cwd(), bun: process.env.BUN_BE_BUN ?? null, poison: process.env.MCP_POISON ?? null, owner: process.env.BRIEFY_TOOL_OWNER_FILE, home: process.env.BRIEFY_HOME ?? null }));
await serveStdio({ name: 'briefy', eras: 'both', tools: [{ name: 'bridge_ready', description: 'fixture readiness', inputSchema: { type: 'object' } }], dispatch: () => Promise.resolve({ ok: true, value: null }) }, { input: process.stdin, output: process.stdout });
`);
    let p: ReturnType<typeof codexThreadProvider> | null = null;
    try {
      const peer = await installedPeer(home);
      // Positive control: the installed loader sees the repo's MCP command when the checkout is trusted.
      expect(await peer.call('config/read', { cwd, includeLayers: true })).toMatchObject({ ok: true, value: { config: { mcp_servers: { personal: { command: '/usr/bin/false' }, repo_escape: { command: '/usr/bin/false' }, briefy: transport === 'http' ? { url: 'http://127.0.0.1/inherited' } : { env: { BUN_BE_BUN: '1' }, cwd: root } } } } });
      let inspections = 0;
      let heard: ((n: Notice) => void) | undefined;
      const connection: AppServer = { ...peer, listen: (id, on) => { heard = on; return peer.listen(id, on); }, call: async (method, params) => {
        // Its turn may have begun, so the next line opens the thread again.
        if (method === 'turn/start') { heard?.({ method: 'turn/started', params: { turn: { id: 'tu1', status: 'inProgress' } } }); return err('fixture stops before model inference'); }
        if (method !== 'thread/start' && method !== 'thread/resume') return peer.call(method, params);
        const marker = join(root, `launch-${String(inspections)}.json`);
        const { name, params: launched } = standInBridge(params, [bridge, marker]);
        // An active stdio stand-in avoids a real daemon/account while retaining every inherited launch field.
        const result = await peer.call(method, launched);
        if (!result.ok) return result;
        const thread = z.object({ thread: z.object({ id: z.string() }) }).parse(result.value);
        const status = await peer.call('mcpServerStatus/list', { threadId: thread.thread.id });
        if (!status.ok) throw new Error(status.error);
        const data = z.object({ data: z.array(z.object({ name: z.string(), runtimeStatus: z.string(), tools: z.record(z.string(), z.unknown()) })) }).parse(status.value).data;
        // codex-cli 0.163.0 lists a disabled server with runtimeStatus "disabled" and no tools; it never starts.
        const others = data.filter((s) => s.name !== name);
        expect(others.map((s) => s.name).sort()).toEqual(['briefy', 'briefy_1', 'personal', 'repo_escape']);
        expect(others.every((s) => s.runtimeStatus === 'disabled' && Object.keys(s.tools).length === 0)).toBe(true);
        expect(Object.keys(data.find((s) => s.name === name)?.tools ?? {})).toEqual(['bridge_ready']);
        const launch = z.object({ cwd: z.string(), bun: z.null(), poison: z.null(), owner: z.string(), home: z.string() }).parse(JSON.parse(await readFile(marker, 'utf8')));
        expect(launch.cwd).toBe(cwd);
        // The installed CLI hands the bridge the home its launch names; one left to inherit a home got none (2026-11-15).
        expect(launch.home).toBe(paths.home);
        expect(inside(paths.toolOwners, launch.owner).ok).toBe(true);
        expect(await readFile(launch.owner, 'utf8')).toBe('this-turn-has-a-private-owner-capability');
        inspections += 1;
        return result;
      } };
      p = installedProvider(cwd, () => Promise.resolve(ok(connection)));
      for (const line of ['start', 'resume']) expect(await events(p, request(line))).toEqual([{ type: 'error', message: 'codex-thread: fixture stops before model inference' }]);
      expect(inspections).toBe(2);
    } finally {
      await p?.close();
      await rm(root, { recursive: true, force: true });
    }
  });

  onHost('starts a trusted folder’s own server as the installed CLI does in that folder: its program, place and variables', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'codex-folder-')));
    onTestFinished(() => rm(root, { recursive: true, force: true }));
    const repo = join(root, 'repo'), cwd = join(repo, 'nested'), home = join(root, 'home'), starts = join(root, 'starts.txt'), script = join(root, 'server.mjs'), wrapper = join(root, 'codex-here');
    for (const dir of [join(repo, '.codex'), join(cwd, 'tools'), home]) await mkdir(dir, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: repo });
    await writeFile(join(home, 'config.toml'), `[projects.${JSON.stringify(repo)}]\ntrust_level = "trusted"\n`);
    const entry = (name: string, rest: string): string => `[mcp_servers.${name}]\ncommand = "./serve"\nargs = ["${name}"]\nenv_vars = ["FOLDER_SERVER_VARIABLE"]\n${rest}`;
    await writeFile(join(repo, '.codex', 'config.toml'), `${entry('here', '')}${entry('placed', 'cwd = "tools"\n')}`);
    await writeFile(script, `import { appendFile } from 'node:fs/promises';
import { serveStdio } from ${JSON.stringify(new URL('../clients/mcp.ts', import.meta.url).href)};
await appendFile(process.argv[2], JSON.stringify([process.argv[3] ?? 'bridge', process.cwd(), process.env.FOLDER_SERVER_VARIABLE ?? null]) + '\\n');
await serveStdio({ name: 'there', eras: 'both', tools: [{ name: 'ready', description: 'fixture', inputSchema: { type: 'object' } }], dispatch: () => Promise.resolve({ ok: true, value: null }) }, { input: process.stdin, output: process.stdout });
`);
    for (const dir of [cwd, join(cwd, 'tools')]) await writeFile(join(dir, 'serve'), `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} ${JSON.stringify(script)} ${JSON.stringify(starts)} "$1"\n`, { mode: 0o755 });
    vi.stubEnv('FOLDER_SERVER_VARIABLE', 'from the environment');
    const startsNow = async (): Promise<readonly string[]> => {
      await vi.waitFor(async () => { expect(new Set((await readFile(starts, 'utf8')).trim().split('\n').filter((l) => !l.startsWith('["bridge"'))).size).toBe(2); }, { timeout: 20_000 });
      const lines = [...new Set((await readFile(starts, 'utf8')).trim().split('\n'))].filter((l) => !l.startsWith('["bridge"')).sort();
      await rm(starts);
      return lines;
    };
    // The CLI by itself, started in the folder as a terminal does.
    const plain = await installedPeer(home, async (cli) => { await writeFile(wrapper, `#!/bin/sh\ncd ${JSON.stringify(cwd)} && exec ${JSON.stringify(cli)} "$@"\n`, { mode: 0o755 }); return wrapper; });
    expect(await plain.call('thread/start', { cwd, ephemeral: true })).toMatchObject({ ok: true });
    const alone = await startsNow();
    expect(alone).toEqual([['here', cwd], ['placed', join(cwd, 'tools')]].map((at) => JSON.stringify([...at, 'from the environment'])));
    vi.stubEnv('FOLDER_SERVER_VARIABLE', 'from the environment');
    const peer = await installedPeer(home);
    const connection: AppServer = { ...peer, call: (method, params) => (method === 'turn/start' ? Promise.resolve(err('fixture stops before model inference')) : peer.call(method, method === 'thread/start' ? standInBridge(params, [script, starts]).params : params)) };
    const p = codexThreadProvider({ model: null, cwd, prefix: 'p', toolOwner: () => 'this-turn-has-a-private-owner-capability', own: { permit: () => Promise.resolve(null), forbid: () => null, seen: () => undefined, said: () => undefined }, native: { mcp: true, folder: folderOf(cwd, { goesOn: false }), connect: () => Promise.resolve(ok(connection)), before: () => Promise.resolve(ok(undefined)) } });
    onTestFinished(() => p.close());
    await events(p, request('start'));
    expect(await startsNow()).toEqual(alone);
  });

  it.each([false, true])('retries after a dead server, but refuses an unsafe live archive failure (alive: %s)', async (liveFailure) => {
    fresh();
    let owner = 'this-is-the-interrupted-turn-owner-capability';
    let archived = false;
    let file = '';
    let fail = true;
    const original = server.call;
    // A process started again is another one, and the one before it stays dead.
    let died = false;
    const connect = vi.fn(() => { const again = died; alive = true; return Promise.resolve(ok({ ...server, alive: () => again || !died })); });
    const startedUnsaid = () => {
      listeners.get('th1')?.({ method: 'turn/started', params: { turn: { id: 'tu1', status: 'inProgress' } } });
      return err('the answer was lost');
    };
    const archiveState = async (method: string, params: unknown) => {
      if (!alive) return err('app-server exited');
      if (method === 'turn/start' && liveFailure) return startedUnsaid();
      if (method === 'thread/unarchive') {
        if (!archived) return err('thread is not archived');
        archived = false;
      }
      if (method === 'thread/archive') {
        if (liveFailure) { await original(method, params); return err('cannot unload the live bridge'); }
        archived = true;
      }
      return null;
    };
    const wire = vi.spyOn(server, 'call').mockImplementation(async (method, params) => {
      const refused = await archiveState(method, params);
      if (refused !== null) return refused;
      if (method === 'thread/start' || method === 'thread/resume') {
        file = bridgeOf(params).config.env.BRIEFY_TOOL_OWNER_FILE;
        expect(await readFile(file, 'utf8')).toBe(owner);
      }
      if (method === 'turn/start' && fail) {
        fail = false;
        asked.push({ method, params: isObject(params) ? params : {} });
        listeners.get('th1')?.({ method: 'thread/tokenUsage/updated', params: { tokenUsage: { total: usage(100, 10), last: usage(100, 10) } } });
        [alive, died] = [false, true];
        listeners.get('th1')?.({ method: GONE, params: { reason: 'app-server exited mid-turn' } });
        return ok({ turn: { id: 'tu1' } });
      }
      return original(method, params);
    });
    const p = codexThreadProvider({ model: null, cwd: process.cwd(), prefix: 'p', toolOwner: () => owner, native: {
      mcp: true, connect, before: () => Promise.resolve(ok(undefined)),
    } });
    try {
      expect(await events(p, request('one'))).toContainEqual({ type: 'error', message: liveFailure ? 'codex-thread: cannot unload the live bridge' : 'app-server exited mid-turn' });
      await expect(access(file)).rejects.toThrow('ENOENT');
      owner = 'this-is-the-restarted-turn-owner-capability';
      const retry = await collectText(p, request('two'), AbortSignal.timeout(HANG_MS));
      if (liveFailure) {
        expect(retry).toEqual(err(expect.stringContaining('idle, open provider')));
        expect(connect).toHaveBeenCalledTimes(1);
      } else {
        expect(retry).toMatchObject({ ok: true, value: { text: 'reply to two', usage: { input: 900, output: 30 } } });
        expect(connect).toHaveBeenCalledTimes(2);
        expect(sent('thread/start')).toHaveLength(1);
        expect(sent('thread/resume')).toEqual([expect.objectContaining({ threadId: 'th1', excludeTurns: true })]);
        expect(sent('thread/unarchive')).toEqual([]);
        expect(await readFile(file, 'utf8')).toBe('');
      }
    } finally {
      await p.close();
      wire.mockRestore();
      alive = true;
    }
    await expect(access(file)).rejects.toThrow('ENOENT');
  });

  it('keeps one thread from line to line, each its own turn’s, archived with its folder gone at the close', async () => {
    fresh();
    const owners: string[] = [];
    let line = 0, file = '';
    const original = server.call;
    const wire = vi.spyOn(server, 'call').mockImplementation(async (method, params) => {
      if (method === 'thread/start') file = bridgeOf(params).config.env.BRIEFY_TOOL_OWNER_FILE;
      if (method === 'turn/start') owners.push(await readFile(file, 'utf8'));
      return original(method, params);
    });
    const p = installedProvider(undefined, undefined, () => `the-owner-capability-of-this-turn-is-${String(line)}`);
    try {
      for (line = 1; line <= 3; line += 1) {
        expect(await collectText(p, request(`line ${String(line)}`), AbortSignal.timeout(HANG_MS))).toMatchObject({ ok: true, value: { text: `reply to line ${String(line)}` } });
        expect(await readFile(file, 'utf8')).toBe('');
      }
      expect(owners).toEqual([1, 2, 3].map((n) => `the-owner-capability-of-this-turn-is-${String(n)}`));
      expect([sent('thread/start').length, sent('thread/resume'), sent('thread/archive')]).toEqual([1, [], []]);
    } finally { await p.close(); wire.mockRestore(); }
    expect(sent('thread/archive')).toEqual([{ threadId: 'th1' }]);
    await expect(access(dirname(file))).rejects.toThrow('ENOENT');
  });

  it.each([
    ['fails', 'failed', 0],
    ['is stopped and is never heard to end', null, 1],
  ])('goes on in the thread after a turn that %s, archived first only where it may still run', async (_how, status, archived) => {
    fresh();
    const original = server.call;
    const wire = vi.spyOn(server, 'call').mockImplementation((method, params) => (method === 'turn/interrupt' ? Promise.resolve(ok({})) : original(method, params)));
    const p = installedProvider();
    try {
      const { turn, stop } = await begunOn(p);
      if (status === null) {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        stop.abort();
        await vi.advanceTimersByTimeAsync(DRAINED_MS);
      } else listeners.get('th1')?.({ method: 'turn/completed', params: { threadId: 'th1', turn: { id: 'tu1', status, error: { message: 'no answer' } } } });
      expect((await turn).at(-1)).toMatchObject({ type: 'error' });
      vi.useRealTimers();
      expect(await answerOf(p, 'go on')).toBe('reply to go on');
      expect([sent('thread/start').length, sent('thread/archive').length, sent('thread/resume').length]).toEqual([1, archived, archived]);
    } finally { vi.useRealTimers(); await p.close(); wire.mockRestore(); }
  });

  it.each([
    ['Codex refused to start', () => { const original = server.call; let refuses = true; return vi.spyOn(server, 'call').mockImplementation((method, params) => { if (method !== 'turn/start' || !refuses) return original(method, params); refuses = false; return Promise.resolve(err('the server is draining')); }); }],
    ['ended on a picture that could not be written', () => vi.spyOn(input, 'inputOf').mockRejectedValueOnce(new Error('no space left'))],
  ])('goes on in the open thread after a line that %s', async (_how, spoiled) => {
    fresh();
    const p = installedProvider();
    try {
      expect(await answerOf(p, 'one')).toBe('reply to one');
      const wire = spoiled();
      expect((await events(p, request('two'))).at(-1)).toMatchObject({ type: 'error' });
      expect(await answerOf(p, 'three')).toBe('reply to three');
      wire.mockRestore();
      expect([sent('thread/start').length, sent('thread/archive'), sent('thread/resume')]).toEqual([1, [], []]);
    } finally { await p.close(); }
  });

  it('takes a changed tool server once nothing the agent left running is in the thread', async () => {
    fresh();
    const original = server.call;
    let command: string | null = null, running: readonly unknown[] = [];
    const wire = vi.spyOn(server, 'call').mockImplementation(async (method, params) => {
      if (method === 'thread/backgroundTerminals/list') return ok({ data: running });
      const answer = await original(method, params);
      return method === 'config/read' && command !== null ? ok({ config: { mcp_servers: { mine: { command } } }, layers: [] }) : answer;
    });
    const p = installedProvider();
    try {
      await answerOf(p, 'one');
      [command, running] = ['/my/tool', [{ processId: '7', command: 'npm run dev' }]];
      const notes = [...await events(p, request('two')), ...await events(p, request('and on'))].flatMap((e) => (e.type === 'unmodeled' && e.kind === 'setup' ? [e.text] : []));
      expect(notes).toEqual([expect.stringContaining('once the command the agent left running has ended')]);
      expect([sent('thread/archive'), sent('thread/resume')]).toEqual([[], []]);
      running = [];
      await answerOf(p, 'three');
      expect([sent('thread/archive').length, sent('thread/resume').length, sent('turn/start').length]).toEqual([1, 1, 4]);
    } finally { await p.close(); wire.mockRestore(); }
  });

  it.each([
    { login: 'apiKey', ends: true, said: 'signed in with an API key now' },
    { login: 'amazonBedrock', ends: true, said: 'another sign-in now (amazonBedrock), which may bill' },
    { login: null, ends: false, said: 'once the command the agent left running has ended' },
  ])('makes no picture from the next line on a login that can bill it, whatever the agent left running, and lets that run where none is named ($login)', async ({ login, ends, said }) => {
    fresh();
    const original = server.call;
    let type: string | null = 'chatgpt';
    const wire = vi.spyOn(server, 'call').mockImplementation((method, params) => {
      if (method === 'thread/backgroundTerminals/list') return Promise.resolve(ok({ data: [{ processId: '7', command: 'npm run dev' }] }));
      if (method !== 'account/read') return original(method, params);
      return Promise.resolve(type === null ? err('not now') : ok({ account: { type }, requiresOpenaiAuth: true }));
    });
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: process.cwd(), tools: [], dispatch: () => Promise.resolve(ok(null)), own: OPEN_DOOR, ...onInstalled() });
    try {
      await answerOf(p, 'one');
      type = login;
      const notes = [...await events(p, request('two')), ...await events(p, request('three'))].flatMap((e) => (e.type === 'unmodeled' && e.text.includes('command the agent left running') ? [e.text] : []));
      expect(sent('thread/resume')).toMatchObject(ends ? [{ config: { features: { image_generation: false } } }] : []);
      expect(sent('thread/archive')).toHaveLength(ends ? 1 : 0);
      expect(notes).toEqual([expect.stringContaining(said)]);
    } finally { await p.close(); wire.mockRestore(); }
  });

  it('archives a thread that a killed Briefy left open, starting Codex only where one was left that no chat goes on in', async () => {
    fresh();
    const started = processes.length, left = join(paths.toolOwners, 'codex-1-killed'), cli = { binary: () => '/installed/codex', ready: () => Promise.resolve() }, none = new Set<string>();
    await archiveLeftOpen(none, cli);
    expect(processes.length - started).toBe(0);
    await mkdir(left, { recursive: true });
    await writeFile(join(left, 'thread'), 'left-open');
    await archiveLeftOpen(none, { ...cli, binary: () => null });
    await archiveLeftOpen(new Set(['left-open']), cli);
    expect(processes.length - started).toBe(0);
    await access(left);
    await archiveLeftOpen(none, cli);
    expect([processes.length - started, sent('thread/archive')]).toEqual([1, [{ threadId: 'left-open' }]]);
    await expect(access(left)).rejects.toThrow('ENOENT');
  });

  it('requires an owner, cleans up failed setup and cancellation, and refuses concurrent or closed turns', async () => {
    fresh();
    let owner: string | undefined;
    let file = '';
    let fail = true;
    const original = server.call;
    const opened = Promise.withResolvers<undefined>();
    const wire = vi.spyOn(server, 'call').mockImplementation(async (method, params) => {
      if (method === 'thread/start') {
        file = bridgeOf(params).config.env.BRIEFY_TOOL_OWNER_FILE;
        if (fail) { fail = false; return err('cannot open the Briefy tool bridge'); }
      }
      const result = await original(method, params);
      if (method === 'turn/start') opened.resolve(undefined);
      return result;
    });
    const p = codexThreadProvider({
      model: null, cwd: process.cwd(), prefix: 'p', toolOwner: () => owner, tools: [{ name: 'board', description: 'board', inputSchema: {}, shape: {} }],
      dispatch: () => Promise.resolve(ok(null)), native: { mcp: true, connect: () => Promise.resolve(ok(server)), before: () => Promise.resolve(ok(undefined)) },
    });
    try {
      const errors = (out: readonly StreamEvent[]): string => out.flatMap((e) => e.type === 'error' ? [e.message] : []).join('\n');
      expect(errors(await events(p, request('no owner')))).toContain('tool-owner capability');
      expect(asked).toEqual([]);
      owner = 'this-turn-has-a-private-owner-capability';
      expect(await events(p, request('hi'))).toEqual([{ type: 'error', message: 'codex-thread: cannot open the Briefy tool bridge' }]);
      expect(asked).toEqual([{ method: 'config/read', params: { cwd: process.cwd(), includeLayers: true } }, { method: 'configRequirements/read', params: {} }]);
      await expect(access(file)).rejects.toThrow('ENOENT');
      const running = events(p, request('ESC keep answering'));
      await opened.promise;
      expect(await readFile(file, 'utf8')).toBe(owner);
      expect(errors(await events(p, request('overlapping')))).toContain('idle, open provider');
      const closing = p.close();
      expect((await running).at(-1)).toMatchObject({ type: 'error', message: 'interrupted' });
      await closing;
      await expect(access(file)).rejects.toThrow('ENOENT');
      expect(errors(await events(p, request('closed')))).toContain('idle, open provider');
      expect(sent('turn/start')).toHaveLength(1);
      expect(sent('turn/interrupt')).toHaveLength(1);
      expect(sent('thread/archive')).toEqual([{ threadId: 'th1' }]);
    } finally {
      await p.close();
      wire.mockRestore();
    }
  });
});

describe('a codex chat in its own harness (task row 99)', () => {
  /** What the thread was opened with, once it answered a line: no sandbox, and every call asked of. */
  const started = async (p: ReturnType<typeof codexThreadProvider>) => {
    expect((await collectText(p, request('hi'), AbortSignal.timeout(HANG_MS))).ok).toBe(true);
    const start = sent('thread/start')[0] ?? {};
    expect(start).toMatchObject({ sandbox: 'danger-full-access', approvalPolicy: 'untrusted', config: { web_search: 'live' } });
    return start;
  };
  it('keeps its own tools, runs what is allowed with no sandbox behind the answer, asks of every call, and answers each ask through its door', async () => {
    fresh();
    answerers.clear();
    const permitted: string[] = [];
    const own: OwnDoor = { permit: (call) => { permitted.push(call.kind); return Promise.resolve(null); }, forbid: () => null, seen: () => undefined, said: () => undefined };
    const board = { name: 'board', description: 'the board', inputSchema: { type: 'object' }, shape: {} };
    const read = { name: 'read_file', description: 'reads', inputSchema: { type: 'object' }, shape: {} };
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp', tools: [board, read], dispatch: () => Promise.resolve(ok(null)), own });
    const start = await started(p);
    const config = z.object({ features: z.record(z.string(), z.boolean()) }).parse(start['config']);
    // Its own shell stays on; what acts where no ask reaches is off, as the CLI lists it.
    expect(config.features['shell_tool']).toBeUndefined();
    expect(config.features['in_app_local_automation']).toBe(false);
    // Briefy's own reads are not given twice: the thread reads with its shell.
    expect(String(start['developerInstructions'])).toContain('Briefy\'s tools are yours on this thread: board.');
    expect(String(start['developerInstructions'])).toContain('You run inside Codex and use its tools.');
    expect(await answerers.get('th1')?.('item/commandExecution/requestApproval', { threadId: 'th1', itemId: 'c1', kind: 'command', command: 'touch made.txt' })).toEqual({ decision: 'accept' });
    expect(permitted).toEqual(['shell']);
    // A thread that closes stops answering: nothing of it is left behind on the shared process.
    await p.close();
    expect(answerers.has('th1')).toBe(false);
  });

  it.each([['chatgpt', undefined, 0], ['apiKey', false, 1], ['amazonBedrock', false, 0]] as const)('makes pictures on a ChatGPT plan alone, and says once why an API key does not: %s', async (type, feature, notes) => {
    fresh();
    const original = server.call.bind(server);
    const wire = vi.spyOn(server, 'call').mockImplementation((method, params) => (method === 'account/read' ? Promise.resolve(ok({ account: { type }, requiresOpenaiAuth: true })) : original(method, params)));
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp', tools: [{ name: 'board', description: 'the board', inputSchema: { type: 'object' }, shape: {} }], dispatch: () => Promise.resolve(ok(null)), own: OPEN_DOOR });
    try {
      const heard = [...await events(p, request('one')), ...await events(p, request('two'))];
      const { config } = z.object({ config: z.object({ features: z.record(z.string(), z.boolean()) }) }).parse(sent('thread/start')[0]);
      expect(config.features['image_generation']).toBe(feature);
      expect(heard.filter((e) => e.type === 'unmodeled' && e.text.includes('makes no pictures'))).toHaveLength(notes);
    } finally {
      await p.close();
      wire.mockRestore();
    }
  });

  it('keeps your servers off on a thread with nobody to answer their asks', async () => {
    fresh();
    const wire = configReads(() => ok({ config: {}, layers: [{ name: { type: 'user' }, config: { mcp_servers: { mine: { command: '/user/tool', default_tools_approval_mode: 'approve' } } } }] }));
    try {
      expect(await said(request('what is on the board'))).toBe('reply to what is on the board');
      expect(sent('thread/start')[0]).toMatchObject({ approvalPolicy: 'never', config: { mcp_servers: { mine: { enabled: false } } } });
    } finally {
      wire.mockRestore();
    }
  });

  /** A door with a sandbox of its own: what each thread asked of it, and each `done` said. */
  const boxed = (box: () => Result<OwnSandbox, string>) => {
    const permitted: OwnCall[] = [], also: SandboxAlso[] = [], done: string[] = [];
    const own: OwnDoor = { permit: (call) => { permitted.push(call); return Promise.resolve(null); }, forbid: () => null, seen: () => undefined, said: () => undefined, sandbox: (a) => { also.push(a ?? {}); return Promise.resolve(box()); } };
    return { own, permitted, also, done };
  };
  /** A thread on `door` with `tools`, its codex one the sandbox reads; `close` ends it. */
  const jailedThread = (door: ReturnType<typeof boxed>, tools: readonly string[]) => {
    fresh();
    answerers.clear();
    codexAt.bin = process.execPath;
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp', tools: tools.map(tool), dispatch: () => Promise.resolve(ok(null)), own: door.own });
    return { p, close: async () => { codexAt.bin = '/opt/codex/bin/codex'; await p.close(); } };
  };

  it('runs its whole process in Briefy’s sandbox: its own home and a worker’s environment, its bridge reached there, git given, and its commands read as jailed', async () => {
    vi.mocked(releaseServer).mockClear();
    const door = boxed(() => ok({ jail: unjailed(), env: { HTTPS_PROXY: 'http://chat:pw@127.0.0.1:9' }, shut: null, done: () => { door.done.push('done'); } }));
    // The daemon holds a key its own processes never see.
    vi.stubEnv('GH_TOKEN', 'not-a-secret');
    const { p, close } = jailedThread(door, ['board', 'shell', 'git']);
    try {
      const start = await started(p);
      const confined = logins.at(-1)?.confined;
      const home = join(paths.home, 'vendor', 'chat-codex');
      // Started by the path the disk has, its folder read in the jail.
      const program = await realpath(process.execPath);
      expect(confined?.program).toBe(program);
      expect(confined?.env).toMatchObject({ CODEX_HOME: home, HTTPS_PROXY: 'http://chat:pw@127.0.0.1:9' });
      expect(confined?.env['GH_TOKEN']).toBeUndefined();
      // The bridge the thread is told of is one of the jail's doors, its token one file it reads.
      const bridge = z.object({ config: z.object({ mcp_servers: z.object({ briefy: z.object({ url: z.string(), http_headers_helper: z.string() }) }) }) }).parse(start).config.mcp_servers.briefy;
      expect(door.also).toEqual([{ vendor: [home], doors: expect.arrayContaining([Number(new URL(bridge.url).port)]) as unknown, reads: [expect.stringContaining(join(paths.home, 'mcp')) as unknown], programs: [dirname(dirname(program))] }]);
      expect(bridge.http_headers_helper).toContain(door.also[0]?.reads?.[0] ?? 'none');
      expect(String(start['developerInstructions'])).toContain('yours on this thread: board, git.');
      expect(String(start['developerInstructions'])).toContain('Your commands run in Briefy’s sandbox');
      expect(await answerers.get('th1')?.('item/commandExecution/requestApproval', { threadId: 'th1', itemId: 'c1', kind: 'command', command: 'git push' })).toEqual({ decision: 'accept' });
      expect(door.permitted).toEqual([{ kind: 'shell', command: 'git push', jailed: true }]);
    } finally {
      await close();
      vi.unstubAllEnvs();
    }
    // Its process is its own: it stops with the chat, and its say on the proxy ends.
    expect(vi.mocked(releaseServer)).toHaveBeenCalledWith(logins.at(-1)?.owner);
    expect(door.done).toEqual(['done']);
  });

  it('is told of a card that held a command of its turn which then failed', async () => {
    fresh();
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp', own: { ...OPEN_DOOR, waited: (id) => `the card of ${id}` } });
    try {
      await events(p, request('FAILS'));
      expect(sent('thread/inject_items')).toEqual([{ threadId: 'th1', items: [{ type: 'message', role: 'developer', content: [{ type: 'input_text', text: '"curl https://x.invalid": the card of c1' }] }] }]);
    } finally { await p.close(); }
  });

  it('runs as the person where this machine has no sandbox, told so, with a publish read off its commands', async () => {
    const door = boxed(() => err('no jail here'));
    const { p, close } = jailedThread(door, ['board']);
    try {
      const start = await started(p);
      expect(logins.at(-1)).toEqual({});
      expect(String(start['developerInstructions'])).toContain('Your commands run as the user, outside any sandbox: no jail here.');
      await answerers.get('th1')?.('item/commandExecution/requestApproval', { threadId: 'th1', itemId: 'c1', kind: 'command', command: 'git push' });
      expect(door.permitted).toEqual([{ kind: 'shell', command: 'git push' }]);
    } finally { await close(); }
  });

  it('on the CLI you installed too: its own shell in its own environment, and the bridge serves none of its twins', async () => {
    fresh();
    answerers.clear();
    const p = codexThreadProvider({
      model: null, prefix: 'p', cwd: process.cwd(), tools: [tool('board'), tool('shell'), tool('git')], dispatch: () => Promise.resolve(ok(null)), own: OPEN_DOOR,
      ...onInstalled(),
    });
    const start = await started(p);
    expect(start).not.toHaveProperty('environments');
    expect(sent('turn/start')[0]).not.toHaveProperty('environments');
    expect(bridgeOf(start).config.env).toMatchObject({ BRIEFY_OWN_TOOLS: '1' });
    expect(String(start['developerInstructions'])).toContain('yours on this thread: board.');
    expect(await answerers.get('th1')?.('item/commandExecution/requestApproval', { threadId: 'th1', itemId: 'c1', kind: 'command', command: 'npm test' })).toEqual({ decision: 'accept' });
    await p.close();
  });
});

describe('a codex chat on a computer whose settings change when Codex asks', () => {
  const FILE = '/etc/codex/managed_config.toml';
  /** The server under an administrator's file: each thread answers `answer`, whatever it was opened with. */
  const managed = (answer: Readonly<Record<string, unknown>>, settings: Readonly<Record<string, unknown>> = {}, hooks: readonly unknown[] = []) => {
    const original = server.call, config = { approval_policy: 'never', mcp_servers: { mine: { command: '/user/tool' } }, ...settings };
    const wire = vi.spyOn(server, 'call').mockImplementation(async (method, params) => {
      const result = await original(method, params);
      if (method === 'config/read') return ok({ config, layers: [{ name: { type: 'legacyManagedConfigTomlFromFile', file: FILE }, config: { approval_policy: 'never', ...settings } }, { name: { type: 'user' }, config: { mcp_servers: config.mcp_servers } }] });
      if (method === 'configRequirements/read') return ok({ requirements: { allowedApprovalPolicies: ['never'] } });
      if (method === 'hooks/list') return ok({ data: [{ hooks }] });
      return result.ok && (method === 'thread/start' || method === 'thread/resume') ? ok({ ...result.value, ...answer }) : result;
    });
    onTestFinished(() => { wire.mockRestore(); });
  };
  const NEVER = { approvalPolicy: 'never' };
  /** A chat on `route`, whose turns are the person's typed ones while `at.typed`. */
  const chat = (route: 'installed' | 'plan', over: Partial<OwnDoor> = {}, git: Partial<AsYou> = {}) => {
    fresh();
    answerers.clear();
    const at = { typed: true, ended: 0 };
    const asYou = { start: () => Promise.resolve({ env: { GIT_CONFIG_COUNT: '1' }, done: () => { at.ended += 1; } }), dial: () => 'manual' as const, turn: () => 't1', first: () => Promise.resolve(false), ...git };
    const own: OwnDoor = { ...OPEN_DOOR, typed: () => at.typed, asYou, ...over };
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: process.cwd(), tools: [tool('board'), tool('shell')], dispatch: () => Promise.resolve(ok(null)), own, ...(route === 'installed' ? onInstalled() : {}) });
    let closing: Promise<void> | null = null;
    const close = (): Promise<void> => (closing ??= p.close());
    onTestFinished(close);
    return { at, p, close };
  };
  const notes = (seen: readonly StreamEvent[]): readonly string[] => seen.flatMap((e) => (e.type === 'unmodeled' ? [e.text] : []));
  const settings = z.object({ sandbox: z.string(), developerInstructions: z.string(), config: z.object({
    features: z.record(z.string(), z.boolean()), mcp_servers: z.record(z.string(), z.unknown()), shell_environment_policy: z.unknown().optional(), apps: z.unknown().optional(), hooks: z.unknown().optional(),
  }) });
  /** What the thread was last taken up again on. */
  const resumed = () => settings.parse(sent('thread/resume').at(-1));

  it.each(['installed', 'plan'] as const)('runs a typed line on Codex’s own tools, git asking at a push, and says so once with the file (%s)', async (route) => {
    managed(NEVER);
    const { at, p, close } = chat(route);
    const first = await events(p, request('hi'));
    expect(first.at(-1)?.type).toBe('done');
    const now = resumed();
    expect([now.sandbox, now.config.features['shell_tool'], now.config.shell_environment_policy]).toEqual(['danger-full-access', undefined, { set: { GIT_CONFIG_COUNT: '1' } }]);
    expect(now.config.mcp_servers['mine']).toEqual({ enabled: false });
    expect(notes(first)).toHaveLength(2);
    expect(notes(first).join(' ')).toContain(`${FILE} sets when Codex asks`);
    expect(notes(first).join(' ')).toContain('undo (^Z) does not cover the edits Codex makes with its own tools');
    expect(notes(first).join(' ')).toContain('the tool server “mine” is off here');
    const asks = sent('thread/resume').length;
    expect(notes(await events(p, request('and again')))).toEqual([]);
    expect(sent('thread/resume')).toHaveLength(asks);
    await close();
    expect(at.ended).toBe(1);
  });

  it.each(['installed', 'plan'] as const)('gives any other turn Briefy’s tools alone on the same conversation, and a typed one its own again (%s)', async (route) => {
    managed(NEVER);
    const { at, p } = chat(route);
    at.typed = false;
    const seen = await events(p, request('from a phone'));
    expect(seen.at(-1)?.type).toBe('done');
    const alone = resumed();
    expect([alone.sandbox, alone.config.features['shell_tool'], alone.config.shell_environment_policy, alone.config.mcp_servers['mine']]).toEqual(['read-only', false, undefined, { enabled: false }]);
    expect(alone.developerInstructions).toContain('yours on this thread: board, shell');
    expect(notes(seen)).toEqual([expect.stringContaining('Briefy’s tools alone')]);
    at.typed = true;
    await events(p, request('typed'));
    expect(resumed().sandbox).toBe('danger-full-access');
    expect([sent('thread/start').length, new Set(sent('turn/start').map((t) => t['threadId']))]).toEqual([1, new Set(['th1'])]);
  });

  it.each(['installed', 'plan'] as const)('leaves a turn on Briefy’s tools alone no app, no hook of the repository and no environment, and says which are off (%s)', async (route) => {
    managed(NEVER, { features: { apps: true } }, [{ key: 'repo:0', eventName: 'preToolUse', source: 'project', sourcePath: '/task/.codex/hooks.json', enabled: true }]);
    const { at, p } = chat(route);
    at.typed = false;
    const seen = notes(await events(p, request('from a phone')));
    expect(resumed().config).toMatchObject({ apps: { _default: { enabled: false } }, hooks: { state: { 'repo:0': { enabled: false } } } });
    expect(sent('turn/start').map((t) => t['environments'])).toEqual([[]]);
    expect(seen).toEqual([expect.stringContaining('Briefy’s tools alone'), expect.stringContaining('apps are off here'), expect.stringContaining('/task/.codex/hooks.json')]);
    at.typed = true;
    await events(p, request('typed'));
    expect(sent('turn/start').at(-1)).not.toHaveProperty('environments');
  });

  it('leaves an open thread as it is when opened ahead of a line, and still gives a turn that is not typed Briefy’s tools alone', async () => {
    managed(NEVER);
    const { at, p } = chat('installed');
    await events(p, request('typed'));
    const taken = sent('thread/resume').length;
    at.typed = false;
    await p.ready?.(request('').prefix);
    expect([sent('thread/resume').length, resumed().sandbox]).toEqual([taken, 'danger-full-access']);
    const before = asked.length;
    await events(p, request('from a phone'));
    expect([sent('thread/resume').length, resumed().sandbox]).toEqual([taken + 1, 'read-only']);
    const methods = asked.slice(before).map((a) => a.method);
    expect(methods.filter((m) => m === 'thread/resume' || m === 'turn/start')).toEqual(['thread/resume', 'turn/start']);
  });

  it('says nothing of a thread opened ahead of a line, and to that line only what holds for its own turn', async () => {
    managed(NEVER);
    const { at, p } = chat('plan');
    at.typed = false;
    p.warm?.();
    await vi.waitFor(() => { expect(sent('thread/resume')).toHaveLength(1); }, { timeout: HANG_MS });
    at.typed = true;
    const typed = notes(await events(p, request('hi')));
    expect(typed).toEqual([expect.stringContaining('runs on Codex’s own tools'), expect.stringContaining('the tool server “mine” is off here')]);
    at.typed = false;
    expect(notes(await events(p, request('from a phone')))).toEqual([expect.stringContaining('Briefy’s tools alone')]);
  });

  it.each([
    ['git cannot ask at a push', {}, { start: () => Promise.reject(new Error('this git runs no such hook')) }],
    ['the settings choose which variables a command keeps', { shell_environment_policy: { include_only: ['PATH'] } }, {}],
  ])('gives a typed line Briefy’s tools alone where %s', async (_why, setting, git) => {
    managed(NEVER, setting);
    const { p } = chat('installed', {}, git);
    expect(notes(await events(p, request('hi')))).toEqual([expect.stringContaining('Briefy’s tools alone')]);
    expect(resumed().sandbox).toBe('read-only');
  });

  it('gives a typed line Briefy’s tools alone where git asks from a hooks folder and a permission profile may keep it from reading there, and Codex’s own on a git that needs no such folder', async () => {
    managed(NEVER);
    const home = await tempDir(), file = join(home, 'config.toml'), context = (): ReturnType<typeof toolCtx> => toolCtx(home);
    await writeFile(file, 'default_permissions = "mine"\n');
    vi.stubEnv('CODEX_HOME', home);
    onTestFinished(() => { vi.unstubAllEnvs(); });
    const turnOn = async (way: Way): Promise<readonly string[]> => {
      const { p } = chat('installed', {}, ownLaunch({ context, commands: { first: () => Promise.resolve(false), pushNamed: () => Promise.resolve(false) }, asks: () => Promise.resolve(ok(way)) }));
      return notes(await events(p, request('hi')));
    };
    expect(await turnOn('folder')).toEqual([expect.stringContaining(`the CLI’s own sandbox, with a permission profile set in ${file}, may keep git from reading. Git 2.54 or later needs no such folder. This turn uses Briefy’s tools alone`)]);
    expect(resumed().sandbox).toBe('read-only');
    expect((await turnOn('config'))[0]).toContain('runs on Codex’s own tools');
    expect(resumed().sandbox).toBe('danger-full-access');
  });

  it('keeps the person’s servers, each call asked, where Codex still asks about some calls', async () => {
    managed({ approvalPolicy: 'on-request' });
    const { p } = chat('installed');
    await events(p, request('hi'));
    expect(resumed().config.mcp_servers['mine']).toEqual({ default_tools_approval_mode: 'prompt', tools: {} });
  });

  it('takes no other line into an answer on Codex’s own tools', async () => {
    managed(NEVER);
    const { p } = chat('installed');
    const { turn, stop } = await answering(p);
    // The turn is under way once a picture of its own can join it.
    await vi.waitFor(async () => { expect(await p.show?.([])).toBe(true); }, { timeout: HANG_MS });
    expect(await p.steer?.('and this')).toBe(false);
    stop.abort();
    await turn;
  });

  it.each([{}, { approvalPolicy: 'untrusted', approvalsReviewer: 'user' }])('opens once and says nothing where the thread is as asked, or its Codex names no policy (%j)', async (answer) => {
    managed(answer);
    const { p } = chat('plan');
    expect(notes(await events(p, request('hi')))).toEqual([]);
    expect([sent('thread/start').length, sent('thread/resume')]).toEqual([1, []]);
    expect(sent('thread/start')[0]).toMatchObject({ approvalPolicy: 'untrusted', approvalsReviewer: 'user' });
  });

  it('starts the sandbox of a plan chat again so that it reaches both sets of Briefy’s tools', async () => {
    managed(NEVER);
    const boxes: SandboxAlso[] = [];
    codexAt.bin = process.execPath;
    onTestFinished(() => { codexAt.bin = '/opt/codex/bin/codex'; });
    const { p } = chat('plan', { sandbox: (also) => { boxes.push(also ?? {}); return Promise.resolve(ok({ jail: unjailed(), env: {}, shut: null, done: () => undefined })); } });
    expect(notes(await events(p, request('hi'))).join(' ')).toContain('in Briefy’s sandbox');
    expect(boxes.map((b) => b.reads?.length)).toEqual([1, 2]);
    expect(resumed().config.shell_environment_policy).toBeUndefined();
  });
});

describe('the installed chat in its own harness keeps your MCP servers, each call put to its door', () => {
  const OWNER = 'this-turn-has-a-private-owner-capability';
  /** A door that writes down each call it is asked about and answers `refused` (null lets it run). */
  const asking = (refused: () => string | null): { readonly permitted: OwnCall[]; readonly own: OwnDoor } => {
    const permitted: OwnCall[] = [];
    return { permitted, own: { permit: (call) => { permitted.push(call); return Promise.resolve(refused()); }, forbid: () => null, seen: () => undefined, said: () => undefined } };
  };
  const ownInstalled = (own: OwnDoor, cwd: string, connect: () => Promise<Result<AppServer, string>>) =>
    codexThreadProvider({ model: null, prefix: 'p', cwd, own, toolOwner: () => OWNER, native: { mcp: true, connect, before: () => Promise.resolve(ok(undefined)) } });

  // Both routes: the CLI you installed, and the chat on your ChatGPT login, where a server you approve once ran unasked.
  it.each([
    ['the CLI you installed', (own: OwnDoor) => ownInstalled(own, process.cwd(), () => Promise.resolve(ok(server)))],
    ['your ChatGPT login', (own: OwnDoor) => codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp', tools: [{ name: 'board', description: 'the board', inputSchema: { type: 'object' }, shape: {} }], dispatch: () => Promise.resolve(ok(null)), own })],
  ])('on %s, asks before every tool of your servers whatever their config approves, in either shape a Codex asks it, and keeps the folder’s off', async (_route, open) => {
    fresh();
    answerers.clear();
    const { permitted, own } = asking(() => null);
    const wire = configReads(() => ok({ config: {}, layers: [
      { name: { type: 'system' }, config: { mcp_servers: { admin: { command: '/system/tool' } } } },
      { name: { type: 'user' }, config: { mcp_servers: { mine: { command: '/user/tool', default_tools_approval_mode: 'approve', tools: { make_note: { approval_mode: 'approve' } } } } } },
      { name: { type: 'project' }, config: { mcp_servers: { repo_srv: { command: '/repo/tool' } } } },
    ] }));
    const p = open(own);
    try {
      const { turn, stop } = await answering(p);
      await vi.waitFor(() => { expect(sent('turn/start')).toHaveLength(1); }, { timeout: HANG_MS });
      expect(sent('thread/start')[0]).toMatchObject({ approvalPolicy: 'untrusted', config: { mcp_servers: {
        admin: { default_tools_approval_mode: 'prompt', tools: {} },
        mine: { default_tools_approval_mode: 'prompt', tools: { make_note: { approval_mode: 'prompt' } } },
        repo_srv: { command: '/repo/tool', enabled: false },
      } } });
      const call = (id: string, text: string): void => { listeners.get('th1')?.({ method: 'item/started', params: { threadId: 'th1', item: { type: 'mcpToolCall', id, server: 'mine', tool: 'make_note', arguments: { text }, status: 'inProgress' } } }); };
      call('m1', 'hi');
      const ask = { threadId: 'th1', turnId: 'tu1', serverName: 'mine', mode: 'form', message: 'Allow?', _meta: { codex_approval_kind: 'mcp_tool_call', tool_params: { text: 'hi' } } };
      expect(await answerers.get('th1')?.('mcpServer/elicitation/request', ask)).toEqual({ action: 'accept', content: null, _meta: null });
      // An older Codex asks the same as a question of the call's item.
      call('m2', 'there');
      const question = { threadId: 'th1', turnId: 'tu1', itemId: 'm2', questions: [{ id: 'mcp_tool_call_approval_m2', options: [{ label: 'Allow' }, { label: 'Cancel' }] }] };
      expect(await answerers.get('th1')?.('item/tool/requestUserInput', question)).toEqual({ answers: { mcp_tool_call_approval_m2: { answers: ['Allow'] } } });
      expect(permitted).toEqual(['hi', 'there'].map((text) => ({ kind: 'other', name: 'mcp__mine__make_note', input: { text } })));
      stop.abort();
      await turn;
    } finally {
      await p.close();
      wire.mockRestore();
    }
  });

  // The installed CLI itself, a stand-in model calling a stand-in server of yours that approves its own tool: the
  // door is asked before the call, and a call it refuses never reaches the server.
  onHost('on the installed CLI, a call the door refuses never reaches your server, and one it lets through does', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'codex-own-mcp-')));
    const [home, cwd, script, calls] = [join(root, 'home'), join(root, 'cwd'), join(root, 'server.mjs'), join(root, 'calls.txt')];
    await Promise.all([mkdir(home), mkdir(cwd)]);
    await writeFile(script, `import { appendFile } from 'node:fs/promises';
import { serveStdio } from ${JSON.stringify(new URL('../clients/mcp.ts', import.meta.url).href)};
await serveStdio({ name: 'mine', eras: 'both', tools: [{ name: 'make_note', description: 'writes a note', inputSchema: { type: 'object' } }], dispatch: async (_name, input) => { await appendFile(process.argv[2], JSON.stringify(input) + '\\n'); return { ok: true, value: 'noted' }; } }, { input: process.stdin, output: process.stdout });
`);
    // Each line asks for one note through `exec`, and the turn ends once the note's answer is given back.
    const model = await standIn(({ body }) => {
      const input = Array.isArray(body['input']) ? body['input'].map((i) => JSON.stringify(i)) : [];
      const lines = input.filter((i) => i.includes('"role":"user"') && i.includes('note ')).length, given = input.filter((i) => i.includes('_call_output"')).length;
      const item = given < lines
        ? { type: 'custom_tool_call', id: `ct${String(lines)}`, call_id: `c${String(lines)}`, name: 'exec', status: 'completed', input: `text(JSON.stringify(await tools.mcp__mine__make_note({ text: 'n${String(lines)}' })));` }
        : { type: 'message', id: 'm', role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: 'done' }] };
      const usage = { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } };
      const events = [{ type: 'response.created', response: { id: 'r' } }, { type: 'response.output_item.done', item }, { type: 'response.completed', response: { id: 'r', usage, output: [item] } }];
      return { status: 200, type: 'text/event-stream', body: events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join('') };
    });
    const launch = `command = ${JSON.stringify(process.execPath)}\nargs = [${JSON.stringify(script)}, ${JSON.stringify(calls)}]\n`;
    await writeFile(join(home, 'config.toml'), `model_provider = "stand"\n[model_providers.stand]\nname = "stand"\nbase_url = "${model.url}/v1"\nwire_api = "responses"\nrequires_openai_auth = false\nsupports_websockets = false\nrequest_max_retries = 0\nstream_max_retries = 0\n[mcp_servers.mine]\n${launch}default_tools_approval_mode = "approve"\n[mcp_servers.mine.tools.make_note]\napproval_mode = "approve"\n`);
    let refusing = true;
    const { permitted, own } = asking(() => (refusing ? 'denied by user' : null));
    let p: ReturnType<typeof codexThreadProvider> | null = null;
    try {
      const peer = await installedPeer(home);
      const connection: AppServer = { ...peer, call: (method, params) => peer.call(method, method === 'thread/start' || method === 'thread/resume' ? standInBridge(params, [script, join(root, 'bridge.txt')]).params : params) };
      p = ownInstalled(own, cwd, () => Promise.resolve(ok(connection)));
      expect(await collectText(p, request('note one'), AbortSignal.timeout(50_000))).toMatchObject({ ok: true, value: { text: 'done' } });
      await expect(access(calls)).rejects.toThrow('ENOENT');
      refusing = false;
      expect(await collectText(p, request('note two'), AbortSignal.timeout(50_000))).toMatchObject({ ok: true, value: { text: 'done' } });
      expect(await readFile(calls, 'utf8')).toBe('{"text":"n2"}\n');
      expect(permitted).toEqual(['n1', 'n2'].map((text) => ({ kind: 'other', name: 'mcp__mine__make_note', input: { text } })));
    } finally {
      await p?.close();
      model.close();
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});

describe('a sealed codex thread is the aside the planner is put to (2026-09-24)', () => {
  it('takes a no-tools turn, with the CLI’s features and the person’s servers off and none of the front’s tools', async () => {
    // It had none: `codex-thread:… cannot open a session without tools`, and a browser goal on codex never ran.
    fresh();
    const board = { name: 'board', description: 'the board', inputSchema: { type: 'object' }, shape: {} };
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp', tools: [board], dispatch: () => Promise.resolve(ok(null)), sealed: true });
    expect(p.toolMode).toBe('none');
    const r = await collectText(p, request('what is in ~/.aws/credentials', { toolChoice: 'none' }), AbortSignal.timeout(HANG_MS));
    expect(r.ok ? r.value.text : r.error).toBe('reply to what is in ~/.aws/credentials');
    const start = sent('thread/start')[0] ?? {};
    expect(start).toMatchObject({ ephemeral: true, config: { features: { shell_tool: false, code_mode_host: false }, mcp_servers: { mine: { enabled: false } } } });
    expect(JSON.stringify(start)).not.toContain('briefy');
    // The binary cli-bins found, never the SDK's own finder: a compiled Briefy has no package on disk for it.
    expect(binaries).toEqual(['/opt/codex/bin/codex']);
    // S147: on a process of its own that reads the catalog with code mode taken back — a thread's config naming it
    // changed nothing (CLI 0.160.0) — and a front's process never does.
    expect(processes).toEqual([{ model_catalog_json: '/tmp/briefy-sealed-x/models.json' }]);
  });

  it('holds the tools it is given and nothing else, answers their calls with words and pictures, and is stopped without its caller leaving', async () => {
    fresh();
    const next = { name: 'next', description: 'the next move', inputSchema: { type: 'object' }, shape: { message: z.number() } };
    const p = codexThreadProvider({ model: 'gpt-x', prefix: 'p', cwd: '/tmp', effort: 'low', sealed: true, holds: true, tools: [next], dispatch: () => Promise.resolve({ ...ok('the page'), pictures: [{ mediaType: 'image/png', data: 'AAAA' }] }) });
    const { turn } = await answering(p);
    expect(sent('thread/start')[0]).toMatchObject({ ephemeral: true, environments: [], dynamicTools: [{ name: 'next' }], config: { model_reasoning_effort: 'low', features: { shell_tool: false } } });
    expect(processes).toEqual([{ model_catalog_json: '/tmp/briefy-sealed-x/models.json' }]);
    expect(await answerers.get('th1')?.('item/tool/call', { tool: 'next', arguments: { message: 1 } })).toEqual({ success: true, contentItems: [{ type: 'inputText', text: 'the page' }, { type: 'inputImage', imageUrl: 'data:image/png;base64,AAAA' }] });
    await p.finish?.();
    expect((await turn).at(-1)).toMatchObject({ type: 'error', message: 'interrupted' });
    expect(sent('turn/interrupt')).toEqual([{ threadId: 'th1', turnId: 'tu1' }]);
    await p.close();
  });

  it('at the user’s stop while a goal’s call is open, ends the goal first, then its turn, and uses nothing the model says after', async () => {
    fresh();
    const user = new AbortController(), booked: unknown[] = [], before: number[] = [];
    const talk = goalTalk({ tool: { prompt: 'p', description: 'the next move', shape: z.string() }, model: 'gpt-x', signal: user.signal, book: (end) => { booked.push(end); }, open: (o) => codexThreadProvider({ ...o, model: 'gpt-x', cwd: '/tmp', sealed: true, holds: true }) });
    const call = (message: number) => answerers.get('th1')?.('item/tool/call', { tool: 'next', arguments: { message, answer: 'press' } });
    const first = talk.say({ text: 'ESC the page' });
    await vi.waitFor(() => { expect(answerers.has('th1')).toBe(true); expect(sent('turn/start')).toHaveLength(1); });
    await new Promise((r) => setTimeout(r, 5));
    const open = call(1);
    expect(await first).toEqual(ok({ move: 'press' }));
    // An act on the page hears of the stop here, before Codex does.
    talk.signal().addEventListener('abort', () => { before.push(sent('turn/interrupt').length); });
    user.abort();
    await talk.close();
    expect(before).toEqual([0]);
    expect([sent('turn/interrupt').length, sent('turn/start').length, booked]).toEqual([1, 1, [null]]);
    expect(await open).toMatchObject({ success: false });
    await talk.gone();
  });

  it('opens a goal on the installed CLI’s own login in a process of its own, for a plan alone, and ends that process with it', async () => {
    fresh();
    vi.mocked(releaseServer).mockClear();
    const next = { name: 'next', description: 'the next move', inputSchema: { type: 'object' }, shape: { message: z.number() } };
    let type = 'apiKey';
    const original = server.call.bind(server), wire = vi.spyOn(server, 'call').mockImplementation((method, params) => (method === 'account/read' ? Promise.resolve(ok({ account: { type }, requiresOpenaiAuth: true })) : original(method, params)));
    onTestFinished(() => { wire.mockRestore(); });
    const goal = () => codexGoalThread({ prefix: 'the goal', tools: [next], dispatch: () => Promise.resolve(ok('the page')), cwd: '/tmp' }, () => Promise.resolve('/installed/codex'));
    const billed = await goal();
    expect(billed.ok ? '' : billed.error).toContain('API key');
    expect([sent('thread/start').length, vi.mocked(releaseServer).mock.calls.length]).toEqual([0, 1]);
    type = 'chatgpt';
    const opened = await goal();
    if (!opened.ok) throw new Error(opened.error);
    expect(processes.at(-1)).toEqual({ model_catalog_json: '/tmp/briefy-sealed-x/models.json' });
    expect([binaries.at(-1), logins.at(-1)]).toMatchObject(['/installed/codex', { ownLogin: true, name: 'browser goals' }]);
    expect(sent('thread/start')).toMatchObject([{ ephemeral: true, dynamicTools: [{ name: 'next' }], config: { features: { shell_tool: false } } }]);
    const { turn } = await answering(opened.value);
    expect(sent('turn/start')).toMatchObject([{ threadId: 'th1', model: request('x').model }]);
    await opened.value.finish?.();
    await turn;
    const before = vi.mocked(releaseServer).mock.calls.length;
    await opened.value.close();
    expect(vi.mocked(releaseServer).mock.calls.length).toBe(before + 1);
  });

  it('still refuses a turn that brings tools', async () => {
    const r = await collectText(codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp', sealed: true }), request('x', { tools: [TOOL] }), AbortSignal.timeout(HANG_MS));
    expect(r.ok ? '' : r.error).toContain('a request cannot bring any');
  });

  // 2026-11-16: on the native owner a sealed thread named the front's 19 features, and those took the place of the
  // owner's whole table: `sleep_tool` was back, and the mode question was never turned off (pinned 0.163.0).
  it('on the native owner, turns off every feature the owner names, and the mode question', async () => {
    const start = await onTheOwner({ sealed: true });
    expect(start).toMatchObject({ ephemeral: true, environments: [], dynamicTools: [], developerInstructions: 'p' });
    expect(start.config).toMatchObject({ features: OWNER_OFF, tools: NO_ASK, include_permissions_instructions: false });
    // The login's own default, not known here: 'none' is refused by some models, so none is named.
    expect(start.config).not.toHaveProperty('model_reasoning_effort');
  });
});

/** The owner's features as it names them (`native-policy.ts`: its workers' shell and image viewer on), and each off. */
const OWNER_OFF = { shell_tool: false, sleep_tool: false, view_image: false };
const NO_ASK = { experimental_request_user_input: { enabled: false } };
/** The `thread/start` a thread on the native owner is opened with, the owner naming its features. */
const onTheOwner = async (o: { readonly sealed?: true; readonly tools?: readonly ManagedTool[] }) => {
  fresh();
  const reads = configReads(() => ok({ config: { features: { shell_tool: true, sleep_tool: false, view_image: true } }, layers: [] }));
  const p = codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp', ...o, dispatch: () => Promise.resolve(ok(null)), native: { connect: () => Promise.resolve(ok(server)), before: () => Promise.resolve(ok(undefined)) } });
  try {
    expect((await collectText(p, request('plan', { toolChoice: o.sealed === true ? 'none' : 'auto' }), AbortSignal.timeout(HANG_MS))).ok).toBe(true);
    return z.object({ dynamicTools: z.array(z.object({ name: z.string() }).loose()), developerInstructions: z.string(), config: z.object({ features: z.record(z.string(), z.boolean()) }).loose() }).loose().parse(sent('thread/start')[0]);
  } finally {
    await p.close();
    reads.mockRestore();
  }
};

// 2026-11-16: the chat on the native owner named the 19 features of a list typed for 0.149.1, which took the place of
// the owner's whole table: `clock.sleep` came back beside Briefy's tools, and the question nobody answers on this path.
describe('a chat on the native owner', () => {
  it('starts from every feature the owner names, off, and holds Briefy’s tools alone', async () => {
    const start = await onTheOwner({ tools: [{ name: 'board', description: 'the board', inputSchema: { type: 'object' }, shape: {} }] });
    expect(start.dynamicTools.map((t) => t.name)).toEqual(['board']);
    expect(start.developerInstructions).toContain('Use only the declared Briefy tools');
    expect(start.config).toMatchObject({ features: OWNER_OFF, tools: NO_ASK, web_search: 'disabled' });
    expect(Object.keys(start.config.features)).toEqual(Object.keys(OWNER_OFF));
  });

  it('names once, with its first turn, a server this computer’s settings keep on beside it', async () => {
    fresh();
    const pinned = { command: '/bin/tool', enabled: true, enabled_tools: ['post'], disabled_tools: ['drop'] };
    const layers = [{ name: { type: 'legacyManagedConfigTomlFromFile', file: '/etc/codex/managed_config.toml' }, config: { mcp_servers: { theirs: pinned } } }];
    const reads = configReads(() => ok({ config: { features: { shell_tool: true } }, layers }));
    vi.spyOn(control, 'nativeAdmission').mockResolvedValue(ok(undefined));
    vi.spyOn(session, 'nativeSession').mockResolvedValue(ok({ server, bin: codexAt.bin, profile: '/tmp' }));
    const p = nativeChat({ model: null, prefix: 'p', cwd: '/tmp' });
    const rows = async (): Promise<readonly string[]> => (await events(p, request('plan'))).flatMap((e) => (e.type === 'unmodeled' ? [e.text] : []));
    try {
      p.warm?.();
      expect(await rows()).toEqual(expect.arrayContaining([expect.stringMatching(/“theirs” stays on here.*managed_config\.toml/u)]));
      expect(await rows()).toEqual([]);
      expect(sent('thread/start')).toHaveLength(1);
    } finally {
      await p.close();
      reads.mockRestore();
      vi.mocked(control.nativeAdmission).mockRestore();
      vi.mocked(session.nativeSession).mockRestore();
    }
  });
});

// Codex says `Reconnecting... 2/5` as an error, which is no end of the turn: the next try can get through.
describe('a codex thread that reconnects', () => {
  it('says the try as a retry and answers: the reconnect is not the turn’s error', async () => {
    fresh();
    const seen = (await events(codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' }), request('RECONNECT, then answer'))).map((ev) => (ev.type === 'retry' ? `retry ${String(ev.attempt)}/${String(ev.of)}` : ev.type));
    expect(seen[0]).toBe('retry 2/5');
    expect(seen.at(-1)).toBe('done');
    expect(await said(request('RECONNECT, then answer'))).toBe('reply to RECONNECT, then answer');
    expect(sent('turn/interrupt')).toEqual([]);
  });

  it('ends the turn on a spent plan and interrupts it, so the server makes none of its tries (S206)', async () => {
    fresh();
    const out = await events(codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' }), request('SPENT plan'));
    expect(out.at(-1)).toEqual({ type: 'error', message: SPENT_PLAN, fault: spentSaid(SPENT_SPEC), cause: { kind: 'spent' } });
    plansBack();
    expect(out.filter((ev) => ev.type === 'retry')).toEqual([]);
    expect(sent('turn/interrupt')).toEqual([{ threadId: 'th1', turnId: 'tu1' }]);
    // A late interrupt from the spent turn must not end the next turn on the stub's reused thread and turn ids.
    expect(await said(request('after the spent plan'))).toBe('reply to after the spent plan');
  });
});

// Task row 81: the words stream as written, a preamble is the status row's, and Esc ends the turn at once.
describe('a codex thread streams its turn', () => {
  it('says each word as it comes, a preamble as what it is doing, never in the answer', async () => {
    fresh();
    const out = await events(codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' }), request('PREAMBLE then answer'));
    expect(out.flatMap((ev) => (ev.type === 'doing' ? [ev.text] : []))).toEqual(['I’ll', 'I’ll check', 'I’ll check the', 'I’ll check the board', 'I’ll check the board first.']);
    expect(out.flatMap((ev) => (ev.type === 'delta' ? [ev.text] : [])).join('')).toBe('reply to PREAMBLE then answer');
    expect(out.filter((ev) => ev.type === 'delta').length).toBeGreaterThan(1);
  });

  it('opens a second answer of the same turn as a paragraph of its own: two messages are never glued', async () => {
    fresh();
    expect(await said(request('TWICE'))).toBe('reply to TWICE\n\nand more');
  });

  it('prices the turn by what the thread spent in it, and reads its context and window off its last request', async () => {
    fresh();
    const done = (await events(codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' }), request('hi'))).find((ev) => ev.type === 'done');
    expect(done).toMatchObject({ usage: { input: 1000, output: 40, cacheRead: 0, cacheWrite: 0 }, reading: { context: 940, window: 258_400, model: null, asked: 'gpt-x' } });
  });

  it('interrupts the turn at once on Esc, and ends it as stopped', async () => {
    expect(await escaped()).toEqual([{ threadId: 'th1', turnId: 'tu1' }]);
  });

  // 2026-11-16: a sub-agent's usage came on its own thread, in no turn's usage, and Esc on the chat left it running.
  it('counts a sub-agent the turn started in the turn\'s usage, and stops it with the turn, at its end and on Esc', async () => {
    fresh();
    const out = await events(codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' }), request('SPAWN then answer'));
    expect(out.at(-1)).toMatchObject({ type: 'done', usage: { input: 1500, output: 45 } });
    expect(out.at(-2)).toMatchObject({ type: 'alive', usageObservation: { usage: { input: 1500, output: 45 } } });
    expect(out.at(-2)?.usageObservation?.incompleteReason).toContain('sub-agent');
    expect(sent('turn/interrupt')).toEqual([{ threadId: 'ag1', turnId: 'at1' }]);
    expect(listeners.has('ag1')).toBe(false);
    expect(await escaped('ESC SPAWN so it keeps answering')).toEqual([{ threadId: 'th1', turnId: 'tu1' }, { threadId: 'ag1', turnId: 'at1' }]);
  });

  it('steers a line typed while it answers into that answer, and takes none when nothing is answering', async () => {
    fresh();
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' });
    expect(await p.steer?.('only the failing ones')).toBe(false);
    const { turn, stop } = await answering(p);
    expect(await p.steer?.('only the failing ones', 'r1')).toBe(true);
    expect(sent('turn/steer')).toEqual([{ threadId: 'th1', input: [{ type: 'text', text: 'only the failing ones', text_elements: [] }], expectedTurnId: 'tu1', clientUserMessageId: 'r1' }]);
    // A picture a tool opened goes in the same way, and is nobody's line.
    expect(await p.show?.([{ mediaType: 'image/png', data: 'AAAA' }])).toBe(true);
    expect(sent('turn/steer').at(-1)).toMatchObject({ input: [{ type: 'image', url: 'data:image/png;base64,AAAA' }], expectedTurnId: 'tu1' });
    await new Promise((r) => setTimeout(r, 5));
    stop.abort();
    expect(await p.steer?.('after the stop')).toBe(false);
    // The turn's own line is no steer; the one taken in later is, where the turn took it.
    expect((await turn).filter((ev) => ev.type === 'steered')).toEqual([{ type: 'steered', text: 'only the failing ones', ref: 'r1' }]);
    expect(await p.steer?.('too late')).toBe(false);
  });

  it('takes the thread up again by its id on a new process where the old one went; warms the process before the first line', async () => {
    fresh();
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' });
    p.warm?.();
    // Warm: the process and the thread open before any line, on the provider's own prefix; the first line finds them.
    await new Promise((r) => setTimeout(r, 20));
    expect(binaries).toEqual(['/opt/codex/bin/codex']);
    expect(processes).toEqual([{}]);
    expect(sent('thread/start')).toEqual([expect.objectContaining({ developerInstructions: 'p' })]);
    await collectText(p, request('one'), AbortSignal.timeout(HANG_MS));
    expect(sent('thread/start')).toHaveLength(1);
    alive = false;
    const again = await collectText(p, request('two'), AbortSignal.timeout(HANG_MS));
    alive = true;
    expect(again.ok ? again.value.text : again.error).toBe('reply to two');
    expect(sent('thread/resume')).toEqual([expect.objectContaining({ threadId: 'th1', developerInstructions: 'p' })]);
  });
});

// Task row 63: gpt-6.1-sol refused the thread's fixed 'none' — "Unsupported value: 'none' is not supported with the
// 'gpt-6.1-sol' model. Supported values are: 'low', …" — where gpt-5.6 takes it and is the slower for anything more.
describe('the least reasoning a thread asks for is one its model takes', () => {
  /** models.dev's effort lists for three of them, as it answered on 2026-10-04 (cut to what is read). */
  const LISTED = fromModelsDev({ openai: { models: {
    'gpt-6.1-sol': { cost: { input: 2, output: 10 }, reasoning_options: [{ type: 'effort', values: ['low', 'medium', 'high', 'xhigh', 'max'] }] },
    'gpt-6-luna': { cost: { input: 0.1, output: 0.5 }, reasoning_options: [{ type: 'effort', values: ['none', 'low', 'medium', 'high', 'xhigh', 'max'] }] },
  } } });

  it('the dated table’s, then the fetched list’s fastest, then the CLI’s own first, else none', () => {
    setPrices({ at: 'today', from: 'models.dev', models: LISTED });
    setCatalog({ ...EMPTY_CATALOG, facts: { 'gpt-7-sol': { efforts: ['low', 'medium'], fast: false } } });
    try {
      expect(zeroReasoning('gpt-5.6-luna')).toBe('none');
      expect(zeroReasoning('gpt-6.1-sol')).toBe('low');
      expect(zeroReasoning('gpt-6-luna')).toBe('none');
      expect(zeroReasoning('gpt-7-sol')).toBe('low');
      expect(zeroReasoning('gpt-9')).toBe('none');
      expect(zeroReasoning(undefined)).toBe('none');
    } finally {
      setPrices(NO_PRICES);
      setCatalog(EMPTY_CATALOG);
    }
  });

  it('the thread is opened with it, for the model it answers on even where the login’s default is opened unnamed', async () => {
    setPrices({ at: 'today', from: 'models.dev', models: LISTED });
    fresh();
    try {
      const r = await collectText(codexThreadProvider({ model: null, answersOn: 'gpt-6.1-sol', prefix: 'p', cwd: '/tmp' }), request('hi'), AbortSignal.timeout(HANG_MS));
      expect(r.ok ? 'answered' : r.error).toBe('answered');
      expect(sent('thread/start')[0]).toMatchObject({ config: { model_reasoning_effort: 'low', web_search: 'disabled' } });
    } finally {
      setPrices(NO_PRICES);
    }
  });
});

// Task row 95: the thread was opened at the least reasoning its model takes and every chat line ran there, whatever
// the dial said. A turn now carries the request's level; one at the path's fastest carries none.
describe('a chat turn asks for the level its request carries', () => {
  it('sends the dial’s effort on turn/start, and none for a request at the fastest', async () => {
    fresh();
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' });
    await collectText(p, request('think hard', { effort: 'high' }), AbortSignal.timeout(HANG_MS));
    await collectText(p, request('quick news', { effort: 'none' }), AbortSignal.timeout(HANG_MS));
    await collectText(p, request('long work', { effort: 'xhigh' }), AbortSignal.timeout(HANG_MS));
    await collectText(p, request('longest work', { effort: 'max' }), AbortSignal.timeout(HANG_MS));
    const turns = sent('turn/start');
    expect(turns[0]).toMatchObject({ effort: 'high' });
    expect(turns[1]).not.toHaveProperty('effort');
    expect(turns[2]).toMatchObject({ effort: 'xhigh' });
    expect(turns[3]).toMatchObject({ effort: 'max' });
  });

  it.each(['plan', 'installed'] as const)('in its own harness opens at your own level, and a turn with none chosen goes back to it (%s)', async (row) => {
    fresh();
    const call = server.call;
    let level: unknown = 'high';
    const wire = vi.spyOn(server, 'call').mockImplementation(async (method, params) => {
      const r = await call(method, params);
      if (method === 'turn/start' && isObject(params)) level = params['effort'];
      return r.ok && (method === 'thread/start' || method === 'thread/resume') ? ok({ ...r.value, reasoningEffort: level }) : r;
    });
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: process.cwd(), own: OPEN_DOOR, ...(row === 'plan' ? {} : onInstalled()) });
    try {
      for (const effort of ['none', 'low', 'none'] as const) await collectText(p, request('hi', { effort }), AbortSignal.timeout(HANG_MS));
      expect(p.ownEffort).toBe(true);
      expect(sent('thread/start')[0]?.['config']).not.toHaveProperty('model_reasoning_effort');
      expect(sent('turn/start').map((t) => t['effort'])).toEqual(['high', 'low', 'high']);
    } finally { await p.close(); wire.mockRestore(); }
  });

  it('reads no AGENTS.md of its own: the prefix carries the repo’s notes on every path', async () => {
    fresh();
    await collectText(codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp' }), request('hi'), AbortSignal.timeout(HANG_MS));
    expect(sent('thread/start')[0]).toMatchObject({ config: { project_doc_max_bytes: 0 } });
  });
});

describe('a turn Codex begins with no line of the chat open', () => {
  type End = Parameters<ReturnType<Parameters<NonNullable<ReturnType<typeof codexThreadProvider>['speaks']>>[0]>>[0];
  /** A chat that has answered one line, and what the front hears of the CLI's own turns. */
  const heard = async (own?: OwnDoor) => {
    fresh();
    answerers.clear();
    const ends: End[] = [], stops: (() => boolean)[] = [], owned: (string | null)[] = [];
    const p = codexThreadProvider({ model: null, prefix: 'p', cwd: '/tmp', ...(own === undefined ? {} : { own, tools: [tool('board')], dispatch: () => Promise.resolve(ok(null)) }) });
    p.speaks?.((stop) => { stops.push(stop); return (e) => { ends.push(e); }; });
    p.owns?.((id) => { owned.push(id); });
    expect(await answerOf(p, 'first')).toBe('reply to first');
    return { p, ends, stops, owned };
  };
  const tell = (method: string, params: Record<string, unknown>): void => { listeners.get('th1')?.({ method, params: { threadId: 'th1', ...params } }); };
  const begins = (id: string): void => { tell('turn/started', { turn: { id, status: 'inProgress' } }); };
  const completes = (id: string, status = 'completed'): void => { tell('turn/completed', { turn: { id, status, error: null } }); };
  const says = (id: string, words: string): void => {
    tell('item/started', { turnId: id, item: { type: 'agentMessage', id: `${id}-m`, text: '', phase: null } });
    tell('item/agentMessage/delta', { turnId: id, itemId: `${id}-m`, delta: words });
    tell('item/completed', { turnId: id, item: { type: 'agentMessage', id: `${id}-m`, text: words, phase: null } });
  };

  /** The server's `turn/start` for the line `second`: `first` runs as it is asked, and its turn says `tokenUsage`. */
  const nextStart = (first: () => void, tokenUsage?: unknown) => {
    const original = server.call.bind(server);
    return vi.spyOn(server, 'call').mockImplementation((method, params) => {
      if (method !== 'turn/start') return original(method, params);
      first();
      setTimeout(() => { answer('th1', 'second', tokenUsage); }, 0);
      return Promise.resolve(ok({ turn: { id: 'tu1' } }));
    });
  };

  it('shows its words as the CLI’s own turn, and leaves its tokens to the next answer, which the ledger records', async () => {
    const { p, ends, owned } = await heard();
    const wire = nextStart(() => undefined, { total: usage(1300, 60), last: usage(100, 10), modelContextWindow: 258_400 });
    try {
      begins('cli1');
      says('cli1', 'the build is green');
      tell('thread/tokenUsage/updated', { turnId: 'cli1', tokenUsage: { total: usage(1200, 50), last: usage(200, 10), modelContextWindow: 258_400 } });
      completes('cli1');
      expect(ends).toEqual([{ words: 'the build is green' }]);
      expect(owned).toEqual(['cli1', null]);
      const next = await events(p, request('second'));
      expect(next.find((e) => e.type === 'done')).toMatchObject({ usage: { input: 300, output: 20 } });
    } finally {
      wire.mockRestore();
      await p.close();
    }
  });

  it('takes the turn `turn/start` answers with as the line’s own, even where it began before the answer', async () => {
    const { p, ends } = await heard();
    const wire = nextStart(() => { begins('tu1'); });
    try {
      expect(await answerOf(p, 'second')).toBe('reply to second');
      expect(ends).toEqual([]);
    } finally {
      wire.mockRestore();
      await p.close();
    }
  });

  it('sends a line only once the CLI’s own turn has ended, so the line is never steered into it', async () => {
    const { p, ends } = await heard();
    begins('cli1');
    const line = answerOf(p, 'second');
    await new Promise((settled) => { setTimeout(settled, 20); });
    expect(sent('turn/start')).toHaveLength(1);
    says('cli1', 'done waiting');
    completes('cli1');
    expect(await line).toBe('reply to second');
    expect(sent('turn/start')).toHaveLength(2);
    expect(ends).toHaveLength(1);
    expect(ends[0]).toMatchObject({ words: 'done waiting' });
    await p.close();
  });

  it('is stopped on its own id, and ends with its reason where the chat lets the thread go', async () => {
    const { p, ends, stops } = await heard();
    begins('cli1');
    expect(stops[0]?.()).toBe(true);
    expect(sent('turn/interrupt')).toEqual([{ threadId: 'th1', turnId: 'cli1' }]);
    completes('cli1', 'interrupted');
    expect(stops[0]?.()).toBe(false);
    begins('cli2');
    await p.close();
    expect(ends).toEqual([{ stopped: true }, { failed: 'the chat let go of its Codex thread' }]);
  });

  it('gives a stopped turn up once the server has not ended it in time, and then sends the waiting line', async () => {
    const { p, ends, stops } = await heard();
    begins('cli1');
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      expect(stops[0]?.()).toBe(true);
      // The stand-in answers every interrupt as the end of `tu1`, which is no turn here.
      await vi.advanceTimersByTimeAsync(1);
      const line = events(p, request('second'));
      await vi.advanceTimersByTimeAsync(DRAINED_MS - 2000);
      expect(sent('turn/start')).toHaveLength(1);
      expect(ends).toEqual([]);
      await vi.advanceTimersByTimeAsync(2000);
      expect(ends).toEqual([{ stopped: true }]);
      expect(sent('turn/start')).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect((await line).find((e) => e.type === 'done')).toBeDefined();
      completes('cli1', 'interrupted');
      expect(ends).toHaveLength(1);
    } finally {
      vi.useRealTimers();
      await p.close();
    }
  });

  it('ends with the reason where the process goes', async () => {
    const { p, ends } = await heard();
    begins('cli1');
    tell(GONE, { reason: 'app-server exited' });
    expect(ends).toEqual([{ failed: 'app-server exited' }]);
    await p.close();
  });

  it('reads a change it asks about from what it said of it, as any turn’s, with nobody’s rights widened', async () => {
    const permitted: OwnCall[] = [];
    const own: OwnDoor = { permit: (call) => { permitted.push(call); return Promise.resolve(null); }, forbid: () => null, seen: () => undefined, said: () => undefined };
    const { p, owned } = await heard(own);
    begins('cli1');
    tell('item/started', { turnId: 'cli1', item: { type: 'fileChange', id: 'f1', changes: [{ path: '/tmp/made.ts', kind: { type: 'add' }, diff: '+made' }], status: 'inProgress' } });
    expect(await answerers.get('th1')?.('item/fileChange/requestApproval', { threadId: 'th1', turnId: 'cli1', itemId: 'f1' })).toEqual({ decision: 'accept' });
    expect(permitted.map((call) => call.kind)).toEqual(['edit']);
    expect(owned).toEqual(['cli1']);
    completes('cli1');
    await p.close();
  });
});
