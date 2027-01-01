// What a thin client of the daemon says and hears (R25): the pure mapping from the bus to a message with buttons,
// and from a button back to an answer — shared by the phone's relay (`telegram.ts`) and the side panel's
// (`panel.ts`, T10), so a card reads the same wherever it can be answered (R29). No network, no daemon, no side
// effect on load: `telegram.ts` runs its relay the moment it is imported, which is why this is not in it.
import { CARD_HERE, CARD_IN_WORDS, CARD_SECRET, CARD_SENDS_ONE } from '../core/card-words.js';
import type { Door, Via } from '../core/relay.js';
import { pausedLine } from '../core/words.js';
import type { Stamped } from '../core/events.js';
import { CLI_OWN_ASKS } from '../core/words.js';
import { writtenLine } from '../memory/rules.js';
import type { Client } from '../ui/client.js';
import { repoCalled } from '../ui/repo-name.js';
import { clipWords } from '../ui/paint/lay.js';
import { riskOf } from '../ui/forms.js';
import { faultOf } from '../harness/fault.js';
import { HEADLINE_CHARS, headlineOf } from '../workers/report.js';

/** What the chat should see of one event: a message, with the answers as buttons when it is a card. */
export type Outbound = { readonly text: string; readonly options?: readonly string[]; /** The options may be ticked and sent together. */ readonly several?: true; readonly questionId?: string };
/** Whether the place a card is shown at can send several answers; one that cannot says so on the card. */
type Place = { readonly ticks?: boolean };

/** The card's text, and under it one line per answer that says what taking it costs. */
const withCosts = (text: string, costs: Readonly<Record<string, string>> | undefined): string => {
  const lines = Object.entries(costs ?? {}).map(([answer, cost]) => `${answer} — ${cost}`);
  return lines.length === 0 ? text : [text, ...lines].join('\n');
};

/** A card's plain line and the CLI's own words (`card-effects.ts cardWords`), already as shown (`seen-card.ts`); and, on a
 *  worker's card, what its call reaches. */
type Framing = { readonly cardWords?: { readonly plain?: string | undefined; readonly said?: { readonly by: string; readonly text: string } | undefined } | undefined; readonly detail?: { readonly reach: string; readonly reversible: boolean } | undefined };
/** **The card in the order the terminal and a phone draw it** (`cockpit-modals.ts reachOf`, `phone-card.ts framed`): its
 *  plain line first, with the risk word where the call's reach is known, then the card, then what the CLI said and the
 *  reach, so nothing the CLI wrote stands before what runs. A card without those words reads as it did. */
const framedIn = (text: string, { cardWords: w, detail: d }: Framing): string => {
  if (w === undefined) return text;
  const top = w.plain === undefined ? [] : [d === undefined ? w.plain : `${w.plain} · ${riskOf(d.reach, d)}`];
  const said = w.said === undefined ? [] : [`${w.said.by} says: “${w.said.text}”`];
  return [...top, text, ...said, ...(w.plain === undefined || d === undefined ? [] : [`Reaches: ${d.reach}`])].join('\n');
};

const answersAt = (q: { readonly options: readonly string[]; readonly several?: true | undefined }, text: string, { ticks = false }: Place): Outbound =>
  q.several !== true ? { text, options: q.options } : ticks ? { text, options: q.options, several: true } : { text: `${text}\n${CARD_SENDS_ONE}`, options: q.options };

/** A card as a message with buttons — from the event that raised it, or from `status`'s pending list after a
 *  reattach (T10): the same text and the same answers either way (R29). The buttons carry a label and nothing
 *  else, so what each answer costs goes in the message — a card that names its consequences must name them
 *  wherever it can be answered. */
