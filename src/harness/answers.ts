// A worker's question is answered from memory first, then by a card, and parks after a timeout (pain 7):
// the developer is asked only what nobody has answered before, and never has to notice a stuck worker.
//
// …and where nobody is asked — `never ask me` kept (P12), or the dial at full-auto, shadow or live (the owner,
// 2026-09-14) — the card step is gone: memory still answers what it can, and what it cannot the supervisor answers
// itself, one line in the digest each. Own calls offers the rule's default on a card first, while the worker
// carries on with independent work; only the existing card timeout applies that default.
import { MEMORY, WORKER } from '../core/budgets.js';
import type { EventBus, Stamped } from '../core/events.js';
import { localMinute } from '../core/time.js';
import { contentWords, sharedWords } from '../core/tokens.js';
import { asks } from '../core/words.js';
import { dismissed, type MemoryKind } from '../memory/kinds.js';
import { recallInContext, taskMemoryContext, type Memory, type Store } from '../memory/store.js';
import { UNANSWERED_ASK } from '../workers/adapter.js';
import { cardId, NO_CLIENT, UNASKED, WITHDRAWN, type Asker } from './ask.js';
import type { Profile } from './modes.js';
import { nobodyAskedFor } from './never.js';
import { compileMemory } from '../memory/compile.js';
import { decided, tellAnswers, SUPERVISED, type Answer, type Ask, type Supervisor } from './answerer.js';
import type { Result } from '../core/result.js';
import { secretIn } from './floors.js';
import { filedWord } from './filed-word.js';
import { clip } from './landing.js';

export type Answerer = {
  /** Retry card answers once the runner has finished testing or acquired the worker for a resumed task. */
  readonly flush?: (taskId: string) => void;
  /** One block for the worker's next input: every open question that asks (`core/words.ts asks`) with its answer, or
   *  with "no answer yet" — and nothing for an entry that asks nothing, "None — …", which is no card. */
  readonly answer: (taskId: string, questions: readonly string[]) => Promise<string>;
  /** One question the worker raised **mid-turn**, with the options it offered (P1): the same path — memory,
   *  then a card, then parked — and the words alone, for a worker that is waiting on them right now. `signal`: the
   *  worker stopped waiting on them (`workers/adapter.ts onAsk`), and so does the ask (`fromUser`). */
  readonly ask: (taskId: string, question: string, options: readonly string[], signal?: AbortSignal) => Promise<string>;
};

type Deps = {
  readonly store: Store;
  readonly asker: Asker;
  readonly bus: EventBus;
  readonly repo: string;
  /** The supervisor answering on the merits (part E item 3). Absent is not a failure and not a loophole: the
   *  safe line below stands, which is exactly what this path did before there was a model to ask (R22). */
  readonly supervisor?: Supervisor;
  readonly tell?: (taskId: string, text: string, by: 'briefy') => Result<string, string>;
  readonly now?: () => number;
  /** **The dial as asked for.** At full-auto nobody is asked, in shadow as much as live: the owner, 2026-09-14, "if i am
   *  running in fully auto mode why is it asking me". Shadow used to raise the card here with the supervisor's
   *  would-be answer on it; nothing does now. Absent reads as a dial below full-auto, which is what every caller that
   *  predates the dial means. */
  readonly dial?: () => Profile;
};

/** What a caller that hands no dial means by it: any position below full-auto. */
const BELOW_FULL_AUTO: Profile = 'auto-edits';

const ANSWERING_KINDS: ReadonlySet<MemoryKind> = new Set(['rule', 'decision', 'project', 'feedback', 'user']);
const RECALL_LIMIT = 5;
/** The share of a fact's own words the question holds before it answers: a 3,170-character note holds half of any
 *  question's words (2026-10-16). Of the fact, not of the shorter text: half of a short question's words are already
 *  asked for, so that share would hold nothing back. */
