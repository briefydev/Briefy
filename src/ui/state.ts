// Pure reducer from daemon events to what the screen shows. No IO, fully testable.
import { goalDropState, ACK, type NewsAbout, type Stamped, type Unknown } from '../core/events.js';
import { PHONE_FROM } from '../core/relay.js'; import type { CardWords } from '../core/card-effects.js';
import { withFault, type Fault } from '../core/fault.js';
import type { BrowserState } from '../browser/protocol.js'; import { heldWork, workHeard, type CliWork } from './cli-work.js';
import { picturesAfter, type ChatPicture } from './chat-pictures.js';
import { argOf, didOf, factOf, failedMade, failureOf, refusedIn } from './fact.js';
import { answeredHead, askedNames, decidedForm, formOf, pausedOverDenied, placedAt, plainForm, refusedForm, rememberName, riskOf, runningForm, type Named } from './forms.js';
import { provedAfter, redAfter, type Proved, type RedOnMerge } from './proved.js';
import { surfaceOf, undoOf, type Surface } from './surfaces.js';
import { MAX_TRANSCRIPT_LINES } from './keys.js'; import { carriedLine } from './carried.js';
import { afterDoing, callDoing, failedDoing, frontLook } from './doing-words.js';
import { shortOfIdentity } from '../providers/models.js';
import { fixGuess, fixStands, lineAsked, taskGuess, type Guess } from './fix-guess.js';
import { open, thought, type Thinking } from './thinking.js';
import { openedBy, type OpenTurns } from './open-turns.js';
import { planningLast, replanned } from './planning-lines.js';
import { blockNear, pastLine } from './ack-lines.js';
import { answeredOn, cardKept, cardSent, deferCard, permissionDetail, restoreQuestions, timedWaits, withQuestion, without, workedOf, type Wait } from './card-queue.js';
import { answeredBy, heldFrom, intoReply, opened, saidOnce, settledBy, settledOf } from './said-once.js';

/** What the conversation is made of (UITodo C, the flow map): your turns on a spine, the block a line compiled
 *  to, C2's tool grammar, streamed replies, and — as C2 pairs — the few lifecycle facts worth a row. No kind
 *  here is a sentence of prose about a task; that channel was deleted, and the rows it printed live on the
 *  board, in the S1 live block, or in the transcript. */
export type Line =
  /** `echo`: printed the moment the line was sent (C2), before the daemon's `turn.started` confirmed it. */
  | { readonly kind: 'you'; readonly text: string; readonly at: number; /** The turn it began, once the daemon said so. */ readonly turnId?: string; readonly echo?: true; /** Who sent it, when not the person at their own composer: `briefy say`, an agent, the phone (front-door E2). */ readonly from?: string }
  | { readonly kind: 'reply'; readonly turnId: string; readonly text: string; readonly done: boolean; /** The answer to a memory line (`never …`, `always …`): its `#N` are memory's own numbers, never a task's (`conversation.ts replySaid`). */ readonly memory?: true; /** What it wrote after the turn's bookkeeping call, held off the screen until that stretch ends, where a repeat takes the answer's place (`said-once.ts`). Absent: nothing held. */ readonly after?: string }
  /** A front tool's call (`⏺ verb subject`) and what it returned (`⎿ fact`), one line each. `doing`: the status row's
   *  sentence while it runs — "merging g10" (task row 81, `doing-words.ts`); `after`: its words once the answer is back
   *  and the model reads it — "reading the matches" (task row 100). `callId` puts its answer under it, `turnId` says
   *  whether it can still be out, `at` starts its clock, `said` is when its words began — while the model wrote it — and
   *  `step` is what a long one says it is on now (`tool.progress`: a browser goal's steps). */
  | { readonly kind: 'call'; readonly name: string; readonly arg: string; readonly doing?: string; readonly after?: string; /** Its row's words once it failed, where `doing` names only a part of what ran. */ readonly undone?: string | undefined; readonly callId: string; readonly turnId: string; readonly at: number; readonly said?: number; readonly step?: string; /** It only looks (`doing-words.ts frontLook`): a run of these folds to one line. */ readonly look?: true }
  /** `failed`: the call came back with an error — the row takes the fail ink, and `fact` is the error's own
   *  words as a person reads them, never the word `error` (which is what the payload's one key printed as). */
  | { readonly kind: 'result'; readonly fact: string; readonly ms: number; readonly failed?: true; /** It never ran: the dial, a card or its own CLI said no. */ readonly refused?: true; readonly callId: string; readonly at: number; /** What the call did, read off its whole answer where that differs from what it was asked (`pr-publication.ts pushedOnlyHeadline`): its row's head says this. */ readonly did?: string }
  /** The client's own words — a rejected call, a chord that reached nothing, what happened while you were away.
   *  One quiet line; never a task's, whose facts have rows. */
  | { readonly kind: 'note'; readonly text: string; /** The daemon's news (an event turn), by its turn: drawn only where no answer came (task row 62). */ readonly news?: string; /** What each line of that news is about (`turn.started.news`). */ readonly about?: readonly NewsAbout[] }
  /** The turn failed: the one coloured line on the screen (C1). */
  | { readonly kind: 'failed'; readonly text: string; /** What failed, why and what to do now, as its maker said it (`core/fault.ts`). */ readonly fault?: Fault }
  /** What a line compiled to before anything ran — the S1 block, from the daemon's own event; the spine closes
   *  with `#N started` once the work begins. */
  | { readonly kind: 'compiled'; readonly taskId: string; readonly task: string; readonly constraints: readonly string[]; readonly doneWhen: readonly string[]; readonly mode: string; readonly started: boolean }
  /** A lifecycle fact in C2's grammar: `⏺ verb subject … fact` and, when it has one, `⎿ result … right`. A pair
   *  keyed like one already on screen replaces it in place — that is how a review's verdict lands under the row
   *  that filed it. `why` is the transcript's longer form (a vendor's own exit text); the room never draws it. */
  | { readonly kind: 'pair'; readonly key: string; readonly ink: 'accent' | 'fail'; /** A review with nothing in its way and all of it read. */ readonly clear?: true; /** What its review found changed that nobody asked for, and the verdict without it. */ readonly unasked?: { readonly said: string; readonly rest: string }; readonly verb: string; readonly subject: string; readonly fact: string; readonly result: string; readonly right: string; readonly why?: string; /** The refused command as it was written, its lines kept: the chat shows the first and folds the rest. */ readonly run?: string; /** A failure's fault, as its maker said it (`core/fault.ts`). */ readonly fault?: Fault; /** The task this fact is about: every pair of one task is drawn as one card (task row 62). */ readonly task?: string; /** The task whose liveness fills this row until it settles (C4, C5): `doing` draws the ticking `⎿` line under it, `reading` puts the review's clock in its fact column, `planning` is `doing` for a goal its planner is on (`taskId` the goal's). Dropped by the form that upgrades the row. */ readonly live?: { readonly taskId: string; readonly says: 'doing' | 'reading' | 'planning' }; /** How many of its kind came, where it is output Briefy does not model. */ readonly times?: number }
  /** One quiet line about memory: `# kept: …`. */
  | { readonly kind: 'memo'; readonly text: string }
  /** The turn's own end, under its answer (the reference CLI's `✻ … · done 11:35`): how long it took, what it spent and
   *  the clock — the working row's own three facts, settled. Only a turn that answered in words has one: a task line
   *  closes on its block's `╰ #N started`, and a command with a surface of its own is said there. */
  | { readonly kind: 'ended'; readonly turnId: string; readonly ms: number; readonly tokens: number; readonly at: number; /** How much of the turn's time a card of the chat's waited on you (`card-queue.ts workedOf`), already taken out of `ms`; absent when none. */ readonly waited?: number; /** What Briefy checked of what the turn made (`turn.done` `receipt`). */ readonly receipt?: string; /** The model its vendor said served the turn (`turn.done` `model`); absent where none did. */ readonly model?: string }
  /** A caption of the dry run (task row 54): which stage of the loop just happened, from the daemon's own event. */
  | { readonly kind: 'step'; readonly n: number; readonly of: number; readonly text: string; readonly fail: boolean; /** The task a one-time tip is about: its line goes when that task merges (`news-said.ts`). */ readonly task?: string };

