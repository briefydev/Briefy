// Security pass 2026-09-25: with no TELEGRAM_CHAT_ID the relay took every chat. A bot's username is public — Telegram's
// search lists it — so a stranger's `!cat ~/.ssh/id_ed25519` ran on the owner's machine and the output went back to them.
import { describe, expect, it } from 'vitest';
import { err, ok, type Result } from '../core/result.js';
import type { Client } from '../ui/client.js';
import { card, inboundAnswer } from './outbound.js';
import { answerPress, botOf, chatGate, hearing, messagesTo, telegramOf, type Patience } from './telegram-door.js';
import { z } from 'zod';

describe('the Telegram door', () => {
  it('with no TELEGRAM_CHAT_ID, drives only the chat that sent the code printed in the terminal; with it, that chat alone', () => {
    const paired = chatGate<number>(null, 'c0de');
    expect(paired(666, '!cat ~/.ssh/id_ed25519')).toBe('ignore');
    expect(paired(666, undefined)).toBe('ignore');
    expect(paired(42, ' c0de ')).toBe('paired');
    for (const admit of [paired, chatGate(42, 'c0de')]) {
      expect(admit(42, 'what is running')).toBe('drive');
      expect(admit(666, 'c0de')).toBe('ignore');
    }
  });

  // Row 41: a card answered in words, and a password, went out with y and n buttons — a tap answered either "y".
  it('draws a card\'s answers as buttons that carry the card back, and a card with nothing to press with none', () => {
    expect(messagesTo(42, card({ questionId: 'q3', text: 'git push?', options: ['allow', 'deny'] }))).toEqual([{ chat_id: 42, text: 'git push?', reply_markup: { inline_keyboard: [[{ text: 'allow', callback_data: 'q3|allow' }, { text: 'deny', callback_data: 'q3|deny' }]] } }]);
    for (const secret of [{}, { secret: true as const }]) expect(messagesTo(42, card({ questionId: 'q4', text: 'which?', options: [], ...secret })).at(0)).not.toHaveProperty('reply_markup');
  });

  it('reads Yes and No on a card answered with a letter, whose press still sends the letter', () => {
    expect(messagesTo(42, card({ questionId: 'q5', text: 'Carry on?', options: ['y', 'n'] })).at(-1)?.['reply_markup']).toEqual({ inline_keyboard: [[{ text: 'Yes', callback_data: 'q5|y' }, { text: 'No', callback_data: 'q5|n' }]] });
    expect(inboundAnswer('q5|y')).toEqual({ questionId: 'q5', answer: 'y' });
  });

  it('hides a secret in the words, one that would run over two messages too', () => {
    const token = `ghp_${'a'.repeat(36)}`, sent = messagesTo(42, { text: `${'x'.repeat(4080)} ${token} end` });
    expect(sent.map((m) => String(m['text'])).join('')).toBe(`${'x'.repeat(4080)} [secret hidden] end`);
  });

  // Telegram takes 4096 characters a message: a longer card lost its end, and its last lines are where it asks.
  it('sends words longer than one message as several, nothing left out, the buttons under the last', () => {
    const text = `${'😀'.repeat(2047)}é\n${'a line of the plan\n'.repeat(300)}allow the push?`;
    const sent = messagesTo(42, card({ questionId: 'q5', text, options: ['allow', 'deny'] }));
    const texts = sent.map((m) => String(m['text']));
    expect(sent.length).toBeGreaterThan(1);
    expect(texts.join('')).toBe(text);
    expect(texts.every((t) => t.length <= 4096 && t.isWellFormed())).toBe(true);
    expect(sent.map((m) => 'reply_markup' in m)).toEqual([...sent.slice(1).map(() => false), true]);
  });
});

/** The ways a fetch to Telegram ends, by script: an answer, or a throw as a network that went away throws one. */
type Said = { readonly json: unknown } | 'down' | 'hang';
const BLIP = 'The socket connection was closed unexpectedly';

