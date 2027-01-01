// The Slack door's pure half (plan step 2c): what Slack's socket says, read; a card as a message with its answers as
// buttons; the app's manifest, as the one link that makes it. No network and nothing on load — `slack.ts` is the
// network half, and runs only while the tokens are kept.
import { z } from 'zod';
import { answerLabel } from '../core/card-words.js';
import { firstOf, partsOf } from '../core/fit.js';
import { secretsHidden } from '../providers/keys.js';
import type { Outbound } from './outbound.js';

/** Under Slack's longest section text (3000), with room for what escaping adds; a longer card is several sections.
 *  A message holds 50 blocks, one of them the buttons'. */
const SECTION_CHARS = 2900;
const SECTIONS = 49;

/** One envelope off the socket (Socket Mode): its kind, the id it is acknowledged by, its payload, and — for a
 *  disconnect — why. */
const envelope = z.object({ type: z.string(), envelope_id: z.string().optional(), payload: z.unknown().optional(), reason: z.string().optional() });
/** A direct message a person sent the app: never the app's own words, never an edit. */
const dm = z.object({ event: z.object({ type: z.literal('message'), channel_type: z.literal('im'), channel: z.string(), user: z.string(), text: z.string().default(''), bot_id: z.string().optional(), subtype: z.string().optional() }) });
/** A button pressed on a card. */
const press = z.object({ type: z.literal('block_actions'), user: z.object({ id: z.string() }), channel: z.object({ id: z.string() }), message: z.object({ ts: z.string(), text: z.string().default('') }), actions: z.array(z.object({ value: z.string() })).min(1) });

/** What one message off the socket is. `id` is what it is acknowledged by — every envelope that has one is. */
export type Heard =
  | { readonly kind: 'hello' }
  | { readonly kind: 'gone'; readonly reason: string }
  | { readonly kind: 'line'; readonly id: string; readonly user: string; readonly channel: string; readonly text: string }
  /** A message with a file on it, which this door has no leave to read (`MANIFEST`). */
  | { readonly kind: 'file'; readonly id: string; readonly user: string }
  | { readonly kind: 'press'; readonly id: string; readonly user: string; readonly channel: string; readonly ts: string; readonly text: string; readonly value: string }
  | { readonly kind: 'other'; readonly id: string | null };

const parsedJson = (raw: string): unknown => {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

/** A person's direct message — never the app's own words, never an edit. */
const lineOf = (id: string, payload: unknown): Heard | null => {
  const read = dm.safeParse(payload);
  const e = read.success ? read.data.event : null;
  if (e === null || e.bot_id !== undefined) return null;
  if (e.subtype === 'file_share') return { kind: 'file', id, user: e.user };
  return e.subtype !== undefined ? null : { kind: 'line', id, user: e.user, channel: e.channel, text: e.text };
};

/** A button pressed on a card. */
const pressOf = (id: string, payload: unknown): Heard | null => {
  const read = press.safeParse(payload);
  return read.success ? { kind: 'press', id, user: read.data.user.id, channel: read.data.channel.id, ts: read.data.message.ts, text: unescaped(read.data.message.text), value: read.data.actions[0]?.value ?? '' } : null;
};

/** A person's direct message, or a pressed button — anything else on an envelope is only acknowledged. */
const payloadOf = (id: string, type: string, payload: unknown): Heard => (type === 'events_api' ? lineOf(id, payload) : type === 'interactive' ? pressOf(id, payload) : null) ?? { kind: 'other', id };

export const heardOf = (raw: string): Heard => {
  const e = envelope.safeParse(parsedJson(raw));
  if (!e.success) return { kind: 'other', id: null };
  if (e.data.type === 'hello') return { kind: 'hello' };
  if (e.data.type === 'disconnect') return { kind: 'gone', reason: e.data.reason ?? 'disconnect' };
  return e.data.envelope_id === undefined ? { kind: 'other', id: null } : payloadOf(e.data.envelope_id, e.data.type, e.data.payload);
};

/** Slack reads three characters as its own markup; each is written the way Slack asks for it. */
const escaped = (text: string): string => text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
/** …and read back as written, `&amp;` last, so words that hold `&lt;` themselves come back whole. */
const unescaped = (text: string): string => text.replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&amp;', '&');

const section = (text: string): Record<string, unknown> => ({ type: 'section', text: { type: 'mrkdwn', text: escaped(text) } });
/** A card as plain text: a command such as `rm *.log *.tmp` reads as it runs, and words a model wrote never turn into
 *  formatting or a mention. Slack links no address in plain text, so a card's links are not tappable. */
const plainSection = (text: string): Record<string, unknown> => ({ type: 'section', text: { type: 'plain_text', text, emoji: false } });
/** The words as sections, nothing left out — past what one message holds, the last says how many are not there. */
const sections = (text: string, as = section): readonly Record<string, unknown>[] =>
  firstOf(partsOf(text, SECTION_CHARS), SECTIONS, { unit: 'parts of this message', more: 'the whole of it is in Briefy' }).map(as);

/** One message for Slack: its words, and a card's answers as buttons that carry `<questionId>|<answer>` back
 *  (`outbound.ts inboundAnswer` reads it, as it does for Telegram). */
export const messageOf = (out: Outbound): { readonly text: string; readonly blocks: readonly Record<string, unknown>[] } => {
  const buttons = out.options === undefined || out.questionId === undefined ? [] : [{ type: 'actions', elements: out.options.map((o, i) => ({ type: 'button', text: { type: 'plain_text', text: answerLabel(o) }, action_id: `answer-${String(i)}`, value: `${out.questionId ?? ''}|${o}` })) }];
  const text = secretsHidden(out.text);
  return out.questionId === undefined ? { text, blocks: [...sections(text), ...buttons] } : { text: escaped(text), blocks: [...sections(text, plainSection), ...buttons] };
};

/** The card once answered: its words, the answer under them, no buttons left to press. */
export const answeredOf = (text: string, answer: string): { readonly text: string; readonly blocks: readonly Record<string, unknown>[] } => {
  const said = `${text}\n→ ${answerLabel(answer)}`;
  return { text: escaped(said), blocks: sections(said, plainSection) };
};

/** The app, as Slack's own manifest: a bot that may write and read its direct messages, on a socket, with buttons —
 *  nothing in any channel. */
const MANIFEST = {
  display_information: { name: 'Briefy' },
  features: { bot_user: { display_name: 'Briefy', always_online: false }, app_home: { messages_tab_enabled: true, messages_tab_read_only_enabled: false } },
  oauth_config: { scopes: { bot: ['chat:write', 'im:history'] } },
  settings: { event_subscriptions: { bot_events: ['message.im'] }, interactivity: { is_enabled: true }, socket_mode_enabled: true, org_deploy_enabled: false, token_rotation_enabled: false },
};

/** The one link that makes the app: Slack's new-app page with the manifest filled in. */
export const MANIFEST_URL = `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(MANIFEST))}`;
