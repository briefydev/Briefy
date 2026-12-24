// `briefy mcp` (plan step 2b): both eras of the protocol on stdio, and the three tools over a daemon by script.
import { HOST } from '../core/budgets.js';
import { describe, expect, it, vi } from 'vitest';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { served, serveStdio, type McpDeps } from './mcp.js';
import type { Client } from '../ui/client.js';
import { err, ok, type Result } from '../core/result.js';
import { fakeClient } from '../evals/frame-fixture.js';
import { tempDir } from '../workers/fixture.js';
import { createBus, type EventBus } from '../core/events.js';
import { PassThrough } from 'node:stream';
import { DEFAULT_CONFIG } from '../core/config.js';
import { channel } from '../core/channel.js';
import { NOTHING_SIGNED_IN } from '../providers/auth.js';
import { offlineCandidate } from '../providers/offline.js';
import { EMPTY_USAGE, type Provider, type StreamEvent } from '../providers/types.js';
import type { CandidateContext } from '../providers/index.js';
import { onlyModel } from '../harness/model-fixture.js';
import { AT_WINDOW, bootHarness, noTasks } from '../harness/fixture.js';
import type { Effort } from '../harness/effort.js';
import { createFront, type FrontOptions } from '../harness/front.js';
import { handlersFor } from '../harness/handlers.js';
import { createElsewhere } from '../harness/repo-rows.js';
import { tools } from '../tools/index.js';
import { createRegistry } from '../tools/registry.js';
import { defineTool } from '../tools/types.js';
import { acpProvider } from '../providers/acp.js';
import { acpAgent, acpProcess } from '../providers/acp-fixture.js';
import { linkCli } from '../providers/link-cli-fixture.js';
import { codexDynamicAnswer } from '../providers/codex-dynamic.js';
import { stateNow } from '../harness/front-state.js';
import * as worktree from '../workers/worktree.js';
import * as checks from '../harness/checks.js';
import { DEFAULT_LIMITS } from '../core/limits.js';
import { runTurn } from '../ui/turn-wire.js';
import { lastUndo } from '../core/undo.js';
import { makeHome, paths } from '../core/paths.js';
import { tmpdir } from 'node:os';
import { createToolBridge } from '../providers/mcp-rpc.js';
import { frontToolsHandler } from '../harness/front-tools.js';
import { fakeSession } from '../workers/fixture.js';
import { runBrowserTool, type BrowserAccess } from '../workers/browser-tool.js';
import type { BrowserSession } from '../workers/browser.js';

vi.mock(import('node:child_process'), async (original) => {
  const actual = await original();
  return { ...actual, spawn: vi.fn() };
});

const models = new Map<string, { readonly provider: Provider | ((ctx: CandidateContext) => Provider); context?: CandidateContext }>();
vi.mock(import('../providers/index.js'), async (original) => ({
  ...(await original()),
  candidates: (_auth: unknown, context: CandidateContext) => {
    const model = models.get(context.cwd);
    if (!model) return [];
    model.context = context;
    return onlyModel('test:chat', () => typeof model.provider === 'function' ? model.provider(context) : model.provider).map((c) => ({ ...c, model: 'default' }));
  },
}));
vi.mock(import('../harness/front-state.js'), async (original) => ({ ...(await original()), stateNow: vi.fn(() => Promise.resolve('test state')) }));
vi.mock(import('../providers/cli-bins.js'), async (original) => ({ ...(await original()), onPathAsync: () => Promise.resolve('/installed/codex') }));

const ROW = { at: 0, updatedAt: 0, mode: 'implement', workerId: null, adapter: null, model: null, contextTokens: 0, costUsd: 0, lastAction: 'writing the test', checkpoint: null, rulesHash: '', cardHash: '', summary: '', worktree: '/w/7', branch: 'briefy/7-flag' };

type Said = Parameters<EventBus['emit']>[0];

const nextEvent = (bus: EventBus, type: Said['type']): Promise<void> => new Promise((resolve) => {
  const off = bus.subscribe((e) => { if (e.type === type) { off(); resolve(); } });
});

/** A daemon that answers what `briefy mcp` asks: task 7 running, task 8 stopped on a card, and `say` filing task 9. */
const scripted = (): { readonly connect: () => Promise<Result<Client, string>>; readonly afterStatus: (e: Said, row: Readonly<Record<string, unknown>>) => void; readonly lines: string[] } => {
  const bus = createBus();
  const lines: string[] = [];
  /** Task 7's row as the store has it: written before its event is said, as the daemon writes them (`legs.ts`). */
  let seven: Readonly<Record<string, unknown>> = {};
  /** Events said once a call has read the cards: the moment `wait` has heard everything that stood before it. */
  const queued: { readonly e: Said; readonly row: Readonly<Record<string, unknown>> }[] = [];
  const answers = (method: string, params: unknown): unknown => {
    if (method === 'repo.attach') return { repo: '/r', folder: '', note: '' };
    if (method === 'board.list') return [{ ...ROW, id: '7', brief: 'add a --dry-run flag\nwith a test', state: 'running', ...seven }, { ...ROW, id: '8', brief: 'push it', state: 'running', worktree: null, branch: null }, { ...ROW, id: '3', brief: 'old', state: 'done', dismissedAt: 5 }, { ...ROW, id: '5', brief: 'cut over', state: 'paused', summary: 'paused by a restart — /resume 5' }];
    if (method === 'prs.list') return [{ workId: '7', number: 4, url: 'https://github.com/o/r/pull/4', base: 'main', branch: 'briefy/7-flag', state: 'open', fixing: '' }];
    if (method === 'status') setTimeout(() => { for (const q of queued.splice(0)) { seven = { ...seven, ...q.row }; bus.emit(q.e); } }, 0);
    if (method === 'status') return { candidate: 'c', prefixHash: 'h', busy: false, pending: [{ questionId: 'q1', text: 'git push?', options: ['allow', 'deny'], taskId: '8', kind: 'permission' }] };
    if (method !== 'turn.run') return {};
    lines.push(typeof params === 'object' && params !== null && 'input' in params ? String(params.input) : '');
    bus.emit({ type: 'task.created', taskId: '9', brief: 'b', compiled: null });
    return { text: '→ implement #9' };
  };
  const client = (): Client => ({ call: (method, params) => Promise.resolve(ok(answers(method, params))), attach: () => undefined, onEvent: (l) => bus.subscribe(l), close: () => undefined });
  return { connect: () => Promise.resolve(ok(client())), afterStatus: (e, row) => { queued.push({ e, row }); }, lines };
};

