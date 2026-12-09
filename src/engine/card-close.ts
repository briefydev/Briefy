// **A card closes the moment its answer leaves** (2026-09-22 drive, row 10), not when the daemon says so.
//
// Until now an answered card sat in `screen.questions` for the whole round trip: still drawn, still holding the
// keys (`derive.ts focusOf`), still the card a typed line answers (`derive.ts addressedCard`). The key pressed
// after the answering one was therefore taken by a card that was already answered. Two ways that showed on the
// drive, both reproduced in `card-close.test.ts`:
//
//   · the handover card, answered, then `2 tests fail, fix them` typed — the `2` answered it a second time with
//     `not yet`, and the task was filed as `tests fail, fix them`, a brief with its first word eaten;
//   · a card that takes words, answered, then the next task line — the line went out as a *second* answer to
//     the same question. Nothing filed, nothing echoed, the composer empty. That is row 10 as it was written.
//
// So the client closes the card itself. The daemon's `question.answered` still settles it (`state.ts without`),
// and a refusal puts it back at the head with the reason already in the conversation — because an answer that
// vanishes with the card it was meant for is the very thing this path exists to stop.
import { z } from 'zod';
import { DISCONNECTED } from '../ui/client.js';
import type { Say } from './say.js';
import type { Session } from './session.js';

/** The one call that answers a card, and the id it names. A client parses, it never invents (R25). */
const ANSWER = 'question.answer';
const answerParams = z.object({ questionId: z.string().min(1) });

/** The card this call answers, or null when the call is about anything else. */
const answeredCard = (method: string, params: unknown): string | null => (method === ANSWER ? (answerParams.safeParse(params).data?.questionId ?? null) : null);

/** Every call to the daemon, with the two halves row 10 needs around the one that answers a card: it closes here
 *  as the answer goes, and it comes back if the answer was refused. One wrapper, so the keys, a typed line and a
 *  click all close the card the same way — they already share this `call` (R7). */
export const closesCards = (s: Pick<Session, 'dispatch'>, call: (method: string, params?: unknown, said?: string) => void) => (method: string, params?: unknown, said?: string): void => {
  const questionId = answeredCard(method, params);
  if (questionId !== null) s.dispatch({ type: 'local.card.sent', questionId });
  call(method, params, said);
};

/** The refusal half, handed to `createCall`: the card is open again, where it stood — unless it was the socket that
 *  went, not the daemon that refused. Then nobody said no: the daemon may never have read the answer, or read it and
 *  lost its ok on the way. So the answer is held (`Extra.held`), the card stays closed, and `sendsHeldAnswers` sends
 *  it once the daemon is back. A reply the owner gave is never asked of them again, and a socket's timeout is never
 *  said as a `rejected:` (true: this said its own line). */
export const keepsRefusedCards = (s: Pick<Session, 'dispatch' | 'setExtra'>, say: Say) => (method: string, params: unknown, error: string, said?: string): boolean => {
  const questionId = answeredCard(method, params);
  if (questionId === null) return false;
  if (!error.startsWith(DISCONNECTED)) {
    s.dispatch({ type: 'local.card.kept', questionId });
    return false;
  }
  s.setExtra((x) => ({ ...x, held: [...x.held.filter((h) => answeredCard(ANSWER, h.params) !== questionId), { params, ...(said === undefined ? {} : { said }) }] }));
  say(`${said ?? 'the answer'} — held: it goes when the daemon is back`);
  return true;
};

/** **The held answers, sent** on the socket that is back, through the same `call` (so each card closes again where
 *  the rebuild restored it): once each, for the daemon to apply once — the same answer to a card it already closed
 *  is taken as said (`ask.ts answer`). A socket gone again holds them again. */
export const sendsHeldAnswers = (s: Pick<Session, 'state' | 'setExtra'>, call: (method: string, params?: unknown, said?: string) => void): void => {
  const { held, gone } = s.state().extra;
  if (gone || held.length === 0) return;
  s.setExtra((x) => ({ ...x, held: [] }));
  for (const h of held) call(ANSWER, h.params, h.said);
};