/** Telegram, by script: each call takes the next of `script` — its last stands for every call after — and every call
 *  is kept, by method and body. A test's own patience: the waits asked for, kept and never slept. */
const telegram = (...script: readonly Said[]): { readonly dial: typeof fetch; readonly sent: { readonly method: string; readonly body: unknown }[]; readonly waits: number[]; readonly logged: string[]; readonly patience: Patience } => {
  const sent: { method: string; body: unknown }[] = [];
  const waits: number[] = [];
  const logged: string[] = [];
  const dial: typeof fetch = (url, init) => {
    const said = script[Math.min(sent.length, script.length - 1)] ?? 'hang';
    sent.push({ method: (typeof url === 'string' ? url : '').split('/').at(-1) ?? '', body: JSON.parse(typeof init?.body === 'string' ? init.body : '{}') });
    if (said === 'hang') return new Promise(() => undefined);
    return said === 'down' ? Promise.reject(new TypeError(BLIP)) : Promise.resolve(Response.json(said.json));
  };
  return { dial, sent, waits, logged, patience: { log: (line) => { logged.push(line); }, sleep: (ms) => { waits.push(ms); return Promise.resolve(); } } };
};
const TAKEN = { json: { ok: true, result: true } };
const UPDATE = { json: { ok: true, result: [{ update_id: 7, message: { chat: { id: 42 }, text: 'what is running' } }] } };
/** Until `ok` holds — a few turns of the loop, never a clock. */
const settled = async (ok: () => boolean): Promise<void> => {
  for (let i = 0; i < 100 && !ok(); i += 1) await new Promise((r) => { setTimeout(r, 0); });
};

// Row 41: one failed Bot API fetch ended the relay — Bun ends the process on a rejection nobody catches — and a poll
// Telegram refused (a revoked token's 401) was made again at once, for ever: 22 polls in five seconds, measured.
describe('the Telegram relay, when Telegram does not answer', () => {
  it('never takes a fetch that throws as an answer, and never throws it on', async () => {
    const t = telegram('down', { json: 'not an update' });
    expect(await botOf(t.dial, 'T0K')('getUpdates', {})).toEqual(err(`Telegram did not answer getUpdates: ${BLIP}`));
    expect(await botOf(t.dial, 'T0K')('getUpdates', {})).toEqual(ok('not an update'));
  });

  it('polls on through a network that went away: waits that double up to a minute, the outage said once, and the update read after it', async () => {
    const t = telegram(...Array<Said>(8).fill('down'), UPDATE, 'hang');
    const heard: unknown[] = [];
    void telegramOf(botOf(t.dial, 'T0K'), t.patience).poll((u) => heard.push(u.message?.text));
    await settled(() => heard.length > 0);
    expect(heard).toEqual(['what is running']);
    expect(t.waits).toEqual([1000, 2000, 4000, 8000, 16_000, 32_000, 60_000, 60_000]);
    expect(t.logged).toEqual([`telegram relay: Telegram did not answer getUpdates: ${BLIP} — trying again, each wait longer than the last`, 'telegram relay: Telegram answers again']);
    // The next poll asks from past the update it read, and waits for an answer — the loop goes on.
    expect(t.sent.at(-1)).toEqual({ method: 'getUpdates', body: { offset: 8, timeout: 30 } });
  });

  it('waits out a poll Telegram refused, never polling again at once', async () => {
    const t = telegram({ json: { ok: false, error_code: 401, description: 'Unauthorized' } }, { json: { ok: false, error_code: 401, description: 'Unauthorized' } }, 'hang');
    void telegramOf(botOf(t.dial, 'T0K'), t.patience).poll(() => undefined);
    await settled(() => t.sent.length === 3);
    expect(t.waits).toEqual([1000, 2000]);
    expect(t.logged).toEqual(['telegram relay: Telegram refused getUpdates: 401 Unauthorized — trying again, each wait longer than the last']);
  });

  it('sends what was said in the order it was said, each until Telegram has it; a refusal is said in the log and not sent again', async () => {
    const t = telegram(TAKEN, 'down', 'down', TAKEN, { json: { ok: false, error_code: 400, description: 'Bad Request: BUTTON_DATA_INVALID' } }, TAKEN);
    const { post } = telegramOf(botOf(t.dial, 'T0K'), t.patience);
    void post('sendMessage', { text: 'one' });
    void post('sendMessage', { text: 'two' });
    void post('sendMessage', { text: 'three' });
    await post('sendMessage', { text: 'four' });
    expect(t.sent.map((s) => s.body)).toEqual(['one', 'two', 'two', 'two', 'three', 'four'].map((text) => ({ text })));
    expect(t.waits).toEqual([1000, 2000]);
    expect(t.logged).toEqual([`telegram relay: Telegram did not answer sendMessage: ${BLIP} — trying again, each wait longer than the last`, 'telegram relay: Telegram answers again', 'telegram relay: Telegram refused sendMessage: 400 Bad Request: BUTTON_DATA_INVALID']);
  });

  it('never says the bot\'s token in the log, whatever the fetch said', async () => {
    const dial: typeof fetch = () => Promise.reject(new TypeError('fetch failed for https://api.telegram.org/bot123:SECRET/getUpdates'));
    expect(await botOf(dial, '123:SECRET')('getUpdates', {})).toEqual(err('Telegram did not answer getUpdates: fetch failed for https://api.telegram.org/bot<token>/getUpdates'));
  });
});