const FACT_SHARE = 0.25;
const MS_PER_MINUTE = 60_000;
/** A card nobody answered — its clock ran out, or its last client went — kept to ask again on `/resume` (S57). */
const PARKED = UNANSWERED_ASK;
/** A card its task or the worker took down — a stop, a nudge, an ended task: not one to raise again (S57). */
const TAKEN_DOWN = 'no answer yet — its card came down: take the safer option, keep the question in open_questions, continue';
const ASKED = 'The owner is being asked — put the question in open_questions and carry on with what does not depend on it.';
/** How the answer reaches the worker: briefy's own voice, so a worker never reads a decision as the developer's
 *  words. The reason rides with it — a worker told *why* can tell when the answer stops fitting what it finds. */
const said = (a: Answer): string => `briefy answered this for you: ${a.text} (${a.reason})`;
/** The names of the calls this task has made, newest last — briefy's own record of what it did, never a word
 *  the worker wrote. Six is enough to say what the task is in the middle of and short enough to stay cheap. */
const TRACE = 6;

/** Everything memory has on the question, best first. One recall, read twice: the hit strong enough to *be*
 *  the answer, and — when there is none — the rest, which are what the supervisor is shown. Asking the store
 *  the same question twice for those two readings would be two recalls of one fact (R7). */
const recallFor = (store: Store, question: string, context: ReturnType<typeof taskMemoryContext>): readonly Memory[] => {
  const words = contentWords(question);
  if (words.length === 0) return [];
  return recallInContext(store, words.join(' '), RECALL_LIMIT, context);
};

/** **Only the owner's own words answer for the owner**: a worker's lesson or decision and a scan's fact are unverified,
 *  and a dismissal is the next review's to read. Each is still handed to the supervisor with the question. */
const mayAnswer = (m: Memory): boolean => m.provenance === 'user' && !dismissed(m) && ANSWERING_KINDS.has(m.kind) && m.confidence >= MEMORY.answerMinConfidence;

/** The one hit that answers outright: the owner's, confident enough, and enough of the question's own words in it and
 *  of its own in the question. Anything weaker is context, not an answer. */
const fromMemory = (question: string, hits: readonly Memory[]): string | null => {
  const words = contentWords(question);
  const needed = Math.max(MEMORY.answerMinOverlap, Math.ceil(words.length * MEMORY.answerMinShare));
  const onPoint = (text: string): boolean => {
    const shared = sharedWords(words, text);
    return shared >= needed && shared >= contentWords(text).length * FACT_SHARE;
  };
  return hits.find((m) => mayAnswer(m) && onPoint(m.text))?.text ?? null;
};

