// The front session: one prefix, one chosen provider, a rolling window, one turn at a time (§3).
import { cliCommands, type CliCommands } from '../core/cli-commands.js';
import { frontInput, type ModelInput } from './front-input.js';
import { cliLoginStatuses, type CliLogin } from '../providers/keys.js';
import { randomUUID } from 'node:crypto';
import type { TabContext } from '../browser/protocol.js';
import { typedHere, type Door } from '../core/relay.js';
import type { NewsAbout, TurnKind, WaitingLine } from '../core/events.js';
import { cancellationSignal, cardStop, onAbort, withinStop, withoutCancellation } from '../core/abort.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { Role } from './roles.js';
import { rowsNamed, taskIn } from '../memory/store.js';
import { answersChoice, calledOf, chooseFront, cliChoice, cliInstallation, listCandidates, planInstallation, selectFront, startingFront } from '../providers/front.js';
import { onSandboxed, refitOnKeys, stopPlanChat } from './front-refit.js';
import { asYouIn, candidates, keyGate, keysIn, legacyCandidates, loginsBehind, type Candidate, type CandidateContext } from '../providers/index.js';
import { acpInstallation } from '../providers/acp.js';
import type { Billing, Launch } from '../providers/types.js';
import type { ToolContext } from '../tools/types.js'; import { onOwnDial } from '../tools/own.js';
import { ownAnswer } from './ask.js';
import type { Once } from './answerer.js';
import { markedTells, ownedPlans } from './tell-card.js';
import { heldOffer } from './offer-init.js';
import type { FleetStatus } from './limits.js';
import { createFrontTools, type FrontTools } from './front-tools.js';
import { asItIs, byPhone, sentBy, type Origin, type OriginKind, type OwnWork, type Speaker } from '../memory/work-origin.js'; import { forOwner } from '../memory/curator.js'; import { openings } from './prefix-segments.js'; import { aboutOnly, commandDoors, undoFor } from './front-doors.js'; import { ownWorkIn } from '../memory/store-goals.js'; import type { TerminalEnvironment } from '../workers/terminal-env.js'; import { keptHere } from '../memory/store-repo.js'; import { satOn } from '../providers/two-sessions.js'; import { ownWorkOpens, type OwnWorkSet } from '../core/setting.js'; import { SET_TO_SANDBOX, setOwnWork } from '../core/own-work.js'; import { delegated, type Said } from './delegated.js'; import { createBoxStops, growingDoor, grownFirst } from './front-grow.js';
import { askingPermits, createDispatcher } from './dispatch.js';
import { fullAutoOn } from './shadow.js';
import { command, knownTo, phoneRefusal, type Answer } from './front-commands.js';
import { createShellTurns } from './shell.js';
import { SHUT_UNDER, type TurnResult } from './turn.js';
import { asideFor, chatOn, meterFor, managed, managedDoor, modelTurn, moved, open, readied, reopen, resumed, settled, type Session, type Turn } from './front-session.js';
import { createOwnDoor } from './own-door.js';
import { EVENT_PREFIX, workInBrief } from './front-state.js';
import { createTold } from './front-told.js';
import { createWake, shownNews, standsOf, type SaidNews } from './front-wake.js'; import { goalShut } from './goal-waits.js';
import { planShut } from './front-offline.js';
import { createActions, createLater, endedNews, forcedKind, holds, isAction, later, type Taken } from './front-actions.js';
import { filingIn } from './turn-filed.js'; import { createLane, type Caller, type Filing, type Own } from './front-lane.js';
import { keptLines } from './turn-join.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { chatAnswers, cutAmong, handedOut, type AskChat } from './front-follow.js';
import { frontRequestAnswer, frontRequestValue } from './front-request.js';
import { log } from '../core/log.js'; import { steering, type Steer } from './front-steer.js'; import { pictured } from './front-images.js'; import { showing } from '../providers/picture.js';
import { local, saidIn, answeredHere, doorOf } from './front-local.js';
import { chatStart } from './chat-start.js';
import { planChatChoice } from './choices.js';
import type { FrontOptions } from './front-options.js'; import { CUT_OFF, cutBy, whyCut } from '../core/cut-off.js'; import { laterId } from '../memory/store-later.js';
import { endTurn } from './turn-scratch.js';

export type { FrontOptions } from './front-options.js';

/** The key a front turn's cards are raised under, so the turn's end takes them down (`ask.ts withdraw`). */
const turnKey = (turnId: string): string => `turn:${turnId}`;
/** The line a person sent, keyed by its request's own id (`delegated.ts Said.line`): turn ids start again at every boot
 *  and in every front. With no request, this front's own run and the turn. A news turn's line is '', and files none. */
const turnRef = (run: string, request: RequestIdentity | undefined, turn: string): string => request?.ref ?? `${run}:${turn}`;
const sentLine = (run: string, request: RequestIdentity | undefined, turn: string, { text, by }: { readonly text: string; readonly by: 'typed' | 'phone' | undefined }): { readonly line?: { readonly id: string; readonly text: string; readonly by?: 'typed' | 'phone' } } => (text === '' ? {} : { line: { id: turnRef(run, request, turn), text, ...(by === undefined ? {} : { by }) } });

type FrontOption = { readonly id: string; readonly model: string; readonly mark: string; readonly short: string; readonly quota: Billing; readonly priced: boolean; readonly selected: boolean };

