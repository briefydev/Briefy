// The raw Messages API path, read on the wire (task row 52): the real SDK against a stand-in on loopback, so what is
// checked is the request as it left, not as the code meant it.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isObject } from '../core/schema.js';
import { EMPTY_CATALOG, setCatalog } from '../providers/catalog.js';
import { anthropicProvider } from '../providers/anthropic.js';
import type { ChatMessage, ChatRequest, StreamEvent, ToolSpec } from '../providers/types.js';
import { eventStream, legOf, rawSpawn, standIn, tempDir, type Heard, type Said, type StreamedEvent } from './fixture.js';
import { MASKED } from './mask.js';
import { rawAdapter } from './raw.js';
import type { WorkerEvent } from './adapter.js';

const MODEL = 'claude-opus-5-5';
const PREFIX = 'You are a coding worker.';
const TOOL: ToolSpec = { name: 'read_file', description: 'Read a file.', inputSchema: { type: 'object', properties: { path: { type: 'string' } } } };

/** One block of an answer, as the stand-in streams it. Thinking comes as the current models send it by default:
 *  no text, its seal in one `signature_delta` just before it closes — or none, for a block cut off before its end. */
type Block =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'tool_use'; readonly id: string; readonly name: string; readonly input: unknown }
  | { readonly type: 'thinking'; readonly signature: string }
  | { readonly type: 'redacted_thinking'; readonly data: string };

const eventsOf = (b: Block, index: number): readonly StreamedEvent[] => {
  const stop = { type: 'content_block_stop', index };
  switch (b.type) {
    case 'text':
      return [{ type: 'content_block_start', index, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index, delta: { type: 'text_delta', text: b.text } }, stop];
    case 'tool_use':
      return [{ type: 'content_block_start', index, content_block: { type: 'tool_use', id: b.id, name: b.name, input: {} } }, { type: 'content_block_delta', index, delta: { type: 'input_json_delta', partial_json: JSON.stringify(b.input) } }, stop];
    case 'thinking':
      return [{ type: 'content_block_start', index, content_block: { type: 'thinking', thinking: '', signature: '' } }, ...(b.signature === '' ? [] : [{ type: 'content_block_delta', index, delta: { type: 'signature_delta', signature: b.signature } }]), stop];
    case 'redacted_thinking':
      return [{ type: 'content_block_start', index, content_block: { type: 'redacted_thinking', data: b.data } }, stop];
  }
};

/** An answer of these blocks, streamed the way the API streams one. */
const answer = (blocks: readonly Block[]): Said =>
  eventStream([
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } },
    ...blocks.flatMap(eventsOf),
    { type: 'message_delta', delta: { stop_reason: blocks.some((b) => b.type === 'tool_use') ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ]);

const UNSAID: ChatRequest = { model: MODEL, prefix: PREFIX, messages: [{ role: 'user', content: 'go' }], tools: [TOOL], toolChoice: 'auto', maxOutputTokens: 100 };
const request = (over: Partial<ChatRequest> = {}): ChatRequest => ({ ...UNSAID, effort: 'medium', ...over });

const drained = async (events: AsyncIterable<StreamEvent>): Promise<readonly StreamEvent[]> => {
  const out: StreamEvent[] = [];
  for await (const e of events) out.push(e);
  return out;
};

/** The provider on a stand-in that answers every request with `blocks`, and what the stand-in heard. */
const onStandIn = async (blocks: readonly Block[]): Promise<{ readonly sent: (req: ChatRequest) => Promise<readonly StreamEvent[]>; readonly heard: Awaited<ReturnType<typeof standIn>>['heard'] }> => {
  const stand = await standIn(() => answer(blocks));
  vi.stubEnv('ANTHROPIC_BASE_URL', stand.url);
  const provider = anthropicProvider('test-key');
  return { sent: (req) => drained(provider.stream(req)), heard: stand.heard };
};

afterEach(() => {
  vi.unstubAllEnvs();
});

/** What the stand-in heard of these requests, sent one after the other on one provider. */
const heardOf = async (...reqs: readonly ChatRequest[]): Promise<readonly Heard[]> => {
  const { sent, heard } = await onStandIn([{ type: 'text', text: 'ok' }]);
  for (const req of reqs) await sent(req);
  return heard;
};

/** Every breakpoint a body asks for: the markers on its blocks, and the request's own. */
const breakpoints = (body: unknown): number => JSON.stringify(body).split('"cache_control"').length - 1;