/** The cards a task's questions are up on, by the task and the words. */
type Cards = {
  /** The card these words are up on for this task, raised if there is none, and a call for the ask whose clock ran
   *  out waiting on it. */
  readonly wait: (ref: Ref) => { readonly said: Promise<string>; readonly gaveUp: () => void };
  /** The task's own cards nothing still waits on, taken down where `done` says their words need no answer now. */
  readonly settle: (taskId: string, done: (question: string) => boolean) => void;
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

const keyOf = (ref: Ref): string => `${ref.taskId}\n${ref.question}`;

/** A card outlives its clock for a late answer (P1), and the one ask that reads that answer is its own task asking the
 *  same words again — its checkpoint, which the parked line sends the question to. That ask raised a second card beside
 *  the first: the owner saw two, and the one left over stayed in `status.pending` (the lane's R20 review, M17). So the
 *  same words from the same task wait on the card already up. Keyed by the task as well as the words, because a card
 *  is its task's: a stop takes it down (`ask.ts withdraw`), and a card shared across tasks would come down under a
 *  task still waiting on it, or stay up for one already stopped. A checkpoint lists every question the task still has,
 *  so a card whose words it no longer carries — reworded, or settled — is answered into nothing, and comes down. So
 *  is one whose words the task was just answered another way — from memory, from another task's card, or by the
 *  supervisor under “never ask me”: memory is read before a late answer, a second late answer only writes over the
 *  first, and a rule that says nobody will be asked has no card left to put. And so is every card of a task that
 *  ends, done or failed — which is how most of them end: a worker told "no answer yet" carries on and reports, with no
 *  checkpoint and no second ask (the lane's second R20 review). A waiter still on one then is a leg that ended under
 *  it, and it reads the card as a stopped task's. Ended includes the retake after a lighter worker, never a pause: a card stays up
 *  while its task is paused, and the answer it gets is kept (`held.late`) for the resumed run's same question. And so
 *  does a card whose asking worker stopped waiting on it — a pause or a switch cut its turn under the card (row 41) —
 *  unless another ask of its task still waits on it: a checkpoint carrying its words reads it there.
 *
 *  `waited`: the task's run waits on the card — a stop takes it down, a tell goes to it, the dial reaching full-auto
 *  answers it. A card can opt out when the worker carries on independently. Such a card, like a host-login card,
 *  is the owner's to read, and nothing holds the task for it. */
const createCards = (asker: Asker, { waited }: { readonly waited: boolean }): Cards => {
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
    const said = asker.ask(ref.text ?? ref.question, ref.options, { id, taskId: ref.taskId, kind: 'question', ...(waited && ref.waited !== false ? { stopsWithTask: true, dialTakes: true } : {}) });
    const card = { said, id, ref, waiting: 0 };
    up.set(key, card);
    void said.then(() => up.delete(key));
    return card;
  };
  const close = (pick: (card: Card) => boolean): void => {
    for (const card of up.values()) if (pick(card)) asker.answer(card.id, WITHDRAWN);
  };
  return {
    wait: (ref) => {
      if (ended.has(ref.taskId)) return { said: Promise.resolve(WITHDRAWN), gaveUp: () => undefined };
      const key = keyOf(ref);
      const card = up.get(key) ?? raise(ref, key);
      card.waiting += 1;
      return { said: card.said, gaveUp: () => (card.waiting -= 1) };
    },
    settle: (taskId, done) => {
      close((card) => card.ref.taskId === taskId && card.waiting === 0 && done(card.ref.question));
    },
    end: (taskId) => {
      ended.add(taskId);
      close((card) => card.ref.taskId === taskId);
    },
    start: (taskId) => {
      ended.delete(taskId);
    },
  };
};

/** What the answerer keeps between asks: the answers given late, by their words, and the cards still up. */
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
    const timer = setTimeout(() => {
      leave(null);
    }, WORKER.askTimeoutMs);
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
      const given = answer === NO_CLIENT ? null : answer;
      if (given !== null && !NOBODYS.has(given)) {
        held.late.set(ref.question, given);
        if (timedOut) late?.(given);
      }
      resolve(given);
    });
  });

/** **What answers a question memory could not** (P12): the supervisor, when `never ask me` is kept here, and a
 *  card otherwise. The decision is written into the digest at the moment it is made, because a supervisor that
 *  answers in silence is indistinguishable from one that did nothing. */
const traceOf = (deps: Deps, taskId: string): readonly string[] => {
  // **This task's** own last calls (2026-09-25): the repo's newest six were read and this task's kept, so with a busy
  // crew they were other workers' and the supervisor answered with no trace at all.
  const rows = deps.store.events(taskId, TRACE, ['worker.tool']);
  return rows.ok ? rows.value.flatMap((e) => (e.type === 'worker.tool' ? [e.name] : [])) : [];
};

/** What the supervisor is handed, built from what briefy already holds and nothing else. */
const askFor = (deps: Deps, o: Asked): Ask => {
  const rows = deps.store.tasks();
  const row = rows.ok ? rows.value.find((t) => t.id === o.taskId) : undefined;
  return { bill: { taskId: o.taskId, ...(row === undefined ? {} : { taskAt: row.at }), role: 'answerer' }, question: o.question, options: o.options, brief: row?.brief ?? '', card: compileMemory(deps.store, deps.repo).card, recalled: o.recalled, trace: traceOf(deps, o.taskId) };
};

