// **Pictures go only with the opening message of a fresh session, until the model has answered it once** (a resumed
// session holds them in its own saved conversation already, and names their paths in the text, as before). A message the
// vendor's service refuses stays in the CLI's conversation, so every later turn of it would fail the same way: the
// session is started anew (`/clear`, the CLI's own) and the same opening message goes again as text, with the paths.
// Nothing said or done is lost by it, as nothing was answered. One refusal is final for the worker.
//
// What counts, read off the CLI's messages, never off their words:
//  - answered: the first top-level `assistant` message with no `error`, or a `result` that succeeded;
//  - refused: an `assistant` message whose `error` is `invalid_request`, before any answer, on a message with pictures.
// Init, status, hook and partial-stream messages are neither. A send that ended unanswered for any other reason (the
// network, a limit, a stop) leaves its message in the conversation too: the next send starts the session anew and is
// the opening one again, so no conversation ever holds the picture twice.
import type { SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import type { WorkerEvent } from './adapter.js';
import type { ReportContext } from './report.js';
import { sendOn, type Session } from './claude-stream.js';
import { NO_PICTURES, type Pictures } from './pictures.js';

type Content = SDKUserMessage['message']['content'];
type Sending = Parameters<typeof sendOn>[0];
/** What the opening puts on the session's next message, and what reads each message the session gets. */
export type Tap = { content?: Content; watch?: (m: SDKMessage) => void };
/** Where a fresh session's opening message stands: its pictures read once, and whether it was answered or refused. */
export type Opening = { pictures?: Pictures; answered: boolean; refused: boolean; cleared: boolean; readonly tap: Tap; /** Its words, sent again on a new session. */ words?: string };
/** A session's opening: a resumed one was opened elsewhere, so its pictures, if any, stand in its conversation already. */
export const openingOf = (resume: string | undefined): Opening => ({ answered: resume !== undefined, refused: false, cleared: true, tap: {} });

/** The session's query and inbox through a tap: the next message pushed takes its blocks, once; every message read is seen. */
export const tapped = (tap: Tap, q: Session['q'], inbox: Session['inbox']): Pick<Session, 'q' | 'inbox'> => ({
  q: { next: async (...args) => { const read = await q.next(...args); if (read.done !== true) tap.watch?.(read.value); return read; }, ...(q.steer === undefined ? {} : { steer: q.steer.bind(q) }) },
  inbox: { push: (m) => { const content = tap.content; delete tap.content; inbox.push(content === undefined ? m : { ...m, message: { role: 'user', content } }); }, close: () => { inbox.close(); } },
});

const answers = (m: SDKMessage): boolean => (m.type === 'assistant' && m.parent_tool_use_id === null && m.error === undefined) || (m.type === 'result' && m.subtype === 'success' && !m.is_error);
const refuses = (m: SDKMessage): boolean => m.type === 'assistant' && m.error === 'invalid_request';

const said = (text: string): WorkerEvent => ({ type: 'unmodeled', kind: 'pictures', text });
const list = (shown: readonly string[]): string => shown.join(', ');

/** The message as blocks: each picture after its path, then the words, as the vendor's guide puts images first. */
const blocksOf = (p: Pictures, words: readonly string[]): Content => [
  ...p.pictures.flatMap((picture) => [{ type: 'text' as const, text: `Picture ${picture.shown}:` }, { type: 'image' as const, source: { type: 'base64' as const, media_type: picture.kind, data: picture.data } }]),
  ...words.map((text) => ({ type: 'text' as const, text })),
];

/** A session started anew by the CLI's own `/clear`: the one before stays on disk, and this worker names the new one. Its
 *  result says the CLI's running totals as they now stand, which the next turn is measured from (`claude-usage.ts`); the
 *  context is the new session's, unknown until its first request. Its error ends the send: the opening never goes twice
 *  into one conversation. */
async function* cleared(s: Sending, signal: AbortSignal | undefined): AsyncGenerator<WorkerEvent, boolean> {
  for await (const ev of sendOn(s, '/clear', signal)) {
    if (ev.type === 'error') { yield ev; return false; }
    if (ev.type === 'usage') yield ev;
  }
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
  return opening.refused ? NO_PICTURES : opening.pictures;
}

/** One send of the opening message with its pictures, all it says passed on as it comes. The CLI's messages are read
 *  before they are told (`tapped`), so from a refusal on nothing more of the send is: not the refusal's words, its error
 *  or its result, which are no answer. Its usage still is. */
async function* withPictures(s: Sending, opening: Opening, words: readonly string[], o: Send & { readonly pictures: Pictures }): AsyncGenerator<WorkerEvent, { readonly answered: boolean; readonly refused: boolean }> {
  const seen = { answered: false, refused: false }, carried = o.pictures.pictures.length > 0;
  opening.tap.watch = (m) => { if (answers(m)) seen.answered = true; else if (!seen.answered && refuses(m)) seen.refused = true; };
  opening.tap.content = blocksOf(o.pictures, words);
  try {
    for await (const ev of sendOn(s, words.join('\n\n'), o.signal, o.report)) if (!(carried && seen.refused) || ev.type === 'usage') yield ev;
  } finally { delete opening.tap.watch; delete opening.tap.content; }
  return seen;
}

/** A new session gets the opening words again, and this send's own after them where they differ. */
const wordsFor = (opening: Opening, input: string): readonly string[] => {
  const words = opening.words === undefined || opening.words === input ? [input] : [opening.words, input];
  opening.words ??= input;
  return words;
};

/** The opening message sent until it is answered: on a refusal once more on a new session, without its pictures. */
async function* unanswered(s: Sending, opening: Opening, input: string, o: Send & { readonly pictures: Pictures }): AsyncGenerator<WorkerEvent> {
  const carried = o.pictures.pictures.length > 0, shown = list(o.pictures.pictures.map((p) => p.shown));
  const sent = yield* withPictures(s, opening, wordsFor(opening, input), o);
  opening.answered = sent.answered;
  opening.cleared = sent.answered;
  // Answered, the words are in the conversation for good: no new session needs them again.
  if (sent.answered) delete opening.words;
  if (sent.answered && carried) yield said(`handed over ${shown} as pictures`);
  if (sent.answered || !(sent.refused && carried)) return;
  // Refused: the same message again on a new session, as text; an error of that send ends it as any other does.
  opening.refused = true;
  yield said(`the service refused the first message; it went again without ${shown}`);
  yield* openingSend(s, opening, opening.words ?? input, o);
}

/** One send on a session whose opening message may carry pictures. */
export async function* openingSend(s: Sending, opening: Opening, input: string, o: Send): AsyncGenerator<WorkerEvent> {
  if (opening.answered) { yield* sendOn(s, input, o.signal, o.report); return; }
  if (!opening.cleared && !(yield* cleared(s, o.signal))) return;
  opening.cleared = true;
  const pictures = yield* picturesOf(opening, o.read);
  if (pictures.pictures.length === 0 && opening.words === undefined) { opening.answered = true; yield* sendOn(s, input, o.signal, o.report); return; }
  yield* unanswered(s, opening, input, { ...o, pictures });
}