describe('the conversation is cached up to its tail', () => {
  it('a request that may call a tool marks its tail beside the prefix: the next round reads the conversation from the cache', async () => {
    const [one] = await heardOf(request());
    const body = one?.body ?? {};
    expect(body['cache_control']).toEqual({ type: 'ephemeral' });
    expect(body['system']).toEqual([{ type: 'text', text: PREFIX, cache_control: { type: 'ephemeral' } }]);
    // Two of the four the API allows, both five-minute, so the longer-lives-first order holds.
    expect(breakpoints(body)).toBe(2);
  });

  it('one that no round can follow — an aside, a closing round — writes no tail that nothing would read back', async () => {
    const heard = await heardOf(request({ tools: [] }), request({ toolChoice: 'none' }));
    expect(heard.map((h) => h.body['cache_control'])).toEqual([undefined, undefined]);
    expect(heard.map((h) => breakpoints(h.body))).toEqual([1, 1]);
  });
});

/** A history of `n` tool rounds after the first line: a call each, and what each gave back. */
const toolTurns = (n: number): ChatMessage[] => [{ role: 'user', content: 'go' }, ...Array.from({ length: n }, (_, i): ChatMessage[] => [{ role: 'assistant', content: '', toolCalls: [{ id: `c${String(i)}`, name: 'read_file', input: { path: 'a' } }] }, { role: 'tool', callId: `c${String(i)}`, name: 'read_file', output: `out ${String(i)}`, isError: false }]).flat()];

const listOf = (v: unknown): readonly unknown[] => (Array.isArray(v) ? v : []);

/** Every tool output a body carries, as sent. */
const outputsIn = (body: Readonly<Record<string, unknown>>): readonly unknown[] =>
  listOf(body['messages'])
    .flatMap((m) => (isObject(m) ? listOf(m['content']) : []))
    .flatMap((b) => (isObject(b) && b['type'] === 'tool_result' ? [b['content']] : []));

const REPORTED = { kind: 'report', summary: 'listed', changes: [], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] };
const REPORT: Block = { type: 'tool_use', id: 'r1', name: 'report', input: REPORTED };
const LIST = (id: string): Block => ({ type: 'tool_use', id, name: 'list_files', input: { path: '.' } });

/** A model that answers each request with the next of `answers`. */
const inTurn = (answers: readonly (readonly Block[])[]): (() => Said) => {
  let n = 0;
  return () => {
    n += 1;
    return answer(answers[n - 1] ?? [REPORT]);
  };
};

/** The raw worker's one leg on the Messages provider, against a stand-in answering with `reply`: what it heard, and
 *  what the worker said. */
const legOn = async (reply: () => Said, model = MODEL, window = 200_000): Promise<{ readonly heard: readonly Heard[]; readonly events: readonly WorkerEvent[] }> => {
  const stand = await standIn(reply);
  vi.stubEnv('ANTHROPIC_BASE_URL', stand.url);
  const events = await legOf(rawAdapter({ id: 'raw-anthropic', model, window, quota: 'api', open: () => anthropicProvider('test-key') }).spawn(rawSpawn({ cwd: await tempDir(), onPermission: () => Promise.resolve('allow') })));
  stand.close();
  expect(events.filter((e) => e.type === 'error')).toEqual([]);
  return { heard: stand.heard, events };
};

/** The same leg: what the stand-in heard. */
const rawLeg = async (reply: () => Said, model = MODEL): Promise<readonly Heard[]> => (await legOn(reply, model)).heard;

// The owner, 2026-10-23: an API worker's words showed only once its round was over, and the call it wrote not at all.
describe('a raw round says what it streams as it streams', () => {
  it('says its words and the call it is writing before the round ends', async () => {
    const { events } = await legOn(inTurn([[{ type: 'text', text: 'Listing the repo first.' }, LIST('l1')], [REPORT]]));
    const kinds = events.map((e) => e.type);
    expect(events.find((e) => e.type === 'calling')).toMatchObject({ type: 'calling', name: 'list_files' });
    expect(kinds.indexOf('calling')).toBeLessThan(kinds.indexOf('usage'));
    expect(kinds.indexOf('text')).toBeLessThan(kinds.indexOf('calling'));
  });
});