/** Lines carry their sequence so the renderer keys them stably instead of by index. */
export type Keyed = Line & { readonly seq: number };

/** `taskId` is the task the card belongs to, when it has one: a permission a worker is blocked on. A front
 *  question or a plan card belongs to no row, so it carries none. */
export type Question = {
  readonly questionId: string;
  readonly text: string;
  /** When it was raised; absent from an older daemon. */
  readonly at?: number;
  readonly options: readonly string[];
  readonly input?: unknown;
  /** `goalId`: the goal a plan card is of — its row and dialog show that goal's kept words (`live-worker.ts owners`). */
  readonly taskId?: string; readonly goalId?: string;
  /** What the card is about: a permission wants a decision, a question wants words, a plan wants an approval. */
  readonly kind?: 'permission' | 'question' | 'plan' | Unknown;
  /** The words are a password (T43): the composer echoes dots, the corner and the transcript say `••••`. */
  readonly secret?: true; /** More than one option may be picked: a key ticks one, and the ticked are sent together. */ readonly several?: true; /** Only the terminal at this machine answers it (`core/card-words.ts CARD_HERE`). */ readonly here?: true;
  /** What each answer costs, keyed by the answer. A card that names its own consequences is drawn with them
   *  under the row you are on; one that does not falls back to the permission table (`live-dock.ts`). */
  readonly consequences?: Readonly<Record<string, string>>;
  /** What each answer makes true, said in the corner in place of the label once it is taken (drive row 18). */
  readonly outcomes?: Readonly<Record<string, string>>;
  /** A permission's own facts, so the card draws run/reach/who instead of one flattened sentence (§4a S5). */
  readonly detail?: { readonly who: string; readonly run: string; readonly reach: string; readonly reversible: boolean; readonly why?: string | undefined };
  /** **What the supervisor would have answered** — present only while this repo is in shadow. The card is still the
   *  user's and their answer is still what happens; this is the line they read before giving it, and the two are
   *  compared afterwards. */
  readonly shadow?: string;
  /** The repo that asked: its windows open the card, and every other names the repo. Absent on the machine's own. */
  readonly repo?: string;
  /** The front's call the card asks leave for (task row 100): that call's row says it waits on you. */
  readonly callId?: string;
  /** The chat's turn it was raised in, within its repo; absent on a card no turn raised, and from an older daemon. */
  readonly turnId?: string; /** Raised by a command the chat's CLI began on its own while a line of yours waits: not that line's. */ readonly cliOwn?: true; /** Its plain line and the CLI's words (`card-effects.ts cardWords`). */ readonly cardWords?: CardWords | undefined;
};

/** The card on screen and whether your keys are its yet (`engine/card-ready.ts`): `drawn` once the terminal has shown it,
 *  `held` while you are still typing the line it came up over. Absent where nothing paints: a card there has the keys. */
export type CardHeld = { /** The options ticked on each card that takes several, by its id. */ readonly ticks?: Readonly<Record<string, readonly string[]>> | undefined; readonly cardKeys?: { readonly id: string; /** On the screen, and not yet given the keys. */ readonly seen?: boolean; readonly drawn: boolean; readonly held: boolean } | undefined; /** The card whose own-words row you left with Esc: the bar stands on it, and its keys are the card's until you go back in. */ readonly rowLeft?: string | undefined; /** The cards words came over, though they may be sent by now (`card-model.ts enterOff`). */ readonly wordsOver?: readonly string[] | undefined; /** The answer you moved the bar to over a kept line: Enter takes that one. */ readonly movedTo?: { readonly id: string; readonly choice: number } | undefined; /** The row of the login card a letter lit, and whose card it was: Enter does what it says. */ readonly loginPick?: { readonly id: string; readonly key: string } | undefined; /** A line you had begun waits under the card that is up (`engine/card-line.ts`): letters are that line's, never the card's. */ readonly draftHeld?: boolean };

/** A login that lapsed and the ways out of it — drawn as a card until one is taken (S5). */
export type Login = { readonly candidate: string; readonly model: string; readonly signIn: { readonly command: string; readonly args: readonly string[] } | null; readonly alternative: { readonly id: string; readonly model: string } | null; /** On your API key, refused: its name and the `/key` word. */ readonly key?: { readonly name: string; readonly word: string } | undefined };

