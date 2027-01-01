// What a phone reads of the daemon's lines (the phone live proof, 2026-10-01): a room's row said "failed to resume:
// exit 1 — ^A a tries again" on the phone, a key only the terminal has. The desk keeps its keys; everything that
// leaves through the relay (`relay-dial.ts`) says instead what a phone can do — its words reopen a room (`/tell`,
// the baton) — or that the act is the Mac's. One table, so a line the desk changes is changed here once.
import { CARD_AT_COMPUTER } from './card-words.js';
import { isObject } from './schema.js';

/** Each desk hint, as its line ends, and what a phone reads in its place. Longest first: one hint is the head of
 *  another. */
const HINTS: readonly (readonly [string, string])[] = [
  [' — ^A a on its row takes you in, ^Q leaves it running', ' — it runs at your Mac; its row there takes you in'],
  [' — ^A a opens the vendor’s own terminal on its session', ' — its own terminal opens at your Mac'],
  [' — ^A a opens it again on its session', ' — your words from here open it again on its session'],
  [' — ^A a opens it, then put the draft in', ' — open it at your Mac, then put the draft in'],
  [' — ^A a takes you in: type them there', ' — type them at your Mac'],
  [' — ^A a on its row takes you in', ' — it runs at your Mac'],
  [' — ^A a, read it, Enter sends it', ' — read it at your Mac; Enter sends it'],
  [' — ^A a opens it again', ' — your words from here open it again'],
  [' — ^A a tries again', ' — your words from here try again'],
  // Full-auto not switched on (`shadow.ts notSwitchedOn`): the switch is the person's own act at the Mac (`front-doors.ts ONLY_YOU`).
  [' · /mode, then ↵ switches it on', ' · it is switched on at your Mac'],
];

/** **A desk command a card already answers** (the phone, 2026-11-25): a room's ready line said "/merge 3 lands it on
 *  main, /pr 3 opens a PR" over the card that does both (`room-done.ts`), and a card's answer said "/review 3 again buys
 *  another" (`merge-wait.ts`) — a command a phone has no road to. */
const COMMANDS: readonly (readonly [RegExp, string])[] = [
  [/ · \/merge (\d+) lands it on (.+?), \/pr \1 opens a PR/gu, ' · its card takes it into $2 or opens a PR'],
  [/ · \/merge \d+ lands it on ([^\n,]+)$/gmu, ' · its card takes it into $1'],
  [/\/review \d+ again buys another/gu, 'another review is yours to ask for'],
  [/\/review \d+ reads them/gu, 'its review lists them'],
  [/waits for your \/merge(?: \d+)?/gu, 'waits for you to take it'],
];

/** A desk key no hint above names — a new line, or one the front wrote — is kept, and said to be the Mac's. */
const KEY = /\^A [a-z]\b|\^Q\b|\^Z\b/gu;
/** Whether a line holds anything above at all: most do not, and are sent as they are. */
const DESK = /\^A [a-z]\b|\^Q\b|\^Z\b|\/merge \d|\/review \d|waits for your \/merge| · \/mode, then ↵ switches it on/u;

/** One line as a phone reads it. */
export const phoneLine = (line: string): string => {
  const said = HINTS.reduce((text, [desk, phone]) => text.split(desk).join(phone), line);
  return COMMANDS.reduce((text, [desk, phone]) => text.replace(desk, phone), said).replace(KEY, (key) => `${key} at your Mac`);
};

/** A card the phone cannot answer says where it is answered, under its own words. */
const cardHere = (value: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> =>
  (value['here'] === true && typeof value['questionId'] === 'string' && typeof value['text'] === 'string' ? { ...value, text: `${value['text']}\n${CARD_AT_COMPUTER}` } : value);

/** Data, not Briefy's lines, wherever it stands: what a call or a card was given, what came back, a command, a task's
 *  line. A phone shows it as the computer does. */
const DATA = new Set(['input', 'output', 'command', 'brief']);
/** The same for the fields of one event that hold someone's own words: the line a command was judged in, the chat
 *  model's and an agent's words, a command's output, a worker's summary, a commit's subject, a fact kept for the user,
 *  and a task's question and its answer. */
const MEMORY = ['text'];
const DATA_OF: ReadonlyMap<string, readonly string[]> = new Map(Object.entries({
  'chat.judged': ['line'], 'chat.timer': ['prompt'], 'turn.delta': ['text'], 'turn.unmodeled': ['text'], 'worker.text': ['text'], 'worker.delta': ['text'], 'worker.unmodeled': ['text'],
  'worker.result': ['tail', 'lines'], 'worker.progress': ['lines'], 'task.done': ['summary'], 'task.edited': ['subject'], 'task.answered': ['question', 'answer'],
  'memory.written': MEMORY, 'memory.duplicate': MEMORY, 'memory.expired': MEMORY, 'memory.disputed': MEMORY, 'memory.forgotten': MEMORY, 'memory.why': MEMORY,
}));
/** A card, in an event or in a list: its words and its answers are shown as the user answers them, and an answer is
 *  matched back to its option as it was sent. What it costs and what each answer does are Briefy's lines. */
const CARD = ['text', 'options'];
const isCard = (value: Readonly<Record<string, unknown>>): boolean => typeof value['questionId'] === 'string' && Array.isArray(value['options']);
/** Answers given whole: a card's text is what is signed, and a diff, a room's screen and a session are data. */
export const ANSWERED_WHOLE: ReadonlySet<string> = new Set(['card.whole', 'task.diff', 'task.screen', 'task.session']);
const isData = (value: Readonly<Record<string, unknown>>, key: string): boolean =>
  DATA.has(key) || (typeof value['type'] === 'string' && DATA_OF.get(value['type'])?.includes(key) === true) || (isCard(value) && CARD.includes(key));

/** Every string of Briefy's own in what goes to a phone — an event, a call's answer, a board's rows — as a phone reads it. */
export const phoneWords = (value: unknown): unknown => {
  if (typeof value === 'string') return DESK.test(value) ? phoneLine(value) : value;
  if (Array.isArray(value)) return value.map(phoneWords);
  if (!isObject(value)) return value;
  return Object.fromEntries(Object.entries(cardHere(value)).map(([key, field]) => [key, isData(value, key) ? field : phoneWords(field)]));
};
