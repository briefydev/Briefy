// The Responses API path's output cap, read on the wire (task row 53): the real SDK against a stand-in on loopback.
// Reasoning tokens count toward `max_output_tokens` (openai 7.5.0, responses.d.ts: "including visible output tokens
// and reasoning tokens"), so a side call that reasons on a cap of a few tokens can end inside its reasoning.
import { leftOut } from '../core/left-out.js';
import { describe, expect, it, vi } from 'vitest';
import { eventStream, standIn } from '../workers/fixture.js';
import { SAID_EVERY_MS } from './calling.js';
import { OLLAMA_WORDS, VLLM_WORDS, type ModelServer, type WindowWords } from './local-window.js';
import { openaiProvider } from './openai.js';
import { NO_PRICES, setPrices } from './prices.js';
import type { ChatRequest, ReplayBlock, StreamEvent } from './types.js';

const DONE = eventStream([{ type: 'response.completed', response: { id: 'r1', model: 'm', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } }]);

/** What one request sent, as the stand-in heard it. */
const sentAs = async (request: ChatRequest): Promise<Readonly<Record<string, unknown>>> => {
  const stand = await standIn(() => DONE);
  const provider = openaiProvider('test-key', `${stand.url}/v1`);
  for await (const event of provider.stream(request)) leftOut(event);
  stand.close();
  return stand.heard[0]?.body ?? {};
};
const sent = (over: Partial<ChatRequest>): Promise<Readonly<Record<string, unknown>>> => sentAs({ ...ASK, ...over });
/** The cap one request asked for. */
const capOf = async (over: Partial<ChatRequest>): Promise<unknown> => (await sent(over))['max_output_tokens'];

const UNSAID: ChatRequest = { model: 'gpt-5-nano', prefix: 'p', messages: [{ role: 'user', content: 'yes or no?' }], tools: [], toolChoice: 'none', maxOutputTokens: 8 };
const ASK: ChatRequest = { ...UNSAID, effort: 'minimal' };

/** A model server last said to run its models at `said`, and now at `now`. */
const serverAt = (said: number | null, now: number | null, words: WindowWords = OLLAMA_WORDS): ModelServer => ({ windowOf: () => Promise.resolve({ window: now, words }), said: () => ({ window: said, words }) });

/** The last event one request ended on, the server's usage block sent as given under `type`. */
const endWith = async (usage: Readonly<Record<string, unknown>>, type = 'response.completed'): Promise<StreamEvent | undefined> => {
  const stand = await standIn(() => eventStream([{ type, response: { id: 'r1', model: 'm', output: [], error: { message: 'failed' }, usage } }]));
  let last: StreamEvent | undefined;
  for await (const event of openaiProvider('test-key', `${stand.url}/v1`).stream(ASK)) last = event;
  stand.close();
  return last;
};

/** The usage one request ended on, with the server's input details as given. */
const usageWith = async (details: Readonly<Record<string, number>>): Promise<unknown> => {
  const end = await endWith({ input_tokens: 9, output_tokens: 1, total_tokens: 10, input_tokens_details: details, output_tokens_details: { reasoning_tokens: 0 } });
  return end?.type === 'done' ? end.usage : end;
};

describe('the cache count on the Responses API', () => {
  it('is unknown where the server sent no cached_tokens, never a 0% hit', async () => {
    expect(await usageWith({})).toMatchObject({ cacheRead: 0, cacheKnown: false });
  });

  it('is the server’s own where it sent one', async () => {
    expect(await usageWith({ cached_tokens: 7 })).toEqual({ input: 9, output: 1, cacheRead: 7, cacheWrite: 0 });
  });
});

describe('a usage block a compatible server cut short', () => {
  it('ends the turn with its counts and an unknown cache where it sent no input details', async () => {
    expect(await endWith({ input_tokens: 9, output_tokens: 1 })).toMatchObject({ type: 'done', usage: { input: 9, output: 1, cacheRead: 0, cacheWrite: 0, cacheKnown: false }, reading: { context: 10 } });
  });

  it('reads as unknown usage, never NaN, where it sent no token counts', async () => {
    const end = await endWith({ input_tokens_details: { cached_tokens: 2 } });
    expect(end).toMatchObject({ type: 'done', usageKnown: false, usage: { input: 0, output: 0 } });
    expect(end).not.toHaveProperty('reading');
  });

  it('keeps a failed response’s counts where it sent no input details', async () => {
    expect(await endWith({ input_tokens: 3, output_tokens: 2 }, 'response.failed')).toMatchObject({ type: 'error', message: 'failed', usageObservation: { usage: { input: 3, output: 2, cacheKnown: false }, completeness: 'complete' } });
  });
});