describe('old tool outputs are cleared by the API, never edited here', () => {
  it('a request that asks for the oldest cleared sends every output whole, with the beta and a clearing that keeps the rest', async () => {
    const [one] = await heardOf(request({ messages: toolTurns(25), clearOutputs: 10 }));
    expect(one?.beta).toContain('context-management-2025-06-27');
    expect(one?.body['context_management']).toEqual({ edits: [{ type: 'clear_tool_uses_20250919', trigger: { type: 'tool_uses', value: 15 }, keep: { type: 'tool_uses', value: 15 } }] });
    expect(outputsIn(one?.body ?? {})).toEqual(Array.from({ length: 25 }, (_, i) => `out ${String(i)}`));
  });

  it('a request that clears nothing asks for no clearing and no clearing beta — only the thought’s count, as it thinks', async () => {
    const [one] = await heardOf(request({ messages: toolTurns(5) }));
    expect(one?.body['context_management']).toBeUndefined();
    expect(one?.beta).toBe('thinking-token-count-2026-05-13');
  });

  // From its twentieth call on, a worker forgot the files it had read first, however much of its window was free.
  it('the raw worker lets no output go while its window has room, however many calls it has made', async () => {
    const heard = await rawLeg(inTurn(Array.from({ length: 45 }, (_, i) => [LIST(`t${String(i)}`)])));
    expect(heard).toHaveLength(46);
    expect(heard.filter((h) => h.body['context_management'] !== undefined)).toEqual([]);
  });

  it('once its window is filling, the raw worker sends its history whole and has the API clear in the masking steps, so the cache holds between them', async () => {
    // Every answer of the stand-in says the thread holds 15 tokens: past the share of a window of 20.
    const { heard } = await legOn(inTurn(Array.from({ length: 20 }, (_, i) => [LIST(`t${String(i)}`)])), MODEL, 20);
    // The 20th request carries 19 outputs and clears none; the 21st carries 20 and the API clears the oldest 10.
    expect(heard[19]?.body['context_management']).toBeUndefined();
    expect(heard[20]?.body['context_management']).toEqual({ edits: [{ type: 'clear_tool_uses_20250919', trigger: { type: 'tool_uses', value: 10 }, keep: { type: 'tool_uses', value: 10 } }] });
    expect(heard.flatMap((h) => outputsIn(h.body))).not.toContain(MASKED);
  });
});

/** The answer the raw worker sends back after a first round that said `first`: its first assistant turn's blocks. */
const sentBack = async (first: readonly Block[]): Promise<unknown> => {
  const heard = await rawLeg(inTurn([first, [REPORT]]));
  const turn = listOf(heard[1]?.body['messages']).find((m) => isObject(m) && m['role'] === 'assistant');
  return isObject(turn) ? turn['content'] : null;
};

/** The two ends every case shares, as they go back: the first seal, and the call. */
const SEALED = { type: 'thinking', thinking: '', signature: 'seal-1' };
const LISTED = { type: 'tool_use', id: 't1', name: 'list_files', input: { path: '.' } };

// Task row 98: the API path says a thought's start and end; its estimate needs a beta this path does not ask for. Task
// row 100: and the call the model writes, from its first byte and again once its path is whole, before the call itself.
describe('a thought on the raw path', () => {
  it('is said as it opens and as it closes, sealed or redacted, and nothing more', async () => {
    const { sent } = await onStandIn([{ type: 'thinking', signature: 'seal-1' }, { type: 'text', text: 'Listing first.' }, { type: 'redacted_thinking', data: 'opaque-2' }, LIST('t1')]);
    const events = await sent(request());
    const said = events.map((e) => (e.type === 'thinking' ? `thinking${e.ended ? ' ended' : ''}` : e.type));
    expect(said).toEqual(['alive', 'thinking', 'thinking ended', 'delta', 'thinking', 'thinking ended', 'calling', 'calling', 'tool_call', 'alive', 'done']);
    expect(events.filter((e) => e.type === 'alive')).toEqual([
      { type: 'alive', usageObservation: { usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0 }, completeness: 'partial' } },
      { type: 'alive', usageObservation: { usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0 }, completeness: 'partial' } },
    ]);
    expect(events.filter((e) => e.type === 'calling')).toEqual([
      { type: 'calling', id: 't1', name: 'list_files', input: {}, lines: 0 },
      { type: 'calling', id: 't1', name: 'list_files', input: { path: '.' }, lines: 0 },
    ]);
  });
});

describe('the model’s reasoning goes back sealed, in the order it came', () => {
  it('a round’s thinking — every seal, its place among the text and the calls — is sent back unchanged in the next', async () => {
    const said: readonly Block[] = [{ type: 'thinking', signature: 'seal-1' }, { type: 'text', text: 'Listing first.' }, { type: 'redacted_thinking', data: 'opaque-2' }, { type: 'thinking', signature: 'seal-3' }, LIST('t1')];
    expect(await sentBack(said)).toEqual([SEALED, { type: 'text', text: 'Listing first.' }, { type: 'redacted_thinking', data: 'opaque-2' }, { type: 'thinking', thinking: '', signature: 'seal-3' }, LISTED]);
  });

  it('a block cut off before its seal is not sent back — the API refuses one with none — and nothing before it moves', async () => {
    expect(await sentBack([{ type: 'thinking', signature: 'seal-1' }, LIST('t1'), { type: 'thinking', signature: '' }])).toEqual([SEALED, LISTED]);
  });
});

/** What one request at this model and effort asks of the model's reasoning. */
const asked = async (model: string, effort?: ChatRequest['effort']): Promise<readonly unknown[]> => {
  const [one] = await heardOf({ ...UNSAID, model, ...(effort === undefined ? {} : { effort }) });
  return [one?.body['thinking'], one?.body['output_config']];
};

