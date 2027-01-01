// The front's session: which model answers, the one model turn on it, and what happens when that turn fails on
// its login. Split from `front.ts` for size (R6); the front owns routing, this owns the session.
import { randomUUID } from 'node:crypto';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { accountingParent } from './accounting-parent.js';
import { invocationProvider } from './invocation-stream.js';
import { carriedTurn } from './front-input.js';
import { FRONT, RAW } from '../core/budgets.js'; import { ACCOUNT_ASK, accountRoom, carriedTo, lastSaved, turnsKept, wordOf, type Carried, carriedInWords, carriedOver, letsGoAt, restartsAt } from '../providers/thread-carry.js';
import { roundRoom } from '../providers/models.js'; import { sameAgain, searchOf, searchOpens, toldFirst, type SearchAllowance } from '../providers/search.js'; import { spentToday } from './spend.js';
import { givenBack, modelTurn as takeModel } from '../providers/model-turns.js';
import { cancellationSignal, createCancellation, onAbort } from '../core/abort.js';
import type { TurnKind } from '../core/events.js';
import { err, tryCatch, type Result } from '../core/result.js';
import { folderKey } from '../core/same-path.js';
import { factsOf } from '../providers/catalog.js';
import { ownWorkOpens } from '../core/setting.js';
import { openedOn, satOn } from '../providers/two-sessions.js'; import { timersOn } from '../providers/timers-said.js'; import { walledChat } from '../providers/walled-chat.js';
import { calledOf, rankCandidates } from '../providers/front.js';
import { spentOn, type Candidate } from '../providers/index.js';
import { causeIn } from '../core/fault.js';
import { heardBack, heldFault, KEYS, onPlan, spentHold } from '../providers/keys.js';
import { refusing, type ChatMessage, type Dispatch, type Effort, type Image, type Launch, type ManagedTool, type Provider, type SaidLine, type Spoken } from '../providers/types.js';
import type { Registry } from '../tools/registry.js';
import { spend } from './aside.js';
import type { Once } from './answerer.js';
import { askedOn } from '../providers/answers.js';
import { CANCELLED, type Dispatcher } from './dispatch.js';
import { KEY_EFFORT, levelFor, type ModelEffort } from './effort.js';
import type { FrontOptions } from './front.js';
import { byStop, startedOf } from '../core/turn-started.js';
import { runTurn, type TurnOptions, type TurnResult } from './turn.js';
import { sinceStart } from './chat-start.js'; import { withPresses } from '../memory/pressed.js';
import { fuller, shownLess } from '../workers/mask.js'; import { chatIs } from '../workers/kept-out.js';
import { picturesFull } from '../providers/picture.js';

export const managed = (registry: Registry): ManagedTool[] =>
  registry.list().map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, alwaysLoaded: t.alwaysLoaded, shape: t.shape }));

/** The door a session's own tools call through (managed mode): each call under an id no other chat's has, and none answered
 *  while a closing thread writes its account of itself (`restart`), so it can draw no card and act on nothing. */
export const managedDoor = (dispatcher: Dispatcher, closing: () => boolean, parent: () => RequestIdentity | undefined = () => undefined): Dispatch => {
  return (name, input, signal) => {
    if (closing()) return Promise.resolve(err('this thread is closing: it writes its account and calls nothing'));
    const callId = `m-${randomUUID()}`;
    // The turn's request, so a task an installed CLI files counts in the request's one budget.
    const request = parent();
    if (signal === undefined) return dispatcher.call(callId, name, input, request);
    const scope = createCancellation();
    const detachCall = onAbort(signal, scope.stop);
    const detachParent = onAbort(cancellationSignal(), scope.stop);
    const detach = (): void => { detachCall(); detachParent(); };
    if (scope.signal.aborted) { detach(); return Promise.resolve(err(CANCELLED)); }
    return scope.enter(() => dispatcher.call(callId, name, input, request)).finally(detach);
  };
};

/** What Briefy keeps of a conversation its path does not: all of it, until its measured size restarts it (`restart`). */
const kept = (provider: Provider, messages: readonly ChatMessage[]): ChatMessage[] => (provider.keepsHistory ? [] : [...messages]);

/** What a session reaches of the front's options: the bus it reports on, the store that prices it, the tools. */
type SessionDeps = Pick<FrontOptions, 'bus' | 'store' | 'registry' | 'tasks' | 'cwd' | 'repo'> & Partial<Pick<FrontOptions, 'fleet'>>;
/** A chat turn's call is counted at its most tokens until its usage is in. */
const mostReserved = (_start: unknown, most: number): number => most;