describe('a local model whose window the chat does not fit', () => {
  const FAILED = eventStream([{ type: 'response.failed', response: { id: 'r1', model: 'qwen3:8b', output: [], error: { code: 'server_error', message: 'request (5000 tokens) exceeds the available context size (4096 tokens)' } } }]);
  /** One request's events and what the server heard, on a server last said to run the model at `said` and now at `now`. */
  const asked = async (prefix: string, said: number | null, now = 4096, words: WindowWords = OLLAMA_WORDS): Promise<{ readonly events: readonly StreamEvent[]; readonly heard: readonly Readonly<Record<string, unknown>>[] }> => {
    const stand = await standIn(() => FAILED);
    const events: StreamEvent[] = [];
    for await (const event of openaiProvider('test-key', `${stand.url}/v1`, serverAt(said, now, words)).stream({ model: 'qwen3:8b', prefix, messages: [{ role: 'user', content: 'hi' }], tools: [], toolChoice: 'auto', maxOutputTokens: 4000, effort: 'none' })) events.push(event);
    stand.close();
    return { events, heard: stand.heard.map((h) => h.body) };
  };
  const failed = async (prefix: string): Promise<StreamEvent | undefined> => (await asked(prefix, null)).events.find((e) => e.type === 'error');
  const UNFITTED = { type: 'error', fault: { what: 'The chat does not fit in this model’s window', next: 'Start Ollama with OLLAMA_CONTEXT_LENGTH=32768 (or more), or choose a model with a bigger window with /use' } };

  it('says the window the server runs it at and the fix, not only the server’s words', async () => {
    const big = await failed('p'.repeat(20_000));
    expect(big).toMatchObject(UNFITTED);
    expect(big?.type === 'error' && big.fault?.why).toMatch(/^qwen3:8b runs with a 4,096-token window, and this chat needs about 5,0\d\d\.$/u);
    expect(await failed('p')).not.toHaveProperty('fault');
  });

  // The server would drop the start of the conversation and write a few tokens, and say it completed.
  it('is not sent where the window the server said leaves it no room, and says why', async () => {
    const { events, heard } = await asked('p'.repeat(20_000), 4096);
    expect(heard).toEqual([]);
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject(UNFITTED);
    expect(events[0]?.type === 'error' && events[0].fault?.why).toMatch(/^qwen3:8b runs with a 4,096-token window, and this chat needs about 5,0\d\d\.$/u);
  });

  it('is sent where the server runs the model at a bigger window now, with room from that window', async () => {
    const { heard } = await asked('p'.repeat(20_000), 4096, 32_768);
    expect(heard.map((b) => b['max_output_tokens'])).toEqual([4000]);
  });

  // The size is an estimate, and such a server counts the request itself: the cap is never cut to a few tokens on it.
  it('is sent with the cap asked to a server that refuses what does not fit, which then says why', async () => {
    const { events, heard } = await asked('p'.repeat(20_000), 4096, 4096, VLLM_WORDS);
    expect(heard.map((b) => b['max_output_tokens'])).toEqual([4000]);
    expect(events.at(-1)).toMatchObject({ type: 'error', fault: { what: UNFITTED.fault.what, next: 'Start vLLM with --max-model-len 32,768 (or more), or choose a model with a bigger window with /use' } });
  });
});

