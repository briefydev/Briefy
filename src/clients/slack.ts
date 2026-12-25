// The Slack door (plan step 2c): Briefy in a direct message with its own Slack app. A line typed there is a turn in the
// folder the door was connected in, as a phone's is (`door: remote` — no `!` line, only the commands a phone may run);
// a card comes back with its answers as buttons; a task's end is said. Off until connected: `/slack connect` keeps the
// bot's token and the app's sealed (`memory/store-secrets.ts`), and only then does anything open — one socket to Slack
// (Socket Mode: no public address, nothing polled) and one connection to the daemon's own socket, as the side panel's
// (`panel.ts`). Plain `fetch` and the runtime's own WebSocket; no SDK. Only the Slack user who sent the pairing code
// drives it (`telegram-door.ts chatGate`), and the direct message they sent it from is where Briefy answers.
import { z } from 'zod';
import { readConfig, writeConfig, type Config } from '../core/config.js';
import { paths } from '../core/paths.js';
import type { Stamped } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { attachFolder } from '../engine/attach.js';
import type { SecretStore } from '../memory/store-secrets.js';
import { connect, type Client } from '../ui/client.js';
import { inboundAnswer, outbound, sendAnswer, type Outbound } from './outbound.js';
import { keepSeat, type Seat } from './seat.js';
import { answeredOf, heardOf, messageOf, type Heard } from './slack-door.js';
import { chatGate, pairingCode } from './telegram-door.js';

/** The sealed store's names for the two tokens: the bot's, which writes, and the app's, which opens the socket. */
export const SLACK_BOT = 'slack.bot';
export const SLACK_APP = 'slack.app';
const API = 'https://slack.com/api/';
const RECONNECT_MS = 5_000;
const PAIRED = 'Paired — what you send here goes to Briefy, and its cards come here to be answered.';

const NO_FILES = 'Briefy did not get that message: it cannot read files from Slack. Send the words alone, or add the file in Briefy.';

export type Dial = typeof fetch;
type Slack = Config['slack'];
/** A socket as the door uses one: words in, words out, and closed. */
type Socket = { readonly send: (data: string) => void; readonly close: () => void };
export type OpenSocket = (url: string, on: { readonly message: (data: string) => void; readonly close: () => void }) => Socket;

/** The runtime's own WebSocket, behind the seam a test replaces. */
const webSocket: OpenSocket = (url, on) => {
  const ws = new WebSocket(url);
  ws.onmessage = (m): void => { on.message(String(m.data)); };
  ws.onclose = (): void => { on.close(); };
  return { send: (data) => { ws.send(data); }, close: () => { ws.close(); } };
};
const answer = z.looseObject({ ok: z.boolean(), error: z.string().optional() });

/** One Web API call with a token: Slack's answer, or its own word for why not. */
export const slackCall = async (dial: Dial, token: string, method: string, body: Record<string, unknown>): Promise<Result<Record<string, unknown>, string>> => {
  try {
    const res = await dial(`${API}${method}`, { method: 'POST', headers: { 'content-type': 'application/json; charset=utf-8', authorization: `Bearer ${token}` }, body: JSON.stringify(body) });
    const read = answer.safeParse(await res.json());
    if (!read.success) return err(`Slack answered ${String(res.status)}`);
    return read.data.ok ? ok(read.data) : err(read.data.error ?? 'refused');
  } catch (e: unknown) {
    return err(`Slack did not answer — ${e instanceof Error ? e.message : String(e)}`);
  }
};

/** `slack`: where the door's own state is kept — the folder, the paired user and their direct message. */
export type SlackDeps = {
  readonly store: Pick<SecretStore, 'doorOf'>;
  readonly slack: { readonly read: () => Promise<Slack>; readonly write: (s: Slack) => Promise<void> };
  /** A fresh connection to the daemon's own socket: the door's seat among its clients. */
  readonly front: () => Promise<Result<Client, string>>;
  readonly log: (line: string) => void;
  readonly dial?: Dial;
  readonly socket?: OpenSocket;
};

/** An open door: the code that pairs it, and the way to close it. */
export type SlackDoor = { readonly code: string; readonly stop: () => void };

type Tokens = { readonly bot: string; readonly app: string };

/** The daemon's half: a seat on its socket, attached to the door's folder, whose events become messages. */
const seated = (d: SlackDeps, folder: string, post: (out: Outbound) => void): Seat => {
  let reply = '';
  /** A reply is said once, whole, when its turn ends; a card and a task's end as they happen (`outbound.ts`). */
  const forward = (e: Stamped): void => {
    if (e.type === 'turn.delta') {
      reply += e.text;
      return;
    }
    const out = e.type === 'turn.done' ? (reply === '' ? null : { text: reply }) : outbound(e);
    if (e.type === 'turn.done') reply = '';
    if (out !== null) post(out);
  };
  return keepSeat({
    open: async () => {
      const c = await d.front();
      if (!c.ok) return c;
      const at = await attachFolder(c.value, folder);
      if (!at.ok) {
        c.value.close();
        return err(`${folder} could not be opened: ${at.error}`);
      }
      c.value.onEvent(forward);
      return c;
    },
    lost: () => { reply = ''; },
    log: (line) => { d.log(`slack: ${line}`); },
    // Never what keeps the daemon's process up.
    sleep: (ms) => new Promise((done) => { setTimeout(done, ms).unref(); }),
  });
};

