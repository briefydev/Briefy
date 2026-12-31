// What a full thread hands the one opened in its place: its own account of itself, then its newest turns as they were —
// what was typed, the calls and all they read — as many as fit, and the ones before them in words.
import { FRONT } from '../core/budgets.js';
import type { Stamped, TurnKind } from '../core/events.js';
import { valuesOf } from '../core/result.js';
import { approxTokens, fitted } from '../core/tokens.js';
import { recentIn } from '../memory/chats.js';
import type { Store } from '../memory/store.js';
import type { EventWindow } from '../memory/store-events.js';
import { picturesFull } from './picture.js';
import type { ChatMessage, Launch } from './types.js';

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
export type Carried = { readonly asked: string; readonly said: string; readonly at?: number | undefined; /** Who sent the line, when not the person's own composer. */ readonly from?: string | undefined; /** Which of the chat's two sessions answered it, where it has two. */ readonly launch?: Launch | undefined; /** A turn of the chat's own, told nothing of the other session's. */ readonly unasked?: true; /** It ended on an error, maybe before its session had its line or what stood in front of it. */ readonly failed?: true; /** How many pictures its line brought. */ readonly pictures?: number | undefined; /** Whose conversation it is in: the CLI's own word (`Candidate.saves`), or the model's row where its CLI saves none. */ readonly by?: string | undefined; /** Who answered it, where that is not the reader. */ readonly teller?: string | undefined };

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
/** A line's pictures are named, never sent again: the model can ask for one. */
const picturesOf = ({ pictures = 0 }: Carried): string => (pictures === 0 ? '' : ` (with ${String(pictures)} ${pictures === 1 ? 'picture' : 'pictures'}, not sent again)`);
/** The newest turns in words, inside `room`: the oldest cut first. */
const inWords = (recent: readonly Carried[], room: number): readonly string[] =>
  fitted(recent.slice(-FRONT.recapTurns).map((r) => `- asked${r.from === undefined ? '' : ` (from ${r.from})`}${picturesOf(r)}: ${r.asked}\n  ${r.teller ?? 'you'} said: ${r.said}`), Math.min(FRONT.carryTokens, room));

/** The rows a turn is read back from. */
const TURN_ROWS: readonly string[] = ['turn.started', 'turn.delta', 'turn.done', 'turn.error'];
/** How many of those rows are read back at boot: a turn is three once its words are packed (`store-events.ts`). */
const RECAP_ROWS = 400;
const afterStart = (e: Stamped): e is Extract<Stamped, { type: 'turn.delta' | 'turn.done' | 'turn.error' }> => e.type === 'turn.delta' || e.type === 'turn.done' || e.type === 'turn.error';
/** A turn's launch as its row says it: none this version knows is none. */
const launchIn = (kept: unknown): Launch | undefined => (kept === 'sandbox' || kept === 'yours' ? kept : undefined);
type Reading = Carried & { readonly turnId: string };

/** One row read onto the chat turn it belongs to: a start opens one and closes whatever was open; words grow it; `done`
 *  keeps it, and so does an error, said as one, so the line is not lost nor taken for a turn that changed nothing. */
const readRow = (open: Reading | null, e: Stamped, keep: (turn: Carried) => void): Reading | null => {
  if (e.type === 'turn.started') return e.kind === 'chat' ? { turnId: e.turnId, asked: e.input, said: '', from: e.from, launch: launchIn(e.launch) } : null;
  if (!afterStart(e) || open?.turnId !== e.turnId) return open;
  if (e.type === 'turn.delta') return { ...open, said: open.said + e.text };
  if (e.type === 'turn.done') keep(open);
  else if (e.moved !== true) keep({ ...open, failed: true, said: `${open.said}${open.said === '' ? '' : ' '}(this turn failed: ${e.message})` });
  return null;
};

type Chosen = { readonly id: string; readonly saves?: string | undefined };
/** The word a model's turns are known by: the one its CLI saves conversations under, which its other models share. */
export const wordOf = ({ id, saves }: Chosen): string => saves ?? id;
/** The rows that say which model the chat was on, and whose conversation that is. */
const WHO_ROWS: readonly string[] = ['front.selected', 'front.saved'];
/** Which row's model belongs to which CLI's conversation, by what was saved while the chat was on it. */
const savesIn = (rows: readonly Stamped[], now: Chosen | undefined): ReadonlyMap<string, string> => {
  const saves = new Map<string, string>(now === undefined ? [] : [[now.id, wordOf(now)]]);
  let on: string | null = null;
  for (const e of rows) {
    if (e.type === 'front.selected') on = e.candidate;
    else if (e.type === 'front.saved' && on !== null) saves.set(on, e.by);
  }
  return saves;
};

