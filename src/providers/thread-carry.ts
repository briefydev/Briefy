// What a full thread hands the one opened in its place: its own account of itself, then its newest turns as they were —
// what was typed, the calls and all they read — as many as fit, and the ones before them in words.
import { FRONT } from '../core/budgets.js';
import { approxTokens, fitted } from '../core/tokens.js';
import { picturesFull } from './picture.js';
import type { ChatMessage } from './types.js';

/** A share of the window the model says it has; where none is said, of the fixed size a thread restarts at then. */
const share = (window: number | undefined, part: number): number => Math.round((window ?? FRONT.threadTokens) * part);
/** The size past which a thread lets go of its oldest tool outputs, and the one at which it restarts. */
export const letsGoAt = (window: number | undefined): number => (window === undefined ? FRONT.threadTokens : share(window, FRONT.letGoShare));
export const restartsAt = (window: number | undefined): number => (window === undefined ? FRONT.threadTokens : share(window, FRONT.threadShare));
/** How long a closing thread's account may be: no more than a small window has room for. */
export const accountRoom = (window: number | undefined): number => Math.min(FRONT.accountTokens, share(window, FRONT.accountShare));

/** Asked of a thread about to close, so a fresh one keeps the facts found and not only the turns. */
export const ACCOUNT_ASK = [
  'This conversation restarts now, to keep it short, and the next one starts from what you write here.',
  'Write what it must know to carry on: what the user is working on and wants, the facts found (paths, numbers, times,',
  'names, decisions), what you promised, and what is still open. Short plain lines. Call no tool.',
].join(' ');

/** One turn in words: the line and its answer. `at`: where its line stands in a history kept here. */
export type Carried = { readonly asked: string; readonly said: string; readonly at?: number };

/** Tokens a picture and a PDF's page may cost: the vendors bill them by their size on screen, never by their bytes. */
const PICTURE = 5_000;
const filesIn = (m: ChatMessage): number => (m.role !== 'user' ? 0 : (m.images?.length ?? 0) * PICTURE + (m.pdf === undefined ? 0 : (m.pdf.pages ?? Infinity) * PICTURE));
const wordsIn = (m: ChatMessage): string => (m.role === 'user' ? m.content : JSON.stringify(m));
const sizeOf = (messages: readonly ChatMessage[]): number => messages.reduce((n, m) => n + approxTokens(wordsIn(m)) + filesIn(m), 0);

/** An answer without what its vendor sealed in it: a seal holds only after the history it was made in. One that held
 *  nothing else is nothing now, and no vendor takes an empty answer. */
const unsealed = (m: ChatMessage): readonly ChatMessage[] => {
  if (m.role !== 'assistant') return [m];
  return m.content === '' && m.toolCalls.length === 0 ? [] : [{ role: 'assistant', content: m.content, toolCalls: m.toolCalls }];
};

/** Where the newest turns that fit in `room` begin, each from the line that opened it. Never all of them: a thread that
 *  carried itself whole would be as full as before. Null where not even the newest fits. */
const wholeFrom = (history: readonly ChatMessage[], starts: readonly number[], room: number): number | null => {
  let from: number | null = null;
  for (const at of [...starts].reverse()) {
    const turns = history.slice(at).flatMap(unsealed);
    if (at === starts[0] || sizeOf(turns) > room || picturesFull(turns)) break;
    from = at;
  }
  return from;
};

type Closing = { readonly history: readonly ChatMessage[]; /** Where each turn's line stands in it. */ readonly starts: readonly number[]; readonly recent: readonly Carried[]; readonly account: string; readonly window: number | undefined };
/** What the thread opened in its place starts with: `carry`, for the front of its next line, is null once a history
 *  holds it. `whole`: its turns carried as they were; `words`: those before them, in words. */
type Opening = { readonly history: ChatMessage[]; readonly starts: number[]; readonly recent: Carried[]; readonly carry: string | null; readonly whole: number; readonly words: number };

/** `why`: why it holds none of the thread before it. */
const saidOf = (why: string, account: string, turns: readonly string[]): string | null => {
  const held = account === '' ? [] : ['What it held, in its own words:', account];
  const newest = turns.length === 0 ? [] : ['Its newest turns, oldest first, for context only:', ...turns];
  return held.length + newest.length === 0 ? null : [`This conversation was restarted ${why}.`, ...held, ...newest].join('\n');
};
/** The newest turns in words, inside `room`: the oldest cut first. */
const inWords = (recent: readonly Carried[], room: number): readonly string[] =>
  fitted(recent.slice(-FRONT.recapTurns).map((r) => `- asked: ${r.asked}\n  you said: ${r.said}`), Math.min(FRONT.carryTokens, room));

/** A thread with no history of its own here: its newest turns go in words, in front of the next line. */
export const carriedInWords = (why: string, recent: readonly Carried[], { account = '', window }: { readonly account?: string; readonly window?: number | undefined } = {}): Opening => {
  const turns = inWords(recent, window === undefined ? FRONT.carryTokens : share(window, FRONT.wholeShare));
  return { history: [], starts: [], recent: [], carry: saidOf(why, account, turns), whole: 0, words: turns.length };
};

/** The turns that began at `from`, one after another without their seals, and where each begins now. */
const laidOut = (history: readonly ChatMessage[], from: readonly number[]): { readonly turns: readonly ChatMessage[]; readonly starts: readonly number[] } => {
  const turns: ChatMessage[] = [], starts: number[] = [];
  from.forEach((at, i) => {
    starts.push(turns.length);
    turns.push(...history.slice(at, from[i + 1]).flatMap(unsealed));
  });
  return { turns, starts };
};

const TO_KEEP_SHORT = 'to keep it short';
/** **What a full thread carries over**: its newest turns whole, inside `FRONT.wholeShare` of the window, and what of that is
 *  left for the ones before them in words. A turn too big to fit goes in words, as every turn of a thread not kept here. */
export const carriedOver = (c: Closing): Opening => {
  const room = share(c.window, FRONT.wholeShare), first = wholeFrom(c.history, c.starts, room);
  if (first === null) return carriedInWords(TO_KEEP_SHORT, c.recent, { account: c.account, window: c.window });
  const from = c.starts.filter((at) => at >= first), { turns, starts } = laidOut(c.history, from);
  const words = inWords(c.recent.filter((r) => (r.at ?? 0) < first), room - sizeOf(turns)), said = saidOf(TO_KEEP_SHORT, c.account, words);
  const history = turns.map((m, i): ChatMessage => (i === 0 && m.role === 'user' && said !== null ? { ...m, content: `${said}\n\n${m.content}` } : m));
  const recent = c.recent.flatMap((r) => { const now = starts[from.indexOf(r.at ?? -1)]; return now === undefined ? [] : [{ ...r, at: now }]; });
  return { history, starts: [...starts], recent, carry: null, whole: from.length, words: words.length };
};
