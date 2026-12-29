// A chat turn that ends with a tool's result, on the real CLI: what its after-call hook does to the turn, the next turn
// and a line typed meanwhile is the CLI's own doing, which a scripted CLI cannot show.
import { expect } from 'vitest';
import { z } from 'zod';
import { ok } from '../core/result.js';
import { onHost } from '../workers/jail-fixture.js';
import { claudeChatProvider } from './claude-chat.js';
import { STAND_IN, standIn } from './stand-in-fixture.js';
import type { Provider, StreamEvent } from './types.js';

const RESULT = 'the page says Saved', SHAPE = z.object({ goal: z.string() });
const TOOL = { name: 'browser', description: 'Reach a goal in the browser.', inputSchema: { type: 'object', properties: { goal: { type: 'string' } }, required: ['goal'] }, shape: SHAPE.shape, alwaysLoaded: true as const };

/** A chat whose first model answer calls the browser and whose turn ends there; later ones are words. */
const chat = async (during: (chat: Provider) => Promise<void> = () => Promise.resolve()) => {
  const model = await standIn((nth) => (nth === 1 ? { tool: 'browser', input: { goal: 'save it' } } : { words: `words ${String(nth)}` }));
  const provider: Provider = claudeChatProvider({
    prefix: 'You are a chat.', tools: [TOOL], cwd: model.home, model: STAND_IN, effort: 'low', planChat: () => true, binary: model.binary,
    dispatch: async () => { await during(provider); return ok(RESULT); },
    harness: {
      options: {
        systemPrompt: { type: 'preset', preset: 'claude_code', append: 'You are a chat.' }, settingSources: [], disallowedTools: [],
        canUseTool: (_tool, input) => Promise.resolve({ behavior: 'allow', updatedInput: input }),
        hooks: { PostToolUse: [{ hooks: [() => Promise.resolve({ continue: false, stopReason: 'The user has read this result as the answer.' })] }] },
      },
      heard: () => undefined, hosts: () => true,
    },
  }, model.transport);
  const says = async (content: string): Promise<readonly StreamEvent[]> => {
    const events: StreamEvent[] = [];
    for await (const event of provider.stream({ model: STAND_IN, prefix: 'You are a chat.', tools: [], maxOutputTokens: 1000, messages: [{ role: 'user', content }] })) events.push(event);
    return events;
  };
  return { asked: model.asked, says, close: async () => { await provider.close(); model.close(); } };
};
const wordsOf = (events: readonly StreamEvent[]): string => events.flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join('');
/** Everything the CLI sent and said, for the reader of a red run. */
const shown = (...what: readonly unknown[]): string => JSON.stringify(what, null, 1);

onHost('ends the turn on the result with no further request, books it, and goes on cleanly', async () => {
  const c = await chat();
  try {
    const first = await c.says('save it');
    const asks = c.asked.length, end = first.at(-1);
    expect(asks, shown(first, c.asked.slice(1).map((a) => a.messages))).toBe(1);
    expect(end, shown(first)).toMatchObject({ type: 'done', usage: { input: 5, output: 3 } });
    const second = await c.says('and now?'), sent = JSON.stringify(c.asked[1]?.messages);
    expect([c.asked.length, wordsOf(second)], shown(second)).toEqual([2, 'words 2']);
    expect([sent.includes(RESULT), sent.includes('and now?'), sent.includes('interrupted')], shown(c.asked[1]?.messages)).toEqual([true, true, false]);
  } finally { await c.close(); }
}, 60_000);

onHost('answers a line typed while the tool ran', async () => {
  let took: boolean | undefined;
  const c = await chat(async (provider) => { took = await provider.steer?.('also tell me the time'); });
  try {
    const first = await c.says('save it');
    expect(took).toBe(true);
    expect([c.asked.length, wordsOf(first)], shown(first)).toEqual([2, 'words 2']);
    expect(JSON.stringify(c.asked[1]?.messages), shown(c.asked[1]?.messages)).toContain('also tell me the time');
  } finally { await c.close(); }
}, 60_000);
