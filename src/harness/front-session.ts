// The front's session: which model answers, the one model turn on it, and what happens when that turn fails on
// its login. Split from `front.ts` for size (R6); the front owns routing, this owns the session.
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { accountingParent } from './accounting-parent.js';
import { invocationProvider } from './invocation-stream.js';
import { callReserveOn, type CallReserve } from './call-room.js';
import { carriedTurn } from './front-input.js';
import { FRONT } from '../core/budgets.js';
import { cancellationSignal, createCancellation, onAbort } from '../core/abort.js';
import type { Stamped, TurnKind } from '../core/events.js';
import { err, tryCatch, type Result } from '../core/result.js';
import { folderKey } from '../core/same-path.js';
import { approxTokens, fitted } from '../core/tokens.js';
import { factsOf } from '../providers/catalog.js';
import { calledOf, rankCandidates } from '../providers/front.js';
import { spentOn, type Candidate } from '../providers/index.js';
import { heardBack, KEYS, onPlan, spentHold, spentPlanIn } from '../providers/keys.js';
import { EMPTY_USAGE, type ChatMessage, type Dispatch, type Effort, type Image, type ManagedTool, type Provider } from '../providers/types.js';
import type { Registry } from '../tools/registry.js';
import { spend } from './aside.js';
import { CANCELLED, type Dispatcher } from './dispatch.js';
import { frontEffort, levelFor, type ModelEffort } from './effort.js';
import { ledgerOf, type LedgerItem } from './ledger.js';
import { LEDGER } from './ledger-read.js';
import { ledgerNews, ownerNote, standingLines } from './ledger-owner.js';
import type { FrontOptions } from './front.js';
import { runTurn, startedOf, type TurnOptions, type TurnResult } from './turn.js';
import { sinceStart } from './chat-start.js';

export const managed = (registry: Registry): ManagedTool[] =>
  registry.list().map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, shape: t.shape, ...(t.recordOnly ? { recordOnly: true } : {}) }));

/** The door a session's own tools call through (managed mode): each call numbered for the trace, and none answered
 *  while a closing thread writes its account of itself (`restart`), so it can draw no card and act on nothing. */