export const card = (q: { readonly questionId: string; readonly text: string; readonly options: readonly string[]; readonly several?: true | undefined; readonly consequences?: Readonly<Record<string, string>> | undefined; readonly secret?: true | undefined; readonly here?: true | undefined; readonly repo?: string | undefined; readonly cliOwn?: true | undefined } & Framing, place: Place = {}): Outbound => {
  const repo = repoCalled(q.repo);
  const text = framedIn(withCosts(`${repo === '' ? '' : `${repo}: `}${q.text}${q.cliOwn === true ? `\n${CLI_OWN_ASKS}` : ''}`, q.consequences), q.secret === true ? {} : q);
  if (q.here === true) return { text: `${text}\n${CARD_HERE}`, questionId: q.questionId };
  if (q.secret !== true && q.options.length > 0) return { ...answersAt(q, text, place), questionId: q.questionId };
  return { text: `${text}\n${q.secret === true ? CARD_SECRET : CARD_IN_WORDS}`, questionId: q.questionId };
};

/** **A finish is its headline and what needs you, here as in the chat**: never the stored summary whole, which can be a
 *  story of many thousand characters, but the headline (`headlineOf`) and the questions, one a line (`ui/forms.ts
 *  finished`). The rest is `/report`'s. */
const doneText = (e: Extract<Stamped, { type: 'task.done' }>): string => {
  const listed = (head: string, lines: readonly string[] = []): readonly string[] => (lines.length === 0 ? [] : [head, ...lines.map((q) => `• ${q}`)]);
  return [`task #${e.taskId} done: ${headlineOf(e.summary)}`, ...listed('needs you:', e.needs), ...listed('left open:', e.leftOpen)].join('\n');
};

/** A failure in the words its card says it in (`harness/fault.ts faultOf`): what failed, and what to do now — never
 *  the vendor's raw text, which can run to pages; the card keeps the rest. */
const failedText = (e: Extract<Stamped, { type: 'task.failed' }>): string => {
  const f = faultOf(e.message, e.fault);
  return `task #${e.taskId} failed: ${clipWords(f.what, HEADLINE_CHARS)}${f.next === '' ? '' : ` — ${clipWords(f.next, HEADLINE_CHARS)}`}`;
};

export const outbound = (e: Stamped, place: Place = {}): Outbound | null => {
  if (e.type === 'turn.error') return { text: e.moved === true || e.stopped === true ? e.message : `error: ${e.message}` };
  if (e.type === 'question.asked') return card(e, place);
  if (e.type === 'task.done') return { text: doneText(e) };
  if (e.type === 'task.failed') return { text: failedText(e) };
  if (e.type === 'task.paused') return { text: `task #${e.taskId} ${pausedLine(e.why, e.lift)}` };
  // "Kept" over a fact that took another's place says which: the phone is where the user can least check for
  // themselves.
  if (e.type === 'memory.written') return { text: writtenLine(e) };
  return null;
};

/** A button's answer: the card it is for, and the label pressed. */
type Answer = { readonly questionId: string; readonly answer: string };
/** …and the chat app it was pressed in, as a line from there says it (`core/rpc.ts turnParams`). */
type Pressed = Answer & { readonly door?: Door; readonly via?: Via };

/** Callback data is `<questionId>|<answer>`; anything else is ignored. */
export const inboundAnswer = (data: string | undefined): Answer | null => {
  const i = data?.indexOf('|') ?? -1;
  return data === undefined || i <= 0 ? null : { questionId: data.slice(0, i), answer: data.slice(i + 1) };
};

/** **A button's answer sent, and never dropped** (row 41): null when the card took it, else the words to say back where
 *  it was pressed — the daemon's own, as they are: its card is closed, and why where the daemon knows (`harness/ask.ts
 *  closedLine`). A press on a card that had already come down went nowhere in silence once; then each door wrapped the
 *  daemon's terse `no such question` its own way. Telegram and Slack say it from here, the phone's page the same
 *  (`harness/relay-page.ts`). */
export const sendAnswer = async (call: Client['call'], a: Pressed): Promise<string | null> => {
  const r = await call('question.answer', a);
  return r.ok ? null : r.error;
};