export type Screen = Named & {
  readonly lines: readonly Keyed[];
  /** The front's turn that runs now (task row 100): a call of any other is never out, answered or not. */
  readonly turn: string | null;
  /** The turn whose hand-over line is being dropped (`appendDelta`): its start went, so the rest of that line goes. */
  /** `memoryTurn`: the turn that answers a memory line, while it is the one talking: its reply is marked (`Line reply.memory`).
   *  `launch`: how the chat's CLI ran its newest turn, where it has two ways (`turn.started.launch`). */
  readonly acking: string | null; readonly memoryTurn?: string | null; readonly launch?: Extract<Stamped, { type: 'turn.started' }>['launch'];
  /** The turn that made its bookkeeping call (`record_ledger`, `suggest_next`, on turns stored before 2026-12-13), until it
   *  ends: what it writes from there is held where it could say its answer again (`said-once.ts`). */
  readonly recorded?: string | null;
  readonly login: Login | null;
  /** The folder this window is on: whose cards open here. Absent, every card is this window's. */
  readonly folder?: string;
  /** This repo's open questions and the machine's own, oldest first; the head is rendered. */
  readonly questions: readonly Question[];
  /** The cards other repos wait on you with: named on the sidebar and the board, never opened here. */
  readonly elsewhere: readonly Question[];
  /** **When each of the chat's own cards was up** (no `taskId`: a worker's card does not hold the chat's turn): from
   *  when it came to when it left, `to` null while it is still up. A turn's worked time leaves these out, so a turn that
   *  sat an hour on an unanswered card does not say it worked an hour. */
  readonly waits?: readonly Wait[];
  /** **The cards this client has answered and the daemon has not yet confirmed** (drive row 10). A card used to
   *  stay in `questions` for the whole round trip — drawn, holding the keys, and still the card a typed line
   *  answers — so the key pressed after the answering one was taken by a card that was already answered: on the
   *  drive the developer answered the handover card, typed a task line, and it went out as a *second* answer to
   *  the same question. Nothing was filed, nothing was echoed, and the composer was empty. An answer this client
   *  sent closes the card here, at once; the daemon's `question.answered` drops it, and a refusal puts it back. */
  readonly closing: readonly Question[];
  /** The chat's last few pictures (`turn.picture`), oldest first. */
  readonly pictures: readonly ChatPicture[];
  readonly nextSeq: number;
  readonly candidate: string;
  readonly busy: boolean;
  /** **Every turn still open, by id, with when it started** (front-door E1): a slash command answers beside a chat turn
   *  still streaming, so the screen is busy while any is open, and its turn is the newest still open, however
   *  long it is silent (`open-turns.ts`). */
  readonly open: OpenTurns;
  readonly tokens: { readonly input: number; readonly output: number; readonly cacheRead: number };
  /** What the front's thread holds (`turn.done` `held`, T67): the bar's gauge. Null until a turn has said it. */
  readonly held: number | null;
  /** The front model's window and the model that served its last turn, as the vendor said them (`turn.done`),
   *  or the one asked for, said as that; null until one has — the bar then shows no window rather than a default one. */
  readonly window: number | null;
  readonly served: string | null;
  readonly lastTtftMs: number | null;
  /** The daemon's actual history policy for this chat, not the model's advertised capacity. */
  readonly contextPolicy: { readonly kind: 'checkpoint' | 'window' | Unknown; readonly limit: number } | null;
  /** The daemon's relay is reachable: a phone can reach this daemon (`phone ✓` on the floor's strip). */
  readonly relay: boolean;
  /** A phone watches through it now. */
  readonly phone: boolean;
  /** The chat CLI's background work (`cli-work.ts`). */
  readonly work: CliWork;
  /** The paired Chrome as the daemon last said it (T3): the sidebar's `browser` row. Null where the daemon never
   *  said — a fixture, a daemon older than the row — and then there is no row. */
  readonly browser: BrowserState | null;
  /** How many times a setting has moved since this client attached — `settings.changed`, and a rule kept or dropped,
   *  which can move a ceiling: what `settings.get` is asked again on (`engine/settings-fetch.ts`, R29). */
  readonly settings: number;
  /** The command turn whose answer has a surface of its own, or null. One said in the **corner** — `/merge`,
   *  `/pause`, `/kill` — is kept in this list too, since the corner expires and the answer is on no other screen. One a
   *  pane, a modal or a card draws stays out of it: that surface is the answer.
   *
   *  `undo` rides with it because only `turn.started` carries the line: what `^Z` would take back is read off
   *  the command here, once, rather than guessed later from an answer that has no name on it. `corner` says
   *  whether the answer is *said* anywhere — a toast's is, and a pane's, a modal's or a card's is the surface.
   *
   *  `input` rides with it for the one turn that stops being quiet: a refusal joins the conversation (row 7) and
   *  `turn.error` carries only the reason, so the line that earned it has to be kept from the start. */
  readonly quiet: { readonly turnId: string; readonly undo: string; readonly corner: boolean; readonly input: string } | null;
  /** What stood behind each task's change, for its finish and its merge to say. */
  readonly proved: Proved;
  /** The checks red on each task's merged tree, for its merge card to say. */
  readonly redOnMerge: RedOnMerge;
  /** The newest goal's estimate while that goal is in flight (T19 row 6, plan §10 g5): what the status row sets
   *  the spend against. From `goal.planned` — the S6 estimate, the repo's own history — and gone with the goal. */
  readonly estimate: { readonly goalId: string; readonly tokens: number; readonly costUsd: number } | null;
  /** The front's vendor is trying again (`turn.retry`): the line under the working row, until the turn speaks or ends. */
  readonly retry: Retrying | null;
  /** What the front's model says it is doing (`turn.doing`, task row 81): the status row's words until a tool starts,
   *  the answer starts, or the turn ends. */
  readonly doing: { readonly turnId: string; readonly text: string } | null;
  /** What the front's model has thought this turn, where its vendor says so (`turn.thinking`, task row 98): the stretch
   *  open now — since when, the vendor's running estimate, when it last said one — and the time closed stretches took.
   *  Daemon clock, as `turnStartedAt` is. */
  readonly thinking: Thinking | null;
  /** The call the front's model is writing, where its vendor streams one (`turn.calling`, task row 100): the status row's
   *  words from the call's first byte, before it runs. */
  readonly calling: Calling | null;
  /** The guess at your next line the daemon made after `turnId`'s answer (task row 96), until the next turn starts: the
   *  composer shows it while that answer is still the latest one (`offer.ts guessOf`). */
  readonly guess: Guess | null;
  /** **Earlier lines of this conversation are not in the room** (the reference CLIs' "N previous messages" row): the room
   *  keeps its last `MAX_TRANSCRIPT_LINES`, and what it replays on attach is the conversation's tail. The room says so at
   *  its top (`conversation.ts`). Unset, the room holds all of it. */
  readonly older?: boolean;
  /** The `seq` the room's first live line takes, set as the room reopens: every line before it was read back
   *  (`offer.ts latestOffer`). Unset, every line was heard live. */
  readonly heardFrom?: number;
};

export type Retrying = Omit<Extract<Stamped, { type: 'turn.retry' }>, 'type' | 'seq' | 'repo'>;
/** `since`: when the model began writing this call. */
type Calling = { readonly turnId: string; readonly callId: string; readonly name: string; readonly input: Readonly<Record<string, string>>; readonly lines: number; readonly since: number };

