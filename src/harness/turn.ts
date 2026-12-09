// One turn on the hot path (§3): stream first, dispatch tools between rounds, emit every step, never block the first token.
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { z } from 'zod';
import { FRONT, LATENCY } from '../core/budgets.js';
import type { EventBus, Stamped, TurnKind } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import type { ChatMessage, ChatRequest, Finish, Image, Provider, Reading, ReplayBlock, StreamEvent, ToolCall, Usage } from '../providers/types.js';
import { bareModel, shortOf } from '../providers/models.js';
import { addUsage, EMPTY_USAGE } from '../providers/types.js';
import { CANCELLED, type Dispatcher } from './dispatch.js';
import { kindOf } from '../memory/keep.js';
import { receiptOf, receiptWatch, type Receipt } from './turn-checked.js';
import { cut, keepWord, narrated, owed, planned, promised, taken, unfinished, type Plan } from './word-kept.js';

/** What a turn the person stopped (Esc, or the next line taking over) ends as. */
export const STOPPED = 'stopped — you interrupted it';
/** What a turn ends as when Briefy itself stops or restarts under it (`front.ts close`): said as a stop, with what it had
 *  done, never as the provider's own "The installed CLI chat is closed." that a restart used to leave on the screen
 *  (owner's walk, 2026-12-04). */
export const SHUT_UNDER = 'stopped — Briefy stopped or restarted while it was answering; send the line again';

export type TurnOptions = {
  readonly parentRequest?: RequestIdentity;
  readonly turnId: string;
  readonly kind: TurnKind;
  readonly input: string;
  /** Who sent the line, when not the person's own composer (`front-actions.ts lineFrom`). */
  readonly from?: string;
  /** What the model is sent for this turn, when it is more than the line: the state in front of it
   *  (`front-state.ts`). The transcript and the history keep `input` — the line as typed — and only the model
   *  sees this. Absent, the line is the message. */
  readonly content?: string;
  /** Pictures the line dropped in (`front-images.ts`): sent on this turn's message, never kept in the history. */
  readonly images?: readonly Image[];
  readonly provider: Provider;
  readonly request: Omit<ChatRequest, 'messages'>;
  readonly history: readonly ChatMessage[];
  readonly dispatcher: Dispatcher;
  readonly bus: EventBus;
  /** The user's interrupt (Esc): aborts the round in flight; the partial reply stays. */
  readonly signal?: AbortSignal;
  /** The answer is held, not streamed, and this says what is shown of it — once, before the turn ends (T67 row 1:
   *  an event's one-word answer is Briefy's to render). Absent, every piece streams as it comes. */
  readonly settle?: (text: string) => string;
  /** What the thread holds after this turn, where the path keeps one (`Provider.heldTokens`): `turn.done` carries it. */
  readonly held?: (u: Usage) => number;
};

export type TurnResult = {
  readonly text: string;
  readonly finish: Finish;
  readonly usage: Usage;
  readonly messages: readonly ChatMessage[];
  readonly ttftMs: number | null;
  readonly totalMs: number;
  /** What the thread holds after this turn, as `turn.done` says it (`heldOf`): the last request's own size where the
   *  vendor measured one. Absent where neither the vendor nor the path says. */
  readonly held?: number;
};

type Round = { readonly text: string; readonly calls: readonly ToolCall[]; readonly usage: Usage; readonly finish: Finish; readonly error: string | null; readonly reading: Reading | null; readonly replay: readonly ReplayBlock[] | undefined; readonly requests: number | null };

/** The clock is per round, not per turn: a permission card answered slowly must not abort the next round. */
const clockMs = (t: TurnOptions): number => (t.provider.toolMode === 'managed' ? LATENCY.managedRoundTimeoutMs : LATENCY.turnTimeoutMs);
type Clock = { readonly signal: AbortSignal; readonly heard: () => void; readonly stop: () => void };
/** **A managed round's clock is a silence** (2026-10-15): that round is the vendor's whole tool loop, so a change the
 *  chat makes itself is one round, and a fixed ten minutes cut 5 of the 8 hard tasks at 601 s, two with the work right
 *  (E162 L3). Each event starts it again; a card nobody answers, or a loop that says nothing, still ends at ten
 *  minutes, never sooner than before. A round of ours is one model call, and its clock stays fixed. */
