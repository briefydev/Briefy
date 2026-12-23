// The Messages API path, read on the wire: the real SDK against a stand-in on loopback. A server that sends no cache
// count leaves the cache unknown (`Usage.cacheKnown`), never a known 0% hit; and an event of a kind this path has not
// met leaves the answer whole.
import Anthropic from '@anthropic-ai/sdk';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { eventStream, standIn, type Heard, type StreamedEvent } from '../workers/fixture.js';
import { anthropicProvider } from './anthropic.js';
import { NO_PRICES, setPrices } from './prices.js';
import type { ChatRequest, ReplayBlock, StreamEvent } from './types.js';

type Counts = Readonly<Record<string, number | null>>;

/** One answer as the server streams it: its start and its closing delta with the usage each gave, `between` them. */
const answer = (start: Counts, delta: Counts, between: readonly StreamedEvent[] = []): readonly StreamedEvent[] => [
  { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-5', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 9, output_tokens: 1, ...start } } },
  ...between,
  { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2, ...delta } },
  { type: 'message_stop' },
];

/** Every event one request said, the real SDK reading `stream` — or the stand-in's whole answer — off the stand-in, and
 *  the request as the stand-in heard it. */
const streamedOn = async (stream: readonly StreamedEvent[] | ReturnType<typeof eventStream>, messages: ChatRequest['messages'] = [{ role: 'user', content: 'yes or no?' }]): Promise<{ readonly said: readonly StreamEvent[]; readonly heard: readonly Heard[] }> => {
  const stand = await standIn(() => ('status' in stream ? stream : eventStream(stream)));
  vi.stubEnv('ANTHROPIC_BASE_URL', stand.url);
  const said: StreamEvent[] = [];
  for await (const event of anthropicProvider('test-key').stream({ model: 'claude-opus-5-5', prefix: 'p', messages, tools: [], toolChoice: 'none', maxOutputTokens: 8, effort: 'medium' })) said.push(event);
  stand.close();
  return { said, heard: stand.heard };
};
const saidOn = async (stream: Parameters<typeof streamedOn>[0]): Promise<readonly StreamEvent[]> => (await streamedOn(stream)).said;

/** The event one request ended on, with the start's and the closing delta's usage as the server gave them. */
const doneWith = async (start: Counts, delta: Counts = {}): Promise<StreamEvent | null> => (await saidOn(answer(start, delta))).find((e) => e.type === 'done') ?? null;
/** The usage one request ended on. */
const usageWith = async (start: Counts, delta: Counts = {}): Promise<unknown> => { const done = await doneWith(start, delta); return done?.type === 'done' ? done.usage : 'no done'; };

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('the usage the Messages API path observed', () => {
  // What a raw route's claim settles on (`workers/raw-invocation.ts supportedRawSettlement`).
  it('is whole and from one observed fetch where the server answered the first request', async () => {
    expect((await doneWith({ cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }))?.usageObservation).toMatchObject({ completeness: 'complete', terminal: true, coverage: 'single-observed-fetch' });
  });
});

describe('the cache count on the Messages API', () => {
  it('is unknown where the server left the count out or sent it null, never a 0% hit', async () => {
    const unknown = { cacheRead: 0, cacheKnown: false };
    for (const start of [{}, { cache_read_input_tokens: null }]) expect(await usageWith(start)).toMatchObject(unknown);
  });

  it('is the server’s own where it sent one, at the start or in the closing delta', async () => {
    expect(await usageWith({ cache_read_input_tokens: 7, cache_creation_input_tokens: 2 })).toEqual({ input: 9, output: 2, cacheRead: 7, cacheWrite: 2 });
    expect(await usageWith({}, { cache_read_input_tokens: 5 })).toEqual({ input: 9, output: 2, cacheRead: 5, cacheWrite: 0 });
  });
});

describe('a PDF on the Messages API', () => {
  const pdf = (pages: number): ChatRequest['messages'][number] => ({ role: 'user', content: '[PDF: a.pdf]', pdf: { name: 'a.pdf', data: 'aGk=', pages } });
  const document = { role: 'user', content: [{ type: 'document', title: 'a.pdf', source: { type: 'base64', media_type: 'application/pdf', data: 'aGk=' } }, { type: 'text', text: '[PDF: a.pdf]' }] };
  const notShown = (most: number): unknown => ({ role: 'user', content: expect.stringContaining(`this model takes ${String(most)} in one request`) as unknown });
  const sent = async (pages: readonly number[]): Promise<unknown> => (await streamedOn(answer({}, {}), pages.map(pdf))).heard[0]?.body['messages'];

  it('goes whole as a document before its words, and past the pages the model takes as a line that says so', async () => {
    setPrices(NO_PRICES);
    expect(await sent([100, 1])).toEqual([document, notShown(100)]);
    setPrices({ ...NO_PRICES, models: { 'claude-opus-5-5': { provider: 'anthropic', usdPerMTok: { input: 1, cachedInput: 1, output: 1 }, maxOutput: null, context: 1_000_000 } } });
    try { expect(await sent([600, 1])).toEqual([document, notShown(600)]); } finally { setPrices(NO_PRICES); }
  });
});

