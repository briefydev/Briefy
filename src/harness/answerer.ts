// The supervisor answering a worker's question on its merits (part E item 3, split 2).
//
// `answers.ts` has answered from memory, then from a card, and under `never ask me` with one safe canned line —
// and its own comment called that line a placeholder for "a later item". This is that item. The line said *take
// the option that undoes most easily*, which is a good default and is not an answer: a worker that asked "should
// the retry back off exponentially?" got a sentence about reversibility and had to guess anyway.
//
// **What it is shown, and what it structurally cannot be shown.** The owner's line for the task, the repo's
// project card, what memory already recalled, and the task's trace **in briefy's own words** — the names of the
// calls it made, which the daemon emitted itself. There is no field for the worker's prose, its reasoning, or
// any tool's output, so a later caller cannot pass one by accident. That is the same promise the judge's
// `JudgeAsk` makes and for the same reason: a supervisor that reads the worker's argument for what it wants to
// do is a supervisor being argued into it.
//
// **It always answers.** Past five seconds, with no model, or on any error, the old safe line stands — which is
// why this can be wired into a path that must never raise a card without becoming a path that can hang.
import type { Bill } from './ladder.js';
import type { OnceFor } from './worker-parent-call.js';
import { ASIDE_INPUT, WORKER } from '../core/budgets.js';
import type { EventBus, Stamped } from '../core/events.js';
import { log } from '../core/log.js';
import { err, ok } from '../core/result.js';
import type { Result } from '../core/result.js';
import type { Image } from '../providers/types.js';
import { shortClock } from '../ui/paint/units.js';
import { putAside, type AsideInput } from './aside-input.js';

/** What the supervisor is given. Every field is fed by `answers.ts` from something briefy already holds; a field
 *  nothing could fill would be a dead wire rather than a head start (R29). */
export type Ask = {
  readonly bill?: Bill;
  readonly question: string;
  /** What the worker offered. Empty for a free-text question, where the answer is a sentence rather than a pick. */
  readonly options: readonly string[];
  /** The owner's own line for this task, as the board holds it. */
  readonly brief: string;
  /** The repo's project card — what this codebase is, in the words memory compiled. */
  readonly card: string;
  /** What memory already found that bears on the question. Memory answering outright is decided before this is
   *  ever asked; these are the facts that did not answer it but are worth knowing. */
  readonly recalled: readonly string[];
  /** What the task has done, as **briefy** recorded it: the names of the calls, newest last. Never a worker's
   *  prose and never a tool's output. */
  readonly trace: readonly string[];
};

/** An answer with its reason. The reason is not decoration: it is what the worker is told, what the digest
 *  prints, and what a person reads before deciding whether to take it back. */
export type Answer = { readonly text: string; readonly reason: string };

export type Supervisor = ((ask: Ask) => Promise<Answer | null>) & {
  /** Worker questions reach a person before this rule supplies its default. */
  readonly ownCalls?: () => boolean;
};

/** The existing safest-choice answer, shared by a failed model call and the worker-call rule. */
export const SUPERVISED: Answer = { text: 'take the option that still finishes the task with the least that cannot be undone, record the assumption in open_questions, and carry on — nobody will be asked', reason: 'briefy had no model to answer with, so it gave the safest answer it has' };

/** **Five seconds**, which is the item's own number: a worker's tool call is held open while this runs, so a
 *  supervisor that thinks for a minute is a worker that hangs for a minute. Past it the safe line stands and the
 *  worker carries on — the one thing that must never happen here is a wait. */
export const ANSWER_MS = 5_000;
/** Enough for a pick and a sentence of reason, and not enough for an essay: the worker is given an answer, not
 *  an argument for it. */
const ANSWER_TOKENS = 200;

/** What the supervisor is told it is. Deliberately short and deliberately about *the owner's* interest: this
 *  model is not helping the worker finish, it is standing in for the person who will read the result. */
const PREFIX = [
  'You are the supervisor of a coding worker, answering a question it asked, on behalf of the repo owner who is not here.',
  'You are shown the owner’s line for the task, the project card, facts from memory, and the names of the calls the task has made. You are NOT shown anything the worker said, and there is nothing further to ask for.',
  'Answer in two lines and no more:',
  'ANSWER: <the option, exactly as offered, or one sentence if no options were offered>',
  'WHY: <one sentence, for the owner to read later>',
  'If what you were given does not settle it, answer with the option that finishes the task while leaving the least that cannot be undone, and say that is why.',
].join('\n');

