// Who may drive the daemon from Telegram (security pass 2026-09-25). With no TELEGRAM_CHAT_ID the relay took "the
// first chat seen" — in practice every chat, and the last one to write got the replies. A bot's username is public
// (Telegram's search lists it), so a stranger's `!cat ~/.ssh/id_ed25519` ran on the owner's machine and its output
// went back to them. Now a chat drives only if it is TELEGRAM_CHAT_ID's, or the first to send the code printed in the
// terminal that started the relay — a thing only the person at that terminal has.
//
// And a button pressed there, answered (row 41): the half of the relay that runs nothing on load, so a test drives it
// over a Telegram of its own (`telegram.ts` runs its relay the moment it is imported). And Telegram not answering,
// lived through (row 41): one Bot API fetch that failed ended the relay — Bun ends the process on a rejection nobody
// catches (`bun -e "void Promise.reject(new Error('x'))"` exits 1 on 1.4.2) — and a poll Telegram refused, a revoked
// token's 401, was made again at once and for ever: 22 polls in five seconds, measured. Every call goes out through
// `telegramOf` now, made until Telegram answers it, and the updates loop outlives any outage.
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { answerLabel } from '../core/card-words.js';
import { fit, partsOf } from '../core/fit.js';
import { err, mapErr, ok, tryCatch, type Result } from '../core/result.js';
import { secretsHidden } from '../providers/keys.js';
import { BEGINS, SENT_PICTURE_CHARS, starts } from '../harness/sent-pictures.js';
import type { Image } from '../providers/types.js';
import type { Client } from '../ui/client.js';
import { inboundAnswer, sendAnswer, type Outbound } from './outbound.js';

/** What one update from a chat gets: a turn, the pairing it just made, or nothing. */
type Seat = 'drive' | 'paired' | 'ignore';

/** A door's gate: who spoke, and what they said. */
export type Gate<T> = (from: T, text: string | undefined) => Seat;

/** Eight hex digits: nobody guesses them one message at a time. */
const CODE_BYTES = 4;
export const pairingCode = (): string => randomBytes(CODE_BYTES).toString('hex');

/** The chat that may drive: `allowed`, or the first to send `code`; every other chat is ignored. A Telegram chat's
 *  id is a number, a Slack user's a string (`slack.ts`): one gate for both doors. */
export const chatGate = <T>(allowed: T | null, code: string): Gate<T> => {
  let chat = allowed;
  return (from, text) => {
    if (chat === null && text?.trim() === code) {
      chat = from;
      return 'paired';
    }
    return chat !== null && from === chat ? 'drive' : 'ignore';
  };
};

/** One Bot API method, as this bot: Telegram's answer read as JSON — or, where none came, why. Never thrown. */
export type Bot = (method: string, body: Readonly<Record<string, unknown>>, signal?: AbortSignal) => Promise<Result<unknown, string>>;

/** The Bot API over `dial` — the runtime's own fetch, or a test's. The token rides in the address, so it is cut out of
 *  whatever a failed fetch says before that is said anywhere. */