export const initial = (candidate: string, asks?: Parameters<typeof askedNames>[1]): Screen => askedNames<Screen>({ lines: [], turn: null, acking: null, login: null, questions: [], elsewhere: [], closing: [], pictures: [], nextSeq: 0, candidate, busy: false, open: [], tokens: { input: 0, output: 0, cacheRead: 0 }, held: null, window: null, served: null, lastTtftMs: null, contextPolicy: null, relay: false, phone: false, work: heldWork(undefined), browser: null, settings: 0, quiet: null, proved: {}, redOnMerge: {}, estimate: null, retry: null, doing: null, thinking: null, calling: null, guess: null }, asks);

const cap = (lines: readonly Keyed[]): readonly Keyed[] => (lines.length > MAX_TRANSCRIPT_LINES ? lines.slice(-MAX_TRANSCRIPT_LINES) : lines);

const push = (s: Screen, line: Line): Screen => ({ ...s, nextSeq: s.nextSeq + 1, lines: cap([...settledBy(s.lines, line), { ...line, seq: s.nextSeq }]), ...(s.lines.length >= MAX_TRANSCRIPT_LINES ? { older: true } : {}) });

/** A pair whose key is already on screen replaces that line where it stands: the review's `⏺` row is drawn when
 *  the review is filed and its `⎿` verdict lands under it minutes later, not at the bottom of the conversation.
 *  A fact the update does not carry is kept, so the estimate stays beside the verdict. */
const place = (s: Screen, form: Line): Screen => {
  if (form.kind !== 'pair') return push(s, form);
  const at = placedAt(s.lines, form);
  // The form first: what it does not carry — a `live` — is over, and a `why` it does not carry is gone with it.
  const placed = at < 0 ? push(s, form) : { ...s, lines: s.lines.map((l, i) => (i === at && l.kind === 'pair' ? { ...form, seq: l.seq, fact: form.fact === '' ? l.fact : form.fact } : l)) };
  return { ...placed, lines: placed.lines.filter((l) => !answeredHead(l, form)) };
};

/** One event, one form — or none, when the board already says it (`forms.ts`). */
const say = (was: Screen, e: Stamped): Screen => {
  const redOnMerge = redAfter(was.redOnMerge, e), s = redOnMerge === was.redOnMerge ? was : { ...was, redOnMerge };
  const proved = provedAfter(s.proved, e);
  const form = formOf(e, proved), next = proved === s.proved ? s : { ...s, proved };
  const guess = taskGuess(e, next.turn ?? '');
  const fixed = guess === null ? next : { ...next, guess };
  if (form === null) return fixed;
  const unanswered = e.type === 'task.paused' && form.kind === 'pair' ? pausedOverDenied(fixed.lines, form, e.taskId) : null;
  return unanswered === null ? place(fixed, form) : place({ ...fixed, lines: unanswered.lines }, unanswered.form);
};


/** The ack for a delegated line. The daemon writes `→ run #1 · constraints: … · done when: …` as prose, and the
 *  same intent arrives structurally on `task.created.compiled`, which this client draws as the S1 block. With the
 *  block on screen for this turn the ack is dropped whole: the block carries the mode, the task as it was
 *  compiled, every constraint and the done-when, and the spine closes with `#1 started` when the work begins
 *  (UITodo C). Dropped here rather than at the source, because the duplication is a property of *this surface*:
 *  a client with no block — the relay, a phone — still needs the prose, and the daemon must not have to know
 *  which is reading (R25). The prefix is `core/events.ts ACK`. */

/** **The rest of a hand-over line whose start was dropped** (the live room, 2026-11-26). A model that echoes the
 *  hand-over writes it in pieces — `→ implement #1 ·`, then ` waits for your start on its card` — and only the piece
 *  that opens with the mark was dropped: the second stood alone as the answer. The line goes whole: every piece to its
 *  newline, and the words after that are the answer's. */
const ackRest = (s: Screen, turnId: string, text: string): Screen => {
  const rest = pastLine(text);
  if (rest === null) return s;
  return rest === '' ? { ...s, acking: null } : appendDelta({ ...s, acking: null }, turnId, rest);
};

const appendDelta = (s: Screen, turnId: string, text: string): Screen => {
  if (s.acking === turnId) return ackRest(s, turnId, text);
  // The piece that opens the hand-over goes whole, as it always has; a line it leaves open goes on being dropped.
  if (blockNear(s.lines, s.lines.length - 1, -1) && text.startsWith(ACK)) return text.includes('\n') ? s : { ...s, acking: turnId };
  const into = intoReply(s.lines, turnId, text);
  if (into !== null) return { ...s, lines: into };
  return push(s, { kind: 'reply', turnId, ...opened(s, turnId, text), done: false, ...(s.memoryTurn === turnId ? { memory: true as const } : {}) });
};

/** The turn's replies, done and each said once (`said-once.ts`; `whole`: it ended on its own, not stopped or failed) — and
 *  no hand-over line of it left open. */
const finishReply = (s: Screen, turnId: string, o: { readonly whole: boolean }): Screen => saidOnce({ ...s, acking: s.acking === turnId ? null : s.acking }, turnId, o);

/** The finished turn's line, where the turn answered in words (`ended`, above) — read off the event that ends it,
 *  which carries the span and the usage: nothing here is measured a second time (R29). **Its own words**: the reply
 *  still open when it ends, read before `finishReply` closes it. Turn ids start again at every daemon's boot, so a
 *  replay that spans two holds an earlier `t1` long done — and a quiet command numbered `t1` in the later one drew
 *  an end under that old answer as if it were its own (task row 104, a `^Z` that put a chat back). */
const ownWords = (s: Screen, turnId: string): boolean => s.lines.some((l) => l.kind === 'reply' && l.turnId === turnId && !l.done);
const ended = (s: Screen, e: Extract<TurnEvent, { type: 'turn.done' }>): Screen => push(s, { kind: 'ended', turnId: e.turnId, ...workedOf(s, e), tokens: e.usage.input + e.usage.output, at: e.at, ...(e.receipt === undefined ? {} : { receipt: e.receipt }), ...(answeredBy(e) === '' ? {} : { model: answeredBy(e) }) });


type TurnEvent = Extract<Stamped, { type: 'turn.started' | 'turn.delta' | 'turn.done' | 'turn.error' | 'turn.retry' | 'turn.doing' | 'turn.thinking' | 'turn.calling' | 'turn.steered' | 'turn.unmodeled' }>;

