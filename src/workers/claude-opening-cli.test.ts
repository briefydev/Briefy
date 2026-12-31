// The opening rule on the real CLI that ships with the SDK, against a scripted model on this machine: what reaches the
// model's API is read off the request bodies, never off the CLI's words. A refusal, `/clear` in the middle of a stream
// and a stopped send are the CLI's own doing, which a scripted session cannot show.
import type { SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { expect } from 'vitest';
import { channel } from '../core/channel.js';
import { sdkClaudeQuery } from '../providers/claude-sdk.js';
import { STAND_IN, standIn } from '../providers/stand-in-fixture.js';
import type { WorkerEvent } from './adapter.js';
import { openingOf, openingSend, tapped } from './claude-opening.js';
import { onHost } from './jail-fixture.js';
import { stillPng } from './picture-fixture.js';
import type { Pictures } from './pictures.js';

const PICTURE = stillPng(64, 48, 9).toString('base64');
const read = (): Promise<Pictures> => Promise.resolve({ pictures: [{ shown: '~/.briefy/drops/shot.png', kind: 'image/png', data: PICTURE }], asFiles: [] });
const CLI_MS = 90_000;

/** A request body's text, for reading what it carries. */
const bodyOf = (asked: { readonly messages: readonly unknown[] }): string => JSON.stringify(asked.messages);
/** How many times the picture's bytes are in a request. */
const pictures = (asked: { readonly messages: readonly unknown[] }): number => bodyOf(asked).split(PICTURE).length - 1;
/** How many messages of the user's a request carries. */
const userTurns = (asked: { readonly messages: readonly unknown[] }): number => asked.messages.filter((m) => typeof m === 'object' && m !== null && 'role' in m && m.role === 'user').length;
const holdsPicture = (asked: { readonly messages: readonly unknown[] }): boolean => pictures(asked) > 0;

/** A worker's session on the bundled CLI, the model refusing and holding as `meets` says. */
const session = async (meets: Parameters<typeof standIn>[1] = {}) => {
  const model = await standIn((nth) => ({ words: `words ${String(nth)}` }), meets), inbox = channel<SDKUserMessage>(), opening = openingOf(undefined);
  const q = sdkClaudeQuery(inbox, () => ({ pathToClaudeCodeExecutable: model.binary, cwd: model.home, model: STAND_IN, env: { ...process.env, ...model.env }, settingSources: [], permissionMode: 'default', includePartialMessages: true }));
  const s = { costSoFar: 0, sessionId: '', context: null, modelTotals: {}, ...tapped(opening.tap, q, inbox) };
  const send = async (words: string, signal?: AbortSignal): Promise<readonly WorkerEvent[]> => {
    const events: WorkerEvent[] = [];
    for await (const e of openingSend(s, opening, words, { read, signal })) events.push(e);
    return events;
  };
  return { asked: model.asked, send, interrupt: () => q.interrupt(), close: async () => { inbox.close(); await q.close(); model.close(); } };
};
const errors = (events: readonly WorkerEvent[]): number => events.filter((e) => e.type === 'error').length;
const shown = (asked: readonly { readonly messages: readonly unknown[] }[], events: readonly WorkerEvent[]): string => JSON.stringify({ asked: asked.map(bodyOf), events }, null, 1);

onHost('sends a picture the model takes as an image block with its kind, and never again', async () => {
  const c = await session();
  try {
    const first = await c.send('fix the header');
    await c.send('and the footer');
    const [one, two] = c.asked;
    expect([c.asked.length, errors(first)], shown(c.asked, first)).toEqual([2, 0]);
    expect([one && bodyOf(one).includes('"media_type":"image/png"'), one && pictures(one), one && bodyOf(one).includes('Picture ~/.briefy/drops/shot.png:')]).toEqual([true, 1, true]);
    // The second turn's request holds the first in its history, the picture once, and adds none.
    expect(two && pictures(two)).toBe(1);
  } finally { await c.close(); }
}, CLI_MS);

/** One send of the opening the model refuses as `refuses` says: whether the first and the last request held the picture,
 *  how many of the user's messages the last holds, whether it holds the words, and how many errors the send said. */
const refusedSend = async (refuses: (asked: { readonly messages: readonly unknown[] }) => string | null): Promise<{ readonly seen: readonly unknown[]; readonly said: string }> => {
  const c = await session({ refuses });
  try {
    const events = await c.send('fix the header'), last = c.asked.at(-1) ?? { messages: [] };
    return { seen: [holdsPicture(c.asked[0] ?? { messages: [] }), holdsPicture(last), userTurns(last), bodyOf(last).includes('fix the header'), errors(events)], said: shown(c.asked, events) };
  } finally { await c.close(); }
};

onHost('starts the session anew after a refusal of the picture, and the next request holds no picture and one message', async () => {
  const { seen, said } = await refusedSend((asked) => (JSON.stringify(asked.messages).includes(PICTURE) ? 'Could not process image' : null));
  expect(seen, said).toEqual([true, false, 1, true, 0]);
}, CLI_MS);

onHost('sends the picture once after a stopped send, on a session started anew', async () => {
  const held = Promise.withResolvers<undefined>();
  const c = await session({ holds: (nth) => (nth === 1 ? held.promise : undefined) });
  try {
    const stop = new AbortController();
    const first = c.send('fix the header', stop.signal);
    await expect.poll(() => c.asked.length, { timeout: CLI_MS }).toBe(1);
    stop.abort();
    await c.interrupt();
    held.resolve(undefined);
    await first;
    const events = await c.send('fix the header');
    const last = c.asked.at(-1);
    expect([last && pictures(last), last && userTurns(last), errors(events)], shown(c.asked, events)).toEqual([1, 1, 0]);
  } finally { await c.close(); }
}, CLI_MS);

onHost('ends with the error, said once, where the words alone are refused as well', async () => {
  const { seen, said } = await refusedSend(() => 'messages: the request is not valid');
  expect(seen, said).toEqual([true, false, 1, true, 1]);
}, CLI_MS);
