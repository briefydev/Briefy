// A worker's question goes to the chat that filed its task, which knows the request; then to the person, on a card the
// worker carries on under; then to the rule's default, when that card's clock runs out. At full-auto nobody is asked, so
// the default follows the chat, one line in the digest each. An answer kept from this task's own card is given first.
import { WORKER } from '../core/budgets.js';
import { toldWords, type EventBus, type Stamped } from '../core/events.js';
import { localMinute } from '../core/time.js';
import type { Store } from '../memory/store.js';
import { UNANSWERED_ASK, wordsOf, type AskSaid, type WorkerRef } from '../workers/adapter.js';
import { cardId, NO_CLIENT, UNASKED, WITHDRAWN, type Asker } from './ask.js';
import type { Profile } from './modes.js';
import { nobodyAskedFor } from './never.js';
import { decided, tellAnswers, SAFEST, SUPERVISED, type Answer, type Ask, type Supervisor } from './answerer.js';
import type { Result } from '../core/result.js';
import { filedEvent } from '../memory/task-filing.js';
import type { AskChat } from './front-follow.js';
import { secretsHidden } from '../providers/keys.js';

export type Answerer = {
  /** Retry card answers once the runner has finished testing or acquired the worker for a resumed task. */
  readonly flush?: (taskId: string) => void;
  /** One block for the worker's next input: every question it marked as needing an answer, with its answer or "no
   *  answer yet". `leftOpen` needs none: no card, but one already up on its words stays. */
  readonly answer: (taskId: string, questions: readonly string[], leftOpen?: readonly string[]) => Promise<string>;
  /** One question the worker raised **mid-turn**, with the options it offered (P1): the same path — memory,
   *  then a card, then parked — and the words alone, for a worker that is waiting on them right now. `signal`: the
   *  worker stopped waiting on them (`workers/adapter.ts onAsk`), and so does the ask (`fromUser`). */
  readonly ask: (by: AskedBy, question: string, options: readonly string[], signal?: AbortSignal) => Promise<AskSaid>;
  /** A worker is gone: the cards and answers that were its own, as an asker with no task, go with it. */ readonly gone: (workerId: string) => void;
};

/** **Who asks**: its task, every leg of it one asker, else the worker itself. Cards and kept answers are held by asker and let go when it ends, so none passes to another. */
type AskedBy = Pick<WorkerRef, 'taskId' | 'workerId'> & { /** Only the person can say: a code sent to them, a CAPTCHA. */ readonly whose?: 'owner' | undefined };
const askerOf = (by: AskedBy): string => by.taskId ?? `worker ${by.workerId}`;
type Deps = {
  readonly store: Store;
  readonly asker: Asker;
  readonly bus: EventBus;
  readonly repo: string;
  /** The supervisor answering on the merits (part E item 3). Absent is not a failure and not a loophole: the
   *  safe line below stands, which is exactly what this path did before there was a model to ask (R22). */
  readonly supervisor?: Supervisor;
  readonly tell?: (taskId: string, text: string, by: 'briefy') => Result<string, string>;
  /** The chat that filed the task, asked before anybody else. */
  readonly askChat?: AskChat;
  readonly now?: () => number;
  /** **The dial as asked for.** At full-auto nobody is asked, in shadow as much as live. Absent reads as below full-auto. */
  readonly dial?: () => Profile;
};

/** What a caller that hands no dial means by it: any position below full-auto. */
const BELOW_FULL_AUTO: Profile = 'auto-edits';

const MS_PER_MINUTE = 60_000;
/** A card nobody answered — its clock ran out, or its last client went. */
const PARKED = UNANSWERED_ASK;
/** A card its task or the worker took down — a stop, a nudge, an ended task. */
const TAKEN_DOWN = 'no answer yet — its card came down: take the safer option, keep the question in needs_answer, continue';
const ASKED = 'The owner is being asked, and the answer comes to you as a message — put the question in needs_answer and carry on with what does not depend on it.';
/** How the answer reaches the worker: briefy's own voice, so a worker never reads a decision as the developer's
 *  words. The reason rides with it — a worker told *why* can tell when the answer stops fitting what it finds. */
const said = (a: Answer): string => `Nobody answered; briefy decided for you: ${a.text} (${a.reason})`;

