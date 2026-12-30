// A chat turn that ends with a tool's result, on the real CLI: what its after-call hook does to the turn, the next turn
// and a line typed meanwhile is the CLI's own doing, which a scripted CLI cannot show.
import { expect } from 'vitest';
import { z } from 'zod';
import { ok } from '../core/result.js';
import { onHost } from '../workers/jail-fixture.js';
import { claudeChatProvider } from './claude-chat.js';
import { wholeHarness } from './claude-own.js';
import { heardDoor } from './own-fixture.js';
import { STAND_IN, standIn } from './stand-in-fixture.js';
import type { Provider, StreamEvent } from './types.js';

const RESULT = 'the page says Saved', SHAPE = z.object({ goal: z.string() });
const TOOL = { name: 'browser', description: 'Reach a goal in the browser.', inputSchema: { type: 'object', properties: { goal: { type: 'string' } }, required: ['goal'] }, shape: SHAPE.shape, alwaysLoaded: true as const };

const REPLY = 'It is saved.', TOLD = 'The user was shown the note of this result';

/** A chat whose first model answer calls the browser and whose turn ends there; later ones are words. `reopened`: closed, and
 *  opened again on what it saved. */
const chat = async (during: (chat: Provider) => Promise<void> = () => Promise.resolve(), { second = false } = {}) => {
  const goalOver = Promise.withResolvers<undefined>();
  const model = await standIn((nth) => (nth === 1 ? { tool: 'browser', input: { goal: 'save it' }, ...(second ? { then: { tool: 'browser', input: { goal: 'read it' }, after: goalOver.promise } } : {}) } : { words: `words ${String(nth)}` }));
  const taken = [REPLY];
  let named: string | null = null;
  const open = (resume: string | null): Provider => {
    const provider: Provider = claudeChatProvider({
      prefix: 'You are a chat.', tools: [TOOL], cwd: model.home, model: STAND_IN, effort: 'low', planChat: () => true, binary: model.binary, on: { resume },
      dispatch: async () => { await during(provider); return ok(RESULT); },
      harness: wholeHarness({ ...heardDoor().door, answered: () => { goalOver.resolve(undefined); return taken.shift() ?? null; } }, 'You are a chat.', model.home),
    }, model.transport);
    provider.saved?.named((id) => { named = id; });
    return provider;
  };
  let provider = open(null);
  const says = async (content: string): Promise<readonly StreamEvent[]> => {
    const events: StreamEvent[] = [];
    for await (const event of provider.stream({ model: STAND_IN, prefix: 'You are a chat.', tools: [], maxOutputTokens: 1000, messages: [{ role: 'user', content }] })) events.push(event);
    return events;
  };
  const reopened = async (): Promise<string | null> => { await provider.close(); provider = open(named); return named; };
  return { asked: model.asked, says, reopened, close: async () => { await provider.close(); model.close(); } };
};
const wordsOf = (events: readonly StreamEvent[]): string => events.flatMap((e) => (e.type === 'delta' ? [e.text] : [])).join('');
/** Everything the CLI sent and said, for the reader of a red run. */
const shown = (...what: readonly unknown[]): string => JSON.stringify(what, null, 1);

/** The turn after such an ending, whose request holds what the user read and nothing of a stop. */
const goesOn = async (c: Awaited<ReturnType<typeof chat>>): Promise<void> => {
  const next = await c.says('and now?'), sent = JSON.stringify(c.asked[1]?.messages);
  expect([c.asked.length, wordsOf(next)], shown(next)).toEqual([2, 'words 2']);
  expect([RESULT, TOLD, 'and now?', 'interrupted'].map((words) => sent.includes(words)), shown(c.asked[1]?.messages)).toEqual([true, true, true, false]);
};

onHost.each([{ then: 'in the same chat' }, { then: 'in the chat closed and opened again', reopen: true }])('ends the turn on the result with no further request, books it, and goes on $then', async ({ reopen }) => {
  const c = await chat();
  try {
    const first = await c.says('save it');
    expect([c.asked.length, wordsOf(first)], shown(first, c.asked.slice(1).map((a) => a.messages))).toEqual([1, REPLY]);
    // The CLI's own word on the stop is for the model, not for the screen: the one line is on who pays, a key here.
    expect(first.flatMap((e) => (e.type === 'unmodeled' ? [e.text] : []))).toEqual([expect.stringContaining('an API account')]);
    expect(first.at(-1), shown(first)).toMatchObject({ type: 'done', usage: { input: 5, output: 3 } });
    if (reopen === true) expect(await c.reopened()).not.toBeNull();
    await goesOn(c);
  } finally { await c.close(); }
}, 60_000);

onHost('answers a line typed while the tool ran, after the reply', async () => {
  let took: boolean | undefined;
  const c = await chat(async (provider) => { took = await provider.steer?.('also tell me the time'); });
  try {
    const first = await c.says('save it');
    expect(took).toBe(true);
    expect([c.asked.length, wordsOf(first)], shown(first)).toEqual([2, `${REPLY}\n\nwords 2`]);
    expect(JSON.stringify(c.asked[1]?.messages), shown(c.asked[1]?.messages)).toContain('also tell me the time');
  } finally { await c.close(); }
}, 60_000);

onHost('goes on where the model writes a second call after the first was answered', async () => {
  const ran: string[] = [], c = await chat(() => { ran.push('call'); return Promise.resolve(); }, { second: true });
  try {
    const events = await c.says('save it, then read it');
    expect([ran.length, c.asked.length, wordsOf(events)], shown(events)).toEqual([2, 2, 'words 2']);
  } finally { await c.close(); }
}, 60_000);
