// The vendor's web search on a key, on the wire: the real SDK against a stand-in. What each request may still search, what
// goes back as it came, and an account that may not search.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FRONT } from '../core/budgets.js';
import { eventStream, standIn, type Said, type StreamedEvent } from '../workers/fixture.js';
import { anthropicProvider } from './anthropic.js';
import { costUsd } from './models.js';
import { openaiProvider } from './openai.js';
import { NO_SEARCH, sameAgain, searchOpens, searchUsd, type SearchAllowance } from './search.js';
import { answered, type ChatMessage, type ChatRequest, type ReplayBlock, type StreamEvent, type ToolCall, type Usage } from './types.js';

const MODEL = 'claude-opus-5-5';
const TOOL = { name: 'look', description: 'looks', inputSchema: { type: 'object' } };
const ASK: ChatMessage = { role: 'user', content: 'what is new?' };
const LOOK: ToolCall = { id: 'toolu_1', name: 'look', input: {} };

/** A search as the stream gives it: the call, its query in pieces, and what it found, whole. */
const call = (id: string): ReplayBlock => ({ type: 'server_tool_use', id, name: 'web_search', input: { query: 'news' }, caller: { type: 'direct' } });
const found = (id: string): ReplayBlock => ({ type: 'web_search_tool_result', tool_use_id: id, content: [{ type: 'web_search_result', url: 'https://www.example.com/a', title: 'A', encrypted_content: 'sealed==', page_age: null }], caller: { type: 'direct' } });
const cites = (url: string): unknown => ({ type: 'web_search_result_location', url, title: 'A', encrypted_index: 'idx==', cited_text: 'words' });

const deltasOf = (b: ReplayBlock): readonly unknown[] => {
  if (b.type === 'server_tool_use' || b.type === 'tool_use') return [{ type: 'input_json_delta', partial_json: JSON.stringify(b.input) }];
  return b.type === 'text' ? [{ type: 'text_delta', text: b.text }, ...(b.citations ?? []).map((citation) => ({ type: 'citations_delta', citation }))] : [];
};
const opening = (b: ReplayBlock): unknown => (b.type === 'text' ? { type: 'text', text: '', citations: null } : b.type === 'server_tool_use' || b.type === 'tool_use' ? { ...b, input: {} } : b);
type Counts = { readonly stop?: string; readonly searches?: number; readonly input?: number; readonly iterations?: readonly unknown[] };
const opens = (blocks: readonly ReplayBlock[]): readonly StreamedEvent[] => [
  { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: MODEL, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 9, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } },
  ...blocks.flatMap((b, index): StreamedEvent[] => [{ type: 'content_block_start', index, content_block: opening(b) }, ...deltasOf(b).map((delta) => ({ type: 'content_block_delta', index, delta })), { type: 'content_block_stop', index }]),
];
const answer = (blocks: readonly ReplayBlock[], { stop = 'end_turn', searches = 0, input = 9, iterations = [] }: Counts = {}): Said => eventStream([
  ...opens(blocks),
  { type: 'message_delta', delta: { stop_reason: stop, stop_sequence: null }, usage: { input_tokens: input, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, server_tool_use: { web_search_requests: searches, web_fetch_requests: 0 }, iterations } },
  { type: 'message_stop' },
]);
const refusal: Said = { status: 400, type: 'application/json', body: JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: 'web search is not enabled' } }) };

