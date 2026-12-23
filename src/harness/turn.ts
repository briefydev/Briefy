// One turn on the hot path (§3): stream first, dispatch tools between rounds, emit every step, never block the first token.
import { toolText } from '../core/tool-text.js';
import { picturesOpened } from '../providers/picture.js';
import type { RequestIdentity } from '../memory/invocation-usage.js';
import { z } from 'zod';
import { FRONT, LATENCY, RAW } from '../core/budgets.js';
import type { EventBus, Stamped, TurnKind } from '../core/events.js';
import { err, ok, type Result } from '../core/result.js';
import { faulted, tryAgain, withCause, type Cause, type Fault } from '../core/fault.js';
import type { ChatMessage, ChatRequest, Finish, Image, Provider, Reading, ReplayBlock, StreamEvent, ToolCall, Usage } from '../providers/types.js';
import { bareModel, CAPPED, shortOf } from '../providers/models.js';
import { untilFirstWord, WAITS_FOR_MODEL, type ModelTurn } from '../providers/model-turns.js';
import { addUsage, EMPTY_USAGE } from '../providers/types.js';
import { CANCELLED, type Dispatcher } from './dispatch.js';
import { turnEnd, type TurnEnd } from '../providers/turn-check.js';
import { receiptOf } from './turn-checked.js';
import { cut, unfinished } from './turn-ending.js';
import { heldByCards, type HeldByCards } from './turn-cards.js';
import { fuller, shownLess } from '../workers/mask.js';

/** What a turn the person stopped (Esc, or the next line taking over) ends as. */
export const STOPPED = 'stopped — you interrupted it';
/** What a turn ends as when Briefy itself stops or restarts under it (`front.ts close`): a stop, with what it had done,
 *  never the provider's own words for a closed session. */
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
  /** Pictures the line dropped in (`front-images.ts`), on this turn's message. */
  readonly images?: readonly Image[];
  readonly provider: Provider;
  readonly request: Omit<ChatRequest, 'messages'>;
  readonly history: readonly ChatMessage[];
  readonly dispatcher: Dispatcher;
  readonly bus: EventBus;
  /** The user's interrupt (Esc): aborts the round in flight; the partial reply stays. */
  readonly signal?: AbortSignal;
  /** The lines said to this turn while it runs, each handed over once: taken between rounds, where Briefy runs the tools. */
  readonly inbox?: () => readonly string[];
  /** …and what landed on the work it handed out, as the model reads it. */
  readonly landed?: () => readonly string[];
  /** How many of the thread's oldest tool outputs it no longer sends: the thread's own count, raised here once it is full. */
  readonly hidden?: { count: number };
  /** Told what a turn that ended early did, as the next turn is to be sent it (`keepCut`). */
  readonly cut?: (messages: readonly ChatMessage[]) => void;
  /** What the thread holds after this turn, where the path keeps one (`Provider.heldTokens`): `turn.done` carries it. */
  readonly held?: (u: Usage) => number;
  /** The folder whose declared checks the turn's end runs on code it changed (`providers/turn-check.ts`), and which say
   *  which shell line was a test run, for the receipt (`turn-checked.ts`). */
  readonly cwd?: string;
  /** The conversation's turn on the model (`model-turns.ts`), held past this turn for its restart account: waited for here. */
  readonly turn?: ModelTurn;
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
  /** The size at which its thread restarts, by the window its model said (`threadLimit`). */
  readonly limit?: number;
};

type Round = { readonly text: string; readonly calls: readonly ToolCall[]; readonly usage: Usage; readonly finish: Finish; readonly error: string | null; /** The error's fault, while the error is its maker's words. */ readonly fault?: Fault | undefined; /** What ended it, where its vendor said so as data. */ readonly cause?: Cause | undefined; readonly dropped?: boolean; readonly reading: Reading | null; readonly replay: readonly ReplayBlock[] | undefined; readonly requests: number | null };

