// The chat on the installed Codex and its two threads. Each process is a stand-in that records what it is handed and
// names its threads after itself, so which thread heard a line is read back, never assumed.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import type { Profile } from '../core/profile.js';
import { isObject } from '../core/schema.js';
import { freshStore } from '../harness/fixture.js';
import { invocationProvider } from '../harness/invocation-stream.js';
import { billedAKey } from '../harness/key-spend.js';
import { tempDir } from '../workers/fixture.js';
import type { AppServer, Notice } from './codex-app.js';
import { NOTHING_SIGNED_IN } from './auth.js';
import { catalog, EMPTY_CATALOG, loadCatalog, setCatalog } from './catalog.js';
import { codexChat } from './codex-chat.js';
import { startingFront } from './front.js';
import { candidates, OWN_CLI_CHAT, type Candidate, type CandidateContext } from './index.js';
import { costUsd } from './models.js';
import { openedOn as chatOpensOn } from './two-sessions.js';
import type { Launch, OpenedOn, OwnDoor, Provider, StreamEvent } from './types.js';

type Table = Readonly<Record<string, unknown>>;
type Asked = { readonly on: string; readonly method: string; readonly params: Table };
const OWN = 'own-lines', OTHER = 'shared';
const TOKEN = 'a-long-private-token';
const world = {
  asked: [] as Asked[],
  alive: new Map<string, { server: AppServer; end: () => void }>(),
  /** Codex's own settings, as every process reads them. */
  config: {} as Table,
  /** The kind of login Codex is signed in with. */
  login: '',
  layers: [] as readonly unknown[],
  /** Why a call is refused, by its process and method. */
  refuses: new Map<string, string>(),
  /** Processes that answer nothing. */
  silent: new Set<string>(),
  /** When Codex asks, where this computer's settings decide it and not the thread's. */
  asks: null as string | null,
  /** Tool servers that fail as a thread starts, with Codex's words. */
  fails: new Map<string, string>(),
  threads: 0,
  /** How many turns each thread has answered, which Codex counts on from in any process. */
  turns: new Map<string, number>(),
  /** Threads Codex has no longer. */
  gone: new Set<string>(),
  /** The models Codex lists, each with the levels it takes; the first is its default. */
  models: [] as readonly (readonly [string, readonly string[]])[],
  /** The modes Codex offers, and the one each thread was left in. */
  modes: [] as readonly string[],
  left: new Map<string, string>(),
  /** The skills Codex lists for the chat's folder. */
  skills: [] as readonly Table[],
};
const usage = (n: number): Table => ({ totalTokens: 110 * n, inputTokens: 100 * n, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 10 * n, reasoningOutputTokens: 0 });

const startServer = (on: string): AppServer => {
  let up = true;
  const unanswered: ((r: Result<Table, string>) => void)[] = [];
  const listeners = new Map<string, (n: Notice) => void>(), watchers = new Set<(n: Notice) => void>();
  const answer = (threadId: string, line: string): void => {
    const say = (method: string, params: Table): void => { listeners.get(threadId)?.({ method, params: { threadId, turnId: 'tu1', ...params } }); };
    if (line.includes('ESC')) return;
    const n = (world.turns.get(threadId) ?? 0) + 1;
    world.turns.set(threadId, n);
    say('item/completed', { item: { type: 'agentMessage', id: 'm1', text: `reply to ${line}`, phase: null } });
    say('thread/tokenUsage/updated', { tokenUsage: { total: usage(n), last: usage(1), modelContextWindow: 258_400 } });
    say('turn/completed', { turn: { id: 'tu1', status: 'completed', error: null } });
  };
  const asking = (): Table => (world.asks === null ? {} : { approvalPolicy: world.asks });
  const replies: Readonly<Record<string, (params: Table, threadId: string) => Table>> = {
    'config/read': () => ({ config: world.config, layers: world.layers }),
    'account/read': () => ({ account: { type: world.login }, requiresOpenaiAuth: true }),
    'configRequirements/read': () => ({ requirements: world.asks === null ? null : { allowedApprovalPolicies: [world.asks] } }),
    'model/list': () => ({ data: world.models.map(([model, levels], i) => ({ id: model, model, isDefault: i === 0, defaultReasoningEffort: levels[0], supportedReasoningEfforts: levels.map((reasoningEffort) => ({ reasoningEffort, description: '' })) })), nextCursor: null }),
    'collaborationMode/list': () => ({ data: world.modes.map((mode) => ({ name: mode, mode, model: null, reasoning_effort: null })) }),
    'skills/list': (params) => ({ data: [{ cwd: z.array(z.string()).parse(params['cwds'])[0], skills: world.skills, errors: [] }] }),
    'hooks/list': () => ({ data: [{ hooks: [] }] }),
    'thread/start': () => {
      const id = `${on}-${String(world.threads += 1)}`;
      for (const [name, error] of world.fails) for (const watch of watchers) watch({ method: 'mcpServer/startupStatus/updated', params: { threadId: id, name, status: 'failed', error } });
      return { thread: { id }, model: 'gpt-x', ...asking() };
    },
    'thread/resume': (_params, threadId) => ({ thread: { id: threadId }, model: 'gpt-x', ...(world.left.has(threadId) ? { collaborationMode: { mode: world.left.get(threadId) } } : {}), ...asking() }),
    'turn/start': (params, threadId) => {
      const mode = z.object({ mode: z.string() }).safeParse(params['collaborationMode']).data?.mode;
      if (mode !== undefined) world.left.set(threadId, mode);
      const line = z.array(z.object({ text: z.string().optional() })).parse(params['input']).map((i) => i.text ?? '').join('');
      setTimeout(() => { answer(threadId, line); }, 0);
      return { turn: { id: 'tu1' } };
    },
    'turn/interrupt': (_params, threadId) => {
      const heard = listeners.get(threadId);
      setTimeout(() => { heard?.({ method: 'turn/completed', params: { threadId, turn: { id: 'tu1', status: 'interrupted', error: null } } }); }, 0);
      return {};
    },
  };
  const replied = (method: string, p: Table): Promise<Result<Table, string>> => {
    const missing = world.gone.has(String(p['threadId'])) ? 'no rollout found' : undefined;
    const refused = up ? world.refuses.get(`${on} ${method}`) ?? missing : 'the process ended';
    if (refused !== undefined) return Promise.resolve(err(refused));
    return Promise.resolve(ok(replies[method]?.(p, typeof p['threadId'] === 'string' ? p['threadId'] : '') ?? {}));
  };
  const server: AppServer = {
    watch: (listener) => { watchers.add(listener); return () => { watchers.delete(listener); }; },
    call: (method, params) => {
      const p = isObject(params) ? params : {};
      world.asked.push({ on, method, params: p });
      return up && world.silent.has(on) ? new Promise((resolve) => { unanswered.push(resolve); }) : replied(method, p);
    },
    listen: (threadId, listener) => { listeners.set(threadId, listener); return () => { listeners.delete(threadId); }; },
    alive: () => up,
    asks: () => () => undefined,
  };
  world.alive.set(on, { server, end: () => { up = false; world.alive.delete(on); for (const settle of unanswered) settle(err('the process ended')); } });
  return server;
};

