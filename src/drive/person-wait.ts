// The person's time on a goal. While a card or a question waits for them the goal's own limits stand still, up to the
// longest one call may take: past it the CLI that asked has stopped listening, so the card comes down with the goal.
import { withAbort } from '../core/abort.js';
import { GOAL } from '../core/budgets.js';
import type { DriveDeps } from './drive.js';

const MS_PER_S = 1000;

type Asks = Pick<DriveDeps, 'card' | 'question'>;
export type PersonWait = Asks & {
  /** How long the goal has waited for answers so far. */
  readonly ms: () => number;
  /** The last answer took long enough for the page to have moved under it. */
  readonly long: () => boolean;
};

export const personWait = (d: Asks & Pick<DriveDeps, 'log' | 'words'>): PersonWait => {
  const ends = Date.now() + GOAL.callMs;
  let ms = 0, last = 0;
  const waited = async <T>(ask: (signal: AbortSignal) => Promise<T>, unanswered: T): Promise<T> => {
    const from = Date.now(), over = new AbortController();
    const timer = setTimeout(() => { over.abort(); }, Math.max(0, ends - from));
    try {
      return await withAbort(ask(over.signal), over.signal);
    } catch (cause) {
      if (over.signal.aborted) return unanswered;
      throw cause;
    } finally {
      clearTimeout(timer);
      last = Date.now() - from;
      ms += last;
      if (last >= GOAL.rereadMs) d.log(`${d.words.hands}: waited ${String(Math.round(last / MS_PER_S))} s for an answer, which the goal's time does not count`);
    }
  };
  return {
    card: (req) => waited((signal) => d.card(req, signal), 'unanswered'),
    question: (what) => waited((signal) => d.question(what, signal), ''),
    ms: () => ms,
    long: () => last >= GOAL.rereadMs,
  };
};