/** The clock is per round, not per turn: a permission card answered slowly must not abort the next round. */
const clockMs = (t: TurnOptions): number => (t.provider.toolMode === 'managed' ? LATENCY.managedRoundTimeoutMs : LATENCY.turnTimeoutMs);
type Clock = { readonly signal: AbortSignal; readonly heard: () => void; readonly stop: () => void };
/** **A round's clock is a silence**: each event starts it again, so a managed round (the vendor's whole tool loop) or a
 *  long answer still coming is never cut, while a card nobody answers or a loop that says nothing still ends at the limit. */
const roundClock = (t: TurnOptions): Clock => {
  const own = new AbortController();
  // Unref'd as `AbortSignal.timeout`'s is: a pending clock never keeps a process alive.
  const arm = (): ReturnType<typeof setTimeout> => setTimeout(() => { own.abort(new DOMException('The operation timed out.', 'TimeoutError')); }, clockMs(t)).unref();
  let timer = arm();
  const stop = (): void => { clearTimeout(timer); };
  const heard = (): void => { stop(); timer = arm(); };
  return { signal: t.signal ? AbortSignal.any([own.signal, t.signal]) : own.signal, heard, stop };
};

const MINUTE_MS = 60_000;
/** What the vendor is still trying against after this event: a retry's reason, until it says anything else. */
const stillTrying = (ev: StreamEvent, trying: string | null): string | null => (ev.type === 'retry' ? ev.reason : ev.type === 'error' ? trying : null);

/** A round our clock ended while the vendor was still trying says what it was trying against, not "aborted". */
const gaveUp = (error: string, trying: string | null, clock: AbortSignal, t: TurnOptions): string =>
  trying === null || !clock.aborted || t.signal?.aborted === true ? error : `${trying} — gave up after ${String(Math.round(clockMs(t) / MINUTE_MS))} min`;

/** A round's words after an earlier round's start a paragraph of their own; each round's text stays as its vendor said it. */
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
  t.bus.emit({ type: 'turn.delta', turnId: t.turnId, text: spaced(t, text) });
};

/** What the bus says of a round beside its words, as it comes: the vendor trying again, what the model says it is doing,
 *  its thinking, the call it is writing, and output Briefy does not model. */
type News = Extract<StreamEvent, { type: 'retry' | 'doing' | 'steered' | 'thinking' | 'calling' | 'unmodeled' }>;
const NEWS: ReadonlySet<StreamEvent['type']> = new Set(['retry', 'doing', 'steered', 'thinking', 'calling', 'unmodeled']);
const isNews = (ev: StreamEvent): ev is News => NEWS.has(ev.type);
const news = (t: TurnOptions, ev: News): void => {
  if (ev.type === 'retry') t.bus.emit({ type: 'turn.retry', turnId: t.turnId, attempt: ev.attempt, of: ev.of, inMs: ev.inMs, reason: ev.reason });
  else if (ev.type === 'doing') t.bus.emit({ type: 'turn.doing', turnId: t.turnId, text: ev.text });
  else if (ev.type === 'thinking') t.bus.emit({ type: 'turn.thinking', turnId: t.turnId, tokens: ev.tokens, ended: ev.ended });
  else if (ev.type === 'calling') t.bus.emit({ type: 'turn.calling', turnId: t.turnId, callId: ev.id, name: ev.name, input: ev.input, lines: ev.lines });
  else if (ev.type === 'unmodeled') t.bus.emit({ type: 'turn.unmodeled', turnId: t.turnId, kind: ev.kind, text: ev.text });
  else t.bus.emit({ type: 'turn.steered', turnId: t.turnId, input: ev.text });
};

/** **A round's model requests**: as its vendor's loop counted them, else one where Briefy runs the loop, else unknown. */
const requestsOf = (t: TurnOptions, said: number | undefined): number | null => said ?? (t.provider.toolMode === 'dispatch' ? 1 : null);
const plus = (a: number | null, b: number | null): number | null => (a === null || b === null ? null : a + b);
const requestsField = (n: number | null): { readonly requests?: number } => (n === null ? {} : { requests: n });