const roundClock = (t: TurnOptions): Clock => {
  const own = new AbortController();
  // Unref'd as `AbortSignal.timeout`'s is: a pending clock never keeps a process alive.
  const arm = (): ReturnType<typeof setTimeout> =>
    setTimeout(() => {
      own.abort(new DOMException('The operation timed out.', 'TimeoutError'));
    }, clockMs(t)).unref();
  let timer = arm();
  const stop = (): void => {
    clearTimeout(timer);
  };
  const heard = (): void => {
    stop();
    timer = arm();
  };
  return { signal: t.signal ? AbortSignal.any([own.signal, t.signal]) : own.signal, heard: t.provider.toolMode === 'managed' ? heard : () => undefined, stop };
};

const MINUTE_MS = 60_000;
/** What the vendor is still trying against after this event: a retry's reason, until it says anything else. */
const stillTrying = (ev: StreamEvent, trying: string | null): string | null => (ev.type === 'retry' ? ev.reason : ev.type === 'error' ? trying : null);

/** **A round our clock ended while the vendor was still trying** says what it was trying against. Codex waits for
 *  the network with no end of its own, so the clock is its end — and "The operation was aborted" read as though
 *  the person had stopped it. The session CLI gives up by itself, first, in its own words, and those stand. */
const gaveUp = (error: string, trying: string | null, clock: AbortSignal, t: TurnOptions): string =>
  trying === null || !clock.aborted || t.signal?.aborted === true ? error : `${trying} — gave up after ${String(Math.round(clockMs(t) / MINUTE_MS))} min`;

/** A piece of the answer, said as it comes — unless the answer is held and said once, settled (`settle`). */
/** **A round's words after words an earlier round said start a paragraph of their own** (the first-time walk,
 *  2026-11-28: "…and I will file it.I cannot: …"): each round streams its pieces into the one reply, and the next round's
 *  first word ran straight on from the last. Only the reply is spaced; each round's text stays as its vendor said it. */
type Spoken = { said: boolean; opening: boolean };
const voiced = new WeakMap<TurnOptions, Spoken>();
const roundOpens = (t: TurnOptions): void => { const s = voiced.get(t) ?? { said: false, opening: false }; s.opening = true; voiced.set(t, s); };
const spaced = (t: TurnOptions, text: string): string => {
  const s = voiced.get(t);
  if (s === undefined || text === '') return text;
  const apart = s.said && s.opening && !/^\s/u.test(text);
  s.said = true; s.opening = false;
  return apart ? `\n\n${text}` : text;
};

const piece = (t: TurnOptions, text: string): void => {
  if (t.settle === undefined) t.bus.emit({ type: 'turn.delta', turnId: t.turnId, text: spaced(t, text) });
};

/** What the bus says of a round while it runs, never its words: the vendor trying again, what the model says it is
 *  doing (task row 81), its thinking (task row 98) and the call it is writing (task row 100) — the status row's, as
 *  it comes. */
type News = Extract<StreamEvent, { type: 'retry' | 'doing' | 'steered' | 'thinking' | 'calling' }>;
const NEWS: ReadonlySet<StreamEvent['type']> = new Set(['retry', 'doing', 'steered', 'thinking', 'calling']);
const isNews = (ev: StreamEvent): ev is News => NEWS.has(ev.type);
const news = (t: TurnOptions, ev: News): void => {
  if (ev.type === 'retry') t.bus.emit({ type: 'turn.retry', turnId: t.turnId, attempt: ev.attempt, of: ev.of, inMs: ev.inMs, reason: ev.reason });
  else if (ev.type === 'doing') t.bus.emit({ type: 'turn.doing', turnId: t.turnId, text: ev.text });
  else if (ev.type === 'thinking') t.bus.emit({ type: 'turn.thinking', turnId: t.turnId, tokens: ev.tokens, ended: ev.ended });
  else if (ev.type === 'calling') t.bus.emit({ type: 'turn.calling', turnId: t.turnId, callId: ev.id, name: ev.name, input: ev.input, lines: ev.lines });
  else t.bus.emit({ type: 'turn.steered', turnId: t.turnId, input: ev.text });
};