/** The server on two pipes: each message written as a line, each answer read back as one. */
const wired = async (d: Pick<McpDeps, 'connect'>, waitMs = 50, options: Partial<McpDeps> = {}): Promise<{ readonly ask: (m: unknown) => Promise<Record<string, unknown>>; readonly send: (m: unknown) => void; readonly end: () => Promise<void>; readonly bytes: readonly string[] }> => {
  const input = new PassThrough();
  const output = new PassThrough();
  const done = serveStdio(await served({ connect: d.connect, cwd: '/r', waitMs, ...options }), { input, output });
  const bytes: string[] = [];
  const waiting = new Map<unknown, (m: Record<string, unknown>) => void>();
  let rest = '';
  output.on('data', (chunk: Buffer) => {
    const parts = (rest + chunk.toString('utf8')).split('\n');
    rest = parts.pop() ?? '';
    for (const line of parts) {
      bytes.push(`${line}\n`);
      const m: unknown = JSON.parse(line);
      if (typeof m === 'object' && m !== null && 'id' in m) waiting.get(m.id)?.(Object.fromEntries(Object.entries(m)));
    }
  });
  /** In a pipe's own pieces: a long message arrives in many. */
  const piped = (m: unknown): void => {
    const text = `${JSON.stringify(m)}\n`;
    for (let at = 0; at < text.length; at += 65_536) input.write(text.slice(at, at + 65_536));
  };
  return {
    bytes,
    send: piped,
    ask: (m) => new Promise((resolve) => {
      waiting.set(typeof m === 'object' && m !== null && 'id' in m ? m.id : null, resolve);
      piped(m);
    }),
    end: () => { input.end(); return done; },
  };
};

const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientCapabilities': {} };
const TOOL_OWNER = 'the-initiating-client-tool-capability';
const OTHER_OWNER = 'another-client-with-its-own-capability';
const call = (id: number, name: string, args: unknown, meta?: unknown): unknown => ({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args, ...(meta === undefined ? {} : { _meta: meta }) } });
/** The chat’s own answer: its words, never JSON (`core/tool-text.ts`). */
const wordsOf = (reply: Record<string, unknown>): string | null => {
  const result = reply['result'];
  const content = typeof result === 'object' && result !== null && 'content' in result && Array.isArray(result.content) ? result.content : [];
  const first: unknown = content[0];
  return typeof first === 'object' && first !== null && 'text' in first ? String(first.text) : null;
};
const textOf = (reply: Record<string, unknown>): unknown => { const words = wordsOf(reply); return words === null ? null : JSON.parse(words); };

describe('a tool whose folder could not be attached', () => {
  it('answers why and runs nothing in another one', async () => {
    const fake = fakeClient(() => ({}), (method) => (method === 'repo.attach' ? 'dubious ownership in repository' : null));
    const { dispatch } = await served({ connect: () => Promise.resolve(ok(fake.client)), cwd: '/r' });
    for (const [tool, input] of [['say', { line: 'fix it' }], ['wait', { task: '7' }], ['board', {}]] as const) {
      expect(await dispatch(tool, input)).toEqual(err('cannot attach Briefy to /r: dubious ownership in repository'));
    }
    expect(fake.asked.map((a) => a.method)).toEqual(['repo.attach', 'repo.attach', 'repo.attach']);
    for (const folder of ['', 'app']) expect(await dispatch('say', { line: 'fix it', folder })).toEqual(err('folder must be an absolute path'));
    expect(fake.asked).toHaveLength(3);
  });
});