const lightened = (t: TurnOptions, messages: readonly ChatMessage[]): Pick<ChatRequest, 'messages' | 'clearOutputs'> => shownLess(t.provider, messages, t.hidden?.count ?? 0);
const runRound = async (t: TurnOptions, messages: readonly ChatMessage[], round: Pick<ChatRequest, 'tools' | 'toolChoice'>, onFirstToken: () => void): Promise<Round> => {
  let text = '';
  const calls: ToolCall[] = [];
  let usage = EMPTY_USAGE;
  let finish: Finish = 'unknown';
  let error: string | null = null, fault: Fault | undefined, cause: Cause | undefined, dropped = false;
  let reading: Reading | null = null;
  let replay: readonly ReplayBlock[] | undefined;
  let requests: number | undefined;
  // The reason of a retry nothing has answered yet: whatever the vendor says next settles it.
  let trying: string | null = null;
  const clock = roundClock(t), { signal } = clock;
  for await (const ev of t.provider.stream({ ...t.request, ...round, ...lightened(t, messages) }, signal)) {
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
        ({ replay, requests } = ev);
        break;
      case 'error':
        ({ message: error, fault, cause } = ev);
        dropped = ev.dropped === true;
        break;
    }
  }
  clock.stop();
  return { text, calls, usage, finish, ...roundError(error, fault, (e) => gaveUp(e, trying, signal, t)), ...withCause(cause), dropped, reading, replay, requests: requestsOf(t, requests) };
};
/** A round whose connection dropped before it said a word is sent once more, the reason shown; its calls had not run.
 *  Dropped again, it says so in plain words. Each round has its one resend. */
const DROPPED_TWICE = tryAgain('The connection to the model dropped', 'Briefy sent the request once more, and it dropped again.');
const droppedBare = (t: TurnOptions, r: Round): r is Round & { readonly error: string } => r.dropped === true && r.error !== null && t.signal?.aborted !== true && r.text.trim() === '';
/** A reply the connection cut after it had begun cannot be picked up where it stopped, and sending it again would say
 *  its first words twice: it is said plainly, with the resend as the person's step. */
const CUT_SHORT = tryAgain('The reply was cut off', 'The connection to the model dropped after the answer had begun.');
const cutShort = (t: TurnOptions, r: Round): Round => (r.dropped === true && r.error !== null && t.signal?.aborted !== true ? { ...r, fault: CUT_SHORT } : r);
const steadyRound = async (t: TurnOptions, messages: readonly ChatMessage[], round: Pick<ChatRequest, 'tools' | 'toolChoice'>, onFirstToken: () => void): Promise<Round> => {
  const r = await runRound(t, messages, round, onFirstToken);
  if (!droppedBare(t, r)) return cutShort(t, r);
  t.bus.emit({ type: 'turn.retry', turnId: t.turnId, attempt: 1, of: 1, inMs: 0, reason: r.error });
  const again = await runRound(t, messages, round, onFirstToken);
  return droppedBare(t, again) ? { ...again, fault: DROPPED_TWICE } : cutShort(t, again);
};
/** The round's error as the turn says it, with its maker's fault only while the words are still the maker's. */
const roundError = (error: string | null, fault: Fault | undefined, say: (error: string) => string): Pick<Round, 'error' | 'fault'> => { const said = error === null ? null : say(error); return said === error ? { error, fault } : { error: said }; };

const toolResults = async (cards: HeldByCards, calls: readonly ToolCall[], before: readonly ChatMessage[]): Promise<ChatMessage[]> => {
  const answers = await Promise.all(calls.map(async (call) => ({ call, r: await cards.call(call) })));
  const said = answers.map(({ call, r }): ChatMessage => ({ role: 'tool', callId: call.id, name: call.name, output: r.ok ? toolText(r.value) : r.error, isError: !r.ok }));
  return [...said, ...(await picturesOpened(answers.map(({ r }) => (r.ok ? r.value : null)), before))];
};

