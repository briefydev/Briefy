// The opening rule on the real CLI that ships with the SDK, against a scripted model on this machine: what reaches the
// model's API is read off the request bodies, and what the CLI says off its raw messages, never off its words. A
// refusal, the CLI's own recovery, `/clear` in the middle of a stream and a stopped send are the CLI's own doing, which
// a scripted session cannot show. A red run prints every request, every raw message and every event, so one run settles it.
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { expect } from 'vitest';
import { channel } from '../core/channel.js';
import { sdkClaudeQuery } from '../providers/claude-sdk.js';
import { STAND_IN, standIn } from '../providers/stand-in-fixture.js';
import type { WorkerEvent } from './adapter.js';
import { openingOf, openingSend, tapped } from './claude-opening.js';
import { onHost } from './jail-fixture.js';
import { pictureNotes, sentErrors, stillPng } from './picture-fixture.js';
import type { Pictures } from './pictures.js';

const PICTURE = stillPng(64, 48, 9).toString('base64'), SHOWN = '~/.briefy/drops/shot.png';
const read = (): Promise<Pictures> => Promise.resolve({ pictures: [{ shown: SHOWN, kind: 'image/png', data: PICTURE }], asFiles: [] });
const CLI_MS = 90_000;
const SENT = `sent ${SHOWN} as pictures`, REMOVED = 'the service could not take a picture of this message; the agent has the paths';
const AGAIN = `the service refused the first message; it went again without ${SHOWN}`;

type Asked = { readonly model?: string | undefined; readonly system?: unknown; readonly tools: readonly { readonly name: string }[]; readonly messages: readonly unknown[] };
const bodyOf = (asked: Asked): string => JSON.stringify(asked.messages);
/** How many times the picture's bytes are in a request. */
const pictures = (asked: Asked | undefined): number => (asked === undefined ? -1 : bodyOf(asked).split(PICTURE).length - 1);
/** How many messages of the user's a request carries. */
const userTurns = (asked: Asked | undefined): number => (asked?.messages ?? []).filter((m) => typeof m === 'object' && m !== null && 'role' in m && m.role === 'user').length;
/** What makes a session the same worker: its model, its system prompt and its tools. */
// The CLI heads each conversation's system prompt with a billing mark of its own (`x-anthropic-billing-header: …`), which a
// new conversation changes; it is no setting of the worker, so it is the one block left out.
const BILLING_MARK = 'x-anthropic-billing-header';
const systemOf = (system: unknown): unknown => (Array.isArray(system) ? system.filter((block: unknown) => !(typeof block === 'object' && block !== null && 'text' in block && typeof block.text === 'string' && block.text.startsWith(BILLING_MARK))) : system);
const worker = (asked: Asked | undefined): readonly unknown[] => [asked?.model, JSON.stringify(systemOf(asked?.system)), asked?.tools.map((t) => t.name)];

/** The fields of a raw message that the opening and a reader of a red run need. */
const RAW_FIELDS = ['type', 'subtype', 'error', 'is_error', 'api_error_status', 'api_error', 'apiError', 'trigger', 'new_conversation_id', 'user_message_uuid', 'user_message_uuids', 'session_id', 'uuid', 'parent_tool_use_id'];
const rawOf = (m: SDKMessage): Readonly<Record<string, unknown>> => Object.fromEntries(Object.entries(m).filter(([key]) => RAW_FIELDS.includes(key)));
/** A raw message's kind, with the content block types of a message, to place it in the order they came. */
const placed = (m: Readonly<Record<string, unknown>>, kept: SDKMessage): string => {
  const content = kept.type === 'assistant' || kept.type === 'user' ? kept.message.content : null;
  const blocks = Array.isArray(content) ? content.map((b: unknown) => (typeof b === 'object' && b !== null && 'type' in b ? String(b.type) : '?')).join('+') : '';
  return [String(m['type']), m['subtype'], m['error'], blocks].filter((part) => part !== undefined && part !== '').join(':');
};

/** A worker's session on the bundled CLI, the model saying, refusing and holding as given. */
const session = async (says: Parameters<typeof standIn>[0], meets: Parameters<typeof standIn>[1] = {}) => {
  const model = await standIn(says, meets), inbox = channel<SDKUserMessage>(), opening = openingOf(undefined);
  const q = sdkClaudeQuery(inbox, () => ({ pathToClaudeCodeExecutable: model.binary, cwd: model.home, model: STAND_IN, env: { ...process.env, ...model.env }, settingSources: [], permissionMode: 'default', includePartialMessages: true }));
  const raw: { readonly fields: Readonly<Record<string, unknown>>; readonly at: string }[] = [];
  const recorded: typeof q = { ...q, next: async (...args) => { const r = await q.next(...args); if (r.done !== true) { const fields = rawOf(r.value); raw.push({ fields, at: placed(fields, r.value) }); } return r; } };
  const s = { costSoFar: 0, sessionId: '', context: null, modelTotals: {}, ...tapped(opening.tap, recorded, inbox) };
  const events: WorkerEvent[][] = [];
  const send = async (words: string, signal?: AbortSignal): Promise<readonly WorkerEvent[]> => {
    const these: WorkerEvent[] = [];
    events.push(these);
    for await (const e of openingSend(s, opening, words, { read, signal })) these.push(e);
    return these;
  };
  /** Everything one run shows, for the reader of a red one. */
  const shown = (): string => JSON.stringify({ asked: model.asked.map((a) => ({ model: a.model, tools: a.tools.length, pictures: pictures(a), userTurns: userTurns(a) })), raw: raw.map((r) => r.at), rawFields: raw.map((r) => r.fields), events }, null, 1);
  return { asked: model.asked, raw, send, shown, sessionId: () => s.sessionId, interrupt: () => q.interrupt(), close: async () => { inbox.close(); await q.close(); model.close(); } };
};
/** The session id on the last result read. */
const lastResultSession = (raw: readonly { readonly fields: Readonly<Record<string, unknown>> }[]): unknown => raw.filter((r) => r.fields['type'] === 'result').at(-1)?.fields['session_id'];
const firstResultSession = (raw: readonly { readonly fields: Readonly<Record<string, unknown>> }[]): unknown => raw.find((r) => r.fields['type'] === 'result')?.fields['session_id'];
const resets = (raw: readonly { readonly fields: Readonly<Record<string, unknown>> }[]): number => raw.filter((r) => r.fields['type'] === 'conversation_reset').length;
const words = (nth: number) => ({ words: `words ${String(nth)}` });
const holdsPicture = (asked: { readonly messages: readonly unknown[] }): string | null => (JSON.stringify(asked.messages).includes(PICTURE) ? 'Could not process image' : null);