export type Session = {
  readonly o: SessionDeps;
  /** What the model's CLI began when no line asked: its turn, opened (`Provider.speaks`), and its command at work (`owns`). */
  readonly own?: { readonly spoke: Spoken; readonly owns: (id: string | null, launch?: Launch) => void };
  candidate: Candidate;
  provider: Provider;
  /** Built again when the folder grows into a repo (`front.ts refit`). */
  prefix: string;
  specs: ManagedTool[];
  readonly dispatcher: Dispatcher;
  history: ChatMessage[];
  /** Where each turn's line stands in it. */
  starts?: number[];
  /** How many of its oldest tool outputs this thread no longer sends (`turn.ts lighten`). */
  hidden: { count: number };
  /** The newest turns, both sides clipped: what a restarted thread is handed (`FRONT.recapTurns`). */
  recent: Carried[];
  /** The recap the next turn opens a thread with, once — a restarted one, or a boot's first; null when there is none. */
  carry: string | null;
  /** The effort level this session was last set to, so it is told only when the dial moves. */
  tunedTo?: ModelEffort;
  /** Set while a closing thread writes its account of itself (`restart`): `managedDoor` answers nothing then. */
  accounting?: boolean;
  /** Lines said to the running turn on a path Briefy runs the tools for (`turn.ts saidSince`): emptied as it takes them. */
  readonly inbox: SaidLine[];
  /** The searches the newest turn could make (`providers/search.ts`). */
  search?: SearchAllowance;
  /** The newest turn run on this thread: what a guess its path makes after the turn is a guess about. */
  last?: string;
};

/** **The path's own guess at your next line**, made after a turn, unless `/suggest off`. Briefy makes none of its own. */
const guessed = (s: Session, line: string): void => {
  if (s.last === undefined || s.o.tasks.suggestMode() === 'off') return;
  s.o.bus.emit({ type: 'front.suggested', turnId: s.last, line });
};

/** The chat on `c`, on the conversation its CLI last saved for this folder since it started, whatever another CLI saved after it, or a new one. */
export const chatOn = (o: SessionDeps, c: Candidate, { blank = false, why = '' }: { readonly blank?: boolean | undefined; readonly why?: string } = {}): Provider => {
  const folder = folderKey(o.cwd, o.repo);
  const row = blank || c.saves === undefined ? undefined : lastSaved(o.store, c.saves, { start: sinceStart(o.store, folder) });
  const on = openedOn(row, c.saves);
  const provider = walledChat(c.open(on), o.cwd);
  // What becomes of the reminders it had set is said from the lists kept, before any line (`timers-said.ts`).
  provider.timers?.(timersOn({ bus: o.bus, store: o.store, folder }, on, why));
  return provider;
};

export const open = (s: Session, candidate: Candidate, reason: string, blank = false): void => {
  s.o.bus.emit({ type: 'front.selected', candidate: candidate.id, reason });
  s.candidate = candidate;
  s.provider = chatOn(s.o, candidate, { blank, why: reason });
  readied(s);
  [s.history, s.starts, s.recent] = [[], [], s.recent.map((turn) => ({ ...turn, at: undefined }))];
  s.hidden = { count: 0 };
  delete s.tunedTo; delete s.search;
};

/** **The chat on another row.** Another model of the same chat is named by the next turn, on the thread as it stands; any
 *  other row, and the same one asked for afresh, closes the chat and opens it there. */
export const moved = async (s: Session, next: Candidate, reason: string): Promise<void> => {
  if (next.chat === undefined || next.chat !== s.candidate.chat || next.id === s.candidate.id) { await s.provider.close(); open(s, next, reason); return; }
  s.o.bus.emit({ type: 'front.selected', candidate: next.id, reason, kept: true });
  s.candidate = next;
  delete s.tunedTo; delete s.search;
  chatIs(next, asideFor(s, null));
};

/** **The same model opened again**, the old one closed first: on what its CLI saved, unless `blank`; else on nothing. */
export const reopen = async (s: Session, reason: string, o: { readonly still?: () => boolean; readonly blank?: boolean } = {}): Promise<void> => {
  // A close that failed has still let go of the thread: the new one opens whatever it said.
  await tryCatch(() => s.provider.close());
  // …unless the front closed while the old one did (`still`): a session opened then would never be closed.
  if (o.still?.() === false) return;
  open(s, s.candidate, reason, o.blank);
  s.recent = [];
  s.carry = null;
};

