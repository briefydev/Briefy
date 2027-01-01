import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { z } from 'zod';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Event, EventBus, Stamped } from '../core/events.js';
import { EMPTY_USAGE, type ChatMessage, type ChatRequest, type Provider, type Reading, type ReplayBlock, type StreamEvent, type Usage } from '../providers/types.js';
import { toolCtx } from '../tools/fixture.js';
import { tools } from '../tools/index.js';
import { defineTool, toolOk, type Permission, type ToolContext } from '../tools/types.js';
import { createRegistry } from '../tools/registry.js';
import { askingPermits, CANCELLED, createDispatcher, LEFT, type Dispatcher } from './dispatch.js';
import { runTurn, SHUT_UNDER, STOPPED, type TurnOptions } from './turn.js';
import { unfinished } from './turn-ending.js';
import type { Probe } from './kept-facts.js';
import { madeLines } from './made-here.js';
import * as checks from './checks.js';
import { tryAgain, type Fault } from '../core/fault.js';
import { ok } from '../core/result.js';
import { FRONT, RAW } from '../core/budgets.js';
import { MASKED } from '../workers/mask.js';
import { CAPPED } from '../providers/models.js';
import { onHost } from '../workers/jail-fixture.js';
import { commitFiles, tempRepo } from '../workers/fixture.js';
import * as daemonGit from '../workers/daemon-git.js';
import { CHECKING } from '../providers/turn-check.js';

/** Round 1 calls `recall`, round 2 answers with the result — the shape of every tool-using chat turn. */
const fakeProvider = (): Provider => {
  let round = 0;
  return {
    id: 'openai',
    toolMode: 'dispatch',
    keepsHistory: false,
    async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
      await Promise.resolve();
      round += 1;
      if (round === 1) {
        yield { type: 'delta', text: 'checking… ' };
        yield { type: 'tool_call', call: { id: 'c1', name: 'recall', input: { query: 'node' } } };
      } else {
        const last = req.messages.at(-1);
        const found: unknown = last?.role === 'tool' ? JSON.parse(last.output) : null;
        yield { type: 'delta', text: Array.isArray(found) ? `found ${String(found.length)}` : '?' };
      }
      yield { type: 'done', usage: { ...EMPTY_USAGE, input: 10, output: 5 }, finish: round === 1 ? 'tool' : 'stop', providerTtftMs: null };
    },
    close: () => Promise.resolve(),
  };
};

/** A path that hosts no tools of ours (a plan login's thread) and answers in words only — keeping what it was
 *  sent, and failing the way a stopped vendor stream does when told to. */
const toolless = (reply: string, o: { readonly sent?: ChatRequest[]; readonly fail?: string; readonly fault?: Fault; readonly doing?: string; readonly thinks?: true; readonly plain?: string } = {}): Provider => ({
  id: 'codex-thread',
  toolMode: 'none',
  keepsHistory: true,
  // eslint-disable-next-line @typescript-eslint/require-await
  async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    o.sent?.push(req);
    if (o.fail !== undefined) {
      yield o.fault === undefined ? { type: 'error', message: o.fail } : { type: 'error', message: o.fail, fault: o.fault };
      return;
    }
    if (o.doing !== undefined) yield { type: 'doing', text: o.doing };
    if (o.plain !== undefined) yield { type: 'unmodeled', kind: 'system/status', text: o.plain };
    if (o.thinks === true) yield* [{ type: 'thinking', tokens: 0, ended: false }, { type: 'thinking', tokens: 150, ended: false }, { type: 'thinking', tokens: 150, ended: true }] as const;
    yield { type: 'delta', text: reply };
    yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: null };
  },
  close: () => Promise.resolve(),
});

const stand = (): { readonly bus: EventBus; readonly events: Stamped[]; readonly filed: string[]; readonly dispatcher: ReturnType<typeof createDispatcher>; readonly registry: ReturnType<typeof tools> } => {
  const base = toolCtx();
  const { bus } = base;
  const events: Stamped[] = [];
  bus.subscribe((e) => events.push(e));
  base.store.insertMemory({ text: 'node is 24', kind: 'project', tags: [], source: 'test' });
  const registry = tools();
  const filed: string[] = [];
  const context = (): ToolContext => ({
    ...base,
    file: (line) => {
      filed.push(line);
      return Promise.resolve(`→ implement #${String(filed.length)}: ${line}`);
    },
  });
  return { bus, events, filed, registry, dispatcher: createDispatcher({ registry, bus, permits: askingPermits, context }) };
};

/** One `which node?` turn on a tool-using path, and everything it said on the bus. */
const asked = async (provider: Provider, held?: (u: Usage) => number, calls?: Dispatcher, more: Pick<TurnOptions, 'inbox' | 'cut' | 'signal' | 'hidden'> & { readonly history?: readonly ChatMessage[] } = {}): Promise<{ readonly result: Awaited<ReturnType<typeof runTurn>>; readonly events: readonly Stamped[] }> => {
  const { bus, events, registry, dispatcher: own } = stand();
  const dispatcher = calls ?? own;
  const result = await runTurn({
    turnId: 't1',
    kind: 'chat',
    input: 'which node?',
    provider,
    request: { model: 'fake', prefix: 'p', tools: registry.list(), maxOutputTokens: 60, effort: 'none' },
    history: [],
    dispatcher,
    bus,
    ...(held === undefined ? {} : { held }),
    ...more,
  });
  return { result, events };
};

/** A turn that ended on an error: the error, and what the bus said of it. */
type Erred = { readonly error: string; readonly said: unknown };
const erred = async (given: Provider | ((bus: EventBus) => Provider), o: { readonly signal?: AbortSignal; readonly tools?: true; readonly dispatched?: Dispatcher['dispatched'] } = {}): Promise<Erred> => {
  const stood = stand();
  const { bus, events, registry } = stood;
  // `dispatched`: which call ids the dispatcher is to say it ran, where a test says its calls on the bus itself.
  const dispatcher: Dispatcher = o.dispatched === undefined ? stood.dispatcher : { ...stood.dispatcher, dispatched: o.dispatched };
  const provider = typeof given === 'function' ? given(bus) : given;
  // The fixture's dispatcher runs its calls as `t1`: the turn counts only its own.
  const r = await runTurn({ turnId: 't1', kind: 'chat', input: 'open linkedin', provider, request: { model: 'm', prefix: '', tools: o.tools === true ? registry.list() : [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus, ...(o.signal === undefined ? {} : { signal: o.signal }) });
  return { error: r.ok ? '' : r.error, said: events.find((e) => e.type === 'turn.error') };
};

describe('runTurn', () => {
  it('streams, dispatches tools between rounds, and emits the whole trace on the bus', async () => {
    const { result, events } = await asked(fakeProvider());
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.value.text).toBe('found 1');
    expect(result.value.finish).toBe('stop');
    expect(result.value.usage).toEqual({ ...EMPTY_USAGE, input: 20, output: 10 });
    expect(result.value.messages.map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant']);
    // The turn's model requests (2026-12-03): one a round where Briefy runs the loop.
    expect(events.find((e) => e.type === 'turn.done')).toMatchObject({ requests: 2 });
    expect(events.map((e) => e.type)).toEqual(['turn.started', 'turn.delta', 'tool.called', 'tool.result', 'turn.delta', 'turn.done']);
    expect(result.value.ttftMs).not.toBeNull();
  });

  // Task row 81: what the model says it is doing is the status row's, never the answer's.
  it('says what the model says it is doing on the bus as it comes, and keeps it out of the answer', async () => {
    const { result, events } = await asked(toolless('Nothing is failing.', { doing: 'I’ll check the board first.' }));
    expect(result.ok && result.value.text).toBe('Nothing is failing.');
    expect(events.map((e) => e.type)).toEqual(['turn.started', 'turn.doing', 'turn.delta', 'turn.done']);
    expect(events[1]).toMatchObject({ type: 'turn.doing', turnId: 't1', text: 'I’ll check the board first.' });
  });

  it('says output its vendor sent and Briefy does not model on the bus, by its kind, and keeps it out of the answer', async () => {
    const { result, events } = await asked(toolless('Done.', { plain: '{"status":"compacting"}' }));
    expect(result.ok && result.value.text).toBe('Done.');
    expect(events.map((e) => e.type)).toEqual(['turn.started', 'turn.unmodeled', 'turn.delta', 'turn.done']);
    expect(events[1]).toMatchObject({ type: 'turn.unmodeled', turnId: 't1', kind: 'system/status', text: '{"status":"compacting"}' });
  });

  // Task row 98: the model's thinking, where its vendor says so, is the status row's too.
  it('says the model thinking on the bus as it comes — its opening, the estimate, its end — and nothing of it in the answer', async () => {
    const { result, events } = await asked(toolless('Post twice a week.', { thinks: true }));
    expect(result.ok && result.value.text).toBe('Post twice a week.');
    expect(events.map((e) => (e.type === 'turn.thinking' ? `thinking ${String(e.tokens)}${e.ended ? ' ended' : ''}` : e.type))).toEqual(['turn.started', 'thinking 0', 'thinking 150', 'thinking 150 ended', 'turn.delta', 'turn.done']);
  });

  // A reply's words are never run as a tool: a call is made only by a real tool call.
  it('runs no tool from a reply’s words: `delegate: <brief>` and `remember: <fact>` are answers, as written', async () => {
    const { bus, events, filed, dispatcher } = stand();
    for (const reply of ['delegate: add a hello function to hello.mjs', 'remember: never push to main']) {
      const r = await runTurn({ turnId: 't1', kind: 'chat', input: 'add a hello function', provider: toolless(reply), request: { model: 'fake', prefix: 'p', tools: [], maxOutputTokens: 60, effort: 'none' }, history: [], dispatcher, bus });
      expect(r.ok && r.value.text, reply).toBe(reply);
    }
    expect([filed, events.filter((e) => e.type === 'tool.called')]).toEqual([[], []]);
  });
});

/** A path that says what its last request held: two rounds, each with its own reading, the vendor's dated name. */
const measuring = (named: Pick<Reading, 'model' | 'asked'> = { model: 'model-b-20260501' }): Provider => {
  const inner = fakeProvider();
  let round = 0;
  return {
    ...inner,
    async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
      round += 1;
      for await (const ev of inner.stream(req)) yield ev.type === 'done' ? { ...ev, reading: { context: round * 12_000, window: round === 1 ? null : 400_000, ...named } } : ev;
    },
  };
};

/** Round one's answer as its vendor returned it: reasoning sealed among the words and the call (task row 52). */
const SEALED: readonly ReplayBlock[] = [{ type: 'thinking', thinking: '', signature: 'seal-1' }, { type: 'text', text: 'checking… ' }, { type: 'tool_use', id: 'c1', name: 'recall', input: { query: 'node' } }];

/** A path that seals its reasoning, keeping every request it was sent. */
const sealing = (sent: ChatRequest[]): Provider => {
  const inner = fakeProvider();
  return {
    ...inner,
    async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
      sent.push(req);
      for await (const ev of inner.stream(req)) yield ev.type === 'done' && sent.length === 1 ? { ...ev, replay: SEALED } : ev;
    },
  };
};