/** **A round's model requests**: as its vendor's loop counted them, else one where Briefy runs the loop, else unknown. */
const requestsOf = (t: TurnOptions, said: number | undefined): number | null => said ?? (t.provider.toolMode === 'dispatch' ? 1 : null);
const plus = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);
const requestsField = (n: number | null): { readonly requests?: number } => (n === null ? {} : { requests: n });

const runRound = async (t: TurnOptions, messages: readonly ChatMessage[], round: Pick<ChatRequest, 'tools' | 'toolChoice'>, onFirstToken: () => void): Promise<Round> => {
  let text = '';
  const calls: ToolCall[] = [];
  let usage = EMPTY_USAGE;
  let finish: Finish = 'unknown';
  let error: string | null = null;
  let reading: Reading | null = null;
  let replay: readonly ReplayBlock[] | undefined;
  let requests: number | undefined;
  // The reason of a retry nothing has answered yet: whatever the vendor says next settles it.
  let trying: string | null = null;
  const clock = roundClock(t);
  const { signal } = clock;
  for await (const ev of t.provider.stream({ ...t.request, ...round, messages }, signal)) {
    clock.heard();
    if (ev.type === 'alive') continue;
    trying = stillTrying(ev, trying);
    if (isNews(ev)) {
      news(t, ev);
      continue;
    }
    switch (ev.type) {
      case 'delta':
        onFirstToken();
        text += ev.text;
        piece(t, ev.text);
        break;
      case 'tool_call':
        calls.push(ev.call);
        break;
      case 'done':
        usage = ev.usage;
        finish = ev.finish;
        reading = ev.reading ?? null;
        ({ replay } = ev);
        ({ requests } = ev);
        break;
      case 'error':
        error = ev.message;
        break;
    }
  }
  clock.stop();
  return { text, calls, usage, finish, error: error === null ? null : gaveUp(error, trying, signal, t), reading, replay, requests: requestsOf(t, requests) };
};

/** A reply that *is* a tool call, in words: `delegate: <brief>` or `remember: <fact>` and nothing else — the
 *  lines the composer's own `delegate:` prefix and `remember …` opener file (`core/router.ts`). A plan-login
 *  path that hosts no tools of ours (`codex-thread`, toolMode `none`) can hand work over or keep a fact no
 *  other way, and since the front's model is the router (fix 2, 2026-09-16) it must be able to: on that path
 *  the model announced "I can't delegate this change because the coding-worker tool isn't available" and the
 *  line was lost (E90); a trailing "…be careful from now on" was answered "noted" and nothing was kept. Read
 *  on every path — a model that has the tool and writes the line instead means the same thing — and run
 *  through the dispatcher like any call, so the room draws it as one and the work goes through the one door
 *  (`tools/delegate.ts`, `memory/keep.ts`). */
/** The words run to the first blank line: a model that adds a sentence after them has not put it in the brief. */
const SPOKEN = /^\s*(delegate|remember):\s*(\S[^\n]*(?:\n[^\n]+)*)/iu;
const spokenCall = (text: string): ToolCall | null => {
  const m = SPOKEN.exec(text);
  const said = m?.[2]?.trim();
  if (m === null || said === undefined) return null;
  const name = (m[1] ?? '').toLowerCase();
  // A spoken brief is one text: its lines are read as lines by the compiler (`core/intent.ts byLines`, row 4).
  return name === 'delegate' ? { id: 'spoken', name, input: { task: said } } : { id: 'spoken', name, input: { text: said, kind: kindOf(said) } };
};

/** The call's answer is the turn's: the ack, said on the bus for a client that draws no tool rows (the relay). */
const spoken = async (t: TurnOptions, call: ToolCall): Promise<string> => {
  const r = await t.dispatcher.call(call.id, call.name, call.input, t.parentRequest);
  const said = r.ok ? String(r.value) : r.error;
  t.bus.emit({ type: 'turn.delta', turnId: t.turnId, text: `\n${said}` });
  return said;
};

const toolResults = async (t: TurnOptions, calls: readonly ToolCall[]): Promise<ChatMessage[]> =>
  Promise.all(
    calls.map(async (call) => {
      const r = await t.dispatcher.call(call.id, call.name, call.input, t.parentRequest);
      return { role: 'tool' as const, callId: call.id, name: call.name, output: r.ok ? JSON.stringify(r.value) : r.error, isError: !r.ok };
    }),
  );