describe('a request on the Messages API with no system words', () => {
  it('sends no system at all: an empty one is refused with its cache mark on it', async () => {
    const stand = await standIn(() => eventStream(answer({}, {})));
    vi.stubEnv('ANTHROPIC_BASE_URL', stand.url);
    for (const prefix of ['', 'p']) for await (const event of anthropicProvider('test-key').stream({ model: 'claude-opus-5-5', prefix, messages: [{ role: 'user', content: 'ok?' }], tools: [], toolChoice: 'none', maxOutputTokens: 10, effort: 'none' })) expect(event.type).not.toBe('error');
    stand.close();
    expect(stand.heard.map((h) => 'system' in h.body)).toEqual([false, true]);
  });
});

describe('an answer on the Messages API', () => {
  // The SDK hands on every named event since 0.136.0, where 0.131.0 let only the six kinds of a message through: one
  // more kind in the middle of an answer ended it as an error with no `done` (read in the pinned 1.8.0, 2026-11-16).
  it('stays whole, with one end and no error, when the server sends an event of a kind this path has not met', async () => {
    const said = await saidOn(
      answer({}, {}, [
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'yes' } },
        { type: 'message_note', note: 'a kind of event no SDK names yet' },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: ', it does' } },
        { type: 'content_block_stop', index: 0 },
      ]),
    );
    expect(said.filter((e) => e.type === 'error')).toEqual([]);
    expect(said.flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join('')).toBe('yes, it does');
    expect(said.filter((e) => e.type === 'done')).toHaveLength(1);
  });
});

// The owner, 2026-12-16: the chat's row said `Deep in thought` for 7 min 41 s and nothing beside its clock — this path said
// a thought's start and end, and the stream sends nothing else while the model thinks unless its count is asked for.
describe('a thought on the Messages API', () => {
  it('asks for the vendor’s running count, says it each time it grows, and sends the block back as the API gave it', async () => {
    const delta = (d: Record<string, unknown>): StreamedEvent => ({ type: 'content_block_delta', index: 0, delta: d });
    const { said, heard } = await streamedOn(
      answer({}, {}, [
        { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
        delta({ type: 'thinking_delta', thinking: '', estimated_tokens: 40 }),
        delta({ type: 'thinking_delta', thinking: '', estimated_tokens: null }),
        delta({ type: 'thinking_delta', thinking: '', estimated_tokens: 60 }),
        delta({ type: 'signature_delta', signature: 'sealed' }),
        { type: 'content_block_stop', index: 0 },
      ]),
    );
    expect(heard.map((h) => h.beta)).toEqual(['thinking-token-count-2026-05-13']);
    expect(said.filter((e) => e.type === 'thinking')).toEqual([
      { type: 'thinking', tokens: 0, ended: false },
      { type: 'thinking', tokens: 40, ended: false },
      { type: 'thinking', tokens: 100, ended: false },
      { type: 'thinking', tokens: 100, ended: true },
    ]);
    const done = said.find((e) => e.type === 'done');
    expect(done?.type === 'done' ? done.replay : null).toEqual([{ type: 'thinking', thinking: '', signature: 'sealed' }]);
  });
});

describe('an answer another vendor wrote', () => {
  it('sends nothing of its replay: the turn goes as its words and calls', async () => {
    const replay: ReplayBlock[] = [{ type: 'reasoning', id: 'rs_1', encrypted: 'sealed', summary: ['look'], model: 'gpt-5-nano' }];
    const { heard } = await streamedOn(answer({}, {}), [{ role: 'user', content: 'a' }, { role: 'assistant', content: 'b', toolCalls: [], replay }, { role: 'user', content: 'c' }]);
    const turns = heard[0]?.body['messages'] as readonly { readonly role: string; readonly content: unknown }[] | undefined;
    expect(turns?.find((m) => m.role === 'assistant')?.content).toEqual([{ type: 'text', text: 'b' }]);
    expect(JSON.stringify(heard[0]?.body)).not.toMatch(/sealed|rs_1|"reasoning"/u);
  });
});

// The owner's 401 (2026-10-14): the card's whole title was the API's JSON. The SDK's refusal is read where the stream
// catches it (`stream.ts failedEvent`): its status and the API's own sentence are the fault, and the words stay the SDK's.
/** What the installed SDK itself says of `answer`, asked as the provider asks: the words that must stay its own. */
const sdkSays = async (answer: ReturnType<typeof eventStream>): Promise<string> => {
  const stand = await standIn(() => answer);
  try {
    await new Anthropic({ apiKey: 'test-key', baseURL: stand.url, maxRetries: 0 }).beta.messages.create({ model: 'claude-opus-5-5', max_tokens: 8, messages: [{ role: 'user', content: 'yes or no?' }], stream: true });
    return 'the SDK did not refuse';
  } catch (e: unknown) {
    return e instanceof Error ? e.message : String(e);
  } finally {
    stand.close();
  }
};

describe('a key the Messages API refuses', () => {
  it('ends on the SDK’s words, with the refusal said as its fault', async () => {
    const body = JSON.stringify({ type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } });
    const refused = { status: 401, type: 'application/json', body };
    const said = await saidOn(refused);
    expect(said.filter((e) => e.type === 'error')).toEqual([{ type: 'error', message: await sdkSays(refused), fault: { what: 'The API key was refused', why: 'The model’s API answered 401: invalid x-api-key.', next: 'Paste a working key with /key', fix: { line: '/key' } }, cause: { kind: 'login' }, status: 401 }]);
  });
});