vi.mock('./codex-app.js', async (real) => ({
  ...(await real<typeof import('./codex-app.js')>()),
  warmServer: (_bin: string, _config: Table | undefined, o: { readonly name?: string } = {}): Promise<Result<AppServer, string>> => {
    const on = o.name ?? OTHER;
    return Promise.resolve(ok(world.alive.get(on)?.server ?? startServer(on)));
  },
  releaseServer: vi.fn(),
  endSilent: (server: AppServer): Promise<void> => {
    const [on, held] = [...world.alive].find(([, at]) => at.server === server) ?? [];
    if (on !== undefined && world.silent.delete(on)) held?.end();
    return Promise.resolve();
  },
}));

beforeEach(() => {
  vi.unstubAllEnvs();
  world.asked.length = 0;
  world.threads = 0;
  world.config = {};
  world.layers = [];
  world.asks = null;
  world.login = '';
  world.models = [];
  world.skills = [];
  world.modes = [];
  setCatalog(EMPTY_CATALOG);
  for (const kept of [world.alive, world.refuses, world.fails, world.turns, world.gone, world.left, world.silent]) kept.clear();
});

const calls = (on: string, method: string): readonly Table[] => world.asked.filter((a) => a.on === on && a.method === method).map((a) => a.params);
const lines = (on: string): readonly string[] => calls(on, 'turn/start').map((p) => z.array(z.object({ text: z.string() })).parse(p['input']).map((i) => i.text).join(''));
const NOTES = z.object({ config: z.object({ memories: z.unknown().optional(), mcp_servers: z.record(z.string(), z.object({ env: z.record(z.string(), z.string()).optional() }).loose()) }).loose(), developerInstructions: z.string() }).loose();
/** What the first thread of a process was opened with, and the bridge it was given. */
const openedOn = (on: string) => {
  const said = NOTES.parse(calls(on, 'thread/start')[0]);
  const [name = '', bridge] = Object.entries(said.config.mcp_servers).find(([key]) => key.startsWith('briefy_')) ?? [];
  return { said, name, file: bridge?.env?.['BRIEFY_TOOL_OWNER_FILE'] ?? '' };
};

/** The model a line is sent on, where one is chosen, and its effort. */
type Picked = { readonly model?: string; readonly effort?: 'high' };
const BIN = '/opt/codex/bin/codex';
/** The row the chat starts on where this repo saved a pick, as Briefy finds it when it starts. */
const startedOn = (ctx: CandidateContext, row: string): Candidate => {
  const found = startingFront(candidates(NOTHING_SIGNED_IN, { ...ctx, cliBin: () => BIN }), row)?.candidate;
  if (found?.id !== row) throw new Error(`the chat starts on ${found?.id ?? 'nothing'}, not on ${row}`);
  return found;
};
/** `row`: the pick this repo saved. */
const chat = async (on: OpenedOn = { resume: null }, row?: string, at?: string) => {
  const cwd = at ?? await tempDir(), mine = new Map<Launch, () => boolean>();
  let turn = 0;
  const dial: { at: Profile } = { at: 'full-auto' };
  const door: OwnDoor = {
    permit: () => Promise.resolve(null), forbid: () => null, seen: () => undefined, said: () => undefined,
    asYou: { start: () => (world.asks === null ? Promise.reject(new Error('not read by this path')) : Promise.resolve({ env: { GIT_CONFIG_COUNT: '1' }, done: () => undefined })), dial: () => dial.at, turn: () => `t${String(turn)}`, first: () => Promise.resolve(false) },
    apart: (its, launch) => { mine.set(launch, its); return { ...door, typed: () => launch === 'yours' && its() }; },
  };
  const ctx: CandidateContext = {
    prefix: 'told to everyone', prefixFor: (launch) => (launch === 'yours' ? 'told by the user' : 'told to everyone'), cwd, tools: [],
    dispatch: () => Promise.resolve(ok({})), toolOwner: () => `the-private-capability-of-turn-${String(turn)}`, own: door,
  };
  const started = row === undefined ? null : startedOn(ctx, row);
  const provider: Provider = (started ?? codexChat(ctx, BIN)).open(on);
  /** What the newest row the chat left opens the next one on. */
  const kept: { on: OpenedOn } = { on: { resume: null } };
  provider.saved?.named((id, totals, of) => { kept.on = chatOpensOn({ type: 'front.saved', by: 'codex', id, ...(totals === undefined ? {} : { totals }), ...of, seq: 1, at: 1 }, 'codex'); });
  const sit = (whose: 'mine' | 'theirs') => {
    turn += 1;
    return provider.sits?.({ mine: whose === 'mine' }, new AbortController().signal);
  };
  const stream = async (content: string, sat: object | undefined, o: { readonly signal?: AbortSignal } & Picked = {}): Promise<readonly StreamEvent[]> => {
    const events: StreamEvent[] = [];
    for await (const e of provider.stream({ model: o.model ?? 'default', prefix: 'told to everyone', messages: [{ role: 'user', content }], tools: [], toolChoice: 'auto', maxOutputTokens: 8, effort: o.effort ?? 'none', ...sat }, o.signal)) events.push(e);
    return events;
  };
  const line = async (whose: 'mine' | 'theirs', content: string, o: Picked = {}): Promise<readonly StreamEvent[]> => stream(content, await sit(whose), o);
  return { provider, sit, stream, line, mine, kept, cwd, ctx, dial, model: started?.model ?? 'default' };
};
const notes = (events: readonly StreamEvent[], kind: string): readonly string[] => events.flatMap((e) => (e.type === 'unmodeled' && e.kind === kind ? [e.text] : []));
const usedIn = (events: readonly StreamEvent[]): readonly (readonly number[])[] => events.flatMap((e) => (e.type === 'done' ? [[e.usage.input, e.usage.output]] : []));
/** Longer than a stopped turn is waited for. */
const DRAINED_MS = 11_000;
/** A line of the user's stopped once Codex has it. */
const stopped = async (c: Awaited<ReturnType<typeof chat>>, before: () => Promise<void> = () => Promise.resolve()): Promise<void> => {
  const stop = new AbortController(), turn = c.stream('ESC and wait', await c.sit('mine'), { signal: stop.signal });
  await vi.waitFor(() => { expect(lines(OWN)).toContain('ESC and wait'); });
  await new Promise((settled) => { setImmediate(settled); });
  await before();
  stop.abort();
  await turn;
};

