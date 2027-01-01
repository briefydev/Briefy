// Where nobody is asked and the chat has no answer, a worker's question gets one safe line, so a path that raises no card
// never hangs: take the option that still finishes the task with the least that cannot be undone.
import { WORKER } from '../core/budgets.js';
import { log } from '../core/log.js';
import type { EventBus, Stamped } from '../core/events.js';
import { err, ok } from '../core/result.js';
import type { Result } from '../core/result.js';
import type { Image } from '../providers/types.js';
import { standingDecision } from '../core/undo.js';

/** What the supervisor is given: the worker's question and what it offered. */
export type Ask = {
  readonly question: string;
  /** What the worker offered. Empty for a free-text question, where the answer is a sentence rather than a pick. */
  readonly options: readonly string[];
};

/** An answer with its reason. The reason is not decoration: it is what the worker is told, what the digest
 *  prints, and what a person reads before deciding whether to take it back. */
export type Answer = { readonly text: string; readonly reason: string };

export type Supervisor = (ask: Ask) => Promise<Answer | null>;

/** The existing safest-choice answer, shared by a failed model call and the worker-call rule. */
export const SUPERVISED: Answer = { text: 'take the option that still finishes the task with the least that cannot be undone, record the assumption in open_questions, and carry on — nobody will be asked', reason: 'briefy had no model to answer with, so it gave the safest answer it has' };

/** What the user's card calls that answer; the worker is given its whole text. */
export const SAFEST = 'Let the worker choose the safest';

/** The supervisor: Briefy's rule, said as the reason. */
export const SUPERVISOR: Supervisor = () => Promise.resolve({ ...SUPERVISED, reason: "Briefy's rule is to finish the task with the least that cannot be undone" });

/** One call on a model, outside the conversation. */
export type Once = (prompt: string, maxOutputTokens: number, ms?: number) => Promise<Result<string, string>>;
/** The same call with one picture in front of the words (T6, the eye's cloud look): what a crop of the screen is
 *  put to, on the same sealed session, and nothing else — a path with no place for a picture refuses it. */
export type Zoom = (prompt: string, image: Image, maxOutputTokens: number, ms?: number) => Promise<Result<string, string>>;

/** How long `^Z` can still take a decision back: as long as the user would have had to answer the question. */
export const REVERSE_MS = WORKER.askTimeoutMs;

/** **The decision, recorded** — the moment it is made, with everything a person needs to take it back. */
export const decided = (bus: EventBus, o: { readonly taskId: string; readonly question: string; readonly answer: Answer; readonly now: number }): Stamped | null =>
  bus.emit({ type: 'decision.made', taskId: o.taskId, question: o.question, answer: o.answer.text, reason: o.answer.reason, until: o.now + REVERSE_MS });

/** **Taken back** (`^Z`). The worker is told in one message that the answer is withdrawn and what stands
 *  instead, so it knows what to do now. `instead` empty means the question is the user's again. */
const reversalTell = (o: { readonly question: string; readonly withdrawn: string; readonly instead: string }): string =>
  o.instead === ''
    ? `briefy is withdrawing the answer it gave you: to “${o.question}” it said “${o.withdrawn}”, and that no longer stands. Do not act on it. The owner is being asked instead — put the question in needs_answer and carry on with what does not depend on it.`
    : `briefy is withdrawing the answer it gave you: to “${o.question}” it said “${o.withdrawn}”, and the answer now is “${o.instead}”. Undo anything you did on the first answer that cannot stand beside the second.`;

/** Whether the event was written: null is a closed store, a throw a failed write. */
const wrote = (emit: () => Stamped | null): boolean => {
  try {
    return emit() !== null;
  } catch {
    return false;
  }
};

/** **Taking a decision back** (`^Z`). There must be a decision, still inside its window: one a worker acted on long ago is
 *  not one an undo can honestly reverse. The worker is told in one message, with the withdrawn answer and what stands instead. */