describe('briefy mcp, on stdio', () => {
  // A launch that is no turn's bridge serves these three: the agent that runs `briefy mcp` keeps `say`, `wait` and `board`.
  it('keeps the reply bytes of Briefy’s own tools, and opens no daemon connection for discovery', async () => {
    const connect = vi.fn(scripted().connect);
    const s = await wired({ connect });
    await s.ask({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25' } });
    await s.ask({ jsonrpc: '2.0', id: 1, method: 'tools/list' });
    await s.ask({ jsonrpc: '2.0', id: 1, method: 'server/discover', params: { _meta: META } });
    // Captured from the unchanged stdio server before B2, and again when its words came to name the review and `tasks`, and when the board came to page: count the actual wire, including its newline.
    expect(s.bytes.map((bytes) => [Buffer.byteLength(bytes), createHash('sha256').update(bytes).digest('hex')])).toEqual([
      [456, '230d4c881aa94b6c33362b3d1e645c460772cce8456be9082e94005d8613d7a5'],
      [2725, 'cae3056900325a4b83987be3a0b8a1a7cada833e2d0b064a82729d5370a71b7d'],
      [537, 'e6e485ca8d6e6ce13a8464644f8c9bfbaa0e73458c27dbc5e27091687b6d5e75'],
    ]);
    expect(connect).toHaveBeenCalledTimes(0);
    await s.end();
  });

  it('answers a client that opens with initialize, and lists three tools — none of them answers a card', async () => {
    const s = await wired(scripted());
    const init = await s.ask({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'host', version: '1' } } });
    expect(init['result']).toMatchObject({ protocolVersion: '2025-11-25', serverInfo: { name: 'briefy' } });
    const list = await s.ask({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
    expect(list['result']).toMatchObject({ tools: [{ name: 'say' }, { name: 'wait' }, { name: 'board' }] });
    expect(JSON.stringify(list['result']).match(/"name"/gu)).toHaveLength(3);
    await s.end();
  });

  it('says a message past the line ceiling was not read, and answers the next one', async () => {
    const s = await wired(scripted());
    const refused = await s.ask({ jsonrpc: '2.0', id: null, method: 'x'.repeat(HOST.lineChars + 1024 * 1024) });
    expect(refused['error']).toMatchObject({ code: -32700 });
    expect(JSON.stringify(refused['error'])).toContain('was not read');
    expect((await s.ask(call(3, 'board', {})))['result']).toMatchObject({ isError: false });
    await s.end();
  });

  it('answers a client that carries its version on every request, with no handshake', async () => {
    const s = await wired(scripted());
    const found = await s.ask({ jsonrpc: '2.0', id: 'd', method: 'server/discover', params: { _meta: META } });
    expect(found['result']).toMatchObject({ resultType: 'complete', supportedVersions: ['2026-07-28'], capabilities: { tools: {} }, ttlMs: 3_600_000, cacheScope: 'public', _meta: { 'io.modelcontextprotocol/serverInfo': { name: 'briefy' } } });
    const tools = await s.ask({ jsonrpc: '2.0', id: 't', method: 'tools/list', params: { _meta: META } });
    expect(tools['result']).toMatchObject({ resultType: 'complete', ttlMs: 3_600_000, cacheScope: 'public', tools: [{ name: 'say' }, { name: 'wait' }, { name: 'board' }] });
    const board = await s.ask(call(3, 'board', {}, META));
    expect(board['result']).toMatchObject({ resultType: 'complete', isError: false });
    const future = await s.ask({ jsonrpc: '2.0', id: 4, method: 'tools/list', params: { _meta: { ...META, 'io.modelcontextprotocol/protocolVersion': '2099-01-01' } } });
    expect(future['error']).toEqual({ code: -32022, message: 'Unsupported protocol version', data: { supported: ['2026-07-28', '2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'], requested: '2099-01-01' } });
    const bare = await s.ask({ jsonrpc: '2.0', id: 5, method: 'tools/list', params: { _meta: { 'io.modelcontextprotocol/protocolVersion': '2026-07-28' } } });
    expect(bare['error']).toMatchObject({ code: -32602 });
    await s.end();
  });

  it('say files the line through the front and answers with its task; board reads the crew, its PRs and the cards', async () => {
    const d = scripted();
    const s = await wired(d);
    expect(textOf(await s.ask(call(1, 'say', { line: 'add a --dry-run flag, with a test' })))).toEqual({ text: '→ implement #9', task: '9' });
    expect(d.lines).toEqual(['add a --dry-run flag, with a test']);
    expect(textOf(await s.ask(call(2, 'board', {})))).toEqual({
      tasks: [{ id: '7', state: 'running', brief: 'add a --dry-run flag', branch: 'briefy/7-flag', checkout: '/w/7', summary: '', pr: 'https://github.com/o/r/pull/4', more: '[20 of 32 characters of the brief shown; board with task "7" has it whole]' }, { id: '8', state: 'running', brief: 'push it', branch: null, checkout: null, summary: '', pr: null }, { id: '5', state: 'paused', brief: 'cut over', branch: 'briefy/7-flag', checkout: '/w/7', summary: 'paused by a restart — /resume 5', pr: null }],
      total: 3,
      cards: [{ task: '8', question: 'git push?', options: ['allow', 'deny'] }],
    });
    // What a row left out is one call away, whole; a task the board does not have is said.
    expect(textOf(await s.ask(call(3, 'board', { task: '7' })))).toEqual({ tasks: [{ id: '7', state: 'running', brief: 'add a --dry-run flag\nwith a test', branch: 'briefy/7-flag', checkout: '/w/7', summary: '', pr: 'https://github.com/o/r/pull/4' }] });
    expect(JSON.stringify(await s.ask(call(4, 'board', { task: '99' })))).toContain('no task 99 on the board');
    await s.end();
  });

  it('wait says a card is the person\'s, a task it does not know, working when its time runs out, and a paused task with how it resumes', async () => {
    const s = await wired(scripted(), 40);
    expect(textOf(await s.ask(call(1, 'wait', { task: '8' })))).toEqual({ text: '', task: '8', status: 'asked', branch: '', sha: '', question: 'git push?', options: ['allow', 'deny'], kind: 'permission' });
    expect(textOf(await s.ask(call(2, 'wait', { task: '9' })))).toMatchObject({ status: 'failed', text: 'no task 9 here' });
    expect(textOf(await s.ask(call(3, 'wait', { task: '7' })))).toMatchObject({ status: 'working', task: '7' });
    expect(textOf(await s.ask(call(4, 'wait', { task: '5' })))).toEqual({ text: 'paused by a restart — /resume 5', task: '5', status: 'paused', branch: '', sha: '' });
    await s.end();
  });

  it('wait ends with the branch when the task does', async () => {
    const d = scripted();
    const s = await wired(d, 60_000);
    d.afterStatus({ type: 'task.done', taskId: '7', summary: 'added the flag', confidence: 1, workerId: 'w', kept: { facts: 0, decisions: 0 }, branch: 'briefy/7-flag', firstDone: false, reviewOf: null }, { state: 'done', summary: 'added the flag' });
    expect(textOf(await s.ask(call(1, 'wait', { task: '7' })))).toMatchObject({ status: 'done', branch: 'briefy/7-flag', text: 'added the flag' });
    await s.end();
  });

  it('returns a planned browser goal to its agent and lets that agent wait again for the saved answer', async () => {
    const base = await scripted().connect();
    if (!base.ok) throw new Error(base.error);
    let state = 'planning';
    const methods: string[] = [];
    const client: Client = { ...base.value, call: (method, params) => {
      methods.push(method);
      if (method === 'turn.run') return Promise.resolve(ok({ text: 'planning', filed: [], goal: 'g4' }));
      if (method !== 'goal.status') return base.value.call(method, params);
      expect(params).toEqual({ goalId: 'g4' });
      return Promise.resolve(ok({ id: 'g4', state, text: 'Receipt 8103', branch: '', card: null }));
    } };
    const s = await wired({ connect: () => Promise.resolve(ok(client)) }, 0);
    try {
      expect(textOf(await s.ask(call(1, 'say', { line: 'read the receipt' })))).toEqual({ text: 'planning', task: 'g4' });
      expect(textOf(await s.ask(call(2, 'wait', { task: 'g4' })))).toMatchObject({ task: 'g4', status: 'working' });
      state = 'done';
      expect(textOf(await s.ask(call(3, 'wait', { task: 'g4' })))).toEqual({ task: 'g4', status: 'done', text: 'Receipt 8103', branch: '', sha: '' });
      expect(methods.filter((m) => m === 'turn.run')).toHaveLength(1);
      expect(methods).not.toContain('board.list');
    } finally {
      await s.end();
    }
  });
});

/** The daemon's fleet as a fresh one reads, on the default limits. Every chat call is held to its request's room since
 *  2026-11-16 (#264, `call-room.ts`), and that room is read off the fleet: a fleet that threw ended each turn as it
 *  began, so the chat had no turn to serve and an ACP case waited for a prompt that never came. */
const FLEET: FrontOptions['fleet'] = () => ({ wip: { taken: 0, waiting: 0, limit: 1 }, reviews: { taken: 0, waiting: 0, limit: 1 }, view: { limits: DEFAULT_LIMITS, asked: 1, holds: 1, note: '', settings: {} }, quota: '' });

/** A real front and dispatcher, with a saved repo choice, a held model stream and no process, network or account. */
/** The level an ACP prompt names, or null where it names none. */
const effortSaid = (prompt: string): string | null => /Effort preference: (\w+)\./u.exec(prompt)?.[1] ?? null;

const chatRoom = (cwd: string, empty = false, options: { readonly open?: (ctx: CandidateContext) => Provider; readonly front?: Partial<FrontOptions>; readonly effort?: Effort | null } = {}) => {
  const h = bootHarness();
  let feed = channel<StreamEvent>();
  let running: Promise<Result<unknown, string>> | null = null;
  let runs = 0;
  const registry = createRegistry(empty ? [] : [...tools().list(), defineTool({
    name: 'probe', description: 'Observe the tool call’s own context.',
    schema: z.object({ write: z.boolean().default(false) }), permission: 'read', cost: 'free',
    permissionOf: (input) => input.write ? 'outward' : 'read',
    handler: (_input, ctx) => {
      runs += 1;
      return Promise.resolve(ok({ cwd: ctx.cwd, turnId: ctx.turnId, kind: ctx.turnKind, line: ctx.turnLine, door: ctx.turnDoor, stopped: ctx.signal?.aborted }));
    },
  })]);
  const tasks = { ...noTasks, effort: () => options.effort ?? null, resume: (taskId: string) => {
    h.bus.emit({ type: 'task.resumed', taskId });
    return Promise.resolve(ok(`resumed #${taskId}`));
  } };
  models.set(cwd, { provider: options.open ?? { ...offlineCandidate().open(), toolMode: 'managed', keepsHistory: true, stream: () => feed } });
  const elsewhere = createElsewhere({ store: h.store, config: () => DEFAULT_CONFIG, save: () => Promise.resolve() });
  const made = createFront({
    ...h, cwd, repo: '', tasks, registry, auth: NOTHING_SIGNED_IN, preferred: 'test:chat', segments: [],
    remember: () => Promise.resolve(), roles: () => ({ front: 'test:chat' }), chooseRole: () => Promise.resolve(),
    theme: () => 'clay', chooseTheme: () => Promise.resolve(0),
    offer: () => Promise.resolve(err('no repo in this fixture')),
    context: { servers: () => [], keep: () => Promise.resolve() },
    elsewhere,
    addEndpoint: () => Promise.resolve(ok([])), fleet: FLEET,
    ...options.front,
  });
  if (!made.ok) throw new Error(made.error);
  const front = made.value;
  const { handlers } = handlersFor({
    ...h, auth: NOTHING_SIGNED_IN, front, folder: cwd, mark: '', tasks, elsewhere, runner: null, quota: null, assign: null,
    adapters: [], terminals: [], theme: () => 'clay', stop: () => Promise.resolve(), grow: () => Promise.resolve(ok('same')), growing: () => null,
    sizes: { read: () => null, keep: () => Promise.resolve() },
    get prs(): never { throw new Error('this tool test does not use the PR road'); },
  });
  const callHandler = (method: string, params: unknown, signal?: AbortSignal) => handlers.get(method)?.(params, signal, AT_WINDOW) ?? Promise.resolve(err(`unexpected method ${method}`));
  const finish = async () => {
    feed.push({ type: 'delta', text: 'noted' });
    feed.push({ type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0 });
    feed.close();
    const done = running;
    running = null;
    return await done;
  };
  return {
    ...h, cwd, front, registry, handler: (params: unknown, signal?: AbortSignal) => callHandler('front.tools', params, signal), rpc: callHandler, runs: () => runs,
    type: (input: string) => { running = runTurn({ call: (method, params) => callHandler(method, params), onEvent: (l) => h.bus.subscribe(l) }, { input }); },
    start: async (door: 'here' | 'remote' = 'here', toolOwner: string | null = TOOL_OWNER) => {
      feed = channel<StreamEvent>();
      const started = nextEvent(h.bus, 'turn.started');
      running = callHandler('turn.run', { input: 'could you explain the implementation?', door, ...(toolOwner === null ? {} : { toolOwner }) });
      await started;
    },
    finish,
    result: () => {
      if (running === null) throw new Error('no chat turn is running');
      return running;
    },
    close: async () => { if (running !== null) await finish(); await front.close(); h.store.close(); models.delete(cwd); },
  };
};

describe('a `!` line', () => {
  it.each([
    ['the terminal', {}, 1],
    ['the command line', { via: 'say' }, 0],
    ['an agent', { via: 'mcp' }, 0],
    ['your phone', { via: 'slack' }, 0],
    ['your phone', { via: 'telegram', door: 'remote' }, 0],
    ['your phone', { door: 'remote' }, 0],
  ] as const)('from %s runs only where it was typed at the terminal, and is answered in words anywhere else', async (sender, how, runs) => {
    const room = chatRoom('/typed-line'), seen: string[] = [];
    room.bus.subscribe((e) => { seen.push(e.type); });
    vi.mocked(spawn).mockClear();
    try {
      const answer = await room.rpc('turn.run', { input: '!echo hello', ...how });
      const count = (type: string): number => seen.filter((t) => t === type).length;
      expect([vi.mocked(spawn).mock.calls.length, count('tool.called'), count('question.asked')]).toEqual([runs, runs, 0]);
      if (runs === 0) expect(JSON.stringify(answer)).toContain(sender === 'your phone' ? 'the `!` shell is not something a phone may do' : `this one came from ${sender}`);
    } finally { await room.close(); }
  });
});

/** The actual daemon handler, with the socket stood in; each MCP call gets its own attachment and close. */
const connected = (...rooms: readonly ReturnType<typeof chatRoom>[]) => {
  const calls: { readonly folder: string; readonly method: string; readonly params: unknown }[] = [];
  const closed = vi.fn();
  const connect = vi.fn((): Promise<Result<Client, string>> => {
    let folder = '';
    const gone = new AbortController();
    return Promise.resolve(ok({
      call: (method, params) => {
        calls.push({ folder, method, params });
        if (method === 'repo.attach') {
          const p = z.object({ cwd: z.string() }).parse(params);
          return Promise.resolve(rooms.some((room) => room.cwd === p.cwd) ? ok({ repo: '', folder: p.cwd, note: '' }) : err('folder refused'));
        }
        const room = rooms.find((r) => r.cwd === folder);
        return method === 'front.tools' && room ? room.handler(params, gone.signal) : Promise.resolve(err(`unexpected method ${method}`));
      },
      attach: (at) => { folder = at; }, onEvent: () => () => undefined, close: () => { closed(); gone.abort(); },
    }));
  });
  return { connect, calls, closed };
};

const connectedWorker = (room: ReturnType<typeof chatRoom>, bridge: ReturnType<typeof createToolBridge>) =>
  connected({ ...room, handler: frontToolsHandler({ front: room.front, workerTools: bridge }) });

/** A turn's owner file as a Briefy writes one: in a folder of its own under that Briefy's `tool-owners`. */
const ownerFileIn = async (owners: string): Promise<{ readonly file: string; readonly directory: string }> => {
  await makeHome(owners);
  const directory = await mkdtemp(join(owners, 'turn-'));
  const file = join(directory, 'owner');
  await writeFile(file, TOOL_OWNER, { mode: 0o600 });
  return { file, directory };
};

/** A turn's capability handed in-process: what makes this server that turn's bridge (`mcp.ts servesTools`). */
const chatOwner = (toolOwner = TOOL_OWNER) => ({ toolOwner });
/** Fails with a turn's own answer where it ends before its agent is prompted. */
const endedEarly = (room: Pick<ReturnType<typeof chatRoom>, 'result'>): Promise<never> => room.result().then((result) => { throw new Error(`ACP turn ended before prompting: ${JSON.stringify(result)}`); });
const openAcp = (ctx: CandidateContext): Provider => acpProvider({ ...ctx, bin: '/installed/agent', args: ['acp'] });

describe('the chat’s own tools over stdio', () => {
  it('cancels a worker browser request through its daemon connection and keeps later calls usable', async () => {
    const room = chatRoom('/cancelled-browser');
    const bridge = createToolBridge('/cancelled-browser');
    const entered = Promise.withResolvers<undefined>();
    const opening = Promise.withResolvers<Result<BrowserSession, string>>();
    const finished = Promise.withResolvers<undefined>();
    const page = fakeSession({ where: 'http://localhost:61570/' });
    const access: BrowserAccess = {
      session: () => { entered.resolve(undefined); return opening.promise; },
      goals: () => null, device: () => null,
      gate: () => ({ once: null, line: 'click the button', card: () => Promise.resolve(null) }),
    };
    const lease = bridge.register(['browser', 'probe'].map((name) => ({ name, description: name, inputSchema: {} })), async (name, _input, signal) => {
      if (name === 'probe') return ok({ content: [{ type: 'text', text: 'still connected' }] });
      try { return ok(await runBrowserTool(access, { action: 'click', selector: '#go' }, signal)); }
      finally { finished.resolve(undefined); }
    });
    lease.bind('browser-task');
    const s = await wired(connectedWorker(room, bridge), 0, { cwd: '/cancelled-browser', ...chatOwner(lease.owner) });
    try {
      s.send(call(71, 'browser', {}));
      await entered.promise;
      s.send({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 71 } });
      expect((await s.ask(call(72, 'probe', {})))['result']).toMatchObject({ content: [{ text: 'still connected' }] });
      opening.resolve(ok(page.session));
      await finished.promise;
      expect(page.pressed).toEqual([]);
      expect(s.bytes.some((line) => z.object({ id: z.number() }).parse(JSON.parse(line)).id === 71)).toBe(false);
      expect((await s.ask(call(73, 'browser', {})))['result']).toEqual({ content: [{ type: 'text', text: 'Todos — http://localhost:61570/\ntext' }] });
      expect(page.pressed).toEqual(['#go']);
    } finally { opening.resolve(ok(page.session)); await s.end(); lease.close(); await room.close(); }
  });

  it('aborts an active stdio request when the CLI closes its input', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const entered = Promise.withResolvers<AbortSignal | undefined>();
    const late = Promise.withResolvers<Result<unknown, string>>();
    const bytes: string[] = [];
    output.on('data', (data: Buffer) => bytes.push(data.toString('utf8')));
    const done = serveStdio({ name: 'fixture', eras: 'both', tools: [{ name: 'wait', description: 'held call', inputSchema: {} }], dispatch: (_name, _args, signal) => { entered.resolve(signal); return late.promise; } }, { input, output });
    input.write(`${JSON.stringify(call(81, 'wait', {}))}\n`);
    const signal = await entered.promise;
    input.end();
    await done;
    expect(signal?.aborted).toBe(true);
    late.resolve(ok('late answer'));
    expect(bytes).toEqual([]);
  });


  // A plan worker runs the installed CLI, its browser on this bridge (the owner, 2026-10-29).
  it('carries task-owned MCP images directly and refuses malformed results and revoked owners', async () => {
    const room = chatRoom('/r');
    const bridge = createToolBridge('/r');
    let reply: unknown = { content: [{ type: 'text', text: 'Task screenshot' }, { type: 'image', mimeType: 'image/png', data: 'aW1hZ2U=' }] };
    const dispatch = vi.fn(() => Promise.resolve(ok(reply)));
    const lease = bridge.register([{ name: 'browser', description: 'Task browser', inputSchema: { type: 'object' } }], dispatch);
    lease.bind('task-a');
    const daemon = connectedWorker(room, bridge);
    try {
      const s = await wired(daemon, 0, chatOwner(lease.owner));
      expect((await s.ask(call(1, 'browser', {})))['result']).toEqual(reply);
      reply = { content: [] };
      expect((await s.ask(call(2, 'browser', {})))['result']).toEqual({ isError: true, content: [{ type: 'text', text: 'worker tool returned an invalid MCP result' }] });
      lease.close();
      expect((await s.ask(call(3, 'browser', {})))['result']).toMatchObject({ isError: true });
      expect(dispatch).toHaveBeenCalledTimes(2);
      await s.end();
    } finally { lease.close(); await room.close(); }
  });

  // One with no effort chosen in Briefy, one with: the prompt names a level only where the person chose it here.
  it.each<[string, string, string[], Effort | null]>([['Cursor', '/installed/agent', ['acp'], null], ['Copilot', '/installed/copilot', ['--acp'], 'high']])('%s files a task through ACP’s private-file MCP bridge and streams its acknowledgement', async (_name, bin, args, effort) => {
    const git = vi.spyOn(worktree, 'gitIn').mockResolvedValue(ok('test-head'));
    const identity = vi.spyOn(worktree, 'ensureCommitIdentity').mockResolvedValue(ok('configured'));
    const declared = vi.spyOn(checks, 'declaredChecks').mockResolvedValue({ source: 'none', checks: [], note: 'no checks' });
    const cwd = process.cwd();
    const cli = acpProcess();
    const room = chatRoom(cwd, false, {
      open: (ctx) => acpProvider({ ...ctx, bin, args }),
      front: { repo: cwd },
      effort,
    });
    let bridge: Awaited<ReturnType<typeof wired>> | null = null;
    try {
      room.type('could you explain the implementation?');
      const prompt = await Promise.race([cli.prompts, endedEarly(room)]);
      const content = z.object({ prompt: z.array(z.object({ type: z.literal('text'), text: z.string() })) }).parse(prompt.params).prompt;
      expect(effortSaid(content.map((part) => part.text).join(''))).toBe(effort);
      const descriptor = z.object({ mcpServers: z.array(z.object({ name: z.string(), env: z.array(z.object({ name: z.string(), value: z.string() })) })) }).parse(cli.calls.find((c) => c.method === 'session/new')?.params).mcpServers[0];
      const file = descriptor?.env.find((e) => e.name === 'BRIEFY_TOOL_OWNER_FILE')?.value;
      if (file === undefined) throw new Error('ACP did not hand MCP its private file');
      vi.stubEnv('BRIEFY_TOOL_OWNER_FILE', file);
      bridge = await wired(connected(room), 0, { cwd });
      const response = await bridge.ask(call(1, 'delegate', { task: 'Add a greeting', doneWhen: ['The greeting is displayed'], constraints: [], mode: 'implement' }));
      const ack = z.string().parse(wordsOf(response));
      const rows = room.store.tasks();
      expect(rows.ok && rows.value.map((t) => t.brief)).toEqual(['Add a greeting\nDone when: The greeting is displayed']);
      const created = room.seen.filter((e) => e.type === 'task.created');
      expect(created).toHaveLength(1);
      cli.chunk(ack);
      cli.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } });
      expect(await room.finish()).toEqual(ok({ text: ack, task: created[0]?.taskId }));
      // The room's own turn: news is said beside it now, as a turn of its own (front-door E3), never inside its answer.
      const asked = room.seen.find((e) => e.type === 'turn.started' && e.input === 'could you explain the implementation?');
      const own = asked?.type === 'turn.started' ? asked.turnId : '';
      expect(room.seen.flatMap((e) => (e.type === 'turn.delta' && e.turnId === own ? [e.text] : [])).join('')).toBe(ack);
      expect(room.seen.filter((e) => e.type === 'tool.called').map((e) => e.name)).toEqual(['delegate']);
      expect(cli.spawn).toHaveBeenCalledExactlyOnceWith(bin, args, { cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
      // Between turns the kept bridge serves no turn's tools.
      expect(cli.child.kill).not.toHaveBeenCalled();
      expect(wordsOf(await bridge.ask(call(2, 'delegate', { task: 'Late', doneWhen: [], constraints: [], mode: 'implement' })))).not.toContain('#');
      expect(room.seen.filter((e) => e.type === 'task.created')).toHaveLength(1);
    } finally {
      await bridge?.end();
      vi.unstubAllEnvs();
      room.front.cancel();
      await room.close();
      git.mockRestore(); identity.mockRestore(); declared.mockRestore();
    }
  });

  it('refuses ACP shell calls on a remote turn before raising any permission card', async () => {
    const cli = acpProcess();
    // Its own folder: in a checkout with a change, the turn starts the project's check, which the stand-in never ends.
    const cwd = await tempDir();
    const room = chatRoom(cwd, false, { open: openAcp });
    try {
      await room.start('remote', null);
      const prompt = await cli.prompts;
      for (const [i, command] of ['pwd', 'git status', 'git log --oneline'].entries()) {
        const toolCallId = `remote-${String(i)}`;
        const toolCall = { toolCallId, kind: 'execute', title: 'Run command', rawInput: { command } };
        cli.tool({ sessionUpdate: 'tool_call', status: 'pending', ...toolCall });
        const response = await cli.request(toolCallId, 'session/request_permission', { sessionId: 's1', toolCall, options: [{ kind: 'allow_once', optionId: 'once' }] });
        expect(response.result).toEqual({ outcome: { outcome: 'cancelled' } });
      }
      expect(room.asker.pending()).toEqual([]);
      expect(room.seen.filter((e) => e.type === 'question.asked')).toEqual([]);
      cli.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } });
      expect(await room.finish()).toMatchObject({ ok: true });
    } finally { room.front.cancel(); await room.close(); }
  });

  it('traces an ACP edit allowed at auto-edits once and lets Ctrl-Z restore the file as it was before the turn', async () => {
    const cli = acpProcess();
    const cwd = await mkdtemp(join(tmpdir(), 'acp-edit-'));
    const file = join(cwd, 'greeting.txt');
    await writeFile(file, 'before\n');
    const room = chatRoom(cwd, false, { open: openAcp });
    try {
      room.type('could you explain the implementation?');
      const prompt = await cli.prompts;
      const toolCall = { toolCallId: 'edit1', title: 'Edit greeting', kind: 'edit', rawInput: { path: 'greeting.txt' }, locations: [{ path: file }] };
      cli.tool({ sessionUpdate: 'tool_call', ...toolCall, status: 'pending' }, 'another-session');
      expect(room.seen.filter((e) => e.type === 'tool.called')).toEqual([]);
      cli.tool({ sessionUpdate: 'tool_call', ...toolCall, status: 'pending' });
      // The owner, 2026-11-30 (D1/D2): an edit ^Z puts back runs with no card at auto-edits, on every route.
      const allowed = cli.request('edit', 'session/request_permission', { sessionId: 's1', toolCall, options: [{ kind: 'allow_once', optionId: 'once' }] });
      expect((await allowed).result).toEqual({ outcome: { outcome: 'selected', optionId: 'once' } });
      expect(room.asker.pending()).toEqual([]);
      cli.tool({ sessionUpdate: 'tool_call_update', toolCallId: 'edit1', status: 'in_progress' });
      await writeFile(file, 'after\n');
      const done = { sessionUpdate: 'tool_call_update', toolCallId: 'edit1', status: 'completed', rawOutput: 'changed greeting' };
      cli.tool(done);
      cli.tool(done);
      cli.send({ jsonrpc: '2.0', id: prompt.id, result: { stopReason: 'end_turn' } });
      expect(await room.finish()).toMatchObject({ ok: true });
      expect(room.seen.filter((e) => e.type === 'tool.called').map((e) => [e.callId, e.name, e.input])).toEqual([['edit1', 'edit', { path: 'greeting.txt' }]]);
      expect(room.seen.filter((e) => e.type === 'tool.result').map((e) => e.output)).toEqual(['changed greeting']);
      const edits = room.seen.filter((e) => e.type === 'chat.edited');
      expect(edits).toHaveLength(1);
      // The chat's own run goes with its turn's number, so ^Z knows one turn's files from another's (`core/undo.ts`).
      expect(edits[0]?.run).toEqual(expect.any(String));
      expect(await readFile(edits[0]?.kept ?? '', 'utf8')).toBe('before\n');
      const undo = lastUndo(room.seen);
      expect(undo).toMatchObject({ kind: 'call', method: 'chat.unedit' });
      if (undo.kind !== 'call') throw new Error('ACP edit has no undo');
      expect(await room.rpc(undo.method, undo.params)).toEqual(ok(file));
      expect(await readFile(file, 'utf8')).toBe('before\n');
      expect(lastUndo(room.seen)).toEqual({ kind: 'none', says: 'nothing to undo' });
    } finally { room.front.cancel(); await room.close(); await rm(cwd, { recursive: true, force: true }); }
  });

  it('lists the model’s exact registry and dispatches in its turn, with one attached connection per call', async () => {
    const room = chatRoom('/r');
    const daemon = connected(room);
    const { file, directory } = await ownerFileIn(paths.toolOwners);
    vi.stubEnv('BRIEFY_TOOL_OWNER_FILE', file);
    try {
      const s = await wired(daemon, 0);
      expect((await s.ask(call(0, 'probe', {})))['result']).toMatchObject({ isError: true, content: [{ text: 'no chat turn is running in this folder' }] });
      await room.start();
      expect(models.get('/r')?.context?.toolOwner?.()).toBe(TOOL_OWNER);
      expect(room.front.candidate).toBe('test:chat');
      expect(room.asker.pending()).toEqual([]);
      const listed = await s.ask({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: { _meta: META } });
      const specs = models.get('/r')?.context?.tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema }));
      expect(listed['result']).toMatchObject({ tools: specs });
      expect(JSON.stringify(room.front.tools().tools)).toBe(JSON.stringify(specs));
      expect(room.front.tools().tools.map((t) => t.name)).toEqual(room.registry.list().map((t) => t.name));
      expect(textOf(await s.ask(call(2, 'probe', {})))).toEqual({ cwd: '/r', turnId: 't1', kind: 'chat', line: 'could you explain the implementation?', door: 'here', stopped: false });
      expect(await models.get('/r')?.context?.dispatch('probe', {})).toEqual(ok({ cwd: '/r', turnId: 't1', kind: 'chat', line: 'could you explain the implementation?', door: 'here', stopped: false }));
      expect(wordsOf(await s.ask(call(3, 'act', { verb: 'resume', id: '7' })))).toBe('resumed #7');
      expect(room.runs()).toBe(2);
      expect(daemon.calls.map(({ folder, method }) => [folder, method])).toEqual([
        ['', 'repo.attach'], ['/r', 'front.tools'],
        ['', 'repo.attach'], ['/r', 'front.tools'],
        ['', 'repo.attach'], ['/r', 'front.tools'], ['/r', 'front.tools'],
        ['', 'repo.attach'], ['/r', 'front.tools'], ['/r', 'front.tools'],
      ]);
      expect(daemon.connect).toHaveBeenCalledTimes(4);
      expect(daemon.closed).toHaveBeenCalledTimes(4);
      const previousTurn = room.front.tools(TOOL_OWNER).turn ?? '';
      expect(await room.finish()).toMatchObject({ ok: true, value: { filed: ['7'] } });
      await room.start();
      expect(await room.handler({ action: 'call', owner: TOOL_OWNER, turn: previousTurn, name: 'probe', input: {} })).toEqual(err('this chat turn has ended or belongs to another folder'));
      expect(textOf(await s.ask(call(4, 'probe', {})))).toMatchObject({ turnId: 't2' });
      expect(room.runs()).toBe(3);
      expect(room.seen.filter((e) => e.type === 'tool.called').map((e) => [e.turnId, e.name])).toEqual([['t1', 'probe'], ['t1', 'probe'], ['t1', 'act'], ['t2', 'probe']]);
      await s.end();
      await rm(file);
      await expect(served({ cwd: '/r', connect: daemon.connect })).rejects.toThrow('ENOENT');
      expect(daemon.connect).toHaveBeenCalledTimes(5);
    } finally { vi.unstubAllEnvs(); await room.close(); await rm(directory, { recursive: true, force: true }); }
  });

  // 2026-11-15: a bench Briefy's eight bridges, started by the CLI without its home, attached to the daemon in ~/.briefy.
  it('serves only the Briefy that wrote its owner file, reaching its daemon and starting none', async () => {
    const elsewhere = await mkdtemp(join(tmpdir(), 'another-briefy-'));
    const foreign = await ownerFileIn(join(elsewhere, 'tool-owners'));
    const own = await ownerFileIn(paths.toolOwners);
    const start = vi.fn(() => Promise.resolve(err('a daemon would have been started')));
    const bridge = (reach: McpDeps['connect']): Promise<unknown> => served({ cwd: '/r', connect: start, reach });
    const silent = vi.fn(() => Promise.resolve(err('nothing answers')));
    const answering = vi.fn(scripted().connect);
    try {
      vi.stubEnv('BRIEFY_TOOL_OWNER_FILE', foreign.file);
      await expect(bridge(answering)).rejects.toThrow(`this chat’s tools belong to another Briefy: ${foreign.file} is not in ${paths.toolOwners}`);
      expect(answering).toHaveBeenCalledTimes(0);
      vi.stubEnv('BRIEFY_TOOL_OWNER_FILE', own.file);
      await expect(bridge(silent)).rejects.toThrow('cannot reach Briefy: the Briefy that opened this chat is not answering (nothing answers)');
      expect(silent).toHaveBeenCalledTimes(1);
      // Its own daemon answering is reached through the same door: the scripted one lists no registry.
      await expect(bridge(answering)).rejects.toThrow('front.tools returned an invalid registry');
      expect(answering).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledTimes(0);
    } finally { vi.unstubAllEnvs(); await rm(elsewhere, { recursive: true, force: true }); await rm(own.directory, { recursive: true, force: true }); }
  });

  it('uses the same permission cards, accepts only the person’s answer, and validates tool input', async () => {
    const room = chatRoom('/r');
    try {
      await room.start();
      const s = await wired(connected(room), 0, chatOwner());
      const question = nextEvent(room.bus, 'question.asked');
      const denied = s.ask(call(1, 'probe', { write: true }));
      await question;
      expect(room.runs()).toBe(0);
      const card = room.asker.pending()[0];
      expect(card?.options).toEqual(['y', 'n']);
      expect((await s.ask(call(2, 'question.answer', { questionId: card?.questionId, answer: 'y' })))['result']).toMatchObject({ isError: true, content: [{ text: 'no tool named question.answer' }] });
      expect(room.asker.pending()).toHaveLength(1);
      room.asker.answer(card?.questionId ?? '', 'n', 'owner');
      expect((await denied)['result']).toMatchObject({ isError: true, content: [{ text: 'denied by user: probe' }] });
      const allowedQuestion = nextEvent(room.bus, 'question.asked');
      const allowed = s.ask(call(3, 'probe', { write: true }));
      await allowedQuestion;
      room.asker.answer(room.asker.pending()[0]?.questionId ?? '', 'y', 'owner');
      expect((await allowed)['result']).toMatchObject({ isError: false });
      const invalid = await s.ask(call(4, 'probe', { write: 'yes' }));
      expect(invalid['result']).toMatchObject({ isError: true });
      expect(JSON.stringify(invalid['result'])).toContain('invalid input for probe');
      for (const input of [[], 'unusable', null, 7, false]) {
        const error = await models.get('/r')?.context?.dispatch('probe', input).then((r) => r.ok ? null : r.error);
        expect((await s.ask(call(10, 'probe', input)))['result']).toEqual({ isError: true, content: [{ type: 'text', text: error }] });
      }
      expect((await s.ask({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'probe' } }))['result']).toMatchObject({ isError: false });
      const lastQuestion = nextEvent(room.bus, 'question.asked');
      const late = s.ask(call(5, 'probe', { write: true }));
      await lastQuestion;
      await room.finish();
      expect((await late)['result']).toMatchObject({ isError: true, content: [{ text: 'tool call cancelled' }] });
      expect(room.asker.pending()).toEqual([]);
      expect(room.runs()).toBe(2);
      expect(room.seen.filter((e) => e.type === 'question.asked')).toHaveLength(3);
      await s.end();
    } finally { await room.close(); }
  });

  it('rejects another folder, another initiating client, and a switch turned off after discovery', async () => {
    const room = chatRoom('/r');
    const other = chatRoom('/s');
    const daemon = connected(room, other);
    try {
      await room.start('remote');
      await other.start();
      const s = await wired(daemon, 0, chatOwner());
      const turn = room.front.tools(TOOL_OWNER).turn ?? '';
      expect(turn).not.toBe('');
      expect((await room.handler({ action: 'list' }))).toEqual(ok({ tools: room.front.tools().tools, turn: null, news: true }));
      expect((await room.handler({ action: 'list', owner: OTHER_OWNER }))).toEqual(ok({ tools: room.front.tools().tools, turn: null, news: true }));
      expect(await room.handler({ action: 'call', turn, name: 'act', input: { verb: 'resume', id: '7' } })).toEqual(err('this chat turn has ended or belongs to another folder'));
      expect(await room.handler({ action: 'call', owner: OTHER_OWNER, turn, name: 'act', input: { verb: 'resume', id: '7' } })).toEqual(err('this chat turn has ended or belongs to another folder'));
      expect((await s.ask(call(1, 'probe', { folder: '/s' })))['result']).toMatchObject({ isError: true, content: [{ text: 'this chat turn has ended or belongs to another folder' }] });
      expect(textOf(await s.ask(call(2, 'probe', {})))).toMatchObject({ door: 'remote' });
      expect((await s.ask(call(3, 'probe', { folder: 'relative' })))['result']).toMatchObject({ isError: true, content: [{ text: 'folder must be an absolute path' }] });
      expect((await s.ask(call(4, 'probe', { folder: '/missing' })))['result']).toMatchObject({ isError: true, content: [{ text: 'cannot attach Briefy to /missing: folder refused' }] });
      await room.finish();
      await room.start('here', OTHER_OWNER);
      expect(models.get('/r')?.context?.toolOwner?.()).toBe(OTHER_OWNER);
      expect((await s.ask(call(5, 'probe', {})))['result']).toMatchObject({ isError: true, content: [{ text: 'no chat turn is running in this folder' }] });
      const current = await wired(daemon, 0, chatOwner(OTHER_OWNER));
      expect(textOf(await current.ask(call(6, 'probe', {})))).toMatchObject({ door: 'here' });
      expect([room.runs(), other.runs()]).toEqual([2, 0]);
      expect(daemon.closed).toHaveBeenCalledTimes(7);
      await Promise.all([s.end(), current.end()]);
    } finally { await room.close(); await other.close(); }
  });

  it('reports an empty registry, an idle front and a failed daemon to the caller', async () => {
    const empty = chatRoom('/empty', true);
    const idle = chatRoom('/idle');
    try {
      const none = await served({ cwd: '/empty', connect: connected(empty).connect, ...chatOwner() });
      expect(none.tools).toEqual([]);
      expect(none.instructions).toBe('No chat tools are available in this folder.');
      const s = await served({ cwd: '/idle', connect: connected(idle).connect, ...chatOwner() });
      expect(await s.dispatch('probe', {})).toEqual(err('no chat turn is running in this folder'));
      expect(idle.runs()).toBe(0);
      await expect(served({ cwd: '/idle', connect: () => Promise.resolve(err('daemon down')), ...chatOwner() })).rejects.toThrow('cannot reach Briefy: daemon down');
      await expect(served({ cwd: '/idle', connect: scripted().connect, ...chatOwner() })).rejects.toThrow('front.tools returned an invalid registry');
    } finally { await empty.close(); await idle.close(); }
  });

  it('refuses an old owner even when a replacement front has the same folder and turn number', async () => {
    const first = chatRoom('/same');
    await first.start();
    const turn = first.front.tools(TOOL_OWNER).turn ?? '';
    await first.close();
    const next = chatRoom('/same');
    try {
      await next.start();
      expect(await next.front.callTool({ action: 'call', owner: TOOL_OWNER, turn, name: 'probe', input: {} })).toEqual(err('this chat turn has ended or belongs to another folder'));
      expect(next.runs()).toBe(0);
    } finally { await next.close(); }
  });
});