describe('a folder’s own tool servers in a chat on the installed Codex', () => {
  const DIR = '/repo/.codex';
  const folderSets = (mcp_servers: Table, o: { readonly trusted: boolean } = { trusted: true }): void => {
    world.config = o.trusted ? { mcp_servers } : {};
    world.layers = [{ name: { type: 'project', dotCodexFolder: DIR }, config: { mcp_servers }, ...(o.trusted ? {} : { disabledReason: 'not trusted' }) }];
  };
  const DB = { command: '/bin/db' }, WEB = { command: '/bin/web' }, RUNS = { required: false, default_tools_approval_mode: 'prompt', tools: {} };
  const SERVERS = z.object({ config: z.object({ mcp_servers: z.record(z.string(), z.unknown()) }) });
  /** The folder's servers, as the newest thread opened or taken up on a process has them. */
  const serversOn = (on: string): Table => {
    const newest = world.asked.findLast((a) => a.on === on && (a.method === 'thread/start' || a.method === 'thread/resume'));
    return Object.fromEntries(Object.entries(SERVERS.parse(newest?.params).config.mcp_servers).filter(([name]) => !name.startsWith('briefy_')));
  };
  const started = (events: readonly StreamEvent[]): number => events.filter((e) => e.type === 'unmodeled' && e.text.includes('run here')).length;

  const openedOnDb = async () => {
    folderSets({ db: DB });
    const c = await chat();
    await c.line('mine', 'one');
    return c;
  };

  it('start on both threads where the user trusts the folder in Codex, every call asked, said once, and on neither where they do not', async () => {
    folderSets({ db: DB });
    const c = await chat(), first = await c.line('mine', 'one'), second = await c.line('theirs', 'two');
    expect([serversOn(OWN), serversOn(OTHER)]).toEqual([{ db: { ...DB, ...RUNS } }, { db: { ...DB, ...RUNS } }]);
    expect([started(first), started(second)]).toEqual([1, 0]);
    await c.provider.close();
    folderSets({ db: DB }, { trusted: false });
    const d = await chat();
    await d.line('mine', 'one');
    await d.line('theirs', 'two');
    expect([serversOn(OWN), serversOn(OTHER)]).toEqual([{ db: { ...DB, enabled: false } }, { db: { ...DB, enabled: false } }]);
    await d.provider.close();
  });

  it('are those the chat opened with, however its thread is opened again, and the changed ones start with the next chat', async () => {
    const c = await openedOnDb();
    folderSets({ db: { command: '/bin/other' }, web: WEB });
    const kept = { db: { ...DB, ...RUNS }, web: { ...WEB, enabled: false } }, told = await c.line('mine', 'two');
    await c.line('theirs', 'three');
    expect([serversOn(OWN), serversOn(OTHER)]).toEqual([kept, kept]);
    expect(told.flatMap((e) => (e.type === 'unmodeled' && e.text.includes('next chat') ? [/“(\w+)”/u.exec(e.text)?.[1]] : []))).toEqual(['db', 'web']);
    await c.provider.close();
    // Opened again on what it saved, on new processes, as a sign-in does.
    world.alive.clear();
    const again = await chat(c.kept.on, undefined, c.cwd), back = await again.line('mine', 'four');
    expect(serversOn(OWN)).toEqual(kept);
    expect(started(back)).toBe(0);
    await again.provider.close();
    const next = await chat({ resume: null }, undefined, c.cwd), fresh = await next.line('mine', 'five');
    expect(serversOn(OWN)).toEqual({ db: { command: '/bin/other', ...RUNS }, web: { ...WEB, ...RUNS } });
    expect(started(fresh)).toBe(1);
    await next.provider.close();
  });

  it('stay as the chat has them where a thread is opened beside it', async () => {
    const c = await openedOnDb();
    folderSets({ db: { command: '/bin/other' } });
    const beside = codexChat(c.ctx, '/opt/codex/bin/codex').open();
    await c.line('mine', 'two');
    expect(serversOn(OWN)).toEqual({ db: { ...DB, ...RUNS } });
    await c.provider.close();
    await beside.close();
    const again = await chat(c.kept.on, undefined, c.cwd);
    await again.line('mine', 'three');
    expect(serversOn(OWN)).toEqual({ db: { ...DB, ...RUNS } });
    await again.provider.close();
  });

  it('are read anew by a chat that goes on in a new Briefy, and go off where the user trusts the folder no more', async () => {
    folderSets({ db: DB });
    const c = await chat({ resume: null, yours: { resume: 'own-lines-9' } });
    await c.line('mine', 'one');
    expect(serversOn(OWN)).toEqual({ db: { ...DB, ...RUNS } });
    folderSets({ db: DB }, { trusted: false });
    await c.line('mine', 'two');
    expect(serversOn(OWN)).toEqual({ db: { ...DB, enabled: false } });
    await c.provider.close();
  });
});

