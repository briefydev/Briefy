// Answering a card from a shell (row 41, the shell half), on the connection a `say` holds: never twice, never in
// silence. The daemon takes a card's first answer and refuses every later one, saying why in its own sentence — the
// card answered in the room or on the phone meanwhile, withdrawn, its task stopped (`harness/ask.ts closedLine`) — and
// the shell says that sentence as it is: a reply that did not land must never pass for one that did. It used to read
// the cards first and call any card it no longer saw "answered elsewhere", a guess the daemon need not make — and a
// card that came down under the shell with no key pressed was still "answered elsewhere", its task stopped included:
// the daemon is asked why (`question.why`) and says the same sentence. A bare `briefy say y` at a terminal is an
// answer only where exactly one card is open in its own folder; with more, which one is the person's to say, and the
// line answers none. Another project's card is never answered so: every repo's `status` lists every repo's cards.
import { err, ok, type Result } from '../core/result.js';
import type { Holder } from '../engine/reconnect.js';
import type { TermIo } from '../engine/terminal.js';
import { DISCONNECTED, type Client } from '../ui/client.js';
import { answerFor, answerParams, saidFor } from '../ui/card-keys.js';
import type { Question } from '../ui/state.js';
import { askerOf, cardLines, readCard, type Took } from './say-card.js';
import { cardsIn, round, type Woke } from './wait.js';

/** The cards up on this connection's attachment, or null where the daemon did not say — its socket went. */
const openCards = async (c: Client): Promise<readonly Question[] | null> => {
  const r = await c.call('status');
  return r.ok ? cardsIn(r.value) : null;
};

/** What became of an answer: taken, or not — and the words for it. */
type Sent = { readonly took: 'answered' | 'refused'; readonly said: string };

/** An answer sent: taken, or refused in the daemon's own sentence — or its socket gone under it. */
const answerOpen = async (c: Client, q: Question, { answer, picked }: Exclude<Took, string>): Promise<Sent> => {
  const sent = await c.call('question.answer', { ...answerParams(q, answer, picked), via: 'say' });
  if (sent.ok) return { took: 'answered', said: typeof sent.value === 'string' ? sent.value : saidFor(q, answer) };
  return { took: 'refused', said: sent.error.startsWith(DISCONNECTED) ? `${askerOf(q)}'s card: the daemon went before the answer could go` : sent.error };
};

export type AtCard = { readonly task: string; readonly until: number; readonly roundMs: number; readonly fail: (line: string) => void };

/** The card being answered at the terminal, and where its errors are said. */
type At = { readonly io: TermIo; readonly c: Holder; readonly q: Question; readonly fail: (line: string) => void };

/** The key's answer sent: said on the terminal when it went, and said as the error it is when the daemon did not take
 *  it — a card already closed included — the wait reads the board next, and draws the card again if it still stands. */
const sendKey = async (at: At, answer: Exclude<Took, string>): Promise<'on'> => {
  const sent = await answerOpen(at.c, at.q, answer);
  if (sent.took === 'refused') at.fail(sent.said);
  else at.io.stdout.write(`${sent.said}\n`);
  return 'on';
};

/** Why a card closed, in the daemon's own sentence — or, where it did not say, that the card is closed and no more. */
const closedWhy = async (c: Client, q: Question): Promise<string> => {
  const why = await c.call('question.why', { questionId: q.questionId });
  return why.ok && typeof why.value === 'string' ? why.value : `${askerOf(q)}'s card is closed`;
};

/** The cards read again after a round: null while this one stands, 'on' once it went — said, with why — or the socket
 *  did. */
const reread = async (at: At): Promise<'on' | null> => {
  const open = await openCards(at.c);
  if (open === null) return 'on';
  if (open.some((k) => k.questionId === at.q.questionId)) return null;
  at.io.stdout.write(`${await closedWhy(at.c, at.q)}\n`);
  return 'on';
};

/** What one round at the card came to: a key, ^C, the socket gone, the clock out — or a round to read the card again.
 *  A key pressed as the clock runs out is still the person's answer, and goes. */
const settled = (at: At, first: Took | Woke, until: number): Promise<'on' | 'quit' | null> | 'on' | 'quit' => {
  if (first === 'quit') return 'quit';
  if (typeof first === 'object') return sendKey(at, first);
  return first === 'gone' || first === 'stopped' || Date.now() >= until ? 'on' : reread(at);
};

/** The card at the terminal until it is settled — answered here, closed elsewhere, its socket gone, or the clock
 *  out — with the cards read again each round, so a card closed elsewhere comes down here too. 'on' hands back to
 *  the wait, which reads the board again; 'quit' is ^C, and the card stays open for the room and the phone. */
export const atCard = async (io: TermIo, c: Holder, q: Question, o: AtCard): Promise<'on' | 'quit'> => {
  const at: At = { io, c, q, fail: o.fail };
  io.stdout.write(cardLines(q));
  let stop: () => void = () => undefined;
  const reading = readCard(io, q, new Promise<void>((r) => { stop = r; }));
  for (;;) {
    const r = round(c, { task: o.task, roundMs: o.roundMs, until: o.until });
    const first = await Promise.race([reading, r.woke]);
    r.stop();
    const next = await settled(at, first, o.until);
    if (next !== null) {
      stop();
      await reading;
      return next;
    }
  }
};

/** Every card open here, for a bare answer that cannot say which it meant. */
const listed = (open: readonly Question[]): string =>
  [`${String(open.length)} cards are open here — answer the one you mean in briefy${open.some((q) => q.here === true) ? '' : ', or on your phone'}:`, ...open.map((q) => `  ${askerOf(q)} · ${q.text} — ${q.options.length === 0 ? 'an answer in words' : q.options.join(' · ')}`)].join('\n');

const ELSEWHERE = 'a card is open in another project, and nothing was answered — answer it there, or on your phone';

/** A bare line is one answer, and a card that takes several is told that it could send no more. */
const SENT_ONE = 'one answer sent, and the agent is told others may hold too: to choose more than one, answer in briefy, or at the card `briefy say --wait` draws';

const UNPLACED = 'a card is open that names no folder, and nothing was answered — answer it in briefy, or on your phone';

/** `briefy say y` at a terminal, in `folder` as the daemon keys it: with the one card open here taking the line as an
 *  answer, that card is answered and said; with more than one open here, each is listed and none answered. Where only
 *  another project's card takes it — or any open card names no folder: the machine's own, or any from a daemon too old
 *  to say — that is said, and nothing is answered nor sent as a line. Null where the line answers no open card — it is a
 *  line, as it always was. A card that takes words alone is never answered so: a line is a line, and a secret's would
 *  sit in the shell's history. */
export const bareAnswer = async (c: Client, folder: string, line: string): Promise<Result<{ readonly text: string; readonly task: string | null }, string> | null> => {
  const open = (await openCards(c)) ?? [];
  const takes = open.filter((k) => k.options.length > 0 && answerFor(k, line) !== null);
  if (takes.length === 0) return null;
  if (open.some((k) => k.repo === undefined)) return err(UNPLACED);
  const q = takes.find((k) => k.repo === folder);
  if (q === undefined) return err(ELSEWHERE);
  const here = open.filter((k) => k.repo === folder);
  if (here.length > 1) return err(listed(here));
  const sent = await answerOpen(c, q, { answer: answerFor(q, line) ?? line });
  return sent.took === 'answered' ? ok({ text: `${sent.said} — ${q.text}${q.several === true ? ` (${SENT_ONE})` : ''}`, task: q.taskId ?? null }) : err(sent.said);
};