const allowance = (left = 100): SearchAllowance => {
  const s: { search?: SearchAllowance; readonly provider: { readonly searches: true } } = { provider: { searches: true } };
  searchOpens(s, left);
  if (s.search === undefined) throw new Error('no allowance');
  return s.search;
};
type Round = { readonly messages: readonly ChatMessage[]; readonly search?: SearchAllowance; readonly toolChoice?: 'none' };
/** Each round asked in turn of one stand-in that says `replies` in order: the bodies it heard, and what each round said. */
const roundsOn = async (rounds: readonly Round[], replies: readonly Said[]) => {
  let n = 0;
  const stand = await standIn(() => replies[n++] ?? refusal);
  vi.stubEnv('ANTHROPIC_BASE_URL', stand.url);
  const provider = anthropicProvider('test-key'), said: StreamEvent[][] = [];
  for (const r of rounds) {
    const events: StreamEvent[] = [];
    for await (const ev of provider.stream({ model: MODEL, prefix: 'p', tools: [TOOL], maxOutputTokens: 8, effort: 'medium', ...r })) events.push(ev);
    said.push(events);
  }
  stand.close();
  return { bodies: stand.heard.map((h) => h.body), said };
};
const searchIn = (body: Readonly<Record<string, unknown>> | undefined): unknown => (Array.isArray(body?.['tools']) ? body['tools'].slice(1) : 'no tools');
const doneOf = (events: readonly StreamEvent[] | undefined): Extract<StreamEvent, { type: 'done' }> => {
  const done = events?.find((e) => e.type === 'done');
  if (done?.type !== 'done') throw new Error('no answer');
  return done;
};
const usageOf = (events: readonly StreamEvent[] | undefined): Usage => doneOf(events).usage;
const wordsOf = (events: readonly StreamEvent[] | undefined): string => (events ?? []).flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join('');
const LIMIT = (most: number): unknown => [{ type: 'web_search_20250305', name: 'web_search', max_uses: most }];
const results = (output = 'seen'): ChatMessage => ({ role: 'tool', callId: LOOK.id, name: LOOK.name, output, isError: false });

afterEach(() => { vi.unstubAllEnvs(); });