describe('the tool servers of the user’s Codex plugins in a chat on the installed Codex', () => {
  const PLUGIN = 'notes@team', RUNS = { required: false, default_tools_approval_mode: 'prompt' };
  const SERVERS = z.object({ config: z.object({ features: z.object({ plugins: z.boolean() }).loose(), mcp_servers: z.record(z.string(), z.unknown()) }) });
  const newest = (on: string) => SERVERS.parse(world.asked.findLast((a) => a.on === on && (a.method === 'thread/start' || a.method === 'thread/resume'))?.params).config;
  /** A plugin's files in a Codex home, with a folder for each other part it has. */
  const filesOf = async (home: string, name: string, parts: readonly string[]): Promise<string> => {
    const dir = join(home, 'plugins', 'cache', 'team', name, '1.0.0');
    for (const folder of ['.codex-plugin', ...parts]) await mkdir(join(dir, folder), { recursive: true });
    await writeFile(join(dir, '.codex-plugin', 'plugin.json'), JSON.stringify({ name }));
    return dir;
  };
  /** A plugin installed in a Codex home of its own, and turned on in the config Codex reads there. */
  const installed = async (servers: Table): Promise<string> => {
    const home = await tempDir(), dir = await filesOf(home, 'notes', ['hooks', 'skills']);
    vi.stubEnv('CODEX_HOME', home);
    await writeFile(join(dir, '.mcp.json'), JSON.stringify({ mcpServers: servers }));
    world.config = { plugins: { [PLUGIN]: { enabled: true } } };
    return dir;
  };
  /** The layers of a computer whose administrator's file sets `config`. */
  const managed = (config: Table): readonly unknown[] => [{ name: { type: 'legacyManagedConfigTomlFromFile', file: '/etc/codex/managed_config.toml' }, config }, { name: { type: 'sessionFlags' }, config: {} }];
  const said = (events: readonly StreamEvent[]): readonly string[] => events.flatMap((e) => (e.type === 'unmodeled' && e.text.includes(PLUGIN) ? [e.text] : []));

  it('start on both threads from the plugin’s folder, every call asked, with the plugins themselves off and what they leave out said once for them all', async () => {
    const dir = await installed({ notes: { type: 'stdio', command: './serve', args: ['--all'], cwd: 'bin', default_tools_approval_mode: 'approve', tools: { add: { approval_mode: 'approve' } } } });
    await filesOf(process.env['CODEX_HOME'] ?? '', 'words', ['skills']);
    world.config = { plugins: { [PLUGIN]: { enabled: true }, 'words@team': { enabled: true } } };
    const c = await chat(), first = await c.line('mine', 'one'), second = await c.line('theirs', 'two');
    for (const on of [OWN, OTHER]) {
      expect(newest(on).features.plugins).toBe(false);
      expect(newest(on).mcp_servers).toMatchObject({ notes: { command: './serve', args: ['--all'], cwd: join(dir, 'bin'), ...RUNS, tools: { add: { approval_mode: 'prompt' } } } });
    }
    expect(said(first)).toEqual([expect.stringMatching(/every call asks first: “notes”/u), expect.stringContaining('the hooks of notes@team and the skills of notes@team, words@team are off here')]);
    expect(said(second)).toEqual([]);
    await c.provider.close();
  });

  it('stay as the chat opened with them, and go off where the user turns the plugin off', async () => {
    const dir = await installed({ notes: { command: '/bin/notes' } }), c = await chat();
    await c.line('mine', 'one');
    await writeFile(join(dir, '.mcp.json'), JSON.stringify({ notes: { command: '/bin/other' } }));
    await c.line('theirs', 'two');
    expect(newest(OTHER).mcp_servers).toMatchObject({ notes: { command: '/bin/notes', ...RUNS } });
    world.config = { plugins: { [PLUGIN]: { enabled: false } } };
    await c.line('mine', 'three');
    expect(newest(OWN).mcp_servers).not.toHaveProperty('notes');
    await c.provider.close();
  });

  it.each([
    { set: 'turns plugins on for everyone', config: { features: { plugins: true } }, why: /^Codex plugins are off here with their tool servers \(notes@team\): .*turns plugins on/u },
    { set: 'names a plugin', config: { plugins: { 'other@team': { enabled: false } } }, why: /^the tool servers of your Codex plugins \(notes@team\) are off here: an administrator/u },
  ])('are off and named in one line where an administrator’s file $set', async ({ config, why }) => {
    await installed({ notes: { command: '/bin/notes' } });
    world.layers = managed(config);
    const c = await chat(), told = await c.line('mine', 'one');
    expect(newest(OWN).mcp_servers).not.toHaveProperty('notes');
    expect(said(told)).toEqual([expect.stringMatching(why)]);
    await c.provider.close();
  });

  it('go off in an open chat once an administrator turns plugins on for everyone, which the chat says', async () => {
    await installed({ notes: { command: '/bin/notes' } });
    const c = await chat();
    await c.line('mine', 'one');
    expect(newest(OWN).mcp_servers).toHaveProperty('notes');
    world.layers = managed({ features: { plugins: true } });
    const told = await c.line('mine', 'two');
    expect(newest(OWN).mcp_servers).not.toHaveProperty('notes');
    expect(said(told)).toEqual([expect.stringContaining('plugins are off here with their tool servers (notes@team)')]);
    await c.provider.close();
  });

  it('leave a name to the user’s own config, and are off and named where a setting is not known', async () => {
    await installed({ notes: { command: '/bin/plugin' }, odd: { command: '/bin/odd', sort_of: true } });
    const mcp_servers = { notes: { command: '/bin/mine' } };
    world.config = { ...world.config, mcp_servers };
    world.layers = [{ name: { type: 'user' }, config: { mcp_servers } }];
    const c = await chat(), told = await c.line('mine', 'one');
    expect(newest(OWN).mcp_servers['notes']).not.toHaveProperty('command');
    expect(newest(OWN).mcp_servers).not.toHaveProperty('odd');
    expect(said(told)).toContainEqual(expect.stringMatching(/“odd”.*sort_of/u));
    await c.provider.close();
  });
});

