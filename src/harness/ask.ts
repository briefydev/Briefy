// Questions travel as events (R16): the harness asks, some client answers, the waiting tool resumes.
import { createHmac, randomBytes } from 'node:crypto';
import { MASKED, type EventBus } from '../core/events.js'; import type { AnswerEffects, CardWords } from '../core/card-effects.js';
import { onAbort } from '../core/abort.js';
import { givenAnswer, seenCard, seenEach, seenKeys, wordsOn } from '../core/seen-card.js';
import { optionSaid, PERMISSION_KEYS } from '../core/words.js'; import { onlyOne } from '../core/card-words.js';
import type { Front } from './front.js';
import type { SitesAsked } from '../memory/grants.js';
import { isHere } from '../ui/repo-name.js'; import type { Off } from '../core/cut-off.js';

/** Whose words an answer is, as the chat runs a line of theirs; absent, nobody named them. */
export type SentBy = Parameters<Front['run']>[1];
/** What comes with an answer. `off`: why what it sets going is not begun once its own wait is over (`answeredOff`). */
type Given = { readonly off?: Off; readonly sent?: SentBy; /** Each answer to a card that takes several, from a place that can send them. */ readonly picked?: readonly string[] | undefined; /** The registered phone that signed it, by name. */ readonly from?: string | undefined };

/** What a card is about, so a client can draw and answer it properly: a permission wants a decision, a bare
 *  question wants words, a plan wants an approval. */
type AskKind = 'permission' | 'question' | 'plan';

type PendingQuestion = { readonly questionId: string; readonly at?: number; readonly text: string; readonly options: readonly string[]; } & Carried & { readonly detail?: Detail } & AskedAgain & Placed;

/** A permission's own facts: who asked, what would run, what it reaches, and whether it can be taken back. They ride the
 *  card, not only the `permission.request` event: a client that attaches after it was raised has no event to read. */
type Detail = { readonly who: string; readonly run: string; readonly reach: string; readonly reversible: boolean; /** Why it is asked although the dial would settle it. */ readonly why?: string | undefined; };

/** What each answer costs, keyed by the answer it belongs to — never a positional array: `choicesFor` reorders
 *  a permission card's options, so an index-aligned list would desync the moment anything else does the same.
 *  This is the same key space `live-dock.ts`'s own table uses, so it falls back to it cleanly. */
type Consequences = Readonly<Record<string, string>>;

/** The rest of what a card carries beside its text and options — all optional, and only two are behaviour:
 *  `stopsWithTask`, the card is one a task's run is waiting on, so stopping that task takes it down (`withdraw`); and
 *  `dialTakes`, the card is one full-auto would not have raised, so the dial reaching full-auto takes it down (`unask`)
 *  and whoever raised it answers as full-auto would have. A card without it — a path past the worktree, a plan, a
 *  floor — is a card on every dial, and stays yours. */
type AskExtra = Carried & { readonly id?: string; readonly detail?: Detail; readonly stopsWithTask?: true; readonly dialTakes?: true | 'here'; /** It waits for a person however long they are away: the last client going leaves it up. */ readonly stands?: boolean; /** The call stopped: only its own card comes down. */ readonly signal?: AbortSignal; /** The front's turn it was raised in (`front.ts`): the turn over, the card comes down (`withdraw`). */ readonly stopsWithTurn?: string; /** Hears the `off` of the answer it gets. */ readonly answeredOff?: ((off: Off | undefined) => void) | undefined } & AskedAgain & Placed;
/** Asked again after a restart by what raised it — a boot's scan, a goal's revive, the next attempt — so an update need
 *  not wait on it (`safe-update.ts`). Never on the event: it is the daemon's own fact about the card. */
type AskedAgain = { readonly kept?: true; /** What the call it asks for was given, uncut; a registered phone may answer a card that has it. */ readonly whole?: () => unknown; /** Its answer is input for the task's worker, one picked too (`handlers.ts onlyPicked`). */ readonly toWorker?: true; /** Told where the person answered it at that terminal: a yes from elsewhere is as good, but not their word typed here. */ readonly answeredHere?: () => void; /** Told whose answer it is, just before the card closes with it. */ readonly answeredBy?: (by: SentBy) => void };
/** The folder a card is about, as its attachment is keyed: every repo lists every repo's cards, so each says whose it
 *  is. Absent on the machine's own — a login of yours. On the event it is the stamp, never a field. `raisedIn`: whose chat asked. */
type Placed = { readonly repo?: string; readonly raisedIn?: string; /** Of a chat's card for sites. Never on the event. */ readonly sites?: SitesAsked };


