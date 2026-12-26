// The chat on the installed Codex and its two threads. Each process is a stand-in that records what it is handed and
// names its threads after itself, so which thread heard a line is read back, never assumed.
import { readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { err, ok, type Result } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { tempDir } from '../workers/fixture.js';
import type { AppServer, Notice } from './codex-app.js';
import { codexChat } from './codex-chat.js';
import type { CandidateContext } from './index.js';
import type { Launch, OwnDoor, Provider, StreamEvent } from './types.js';

type Table = Readonly<Record<string, unknown>>;
type Asked = { readonly on: string; readonly method: string; readonly params: Table };
const OWN = 'own-lines', OTHER = 'shared';
const TOKEN = 'a-long-private-token';
const world = {
  asked: [] as Asked[],
  alive: new Map<string, { server: AppServer; end: () => void }>(),
  /** Codex's own settings, as every process reads them. */
  config: {} as Table,
  /** Why a call is refused, by its process and method. */
  refuses: new Map<string, string>(),
  /** When Codex asks, where this computer's settings decide it and not the thread's. */
  asks: null as string | null,
  /** Tool servers that fail as a thread starts, with Codex's words. */
  fails: new Map<string, string>(),
  threads: 0,
};
const usage = (n: number): Table => ({ totalTokens: 110 * n, inputTokens: 100 * n, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: 10 * n, reasoningOutputTokens: 0 });

const startServer = (on: string): AppServer => {
  let up = true;
  const listeners = new Map<string, (n: Notice) => void>(), watchers = new Set<(n: Notice) => void>(), turns = new Map<string, number>();
  const answer = (threadId: string, line: string): void => {
    const say = (method: string, params: Table): void => { listeners.get(threadId)?.({ method, params: { threadId, turnId: 'tu1', ...params } }); };
    if (line.includes('ESC')) return;
    const n = (turns.get(threadId) ?? 0) + 1;
    turns.set(threadId, n);
    say('item/completed', { item: { type: 'agentMessage', id: 'm1', text: `reply to ${line}`, phase: null } });
    say('thread/tokenUsage/updated', { tokenUsage: { total: usage(n), last: usage(1), modelContextWindow: 258_400 } });
    say('turn/completed', { turn: { id: 'tu1', status: 'completed', error: null } });
  };
  const asking = (): Table => (world.asks === null ? {} : { approvalPolicy: world.asks });
  const replies: Readonly<Record<string, (params: Table, threadId: string) => Table>> = {
    'config/read': () => ({ config: world.config, layers: [] }),
    'configRequirements/read': () => ({ requirements: world.asks === null ? null : { allowedApprovalPolicies: [world.asks] } }),
    'hooks/list': () => ({ data: [{ hooks: [] }] }),
    'thread/start': () => {
      const id = `${on}-${String(world.threads += 1)}`;
      for (const [name, error] of world.fails) for (const watch of watchers) watch({ method: 'mcpServer/startupStatus/updated', params: { threadId: id, name, status: 'failed', error } });
      return { thread: { id }, model: 'gpt-x', ...asking() };
    },
    'thread/resume': (_params, threadId) => ({ thread: { id: threadId }, model: 'gpt-x', ...asking() }),
    'turn/start': (params, threadId) => {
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
  const server: AppServer = {
    watch: (listener) => { watchers.add(listener); return () => { watchers.delete(listener); }; },
    call: (method, params) => {
      const p = isObject(params) ? params : {};
      world.asked.push({ on, method, params: p });
      const refused = up ? world.refuses.get(`${on} ${method}`) : 'the process ended';
      if (refused !== undefined) return Promise.resolve(err(refused));
      return Promise.resolve(ok(replies[method]?.(p, typeof p['threadId'] === 'string' ? p['threadId'] : '') ?? {}));
    },
    listen: (threadId, listener) => { listeners.set(threadId, listener); return () => { listeners.delete(threadId); }; },
    alive: () => up,
    asks: () => () => undefined,
  };
  world.alive.set(on, { server, end: () => { up = false; world.alive.delete(on); } });
  return server;
};

vi.mock('./codex-app.js', async (real) => ({
  ...(await real<typeof import('./codex-app.js')>()),
  warmServer: (_bin: string, _config: Table | undefined, o: { readonly name?: string } = {}): Promise<Result<AppServer, string>> => {
    const on = o.name ?? OTHER;
    return Promise.resolve(ok(world.alive.get(on)?.server ?? startServer(on)));
  },
  releaseServer: vi.fn(),
}));

beforeEach(() => {
  world.asked.length = 0;
  world.threads = 0;
  world.config = {};
  world.asks = null;
  for (const kept of [world.alive, world.refuses, world.fails]) kept.clear();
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

const chat = async () => {
  const cwd = await tempDir(), mine = new Map<Launch, () => boolean>();
  let turn = 0;
  const door: OwnDoor = {
    permit: () => Promise.resolve(null), forbid: () => null, seen: () => undefined, said: () => undefined,
    asYou: { start: () => (world.asks === null ? Promise.reject(new Error('not read by this path')) : Promise.resolve({ env: { GIT_CONFIG_COUNT: '1' }, done: () => undefined })), dial: () => 'full-auto', turn: () => `t${String(turn)}`, first: () => Promise.resolve(false) },
    apart: (its, launch) => { mine.set(launch, its); return { ...door, typed: () => launch === 'yours' && its() }; },
  };
  const ctx: CandidateContext = {
    prefix: 'told to everyone', prefixFor: (launch) => (launch === 'yours' ? 'told by the user' : 'told to everyone'), cwd, tools: [],
    dispatch: () => Promise.resolve(ok({})), toolOwner: () => `the-private-capability-of-turn-${String(turn)}`, own: door,
  };
  const provider: Provider = codexChat(ctx, '/opt/codex/bin/codex').open({ resume: null });
  const sit = (whose: 'mine' | 'theirs') => {
    turn += 1;
    return provider.sits?.({ mine: whose === 'mine' }, new AbortController().signal);
  };
  const stream = async (content: string, sat: object | undefined, o: { readonly signal?: AbortSignal; readonly effort?: 'high' } = {}): Promise<readonly StreamEvent[]> => {
    const events: StreamEvent[] = [];
    for await (const e of provider.stream({ model: 'm', prefix: 'told to everyone', messages: [{ role: 'user', content }], tools: [], toolChoice: 'auto', maxOutputTokens: 8, effort: o.effort ?? 'none', ...sat }, o.signal)) events.push(e);
    return events;
  };
  const line = async (whose: 'mine' | 'theirs', content: string, o: { readonly effort?: 'high' } = {}): Promise<readonly StreamEvent[]> => stream(content, await sit(whose), o);
  return { provider, sit, stream, line, mine };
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

  it('opens a new thread for the user’s lines where the old one could not be archived, and as one that was told nothing', async () => {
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
    expect((await c.sit('mine'))?.holds).toBe(false);
    await c.line('mine', 'go on');
    expect([calls(OWN, 'thread/start').length, c.provider.threadOf?.('yours') === told]).toEqual([2, false]);
    await c.provider.close();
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