/** A send stopped while the model holds the answer to request `nth`, its hold let go once the stop is through. */
const stopped = async (c: Awaited<ReturnType<typeof session>>, held: PromiseWithResolvers<undefined>, nth: number): Promise<void> => {
  const stop = new AbortController(), first = c.send('fix the header', stop.signal);
  await expect.poll(() => c.asked.length, { timeout: CLI_MS }).toBe(nth);
  stop.abort();
  await c.interrupt();
  held.resolve(undefined);
  await first;
};

onHost('sends a picture as an image block with its kind and label, once, and says it was sent', async () => {
  const c = await session(words);
  try {
    const first = await c.send('fix the header');
    await c.send('and the footer');
    const [one, two] = c.asked;
    expect([c.asked.length, one && bodyOf(one).includes('"media_type":"image/png"'), pictures(one), one && bodyOf(one).includes(`Picture ${SHOWN}:`), pictures(two), pictureNotes(first), sentErrors(first)], c.shown()).toEqual([2, true, 1, true, 1, [SENT], 0]);
  } finally { await c.close(); }
}, CLI_MS);

onHost('keeps an opening that was answered with a tool call and then stopped: the next send goes on in it, no clear, the picture once', async () => {
  const held = Promise.withResolvers<undefined>();
  const c = await session((nth) => (nth === 1 ? { tool: 'look', input: { at: 'header' } } : words(nth)), { holds: (nth) => (nth === 2 ? held.promise : undefined) });
  try {
    await stopped(c, held, 2);
    const next = await c.send('and the footer'), last = c.asked.at(-1);
    expect([resets(c.raw), pictures(last), sentErrors(next)], c.shown()).toEqual([0, 1, 0]);
  } finally { await c.close(); }
}, CLI_MS);

onHost('reads the CLI’s word, said before the first answer, that it took the picture out, and sends nothing again', async () => {
  const c = await session((nth) => (nth === 2 ? { tool: 'look', input: { at: 'header' } } : words(nth)), { refuses: holdsPicture });
  try {
    const first = await c.send('fix the header');
    const next = await c.send('and the footer'), last = c.asked.at(-1);
    expect([pictures(c.asked[0]), pictures(c.asked[1]), pictureNotes(first), resets(c.raw), pictures(last), sentErrors(first), sentErrors(next)], c.shown()).toEqual([1, 0, [REMOVED], 0, 0, 0, 0]);
  } finally { await c.close(); }
}, CLI_MS);

onHost('starts the same worker anew after a stop before any answer, by a confirmed clear, the picture once in one message', async () => {
  const held = Promise.withResolvers<undefined>();
  const c = await session(words, { holds: (nth) => (nth === 1 ? held.promise : undefined) });
  try {
    await stopped(c, held, 1);
    const before = c.sessionId();
    const events = await c.send('fix the header'), [first] = c.asked, last = c.asked.at(-1);
    expect([resets(c.raw), pictures(last), userTurns(last), worker(last), pictureNotes(events), sentErrors(events)], c.shown()).toEqual([1, 1, 1, worker(first), [SENT], 0]);
    // The new conversation is the one named from then on: what resume, park and the terminal open.
    expect([c.sessionId() === lastResultSession(c.raw), c.sessionId() !== before, before !== ''], `${before} → ${c.sessionId()}\n${c.shown()}`).toEqual([true, true, true]);
  } finally { await c.close(); }
}, CLI_MS);

onHost('sends the words once more without the picture after a 400 the CLI cannot mend, and then says the error once', async () => {
  const c = await session(words, { refuses: () => 'messages: the request is not valid' });
  try {
    const events = await c.send('fix the header'), last = c.asked.at(-1);
    const statuses = c.raw.filter((r) => r.fields['type'] === 'result').map((r) => r.fields['api_error_status']);
    expect([statuses[0], resets(c.raw), pictures(c.asked[0]), pictures(last), userTurns(last), pictureNotes(events), sentErrors(events)], c.shown()).toEqual([400, 1, 1, 0, 1, [AGAIN], 1]);
    expect([c.sessionId() === lastResultSession(c.raw), c.sessionId() !== firstResultSession(c.raw)], `${String(firstResultSession(c.raw))} → ${c.sessionId()}\n${c.shown()}`).toEqual([true, true]);
  } finally { await c.close(); }
}, CLI_MS);