/** The cards an asker's questions are up on, by the asker and the words. */
type Cards = {
  /** The card these words are up on for this task, raised if there is none, and a call for the ask whose clock ran
   *  out waiting on it. */
  readonly wait: (ref: Ref) => { readonly said: Promise<string>; readonly gaveUp: () => void };
  /** The asker's own cards nothing still waits on, taken down where `done` says their words need no answer now. */
  readonly settle: (by: string, done: (question: string) => boolean) => void;
  /** Every card of an asker, taken down. */ readonly down: (by: string) => void;
  /** Every card of a task that has ended, taken down, and none raised for it until it starts again: nothing of that
   *  task reads an answer. Ended is `task.done` or `task.failed`, as is a lighter worker's report handed to the vendor's
   *  worker (`relight.ts`). A pause is not (S112): it never answers, skips or takes down a card, so `task.paused` leaves
   *  the task's cards up, and an answer given to one while the task is paused is kept for the run that resumes. */
  readonly end: (taskId: string) => void;
  /** The task runs again (`task.started`): its questions are cards again. */
  readonly start: (taskId: string) => void;
};

/** One card up: what it resolves with, its name, what it was raised with, and how many asks are waiting on it now. */
type Card = { readonly said: Promise<string>; readonly id: string; readonly ref: Ref; waiting: number };

const keyOf = (ref: Pick<Ref, 'by' | 'question'>): string => `${ref.by}\n${ref.question}`;
/** What was kept for an asker, let go with it. */
const letGo = (kept: Map<string, unknown>, by: string): void => { for (const key of kept.keys()) if (key.startsWith(`${by}\n`)) kept.delete(key); };

/** **One card per asker and words**: the same words from the same asker wait on the card already up, and no other
 *  asker's ask reads it or its answer. It comes down when its task's checkpoint no longer carries its words, when the task was
 *  answered those words another way (a late answer, or the supervisor), when the task ends (done or failed, a retake
 *  included, never a pause: the answer given then is kept for the resumed run), and when its asking worker stopped
 *  waiting and no other ask of the task still does. A card the worker carries on past (`ref.waited` false) holds
 *  nothing, and is still the dial's to take. */
const createCards = (asker: Asker): Cards => {
  const up = new Map<string, Card>();
  // The tasks that have ended and not started again. `end` alone was not enough: an ask whose card goes up after its
  // task ended — shadow once made every ask wait on the supervisor's call first — had its cards taken down while this
  // one did not exist yet, and nothing of an ended task takes a card down again (the lane's third R20 review). Read off the same two events that take the cards down, never the row's state: one reading of when a task
  // ended, not two (R7). A task id is forgotten when it starts again, so a resumed task still gets its card.
  const ended = new Set<string>();
  const raise = (ref: Ref, key: string): Card => {
    // Named here, the way the gate names its own (`p-<worker>-<n>`): the card's name used to be read back as the one
    // `pending` did not list a moment before, and a repo's asker lists the machine's `q<n>` cards beside its own, so a
    // machine card under the same number left this one nameless and it never came down (the lane's second R20 review).
    const id = cardId('a', ref.taskId);
    // The dial's to take: full-auto raises no such card, so one already up when the dial gets there is answered as
    // full-auto would have answered it — by the supervisor, below (the owner, 2026-09-16, #70).
    const said = asker.ask(ref.text ?? ref.question, ref.options, { id, taskId: ref.taskId, kind: 'question', dialTakes: true, ...(ref.waited === false ? {} : { stopsWithTask: true }) });
    const card = { said, id, ref, waiting: 0 };
    up.set(key, card);
    void said.then(() => up.delete(key));
    return card;
  };
  const close = (pick: (card: Card) => boolean): void => {
    for (const card of up.values()) if (pick(card)) asker.answer(card.id, WITHDRAWN);
  };
  const down = (by: string): void => { close((card) => card.ref.by === by); };
  return {
    down,
    wait: (ref) => {
      if (ended.has(ref.by)) return { said: Promise.resolve(WITHDRAWN), gaveUp: () => undefined };
      const key = keyOf(ref);
      const card = up.get(key) ?? raise(ref, key);
      card.waiting += 1;
      return { said: card.said, gaveUp: () => (card.waiting -= 1) };
    },
    settle: (by, done) => {
      close((card) => card.ref.by === by && card.waiting === 0 && done(card.ref.question));
    },
    end: (taskId) => {
      ended.add(taskId);
      down(taskId);
    },
    start: (taskId) => {
      ended.delete(taskId);
    },
  };
};

/** What the answerer keeps between asks: the answers given late, by asker and words, and the cards still up. */
type Held = { readonly late: Map<string, string>; readonly cards: Cards };

