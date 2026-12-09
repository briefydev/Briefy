// Questions travel as events (R16): the harness asks, some client answers, the waiting tool resumes.
import { createHmac, randomBytes } from 'node:crypto';
import { MASKED, type EventBus } from '../core/events.js';
import { onAbort } from '../core/abort.js';

/** What a card is about, so a client can draw and answer it properly: a permission wants a decision, a bare
 *  question wants words, a plan wants an approval. */
type AskKind = 'permission' | 'question' | 'plan';

type PendingQuestion = { readonly questionId: string; readonly text: string; readonly options: readonly string[]; } & Carried & { readonly detail?: Detail } & AskedAgain & Placed;

/** A permission's own facts: who asked, what would run, what it reaches, and whether it can be taken back. They
 *  ride the card, not only the `permission.request` event — a client that attaches **after** a card was raised
 *  has no event to build them from, so a restart used to bring the card back without the one row that says what
 *  it costs, and without the `v` and `e` that show and edit it (found by driving it, R27; R29). */
type Detail = { readonly who: string; readonly run: string; readonly reach: string; readonly reversible: boolean };

/** What each answer costs, keyed by the answer it belongs to — never a positional array: `choicesFor` reorders
 *  a permission card's options, so an index-aligned list would desync the moment anything else does the same.
 *  This is the same key space `live-dock.ts`'s own table uses, so it falls back to it cleanly. */
type Consequences = Readonly<Record<string, string>>;

/** The rest of what a card carries beside its text and options — all optional, and only two are behaviour:
 *  `stopsWithTask`, the card is one a task's run is waiting on, so stopping that task takes it down (`withdraw`); and
 *  `dialTakes`, the card is one full-auto would not have raised, so the dial reaching full-auto takes it down (`unask`)
 *  and whoever raised it answers as full-auto would have. A card without it — a path past the worktree, a plan, a
 *  floor — is a card on every dial, and stays yours. */
type AskExtra = Carried & { readonly id?: string; readonly detail?: Detail; readonly stopsWithTask?: true; readonly dialTakes?: true; /** The call stopped: only its own card comes down. */ readonly signal?: AbortSignal; /** The front's turn it was raised in (`front.ts`): the turn over, the card comes down (`withdraw`). */ readonly stopsWithTurn?: string } & AskedAgain & Placed;
/** Asked again after a restart by what raised it — a boot's scan, a goal's revive, the next attempt — so an update need
 *  not wait on it (`safe-update.ts`). Never on the event: it is the daemon's own fact about the card. */
type AskedAgain = { readonly kept?: true };
/** The folder a card is about, as its attachment is keyed: every repo lists every repo's cards, so each says whose it
 *  is. Absent on the machine's own — a login of yours. On the event it is the stamp, never a field. */
type Placed = { readonly repo?: string };


/** A card answered with `e` comes back as this prefix plus the edited JSON — the one edit protocol every card uses. */
export const EDIT_PREFIX = 'edit:';