/** The line as the model is sent it: the state in front of it where there is one, and its pictures. */
const lineOf = (t: TurnOptions): ChatMessage => ({ role: 'user', content: t.content ?? t.input, ...(t.images === undefined || t.images.length === 0 ? {} : { images: t.images }) });

/** What a turn had done when it ended early (S55): the calls it ran, whether it had said a word, and how long it ran. */
type SoFar = { readonly ran: readonly string[]; readonly open: readonly string[]; readonly said: boolean; readonly ms: number };
/** The vendor's own word for a turn its session cut (`codex-heard.ts`), and how the chat says it. */
const INTERRUPTED = 'interrupted';
const CUT_BY_SESSION = 'stopped — its session interrupted it';

/** **A cut turn says it was cut, and what it had done** (S55, `word-kept.ts cut`): stopped by the person or a stop
 *  with a reason of its own, or cut by its vendor's session. Any other error is said as it is. */
const cutOr = (t: TurnOptions, reason: unknown, error: string, so: SoFar): string => {
  const stopped = t.signal?.aborted === true ? (typeof reason === 'string' ? reason : STOPPED) : null;
  const why = stopped ?? (error === INTERRUPTED ? CUT_BY_SESSION : null);
  return why === null ? error : cut({ why, ...so });
};

/** A turn that ended on an error, said on the bus. One the person stopped says so: the vendor's "The operation
 *  was aborted." read as a failure (2026-09-23). */
const failed = (t: TurnOptions, error: string, so: SoFar): Result<TurnResult, string> => {
  // A stop with a reason of its own says it; Esc's has none, and is the owner's. A line gone on elsewhere (a folder
  // born mid-turn, `repos.ts`) is `moved`: not a failure, and not drawn as one.
  const reason: unknown = t.signal?.aborted === true ? t.signal.reason : undefined;
  const moved = MOVED.safeParse(reason);
  const message = moved.success ? moved.data.moved : cutOr(t, reason, error, so);
  t.bus.emit({ type: 'turn.error', turnId: t.turnId, message, ...(moved.success ? { moved: true } : {}) });
  return err(message);
};
const MOVED = z.object({ moved: z.string() });

/** What the thread holds now, for the bar's gauge: the last request as its vendor measured it, with the window and
 *  the model it named — else the path's own sum (`Provider.heldTokens`), which reads high. Nothing a vendor did not say. */
const heldOf = (t: TurnOptions, usage: Usage, r: Reading | null): { readonly held?: number; readonly window?: number; readonly model?: string } => {
  if (r === null) return t.held === undefined ? {} : { held: t.held(usage) };
  return { held: r.context, ...(r.window === null ? {} : { window: r.window }), ...(r.model === null ? {} : { model: shortOf(bareModel(r.model)) }) };
};

/** The thread's size alone, for the session's restart (`front-session.ts modelTurn`). */
const sizeOf = (h: { readonly held?: number }): Pick<TurnResult, 'held'> => (h.held === undefined ? {} : { held: h.held });

/** A held answer said once, as `settle` shows it; a streamed one is already said. */
const settled = (t: TurnOptions, text: string): string => {
  if (t.settle === undefined) return text;
  const shown = t.settle(text);
  if (shown !== '') t.bus.emit({ type: 'turn.delta', turnId: t.turnId, text: shown });
  return shown;
};

const policyOf = (t: TurnOptions): Pick<Extract<Stamped, { type: 'turn.done' }>, 'contextPolicy'> => t.kind === 'chat' ? { contextPolicy: { kind: t.held === undefined ? 'window' : 'checkpoint', limit: t.held === undefined ? FRONT.historyTurns : FRONT.threadTokens } } : {};

/** **The word an answer's last sentences give and do not keep, as its path can know it.** Where Briefy runs the rounds
 *  it sees every call, so an answer that ends "let me file the fix now" with no call broke its word (turn t15). Where
 *  the vendor runs its own tools (managed) Briefy sees none of the round's calls, and the vendor's own loop chose
 *  where the turn ends: there "…and I'll file it" is how an answer hands the next move to the owner, which the chat is
 *  asked to end on. Read as a promise, a right answer was sent "your answer ended on … and called no tool", and
 *  answered again in one line that nothing was filed: one more model round, and that line as the turn's result (the
 *  chat exam, 2026-11-29). So on that path only an act said as under way is a word broken: "Now running the tests."
 *  from an answer that is over (S7/S60). */