/** The line as the model is sent it: the state in front of it where there is one, and its pictures. */
const lineOf = (t: TurnOptions): ChatMessage => ({ role: 'user', content: t.content ?? t.input, ...(t.images === undefined || t.images.length === 0 ? {} : { images: t.images }) });

/** What a turn had done when it ended early (S55): the calls it ran, whether it had said a word, and how long it ran. */
type SoFar = { readonly ran: readonly string[]; readonly open: readonly string[]; readonly said: boolean; readonly ms: number };
/** The vendor's own word for a turn its session cut (`codex-heard.ts`), and how the chat says it. */
const INTERRUPTED = 'interrupted';
const CUT_BY_SESSION = 'stopped — its session interrupted it';

/** **A cut turn says it was cut, and what it had done** (S55, `turn-ending.ts cut`): stopped by the person or a stop
 *  with a reason of its own, or cut by its vendor's session. Any other error is said as it is. */
const cutOr = (t: TurnOptions, reason: unknown, error: string, so: SoFar): string => {
  const stopped = t.signal?.aborted === true ? (typeof reason === 'string' ? reason : STOPPED) : null;
  const why = stopped ?? (error === INTERRUPTED ? CUT_BY_SESSION : null);
  return why === null ? error : cut({ why, ...so });
};

/** The messages as the next turn is sent them: exactly as this one sent them, so the cache holds; a path that writes its
 *  history into one prompt keeps the line as typed. */
const asKept = (t: TurnOptions, all: readonly ChatMessage[], asked: number): ChatMessage[] => t.provider.toolMode === 'dispatch' ? [...all] :
  all.map((m, i): ChatMessage => (i === asked && m.role === 'user' ? { role: 'user', content: t.input } : m.role === 'assistant' ? { role: 'assistant', content: m.content, toolCalls: m.toolCalls } : m));
/** Asked once of a chat answer that came back with no words (the owner, 2026-12-13: sixteen reads, then nothing). */
const NO_WORDS: ChatMessage = { role: 'user', content: 'Your last reply had no words, so the user sees no answer. Give the answer now, from what you found, or go on with the work.' };
/** Asked once a turn of an answer that stopped at its output cap (`models.ts roundRoom`), the stop said where the answer is. */
const GO_ON: ChatMessage = { role: 'user', content: CAPPED.told };
const goesOn = (t: TurnOptions, r: Round, messages: readonly ChatMessage[]): readonly ChatMessage[] => {
  if (r.finish !== 'length') return [];
  t.bus.emit({ type: 'turn.unmodeled', turnId: t.turnId, kind: 'output cap', text: CAPPED.said(t.provider.outputCap?.({ ...t.request, messages }) ?? t.request.maxOutputTokens) });
  return messages.slice(t.history.length).includes(GO_ON) ? [] : [GO_ON];
};
/** Where a round that failed stood: what it was sent, what the vendor had taken before it, and the words it got out. */
type Cut = { readonly messages: readonly ChatMessage[]; readonly taken: readonly ChatMessage[]; readonly asked: number; readonly text: string };
/** **A turn cut short is still part of the conversation**: its line, its calls and what they found stay for the next
 *  line, then how it ended, so a call that filed work is not made again. After an error the rest is what the vendor had
 *  taken, or the line as typed where it took nothing; a picture it never took goes either way: it may refuse it. */
const keepCut = (t: TurnOptions, at: Cut, why: string): void => {
  const from = Math.max(at.taken.length, at.asked + 1);
  const since = at.messages.slice(from).filter((m) => m.role !== 'user' || (m.images === undefined && m.pdf === undefined));
  const took = at.taken.length > at.asked ? at.taken : [...at.taken, { role: 'user' as const, content: t.input }];
  const sent = t.signal?.aborted === true ? [...at.messages.slice(0, from), ...since] : [...took, ...since.filter((m) => m.role !== 'assistant' || m.toolCalls.length > 0)];
  if (sent.length > at.asked) t.cut?.(asKept(t, [...sent, { role: 'assistant', content: `${at.text}\n\n(${why})`.trim(), toolCalls: [] }], at.asked));
};