// A local server fills its window by dropping the start of the conversation and writing on, and says `completed` at
// the cap: an answer cut either way was cut silently.
describe('an answer on a local server', () => {
  const WINDOW = 4096;
  const ended = (usage: { readonly input: number; readonly output: number }, cap: number) => eventStream([{ type: 'response.completed', response: { id: 'r1', model: 'qwen3:8b', max_output_tokens: cap, output: [], usage: { input_tokens: usage.input, output_tokens: usage.output, total_tokens: usage.input + usage.output, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } }]);
  const request: ChatRequest = { model: 'qwen3:8b', prefix: 'p'.repeat(4000), messages: [{ role: 'user', content: 'write it' }], tools: [], toolChoice: 'auto', maxOutputTokens: WINDOW, effort: 'none' };
  const answered = async (usage: { readonly input: number; readonly output: number }, cap = 100) => {
    const stand = await standIn(() => ended(usage, cap));
    const provider = openaiProvider('test-key', `${stand.url}/v1`, serverAt(WINDOW, WINDOW));
    const events: StreamEvent[] = [];
    for await (const event of provider.stream(request)) events.push(event);
    stand.close();
    return { events, sent: stand.heard[0]?.body['max_output_tokens'], said: provider.outputCap?.(request) };
  };

  it('is sent what the request leaves of the window the server said, and that is the cap said for it', async () => {
    const { sent, said } = await answered({ input: 1000, output: 5 });
    expect(sent).toBeGreaterThan(WINDOW - 1100);
    expect(sent).toBeLessThan(WINDOW - 1000);
    expect(said).toBe(sent);
  });

  it('ends at its cap where it wrote all of it, though the server said it completed', async () => {
    expect((await answered({ input: 1000, output: 100 }, 100)).events.at(-1)).toMatchObject({ type: 'done', finish: 'length' });
    expect((await answered({ input: 1000, output: 99 }, 100)).events.at(-1)).toMatchObject({ type: 'done', finish: 'stop' });
  });

  it('says an answer that ran past the window, before its end', async () => {
    const { events } = await answered({ input: 3000, output: 1500 }, 2000);
    const [note, end] = events.slice(-2);
    expect(note).toEqual({ type: 'unmodeled', kind: 'context shift', text: 'qwen3:8b ran past its 4,096-token window (4,500 tokens): its server dropped the start of the conversation to go on, so the rest of this answer was written without it' });
    expect(end?.type === 'done' && end.reading).toEqual({ context: 4500, window: WINDOW, model: 'qwen3:8b' });
    expect((await answered({ input: 3000, output: 1000 }, 2000)).events.filter((e) => e.type === 'unmodeled')).toEqual([]);
  });

  it('says it where the request alone reached the window, though the server reports only what it kept', async () => {
    const stand = await standIn(() => ended({ input: 3000, output: 50 }, 100_000));
    const provider = openaiProvider('test-key', `${stand.url}/v1`, serverAt(null, WINDOW));
    const events: StreamEvent[] = [];
    for await (const event of provider.stream({ ...request, prefix: 'p'.repeat(20_000) })) events.push(event);
    stand.close();
    expect(events.flatMap((e) => (e.type === 'unmodeled' ? [e.text] : []))).toEqual([expect.stringMatching(/^qwen3:8b ran past its 4,096-token window \(5,0\d\d tokens\): its server dropped the start/u)]);
  });
});

describe('a side call on the Responses API', () => {
  it('keeps room to reason where it reasons: at least the room the table gives its model', async () => {
    expect(await capOf({})).toBe(64_000);
  });

  it('keeps the cap it asked where it does not reason, or where the table names no maximum for its model', async () => {
    expect(await capOf({ model: 'gpt-5.6-luna', effort: 'none' })).toBe(8);
    expect(await capOf({ model: 'qwen2.5-coder:7b' })).toBe(8);
  });

  it('says the cap it sends, for what reserves a call before it', async () => {
    const provider = openaiProvider('test-key', 'http://127.0.0.1:1/v1');
    for (const over of [{}, { model: 'gpt-5.6-luna', effort: 'none' }] as const) expect(provider.outputCap?.({ ...ACCOUNTED_REQUEST, ...over })).toBe(await capOf(over));
  });
});

// Task row 63 review: priced by the fetched list, a model that takes no reasoning can be a cheap rung, and an effort it
// does not take is a 400.
describe('reasoning on the Responses API', () => {
  it('is sent to a model that takes it, and never to one the price list says takes none', async () => {
    setPrices({ at: 'today', from: 'models.dev', models: { 'gpt-4.1-nano': { provider: 'openai', usdPerMTok: { input: 0.1, cachedInput: 0.025, output: 0.4 }, maxOutput: 32_768, context: 1_047_576, fastestEffort: null } } });
    try {
      expect((await sent({}))['reasoning']).toEqual({ effort: 'minimal' });
      const own = await sentAs(UNSAID);
      expect([own['reasoning'], own['include']]).toEqual([undefined, ['reasoning.encrypted_content']]);
      expect((await sent({ model: 'gpt-4.1-nano', effort: 'none' }))['reasoning']).toBeUndefined();
    } finally {
      setPrices(NO_PRICES);
    }
  });
});

describe('reasoning kept between tool steps', () => {
  it('asks for it encrypted, hands it back on done, sends it with the next request, and asks for no short answer', async () => {
    const reasoning = { type: 'reasoning', id: 'rs_1', summary: [{ type: 'summary_text', text: 'look first' }], encrypted_content: 'sealed' };
    const call = { type: 'function_call', id: 'fc_1', call_id: 'c1', name: 'read', arguments: '{}', status: 'completed' };
    const stand = await standIn(() => eventStream([{ type: 'response.completed', response: { id: 'r1', model: 'gpt-5-nano-2025-08-07', output: [reasoning, call], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 1 } } } }]));
    try {
      const provider = openaiProvider('test-key', `${stand.url}/v1`);
      const first: StreamEvent[] = [];
      for await (const event of provider.stream(ACCOUNTED_REQUEST)) first.push(event);
      const replay = first.flatMap((event) => (event.type === 'done' ? event.replay ?? [] : []));
      expect(replay).toEqual([{ type: 'reasoning', id: 'rs_1', encrypted: 'sealed', summary: ['look first'], model: 'gpt-5-nano-2025-08-07' }]);
      const messages: ChatRequest['messages'] = [...ACCOUNTED_REQUEST.messages, { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read', input: {} }], replay }, { role: 'tool', callId: 'c1', name: 'read', output: 'x', isError: false }];
      for await (const event of provider.stream({ ...ACCOUNTED_REQUEST, messages })) leftOut(event);
      const body = stand.heard[1]?.body ?? {};
      expect([body['include'], body['text'], (body['input'] as unknown[])[1]]).toEqual([['reasoning.encrypted_content'], undefined, { type: 'reasoning', id: 'rs_1', encrypted_content: 'sealed', summary: [{ type: 'summary_text', text: 'look first' }] }]);
    } finally { stand.close(); }
  });

  it('sends a model’s reasoning back to that model alone: left out after a switch, and to a model that takes none', async () => {
    const replay: ReplayBlock[] = [{ type: 'reasoning', id: 'rs_nano', encrypted: 'a', summary: [], model: 'gpt-5-nano-2025-08-07' }, { type: 'reasoning', id: 'rs_old', encrypted: 'b', summary: [], model: 'gpt-4.1-nano' }];
    const messages: ChatRequest['messages'] = [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b', toolCalls: [], replay }, { role: 'user', content: 'c' }];
    const reasoned = async (over: Partial<ChatRequest>): Promise<readonly unknown[]> =>
      ((await sent({ messages, ...over }))['input'] as readonly { readonly type?: string; readonly id?: string }[]).filter((i) => i.type === 'reasoning').map((i) => i.id);
    setPrices({ at: 'today', from: 'models.dev', models: { 'gpt-4.1-nano': { provider: 'openai', usdPerMTok: { input: 0.1, cachedInput: 0.025, output: 0.4 }, maxOutput: 32_768, context: 1_047_576, fastestEffort: null } } });
    try {
      expect(await reasoned({})).toEqual(['rs_nano']);
      expect(await reasoned({ model: 'gpt-5.6-luna', effort: 'none' })).toEqual([]);
      expect(await reasoned({ model: 'gpt-4.1-nano', effort: 'none' })).toEqual([]);
    } finally {
      setPrices(NO_PRICES);
    }
  });
});

const ACCOUNTED_REQUEST: ChatRequest = { model: 'gpt-5-nano', prefix: 'p', messages: [{ role: 'user', content: 'answer' }], tools: [], toolChoice: 'none', maxOutputTokens: 8, effort: 'minimal' };
const observedEvents = async (provider: ReturnType<typeof openaiProvider>) => {
  const events: StreamEvent[] = [];
  for await (const event of provider.stream(ACCOUNTED_REQUEST)) events.push(event);
  return events;
};

// Each server's own order of events: Ollama (openai/responses.go), llama.cpp (tools/server/server-task.cpp), which closes
// every item only after the last word, and the vendor's, whose reasoning is silent unless a summary is asked for.
describe('reasoning as it streams on the Responses API', () => {
  type Sent = Parameters<typeof eventStream>[0][number];
  const opens = (index: number, type: string): Sent => ({ type: 'response.output_item.added', output_index: index, item: { id: `i${String(index)}`, type, ...(type === 'reasoning' ? { summary: [] } : type === 'message' ? { role: 'assistant', content: [] } : { call_id: 'c1', name: 'read', arguments: '' }) } });
  const reasoned = { id: 'i0', type: 'reasoning', summary: [{ type: 'summary_text', text: 'look first' }], encrypted_content: 'look first' };
  const call = { id: 'i1', type: 'function_call', call_id: 'c1', name: 'read', arguments: '{}' };
  const closes = (index: number, item: object): Sent => ({ type: 'response.output_item.done', output_index: index, item });
  const summary = (delta: string): Sent => ({ type: 'response.reasoning_summary_text.delta', item_id: 'i0', output_index: 0, summary_index: 0, delta });
  const text = (delta: string): Sent => ({ type: 'response.reasoning_text.delta', item_id: 'i0', output_index: 0, content_index: 0, delta });
  const word = (delta: string): Sent => ({ type: 'response.output_text.delta', item_id: 'i1', output_index: 1, content_index: 0, delta });
  const completed = (output: readonly object[]): Sent => ({ type: 'response.completed', response: { id: 'r1', model: 'qwen3:8b', output, usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } });
  const streamed = async (events: readonly Sent[]): Promise<readonly StreamEvent[]> => {
    const stand = await standIn(() => eventStream(events));
    try { return await observedEvents(openaiProvider('test-key', `${stand.url}/v1`)); } finally { stand.close(); }
  };
  const said = (events: readonly StreamEvent[]): readonly string[] => events.map((e) => (e.type === 'thinking' ? `thinking ${String(e.tokens)}${e.ended ? ' ended' : ''}` : e.type === 'delta' ? e.text : e.type));

  it('says a summary as thinking, once for pieces that come together, and never as the answer', async () => {
    const events = await streamed([opens(0, 'reasoning'), summary('look '), summary('first'), closes(0, reasoned), opens(1, 'function_call'), closes(1, call), completed([reasoned, call])]);
    expect(said(events)).toEqual(['thinking 0', 'thinking 0 ended', 'calling', 'tool_call', 'done']);
    // What goes back to the model is what the finished answer holds, as before.
    expect(events.at(-1)).toMatchObject({ replay: [{ type: 'reasoning', id: 'i0', encrypted: 'look first', summary: ['look first'], model: 'qwen3:8b' }] });
  });

  it('ends it as the answer begins on a server that closes the item only after the last word', async () => {
    const events = [opens(0, 'reasoning'), text('look '), opens(1, 'message'), word('It is '), word('done.'), closes(0, { ...reasoned, encrypted_content: '' }), completed([])];
    expect(said(await streamed(events))).toEqual(['thinking 0', 'thinking 0 ended', 'It is ', 'done.', 'done']);
    const toCall = [opens(0, 'reasoning'), text('look '), opens(1, 'function_call'), closes(0, reasoned), closes(1, call), completed([])];
    expect(said(await streamed(toCall))).toEqual(['thinking 0', 'thinking 0 ended', 'calling', 'tool_call', 'done']);
  });

  it('opens and ends it on the pieces alone where a server names no item, and on the item alone where it sends no text', async () => {
    expect(said(await streamed([text('look '), word('Done.'), completed([])]))).toEqual(['thinking 0', 'thinking 0 ended', 'Done.', 'done']);
    expect(said(await streamed([opens(0, 'reasoning'), closes(0, reasoned), word('Done.'), completed([])]))).toEqual(['thinking 0', 'thinking 0 ended', 'Done.', 'done']);
  });

  it('says it again as a second goes by, so a long thought is never read as silence', async () => {
    const clock = vi.spyOn(Date, 'now');
    let now = 0;
    clock.mockImplementation(() => (now += SAID_EVERY_MS));
    try {
      expect(said(await streamed([opens(0, 'reasoning'), summary('a'), summary('b'), closes(0, reasoned), word('Done.'), completed([])]))).toEqual(['thinking 0', 'thinking 0', 'thinking 0', 'thinking 0 ended', 'Done.', 'done']);
    } finally { clock.mockRestore(); }
  });
});

describe('observed SDK fetch coverage', () => {
  it('marks a normal single SDK fetch without changing its request', async () => {
    const stand = await standIn(() => DONE);
    try {
      const events = await observedEvents(openaiProvider('test-key', `${stand.url}/v1`));
      expect(events.find((event) => event.type === 'done')).toMatchObject({ usageObservation: { coverage: 'single-observed-fetch', completeness: 'complete' } });
      expect(stand.heard).toHaveLength(1);
      expect(stand.heard[0]?.body['model']).toBe(ACCOUNTED_REQUEST.model);
    } finally { stand.close(); }
  });

  it('keeps concurrent SDK streams independent when one automatically retries', async () => {
    let first = true;
    const stand = await standIn(() => { if (first) { first = false; return { status: 500, type: 'application/json', body: '{"error":{"message":"retry","type":"server_error"}}' }; } return DONE; });
    try {
      const provider = openaiProvider('test-key', `${stand.url}/v1`);
      const pairs = await Promise.all([observedEvents(provider), observedEvents(provider)]);
      const observations = pairs.flatMap((events) => events.flatMap((event) => event.type === 'done' ? [event.usageObservation] : []));
      expect(stand.heard).toHaveLength(3);
      expect(observations.filter((observation) => observation?.coverage === 'single-observed-fetch')).toHaveLength(1);
      expect(observations.filter((observation) => observation?.incompleteReason !== undefined)).toHaveLength(1);
    } finally { stand.close(); }
  });

  it('retains unknown aggregate coverage on a retried failed response with known usage', async () => {
    let first = true;
    const failed = eventStream([{ type: 'response.failed', response: { id: 'failed', model: 'm', output: [], error: { message: 'failed after spending' }, usage: { input_tokens: 3, output_tokens: 2, input_tokens_details: { cached_tokens: 0 } } } }]);
    const stand = await standIn(() => { if (first) { first = false; return { status: 500, type: 'application/json', body: '{"error":{"message":"retry","type":"server_error"}}' }; } return failed; });
    try {
      const events = await observedEvents(openaiProvider('test-key', `${stand.url}/v1`));
      expect(stand.heard).toHaveLength(2);
      expect(events.find((event) => event.type === 'error')).toMatchObject({ usageObservation: { usage: { input: 3, output: 2 }, completeness: 'complete', terminal: true, incompleteReason: 'SDK transport retried or redirected; aggregate usage is unknown', retries: 1 } });
    } finally { stand.close(); }
  });
});

describe('the limits on a wait for headers', () => {
  const LOCAL = 'http://127.0.0.1:9/v1', REMOTE = 'https://models.example.com/v1';
  it.each([
    { where: 'a model server at a loopback address', url: LOCAL, server: serverAt(null, null), off: true },
    { where: 'the Ollama Briefy found, wherever it is', url: REMOTE, server: { ...serverAt(null, null), local: { named: (model: string) => model } }, off: true },
    { where: 'a model server elsewhere', url: REMOTE, server: serverAt(null, null), off: false },
    { where: 'the vendor', url: REMOTE, server: undefined, off: false },
  ])('are off for $where: $off', async ({ url, server, off }) => {
    const sent = vi.spyOn(globalThis, 'fetch').mockImplementation(() => Promise.resolve(new Response(DONE.body, { headers: { 'content-type': DONE.type } })));
    try {
      const provider = openaiProvider('test-key', url, server);
      const events = await observedEvents(provider);
      const limits = sent.mock.calls.map(([, init]) => init !== undefined && 'timeout' in init ? init.timeout : 'the runtime’s');
      expect([events.at(-1)?.type, provider.slowToStart === true, limits]).toEqual(['done', off, [off ? false : 'the runtime’s']]);
    } finally { sent.mockRestore(); }
  });
});

describe('a PDF on the Responses API', () => {
  const messages: ChatRequest['messages'] = [{ role: 'user', content: '[PDF: a.pdf]', pdf: { name: 'a.pdf', data: 'aGk=', pages: 900 } }];

  it('goes whole to the vendor, before its words', async () => {
    expect((await sent({ messages }))['input']).toEqual([{ role: 'user', content: [{ type: 'input_file', filename: 'a.pdf', file_data: 'data:application/pdf;base64,aGk=' }, { type: 'input_text', text: '[PDF: a.pdf]' }] }]);
  });

  it('is named and never sent to a model server, and does not count toward its window', async () => {
    const stand = await standIn(() => DONE), heavy: ChatRequest['messages'] = [{ role: 'user', content: '[PDF: a.pdf]', pdf: { name: 'a.pdf', data: 'x'.repeat(1_000_000), pages: 1 } }];
    const said: StreamEvent[] = [];
    for await (const event of openaiProvider('test-key', `${stand.url}/v1`, serverAt(8192, 8192)).stream({ ...ASK, messages: heavy })) said.push(event);
    stand.close();
    expect(stand.heard[0]?.body['input']).toEqual([{ role: 'user', content: expect.stringContaining('a.pdf is not shown, so nothing of it was seen: this model’s connection takes no PDF') as unknown }]);
    expect(said.map((e) => e.type)).not.toContain('error');
  });
});