/** One way a chat's own program reaches Briefy's tools: the texts its call was answered with. */
type Way = { readonly room: ReturnType<typeof chatRoom>; readonly probe: (id: number, input?: unknown) => Promise<readonly string[]>; readonly ends: () => void | Promise<void>; readonly over: () => Promise<void> };
const answerTexts = (reply: Record<string, unknown>): readonly string[] => z.object({ result: z.object({ content: z.array(z.object({ type: z.literal('text'), text: z.string() })) }) }).parse(reply).result.content.map((c) => c.text);
const bridged = async (room: ReturnType<typeof chatRoom>): Promise<Pick<Way, 'probe' | 'over'>> => {
  const s = await wired(connected(room), 0, { ...chatOwner(), cwd: room.cwd });
  return { probe: async (id, input = {}) => answerTexts(await s.ask(call(id, 'probe', input))), over: s.end };
};
const WAYS: Readonly<Record<string, () => Promise<Way>>> = {
  'a CLI linked to its chat, over that link': async () => {
    const cli = linkCli(), room = chatRoom('/r', false, { open: cli.open });
    await room.start();
    return { room, probe: async (id, input = {}) => answerTexts(await cli.mcp(call(id, 'probe', input))), ends: cli.ends, over: () => Promise.resolve() };
  },
  'Codex, over briefy mcp': async () => {
    const room = chatRoom('/r');
    await room.start();
    return { room, ends: () => undefined, ...(await bridged(room)) };
  },
  'Codex, its tools declared to it': async () => {
    const room = chatRoom('/r');
    await room.start();
    const ctx = models.get('/r')?.context;
    if (ctx === undefined) throw new Error('no chat');
    const answers = codexDynamicAnswer(ctx.tools, ctx.dispatch);
    return { room, ends: () => undefined, over: () => Promise.resolve(), probe: async (_id, input = {}) => z.object({ contentItems: z.array(z.object({ type: z.literal('inputText'), text: z.string() })) }).parse(await answers('item/tool/call', { tool: 'probe', arguments: input })).contentItems.map((c) => c.text) };
  },
  'ACP, over briefy mcp': async () => {
    // A folder that is there: an ACP turn looks for its own before it starts its agent.
    const asked = channel<unknown>(), cli = acpAgent((m) => { asked.push(m.id); }), room = chatRoom(await tempDir(), false, { open: openAcp }), prompts = asked[Symbol.asyncIterator]();
    await room.start();
    // With words: a chat turn that ends with none is asked for its answer again.
    const ends = async (): Promise<void> => {
      const next = await Promise.race([prompts.next(), endedEarly(room)]);
      cli.chunk('noted');
      cli.send({ jsonrpc: '2.0', id: next.done === true ? null : next.value, result: { stopReason: 'end_turn' } });
    };
    return { room, ends, ...(await bridged(room)) };
  },
};