/** A session's provider, newly opened: booted while nobody waits on the first line, and heard from then on. */
export const readied = (s: Session): void => {
  s.specs = s.provider.toolMode === 'dispatch' ? managed(s.o.registry) : [];
  // The model the environment's variable names are asked of (`workers/kept-out.ts`), as any aside is.
  chatIs(s.candidate, asideFor(s, null));
  s.provider.warm?.();
  s.provider.hears?.((line) => { guessed(s, line); });
  const by = s.candidate.saves;
  if (by !== undefined) s.provider.saved?.named((id, totals, of) => { s.o.bus.emit({ type: 'front.saved', by, id, ...(totals === undefined ? {} : { totals }), ...of }); });
  s.provider.speaks?.((stop) => s.own?.spoke(stop) ?? (() => undefined));
  s.provider.owns?.((id, launch) => { s.own?.owns(id, launch); });
};

/** The effort chosen here, as near as the chat's model offers one (`levelFor`), else `KEY_EFFORT` on a model Briefy calls
 *  itself. Null where the CLI has a level of its own and none was chosen, or the model takes none. */
const dialed = (s: Session): ModelEffort | null => {
  const own = s.provider.tune !== undefined || s.provider.ownEffort === true || s.candidate.model === 'default';
  const chosen = s.o.tasks.effort();
  return chosen === null && own ? null : chosen !== null && s.provider.fitsEffort === true ? chosen : levelFor(chosen ?? KEY_EFFORT, factsOf(s.candidate.model)?.efforts ?? null);
};

/** **The effort dial reaches the chat**: set on a session that takes one mid-flight, only when the dial moved. */
const tuned = async (s: Session): Promise<void> => {
  const level = dialed(s);
  if (s.provider.tune === undefined || level === null || s.tunedTo === level) return;
  s.tunedTo = level;
  await s.provider.tune(level);
};

/** What a thread opened in another's place starts with (`providers/thread-carry.ts`), and how it is told on the bus. */
const starting = (s: Session, o: ReturnType<typeof carriedOver>): { readonly carried: number; readonly whole: number } => {
  [s.history, s.starts, s.recent, s.carry] = [o.history, o.starts, o.recent, o.carry];
  return { carried: o.words, whole: o.whole };
};

/** How long the closing thread's account may take before the turns are carried alone. */
const ACCOUNT_MS = 60_000;

/** The old thread's account of itself, asked on that thread before it closes (`spend` closes it), or nothing where it
 *  gave none in time: the turns are carried either way. */
const accountOf = async (s: Session, parent: RequestIdentity, window: number | undefined): Promise<string> => {
  const request = { model: s.candidate.model, prefix: s.prefix, ...shownLess(s.provider, [...s.history, { role: 'user', content: ACCOUNT_ASK }], s.hidden.count), tools: s.specs, maxOutputTokens: accountRoom(window), effort: s.candidate.effort, ...searchOf(sameAgain(s.search)) };
  const said = await spend(metered(s, parent), request, AbortSignal.timeout(ACCOUNT_MS));
  return said.ok ? said.value.text.trim() : '';
};

/** **A checkpoint, never a compaction**: at `restartsAt` the thread closes, and a fresh one opens on the same model with
 *  the old one's account of itself and its newest turns. */
const restart = async (s: Session, { held = 0, window }: TurnResult, parent: RequestIdentity): Promise<void> => {
  s.accounting = true;
  const account = await accountOf(s, parent, window).finally(() => { s.accounting = false; });
  const next = carriedOver({ history: s.history, starts: s.provider.toolMode === 'dispatch' ? s.starts ?? [] : [], recent: s.recent, account, window }), letGo = s.hidden.count > 0;
  open(s, s.candidate, 'restarted to keep the thread short');
  s.o.bus.emit({ type: 'front.restarted', candidate: s.candidate.id, held, ...starting(s, next), ...(letGo ? { letGo } : {}), decisions: 0, facts: 0, asks: 0 });
};

/** **The front remembers across restarts**: its newest answered turns are read back from this folder's transcript rows, for
 *  the first turn to open with. Nothing a card masked is read: a secret is never a turn row (`ask.ts`). */
