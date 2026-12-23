// The threads a Codex chat turn starts (`codex-agents.ts`), on a stand-in process that says what CLI 0.166.0 said on
// 2026-11-16 to a stand-in model server: a sub-agent announced on its parent's thread, its own turn and usage on its own
// thread, and its turn ended `interrupted` once it is interrupted — or never, where a test says so.
import { describe, expect, it, vi } from 'vitest';
import { channel } from '../core/channel.js';
import { ok } from '../core/result.js';
import { isObject } from '../core/schema.js';
import { freshStore } from '../harness/fixture.js';
import { invocationStream } from '../harness/invocation-stream.js';
import type { AppServer, Notice } from './codex-app.js';
import { relayed, watchAgents } from './codex-agents.js';
import { NO_TOKENS, type Breakdown } from './codex-heard.js';
import type { Provider, StreamEvent } from './types.js';

type Pair = readonly [number, number];
const tokens = ([input, output]: Pair) => ({ inputTokens: input, cachedInputTokens: 0, cacheWriteInputTokens: 0, outputTokens: output });
const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

/** A process: the interrupts it is handed, and each thread's notices to whoever listens for that thread. */
const standIn = (o: { readonly stops?: false } = {}) => {
  const listeners = new Map<string, Set<(n: Notice) => void>>();
  const interrupts: unknown[] = [];
  const say = (threadId: string, method: string, params: Readonly<Record<string, unknown>> = {}): void => {
    for (const on of [...(listeners.get(threadId) ?? [])]) on({ method, params: { threadId, ...params } });
  };
  const server: AppServer = {
    call: (method, params) => {
      const p = isObject(params) ? params : {};
      if (method === 'turn/interrupt') interrupts.push(p);
      if (method === 'turn/interrupt' && o.stops !== false) setTimeout(() => { say(String(p['threadId']), 'turn/completed', { turn: { id: p['turnId'], status: 'interrupted' } }); }, 0);
      return Promise.resolve(ok({}));
    },
    listen: (threadId, on) => {
      const set = listeners.get(threadId) ?? new Set();
      listeners.set(threadId, set.add(on));
      return () => { set.delete(on); };
    },
    asks: () => () => undefined, alive: () => true, watch: () => () => undefined,
  };
  const started = (thread: string, turnId: string): void => { say(thread, 'turn/started', { turn: { id: turnId, status: 'inProgress' } }); };
  const spawned = (parent: string, child: string, kind = 'started', model = 'gpt-x'): void => { say(parent, 'item/started', { item: { type: 'subAgentActivity', id: 'call_1', kind, agentThreadId: child, model } }); };
  return {
    server, say, interrupts, started, spawned,
    listening: (id: string): number => listeners.get(id)?.size ?? 0,
    /** The chat's sub-agent `a1`, announced on `th` and its own turn `at1` begun. */
    running: (): void => { spawned('th', 'a1'); started('a1', 'at1'); },
    spent: (thread: string, total: Pair, last: Pair = total): void => { say(thread, 'thread/tokenUsage/updated', { tokenUsage: { total: tokens(total), last: tokens(last), modelContextWindow: 258_400 } }); },
    ended: (thread: string, turnId: string, status = 'completed'): void => { say(thread, 'turn/completed', { turn: { id: turnId, status } }); },
  };
};
type StandIn = ReturnType<typeof standIn>;
type Agents = ReturnType<typeof watchAgents>;

/** One turn of the chat's thread `th`, as `turnOn` reads it: what it said, once `script` has said its notices. */
const turn = async (p: StandIn, script: (agents: Agents) => Promise<void> | void, o: { readonly booked?: Map<string, Breakdown>; readonly drainMs?: number } = {}): Promise<readonly StreamEvent[]> => {
  const inbox = channel<Notice>();
  const agents = watchAgents({ server: p.server, model: 'gpt-x', booked: o.booked ?? new Map<string, Breakdown>(), drainMs: o.drainMs ?? 1000, inbox });
  const off = p.server.listen('th', (n) => { agents.observe(n); inbox.push(n); });
  const said = (async () => { await tick(); await script(agents); })();
  const out: StreamEvent[] = [];
  try { for await (const e of relayed(inbox, { model: 'gpt-x', before: NO_TOKENS }, 'tu1', agents)) out.push(e); }
  finally { agents.close(); off(); inbox.close(); }
  await said;
  return out;
};
/** Every input the turn said it had spent, in order: the request's record never goes back (`invocation-usage.ts`). */
const inputs = (out: readonly StreamEvent[]): readonly number[] => out.flatMap((e) => (e.type === 'done' ? [e.usage.input] : e.usageObservation?.usage === undefined || e.usageObservation.usage === null ? [] : [e.usageObservation.usage.input]));
const reasons = (out: readonly StreamEvent[]): readonly string[] => out.flatMap((e) => (e.usageObservation?.incompleteReason === undefined ? [] : [e.usageObservation.incompleteReason]));
const ONE_CUT = 'a sub-agent of this chat turn was stopped before its usage was reported';
/** A turn that ends with its sub-agent still running, once the sub-agent said it spent 200 and the chat 1,000. */
const cutTurn = (p: StandIn): Promise<readonly StreamEvent[]> => turn(p, () => {
  p.running();
  p.spent('a1', [200, 2]);
  p.spent('th', [1000, 10]);
  p.ended('th', 'tu1');
});

