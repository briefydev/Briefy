// Telegram relay (R25, §11 M4): a thin client of the daemon. Messages become turns; replies, questions and
// permission cards go back as messages with inline keyboards. Bot API over fetch; no token → it exits and says so.
// The mapping from the bus to a message is `outbound.ts`, shared with the side panel's relay (T10): this file is
// the network half, and runs its relay the moment it is loaded.
import { handOff } from '../core/env-handoff.js';
import { paths } from '../core/paths.js';
import type { Stamped } from '../core/events.js';
import { sleep } from '../core/time.js';
import { connect } from '../ui/client.js';
import { outbound, type Outbound } from './outbound.js';
import { keepSeat, type Seat } from './seat.js';
import { answerPress, botOf, chatGate, hearing, messagesTo, pairingCode, telegramOf, type Gate, type Message, type Post, type Update } from './telegram-door.js';
import { isSecret } from '../workers/env.js';

/** Words to the chat, sent the relay's way: after what was said before them, and until Telegram has them all. */
const send = (post: Post, chatId: number, out: Outbound): void => {
  for (const message of messagesTo(chatId, out)) void post('sendMessage', message);
};

type Link = { chatId: number | null; reply: string };

/** Daemon → chat: stream deltas are buffered and sent once per turn; cards and results go out as they happen. */
const forward = (post: Post, link: Link, e: Stamped): void => {
  if (e.type === 'turn.delta') link.reply += e.text;
  if (link.chatId === null) return;
  if (e.type === 'turn.done') {
    const text = link.reply;
    link.reply = '';
    if (text !== '') send(post, link.chatId, { text });
    return;
  }
  const out = outbound(e);
  if (out) send(post, link.chatId, out);
};

/** The chat an update came from, and its seat at the gate (`telegram-door.ts`): only the chat it seats may drive the
 *  daemon, and the pairing is not a turn. */
const seated = (u: Update, link: Link, admit: Gate<number>): { readonly from: number | null; readonly seat: ReturnType<Gate<number>> } => {
  const from = u.message?.chat.id ?? u.callback_query?.message?.chat.id ?? null;
  const seat = from === null ? 'ignore' : admit(from, u.message?.text);
  if (seat === 'paired' && from !== null) {
    link.chatId = from;
    process.stderr.write(`telegram relay: paired with chat ${String(from)} — set TELEGRAM_CHAT_ID=${String(from)} to skip the code next time\n`);
  }
  return { from, seat };
};

/** Chat → daemon: a keyboard tap answers a question — every press answered, the seated chat's or not, so no button is
 *  left spinning, and one the card did not take said back in the chat (`answerPress`, row 41); any text, and any picture, is a
 *  turn (`hearing`), from a door away from the machine — no `!` line, and only the commands a phone may run (`RELAY_COMMANDS`). */
const accept = (u: Update, link: Link, admit: Gate<number>, d: { readonly daemon: Seat; readonly post: Post; readonly hear: (m: Message) => Promise<void> }): void => {
  const { from, seat } = seated(u, link, admit);
  const press = u.callback_query;
  const say = (text: string): void => {
    if (from !== null) send(d.post, from, { text });
  };
  if (press !== undefined) void answerPress({ post: d.post, press, call: seat === 'drive' ? d.daemon.call : null, say });
  else if (seat === 'drive' && u.message !== undefined) void d.hear(u.message);
};

const log = (line: string): void => {
  process.stderr.write(`${line}\n`);
};

/** The relay, for as long as the process runs: Telegram (`telegramOf`) and the daemon (`keepSeat`) are each reached with
 *  patience, so no outage of either ends it. */
const relay = (token: string, allowedChat: number | null): Promise<never> => {
  const telegram = telegramOf(botOf(fetch, token), { log, sleep });
  const link: Link = { chatId: allowedChat, reply: '' };
  const daemon = keepSeat({
    open: async () => {
      const c = await connect(paths.socket);
      if (c.ok) c.value.onEvent((e) => { forward(telegram.post, link, e); });
      return c;
    },
    lost: () => { link.reply = ''; },
    log: (line) => { log(`telegram relay: ${line}`); },
    sleep,
  });
  void daemon.ready();
  const code = pairingCode();
  const admit = chatGate(allowedChat, code);
  if (allowedChat === null) process.stderr.write(`telegram relay: send ${code} to your bot to pair this chat; no other chat is heard\n`);
  const say = (text: string): void => {
    if (link.chatId !== null) send(telegram.post, link.chatId, { text });
  };
  const hear = hearing({
    dial: fetch, token, say,
    line: (text, images) => {
      void daemon.line(text, 'telegram', images).then((said) => {
        if (said !== null) say(said);
      });
    },
  });
  return telegram.poll((u) => {
    accept(u, link, admit, { daemon, post: telegram.post, hear });
  });
};

const main = async (): Promise<void> => {
  // The bot's token lives as long as this relay: out of the environment the kernel shows (`core/env-handoff.ts`).
  await handOff(isSecret);
  const token = process.env['TELEGRAM_BOT_TOKEN'];
  const chat = process.env['TELEGRAM_CHAT_ID'];
  if (token === undefined || token === '') {
    process.stderr.write('telegram relay: set TELEGRAM_BOT_TOKEN (and TELEGRAM_CHAT_ID, or pair with the code it prints) to enable\n');
    process.exitCode = 1;
    return;
  }
  await relay(token, chat === undefined || chat === '' ? null : Number(chat));
};

await main();