/** **What answers a question memory could not** (P12, and the supervisor since part E item 3): the supervisor
 *  itself wherever nobody is asked — `never ask me` kept, or the dial at full-auto, shadow or live — and a card
 *  otherwise. The decision is written down at the moment it is made — a supervisor that answers in silence is
 *  indistinguishable from one that did nothing — and the record carries the question, the answer and the reason,
 *  because a line nobody can take back is a log and not a decision. It names the owner's rule, or none where the
 *  dial is why.
 *
 *  **It cannot wait.** `supervisorOver` gives up at five seconds and anything that is not a clean answer is
 *  `null`, so the safe line stands and the worker carries on. That is what lets this sit on a path whose whole
 *  promise is that no card is ever raised. `null` back means somebody is asked. */
const supervised = async (deps: Deps, o: Asked): Promise<string | null> => {
  const nobody = nobodyAskedFor(deps.store, deps.repo, deps.dial?.() ?? BELOW_FULL_AUTO);
  return nobody === null ? null : decidedBy(deps, o, { rule: nobody.rule, note: '' });
};

/** Who put briefy in the chair — the owner's rule, or `''` for the dial — and the one thing worth adding to the
 *  supervisor's own reason: that the card had been up, and the dial took it. */
type By = { readonly rule: string; readonly note: string };

/** **The supervisor answers**, on the merits where it has a model and with the safe line where it has none, and the
 *  decision is written down as it is made. Reached two ways: nobody is asked when the question arrives (`supervised`),
 *  or the card was already up when the dial reached full-auto and came down as nobody's (`UNASKED`, the owner,
 *  2026-09-16, #70) — where the dial is not read again, because the card was taken on the position the owner chose,
 *  and a dial moved back a moment later does not put the question back on them. */
const decidedBy = async (deps: Deps, o: Asked, by: By): Promise<string> => {
  const would = (await deps.supervisor?.(askFor(deps, o))) ?? null;
  return decide(deps, o, would, by).text;
};

/** The one thing the digest adds to the supervisor's reason for a card the dial took: when. */
const WHEN_THE_DIAL_MOVED = 'answered by the supervisor when you moved to full-auto';

/** The answer the worker is actually given, written down as it is given. **One event, not two**: P12 emitted
 *  `supervisor.decided` here to say briefy had decided rather than asked, and `decision.made` says that *and*
 *  what it decided, why, and until when it can be taken back — so emitting both would print one decision twice
 *  in the digest and leave `^Z` reading one of them (R7). */
const decide = (deps: Deps, o: { readonly taskId: string; readonly question: string }, would: Answer | null, by: By): { readonly text: string; readonly made: Stamped | null } => {
  const chosen = would ?? SUPERVISED;
  const answer = by.note === '' ? chosen : { ...chosen, reason: `${by.note}: ${chosen.reason}` };
  const made = decided(deps.bus, { taskId: o.taskId, question: o.question, answer, rule: by.rule, now: deps.now?.() ?? Date.now() });
  return { text: said(answer), made };
};

/** One question, as every path here names it. */
type Ref = { readonly taskId: string; readonly question: string; readonly options: readonly string[]; readonly text?: string; readonly waited?: false };

/** …and with what memory found beside it, which is what the supervisor is shown. */
type Asked = Ref & { readonly recalled: readonly string[] };

/** Who actually answered, in the one word the event carries. A late answer the developer gave to a card that
 *  had already timed out is still theirs, so it stays `user` (P1). */
const sourceOf = (o: { readonly remembered: string | null; readonly decided: string | null; readonly answer: string | null }): 'memory' | 'supervisor' | 'parked' | 'user' => {
  if (o.remembered !== null) return 'memory';
  if (o.decided !== null) return 'supervisor';
  return o.answer === null ? 'parked' : 'user';
};