describe('a codex chat turn', () => {
  it('says an item it neither shows nor reads plainly once it is done, by its kind', async () => {
    const p = standIn();
    const compacted = { type: 'contextCompaction', id: 'c1' };
    const out = await turn(p, () => {
      p.say('th', 'item/started', { item: compacted });
      p.say('th', 'item/completed', { item: compacted });
      p.say('th', 'item/completed', { item: { type: 'webSearch', id: 'w1', query: 'bun pty' } });
      p.say('th', 'item/completed', { item: { type: 'subAgentActivity', id: 'call_1', kind: 'completed', agentThreadId: 'a1' } });
      p.ended('th', 'tu1');
    });
    expect(out.filter((e) => e.type === 'unmodeled')).toEqual([{ type: 'unmodeled', kind: 'item/contextCompaction', text: JSON.stringify(compacted) }]);
  });
});

describe('the threads a codex chat turn starts are counted with it', () => {
  it('adds what each sub-agent spent, and what its own sub-agent spent, to the turn: the parent\'s total leaves them out', async () => {
    const p = standIn();
    const out = await turn(p, async () => {
      p.running();
      p.spent('th', [400, 4]);
      await tick();
      p.spawned('a1', 'a2', 'started', 'gpt-small');
      p.started('a2', 'at2');
      p.spent('a2', [300, 3]);
      p.ended('a2', 'at2');
      await tick();
      p.spent('a1', [200, 2]);
      p.spawned('th', 'a1', 'completed');
      p.ended('a1', 'at1');
      await tick();
      p.spent('th', [1000, 10], [600, 6]);
      p.ended('th', 'tu1');
    });
    // The one on another model is said apart too; the one on the chat's own is not.
    expect(out.at(-1)).toMatchObject({ type: 'done', usage: { input: 1500, output: 15 }, others: [{ model: 'gpt-small', usage: { input: 300, output: 3 } }] });
    expect(inputs(out)).toEqual([...inputs(out)].sort((a, b) => a - b));
    expect(inputs(out)).toContain(700);
    expect(reasons(out)).toEqual([]);
    expect(p.interrupts).toEqual([]);
    expect([p.listening('a1'), p.listening('a2')]).toEqual([0, 0]);
  });

  it('stops a sub-agent still running when the turn ends, keeps what it said, and says the request\'s usage is short', async () => {
    const p = standIn();
    const out = await cutTurn(p);
    expect(p.interrupts).toEqual([{ threadId: 'a1', turnId: 'at1' }]);
    expect(out.at(-2)).toEqual({ type: 'alive', usageObservation: { usage: { input: 1200, output: 12, cacheRead: 0, cacheWrite: 0 }, completeness: 'partial', incompleteReason: ONE_CUT } });
    expect(out.at(-1)).toMatchObject({ type: 'done', usage: { input: 1200, output: 12 } });
  });

  it('gives up on a sub-agent that does not stop after the drain: what is unknown stays unknown, never zero', async () => {
    const p = standIn({ stops: false });
    const out = await turn(p, () => {
      p.running();
      p.ended('th', 'tu1');
    }, { drainMs: 10 });
    expect(p.interrupts).toHaveLength(1);
    expect(out.at(-2)).toEqual({ type: 'alive', usageObservation: { usage: null, completeness: 'unknown', incompleteReason: ONE_CUT } });
    expect(out.at(-1)).toMatchObject({ type: 'done', usageKnown: false });
  });

  it('on Esc stops every sub-agent at once, and one whose turn starts after it as soon as it starts', async () => {
    const p = standIn();
    const atEsc: unknown[] = [];
    const out = await turn(p, async (agents) => {
      p.running();
      p.spawned('th', 'a2');
      void agents.stop();
      atEsc.push(...p.interrupts);
      p.started('a2', 'at2');
      await tick();
      p.ended('th', 'tu1', 'interrupted');
    });
    expect(atEsc).toEqual([{ threadId: 'a1', turnId: 'at1' }]);
    expect(p.interrupts).toEqual([{ threadId: 'a1', turnId: 'at1' }, { threadId: 'a2', turnId: 'at2' }]);
    expect(out.at(-1)).toEqual({ type: 'error', message: 'interrupted' });
    expect(reasons(out)).toEqual(['2 sub-agents of this chat turn were stopped before their usage was reported']);
  });

  it('counts a sub-agent taken up again in a later turn from what the turn before had of it', async () => {
    const p = standIn();
    const booked = new Map<string, Breakdown>();
    await turn(p, () => {
      p.spawned('th', 'a1', 'started', 'gpt-small');
      p.started('a1', 'at1');
      p.spent('a1', [250, 3]);
      p.ended('a1', 'at1');
      p.ended('th', 'tu1');
    }, { booked });
    expect(booked.get('a1')).toMatchObject({ inputTokens: 250, outputTokens: 3 });
    // No announcement this time: a follow-up reaches the thread it started before, whose own turn is heard.
    const out = await turn(p, () => {
      p.started('a1', 'at2');
      p.spent('a1', [550, 6], [300, 3]);
      p.ended('a1', 'at2');
      p.spent('th', [100, 1]);
      p.ended('th', 'tu1');
    }, { booked });
    expect(out.at(-1)).toMatchObject({ type: 'done', usage: { input: 400, output: 4 }, others: [{ model: 'gpt-small', usage: { input: 300, output: 3 } }] });
    expect(p.interrupts).toEqual([]);
  });

  it('leaves the chat request\'s usage incomplete in the store, with what was counted booked', async () => {
    const out = await cutTurn(standIn());
    const store = freshStore();
    try {
      const taken = store.takeRequest('/repo', 'root', 'what is on the board?');
      if (!taken.ok) throw taken.error;
      const provider: Provider = { id: 'codex-native-thread', toolMode: 'managed', keepsHistory: true, close: () => Promise.resolve(), async *stream() { await tick(); yield* out; } };
      const start = { id: 'chat-turn', parent: { repo: '/repo', ref: 'root', at: taken.value.request.at }, dispatchId: null, requestHash: 'h', taskId: null, goalId: null, workerId: 'front', path: 'codex-native-thread:cli', role: 'front', model: 'default' };
      for await (const e of invocationStream(provider, { model: 'default', prefix: '', messages: [], tools: [], maxOutputTokens: 0, effort: 'none' }, { store, start })) expect(e.type).not.toBe('error');
      expect(store.invocation('chat-turn')).toMatchObject({ ok: true, value: { usageState: 'incomplete', issue: ONE_CUT, usage: { input: 1200, output: 12 } } });
      expect(store.usage({})).toMatchObject({ ok: true, value: [expect.objectContaining({ input: 1200, output: 12 })] });
    } finally { store.close(); }
  });
});