export const managedDoor = (dispatcher: Dispatcher, closing: () => boolean, parent: () => RequestIdentity | undefined = () => undefined): Dispatch => {
  let calls = 0;
  return (name, input, signal) => {
    if (closing()) return Promise.resolve(err('this thread is closing: it writes its account and calls nothing'));
    calls += 1;
    const callId = `m${String(calls)}`;
    // **The turn's request, as a dispatched model's call carries it** (`turn.ts`): an installed CLI's `delegate` filed
    // with none, so each of its tasks was a root of its own, outside the request's one budget.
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

/** Stateful providers keep history themselves; for the rest, the window is the last N *user turns*, cut at a
 *  user message so no vendor ever sees a tool result without its call. */
const window = (provider: Provider, messages: readonly ChatMessage[]): ChatMessage[] => {
  if (provider.keepsHistory) return [];
  let turns = 0;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') turns += 1;
    if (turns === FRONT.historyTurns) return messages.slice(i);
  }
  return [...messages];
};

/** What a session reaches of the front's options: the bus it reports on, the store that prices it, the tools. */
type SessionDeps = Pick<FrontOptions, 'bus' | 'store' | 'registry' | 'tasks' | 'cwd' | 'repo'> & Partial<Pick<FrontOptions, 'fleet'>>;
/** A chat turn's call, held to its request's room before it is sent (`call-room.ts`), where the fleet's limits are known. */
const reserving = (o: SessionDeps): { readonly reserve?: CallReserve } => {
  const { fleet } = o;
  return fleet === undefined ? {} : { reserve: callReserveOn(o.store, () => fleet().view.limits) };
};

/** One turn as a fresh thread is handed it: the line and its answer, whole (`carryOver` fits them to its budget). */
type Carried = { readonly asked: string; readonly said: string };

export type Session = {
  readonly o: SessionDeps;
  candidate: Candidate;
  provider: Provider;
  /** Built again when the folder grows into a repo (`front.ts refit`). */
  prefix: string;
  specs: ManagedTool[];
  readonly dispatcher: Dispatcher;
  history: ChatMessage[];
  /** The newest turns, both sides clipped: what a restarted thread is handed (`FRONT.recapTurns`). */
  recent: Carried[];
  /** The recap the next turn opens a thread with, once — a restarted one, or a boot's first; null when there is none. */
  carry: string | null;
  /** The effort level this session was last set to (2026-09-25), so it is told only when the dial moves. */
  tunedTo?: ModelEffort;
  /** Set while a closing thread writes its account of itself (`restart`): no tool of ours answers it then, so it
   *  can draw no card and act on nothing. */
  accounting?: boolean;
  /** The newest turn run on this thread: what a guess its path makes after the turn is a guess about (task row 96). */
  last?: string;
  /** The newest of the owner's ledger edits this thread was told of (`ledger-owner.ts`): each is told once. */
  ledgerTold?: number;
};

/** **The path's own guess at your next line** (task row 96): shown on `/suggest every`, as the turn's guess. Briefy's
 *  own guesser makes none for a path that makes its own (`suggest.ts`); on `/suggest sure` this one is not shown. */
const guessed = (s: Session, line: string): void => {
  if (s.last === undefined || s.o.tasks.suggestMode() !== 'every') return;
  s.o.bus.emit({ type: 'front.suggested', turnId: s.last, line, sure: false });
};

export const open = (s: Session, candidate: Candidate, reason: string): void => {
  s.o.bus.emit({ type: 'front.selected', candidate: candidate.id, reason });
  s.candidate = candidate;
  s.provider = candidate.open();
  readied(s);
  s.specs = s.provider.toolMode === 'dispatch' ? managed(s.o.registry) : [];
  s.history = [];
  delete s.tunedTo;
};

/** **The same model on a new thread** (task row 104): the old one closed first, then nothing of it carried — on every
 *  path alike, since a vendor's thread or session is a new one on each open and a window's history starts empty. */
export const reopen = async (s: Session, reason: string, o: { readonly still?: () => boolean } = {}): Promise<void> => {
  // A close that failed has still let go of the thread: the new one opens whatever it said.
  await tryCatch(() => s.provider.close());
  // …unless the front closed while the old one did (`still`): a session opened then would never be closed.
  if (o.still?.() === false) return;
  open(s, s.candidate, reason);
  s.recent = [];
  s.carry = null;
};

/** A session's provider, newly opened — the first at boot (`front.ts`) and every one after: a path on a warm process
 *  boots it now, while nobody waits on the first line (task row 81), and a path that guesses your next line is heard
 *  (task row 96). */
export const readied = (s: Session): void => {
  s.provider.warm?.();
  s.provider.hears?.((line) => {
    guessed(s, line);
  });
};

/** The dial's level as near as the chat's model offers one (`levelFor`): `xhigh` and `max` only where its provider
 *  listed them. Null where the model takes no effort. */
const dialed = (s: Session): ModelEffort | null => levelFor(frontEffort(s.o.tasks.effort()), factsOf(s.candidate.model)?.efforts ?? null);

/** **The effort dial reaches the chat** (the owner, 2026-09-25: "effort for both front chat and workers"): the level
 *  set on a session that takes one mid-flight, when the dial moved since it was last told — never on every turn. */
const tuned = async (s: Session): Promise<void> => {
  const level = dialed(s);
  if (s.provider.tune === undefined || level === null || s.tunedTo === level) return;
  s.tunedTo = level;
  await s.provider.tune(level);
};

/** What a carry held, counted for the line the chat shows (`front.restarted`). */
type Kept ={ readonly carried: number; readonly decisions: number; readonly facts: number; readonly asks: number };

/** The whole open ledger (`ledger.ts`) and the newest turns, whole, go into the fresh thread's first message, once,
 *  inside `FRONT.carryTokens` — the ledger first, each item quoted short and all of it inside `LEDGER.carryTokens`
 *  so the turns keep the rest, and newest first of each when it must cut — and the turns leave
 *  `recent`: the next carry is that thread's own. `why` is the thread's reason for holding none of them; `held` is the
 *  old thread's own account of itself, where it gave one. */
const carryOver = (s: Session, why: string, held = ''): Kept => {
  const account = held === '' ? [] : ['What it held, in its own words:', held];
  const all = ledgerOf(s.o.store, folderKey(s.o.cwd, s.o.repo));
  // The fresh thread reads the ledger as corrected: the owner's edits so far need no telling on it.
  s.ledgerTold = ledgerNews(all, 0).mark;
  const open = all.filter((i) => i.status === 'open');
  const lines = fitted(standingLines(all), Math.min(LEDGER.carryTokens, FRONT.carryTokens - approxTokens(held)));
  const items = open.slice(open.length - lines.length);
  const ledger = lines.length === 0 ? [] : ['What this conversation decided and holds open, oldest first:', ...lines];
  const left = FRONT.carryTokens - approxTokens([held, ...ledger].join('\n'));
  const carried = fitted(s.recent.slice(-FRONT.recapTurns).map((r) => `- asked: ${r.asked}\n  you said: ${r.said}`), left);
  const turns = carried.length === 0 ? [] : ['Its newest turns, oldest first, for context only:', ...carried];
  s.carry = account.length + ledger.length + turns.length === 0 ? null : [`This conversation was restarted ${why}.`, ...account, ...ledger, ...turns].join('\n');
  s.recent = [];
  const counted = (kind: LedgerItem['kind']): number => items.filter((i) => i.kind === kind).length;
  return { carried: carried.length, decisions: counted('decision'), facts: counted('fact'), asks: counted('commitment') };
};

/** Asked of a thread about to close (task row 95): the turns alone, 300 characters a side, were all a fresh thread
 *  kept, so every file it had read and every fact it had found was gone. */
const ACCOUNT_ASK = [
  'This conversation restarts now, to keep it short, and the next one starts from what you write here.',
  'Write what it must know to carry on: what the user is working on and wants, the facts found (paths, numbers, times,',
  'names, decisions), what you promised, and what is still open. Short plain lines. Call no tool.',
].join(' ');

/** How long the account may be, and how long it may take before the turns are carried alone. */
const ACCOUNT_TOKENS = 1_200;
const ACCOUNT_MS = 60_000;

/** The old thread's account of itself, asked on that thread before it closes (`spend` closes it), or nothing where it
 *  gave none in time: the turns are carried either way. */
const accountOf = async (s: Session, parent: RequestIdentity): Promise<string> => {
  const request = { model: s.candidate.model, prefix: s.prefix, messages: [{ role: 'user', content: ACCOUNT_ASK } as const], tools: s.specs, maxOutputTokens: ACCOUNT_TOKENS, effort: s.candidate.effort };
  const said = await spend(metered(s, parent), request, AbortSignal.timeout(ACCOUNT_MS));
  if (!said.ok) return '';
  return said.value.text.trim();
};

/** **A checkpoint, never a compaction** (T67 row 3), as a worker's is at `WORKER.checkpointRatio`: the vendor keeps
 *  the thread, so nothing on this side ever trimmed it — the drive's front read 140k of 200k after ~20 turns and
 *  carried 69 % across a relaunch. Past `FRONT.threadTokens` the thread closes, a fresh one opens on the same
 *  model, and its first message carries the old thread's account of itself and the newest turns; the bar hears it
 *  (`front.restarted`). */
const restart = async (s: Session, held: number, parent: RequestIdentity): Promise<void> => {
  s.accounting = true;
  const account = await accountOf(s, parent).finally(() => {
    s.accounting = false;
  });
  open(s, s.candidate, 'restarted to keep the thread short');
  s.o.bus.emit({ type: 'front.restarted', candidate: s.candidate.id, held, ...carryOver(s, 'to keep it short', account) });
};

/** What the transcript keeps of a turn: its start, its words, its end. */
const TURN_ROWS: readonly string[] = ['turn.started', 'turn.delta', 'turn.done', 'turn.error'];
/** Of those, the newest read back at boot: a turn is three once its words are packed (`store-events.ts`). */
const RECAP_ROWS = 400;
type AfterStart = Extract<Stamped, { type: 'turn.delta' | 'turn.done' | 'turn.error' }>;
const afterStart = (e: Stamped): e is AfterStart => e.type === 'turn.delta' || e.type === 'turn.done' || e.type === 'turn.error';
/** A turn read back, from its start until its end. */
type Reading = Carried & { readonly turnId: string };

/** One row read onto the turn it belongs to. A start opens a turn the thread held — a line the model answered,
 *  `chat`; never the daemon's news (`eventTurn`, below), a command or a memory line — and closes whatever was open:
 *  ids start again at every boot, and a daemon that died mid-turn wrote no end. Words grow it, `done` keeps it, and
 *  an error drops it, as `modelTurn` keeps no turn that failed. */
const readRow = (open: Reading | null, e: Stamped, keep: (turn: Carried) => void): Reading | null => {
  if (e.type === 'turn.started') return e.kind === 'chat' ? { turnId: e.turnId, asked: e.input, said: '' } : null;
  if (!afterStart(e) || open?.turnId !== e.turnId) return open;
  if (e.type === 'turn.delta') return { ...open, said: open.said + e.text };
  if (e.type === 'turn.done') keep({ asked: open.asked, said: open.said });
  return null;
};

/** **The front remembers across restarts** (task row 52, item 7). Every line and every answer is in the transcript
 *  (`keep-log.ts`), and the front still opened blank at every daemon start — the conversation gone at each restart,
 *  though the store held all of it. Its newest answered turns are read back from this folder's own rows (the store
 *  is the attachment's view) in one bounded read, and the first turn opens with them the way a restarted thread
 *  does. Nothing a card masked is read: a secret is a `question.answered`, never a turn row (`ask.ts`). */
export const resumed = (s: Session): void => {
  // From where the conversation starts (task row 104): a `/clear` before this boot is a clear after it too.
  const read = s.o.store.recent(TURN_ROWS, RECAP_ROWS, undefined, sinceStart(s.o.store, folderKey(s.o.cwd, s.o.repo)));
  const turns: Carried[] = [];
  let open: Reading | null = null;
  for (const e of read.ok ? read.value : []) open = readRow(open, e, (turn) => turns.push(turn));
  s.recent = turns;
  carryOver(s, 'in a new session');
};

/** **An event turn is not in the thread** (T67 row 2). On a path that keeps history each one re-sent the whole
 *  conversation — ~18k input for a 7-token answer — and grew it; so it runs on a session of its own, closed
 *  after, and sees what the state shows (the board, the news) and nothing older. A path that is sent a window is
 *  sent none. The answer is held and settled (`front-wake.ts spokenAnswer`), never streamed as it comes. */
const eventTurn = async (s: Session, t: Turn, settle: (text: string) => string): Promise<Result<TurnResult, string>> => {
  const provider = s.provider.keepsHistory ? s.candidate.open() : s.provider;
  try {
    const parent = accountingParent(s.o.store, s.o.repo, t.parentRequest === undefined ? {} : { request: t.parentRequest });
    if (!parent.ok) return err(parent.error.message);
    const accounted = invocationProvider(provider, { store: s.o.store, parent: parent.value, dispatchId: null, taskId: null, goalId: null, workerId: 'front', path: s.candidate.id, role: 'event', model: s.candidate.model, cost: (usage) => spentOn(s.candidate, usage), ...reserving(s.o) });
    const result = await runTurn({ ...shared(s, t), provider: accounted, history: [], settle });
    if (result.ok) heardBack(s.candidate.id);
    return result;
  } finally {
    if (provider !== s.provider) await provider.close();
  }
};

export type Turn = { readonly parentRequest?: RequestIdentity; readonly turnId: string; readonly kind: TurnKind; readonly input: string; /** Who sent the line, when not the person's own composer (`front-actions.ts lineFrom`). */ readonly from?: string; /** The state in front of the line, for the model only (`front-state.ts`). */ readonly content?: string; /** The pictures the line dropped in (`front-images.ts`). */ readonly images?: readonly Image[]; readonly signal: AbortSignal; /** An event turn's answer, settled (`runTurn` `settle`); set on event turns only. */ readonly settle?: (text: string) => string };

/** The ways a provider says the login behind it no longer works — vendor wording, so the net is wide. */
const LOGIN_FAILED = /authenticat|oauth|unauthori[sz]ed|\b401\b|api key|token expired|not logged in|please run \/login/iu;
/** A login that no longer works — never a plan whose usage is spent, though its words say "use an API key instead"
 *  (S206): a fresh session cannot help that, and a sign-in card sent the owner to `! codex login`. */
export const loginFailed = (error: string): boolean => LOGIN_FAILED.test(error) && !error.includes('subscription_sharing_unsupported_capability') && spentPlanIn(error) === undefined;
/** The vendor family a candidate id names, before its model — everything up to the first colon. */
const family = (id: string): string => id.split(':')[0] ?? id;

/** **The chat thinks at the dial's level** (task row 95), as near as its model offers one (`levelFor`): it was sent
 *  its path's fastest, so a Codex thread or an API key answered at the least reasoning its model takes whatever the
 *  dial said. Briefy's own news keeps the fastest — a line about running work wants no deep thought. A session that
 *  holds its effort itself takes the dial through `tune` instead (`tuned`). */
const effortOf = (s: Session, kind: TurnKind): Effort => {
  if (kind === 'event') return s.candidate.effort;
  return dialed(s) ?? s.candidate.effort;
};

/** What every turn on the session sends, whichever thread it runs on. */
const shared = (s: Session, { turnId, kind, input, from, content, images, signal, parentRequest }: Turn): Omit<TurnOptions, 'provider' | 'history'> => ({
  turnId,
  kind,
  input,
  ...(parentRequest === undefined ? {} : { parentRequest }),
  ...(from === undefined ? {} : { from }),
  ...(content === undefined ? {} : { content }),
  ...(images === undefined ? {} : { images }),
  signal,
  request: {
    model: s.candidate.model,
    prefix: s.prefix,
    tools: s.specs,
    // The reply is budgeted by E4; the API cap must leave room for a tool call carrying a brief (R14).
    maxOutputTokens: s.specs.length > 0 ? FRONT.toolCallMaxTokens : kind === 'task' ? FRONT.ackMaxTokens : FRONT.replyMaxTokens,
    effort: effortOf(s, kind),
  },
  dispatcher: s.dispatcher,
  bus: s.o.bus,
});

/** What a call on the front's session spent, kept as the front's: a turn's, and a closing thread's account — under the
 *  model the call was sent to, or `/status` says the row's model was not recorded (review of #448). */
const metered = (s: Session, parent: RequestIdentity): Provider => {
  const candidate = s.candidate;
  return invocationProvider(s.provider, { store: s.o.store, parent, dispatchId: null, taskId: null, goalId: null, workerId: 'front', path: candidate.id, role: 'front', model: candidate.model, cost: (usage) => spentOn(candidate, usage), ...reserving(s.o) });
};

/** The line at `at` as it was sent, the recap in front of it. A thread the vendor keeps holds that first message for
 *  its life; one kept here (`window`) kept the bare line, and on an API path the carried turns were gone after one
 *  answer (task row 52). */
const opened = (messages: readonly ChatMessage[], at: number, carry: string | null): readonly ChatMessage[] =>
  carry === null ? messages : messages.map((m, i) => (i === at && m.role === 'user' ? { ...m, content: `${carry}\n\n${m.content}` } : m));

/** What opens the line: the recap, once, then the owner's edits to the ledger since the thread was last told of them
 *  (`ledger-owner.ts`, Part D of the owner's 2026-10-17 goal), with the open ledger as it now stands. */
const leadOf = (s: Session): { readonly carry: string | null; readonly told: number } => {
  const told = s.ledgerTold ?? 0;
  const note = ownerNote(ledgerOf(s.o.store, folderKey(s.o.cwd, s.o.repo)), told);
  if (note === null) return { carry: s.carry, told };
  return { carry: s.carry === null ? note.text : `${s.carry}\n\n${note.text}`, told: note.mark };
};

/** **A turn on a plan whose usage is spent waits** (S206), never put to it: a line is told why in the one sentence
 *  (`keys.ts spentHold`); the daemon's news is shown and goes unanswered, never a sentence per piece of news. */
const heldOff = (s: Session, t: Turn): Result<TurnResult, string> | null => {
  const held = spentHold(s.candidate.id);
  if (held === null) return null;
  s.o.bus.emit(startedOf(t));
  if (t.settle === undefined) s.o.bus.emit({ type: 'turn.error', turnId: t.turnId, message: held });
  else s.o.bus.emit({ type: 'turn.done', turnId: t.turnId, usage: EMPTY_USAGE, ttftMs: 0, totalMs: 0 });
  return err(held);
};

const putTurn = async (s: Session, t: Turn): Promise<Result<TurnResult, string>> => {
  await tuned(s);
  if (t.settle !== undefined) return eventTurn(s, t, t.settle);
  s.last = t.turnId;
  const { carry, told } = leadOf(s);
  const held = s.provider.keepsHistory ? s.provider.heldTokens : undefined;
  const base = shared(s, t);
  const parent = accountingParent(s.o.store, s.o.repo, t.parentRequest === undefined ? {} : { request: t.parentRequest });
  if (!parent.ok) return err(parent.error.message);
  const provider = metered(s, parent.value);
  const result = await runTurn({ ...carriedTurn(base, t, carry, held), provider, history: s.history });
  if (!result.ok) return result;
  heardBack(s.candidate.id);
  s.carry = null;
  s.ledgerTold = told;
  s.history = window(s.provider, opened(result.value.messages, s.history.length, carry));
  s.recent = [...s.recent, { asked: t.input, said: result.value.text }].slice(-FRONT.recapTurns);
  // The thread's own size, as its last request measured it — never the turn's sum: five tool rounds on a 31k thread
  // summed to 171,871 and restarted it (task row 95).
  const size = held === undefined ? 0 : (result.value.held ?? 0);
  if (size >= FRONT.threadTokens) await restart(s, size, parent.value);
  return result;
};

export const modelTurn = async (s: Session, t: Turn): Promise<Result<TurnResult, string>> => heldOff(s, t) ?? onPlan(s.candidate.id, () => putTurn(s, t));

/** A turn that failed on its login is tried once more on a fresh session — a refresh token rotated by another
 *  process belongs to whoever refreshed last, and a new session reads the credential as it is now. If that fails
 *  too the login has really lapsed, and the choice is the developer's, not ours: the client draws a card — sign
 *  in here, answer on the other login, or not now (R22, §13 "the first five minutes"). The owner watched every
 *  turn fail on "could not be refreshed" while `doctor` said ✓, with nothing on screen offering a way in. A model on
 *  your key has no login to refresh — a fresh session sends the same key — so its card comes at once and says the key
 *  was refused: a revoked key read "login has expired, sign in with its CLI" (2026-10-14). */
const recovered = async (s: Session, available: readonly Candidate[], t: Turn, first: string): Promise<Result<TurnResult, string>> => {
  const key = KEYS.find((k) => k.family === family(s.candidate.id));
  if (key === undefined) {
    await s.provider.close();
    open(s, s.candidate, 'reopened after a failed login');
    s.o.bus.emit({ type: 'turn.delta', turnId: t.turnId, text: 'the login had lapsed — session reopened.\n\n' });
    const again = await modelTurn(s, t);
    if (again.ok || !loginFailed(again.error)) return again;
  }
  // **The other login the card offers is never your key in place of a plan** (2026-11-27): a key's models stand beside
  // the installed CLIs now and rank first, so a lapsed CLI's card read `use <the same model> instead` — one press, and
  // the chat and every task after it billed the key, unsaid. A key is offered only to a chat that is on a key already.
  const onKey = (c: Candidate): boolean => c.quota === 'api';
  const next = rankCandidates(available).find((c) => family(c.id) !== family(s.candidate.id) && !(s.o.tasks.ownCalls() && onKey(c) && !onKey(s.candidate)));
  const signIn = s.candidate.signIn === undefined ? null : { command: s.candidate.signIn.command, args: [...s.candidate.signIn.args] };
  s.o.bus.emit({ type: 'login.lapsed', candidate: s.candidate.id, model: calledOf(s.candidate), signIn, alternative: next === undefined ? null : { id: next.id, model: calledOf(next) }, ...(key === undefined ? {} : { key: { name: key.name, word: key.words[0] ?? key.vendor } }) });
  return err(key === undefined ? `${calledOf(s.candidate)}'s login has expired (${first})` : `${key.name} was refused (${first})`);
};

/** What a model turn came back as, settled: a login failure is recovered from, a throw closes the turn on the
 *  bus (or the client stays busy forever), and everything else is returned as it is. A turn that failed while its plan
 *  is at its limit (`held`, `front-offline.ts planShut`) is the limit, never a lapsed login: no fresh session tries it
 *  again and no sign-in card covers the limit card (S128). */
export const settled = (s: Session, available: readonly Candidate[], t: Turn, r: { readonly attempted: Result<Result<TurnResult, string>, Error>; readonly cancelled: boolean; readonly held?: boolean }): Promise<Result<TurnResult, string>> | Result<TurnResult, string> => {
  if (r.attempted.ok) {
    const failedLogin = !r.attempted.value.ok && !r.cancelled && r.held !== true && loginFailed(r.attempted.value.error);
    return failedLogin && !s.candidate.id.startsWith('codex-native-thread:') ? recovered(s, available, t, r.attempted.value.error) : r.attempted.value;
  }
  const message = r.cancelled ? 'interrupted' : r.attempted.error.message;
  s.o.bus.emit({ type: 'turn.error', turnId: t.turnId, message });
  return err(message);
};