/** What the vendor said of the front's thread at the turn's end; a turn that said nothing keeps the last word. */
const saidOf = (s: Screen, e: Extract<TurnEvent, { type: 'turn.done' }>): Pick<Screen, 'held' | 'window' | 'served' | 'contextPolicy'> => ({ held: e.held ?? s.held, window: e.window ?? s.window, served: answeredBy(e) || s.served, contextPolicy: e.contextPolicy ?? s.contextPolicy });
const TURN_TYPES: ReadonlySet<string> = new Set(['turn.started', 'turn.delta', 'turn.done', 'turn.error', 'turn.retry', 'turn.doing', 'turn.thinking', 'turn.calling', 'turn.steered', 'turn.unmodeled']);
const isTurnEvent = (e: Stamped): e is TurnEvent => TURN_TYPES.has(e.type);

/** A command that has a surface of its own. For a pane, a modal or a card, neither the line you typed nor its answer
 *  joins the conversation: the surface *is* the answer. **Both halves, or neither** — a `›` row with nothing under it
 *  reads as a turn that failed. A toast is said in the corner (`engine/say.ts`) and kept here, both halves, since the
 *  corner expires. A row the table calls `text` is untouched, which is what the relay reads.
 *
 *  It was toasts alone until E81 drove all twenty-three: `/why` opened its modal **and** printed the same report
 *  into the conversation, and so did the plan card and the offer to make a folder a repo. */
const surfaced = (e: Extract<TurnEvent, { type: 'turn.started' }>): Surface | null => {
  if (e.kind !== 'command') return null;
  // **A phone's read of a room's turns is the phone's own screen**, never a `your phone › /turns 4818` row here with
  // the list under it. A refusal still joins, both halves (`refused`).
  const surface = e.from === PHONE_FROM && e.input.trim().split(/\s+/u)[0] === '/turns' ? 'pane' : surfaceOf(e.input);
  return surface === 'text' ? null : surface;
};

/** The turn this event belongs to, where its answer has a surface of its own. */
export const quietedTurn = (s: Screen, turnId: string): { readonly undo: string; readonly corner: boolean; readonly input: string } | null => (s.quiet?.turnId === turnId ? s.quiet : null);
/** Whether that surface holds the answer alone, so the conversation leaves it out. */
const quieted = (s: Screen, turnId: string): boolean => quietedTurn(s, turnId)?.corner === false;

/** The line you sent, said the moment you sent it (C2) — and reconciled with the daemon's own `turn.started`,
 *  which confirms the echo rather than doubling it. A command a pane, a modal or a card answers draws
 *  no `›` row at all, so it is not echoed either (`surfaced`). */
const echoed = (s: Screen, text: string): Screen => (['text', 'toast'].includes(surfaceOf(text)) ? push(s, { kind: 'you', text, at: Date.now(), echo: true }) : s);

/** **The echo a turn confirms is that line's own**, found by what it says — never by being the last line. A line that
 *  waited in the daemon behind another client's turn had that turn's lines land under its echo (row 41), and read by
 *  its place it was printed twice. Confirmed, it stands where its turn is, over its answer, as the row it was. The
 *  newest such echo: an older one is a line a refusal left unconfirmed. */
const confirmed = (s: Screen, e: Extract<TurnEvent, { type: 'turn.started' }>): Screen => {
  const busy = { ...s, busy: true, quiet: null, memoryTurn: e.kind === 'memory' ? e.turnId : null, ...(e.launch === undefined ? {} : { launch: e.launch }) };
  // The daemon's news, nobody's line (row 1): a quiet note, then the front's report under it as any reply.
  if (e.kind === 'event') return push(busy, { kind: 'note', text: e.input, news: e.turnId, ...(e.news === undefined ? {} : { about: e.news }) });
  const line = { kind: 'you' as const, text: e.input, at: e.at, turnId: e.turnId, ...(e.from === undefined ? {} : { from: e.from }) };
  // Another sender's line never takes your echo, however alike the words (front-door E2).
  const at = e.from === undefined ? s.lines.findLastIndex((l) => l.kind === 'you' && l.echo === true && l.text === e.input) : -1;
  const echo = s.lines[at];
  return echo === undefined ? push(busy, line) : { ...busy, lines: [...s.lines.filter((_, i) => i !== at), { ...line, seq: echo.seq }] };
};

/** A retry, the model's own words for what it is doing, its thinking and the call it is writing are news about the turn
 *  in flight, kept only while one runs; anything else the turn does ends the retry, and the words go with it (task row
 *  81): the answer, the turn's end. A thought is kept to the turn's end — what it took is said beside the answer — and a
 *  new turn starts with none. A call being written keeps when it began until another call is written (task row 100). */
type News = Extract<TurnEvent, { type: 'turn.retry' | 'turn.doing' | 'turn.thinking' | 'turn.calling' }>;
const isNews = (e: TurnEvent): e is News => e.type === 'turn.retry' || e.type === 'turn.doing' || e.type === 'turn.thinking' || e.type === 'turn.calling';
const heard = (s: Screen, e: News): Screen => {
  switch (e.type) {
    case 'turn.retry':
      return { ...s, retry: { turnId: e.turnId, attempt: e.attempt, of: e.of, inMs: e.inMs, reason: e.reason, at: e.at } };
    case 'turn.doing':
      return { ...s, doing: e.text === '' ? null : { turnId: e.turnId, text: e.text } };
    case 'turn.thinking':
      // Words from before a stretch opened are not what it is about: a wait for the model is over once the model thinks.
      return { ...s, retry: null, calling: null, doing: e.ended || open(s.thinking) ? s.doing : null, thinking: thought(s.thinking, { key: e.turnId, at: e.at, tokens: e.tokens, ended: e.ended }) };
    case 'turn.calling':
      return { ...s, retry: null, calling: { turnId: e.turnId, callId: e.callId, name: e.name, input: e.input, lines: e.lines, since: s.calling?.callId === e.callId ? s.calling.since : e.at } };
  }
};

const reduceTurn = (s: Screen, e: TurnEvent): Screen => {
  if (e.type === 'turn.unmodeled') return quieted(s, e.turnId) ? s : place(s, plainForm(s.lines, e));
  if (isNews(e)) return s.busy || (e.type === 'turn.doing' && e.before === true) ? heard(s, e) : s;
  // Your line taken into the answer in flight: it stands where it went in, and the answer goes on under it.
  if (e.type === 'turn.steered') return push({ ...s, doing: null, lines: settledOf(s.lines, e.turnId) }, { kind: 'you', text: e.input, at: e.at });
  return { ...turnMoved({ ...s, retry: null, doing: null, calling: null, ...(e.type === 'turn.started' ? { guess: null, thinking: null } : {}) }, e), ...openedBy(s.open, e) };
};