describe('a web search on the Messages API', () => {
  it('is offered with the turn’s limit, said as it runs, linked where it is cited, and sent back as it came', async () => {
    const blocks: readonly ReplayBlock[] = [{ type: 'text', text: 'Looking. ' }, call('s1'), found('s1'), { type: 'text', text: 'It is out', citations: [cites('https://www.example.com/a'), cites('https://www.example.com/a')] }, { type: 'text', text: ' today', citations: [cites('https://www.example.com/a')] }, { type: 'text', text: ', they say', citations: [cites('https://b.org/x(1)')] }];
    const search = allowance();
    const first = await roundsOn([{ messages: [ASK], search }], [answer(blocks, { searches: 1 })]);
    expect(searchIn(first.bodies[0])).toEqual(LIMIT(FRONT.searchesPerTurn));
    expect(first.said[0]?.find((e) => e.type === 'calling' && e.name === 'web')).toMatchObject({ input: { query: 'news' } });
    expect(wordsOf(first.said[0])).toBe('Looking. It is out ([example.com](https://www.example.com/a)) today, they say ([b.org](https://b.org/x%281%29))');
    const { replay } = doneOf(first.said[0]);
    expect(replay).toEqual(blocks);
    const second = await roundsOn([{ messages: [ASK, answered({ text: 'x', calls: [], replay }), { role: 'user', content: 'and then?' }] }], [answer([])]);
    expect(second.bodies[0]?.['messages']).toEqual([{ role: 'user', content: 'what is new?' }, { role: 'assistant', content: blocks }, { role: 'user', content: 'and then?' }]);
  });

  it('is counted and priced beside the tokens it brought in, and the context is the last sampling’s alone', async () => {
    const at = (input: number): unknown => ({ type: 'message', input_tokens: input, output_tokens: 5, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, cache_creation: null });
    const { said } = await roundsOn([{ messages: [ASK], search: allowance() }], [answer([call('s1'), found('s1'), call('s2'), found('s2')], { searches: 2, input: 5000, iterations: [at(1000), at(4000)] })]);
    const usage = usageOf(said[0]);
    expect(usage).toMatchObject({ input: 5000, searches: 2 });
    expect((costUsd(MODEL, usage) ?? 0) - (costUsd(MODEL, { ...usage, searches: 0 }) ?? 0)).toBeCloseTo(0.02, 10);
    expect([costUsd('nobody-prices-this', usage), costUsd('nobody-prices-this', { ...usage, searches: 0 })]).toEqual([0.02, null]);
    expect(doneOf(said[0]).reading?.context).toBe(4005);
  });

  it('keeps one limit while requests only answer calls, gives what is left once more is said, and then none', async () => {
    const search = allowance(), used = (n: number): Said => answer([{ type: 'tool_use', ...LOOK }], { stop: 'tool_use', searches: n });
    const asked = answered({ text: '', calls: [LOOK], replay: [{ type: 'tool_use', ...LOOK }] });
    const more: ChatMessage = { role: 'user', content: 'also this' };
    const { bodies } = await roundsOn([
      { messages: [ASK], search },
      { messages: [ASK, asked, results()], search },
      { messages: [ASK, asked, results(), more], search },
      { messages: [ASK, asked, results(), more, asked, results(), more], search },
    ], [used(3), used(4), used(3), used(0)]);
    expect(bodies.map(searchIn)).toEqual([LIMIT(10), LIMIT(10), LIMIT(3), []]);
  });

  it('counts the searches of an answer cut off after it asked for them', async () => {
    const search = allowance();
    const { said } = await roundsOn([{ messages: [ASK], search }], [eventStream(opens([call('s1'), found('s1'), call('s2')]))]);
    expect([search.used, said[0]?.findLast((e) => e.usageObservation !== undefined)?.usageObservation]).toMatchObject([2, { usage: { searches: 2 }, completeness: 'partial' }]);
  });

  it('has no more searches than the day’s dollars pay for, and the model is told why where it has none', () => {
    const provider = { searches: true } as const, s: { search?: SearchAllowance; readonly provider: { readonly searches?: true } } = { provider };
    expect([searchOpens(s, 0.045), s.search?.most]).toEqual(['', 4]);
    for (const left of [0.009, 0, -3]) expect([searchOpens(s, left).startsWith('Web search is off for this turn'), s.search?.most]).toEqual([true, 0]);
    // A path with no search of its own says so with its instructions, never in front of each line.
    expect(searchOpens({ provider: {} }, 0)).toBe('');
    expect(searchUsd(FRONT.searchesPerTurn)).toBeCloseTo(0.1, 10);
  });

  it('asks a closing thread’s last request with the same tools, so it is read from the cache', async () => {
    const search = allowance(0.055);
    const { bodies } = await roundsOn([{ messages: [ASK], search }], [answer([])]);
    const again = sameAgain(search);
    const last = await roundsOn([{ messages: [ASK], ...(again === undefined ? {} : { search: again }) }], [answer([])]);
    expect(last.bodies[0]?.['tools']).toEqual(bodies[0]?.['tools']);
  });
});

