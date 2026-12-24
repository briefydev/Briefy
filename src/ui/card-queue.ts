// The cards this client walks, closes and takes back before the daemon has said anything (drive row 10). Moved out of
// `state.ts`, which is held to three hundred lines, unchanged.
import type { Screen } from './state.js';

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

// **How long the chat's own cards waited on you** (owner's walk, 2026-12-04): a turn that sat an hour on an unanswered
// git card ended "✻ Worked for 58m35s". The screen times each of the chat's cards from the event that put it up to the
// one that took it down, whatever path did either, and a turn's worked time leaves that out (`state.ts ended`).

/** What this reads of a screen: its open cards, and the waits kept so far. */
type Waiting = { readonly questions: readonly ({ readonly questionId: string; readonly taskId?: string } & Raised)[]; readonly waits?: readonly Wait[] };
/** Who raised a card: its repo, and the chat's call it asks leave for. */
type Raised = { readonly repo?: string; readonly callId?: string };

/** One of the chat's cards, up from `from` until `to` (null: still up). */
export type Wait = Raised & { readonly id: string; readonly from: number; readonly to: number | null };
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
export const timedWaits = <S extends Waiting>(was: S, now: S, at: number): S => {
  if (was.questions === now.questions) return now;
  const up = new Map(now.questions.filter((q) => q.taskId === undefined).map((q) => [q.questionId, q]));
  const kept = was.waits ?? [];
  const closed = kept.map((w) => (w.to === null && !up.has(w.id) ? { ...w, to: at } : w));
  const known = new Set(kept.map((w) => w.id));
  const opened = [...up].filter(([id]) => !known.has(id)).map(([id, q]): Wait => ({ id, from: at, to: null, ...(q.repo === undefined ? {} : { repo: q.repo }), ...(q.callId === undefined ? {} : { callId: q.callId }) }));
  const waits = [...closed, ...opened];
  const open = waits.filter((w) => w.to === null);
  return { ...now, waits: [...waits.filter((w) => w.to !== null).slice(-KEPT_WAITS), ...open] };
};

/** A turn's worked time, and the time its own cards waited on you within it, apart: absent where none waited. */
export const workedOf = (s: Pick<Screen, 'lines' | 'waits'>, e: { readonly turnId: string; readonly totalMs: number; readonly at: number; readonly repo?: string | undefined }): { readonly ms: number; readonly waited?: number } => {
  const start = e.at - e.totalMs;
  // Every repo's cards reach every window, and another chat's card holds nothing here. A card about another folder is
  // still this turn's where one of its calls raised it: a project it is making.
  const calls = new Set(s.lines.flatMap((l) => (l.kind === 'call' && l.turnId === e.turnId ? [l.callId] : [])));
  const own = (w: Wait): boolean => w.repo === e.repo || (w.callId !== undefined && calls.has(w.callId));
  // Only cards put up during the turn: one left open from an earlier turn, or from before a restart, is not this turn
  // waiting on you, and counted, it leaves every later turn no worked time.
  const waited = Math.min(e.totalMs, waitedIn((s.waits ?? []).filter((w) => w.from >= start && own(w)), start, e.at));
  return { ms: e.totalMs - waited, ...(waited > 0 ? { waited } : {}) };
};
