// A goal held on an API key: the real SDK against a stand-in on loopback, under the goal's own conversation.
import { afterEach, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { goalTalk } from '../drive/talk.js';
import { eventStream, standIn } from '../workers/fixture.js';
import { anthropicProvider } from './anthropic.js';
import { keySession } from './key-session.js';
import type { ChatRequest, Provider, StreamEvent } from './types.js';

const TOOL = { prompt: 'Drive the page.', description: 'The next steps.', shape: z.object({ step: z.string() }) };
/** The model's nth answer: a thought, and its move on message n. */
const move = (n: number) => eventStream([
  { type: 'message_start', message: { id: `msg_${String(n)}`, type: 'message', role: 'assistant', model: 'claude-sonnet-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 100 * n, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } },
  { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } },
  { type: 'content_block_delta', index: 0, delta: { type: 'signature_delta', signature: `seal ${String(n)}` } },
  { type: 'content_block_stop', index: 0 },
  { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: `call_${String(n)}`, name: 'next', input: {} } },
  { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: JSON.stringify({ message: n, answer: { step: `step ${String(n)}` } }) } },
  { type: 'content_block_stop', index: 1 },
  { type: 'message_delta', delta: { stop_reason: 'tool_use', stop_sequence: null }, usage: { output_tokens: 7 } },
  { type: 'message_stop' },
]);

const inputs = (booked: readonly StreamEvent[]): readonly unknown[] => booked.map((e) => (e.type === 'done' ? e.usage.input : e.usageObservation?.usage?.input));
const goal = (path: Provider, held: () => Promise<string> = () => Promise.resolve('')) => {
  const booked: StreamEvent[] = [];
  const talk = goalTalk({ tool: TOOL, model: 'claude-sonnet-5-6', book: () => undefined, open: ({ tools, dispatch }) => keySession({ path, tools, dispatch, held, book: (end) => { booked.push(end); } }) });
  return { talk, booked };
};
const onKey = async () => {
  let n = 0;
  const vendor = await standIn(() => { n += 1; return move(n); });
  vi.stubEnv('ANTHROPIC_BASE_URL', vendor.url);
  return { vendor, path: anthropicProvider('test-key') };
};

afterEach(() => { vi.unstubAllEnvs(); });

it('holds a goal over several calls: each request has all that was said before it, and is booked by itself', async () => {
  const { vendor, path } = await onKey(), { talk, booked } = goal(path);
  expect(await talk.say({ text: 'the page' })).toMatchObject({ ok: true, value: { move: { step: 'step 1' } } });
  expect(await talk.say({ text: 'what changed', pictures: [{ mediaType: 'image/png', data: 'cGl4ZWxz' }] })).toMatchObject({ ok: true, value: { move: { step: 'step 2' } } });
  await talk.close();
  vendor.close();
  const sent = JSON.stringify(vendor.heard[1]?.body['messages']);
  for (const said of ['the page', 'seal 1', '"tool_use_id":"call_1"', 'what changed', 'cGl4ZWxz']) expect(sent).toContain(said);
  // The end lets the waiting call go and pays for no further answer.
  expect([vendor.heard.length, inputs(booked)]).toEqual([2, [100, 200]]);
});

it('asks once more where the connection was lost in the middle of an answer, and books both', async () => {
  const { vendor, path } = await onKey();
  let lost = 0;
  const { talk, booked } = goal({ ...path, async *stream(req, signal) {
    if (lost > 0) { yield* path.stream(req, signal); return; }
    lost += 1;
    yield { type: 'alive', usageObservation: { usage: { input: 50, output: 1, cacheRead: 0, cacheWrite: 0 }, completeness: 'partial' } };
    yield { type: 'error', message: 'terminated', dropped: true };
  } });
  expect(await talk.say({ text: 'the page' })).toMatchObject({ ok: true, value: { move: { step: 'step 1' } } });
  await talk.close();
  vendor.close();
  expect(inputs(booked)).toEqual([50, 100]);
});

it('books what a request had used when the user stops the goal in the middle of it', async () => {
  const usage = { input: 900, output: 1, cacheRead: 0, cacheWrite: 0 };
  let begun = (): void => undefined;
  const asked = new Promise<void>((resolve) => { begun = resolve; });
  const path: Provider = {
    id: 'anthropic', toolMode: 'dispatch', keepsHistory: false, close: () => Promise.resolve(),
    async *stream(_req: ChatRequest, signal?: AbortSignal) {
      yield { type: 'alive', usageObservation: { usage, completeness: 'partial' } };
      begun();
      await new Promise<void>((resolve) => { signal?.addEventListener('abort', () => { resolve(); }); });
      yield { type: 'error', message: 'aborted' };
    },
  };
  const { talk, booked } = goal(path), said = talk.say({ text: 'the page' });
  await asked;
  await talk.close();
  expect(await said).toMatchObject({ ok: false, error: { over: true } });
  expect(inputs(booked)).toEqual([900]);
});

it('sends no request once the day’s limit is reached, and says so', async () => {
  const { vendor, path } = await onKey(), limits = ['', 'the day’s limit is reached'];
  const { talk, booked } = goal(path, () => Promise.resolve(limits.shift() ?? ''));
  await talk.say({ text: 'the page' });
  expect(await talk.say({ text: 'what changed' })).toEqual({ ok: false, error: { why: 'the day’s limit is reached', over: true } });
  vendor.close();
  expect([vendor.heard.length, inputs(booked)]).toEqual([1, [100]]);
});
