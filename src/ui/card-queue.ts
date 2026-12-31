// The cards this client walks, closes and takes back before the daemon has said anything (drive row 10). Moved out of
// `state.ts`, which is held to three hundred lines, unchanged.
import type { Stamped } from '../core/events.js';
import { isHere } from './repo-name.js';
import type { Question, Screen } from './state.js';
import { wordOf } from './card-model.js';
import { seenWords } from '../core/seen-card.js';

/** What is said of a card that a registered phone, `from`, answered. */
export const answeredOn = (card: Question | undefined, answer: string, from: string): string => `Answered “${wordOf(card, answer)}” on ${from}${card === undefined ? '' : `: ${card.text}`}`;

/** Whether a card is this window's to open: its repo's, the machine's, or one a call of its own chat raised about another
 *  folder — a project being made has no window yet. Any call of the chat's: a git card outlives the turn that raised it. */
const opensHere = (s: Screen, q: Question): boolean =>
  isHere(s.folder, q.repo) || (q.callId !== undefined && s.lines.some((l) => l.kind === 'call' && l.callId === q.callId));

/** Questions restored from `status` on connect, so a client that reconnects can still answer. The daemon's list
 *  is the whole truth of what is open, so nothing is left closing: a card it still names is open again. */
export const restoreQuestions = (s: Screen, questions: readonly Question[]): Screen => ({ ...s, questions: questions.filter((q) => opensHere(s, q)), elsewhere: questions.filter((q) => !opensHere(s, q)), closing: [] });

/** A permission card's detail as the request says it: its plain line and the CLI's words where the daemon sent them. */
export const permissionDetail = (e: Extract<Stamped, { type: 'permission.request' }>): NonNullable<Question['detail']> =>
  ({ who: e.workerId, run: e.what, reach: e.blastRadius, reversible: e.reversible, ...(e.why === undefined ? {} : { why: e.why }), ...seenWords(e) });

/** A card is its id: the permission request and the question that answers it are one card, so the second one to
 *  arrive must not double it — the request carries the fuller text, so it wins (R27 session), and the question carries
 *  the answers the gate takes, so its options win. */
export const withQuestion = (s: Screen, q: Question, onSeen: 'replace' | 'keep'): Screen => {
  const list = opensHere(s, q) ? 'questions' : 'elsewhere';
  const seen = s[list].find((x) => x.questionId === q.questionId);
  const asked = onSeen === 'keep' ? q : seen, costs = asked?.consequences;
  const card = seen === undefined || asked === undefined ? q : { ...(onSeen === 'keep' ? seen : q), options: asked.options, ...(costs === undefined ? {} : { consequences: costs }) };
  return { ...s, [list]: seen === undefined ? [...s[list], card] : s[list].map((x) => (x === seen ? card : x)) };
};

/** The card is settled: gone from the open list and from the closing one alike, whichever it was on. */
export const without = (s: Screen, questionId: string): Screen => ({ ...s, questions: s.questions.filter((q) => q.questionId !== questionId), elsewhere: s.elsewhere.filter((q) => q.questionId !== questionId), closing: s.closing.filter((q) => q.questionId !== questionId) });

/** Every open card this window knows of, whichever repo raised it. */
export const openCards = <Q>(s: { readonly questions: readonly Q[]; readonly elsewhere: readonly Q[] }): readonly Q[] => [...s.questions, ...s.elsewhere];
/** …and those a move takes along: each names its repo, so the window it lands on sorts it again. */
export const carriedFrom = (s: Pick<Screen, 'questions' | 'elsewhere'>): readonly Question[] => openCards(s).filter((q) => q.repo !== undefined);

/** `→` on a card with more waiting (2026-09-25): the head goes to the back and the next card is shown; `←`
 *  (`back`) brings the last one to the front, so the two walk the queue both ways and meet again. */
export const deferCard = (s: Screen, o: { readonly back: boolean }): Screen => {
  const last = s.questions.at(-1);
  const [first, ...rest] = s.questions;
  if (first === undefined || last === undefined || rest.length === 0) return s;
  return { ...s, questions: o.back ? [last, ...s.questions.slice(0, -1)] : [...rest, first] };
};

/** **The answer has gone out**: the card closes here rather than waiting for the daemon to say so. It is not
 *  forgotten — it is kept aside, because the event that settles it still names it and a refusal brings it back. */
export const cardSent = (s: Screen, questionId: string): Screen => {
  const card = s.questions.find((q) => q.questionId === questionId);
  return card === undefined ? s : { ...s, questions: s.questions.filter((q) => q.questionId !== questionId), closing: [...s.closing, card] };
};

/** **The daemon refused the answer**, so the card is still somebody's to answer: it goes back where it stood,
 *  at the head, and `say` has already put the reason in the conversation. An answer that vanished with the card
 *  it was meant for is the defect this whole path exists to stop. */
export const cardKept = (s: Screen, questionId: string): Screen => {
  const card = s.closing.find((q) => q.questionId === questionId);
  return card === undefined ? s : { ...s, questions: [card, ...s.questions], closing: s.closing.filter((q) => q.questionId !== questionId) };
};