// A line's indent is its own (row 41): `^\s*` read on from every line start, and a reply of blank lines cost the
// square of them. What follows the label is read as before: under `m`, `.+$` cannot fail once it holds a character.
const ANSWER_LINE = /^[^\S\n\r\u2028\u2029]*ANSWER:\s*(\S.*)$/imu;
const WHY_LINE = /^[^\S\n\r\u2028\u2029]*WHY:\s*(\S.*)$/imu;

/** The two lines out of whatever came back. A reply that carries neither is not an answer, and `null` sends the
 *  caller to the safe line rather than handing a worker an essay to interpret. */
const readAnswer = (text: string, options: readonly string[]): Answer | null => {
  const said = ANSWER_LINE.exec(text)?.[1]?.trim() ?? '';
  if (said === '') return null;
  // A pick has to be one of the options actually offered: a supervisor that invents a third choice is a worker
  // told to do something its own question said it could not.
  const picked = options.length === 0 ? said : options.find((o) => o.toLowerCase() === said.toLowerCase());
  if (picked === undefined) return null;
  return { text: picked, reason: WHY_LINE.exec(text)?.[1]?.trim() ?? 'the supervisor gave no reason' };
};

/** What the supervisor reads. Written here rather than assembled by the caller so that the order and the labels are
 *  one thing, and so the absence of a field is visible rather than silent. The card is the one input that is the same
 *  from one question to the next, so it goes first (`aside-input.ts`); the rest is this question's own. */
export const askInput = (ask: Ask): AsideInput => ({
  rules: PREFIX,
  parts: [
    { name: 'card', head: 'the project: ', text: ask.card, stable: true, lines: true },
    { name: 'brief', head: 'the owner asked for: ', text: ask.brief === '' ? '(nothing recorded for this task)' : ask.brief, stable: false },
    { name: 'recalled', head: 'what is already known here:\n', text: ask.recalled.map((r) => `- ${r}`).join('\n'), stable: false },
    { name: 'trace', head: 'what this task has done so far: ', text: ask.trace.join(' → '), stable: false },
    { name: 'question', head: 'the worker asks: ', text: ask.question, stable: false },
    { name: 'options', text: ask.options.length === 0 ? 'it offered no options, so answer in one sentence.' : `it offered: ${ask.options.join(' · ')}`, stable: false },
  ],
});

/** One call on the supervisor's own model, outside the conversation. **The front's**, and that is the whole of
 *  the model path: the front already opens an aside on the supervisor's candidate for the planner and the
 *  reviewer (M16 16.5), so there is no second provider to open and no second prefix to cache — which is the
 *  cost split 1 refused to create and the reason it left this half unwired.
 *
 *  `held`: the text the session this door opens carries in its prefix — the project card, on the supervisor's own —
 *  which an aside points to and is told the change against (`aside-input.ts`). Absent, it holds nothing, and every
 *  part is sent whole. */
export type Once = ((prompt: string, maxOutputTokens: number, ms?: number) => Promise<Result<string, string>>) & { readonly held?: () => string };
/** The same call with one picture in front of the words (T6, the eye's cloud look): what a crop of the screen is
 *  put to, on the same sealed session, and nothing else — a path with no place for a picture refuses it. */
export type Zoom = (prompt: string, image: Image, maxOutputTokens: number, ms?: number) => Promise<Result<string, string>>;

/** The call as made, saying in the daemon log which way it failed when it did: cut off at its five seconds, or
 *  refused. Either books nothing, so this line is the only trace of a worker handed the safe line; a call never made
 *  over its budget is already said by `putAside`, and never reaches here. */
const saidIfFailed = (once: Once): Once =>
  Object.assign(
    async (prompt: string, maxOutputTokens: number, ms?: number): Promise<Result<string, string>> => {
      const from = Date.now();
      const said = await once(prompt, maxOutputTokens, ms);
      if (!said.ok) log(`the answerer's call ${Date.now() - from >= ANSWER_MS ? `timed out at ${shortClock(ANSWER_MS)}` : 'was refused'}: ${said.error}`);
      return said;
    },
    once.held === undefined ? {} : { held: once.held },
  );

/** The supervisor, on that one call. Null for anything that is not a clean answer — a timeout, an error, an
 *  empty reply, a pick that was never on offer — and the caller's safe line stands. */