export type Front = FrontTools & Pick<Taken, 'again'> & Pick<OwnWork, 'heard' | 'traced' | 'fromPhone' | 'shared' | 'started' | 'ranSandboxed' | 'sharedRun' | 'restsOn' | 'ownContext' | 'terminalOf'> & {
  readonly candidate: string;
  readonly prefixHash: string; readonly help: CliCommands['help']; readonly cliMenu: CliCommands['menu'];
  /** `as: 'task'` files the line as a task with no model on the path, as the `+` dialog does whatever its words. It
   *  never overrides a slash command (`forcedKind`). Everything else that is not a command is the model's. */
  /** `context` (T10): "this tab" from the side panel, put in this turn's state and nowhere else. */
  /** `door: 'remote'`: a turn from the relay or Telegram — no `!` line, and only the commands a phone may run. */
  /** A line sent while another turn answers waits its turn (row 41): `signal` is its caller's connection, and a
   *  line whose caller has gone by then is never run. The answer names the tasks the turn filed (`front-lane.ts`). */
  readonly run: (input: string, o?: { readonly ref?: string; readonly as?: 'task'; readonly context?: TabContext | null; readonly door?: Door; readonly signal?: Caller; readonly toolOwner?: string; /** Who sent it, when not the person's own composer (`front-actions.ts lineFrom`). */ readonly from?: string; /** Its terminal was checked to be at this machine. */ readonly here?: true; /** …and that terminal's environment, which the work it files is held with. */ readonly terminal?: TerminalEnvironment | undefined; /** The door it came through (`memory/work-origin.ts lineSender`); absent, the composer. */ readonly sender?: OriginKind }) => Promise<Result<TurnResult & Filing, string>>;
  readonly join: (ref: string) => Promise<Result<TurnResult & Filing, string>>;
  readonly holdsRequest: (ref: string) => boolean;
  /** **A turn nobody typed**: the daemon's news as one turn on the session, queued in the order things happened, resolved
   *  when the report is over. The bus wakes it (`front-wake.ts`). `routine`: news said as it landed, with no model. */
  readonly wake: (input: string, how?: { readonly routine?: boolean; readonly turnId?: string; readonly news?: readonly NewsAbout[]; /** The same news, line by line. */ readonly each?: readonly SaidNews[] }) => Promise<void>;
  /** A worker's question, answered in a turn of the chat's own (`front-follow.ts chatAnswers`). */
  readonly asked: AskChat;
  /** A task filed with its fields as fields — the delegate tool's door, opened to the daemon itself (T8: the
   *  sites repo's module tasks). No model on the path; the ack line back. */
  readonly file: (line: string, said: Said) => Promise<string>;
  /** Stops the turn in flight. `only`: the turn the person saw (front-door E2) — a turn that already ended, or one that
   *  started since, is left alone and this says false. */
  readonly cancel: (why?: string | { readonly moved: string }, only?: string) => boolean;
  /** A line typed while the front answers, into that answer where its path can take it (`front-steer.ts`). */
  readonly steer: Steer;
  /** …and taken back, where that answer has not read it yet. */
  readonly unsteer: Steer;
  /** Resolves once no turn is in flight or queued — or after one model round, for a turn that will not end.
   *  What a drop waits on before `close` (`repos.ts`): the folder can become a repo inside this front's own turn, which
   *  closing at once would cut off. Shutdown does not wait: `close` alone is immediate. */
  readonly idle: () => Promise<void>;
  /** The lines waiting for the conversation's turn (`front-lane.ts waiting`). */
  readonly waiting: () => readonly WaitingLine[];
  /** Choose (or clear, with '') the model for one role, for this repo (16.5b). The front is chosen by `select`. */
  readonly chooseRole: (role: Role, model: string) => Promise<void>;
  /** Every candidate id this machine can run: the namespace a front or supervisor choice must come from. */
  readonly candidates: () => readonly string[];
  /** One call for a task outside the conversation, on the chat's model as it stands (`front-session.ts asideFor`). */
  readonly aside: (taskId: string) => Once;
  /** Every front this machine can run, ranked, with the live one marked. */
  readonly list: () => readonly FrontOption[];
  /** The chat `/settings chat keep` would be — the older list's pick, as a kept chat's line finds it (`providers/front.ts
   *  cliChoice`) — or null where that list holds none: said, with who is billed, before the word is kept. */
  readonly keeps: () => Pick<FrontOption, 'model' | 'quota'> | null;
  /** Only the asynchronous picker handler asks status; synchronous candidate reads stay in memory. */
  readonly loginStatus: () => Promise<Readonly<Record<string, CliLogin>>>;
  /** The sign-ins as last read, read again behind each look, a change told on the bus (`keys.ts loginsBehind`). */
  readonly logins: () => Readonly<Record<string, CliLogin>>;
  /** Switch the live front; history starts over on the new path. */
  /** `fresh`: reopen even the login that already answers — after a sign-in, the old session is the lapsed one. */
  readonly select: (id: string, o?: { readonly fresh?: boolean; readonly unasked?: boolean; readonly queued?: boolean }) => Promise<Result<string, string>>;
  /** **A new conversation** (task row 104): `/clear`, or this folder leaving the sidebar. The turn in flight stops; the
   *  same model opens a new thread with nothing carried, and `chat.cleared` marks where the conversation now starts —
   *  what the transcript, the recap and the guess read from. Resolves once the mark is said. */
  readonly clear: () => Promise<void>;
  /** **Another chat gone back to** (`chat.open`, `^Z` after leaving): the answer in flight stops, its words kept, and a new
   *  thread opens on that chat's newest turns, as a boot's does; `from` is the chat, as `chat.restored` says it. Whether
   *  an answer was stopped. */
  readonly reread: (from: number) => Promise<boolean>;
  /** **The folder grew into a repo under this front** (`boot.ts grow`): after the turn in flight, the prefix is built again
   *  on the repo's card and the conversation reopened on it, its newest turns read back — as `reread` does. */
  readonly refit: () => Promise<void>;
  readonly close: () => Promise<void>;
  /** The person's own terminal is here (`Provider.expects`). */ readonly expects: () => void;
  /** **The settings dialog's door**: a settings line answered by the command table with **no turn on the bus**, so it never
   *  waits behind a streaming reply; and the fleet, whose limits the dialog shows. */
  readonly settings: { readonly line: (line: string) => Promise<Result<string, string>>; readonly fleet: () => FleetStatus; /** For the user's own terminal alone, which the caller has checked. */ readonly ownWork: (p: OwnWorkSet) => Promise<Result<string, string>> };
};

