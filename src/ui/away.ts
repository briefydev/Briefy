// The away digest (§12 phase 2). Coming back to a terminal that has been working for ten minutes should be one
// sentence, not a transcript to scroll. This is that sentence: what finished, what failed, what is waiting for
// you, how long you were gone — and, since P16, what the light workers cost against what a full one costs here.
//
// It is deliberately one line. Anything longer is the transcript, which is still there.
import { plural, stoppedBy } from '../core/words.js';
import { kOf } from './paint/units.js';
import type { Stamped } from '../core/events.js';

const MS_PER_MINUTE = 60_000;
/** Below this, you did not go anywhere: switching windows for a moment is not being away. */
const AWAY_MS = 120_000;

export type Away = { readonly done: number; readonly failed: number; readonly waiting: number; readonly merged: number };

export const emptyAway = (): Away => ({ done: 0, failed: 0, waiting: 0, merged: 0 });

/** What one event adds to the tally. A question answered while you were away takes its card back off it. */
export const awayReducer = (a: Away, e: Stamped): Away => {
  if (e.type === 'task.done') return { ...a, done: a.done + 1 };
  if (e.type === 'task.failed') return stoppedBy(e.message) === null ? { ...a, failed: a.failed + 1 } : a;
  if (e.type === 'task.paused') return { ...a, waiting: a.waiting + 1 };
  if (e.type === 'task.merged') return { ...a, merged: a.merged + 1 };
  if (e.type === 'question.asked') return { ...a, waiting: a.waiting + 1 };
  return e.type === 'question.answered' ? { ...a, waiting: Math.max(0, a.waiting - 1) } : a;
};

/** What finished tasks of one kind have cost, in this session's own numbers. */
type Spent = { readonly tasks: number; readonly tokens: number };

/** The two populations the saved-tokens line compares (P16), and the tasks still running that will join one of
 *  them. **Both halves are measured**: every token in them came off a `worker.usage` event a provider counted,
 *  so the line compares two things that happened here rather than guessing what the other worker would have
 *  spent. That is the whole reason it is shaped this way — an estimate written where a measurement belongs is
 *  the one thing R23 forbids outright.
 *
 *  It outlives an away window on purpose. The tally is cleared every time you look away; this is not, or a repo
 *  would have to finish one light task and one full task inside the same ten minutes to say anything at all. */
export type Ledger = { readonly light: Spent; readonly full: Spent; readonly running: Readonly<Record<string, { readonly light: boolean; readonly tokens: number }>> };

const NOTHING: Spent = { tasks: 0, tokens: 0 };

export const emptyLedger = (): Ledger => ({ light: NOTHING, full: NOTHING, running: {} });

const plus = (s: Spent, tokens: number): Spent => ({ tasks: s.tasks + 1, tokens: s.tokens + tokens });

const landed = (l: Ledger, taskId: string): Ledger => {
  const run = l.running[taskId];
  if (run === undefined) return l;
  const running = Object.fromEntries(Object.entries(l.running).filter(([id]) => id !== taskId));
  return run.light ? { ...l, light: plus(l.light, run.tokens), running } : { ...l, full: plus(l.full, run.tokens), running };
};

/** Which worker took a task, and what it spent. A task that starts again — a rotation, or P16's re-placement —
 *  keeps the tokens already spent on it and takes the new worker's kind, because that is what the task turns out
 *  to have been: a re-placed task is a full worker's task that a light one started. */
export const ledgerReducer = (l: Ledger, e: Stamped): Ledger => {
  if (e.type === 'task.started') return { ...l, running: { ...l.running, [e.taskId]: { light: e.light, tokens: l.running[e.taskId]?.tokens ?? 0 } } };
  if (e.type === 'worker.usage') {
    const run = l.running[e.taskId];
    return run === undefined ? l : { ...l, running: { ...l.running, [e.taskId]: { ...run, tokens: run.tokens + e.usage.input + e.usage.output } } };
  }
  return e.type === 'task.done' || e.type === 'task.failed' || e.type === 'task.paused' ? landed(l, e.taskId) : l;
};

/** How many tokens the light workers came in under this repo's own average task, or null when there is nothing
 *  honest to say — no light task yet, no full task to measure it against, or light came out no cheaper. An
 *  average over one task is still an average of something that happened; an average over none is invented. */
export const savedTokens = (l: Ledger): number | null => {
  if (l.light.tasks === 0 || l.full.tasks === 0) return null;
  const saved = Math.round((l.full.tokens / l.full.tasks) * l.light.tasks - l.light.tokens);
  return saved > 0 ? saved : null;
};

/** The one line, or null when nothing happened worth saying. `saved` is the ledger's number, said as the
 *  comparison it is rather than as a claim about a task that never ran. */
export const awayLine = (a: Away, awayMs: number, saved: number | null = null): string | null => {
  const parts = [
    ...(a.done > 0 ? [`${plural(a.done, 'task')} finished`] : []),
    ...(a.merged > 0 ? [`${String(a.merged)} merged`] : []),
    ...(a.failed > 0 ? [`${plural(a.failed, 'task')} failed`] : []),
    ...(a.waiting > 0 ? [`${plural(a.waiting, 'card')} waiting for you`] : []),
    ...(saved === null ? [] : [`light workers saved ${kOf(saved)} against this repo's average task`]),
  ];
  if (parts.length === 0 || awayMs < AWAY_MS) return null;
  return `while you were away · ${String(Math.round(awayMs / MS_PER_MINUTE))} min · ${parts.join(' · ')}`;
};

/** The window's own focus, kept: away when it goes, and the one line owed when it comes back (§12 phase 2).
 *  The loop held the two mutable halves of this beside everything else it holds; they belong with the tally. */
export const createAway = (): { readonly changed: (focused: boolean) => string | null; readonly saw: (e: Stamped) => void } => {
  let since = 0;
  let tally = emptyAway();
  // The session's, not the window's (P16): the only half of the line that needs more than ten minutes of
  // history to mean anything, so the only half `changed` leaves alone.
  let ledger = emptyLedger();
  return {
    saw: (e) => {
      tally = awayReducer(tally, e);
      ledger = ledgerReducer(ledger, e);
    },
    changed: (focused) => {
      if (!focused) {
        if (since === 0) { since = Date.now(); tally = emptyAway(); }
        return null;
      }
      if (since === 0) return null;
      const line = awayLine(tally, Date.now() - since, savedTokens(ledger));
      since = 0;
      tally = emptyAway();
      return line;
    },
  };
};
