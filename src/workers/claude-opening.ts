// **Pictures go only with the opening message of a fresh session, until the model has answered it once** (a resumed
// session holds them in its own saved conversation already, and names their paths in the text, as before).
//
// What counts, read off the CLI's messages, never off their words:
//  - answered: the first top-level `assistant` message with no `error`, or a `result` that succeeded. Once answered, the
//    session holds real work: a stop or a failure after it never clears it or sends a picture again.
//  - the CLI took a picture out: an `assistant` message with `error: 'invalid_request'` and `api_error: 'media_removed'`,
//    from the push until the next request after the first answer (a tool's result, or the result). The CLI removes an
//    image the service could not process, says so, and sends the rest again by itself, all before the first answer; in
//    that window every image in the request is the opening's own. Later the same mark may be about an image the agent
//    read itself.
//  - refused: the result that ends an unanswered opening has `api_error_status` 400, 413 or 422. The words go once more,
//    on a fresh session, without the pictures. Any other unanswered end (a stop, the network, a limit, a cause not known)
//    keeps the words and pictures for the next send, which starts the session anew, so no conversation holds a picture
//    twice.
// A fresh session is the CLI's own `/clear`, confirmed by its `conversation_reset` for that line.
import { randomUUID } from 'node:crypto';
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { z } from 'zod';
import { SESSION_ENDED } from '../core/fault.js';
import { tryCatch } from '../core/result.js';
import { metadata } from '../providers/claude-protocol.js';
import type { WorkerEvent } from './adapter.js';
import type { ReportContext } from './report.js';
import { fromMessage, readOn, sendOn, spendOf, type Session } from './claude-stream.js';
import { NO_PICTURES, type Pictures } from './pictures.js';

type Content = SDKUserMessage['message']['content'];
type Sending = Parameters<typeof sendOn>[0];
/** What the opening puts on the session's next message, and what reads each message the session gets. */
export type Tap = { content?: Content; watch?: (m: SDKMessage) => void };
/** Where a fresh session's opening message stands: its pictures read once, whether it was answered, and whether its
 *  pictures are spent (refused once, they never go again). */
export type Opening = { pictures?: Pictures; answered: boolean; spent: boolean; cleared: boolean; readonly tap: Tap; /** Its words, sent again on a new session. */ words?: string };
/** A session's opening: a resumed one was opened elsewhere, so its pictures, if any, stand in its conversation already. */
export const openingOf = (resume: string | undefined): Opening => ({ answered: resume !== undefined, spent: false, cleared: true, tap: {} });

/** The session's query and inbox through a tap: the next message pushed takes its blocks, once; every message read is seen. */
export const tapped = (tap: Tap, q: Session['q'], inbox: Session['inbox']): Pick<Session, 'q' | 'inbox'> => ({
  q: { next: async (...args) => { const read = await q.next(...args); if (read.done !== true) tap.watch?.(read.value); return read; }, ...(q.steer === undefined ? {} : { steer: q.steer.bind(q) }) },
  inbox: { push: (m) => { const content = tap.content; delete tap.content; inbox.push(content === undefined ? m : { ...m, message: { role: 'user', content } }); }, close: () => { inbox.close(); } },
});

const answers = (m: SDKMessage): boolean => (m.type === 'assistant' && m.parent_tool_use_id === null && m.error === undefined) || (m.type === 'result' && m.subtype === 'success' && !m.is_error);
/** The CLI's own word that it took media out of the request. */
const removedMedia = (m: SDKMessage): boolean => m.type === 'assistant' && m.error === 'invalid_request' && 'api_error' in m && m.api_error === 'media_removed';
/** What starts another request after an answer: a tool's result going back, or the turn's end. */
const nextRequest = (m: SDKMessage): boolean => m.type === 'user' || m.type === 'result';
/** The statuses of a request the service would not take as it was. */
const BAD_REQUEST = 400, TOO_LARGE = 413, UNPROCESSABLE = 422;
const REFUSED: ReadonlySet<number> = new Set([BAD_REQUEST, TOO_LARGE, UNPROCESSABLE]);
/** A result's HTTP status, where the request that ended it had one; the CLI puts it on an error's result too. */
const statusOf = (m: SDKMessage): number | null => z.object({ api_error_status: z.number().nullable().optional() }).safeParse(m).data?.api_error_status ?? null;