export const resumed = (s: Session): number => {
  // From where the conversation starts: a `/clear` before this boot is a clear after it too.
  const turns = turnsKept(s.o.store, sinceStart(s.o.store, folderKey(s.o.cwd, s.o.repo)), s.candidate);
  return starting(s, { ...carriedInWords('in a new session', turns), recent: turns }).carried;
};

/** A chat opened on what its CLI saved holds the turns itself. One its CLI has no longer starts anew on the recap, and
 *  says so. A CLI that failed to start is started once more on it: still failing, the turn says why, and it is kept. */
const rejoined = async (s: Session, launch: Launch | undefined): Promise<void> => {
  if (launch === 'yours') return;
  // Where the chat has two sessions, the person's own goes on: only the sandbox's is opened again.
  const again = (why: string, how: { readonly blank: boolean }): Promise<void> => s.provider.saved?.anew?.(how) ?? reopen(s, why, how);
  if ((await s.provider.saved?.kept?.()) === 'failed') await again('its CLI did not start', { blank: false });
  const kept = await s.provider.saved?.kept?.();
  if (kept === 'held') s.carry = null;
  if (kept !== 'gone') return;
  await again('its saved conversation could not be opened', { blank: true });
  s.o.bus.emit({ type: 'front.restarted', candidate: s.candidate.id, held: 0, carried: resumed(s), lost: true, decisions: 0, facts: 0, asks: 0 });
};

export type Turn = { /** A command of the CLI's own, sent alone: what stood in front of a line waits for the next one. */ readonly bare?: string; readonly parentRequest?: RequestIdentity; readonly turnId: string; readonly kind: TurnKind; readonly input: string; /** Who sent the line, when not the person's own composer (`front-actions.ts lineFrom`). */ readonly from?: string; /** The turn is a checked terminal's own. */ readonly here?: boolean; /** The state in front of the line, for the model only (`front-state.ts`). */ readonly content?: string; /** The pictures the line dropped in (`front-images.ts`). */ readonly images?: readonly Image[]; readonly signal: AbortSignal; /** Whether it filed any work (`turn.ts`). */ readonly filed?: () => boolean; /** Which of the chat's two sessions runs it, and whether that one's conversation holds its turns (`Provider.sits`). */ readonly launch?: Launch; readonly holds?: boolean };

/** The vendor refused the login itself: never a plan whose usage is spent, which a fresh session cannot help. */
const loginFailed = (r: Result<TurnResult, string>): boolean => causeIn(r)?.kind === 'login';
/** The vendor family a candidate id names, before its model — everything up to the first colon. */
const family = (id: string): string => id.split(':')[0] ?? id;

/** The effort a request is sent at. A session that holds its effort itself takes the dial through `tune` (`tuned`). */
const effortOf = (s: Session): Effort => dialed(s) ?? (s.provider.ownEffort === true ? 'none' : s.candidate.effort);

/** The day's dollars not yet spent: what a turn's searches are paid from. */
const dayLeft = (s: Session): number => (s.o.fleet?.().view.limits.dayUsd ?? 0) - spentToday(s.o.store, Date.now());

/** What every turn on the session sends, whichever thread it runs on. */
const shared = (s: Session, { turnId, kind, input, bare, from, here, launch, content, images, signal, parentRequest }: Turn, noSearch = searchOpens(s, dayLeft(s))): Omit<TurnOptions, 'provider' | 'history'> => ({
  turnId,
  kind,
  input,
  ...(parentRequest === undefined ? {} : { parentRequest }),
  ...(from === undefined ? {} : { from }), ...(here === undefined ? {} : { here }),
  ...(launch === undefined ? {} : { launch }),
  ...toldFirst(noSearch, { content, input }),
  ...(images === undefined ? {} : { images }),
  signal,
  request: {
    model: s.candidate.model,
    prefix: s.prefix,
    tools: s.specs,
    // The model's own output room, as a plain agent has it, or what its server says one answer may hold.
    maxOutputTokens: roundRoom(s.candidate.model, s.provider),
    effort: effortOf(s),
    ...(launch === undefined ? {} : { launch, anew: () => carriedTo(s, { kind, launch, holds: false, ...(bare === undefined ? {} : { bare }) }), ...(bare === undefined ? {} : { bare: true }) }),
    ...searchOf(s.search),
  },
  dispatcher: s.dispatcher,
  bus: s.o.bus,
  cwd: s.o.cwd,
});