/** The answer, said on the task's row — or nothing at all for a card its stopped or ended task took down: nobody
 *  answered it, and the row already says how the task ended, which a "parked on a question" line would write over
 *  (`ask.ts withdraw`, `createCards`). Said in words of its own, so a park never shelves it as one nobody answered (S57). */
const answered = (bus: EventBus, ref: Pick<Ref, 'taskId' | 'question'>, o: Parameters<typeof sourceOf>[0]): string | null => {
  if (o.answer === WITHDRAWN) return TAKEN_DOWN;
  bus.emit({ type: 'task.answered', ...ref, answer: o.answer ?? '', from: sourceOf(o) });
  return o.answer;
};

/** How much of the owner's word a later brief and the review carry (S97, S98): the newest six lines, each clipped. */
const OWNERS_LINES = 6;
const OWNERS_CHARS = 240;
export const OWNERS_READ = 200;
/** A value that is a secret by its shape, or a line that hands one over: never carried into a brief or a review. */
const SECRET_SHAPE = /\b(?:sk-[\w-]{12,}|gh[opsur]_\w{20,}|xox[abeoprs]-[\w-]{10,}|AKIA[0-9A-Z]{16})|-----BEGIN|\b(?:password|passwd|token|api[ _-]?key|secret|credentials?|login)\s*[:=]/iu;
export const secretLooking = (text: string): boolean => secretIn(text) !== null || SECRET_SHAPE.test(text);
const flat = (text: string): string => clip(text.replace(/\s+/gu, ' ').trim(), OWNERS_CHARS);

/** One event as the owner's word: its key — the question, so a newer answer replaces an older one — and its raw words,
 *  or null for what is not theirs: an answer from memory, the supervisor or the clock, and a tell Briefy wrote. */
const ownersOf = (e: Stamped): { readonly key: string; readonly raw: string; readonly line: string } | null => {
  const when = localMinute(e.at);
  if (e.type === 'task.answered' && e.from === 'user' && e.answer.trim() !== '') return { key: `q\n${e.question}`, raw: `${e.question}\n${e.answer}`, line: `- ${when} you answered "${flat(e.question)}": ${flat(e.answer)}` };
  if (e.type === 'task.told' && e.by === undefined) return { key: `t\n${String(e.seq)}`, raw: e.text, line: `- ${when} you said: ${flat(e.text)}` };
  return null;
};

/** Reuse the owner's existing privacy and attribution rules when input preparation predates a tell. */
export const steeringAtInput = (event: Stamped | undefined, input: string): string => {
  if (event?.type !== 'task.told' || event.text === '' || input.includes(event.text)) return '';
  const own = ownersOf(event);
  if (own === null) return '';
  if (secretLooking(own.raw) || flat(own.raw) !== own.raw.replace(/\s+/gu, ' ').trim()) throw new Error('pending steering cannot be replayed in full; resend it directly to this worker');
  return input.includes(own.line) ? '' : own.line;
};

/** The stored words of this task's actual goal, whole: local history's caps must not erase a settled goal decision.
 *  Use the same secret guard as events, and never inherit a goal from another repo, even through an unscoped store. */
const goalWord = (store: Pick<Store, 'task' | 'goal'>, taskId: string): string => {
  const task = store.task(taskId);
  if (!task.ok) throw task.error;
  if (!task.value?.goalId) return '';
  const goal = store.goal(task.value.goalId);
  if (!goal.ok) throw goal.error;
  if (goal.value?.repo !== task.value.repo || goal.value.owner.trim() === '' || secretLooking(goal.value.owner)) return '';
  return `For goal ${goal.value.id}, you said:\n${goal.value.owner}`;
};

