import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { openingOf, openingSend, tapped, type Opening } from './claude-opening.js';
import { NO_PICTURES, type Pictures } from './pictures.js';
import { HEADLESS_TURN, SESSION_ID } from './transcripts/headless-turn.js';
import { drained } from './stream-fixture.js';
import { pictureNotes, sentErrors } from './picture-fixture.js';
import { claudeSdkMessage } from '../providers/claude-messages.js';

const RESULT = HEADLESS_TURN.find((m) => m.type === 'result');
const ASSISTANT = HEADLESS_TURN.find((m) => m.type === 'assistant' && m.parent_tool_use_id === null);
if (RESULT?.type !== 'result' || RESULT.subtype !== 'success' || ASSISTANT?.type !== 'assistant') throw new Error('the recorded turn has no answer');
const OK = RESULT, SAID = ASSISTANT;

const answered = (uuid: string): readonly SDKMessage[] => [{ ...SAID, uuid: randomUUID() }, { ...OK, uuid: randomUUID(), user_message_uuid: uuid }];
/** A failed result that ends the send unanswered, with the HTTP status of the request that failed (null: none came). */
const failed = (status: number | null) => (uuid: string): readonly SDKMessage[] => [{ ...OK, uuid: randomUUID(), user_message_uuid: uuid, is_error: true, api_error_status: status, result: 'API Error' }];
/** The service's refusal of the message as it was: a 400. */
const refused = failed(400);
/** The CLI's word that it took an image out of the request, which it says before it sends the rest again; and the same
 *  error with no such mark. */
const removedNotice = (): SDKMessage => claudeSdkMessage({ ...SAID, uuid: randomUUID(), error: 'invalid_request', api_error: 'media_removed' });
const bareInvalid = (): SDKMessage => ({ ...SAID, uuid: randomUUID(), error: 'invalid_request' });
/** A tool's result going back to the model, which starts the next request. */
const toolResult = (): SDKMessage => ({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'toolu_1', content: 'ok' }] }, parent_tool_use_id: null, session_id: SESSION_ID, uuid: randomUUID() });
/** A send that ended with no answer: the stream ends, as a lost network or a cut process ends it. */
const cut = (): readonly SDKMessage[] => [];
/** The model thinking before it answers: its thinking block opening and closing, as the CLI streams them. */
const thought = (): readonly SDKMessage[] => [
  claudeSdkMessage({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'thinking', thinking: '', signature: '' } }, parent_tool_use_id: null, uuid: randomUUID(), session_id: SESSION_ID }),
  claudeSdkMessage({ type: 'stream_event', event: { type: 'content_block_stop', index: 0 }, parent_tool_use_id: null, uuid: randomUUID(), session_id: SESSION_ID }),
];
/** `/clear` as the CLI answers it: its reset naming the line, then the line's result. */
const cleared = (uuid: string): readonly SDKMessage[] => [
  { type: 'conversation_reset', new_conversation_id: randomUUID(), uuid: randomUUID(), session_id: SESSION_ID, trigger: 'clear', user_message_uuid: uuid },
  { ...OK, uuid: randomUUID(), user_message_uuid: uuid },
];
/** A `/clear` whose reset never comes. */
const unconfirmed = (uuid: string): readonly SDKMessage[] => [{ ...OK, uuid: randomUUID(), user_message_uuid: uuid }];

const picture = (shown: string): Pictures['pictures'][number] => ({ shown, kind: 'image/png', data: Buffer.from(shown).toString('base64') });
const withPictures = (...shown: readonly string[]): Pictures => ({ pictures: shown.map(picture), asFiles: [] });

/** A Claude session through the opening's tap: each message pushed is kept whole, and answered by the next of `replies`. */
const sessionOf = (replies: readonly ((uuid: string) => readonly SDKMessage[])[], opening: Opening) => {
  const buffered: SDKMessage[] = [];
  const pushed: SDKUserMessage['message']['content'][] = [];
  const q = { next: (): Promise<IteratorResult<SDKMessage, void>> => Promise.resolve(buffered.length === 0 ? { done: true, value: undefined } : { done: false, value: buffered.shift() ?? OK }) };
  const inbox = {
    push: (m: SDKUserMessage): void => { buffered.push(...(replies[pushed.length]?.(m.uuid ?? '') ?? [])); pushed.push(m.message.content); },
    close: (): void => undefined,
  };
  return { pushed, s: { costSoFar: 0, sessionId: SESSION_ID, context: null, ...tapped(opening.tap, q, inbox) } };
};