/** The words a card comes down with that are nobody's answer, and so are kept for nothing: its task took it down
 *  (`WITHDRAWN`), or the dial reaching full-auto did (`UNASKED`), and the supervisor answers instead. */
const NOBODYS: ReadonlySet<string> = new Set([WITHDRAWN, UNASKED]);

/** The card stays open in the inbox after the timeout; a late answer is kept for the next time the question comes.
 *  A card its task took down — stopped, ended, or no longer carrying its words — resolves `WITHDRAWN`, which is
 *  nobody's answer and is kept for nothing, and so does an ask of a task that has ended, with no card. So is
 *  `NO_CLIENT`, what `denyAll` closes a card with when nobody is left to answer — kept as the developer's, it answered
 *  the question the next time it came with a word nobody said (loose-ends filing #2, M17). Its task goes on, unlike a
 *  stopped one's, so it is read the way the clock is: parked. And so is `UNASKED`, which comes back whole for `one` to
 *  read: the dial took the card, and the supervisor's answer is still owed.
 *
 *  An ask whose worker stopped waiting (`signal`, row 41) lets go of the card as its clock does, but as nobody's answer:
 *  `WITHDRAWN`, which `one` settles like any other — the card comes down unless another ask still waits on it. Cancelled
 *  before it was raised, no card goes up. */
const fromUser = (held: Held, ref: Ref, signal?: AbortSignal, late?: (answer: string) => void): Promise<string | null> =>
  new Promise((resolve) => {
    if (signal?.aborted === true) {
      resolve(WITHDRAWN);
      return;
    }
    const card = held.cards.wait(ref);
    let waiting = true;
    /** This ask lets go of the card — once — and leaves it to whoever else waits on it. */
    const leave = (why: string | null): void => {
      if (!waiting) return;
      waiting = false;
      card.gaveUp();
      resolve(why);
    };
    const timer = setTimeout(() => { leave(null); }, WORKER.askTimeoutMs);
    const cancelled = (): void => {
      clearTimeout(timer);
      leave(WITHDRAWN);
    };
    signal?.addEventListener('abort', cancelled, { once: true });
    void card.said.then((answer) => {
      // Own-call defaults still owe the person the full wait when their last client disconnects.
      if (answer === NO_CLIENT && late !== undefined) return;
      clearTimeout(timer);
      signal?.removeEventListener('abort', cancelled);
      const timedOut = !waiting;
      waiting = false;
      const given = answer === NO_CLIENT ? null : answer === SAFEST ? SUPERVISED.text : answer;
      if (given !== null && !NOBODYS.has(given)) {
        held.late.set(keyOf(ref), given);
        if (timedOut) late?.(given);
      }
      resolve(given);
    });
  });

/** What the supervisor is handed: the question and what it offered. */
const askFor = (o: Ref): Ask => ({ question: o.question, options: o.options });

/** Where nobody is asked, Briefy's safe line answers, written down with the question and the reason. `null` back means
 *  somebody is asked. */
const supervised = async (deps: Deps, o: Ref): Promise<string | null> =>
  nobodyAskedFor(deps.dial?.() ?? BELOW_FULL_AUTO) ? decidedBy(deps, o, { note: '' }) : null;

/** The one thing worth adding to the supervisor's own reason: that the card had been up, and the dial took it. */
type By = { readonly note: string };

/** The safe line, written down: nobody is asked as the question arrives, or the card was up when the dial reached
 *  full-auto (`UNASKED`), where the dial is not read again. */
const decidedBy = async (deps: Deps, o: Ref, by: By): Promise<string> => {
  const would = (await deps.supervisor?.(askFor(o))) ?? null;
  return decide(deps, o, would, by).text;
};

/** The one thing the digest adds to the supervisor's reason for a card the dial took: when. */
const WHEN_THE_DIAL_MOVED = 'answered by the supervisor when you moved to full-auto';

/** The answer the worker is given, written down as one `decision.made`: what, why, and until when `^Z` takes it back. */
const decide = (deps: Deps, o: { readonly taskId: string; readonly question: string }, would: Answer | null, by: By): { readonly text: string; readonly made: Stamped | null } => {
  const chosen = would ?? SUPERVISED;
  const answer = by.note === '' ? chosen : { ...chosen, reason: `${by.note}: ${chosen.reason}` };
  const made = decided(deps.bus, { taskId: o.taskId, question: o.question, answer, now: deps.now?.() ?? Date.now() });
  return { text: said(answer), made };
};