describe('the model’s sealed reasoning (task row 52)', () => {
  it('goes back with its round’s calls inside the turn, as the vendor returned it', async () => {
    const sent: ChatRequest[] = [];
    await asked(sealing(sent));
    expect(sent[1]?.messages[1]).toEqual({ role: 'assistant', content: 'checking… ', toolCalls: [{ id: 'c1', name: 'recall', input: { query: 'node' } }], replay: SEALED });
  });

  it('stays in the history as it was sent, the line with its state too, so the next turn is read from the cache', async () => {
    const sent: ChatRequest[] = [];
    const { result } = await asked(sealing(sent));
    expect(result.ok && result.value.messages.slice(0, -1)).toEqual(sent.at(-1)?.messages);
  });
});

// Every number shown is one the provider sent.
describe('what the thread holds, as the vendor said it', () => {
  const run = async (provider: Provider, held: (u: Usage) => number): Promise<Stamped | undefined> => (await asked(provider, held)).events.find((e) => e.type === 'turn.done');

  it('the last request’s context, its window and its model — never the turn’s sum', async () => {
    const done = await run(measuring(), (u) => u.input + u.output);
    // Round two's reading, not round one's, and not the path's own sum (30); the date dropped from the name.
    expect(done).toMatchObject({ held: 24_000, window: 400_000, model: 'model-b' });
  });

  it('the path’s own sum where the vendor said nothing, and no window or model it did not name', async () => {
    const done = await run(fakeProvider(), (u) => u.input + u.output);
    expect(done).toMatchObject({ held: 30, asked: 'fake' });
    expect(done).not.toHaveProperty('window');
    expect(done).not.toHaveProperty('model');
  });

  it('nothing of the thread where no model was asked: no name, no size, no window', async () => {
    const own: Provider = { ...fakeProvider(), async *stream() { await Promise.resolve(); yield { type: 'delta', text: 'Estimated cost: $0.35' }; yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 1, requests: 0 }; } };
    const done = await run(own, () => 30);
    expect(done).toMatchObject({ requests: 0 });
    for (const field of ['held', 'window', 'model', 'asked', 'contextPolicy']) expect(done).not.toHaveProperty(field);
  });

  it('a model its vendor never named is said as the one asked for, the thread’s own before the request’s', async () => {
    const sum = (u: Usage): number => u.input + u.output;
    const own = await run(measuring({ model: null, asked: 'thread-model' }), sum);
    expect(own).toMatchObject({ asked: 'thread-model' });
    expect(own).not.toHaveProperty('model');
    expect(await run(measuring({ model: null }), sum)).toMatchObject({ asked: 'fake' });
  });
});