/** What a call on the front's model spent, kept as the front's: a turn's, a closing thread's account, and an aside made for
 *  a task (`taskId`), under the model it was sent to so `/status` can name it. */
const metered = (s: Session, parent: RequestIdentity, on: { readonly provider: Provider; readonly taskId: string | null; readonly candidate?: Candidate } = { provider: s.provider, taskId: null }): Provider => {
  const candidate = on.candidate ?? s.candidate;
  return invocationProvider(on.provider, { store: s.o.store, parent, dispatchId: null, taskId: on.taskId, goalId: null, workerId: 'front', path: candidate.id, role: 'front', model: candidate.model, cost: (usage) => spentOn(candidate, usage), reserve: mostReserved });
};

/** **The meter of a call outside the conversation**, on the row `c` it was asked of though the chat moved since: on its task, else a
 *  background request of the front's, so it reaches the limit and `/report`; with neither, the call says why and sends nothing. */
export const meterFor = (s: Session, taskId: string | null, c: Candidate) => (provider: Provider): Provider => {
  const parent = accountingParent(s.o.store, s.o.repo, taskId === null ? {} : { taskId });
  return parent.ok ? metered(s, parent.value, { provider, taskId, candidate: c }) : refusing(provider, parent.error.message);
};
/** **One question outside the conversation**, on the chat's model as it stands when asked (`answers.ts askedOn`), held as a turn is while its plan's usage is spent. */
export const asideFor = (s: Session, taskId: string | null): Once => (prompt, tokens, ms) => { const c = s.candidate; return onPlan(c.id, () => askedOn(c, meterFor(s, taskId, c))(prompt, tokens, ms)); };

/** The line at `at` as it was sent, the recap in front of it, so a history kept here holds the carried turns as a
 *  vendor's thread holds its first message. */
const opened = (messages: readonly ChatMessage[], at: number, carry: string | null): readonly ChatMessage[] =>
  carry === null ? messages : messages.map((m, i) => (i === at && m.role === 'user' ? { ...m, content: `${carry}\n\n${m.content}` } : m));

/** A turn on a plan whose usage is spent waits, never put to it, and is told why in one sentence (`keys.ts spentHold`). */
const heldOff = (s: Session, t: Turn): Result<TurnResult, string> | null => {
  const held = spentHold(s.candidate.id);
  if (held === null) return null;
  s.o.bus.emit(startedOf(t));
  s.o.bus.emit({ type: 'turn.error', turnId: t.turnId, message: held, ...heldFault(s.candidate.id) });
  return err(held);
};

const parentOf = (s: Session, t: Turn): ReturnType<typeof accountingParent> => accountingParent(s.o.store, s.o.repo, t.parentRequest === undefined ? {} : { request: t.parentRequest });
/** **A thread kept here that has filled**, as its last request was measured: past the first share of its model's window it
 *  lets go of its oldest tool outputs and goes on; at the second, or where its pictures near the most one request may
 *  weigh, it restarts. A thread its CLI keeps is left to the CLI's own compaction. */
const eased = async (s: Session, r: TurnResult, parent: RequestIdentity): Promise<void> => {
  const held = r.held ?? 0;
  if (s.provider.keepsHistory) return;
  if (held >= restartsAt(r.window) || picturesFull(s.history)) await restart(s, r, parent);
  else if (held >= letsGoAt(r.window)) s.hidden.count = fuller(s.history, RAW.keepOutputs, s.hidden.count);
};
const putTurn = async (s: Session, t: Turn): Promise<Result<TurnResult, string>> => {
  await rejoined(s, t.launch);
  await tuned(s);
  s.last = t.turnId;
  const carry = withPresses(s, t, carriedTo(s, t), () => sinceStart(s.o.store, folderKey(s.o.cwd, s.o.repo)));
  const held = s.provider.keepsHistory ? s.provider.heldTokens : undefined;
  const base = shared(s, t);
  const parent = parentOf(s, t);
  if (!parent.ok) return err(parent.error.message);
  const provider = metered(s, parent.value);
  s.inbox.length = 0;
  const at = s.history.length;
  const keep = (messages: readonly ChatMessage[]): void => { if (t.bare === undefined && t.launch !== 'yours') s.carry = null; (s.starts ??= []).push(at); s.history = kept(s.provider, opened(messages, s.history.length, s.provider.toolMode === 'dispatch' ? null : carry)); };
  const remember = (said: string, how: Pick<Carried, 'failed'> = {}): void => { s.recent.push({ ...how, asked: t.input, said, at, by: wordOf(s.candidate), from: t.from, launch: t.launch, pictures: t.images?.length, ...(t.bare !== undefined || t.kind === 'event' ? { unasked: true } : {}) }); s.recent.splice(0, s.recent.length - FRONT.recapTurns); };
  const turn = takeModel(s.provider, s.candidate.model, base.signal);
  try {
    const result = await runTurn({ ...carriedTurn(base, t, carry, held), provider, history: s.history, inbox: () => s.inbox.splice(0), hidden: s.hidden, ...(t.filed === undefined ? {} : { filed: t.filed }), ...(s.provider.keepsHistory ? {} : { cut: keep }), turn });
    // A line it never took is still in the client's queue, and is the next turn.
    s.inbox.length = 0;
    if (!result.ok) { if (s.provider.sits !== undefined && !loginFailed(result)) remember(`(this turn failed: ${result.error})`, { failed: true }); return result; }
    heardBack(s.candidate.id);
    keep(result.value.messages);
    remember(result.value.text);
    await eased(s, result.value, parent.value);
    return result;
  } finally { givenBack(turn); }
};

