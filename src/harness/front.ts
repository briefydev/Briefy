// The front session: one prefix, one chosen provider, a rolling window, one turn at a time (§3).
import { putAsideTo, type AsideCall } from './front-aside.js';
import { frontInput, type ModelInput } from './front-input.js';
import { cliLoginStatuses, type CliLogin } from '../providers/keys.js';
import { randomUUID } from 'node:crypto';
import type { TabContext } from '../browser/protocol.js';
import type { Door } from '../core/relay.js';
import type { TurnKind, WaitingLine } from '../core/events.js';
import { assemblePrefix } from '../core/prefix.js';
import { cancellationSignal, withinStop } from '../core/abort.js';
import { err, ok, tryCatch, type Result } from '../core/result.js';
import type { Role } from './roles.js';
import { keptFor as kept } from './team-rule.js';
import { taskIn } from '../memory/store.js';
import { calledOf, chooseFront, cliChoice, cliInstallation, listCandidates, planInstallation, selectFront, startingFront } from '../providers/front.js';
import { refitOnKeys, stopPlanChat } from './front-refit.js';
import { candidates, forOwnPrompts, keyHeld, keysIn, type Candidate, type CandidateContext } from '../providers/index.js';
import { acpInstallation } from '../providers/acp.js';
import { chosenFirst, rungsOf, type Bill, type Rung } from './ladder.js';
import { goalDoors, isGoalId, OWN_CALLS_ROUTED } from './goal-doors.js';
import { createAsides, pooled } from './aside.js';
import type { Billing } from '../providers/types.js';
import { recordedTurn } from '../tools/registry.js';
import type { ToolContext } from '../tools/types.js';
import type { Once, Zoom } from './answerer.js';
import { ownAnswer } from './ask.js';
import { markedTells, ownedPlans } from './tell-card.js';
import { heldOffer } from './offer-init.js';
import type { FleetStatus } from './limits.js';
import { createFrontTools, type FrontTools } from './front-tools.js';
import { delegated, type Said } from './delegated.js'; import { createBoxStops, growingDoor, grownFirst } from './front-grow.js';
import { askingPermits, createDispatcher } from './dispatch.js';
import { digging } from './front-dig.js';
import { command, phoneRefusal, type Answer } from './front-commands.js';
import { createShellTurns } from './shell.js';
import { SHUT_UNDER, type TurnResult } from './turn.js';
import { managed, managedDoor, modelTurn, open, readied, reopen, resumed, settled, type Session, type Turn } from './front-session.js';
import { createOwnDoor } from './own-door.js';
import { digested, EVENT_PREFIX, type Digest } from './front-state.js';
import { createWake, shownNews } from './front-wake.js'; import { resumeLiftOf } from './retry-limits.js';
import { planShut, whenOnline } from './front-offline.js';
import { createActions, createLater, endedNews, forcedKind, holds, isAction, later, NOT_UNDERSTOOD, type Taken } from './front-actions.js';
import { filingIn } from './turn-filed.js'; import { createLane, type Caller, type Filing, type Own } from './front-lane.js';
import { keptLines } from './turn-join.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { accountingDoors } from './accounting-doors.js';
import { frontRequestAnswer, frontRequestValue } from './front-request.js';
import { steeredKept } from './front-steer.js';
import { local, saidIn, answeredHere, doorOf } from './front-local.js';
import { chatStart } from './chat-start.js';
import { planChatChoice } from './choices.js';
import type { FrontOptions } from './front-options.js';
import { endTurn } from './turn-scratch.js';

export type { FrontOptions } from './front-options.js';

/** The key a front turn's cards are raised under, so the turn's end takes them down (`ask.ts withdraw`). */
const turnKey = (turnId: string): string => `turn:${turnId}`;
/** The line a person sent, keyed by its request's own id (`delegated.ts Said.line`, cards2-13): turn ids start again at
 *  every boot and in every front, a request's never. With no request, this front's own run and the turn: a run kept for
 *  the whole daemon let a new project's t2 meet an undone t2 elsewhere and be refused as taken back. A news turn's line
 *  is '', and files none. */
/** **Only the person switches full-auto on** (the owner, 2026-11-30; cards-6): a line typed at their own composer, with no
 *  sender mark. The chat's own act, an agent's `say` and a script's line only move the dial; this is what they hear. */
/** It says what the act changed, first (the walk, 2026-11-30): "only you switch it on" alone read as a refusal, and the
 *  chat said "the dial is still on plan" under a status bar that read `full-auto · not on`. */
const ONLY_YOU = 'the dial now points at full-auto; it is not on until you press ↵ on full-auto in the dial, or type /mode full-auto at Briefy';
const onlyYou = ({ person }: { readonly person: boolean }, tasks: FrontOptions['tasks']): Pick<FrontOptions['tasks'], 'confirmFullAuto'> => (person ? { confirmFullAuto: tasks.confirmFullAuto } : { confirmFullAuto: () => Promise.resolve(err(ONLY_YOU)) });
const sentLine = (run: string, request: RequestIdentity | undefined, turn: string, text: string): { readonly line?: { readonly id: string; readonly text: string } } => (text === '' ? {} : { line: { id: request?.ref ?? `${run}:${turn}`, text } });


type FrontOption = { readonly id: string; readonly model: string; readonly mark: string; readonly short: string; readonly quota: Billing; readonly priced: boolean; readonly selected: boolean };