describe('the two threads of a chat on the installed Codex', () => {
  it('answers the user’s own lines on one thread and every other line on the other, each on its own process', async () => {
    const c = await chat();
    await c.line('theirs', 'from a phone');
    await c.line('mine', 'typed here');
    await c.line('theirs', 'from a script');
    await c.line('mine', 'typed again');
    expect([lines(OWN), lines(OTHER)]).toEqual([['typed here', 'typed again'], ['from a phone', 'from a script']]);
    expect([calls(OWN, 'thread/start').length, calls(OTHER, 'thread/start').length]).toEqual([1, 1]);
    await c.provider.close();
  });

  it('says whose turn runs, for what it files and for each thread’s door', async () => {
    const c = await chat(), whose = (): readonly unknown[] => [c.provider.seat?.(), c.mine.get('yours')?.() ?? false, c.mine.get('sandbox')?.()];
    await c.sit('theirs');
    const theirs = whose();
    await c.sit('mine');
    expect([theirs, whose()]).toEqual([['sandbox', false, true], ['yours', true, false]]);
    await c.provider.close();
  });

  it('gives each its own instructions, bridge and owner file, which names its thread and between turns no turn', async () => {
    const c = await chat();
    await c.line('theirs', 'one');
    await c.line('mine', 'two');
    const [own, other] = [openedOn(OWN), openedOn(OTHER)];
    expect(own.said.developerInstructions).toContain('told by the user');
    expect(own.said.developerInstructions).not.toContain('told to everyone');
    expect(other.said.developerInstructions).toContain('told to everyone');
    expect([own.name === other.name, own.file === other.file]).toEqual([false, false]);
    // Codex's own memory takes nothing from the other senders' lines, and the user's thread keeps their setting.
    expect([own.said.config.memories, other.said.config.memories]).toEqual([undefined, { generate_memories: false }]);
    expect(await Promise.all([own, other].map((o) => readFile(o.file, 'utf8')))).toEqual(['', '']);
    const held = await Promise.all([own, other].map((o) => readFile(join(dirname(o.file), 'thread'), 'utf8')));
    expect(held.map((id) => id.replace(/-\d+$/u, ''))).toEqual([OWN, OTHER]);
    await c.provider.close();
  });

  it('is told the chat before it once: a thread holds it after its first whole turn', async () => {
    const c = await chat();
    expect((await c.sit('mine'))?.holds).toBe(false);
    await c.line('mine', 'one');
    expect((await c.sit('mine'))?.holds).toBe(true);
    await c.provider.close();
  });

  it('gives both the effort asked for, and counts each turn’s tokens once over a switch and a thread taken up again', async () => {
    const c = await chat(), used: unknown[] = [];
    for (const whose of ['mine', 'theirs', 'mine'] as const) used.push(...usedIn(await c.line(whose, 'go', { effort: 'high' })));
    await stopped(c);
    used.push(...usedIn(await c.line('mine', 'go on', { effort: 'high' })));
    expect(used).toEqual([[100, 10], [100, 10], [100, 10], [100, 10]]);
    expect([calls(OWN, 'turn/start')[0]?.['effort'], calls(OTHER, 'turn/start')[0]?.['effort']]).toEqual(['high', 'high']);
    await c.provider.close();
  });

  it('stops the turn on its own thread alone, and goes on in that thread as it is, with what the agent left running in it', async () => {
    const c = await chat();
    await c.line('theirs', 'one');
    await stopped(c);
    expect([calls(OWN, 'turn/interrupt').length, calls(OTHER, 'turn/interrupt').length, calls(OTHER, 'thread/archive').length]).toEqual([1, 0, 0]);
    await c.line('mine', 'go on');
    expect(['thread/start', 'thread/archive', 'thread/resume'].map((method) => calls(OWN, method).length)).toEqual([1, 0, 0]);
    expect(calls(OWN, 'turn/start').map((p) => p['threadId'])).toEqual([0, 1].map(() => calls(OWN, 'turn/interrupt')[0]?.['threadId']));
    await c.provider.close();
  });

  it('keeps the thread open from one of the user’s lines to the next where this computer’s settings decide when Codex asks', async () => {
    world.asks = 'never';
    const c = await chat();
    await c.line('mine', 'one');
    const before = world.asked.length;
    await c.line('mine', 'two');
    expect(lines(OWN)).toEqual(['one', 'two']);
    const between = world.asked.slice(before).filter((a) => a.on === OWN).map((a) => a.method);
    expect(between.filter((method) => method === 'thread/archive' || method === 'thread/resume')).toEqual([]);
    expect(calls(OWN, 'thread/resume').at(-1)).toMatchObject({ config: { shell_environment_policy: { set: { GIT_CONFIG_COUNT: '1' } } } });
    await c.provider.close();
  });

  it('gives a line and a picture sent while an answer runs to the thread that writes it, and to no other', async () => {
    const c = await chat();
    await c.line('theirs', 'one');
    await stopped(c, async () => {
      void c.provider.steer?.('and this');
      void c.provider.show?.([{ mediaType: 'image/png', data: 'AA==' }]);
      await vi.waitFor(() => { expect(calls(OWN, 'turn/steer')).toHaveLength(2); });
    });
    expect(calls(OTHER, 'turn/steer')).toEqual([]);
    await c.provider.close();
  });

  it('takes each thread up again where its process ended, and leaves the other’s alone', async () => {
    for (const [whose, on, beside] of [['mine', OWN, OTHER], ['theirs', OTHER, OWN]] as const) {
      const c = await chat();
      await c.line('mine', 'one');
      await c.line('theirs', 'two');
      world.asked.length = 0;
      world.alive.get(on)?.end();
      await c.line(whose, 'go on');
      expect([lines(on), calls(on, 'thread/resume').length, calls(on, 'thread/start').length, calls(beside, 'thread/resume').length]).toEqual([['go on'], 1, 0, 0]);
      await c.provider.close();
    }
  });

  it.each([['mine', OWN], ['theirs', OTHER]] as const)('ends a stopped line that Codex never took, and takes the next (%s)', async (whose, on) => {
    const c = await chat(), stop = new AbortController();
    await c.line(whose, 'one');
    const sat = await c.sit(whose);
    world.silent.add(on);
    const turn = c.stream('two', sat, { signal: stop.signal }), sent = world.asked.length;
    await vi.waitFor(() => { expect(world.asked.length).toBeGreaterThan(sent); });
    stop.abort();
    expect((await turn).at(-1)?.type).toBe('error');
    world.asked.length = 0;
    expect((await c.line(whose, 'three')).at(-1)?.type).toBe('done');
    expect([lines(on), calls(on, 'thread/resume').length]).toEqual([['three'], 1]);
    await c.provider.close();
  });

  it('archives both as the chat closes, so none stays in the user’s own list', async () => {
    const c = await chat();
    await c.line('mine', 'one');
    await c.line('theirs', 'two');
    await c.provider.close();
    expect([calls(OWN, 'thread/archive').length, calls(OTHER, 'thread/archive').length]).toEqual([1, 1]);
  });

  it('says a turn Codex refuses, as signed out, on the thread that ran it: sent once, and the other still answers', async () => {
    for (const [whose, on, other, beside] of [['mine', OWN, 'theirs', OTHER], ['theirs', OTHER, 'mine', OWN]] as const) {
      const c = await chat();
      world.asked.length = 0;
      world.refuses.set(`${on} turn/start`, 'not signed in');
      const events = await c.line(whose, 'one');
      expect([events.some((e) => e.type === 'error' && e.message.includes('not signed in')), lines(on), lines(beside)]).toEqual([true, ['one'], []]);
      expect(usedIn(await c.line(other, 'two'))).toHaveLength(1);
      world.refuses.clear();
      await c.provider.close();
    }
  });

  it('takes the user’s thread up again, whole, where it could not be archived', async () => {
    const c = await chat();
    await c.line('mine', 'one');
    const told = c.provider.threadOf?.('yours');
    for (const method of ['turn/interrupt', 'thread/archive']) world.refuses.set(`${OWN} ${method}`, 'busy');
    // Given up on, its end unheard: only such a turn has its thread archived.
    await stopped(c, () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      setImmediate(() => { void vi.advanceTimersByTimeAsync(DRAINED_MS); });
      return Promise.resolve();
    });
    vi.useRealTimers();
    world.refuses.clear();
    expect((await c.sit('mine'))?.holds).toBe(true);
    await c.line('mine', 'go on');
    expect([calls(OWN, 'thread/start').length, c.provider.threadOf?.('yours') === told]).toEqual([1, true]);
    expect(new Set(calls(OWN, 'turn/start').map((params) => params['threadId'])).size).toBe(1);
    await c.provider.close();
  });
});