type Path = Pick<TurnOptions, 'provider'>;
const wordOf = (t: Path, text: string): string | null => (t.provider.toolMode === 'managed' ? narrated(text) : promised(text));
/** The act an answer promised and made no call for. Null where there is none. */
const brokenWord = (t: Path, r: { readonly text: string; readonly calls: readonly ToolCall[] }): string | null => (r.calls.length === 0 ? wordOf(t, r.text) : null);
/** What the answer still owes (S7/S60): the act it ended on promising, else the steps of its plan no round went to. */
const owing = (t: Path, r: Round, plan: Plan | null): { readonly said: string; readonly plan?: Plan } | null => {
  const word = brokenWord(t, r);
  if (word !== null) return { said: word };
  const left = r.calls.length === 0 ? owed(plan) : null;
  return left === null ? null : { said: left.said, plan: left };
};
/** How the turn stands to its word between rounds (S7/S60): held to it since a round last acted, and the steps an
 *  answer said it would take, with those no call has taken yet. */
type Word = { readonly nudged: boolean; readonly plan: Plan | null };
/** A round heard: the first plan an answer says, on a path whose calls come back between rounds — each round's acts seen. */
const heard = (t: TurnOptions, r: Round, w: Word): Word => (w.plan === null && t.provider.toolMode === 'dispatch' ? { ...w, plan: planned(r.text) } : w);
/** A round that acted: the steps of its plan its calls took, and the turn may be held to its word again. */
const acted = (w: Word, calls: readonly ToolCall[]): Word => ({ nudged: false, plan: w.plan === null ? null : taken(w.plan, calls) });
/** …held to with one more round, with a round left that may act: on a path whose tools Briefy runs, or one whose
 *  vendor runs its own (managed: its loop is one round, and it was let end on "Now running the tests.", S7/S60) —
 *  once, until a round acts again. */
const heldTo = (t: TurnOptions, round: number, w: Word): boolean =>
  !w.nudged && round + 1 < FRONT.maxToolRounds && (t.provider.toolMode === 'dispatch' ? t.request.tools.length > 0 : t.provider.toolMode === 'managed');
/** What a chat answer on a path with tools leaves undone as the turn ends: its broken word, else its plan's steps —
 *  unless it was held to them and answered, when what is left is the model's to have said. */
const leftOf = (t: TurnOptions, r: Round, w: Word): string | null => (t.kind === 'chat' && t.provider.toolMode !== 'none' ? (owing(t, r, w.nudged ? null : w.plan)?.said ?? null) : null);
/** What the turn had done when a round failed: its calls, any words its rounds said, and how long it ran. */
/** `open`: the calls still running when the turn ended — said apart, never as run (`word-kept.ts cut`). */
const soFar = (ran: readonly string[], open: readonly string[], started: number, words: readonly string[]): SoFar => {
  const left = [...open];
  const finished = ran.filter((name) => { const at = left.indexOf(name); if (at >= 0) left.splice(at, 1); return at < 0; });
  return { ran: finished, open, said: words.some((s) => s.trim() !== ''), ms: performance.now() - started };
};

/** A round the turn ends on: no calls, a managed path, the last (whose calls never run), or recordings alone. */
const endsOn = async (t: TurnOptions, r: Round, round: number): Promise<boolean> => {
  if (r.calls.length === 0 || t.provider.toolMode !== 'dispatch' || round === FRONT.maxToolRounds) return true;
  if (!r.calls.every((call) => t.dispatcher.recordOnly?.(call.name) === true)) return false;
  // Recording is the model's last action. Dispatch for validation and events, but keep its results out of
  // model history: continuing here would resend the conversation just to acknowledge these extras.
  await Promise.all(r.calls.map((call) => t.dispatcher.call(call.id, call.name, call.input, t.parentRequest)));
  return true;
};