// Row 41: Telegram draws a spinner on a pressed button until the bot calls `answerCallbackQuery` for that press — "it
// is, therefore, necessary to react by calling answerCallbackQuery even if no notification to the user is needed" (Bot
// API, CallbackQuery) — and the relay never did, so every press left its button spinning.
describe('a button pressed in Telegram', () => {
  /** The daemon, saying `said` to every answer, and keeping the answers it was sent. */
  const daemon = (said: Result<unknown, string>): { readonly call: Client['call']; readonly answers: unknown[] } => {
    const answers: unknown[] = [];
    return { call: (method, params) => Promise.resolve((answers.push([method, params]), said)), answers };
  };
  const CLOSED = '#7\'s card is closed — it was already answered';

  it('answers every press once: with the daemon’s sentence where the card did not take it, with nothing where it did or where nothing was asked', async () => {
    const t = telegram(TAKEN);
    const { post } = telegramOf(botOf(t.dial, 'T0K'), t.patience);
    const said: string[] = [];
    const say = (text: string): void => { said.push(text); };
    const refused = daemon(err(CLOSED));
    const taken = daemon(ok(true));
    await answerPress({ post, press: { id: 'cb1', data: 'q1|allow' }, call: refused.call, say });
    await answerPress({ post, press: { id: 'cb2', data: 'q2|deny' }, call: taken.call, say });
    // A chat the gate does not seat, and a press that is no card's answer: answered, and nothing reaches the daemon.
    await answerPress({ post, press: { id: 'cb3', data: 'q3|allow' }, call: null, say });
    await answerPress({ post, press: { id: 'cb4', data: 'not-an-answer' }, call: taken.call, say });
    expect(t.sent).toEqual([
      { method: 'answerCallbackQuery', body: { callback_query_id: 'cb1', text: CLOSED } },
      { method: 'answerCallbackQuery', body: { callback_query_id: 'cb2' } },
      { method: 'answerCallbackQuery', body: { callback_query_id: 'cb3' } },
      { method: 'answerCallbackQuery', body: { callback_query_id: 'cb4' } },
    ]);
    expect([refused.answers, taken.answers]).toEqual([[['question.answer', { questionId: 'q1', answer: 'allow', door: 'remote', via: 'telegram' }]], [['question.answer', { questionId: 'q2', answer: 'deny', door: 'remote', via: 'telegram' }]]]);
    // …and the refusal stays in the chat too, where a notice at the top does not.
    expect(said).toEqual([CLOSED]);
  });

  it('keeps the notice to the 200 characters the Bot API takes, and answers the press once Telegram is back', async () => {
    const t = telegram('down', TAKEN);
    const long = `#7's card is closed — ${'x'.repeat(300)}`;
    await expect(answerPress({ post: telegramOf(botOf(t.dial, 'T0K'), t.patience).post, press: { id: 'cb1', data: 'q1|allow' }, call: daemon(err(long)).call, say: () => undefined })).resolves.toBeUndefined();
    expect(t.sent.map((s) => s.body)).toEqual([0, 1].map(() => ({ callback_query_id: 'cb1', text: long.slice(0, 200) })));
  });
});