export type Front = FrontTools & Pick<Taken, 'again'> & {
  readonly candidate: string;
  readonly prefixHash: string;
  /** `as: 'task'` files the line as a task with no model on the path: the `+` dialog is a task by construction
   *  (§5), so "why does the limiter drop" typed into the box is still the task it was typed as. It never
   *  overrides a reading the router is **certain** of — see `forcedKind`. Everything else lets `route()` decide:
   *  a command, a control line, a memory line and a mashed keyboard are answered in under a millisecond, and the
   *  rest is the model's — a question answered, or a task filed through its `delegate` tool (fix 2). */
  /** `context` (T10): "this tab" from the side panel, put in this turn's state and nowhere else. */
  /** `door: 'remote'`: a turn from the relay or Telegram — no `!` line, and only the commands a phone may run. */
  /** A line sent while another turn answers waits its turn (row 41): `signal` is its caller's connection, and a
   *  line whose caller has gone by then is never run. The answer names the tasks the turn filed (`front-lane.ts`). */
  readonly run: (input: string, o?: { readonly ref?: string; readonly as?: 'task'; readonly context?: TabContext | null; readonly door?: Door; readonly signal?: Caller; readonly toolOwner?: string; /** Who sent it, when not the person's own composer (`front-actions.ts lineFrom`). */ readonly from?: string }) => Promise<Result<TurnResult & Filing, string>>;
  readonly join: (ref: string) => Promise<Result<TurnResult & Filing, string>>;
  readonly holdsRequest: (ref: string) => boolean;
  /** **A turn nobody typed** (tasks 2026-09-17 row 1): the daemon's news — a task done, failed, paused, merged —
   *  as one turn on the session, so the front reports it first and unasked. Queued behind whatever turn is running,
   *  and a line typed meanwhile queues behind it: one turn at a time, in the order things happened. Resolves when
   *  the report is over. The bus wakes it (`front-wake.ts`); it is on the type so a test can wake it by hand.
   *  `routine` (task row 62): news the wake read as routine is said as it landed, with no model on the path. */
  readonly wake: (input: string, how?: { readonly routine?: boolean; readonly turnId?: string }) => Promise<void>;
  /** A task filed with its fields as fields — the delegate tool's door, opened to the daemon itself (T8: the
   *  sites repo's module tasks). No model on the path; the ack line back. */
  readonly file: (line: string, said?: Said) => Promise<string>;
  /** Esc: stop the turn in flight; true when there was one. */
  /** Stops the turn in flight. `only`: the turn the person saw (front-door E2) — a turn that already ended, or one that
   *  started since, is left alone and this says false. */
  readonly cancel: (why?: string | { readonly moved: string }, only?: string) => boolean;
  /** A line typed while the front answers, into that answer where its path can take it (`front-steer.ts`). */
  readonly steer: (input: string) => Promise<boolean>;
  /** Resolves once no turn is in flight or queued — or after one model round, for a turn that will not end.
   *  What a drop waits on before `close` (T32, `repos.ts`): an attachment is dropped the moment its folder becomes
   *  a repo, and the birth can happen inside this front's own turn — the model's `git init`, its `delegate` on a
   *  bare folder — so closing at once cut off the very turn that made the folder a repo (a vendor session's
   *  `close` aborts what it is streaming). Shutdown does not wait: `close` alone is still immediate. */
  readonly idle: () => Promise<void>;
  /** The lines waiting for the conversation's turn (`front-lane.ts waiting`). */
  readonly waiting: () => readonly WaitingLine[];
  /** Choose (or clear, with '') the model for one role, for this repo (16.5b). The front is chosen by `select`. */
  readonly chooseRole: (role: Role, model: string) => Promise<void>;
  /** Every candidate id this machine can run: the namespace a front or supervisor choice must come from. */
  readonly candidates: () => readonly string[];
  /** One call on the supervisor's model, outside the conversation, on a session that holds **no tool of any
   *  kind** — the planner's schema call, and a worker's question or the command it is about to run. Refused, not
   *  downgraded, on a model whose path cannot open such a session: the caller's safe answer stands, because this
   *  call may never hand a jailed worker's words to something that can read past the jail or start a task (R20
   *  pass 6, B7). **There is no other door** (27.1 row 1.50): an unsealed `once` beside it was "owner text only"
   *  by its call sites alone — and the plan's prompt carries the repo's card, which the owner did not write.
   *  It says what the session's prefix carries (`held`) — the project card — so an aside points to it. */
  readonly sealed: Once;
  readonly sealedFor: (bill: Bill) => Once;
  /** The same door with one picture in front of the words (T6): the eye's one cloud look at a crop of the
   *  screen. The same session, the same seal; a path that takes no picture refuses, and the eye goes without. */
  readonly zoom: Zoom;
  readonly zoomFor: (bill: Bill) => Zoom;
  /** A goal's doors (`goal-doors.ts`, browser speed 2026-10-05): the planner's turn and the look ahead on the
   *  supervisor's model, the small calls on the smallest model signed in — each on a sealed session whose prefix is
   *  the user's rules alone — and the word that a goal has started, so both sessions boot while its page loads. */
  readonly goal: { readonly forBill: (bill: Bill) => { readonly plan: Once; readonly quick: Once }; readonly plan: Once; readonly quick: Once; readonly warm: () => void };
  /** The same call, on every model this machine can field, cheapest rung first (M17 E6). What climbs when the
   *  cheapest thing that can answer is unsure; one rung on a machine with one login, and then the caller's own
   *  default. Built here because this is where the candidates and their quota live. */
  /** `bill` books every rung's call against a task instead of the front (`ladder.ts Bill`). */
  readonly ladder: (bill?: Bill) => readonly Rung[];
  /** Every front this machine can run, ranked, with the live one marked. */
  readonly list: () => readonly FrontOption[];
  /** The chat `/settings chat keep` would be — the older list's pick, as a kept chat's line finds it (`providers/front.ts
   *  cliChoice`) — or null where that list holds none: said, with who is billed, before the word is kept. */
  readonly keeps: () => Pick<FrontOption, 'model' | 'quota'> | null;
  /** Only the asynchronous picker handler asks status; synchronous candidate reads stay in memory. */
  readonly loginStatus: () => Promise<Readonly<Record<string, CliLogin>>>;
  /** Switch the live front; history starts over on the new path. */
  /** `fresh`: reopen even the login that already answers — after a sign-in, the old session is the lapsed one. */
  readonly select: (id: string, o?: { readonly fresh?: boolean }) => Promise<Result<string, string>>;
  /** This repo has left briefy (`/repo archive|remove`): the session kept ahead for its supervisor closes. Only that
   *  — the conversation stays up for a client still standing in the repo (aside-tail row 1). */
  readonly repoLeft: () => void;
  /** **A new conversation** (task row 104): `/clear`, or this folder leaving the sidebar. The turn in flight stops; the
   *  same model opens a new thread with nothing carried, and `chat.cleared` marks where the conversation now starts —
   *  what the transcript, the recap and the guess read from. Resolves once the mark is said. */
  readonly clear: () => Promise<void>;
  /** **The conversation put back** (`^Z` after leaving): a new thread that opens on its newest turns, as a boot's does;
   *  `from` is where the conversation starts again, as `chat.restored` said it. */
  readonly reread: (from: number) => Promise<void>;
  /** **The folder grew into a repo under this front** (`boot.ts grow`): after the turn in flight, the prefix is built again
   *  on the repo's card and the conversation reopened on it, its newest turns read back — as `reread` does. */
  readonly refit: () => Promise<void>;
  readonly close: () => Promise<void>;
  /** **The settings dialog's door** (2026-10-01): a settings line answered by the same command table a typed one is
   *  (R7), with **no turn on the bus** — a value changed in the dialog is not a line in the conversation, and it must
   *  not wait in the queue behind a reply that is still streaming, which is where a typed line goes. And the fleet,
   *  whose six limits the dialog shows and nothing on the attachment holds but this front's options. */
  readonly settings: { readonly line: (line: string) => Promise<Result<string, string>>; readonly fleet: () => FleetStatus };
};