/** A turn begins: its line joins the conversation, unless a pane, a modal or a card is the whole answer. */
const begun = (s: Screen, e: Extract<TurnEvent, { type: 'turn.started' }>): Screen => {
  const surface = surfaced(e), corner = surface === 'toast';
  if (surface === null) return confirmed(s, e);
  return { ...(corner ? confirmed(s, e) : s), busy: true, quiet: { turnId: e.turnId, undo: undoOf(e.input), corner, input: e.input } };
};

const turnMoved = (s: Screen, e: Exclude<TurnEvent, News | { type: 'turn.steered' | 'turn.unmodeled' }>): Screen => {
  switch (e.type) {
    case 'turn.started':
      // A turn that starts under the id of one whose hand-over line was left open (ids start again at every boot) is no
      // part of that line: nothing of its answer is dropped for it — nor held for the old turn's bookkeeping, nor put in
      // a reply the old turn left open and held when its daemon died: those are settled, cut short, and done here.
      return begun(finishReply(s, e.turnId, { whole: false }), e);
    case 'turn.delta':
      return quieted(s, e.turnId) ? s : appendDelta(s, e.turnId, e.text);
    case 'turn.done': {
      const finished = finishReply(
        { ...s, busy: false, quiet: quietedTurn(s, e.turnId) === null ? s.quiet : null, lastTtftMs: e.ttftMs, tokens: { input: s.tokens.input + e.usage.input, output: s.tokens.output + e.usage.output, cacheRead: s.tokens.cacheRead + e.usage.cacheRead }, ...saidOf(s, e) },
        e.turnId,
        { whole: true },
      );
      return planningLast(ownWords(s, e.turnId) ? ended(finished, e) : finished, push);
    }
    case 'turn.error':
      // The refusal goes to the corner with the same clock its answer would have had — `rejected: …`, which is
      // the word `toastOf` reads for the failing dot. A quiet turn that failed silently would be the worst of
      // both: nothing said anywhere (the `/checks write` shape, M1).
      //
      // **And it is kept** (2026-09-22 row 7). It used to stop at the corner on the strength of the corner
      // having said it — but a corner expires, and a merge that did not happen is exactly the answer you come
      // back to: the drive read the screen 8 s after `/merge 2` and found complete silence, then concluded
      // nothing had happened. The corner still says it, because that is where you are looking when it lands;
      // the conversation keeps it, because that is where you look afterwards.
      return refused(s, e);
  }
};

/** A refusal, in the conversation — **both halves or neither** (`surfaced`). A turn a pane, a modal or a card
 *  was to answer drew no `›` row when it started; the moment that promise is broken the line
 *  has to come with the reason, or the transcript grows a bare red sentence with nothing saying what was asked.
 *  `/merge 2` is the whole of what makes `merge failed and was aborted: …` legible a minute later. */
const refused = (s: Screen, e: Extract<TurnEvent, { type: 'turn.error' }>): Screen => {
  const quiet = quietedTurn(s, e.turnId);
  const asked = quiet?.corner === false ? push(s, { kind: 'you', text: quiet.input, at: e.at }) : s;
  if (e.moved === true) return push(finishReply({ ...asked, busy: false, quiet: null }, e.turnId, { whole: false }), { kind: 'note', text: e.message });
  // Its fix, where one is known, is the composer's suggestion (task row 118, `fix-guess.ts`): your line, if it is to go again.
  return push(finishReply({ ...asked, busy: false, quiet: null, guess: fixGuess(e.message, { turnId: e.turnId, again: quiet?.input ?? lineAsked(s.lines), fault: e.fault }) ?? s.guess }, e.turnId, { whole: false }), { kind: 'failed', text: e.message, ...withFault(e.fault) });
};


/** What the line compiled to, drawn as the S1 block under the turn — from the daemon's event, not a second compile. */
const compiled = (s: Screen, e: Extract<Stamped, { type: 'task.created' }>): Screen => (e.compiled === null ? s : push(s, { kind: 'compiled', taskId: e.taskId, ...e.compiled, started: false }));

/** The spine closes with `#N started`: the block's own last row, not a line of prose after it — and the task's
 *  one ticking row is placed (C4), keyed as its digest will be, so the finish upgrades it in place. Only a task
 *  this conversation filed: a review has its own row (C5), and a task another surface filed has no block here. */
const started = (s: Screen, taskId: string): Screen => {
  const block = s.lines.find((l): l is Extract<Keyed, { kind: 'compiled' }> => l.kind === 'compiled' && l.taskId === taskId);
  const marked = { ...s, lines: s.lines.map((l) => (l.kind === 'compiled' && l.taskId === taskId ? { ...l, started: true } : l)) };
  // No block here (the history read back starts after the task was filed): a row that said it paused or failed is over
  // once the task runs again, and its finish draws the next one — it stood as `paused by you` through the whole run.
  return block === undefined ? { ...marked, lines: marked.lines.filter((l) => l.kind !== 'pair' || l.key !== `done:${taskId}`) } : place(marked, runningForm(taskId, block.task));
};

type PermissionEvent = Extract<Stamped, { type: 'permission.request' | 'permission.decision' }>;
const PERMISSION_TYPES: ReadonlySet<string> = new Set(['permission.request', 'permission.decision']);
const isPermissionEvent = (e: Stamped): e is PermissionEvent => PERMISSION_TYPES.has(e.type);

/** The card an event is about, wherever it stands: a permission you refused is drawn as a refusal from its own
 *  words, and this client had already closed it when it sent the answer. */
const cardOf = (s: Screen, questionId: string): Question | undefined => s.questions.find((q) => q.questionId === questionId) ?? s.closing.find((q) => q.questionId === questionId);

const reducePermission = (s: Screen, e: PermissionEvent): Screen => {
  switch (e.type) {
    case 'permission.request':
      return withQuestion(
        s,
        {
          questionId: e.requestId,
          text: `${e.workerId}: ${e.what} · ${e.blastRadius}${e.reversible ? '' : ` · ${riskOf(e.blastRadius, { reversible: false })}`}${e.why === undefined ? '' : ` · ${e.why}`}`,
          options: ['allow', 'deny', 'always'],
          kind: 'permission',
          detail: permissionDetail(e), ...(e.cardWords === undefined ? {} : { cardWords: e.cardWords }),
          input: e.input,
          ...(e.taskId === '' ? {} : { taskId: e.taskId }),
          ...(e.repo === undefined ? {} : { repo: e.repo }),
        },
        'replace',
      );
    case 'permission.decision': {
      // The card you answered closes and says nothing more. A card still open when a decision arrived was
      // decided by something else — a rule, a policy, a timeout — and a refusal made that way is the one
      // decision worth a row: it is the difference between a rule that held and a worker that gave up.
      const card = cardOf(s, e.requestId), row = card === undefined ? null : decidedForm(card, e.decision);
      const left = without(s, e.requestId);
      return row === null ? left : push(left, row);
    }
  }
};