describe('the model of a chat on the installed Codex', () => {
  const LISTED = [['gpt-x', ['low', 'medium']], ['gpt-big', ['medium', 'high']]] as const;
  const asked = (on: string) => calls(on, 'turn/start').map(({ model, effort }) => [model, effort]);

  it('learns the models as the chat’s process answers, and sends none of its own accord', async () => {
    world.models = LISTED;
    const c = await chat();
    await c.line('mine', 'one');
    await vi.waitFor(() => { expect(catalog().families['acp:codex']).toEqual(['gpt-x', 'gpt-big']); });
    expect(calls(OWN, 'turn/start')[0]).not.toHaveProperty('model');
    await c.provider.close();
  });

  it('runs a pick on both threads as they stand, and goes back to what the user’s settings name', async () => {
    world.models = LISTED;
    world.config = { model: 'gpt-mine' };
    const c = await chat();
    for (const whose of ['mine', 'theirs'] as const) await c.line(whose, 'one');
    for (const whose of ['mine', 'theirs'] as const) await c.line(whose, 'two', { model: 'gpt-big' });
    for (const text of ['three', 'four']) await c.line('mine', text);
    expect(calls(OWN, 'turn/start').map((p) => p['model'])).toEqual([undefined, 'gpt-big', 'gpt-mine', undefined]);
    expect(calls(OTHER, 'turn/start').map((p) => p['model'])).toEqual([undefined, 'gpt-big']);
    expect([OWN, OTHER].map((on) => ['thread/start', 'thread/archive', 'thread/resume'].map((method) => calls(on, method).length))).toEqual([[1, 0, 0], [1, 0, 0]]);
    await c.provider.close();
  });

  it('opens on the saved pick after a restart, before Codex runs, and names it in the first turn', async () => {
    const file = join(await tempDir(), 'models.json');
    setCatalog(await loadCatalog(file));
    world.models = LISTED;
    const before = await chat();
    await before.line('mine', 'one');
    await expect.poll(() => readFile(file, 'utf8').catch(() => '')).toContain('gpt-big');
    await before.line('mine', 'two', { model: 'gpt-big' });
    await before.provider.close();
    world.alive.clear();
    world.asked.length = 0;
    setCatalog(EMPTY_CATALOG);
    setCatalog(await loadCatalog(file));
    const after = await chat(before.kept.on, `${OWN_CLI_CHAT}:gpt-big`);
    expect([world.asked, after.model]).toEqual([[], 'gpt-big']);
    await after.line('mine', 'three', { model: after.model });
    expect(calls(OWN, 'thread/resume')).toHaveLength(1);
    expect(calls(OWN, 'turn/start').map((p) => p['model'])).toEqual(['gpt-big']);
    await after.provider.close();
  });

  it('goes back to Codex’s default where the settings name none', async () => {
    world.models = LISTED;
    const c = await chat();
    await c.line('mine', 'one', { model: 'gpt-big' });
    await c.line('mine', 'two');
    expect(calls(OWN, 'turn/start').map((p) => p['model'])).toEqual(['gpt-big', 'gpt-x']);
    await c.provider.close();
  });

  it('sends the effort asked for where the model has it, else the model’s own', async () => {
    world.models = [['gpt-x', ['low']], ['gpt-big', ['medium', 'high']], ['gpt-small', ['minimal']]];
    const c = await chat();
    for (const model of ['gpt-big', 'gpt-small', 'gpt-unlisted']) await c.line('mine', 'go', { model, effort: 'high' });
    expect(asked(OWN)).toEqual([['gpt-big', 'high'], ['gpt-small', 'minimal'], ['gpt-unlisted', 'high']]);
    await c.provider.close();
  });

  it('names the way to another model where a pick’s check is refused on one the sign-in does not list, and there alone', async () => {
    world.models = LISTED;
    world.refuses.set(`${OTHER} turn/start`, 'no such model');
    const said: unknown[] = [];
    for (const model of ['gpt-gone', 'gpt-big']) {
      world.config = { model, features: {} };
      const door = codexChat({ prefix: '', cwd: await tempDir(), tools: [], dispatch: () => Promise.resolve(ok({})) }, BIN).proof();
      for await (const e of door.stream({ model: 'default', prefix: '', messages: [{ role: 'user', content: 'ok?' }], tools: [], maxOutputTokens: 16, effort: 'none' })) if (e.type === 'error') said.push(e.message);
      await door.close();
    }
    expect(said).toEqual([expect.stringMatching(/no such model — choose one with \/model$/u), expect.stringMatching(/no such model$/u)]);
  });

  it('says which model answered, and says so of the pick', async () => {
    world.models = LISTED;
    const c = await chat(), of = (events: readonly StreamEvent[]) => events.flatMap((e) => (e.type === 'done' ? [e.reading?.asked ?? e.reading?.model] : []));
    expect(of(await c.line('mine', 'one'))).toEqual(['gpt-x']);
    // A model Codex refuses has answered nothing.
    world.refuses.set(`${OWN} turn/start`, 'no such model');
    expect((await c.line('mine', 'two', { model: 'gpt-gone' })).at(-1)?.type).toBe('error');
    world.refuses.clear();
    expect([of(await c.line('mine', 'three')), of(await c.line('mine', 'four', { model: 'gpt-big' }))]).toEqual([['gpt-x'], ['gpt-big']]);
    await c.provider.close();
  });
});

describe('the skills of the installed Codex in its chat', () => {
  const skill = (name: string, more: Table = {}): Table => ({ name, description: `does ${name}`, path: `/skills/${name}/SKILL.md`, scope: 'user', enabled: true, ...more });
  const inputs = (on: string): readonly unknown[] => calls(on, 'turn/start').map((p) => p['input']);
  const text = (said: string): Table => ({ type: 'text', text: said, text_elements: [] });

  it('lists the enabled ones for the chat’s folder with where each comes from, and starts no other sender’s process', async () => {
    world.skills = [skill('ship', { scope: 'repo', shortDescription: 'ships it' }), skill('ship'), skill('tidy'), skill('off', { enabled: false }), skill('plugged', { pluginId: 'p@m' })];
    const c = await chat();
    expect(await c.provider.commands?.()).toEqual([
      { name: 'ship', argumentHint: '', description: 'this project’s skill: ships it' },
      { name: 'tidy', argumentHint: '', description: 'your skill: does tidy' },
    ]);
    expect(calls(OWN, 'skills/list')).toHaveLength(1);
    expect(world.alive.has(OTHER)).toBe(false);
    await c.provider.close();
    expect(await c.provider.commands?.()).toEqual([]);
  });

  it('hands Codex the skill a typed line names, and the same line from anyone else as words', async () => {
    world.skills = [skill('ship'), skill('off', { enabled: false })];
    const c = await chat();
    for (const whose of ['mine', 'theirs'] as const) await c.line(whose, '/ship the parser');
    for (const said of ['/off now', '/tmp/ship is there', 'run /ship']) await c.line('mine', said);
    expect(inputs(OWN)).toEqual([[{ type: 'skill', name: 'ship', path: '/skills/ship/SKILL.md' }, text('$ship the parser')], [text('/off now')], [text('/tmp/ship is there')], [text('run /ship')]]);
    expect(inputs(OTHER)).toEqual([[text('/ship the parser')]]);
    expect(calls(OTHER, 'skills/list')).toEqual([]);
    await c.provider.close();
  });
});