describe('news of the work, while a chat whose program runs its own tools is answering', () => {
  it.each(Object.entries(WAYS))('goes beside its next call’s answer, once, on %s', async (_name, open) => {
    const way = await open(), { room } = way;
    vi.mocked(stateNow).mockClear();
    const news = async (taskId: string): Promise<void> => {
      const said = new Promise<void>((done) => { const off = room.bus.subscribe((e) => { if (e.type === 'turn.done' && e.turnId !== 't1') { off(); done(); } }); });
      room.bus.emit({ type: 'task.failed', taskId, message: 'verifier: red' });
      await said;
    };
    try {
      expect(await way.probe(1)).toHaveLength(1);
      await news('21');
      // An answer that is an error carries none: the next one does.
      expect(await way.probe(2, { write: 'not a boolean' })).toHaveLength(1);
      const [found = '', beside = '', ...more] = await way.probe(3);
      expect(JSON.parse(found)).toMatchObject({ cwd: room.cwd, turnId: 't1' });
      expect(beside).toMatch(/^\[From Briefy itself.*nothing the user said\]\nevent: task #21 failed — verifier: red/u);
      expect(more).toEqual([]);
      expect(await way.probe(4)).toHaveLength(1);
      // Its row holds the tool's answer alone, and the news was drawn as it landed, once.
      expect(JSON.stringify(room.seen.filter((e) => e.type === 'tool.result'))).not.toMatch(/From Briefy|#21/u);
      expect(room.seen.filter((e) => e.type === 'turn.started' && e.input.includes('#21'))).toHaveLength(1);
      await news('22');
      await way.ends();
      expect(await room.finish()).toMatchObject({ ok: true });
      await room.start();
      await way.ends();
      expect(await room.finish()).toMatchObject({ ok: true });
      // The next turn's own message says what no call carried, and nothing a call did.
      const [told, ...again] = vi.mocked(stateNow).mock.calls.map((c) => c[2]);
      expect(again).toEqual([]);
      expect(told).toHaveLength(1);
      expect(told?.[0]).toContain('#22');
    } finally { room.front.cancel(); await way.over(); await room.close(); }
  });
});