type Rest = Exclude<Stamped, TurnEvent | PermissionEvent>;

/** The card shows ask_user itself; every other front tool is one line in, one out (C2). Never the payload: the
 *  argument a reader recognises going in, the fact it came back with coming out (E38). */
const reduceTool = (s: Screen, e: Extract<Rest, { type: 'tool.called' | 'tool.result' | 'tool.progress' }>): Screen => {
  // A long call's step stands under its own row, in place (task row 100).
  if (e.type === 'tool.progress') return { ...s, lines: s.lines.map((l) => (l.kind === 'call' && l.callId === e.callId ? { ...l, step: e.text } : l)) };
  // Any call that runs or answers is past the one the model was writing: the card's own (`ask_user`) too.
  const next = { ...s, calling: null };
  // …and a turn's own bookkeeping is no row of the chat (`record`: the ledger, the next-line guess) — what the reply
  // writes after it is held until it shows whether it says the answer again (`said-once.ts`, walk 5).
  if (e.name === 'ask_user' || e.record === true) return heldFrom(next, e);
  // The call's own sentence takes the status row, its words begun when the model began writing it; what the model said
  // it was doing before it is done.
  if (e.type === 'tool.called') return push({ ...next, doing: null }, { kind: 'call', name: e.name, arg: argOf(e.input), doing: callDoing(e.name, e.input), after: afterDoing(e.name, e.input), undone: failedDoing(e.name, e.input), callId: e.callId, turnId: e.turnId, at: e.at, ...(s.calling?.callId === e.callId ? { said: s.calling.since } : {}), ...(frontLook(e.name, e.input) ? { look: true as const } : {}) });
  // A refused or failed call is `{ error }` on the wire (`harness/dispatch.ts`), and read as any payload it would paint
  // its one key: `⎿ error`. The words are what a person reads, in the fail ink.
  const failed = failureOf(e.output, e.name);
  const answer = { ms: e.ms, callId: e.callId, at: e.at };
  return push(next, failed === null ? { kind: 'result', fact: factOf(e.output), ...answer, ...didOf(e) } : { kind: 'result', fact: [failed, ...failedMade(e.output)].join(' · '), failed: true, ...refusedIn(e.output), ...answer });
};

/** What a card says beside its text: a secret's mask, what each answer costs, and what each makes true. */
const wordsOf = (e: Extract<Rest, { type: 'question.asked' }>): Pick<Question, 'goalId' | 'several' | 'secret' | 'here' | 'consequences' | 'outcomes' | 'cliOwn' | 'cardWords'> => ({
  ...(e.several === true ? { several: true } : {}), ...(e.goalId === undefined || e.goalId === '' ? {} : { goalId: e.goalId }), ...(e.secret === true ? { secret: true } : {}), ...(e.here === true ? { here: true } : {}),
  ...(e.consequences === undefined ? {} : { consequences: e.consequences }),
  ...(e.outcomes === undefined ? {} : { outcomes: e.outcomes }), ...(e.cliOwn === true ? { cliOwn: true } : {}), ...(e.cardWords === undefined ? {} : { cardWords: e.cardWords }),
});

/** A question is a card kept until it is answered; answered, it closes — no `answered always` orphan (UITodo C). */
const reduceQuestion = (s: Screen, e: Extract<Rest, { type: 'question.asked' | 'question.answered' }>): Screen =>
  e.type === 'question.asked'
    ? withQuestion(s, { questionId: e.questionId, at: e.at, text: e.text, options: e.options, ...(e.input === undefined ? {} : { input: e.input }), ...(e.taskId === undefined || e.taskId === '' ? {} : { taskId: e.taskId }), ...(e.kind === undefined ? {} : { kind: e.kind }), ...wordsOf(e), ...(e.shadow === undefined ? {} : { shadow: e.shadow }), ...(e.repo === undefined ? {} : { repo: e.repo }), ...(e.callId === undefined ? {} : { callId: e.callId }), ...(e.turnId === undefined ? {} : { turnId: e.turnId }) }, 'keep')
    : answered(s, e);

/** The card you answered closes — and a permission you **refused** leaves one row in the fail ink where it stood
 *  (T19 row 5). Only your own `deny`: a rule's refusal is `permission.decision`'s row, and an allow is not news. */
const answered = (s: Screen, e: Extract<Rest, { type: 'question.answered' }>): Screen => {
  const card = cardOf(s, e.questionId), left = without(s, e.questionId);
  const closed = card?.kind === 'permission' && e.answer === 'deny' ? push(left, refusedForm(card)) : left;
  return e.from === undefined ? closed : note(closed, answeredOn(card, e.answer, e.from));
};

/** A goal's estimate stands while the goal does: planned with one, it is the number the status row sets the
 *  spend against; done, failed, dropped or merged, it goes. The newest goal's — one row, one number. */
const estimated = (s: Screen, e: Rest): Screen => {
  if (e.type === 'goal.planned') return e.estimate === null ? s : { ...s, estimate: { goalId: e.goalId, tokens: e.estimate.tokens, costUsd: e.estimate.costUsd } };
  return (e.type === 'goal.done' || e.type === 'goal.merged' || e.type === 'goal.dropped' && goalDropState(e) !== 'awaiting') && s.estimate?.goalId === e.goalId ? { ...s, estimate: null } : s;
};

/** The front's own news: a path chosen, a thread restarted, a guess at your next line (task row 96). */
type FrontNews = Extract<Rest, { type: 'front.selected' | 'front.restarted' | 'front.suggested' }>;
const FRONT_NEWS: ReadonlySet<string> = new Set(['front.selected', 'front.restarted', 'front.suggested']);
const isFrontNews = (e: Rest): e is FrontNews => FRONT_NEWS.has(e.type);
const reduceFront = (s: Screen, e: FrontNews): Screen => {
  if (e.type === 'front.selected') { const next = { ...s, candidate: e.candidate, login: null, window: null, served: null, contextPolicy: null, lastTtftMs: null, ...(e.kept === true ? {} : { held: null, launch: undefined }) }; return e.candidate === s.candidate || e.candidate.startsWith('none:') ? next : note(next, `Chat model: ${shortOfIdentity(e.candidate)} · ${e.reason}`); }
  // Said where the gauge drops, so a bar that fell from 60 % to nothing is never a mystery (T67 row 3).
  if (e.type === 'front.restarted') return note({ ...s, held: 0 }, carriedLine(e));
  return { ...s, guess: { turnId: e.turnId, line: e.line } };
};