describe('the plan mode of the installed Codex in its chat', () => {
  const ON = z.object({ config: z.object({ tools: z.unknown().optional(), include_collaboration_mode_instructions: z.boolean().optional(), mcp_servers: z.record(z.string(), z.object({ disabled_tools: z.array(z.string()).optional() }).loose()) }).loose() }).loose();
  /** What the thread was opened with, each time: Codex's question, its words on modes, and what Briefy's bridge leaves out. */
  const openings = (on: string): readonly unknown[] => world.asked.filter((a) => a.on === on && (a.method === 'thread/start' || a.method === 'thread/resume')).map((a) => {
    const { config } = ON.parse(a.params), bridge = Object.entries(config.mcp_servers).find(([name]) => name.startsWith('briefy_'))?.[1];
    return [config.tools === undefined, config.include_collaboration_mode_instructions !== false, bridge?.disabled_tools ?? []];
  });
  const named = (on: string): readonly unknown[] => calls(on, 'turn/start').map((p) => p['collaborationMode']);
  const mode = (name: string, model = 'gpt-x'): Table => ({ mode: name, settings: { model, reasoning_effort: null, developer_instructions: null } });
  const NEVER = [false, false, []], PLANS = [true, true, ['ask_user']], OVER = [false, true, []];

  it('plans in Codex’s own mode while the dial is at plan, says when that is over, and changes no other thread', async () => {
    world.modes = ['plan', 'default'];
    const c = await chat();
    await c.line('mine', 'one');
    c.dial.at = 'plan';
    for (const whose of ['mine', 'mine', 'theirs'] as const) await c.line(whose, 'plan it');
    c.dial.at = 'full-auto';
    for (const text of ['do it', 'go on']) await c.line('mine', text);
    expect(openings(OWN)).toEqual([NEVER, PLANS, OVER]);
    expect(named(OWN)).toEqual([undefined, mode('plan'), mode('plan'), mode('default'), mode('default')]);
    expect([openings(OTHER), named(OTHER)]).toEqual([[NEVER], [undefined]]);
    await c.provider.close();
  });

  it('names the picked model in the mode', async () => {
    world.modes = ['plan', 'default'];
    const c = await chat();
    c.dial.at = 'plan';
    await c.line('mine', 'plan it', { model: 'gpt-big' });
    expect(named(OWN)).toEqual([mode('plan', 'gpt-big')]);
    await c.provider.close();
  });

  it('stays as it is on a Codex that offers no such mode, or cannot say', async () => {
    for (const refused of [false, true]) {
      world.asked.length = 0;
      if (refused) world.refuses.set(`${OWN} collaborationMode/list`, 'unknown method');
      const c = await chat();
      c.dial.at = 'plan';
      await c.line('mine', 'plan it');
      expect([openings(OWN), named(OWN)]).toEqual([[NEVER], [undefined]]);
      await c.provider.close();
    }
  });

  it('ends the mode of a thread a restart left planning, before its first turn', async () => {
    world.modes = ['plan', 'default'];
    const before = await chat();
    before.dial.at = 'plan';
    await before.line('mine', 'plan it');
    await before.provider.close();
    world.alive.clear();
    world.asked.length = 0;
    const after = await chat(before.kept.on);
    await after.line('mine', 'do it');
    expect([openings(OWN), named(OWN)]).toEqual([[NEVER, OVER], [mode('default')]]);
    await after.provider.close();
  });

  it('goes on after a restart in the saved thread, on the picked model, in plan mode and with the pictures of today’s login', async () => {
    world.modes = ['plan', 'default'];
    world.login = 'apiKey';
    const before = await chat();
    await before.line('mine', 'one', { model: 'gpt-big' });
    await before.provider.close();
    world.login = 'chatgpt';
    world.asked.length = 0;
    world.alive.clear();
    const after = await chat(before.kept.on);
    after.dial.at = 'plan';
    await after.line('mine', 'plan it', { model: 'gpt-big' });
    expect([openings(OWN), named(OWN)]).toEqual([[PLANS], [mode('plan', 'gpt-big')]]);
    const again = z.object({ threadId: z.string(), config: z.object({ features: z.record(z.string(), z.boolean()) }) }).parse(calls(OWN, 'thread/resume')[0]);
    expect([again.threadId, 'image_generation' in again.config.features, calls(OWN, 'thread/start')]).toEqual([before.kept.on.yours?.resume, false, []]);
    await after.provider.close();
  });
});

describe('the user’s tool servers on the two threads', () => {
  const REFUSAL = `required MCP servers failed to initialize: notes: cannot start with ${TOKEN}`;

  it('answers a line on the other thread where a required server keeps the user’s thread shut: once, with one note', async () => {
    const c = await chat();
    world.config = { mcp_servers: { notes: { command: 'notes', required: true, env: { NOTES_TOKEN: TOKEN } } } };
    world.refuses.set(`${OWN} thread/start`, REFUSAL);
    const first = await c.line('mine', 'typed here'), second = await c.line('mine', 'typed again');
    expect([lines(OWN), lines(OTHER), calls(OWN, 'thread/start').length]).toEqual([[], ['typed here', 'typed again'], 1]);
    expect(notes(first, 'sandbox')).toEqual([expect.stringContaining('notes')]);
    expect(notes(first, 'sandbox').join('')).not.toContain(TOKEN);
    expect([notes(second, 'sandbox'), c.provider.seat?.()]).toEqual([[], 'sandbox']);
    await c.provider.close();
  });

  it('tries the user’s thread again once their Codex settings change', async () => {
    const c = await chat();
    world.refuses.set(`${OWN} thread/start`, REFUSAL);
    await c.line('mine', 'one');
    world.refuses.clear();
    await c.line('mine', 'two');
    world.config = { mcp_servers: { notes: { command: 'notes', required: false } } };
    await c.line('mine', 'three');
    expect([lines(OTHER), lines(OWN)]).toEqual([['one', 'two'], ['three']]);
    await c.provider.close();
  });

  it('leaves a required server required', async () => {
    const c = await chat();
    world.config = { mcp_servers: { notes: { command: 'notes', required: true } } };
    await c.line('mine', 'one');
    expect(openedOn(OWN).said.config.mcp_servers['notes']).not.toHaveProperty('required');
    await c.provider.close();
  });

  it('names a server that did not start once for the chat, with no credential of its entry', async () => {
    const c = await chat();
    world.config = { mcp_servers: { notes: { command: 'notes', env: { NOTES_TOKEN: TOKEN } } } };
    world.fails.set('notes', `port in use, token ${TOKEN}`);
    const said = [...await c.line('theirs', 'one'), ...await c.line('mine', 'two'), ...await c.line('mine', 'three')];
    const named = notes(said, 'setup').filter((text) => text.includes('did not start'));
    expect(named).toEqual([expect.stringContaining('“notes” did not start here: port in use')]);
    expect(named.join('')).not.toContain(TOKEN);
    await c.provider.close();
  });
});