/** What a filing is told of a line the user typed at this machine; a turn the chat takes by itself answers none. */
const atMachine = (here: boolean | undefined): { readonly atMachine?: true } => (here === true ? { atMachine: true } : {});
/** Why a turn stopped and the thread was new, when the conversation started again (task row 104). */
const CLEARED = 'a new conversation', GONE_BACK = 'another chat gone back to';

export const createFront = (o: FrontOptions): Result<Front, string> => {
  const run = randomUUID();
  // Built again when the folder grows into a repo (`refit`): it holds the project card.
  const opened = openings(o);
  let turnId = 't0';
  // **Whose turn this is**: the gate tells an act the person's line named from one the model thought of on the news.
  let turnKind: TurnKind = 'chat';
  let turnLine = '';
  // …and where it was typed: the model's own acts on a phone's turn run through the phone's commands alone.
  let turnDoor: Door = 'here';
  let toolOwner: string | undefined;
  // …and who sent it, when not the person's own composer: its `turn.started` says so (front-door E2).
  let turnFrom: { readonly from?: string } = {}, turnHere = false, turnTerminal: TerminalEnvironment | undefined, turnWhy: string | undefined, turnPhone = false, turnCut: AbortSignal | undefined, turnBy: 'typed' | 'phone' | undefined; // …which of the chat's two sessions it is on, `seat` asks of the one that knows (`providers/two-sessions.ts`).
  const seat = (): Launch | undefined => session.provider.seat?.(), typedBy = (sender?: Speaker): boolean => sender !== 'delegated' || turnKind !== 'event', hereCard = (): { readonly here?: true } => (seat() === 'yours' ? { here: true } : {});
  // The work that leads back to a turn that ran as the person: all that a turn the chat takes by itself as them is shown.
  const work = ownWorkIn(() => o.store, (taskId, detail) => { o.bus.emit({ type: 'task.alert', taskId, kind: 'declared', detail }, { onPersistError: 'deliver' }); }, o.moves), opens = (): boolean => ownWorkOpens(o.repo);
  // What is filed while the setting keeps the user's own work in the sandbox stays there, whatever it is set to later.
  const mine = { ...work, asPerson: (origin: Origin): Origin => (opens() ? work.asPerson(origin) : origin), asPersonIn: (terminal: TerminalEnvironment | undefined) => (origin: Origin): Origin => (opens() ? work.asPersonIn(terminal)(origin) : origin) }, sitting = (): { readonly mine: boolean; readonly why: string | undefined } => (turnHere && !opens() ? { mine: false, why: SET_TO_SANDBOX } : { mine: turnHere, why: turnWhy }), only = (): ((id: string) => boolean) | undefined => (turnKind === 'event' && turnHere ? mine.traced : undefined);
  // …and on its own session, of what is remembered, only what the person kept.
  const ownWork = (via: FrontOptions): FrontOptions => aboutOnly(via, only()), seen = (via: FrontOptions): FrontOptions => ownWork(seat() === 'yours' ? { ...via, store: keptHere(via.store), segments: opened.of('yours').segments } : via);
  // The model's `delegate`, `act` and `git` go through the same doors as the composer's `+` and slash commands.
  // **Through the one offer that holds a "no" for the turn** (`heldOffer`): an act of the model's after the person declined
  // hears the decline, not a second card. The person's typed `/init` takes `o` itself and asks whenever they want.
  // …and a tell in its own words is said to be Briefy's, never offered back to the person as theirs.
  // …and a goal it files carries the line the user typed this turn as their words: a news turn's line is '' (`begin`).
  // Taken per call: what the attachment hands (`boot.ts`) is read through to the body its folder has now.
  const heldOn = heldOffer((folder, by) => o.offer(folder, by), () => turnId);
  const doors = (): FrontOptions => ({ ...o, offer: (folder, by) => heldOn(folder, { ...by, ...hereCard() }), asker: { ...o.asker, ask: (text, options, extra) => o.asker.ask(text, options, { ...extra, ...hereCard() }) }, tasks: ownedPlans(markedTells(questions.heard(o.tasks), () => turnLine), () => turnLine) });
  const filed = filingIn({ task: (id) => o.store.task(id) });
  // **One turn at a time** (`front-lane.ts`): lines in the order they came, a turn of Briefy's own when none waits.
  const lane = createLane(o.bus, filed);
  // …and every line no model answers takes none of it: an action answers at once, after earlier actions on its task
  // and the checkout alone (`front-actions.ts`, front-door E1) — one taken for later is kept until it ends (`createLater`).
  const actions = createActions(o.bus, filed), taken = createLater(actions, { get store() { return o.store; }, get repo() { return o.repo; }, run: (input, door, own, off) => Promise.resolve(commandOn(owned({ ...o, off }, own), input, door)).then(saidIn), ending: (input) => ({ news: (r) => endedNews(input, r, o.store), say: (line, id) => front.wake(`${EVENT_PREFIX}${line}`, id === undefined ? {} : { turnId: id }) }) });
  /** **The front's doors as one turn uses them** (row 41): what its filing door files, a goal it joins, and what its
   *  `/resume` resumes are that turn's, and its line names them (`front-lane.ts own`). Bound when the door is taken;
   *  what the daemon sets going on its own while the turn runs is never the line's. */
  /** Every card a line or a command raises — through the asker or the git offer — names its turn, and the call that ran it. */
  const raisedBy = (via: FrontOptions, by: { readonly turnId: string; readonly callId?: string }): FrontOptions => ({ ...via, asker: { ...via.asker, ask: (text, options, extra) => via.asker.ask(text, options, { ...extra, ...by }) }, offer: (folder, asked) => via.offer(folder, { ...asked, ...by }) });
  const owned = (via: FrontOptions, own: Own = lane.own(), parent = via.parentRequest): FrontOptions => ({ ...via, ...(parent === undefined ? {} : { parentRequest: parent }), bus: { ...via.bus, emit: (e) => own(() => via.bus.emit(e)) }, tasks: { ...via.tasks, resume: (id, settled, by, ownerResume) => own(() => via.tasks.resume(id, settled, by, ownerResume)), join: (goalId, brief, mode, after) => own(() => via.tasks.join(goalId, brief, mode, after)) } });
  const context = (parent?: RequestIdentity): ToolContext => {
    const signals = [cancellationSignal(), toolStop?.signal].filter((signal) => signal !== undefined);
    const stopping = signals.length === 0 ? {} : { signal: AbortSignal.any(signals) }, off = whyCut(turnCut);
    const at: ToolContext = { cwd: o.cwd, repo: o.repo, bus: o.bus, store: seen(o).store, goalStore: o.store, curator: seat() === 'yours' ? forOwner(o.curator, o.store, { typed: typedBy('delegated') }) : o.curator, tasks: o.tasks, run, turnId, turnKind, turnLine, turnDoor, answering: questions.waits, ...(turnFrom.from === undefined ? {} : { turnFrom: turnFrom.from }), ...(turnHere ? { turnHere } : {}), ...(seat() === 'yours' ? { asYou: true } : {}), ask: (text, options, extra) => asker.ask(text, options, { ...extra, ...hereCard(), turnId, stopsWithTurn: turnKey(turnId), ...cardStop({ kind: turnKind, door: turnDoor, from: turnFrom.from }, stopping, extra?.signal) }), ...stopping, ...(o.chatDrive === undefined ? {} : { drive: o.chatDrive({ turnId, line: turnLine, ...(parent === undefined ? {} : { parentRequest: parent }), ...stopping }) }), file: (line, said) => { const own = lane.own(), ref = turnRef(run, parent, turnId), filed = { kind: 'delegated', ref } as const, origin = turnPhone ? byPhone(filed) : filed, asPerson = seat() === 'yours' ? mine.asPersonIn(turnTerminal) : undefined; handed.by(ref); return withinStop(stopping.signal, () => delegated(growingDoor(() => owned({ ...ownWork(doors()), off }, own, parent), o.growth, stopping.signal), line, { ...said, waits: true, person: true, ...atMachine(turnHere && turnKind !== 'event'), origin: asPerson?.(origin) ?? origin, ...turnFrom, ...sentLine(run, parent, turnId, { text: turnLine, by: turnBy }) })); }, command: (line, said) => Promise.resolve(commandOn(owned(told.doing(raisedBy({ ...seen(doors()), off, unasked: turnKind === 'event' && fullAutoOn(turn.tasks) }, { turnId, ...(said?.callId === undefined ? {} : { callId: said.callId }) }), said?.callId, line), undefined, parent), line, turnDoor, { ownerResume: false, here: seat() === 'yours', terminal: turnTerminal, sender: 'delegated', turn: turnId })).then(saidIn), ...undoFor(o.undo, () => ({ ...hereCard(), own: mine.traced })) };
    const turn = seat() === 'yours' ? onOwnDial(at) : at;
    return turn;
  };
  /** A slash command on this turn: a phone's runs only what a phone may (`phoneRefusal`). `here`: its words, and what it keeps and files, are the person's. */
  const commandOn = (via: FrontOptions, line: string, door: Door = turnDoor, { ownerResume = true, from, here, terminal, sender = 'typed', turn }: { readonly ownerResume?: boolean; readonly from?: string | undefined; readonly here?: boolean | undefined; readonly terminal?: TerminalEnvironment | undefined; readonly sender?: Speaker | undefined; readonly turn?: string } = {}): Promise<Answer> | Answer => { const asPerson = here === true && turn !== undefined ? mine.asPersonIn(terminal) : undefined, scoped = commandDoors(via, { heard: here === true ? asItIs : mine.heard(sender), asPerson, ownerResume, typed: typedHere({ door, from }), asked: typedBy(sender) }); return door === 'remote' ? (phoneRefusal(line, via.tasks.profile()) ?? command(scoped, front, line)) : command(scoped, front, line); };
  const told = createTold((launch) => session.provider.threadOf?.(launch) ?? session.provider, seat, (id) => workInBrief(o.store, id));
  const permits = askingPermits, dispatcher = told.through(createDispatcher({ registry: o.registry, bus: o.bus, permits, context, ready: grownFirst(o.growth, () => toolStop?.signal) })), dispatch = showing(managedDoor(dispatcher, () => session.accounting === true, () => turnParent), () => session.provider);
  const frontTools = createFrontTools({ tools: managed(o.registry), dispatch, folder: o.cwd, turn: () => toolStop === null || toolStop.signal.aborted ? null : { id: turnId, ...(toolOwner === undefined ? {} : { owner: toolOwner }) } });
  // Read each time it is asked, never once at boot: what each sign-in offers lands behind the boot (`discovery.ts`).
  // The model's own harness asks through the same dial and shows its calls as these do (task row 99).
  const cli = cliInstallation(), acp = acpInstallation(), ready = async (): Promise<void> => { await Promise.all([cli.ready(), acp.ready(), planInstallation.ready()]); }; void ready();
  const ctx: CandidateContext = { get prefix() { return opened.of('sandbox').text; }, prefixFor: (launch) => opened.of(launch).text, cwd: o.cwd, tools: managed(o.registry), dispatch, frontTools, own: createOwnDoor({ permits, context, turn: () => turnId }), planChat: planChatChoice(o.chat, o.preferred), cliBin: cli.binary, planBin: planInstallation.binary, acpBin: acp.binary, toolOwner: () => toolOwner };
  const keepChat = (): string => o.chat?.answer() ?? '', legacy = (): readonly Candidate[] => legacyCandidates(o.auth, ctx), available = (): readonly Candidate[] => keepChat() === 'keep' ? legacy() : candidates(o.auth, ctx), preferred = (): string | null => o.keys === undefined ? o.preferred : o.keys.preferred(), exact = (): boolean => keepChat() !== 'keep';
  // A machine with no model still gets a daemon: the offline front says what to do, and everything that is not a
  // conversation — tasks, the board, memory, every command — works exactly as it does with one (R22, §13).
  const choice = startingFront(available(), exact() ? (o.roles().front ?? null) : preferred(), { keepChat: keepChat(), planLogin: o.auth.sessionLogin, planChat: planChatChoice(o.chat, o.preferred) });
  if (!choice) return err('no front available: no API key, no plan login (R22)');
  const session: Session = { o, candidate: choice.candidate, provider: chatOn(o, choice.candidate), prefix: opened.of('sandbox').text, specs: [], dispatcher, history: [], hidden: { count: 0 }, recent: [], carry: null, inbox: [],
    spoke: (words) => { void local(o, `t${String(n += 1)}`, { kind: 'event', input: `${EVENT_PREFIX}the chat spoke`, answer: () => words }); } };
  readied(session);
  // What this folder's front said before this boot: its first turn opens on the newest of it (task row 52).
  resumed(session);
  o.bus.emit({ type: 'front.selected', candidate: choice.candidate.id, reason: choice.reason });
  let n = 0;
  let inFlight: AbortController | null = null;
  let marking = false; // While this front says its own restore: that mark, coming back on the bus, is not read again.
  const boxes = createBoxStops();
  /** The turn's stop as its tools hear it: Esc, or the turn over — never the model's own controller, which the
   *  session may still be listening on after the turn. */
  let toolStop: AbortController | null = null;
  /** The request of the model turn in flight: what an installed CLI's own calls file under (`managedDoor`). */
  let turnParent: RequestIdentity | undefined;
  // **One asker a turn** (`onModel`): its cards come down at its end from the asker they went up on, even where the folder
  // grew into a repo meanwhile and the repo's own asker answers from then on.
  let asker = o.asker, closed = false, asks = 0;
  const seated = onSandboxed(o, { sits: () => seat() === 'yours', stop: () => { inFlight?.abort(SET_TO_SANDBOX); }, unseat: () => { void session.provider.unseats?.(); } }), unheld = o.bus.subscribe((e) => { if (e.type === 'settings.changed') stopPlanChat(session.candidate.id, ctx.planChat, inFlight); });
  // A key kept, switched or forgotten (task row 109): the chat settles on a model it can run, at its next quiet moment.
  const unkeyed = refitOnKeys({ available, current: () => session.candidate.id, preferred: () => exact() ? (o.roles().front ?? null) : preferred(), keepChat, setup: { planLogin: o.auth.sessionLogin, planChat: planChatChoice(o.chat, o.preferred) }, run: (work) => lane.run(work), apply: async (fit) => { await session.provider.close(); open(session, fit.to, o.keys?.because() ?? fit.reason); } });
  const selection = { cancelled: () => inFlight?.signal.aborted === true, current: () => session.candidate.id, available, keep: (id: string) => exact() ? o.chooseRole('front', id) : o.remember(id), apply: (next: Candidate, reason: string) => moved(session, next, reason), logins: () => front.logins() };
  const transport = cliChoice({ ...selection, ready, saved: () => o.roles().front, preferred, lent: () => o.keys?.lent() ?? null, ...(o.chat === undefined ? {} : { chat: { ...o.chat, legacy, planOff: () => o.auth.sessionLogin && !planChatChoice(o.chat, o.preferred)() } }), answers: (id, answer) => asker.answer(id, answer), ask: (text, options, id) => inFlight?.signal.aborted === true ? Promise.reject(new Error('Chat choice cancelled')) : asker.ask(text, options, { turnId, stopsWithTurn: turnKey(turnId), ...(id === undefined ? {} : { id }) }).then((answer) => {
    if (!ownAnswer(answer) || inFlight?.signal.aborted === true) throw new Error('Chat choice cancelled');
    return answer;
  }), select: (id) => front.select(id) });
  if (o.roles().front !== undefined) void lane.run(transport);
  // The chat's plan at its limit (S128): nothing goes to it by itself — not a lost line, not the news — until the card moves it.
  const { held, stop: unshut } = planShut(o.bus, () => session.candidate.id);
  /** `! cmd` runs with no turn of the model, which hears of it with your next line. It starts as typed: only that replaces the client's echo. */
  const shells = createShellTurns(o);
  const slashes = cliCommands(() => ({ cli: calledOf(session.candidate), commands: session.provider.commands }));
  const onModel = async (kind: Turn['kind'], input: string, context: ModelInput = {}): Promise<Result<TurnResult, string>> => {
    inFlight = new AbortController();
    const stop = toolStop = new AbortController(), asking = asker = o.asker;
    inFlight.signal.addEventListener('abort', () => { stop.abort(); asking.withdraw(turnKey(turnId)); }, { once: true });
    const cutTurn = turnId, uncut = onAbort(context.cut, () => { front.cancel(undefined, cutTurn); });
    const chosen = await transport();
    if (!chosen.ok || stop.signal.aborted) {
      stop.abort(); toolStop = null; inFlight = null; uncut();
      return local(o, turnId, { kind: 'command', input, ...turnFrom, answer: () => (chosen.ok ? err('Chat choice cancelled') : chosen) });
    }
    const sat = await seated.sit(sitting(), (by) => satOn(session.provider, by, stop.signal));
    const bare = await slashes.line(input, { kind, door: turnDoor, ...turnFrom }), whole = seat() === 'yours' ? mine.traced : undefined, telling = told.turn(stop.signal, { bare: bare !== null, of: only(), whole });
    const t = await frontInput({ options: { ...seen(o), whole }, news: telling.opening }, { ...sat, here: turnHere, turnId, kind, input, ...(bare === null ? {} : { bare }), ...turnFrom, signal: inFlight.signal, filed: handed.filed(turnRef(run, context.parent, turnId)) }, context);
    turnParent = t.parentRequest;
    const ended = turnId;
    // The turn's scratch folder goes with it (`turn-scratch.ts`).
    const finish = (): void => { stop.abort(); toolStop = null; turnParent = undefined; asking.withdraw(turnKey(turnId)); inFlight = null; void endTurn(o.cwd, ended);
      // A turn the CLI starts itself goes on from this one: its line is spent, and names nothing more.
      if (turnId === ended) { turnLine = ''; turnHere = false; turnTerminal = undefined; } };
    // Tools and cards live on through a tooled path's recovery; elsewhere they end before it, which gets a fresh signal.
    const keeps = session.provider.toolMode !== 'none';
    let acted = false, answered = false;
    const offActed = o.bus.subscribe((e) => { if ((e.type === 'tool.called' || e.type === 'turn.delta') && e.turnId === t.turnId) { acted = true; telling.wentOn(); } });
    try {
      const attempted = await tryCatch(() => modelTurn(session, t));
      const cancelled = t.signal.aborted;
      if (!keeps) finish();
      const after = await settled(session, available(), keeps ? t : { ...t, signal: new AbortController().signal }, { attempted, cancelled, held: held(), acted });
      answered = after.ok;
      return after;
    } finally { offActed(); uncut(); telling.ended({ ok: answered }); if (toolStop === stop) finish(); }
  };
  /** A new turn: its id, whose it is, the line it answers and where it was typed — set together (row 1). */
  const begin = (kind: TurnKind, line: string, door: Door, by: { /** The sender's name for the line. */ readonly ref?: string | undefined; readonly owner?: string | undefined; readonly from?: string | undefined; readonly here?: boolean | undefined; readonly terminal?: TerminalEnvironment | undefined; /** A phone's line began it, or the work it is about. */ readonly phone?: boolean | undefined; /** Its phone's pairing. */ readonly cut?: AbortSignal | undefined; /** The line's door (`lineSender`). */ readonly sender?: OriginKind | undefined; /** Why a turn of the chat's own is not the person's (`ownWork why`). */ readonly why?: string | undefined } = {}): void => {
    turnId = `t${String(n += 1)}`; if (by.ref !== undefined) o.bus.emit({ type: 'turn.doing', turnId, text: '', before: true, ref: by.ref });
    [turnKind, turnLine, turnDoor, toolOwner, turnFrom, turnHere, turnTerminal, turnWhy, turnPhone, turnCut, turnBy] = [kind, line, door, by.owner ?? randomUUID(), by.from === undefined ? {} : { from: by.from }, by.here === true, by.here === true ? by.terminal : undefined, by.why, by.phone === true, by.cut, sentBy(kind, by.sender)];
  };
  const wake = createWake({ bus: o.bus, push: (input, routine, news, each) => front.wake(input, { routine, news, each }), by: told.by, taskOf: (id) => taskIn(o.store, id) ?? null, stands: (id) => { const rows = rowsNamed(o.store, id); return standsOf(rows.at(-1), { takes: fullAutoOn(o.tasks), shut: goalShut(rows[0]) !== null }); } });
  const handed = handedOut({ bus: o.bus, store: { task: (id) => o.store.task(id), goal: (id) => o.store.goal(id), tasks: () => o.store.tasks(), goals: () => o.store.goals(), workFrom: (ref) => o.store.workFrom(ref), recent: (...read) => o.store.recent(...read), events: (...read) => o.store.events(...read), prOf: (id) => o.store.prOf(id) } });
  /** A turn on the model, and its own again once the work it handed out has come to rest (`front-follow.ts`), off the first one's stop. */
  const answered = async (take: typeof lane.byItself, turn: () => Promise<Result<TurnResult, string>>): Promise<Result<TurnResult & Filing, string>> => {
    // What follows the line's own turn, whatever answered it, is no terminal's.
    const r = await take(() => turn().finally(() => { turnHere = false; turnTerminal = undefined; }));
    if (r.ok) { handed.add(r.value.filed); follow(); }
    return r;
  };
  const awake = (): boolean => !closed && !held() && session.provider.toolMode !== 'none';
  const alone = (): boolean => awake() && fullAutoOn(o.tasks);
  /** A turn of the chat's own, on what `says` gives by the time the lane reaches it, unless that is null. It runs as the
   *  person only where all the work it is about is theirs, on a chat a line of theirs was answered on: one opened since takes none.
   *  `about` leaves out the work a cut-off phone started: the user goes on with that. */
  const ownTurn = (about: () => readonly string[], says: (here: boolean, ids: readonly string[]) => string | null, said?: () => void): Promise<unknown> => withoutCancellation(() => answered(lane.byItself, () => {
    const ids = about(), theirs = ids.length > 0 && ids.every(mine.traced), here = theirs && opens() && session.provider.sits !== undefined && told.answered('yours'), line = says(here, ids), why = theirs && !opens() ? SET_TO_SANDBOX : ids.flatMap((id) => mine.why(id) ?? [])[0];
    if (line === null) return Promise.resolve(err('nothing to go on with'));
    begin('event', '', 'here', { here, terminal: mine.terminalOf(ids), phone: ids.some(mine.fromPhone), why: here ? undefined : why });
    return onModel('event', line).then((r) => { if (r.ok) said?.(); return r; });
  })).catch((e: unknown) => { log(`the chat could not go on by itself: ${e instanceof Error ? e.message : String(e)}`); });
  // A worker waits on this one, on every dial: it goes ahead of the work coming to rest.
  const questions = chatAnswers({ store: { task: (id) => o.store.task(id), goal: (id) => o.store.goal(id) }, turn: (line, begun, taskId) => ownTurn(() => [taskId], () => (awake() && !cutAmong(o.store, [taskId]) && begun() ? line : null)) });
  const follow = (): void => {
    if (alone() && handed.any()) void ownTurn(handed.all, (here, ids) => (alone() ? handed.rested({ ids, news: told.unheard(here ? 'yours' : undefined, here ? mine.traced : undefined).length > 0 }) : null), () => { o.bus.emit({ type: 'chat.followed', work: [...handed.told()] }); });
  };
  const requests = keptLines({ get store() { return o.store; }, get repo() { return o.repo; } }, frontRequestAnswer, frontRequestValue);
  const proved = async (c: Candidate): Promise<void> => {
    const nth = asks += 1, still = (): boolean => nth === asks && session.candidate.id === c.id, proof = await o.answers?.(c, (said) => { if (still()) o.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${calledOf(c)} ${said}` }); }, meterFor(session, null, c));
    // Nothing is said of a row no longer picked, nor twice of one picked again while it was asked.
    if (proof === undefined || proof.ok || !still()) return;
    const logins = c.signIn === undefined ? {} : await cliLoginStatuses({ cli: cli.binary(), plan: planInstallation.binary(), acp: acp.binary });
    const signIn = available().some((f) => f.signIn?.command === c.signIn?.command && logins[f.id]?.signedIn === false) ? c.signIn : undefined;
    if (signIn !== undefined) o.bus.emit({ type: 'login.lapsed', candidate: c.id, model: calledOf(c), signIn: { command: signIn.command, args: [...signIn.args] }, alternative: null });
    o.bus.emit({ type: 'task.alert', taskId: '', kind: 'declared', detail: `${calledOf(c)} did not answer: ${proof.error}${signIn === undefined ? '' : ' — l on its card signs you in'}` });
  };
  const front: Front = {
    get candidate() { return session.candidate.id; },
    get prefixHash() { return opened.of('sandbox').hash; },
    ...frontTools,
    settings: { line: async (line) => saidIn(await command(o, front, line)), fleet: o.fleet, ownWork: async (p) => { const said = await setOwnWork({ ...o, moves: o.moves?.open, chat: asYouIn(session.candidate.id) }, p); o.bus.emit({ type: 'settings.changed', what: '/settings' }); return said; } },
    join: requests.join, expects: () => { if (!closed && opens()) session.provider.expects?.(); },
    holdsRequest: requests.holds,
    run: (input, opts = {}) => keyGate(input, { ...(doorOf(opts) === 'remote' ? {} : { ask: (text, options, outcomes) => asker.ask(text, options, { kind: 'question', outcomes }) }), keep: (spec, key) => o.keys?.keep(spec, key) ?? Promise.resolve(err('API keys are the daemon’s to keep — this boot holds none')) }, (held) => local(o, `t${String(n += 1)}`, { kind: 'command', input: held.input, ref: opts.ref, ...(opts.from === undefined ? {} : { from: opts.from }), answer: () => held.said }).then((r) => (r.ok ? ok({ ...r.value, filed: [] }) : r)), () => requests.run({ ref: opts.ref ?? randomUUID(), input, off: whyCut(cutBy(opts)) }, opts.signal, (caller) => {
      // Read as each is run: the folder may have grown into a repo since the line came.
      const cut = cutBy(opts), via = (): FrontOptions => ({ ...o, off: caller.off }); opts = { ...opts, signal: caller };
      const kind = forcedKind(input, opts.as, knownTo(o, front));
      const here = kind === 'command' ? null : answeredHere(o, input);
      if (isAction(kind, input, here)) {
        const [id, by] = [`t${String(n += 1)}`, { input, ...(opts.from === undefined ? {} : { from: opts.from }) }];
        if (later(kind, input)) return cut?.aborted === true ? Promise.resolve(err(CUT_OFF)) : taken.take(input, doorOf(opts), (answer) => local(o, id, { kind: 'command', ...by, answer }), laterId(opts.sender));
        return actions.line(holds(kind, input), opts.signal, (own) => {
          if (cut?.aborted === true) return Promise.resolve(err(CUT_OFF));
          if (kind === 'command') return local(o, id, { kind, ...by, answer: () => commandOn(raisedBy(owned(via(), own, caller.request), { turnId: id }), input, doorOf(opts), { from: opts.from, here: opts.here, terminal: opts.terminal, sender: opts.sender, turn: id }) });
          if (here !== null) return local(o, id, { kind: 'command', ...by, answer: () => here });
          const origin = { kind: opts.sender ?? 'typed', ref: turnRef(run, caller.request, id) } as const, asPerson = opts.here === true ? mine.asPersonIn(opts.terminal) : undefined;
          return boxes.line(id, (signal) => local(o, id, { kind: 'task', ...by, answer: () => delegated(growingDoor(() => ({ ...raisedBy(owned(via(), own, caller.request), { turnId: id }), news: (line) => front.wake(`${EVENT_PREFIX}${line}`) }), o.growth, signal), input, { person: true, ...atMachine(opts.here), origin: asPerson?.(origin) ?? origin, ...(opts.from === undefined ? {} : { from: opts.from }), ...sentLine(run, caller.request, id, { text: input, by: sentBy(kind, opts.sender) }) }) })).finally(onAbort(cut, () => { boxes.stop(id); }));
        }, input);
      }
      return answered((turn) => lane.line(opts.signal, turn, { input, from: opts.from }), async () => {
        if (cut?.aborted === true) return err(CUT_OFF);
        begin(kind, input, doorOf(opts), { ref: opts.ref, owner: opts.toolOwner, from: opts.from, here: opts.here, terminal: opts.terminal, phone: opts.sender === 'phone', cut, sender: opts.sender });
        if (input.startsWith('!')) return shells.run({ turnId, input, door: turnDoor, ...turnFrom });
        if (kind === 'command') return local(o, turnId, { kind, input, ...turnFrom, answer: () => commandOn(raisedBy(owned(o, undefined, caller.request), { turnId }), input, turnDoor, { here: turnHere, terminal: turnTerminal, sender: opts.sender, turn: turnId }) });
        return shells.carried((lead) => onModel(kind, input, { tab: opts.context, lead, cut, ...(caller.request === undefined ? {} : { parent: caller.request }) }));
      });
    })),
    // **News holds no line up**: it is said as it is, with no model, each line naming its next command. The answer in flight
    // reads it beside its next call's answer, else the next line typed carries it, and on full-auto it can be a turn (`front-follow.ts`).
    wake: (input, how) => {
      for (const { line, about, by } of how?.each ?? [{ line: input.slice(EVENT_PREFIX.length), about: undefined, by: undefined }]) told.lands({ lines: line.split('\n'), routine: how?.routine === true, about, by });
      return local(o, how?.turnId ?? `t${String(n += 1)}`, { kind: 'event', input, ...(how?.news === undefined ? {} : { news: how.news }), answer: () => shownNews(input.slice(EVENT_PREFIX.length)) }).then((r) => { follow(); if (!r.ok) throw new Error(r.error); });
    },
    asked: (q, signal) => (cutAmong(o.store, [q.taskId]) ? Promise.resolve(undefined) : questions.ask(q, signal)), heard: mine.heard, traced: mine.traced, fromPhone: mine.fromPhone, shared: mine.shared, started: mine.started, ranSandboxed: mine.ranSandboxed, sharedRun: mine.sharedRun, restsOn: mine.restsOn, terminalOf: mine.terminalOf, ownContext: mine.ownContext,
    help: slashes.help, cliMenu: slashes.menu,
    file: (line, said) => delegated(growingDoor(() => ({ ...o }), o.growth), line, said), again: taken.again,
    chooseRole: async (role, model) => {
      await o.chooseRole(role, model);
    },
    // A line the answer took is the user's too: a goal that answer files carries it. One with a key or a picture in it
    // waits for a turn of its own, which takes both as they are.
    ...steering({
      fits: async (input) => keysIn(input).length === 0 && await slashes.line(input, { kind: 'chat', door: 'here' }) === null && (await pictured(input, o.cwd)).images.length === 0,
      into: () => ({ provider: session.provider, live: inFlight !== null, here: turnHere, inbox: session.inbox }),
      kept: (said) => { turnLine = `${turnLine}\n${said}`; },
      gone: (said) => { const at = `${turnLine}\n`.lastIndexOf(`\n${said}\n`); if (at >= 0) turnLine = turnLine.slice(0, at) + turnLine.slice(at + 1 + said.length); },
    }),
    cancel: (why, only) => {
      // Esc reaches a `+` line too; a move (`/clear`, the folder grown into a repo) never stops the line that grew it.
      const boxed = typeof why === 'object' ? 0 : boxes.stop(only);
      if (inFlight === null || (only !== undefined && only !== turnId)) return boxed > 0;
      handed.drop();
      inFlight.abort(why);
      return true;
    },
    // After the acts that wait, before the lines and turns that wait: the turn in flight stops first, so its last words land
    // before the mark, and every line not yet begun is the new conversation's (task row 104). Stopped as moved.
    clear: () => {
      handed.drop();
      front.cancel({ moved: CLEARED });
      return lane.run(async () => {
        await reopen(session, CLEARED, { blank: true });
        o.bus.emit({ type: 'chat.cleared' });
      }, { ahead: true });
    },
    // As a clear: the turn in flight stops, its last words before the mark, and the chat left lets its work go. The last
    // word is the one said: a leave's clear still queued when it landed marks over it, so it is said again.
    reread: async (from) => {
      if (marking) return false;
      handed.drop();
      const stopped = front.cancel({ moved: GONE_BACK });
      await lane.run(async () => { if (chatStart(o.store) !== from) try { marking = true; o.bus.emit({ type: 'chat.restored', from, apart: true }); } finally { marking = false; } await reopen(session, 'its conversation put back'); resumed(session); }, { ahead: true });
      return stopped;
    },
    // A refit queued behind a turn the front closed under opens nothing: a session opened after `close` is never closed.
    refit: () => lane.run(async () => {
      if (closed) return;
      opened.again();
      session.prefix = opened.of('sandbox').text;
      await reopen(session, 'its folder is a repo now', { still: () => !closed });
      resumed(session);
    }),
    candidates: () => available().map((c) => c.id),
    aside: (taskId) => asideFor(session, taskId),
    list: () => listCandidates(available()).map((c) => ({ id: c.id, model: c.model, mark: c.mark, short: c.short, ...(c.apart === undefined ? {} : { apart: c.apart }), quota: c.quota, priced: c.priced, selected: c.id === session.candidate.id })),
    keeps: () => { const c = chooseFront(legacy(), preferred())?.candidate; return c === undefined ? null : { model: c.model, quota: c.quota }; },
    logins: loginsBehind(() => front.loginStatus(), () => { o.bus.emit({ type: 'models.discovered', models: front.list().length, asked: new Date().toISOString() }); }),
    loginStatus: async () => { await ready(); return cliLoginStatuses({ cli: cli.binary(), plan: planInstallation.binary(), acp: acp.binary }); },
    // **A pick answers at once**; the one word that proves it is asked behind it (`providers/answers.ts`). A row that does
    // not answer is kept and said in its CLI's words, with a sign-in offered only where the CLI whose own row signs in with
    // the same command says, asked then, that it is signed out: a model its plan refuses is no sign-in.
    select: async (id, opts) => { if (opts?.queued === true) return answersChoice(selection, id) ?? lane.run(() => front.select(id)); await ready(); const r = await selectFront(selection, id, opts); if (r.ok) void proved(session.candidate).catch((e: unknown) => { log(`the picked model could not be asked: ${e instanceof Error ? e.message : String(e)}`); }); return r; },
    idle: () => Promise.all([lane.drained(), actions.drained()]).then(() => undefined),
    waiting: lane.waiting,
    close: async () => {
      closed = true;
      // A turn still answering is stopped with its reason first, so it ends as a stop that says what it had done, not on
      // the provider's error once its session is closed under it.
      inFlight?.abort(SHUT_UNDER);
      wake.stop();
      // The turn's tools hear the front close: a model's `shell` line stops with the `!` lines.
      toolStop?.abort();
      await shells.close();
      unheld(); seated.off(); unkeyed(); unshut(); handed.stop();
      // A line still waiting its turn starts now, sees the stop, and says so: before the store closes, not after it.
      await lane.drained();
      await session.provider.close();
    },
  };
  return ok(front);
};
