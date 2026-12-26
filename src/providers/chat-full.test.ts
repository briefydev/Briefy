// A chat Briefy keeps itself, as it fills its model's window: it lets go of old tool outputs, goes on, and restarts only
// near the end with its newest turns as they were. The models are stand-ins; how well a real one answers is not shown here.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { FRONT } from '../core/budgets.js';
import { asStamped, createBus, type Stamped } from '../core/events.js';
import { ok } from '../core/result.js';
import { anthropicProvider } from './anthropic.js';
import type { Candidate } from './index.js';
import { openaiProvider } from './openai.js';
import { NO_PRICES, setPrices } from './prices.js';
import { ACCOUNT_ASK, accountRoom } from './thread-carry.js';
import { EMPTY_USAGE, lastUserContent, type ChatMessage, type ChatRequest, type StreamEvent, type ToolCall } from './types.js';
import { tools } from '../tools/index.js';
import { carriedLine } from '../ui/carried.js';
import { eventStream, standIn } from '../workers/fixture.js';
import { MASKED } from '../workers/mask.js';
import { freshStore, noTasks } from '../harness/fixture.js';
import { standInProvider } from '../harness/request-fixture.js';
import { modelTurn, open, resumed, type Session } from '../harness/front-session.js';

const WINDOW = 1_000_000;
const looks = (turn: number, n: number): readonly ToolCall[] => Array.from({ length: n }, (_, i) => ({ id: `c${String(turn)}-${String(i)}`, name: 'look', input: { at: i } }));

/** A chat whose turn `n` (from 1) makes `calls(n)` calls at once, each answered `output(id)`, then answers; after it the
 *  thread is measured at `held(n)` of `window`. Every request it was sent, and every event. */
const chat = (o: { readonly calls?: (turn: number) => number; readonly output?: (id: string) => string; readonly held: (turn: number) => number; readonly window?: number | null }) => {
  const sent: ChatRequest[] = [], seen: Stamped[] = [], bus = createBus(), registry = tools(), store = freshStore();
  bus.subscribe((e) => seen.push(e));
  const made = (n: number): readonly ToolCall[] => looks(n, o.calls?.(n) ?? 0), window = o.window === undefined ? WINDOW : o.window;
  let turn = 0;
  const provider = standInProvider(async function* (req): AsyncGenerator<StreamEvent> {
    sent.push(req);
    const account = lastUserContent(req.messages) === ACCOUNT_ASK, opens = req.messages.at(-1)?.role !== 'tool' && !account;
    if (opens) turn += 1;
    const calls = opens ? made(turn) : [];
    for (const call of calls) yield await Promise.resolve<StreamEvent>({ type: 'tool_call', call });
    if (calls.length === 0) yield { type: 'delta', text: account ? 'they are fixing the parser' : `answer ${String(turn)}` };
    yield { type: 'done', usage: EMPTY_USAGE, finish: 'stop', providerTtftMs: 0, reading: { context: o.held(turn), window, model: 'm' }, replay: [{ type: 'reasoning', id: 'r', encrypted: 'sealed', summary: [], model: 'm' }] };
  });
  const candidate: Candidate = { id: 'openai-api:m', model: 'm', mark: '·', short: 'm', effort: 'none', cacheMinTokens: null, quota: 'api', priced: false, open: () => provider, sealed: () => provider };
  const s: Session = { o: { bus, store, registry, tasks: noTasks, cwd: '', repo: '' }, candidate, provider, hidden: { count: 0 }, prefix: '', specs: [], history: [], inbox: [], recent: [], carry: null,
    dispatcher: { dispatched: () => true, call: (id) => Promise.resolve(ok(o.output?.(id) ?? `file ${id}`)) } };
  const say = async (input: string): Promise<void> => { expect((await modelTurn(s, { turnId: input, kind: 'chat', input, signal: new AbortController().signal })).ok).toBe(true); };
  const restarts = (): readonly Extract<Stamped, { type: 'front.restarted' }>[] => seen.flatMap((e) => (e.type === 'front.restarted' ? [e] : []));
  return { s, sent, say, restarts };
};
const outputs = (messages: readonly ChatMessage[] | undefined): readonly string[] => (messages ?? []).flatMap((m) => (m.role === 'tool' ? [m.output] : []));

afterEach(() => { vi.unstubAllEnvs(); setPrices(NO_PRICES); });