// **How long the chat's own cards waited on you**, or a turn that sat an hour on an unanswered git card would end "✻
// Worked for 58m35s". The screen times each of the chat's cards from the event that put it up to the
// one that took it down, whatever path did either, and a turn's worked time leaves that out (`state.ts ended`). A turn
// that goes on working beside an open card is not waiting on it, so its wait is what follows its last sign of work.

/** What this reads of a screen: its open cards, and the waits kept so far. */
type Card = { readonly questionId: string; readonly taskId?: string } & Raised;
type Waiting = { readonly questions: readonly Card[]; readonly elsewhere: readonly Card[]; readonly waits?: readonly Wait[] };
/** Who raised a card: its repo, the chat's call it asks leave for, and the chat's turn it was raised in. */
type Raised = { readonly repo?: string; readonly callId?: string; readonly turnId?: string };

/** One of the chat's cards, up from `from` until `to` (null: still up). */
export type Wait = Raised & { readonly id: string; readonly from: number; readonly to: number | null; /** Each turn's last sign of work while the card was up (`turnOf`). */ readonly worked?: Readonly<Record<string, number>> };
/** A turn's name here: turn ids are each repo's own. */
const turnOf = (e: { readonly turnId: string; readonly repo?: string | undefined }): string => `${e.repo ?? ''}\u0000${e.turnId}`;
/** What a turn says only while it works: a call goes out or comes back, or the model thinks or writes. */
const WORK: ReadonlySet<string> = new Set(['tool.called', 'tool.result', 'turn.delta', 'turn.thinking', 'turn.calling']);
const workedOn = <S extends Waiting>(s: S, e: Stamped): S => {
  if (!WORK.has(e.type) || !('turnId' in e) || typeof e.turnId !== 'string' || s.waits?.some((w) => w.to === null) !== true) return s;
  const turn = turnOf({ turnId: e.turnId, repo: e.repo });
  return { ...s, waits: s.waits.map((w) => (w.to === null ? { ...w, worked: { ...w.worked, [turn]: e.at } } : w)) };
};
/** How long, between `from` and `to`, at least one of the chat's cards was up: overlapping cards count once. */
const waitedIn = (waits: readonly Wait[], from: number, to: number): number => {
  const spans = waits.map((w) => [Math.max(from, w.from), Math.min(to, w.to ?? to)] as const).filter(([a, b]) => b > a).sort((x, y) => x[0] - y[0]);
  let total = 0;
  let end = from;
  for (const [a, b] of spans) {
    total += Math.max(0, b - Math.max(a, end));
    end = Math.max(end, b);
  }
  return total;
};
/** How many closed waits are kept: enough for any turn still open, never a growing list. */
const KEPT_WAITS = 32;
/** The chat's cards that came or went with this event, timed by it: whatever path put a card up or took it down. */
export const timedWaits = <S extends Waiting>(was: S, now: S, e: Stamped): S => {
  if (was.questions === now.questions && was.elsewhere === now.elsewhere) return workedOn(now, e);
  const { at } = e;
  const up = new Map(openCards<Card>(now).filter((q) => q.taskId === undefined).map((q) => [q.questionId, q]));
  const kept = was.waits ?? [];
  const closed = kept.map((w) => (w.to === null && !up.has(w.id) ? { ...w, to: at } : w));
  const known = new Set(kept.map((w) => w.id));
  const opened = [...up].filter(([id]) => !known.has(id)).map(([id, q]): Wait => ({ id, from: at, to: null, ...(q.repo === undefined ? {} : { repo: q.repo }), ...(q.callId === undefined ? {} : { callId: q.callId }), ...(q.turnId === undefined ? {} : { turnId: q.turnId }) }));
  const waits = [...closed, ...opened];
  const open = waits.filter((w) => w.to === null);
  return { ...now, waits: [...waits.filter((w) => w.to !== null).slice(-KEPT_WAITS), ...open] };
};

/** A turn's worked time, and the time its own cards waited on you within it, apart: absent where none waited. */
export const workedOf = (s: Pick<Screen, 'lines' | 'waits'>, e: { readonly turnId: string; readonly totalMs: number; readonly at: number; readonly repo?: string | undefined }): { readonly ms: number; readonly waited?: number } => {
  const start = e.at - e.totalMs;
  // Every repo's cards reach every window and turn ids are counted per repo, so a card is this turn's where it names both.
  // A card about another folder is still this turn's where one of its calls raised it: a project it is making. One that
  // names neither held up no turn.
  const calls = new Set(s.lines.flatMap((l) => (l.kind === 'call' && l.turnId === e.turnId ? [l.callId] : [])));
  const own = (w: Wait): boolean => (w.turnId === e.turnId && w.repo === e.repo) || (w.callId !== undefined && calls.has(w.callId));
  // Only cards put up during the turn: one left open from an earlier turn, or from before a restart, is not this turn
  // waiting on you, and counted, it leaves every later turn no worked time.
  const idle = (s.waits ?? []).filter((w) => w.from >= start && own(w)).map((w) => ({ ...w, from: Math.max(w.from, w.worked?.[turnOf(e)] ?? w.from) }));
  const waited = Math.min(e.totalMs, waitedIn(idle, start, e.at));
  return { ms: e.totalMs - waited, ...(waited > 0 ? { waited } : {}) };
};