/** A turn that ended on an error, said on the bus. One the person stopped says so: the vendor's "The operation
 *  was aborted." read as a failure (2026-09-23). */
const failed = (t: TurnOptions, { error, fault, cause }: { readonly error: string; readonly fault?: Fault | undefined; readonly cause?: Cause | undefined }, so: SoFar, at: Cut): Result<TurnResult, string> => {
  // A stop with a reason of its own says it; Esc's has none, and is the owner's. A line gone on elsewhere (a folder
  // born mid-turn, `repos.ts`) is `moved`: not a failure, and not drawn as one.
  const reason: unknown = t.signal?.aborted === true ? t.signal.reason : undefined;
  const moved = MOVED.safeParse(reason);
  const message = moved.success ? moved.data.moved : cutOr(t, reason, error, so);
  if (!moved.success) keepCut(t, at, message);
  t.bus.emit({ type: 'turn.error', turnId: t.turnId, message, ...(moved.success ? { moved: true } : message === error && fault !== undefined ? { fault } : {}) });
  return message === error ? faulted(message, { fault, cause }) : err(message);
};
const MOVED = z.object({ moved: z.string() });

/** What the turn asked to run on; `default` is a CLI's own choice, which names no model. */
const askedOf = (model: string): { readonly asked?: string } => (model === 'default' ? {} : { asked: shortOf(bareModel(model)) });
/** What the thread holds now, for the bar's gauge: the last request as its vendor measured it, with the window and
 *  the model it named, or the one asked for where it named none — else the path's own sum (`Provider.heldTokens`), which reads high. */
const heldOf = (t: TurnOptions, usage: Usage, r: Reading | null): { readonly held?: number; readonly window?: number; readonly model?: string; readonly asked?: string } => {
  const model = r?.model ?? null, named = model === null ? askedOf(r?.asked ?? t.request.model) : { model: shortOf(bareModel(model)) };
  if (r === null) return { ...named, ...(t.held === undefined ? {} : { held: t.held(usage) }) };
  return { held: r.context, ...(r.window === null ? {} : { window: r.window }), ...named };
};

/** Where a thread restarts: at a share of its model's own window, and at the old fixed size where nothing says one. */
const threadLimit = (window: number | undefined): number => window === undefined ? FRONT.threadTokens : Math.round(window * FRONT.threadShare);
/** The thread's size and where it restarts, for the session (`front-session.ts modelTurn`). */
const sizeOf = (h: { readonly held?: number; readonly window?: number }): Pick<TurnResult, 'held' | 'limit'> => (h.held === undefined ? {} : { held: h.held, limit: threadLimit(h.window) });

const policyOf = (t: TurnOptions, window: number | undefined): Pick<Extract<Stamped, { type: 'turn.done' }>, 'contextPolicy'> => t.kind === 'chat' ? { contextPolicy: { kind: 'checkpoint', limit: threadLimit(window) } } : {};

/** `open`: the calls still running when the turn ended — said apart, never as run (`turn-ending.ts cut`). */
const soFar = (ran: readonly string[], open: readonly string[], started: number, words: readonly string[]): SoFar => {
  const left = [...open];
  const finished = ran.filter((name) => { const at = left.indexOf(name); if (at >= 0) left.splice(at, 1); return at < 0; });
  return { ran: finished, open, said: words.some((s) => s.trim() !== ''), ms: performance.now() - started };
};

/** A round the turn ends on: one with no calls, or a managed path's, whose vendor ran its own loop. No count of rounds
 *  ends a turn, as none ends a plain agent's. */