/** How the turn's rounds ended: every call it ran, on any path (`ranOf`), the calls its last round asked for and was
 *  not let run, whether it spent every round, and a step it said it would take and did not (`leftOf`). */
type Ending = { readonly messages: readonly ChatMessage[]; readonly asked: number; readonly ran: readonly string[]; readonly unrun: readonly ToolCall[]; readonly spent: boolean; readonly left: string | null };

/** **Never silence** (S66): a chat answer of no words, its rounds run out or not, or any answer whose last round still
 *  asked for calls, ends on what the turn ran and what is left (`word-kept.ts unfinished`) — streamed after what was
 *  said, or held with it for `settle`. An event's or a task's empty answer stays empty, its rounds spent or not: its
 *  caller says what none means — the news stays drawn (`front-wake.ts spokenAnswer`, `news-said.ts`), and `file-task.ts`
 *  says "the task was not filed"; a note in its place would read as the front's answer and hide them. And a chat answer
 *  that still owes a step it said it would take, held to it already or with no round left, says what is left (S7/S60). */
const told = (t: TurnOptions, said: string, at: Ending): string => {
  if (said.trim() === '' ? t.kind !== 'chat' : at.unrun.length === 0 && at.left === null) return said;
  // The last round's calls were never made, so a promise it wrote is one the turn broke.
  const note = unfinished({ ran: at.ran, unrun: at.unrun.map((c) => c.name), promise: wordOf(t, said) ?? at.left, rounds: at.spent ? FRONT.maxToolRounds : null });
  const added = said.trim() === '' ? note : `\n${note}`;
  piece(t, added);
  return `${said}${added}`;
};

/** The turn's last words as said and kept: never none, settled, a spoken call run, and the history as the next turn is sent it. */
const closing = async (t: TurnOptions, said: string, at: Ending): Promise<{ readonly text: string; readonly messages: ChatMessage[] }> => {
  let text = settled(t, told(t, said, at));
  const call = spokenCall(text);
  if (call !== null) text = `${text}\n${await spoken(t, call)}`;
  // An empty assistant message is invalid for every vendor; a turn that produced none ends at the tool results.
  const all: readonly ChatMessage[] = text === '' ? at.messages : [...at.messages, { role: 'assistant', content: text, toolCalls: [] }];
  // The history keeps the line as typed: a state block is this turn's and would be a stale one in the next.
  // So is a picture: sent once, not with every turn after it. And so is the turn's sealed reasoning: each seal is bound
  // to the line as it was sent, which this just changed — sent again it is refused, so it goes, all of it (dropping
  // every one voids none, the vendor's docs, 2026-10-03), and the next turn is sent each answer's words and calls.
  return { text, messages: all.map((m, i) => (i === at.asked && m.role === 'user' ? { role: 'user', content: t.input } : m.role === 'assistant' ? { role: 'assistant', content: m.content, toolCalls: m.toolCalls } : m)) };
};

/** Every call the turn runs, by name, on any path: the dispatcher says each on the bus — ours between rounds, and a
 *  vendor loop's that runs them itself (managed). `open`: Briefy's own calls that came to nothing — no result yet, or
 *  the stop's own answer (`dispatch.ts CANCELLED`): a call waiting on a card when the turn is stopped ran nothing (the
 *  third walk, 2026-11-28: "Ran: search, list_files, delegate" over a delegate the stop had cut, and the chat then told
 *  the owner the task was already filed). Only Briefy's own, by the ids its dispatcher ran: a CLI's calls end where it
 *  says, a sub-agent's results are never heard here, and its Grep and Read go by Briefy's names for them. */
const cancelled = (output: unknown): boolean => typeof output === 'object' && output !== null && 'error' in output && output.error === CANCELLED;
const ranOf = (t: TurnOptions): { readonly ran: readonly string[]; readonly open: () => readonly string[]; readonly off: () => void } => {
  const ran: string[] = [];
  const open = new Map<string, string>();
  const off = t.bus.subscribe((e) => {
    if (e.type === 'tool.called' && e.turnId === t.turnId) {
      ran.push(e.name);
      if (t.dispatcher.dispatched?.(t.turnId, e.callId) !== false) open.set(e.callId, e.name);
    }
    if (e.type === 'tool.result' && e.turnId === t.turnId && !cancelled(e.output)) open.delete(e.callId);
  });
  return { ran, open: () => [...open.values()], off };
};