describe('an answer its search has not finished', () => {
  it('goes on from the paused answer sent back alone, under the same limit', async () => {
    const search = allowance(), paused: readonly ReplayBlock[] = [{ type: 'text', text: 'Looking.' }, call('s1')];
    const { said, bodies } = await roundsOn([
      { messages: [ASK], search },
      { messages: [ASK, answered({ text: 'Looking.', calls: [], replay: paused })], search },
    ], [answer(paused, { stop: 'pause_turn', searches: 2 }), answer([found('s1'), { type: 'text', text: 'Done.' }])]);
    expect(doneOf(said[0]).finish).toBe('paused');
    expect(bodies[1]?.['messages']).toEqual([{ role: 'user', content: 'what is new?' }, { role: 'assistant', content: paused }]);
    expect(searchIn(bodies[1])).toEqual(LIMIT(10));
  });

  it('waits beside our calls: what was said meanwhile rides in the last result, then and on every later request', async () => {
    const mixed: readonly ReplayBlock[] = [call('s1'), { type: 'tool_use', ...LOOK }];
    const turn: readonly ChatMessage[] = [ASK, answered({ text: '', calls: [LOOK], replay: mixed }), results(), { role: 'user', content: 'and look here', images: [{ mediaType: 'image/png', data: 'aGk=' }] }];
    const { bodies } = await roundsOn([
      { messages: turn, search: allowance() },
      { messages: [...turn, answered({ text: 'Done.', calls: [], replay: [found('s1'), { type: 'text', text: 'Done.' }] }), { role: 'user', content: 'thanks' }] },
    ], [answer([found('s1')]), answer([])]);
    const held = [
      { role: 'user', content: 'what is new?' },
      { role: 'assistant', content: mixed },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: LOOK.id, is_error: false, content: [{ type: 'text', text: 'seen' }, { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGk=' } }, { type: 'text', text: 'and look here' }] }] },
    ];
    expect(bodies[0]?.['messages']).toEqual(held);
    expect(Array.isArray(bodies[1]?.['messages']) && bodies[1]['messages'].slice(0, 3)).toEqual(held);
  });

  it('is left out once its turn was cut off, where the API would refuse it on every later request', async () => {
    const cut: readonly ChatMessage[] = [ASK, answered({ text: '', calls: [LOOK], replay: [call('s1'), { type: 'tool_use', ...LOOK }] }), results(), { role: 'assistant', content: '(stopped)', toolCalls: [] }, { role: 'user', content: 'go on' }];
    const alone: readonly ChatMessage[] = [ASK, answered({ text: '', calls: [], replay: [call('s1')] }), { role: 'assistant', content: '(stopped)', toolCalls: [] }, { role: 'user', content: 'go on' }];
    const { bodies } = await roundsOn([{ messages: cut }, { messages: alone }], [answer([]), answer([])]);
    expect(JSON.stringify(bodies)).not.toContain('server_tool_use');
    expect(bodies[0]?.['messages']).toMatchObject([{}, { content: [{ type: 'tool_use' }] }, { content: [{ type: 'tool_result' }] }, {}, {}]);
    expect(bodies[1]?.['messages']).toMatchObject([{ role: 'user' }, { role: 'assistant', content: [{ text: '(stopped)' }] }, { role: 'user' }]);
  });
});

describe('an account that may not search', () => {
  it('is asked once more without it, said once, and not asked for it again', async () => {
    const search = allowance();
    const { bodies, said } = await roundsOn([{ messages: [ASK], search }, { messages: [ASK], search }], [refusal, answer([{ type: 'text', text: 'Hi.' }]), answer([])]);
    expect(bodies.map(searchIn)).toEqual([LIMIT(10), [], []]);
    expect(said.map((round) => round.filter((e) => e.type === 'unmodeled').length)).toEqual([1, 0]);
    expect([wordsOf(said[0]), said[0]?.some((e) => e.type === 'error')]).toEqual(['Hi.', false]);
    const s = { search, provider: { searches: true } as const };
    expect(searchOpens(s, 100)).toContain('this API account does not allow it');
  });

  it('is not what a request refused either way says: its own refusal stands, and the search stays', async () => {
    const search = allowance();
    const { said } = await roundsOn([{ messages: [ASK], search }], [refusal, refusal]);
    expect(said[0]?.map((e) => e.type)).toEqual(['error']);
    expect(search.off).toBe(false);
  });
});

describe('a connection with no search of its own', () => {
  it('offers none, and its model is told so with its instructions', async () => {
    const stand = await standIn(() => eventStream([{ type: 'response.completed', response: { id: 'r1', model: 'm', output: [], usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 0 } } } }]));
    const request: ChatRequest = { model: 'gpt-5-nano', prefix: 'p', messages: [ASK], tools: [TOOL], maxOutputTokens: 8, effort: 'minimal' };
    const provider = openaiProvider('test-key', `${stand.url}/v1`);
    for (const r of [{ ...request, search: allowance() }, request]) for await (const event of provider.stream(r)) expect(event.type).not.toBe('error');
    stand.close();
    expect(stand.heard.map((h) => h.body['instructions'])).toEqual([`p\n\n${NO_SEARCH}`, 'p']);
    expect(JSON.stringify(stand.heard)).not.toContain('"web_search');
  });
});