const said = (text: string): WorkerEvent => ({ type: 'unmodeled', kind: 'pictures', text });
const list = (shown: readonly string[]): string => shown.join(', ');

/** The message as blocks: each picture after its path, then the words, as the vendor's guide puts images first. */
const blocksOf = (p: Pictures, words: readonly string[]): Content => [
  ...p.pictures.flatMap((picture) => [{ type: 'text' as const, text: `Picture ${picture.shown}:` }, { type: 'image' as const, source: { type: 'base64' as const, media_type: picture.kind, data: picture.data } }]),
  ...words.map((text) => ({ type: 'text' as const, text })),
];

/** Whether a result answers the clear's line: by the line it names; one that names none, the next result after its reset. */
const answersLine = (m: SDKMessage, c: { readonly uuid: string; readonly reset: { readonly seen: boolean } }): boolean => {
  const named = metadata.safeParse(m).data;
  if (named?.user_message_uuid === undefined && named?.user_message_uuids === undefined) return c.reset.seen;
  return named.user_message_uuid === c.uuid || named.user_message_uuids?.includes(c.uuid) === true;
};
const ended: WorkerEvent = { type: 'error', message: 'worker session ended', fault: SESSION_ENDED };

/** A session started anew by the CLI's own `/clear`, read directly: no report is asked of it. It holds once the CLI's
 *  `conversation_reset` names this line and the result that answers the line is no error. Results read meanwhile, a
 *  stopped turn's included, are spend, each told once; their result sets the running totals the next turn is measured
 *  from (`claude-usage.ts`). Anything else ends the send with the session's end, and the next send clears again. */
async function* cleared(s: Sending, signal: AbortSignal | undefined): AsyncGenerator<WorkerEvent, boolean> {
  const uuid = randomUUID(), reset = { seen: false };
  s.inbox.push({ type: 'user', message: { role: 'user', content: '/clear' }, parent_tool_use_id: null, session_id: s.sessionId, uuid });
  for (;;) {
    const next = await tryCatch(() => readOn(s, signal));
    if (!next.ok || next.value.done === true) { yield next.ok ? ended : { type: 'error', message: next.error.message }; return false; }
    const held = yield* clearRead(s, next.value.value, { uuid, reset });
    if (held !== null) return held;
  }
}

/** One message read while a `/clear` is waited on: whether the clear held, or null while it is still to come. */
function* clearRead(s: Sending, m: SDKMessage, c: { readonly uuid: string; readonly reset: { seen: boolean } }): Generator<WorkerEvent, boolean | null> {
  if (m.type === 'conversation_reset' && m.user_message_uuid === c.uuid) c.reset.seen = true;
  if (m.type !== 'result') return null;
  yield* fromMessage(m, s).filter(spendOf);
  if (!answersLine(m, c)) return null;
  if (!c.reset.seen || m.is_error) { yield ended; return false; }
  // A new conversation: the next message names it (`named`), and resume, park and the terminal follow, as they read it live.
  s.sessionId = '';
  s.context = null;
  return true;
}

type Send = { readonly signal?: AbortSignal | undefined; readonly report?: ReportContext | undefined; readonly read: () => Promise<Pictures> };

/** The opening message's pictures, read once on its first send; each that goes as a file only is said then. */
async function* picturesOf(opening: Opening, read: () => Promise<Pictures>): AsyncGenerator<WorkerEvent, Pictures> {
  if (opening.pictures === undefined) {
    opening.pictures = await read();
    for (const f of opening.pictures.asFiles) yield said(`${f.shown} as a file only: ${f.why}`);
  }
  return opening.spent ? NO_PICTURES : opening.pictures;
}

/** What one send of the opening came to: whether it was answered, whether the window for the CLI's notice is open (from
 *  the push),
 *  whether the notice came, whether the row may be said and was, and the status of the result that ended it unanswered. */
type Seen = { answered: boolean; window: boolean; removed: boolean; ready: boolean; told: boolean; status: number | null };
/** Each message as the session reads it, before it is told: the opening's state is written here, where it is known, so
 *  a send its reader leaves early leaves it right. */
const watching = (seen: Seen, o: { readonly opening: Opening; readonly carried: boolean }) => (m: SDKMessage): void => {
  if (!seen.answered && answers(m)) { answeredBy(seen, o.opening, m); return; }
  if (seen.window) inWindow(seen, m);
  if (!seen.answered && m.type === 'result') seen.status = statusOf(m);
  if (o.carried && refusedBy(seen)) o.opening.spent = true;
};
/** A message inside the window: the CLI's notice, or the next request after the first answer, which closes it; then the
 *  row may be said. */
