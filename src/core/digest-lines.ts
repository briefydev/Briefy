// One line per thing Briefy decided while nobody was asked, and the one line that counts them (`harness/digest.ts`).
import type { Stamped } from './events.js';
import { listed, plural } from './words.js';

/** How many lines a digest prints unless asked for another number. A digest you scroll is the transcript again, which
 *  is the thing one line per decision exists to avoid. */
export const SHOWN = 40;
/** The most lines one answer holds: it goes to a phone as it is, and Telegram sends a long one as many messages. */
const MOST_SHOWN = 200;
/** How much more the next step shows. */
const MORE = 2;

/** One decision, one line. A decline names what it would have done and the rule that lifts it — "every decline
 *  names its lifting rule" is the whole promise of the item, and a line that omitted it would leave the user
 *  with a refusal and no way out of it. */
export const decisionLine = (e: Stamped): string | null => {
  // **A question the supervisor answered on its merits** (part E item 3) says what it answered and why, because
  // that is the line a person reads before deciding whether to take it back with `^Z`. The event it comes off
  // is the same one `core/undo.ts` walks, so what is printed and what is reversible are one fact (R7).
  if (e.type === 'decision.made') return `#${e.taskId} answered “${e.question}”: ${e.answer} — ${e.reason}`;
  if (e.type === 'decision.reversed') return `#${e.taskId} withdrew “${e.withdrawn}” on “${e.question}”${e.instead === '' ? ' — the question is yours again' : `: ${e.instead} stands instead`}`;
  if (e.type !== 'supervisor.decided') return null;
  const who = e.taskId === '' ? '' : `#${e.taskId} `;
  if (e.outcome === 'parked') return `${who}parked: ${e.what} — “${e.lift}” lets it through`;
  // What was decided says why in its own words; a rule an event stored before rules were text names is not read.
  return `${who}decided: ${e.what}`;
};

/** A park no longer waiting on its lift, said as past: what it named would have let it through then. */
export const parkOverLine = (e: Stamped): string | null => {
  if (e.type !== 'supervisor.decided' || e.outcome !== 'parked') return decisionLine(e);
  return `${e.taskId === '' ? '' : `#${e.taskId} `}parked: ${e.what} — “${e.lift}” would have let it through`;
};

/** **A merge briefy made on its own** (M16 16.4): a decision taken with nobody asked, exactly like the ones
 *  above, and one `^Z` really does put back — so it gets a line here rather than living only in the trace.
 *  Two things are reversible in this digest and they cost different amounts: withdrawing an answer is a
 *  keystroke, and undoing a merge is a commit on your branch. `reversal.ts` reads both off `core/undo.ts`
 *  rather than from the sentence, so the mark is true rather than decorative (R29). */
export const autoLine = (e: Stamped): string | null => {
  if (e.type === 'task.merged' && e.auto) return `#${e.taskId} merged ${e.branch} on its own — nothing was asked`;
  // A lesson noted while the dial asks nobody: no card went up, so nothing waits on the user's answer.
  if (e.type === 'feedback.proposed' && e.asked === false) return `#${e.taskId} noted, not asked: ${e.shall} — for ${e.paths.length === 0 ? `every ${e.mode} task` : e.paths.join(', ')}`;
  // **Every step of a PR**: opened, fixed, answered, learnt, merged, stopped — each one a thing done on
  // GitHub in the user's name, so each one is a line here.
  return e.type === 'task.alert' && e.kind === 'pr' ? `#${e.taskId} ${e.detail}` : null;
};

/** Every decision in this tail, oldest first. */
export const digestLines = (tail: readonly Stamped[]): readonly string[] => tail.flatMap((e) => {
  const line = decisionLine(e) ?? autoLine(e);
  return line === null ? [] : [line];
});

/** How many lines `/decisions` is asked for: none given is the default, a whole number above the most is the most, and
 *  anything else is said, never read as a number it is not. */
export const decisionsAsked = (words: readonly string[]): number | string => {
  const [word = ''] = words;
  if (words.length === 0) return SHOWN;
  return words.length === 1 && /^[1-9]\d*$/u.test(word) ? Math.min(Number(word), MOST_SHOWN) : `usage: /decisions [n] — n is how many of the newest lines to show, a whole number from 1 to ${String(MOST_SHOWN)}`;
};

/** What the digest counted: decisions that stand, parks still waiting on their lift and, among those shown, parks no
 *  longer waiting; withdrawals, the decisions older than those shown, and the other kinds older lines of which were left out. */
export type Tally = { readonly decided: number; readonly parked: number; readonly earlier: number; readonly withdrawn: number; readonly older: number; readonly cut: readonly string[]; readonly shown: number };

/** The other kinds of line, counted as shown. */
const alsoListed = (tail: readonly Stamped[]): readonly string[] => ([
  [tail.filter((e) => e.type === 'task.merged' && e.auto).length, 'merge'],
  [tail.filter((e) => e.type === 'feedback.proposed' && !e.asked).length, 'lesson'],
  [tail.filter((e) => e.type === 'task.alert' && e.kind === 'pr').length, 'PR step'],
] as const).flatMap(([n, one]) => (n === 0 ? [] : [plural(n, one)]));

/** The step that shows more, where one does: twice as many, up to the most one answer holds. */
const moreOf = (shown: number): string => (shown >= MOST_SHOWN ? `${String(MOST_SHOWN)} is the most one answer shows` : `/decisions ${String(Math.min(shown * MORE, MOST_SHOWN))} shows ${shown * MORE <= MOST_SHOWN ? 'twice as many' : 'the most one answer holds'}`);

/** What was left out, and the step that shows more of it. */
const leftOut = (t: Tally): readonly string[] => {
  const what = [...(t.older === 0 ? [] : [plural(t.older, 'older decision')]), ...(t.cut.length === 0 ? [] : [`older ${listed(t.cut)}`])];
  return what.length === 0 ? [] : [`${what.join(' and ')} not listed — ${moreOf(t.shown)}`];
};

/** **The digest's count, read in one go**: what was asked for (decided, parked, withdrawn), then what else is listed,
 *  then what is left out and how to see it. A clause whose count is nought is not said. */
export const digestSummary = (t: Tally, tail: readonly Stamped[]): string => {
  const asked = [
    ...(t.decided === 0 ? [] : [`${String(t.decided)} decided`]), ...(t.parked === 0 ? [] : [`${String(t.parked)} parked, each with what lets it through beside it`]),
    ...(t.earlier === 0 ? [] : [`${plural(t.earlier, 'earlier park')}, no longer waiting`]), ...(t.withdrawn === 0 ? [] : [`${String(t.withdrawn)} withdrawn`]),
  ];
  const also = alsoListed(tail);
  const said = [
    ...asked,
    ...(also.length === 0 ? [] : [`${asked.length === 0 ? 'listed' : 'also listed'}: ${also.join(', ')}`]),
    ...leftOut(t),
  ];
  // Every line shown is of a kind counted above; a count that said nothing under lines would still say how many.
  return said.length === 0 ? `${plural(tail.length, 'line')} listed` : said.join(' · ');
};