export const botOf = (dial: typeof fetch, token: string): Bot => async (method, body, signal) => {
  const got = await tryCatch(async (): Promise<unknown> => (await dial(`https://api.telegram.org/bot${token}/${method}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal === undefined ? {} : { signal }) })).json());
  return mapErr(got, (e) => `Telegram did not answer ${method}: ${e.message.replaceAll(token, '<token>')}`);
};

/** How long Telegram may hold one poll open before it answers with nothing. */
const POLL_TIMEOUT_S = 30;
/** The Bot API's cap on a message: `sendMessage` takes a `text` of "1-4096 characters". Longer words go out as
 *  several messages, nothing left out. */
const MAX_TEXT = 4096;

/** A file Telegram holds: its id, and its bytes' count where Telegram says one. */
const heldFile = z.object({ file_id: z.string(), file_size: z.number().optional() });
const messageSchema = z.object({
  chat: z.object({ id: z.number() }), text: z.string().optional(), caption: z.string().optional(),
  /** One photo in the sizes Telegram made of it, smallest first. */
  photo: z.array(heldFile).optional(),
  document: heldFile.optional(),
});
export type Message = z.infer<typeof messageSchema>;
const updateSchema = z.object({
  update_id: z.number(),
  message: messageSchema.optional(),
  callback_query: z.object({ id: z.string(), data: z.string().optional(), message: z.object({ chat: z.object({ id: z.number() }) }).optional() }).optional(),
});
export type Update = z.infer<typeof updateSchema>;
const updates = z.object({ ok: z.literal(true), result: z.array(updateSchema) });
const refusal = z.object({ ok: z.literal(false), error_code: z.number().optional(), description: z.string().default('no reason given') });

/** Telegram's own words for a call it refused (`ok: false`), or null for one it took. */
const refusalOf = (answer: unknown): string | null => {
  const r = refusal.safeParse(answer);
  return r.success ? `${r.data.error_code === undefined ? '' : `${String(r.data.error_code)} `}${r.data.description}` : null;
};

/** A poll's answer as the updates in it — or why there are none to read: no answer, or Telegram's refusal. */
const updatesIn = (got: Result<unknown, string>): Result<readonly Update[], string> => {
  if (!got.ok) return got;
  const read = updates.safeParse(got.value);
  return read.success ? ok(read.data.result) : err(`Telegram refused getUpdates: ${refusalOf(got.value) ?? 'an answer this relay cannot read'}`);
};

/** The messages for the chat, in order: its words, in as many messages as Telegram's cap makes of them, and under the
 *  last a card's answers as buttons that carry `<questionId>|<answer>` back (`outbound.ts inboundAnswer`) — none on a
 *  card with nothing to press (`outbound.ts card`). */
export const messagesTo = (chatId: number, out: Outbound): readonly Readonly<Record<string, unknown>>[] => {
  const buttons = out.options && out.questionId !== undefined ? { reply_markup: { inline_keyboard: [out.options.map((o) => ({ text: answerLabel(o), callback_data: `${out.questionId ?? ''}|${o}` }))] } } : {};
  return partsOf(secretsHidden(out.text), MAX_TEXT).map((text, i, all) => ({ chat_id: chatId, text, ...(i === all.length - 1 ? buttons : {}) }));
};

/** How long the relay waits before it tries Telegram again: a second after a first failure, twice the last wait after
 *  each failure in a row, and never more than a minute — a blip costs a second, an outage one try a minute. */
const RETRY_FIRST_MS = 1000;
const RETRY_MOST_MS = 60_000;
const DOUBLE = 2;
export const waitAfter = (failures: number): number => Math.min(RETRY_FIRST_MS * DOUBLE ** failures, RETRY_MOST_MS);

/** Where the relay says what went wrong, and how it waits: the runtime's own, or a test's that never sleeps. */
export type Patience = { readonly log: (line: string) => void; readonly sleep: (ms: number) => Promise<void> };

/** One Bot API call, sent the relay's way: done once Telegram has answered it. Never thrown. */
export type Post = (method: string, body: Readonly<Record<string, unknown>>) => Promise<void>;

/** Telegram as the relay reaches it (row 41): every call made until Telegram answers it, a wait twice the last after
 *  each failure; an outage said once when it starts and once when it ends — one for the relay, so a poll and a message
 *  that fail together are one outage. `post` sends one call after another in the order they were made: a card raised
 *  during a blip reaches the chat after it, and after the line said before it. Telegram's own refusal is an answer,
 *  said in the log and never sent again: it would only be refused again. `poll` is the updates loop: one long poll
 *  after another for as long as the relay runs — one with no answer, or one Telegram refused, waited out and made
 *  again, never at once and never the loop's end. */
export const telegramOf = (bot: Bot, p: Patience): { readonly post: Post; readonly poll: (take: (u: Update) => void) => Promise<never> } => {
  let down = false;
  const untilTaken = async <T>(call: () => Promise<Result<T, string>>): Promise<T> => {
    for (let failures = 0; ; failures += 1) {
      const got = await call();
      if (got.ok) {
        if (down) p.log('telegram relay: Telegram answers again');
        down = false;
        return got.value;
      }
      if (!down) p.log(`telegram relay: ${got.error} — trying again, each wait longer than the last`);
      down = true;
      await p.sleep(waitAfter(failures));
    }
  };
  let last: Promise<void> = Promise.resolve();
  const post: Post = (method, body) => {
    last = last.then(async () => {
      const refused = refusalOf(await untilTaken(() => bot(method, body)));
      if (refused !== null) p.log(`telegram relay: Telegram refused ${method}: ${refused}`);
    });
    return last;
  };
  const poll = async (take: (u: Update) => void): Promise<never> => {
    for (let offset = 0; ; ) {
      const body = { offset, timeout: POLL_TIMEOUT_S };
      for (const u of await untilTaken(async () => updatesIn(await bot('getUpdates', body)))) {
        offset = u.update_id + 1;
        take(u);
      }
    }
  };
  return { post, poll };
};

/** The Bot API's cap on a press's notice: `answerCallbackQuery` takes a `text` of "0-200 characters". The notice is
 *  the start of a sentence the chat has whole (`answerPress` says it there first). */
const NOTICE_CHARS = 200;

/** A press of a card's button: Telegram's id for it, and the `<questionId>|<answer>` it carries (`outbound.ts`). */
type Press = { readonly id: string; readonly data?: string | undefined };

/** **Every press is answered, once** (row 41). Telegram draws a spinner on a pressed button until the bot calls
 *  `answerCallbackQuery` for it — "necessary … even if no notification to the user is needed" (Bot API) — and the relay
 *  never did, so every press left its button spinning. A card's answer goes to the daemon only from the chat the gate
 *  seats (`call`; null for any other): taken, the press is answered with no words; refused, with the daemon's own
 *  sentence (`outbound.ts sendAnswer`) as the notice at the top of the chat, and said in the chat too, where it stays.
 *  The notice goes out the relay's way (`telegramOf post`), after the words said before it, and is made again where
 *  Telegram did not answer — never thrown. */
export const answerPress = async (o: { readonly post: Post; readonly press: Press; readonly call: Client['call'] | null; readonly say: (text: string) => void }): Promise<void> => {
  const answer = inboundAnswer(o.press.data);
  const refused = answer === null || o.call === null ? null : await sendAnswer(o.call, { ...answer, door: 'remote', via: 'telegram' });
  if (refused !== null) o.say(refused);
  await o.post('answerCallbackQuery', { callback_query_id: o.press.id, ...(refused === null ? {} : { text: fit(refused, NOTICE_CHARS).text }) });
};

/** Base64 writes three bytes as four characters. */
const BASE64_BYTES = 3, BASE64_CHARS = 4;
/** The most bytes a picture may have to ride a line. */
const PICTURE_BYTES = Math.floor(SENT_PICTURE_CHARS / BASE64_CHARS) * BASE64_BYTES;
/** How long one picture may take to fetch: the lines sent after it wait for it. */
const PICTURE_MS = 30_000;
const located = z.object({ ok: z.literal(true), result: z.object({ file_path: z.string() }) });
const TOO_LARGE = 'it is too large. Send it as a photo rather than a file, and Telegram makes it smaller';

/** Where a door fetches a picture from: the Bot API for its place, and `dial` for its bytes. */
type Files = { readonly dial: typeof fetch; readonly token: string };

/** The bytes of a file Telegram holds, as the picture they are; or why there is none to send. */
const pictureOf = async (f: Files, fileId: string): Promise<Result<Image, string>> => {
  const signal = AbortSignal.timeout(PICTURE_MS);
  const at = await botOf(f.dial, f.token)('getFile', { file_id: fileId }, signal);
  if (!at.ok) return at;
  const place = located.safeParse(at.value);
  if (!place.success) return err(`Telegram refused getFile: ${refusalOf(at.value) ?? 'an answer Briefy cannot read'}`);
  const got = await tryCatch(async () => {
    const res = await f.dial(`https://api.telegram.org/file/bot${f.token}/${place.data.result.file_path}`, { signal });
    return res.ok ? Buffer.from(await res.arrayBuffer()) : res.status;
  });
  if (!got.ok) return err(`Telegram did not send it: ${got.error.message.replaceAll(f.token, '<token>')}`);
  if (typeof got.value === 'number') return err(`Telegram did not send it: ${String(got.value)}`);
  const bytes = got.value;
  if (bytes.length > PICTURE_BYTES) return err(TOO_LARGE);
  const mediaType = (['image/jpeg', 'image/png'] as const).find((t) => starts(bytes, BEGINS[t]));
  return mediaType === undefined ? err('only JPEG and PNG pictures can be sent from here') : ok({ mediaType, data: bytes.toString('base64') });
};

const fits = (f: { readonly file_size?: number | undefined }): boolean => (f.file_size ?? 0) <= PICTURE_BYTES;

/** The picture a message carries, the largest of its sizes that fits a line; null for a message with neither a photo nor
 *  a file. */
const carried = (f: Files, m: Message): Promise<Result<Image, string>> | null => {
  const sizes = m.photo ?? (m.document === undefined ? [] : [m.document]);
  if (sizes.length === 0) return null;
  const file = sizes.findLast(fits);
  return file === undefined ? Promise.resolve(err(TOO_LARGE)) : pictureOf(f, file.file_id);
};

/** The line a picture sent with no words rides on: a turn has to say something. */
const NO_WORDS = 'Photo:';

/** **What the seated chat sends, as lines, in the order it was sent**: words as they are, and a photo or a picture file
 *  with its caption. What cannot be sent on is said back, never dropped, and its caption is not sent without it: words
 *  about a picture nobody can see would be answered with a guess. */
export const hearing = (o: Files & { readonly line: (text: string, images: readonly Image[]) => void; readonly say: (text: string) => void }): ((m: Message) => Promise<void>) => {
  let last: Promise<void> = Promise.resolve();
  const hear = async (m: Message): Promise<void> => {
    const picture = await carried(o, m);
    if (picture === null) {
      if (m.text === undefined) o.say('Briefy did not get that: only words and pictures can be sent from here.');
      else o.line(m.text, []);
    } else if (picture.ok) o.line(m.caption ?? NO_WORDS, [picture.value]);
    else o.say(`Briefy did not get that file: ${picture.error}.`);
  };
  return (m) => {
    last = last.then(() => hear(m));
    return last;
  };
};
