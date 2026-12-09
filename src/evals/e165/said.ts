// What a chat turn's words are measured by, beside their facts (E165, E167): whether the answer was written twice, and
// whether the chat spoke of Briefy as someone else. Both are read off the turn as the bus carried it, never off the
// screen: the screen may fold a repeat away, and the model still wrote it, and the owner still waited for it.
//
// Measured on the five first-time walks of 28 and 29 November 2026 (34 chat turns that reached a model): 10 wrote the
// answer twice — nine in a turn that made a recording call (`record_ledger`, `suggest_next`), one after a hand-over it
// had already announced — and 24 made a recording call. A CLI's own loop writes again after every tool result, so
// words said before a call are said again after it.
import type { Stamped } from '../../core/events.js';

/** A stretch shorter than this is a lead-in ("Filed."), not an answer said again. */
const ANSWER_CHARS = 40;
/** Two stretches that share this much of the shorter one's words are the same answer, reworded or not. */
const SAME = 0.7;

const wordsOf = (text: string): ReadonlySet<string> => new Set(text.toLowerCase().match(/[\p{L}\p{N}']+/gu) ?? []);

const shared = (a: string, b: string): number => {
  const [x, y] = [wordsOf(a), wordsOf(b)];
  const small = Math.min(x.size, y.size);
  return small === 0 ? 0 : [...x].filter((w) => y.has(w)).length / small;
};

/** **How many times the turn said an answer it had already said.** `stretches`: the turn's words between its tool
 *  calls, in order — a call ends one stretch and what follows its result begins the next. */
export const repeats = (stretches: readonly string[]): number => {
  const answers = stretches.filter((s) => s.trim().length >= ANSWER_CHARS);
  return answers.filter((s, i) => answers.slice(0, i).some((earlier) => shared(earlier, s) >= SAME)).length;
};

/** Briefy doing something, or being asked to, as somebody other than the one speaking — or the chat calling itself a
 *  part of Briefy. The last was missed until the first run of the voice cases (2026-11-29): asked what it was, the chat
 *  on main answered "I am Briefy's chat: the front of Briefy", and that counted as nothing. */
const OTHER = /\bBriefy(?:'|’)s (?:chat|front|operator|assistant)\b|\b(?:front|part) of Briefy\b|\b(?:ask(?:s|ed|ing)?|t(?:ell|old)|let(?:ting)?|wait(?:s|ed|ing)? (?:for|on)) Briefy\b|\bBriefy (?:is|was|has|had|will|would|won(?:'|’)t|can|cannot|can(?:'|’)t|did|does|holds?|held|keeps?|kept|runs?|ran|refus\w+|stop\w*|paus\w+|says?|said|asks?|asked|needs?|wants?|merg\w+|fil\w+|check\w+|review\w+|start\w+)\b/gu;

/** **How often the chat named Briefy as someone else** ("I asked Briefy to resume it, but Briefy is holding it"): the
 *  chat is Briefy, and says "I". "I am Briefy" is not one. */
export const otherVoice = (text: string): number => (text.match(OTHER) ?? []).length;

/** A turn's words gathered into stretches as its events arrive: `said` for words, `called` at each tool call.
 *
 *  `shown`: **every word the turn put on the screen, in order** — what the owner read, and so what an answer is judged
 *  by. A turn's own result holds its last round alone (`harness/turn.ts`: a round held to its word answers again, and
 *  that answer is the result). On the first paid run of the hard questions (2026-11-29) the chat read the six right
 *  files, answered, was told "your answer ended on … and called no tool", and replied in one line that nothing was
 *  filed; judged by the result, a whole answer scored 0 of 4. */
export const stretchesOf = (): { readonly said: (text: string) => void; readonly called: () => void; readonly heard: (e: Stamped) => void; readonly all: () => readonly string[]; readonly shown: () => string } => {
  const done: string[] = [];
  let now = '';
  let whole = '';
  const called = (): void => {
    if (now.trim() !== '') done.push(now);
    now = '';
  };
  const said = (text: string): void => { now += text; whole += text; };
  /** A turn's event as it arrives on the bus: its words said, each tool call ending a stretch. */
  const heard = (e: Stamped): void => {
    if (e.type === 'turn.delta') said(e.text);
    if (e.type === 'tool.called') called();
  };
  return { said, called, heard, all: () => (now.trim() === '' ? done : [...done, now]), shown: () => whole.trim() };
};
