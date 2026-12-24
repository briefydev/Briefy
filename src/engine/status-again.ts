// **A `status` read that failed is said, and read again** (front-door E2, docs/research/front-door-2026-10-27.md C2/C3): on
// attach the room's open cards and the lines waiting for the conversation come from `status` alone (`attach.ts statusOr`).
// A read that failed — a daemon busy past the call's clock, a socket error — left both empty and said nothing, so a card
// waiting on you was not on the screen and the follow-ups box read as if nothing waited. Now the room says the read
// failed, with when, and asks again a few times, further apart each time; the first answer puts the cards and the
// waiting lines back where they belong. A room moved to another repo meanwhile stops asking: that repo read its own.
import { statusResult } from '../core/rpc.js';
import { localTime } from '../core/time.js';
import { questionOf } from './attach.js';
import { readyOf } from '../ui/screens/planning-goals.js';
import { askedNames } from '../ui/forms.js';
import { openCards } from '../ui/card-queue.js';
import type { Session } from './session.js';

/** What the room says of a read that failed, and of one that came back. */
/** Asked again after 2 s, then twice as long each time up to 30 s, five times in all — about a minute — then left to a
 *  reopen. */
const FIRST_MS = 2_000;
const MOST_MS = 30_000;
const TRIES = 5;
const GROWTH = 2;

const statusLostLine = (error: string, at: number): string =>
  `status did not answer at ${localTime(at)} (${error}) — open cards may be missing; asking again`;
const STILL_LOST = 'status still did not answer — open cards may be missing; reopen briefy to read them';
export const statusBackLine = (cards: number): string => `status answered${cards === 0 ? '' : ` — ${String(cards)} open card${cards === 1 ? '' : 's'} back`}`;

/** Say the read that failed, then read again until one answers, the session leaves `repo`, or the tries run out. */
export const statusAgain = (s: Pick<Session, 'dispatch' | 'setExtra' | 'state' | 'props' | 'set'>, lost: { readonly error: string; readonly at: number }, repo: string): void => {
  s.dispatch({ type: 'local.note', text: statusLostLine(lost.error, lost.at), failed: true });
  const ask = (n: number): void => {
    if (n >= TRIES) {
      s.dispatch({ type: 'local.note', text: STILL_LOST, failed: true });
      return;
    }
    setTimeout(() => {
      if (s.state().attached.repo !== repo) return;
      void s.props.client.call('status').then((r) => {
        if (s.state().attached.repo !== repo) return;
        const read = statusResult.safeParse(r.ok ? r.value : null);
        if (!read.success) { ask(n + 1); return; }
        const cards = read.data.pending.map((q) => questionOf(q));
        s.setExtra((x) => ({ ...x, waiting: read.data.waiting, day: read.data.day ?? null }));
        // The goals waiting on your merge come back with it: `status` is where a room reads them (`readyGoals`).
        s.set({ watched: { ...s.state().watched, ready: readyOf(read.data.ready) }, screen: askedNames(s.state().screen, read.data.asks) });
        const open = openCards(s.state().screen);
        if (cards.length > 0) s.dispatch({ type: 'local.restore', questions: [...open, ...cards.filter((c) => !open.some((q) => q.questionId === c.questionId))] });
        s.dispatch({ type: 'local.note', text: statusBackLine(cards.length) });
      });
    }, Math.min(FIRST_MS * GROWTH ** n, MOST_MS)).unref();
  };
  ask(0);
};