export const modelTurn = async (s: Session, t: Turn): Promise<Result<TurnResult, string>> => heldOff(s, t) ?? onPlan(s.candidate.id, () => putTurn(s, t));

const reopened = async (s: Session, t: Turn, at: { readonly acted: boolean }): Promise<Result<TurnResult, string> | null> => {
  await s.provider.close();
  open(s, s.candidate, 'reopened after a failed login');
  // The new chat says itself where the turn runs, and what is said of the turn follows that.
  return at.acted ? null : modelTurn(s, { ...t, ...await satOn(s.provider, { mine: t.launch === 'yours' && ownWorkOpens(s.o.repo) }, t.signal) });
};
/** A turn that failed on its login is sent again on a fresh session only where it had not acted, so no call runs twice;
 *  else, or if the login still fails, the client draws the sign-in card. A key has no login to refresh: its card comes at once. */
const recovered = async (s: Session, available: readonly Candidate[], t: Turn, at: { readonly first: string; readonly acted: boolean }): Promise<Result<TurnResult, string>> => {
  const { first } = at;
  const key = KEYS.find((k) => k.family === family(s.candidate.id));
  const again = key === undefined ? await reopened(s, t, at) : null;
  if (again !== null && (again.ok || !loginFailed(again))) return again;
  // The other login offered is never your key in place of a plan: a key is offered only to a chat already on one.
  const onKey = (c: Candidate): boolean => c.quota === 'api';
  const next = rankCandidates(available).find((c) => family(c.id) !== family(s.candidate.id) && !(onKey(c) && !onKey(s.candidate)));
  const signIn = s.candidate.signIn === undefined ? null : { command: s.candidate.signIn.command, args: [...s.candidate.signIn.args] };
  s.o.bus.emit({ type: 'login.lapsed', candidate: s.candidate.id, model: calledOf(s.candidate), signIn, alternative: next === undefined ? null : { id: next.id, model: calledOf(next) }, ...(key === undefined ? {} : { key: { name: key.name, word: key.words[0] ?? key.vendor } }) });
  return err(key === undefined ? `${calledOf(s.candidate)} is not signed in (${first})` : `${key.name} was refused (${first})`);
};

/** A model turn settled: a login failure is recovered from (never one at its plan's limit, `held`), a throw closes the turn. */
export const settled = (s: Session, available: readonly Candidate[], t: Turn, r: { readonly attempted: Result<Result<TurnResult, string>, Error>; readonly cancelled: boolean; readonly held?: boolean; readonly acted?: boolean }): Promise<Result<TurnResult, string>> | Result<TurnResult, string> => {
  if (r.attempted.ok) {
    const failedLogin = !r.attempted.value.ok && !r.cancelled && r.held !== true && loginFailed(r.attempted.value);
    return failedLogin && !s.candidate.id.startsWith('codex-native-thread:') ? recovered(s, available, t, { first: r.attempted.value.error, acted: r.acted === true }) : r.attempted.value;
  }
  const message = r.cancelled ? 'interrupted' : r.attempted.error.message;
  s.o.bus.emit({ type: 'turn.error', turnId: t.turnId, message, ...byStop(t.signal) });
  return err(message);
};