const openDoor = (d: SlackDeps, tokens: Tokens, first: Slack): SlackDoor => {
  const dial = d.dial ?? fetch;
  const code = pairingCode();
  let now = first;
  let stopped = false;
  let ws: Socket | null = null;
  const admit = chatGate<string>(first.user === '' ? null : first.user, code);
  const post = (out: Outbound): void => {
    if (now.channel === '') return;
    void slackCall(dial, tokens.bot, 'chat.postMessage', { channel: now.channel, ...messageOf(out) }).then((r) => {
      if (!r.ok) d.log(`slack: a message was not posted — ${r.error}`);
    });
  };
  const daemon = seated(d, first.folder, post);
  const line = async (h: Extract<Heard, { kind: 'line' }>): Promise<void> => {
    const seat = admit(h.user, h.text);
    if (seat === 'ignore') return;
    if (seat === 'paired' || h.channel !== now.channel) {
      now = { ...now, user: h.user, channel: h.channel };
      await d.slack.write(now);
    }
    if (seat === 'paired') {
      post({ text: PAIRED });
      return;
    }
    const said = await daemon.line(h.text, 'slack');
    if (said !== null) post({ text: said });
  };
  /** Its words are not sent on without it: words about a file nobody can see would be answered with a guess. */
  const file = (h: Extract<Heard, { kind: 'file' }>): void => {
    if (admit(h.user, undefined) === 'drive') post({ text: NO_FILES });
  };
  const pressed = async (h: Extract<Heard, { kind: 'press' }>): Promise<void> => {
    const a = inboundAnswer(h.value);
    if (admit(h.user, undefined) !== 'drive' || a === null) return;
    // The card keeps its buttons where the daemon was never asked: the press can be made again.
    const at = await daemon.ready();
    if (!at.ok) {
      post({ text: `Briefy did not get that answer: ${at.error}` });
      return;
    }
    const refused = await sendAnswer(at.value.call, { ...a, door: 'remote', via: 'slack' });
    await slackCall(dial, tokens.bot, 'chat.update', { channel: h.channel, ts: h.ts, ...answeredOf(h.text, refused ?? a.answer) });
  };
  const later = (): void => {
    if (!stopped) setTimeout(() => { void connect(); }, RECONNECT_MS).unref();
  };
  const connect = async (): Promise<void> => {
    const opened = stopped ? null : await slackCall(dial, tokens.app, 'apps.connections.open', {});
    const url = opened?.ok === true && typeof opened.value['url'] === 'string' ? opened.value['url'] : null;
    if (url === null) {
      if (opened !== null) d.log(`slack: no socket — ${opened.ok ? 'no address' : opened.error}; again in 5 s`);
      later();
      return;
    }
    const s: Socket = (d.socket ?? webSocket)(url, {
      message: (data) => {
        const h = heardOf(data);
        // Every envelope is acknowledged at once, before it is acted on: Slack sends it again after three seconds.
        if ('id' in h && h.id !== null) s.send(JSON.stringify({ envelope_id: h.id }));
        if (h.kind === 'line') void line(h);
        if (h.kind === 'file') file(h);
        if (h.kind === 'press') void pressed(h);
        if (h.kind === 'gone') s.close();
      },
      close: () => {
        if (ws === s) later();
      },
    });
    ws = s;
  };
  void connect();
  // Seated at once when paired: a card raised before anyone writes still reaches the direct message.
  if (first.user !== '') void daemon.ready();
  return {
    code,
    stop: () => {
      stopped = true;
      ws?.close();
      daemon.close();
    },
  };
};

let running: SlackDoor | null = null;

/** The door as the kept tokens and the config say now — opened, or left closed where either is missing. What the
 *  daemon runs at boot, and `/slack connect` once the tokens are kept. */
export const ensureSlack = async (d: SlackDeps): Promise<SlackDoor | null> => {
  running?.stop();
  running = null;
  const bot = d.store.doorOf(SLACK_BOT);
  const app = d.store.doorOf(SLACK_APP);
  const slack = await d.slack.read();
  if (bot === null || app === null || slack.folder === '') return null;
  running = openDoor(d, { bot, app }, slack);
  return running;
};

/** The door that is open now, if one is: `/slack` reads its pairing code off it. */
export const slackDoor = (): SlackDoor | null => running;

export const closeSlack = (): void => {
  running?.stop();
  running = null;
};

/** The door as the daemon runs it: its state in Briefy's config file, its seat on the daemon's own socket. */
export const slackDepsOf = (store: Pick<SecretStore, 'doorOf'>, log: (line: string) => void): SlackDeps => ({
  store,
  slack: { read: async () => (await readConfig(paths.config)).slack, write: async (slack) => { await writeConfig(paths.config, { slack }); } },
  front: () => connect(paths.socket),
  log,
});