/** A fresh session whose opening carries one picture, answered in turn by `replies`. */
const onePicture = (replies: Parameters<typeof sessionOf>[0]) => {
  const opening = openingOf(undefined);
  return { opening, ...sessionOf(replies, opening), read: (): Promise<Pictures> => Promise.resolve(withPictures('Files/a.png')) };
};
/** Two sends on a fresh session whose opening carries one picture: what the first said, and every message pushed. */
const twoSends = async (replies: Parameters<typeof sessionOf>[0], second = 'and the footer') => {
  const { opening, s, pushed, read } = onePicture(replies);
  const first = await drained(openingSend(s, opening, 'fix the header', { read }));
  await drained(openingSend(s, opening, second, { read }));
  return { first, pushed: pushed.map(shape) };
};
/** What a pushed message carried: its pictures' labels and its words, or the plain text it went as. */
const shape = (content: SDKUserMessage['message']['content']): readonly string[] =>
  typeof content === 'string' ? [content] : content.map((b) => (b.type === 'image' ? 'image' : b.type === 'text' ? b.text : b.type));

describe('pictures go with the opening message of a fresh session until it is answered', () => {
  it.each([
    ['one picture', ['Files/a.png']],
    ['four pictures', ['Files/a.png', 'Files/b.png', 'Files/c.png', 'Files/d.png']],
  ])('sends %s before the words, each after its path, and none the second time', async (_, shown) => {
    const opening = openingOf(undefined), read = vi.fn(() => Promise.resolve(withPictures(...shown)));
    const { s, pushed } = sessionOf([answered, answered], opening);
    const first = await drained(openingSend(s, opening, 'fix the header', { read }));
    await drained(openingSend(s, opening, 'and the footer', { read }));
    expect(pushed.map(shape)).toEqual([[...shown.flatMap((path) => [`Picture ${path}:`, 'image']), 'fix the header'], ['and the footer']]);
    expect([read.mock.calls.length, pictureNotes(first), sentErrors(first)]).toEqual([1, [`sent ${shown.join(', ')} as pictures`], 0]);
  });

  it('passes on what comes before the answer as it comes, holding nothing back', async () => {
    const { opening, s, read } = onePicture([(uuid) => [...thought(), ...answered(uuid)]]);
    const seen: string[] = [];
    for await (const e of openingSend(s, opening, 'fix the header', { read })) seen.push(e.type);
    expect(seen.slice(0, 2)).toEqual(['thinking', 'thinking']);
    // The recorded answer is a whole message, which says no text of its own: its result's spend comes after the thinking.
    expect(seen.lastIndexOf('thinking')).toBeLessThan(seen.indexOf('usage'));
  });

  it('sends a message with no pictures as plain text, as before', async () => {
    const opening = openingOf(undefined);
    const { s, pushed } = sessionOf([answered], opening);
    const events = await drained(openingSend(s, opening, 'fix the header', { read: () => Promise.resolve(NO_PICTURES) }));
    expect([pushed, pictureNotes(events)]).toEqual([['fix the header'], []]);
  });

  it('shows a resumed session no pictures and reads none', async () => {
    const opening = openingOf('kept-session'), read = vi.fn(() => Promise.resolve(withPictures('Files/a.png')));
    const { s, pushed } = sessionOf([answered], opening);
    await drained(openingSend(s, opening, 'carry on', { read }));
    expect([pushed, read.mock.calls.length]).toEqual([['carry on'], 0]);
  });

  it('starts anew after a send that ended unanswered, the opening words and pictures again before the new words', async () => {
    const { opening, s, pushed, read } = onePicture([cut, cleared, answered]);
    const first = await drained(openingSend(s, opening, 'fix the header', { read }));
    const again = await drained(openingSend(s, opening, 'where were you?', { read }));
    expect(pushed.map(shape)).toEqual([['Picture Files/a.png:', 'image', 'fix the header'], ['/clear'], ['Picture Files/a.png:', 'image', 'fix the header', 'where were you?']]);
    expect([sentErrors(first), pictureNotes(first), sentErrors(again), pictureNotes(again)]).toEqual([1, [], 0, ['sent Files/a.png as pictures']]);
  });

  it('keeps the pictures for the next send after a stop before any answer', async () => {
    const stop = new AbortController();
    stop.abort();
    const { opening, s, pushed, read } = onePicture([cut, cleared, answered]);
    await drained(openingSend(s, opening, 'fix the header', { read, signal: stop.signal }));
    await drained(openingSend(s, opening, 'fix the header', { read }));
    expect(pushed.map(shape).at(-1)).toEqual(['Picture Files/a.png:', 'image', 'fix the header']);
  });

  it('sends the same words again on a new session without the pictures once the service refuses them, and says so', async () => {
    const { first: events, pushed } = await twoSends([refused, cleared, answered, answered]);
    expect(pushed).toEqual([['Picture Files/a.png:', 'image', 'fix the header'], ['/clear'], ['fix the header'], ['and the footer']]);
    expect([sentErrors(events), events.some((e) => e.type === 'usage'), pictureNotes(events)]).toEqual([0, true, ['the service refused the first message; it went again without Files/a.png']]);
  });

  it('ends the send with the error where the words alone are refused too', async () => {
    const { opening, s, pushed, read } = onePicture([refused, cleared, refused]);
    const events = await drained(openingSend(s, opening, 'fix the header', { read }));
    expect([pushed.length, sentErrors(events)]).toEqual([3, 1]);
  });

  it.each([['no status', null], ['a limit', 429], ['a server fault', 500]])('keeps words and pictures for a fresh session after an unanswered end with %s', async (_, status) => {
    const { first, pushed } = await twoSends([failed(status), cleared, answered], 'fix the header');
    expect([pushed, pictureNotes(first)]).toEqual([[['Picture Files/a.png:', 'image', 'fix the header'], ['/clear'], ['Picture Files/a.png:', 'image', 'fix the header']], []]);
  });

  it('keeps an opening answered once it was answered, though its turn then stopped: no clear, no picture again', async () => {
    const { pushed } = await twoSends([() => [{ ...SAID, uuid: randomUUID() }], answered]);
    expect(pushed).toEqual([['Picture Files/a.png:', 'image', 'fix the header'], ['and the footer']]);
  });

  it.each([
    ['before the first answer, as the CLI says it', (uuid: string) => [removedNotice(), { ...SAID, uuid: randomUUID() }, toolResult(), ...answered(uuid)], 'the service could not take a picture of this message; the agent has the paths'],
    ['not after the tool result went back', (uuid: string) => [{ ...SAID, uuid: randomUUID() }, toolResult(), removedNotice(), ...answered(uuid)], 'sent Files/a.png as pictures'],
    ['not without its media_removed mark', (uuid: string) => [bareInvalid(), { ...SAID, uuid: randomUUID() }, toolResult(), ...answered(uuid)], 'sent Files/a.png as pictures'],
  ])('reads the CLI’s word that it took a picture out %s, and sends nothing again', async (_, reply, note) => {
    const { first: events, pushed } = await twoSends([reply, answered]);
    expect([pushed.length, pictureNotes(events)]).toEqual([2, [note]]);
  });

  it.each([
    ['after the first answer', 'usage', [['Picture Files/a.png:', 'image', 'fix the header'], ['and the footer']]],
    ['before any answer', 'thinking', [['Picture Files/a.png:', 'image', 'fix the header'], ['/clear'], ['Picture Files/a.png:', 'image', 'fix the header', 'and the footer']]],
  ])('keeps the opening right where its reader leaves the send %s', async (_, leaveOn, expected) => {
    const { opening, s, pushed, read } = onePicture([(uuid) => [...thought(), ...answered(uuid)], cleared, answered]);
    for await (const e of openingSend(s, opening, 'fix the header', { read })) if (e.type === leaveOn) break;
    await drained(openingSend(s, opening, 'and the footer', { read }));
    expect(pushed.map(shape)).toEqual(expected);
  });

  it('says the pictures were sent as the window closes, before the first tool result’s event', async () => {
    const { opening, s, read } = onePicture([(uuid) => [{ ...SAID, uuid: randomUUID() }, toolResult(), ...answered(uuid)]]);
    const seen: string[] = [];
    for await (const e of openingSend(s, opening, 'fix the header', { read })) seen.push(e.type === 'unmodeled' && e.kind === 'pictures' ? `row: ${e.text}` : e.type);
    expect(seen.indexOf('row: sent Files/a.png as pictures')).toBeGreaterThanOrEqual(0);
    expect(seen.indexOf('row: sent Files/a.png as pictures')).toBeLessThan(seen.indexOf('result'));
  });

  it('ends a send whose clear is not confirmed with the session’s end, and clears again on the next', async () => {
    const { opening, s, pushed, read } = onePicture([cut, unconfirmed, cleared, answered]);
    await drained(openingSend(s, opening, 'fix the header', { read }));
    const stuck = await drained(openingSend(s, opening, 'fix the header', { read }));
    const again = await drained(openingSend(s, opening, 'fix the header', { read }));
    expect([sentErrors(stuck), pushed.map(shape).slice(1), sentErrors(again)]).toEqual([1, [['/clear'], ['/clear'], ['Picture Files/a.png:', 'image', 'fix the header']], 0]);
  });

  it('says each picture that goes as a file only, once', async () => {
    const opening = openingOf(undefined);
    const { s } = sessionOf([answered, answered], opening);
    const read = (): Promise<Pictures> => Promise.resolve({ pictures: [], asFiles: [{ shown: 'Files/big.png', why: 'over 4.5 MB' }] });
    const first = await drained(openingSend(s, opening, 'fix the header', { read }));
    const second = await drained(openingSend(s, opening, 'and the footer', { read }));
    expect([pictureNotes(first), pictureNotes(second)]).toEqual([['Files/big.png as a file only: over 4.5 MB'], []]);
  });
});