describe('a chat that has filled its window', () => {
  it('past the first share lets go of its oldest tool outputs and goes on, with the newest still known', async () => {
    const c = chat({ calls: (turn) => (turn === 1 ? 25 : 0), held: (turn) => (turn === 1 ? WINDOW * FRONT.letGoShare : 300_000) });
    await c.say('read the parser');
    await c.say('and now?');
    expect(c.restarts()).toEqual([]);
    const last = outputs(c.sent.at(-1)?.messages);
    expect([last.filter((x) => x === MASKED).length, last.at(-1), last.length]).toEqual([10, 'file c1-24', 25]);
  });

  it('goes on to the second share where it has no old output left to let go', async () => {
    const c = chat({ held: () => WINDOW * FRONT.threadShare - 1 });
    for (const line of ['one', 'two', 'three']) await c.say(line);
    expect([c.restarts(), c.s.history.length]).toEqual([[], 6]);
  });

  it('at the second share restarts on its account and its newest turns as they were, and says what came along', async () => {
    const big = 'x'.repeat(4 * 60_000);
    const c = chat({ calls: () => 1, output: (id) => `${id} ${big}`, held: (turn) => (turn === 4 ? WINDOW * FRONT.threadShare : 1000) });
    c.s.hidden.count = 1;
    for (const line of ['one', 'two', 'three', 'four']) await c.say(line);
    const [e] = c.restarts();
    expect(e).toMatchObject({ held: 850_000, whole: 2, carried: 2, letGo: true });
    expect(e === undefined ? '' : carriedLine(e)).toBe('new thread · the old one held 850k · carried the last 2 turns whole, 2 before them in words · older tool outputs were let go before that');
    expect(c.sent.at(-1)?.maxOutputTokens).toBe(FRONT.accountTokens);
    await c.say('five');
    const now = c.sent.at(-1)?.messages ?? [];
    expect(now.slice(0, 9).map((m) => m.role)).toEqual(['user', 'assistant', 'tool', 'assistant', 'user', 'assistant', 'tool', 'assistant', 'user']);
    expect(now[0]?.role === 'user' && now[0].content).toMatch(/^This conversation was restarted to keep it short\.\nWhat it held, in its own words:\nthey are fixing the parser\nIts newest turns, oldest first, for context only:\n- asked: one\n {2}you said: answer 1\n- asked: two\n {2}you said: answer 2\n\nthree$/u);
    expect(outputs(now.slice(0, 8)).map((x) => x.slice(0, 4))).toEqual(['c3-0', 'c4-0']);
    // What a vendor sealed holds only after the history it was sealed in.
    expect(JSON.stringify(now.slice(0, 8))).not.toContain('sealed');
  });

  it('carries on through a second restart, each turn from its own line', async () => {
    const c = chat({ calls: () => 1, held: (turn) => (turn === 3 || turn === 5 ? WINDOW * FRONT.threadShare : 1000) });
    for (const line of ['one', 'two', 'three', 'four', 'five', 'six']) await c.say(line);
    expect(c.restarts().map((e) => [e.whole, e.carried])).toEqual([[2, 1], [3, 1]]);
    const typed = (c.sent.at(-1)?.messages ?? []).flatMap((m) => (m.role === 'user' ? [m.content.split('\n').at(-1)] : []));
    expect(typed).toEqual(['three', 'four', 'five', 'six']);
  });

  it('keeps every turn it remembers after the chat was opened again on another thread', async () => {
    const c = chat({ held: (turn) => (turn === 4 ? WINDOW * FRONT.threadShare : 1000) });
    for (const line of ['one', 'two', 'three']) await c.say(line);
    open(c.s, c.s.candidate, 'reopened');
    await c.say('four');
    await c.say('five');
    expect(c.restarts()).toMatchObject([{ whole: 0, carried: 4 }]);
  });

  it('carries each turn once, those from before Briefy started again too, and no more of them than it remembers', async () => {
    const c = chat({ held: (turn) => (turn === 3 ? WINDOW * FRONT.threadShare : 1000) }), early = Array.from({ length: 8 }, (_, i) => `early ${String(i + 1)}`);
    early.flatMap((input) => [{ type: 'turn.started', turnId: input, kind: 'chat', input }, { type: 'turn.done', turnId: input, usage: EMPTY_USAGE, ttftMs: 1, totalMs: 2 }])
      .forEach((e, i) => c.s.o.store.appendEvent(asStamped(e, { seq: i + 1 })));
    resumed(c.s);
    for (const line of ['one', 'two', 'three', 'four']) await c.say(line);
    expect(c.restarts()).toMatchObject([{ whole: 2, carried: 4 }]);
    const now = (c.sent.at(-1)?.messages ?? []).flatMap((m) => (m.role === 'user' ? m.content.split('\n') : []));
    const held = [...early, 'one', 'two', 'three', 'four'].flatMap((line) => now.filter((said) => said === line || said === `- asked: ${line}`));
    expect(held).toEqual(['- asked: early 6', '- asked: early 7', '- asked: early 8', '- asked: one', 'two', 'three', 'four']);
  });

  it('hands over a turn too big to go whole in words, and never a call without its result', async () => {
    const c = chat({ calls: () => 1, output: () => 'x'.repeat(4 * WINDOW * FRONT.wholeShare), held: (turn) => (turn === 2 ? WINDOW * FRONT.threadShare : 1000) });
    for (const line of ['one', 'two', 'three']) await c.say(line);
    expect(c.restarts()).toMatchObject([{ whole: 0, carried: 2 }]);
    const first = c.sent.at(-2)?.messages;
    expect([first?.length, first?.[0]?.role === 'user' && first[0].content.endsWith('- asked: two\n  you said: answer 2\n\nthree')]).toEqual([1, true]);
  });

  it('keeps within a small local window: its account, and what goes whole', async () => {
    const window = 8_192, c = chat({ calls: () => 1, output: () => 'y'.repeat(2_000), window, held: (turn) => (turn === 6 ? window : 100) });
    for (const line of ['one', 'two', 'three', 'four', 'five', 'six']) await c.say(line);
    expect([accountRoom(window), c.sent.at(-1)?.maxOutputTokens]).toEqual([819, 819]);
    expect(c.restarts()).toMatchObject([{ whole: 2 }]);
    expect(JSON.stringify(c.s.history).length / 4).toBeLessThan(window * 0.3);
  });

  it('restarts at the fixed size where its model names no window', async () => {
    const c = chat({ window: null, held: (turn) => (turn === 2 ? FRONT.threadTokens : FRONT.threadTokens - 1) });
    await c.say('one');
    expect(c.restarts()).toEqual([]);
    await c.say('two');
    expect(c.restarts()).toMatchObject([{ whole: 1, carried: 1 }]);
  });
});