/** The turns those rows hold, oldest first, each with who answered it where the rows say. `now`: the model the chat is on. */
export const answeredIn = (rows: readonly Stamped[], now?: Chosen): Carried[] => {
  const turns: Carried[] = [], saves = savesIn(rows, now);
  let open: Reading | null = null, by: string | undefined;
  for (const e of rows) {
    if (e.type === 'front.selected') by = saves.get(e.candidate) ?? e.candidate;
    else if (e.type === 'front.saved') ({ by } = e);
    else open = readRow(open, e, (turn) => turns.push({ ...turn, by }));
  }
  return turns;
};
/** The newest turns of the conversation that began at `start`. Who answered may have been settled before it. */
export const turnsKept = (store: Pick<Store, 'recent'>, start: readonly EventWindow[], now: Chosen): Carried[] => {
  const rows = [...valuesOf(store.recent(WHO_ROWS, RECAP_ROWS)), ...valuesOf(recentIn(store, { types: TURN_ROWS, limit: RECAP_ROWS }, start))];
  return answeredIn(rows.toSorted((a, b) => a.seq - b.seq), now);
};

/** The row of the conversation `by` saved last in the chat `start` reads, whatever another CLI saved after it: never one
 *  of another chat, whose session and totals are not this one's. */
export const lastSaved = (store: Pick<Store, 'recent'>, by: string, { folder, start }: { readonly folder?: string; readonly start: readonly EventWindow[] }): Stamped | undefined =>
  valuesOf(recentIn(store, { types: ['front.saved'], limit: RECAP_ROWS, repo: folder }, start)).findLast((e) => e.type === 'front.saved' && e.by === by);

const BESIDE = 'This chat also answered these lines, in its other session. Oldest first, for context only:';
const ELSEWHERE = 'This chat also answered these lines since your last answer here, on another CLI or model or in its other session. Oldest first, for context only:';
const UNSURE = 'This chat’s newest lines. Who answered some of them is not known, so you may have them already. Oldest first, for context only:';
const ANEW = 'This session of the chat is new and holds none of its earlier lines. Its newest turns, oldest first, for context only:';
type Reader = { readonly launch: Launch; readonly holds: boolean; readonly by: string | undefined };
const sameSession = (t: Carried, { launch }: Reader): boolean => (t.launch === 'yours') === (launch === 'yours');
/** Whether a turn is in the reader's conversation; null where the rows do not say who answered it. */
const isOwn = (t: Carried, to: Reader): boolean | null => (!sameSession(t, to) ? false : t.by === undefined && to.by !== undefined ? null : t.by === to.by);
/** A turn as the reader is told it: which session it was in, where it holds nothing and so its own lines stand beside
 *  the other's, and who answered, where that was another. */
const placed = (t: Carried, to: Reader): Carried => ({
  ...t,
  ...(!to.holds && t.from === undefined && !sameSession(t, to) ? { from: 'the chat’s other session' } : {}),
  ...(t.by !== undefined && to.by !== undefined && t.by !== to.by ? { teller: t.by } : {}),
});
const headOf = (missed: readonly Carried[], to: Reader): string => {
  if (!to.holds) return ANEW;
  if (missed.some((t) => isOwn(t, to) === null)) return UNSURE;
  return missed.some((t) => placed(t, to).teller !== undefined) ? ELSEWHERE : BESIDE;
};
/** **What a session was not told of the turns others answered**, the chat's other session or another CLI: all since the
 *  last line it answered itself, a failed one not counted, or every one where its conversation holds none (`holds`).
 *  Null where there is none. */
const besides = (turns: readonly Carried[], to: Reader): string | null => {
  const from = to.holds ? turns.findLastIndex((t) => isOwn(t, to) === true && t.unasked !== true && t.failed !== true) + 1 : 0;
  const missed = turns.slice(from).filter((t) => !to.holds || isOwn(t, to) !== true);
  if (missed.length === 0) return null;
  const said = inWords(missed.map((t) => placed(t, to)), FRONT.carryTokens), left = missed.length - said.length;
  return [headOf(missed, to), ...(left > 0 ? [`(${String(left)} older left out: the user has them on screen)`] : from === 0 && turns.length >= FRONT.recapTurns ? ['(any older ones are left out: the user has them on screen)'] : []), ...said].join('\n');
};

/** What goes in front of a line: a new thread's recap, or what this session was not told of the others' turns. A turn the
 *  chat takes by itself as the person is told nothing of it: another sender's words wait for a line the person types. */
export const carriedTo = (s: { readonly carry: string | null; readonly recent: readonly Carried[]; readonly candidate?: Chosen }, t: { readonly bare?: string; readonly kind: TurnKind; readonly launch?: Launch; readonly holds?: boolean }): string | null => {
  if (t.bare !== undefined) return null;
  if (t.launch === undefined || (t.launch === 'sandbox' && s.carry !== null)) return s.carry;
  return t.launch === 'yours' && t.kind === 'event' ? null : besides(s.recent, { launch: t.launch, holds: t.holds !== false, by: s.candidate === undefined ? undefined : wordOf(s.candidate) });
};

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