export const reverseDecision = (o: {
  readonly tail: readonly Stamped[];
  readonly taskId: string;
  readonly now: number;
  readonly bus: EventBus;
  /** A late card answer replaces this question's default, rather than the task's newest unrelated decision. */
  readonly question?: string;
  readonly instead?: string;
  /** How the worker is told. Synchronous, because `tasks.tell` is — the message is queued for the worker's next
   *  input rather than sent over a wire, and pretending otherwise would put an `await` here that waits on
   *  nothing. */
  readonly tell: (taskId: string, text: string, by: 'briefy') => Result<string, string>;
}): Result<string, string> => {
  const made = standingDecision(o.tail, o.taskId, o.question);
  if (made === undefined) return err(o.tail.some((e) => e.type === 'decision.made' && e.taskId === o.taskId) ? `briefy's answer to #${o.taskId} was already withdrawn: the question is yours` : `nothing briefy decided for #${o.taskId} is on its log`);
  if (o.now > made.until) return err(`that answer’s window has closed — #${o.taskId} has had it for long enough to have acted on it, so /tell it what you want instead`);
  // Briefy's words, not the user's: never offered back to them as a lesson they had to say.
  const instead = o.instead ?? '';
  const told = o.tell(o.taskId, reversalTell({ question: made.question, withdrawn: made.answer, instead }), 'briefy');
  if (!told.ok) return told;
  // Told first: a withdrawal written but never told would say the worker stopped acting on an answer it still holds.
  if (!wrote(() => o.bus.emit({ type: 'decision.reversed', taskId: o.taskId, question: made.question, withdrawn: made.answer, instead }))) {
    return err(`#${o.taskId} was told “${made.answer}” no longer stands, but the withdrawal could not be written: ^Z may offer it again`);
  }
  return ok(`withdrawn: #${o.taskId} was told “${made.answer}” no longer stands, and the question is yours again`);
};

type Reply = { readonly taskId: string; readonly question: string; readonly open?: true | undefined; readonly answer: string; readonly from: 'user' | 'supervisor'; readonly insteadOf?: Stamped };
type ReplyDeps = { readonly bus: EventBus; readonly tell?: Parameters<typeof reverseDecision>[0]['tell']; readonly now?: () => number };
const replyKey = (reply: Pick<Reply, 'taskId' | 'question' | 'open'>): string => `${reply.taskId}\n${reply.open === true ? 'open' : ''}\n${reply.question}`;

/** A replacement uses the same reversal and tell channel. Only an expired reversal falls back to a new steer;
 *  a rejected tell remains rejected, with no false reversal event or second send. */
const tellReply = (deps: ReplyDeps, reply: Reply): Result<string, string> => {
  const tell: NonNullable<ReplyDeps['tell']> = deps.tell ?? (() => err('no worker message channel is available'));
  const message = `To “${reply.question}”: ${reply.answer}`;
  if (reply.insteadOf === undefined) return tell(reply.taskId, message, 'briefy');
  const delivery = { refused: false };
  const reversed = reverseDecision({
    tail: [reply.insteadOf], taskId: reply.taskId, question: reply.question, instead: reply.answer,
    now: deps.now?.() ?? Date.now(), bus: deps.bus,
    tell: (id, text, by) => { const result = tell(id, text, by); delivery.refused = !result.ok; return result; },
  });
  return reversed.ok || delivery.refused ? reversed : tell(reply.taskId, `${message}. ${reversed.error}`, 'briefy');
};

/** Retain rejected messages until the runner can accept them. These are still the existing tell channel's
 *  messages, or the next ask's return value; an answer is recorded only after one of those accepts it. */
export const tellAnswers = (deps: ReplyDeps): {
  readonly send: (reply: Reply) => void;
  readonly flush: (taskId: string) => void;
  readonly take: (asked: Pick<Reply, 'taskId' | 'question' | 'open'>) => string | null;
} => {
  const pending = new Map<string, Reply>();
  const accepted = (reply: Reply): string => {
    pending.delete(replyKey(reply));
    deps.bus.emit({ type: 'task.answered', taskId: reply.taskId, question: reply.question, answer: reply.answer, from: reply.from });
    return reply.answer;
  };
  const send = (reply: Reply): void => {
    const sent = tellReply(deps, reply);
    if (sent.ok) { accepted(reply); return; }
    pending.set(replyKey(reply), reply);
    const detail = `answer to “${reply.question}” is waiting for delivery: ${sent.error}`;
    log(`task #${reply.taskId}: ${detail}`);
    deps.bus.emit({ type: 'task.alert', taskId: reply.taskId, kind: 'declared', detail });
  };
  return {
    send,
    flush: (taskId) => { for (const reply of [...pending.values()]) if (reply.taskId === taskId) send(reply); },
    take: (asked) => {
      const reply = pending.get(replyKey(asked));
      if (reply === undefined) return null;
      let answer = reply.answer;
      if (reply.insteadOf !== undefined) tellReply({ ...deps, tell: (_id, text) => { answer = text; return ok(text); } }, reply);
      accepted(reply);
      return answer;
    },
  };
};