describe('a chat turn that says nothing for a long time', () => {
  const BEATS = 22, ELEVEN_MIN_MS = 660_000;
  /** How often it said it lives over eleven silent minutes, once `begins` was said. */
  const livedThrough = async (begins: (p: StandIn) => void): Promise<number> => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const p = standIn();
      const out = await turn(p, async () => {
        begins(p);
        vi.advanceTimersByTime(ELEVEN_MIN_MS);
        p.ended('th', 'tu1');
        await tick();
      });
      return out.filter((e) => e.type === 'alive' && e.usageObservation === undefined).length;
    } finally { vi.useRealTimers(); }
  };
  const item = (type: string) => ({ item: { type, id: 'i1' } });

  it('lives on while a command or a sub-agent runs, and not on a thought that stopped or a command that ended', async () => {
    expect(await livedThrough((p) => { p.say('th', 'item/started', item('commandExecution')); })).toBe(BEATS);
    expect(await livedThrough((p) => { p.running(); })).toBe(BEATS);
    // The one beat is for what was just said.
    expect(await livedThrough((p) => { p.say('th', 'item/started', item('reasoning')); })).toBe(1);
    expect(await livedThrough((p) => { p.say('th', 'item/started', item('commandExecution')); p.say('th', 'item/completed', item('commandExecution')); })).toBe(1);
  });
});