describe('a request asks only for the reasoning its model takes, by the price table', () => {
  it('none of it on a model that takes no effort — the API refuses an effort, and adaptive thinking, there', async () => {
    expect(await asked('claude-haiku-4-5', 'medium')).toEqual([undefined, undefined]);
    expect(await asked('claude-haiku-4-5-20251001', 'none')).toEqual([undefined, undefined]);
  });

  it('never thinking off where the API refuses it: "as fast as it goes" is the fastest effort the model takes', async () => {
    expect(await asked(MODEL, 'none')).toEqual([{ type: 'adaptive' }, { effort: 'low' }]);
    expect(await asked(MODEL, 'medium')).toEqual([{ type: 'adaptive' }, { effort: 'medium' }]);
  });

  it('the model’s own default for "as fast as it goes" on a model the table does not know: valid on every model', async () => {
    expect(await asked('claude-sonnet-5-5', 'minimal')).toEqual([undefined, undefined]);
    expect(await asked('claude-sonnet-5-5', 'high')).toEqual([{ type: 'adaptive' }, { effort: 'high' }]);
  });

  it('no level where none was chosen, so the model keeps its own: still asked to think where the table knows it can', async () => {
    expect(await asked(MODEL)).toEqual([{ type: 'adaptive' }, undefined]);
    expect(await asked('claude-haiku-4-5')).toEqual([undefined, undefined]);
    expect(await asked('claude-sonnet-5-5')).toEqual([undefined, undefined]);
  });
});

/** The output cap a raw worker's first round on `model` asked, as it left (task row 53). */
const roundCap = async (model: string): Promise<unknown> => (await rawLeg(inTurn([[REPORT]]), model))[0]?.body['max_tokens'];

describe('a raw round asks the room the vendor gives agentic work', () => {
  it('64,000 where the table knows the model, and never past the model’s own max: 128K here, 64K for the small one', async () => {
    expect(await roundCap(MODEL)).toBe(64_000);
    expect(await roundCap('claude-haiku-4-5-20251001')).toBe(64_000);
  });

  it('4,000 on a model neither the table nor its vendor names a max for, and the vendor’s own where its list says it', async () => {
    expect(await roundCap('claude-sonnet-5-5')).toBe(4000);
    setCatalog({ ...EMPTY_CATALOG, outputs: { 'claude-sonnet-5-5': 128_000, 'claude-old-1': 8192 } });
    try { expect([await roundCap('claude-sonnet-5-5'), await roundCap('claude-old-1-20250101')]).toEqual([64_000, 8192]); } finally { setCatalog(EMPTY_CATALOG); }
  });
});

// The raw worker's own prefix said how to work — which checks to run, to read before editing, to keep changes small —
// beside a brief that may ask for the opposite. It says where the worker is and how it hands back, and nothing else.
describe('the raw worker’s prefix leaves how to work to its brief', () => {
  it('orders no checks, no reading order and no size of change', async () => {
    const [first] = await rawLeg(inTurn([[REPORT]]));
    const system = JSON.stringify(first?.body['system']);
    expect(system).toContain('You are a coding worker inside a git worktree that is yours alone.');
    expect(system).toContain('call `report` exactly once');
    for (const habit of ['checks', 'Read before you edit', 'Keep changes small', 'full pass']) expect(system).not.toContain(habit);
  });
});

/** The output cap one request asking `asked` tokens of `model` sent, as it left. */
const capSent = async (model: string, asked: number): Promise<unknown> => (await heardOf(request({ model, maxOutputTokens: asked })))[0]?.body['max_tokens'];

describe('a request that asks the model to think leaves it room to think', () => {
  it('a cap sized for the answer alone — the judge’s eight tokens — is raised to the model’s room: thinking counts toward it', async () => {
    expect(await capSent(MODEL, 8)).toBe(64_000);
    // Thinking can be turned off on this one, but nothing on this path does: every request to it asks for thinking.
    expect(await capSent('claude-sonnet-5', 8)).toBe(64_000);
  });

  it('the room is a floor, never a cut: a request asking more is sent what it asked', async () => {
    expect(await capSent(MODEL, 100_000)).toBe(100_000);
  });

  it('says the cap it sends, for what reserves a call before it', () => {
    const { outputCap } = anthropicProvider('test-key');
    expect([outputCap?.(request({ model: MODEL, maxOutputTokens: 8 })), outputCap?.(request({ model: 'claude-haiku-4-5', maxOutputTokens: 8 }))]).toEqual([64_000, 8]);
  });

  it('a model that does not think keeps the cap its answer asked, and so does one whose max the table cannot say', async () => {
    expect(await capSent('claude-haiku-4-5', 8)).toBe(8);
    expect(await capSent('claude-sonnet-5-5', 8)).toBe(8);
  });
});