describe('a picture sent from Telegram', () => {
  const JPEG = Buffer.from('ffd8ffe0aa', 'hex'), PNG = Buffer.from('89504e470d', 'hex');
  const chat = { id: 42 };
  /** Telegram holding `files` by id, and what the door makes of what it hears. */
  const door = (files: Readonly<Record<string, Buffer | 'down'>>) => {
    const asked: string[] = [], heard: unknown[] = [];
    const dial: typeof fetch = (url, init) => {
      const at = typeof url === 'string' ? url : '';
      if (at.endsWith('/getFile')) {
        const { file_id: id } = z.object({ file_id: z.string() }).parse(JSON.parse(typeof init?.body === 'string' ? init.body : '{}'));
        asked.push(id);
        return Promise.resolve(Response.json(id in files ? { ok: true, result: { file_path: `photos/${id}` } } : { ok: false, error_code: 400, description: 'Bad Request: invalid file_id' }));
      }
      const file = files[at.split('/').at(-1) ?? ''];
      return file === undefined || file === 'down' ? Promise.reject(new TypeError(`${BLIP} ${at}`)) : Promise.resolve(new Response(new Uint8Array(file)));
    };
    const hear = hearing({ dial, token: 'T0KEN', line: (text, images) => { heard.push([text, ...images]); }, say: (text) => { heard.push(text); } });
    return { hear, asked, heard };
  };

  it('rides the line its caption is, the largest size that fits; one with no words still goes', async () => {
    const d = door({ small: PNG, big: JPEG, file: PNG });
    await d.hear({ chat, caption: 'why is this red?', photo: [{ file_id: 'small', file_size: 5 }, { file_id: 'big', file_size: 400_000 }, { file_id: 'huge', file_size: 900_000 }] });
    await d.hear({ chat, document: { file_id: 'file' } });
    expect(d.asked).toEqual(['big', 'file']);
    expect(d.heard).toEqual([
      ['why is this red?', { mediaType: 'image/jpeg', data: JPEG.toString('base64') }],
      ['Photo:', { mediaType: 'image/png', data: PNG.toString('base64') }],
    ]);
  });

  it('keeps the order things were sent in, words sent after a picture included', async () => {
    const d = door({ a: JPEG });
    await Promise.all([d.hear({ chat, caption: 'first', photo: [{ file_id: 'a' }] }), d.hear({ chat, text: 'second' })]);
    expect(d.heard).toEqual([['first', { mediaType: 'image/jpeg', data: JPEG.toString('base64') }], ['second']]);
  });

  it('says back what it could not send on, never the caption alone and never the token, and goes on', async () => {
    const d = door({ pdf: Buffer.from('%PDF-1.7'), grown: Buffer.concat([JPEG, Buffer.alloc(450_000)]), lost: 'down' });
    for (const file_id of ['pdf', 'grown', 'lost', 'gone']) await d.hear({ chat, caption: 'see this', document: { file_id } });
    await d.hear({ chat, document: { file_id: 'huge', file_size: 900_000 } });
    await d.hear({ chat });
    await d.hear({ chat, text: 'still here' });
    expect(d.asked).toEqual(['pdf', 'grown', 'lost', 'gone']);
    expect(d.heard).toEqual([
      expect.stringContaining('only JPEG and PNG'), expect.stringContaining('too large'), expect.stringContaining('/file/bot<token>/photos/lost'),
      expect.stringContaining('invalid file_id'), expect.stringContaining('too large'), expect.stringContaining('only words and pictures'), ['still here'],
    ]);
  });
});