/** One question, as every path here names it. */
type Ref = { readonly by: string; readonly taskId: string; readonly question: string; readonly options: readonly string[]; readonly text?: string; readonly waited?: false; readonly whose?: 'owner' | undefined };


/** Who actually answered, in the one word the event carries. A late answer the developer gave to a card that
 *  had already timed out is still theirs, so it stays `user` (P1). */
const sourceOf = (o: { readonly decided: string | null; readonly answer: string | null; readonly chat?: boolean }): 'supervisor' | 'parked' | 'user' | 'chat' => {
  if (o.chat === true) return 'chat';
  if (o.decided !== null) return 'supervisor';
  return o.answer === null ? 'parked' : 'user';
};

/** The answer, said on the task's row — or nothing at all for a card its stopped or ended task took down: nobody
 *  answered it, and the row already says how the task ended, which a "parked on a question" line would write over
 *  (`ask.ts withdraw`, `createCards`). Said in words of its own: its card came down, which is not nobody answering. */
const answered = (bus: EventBus, ref: Pick<Ref, 'taskId' | 'question'>, o: Parameters<typeof sourceOf>[0] & { readonly chatAsked?: boolean }): AskSaid | null => {
  if (o.answer === WITHDRAWN) return TAKEN_DOWN;
  bus.emit({ type: 'task.answered', ...ref, answer: o.answer ?? '', from: sourceOf(o), ...(o.chatAsked === true ? { chatAsked: true } : {}) });
  return o.answer === null ? null : { answer: o.answer };
};

/** How many of a task's events a later brief and the review read the owner's word from; past it, they say so. */
export const OWNERS_READ = 200;
const flat = (text: string): string => secretsHidden(text).replace(/\s+/gu, ' ').trim();

/** One event as the owner's word: its key — the question, so a newer answer replaces an older one — and its raw words,
 *  or null for what is not theirs: an answer from memory, the supervisor or the clock, and a tell Briefy wrote. */
const ownersOf = (e: Stamped): { readonly key: string; readonly raw: string; readonly line: string } | null => {
  const when = localMinute(e.at);
  if (e.type === 'task.answered' && e.from === 'user' && e.answer.trim() !== '') return { key: `q\n${e.question}`, raw: `${e.question}\n${e.answer}`, line: `- ${when} you answered "${flat(e.question)}": ${flat(e.answer)}` };
  if (e.type === 'task.told' && e.by === undefined) return { key: `t\n${String(e.seq)}`, raw: toldWords(e), line: `- ${when} you said: ${flat(toldWords(e))}` };
  return null;
};

/** Reuse the owner's existing privacy and attribution rules when input preparation predates a tell. */
export const steeringAtInput = (event: Stamped | undefined, input: string): string => {
  if (event?.type !== 'task.told' || event.text === '' || input.includes(event.text)) return '';
  const own = ownersOf(event);
  if (own === null) return '';
  const whole = `- ${localMinute(event.at)} you said: ${secretsHidden(own.raw).trim()}`;
  return input.includes(whole) ? '' : whole;
};

/** How the typed line is said above a task filed from it — said to the chat, as it was: "you typed" told its worker it had said "do not edit it yourself", which it obeyed (2026-12-12) — and what the task under it is beside it. */
const FILED_FROM = 'When this task was filed, the owner typed this to Briefy’s chat:';
const FILED_NOTE = 'The chat, which had read the conversation before it, wrote the task below from that line for a worker. Where the task goes against the line, the line wins. What the line asks beyond the task is other work, not this task’s.';
/** Whole, as a goal's words are, since it is the request itself, read off the filing event; left out where it looks
 *  like a secret, because the owner's word is repeated into every later brief and review. '' for a task
 *  nobody typed a line for. */
const filedWord = (store: Pick<Store, 'events' | 'task'>, taskId: string): string => {
  const typed = (filedEvent(store, taskId)?.owner ?? '').trim();
  return typed === '' ? '' : `${FILED_FROM}\n${secretsHidden(typed)}\n${FILED_NOTE}`;
};

/** The stored words of this task's actual goal, whole: local history's caps must not erase a settled goal decision.
 *  Use the same secret guard as events, and never inherit a goal from another repo, even through an unscoped store. */