export const supervisorOn =
  (once: Once, ownCalls?: () => boolean, onceFor?: OnceFor): Supervisor => Object.assign(async (ask: Ask) => {
    if (ownCalls?.()) return { ...SUPERVISED, reason: "Briefy's rule is to finish the task with the least that cannot be undone" };
    const said = await putAside(saidIfFailed(onceFor?.(ask.bill ?? {}) ?? once), askInput(ask), { budget: ASIDE_INPUT.answerer, maxOutputTokens: ANSWER_TOKENS, ms: ANSWER_MS });
    return said.ok ? readAnswer(said.value, ask.options) : null;
  }, ownCalls === undefined ? {} : { ownCalls });

/** How long `^Z` can still take a decision back. The same wait a card had before anyone was answering for the
 *  owner (`WORKER.askTimeoutMs`): if the owner would have had that long to answer the question, they have that
 *  long to disagree with the answer briefy gave instead. One number for one wait (R7). */
export const REVERSE_MS = WORKER.askTimeoutMs;

/** **The decision, recorded** — the moment it is made, with everything a person needs to take it back. */
export const decided = (bus: EventBus, o: { readonly taskId: string; readonly question: string; readonly answer: Answer; readonly rule: string; readonly now: number }): Stamped | null =>
  bus.emit({ type: 'decision.made', taskId: o.taskId, question: o.question, answer: o.answer.text, reason: o.answer.reason, rule: o.rule, until: o.now + REVERSE_MS });

/** **Taken back** (`^Z`). The worker is told in one message: the answer is withdrawn, and what stands instead —
 *  because a worker that is only told to stop has no idea what it is now supposed to do, which is the shape of
 *  every refusal this repo has had to go back and fix. `instead` empty means the question is the owner's again. */
const reversalTell = (o: { readonly question: string; readonly withdrawn: string; readonly instead: string }): string =>
  o.instead === ''
    ? `briefy is withdrawing the answer it gave you: to “${o.question}” it said “${o.withdrawn}”, and that no longer stands. Do not act on it. The owner is being asked instead — put the question in open_questions and carry on with what does not depend on it.`
    : `briefy is withdrawing the answer it gave you: to “${o.question}” it said “${o.withdrawn}”, and the answer now is “${o.instead}”. Undo anything you did on the first answer that cannot stand beside the second.`;

/** **Taking a decision back** (`^Z`, part E item 3). The whole of the behaviour lives here rather than in the
 *  handler that runs it: the handler is the terminal path and this is what the path does.
 *
 *  Three things have to be true and each has its own answer. There must be a decision to withdraw; it must
 *  still be inside its window, because a decision a worker acted on twenty minutes ago is not one an undo can
 *  honestly reverse and saying so is better than pretending; and the worker must be **told** — in one message
 *  carrying both the withdrawn answer and what stands instead, because a worker told only to stop has no idea
 *  what it is now supposed to do. */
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
  const made = [...o.tail].reverse().find((e): e is Extract<Stamped, { readonly type: 'decision.made' }> => e.type === 'decision.made' && e.taskId === o.taskId && (o.question === undefined || e.question === o.question));
  if (made === undefined) return err(`nothing briefy decided for #${o.taskId} is still on the log`);
  if (o.now > made.until) return err(`that answer’s window has closed — #${o.taskId} has had it for long enough to have acted on it, so /tell it what you want instead`);
  // Briefy's words, not the owner's: never offered back to them as a lesson they had to say (row 79).
  const instead = o.instead ?? '';
  const told = o.tell(o.taskId, reversalTell({ question: made.question, withdrawn: made.answer, instead }), 'briefy');
  if (!told.ok) return told;
  o.bus.emit({ type: 'decision.reversed', taskId: o.taskId, question: made.question, withdrawn: made.answer, instead });
  return ok(`withdrawn: #${o.taskId} was told “${made.answer}” no longer stands, and the question is yours again`);
};

type Reply = { readonly taskId: string; readonly question: string; readonly answer: string; readonly from: 'user' | 'supervisor'; readonly insteadOf?: Stamped };
type ReplyDeps = { readonly bus: EventBus; readonly tell?: Parameters<typeof reverseDecision>[0]['tell']; readonly now?: () => number };
const replyKey = (reply: Pick<Reply, 'taskId' | 'question'>): string => `${reply.taskId}\n${reply.question}`;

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
  readonly take: (taskId: string, question: string) => string | null;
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
    take: (taskId, question) => {
      const reply = pending.get(replyKey({ taskId, question }));
      if (reply === undefined) return null;
      let answer = reply.answer;
      if (reply.insteadOf !== undefined) tellReply({ ...deps, tell: (_id, text) => { answer = text; return ok(text); } }, reply);
      accepted(reply);
      return answer;
    },
  };
};