export type Asker = {
  /** `input` is what `v` shows and `e` opens in the editor: a tool's arguments, a plan, anything schema-shaped.
   *  `id` names the card when it already has a name elsewhere — a permission request is one card, not two, and
   *  the id the client sees has to be the id that answers it (R27 session: every approval was refused). */
  readonly ask: (text: string, options: readonly string[], extra?: AskExtra) => Promise<string>;
  /** `by`: `owner` from the door a person answers through (`handlers.ts question.answer`); Briefy closing a card
   *  itself leaves it out, so its words are never filed as yours (`ledger.ts`). */
  readonly answer: (questionId: string, answer: string, by?: 'owner') => boolean;
  readonly pending: () => readonly PendingQuestion[];
  /** When no client is left to answer, every open question is a "no": a blocked turn must end, not wait forever. */
  readonly denyAll: () => number;
  /** **The task was stopped**: every card its run was waiting on comes down, on every client and in `status.pending`,
   *  and is resolved `WITHDRAWN`. A card for a task you killed while it was parked stayed up until its own clock
   *  refused it, ten minutes on, answering into nothing (delete-79's verifier, 2026-09-13). Cards about the task that
   *  its run is not waiting on — a lesson it taught — outlive it. The same for **the front's turn** (the key
   *  `stopsWithTurn` named): answered, or stopped by Esc or the next line, its cards come down. A turn stopped
   *  under its card had left the card up and the goal behind it waiting on the front's browser lane: every later
   *  read queued behind it without a word — two hours, the owner's LinkedIn card of 2026-09-23 23:29. `stopped`: a
   *  kill took them down — yours or a watch's — and an answer that comes after is told so (`closed`); a wake, a room
   *  at work again, a turn over are not stops, and say only that nothing waits on the answer. */
  readonly withdraw: (taskId: string, cause?: 'stopped') => number;
  /** **The cards this task's run is waiting on** (`stopsWithTask`), in the order they went up: what a tell must not cut
   *  short, and where a line that only answers was meant to go (`tell-card.ts`). A lesson about the task is not one. */
  readonly waitedOn: (taskId: string) => readonly PendingQuestion[];
  /** **The dial reached full-auto** (the owner, 2026-09-16, #70 "is asking" after the move: "it should adapt"): every
   *  card up that full-auto would not have raised (`dialTakes`) comes down, on every client and in `status.pending`,
   *  and is resolved `UNASKED`. Whether the dial has reached it is not decided here — `never.ts dialMovedTo` reads that
   *  off the one reading every raiser reads (R7) — only which cards are its to take. */
  readonly unask: () => number;
  /** **Why a card is closed**, for an answer that comes after it (row 41): the task it was for and the reason — or
   *  nothing, for a card this asker never held or no longer remembers (`CLOSED_KEPT`). `closedLine` says it. */
  readonly closed: (questionId: string) => Closed | undefined;
  /** A card a Briefy before this one left open, closed at this one's boot (`RESTARTED`): kept as this asker's own
   *  closed cards are, so an answer that comes after is told why. */
  readonly left?: (questionId: string, taskId: string | undefined) => void;
};

/** What another repo's asker is to this one: where an answer may go, and what it lists as open (`alsoAnswers`). */
export type Answers = Pick<Asker, 'answer' | 'pending' | 'closed'>;

/** A closed card, as an answer that comes after it is told of it: the task it was for, and why it closed. */
export type Closed = { readonly taskId?: string; readonly why: string };

/** What a card gets when the last client goes: not an answer, just nobody there. Anything that is not an explicit
 *  yes is refused all the same, so this is safe for permissions and honest for a plan card (R20 review). */
export const NO_CLIENT = 'parked';

/** What a card gets when the dial reaches full-auto under it: not an answer either, and kept for nothing. Whoever raised
 *  it answers as full-auto would have — the compile assumes, the answerer asks the supervisor, the gate allows — and
 *  says in the digest that it did so when you moved. Moving the dial back down takes none of that back: an answer
 *  given is given, and the question is not asked again (2026-09-16). */
const DIAL_MOVED = 'the dial moved to full-auto, where nobody is asked';
export const UNASKED = `unasked: ${DIAL_MOVED}`;

/** What a card gets when nothing is left to read its answer: its task was stopped under it, or — a question's card —
 *  its task ended, or stopped carrying its words. Not an answer either. Whoever raised it says the call was not run
 *  and records nothing as decided (`permissions.ts`, `answers.ts`). The word says only that nobody waits: it is kept
 *  in the transcript, and it read "the task was stopped" for a card taken down on a task still running (the cards
 *  lane's second R20 review). */
export const WITHDRAWN = 'withdrawn: nothing is waiting on an answer';

/** What a card a Briefy before this one left open is closed with, at this one's boot (scale step 6d): nothing waits on
 *  it any more — the run that asked went with that daemon — and its task asks again when it goes on. Not an answer:
 *  one sent to it after is told so, and never acts (`cards-left.ts`). */
export const RESTARTED = 'restarted: the Briefy that asked it stopped';