const goalWord = (store: Pick<Store, 'task' | 'goal'>, taskId: string): string => {
  const task = store.task(taskId);
  if (!task.ok) throw task.error;
  if (!task.value?.goalId) return '';
  const goal = store.goal(task.value.goalId);
  if (!goal.ok) throw goal.error;
  if (goal.value?.repo !== task.value.repo || goal.value.owner.trim() === '') return '';
  return `For goal ${goal.value.id}, you said:\n${secretsHidden(goal.value.owner)}`;
};

/** **What the owner said to this task and its goal**: the goal's stored words, the line they typed where the task was
 *  filed from one (`filedWord`), then their own answers on its cards, the newest per question, and their `/tell` and
 *  `/resume` words, dated, each whole on one line, oldest first, secret values hidden; '' for none. `queued`: the tells
 *  still waiting for the worker's next leg (`tasks.ts proceed`), left out, since they reach it there as `## from the user`. */
export const ownersWord = (store: Pick<Store, 'events' | 'task' | 'goal'>, taskId: string, queued: readonly string[] = [], includeGoal = true): string => {
  const inherited = includeGoal ? goalWord(store, taskId) : '';
  const rows = store.events(taskId, OWNERS_READ, ['task.answered', 'task.told']);
  if (!rows.ok) throw rows.error;
  const said = new Map<string, string>();
  for (const e of rows.value) {
    const own = ownersOf(e);
    if (own === null || (e.type === 'task.told' && queued.includes(e.text))) continue;
    said.delete(own.key);
    said.set(own.key, own.line);
  }
  return [inherited, filedWord(store, taskId), notCarried(rows.value), ...said.values()].filter((line) => line !== '').join('\n');
};
/** Where the newest `OWNERS_READ` were not all a task held, a line saying what is not carried. */
const notCarried = (rows: readonly Stamped[]): string => (rows.length < OWNERS_READ ? '' : `- (Anything you said to this task before ${localMinute(rows[0]?.at ?? 0)} is not carried here: only its newest ${String(OWNERS_READ)} answers and messages are read.)`);

/** **The owner's word as the review reads it** (S98): review #220 asked again what #215's cards had settled at 04:51,
 *  05:12, 05:16 and 05:19 — so it reaches the reviewer as settled scope, a line for `review.ts reviewLineOf`, none for ''. */
export const settledScope = (taskId: string, owner: string | undefined): readonly string[] => (owner === undefined || owner === '' ? [] : [`The owner's decisions on scope for task #${taskId}, from its goal, cards and messages, are settled. They win over the spec's literal words: a change that follows them is not a finding, and none of them is to be asked again. They never lift repository rules, the sandbox, a card or a secret's protection.\n${owner}`]);