describe('a turn with pictures, and a turn stopped (2026-09-24)', () => {
  const image = { mediaType: 'image/png' as const, data: 'iVBORw0KGgo=' };

  it('sends the picture on the line\'s message, and keeps it for the next line', async () => {
    const { bus, dispatcher } = stand();
    const sent: ChatRequest[] = [];
    const r = await runTurn({ turnId: 't1', kind: 'chat', input: '@shot.png what is this', content: '[image: shot.png] what is this', images: [image], provider: { ...toolless('a red circle', { sent }), toolMode: 'dispatch' }, request: { model: 'm', prefix: '', tools: [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus });
    // The line the person typed rides with it, so the words it is sent are walled but for those (`providers/walled-chat.ts`).
    expect(sent[0]?.messages.at(-1)).toEqual({ role: 'user', content: '[image: shot.png] what is this', images: [image], typed: '@shot.png what is this' });
    expect(r.ok && r.value.messages[0]).toEqual(sent[0]?.messages.at(-1));
  });

  /** What the provider's catch said of a request that closed early (`providers/stream.ts failedEvent`). */
  const CUT = tryAgain('The answer stopped early', 'The request was closed before the model finished.');
  /** A turn stopped before its vendor answered, the stop carrying `reason` (none: Esc's). */
  const stoppedWith = async (reason?: unknown): Promise<Erred> => {
    const stop = new AbortController();
    stop.abort(reason);
    return erred(toolless('', { fail: 'session: The operation was aborted.', fault: CUT }), { signal: stop.signal });
  };

  it('says "stopped" for a turn the person stopped, not the vendor\'s "The operation was aborted."', async () => {
    const { error, said } = await stoppedWith();
    expect(error).toMatch(new RegExp(`^${STOPPED}, \\d+ s in\\. Ran: no tool\\. It had said nothing yet\\.$`, 'u'));
    // The vendor's fault was about its own words; the person's stop says itself, with no "send it again" on it.
    expect(said).toMatchObject({ type: 'turn.error', message: error, stopped: true });
    expect(said).not.toHaveProperty('fault');
    // A stop Briefy gives a reason for is not the person's.
    expect((await stoppedWith('Briefy restarted')).said).not.toHaveProperty('stopped');
  });

  /** A turn in a checkout with one changed file, stopped with `reason` or failing on its own, on `bus` where given. */
  const inDirty = async (o: { readonly reason?: unknown; readonly stop?: false; readonly bus?: (bus: EventBus) => EventBus } = {}): Promise<{ readonly r: Awaited<ReturnType<typeof runTurn>>; readonly events: Stamped[] }> => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'a.js': 'ok\n' }, 'the project');
    await writeFile(join(cwd, 'a.js'), 'changed\n');
    const { bus, events, dispatcher } = stand(), stop = new AbortController();
    if (o.stop !== false) stop.abort(o.reason);
    const r = await runTurn({ turnId: 't1', kind: 'chat', input: 'go', provider: toolless('', { fail: 'session: The operation was aborted.', fault: CUT }), request: { model: 'm', prefix: '', tools: [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus: o.bus?.(bus) ?? bus, cwd, signal: stop.signal });
    return { r, events };
  };
  /** git's count answered at once with one changed entry, so no stalled runner cuts the line a stop is to say; every other
   *  git call runs. What the count reads from a real checkout is `checkout-differs.test.ts`'s. */
  const statusAnswered = () => {
    const real = daemonGit.daemonGit;
    const asked = vi.spyOn(daemonGit, 'daemonGit').mockImplementation((at, args, io) => (args.includes('status') ? Promise.resolve(ok(' M a.js\n')) : real(at, args, io)));
    onTestFinished(() => { asked.mockRestore(); });
    return (): number => asked.mock.calls.filter(([, args]) => args.includes('status')).length;
  };
  const differs = (events: readonly Stamped[]): readonly string[] => events.flatMap((e) => (e.type === 'turn.unmodeled' && e.kind === 'checkout' ? [e.text] : []));

  it('says, after its stop, how many files its checkout holds apart from its last commit', async () => {
    statusAnswered();
    const { events } = await inDirty();
    await vi.waitFor(() => { expect(differs(events)).toHaveLength(1); }, { timeout: 10_000 });
    expect(events.filter((e) => e.type === 'turn.error' || e.type === 'turn.unmodeled').map((e) => (e.type === 'turn.error' ? 'stop' : e.text))).toEqual(['stop', '1 file in your checkout differs from its last commit']);
  });

  // Each beside a stop that does say it, and git's count is asked only once: by the stop that says it.
  it('says nothing of the files where Briefy closed under it, or where it failed on its own', async () => {
    const counted = statusAnswered();
    const shut = await inDirty({ reason: SHUT_UNDER }), failedAlone = await inDirty({ stop: false }), told = await inDirty();
    await vi.waitFor(() => { expect(differs(told.events)).toHaveLength(1); }, { timeout: 10_000 });
    expect([shut.r.ok || shut.r.error.startsWith(SHUT_UNDER), differs(shut.events), differs(failedAlone.events), counted()]).toEqual([true, [], [], 1]);
  });

  it('never rejects where saying the files throws, as an emit does once the store is shut', async () => {
    const throwing = (bus: EventBus): EventBus => ({ ...bus, emit: (e, o) => { if (e.type === 'turn.unmodeled') throw new Error('the store is shut'); return bus.emit(e, o); } });
    statusAnswered();
    const logged = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    try {
      expect((await inDirty({ bus: throwing })).r.ok).toBe(false);
      await vi.waitFor(() => { expect(logged.mock.calls.some(([line]) => String(line).includes('were not said: the store is shut'))).toBe(true); }, { timeout: 10_000 });
    } finally { logged.mockRestore(); }
  });

  // Both vendors' own SDKs end a stream you stop with no error at all.
  it('says "stopped" where a key’s stream just ends at the stop, and asks it for no more words', async () => {
    const sent: ChatRequest[] = [], signal = AbortSignal.abort();
    const { error } = await erred({ ...toolless('', { sent }), toolMode: 'dispatch' }, { signal });
    expect(error).toMatch(new RegExp(`^${STOPPED}, `, 'u'));
    expect(sent).toHaveLength(1);
  });

  // 2026-12-15: half an answer, stopped with Esc, was kept as a whole one, and the next line read it as said.
  it('ends a turn stopped mid-answer as stopped, not as a finished answer', async () => {
    const stop = new AbortController();
    const half: Provider = { ...toolless(''), toolMode: 'dispatch', async *stream(): AsyncGenerator<StreamEvent> {
      yield { type: 'delta', text: 'The three causes are: first' };
      await Promise.resolve();
      stop.abort();
    } };
    const { error, said } = await erred(half, { signal: stop.signal });
    expect(error).toMatch(new RegExp(`^${STOPPED}, `, 'u'));
    expect(said).toMatchObject({ type: 'turn.error' });
  });

  // The plan's wave 6: the vendor's failure reaches the chat with its maker's what, why and next beside its words.
  it('says a vendor’s failure on the bus as its maker said it, its words as they came', async () => {
    const { error, said } = await erred(toolless('', { fail: 'session: The operation was aborted.', fault: CUT }));
    expect(error).toBe('session: The operation was aborted.');
    expect(said).toMatchObject({ type: 'turn.error', message: error, fault: CUT });
  });

  it('says a line that went on elsewhere as moved — a note, never a failure (every first run drew it red)', async () => {
    const { said } = await stoppedWith({ moved: 'this folder is a repo now — the line goes on there' });
    expect(said).toMatchObject({ message: 'this folder is a repo now — the line goes on there', moved: true });
  });
});

// Offline, one line of error, and the tries counted as the reference CLI counts them.
describe('a vendor that tries again', () => {
  it('puts each try on the bus and answers when one gets through — a retry never ends the turn', async () => {
    const { bus, events, dispatcher } = stand();
    const answers = toolless('pong');
    const flaky: Provider = {
      ...answers,
      async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
        yield { type: 'retry', attempt: 1, of: 10, inMs: 500, reason: 'can’t connect to the API' };
        yield { type: 'retry', attempt: 2, of: 10, inMs: 1_000, reason: 'can’t connect to the API' };
        yield* answers.stream(req);
      },
    };
    const r = await runTurn({ turnId: 't3', kind: 'chat', input: 'ping', provider: flaky, request: { model: 'm', prefix: '', tools: [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus });
    expect(r.ok && r.value.text).toBe('pong');
    expect(events.map((e) => e.type)).toEqual(['turn.started', 'turn.retry', 'turn.retry', 'turn.delta', 'turn.done']);
    expect(events[2]).toMatchObject({ type: 'turn.retry', turnId: 't3', attempt: 2, of: 10, inMs: 1_000, reason: 'can’t connect to the API' });
  });
});

/** A tool path that says each round's lines in turn and keeps every request it was sent. */
const rounds = (said: readonly (readonly StreamEvent[])[], sent: ChatRequest[]): Provider => {
  const ended: StreamEvent = { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: null };
  // eslint-disable-next-line @typescript-eslint/require-await
  const stream = async function* (req: ChatRequest): AsyncGenerator<StreamEvent> {
    const script = said[sent.push(req) - 1] ?? [];
    yield* script.at(-1)?.type === 'done' ? script : [...script, ended];
  };
  return { id: 'openai', toolMode: 'dispatch', keepsHistory: false, stream, close: () => Promise.resolve() };
};

/** Turn t15's own last words (2026-10-12): a promise, and no call after it. */
const T15 = '**Next step:** let me file the vitest fix now, so test runs fall back to a writable folder when home is locked. Without it, every goal’s checks fail the same way.';

// An answer's words stand as written. "Let me file the fix now" with no call is the answer: no round after it and no
// note in it; the person reads it and says "go on".
describe('an answer that ends on what it will do is the answer, as written', () => {
  it('ends there, on a path whose tools Briefy runs and on one whose vendor runs its own', async () => {
    for (const managed of [false, true]) {
      const { bus, events, dispatcher, registry } = stand();
      const sent: ChatRequest[] = [];
      const base = rounds([[{ type: 'delta', text: T15 }], [{ type: 'delta', text: 'never asked for' }]], sent);
      const provider: Provider = managed ? { ...base, id: 'codex-thread', toolMode: 'managed', keepsHistory: true } : base;
      const r = await runTurn({ turnId: 't1', kind: 'chat', input: 'how is it doing?', provider, request: { model: 'm', prefix: '', tools: registry.list(), maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus });
      const shown = events.flatMap((e) => (e.type === 'turn.delta' ? [e.text] : [])).join('');
      expect([sent.length, r.ok && r.value.text, shown], String(managed)).toEqual([1, T15, T15]);
    }
  });
});

// The first-time walk, 2026-11-28: "…and I will file it.I cannot: …" — a round's words ran on from the round before.
describe('a reply said over several rounds', () => {
  it('starts each later round’s words on a paragraph of their own, and keeps each round’s text as said', async () => {
    const sent: ChatRequest[] = [];
    const provider = rounds([[{ type: 'delta', text: 'Reading it.' }, { type: 'tool_call', call: { id: 'c1', name: 'recall', input: { query: 'x' } } }], [{ type: 'delta', text: 'Found' }, { type: 'delta', text: ' it.' }]], sent);
    const { result, events } = await asked(provider);
    expect(events.flatMap((e) => (e.type === 'turn.delta' ? [e.text] : []))).toEqual(['Reading it.', '\n\nFound', ' it.']);
    expect(result.ok ? result.value.text : result.error).toBe('Found it.');
  });
});

// A local model's answer stopped at 4,000 tokens a round, silently, and the turn ended on half of it.
describe('an answer that stops at its output cap', () => {
  it('says each stop, and asks the model once a turn to go on from where it stopped', async () => {
    const sent: ChatRequest[] = [];
    const capped: StreamEvent = { type: 'done', usage: EMPTY_USAGE, finish: 'length', providerTtftMs: null };
    const { result, events } = await asked(rounds([[{ type: 'delta', text: 'Part one, ' }, capped], [{ type: 'delta', text: 'part two, ' }, capped], [{ type: 'delta', text: 'never asked' }]], sent));
    expect(sent).toHaveLength(2);
    expect(sent[1]?.messages.slice(-2)).toEqual([{ role: 'assistant', content: 'Part one, ', toolCalls: [] }, { role: 'user', content: CAPPED.told }]);
    expect(events.flatMap((e) => (e.type === 'turn.unmodeled' ? [[e.kind, e.text]] : []))).toEqual([['output cap', CAPPED.said(60)], ['output cap', CAPPED.said(60)]]);
    expect(result.ok && result.value.text).toBe('part two, ');
  });
});

/** A round saying `text` beside one `recall` call. */
const acting = (n: number, text = ''): readonly StreamEvent[] => [
  ...(text === '' ? [] : [{ type: 'delta', text } as const]),
  { type: 'tool_call', call: { id: `a${String(n)}.0`, name: 'recall', input: { query: 'x' } } },
];

// S55: a new line silently cut the chat's running turn (54 s of work lost, no text). A new line waits for the running
// turn, or the cut turn says it was cut and what it had done.
describe('a cut turn says it was cut and what it had done (S55)', () => {
  /** Round one says a word and calls `recall`; round two is cut — by `stop`, or by the vendor's own session. */
  const cutIn = (stop: AbortController | null): Provider => {
    const first = rounds([acting(1, 'Looking. ')], []);
    let round = 0;
    return {
      ...first,
      async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
        round += 1;
        if (round === 1) {
          yield* first.stream(req);
          return;
        }
        stop?.abort();
        await Promise.resolve();
        yield { type: 'error', message: stop === null ? 'interrupted' : 'session: The operation was aborted.' };
      },
    };
  };
  const run = (stop: AbortController | null): Promise<Erred> => erred(cutIn(stop), { tools: true, ...(stop === null ? {} : { signal: stop.signal }) });

  it('a turn the person stopped after a tool ran says so, how long it ran, the tool, and that its words stand', async () => {
    const { error, said } = await run(new AbortController());
    expect(error).toMatch(new RegExp(`^${STOPPED}, \\d+ s in\\. Ran: recall\\. Its words so far stand\\.$`, 'u'));
    expect(said).toMatchObject({ message: error });
  });

  /** The stopped line of a turn the person stopped after its session's own loop said `said` on the bus. */
  const stoppedAfter = async (said: (bus: EventBus) => void, dispatched?: Dispatcher['dispatched']): Promise<string> => {
    const stop = new AbortController();
    const session = (bus: EventBus): Provider => ({
      ...rounds([], []),
      async *stream(): AsyncGenerator<StreamEvent> {
        said(bus);
        stop.abort();
        await Promise.resolve();
        yield { type: 'error', message: 'session: The operation was aborted.' };
      },
    });
    return (await erred(session, { signal: stop.signal, ...(dispatched === undefined ? {} : { dispatched }) })).error;
  };
  const line = (ran: string): RegExp => new RegExp(`^${STOPPED}, \\d+ s in\\. Ran: ${ran}\\. Not finished: delegate — nothing came of it\\. It had said nothing yet\\.$`, 'u');

  // Stopped while its `delegate` waits on a card, a turn must not say "Ran: search, list_files, delegate", or the chat
  // tells the user the task is already filed. No result has come: nothing ran.
  it('a call still waiting when the person stops is said as not finished, never as run', async () => {
    expect(await stoppedAfter((bus) => { bus.emit({ type: 'tool.called', turnId: 't1', callId: 'm1', name: 'delegate', input: {} }); }, (_turnId, callId) => callId === 'm1')).toMatch(line('no tool'));
  });

  // An independent read, 2026-11-29: a CLI's own calls end where the CLI says — a sub-agent's results are never heard
  // here, and its Grep goes by Briefy's name for it, `search` — so only a call Briefy's dispatcher ran, by its id, can
  // be "not finished"; and one the stop itself answered ran nothing either.
  it('says a CLI’s own unheard call as run, and one of Briefy’s the stop cancelled as not finished', async () => {
    const mine = new Set(['m2']);
    const error = await stoppedAfter((bus) => {
      bus.emit({ type: 'tool.called', turnId: 't1', callId: 'toolu_1', name: 'search', input: {} });
      bus.emit({ type: 'tool.called', turnId: 't1', callId: 'm2', name: 'delegate', input: {} });
      bus.emit({ type: 'tool.result', turnId: 't1', callId: 'm2', name: 'delegate', output: { error: CANCELLED }, ms: 1 });
    }, (turnId, callId) => turnId === 't1' && mine.has(callId));
    expect(error).toMatch(line('search'));
  });

  /** A turn stopped while its one call ignores the stop, once the wait for a read is over: whether it has ended, and the
   *  hand that lets the call finish. */
  const ignoring = async (permission: Permission, changes = false) => {
    vi.useFakeTimers();
    onTestFinished(() => { vi.useRealTimers(); });
    const base = toolCtx(), stop = new AbortController(), begun = Promise.withResolvers<undefined>(), work = Promise.withResolvers<undefined>();
    const events: Stamped[] = [], kept: (readonly ChatMessage[])[] = [], order: string[] = [];
    base.bus.subscribe((e) => events.push(e));
    const look = defineTool({ name: 'look', description: '', schema: z.object({}), permission, changes: () => changes, cost: 'io', handler: async () => { begun.resolve(undefined); await work.promise; order.push('call'); return toolOk('found it'); } });
    const registry = createRegistry([look]), dispatcher = createDispatcher({ registry, bus: base.bus, permits: () => Promise.resolve('allow'), context: () => ({ ...base, signal: stop.signal }) });
    const calls = rounds([[{ type: 'tool_call', call: { id: 'c1', name: 'look', input: {} } }]], []);
    let round = 0;
    const provider: Provider = { ...calls, async *stream(req) { round += 1; if (round === 1) yield* calls.stream(req); else yield { type: 'error', message: 'The operation was aborted.' }; } };
    const turn = runTurn({ turnId: 't1', kind: 'chat', input: 'look', provider, request: { model: 'm', prefix: '', tools: registry.list(), maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus: base.bus, signal: stop.signal, cut: (messages) => { kept.push(messages); } }).then((r) => { order.push('turn'); return r.ok ? '' : r.error; });
    await begun.promise;
    stop.abort();
    await vi.advanceTimersByTimeAsync(FRONT.stopHoldMs);
    return { turn, order, events, kept, finish: async () => { work.resolve(undefined); await vi.advanceTimersByTimeAsync(0); } };
  };

  it('ends without a read that ignores the stop, says it still runs, to the next turn too, and drops its late answer', async () => {
    const c = await ignoring('read');
    expect(await c.turn).toMatch(new RegExp(`^${STOPPED}, \\d+ s in\\. Ran: no tool\\. Still running: look — what it came to is not known\\. It had said nothing yet\\.$`, 'u'));
    expect(c.kept[0]?.find((m) => m.role === 'tool')).toMatchObject({ callId: 'c1', output: LEFT, isError: true });
    const said = c.events.length;
    await c.finish();
    expect([c.order, c.events.length, JSON.stringify(c.events).includes('found it')]).toEqual([['turn', 'call'], said, false]);
  });

  it.each([['a write', 'write', false], ['a command that asks by itself', 'ask', false], ['a call that needs no leave and sets files changing', 'read', true]] as const)('waits for %s that ignores the stop, so nothing it writes lands beside the next turn', async (_, permission, changes) => {
    const c = await ignoring(permission, changes);
    expect(c.order).toEqual([]);
    await c.finish();
    expect(await c.turn).toMatch(/Ran: look\./u);
    expect(c.order).toEqual(['call', 'turn']);
    expect(c.kept[0]?.find((m) => m.role === 'tool')).toMatchObject({ output: 'found it', isError: false });
  });

  it('a turn stopped in a browser goal names what the goal pressed, and never that nothing came of it', async () => {
    const error = await stoppedAfter((bus) => {
      bus.emit({ type: 'tool.called', turnId: 't1', callId: 'm1', name: 'browser', input: {} });
      bus.emit({ type: 'turn.acted', turnId: 't1', goal: 'g1', said: 'these may have run: click e2 "Send"' });
      bus.emit({ type: 'turn.acted', turnId: 't1', goal: 'g2', said: 'these may have run: click e3 "Add"' });
      bus.emit({ type: 'turn.acted', turnId: 't1', goal: 'g2', said: '' });
    }, (_turnId, callId) => callId === 'm1');
    expect(error).toMatch(new RegExp(`^${STOPPED}, \\d+ s in\\. Ran: no tool\\. Not finished: browser\\. Browser: these may have run: click e2 "Send"\\. It had said nothing yet\\.$`, 'u'));
  });

  it('a turn its vendor’s session cut says that, never a bare “interrupted”', async () => {
    const { error } = await run(null);
    expect(error).toMatch(/^stopped — its session interrupted it, \d+ s in\. Ran: recall\. Its words so far stand\.$/u);
  });
});

/** A round that calls `recall` — with a key in its input that must never reach the turn's words. */
const KEY = 'sk-ant-api03-not-a-real-key';
const recalling = (n: number): readonly StreamEvent[] => [{ type: 'tool_call', call: { id: `c${String(n)}`, name: 'recall', input: { query: KEY } } }];
/** The words the turn ended with on the bus, after everything it streamed. */
const saidOn = (events: readonly Stamped[]): string => events.flatMap((e) => (e.type === 'turn.delta' ? [e.text] : [])).join('');

// No count of rounds ends a turn, as none ends a plain agent's: a research turn must not end with "Out of tool rounds
// (5)". An answer of no words still ends with words, saying what ran. Every front path, by its own id and toolMode:
// `providers/turn-paths.test.ts`.
const PAST_FIVE = [0, 1, 2, 3, 4, 5, 6, 7];
const SAID_NOTHING = 'The answer came back with no words. Ran: recall ×8. Left: the answer itself, from what ran. Say “go on” to carry it on.';
describe('a line said while the answer works, and an answer with no words (2026-12-13)', () => {
  it('joins the running turn at its next round, or keeps it going where it was about to end', async () => {
    for (const at of [0, 1]) {
      const sent: ChatRequest[] = [], said = [[], []].map((_, i) => (i === at ? [{ text: 'also the docs', ref: 'r1' }] : []));
      const script: readonly (readonly StreamEvent[])[] = [recalling(0), [{ type: 'delta', text: 'node is 24.' }], [{ type: 'delta', text: 'and the docs say so.' }]];
      const { result, events } = await asked(rounds(script, sent), undefined, undefined, { inbox: () => said.shift() ?? [] });
      expect(sent).toHaveLength(at + 2);
      expect(sent.at(-1)?.messages.at(-1)).toEqual({ role: 'user', content: 'also the docs' });
      // Nothing done before the line is lost or done again.
      expect(sent.at(-1)?.messages.filter((m) => m.role === 'tool')).toHaveLength(1);
      expect(events.filter((e) => e.type === 'turn.steered')).toMatchObject([{ input: 'also the docs', ref: 'r1' }]);
      expect(result.ok && result.value.messages.filter((m) => m.role === 'user')).toHaveLength(2);
    }
  });

  it('hears what landed between two rounds, as news and never as the person’s line', async () => {
    const sent: ChatRequest[] = [], calls: Dispatcher = { call: () => Promise.resolve({ ...ok('found'), news: () => 'event: task #3 done' }) };
    const { events } = await asked(rounds([recalling(0), [{ type: 'delta', text: 'and #3 is done.' }]], sent), undefined, calls);
    expect(sent.at(-1)?.messages.at(-2)).toMatchObject({ role: 'tool', output: 'found' });
    expect(sent.at(-1)?.messages.at(-1)).toEqual({ role: 'user', content: 'event: task #3 done' });
    expect(events.some((e) => e.type === 'turn.steered')).toBe(false);
  });

  it('lets go of its oldest tool outputs while it runs, once its thread is full', async () => {
    const sent: ChatRequest[] = [], calls = 21, hidden = { count: 0 };
    const full: StreamEvent = { type: 'done', usage: EMPTY_USAGE, finish: 'tool', providerTtftMs: null, reading: { context: 1_000_000 * FRONT.threadShare, window: 1_000_000, model: null } };
    await asked(rounds([...Array.from({ length: calls }, (_, n) => [...recalling(n), full]), [{ type: 'delta', text: 'done.' }]], sent), undefined, undefined, { hidden });
    const left = (req: ChatRequest | undefined): number => (req?.messages ?? []).filter((m) => m.role === 'tool' && m.output === MASKED).length;
    expect([left(sent[RAW.keepOutputs]), left(sent.at(-1)), hidden.count]).toEqual([0, RAW.keepOutputs, RAW.keepOutputs]);
  });

  it('goes on from an answer its vendor paused, sent back alone, whatever was said meanwhile', async () => {
    const sent: ChatRequest[] = [], replay: readonly ReplayBlock[] = [{ type: 'server_tool_use', id: 's1', name: 'web_search', input: { query: 'x' } }];
    const paused: StreamEvent = { type: 'done', usage: { ...EMPTY_USAGE, searches: 1 }, finish: 'paused', providerTtftMs: null, replay };
    let inbox = [{ text: 'and this' }];
    const { result } = await asked(rounds([[paused], [{ type: 'delta', text: 'Done.' }], [{ type: 'delta', text: 'That too.' }]], sent), undefined, undefined, { inbox: () => { const lines = sent.length < 2 ? [] : inbox; if (lines.length > 0) inbox = []; return lines; } });
    expect(sent[1]?.messages.at(-1)).toEqual({ role: 'assistant', content: '', toolCalls: [], replay });
    expect([sent.length, result.ok && result.value.text, result.ok && result.value.usage.searches]).toEqual([3, 'That too.', 1]);
  });

  it('is asked once for its words', async () => {
    const sent: ChatRequest[] = [];
    const { result } = await asked(rounds([recalling(0), [], [{ type: 'delta', text: 'node is 24.' }]], sent));
    expect([sent.length, result.ok && result.value.text]).toEqual([3, 'node is 24.']);
    expect(JSON.stringify(sent[2]?.messages)).toContain('Your last reply had no words');
  });

  it('keeps that asking at its place for the rest of the turn, where the model then works on', async () => {
    const sent: ChatRequest[] = [];
    const { result } = await asked(rounds([recalling(0), [], recalling(1), [{ type: 'delta', text: 'node is 24.' }]], sent));
    const at = sent.slice(2).map((r) => r.messages.findIndex((m) => m.role === 'user' && m.content.startsWith('Your last reply had no words')));
    expect([at, result.ok && result.value.text]).toEqual([[3, 3], 'node is 24.']);
  });

  it('asks again on a later turn of the same conversation, and leaves out a picture its vendor may have refused', async () => {
    const first = await asked(rounds([recalling(0), [], [{ type: 'delta', text: 'node is 24.' }]], []));
    const history = first.result.ok ? first.result.value.messages : [], sent: ChatRequest[] = [];
    await asked(rounds([recalling(1), [], [{ type: 'delta', text: 'still 24.' }]], sent), undefined, undefined, { history });
    expect(sent).toHaveLength(3);
    const picture = join(await mkdtemp(join(tmpdir(), 'briefy-turn-')), 'a.png'), kept: (readonly ChatMessage[])[] = [];
    await writeFile(picture, Buffer.from('89504e470d0a1a0a', 'hex'));
    const calls: Dispatcher = { dispatched: () => true, call: () => Promise.resolve(ok({ picture })) };
    const opening = rounds([recalling(0), recalling(0)], []);
    let round = 0;
    const provider: Provider = { ...opening, async *stream(req) {
      round += 1;
      if (round === 1) { yield* opening.stream(req); return; }
      expect(req.messages.at(-1)).toMatchObject({ images: [{ mediaType: 'image/png' }] });
      yield { type: 'error', message: 'invalid_request_error' };
    } };
    await asked(provider, undefined, calls, { cut: (messages) => { kept.push(messages); } });
    expect(JSON.stringify(kept)).not.toContain('"images"');
    // Stopped before its vendor took the picture: the call stays with its answer, and the picture goes there too.
    const esc = new AbortController();
    const halted: Dispatcher = { dispatched: () => true, call: () => { esc.abort(); return Promise.resolve(ok({ picture })); } };
    round = 0;
    await asked(provider, undefined, halted, { signal: esc.signal, cut: (messages) => { kept.push(messages); } });
    expect(kept.at(-1)?.map((m) => m.role)).toContain('tool');
    expect(JSON.stringify(kept.at(-1))).not.toContain('"images"');
  });

  it('sends a PDF a call opened, and leaves it out of the conversation once its vendor refused it', async () => {
    const pdf = join(await mkdtemp(join(tmpdir(), 'briefy-turn-')), 'a.pdf'), kept: (readonly ChatMessage[])[] = [], sent: ChatRequest[] = [];
    await writeFile(pdf, '%PDF-1.7 words');
    const calls: Dispatcher = { dispatched: () => true, call: () => Promise.resolve(ok({ pdf })) };
    await asked(rounds([recalling(0), [{ type: 'error', message: 'invalid_request_error' }]], sent), undefined, calls, { cut: (messages) => { kept.push(messages); } });
    expect(sent[1]?.messages.at(-1)).toMatchObject({ role: 'user', content: '[PDF: a.pdf]', pdf: { name: 'a.pdf' } });
    expect([kept.length, kept.flat().filter((m) => 'pdf' in m)]).toEqual([1, []]);
  });

  it('keeps the line and how it ended when the first round fails, so the next line knows it was asked', async () => {
    const kept: (readonly ChatMessage[])[] = [];
    const failing: Provider = { ...rounds([], []), async *stream() { await Promise.resolve(); yield { type: 'error', message: 'overloaded_error' }; } };
    await asked(failing, undefined, undefined, { cut: (messages) => { kept.push(messages); } });
    expect(kept).toHaveLength(1);
    expect(kept[0]?.map((m) => m.role)).toEqual(['user', 'assistant']);
    expect(kept[0]?.[0]).toMatchObject({ content: 'which node?' });
    expect(JSON.stringify(kept[0]?.[1])).toContain('overloaded_error');
  });

  it('takes no line once it is being stopped, and keeps one it took before its vendor failed', async () => {
    for (const how of ['stopped', 'failed'] as const) {
      const stop = new AbortController(), sent: ChatRequest[] = [], kept: (readonly ChatMessage[])[] = [], inbox = [{ text: 'also the docs' }];
      const first = rounds([recalling(0)], sent);
      const provider: Provider = { ...first, async *stream(req) {
        if (sent.length > 0) { yield { type: 'error', message: 'overloaded' }; return; }
        yield* first.stream(req);
        if (how === 'stopped') stop.abort();
      } };
      await asked(provider, undefined, undefined, { signal: stop.signal, inbox: () => inbox.splice(0), cut: (messages) => { kept.push(messages); } });
      expect([inbox, kept[0]?.some((m) => m.role === 'user' && m.content === 'also the docs')]).toEqual(how === 'stopped' ? [[{ text: 'also the docs' }], false] : [[], true]);
    }
  });

  it('leaves what a stopped or dropped turn did to the next one: its line, its calls and their results', async () => {
    for (const how of ['stopped', 'dropped'] as const) {
      const stop = new AbortController(), first = rounds([recalling(0)], []), kept: (readonly string[])[] = [];
      let round = 0;
      const provider: Provider = { ...first, async *stream(req) {
        round += 1;
        if (round === 1) { yield* first.stream(req); return; }
        if (how === 'stopped') stop.abort();
        yield { type: 'error', message: how === 'stopped' ? 'The operation was aborted.' : 'The socket connection was closed unexpectedly.' };
      } };
      await asked(provider, undefined, undefined, { signal: stop.signal, cut: (messages) => { kept.push(messages.map((m) => m.role)); } });
      expect(kept, how).toEqual([['user', 'assistant', 'tool', 'assistant']]);
    }
  });
});

describe('a turn whose connection drops', () => {
  const drop: StreamEvent = { type: 'error', message: 'The socket connection was closed unexpectedly.', dropped: true };
  const dropping = (times: number): Provider => rounds([...Array.from({ length: times }, () => [drop]), [{ type: 'delta', text: 'node is 24.' }]], []);

  it('is sent once more with the reason shown, and answers', async () => {
    const { result, events } = await asked(dropping(1));
    expect(result.ok && result.value.text).toBe('node is 24.');
    expect(events.filter((e) => e.type === 'turn.retry')).toMatchObject([{ attempt: 1, of: 1, reason: 'The socket connection was closed unexpectedly.' }]);
  });

  it('sends each round once more, a later round’s drop too', async () => {
    const { result, events } = await asked(rounds([[drop], recalling(0), [drop], [{ type: 'delta', text: 'node is 24.' }]], []));
    expect(result.ok && result.value.text).toBe('node is 24.');
    expect(events.filter((e) => e.type === 'turn.retry')).toHaveLength(2);
  });

  it('says in plain words that it dropped again, with the way to send it again', async () => {
    const { result, events } = await asked(dropping(2));
    expect(result.ok).toBe(false);
    expect(events.find((e) => e.type === 'turn.error')).toMatchObject({ fault: { what: 'The connection to the model dropped', why: 'Briefy sent the request once more, and it dropped again.', fix: { again: true } } });
  });

  // A reply cannot be resumed where it stopped, so it is not sent again by itself: it is said cut, with the resend.
  it('says a reply cut after it began was cut, sends nothing again, and offers the resend', async () => {
    const { result, events } = await asked(rounds([[{ type: 'delta', text: 'node is' }, drop], [{ type: 'delta', text: ' never asked' }]], []));
    expect(result.ok).toBe(false);
    expect(events.filter((e) => e.type === 'turn.retry')).toEqual([]);
    expect(events.find((e) => e.type === 'turn.error')).toMatchObject({ message: 'The socket connection was closed unexpectedly.', fault: { what: 'The reply was cut off', why: 'The connection to the model dropped after the answer had begun.', next: 'Send it again', fix: { again: true } } });
  });
});

describe('a turn runs every round its model calls tools in, and never ends in silence (S66)', () => {
  it('runs a model past five rounds of calls, each round free to call, and ends on its answer', async () => {
    const sent: ChatRequest[] = [];
    const { result, events } = await asked(rounds([...PAST_FIVE.map(recalling), [{ type: 'delta', text: 'node is 24.' }]], sent));
    expect(sent.map((r) => r.toolChoice)).toEqual(Array.from({ length: 9 }, () => 'auto'));
    expect(events.filter((e) => e.type === 'tool.called')).toHaveLength(8);
    expect(result.ok && result.value.text).toBe('node is 24.');
    const kept = result.ok ? result.value.messages : [];
    expect(kept.filter((m) => m.role === 'tool')).toHaveLength(8);
  });

  it('an answer of no words after its calls ends with words — what it ran — kept as the history’s last answer', async () => {
    const { result, events } = await asked(rounds([...PAST_FIVE.map(recalling), []], []));
    const text = result.ok ? result.value.text : result.error;
    expect(text).toBe(SAID_NOTHING);
    expect(saidOn(events)).toBe(text);
    expect(events.at(-1)?.type).toBe('turn.done');
    // The next line carries it on: the words are the history's last answer, after every result, and no key is in them.
    const kept = result.ok ? result.value.messages : [];
    expect(kept.at(-1)).toEqual({ role: 'assistant', content: text, toolCalls: [] });
    expect(kept.filter((m) => m.role === 'tool')).toHaveLength(8);
    expect(text).not.toContain(KEY);
  });

  it('says it once — and never counts another turn’s calls', async () => {
    const { bus, events, dispatcher, registry } = stand();
    bus.emit({ type: 'tool.called', turnId: 't0', callId: 'x', name: 'board', input: {} });
    const provider = rounds([...PAST_FIVE.map(recalling), []], []);
    const r = await runTurn({ turnId: 't1', kind: 'chat', input: 'which node?', provider, request: { model: 'm', prefix: '', tools: registry.list(), maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus });
    expect(r.ok && r.value.text).toBe(SAID_NOTHING);
    expect(events.filter((e) => e.type === 'turn.delta')).toHaveLength(1);
  });

  // The review of task #248 and its fix #251: an event's or a task's empty answer is its caller's to say — the news stays
  // drawn (`news-said.ts`), "the task was not filed" — after calls or with none.
  it('leaves an event’s or a task’s empty answer empty, after calls or with none, and says nothing on the bus', async () => {
    for (const kind of ['event', 'task'] as const) {
      for (const called of [false, true]) {
        const { bus, events, dispatcher, registry } = stand();
        const provider = called ? rounds([...PAST_FIVE.map(recalling), []], []) : toolless('');
        const r = await runTurn({ turnId: 't1', kind, input: 'news', provider, request: { model: 'm', prefix: '', tools: called ? registry.list() : [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus });
        const which = `${kind}, ${called ? 'after calls' : 'with none'}`;
        expect(r.ok && r.value.text, which).toBe('');
        expect(saidOn(events), which).toBe('');
        expect(events.filter((e) => e.type === 'tool.called'), which).toHaveLength(called ? 8 : 0);
        expect(events.at(-1)?.type, which).toBe('turn.done');
      }
    }
  });

  it('names only the tools a registry could name: an invented one is refused, never said', () => {
    expect(unfinished(['recall', 'recall', 'not a tool; rm -rf', 'x'.repeat(65), ''])).toBe('The answer came back with no words. Ran: recall ×2. Left: the answer itself, from what ran. Say “go on” to carry it on.');
  });
});

// The win plan's proof section (2026-12-03): a turn that made or changed something ends with what Briefy checked.
describe('a turn ends with a receipt of what Briefy itself checked', () => {
  /** A film ffprobe reads as 12.4 s, 1080×1920, 30 fps, with sound. */
  const film: Probe = () => Promise.resolve({ ok: true, said: '', out: JSON.stringify({ streams: [{ codec_type: 'video', width: 1080, height: 1920, avg_frame_rate: '30/1' }, { codec_type: 'audio' }], format: { duration: '12.4' } }) });
  type Step = { readonly id?: string; readonly name: string; readonly input: Record<string, unknown>; readonly output: unknown; readonly during?: Event; readonly act?: () => Promise<void> };
  /** A vendor loop that runs its own calls (managed), said on the bus as the own door says them, and a film it made. */
  const acting = (steps: readonly Step[], made?: string) => (bus: EventBus): Provider => ({
    id: 'acp', toolMode: 'managed', keepsHistory: true,
    async *stream(): AsyncGenerator<StreamEvent> {
      for (const [i, s] of steps.entries()) {
        const callId = s.id ?? `own-${String(i)}`;
        bus.emit({ type: 'tool.called', turnId: 't1', callId, name: s.name, input: s.input });
        if (s.during !== undefined) bus.emit(s.during);
        await s.act?.();
        bus.emit({ type: 'tool.result', turnId: 't1', callId, name: s.name, output: s.output, ms: 1 });
      }
      if (made !== undefined) await madeLines(made, [{ path: `${made}/reel.mp4`, made: true }], { probe: film, turnId: 't1' });
      yield { type: 'delta', text: 'Done.' };
      yield { type: 'done', finish: 'stop', usage: EMPTY_USAGE, providerTtftMs: null };
    },
    close: () => Promise.resolve(),
  });
  /** The folder declares these checks: a shell line that is exactly one's command is that check's run. */
  const DECLARED = [{ name: 'test', run: 'npm test' }, { name: 'unit', run: 'npx vitest run' }, { name: 'cargo', run: 'cargo test' }, { name: 'lint', run: 'npm run -s lint' }];
  const doneOf = async (provider: (bus: EventBus) => Provider, input: string, declared = DECLARED, { cwd = '/repo', filed = () => true }: { readonly cwd?: string; readonly filed?: () => boolean } = {}): Promise<Stamped | undefined> => {
    const { bus, events, dispatcher } = stand();
    const read = vi.spyOn(checks, 'declaredChecks').mockResolvedValue({ checks: declared, source: 'declared', note: '' });
    try {
      await runTurn({ turnId: 't1', kind: 'chat', input, provider: provider(bus), request: { model: 'm', prefix: '', tools: [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus, cwd, filed });
    } finally { read.mockRestore(); }
    return events.find((e) => e.type === 'turn.done');
  };
  const edit: Step = { name: 'edit', input: { path: 'src/app.ts' }, output: { added: 3, removed: 1 } };

  it('says the check that passed after the last change by its name, and the file made with its measures', async () => {
    const tested: Step = { name: 'shell', input: { command: 'npm test' }, output: 'Test Files 2 passed\nTests 6 passed (6)' };
    const done = await doneOf(acting([edit, tested], '/repo'), 'make a 10-second vertical reel');
    expect(done).toMatchObject({ receipt: 'checked: test passed, run by the chat itself · not reviewed · made reel.mp4 (12.4 s, 1080×1920, 30 fps, sound: yes)' });
  });

  it('says a made file on its own folder\'s turn only: every folder\'s chat counts its turns from t1, in one daemon', async () => {
    // Another folder's turn of the same id has measured a file, and has not ended.
    await madeLines('/work', [{ path: '/work/cut.mp4', made: true }], { probe: film, turnId: 't1' });
    expect(await doneOf(acting([], '/repo'), 'make a reel')).toMatchObject({ receipt: 'checked: made reel.mp4 (12.4 s, 1080×1920, 30 fps, sound: yes)' });
    expect(await doneOf(acting([]), 'and the cut?', DECLARED, { cwd: '/work' })).toMatchObject({ receipt: 'checked: made cut.mp4 (12.4 s, 1080×1920, 30 fps, sound: yes)' });
  });

  it('says a failing run as failed, and only that the change is not reviewed where no declared check ran after it', async () => {
    const failing: Step = { name: 'shell', input: { command: 'npx vitest run' }, output: { error: 'exit 1\nTests 2 failed | 4 passed' } };
    expect(await doneOf(acting([failing, edit]), 'fix it')).toMatchObject({ receipt: 'not reviewed' });
    expect(await doneOf(acting([edit, failing]), 'fix it')).toMatchObject({ receipt: 'checked: unit failed, run by the chat itself · not reviewed' });
    // Briefy guesses no test run from a line's words: where the folder declares no check, the line is no test run.
    expect(await doneOf(acting([edit, failing]), 'fix it', [])).toMatchObject({ receipt: 'not reviewed' });
  });

  // `npm test | tail` exits as tail does, and `echo npm test` ran nothing: only the exact command is the check's run.
  it.each(['npm test | tail -5', 'echo npm test'])('counts no line that only holds a check’s command: %s', async (command) => {
    const piped: Step = { name: 'shell', input: { command }, output: 'Tests 2 failed | 4 passed' };
    expect(await doneOf(acting([edit, piped]), 'fix it')).toMatchObject({ receipt: 'not reviewed' });
  });

  it('says a check refused before it ran as neither passed nor failed', async () => {
    const refused: Step = { name: 'shell', input: { command: 'npm test' }, output: { error: 'denied by user: shell', refused: true } };
    expect(await doneOf(acting([edit, refused]), 'fix it')).toMatchObject({ receipt: 'not reviewed' });
    const failing: Step = { ...refused, output: { error: 'exit 1' } };
    expect(await doneOf(acting([edit, failing, refused]), 'fix it')).toMatchObject({ receipt: 'checked: test failed, run by the chat itself · not reviewed' });
  });

  // Work the chat did itself is read by no other model, and nothing said so.
  it('says nothing of a review where the turn changed no code', async () => {
    const tested: Step = { name: 'shell', input: { command: 'npm test' }, output: 'ok' }, notes: Step = { name: 'edit', input: { path: 'notes.md' }, output: { added: 1, removed: 0 } };
    expect(await doneOf(acting([notes, tested]), 'tidy the notes')).not.toHaveProperty('receipt');
  });

  it('puts failed checks first and counts what its length leaves out', async () => {
    const declared = Array.from({ length: 40 }, (_, i) => ({ name: `check-number-${String(i)}`, run: `run ${String(i)}` }));
    const ran = declared.map((c, i): Step => ({ name: 'shell', input: { command: c.run }, output: i === 39 ? { error: 'exit 1' } : 'ok' }));
    const done = await doneOf(acting([edit, ...ran]), 'fix it', declared), said = done?.type === 'turn.done' ? done.receipt ?? '' : '';
    expect(said.startsWith('checked: check-number-39 failed, run by the chat itself · check-number-0 passed, run by the chat itself')).toBe(true);
    // Every check, and that no review read the change.
    const shown = said.split(' · ');
    expect(shown.at(-1)).toBe(`+${String(declared.length + 1 - (shown.length - 1))} more`);
  });

  // A red check stays red on the line however another check ended after it, and none is called the tests but by its name.
  it('names each declared check it ran with that check’s own last exit', async () => {
    const red = (command: string): Step => ({ name: 'shell', input: { command }, output: { error: 'exit 1' } }), green = (command: string): Step => ({ name: 'shell', input: { command }, output: 'ok' });
    expect(await doneOf(acting([edit, red('npm test'), green('npm run -s lint')]), 'fix it')).toMatchObject({ receipt: 'checked: test failed, run by the chat itself · lint passed, run by the chat itself · not reviewed' });
    expect(await doneOf(acting([edit, green('npm run -s lint')]), 'fix it')).toMatchObject({ receipt: 'checked: lint passed, run by the chat itself · not reviewed' });
    expect(await doneOf(acting([edit, red('npm test'), red('npm run -s lint'), green('npm test')]), 'fix it')).toMatchObject({ receipt: 'checked: lint failed, run by the chat itself · test passed, run by the chat itself · not reviewed' });
  });

  it('says no test run where a shell line changed code after it', async () => {
    const tested: Step = { name: 'shell', input: { command: 'npm test' }, output: 'Tests 6 passed (6)' };
    const ran = ({ code }: { readonly code: boolean }): Step => ({ name: 'shell', input: { command: 'node scripts/gen.mjs' }, output: '', during: { type: 'chat.ran', turnId: 't1', id: 's1', command: 'node scripts/gen.mjs', root: '/repo', changed: 1, code } });
    expect(await doneOf(acting([edit, tested, ran({ code: true })]), 'fix it')).toMatchObject({ receipt: 'not reviewed' });
    expect(await doneOf(acting([edit, tested, ran({ code: false })]), 'fix it')).toMatchObject({ receipt: 'checked: test passed, run by the chat itself · not reviewed' });
    expect(await doneOf(acting([ran({ code: true }), tested]), 'fix it')).toMatchObject({ receipt: 'checked: test passed, run by the chat itself · not reviewed' });
  });

  it('says no number of tests: a runner that prints several counts is not guessed at', async () => {
    const cargo: Step = { name: 'shell', input: { command: 'cargo test' }, output: 'test result: ok. 5 passed; 0 failed\n\n   Doc-tests app\ntest result: ok. 0 passed; 0 failed' };
    expect(await doneOf(acting([edit, cargo]), 'fix it')).toMatchObject({ receipt: 'checked: cargo passed, run by the chat itself · not reviewed' });
  });

  it('says plainly that nothing was filed where no delegate call filed any work', async () => {
    const refused = (n: number): Step => ({ name: 'delegate', input: { task: 'add a search command', onGoal: `g${String(n)}` }, output: `not filed: no goal g${String(n)}` });
    expect(await doneOf(acting([1, 2, 3, 4, 5, 6, 7].map(refused)), 'add a search command', DECLARED, { filed: () => false })).toMatchObject({ receipt: 'checked: nothing was filed: delegate was called 7 times' });
    const filed: Step = { name: 'delegate', input: { task: 'add a search command' }, output: '→ implement #1', during: { type: 'task.created', taskId: '1', brief: 'add a search command', compiled: null } };
    expect(await doneOf(acting([refused(1), filed]), 'add a search command')).not.toHaveProperty('receipt');
  });

  it('carries none where the turn made and changed nothing, and counts Briefy’s own end-of-turn run by its id', async () => {
    expect(await doneOf(acting([]), 'which node?')).not.toHaveProperty('receipt');
    // The run the chat's checked hook draws: a command the turn's start did not read as declared still counts, by the
    // id only Briefy gives, and is said as that command.
    const own: Step = { id: 'checked-1', name: 'shell', input: { command: 'make check' }, output: 'tests: passed (make check)' };
    expect(await doneOf(acting([edit, own]), 'fix it')).toMatchObject({ receipt: 'checked: make check passed · not reviewed' });
  });

  // Briefy runs one check at a turn's end: the line says which, whose run each result was, and what it has no result of.
  onHost('names the checks that cover the change and Briefy did not run, and keeps the chat’s own runs apart from its own', async () => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'a.js': 'ok\n' }, 'the project');
    const declared = [{ name: 'format', run: 'grep -q fine a.js' }, { name: 'clippy', run: 'grep -c fine a.js' }, { name: 'test', run: 'cat a.js' }, { name: 'site', run: 'true', covers: ['site/**'] }];
    const change: Step = { name: 'shell', input: { command: 'echo fine > a.js' }, output: '', during: { type: 'chat.ran', turnId: 't1', id: 's1', command: 'echo fine > a.js', root: cwd, changed: 1, code: true }, act: () => writeFile(join(cwd, 'a.js'), 'fine\n') };
    const ran = (command: string): Step => ({ name: 'shell', input: { command }, output: 'fine' });
    // A check inside a longer line has no exit of its own: Briefy has no result of it, and says so.
    expect(await doneOf(acting([change, ran('cat a.js | tail -1; grep -c fine a.js | tail -1')]), 'fix it', declared, { cwd })).toMatchObject({ receipt: 'checked: format passed · not checked by Briefy: clippy, test · not reviewed' });
    await writeFile(join(cwd, 'a.js'), 'ok\n');
    expect(await doneOf(acting([change, ran('cat a.js')]), 'fix it', declared, { cwd })).toMatchObject({ receipt: 'checked: test passed, run by the chat itself · format passed · not checked by Briefy: clippy · not reviewed' });
  }, 60_000);
});

// Every chat path ends its turn through one check of Briefy's own: a CLI with no stop hook is sent the red as one round
// more, as a key's own loop is.
describe('a turn whose change leaves a declared check red', () => {
  onHost.each(['managed', 'dispatch'] as const)('goes on once with the failing output, on a %s path, and ends whatever comes back', async (toolMode) => {
    const cwd = await tempRepo();
    await commitFiles(cwd, { 'a.js': 'ok\n', '.briefy.json': JSON.stringify({ checks: [{ name: 'types', run: 'grep -q ok a.js || { echo "a.js is not ok"; exit 1; }' }] }) }, 'the project');
    const { bus, events, dispatcher } = stand(), heard: string[] = [];
    const provider: Provider = {
      id: 'acp', toolMode, keepsHistory: false,
      async *stream(req): AsyncGenerator<StreamEvent> {
        const last = req.messages.at(-1);
        heard.push(last?.role === 'user' ? last.content : '');
        // The model's own time before its first call: git has read the folder by then.
        await vi.waitUntil(() => files.mock.settledResults[0]?.type === 'fulfilled', { timeout: 20_000 });
        const callId = `c${String(heard.length)}`, command = `echo bad${String(heard.length)} > a.js`;
        bus.emit({ type: 'tool.called', turnId: 't1', callId, name: 'shell', input: { command } });
        await writeFile(join(cwd, 'a.js'), `bad${String(heard.length)}\n`);
        bus.emit({ type: 'tool.result', turnId: 't1', callId, name: 'shell', output: '', ms: 1 });
        yield* [{ type: 'delta', text: `Done ${String(heard.length)}.` }, { type: 'done', finish: 'stop', usage: EMPTY_USAGE, providerTtftMs: null }] satisfies readonly StreamEvent[];
      },
      close: () => Promise.resolve(),
    };
    const files = vi.spyOn(CHECKING, 'files');
    try {
      const r = await runTurn({ turnId: 't1', kind: 'chat', input: 'break it', provider, request: { model: 'm', prefix: '', tools: [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus, cwd });
      expect(heard).toEqual(['break it', expect.stringContaining('a.js is not ok')]);
      expect(r.ok && [r.value.text, r.value.messages.map((m) => m.role)]).toEqual(['Done 2.', ['user', 'assistant', 'user', 'assistant']]);
      expect(events.filter((e) => e.type === 'turn.done')).toMatchObject([{ receipt: 'checked: types failed · not reviewed' }]);
    } finally { files.mockRestore(); }
  }, 60_000);
});