/** **What the owner said to this task and its goal** (S97, S98): the goal's stored words, the line they typed where the
 *  task was filed from one (`filedWord`), then their own answers on its
 *  cards, the newest per question, and their `/tell` and `/resume` words. Local events stay dated, clipped, at most
 *  six lines, oldest first; '' for no owner words. Only this task's events are read, so nothing of another task or repo comes with them; and a line that looks like a secret
 *  or names one (`floors.ts secretIn`: a `.env`, a key file, `API_KEY`) is left out, because these lines are repeated
 *  into every later brief and review. Read off the goal and events already written, never a second record (R7).
 *  `queued`: the tells still waiting in the runner's queue for the worker's next leg (`tasks.ts proceed`), left out —
 *  they reach it there as `## from the user`, and a brief built after one was said carried it twice, once in the brief. */
export const ownersWord = (store: Pick<Store, 'events' | 'task' | 'goal'>, taskId: string, queued: readonly string[] = [], includeGoal = true): string => {
  const inherited = includeGoal ? goalWord(store, taskId) : '';
  const rows = store.events(taskId, OWNERS_READ, ['task.answered', 'task.told']);
  if (!rows.ok) throw rows.error;
  const said = new Map<string, string>();
  for (const e of rows.value) {
    const own = ownersOf(e);
    if (own === null || (e.type === 'task.told' && queued.includes(e.text))) continue;
    said.delete(own.key);
    if (!secretLooking(own.raw)) said.set(own.key, own.line);
  }
  return [inherited, filedWord(store, taskId, { limit: OWNERS_READ, secret: secretLooking }), ...[...said.values()].slice(-OWNERS_LINES)].filter((line) => line !== '').join('\n');
};

/** **The owner's word as the review reads it** (S98): review #220 asked again what #215's cards had settled at 04:51,
 *  05:12, 05:16 and 05:19 — so it reaches the reviewer as settled scope, a line for `review.ts reviewLineOf`, none for ''. */
export const settledScope = (taskId: string, owner: string | undefined): readonly string[] => (owner === undefined || owner === '' ? [] : [`The owner's decisions on scope for task #${taskId}, from its goal, cards and messages, are settled. They win over the spec's literal words: a change that follows them is not a finding, and none of them is to be asked again. They never lift repository rules, the sandbox, a card or a secret's protection.\n${owner}`]);

/** A task's cards, by the task and the words, taken down when it ends and raised again once it starts: one reading of
 *  when a task ended (R7), for the answerer's questions and the gate's host-login cards alike. */
export const taskCards = (deps: { readonly asker: Asker; readonly bus: EventBus }, o: { readonly waited: boolean }): Cards => {
  const cards = createCards(deps.asker, o);
  deps.bus.subscribe((e) => {
    if (e.type === 'task.done' || e.type === 'task.failed') cards.end(e.taskId);
    else if (e.type === 'task.started') cards.start(e.taskId);
  });
  return cards;
};