/** A turn's `turn.started`, and who sent its line where that is not the person's own composer (front-door E2): one
 *  shape for the model's turns and the ones no model answers. */
export const startedOf = (t: Pick<TurnOptions, 'turnId' | 'kind' | 'input' | 'from'>): Extract<Parameters<EventBus['emit']>[0], { type: 'turn.started' }> => ({ type: 'turn.started', turnId: t.turnId, kind: t.kind, input: t.input, ...(t.from === undefined ? {} : { from: t.from }) });

const turnOf = async (t: TurnOptions, ran: readonly string[], open: () => readonly string[], checked: () => Receipt): Promise<Result<TurnResult, string>> => {
  const started = performance.now();
  let ttftMs: number | null = null;
  const onFirstToken = (): void => {
    ttftMs ??= performance.now() - started;
  };
  t.bus.emit(startedOf(t));
  const asked = t.history.length;
  let messages: ChatMessage[] = [...t.history, lineOf(t)];
  // The model requests the turn made, or null where its path does not say (a vendor loop that reports none).
  let asks: number | null = 0;
  let usage = EMPTY_USAGE;
  let text = '';
  let finish: Finish = 'unknown';
  let reading: Reading | null = null;
  // The last round forbids tool calls (tools stay declared: vendors reject histories with tool blocks otherwise),
  // so a model that keeps calling them still ends with an answer — and one that calls them anyway has none run.
  let word: Word = { nudged: false, plan: null };
  let ending: Pick<Ending, 'unrun' | 'spent' | 'left'> = { unrun: [], spent: false, left: null };
  for (let round = 0; round <= FRONT.maxToolRounds; round += 1) {
    const last = round === FRONT.maxToolRounds;
    roundOpens(t);
    const r = await runRound(t, messages, { tools: t.request.tools, toolChoice: last ? 'none' : 'auto' }, onFirstToken);
    usage = addUsage(usage, r.usage);
    asks = plus(asks, r.requests);
    finish = r.finish;
    reading = r.reading ?? reading;
    if (r.error !== null) return failed(t, r.error, soFar(ran, open(), started, [r.text, ...messages.slice(asked).map((m) => (m.role === 'assistant' ? m.content : ''))]));
    word = heard(t, r, word);
    // Its word kept (`word-kept.ts`): an answer ending on an act it never made, or short of its plan's steps, goes one
    // more round with tools — once, until a round acts again.
    const owes = heldTo(t, round, word) ? owing(t, r, word.plan) : null;
    if (owes !== null) {
      word = { ...word, nudged: true };
      messages = [...messages, { role: 'assistant', content: r.text, toolCalls: [] }, { role: 'user', content: keepWord(owes.said, owes.plan) }];
      continue;
    }
    if (await endsOn(t, r, round)) {
      text = r.text;
      ending = { unrun: last ? r.calls : [], spent: last, left: leftOf(t, r, word) };
      break;
    }
    word = acted(word, r.calls);
    // The round's answer as its vendor returned it, where the path keeps one: its sealed reasoning goes back with the
    // calls, for the rounds of this turn (task row 52).
    messages = [...messages, { role: 'assistant', content: r.text, toolCalls: r.calls, ...(r.replay === undefined ? {} : { replay: r.replay }) }, ...(await toolResults(t, r.calls))];
  }
  ({ text, messages } = await closing(t, text, { messages, asked, ran, ...ending }));
  const totalMs = performance.now() - started;
  const held = heldOf(t, usage, reading);
  t.bus.emit({ type: 'turn.done', turnId: t.turnId, usage, ttftMs, totalMs, ...held, ...policyOf(t), ...requestsField(asks), ...receiptOf(checked(), t.input) });
  return ok({ text, finish, usage, messages, ttftMs, totalMs, ...sizeOf(held) });
};

export const runTurn = async (t: TurnOptions): Promise<Result<TurnResult, string>> => {
  const calls = ranOf(t);
  const checked = receiptWatch(t.bus, t.turnId);
  try {
    return await turnOf(t, calls.ran, calls.open, checked.take);
  } finally {
    calls.off();
    checked.off();
  }
};