const inWindow = (seen: Seen, m: SDKMessage): void => {
  if (removedMedia(m)) seen.removed = true;
  else if (seen.answered && nextRequest(m)) [seen.window, seen.ready] = [false, true];
};
/** The first answer: the opening holds for good. An answer that is the result itself closes the window at once. */
const answeredBy = (seen: Seen, opening: Opening, m: SDKMessage): void => {
  [seen.answered, opening.answered, opening.cleared] = [true, true, true];
  if (m.type === 'result') [seen.window, seen.ready] = [false, true];
  delete opening.words;
};

/** Whether an unanswered opening ended on a request the service would not take as it was. */
const refusedBy = (seen: Seen): boolean => !seen.answered && seen.status !== null && REFUSED.has(seen.status);

/** Whether an event is told: a refusal's result, which the words go again after, is said as its spend alone. */
const tells = (seen: Seen, o: { readonly carried: boolean; readonly ev: WorkerEvent }): boolean => !(o.carried && refusedBy(seen)) || spendOf(o.ev);

/** One send of the opening message with its pictures, all it says passed on as it comes, and the row said as the window
 *  for the CLI's notice closes, before the events of what closed it. Until it is answered the session is not clean. */
async function* withPictures(s: Sending, opening: Opening, words: readonly string[], o: Send & { readonly pictures: Pictures }): AsyncGenerator<WorkerEvent, Seen> {
  const seen: Seen = { answered: false, window: true, removed: false, ready: false, told: false, status: null };
  const carried = o.pictures.pictures.length > 0, shown = list(o.pictures.pictures.map((p) => p.shown));
  opening.cleared = false;
  opening.tap.watch = watching(seen, { opening, carried });
  opening.tap.content = blocksOf(o.pictures, words);
  try {
    for await (const ev of sendOn(s, words.join('\n\n'), o.signal, o.report)) {
      if (carried && seen.ready && !seen.told) { seen.told = true; yield answeredWith(seen, shown); }
      if (tells(seen, { carried, ev })) yield ev;
    }
  } finally { delete opening.tap.watch; delete opening.tap.content; }
  // A stop inside the window: the row comes with the send's end.
  if (carried && seen.answered && !seen.told) { seen.told = true; yield answeredWith(seen, shown); }
  return seen;
}

/** A new session gets the opening words again, and this send's own after them where they differ. */
const wordsFor = (opening: Opening, input: string): readonly string[] => {
  const words = opening.words === undefined || opening.words === input ? [input] : [opening.words, input];
  opening.words ??= input;
  return words;
};

/** The row line of an answered opening that carried pictures. */
const answeredWith = (seen: Seen, shown: string): WorkerEvent =>
  said(seen.removed ? 'the service could not take a picture of this message; the agent has the paths' : `sent ${shown} as pictures`);

/** The opening message sent until it is answered: refused, once more on a new session without its pictures. */
async function* unanswered(s: Sending, opening: Opening, input: string, o: Send & { readonly pictures: Pictures }): AsyncGenerator<WorkerEvent> {
  const seen = yield* withPictures(s, opening, wordsFor(opening, input), o);
  if (!opening.spent || !refusedBy(seen)) return;
  yield said(`the service refused the first message; it went again without ${list(o.pictures.pictures.map((p) => p.shown))}`);
  yield* openingSend(s, opening, opening.words ?? input, o);
}

/** One send on a session whose opening message may carry pictures. */
export async function* openingSend(s: Sending, opening: Opening, input: string, o: Send): AsyncGenerator<WorkerEvent> {
  if (opening.answered) { yield* sendOn(s, input, o.signal, o.report); return; }
  if (!opening.cleared && !(yield* cleared(s, o.signal))) return;
  opening.cleared = true;
  const pictures = yield* picturesOf(opening, o.read);
  if (pictures.pictures.length === 0) {
    // Nothing to keep out of a conversation: the words go as any send's, once.
    opening.answered = true;
    yield* sendOn(s, opening.words === undefined || opening.words === input ? input : `${opening.words}\n\n${input}`, o.signal, o.report);
    delete opening.words;
    return;
  }
  yield* unanswered(s, opening, input, { ...o, pictures });
}