export const createAnswerer = (deps: Deps): Answerer => {
  const held: Held = { late: new Map<string, string>(), cards: taskCards(deps, { waited: true }) };
  const delivery = tellAnswers(deps);
  // Only a task has a runner tell channel. Room and spare workers still need the card's answer returned directly.
  const ownCalls = (taskId: string): boolean => taskId !== '' && (deps.supervisor?.ownCalls?.() ?? false);
  const ownerFirst = new Map<string, string>();
  /** Use the same card and wait as every worker question; only its timeout supplies a rule answer. */
  const askOwner = (asked: Asked, signal?: AbortSignal): string => {
    const key = keyOf(asked);
    const pending = ownerFirst.get(key);
    if (pending !== undefined) return pending;
    ownerFirst.set(key, ASKED);
    const task = deps.store.task(asked.taskId);
    if (!task.ok) throw task.error;
    const title = task.value?.briefTitle ?? task.value?.brief.split('\n')[0] ?? 'Worker question';
    const ref: Asked = { ...asked, waited: false, text: `${title}\n${asked.question}`, options: [SUPERVISED.text, ...asked.options.filter((option) => option !== SUPERVISED.text)] };
    let defaultMade: Stamped | null = null;
    const deliver = (answer: string, from: 'user' | 'supervisor'): void => {
      ownerFirst.set(key, answer);
      delivery.send({ taskId: asked.taskId, question: asked.question, answer, from });
    };
    void fromUser(held, ref, signal, (answer) => {
      if (defaultMade === null) return;
      ownerFirst.set(key, answer);
      delivery.send({ taskId: asked.taskId, question: asked.question, answer, from: 'user', insteadOf: defaultMade });
    }).then((given) => {
      if (given === WITHDRAWN || given === UNASKED) {
        ownerFirst.delete(key);
        held.cards.settle(asked.taskId, (question) => question === asked.question);
        return;
      }
      if (given !== null) {
        deliver(given, 'user');
        return;
      }
      const rule = nobodyAskedFor(deps.store, deps.repo, deps.dial?.() ?? BELOW_FULL_AUTO)?.rule ?? '';
      const answer = decide(deps, asked, { ...SUPERVISED, reason: `nobody answered in ${String(WORKER.askTimeoutMs / MS_PER_MINUTE)} min` }, { rule, note: '' });
      defaultMade = answer.made;
      deliver(answer.text, 'supervisor');
    });
    return ASKED;
  };
  /** The card, and what came of it: the words given, or — the dial having taken it — the supervisor's answer. */
  const fromCard = async (asked: Asked, signal?: AbortSignal): Promise<{ readonly decided: string | null; readonly answer: string | null }> => {
    const given = await fromUser(held, asked, signal);
    if (given !== UNASKED) return { decided: null, answer: given };
    const late = await decidedBy(deps, asked, { rule: '', note: WHEN_THE_DIAL_MOVED });
    return { decided: late, answer: late };
  };
  const one = async (taskId: string, question: string, options: readonly string[], signal?: AbortSignal): Promise<string | null> => {
    const owed = delivery.take(taskId, question);
    if (owed !== null) return owed;
    // Memory first, exactly as before — a fact that answers it is a better answer than either a card or a
    // default. Only what memory cannot settle reaches the rule, and under it never reaches a card.
    const hits = recallFor(deps.store, question, taskMemoryContext(deps.store, deps.repo, taskId));
    const remembered = fromMemory(question, hits);
    const already = remembered ?? held.late.get(question) ?? null;
    // **What memory found and did not answer with** goes to the supervisor. Nothing here reached the bar above,
    // which is why this is being asked at all — but a near miss is exactly what a person would have had in their
    // head, and a field fed `[]` on every call would be a dead wire rather than a head start (R29).
    const asked: Asked = { taskId, question, options, recalled: hits.map((m) => m.text) };
    if (already === null && ownCalls(taskId)) return askOwner(asked, signal);
    const decidedText = already === null ? await supervised(deps, asked) : null;
    const settled = already ?? decidedText;
    const got = settled === null ? await fromCard(asked, signal) : { decided: decidedText, answer: settled };
    // Answered any way but the clock — memory, a late answer, the supervisor, or the card itself, which is closed
    // already — the task's own card for these words has nothing left to be answered for (`createCards`). The
    // supervisor was missing from this list, and under “never ask me” its card stayed up (the lane's second R20 review).
    // A worker that stopped waiting has nothing left to read an answer with either (row 41).
    if (got.answer !== null) held.cards.settle(taskId, (q) => q === question);
    return answered(deps.bus, { taskId, question }, { remembered, decided: got.decided, answer: got.answer });
  };
  return {
    flush: delivery.flush,
    ask: async (taskId, question, options, signal) => (await one(taskId, question, options, signal)) ?? PARKED,
    answer: async (taskId, entries) => {
      // Only an entry that asks is a card: "None — …" was one, and the task's next leg waited on it (row 41).
      const questions = entries.filter(asks);
      held.cards.settle(taskId, (q) => !questions.includes(q));
      if (questions.length === 0) return '';
      const lines = await Promise.all(questions.map(async (q) => `- Q: ${q}\n  A: ${(await one(taskId, q, [])) ?? PARKED}`));
      return `## answers\n${lines.join('\n')}`;
    },
  };
};