/** A card answered with `e` comes back as this prefix plus the edited JSON — the one edit protocol every card uses. */
export const EDIT_PREFIX = 'edit:';

export type Asker = {
  /** `input` is what `v` shows and `e` opens in the editor: a tool's arguments, a plan, anything schema-shaped.
   *  `id` names the card when it already has a name elsewhere — a permission request is one card, not two, and
   *  the id the client sees has to be the id that answers it (R27 session: every approval was refused). */
  readonly ask: (text: string, options: readonly string[], extra?: AskExtra) => Promise<string>;
  /** `by`: `owner` from the door a person answers through (`handlers.ts question.answer`), `here` at their own terminal, `phone` by the relay; Briefy closing a card
   *  itself leaves it out, so its words are never taken as yours (`delivery.ts`). */
  readonly answer: (questionId: string, answer: string, by?: 'owner' | 'here' | 'phone', given?: Given) => boolean;
  readonly pending: () => readonly PendingQuestion[];
  /** The open cards this folder's chat is told of, as its windows open them (`opensHere`); `pending` has every repo's. */
  readonly here: () => readonly PendingQuestion[];
  /** When no client is left to answer, every open question is a "no": a blocked turn must end, not wait forever. One
   *  that `stands` stays up: its worker was already told once that nobody answered. */
  readonly denyAll: () => number;
  /** **The task was stopped**: every card its run was waiting on comes down, on every client and in `status.pending`, and
   *  is resolved `WITHDRAWN`. Cards about the task that its run is not waiting on — a lesson it taught — outlive it. The
   *  same for the front's turn (the key `stopsWithTurn` named), answered or stopped: a card left up behind it would hold
   *  every later read of its lane. `stopped`: a kill took them down, and an answer that comes after is told so (`closed`);
   *  a wake, a room at work again, a turn over are not stops, and say only that nothing waits on the answer. */
  readonly withdraw: (taskId: string, cause?: 'stopped') => number;
  /** **The cards this task's run is waiting on** (`stopsWithTask`), in the order they went up: what a tell must not cut
   *  short, and where a line that is one of its answers was meant to go (`tell-card.ts`). A lesson about the task is not one. */
  readonly waitedOn: (taskId: string) => readonly PendingQuestion[];
  /** **The dial reached full-auto**: every card up that full-auto would not have raised (`dialTakes`) comes down as `UNASKED`,
   *  one for this machine alone (`here`) only where the dial was set here. When it did is `never.ts dialMovedTo`'s to say. */
  readonly unask: (dial?: { readonly here?: boolean }) => number;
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
 *  it answers as full-auto would have, and says so in the digest. Moving the dial back down takes none of that back. */
const DIAL_MOVED = 'the dial moved to full-auto, where nobody is asked';
export const UNASKED = `unasked: ${DIAL_MOVED}`;

/** What a card gets when nothing is left to read its answer: its task was stopped under it, or ended, or stopped carrying
 *  its words. Not an answer either: whoever raised it says the call was not run and records nothing as decided. The word
 *  says only that nobody waits, as the task may still be running. */
export const WITHDRAWN = 'withdrawn: nothing is waiting on an answer';

/** What a card a Briefy before this one left open is closed with, at this one's boot: nothing waits on it any more, and its
 *  task asks again when it goes on. Not an answer: one sent to it after is told so, and never acts (`cards-left.ts`). */
export const RESTARTED = 'restarted: the Briefy that asked it stopped';

/** Why a card closed, by what closed it, in the words an answer after it is told: a person's answer, nothing left
 *  waiting on it, nobody there to answer it in time (`NO_CLIENT`: the last client gone, or its clock out), the dial. */
const ANSWERED = 'it was already answered';
const NOTHING_WAITS = 'nothing waits on its answer any more';
const WHY_OF: Readonly<Record<string, string>> = { [WITHDRAWN]: NOTHING_WAITS, [NO_CLIENT]: 'nobody was there to answer it', [UNASKED]: DIAL_MOVED, [RESTARTED]: 'Briefy restarted while it was up — its task asks again when it goes on' };
export const whyOf = (text: string): string => WHY_OF[text] ?? ANSWERED;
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

/** How many closed cards an asker keeps the why of, the oldest going first: an answer to one is told only that it is closed. */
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

/** **A line that is one of a card's own answers**: an option's exact text, or the key that takes it — a permission's
 *  `y a n`, a row's place as a digit. It belongs to the card: never a tell to the task waiting on it (`tell-card.ts`),
 *  never a turn. Any other line is words, and goes where it was said. */
export const answersCard = (card: Pick<PendingQuestion, 'options' | 'kind'>, line: string): boolean => {
  const said = line.trim(), place = Number(said);
  if (optionSaid(said, card.options, card.kind === 'permission' ? PERMISSION_KEYS : {}) !== undefined) return true;
  return String(place) === said && place >= 1 && place <= card.options.length;
};

/** Everything a card carries beside its text and its options, all optional and none of it behaviour. One declaration, for
 *  `AskExtra` and the pending card alike, so a field never reaches one of them and not the other. */
type Carried = { readonly input?: unknown; /** More than one option may be picked. */ readonly several?: true; readonly taskId?: string; /** The goal a plan card is of. */ readonly goalId?: string; /** The front's call the card is for (task row 100). */ readonly callId?: string; /** The front's turn it was raised in. */ readonly turnId?: string; /** Raised by a command the chat's CLI began on its own while a line of the user's waits: the card is not that line's. */ readonly cliOwn?: true; /** Its plain line and the CLI's words (`card-effects.ts cardWords`). */ readonly cardWords?: CardWords; readonly kind?: AskKind; readonly consequences?: Consequences; /** What each answer makes **true**, keyed by the answer: said in the corner once it is taken, in place of the label echoed back (drive row 18). */ readonly outcomes?: Consequences; /** What each answer does, keyed by the answer. */ readonly effects?: AnswerEffects; /** The words are a password (T43): echoed as dots, answered on the bus as `MASKED`. */ readonly secret?: true; /** Raised by the chat or a worker that runs as the user: only the terminal at this machine answers it (`handlers.ts`). */ readonly here?: true; };

/** What `carried` reads it from: an ask's extra, or a `question.asked` event, whose absent fields are `undefined`. */
type Carrying = { readonly [K in keyof Carried]?: Carried[K] | undefined } | undefined;

/** What the call is **about**: the arguments `v` and `e` open, and whose task it belongs to. */
const about = (extra: Carrying): Pick<Carried, 'input' | 'taskId' | 'callId' | 'turnId'> => ({
  ...(extra?.input === undefined ? {} : { input: extra.input }),
  ...(extra?.taskId === undefined || extra.taskId === '' ? {} : { taskId: extra.taskId }),
  ...(extra?.callId === undefined ? {} : { callId: extra.callId }), ...(extra?.turnId === undefined ? {} : { turnId: extra.turnId }),
});

/** What the card **says** beside it: what kind of card it is, and what each answer costs. */
const beside = (extra: Carrying): Pick<Carried, 'kind' | 'consequences' | 'outcomes' | 'secret'> => ({
  ...(extra?.kind === undefined ? {} : { kind: extra.kind }),
  ...(extra?.consequences === undefined ? {} : { consequences: seenEach(extra.consequences) }),
  ...(extra?.outcomes === undefined ? {} : { outcomes: seenEach(extra.outcomes) }),
  ...(extra?.secret === true ? { secret: true } : {}),
});

/** Whose goal a plan card is (`plan-card.ts`): its row and dialog show that goal's kept words. */
const whose = (extra: Carrying): Pick<Carried, 'goalId' | 'cliOwn' | 'cardWords'> => ({ ...(extra?.goalId === undefined || extra.goalId === '' ? {} : { goalId: extra.goalId }), ...(extra?.cliOwn === true ? { cliOwn: true } : {}), ...wordsOn(extra?.cardWords) });
const carried = (extra: Carrying): Carried => ({ ...about(extra), ...whose(extra), ...beside(extra), ...(extra?.effects === undefined ? {} : { effects: seenKeys(extra.effects) }), ...(extra?.here === true ? { here: true } : {}), ...(extra?.several === true ? { several: true } : {}) });

/** What the **card** keeps, which is a little more than what the event carries: a permission's own facts. The
 *  event has them already (`permission.request`), so the client that was there builds the card from those; this
 *  is for the client that was not — a restart, or a second terminal — which has only `status.pending` (R29). */
const placed = (extra: AskExtra | undefined): Placed => ({ ...(extra?.repo === undefined ? {} : { repo: extra.repo }), ...(extra?.sites === undefined ? {} : { sites: extra.sites }), ...(extra?.raisedIn === undefined ? {} : { raisedIn: extra.raisedIn }) });
const held = (extra: AskExtra | undefined): ReturnType<typeof carried> & { detail?: Detail } & AskedAgain & Placed => ({
  ...carried(extra), ...placed(extra),
  ...(extra?.detail === undefined ? {} : { detail: extra.detail }),
  ...(extra?.kept === true ? { kept: true } : {}), ...(extra?.whole === undefined ? {} : { whole: extra.whole }), ...(extra?.toWorker === true ? { toWorker: true } : {}),
});

/** One open card: how it is answered, what a client restores it from, the task whose stop takes it down ('' for a card
 *  no run waits on), and whether the dial reaching full-auto does. */
type Waiting = { readonly resolve: (answer: string) => void; /** Its options as they were given; the question has them as they are shown. */ readonly options: readonly string[]; readonly question: PendingQuestion; readonly stopsWith: string; readonly dialTakes: AskExtra['dialTakes']; readonly stands: boolean; readonly turn: string; readonly answeredHere: (() => void) | undefined; readonly answeredOff: AskExtra['answeredOff']; readonly answeredBy: AskedAgain['answeredBy'] | undefined };
const closedBy = (extra: AskExtra = {}): Omit<Waiting, 'resolve' | 'options' | 'question'> => ({ stopsWith: extra.stopsWithTask === true ? (extra.taskId ?? '') : '', dialTakes: extra.dialTakes, stands: extra.stands === true, turn: extra.stopsWithTurn ?? '', answeredHere: extra.answeredHere, answeredOff: extra.answeredOff, answeredBy: extra.answeredBy });

/** **A card's name, given once**: its name answers it, so no two cards may ever share one, across gates and daemons — a
 *  stale card on a phone would answer the new one. Every name counts on in this process and carries when it started. */
const BASE36 = 36;
const STARTED = Date.now().toString(BASE36);
let named = 0;
export const cardId = (...parts: readonly string[]): string => {
  named += 1;
  return [...parts, STARTED, String(named)].join('-');
};

const listOf = (q: PendingQuestion | undefined, given: Given | undefined): { readonly picked?: string[]; readonly from?: string | undefined } => ({ ...(q?.several === true && given?.picked !== undefined ? { picked: [...given.picked] } : {}), from: given?.from });
const toldOf = ({ question: q, options }: Waiting, text: string, picked: readonly string[] | undefined): string => (q.several === true && picked === undefined && q.options.includes(text) ? onlyOne : String)(givenAnswer(options, text, picked));
/** The bus a card is told on: its folder's stamp where it names one. */
const stampedBy = (bus: EventBus, repo: string | undefined): EventBus => (repo === undefined ? bus : bus.forRepo(repo));

export const createAsker = (bus: EventBus): Asker => {
  const waiting = new Map<string, Waiting>();
  const closed = new Map<string, Kept>();
  /** The card closed: whoever raised it is answered `text`, and `why` is kept for an answer that comes after. */
  const close = (questionId: string, text: string, why: string, { by, ...list }: { readonly by?: 'owner' | 'here' | 'phone' | undefined } & Partial<ReturnType<typeof listOf>> = {}): boolean => {
    const entry = waiting.get(questionId);
    if (!entry) return false;
    waiting.delete(questionId);
    const given = why === ANSWERED ? { given: seal(text) } : {};
    remember(closed, questionId, { ...(entry.question.taskId === undefined ? {} : { taskId: entry.question.taskId }), why: keptWhy(why, text, entry.question), ...given });
    // A secret card's words reach the one who asked and nobody else: the bus, the transcript and every replay
    // hear the mask (T43).
    bus.emit({ type: 'question.answered', questionId, answer: entry.question.secret === true ? MASKED : text, ...list, ...(by === undefined ? {} : { by: 'owner' }), ...(by === 'phone' ? { phone: true } : {}) });
    if (by === 'here') entry.answeredHere?.();
    entry.resolve(toldOf(entry, text, list.picked));
    return true;
  };
  /** **The same answer again** (a reconnect): a client whose socket went before the daemon's ok reached it sends what it
   *  was holding once more (`card-close.ts sendsHeldAnswers`). The card it already closed takes it as said, and nothing
   *  is decided twice; any other answer to a closed card is still refused, told why. */
  const answer = (questionId: string, text: string, by?: 'owner' | 'here' | 'phone', given?: Given): boolean => {
    const card = waiting.get(questionId);
    card?.answeredOff?.(given?.off);
    card?.answeredBy?.(given?.sent);
    return close(questionId, text, whyOf(text), { by, ...listOf(card?.question, given) }) || closed.get(questionId)?.given === seal(text);
  };
  /** Every open card `pick` takes, closed with `text`: how many there were. */
  const closeAll = (pick: (w: Waiting) => boolean, text: string, why = whyOf(text)): number => {
    const ids = [...waiting].flatMap(([id, w]) => (pick(w) ? [id] : []));
    for (const id of ids) close(id, text, why);
    return ids.length;
  };
  const pending = (): readonly PendingQuestion[] => [...waiting.values()].map((w) => w.question);
  return {
    ask: (text, options, extra) => {
      const signal = extra?.signal;
      if (signal?.aborted === true) return Promise.resolve(WITHDRAWN);
      let detach = (): void => undefined;
      return new Promise<string>((resolve) => {
        const questionId = extra?.id ?? cardId('q');
        const shown = carried(extra);
        const question = seenCard({ questionId, at: Date.now(), text, options, ...held(extra) });
        waiting.set(questionId, { resolve: (answer) => { detach(); resolve(answer); }, options, question, ...closedBy(extra) });
        // A folder that is no repo asks on the machine's asker, whose bus stamps nothing: the card names its folder itself.
        stampedBy(bus, question.repo).emit({ type: 'question.asked', questionId, text: question.text, options: [...question.options], ...shown });
        detach = onAbort(signal, () => { close(questionId, WITHDRAWN, NOTHING_WAITS); });
        // A listener can answer or cancel synchronously while the asked event is delivered.
        if (!waiting.has(questionId)) detach();
      });
    },
    answer,
    pending,
    here: pending,
    denyAll: () => closeAll((w) => !w.stands, NO_CLIENT),
    withdraw: (key, cause) => (key === '' ? 0 : closeAll((w) => w.stopsWith === key || w.turn === key, WITHDRAWN, cause === 'stopped' ? STOPPED : NOTHING_WAITS)),
    waitedOn: (taskId) => (taskId === '' ? [] : [...waiting.values()].filter((w) => w.stopsWith === taskId).map((w) => w.question)),
    unask: (dial) => closeAll((w) => w.dialTakes !== undefined && (dial?.here === true || (w.dialTakes === true && w.question.here !== true)), UNASKED),
    closed: (questionId) => closed.get(questionId),
    left: (questionId, taskId) => { remember(closed, questionId, { ...(taskId === undefined ? {} : { taskId }), why: whyOf(RESTARTED) }); },
  };
};

/** A repo's own asker, plus the machine's and every other repo's (`elsewhere`).
 *
 *  A card about a folder is raised on the machine's asker, because the folder has no attachment yet, and a card crosses to
 *  every client (`serve.ts CROSSES_REPOS`), whichever repo that client is attached to. So a repo's asker also answers what
 *  the others hold, and lists it as pending: that restores a card to a client that attaches after it was raised. */
export const alsoAnswers = (own: Asker, shared: Asker, elsewhere: () => Iterable<Answers> = () => []): Asker => {
  // Own first, each once: the daemon's set of every repo's holds this one too.
  const every = (): readonly Answers[] => [...new Set([own, shared, ...elsewhere()])];
  return {
    ask: own.ask,
    answer: (questionId, answer, by, given) => every().some((a) => a.answer(questionId, answer, by, given)),
    pending: () => every().flatMap((a) => a.pending()),
    here: () => [...own.here(), ...shared.here()],
    denyAll: () => own.denyAll(),
    withdraw: (taskId, cause) => own.withdraw(taskId, cause),
    waitedOn: (taskId) => own.waitedOn(taskId),
    // The machine's cards — a folder offered as a repo — are no dial's: a dial is a folder's (fb53388), and there is none.
    unask: (dial) => own.unask(dial),
    closed: (questionId) => every().map((a) => a.closed(questionId)).find((c) => c !== undefined),
  };
};

/** **A repo's asker on the daemon's** (`boot.ts attachRepo`): its own, held among every repo's (`askers`) so an answer from
 *  any client reaches it, until `drop` lets the repo go. A folder that is no repo asks on the machine's. Each card says its folder.
 *  `machine` is the machine's as this attachment holds it: the very `asker` of a folder that is no repo, so a reader that
 *  tells the two apart still can (`shadow.ts stop`). */
export const repoAsker = (bus: EventBus, daemon: { readonly asker: Asker; readonly askers: Set<Answers> }, repo: string, folder: string): { readonly asker: Asker; readonly machine: Asker; readonly drop: () => void } => {
  const placed = (a: Asker): Asker => ({ ...a, ask: (text, options, extra) => a.ask(text, options, { repo: folder, ...extra }), here: () => a.here().filter((q) => isHere(folder, q.repo) || q.raisedIn === folder) });
  if (repo === '') {
    const machine = placed(daemon.asker);
    return { asker: machine, machine, drop: () => undefined };
  }
  const own = createAsker(bus);
  daemon.askers.add(own);
  return { asker: placed(alsoAnswers(own, daemon.asker, () => daemon.askers)), machine: daemon.asker, drop: () => daemon.askers.delete(own) };
};