/** Why a card closed, by what closed it, in the words an answer after it is told: a person's answer, nothing left
 *  waiting on it, nobody there to answer it in time (`NO_CLIENT`: the last client gone, or its clock out), the dial. */
const ANSWERED = 'it was already answered';
const NOTHING_WAITS = 'nothing waits on its answer any more';
const WHY_OF: Readonly<Record<string, string>> = { [WITHDRAWN]: NOTHING_WAITS, [NO_CLIENT]: 'nobody was there to answer it', [UNASKED]: DIAL_MOVED, [RESTARTED]: 'Briefy restarted while it was up — its task asks again when it goes on' };
const whyOf = (text: string): string => WHY_OF[text] ?? ANSWERED;
/** How much of the answer that closed a card a later answer is told: a label whole, a question's long answer cut. */
const SHOWN_ANSWER_CHARS = 80;
/** **What a later answer is told the card closed with** (front-door E2): two doors answering one card at once, the one
 *  that lost learns the answer that applied, not only that one did — never a secret's words (T43), which the bus masks. */
const keptWhy = (why: string, text: string, card: { readonly secret?: true }): string => {
  if (why !== ANSWERED || card.secret === true) return why;
  return `${ANSWERED}: ${text.length > SHOWN_ANSWER_CHARS ? `${text.slice(0, SHOWN_ANSWER_CHARS)}…` : text}`;
};
/** Whether an answer is a person's, and not the word a card closed with when nobody answered it. */
export const ownAnswer = (text: string): boolean => whyOf(text) === ANSWERED;
/** …and a withdraw a kill made (`withdraw`'s `stopped`). */
const STOPPED = 'its task was stopped';

/** **The one sentence an answer gets once its card is closed** (row 41), whichever door it came from: the daemon's
 *  refusal (`handlers.ts question.answer`), said as it is by Slack, Telegram, the phone's page and the shell. It was
 *  `no such question`, and each door wrapped that its own way — terse for a person, and silent on why. */
