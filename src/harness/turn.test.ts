import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { EventBus, Stamped } from '../core/events.js';
import { EMPTY_USAGE, type ChatRequest, type Provider, type ReplayBlock, type StreamEvent, type Usage } from '../providers/types.js';
import { toolCtx } from '../tools/fixture.js';
import { tools } from '../tools/index.js';
import { defineTool, toolOk, type ToolContext } from '../tools/types.js';
import { createRegistry } from '../tools/registry.js';
import { err, ok } from '../core/result.js';
import { askingPermits, CANCELLED, createDispatcher, type Dispatcher } from './dispatch.js';
import { runTurn, STOPPED } from './turn.js';
import { narrated, owed, planned, promised, taken, unfinished } from './word-kept.js';
import type { Probe } from './kept-facts.js';
import { madeLines } from './made-here.js';
import { askedOf, mismatchOf, receiptLine } from './turn-checked.js';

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
const toolless = (reply: string, o: { readonly sent?: ChatRequest[]; readonly fail?: string; readonly doing?: string; readonly thinks?: true } = {}): Provider => ({
  id: 'codex-thread',
  toolMode: 'none',
  keepsHistory: true,
  // eslint-disable-next-line @typescript-eslint/require-await
  async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
    o.sent?.push(req);
    if (o.fail !== undefined) {
      yield { type: 'error', message: o.fail };
      return;
    }
    if (o.doing !== undefined) yield { type: 'doing', text: o.doing };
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
const asked = async (provider: Provider, held?: (u: Usage) => number, calls?: Dispatcher): Promise<{ readonly result: Awaited<ReturnType<typeof runTurn>>; readonly events: readonly Stamped[] }> => {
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

  it.each([['', false], ['recall', false], ['unknown', false], ['', true]] as const)('records a final batch without a continuation, including refusals; other calls continue (%s, refused %s)', async (extra, refused) => {
    const { bus, events, registry: shared } = stand();
    const record = defineTool({
      name: 'record', description: 'record', schema: z.object({ text: z.string() }), permission: 'read',
      cost: 'free', recordOnly: true, handler: (input) => Promise.resolve(refused ? err('record refused') : toolOk(input.text)),
    });
    const registry = createRegistry([...shared.list(), record]);
    const base = toolCtx();
    const dispatcher = createDispatcher({ registry, bus, permits: askingPermits, context: () => ({ ...base, bus }) });
    const sent: ChatRequest[] = [];
    const provider = rounds([[
      { type: 'delta', text: 'SQLite fits.' },
      { type: 'tool_call', call: { id: 'record', name: 'record', input: { text: 'keep this' } } },
      ...(extra === '' ? [] : [{ type: 'tool_call' as const, call: { id: 'extra', name: extra, input: { query: 'node' } } }]),
    ], [{ type: 'delta', text: 'Continued answer.' }]], sent);
    const result = await runTurn({
      turnId: 't1', kind: 'chat', input: 'which store?', provider,
      request: { model: 'fake', prefix: '', tools: registry.list(), maxOutputTokens: 60, effort: 'none' },
      history: [], dispatcher, bus,
    });
    if (!result.ok) throw new Error(result.error);
    expect(sent).toHaveLength(extra === '' ? 1 : 2);
    expect(result.value.text).toBe(extra === '' ? 'SQLite fits.' : 'Continued answer.');
    expect(events.flatMap((e) => e.type === 'tool.result' && e.name === 'record' ? [e.output] : []))
      .toEqual([refused ? { error: 'record refused' } : 'keep this']);
    if (extra === '') {
      expect(result.value.messages).toEqual([
        { role: 'user', content: 'which store?' }, { role: 'assistant', content: 'SQLite fits.', toolCalls: [] },
      ]);
    } else {
      expect(sent[1]?.messages.filter((m) => m.role === 'tool').map((m) => m.name)).toEqual(['record', extra]);
    }
    expect(events.at(-1)?.type).toBe('turn.done');
  });

  // Task row 81: what the model says it is doing is the status row's, never the answer's.
  it('says what the model says it is doing on the bus as it comes, and keeps it out of the answer', async () => {
    const { result, events } = await asked(toolless('Nothing is failing.', { doing: 'I’ll check the board first.' }));
    expect(result.ok && result.value.text).toBe('Nothing is failing.');
    expect(events.map((e) => e.type)).toEqual(['turn.started', 'turn.doing', 'turn.delta', 'turn.done']);
    expect(events[1]).toMatchObject({ type: 'turn.doing', turnId: 't1', text: 'I’ll check the board first.' });
  });

  // Task row 98: the model's thinking, where its vendor says so, is the status row's too.
  it('says the model thinking on the bus as it comes — its opening, the estimate, its end — and nothing of it in the answer', async () => {
    const { result, events } = await asked(toolless('Post twice a week.', { thinks: true }));
    expect(result.ok && result.value.text).toBe('Post twice a week.');
    expect(events.map((e) => (e.type === 'turn.thinking' ? `thinking ${String(e.tokens)}${e.ended ? ' ended' : ''}` : e.type))).toEqual(['turn.started', 'thinking 0', 'thinking 150', 'thinking 150 ended', 'turn.delta', 'turn.done']);
  });

  // A plan login's thread hosts no tools of ours, and on it the model said "I can't delegate this change because
  // the coding-worker tool isn't available" (E90, 2026-09-16). The line the composer's own `delegate:` prefix
  // files is the call, spoken: it runs through the dispatcher like any other, and the ack is the turn's answer.
  it('reads a reply that is exactly `delegate: <brief>` as the delegate tool, on a path with no tools', async () => {
    const { bus, events, filed, dispatcher } = stand();
    const turn = (reply: string): ReturnType<typeof runTurn> =>
      runTurn({ turnId: 't1', kind: 'chat', input: 'add a hello function', provider: toolless(reply), request: { model: 'fake', prefix: 'p', tools: [], maxOutputTokens: 60, effort: 'none' }, history: [], dispatcher, bus });
    const spoken = await turn('delegate: add a hello function to hello.mjs\n\nHanding it over.');
    expect(spoken.ok && spoken.value.text).toBe('delegate: add a hello function to hello.mjs\n\nHanding it over.\n→ implement #1: add a hello function to hello.mjs');
    // The brief stops at the blank line: the sentence after it is the model's, not the worker's.
    expect(filed).toEqual(['add a hello function to hello.mjs']);
    expect(events.map((e) => e.type)).toEqual(['turn.started', 'turn.delta', 'tool.called', 'tool.result', 'turn.delta', 'turn.done']);
    // An answer that merely mentions the word is an answer.
    const answered = await turn('No: delegate: is not something I would run here.');
    expect(answered.ok && answered.value.text).toBe('No: delegate: is not something I would run here.');
    expect(filed).toHaveLength(1);
    // …and `remember: <fact>` is the remember tool, spoken: a trailing "from now on" reaches the curator on a
    // path with no tools, classified as the composer's line would be — a prohibition is a rule.
    events.length = 0;
    const kept = await turn('remember: never push to main');
    expect(kept.ok && kept.value.text).toMatch(/^remember: never push to main\nkept m\d+ .*the judge refuses it/u);
    expect(events.flatMap((e) => (e.type === 'tool.called' ? [`${e.name} ${JSON.stringify(e.input)}`] : []))).toEqual(['remember {"text":"never push to main","kind":"rule"}']);
    expect(filed).toHaveLength(1);
  });
});

/** A path that says what its last request held: two rounds, each with its own reading, the vendor's dated name. */
const measuring = (): Provider => {
  const inner = fakeProvider();
  let round = 0;
  return {
    ...inner,
    async *stream(req: ChatRequest): AsyncGenerator<StreamEvent> {
      round += 1;
      for await (const ev of inner.stream(req)) yield ev.type === 'done' ? { ...ev, reading: { context: round * 12_000, window: round === 1 ? null : 400_000, model: 'model-b-20260501' } } : ev;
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

  it('is gone from the history the turn leaves: the line swapped in after it would void every seal', async () => {
    const { result } = await asked(sealing([]));
    expect(result.ok && result.value.messages.filter((m) => m.role === 'assistant' && m.replay !== undefined)).toEqual([]);
  });
});

// The owner, 2026-09-24: "check if all data are real and being fetched as per providers".
describe('what the thread holds, as the vendor said it', () => {
  const run = async (provider: Provider, held: (u: Usage) => number): Promise<Stamped | undefined> => (await asked(provider, held)).events.find((e) => e.type === 'turn.done');

  it('the last request’s context, its window and its model — never the turn’s sum', async () => {
    const done = await run(measuring(), (u) => u.input + u.output);
    // Round two's reading, not round one's, and not the path's own sum (30); the date dropped from the name.
    expect(done).toMatchObject({ held: 24_000, window: 400_000, model: 'model-b' });
  });

  it('the path’s own sum where the vendor said nothing, and no window or model it did not name', async () => {
    const done = await run(fakeProvider(), (u) => u.input + u.output);
    expect(done).toMatchObject({ held: 30 });
    expect(done).not.toHaveProperty('window');
    expect(done).not.toHaveProperty('model');
  });
});

describe('a turn with pictures, and a turn stopped (2026-09-24)', () => {
  const image = { mediaType: 'image/png' as const, data: 'iVBORw0KGgo=' };

  it('sends the picture on the line\'s message, and keeps only the words in the history', async () => {
    const { bus, dispatcher } = stand();
    const sent: ChatRequest[] = [];
    const r = await runTurn({ turnId: 't1', kind: 'chat', input: '@shot.png what is this', content: '[image: shot.png] what is this', images: [image], provider: toolless('a red circle', { sent }), request: { model: 'm', prefix: '', tools: [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus });
    expect(sent[0]?.messages.at(-1)).toEqual({ role: 'user', content: '[image: shot.png] what is this', images: [image] });
    expect(r.ok && r.value.messages[0]).toEqual({ role: 'user', content: '@shot.png what is this' });
  });

  /** A turn stopped before its vendor answered, the stop carrying `reason` (none: Esc's). */
  const stoppedWith = async (reason?: unknown): Promise<Erred> => {
    const stop = new AbortController();
    stop.abort(reason);
    return erred(toolless('', { fail: 'session: The operation was aborted.' }), { signal: stop.signal });
  };

  it('says "stopped" for a turn the person stopped, not the vendor\'s "The operation was aborted."', async () => {
    const { error, said } = await stoppedWith();
    expect(error).toMatch(new RegExp(`^${STOPPED}, \\d+ s in\\. Ran: no tool\\. It had said nothing yet\\.$`, 'u'));
    expect(said).toMatchObject({ message: error });
  });

  it('says a line that went on elsewhere as moved — a note, never a failure (every first run drew it red)', async () => {
    const { said } = await stoppedWith({ moved: 'this folder is a repo now — the line goes on there' });
    expect(said).toMatchObject({ message: 'this folder is a repo now — the line goes on there', moved: true });
  });
});

// The owner, 2026-09-24: offline, "one line of error" and the tries counted as the reference CLI counts them.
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
    yield* [...(said[sent.push(req) - 1] ?? []), ended];
  };
  return { id: 'openai', toolMode: 'dispatch', keepsHistory: false, stream, close: () => Promise.resolve() };
};

/** Turn t15's own last words (2026-10-12): a promise, and no call after it. */
const T15 = '**Next step:** let me file the vitest fix now, so test runs fall back to a writable folder when home is locked. Without it, every goal’s checks fail the same way.';

describe('a turn keeps its word (plan step 3)', () => {
  it('goes one more round when the answer ends promising an act it made no call for, and the act is made', async () => {
    const sent: ChatRequest[] = [];
    const provider = rounds([[{ type: 'delta', text: T15 }], [{ type: 'tool_call', call: { id: 'c1', name: 'recall', input: { query: 'vitest' } } }], [{ type: 'delta', text: 'filed it.' }]], sent);
    const { result, events } = await asked(provider);
    expect(sent).toHaveLength(3);
    const nudge = sent[1]?.messages.at(-1);
    expect(nudge?.role === 'user' ? nudge.content : '').toContain('let me file the vitest fix now');
    expect(events.some((e) => e.type === 'tool.called' && e.name === 'recall')).toBe(true);
    expect(result.ok ? result.value.text : result.error).toBe('filed it.');
  });

  it('holds it to its word once a turn, and never for an answer, a question or a promise that waits on the user', async () => {
    const twice: ChatRequest[] = [];
    await asked(rounds([[{ type: 'delta', text: T15 }], [{ type: 'delta', text: 'I will file it now.' }]], twice));
    expect(twice).toHaveLength(2);
    for (const said of ['main is green at 3ed24470.', 'Should I file the vitest fix now?', 'I’ll file the fix once you say yes.']) {
      const sent: ChatRequest[] = [];
      await asked(rounds([[{ type: 'delta', text: said }]], sent));
      expect(sent, said).toHaveLength(1);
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

/** A dispatcher that answers every call and runs none: the calls below edit, test and commit, and must not here. */
const dry: Dispatcher = { call: () => Promise.resolve(ok('done')) };
/** The calls a round makes, by what each does: `read`, `edit`, `test`, `commit` — any other word a `recall`. */
const CALLS: Readonly<Record<string, { readonly name: string; readonly input: unknown }>> = {
  read: { name: 'read_file', input: { path: 'src/harness/word-kept.ts' } },
  edit: { name: 'edit_file', input: { path: 'src/harness/word-kept.ts', old: 'x', new: 'y' } },
  test: { name: 'shell', input: { command: 'npm test' } },
  commit: { name: 'git', input: { args: ['commit', '-m', 'fix: x'] } },
};
/** A round saying `text` beside its calls — one for each act named, side by side (run through `dry`). */
const acting = (n: number, text = '', ...acts: readonly string[]): readonly StreamEvent[] => [
  ...(text === '' ? [] : [{ type: 'delta', text } as const]),
  ...(acts.length === 0 ? ['x'] : acts).map((act, i) => ({ type: 'tool_call', call: { id: `a${String(n)}.${String(i)}`, ...(CALLS[act] ?? { name: 'recall', input: { query: act } }) } }) as const),
];
const said = (text: string): readonly StreamEvent[] => [{ type: 'delta', text }];
const PLAN = 'I’ll edit word-kept.ts, then test, then commit.';
const nudgeOf = (sent: readonly ChatRequest[], i: number): string => {
  const m = sent[i]?.messages.at(-1);
  return m?.role === 'user' ? m.content : '';
};
/** The steps of the plan `said` still owed after one shell call runs `command`. */
const leftAfter = (command: string, said = PLAN): readonly string[] | undefined => {
  const plan = planned(said);
  if (plan === null) throw new Error('no plan');
  return owed(taken(plan, [{ name: 'shell', input: { command } }]))?.left;
};

// S7/S60 a turn ends on a narration line or on edit cards: "edit, then test, then commit" never finishes in one ask
// (word-kept.ts:6 catches only "let me / I'll"). After its edits are answered, the turn goes on to the steps it said it
// would take, or ends saying what is left.
describe('a turn goes on to the steps it said it would take (S7/S60)', () => {
  it('hears a promise of edit, test or commit, and a narrated step, and never advice or a question', () => {
    expect([PLAN, 'Edits are in. Now running the tests.', 'Committing now.', 'Next, I commit.', 'We’ll push it.'].map((s) => promised(s) !== null)).toEqual([true, true, true, true, true]);
    expect(['Then run npm test.', 'Should I commit?', 'Running the tests is up to you.', 'The fix is in.'].map(promised)).toEqual([null, null, null, null]);
    expect(planned(`Found it. ${PLAN}`)).toEqual({ said: PLAN, steps: ['edit', 'test', 'commit'], left: ['edit', 'test', 'commit'] });
    expect(planned('I’ll edit word-kept.ts.')).toBeNull();
  });

  it('hears a narrated step only as a fragment it heads, never a finished sentence that ends in "now"', () => {
    const narrated = ['Running the tests now.', 'Committing…', 'Now editing word-kept.ts, then testing.', 'Making the change now.'];
    expect(narrated.map((s) => promised(s) !== null)).toEqual([true, true, true, true]);
    const finished = ['Checking the logs shows the suite passes now.', 'Reading the diff, everything looks fine now.', 'The fix is in. Making sense of it now.', 'Now testing is covered by the new case.'];
    expect(finished.map(promised)).toEqual([null, null, null, null]);
  });

  it('goes one more round when the answer ends narrating a step it took no call for', async () => {
    const sent: ChatRequest[] = [];
    const { result } = await asked(rounds([said('Edits are in. Now running the tests.'), acting(1), said('All 12 pass.')], sent));
    expect(sent).toHaveLength(3);
    expect(nudgeOf(sent, 1)).toContain('Now running the tests.');
    expect(result.ok && result.value.text).toBe('All 12 pass.');
  });

  it('after its edit is answered, holds the turn to the rest of its plan, saying how far it got', async () => {
    const sent: ChatRequest[] = [];
    const { result } = await asked(rounds([acting(1, PLAN, 'edit'), said('Edited it.'), said('Test and commit are left: the edit card was refused.')], sent), undefined, dry);
    expect(sent).toHaveLength(3);
    expect(nudgeOf(sent, 2)).toBe(`Not from the user: you said “${PLAN}”, and your answer ended after 1 of its 3 steps. Do the rest now with your tools, or say in one line what is left and why.`);
    expect(result.ok && result.value.text).toBe('Test and commit are left: the edit card was refused.');
  });

  it('lets a plan whose every step a call took end where it ends, and holds a turn again after a round that acted', async () => {
    const done: ChatRequest[] = [];
    const { result } = await asked(rounds([acting(1, PLAN, 'edit'), acting(2, '', 'test'), acting(3, '', 'commit'), said('Committed.')], done), undefined, dry);
    expect(done).toHaveLength(4);
    expect(result.ok && result.value.text).toBe('Committed.');
    // Nudged, it acted; ending on a promise again, it is nudged again.
    const again: ChatRequest[] = [];
    await asked(rounds([said(T15), acting(1), said('Now running the tests.'), acting(2), said('They pass.')], again));
    expect(again).toHaveLength(5);
  });

  it('counts a step when a call takes it, not a round: a read before the edit takes no step, and calls side by side take one each', async () => {
    // read, edit, test — three rounds, and the commit never ran: the turn is held to it.
    const short: ChatRequest[] = [];
    await asked(rounds([acting(1, PLAN, 'read'), acting(2, '', 'edit'), acting(3, '', 'test'), said('Tests pass.'), said('Committed.')], short), undefined, dry);
    expect(short).toHaveLength(5);
    expect(nudgeOf(short, 4)).toContain('ended after 2 of its 3 steps');
    // edit and test side by side in one round, then the commit: every step taken, and no hold.
    const sideBySide: ChatRequest[] = [];
    const { result } = await asked(rounds([acting(1, PLAN, 'edit', 'test'), acting(2, '', 'commit'), said('Committed.')], sideBySide), undefined, dry);
    expect(sideBySide).toHaveLength(3);
    expect(result.ok && result.value.text).toBe('Committed.');
  });

  it('takes a step by what a call does, never by a path or words in its input that only name the act (the review of fix #717)', async () => {
    const plan = planned(PLAN);
    const about = [{ name: 'read_file', input: { path: 'edit-test-commit.ts' } }, { name: 'shell', input: { command: 'cat edit-test-commit.ts' } }, { name: 'git', input: { args: ['log', '--grep', 'edit test commit'] } }, { name: 'recall', input: { query: 'edit, test, commit' } }];
    expect(plan === null ? null : owed(taken(plan, about))?.left).toEqual(['edit', 'test', 'commit']);
    const doing = [{ name: 'edit_file', input: { path: 'a.ts', old: 'x', new: 'y' } }, { name: 'shell', input: { command: 'npm run test:near && git commit -m "fix: test"' } }];
    expect(plan === null ? null : owed(taken(plan, doing))).toBeNull();
    // Through a turn: a read of edit-test-commit.ts, then "Done." — no edit, test or commit ran, and the turn is held.
    const sent: ChatRequest[] = [];
    await asked(rounds([[...said(PLAN), { type: 'tool_call', call: { id: 'r1', name: 'read_file', input: { path: 'edit-test-commit.ts' } } }], said('Done.'), said('All three are left.')], sent), undefined, dry);
    expect(nudgeOf(sent, 2)).toContain('ended after 0 of its 3 steps');
  });

  it('takes no step from a command that only prints or names the plan\'s words (the review of #686)', () => {
    for (const printed of ['echo edit test commit', 'printf edit test commit', 'echo edit && echo test && echo commit', 'echo edit test commit | cat']) {
      expect(leftAfter(printed)).toEqual(['edit', 'test', 'commit']);
    }
    // Where the command runs its words they still count: scripts, subcommands, targets.
    expect(leftAfter('npm run test:near && git commit -m "fix: x"')).toEqual(['edit']);
    expect(leftAfter('make test')).toEqual(['edit', 'commit']);
    expect(leftAfter('cd src && echo edit && git commit -m x')).toEqual(['edit', 'test']);
  });

  it('takes a runner\'s subcommand or script, never the branch, pattern or package it names (the review of task #782)', () => {
    for (const named of ['git log edit', 'git checkout test', 'git branch commit', 'git grep commit src', 'npm view test', 'git show edit && npm info test']) {
      expect(leftAfter(named)).toEqual(['edit', 'test', 'commit']);
    }
    expect(leftAfter('npm test && yarn run test && bun run test:near && npx playwright test')).toEqual(['edit', 'commit']);
  });

  it('takes the step a wrapped command or a runner outside the package tools does (the review of task #782)', () => {
    for (const tested of ['time npm test', 'CI=1 npm test', 'env CI=1 npm test', 'nohup npm test', 'mvn clean test', 'dotnet test', 'cargo test']) {
      expect(leftAfter(tested)).toEqual(['edit', 'commit']);
    }
    expect(leftAfter('sudo git commit -m x')).toEqual(['edit', 'test']);
    const BUILT = 'I’ll install it, then build, then test.';
    expect(leftAfter('pip install x', BUILT)).toEqual(['build', 'test']);
    expect(leftAfter('docker build .', BUILT)).toEqual(['install', 'test']);
    expect(leftAfter('gradle build', BUILT)).toEqual(['install', 'test']);
    expect(leftAfter('docker compose build', BUILT)).toEqual(['install', 'test']);
    expect(leftAfter('docker container commit x && gh pr checkout test')).toEqual(['edit', 'test']);
    expect(leftAfter('time echo install build test', BUILT)).toEqual(['install', 'build', 'test']);
  });

  it('takes a subcommand\'s act, never the resource it names, where the subcommand is no group (the re-check of fix #784)', () => {
    for (const named of ['docker inspect commit', 'docker run test', 'docker rm edit', 'gh browse test', 'docker compose run test']) {
      expect(leftAfter(named)).toEqual(['edit', 'test', 'commit']);
    }
  });

  /** A turn on a path whose vendor runs its own tools: each round's words, the requests it was sent, and what it showed. */
  const managedTurn = async (lines: readonly (readonly StreamEvent[])[], input: string): Promise<{ readonly sent: ChatRequest[]; readonly text: string | false; readonly shown: string }> => {
    const { bus, events, dispatcher } = stand();
    const sent: ChatRequest[] = [];
    const provider: Provider = { ...rounds(lines, sent), id: 'codex-thread', toolMode: 'managed', keepsHistory: true };
    const r = await runTurn({ turnId: 't1', kind: 'chat', input, provider, request: { model: 'm', prefix: '', tools: [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus });
    return { sent, text: r.ok && r.value.text, shown: saidOn(events) };
  };

  it('holds a managed path — its vendor runs its own tools, and it asks for none of ours — to its word too', async () => {
    const { sent, text } = await managedTurn([said('Edited word-kept.ts. Now running the tests.'), said('Tests pass; committed as 1b9d2ed4.')], 'edit, then test, then commit');
    expect(sent).toHaveLength(2);
    expect(nudgeOf(sent, 1)).toContain('Now running the tests.');
    expect(text).toBe('Tests pass; committed as 1b9d2ed4.');
  });

  // The chat exam, 2026-11-29: asked which of two totals was right, the chat on the installed CLI read the six right
  // files and answered, ending on its offer to file the fix. Read as a broken promise, it was sent "your answer ended on
  // … and called no tool" and answered again in one line that nothing was filed: that line was the turn's result.
  it('leaves a managed path’s closing offer alone: the answer is the result, with no round after it and no note', async () => {
    for (const offer of ['Say “fix it” and I’ll file it.', 'Tell me where the logs live and I’ll read last week’s numbers.', 'I will file the fix as a task for a worker.']) {
      const answer = `The checkout figure is right: the invoice gives the cap once for each line. Nothing is filed yet. ${offer}`;
      const { sent, text, shown } = await managedTurn([said(answer), said('never asked for')], 'which number is right, and why do they differ?');
      expect(sent, offer).toHaveLength(1);
      expect(text, offer).toBe(answer);
      expect(shown, offer).toBe(answer);
    }
  });

  it('hears on a managed path only an act said as under way, never one said as still to come', () => {
    expect(['Edits are in. Now running the tests.', 'Committing now.', 'Next, I commit.'].map((s) => narrated(s) !== null)).toEqual([true, true, true]);
    expect(['Say “fix it” and I’ll file it.', 'I’ll file it now.', 'Let me run the tests.', 'Should I commit now?', 'The fix is in.'].map(narrated)).toEqual([null, null, null, null, null]);
  });

  it('ends saying what is left when the answer, held to its word once, breaks it again', async () => {
    const { result, events } = await asked(rounds([said(T15), said('I will file it now.')], []));
    const text = result.ok ? result.value.text : result.error;
    expect(text).toBe('I will file it now.\nThe turn ended before a step it said it would take. Ran: no tool. Left: “I will file it now.”. Say “go on” to carry it on.');
    // The round after it starts on a paragraph of its own (the first-time walk, 2026-11-28).
    expect(saidOn(events)).toBe(`${T15}\n\n${text}`);
  });
});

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

  // The third walk (2026-11-28): stopped while its `delegate` waited on a card, the turn said "Ran: search, list_files,
  // delegate", and the chat then told the owner the task was already filed. No result had come: nothing ran.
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

// S66: the last round is sent with toolChoice none, and a model may still call tools or say nothing — the turn ended
// with turn.done and no words. Every front path, by its own id and toolMode: `providers/turn-paths.test.ts`.
describe('a turn that runs out of tool rounds never ends in silence (S66)', () => {
  it('a model that keeps calling tools every round ends with words — what it ran and what is left — and its last round runs none', async () => {
    const sent: ChatRequest[] = [];
    const { result, events } = await asked(rounds([0, 1, 2, 3, 4, 5].map(recalling), sent));
    expect(sent.map((r) => r.toolChoice)).toEqual(['auto', 'auto', 'auto', 'auto', 'auto', 'none']);
    expect(events.filter((e) => e.type === 'tool.called')).toHaveLength(5);
    const text = result.ok ? result.value.text : result.error;
    expect(text).toBe('Out of tool rounds (5) before the answer was done. Ran: recall ×5. Left: recall (asked for, not run). Say “go on” to carry it on.');
    expect(saidOn(events)).toBe(text);
    expect(events.at(-1)?.type).toBe('turn.done');
    // The next line carries it on: the words are the history's last answer, after every result, and no key is in them.
    const kept = result.ok ? result.value.messages : [];
    expect(kept.at(-1)).toEqual({ role: 'assistant', content: text, toolCalls: [] });
    expect(kept.filter((m) => m.role === 'tool')).toHaveLength(5);
    expect(text).not.toContain(KEY);
  });

  it('a last round that returns empty text ends with words', async () => {
    const { result } = await asked(rounds([...[0, 1, 2, 3, 4].map(recalling), []], []));
    expect(result.ok && result.value.text).toBe('Out of tool rounds (5) before the answer was done. Ran: recall ×5. Left: the answer itself, from what ran. Say “go on” to carry it on.');
  });

  it('keeps what a last round said beside its calls, and the act it promised, and adds what is left', async () => {
    const said: (readonly StreamEvent[])[] = [...[0, 1, 2, 3, 4].map(recalling), [{ type: 'delta', text: 'Recall finds nothing yet. Let me run the tests next.' }, ...recalling(5)]];
    const { result, events } = await asked(rounds(said, []));
    const text = result.ok ? result.value.text : result.error;
    expect(text).toBe('Recall finds nothing yet. Let me run the tests next.\nOut of tool rounds (5) before the answer was done. Ran: recall ×5. Left: “Let me run the tests next.” — recall (asked for, not run). Say “go on” to carry it on.');
    expect(saidOn(events)).toBe(text);
  });

  it('says it once, settled, on a turn whose answer is held — and never counts another turn’s calls', async () => {
    const { bus, events, dispatcher, registry } = stand();
    bus.emit({ type: 'tool.called', turnId: 't0', callId: 'x', name: 'board', input: {} });
    const provider = rounds([...[0, 1, 2, 3, 4].map(recalling), [{ type: 'delta', text: 'Task #3 is done.' }, ...recalling(5)]], []);
    const r = await runTurn({ turnId: 't1', kind: 'event', input: 'news', provider, request: { model: 'm', prefix: '', tools: registry.list(), maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus, settle: (text) => `[${text}]` });
    expect(r.ok && r.value.text).toBe('[Task #3 is done.\nOut of tool rounds (5) before the answer was done. Ran: recall ×5. Left: recall (asked for, not run). Say “go on” to carry it on.]');
    expect(events.filter((e) => e.type === 'turn.delta')).toHaveLength(1);
  });

  // The review of task #248 and its fix #251: an event's or a task's empty answer is its caller's to say — the news stays
  // drawn (`spokenAnswer`, `news-said.ts`), "the task was not filed" — within its rounds and with every round spent.
  it('leaves an event’s or a task’s empty answer empty, its rounds spent or not, and says nothing on the bus', async () => {
    for (const kind of ['event', 'task'] as const) {
      for (const spent of [false, true]) {
        const { bus, events, dispatcher, registry } = stand();
        const settle = kind === 'event' ? { settle: (text: string): string => text } : {};
        const provider = spent ? rounds([0, 1, 2, 3, 4, 5].map(recalling), []) : toolless('');
        const r = await runTurn({ turnId: 't1', kind, input: 'news', provider, request: { model: 'm', prefix: '', tools: spent ? registry.list() : [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus, ...settle });
        const which = `${kind}, ${spent ? 'spent' : 'within its rounds'}`;
        expect(r.ok && r.value.text, which).toBe('');
        expect(saidOn(events), which).toBe('');
        expect(events.filter((e) => e.type === 'tool.called'), which).toHaveLength(spent ? 5 : 0);
        expect(events.at(-1)?.type, which).toBe('turn.done');
      }
    }
  });

  it('names only the tools a registry could name: an invented one is refused, never said', () => {
    expect(unfinished({ ran: ['recall', 'recall', 'not a tool; rm -rf', 'x'.repeat(65), ''], unrun: [], promise: null, rounds: 5 })).toBe('Out of tool rounds (5) before the answer was done. Ran: recall ×2. Left: the answer itself, from what ran. Say “go on” to carry it on.');
  });

  it('leaves an answer with words, and no calls left, as it was', async () => {
    const { result } = await asked(rounds([...[0, 1, 2, 3, 4].map(recalling), [{ type: 'delta', text: 'node is 24.' }]], []));
    expect(result.ok && result.value.text).toBe('node is 24.');
  });
});

// The win plan's proof section (2026-12-03): a turn that made or changed something ends with what Briefy checked.
describe('a turn ends with a receipt of what Briefy itself checked', () => {
  /** A film ffprobe reads as 12.4 s, 1080×1920, 30 fps, with sound. */
  const film: Probe = () => Promise.resolve({ ok: true, said: '', out: JSON.stringify({ streams: [{ codec_type: 'video', width: 1080, height: 1920, avg_frame_rate: '30/1' }, { codec_type: 'audio' }], format: { duration: '12.4' } }) });
  type Step = { readonly id?: string; readonly name: string; readonly input: Record<string, unknown>; readonly output: unknown };
  /** A vendor loop that runs its own calls (managed), said on the bus as the own door says them, and a film it made. */
  const acting = (steps: readonly Step[], made?: string) => (bus: EventBus): Provider => ({
    id: 'acp', toolMode: 'managed', keepsHistory: true,
    async *stream(): AsyncGenerator<StreamEvent> {
      for (const [i, s] of steps.entries()) {
        const callId = s.id ?? `own-${String(i)}`;
        bus.emit({ type: 'tool.called', turnId: 't1', callId, name: s.name, input: s.input });
        bus.emit({ type: 'tool.result', turnId: 't1', callId, name: s.name, output: s.output, ms: 1 });
      }
      if (made !== undefined) await madeLines(made, [{ path: `${made}/reel.mp4`, made: true }], { probe: film, turnId: 't1' });
      yield { type: 'delta', text: 'Done.' };
      yield { type: 'done', finish: 'stop', usage: EMPTY_USAGE, providerTtftMs: null };
    },
    close: () => Promise.resolve(),
  });
  const doneOf = async (provider: (bus: EventBus) => Provider, input: string): Promise<Stamped | undefined> => {
    const { bus, events, dispatcher } = stand();
    await runTurn({ turnId: 't1', kind: 'chat', input, provider: provider(bus), request: { model: 'm', prefix: '', tools: [], maxOutputTokens: 100, effort: 'none' }, history: [], dispatcher, bus });
    return events.find((e) => e.type === 'turn.done');
  };
  const edit: Step = { name: 'edit', input: { path: 'src/app.ts' }, output: { added: 3, removed: 1 } };

  it('says the tests that passed after the last change, the file made with its measures, and what was asked and not made', async () => {
    const tested: Step = { name: 'shell', input: { command: 'npm test' }, output: 'Test Files 2 passed\nTests 6 passed (6)' };
    const done = await doneOf(acting([edit, tested], '/work'), 'make a 10-second vertical reel');
    expect(done).toMatchObject({ receipt: 'reel.mp4: asked 10 s, made 12.4 s · checked: tests 6 passed · made reel.mp4 (12.4 s, 1080×1920, 30 fps, sound: yes)' });
  });

  it('says "not checked" where code changed after the last test, and a failing run as failed', async () => {
    const failing: Step = { name: 'shell', input: { command: 'npx vitest run' }, output: { error: 'exit 1\nTests 2 failed | 4 passed' } };
    expect(await doneOf(acting([failing, edit]), 'fix it')).toMatchObject({ receipt: 'not checked: no test ran after the last code change' });
    expect(await doneOf(acting([edit, failing]), 'fix it')).toMatchObject({ receipt: 'checked: tests 2 failed' });
  });

  // A fresh install's bug hunt (2026-12-10): cargo prints one result line a test binary, the doc-tests' last, and that
  // last count read as the run's said "tests 0 passed" of 48. A count line printed more than once is several runs.
  it('says no number where the runner printed its count line more than once', async () => {
    const result = (n: number): string => `test result: ok. ${String(n)} passed; 0 failed; 0 ignored; 0 measured; 0 filtered out; finished in 0.20s`;
    const cargo: Step = { name: 'shell', input: { command: 'cargo test' }, output: [31, 13, 4, 0].map(result).join('\n\n') };
    expect(await doneOf(acting([edit, cargo]), 'fix it')).toMatchObject({ receipt: 'checked: tests passed' });
  });

  it('carries none where the turn made and changed nothing, and counts Briefy’s own end-of-turn run by its id', async () => {
    expect(await doneOf(acting([]), 'which node?')).not.toHaveProperty('receipt');
    // The run the chat's checked hook draws: a command no runner's name is in still counts, by the id only Briefy gives.
    const own: Step = { id: 'checked-1', name: 'shell', input: { command: 'make check' }, output: 'tests: passed (make check)' };
    expect(await doneOf(acting([edit, own]), 'fix it')).toMatchObject({ receipt: 'checked: tests passed' });
  });

  it('reads a length, a shape and a width off the line, and keeps quiet where the file matches', () => {
    expect(askedOf('a 2 min landscape clip, 1280 wide')).toEqual({ seconds: [120], shapes: ['horizontal'], widths: [1280] });
    expect(askedOf('Trim video/weather-15s-sound.mp4 to its first 8 seconds as video/clip-8s.mp4').seconds).toEqual([8]);
    expect(askedOf('cut talk-30s.mov to 10s').seconds).toEqual([10]);
    // One line asking for several files: each file is held to the asks it can be, never only to the first one named.
    const line = 'a 20-second 1080p video, then trim it to 15 seconds, and a second vertical 9:16 cut';
    const film = (path: string, facts: string) => ({ verb: 'made' as const, path, facts });
    const cuts = [film('master.mp4', '20.0 s · 1920×1080'), film('cut.mp4', '15.0 s · 1920×1080'), film('reel.mp4', '15.0 s · 1080×1920')];
    expect(receiptLine({ codeChanged: false, tested: null, made: cuts }, line)).not.toContain('asked');
    expect(receiptLine({ codeChanged: false, tested: null, made: [film('cut.mp4', '12.0 s · 1920×1080')] }, line)).toMatch(/^cut\.mp4: asked 20 s or 15 s, made 12\.0 s · cut\.mp4: asked vertical, made 1920×1080 · /u);
    expect(mismatchOf(askedOf('a 10 s vertical reel'), '10.2 s · 1080×1920 · sound: none')).toEqual([]);
    expect(mismatchOf(askedOf('a vertical reel 1080 wide'), '10.0 s · 1920×1080')).toEqual(['asked vertical, made 1920×1080', 'asked 1080 wide, made 1920']);
    expect(receiptLine({ codeChanged: false, tested: null, made: [{ verb: 'made', path: 'a.md', facts: '3 words' }, { verb: 'changed', path: 'a.md', facts: '4 words' }] }, '')).toBe('checked: made a.md (4 words)');
  });
});