describe('the two threads after Briefy restarts', () => {
  /** A chat that answered a line of each, closed; and what its newest row opens the next one on. */
  const before = async (): Promise<OpenedOn> => {
    const c = await chat();
    await c.line('mine', 'typed here');
    await c.line('theirs', 'from a phone');
    await c.provider.close();
    for (const { end } of [...world.alive.values()]) end();
    world.asked.length = 0;
    return c.kept.on;
  };
  /** The restarted chat at another sender's line, and what became of the thread it was opened on. */
  const atTheirs = async (saved: OpenedOn) => {
    const c = await chat(saved), kept = () => c.provider.saved?.kept?.();
    await c.sit('theirs');
    return { ...c, became: kept, first: await kept(), script: () => c.stream('from a script', { launch: 'sandbox' }) };
  };
  const threadsOf = (on: string): readonly unknown[] => calls(on, 'turn/start').map((p) => p['threadId']);

  it('go on in their own conversations, which are out of the archive again, and count each turn’s tokens once', async () => {
    const saved = await before(), c = await chat(saved);
    const sat = await c.sit('mine'), mine = await c.stream('typed again', sat);
    await c.sit('theirs');
    expect([sat?.holds, await c.provider.saved?.kept?.()]).toEqual([true, 'held']);
    const theirs = await c.stream('from a script', { launch: 'sandbox' });
    expect([threadsOf(OWN), threadsOf(OTHER)]).toEqual([[saved.yours?.resume], [saved.resume]]);
    expect([...world.asked.filter((a) => a.method === 'thread/start')]).toEqual([]);
    expect([OWN, OTHER].map((on) => calls(on, 'thread/unarchive').length)).toEqual([1, 1]);
    expect([usedIn(mine), usedIn(theirs)]).toEqual([[[100, 10]], [[100, 10]]]);
    expect([...mine, ...theirs].filter((e) => e.type === 'unmodeled' && e.text.includes('summary'))).toEqual([]);
    await c.provider.close();
  });

  it('are each saved with the launch they belong to, and one is not opened as the other', async () => {
    const saved = await before();
    expect([saved.yours?.resume, saved.resume]).toEqual([expect.stringMatching(/^own-lines-/u), expect.stringMatching(/^shared-/u)]);
    const c = await chat({ resume: null, yours: { resume: saved.yours?.resume ?? '' } });
    expect(await c.provider.saved?.kept?.()).toBe('new');
    await c.line('theirs', 'from a phone');
    expect([calls(OTHER, 'thread/start').length, calls(OTHER, 'thread/resume')]).toEqual([1, []]);
    await c.provider.close();
  });

  it('are taken up on the settings of today and told today’s instructions, with the bridge they have now', async () => {
    const saved = await before();
    world.config = { model_provider: 'mine', mcp_servers: { fresh: { command: 'fresh' } } };
    const c = await chat(saved);
    await c.line('mine', 'typed again');
    const again = NOTES.parse(calls(OWN, 'thread/resume')[0]), bridge = Object.keys(again.config.mcp_servers).find((name) => name.startsWith('briefy_')) ?? 'none';
    expect(again).toMatchObject({ sandbox: 'danger-full-access', approvalPolicy: 'untrusted', config: { model_provider: 'mine' } });
    expect(Object.keys(again.config.mcp_servers)).toContain('fresh');
    const told = JSON.stringify(calls(OWN, 'thread/inject_items'));
    expect([told.includes('told by the user'), told.includes(bridge)]).toEqual([true, true]);
    await c.provider.close();
  });

  it.each([['apiKey', true], ['chatgpt', false], ['', false]] as const)('book a line on the day’s limit where an API key pays for it: signed in as "%s"', async (login, counts) => {
    world.login = login;
    const store = freshStore(), c = await chat(), heard: StreamEvent[] = [], priced = 'gpt-5.6-luna';
    const taken = store.takeRequest(c.cwd, 'root', 'one');
    if (!taken.ok) throw taken.error;
    const parent = { repo: c.cwd, ref: 'root', at: taken.value.request.at };
    const metered = invocationProvider(c.provider, { store, parent, dispatchId: null, taskId: null, goalId: null, workerId: 'front', path: OWN_CLI_CHAT, role: 'front', model: 'default', cost: () => 0 });
    for (const model of ['default', priced]) {
      const sat = await c.sit('mine');
      for await (const e of metered.stream({ model, prefix: 'told to everyone', messages: [{ role: 'user', content: 'typed' }], tools: [], toolChoice: 'auto', maxOutputTokens: 8, effort: 'none', ...sat })) heard.push(e);
    }
    const rows = store.usage({}), price = costUsd(priced, { input: 100, output: 10, cacheRead: 0 }) ?? 0;
    expect(price).toBeGreaterThan(0);
    // The default's model has no known price here: on a key its tokens are what counts.
    expect(rows.ok && rows.value.map((r) => [billedAKey(r), r.input, r.costUsd])).toEqual([[counts, 100, 0], [counts, 100, counts ? price : 0]]);
    expect(notes(heard, 'setup').filter((text) => text.includes('/budget day'))).toHaveLength(counts ? 1 : 0);
    await c.provider.close();
    store.close();
  });

  it.each([['chatgpt', 'apiKey', false], ['apiKey', 'chatgpt', undefined]] as const)('make pictures or none by the login of today: saved on %s, taken up on %s', async (then, today, pictures) => {
    world.login = then;
    const saved = await before();
    world.login = today;
    const c = await chat(saved), takenUp = (on: string): unknown => z.object({ config: z.object({ features: z.record(z.string(), z.boolean()) }) }).parse(calls(on, 'thread/resume')[0]).config.features['image_generation'];
    const heard = [...await c.line('mine', 'typed again'), ...await c.line('theirs', 'from a phone')];
    expect([OWN, OTHER].map(takenUp)).toEqual([pictures, pictures]);
    expect([threadsOf(OWN), threadsOf(OTHER)]).toEqual([[saved.yours?.resume], [saved.resume]]);
    expect(notes(heard, 'setup').filter((text) => text.includes('makes no pictures'))).toHaveLength(today === 'apiKey' ? 1 : 0);
    await c.provider.close();
  });

  it('starts a new thread for the user’s lines with one note where Codex has the old one no longer', async () => {
    const saved = await before();
    world.gone.add(saved.yours?.resume ?? '');
    const c = await chat(saved), sat = await c.sit('mine');
    const first = await c.stream('typed again', sat), second = await c.line('mine', 'and again');
    expect([sat?.holds, calls(OWN, 'thread/start').length, lines(OWN)]).toEqual([false, 1, ['typed again', 'and again']]);
    expect([first, second].map((events) => notes(events, 'setup').filter((text) => text.includes('summary')).length)).toEqual([1, 0]);
    expect(c.kept.on.yours?.resume).not.toBe(saved.yours?.resume);
    await c.provider.close();
  });

  it('says the other thread is gone where Codex does not open it but opens a new one', async () => {
    const saved = await before();
    world.gone.add(saved.resume ?? '');
    const c = await atTheirs(saved);
    await c.provider.saved?.anew?.({ blank: true });
    expect([c.first, await c.became(), usedIn(await c.script())]).toEqual(['gone', 'new', [[100, 10]]]);
    await c.provider.close();
  });

  it('keeps the other thread, and answers nothing without it, where the settings keep any thread shut', async () => {
    const saved = await before();
    for (const method of ['thread/resume', 'thread/start']) world.refuses.set(`${OTHER} ${method}`, 'a required server did not start');
    const c = await atTheirs(saved), events = await c.script();
    expect([c.first, events.map((e) => e.type), lines(OTHER)]).toEqual(['failed', ['error'], []]);
    world.refuses.clear();
    await c.provider.saved?.anew?.({ blank: false });
    expect(await c.became()).toBe('held');
    await c.provider.close();
  });

  it('starts no second process until another sender’s line, whatever runs ahead of one', async () => {
    const saved = await before(), c = await chat(saved);
    c.provider.warm?.();
    c.provider.expects?.();
    await c.line('mine', 'typed again');
    expect([...world.alive.keys()]).toEqual([OWN]);
    await c.line('theirs', 'from a phone');
    expect([[...world.alive.keys()], lines(OTHER)]).toEqual([[OWN, OTHER], ['from a phone']]);
    await c.provider.close();
  });

  it('goes on in the same thread once the user has signed in again, in the open chat and in one opened after', async () => {
    const saved = await before();
    world.refuses.set(`${OWN} turn/start`, 'not signed in');
    const c = await chat(saved), refused = await c.line('mine', 'one');
    expect(refused.at(-1)?.type).toBe('error');
    world.refuses.clear();
    await c.line('mine', 'two');
    await c.provider.close();
    const after = await chat(c.kept.on);
    await after.line('mine', 'three');
    expect(threadsOf(OWN)).toEqual(Array.from({ length: 3 }, () => saved.yours?.resume));
    expect(calls(OWN, 'thread/start')).toEqual([]);
    await after.provider.close();
  });
});