export const closedLine = (c: Closed | undefined): string => (c === undefined ? 'that card is closed' : `${c.taskId === undefined ? 'briefy' : `#${c.taskId}`}'s card is closed — ${c.why}`);

/** How many closed cards an asker keeps the why of: a late answer comes seconds or minutes after its card came down,
 *  and a busy repo raises fewer cards than this in a day. The oldest goes first; an answer to it is told only that
 *  the card is closed. */
const CLOSED_KEPT = 256;
/** A closed card as the asker keeps it: with a seal of the answer a person closed it with (`given`), never its words —
 *  a secret's included, so the same password sent again after a lost ok is matched without being kept (T43). */
type Kept = Closed & { readonly given?: string };
const SEAL_BYTES = 32;
const SEAL_KEY = randomBytes(SEAL_BYTES);
const seal = (text: string): string => createHmac('sha256', SEAL_KEY).update(text).digest('hex');
const remember = (kept: Map<string, Kept>, questionId: string, c: Kept): void => {
  kept.delete(questionId);
  kept.set(questionId, c);
  const oldest = kept.keys().next();
  if (kept.size > CLOSED_KEPT && oldest.done !== true) kept.delete(oldest.value);
};

/** The words a line is made of when all it does is answer: a card's own answers and keys, the acknowledgements people
 *  type at one, and a number — the row a card's digit picks. Each must stand as a whole word of the line. */
const ANSWER_WORDS = 'allow|allowed|always|deny|denied|once|y|yes|yep|yeah|yup|n|no|nope|nah|a|ok|okay|k|sure|fine|right|correct|agreed|approve|approved|accept|go|ahead|on|continue|proceed|carry|keep|going|do|it|this|that|thanks|thank|you|thx|ty|please|cool|great|good|nice|perfect|alright|lgtm|\\d+';
const ANSWERS_ONLY = new RegExp(`^(?:(?:${ANSWER_WORDS})(?: |$))*$`, 'u');

/** **A line that only answers** (a live session, 2026-10-01): "allow", "yes, go ahead", "ok", "👍" — a card's answer,
 *  an acknowledgement, or no word at all, so no act in it. It belongs to a card: it is never a tell to a task waiting
 *  on one (`tell-card.ts`) and never a standing line (`learned.ts oneOff`). One word of anything else — "use pnpm",
 *  "no tests" — is an act, and goes where it was said. */
export const answersOnly = (line: string): boolean => ANSWERS_ONLY.test(line.toLowerCase().replace(/['’]/gu, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim());

/** The optional half of a card, kept off `ask` itself: every field is the same "present or absent" shape, and
 *  four of them in one expression put it over the complexity cap. */
/** Everything a card carries beside its text and its options, all optional and none of it behaviour: what the
 *  call is about, what kind of card it is, and what each answer costs. One declaration, because `AskExtra` and the
 *  pending card restating it was one shape written three times, and the third copy is how a field comes to reach one
 *  of them and not the others. Shadow's would-be answer rode here until shadow stopped raising cards (2026-09-14). */
type Carried = { readonly input?: unknown; readonly taskId?: string; /** The goal a plan card is of. */ readonly goalId?: string; /** The front's call the card is for (task row 100). */ readonly callId?: string; readonly kind?: AskKind; readonly consequences?: Consequences; /** What each answer makes **true**, keyed by the answer: said in the corner once it is taken, in place of the label echoed back (drive row 18). */ readonly outcomes?: Consequences; /** The words are a password (T43): echoed as dots, answered on the bus as `MASKED`. */ readonly secret?: true; };

/** What `carried` reads it from: an ask's extra, or a `question.asked` event, whose absent fields are `undefined`. */
type Carrying = { readonly [K in keyof Carried]?: Carried[K] | undefined } | undefined;

/** What the call is **about**: the arguments `v` and `e` open, and whose task it belongs to. */
const about = (extra: Carrying): Pick<Carried, 'input' | 'taskId' | 'callId'> => ({
  ...(extra?.input === undefined ? {} : { input: extra.input }),
  ...(extra?.taskId === undefined || extra.taskId === '' ? {} : { taskId: extra.taskId }),
  ...(extra?.callId === undefined ? {} : { callId: extra.callId }),
});

/** What the card **says** beside it: what kind of card it is, and what each answer costs. */
const beside = (extra: Carrying): Pick<Carried, 'kind' | 'consequences' | 'outcomes' | 'secret'> => ({
  ...(extra?.kind === undefined ? {} : { kind: extra.kind }),
  ...(extra?.consequences === undefined ? {} : { consequences: extra.consequences }),
  ...(extra?.outcomes === undefined ? {} : { outcomes: extra.outcomes }),
  ...(extra?.secret === true ? { secret: true } : {}),
});

/** Whose goal a plan card is (`plan-card.ts`): its row and dialog show that goal's kept words. */
const goalOf = (extra: Carrying): Pick<Carried, 'goalId'> => (extra?.goalId === undefined || extra.goalId === '' ? {} : { goalId: extra.goalId });
const carried = (extra: Carrying): Carried => ({ ...about(extra), ...goalOf(extra), ...beside(extra) });

/** What the **card** keeps, which is a little more than what the event carries: a permission's own facts. The
 *  event has them already (`permission.request`), so the client that was there builds the card from those; this
 *  is for the client that was not — a restart, or a second terminal — which has only `status.pending` (R29). */
const held = (extra: AskExtra | undefined): ReturnType<typeof carried> & { detail?: Detail } & AskedAgain & Placed => ({
  ...carried(extra),
  ...(extra?.detail === undefined ? {} : { detail: extra.detail }),
  ...(extra?.kept === true ? { kept: true } : {}),
  ...(extra?.repo === undefined ? {} : { repo: extra.repo }),
});

/** One open card: how it is answered, what a client restores it from, the task whose stop takes it down ('' for a card
 *  no run waits on), and whether the dial reaching full-auto does. */
type Waiting = { readonly resolve: (answer: string) => void; readonly question: PendingQuestion; readonly stopsWith: string; readonly dialTakes: boolean; readonly turn: string };

/** **A card's name, given once** (row 41, 2026-10-01): its name answers it, so no two cards may ever share one. Each
 *  asker, gate and answerer counted from 1 — a worker parked and resumed under a gate booted again asked
 *  `p-<worker>-1` a second time for another command, and a daemon started again named its first card `q1` once more,
 *  which a stale card on a phone would have answered. So every name counts on in this process and carries when it
 *  started. */
const BASE36 = 36;
const STARTED = Date.now().toString(BASE36);
let named = 0;
export const cardId = (...parts: readonly string[]): string => {
  named += 1;
  return [...parts, STARTED, String(named)].join('-');
};

/** The bus a card is told on: its folder's stamp where it names one. */
const stampedBy = (bus: EventBus, repo: string | undefined): EventBus => (repo === undefined ? bus : bus.forRepo(repo));

export const createAsker = (bus: EventBus): Asker => {
  const waiting = new Map<string, Waiting>();
  const closed = new Map<string, Kept>();
  /** The card closed: whoever raised it is answered `text`, and `why` is kept for an answer that comes after. */
  const close = (questionId: string, text: string, why: string, by?: 'owner'): boolean => {
    const entry = waiting.get(questionId);
    if (!entry) return false;
    waiting.delete(questionId);
    const given = why === ANSWERED ? { given: seal(text) } : {};
    remember(closed, questionId, { ...(entry.question.taskId === undefined ? {} : { taskId: entry.question.taskId }), why: keptWhy(why, text, entry.question), ...given });
    // A secret card's words reach the one who asked and nobody else: the bus, the transcript and every replay
    // hear the mask (T43).
    bus.emit({ type: 'question.answered', questionId, answer: entry.question.secret === true ? MASKED : text, ...(by === undefined ? {} : { by }) });
    entry.resolve(text);
    return true;
  };
  /** **The same answer again** (a reconnect): a client whose socket went before the daemon's ok reached it sends what it
   *  was holding once more (`card-close.ts sendsHeldAnswers`). The card it already closed takes it as said, and nothing
   *  is decided twice; any other answer to a closed card is still refused, told why. */
  const answer = (questionId: string, text: string, by?: 'owner'): boolean => close(questionId, text, whyOf(text), by) || closed.get(questionId)?.given === seal(text);
  /** Every open card `pick` takes, closed with `text`: how many there were. */
  const closeAll = (pick: (w: Waiting) => boolean, text: string, why = whyOf(text)): number => {
    const ids = [...waiting].flatMap(([id, w]) => (pick(w) ? [id] : []));
    for (const id of ids) close(id, text, why);
    return ids.length;
  };
  return {
    ask: (text, options, extra) => {
      const signal = extra?.signal;
      if (signal?.aborted === true) return Promise.resolve(WITHDRAWN);
      let detach = (): void => undefined;
      return new Promise<string>((resolve) => {
        const questionId = extra?.id ?? cardId('q');
        const shown = carried(extra);
        const question = { questionId, text, options, ...held(extra) };
        waiting.set(questionId, { resolve: (answer) => { detach(); resolve(answer); }, question, stopsWith: extra?.stopsWithTask === true ? (extra.taskId ?? '') : '', dialTakes: extra?.dialTakes === true, turn: extra?.stopsWithTurn ?? '' });
        // **The card is stamped with its folder** (the 17-job matrix, 2026-11-30): a folder that is no repo asks on the
        // machine's asker, whose bus stamps nothing, so its card crossed to every window as "briefy asks" with no name.
        stampedBy(bus, question.repo).emit({ type: 'question.asked', questionId, text, options: [...options], ...shown });
        detach = onAbort(signal, () => { close(questionId, WITHDRAWN, NOTHING_WAITS); });
        // A listener can answer or cancel synchronously while the asked event is delivered.
        if (!waiting.has(questionId)) detach();
      });
    },
    answer,
    pending: () => [...waiting.values()].map((w) => w.question),
    denyAll: () => closeAll(() => true, NO_CLIENT),
    withdraw: (key, cause) => (key === '' ? 0 : closeAll((w) => w.stopsWith === key || w.turn === key, WITHDRAWN, cause === 'stopped' ? STOPPED : NOTHING_WAITS)),
    waitedOn: (taskId) => (taskId === '' ? [] : [...waiting.values()].filter((w) => w.stopsWith === taskId).map((w) => w.question)),
    unask: () => closeAll((w) => w.dialTakes, UNASKED),
    closed: (questionId) => closed.get(questionId),
    left: (questionId, taskId) => { remember(closed, questionId, { ...(taskId === undefined ? {} : { taskId }), why: whyOf(RESTARTED) }); },
  };
};

/** A repo's own asker, plus the machine's.
 *
 *  A card about a *folder* — the offer to make one a repo — is raised on the shared asker, because the folder
 *  has no attachment yet and every client of the daemon may answer it. But a client attached to a real repo
 *  answers through *that* repo's asker (`boot.ts`), which has never heard of the card: the answer was dropped
 *  and the card could not be dismissed at all. Driven by hand, 2026-09-06 (R27).
 *
 *  So a repo's asker also answers what the machine's is holding, and lists it as pending — which is what makes
 *  `status.pending` restore such a card to a client that attaches after it was raised.
 *
 *  **And what every other repo's is holding** (`elsewhere`, S206): a card crosses to every client (`serve.ts
 *  CROSSES_REPOS`) and its name is the daemon's alone (`cardId`), yet a client attached to Briefy answering a card
 *  asked in Z_1 was told "that card is closed" while it stood open there (the owner, 2026-10-17 22:01). The answer
 *  goes to the repo the card lives in, and every repo lists it as pending, as every screen shows it: `question.why`
 *  calls it open, and `status.pending` restores it to a client that attaches after it was raised. */
export const alsoAnswers = (own: Asker, shared: Asker, elsewhere: () => Iterable<Answers> = () => []): Asker => {
  // Own first, each once: the daemon's set of every repo's holds this one too.
  const every = (): readonly Answers[] => [...new Set([own, shared, ...elsewhere()])];
  return {
    ask: own.ask,
    answer: (questionId, answer, by) => every().some((a) => a.answer(questionId, answer, by)),
    pending: () => every().flatMap((a) => a.pending()),
    denyAll: () => own.denyAll(),
    withdraw: (taskId, cause) => own.withdraw(taskId, cause),
    waitedOn: (taskId) => own.waitedOn(taskId),
    // The machine's cards — a folder offered as a repo — are no dial's: a dial is a folder's (fb53388), and there is none.
    unask: () => own.unask(),
    closed: (questionId) => every().map((a) => a.closed(questionId)).find((c) => c !== undefined),
  };
};

/** **A repo's asker on the daemon's** (`boot.ts attachRepo`): its own, held among every repo's (`askers`) so an answer from
 *  any client reaches it, until `drop` lets the repo go. A folder that is no repo asks on the machine's. Each card says its folder.
 *  `machine` is the machine's as this attachment holds it: the very `asker` of a folder that is no repo, so a reader that
 *  tells the two apart still can (`shadow.ts stop`). */
export const repoAsker = (bus: EventBus, daemon: { readonly asker: Asker; readonly askers: Set<Answers> }, repo: string, folder: string): { readonly asker: Asker; readonly machine: Asker; readonly drop: () => void } => {
  const placed = (a: Asker): Asker => ({ ...a, ask: (text, options, extra) => a.ask(text, options, { repo: folder, ...extra }) });
  if (repo === '') {
    const machine = placed(daemon.asker);
    return { asker: machine, machine, drop: () => undefined };
  }
  const own = placed(createAsker(bus));
  daemon.askers.add(own);
  return { asker: alsoAnswers(own, daemon.asker, () => daemon.askers), machine: daemon.asker, drop: () => daemon.askers.delete(own) };
};