/** Why a turn stopped and the thread was new, when the conversation started again (task row 104). */
const CLEARED = 'a new conversation';

export const createFront = (o: FrontOptions): Result<Front, string> => {
  const run = randomUUID();
  // Built again when the folder grows into a repo (`refit`): it holds the project card.
  let prefix = assemblePrefix(o.segments);
  let turnId = 't0';
  // **Whose turn this is** (2026-09-22 row 1), beside its id and set in the same breath: the gate asks it to tell
  // an act the developer's line named from one the model thought of while reading the daemon's own news.
  let turnKind: TurnKind = 'chat';
  let turnLine = '';
  // …and where it was typed: the model's own acts on a phone's turn run through the phone's commands alone.
  let turnDoor: Door = 'here';
  let toolOwner: string | undefined;
  // …and who sent it, when not the person's own composer: its `turn.started` says so (front-door E2).
  let turnFrom: { readonly from?: string } = {};
  // The model's `delegate` files through the same door as the composer's `+` (`delegated.ts`), and its `act` and
  // `git` run the slash command the composer would have — the front is an operator, and these are its hands.
  // **Through the one offer that holds a "no" for the turn** (`heldOffer`): the model's own `git init` two seconds
  // after the person declined its delegate hears the decline, not a second card. The person's typed `/init` takes
  // `o` itself and asks whenever they want.
  // …and a tell in its own words is said to be Briefy's, never offered back to the person as theirs (row 79).
  // …and a goal it files carries the line the owner typed this turn as their words: a news turn's line is '' (`begin`).
  // Taken per call: what the attachment hands (`boot.ts`) is read through to the body its folder has now.
  const heldOn = heldOffer((folder, nobody, by) => o.offer(folder, nobody, by), () => turnId);
  const doors = (): FrontOptions => ({ ...o, offer: heldOn, tasks: ownedPlans(markedTells(o.tasks, () => turnLine), () => turnLine) });
  const filed = filingIn({ task: (id) => o.store.task(id) });
  // **One turn at a time, in the order things happened** (`front-lane.ts`): a typed line and the daemon's news alike.
  const lane = createLane(o.bus, filed);
  // …and every line no model answers takes none of it: an action answers at once, after earlier actions on its task
  // and the checkout alone (`front-actions.ts`, front-door E1) — one taken for later is kept until it ends (`createLater`).
  const actions = createActions(o.bus, filed), taken = createLater(actions, { get store() { return o.store; }, get repo() { return o.repo; }, run: (input, door, own) => Promise.resolve(commandOn(owned(o, own), input, door)).then(saidIn), ending: (input) => ({ news: (r) => endedNews(input, r, o.store), say: (line, id) => front.wake(`${EVENT_PREFIX}${line}`, id === undefined ? {} : { turnId: id }) }) });
  /** **The front's doors as one turn uses them** (row 41): what its filing door files, a goal it joins, and what its
   *  `/resume` resumes are that turn's, and its line names them (`front-lane.ts own`). Bound when the door is taken;
   *  what the daemon sets going on its own while the turn runs is never the line's. */
  /** A command run by a call: every card it raises — through the asker or the git offer — names that call (`dispatch.ts forCall`). */
  const calledBy = (via: FrontOptions, callId: string | undefined): FrontOptions => (callId === undefined ? via : { ...via, asker: { ...via.asker, ask: (text, options, extra) => via.asker.ask(text, options, { ...extra, callId }) }, offer: (folder, nobody, by) => via.offer(folder, nobody, { ...by, callId }) });
  const owned = (via: FrontOptions, own: Own = lane.own(), parent = via.parentRequest): FrontOptions => ({ ...via, ...(parent === undefined ? {} : { parentRequest: parent }), bus: { ...via.bus, emit: (e) => own(() => via.bus.emit(e)) }, tasks: { ...via.tasks, resume: (id, settled, by, ownerResume) => own(() => via.tasks.resume(id, settled, by, ownerResume)), join: (goalId, brief, mode, after) => own(() => via.tasks.join(goalId, brief, mode, after)) } });
  const context = (parent?: RequestIdentity): ToolContext => {
    const signals = [cancellationSignal(), toolStop?.signal].filter((signal) => signal !== undefined);
    const stopping = signals.length === 0 ? {} : { signal: AbortSignal.any(signals) };
    return { cwd: o.cwd, repo: o.repo, bus: o.bus, store: o.store, curator: o.curator, tasks: o.tasks, run, turnId, turnKind, turnLine, turnDoor, ...(turnFrom.from === undefined ? {} : { turnFrom: turnFrom.from }), ask: (text, options, extra) => asker.ask(text, options, { ...extra, stopsWithTurn: turnKey(turnId), ...stopping }), ...stopping, ...(o.chatDrive === undefined ? {} : { drive: o.chatDrive({ turnId, line: turnLine, ...(parent === undefined ? {} : { parentRequest: parent }), ...stopping }) }), file: (line, said) => { const own = lane.own(); return withinStop(stopping.signal, () => delegated(growingDoor(() => owned(doors(), own, parent), o.growth, stopping.signal), line, { ...said, waits: true, person: true, ...turnFrom, ...sentLine(run, parent, turnId, turnLine) })); }, command: (line, said) => Promise.resolve(commandOn(owned(calledBy(doors(), said?.callId), undefined, parent), line, turnDoor, { ownerResume: false })).then(saidIn), ...(o.undo === undefined ? {} : { undo: o.undo }), ...accountingDoors(front, parent) };
  };
  /** A slash command on this turn: a phone's runs only what a phone may (`phoneRefusal`). */
  const commandOn = (via: FrontOptions, line: string, door: Door = turnDoor, { ownerResume = true, from }: { readonly ownerResume?: boolean; readonly from?: string | undefined } = {}): Promise<Answer> | Answer => { const scoped: FrontOptions = { ...via, tasks: { ...via.tasks, resume: (id, settled, by) => via.tasks.resume(id, settled, by, ownerResume ? true : undefined), ...onlyYou({ person: ownerResume && door === 'here' && from === undefined }, via.tasks) } }; return door === 'remote' ? (phoneRefusal(line, via.tasks.profile()) ?? command(scoped, front, line)) : command(scoped, front, line); };
  const permits = digging(askingPermits), dispatcher = createDispatcher({ registry: o.registry, bus: o.bus, permits, context, ready: grownFirst(o.growth, () => toolStop?.signal) }), dispatch = managedDoor(dispatcher, () => session.accounting === true, () => turnParent);
  const frontTools = createFrontTools({ tools: managed(o.registry), dispatch, folder: o.cwd, turn: () => toolStop === null || toolStop.signal.aborted ? null : { id: turnId, ...(toolOwner === undefined ? {} : { owner: toolOwner }) } });
  // Read every time it is asked, never once at boot: the candidates fold in what each sign-in said it offers,
  // and that lands behind the boot (`discovery.ts`) — a list taken here would be the dated one for the daemon's
  // whole life, which is the picker the owner saw (2026-09-16). A handful of closures per call.
  // The model's own harness asks through the same dial and shows its calls as these do (task row 99).
  const cli = cliInstallation(), acp = acpInstallation(), ready = async (): Promise<void> => { await Promise.all([cli.ready(), acp.ready(), planInstallation.ready()]); }; let cliMode = o.tasks.ownCalls(); if (cliMode) void ready();
  const ctx: CandidateContext = { get prefix() { return prefix.text; }, cwd: o.cwd, tools: managed(o.registry), dispatch, frontTools, own: createOwnDoor({ permits, context }), ownCalls: o.tasks.ownCalls, planChat: planChatChoice(o.chat, o.preferred), cliBin: cli.binary, planBin: planInstallation.binary, acpBin: acp.binary, toolOwner: () => toolOwner };
  const keepChat = (): string => o.chat?.answer() ?? '', legacy = (): readonly Candidate[] => candidates(o.auth, { ...ctx, ownCalls: () => false }), available = (): readonly Candidate[] => o.tasks.ownCalls() && keepChat() === 'keep' ? legacy() : candidates(o.auth, ctx), preferred = (): string | null => o.keys === undefined ? o.preferred : o.keys.preferred(), exact = (): boolean => o.tasks.ownCalls() && keepChat() !== 'keep';
  // A machine with no model still gets a daemon: the offline front says what to do, and everything that is not a
  // conversation — tasks, the board, memory, every command — works exactly as it does with one (R22, §13).
  const choice = startingFront(available(), exact() ? (o.roles().front ?? null) : preferred(), { ownCalls: o.tasks.ownCalls(), keepChat: keepChat(), planLogin: o.auth.sessionLogin, planChat: planChatChoice(o.chat, o.preferred) });
  if (!choice) return err('no front available: no API key, no plan login (R22)');
  const session: Session = { o, candidate: choice.candidate, provider: choice.candidate.open(), prefix: prefix.text, specs: [], dispatcher, history: [], recent: [], carry: null };
  readied(session);
  // What this folder's front said before this boot: its first turn opens on the newest of it (task row 52).
  resumed(session);
  o.bus.emit({ type: 'front.selected', candidate: choice.candidate.id, reason: choice.reason });
  session.specs = session.provider.toolMode === 'dispatch' ? managed(o.registry) : [];
  let n = 0;
  let inFlight: AbortController | null = null;
  const boxes = createBoxStops();
  /** The turn's stop as its tools hear it: Esc, or the turn over — never the model's own controller, which the
   *  session may still be listening on after the turn. */
  let toolStop: AbortController | null = null;
  /** The request of the model turn in flight: what an installed CLI's own calls file under (`managedDoor`). */
  let turnParent: RequestIdentity | undefined;
  // **One asker a turn** (`onModel`): its cards come down at its end from the asker they went up on, even where the folder
  // grew into a repo meanwhile and the repo's own asker answers from then on.
  let asker = o.asker;
  let closed = false;
  // The aside is its own session, on the supervisor's candidate (16.5) — the front's own unless a role chose
  // another: a plan must never appear in the developer's conversation. Nor in each other's: one session per call.
  // **Every candidate a call of Briefy's own is put to** (S116, `forOwnPrompts`): the aside, the spec, the judge and a
  // goal's steps all come through here, so the one login whose terms forbid them has no sealed door on any of them.
  const own = (): readonly Candidate[] => available().map(forOwnPrompts);
  const supervisor = (): Candidate => forOwnPrompts(available().find((c) => c.id === (o.roles().supervisor ?? '')) ?? session.candidate);
  /** A goal's doors (`goal-doors.ts`): its calls on sessions of their own, the user's rules their only prefix. */
  const goal = goalDoors({ segments: o.segments, supervisor, ownCalls: o.tasks.ownCalls, available: own, rebuild: (prefix) => candidates(o.auth, { ...ctx, prefix }).map(forOwnPrompts), put: (who, door, bill) => Object.assign((prompt: string, tokens: number, ms?: number) => putTo(who, { prompt, images: [] }, tokens, { ...(ms === undefined ? {} : { ms }), door, ...(bill === undefined ? {} : { bill }) }), { held: () => door.prefix }) });
  const asides = pooled(createAsides(() => { if (o.tasks.ownCalls()) return []; const who = supervisor(); return who.sealed === null ? [] : [{ id: who.id, open: who.sealed }]; }), goal.pool, isGoalId);
  // A started worker is what brings the supervisor's deadline calls near — the judge reads its first command and
  // the answerer its first question, five seconds each — so its session opens then, not at the first of them, which
  // paid the vendor CLI's boot inside those five seconds; and not at boot, which would hold a process for every repo
  // attached, whether or not it ever runs a task (R20 pass 8, aside filed).
  const unheld = o.bus.subscribe((e) => { if (e.type === 'task.started') asides.hold(); if (e.type === 'settings.changed') stopPlanChat(session.candidate.id, ctx.planChat, inFlight); });
  // A key kept, switched or forgotten (task row 109): the chat settles on a model it can run, at its next quiet moment.
  const unkeyed = refitOnKeys({ available, current: () => session.candidate.id, preferred: () => exact() ? (o.roles().front ?? null) : preferred(), ownCalls: o.tasks.ownCalls, keepChat, setup: { planLogin: o.auth.sessionLogin, planChat: planChatChoice(o.chat, o.preferred) }, run: (work) => lane.run(work), apply: async (fit) => { await session.provider.close(); open(session, fit.to, o.keys?.because() ?? fit.reason); asides.follow(); }, newKey: asides.onNewKey });
  const selection = { enabled: o.tasks.ownCalls, cancelled: () => inFlight?.signal.aborted === true, current: () => session.candidate.id, available, keep: (id: string) => exact() ? o.chooseRole('front', id) : o.remember(id), apply: async (next: Candidate, reason: string) => { const was = o.tasks.ownCalls(); await session.provider.close(); if (was !== o.tasks.ownCalls()) throw new Error('Chat mode changed while opening; send your line again.'); open(session, next, reason); asides.follow(); } };
  const transport = cliChoice({ ...selection, ready, saved: () => o.roles().front, preferred, lent: () => o.keys?.lent() ?? null, ...(o.chat === undefined ? {} : { chat: { ...o.chat, legacy, planOff: () => o.auth.sessionLogin && !planChatChoice(o.chat, o.preferred)() } }), ask: (text, options) => inFlight?.signal.aborted === true ? Promise.reject(new Error('Chat choice cancelled')) : asker.ask(text, options, { stopsWithTurn: turnKey(turnId) }).then((answer) => {
    if (!ownAnswer(answer) || inFlight?.signal.aborted === true) throw new Error('Chat choice cancelled');
    return answer;
  }), select: (id) => front.select(id) });
  if (o.tasks.ownCalls() && o.roles().front !== undefined) void lane.run(transport);
  // The chat's plan at its limit (S128): nothing goes to it by itself — not a lost line, not the news — until the card moves it.
  const { held, stop: unshut } = planShut(o.bus, () => session.candidate.id);
  /** `! cmd` is yours, not the model's: it runs, its output is a tool line, and the turn ends (a model reading it was a
   *  paid turn nobody asked for, §13). It starts as typed: only that replaces the client's echo, not `! cmd` (row 89). */
  const shells = createShellTurns(o);
  /** One user turn — the words, and the pictures (T6) when there are any — put to a candidate's sealed session. */
  /** Whose money the call was (row 6): a task's where it was made for one, the front's own otherwise. */

  const putTo = (who: Candidate, turn: AsideCall['turn'], maxOutputTokens: number, how?: AsideCall['how']): Promise<Result<string, string>> => putAsideTo({ store: o.store, repo: o.repo, ownCalls: o.tasks.ownCalls, asides, prefix: () => session.prefix, limits: () => o.fleet().view.limits }, { who, turn, maxOutputTokens, ...(how === undefined ? {} : { how }) });
  /** A door with no door of its own is put on the session's prefix (`putTo`), so that is what it holds. */
  const onceOn = (who: Candidate, bill?: Bill): Once =>
    Object.assign((prompt: string, maxOutputTokens: number, ms?: number) => putTo(who, { prompt, images: [] }, maxOutputTokens, { ...(ms === undefined ? {} : { ms }), ...(bill === undefined ? {} : { bill }) }), { held: () => session.prefix });
  const sealedFor = (bill?: Bill): Once => Object.assign((prompt: string, maxOutputTokens: number, ms?: number) => o.tasks.ownCalls() ? Promise.resolve(err(OWN_CALLS_ROUTED)) : onceOn(supervisor(), bill)(prompt, maxOutputTokens, ms), { held: () => session.prefix });
  const sealed = sealedFor();
  const zoom: Front['zoom'] = (prompt, image, maxOutputTokens, ms) => o.tasks.ownCalls() ? Promise.resolve(err(OWN_CALLS_ROUTED)) : putTo(supervisor(), { prompt, images: [image] }, maxOutputTokens, ms === undefined ? {} : { ms });
  /** A turn on the model, with the state in front of the line (`front-state.ts`); a throw still closes the turn. */
  // The news lately landed, for the state: an event turn is not in the thread (T67 row 2).
  let news: Digest = [];
  const onModel = async (kind: Turn['kind'], input: string, context: ModelInput = {}): Promise<Result<TurnResult, string>> => {
    inFlight = new AbortController();
    const stop = new AbortController();
    toolStop = stop;
    const ownCalls = o.tasks.ownCalls(), asking = o.asker;
    asker = asking;
    inFlight.signal.addEventListener('abort', () => { stop.abort(); if (ownCalls) asking.withdraw(turnKey(turnId)); }, { once: true });
    if (ownCalls || cliMode) {
      cliMode = ownCalls;
      const ready = await transport();
      if (!ready.ok || stop.signal.aborted) {
        stop.abort(); toolStop = null; inFlight = null;
        return local(o, turnId, { kind: 'command', input, answer: () => err(ready.ok ? 'Chat choice cancelled' : ready.error) });
      }
    }
    const t = await frontInput({ options: o, front, news: news.map((line) => line.line) }, { turnId, kind, input, ...turnFrom, signal: inFlight.signal }, context);
    turnParent = t.parentRequest;
    const ended = turnId;
    // The turn's scratch folder goes with it (`turn-scratch.ts`).
    const finish = (): void => { stop.abort(); toolStop = null; turnParent = undefined; asking.withdraw(turnKey(turnId)); inFlight = null; void endTurn(o.cwd, ended); };
    return recordedTurn({ ...o, enabled: ownCalls, tooled: session.provider.toolMode !== 'none' }, t, async (next, { recording }) => {
      const attempted = await tryCatch(() => modelTurn(session, next));
      const cancelled = next.signal.aborted;
      // Without recording, tools and cards end before recovery, which gets its original fresh signal.
      if (!recording) finish();
      return settled(session, available(), recording ? next : { ...next, signal: new AbortController().signal }, { attempted, cancelled, held: held() });
    }).finally(() => { if (toolStop === stop) finish(); });
  };
  /** A new turn: its id, whose it is, the line it answers and where it was typed — set together (row 1). */
  const begin = (kind: TurnKind, line: string, door: Door, by: { readonly owner?: string | undefined; readonly from?: string | undefined } = {}): void => {
    turnId = `t${String(n += 1)}`;
    [turnKind, turnLine, turnDoor, toolOwner, turnFrom] = [kind, line, door, by.owner ?? randomUUID(), by.from === undefined ? {} : { from: by.from }];
  };
  // The owner's lines so far: a line the network lost goes again only while it is still the newest (`front-offline.ts`).
  let typed = 0;
  const onLine = async (kind: Turn['kind'], input: string, context: ModelInput = {}): Promise<Result<TurnResult, string>> => {
    const [mine, door, owner, from] = [typed, turnDoor, toolOwner, turnFrom];
    const r = await onModel(kind, input, context);
    const again = (why: string): Promise<Result<TurnResult, string>> => { begin(kind, input, door, { owner, ...from }); return onLine(kind, input, { ...context, lead: why }); };
    if (!r.ok && !o.tasks.ownCalls()) whenOnline({ error: r.error, front: session.candidate.id, stale: () => typed !== mine, held, again: (why) => void lane.run(() => again(why)) });
    return r;
  };
  const wake = createWake({ bus: o.bus, push: (input, routine) => front.wake(input, { routine }), taskOf: (id) => taskIn(o.store, id) ?? null, liftOf: (id) => resumeLiftOf(o.store, id) });
  const requests = keptLines({ get store() { return o.store; }, get repo() { return o.repo; } }, frontRequestAnswer, frontRequestValue);
  const front: Front = {
    get candidate() { return session.candidate.id; },
    get prefixHash() { return prefix.hash; },
    sealedFor,
    zoomFor: (bill) => (prompt, image, tokens, ms) => o.tasks.ownCalls() ? Promise.resolve(err(OWN_CALLS_ROUTED)) : putTo(supervisor(), { prompt, images: [image] }, tokens, { ...(ms === undefined ? {} : { ms }), bill }),
    ...frontTools,
    settings: { line: async (line) => saidIn(await command(o, front, line)), fleet: o.fleet },
    join: requests.join,
    holdsRequest: requests.holds,
    run: (input, opts = {}) => keyHeld(input, { ...(doorOf(opts) === 'remote' ? {} : { ask: (text, options, outcomes) => asker.ask(text, options, { kind: 'question', outcomes }) }), keep: (spec, key) => o.keys?.keep(spec, key) ?? Promise.resolve(err('API keys are the daemon’s to keep — this boot holds none')) }).then((held) => held !== null ? local(o, `t${String(n += 1)}`, { kind: 'command', input: held.input, answer: () => held.said }).then((r) => (r.ok ? ok({ ...r.value, filed: [] }) : r)) : requests.run({ ref: opts.ref ?? randomUUID(), input }, opts.signal, (caller) => {
      opts = { ...opts, signal: caller };
      const kind = forcedKind(input, opts.as);
      // Before delegation, not after it (M16 16.0). "what model are you running on" is a question about Briefy,
      // answered from state; "what merged" is the board's, which the model answers from the board in its state
      // (2026-10-01). This check used to sit below the task branch, so a state question phrased as an instruction
      // reached a worker first — one of them cost the owner 36k of context and came back with the wrong answer.
      // It is `selfAnswer` and not the command it resolves to because a question wants the **answer**, one line
      // of it (§27 P8): the commands are the long form and stay exactly as long as they are. Read when the line
      // comes, as an action is taken then (front-door E1).
      const here = kind === 'memory' || kind === 'command' ? null : answeredHere(o, front, input);
      if (isAction(kind, input, here)) {
        typed += 1;
        const [id, by] = [`t${String(n += 1)}`, { input, ...(opts.from === undefined ? {} : { from: opts.from }) }];
        if (later(kind, input)) return taken.take(input, doorOf(opts), (answer) => local(o, id, { kind: 'command', ...by, answer }));
        return actions.line(holds(kind, input), opts.signal, (own) => {
          if (kind === 'memory') return local(o, id, { kind, ...by, answer: () => kept(o, id, input) });
          if (kind === 'command') return local(o, id, { kind, ...by, answer: () => commandOn(owned(o, own, caller.request), input, doorOf(opts), { from: opts.from }) });
          if (here !== null) return local(o, id, { kind: 'command', ...by, answer: () => here });
          if (kind === 'task') return boxes.line(id, (signal) => local(o, id, { kind, ...by, answer: () => delegated(growingDoor(() => ({ ...owned(o, own, caller.request), news: (line) => front.wake(`${EVENT_PREFIX}${line}`) }), o.growth, signal), input, { person: true, ...(opts.from === undefined ? {} : { from: opts.from }), ...sentLine(run, caller.request, id, input) }) }));
          return local(o, id, { kind: 'unknown', ...by, answer: () => NOT_UNDERSTOOD });
        });
      }
      return lane.line(opts.signal, async () => {
        typed += 1;
        begin(kind, input, doorOf(opts), { owner: opts.toolOwner, from: opts.from });
        if (input.startsWith('!')) return shells.run({ turnId, input, door: turnDoor, ...turnFrom });
        if (kind === 'command') return local(o, turnId, { kind, input, ...turnFrom, answer: () => commandOn(owned(o, undefined, caller.request), input) });
        o.ahead?.(input);
        return onLine(kind, input, { tab: opts.context, ...(caller.request === undefined ? {} : { parent: caller.request }) });
      }, { input, from: opts.from });
    })),
    // **News is never a turn of the conversation's, nor a model's** (front-door E3): in the 24 h to 2026-10-27 13:00, 129
    // news turns held the lane for 22 min, every line typed meanwhile behind them. It is said as it is — each line
    // already names its next command, `/resume 7`, `/merge 7` — and the next line typed carries it in its state
    // (`news`). Still a turn on the wire: the phone and the chats answer the turn. Nothing signed in, a scripted login,
    // a spent plan: the same words, and no model ever (E90, task row 62).
    wake: (input, how) => {
      news = digested(news, { lines: input.slice(EVENT_PREFIX.length).split('\n'), routine: how?.routine === true });
      return local(o, how?.turnId ?? `t${String(n += 1)}`, { kind: 'event', input, answer: () => shownNews(input.slice(EVENT_PREFIX.length)) }).then((r) => { if (!r.ok) throw new Error(r.error); });
    },
    file: (line, said) => delegated(growingDoor(() => ({ ...o }), o.growth), line, said ?? {}), again: taken.again,
    chooseRole: async (role, model) => {
      await o.chooseRole(role, model);
      asides.follow();
    },
    // A line the answer took is the owner's too: a goal that answer files carries it (task row 102's review).
    steer: (input) => keysIn(input).length > 0 ? Promise.resolve(false) : steeredKept({ provider: session.provider, live: inFlight !== null && turnKind === 'chat' }, input, (said) => (turnLine = `${turnLine}\n${said}`)),
    cancel: (why, only) => {
      // Esc reaches a `+` line too; a move (`/clear`, the folder grown into a repo) never stops the line that grew it.
      const boxed = typeof why === 'object' ? 0 : boxes.stop(only);
      if (inFlight === null || (only !== undefined && only !== turnId)) return boxed > 0;
      inFlight.abort(why);
      return true;
    },
    // On the lane, after whatever was ahead: the turn in flight is stopped first, so its last words land before the
    // mark, and a line typed after this is the new conversation's first (task row 104).
    // A line that waited out a dropped network on the old thread is the old conversation's: counted as typed, it is
    // stale, and never sent again into the new one (`front-offline.ts`). Stopped as moved, not as a failure.
    clear: () => {
      typed += 1;
      front.cancel({ moved: CLEARED });
      return lane.run(async () => {
        await reopen(session, CLEARED);
        o.bus.emit({ type: 'chat.cleared' });
      });
    },
    // `^Z`'s word is the last one: a leave's clear still queued here when it landed marks over it, so it is said again.
    reread: (from) => {
      typed += 1;
      return lane.run(async () => {
        if (chatStart(o.store) !== from) o.bus.emit({ type: 'chat.restored', from });
        await reopen(session, 'its conversation put back');
        resumed(session);
      });
    },
    // A refit queued behind a turn the front closed under opens nothing: a session opened after `close` is never closed.
    refit: () => lane.run(async () => {
      if (closed) return;
      prefix = assemblePrefix(o.segments);
      session.prefix = prefix.text;
      await reopen(session, 'its folder is a repo now', { still: () => !closed });
      resumed(session);
    }),
    candidates: () => available().map((c) => c.id),
    // A candidate with no sealed session is not a rung: it could only refuse, and it would spend one of the
    // climb's `LADDER.rungs` doing it — a plan login sorts first, so it would spend the first.
    // Nor is a local model, yet (D18): it joins the roles when its pick eval passes, and until then the
    // supervisor's structured calls do not open on a model nothing has measured.
    // …and the supervisor's own candidate is the first of them (T60 row 2, `ladder.ts chosenFirst`): the aside
    // has always opened on the model the role table names, and the ladder every structured call climbs had not,
    // so `/models` and the spec calls said two different things about the same role.
    // Every rung is on the supervisor's own billing (task 190): a climb from a key never lands on a plan, nor back —
    // and on its own login (S116): the same key or the same plan sign-in, never the vendor detection found first.
    ladder: (bill) => o.tasks.ownCalls() ? [] : chosenFirst(rungsOf(own().filter((c) => c.sealed !== null && c.quota !== 'local'), (c) => onceOn(c, bill), supervisor()), supervisor().id),
    list: () => listCandidates(available()).map((c) => ({ id: c.id, model: c.model, mark: c.mark, short: c.short, quota: c.quota, priced: c.priced, selected: c.id === session.candidate.id })),
    keeps: () => { const c = chooseFront(legacy(), preferred())?.candidate; return c === undefined ? null : { model: c.model, quota: c.quota }; },
    loginStatus: async () => {
      if (!o.tasks.ownCalls()) return {};
      await ready();
      return cliLoginStatuses({ cli: cli.binary(), plan: planInstallation.binary(), acp: acp.binary });
    },
    // **Ready after an answer** (2026-12-11): a pick asks one word (`providers/answers.ts`); a row that does not answer is kept, said in its CLI's words, and offered a sign-in only where its CLI's status, read then, says signed out (a model its plan refuses is no sign-in). Its CLI is the one whose own row signs in with the same command.
    select: async (id, opts) => { if (o.tasks.ownCalls()) await ready(); const r = await selectFront(selection, id, opts), c = session.candidate, proof = r.ok && o.answers !== undefined ? await o.answers(c) : r; if (proof.ok || !r.ok) return r;
      const logins = c.signIn === undefined ? {} : await cliLoginStatuses({ cli: cli.binary(), plan: planInstallation.binary(), acp: acp.binary }), signIn = available().some((f) => f.signIn?.command === c.signIn?.command && logins[f.id]?.signedIn === false) ? c.signIn : undefined; if (signIn !== undefined) o.bus.emit({ type: 'login.lapsed', candidate: c.id, model: calledOf(c), signIn: { command: signIn.command, args: [...signIn.args] }, alternative: null }); return ok(`${calledOf(c)} did not answer: ${proof.error}${signIn === undefined ? '' : ' — l on its card signs you in'}`); },
    sealed,
    goal: { plan: goal.plan, quick: goal.quick, warm: goal.warm, forBill: goal.forBill },
    zoom,
    repoLeft: asides.release,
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
      unheld(); unkeyed(); unshut();
      await asides.close();
      await session.provider.close();
    },
  };
  return ok(front);
};