const reduceRest = (s: Screen, e: Rest): Screen => {
  if (e.type === 'tool.called' || e.type === 'tool.result' || e.type === 'tool.progress') return reduceTool(s, e);
  if (e.type === 'question.asked' || e.type === 'question.answered') return reduceQuestion(s, e);
  if (e.type === 'task.created') return compiled(s, e);
  if (e.type === 'task.started') return started(s, e.taskId);
  if (isFrontNews(e)) return reduceFront(s, e);
  if (e.type === 'login.lapsed') return { ...s, login: { candidate: e.candidate, model: e.model, signIn: e.signIn, alternative: e.alternative, key: e.key } };
  return say(rememberName(estimated(replanned(s, e), e), e), e);
};

/** The room on reconnect: **everything**, and the pane opens at the live end.
 *
 *  It used to cut back to the last exchange and leave one dim line saying `^O opens the transcript` — because
 *  the room was a column of rows that could not be scrolled, so a wall of yesterday was a wall. The cockpit's
 *  work pane is a scrolling region (§1, and the wheel reaches it), and `^O` is gone with the floor's chords
 *  (§4.7). A note pointing at a chord that does not exist, standing where the scrollback it is hiding would
 *  otherwise be, is worse in both directions: the lines are kept and the wheel finds them. Where they are not — the
 *  tail replayed was cut short (`attach.ts Tail`) — the room says only that (`Screen.older`), naming no chord. */
const reopened = (s: Screen, a: { readonly older?: boolean }): Screen => ({ ...s, heardFrom: s.nextSeq, ...(a.older === true ? { older: true } : {}) });

/** `/clear`: the room's lines go at once, nothing else — an open card, the counts stay. The daemon's `chat.cleared`
 *  follows it (task row 104): the conversation starts there for every reader, here and on every reopen. With
 *  `events` the room is filled again from them — `^Z` after leaving put the conversation back, read afresh from the
 *  daemon — and only the lines are rebuilt: a draft, the queue, an open card and every pane stand as they were. */
const cleared = (s: Screen, a: { readonly events?: readonly Stamped[]; readonly older?: boolean }): Screen => {
  const filled = (a.events ?? []).reduce(reduce, initial(s.candidate));
  return { ...s, lines: filled.lines, older: filled.older === true || a.older === true };
};

/** `n` on the login card: the card goes, the lapsed login stays until you sign in or switch. */
const dismissLogin = (s: Screen): Screen => ({ ...s, login: null });

/** The daemon's events plus the client's own three: a local note, questions restored on reconnect, a card
 *  dismissed. One reducer, so the App holds no logic of its own (R25). */
/** Briefy answering: the first token of a turn, its failure, and the sentence a command or an outcome puts in
 *  the conversation. A **collapsed dock unfolds itself on one** (P6) — an answer arriving into a fold you cannot
 *  see is an answer nobody reads. It is here rather than in the client because it is a fact about the action,
 *  and the client is where the fold lives. */

export type ClientAction = Stamped | { readonly type: 'local.note'; readonly text: string; /** A failure the client met itself (task row 117): drawn as the conversation draws every failure. */ readonly failed?: true } | { readonly type: 'local.echo'; readonly text: string } | { readonly type: 'local.card.defer'; readonly back?: true } | { readonly type: 'local.card.sent'; readonly questionId: string } | { readonly type: 'local.card.kept'; readonly questionId: string } | { readonly type: 'local.restore'; readonly questions: readonly Question[] } | { readonly type: 'local.login.dismiss' } | { readonly type: 'local.reopen'; /** The tail just replayed was cut short (`Screen.older`). */ readonly older?: boolean } | { readonly type: 'local.clear'; /** The conversation read afresh, to fill the room again (task row 104). */ readonly events?: readonly Stamped[]; /** That read is the conversation's tail, not all of it (`Screen.older`). */ readonly older?: boolean };

export const reduceClient = (s: Screen, a: ClientAction): Screen =>
  a.type === 'local.card.sent' ? cardSent(s, a.questionId) : a.type === 'local.card.kept' ? cardKept(s, a.questionId) : a.type === 'local.card.defer' ? deferCard(s, { back: a.back === true }) : a.type === 'local.note' ? note(s, a.text, a.failed === true) : a.type === 'local.echo' ? echoed(s, a.text) : a.type === 'local.restore' ? restoreQuestions(s, a.questions) : a.type === 'local.login.dismiss' ? dismissLogin(s) : a.type === 'local.reopen' ? reopened(s, a) : a.type === 'local.clear' ? cleared(s, a) : reduce(s, a);

/** The events after which the settings dialog reads its values again: a setting said it moved, or a rule came or went. */
const SETTLES: ReadonlySet<string> = new Set(['settings.changed', 'memory.written', 'memory.forgotten']);

export const reduce = (s: Screen, e: Stamped): Screen => workHeard(timedWaits(s, reduceOne(SETTLES.has(e.type) ? { ...s, settings: s.settings + 1 } : s, e), e), e);

const reduceOne = (was: Screen, e: Stamped): Screen => {
  const guess = fixStands(was.guess, e);
  const s = guess === was.guess ? was : { ...was, guess };
  // A new conversation (task row 104), from this terminal's `/clear` or any other's, or the folder leaving the sidebar.
  if (e.type === 'chat.cleared') return { ...cleared(s, {}), pictures: [], guess: null };
  if (e.type === 'relay.changed') return { ...s, relay: e.up, phone: e.phone === true };
  if (e.type === 'browser.changed') return { ...s, browser: { state: e.state, tabs: e.tabs, port: e.port, recording: e.recording, own: e.own, door: e.door, doorTabs: e.doorTabs, ours: e.ours, waiting: e.waiting } };
  if (e.type === 'turn.picture') return { ...s, pictures: picturesAfter(s.pictures, e) };
  if (isTurnEvent(e)) return reduceTurn(s, e);
  if (isPermissionEvent(e)) return reducePermission(s, e);
  return reduceRest(s, e);
};

/** Client-side notes (connection lost, a rejected request) share the transcript without pretending to be events. */
const note = (s: Screen, text: string, failed = false): Screen => {
  const guess = failed ? fixGuess(text, { turnId: s.turn ?? '', again: null }) : null;
  return push(guess === null ? s : { ...s, guess }, { kind: failed ? 'failed' : 'note', text });
};