/** One chat on a vendor's own SDK and a stand-in for its API: two turns that each read a file, the second filling the
 *  window, then a third line. What its first request after the restart held, between the line that opens it and the newest. */
const afterRestart = async (vendor: 'messages' | 'responses'): Promise<readonly unknown[]> => {
  const price = { usdPerMTok: { input: 1, cachedInput: 1, output: 1 }, maxOutput: null, context: WINDOW };
  setPrices({ at: 'today', from: 'here', models: { m: { ...price, provider: vendor === 'messages' ? 'anthropic' : 'openai' } } });
  let asked = 0;
  // Rounds: call · answer · call · answer (full) · account · answer.
  const stand = await standIn(() => {
    asked += 1;
    const calls = asked === 1 || asked === 3, input = asked === 4 ? WINDOW * FRONT.threadShare : 10, id = `call_${String(asked)}`;
    if (vendor === 'responses') return eventStream([
      ...(calls ? [{ type: 'response.output_item.done', output_index: 0, item: { type: 'function_call', id: `fc_${String(asked)}`, call_id: id, name: 'look', arguments: '{}' } }] : [{ type: 'response.output_text.delta', delta: `said ${String(asked)}` }]),
      { type: 'response.completed', response: { id: 'r', model: 'm', output: calls ? [{ type: 'function_call' }] : [], usage: { input_tokens: input, output_tokens: 1, input_tokens_details: { cached_tokens: 0 } } } },
    ]);
    const block = calls ? { type: 'tool_use', id, name: 'look', input: {} } : { type: 'text', text: '', citations: null };
    const words = calls ? [] : [{ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: `said ${String(asked)}` } }];
    return eventStream([
      { type: 'message_start', message: { id: 'x', type: 'message', role: 'assistant', model: 'm', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: input, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } },
      { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: 'sealed' } }, { type: 'content_block_stop', index: 0 },
      { type: 'content_block_start', index: 1, content_block: block }, ...words, { type: 'content_block_stop', index: 1 },
      { type: 'message_delta', delta: { stop_reason: calls ? 'tool_use' : 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }, { type: 'message_stop' },
    ]);
  });
  vi.stubEnv('ANTHROPIC_BASE_URL', stand.url);
  const provider = vendor === 'messages' ? anthropicProvider('key') : openaiProvider('key', `${stand.url}/v1`);
  const c = chat({ held: () => 0 });
  c.s.provider = provider;
  c.s.candidate = { ...c.s.candidate, open: () => provider };
  for (const line of ['one', 'two', 'three']) await c.say(line);
  stand.close();
  expect(c.restarts()).toMatchObject([{ whole: 1, carried: 1 }]);
  const body = stand.heard[5]?.body, sent = body?.[vendor === 'messages' ? 'messages' : 'input'];
  expect(JSON.stringify(sent)).toMatch(/This conversation was restarted.*said 5.*- asked: one.*\\n\\ntwo"/u);
  return z.array(z.unknown()).parse(sent).slice(1, -1);
};

describe('the first request after a restart', () => {
  it('holds the newest turn’s call and its result, unsealed, on the Messages API', async () => {
    expect(await afterRestart('messages')).toEqual([
      { role: 'assistant', content: [{ type: 'tool_use', id: 'call_3', name: 'look', input: {} }] },
      { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'call_3', content: 'file call_3', is_error: false }] },
      { role: 'assistant', content: [{ type: 'text', text: 'said 4' }] },
    ]);
  });

  it('and on the Responses API', async () => {
    expect(await afterRestart('responses')).toEqual([
      { type: 'function_call', call_id: 'call_3', name: 'look', arguments: '{}' },
      { type: 'function_call_output', call_id: 'call_3', output: 'file call_3' },
      { role: 'assistant', content: 'said 4' },
    ]);
  });
});