export const createAnswerer = (deps: Deps): Answerer => {
  const held: Held = { late: new Map<string, string>(), cards: createCards(deps.asker) };
  const delivery = tellAnswers(deps);
  // Only a task has a runner tell channel. Room and spare workers still need the card's answer returned directly.
  const ownerFirst = new Map<string, AskSaid>();
  /** An asker's end lets go what was kept for it. A task's end is read once: its cards stay down until it starts again; a worker has no start. */
  const ended = (by: string, down: (by: string) => void): void => { down(by); letGo(held.late, by); letGo(ownerFirst, by); };
  const gone = (workerId: string): void => { ended(askerOf({ taskId: null, workerId }), held.cards.down); };
  deps.bus.subscribe((e) => {
    if (e.type === 'task.done' || e.type === 'task.failed') ended(e.taskId, held.cards.end);
    else if (e.type === 'task.started') held.cards.start(e.taskId);
    else if (e.type === 'worker.ended') gone(e.workerId);
  });
  /** Use the same card and wait as every worker question; only its timeout supplies a rule answer. */
  const askOwner = (asked: Ref, signal?: AbortSignal): AskSaid => {
    const key = keyOf(asked);
    const pending = ownerFirst.get(key);
    if (pending !== undefined) return pending;
    ownerFirst.set(key, ASKED);
    const task = deps.store.task(asked.taskId);
    if (!task.ok) throw task.error;
    const title = task.value?.briefTitle ?? task.value?.brief.split('\n')[0] ?? 'Worker question';
    const ref: Ref = { ...asked, waited: false, text: `${title}\n${asked.question}`, options: [SAFEST, ...asked.options.filter((option) => option !== SAFEST)] };
    let defaultMade: Stamped | null = null;
    const deliver = (answer: string, from: 'user' | 'supervisor'): void => {
      ownerFirst.set(key, { answer });
      delivery.send({ taskId: asked.taskId, question: asked.question, answer, from });
    };
    void fromUser(held, ref, signal, (answer) => {
      if (defaultMade === null) return;
      ownerFirst.set(key, { answer });
      delivery.send({ taskId: asked.taskId, question: asked.question, answer, from: 'user', insteadOf: defaultMade });
    }).then(async (given) => {
      if (given === WITHDRAWN || given === UNASKED) {
        // The dial took the card on its way to full-auto: the rule answers as full-auto would have, and the worker is told.
        if (given === UNASKED) delivery.send({ taskId: asked.taskId, question: asked.question, answer: await decidedBy(deps, asked, { note: WHEN_THE_DIAL_MOVED }), from: 'supervisor' });
        ownerFirst.delete(key);
        held.cards.settle(asked.by, (question) => question === asked.question);
        return;
      }
      if (given !== null) {
        deliver(given, 'user');
        return;
      }
      const answer = decide(deps, asked, { ...SUPERVISED, reason: `nobody answered in ${String(WORKER.askTimeoutMs / MS_PER_MINUTE)} min` }, { note: '' });
      defaultMade = answer.made;
      deliver(answer.text, 'supervisor');
    });
    return ASKED;
  };
  /** The card, and what came of it: the words given, or — the dial having taken it — the supervisor's answer. */
  const fromCard = async (asked: Ref, signal?: AbortSignal): Promise<{ readonly decided: string | null; readonly answer: string | null }> => {
    const given = await fromUser(held, asked, signal);
    if (given !== UNASKED) return { decided: null, answer: given };
    const late = await decidedBy(deps, asked, { note: WHEN_THE_DIAL_MOVED });
    return { decided: late, answer: late };
  };
  /** What answers it before anybody else is asked: its own card's late answer, else the chat's — not asked of a question
   *  whose card is up, which is the owner's already. No answer is guessed from memory by shared words: the owner's kept
   *  rules are in the worker's brief, and a fact sharing two words with the question was once handed back as the owner's. */
  const known = async (asked: Ref, signal?: AbortSignal): Promise<{ readonly chat: boolean; readonly chatAsked: boolean; readonly answer: string | null }> => {
    const late = held.late.get(keyOf(asked));
    const said = late !== undefined || asked.taskId === '' || asked.whose === 'owner' || ownerFirst.has(keyOf(asked)) ? undefined : await deps.askChat?.({ taskId: asked.taskId, question: asked.question, options: asked.options }, signal);
    return { chat: typeof said === 'string', chatAsked: said === null, answer: said === undefined || said === null ? late ?? null : `Briefy’s chat answered for the owner: ${said}` };
  };
  const one = async (asked: Ref, signal?: AbortSignal): Promise<AskSaid | null> => {
    const { taskId, question } = asked, owed = delivery.take(taskId, question);
    if (owed !== null) return { answer: owed };
    const { chat, chatAsked, answer: first } = await known(asked, signal);
    const decidedText = first === null ? await supervised(deps, asked) : null, settled = first ?? decidedText;
    // Where somebody is asked, a task's worker carries on while the owner reads the card; a room's waits on it below.
    if (settled === null && taskId !== '') return askOwner(asked, signal);
    const got = settled === null ? await fromCard(asked, signal) : { decided: decidedText, answer: settled };
    // Answered any way but the clock — a late answer, the supervisor, or the card itself, which is closed
    // already — the task's own card for these words has nothing left to be answered for (`createCards`). The
    // supervisor was missing from this list, and at full-auto its card stayed up (the lane's second R20 review).
    // A worker that stopped waiting has nothing left to read an answer with either (row 41).
    if (got.answer !== null) held.cards.settle(asked.by, (q) => q === question);
    return answered(deps.bus, { taskId, question }, { decided: got.decided, answer: got.answer, chat, chatAsked });
  };
  return {
    flush: delivery.flush, gone,
    ask: async (by, question, options, signal) => (await one({ by: askerOf(by), taskId: by.taskId ?? '', question, options, whose: by.whose }, signal)) ?? PARKED,
    answer: async (taskId, questions, leftOpen = []) => {
      held.cards.settle(taskId, (q) => !questions.includes(q) && !leftOpen.includes(q));
      if (questions.length === 0) return '';
      const lines = await Promise.all(questions.map(async (q) => `- Q: ${q}\n  A: ${wordsOf((await one({ by: taskId, taskId, question: q, options: [] })) ?? PARKED)}`));
      return `## answers\n${lines.join('\n')}`;
    },
  };
};