const endsOn = (t: TurnOptions, r: Round): boolean => r.calls.length === 0 || t.provider.toolMode !== 'dispatch';

/** How the turn's rounds ended: every call it ran, on any path (`ranOf`). */
type Ending = { readonly messages: readonly ChatMessage[]; readonly asked: number; readonly ran: readonly string[]; /** The last answer as its vendor returned it. */ readonly replay?: readonly ReplayBlock[] | undefined };

/** **Never silence**: a chat answer of no words ends on what the turn ran and that the answer is left (`turn-ending.ts
 *  unfinished`), streamed. An event's or a task's empty answer stays empty: its caller says what none means (`news-said.ts`,
 *  `file-task.ts`), and a note in its place would read as the front's answer. An answer with words stands as written. */
const told = (t: TurnOptions, said: string, at: Ending): string => {
  if (said.trim() !== '' || t.kind !== 'chat') return said;
  const note = unfinished(at.ran);
  piece(t, note);
  return `${said}${note}`;
};

/** The turn's last words as said and kept: never none, and the history as the next turn is sent it. A reply's
 *  words are never run as a tool: a call is made only by a real tool call. */
const closing = (t: TurnOptions, said: string, at: Ending): { readonly text: string; readonly messages: ChatMessage[] } => {
  const text = told(t, said, at);
  // An empty assistant message is invalid for every vendor; a turn that produced none ends at the tool results.
  const all: readonly ChatMessage[] = text === '' ? at.messages : [...at.messages, { role: 'assistant', content: text, toolCalls: [], ...(at.replay === undefined || text !== said ? {} : { replay: at.replay }) }];
  return { text, messages: asKept(t, all, at.asked) };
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

/** **What was said to the turn since its last round**, each line part of it from here (`turn.steered`): the work goes on
 *  with the line in front of it, never stopped for it (the owner, 2026-12-13). A turn being stopped takes none: the line
 *  waits for the next. */
const saidSince = (t: TurnOptions): readonly ChatMessage[] => (t.signal?.aborted === true ? [] : t.inbox?.() ?? []).map((content) => {
  t.bus.emit({ type: 'turn.steered', turnId: t.turnId, input: content });
  return { role: 'user', content };
});
/** **What the model hears between two rounds**: what a card it left behind came to, what landed, and what was said. */
const heardSince = (t: TurnOptions, cards: HeldByCards): readonly ChatMessage[] =>
  t.provider.toolMode !== 'dispatch' ? [] : [...[...cards.since(), ...(t.landed?.() ?? [])].map((content) => ({ role: 'user' as const, content })), ...saidSince(t)];
/** The turn going on past an answer, what it said and then what it is told; null where it is told nothing. */
const goingOn = (r: Round, messages: readonly ChatMessage[], lines: readonly ChatMessage[]): ChatMessage[] | null => lines.length === 0 ? null : [...messages, ...(r.text.trim() === '' ? [] : [{ role: 'assistant' as const, content: r.text, toolCalls: [] }]), ...lines];
/** The messages of the round after one that made no call, or null where the turn ends there. A call still waiting on its
 *  card is waited for here, where nothing else is left to do. */
const another = async (t: TurnOptions, r: Round, messages: readonly ChatMessage[], cards: HeldByCards): Promise<ChatMessage[] | null> => {
  if (t.provider.toolMode !== 'dispatch') return null;
  await cards.next();
  const lines = [...cards.since().map((content) => ({ role: 'user' as const, content })), ...saidSince(t), ...goesOn(t, r, messages)];
  return goingOn(r, messages, lines) ?? (r.text.trim() === '' && t.kind === 'chat' && !messages.slice(t.history.length).includes(NO_WORDS) ? [...messages, NO_WORDS] : null);
};

/** **A thread that is full lets go of its oldest tool outputs while its answer runs** (2026-12-16): its size was read only
 *  once the answer ended, so a long one only ever grew. */
const lighten = (t: TurnOptions, r: Reading | null, messages: readonly ChatMessage[]): void => {
  if (t.hidden !== undefined && r !== null && r.context >= threadLimit(r.window ?? undefined)) t.hidden.count = fuller(messages, RAW.keepOutputs, t.hidden.count);
};
/** Why the turn ends at this round, or null. A key's stream that is stopped just ends, with no error and no finish of its
 *  own: half an answer was then kept as a whole one. */
const brokeOff = (t: TurnOptions, r: Round): string | null => r.error ?? (t.signal?.aborted === true && r.calls.length === 0 && (r.finish === 'unknown' || r.text.trim() === '') ? STOPPED : null);
const turnOf = async (t: TurnOptions, ran: readonly string[], open: () => readonly string[], end: TurnEnd): Promise<Result<TurnResult, string>> => {
  const started = performance.now();
  let ttftMs: number | null = null;
  const onFirstToken = (): void => { ttftMs ??= performance.now() - started; };
  const asked = t.history.length;
  let messages: ChatMessage[] = [...t.history, lineOf(t)];
  // The model requests the turn made, or null where its path does not say (a vendor loop that reports none).
  let asks: number | null = 0;
  let usage = EMPTY_USAGE;
  let text = '';
  let finish: Finish = 'unknown';
  let reading: Reading | null = null;
  let replay: Round['replay'];
  let taken: readonly ChatMessage[] = t.history;
  const cards = heldByCards(t);
  for (;;) {
    roundOpens(t);
    const r = await steadyRound(t, messages, { tools: t.request.tools, toolChoice: 'auto' }, onFirstToken);
    usage = addUsage(usage, r.usage);
    asks = plus(asks, r.requests);
    finish = r.finish;
    reading = r.reading ?? reading;
    const broke = brokeOff(t, r);
    if (broke !== null) return failed(t, { error: broke, fault: r.fault, cause: r.cause }, soFar(ran, open(), started, [r.text, ...messages.slice(asked).map((m) => (m.role === 'assistant' ? m.content : ''))]), { messages, taken, asked, text: r.text });
    taken = messages;
    if (endsOn(t, r)) {
      const next = (await another(t, r, messages, cards)) ?? goingOn(r, messages, await end.due(t.signal));
      if (next !== null) { messages = next; continue; }
      ({ text, replay } = r);
      break;
    }
    // The round's answer as its vendor returned it: its sealed reasoning goes back with the calls.
    messages = [...messages, { role: 'assistant', content: r.text, toolCalls: r.calls, ...(r.replay === undefined ? {} : { replay: r.replay }) }, ...(await toolResults(cards, r.calls, messages)), ...heardSince(t, cards)];
    lighten(t, r.reading, messages);
  }
  ({ text, messages } = closing(t, text, { messages, asked, ran, replay }));
  const totalMs = performance.now() - started;
  const held = heldOf(t, usage, reading);
  t.bus.emit({ type: 'turn.done', turnId: t.turnId, usage, ttftMs, totalMs, ...held, ...policyOf(t, held.window), ...requestsField(asks), ...receiptOf(end.take()) });
  return ok({ text, finish, usage, messages, ttftMs, totalMs, ...sizeOf(held) });
};

export const runTurn = async (t: TurnOptions): Promise<Result<TurnResult, string>> => {
  const calls = ranOf(t);
  const end = turnEnd(t);
  try {
    t.bus.emit(startedOf(t));
    if (t.turn?.busy === true) t.bus.emit({ type: 'turn.doing', turnId: t.turnId, text: `${t.request.model}: ${WAITS_FOR_MODEL}` });
    await t.turn?.taken;
    const wait = await untilFirstWord(t.provider, t.request.model);
    if (wait !== null) t.bus.emit({ type: 'turn.doing', turnId: t.turnId, text: `${t.request.model}: ${wait}` });
    return await turnOf(t, calls.ran, calls.open, end);
  } finally { calls.off(); end.off(); }
};
