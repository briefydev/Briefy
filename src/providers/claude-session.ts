// A Claude plan login as a front: one long-lived Agent SDK session fed by streaming input.
// The prefix is the session's system prompt, so it is fixed at creation (R1: byte-identical anyway).
// Tools are hosted for the CLI as an in-process MCP server that calls back into our dispatcher (managed mode).
import { randomUUID } from 'node:crypto';
import { beside, shownIn, toolText } from '../core/tool-text.js';
import { emptyCliSession } from '../workers/cli-temp.js';
import { onDiskSoFar } from '../workers/jail-paths.js';
import type { Options, SDKMessage, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { withAbort } from '../core/abort.js';
import { channel, type Channel } from '../core/channel.js';
import { tryCatch } from '../core/result.js';
import { SESSION_ENDED } from '../core/fault.js';
import { claudeExecutable } from './cli-bins.js';
import { billedEnd, claudeBill, type Bill } from './claude-billed.js'; import { writtenAs } from './claude-calls.js';
import type { Harness } from './claude-own.js';
import type { ClaudeQuery } from './claude-protocol.js';
import { sdkClaudeQuery } from './claude-sdk.js';
import { repliedIn } from './claude-reply.js';
import { begunIn, moreToCome, overAt, steeredIn, steersInto, type Steered } from './claude-steered.js';
import { spokenWords } from './claude-unasked.js';
import { writingStep, type Writing } from './calling.js';
import { userBlocks } from './anthropic-messages.js';
import { causedBy, claudeCause, claudeHeard, type ClaudeHeard } from './cause.js';
import { claudeRetry } from './retry.js';
import { failedEvent } from './stream.js';
import { planHeard, planLimitOf, planWindowsOf } from './plan-limits.js';
import { plainIn, working } from './claude-plain.js';
import { answeredBy, askedCompact, lastOf, type Answered, type Last } from './claude-compacted.js';
import { turnUse } from './claude-used.js';
import { toolMeta } from './mcp-rpc.js';
import { failedUsage, fixedToolsRefusal, lastUserContent, lastUserImages, tokensIn, type ModelTotals, type ChatRequest, type Dispatch, type Effort, type ManagedTool, type OpenedOn, type Provider, type StreamEvent } from './types.js';

export type SessionOptions = {
  readonly model: string;
  readonly prefix: string;
  readonly cwd: string;
  readonly effort: Effort;
  readonly tools: readonly ManagedTool[];
  readonly dispatch: Dispatch;
  /** What the CLI is told beside the daemon's own environment (`workers/claude-home.ts cacheLife`, task row 52). The
   *  SDK takes `env` as the whole of the CLI's environment, not an addition, so the daemon's is laid under it. */
  readonly env?: Readonly<Record<string, string>>;
  /** The chat's own session (task row 95): it thinks as the CLI does by default — adaptive, where the model has it —
   *  at the level `tune` sets from the dial before each turn, whatever `effort` says. */
  readonly thinks?: true;
  /** **The CLI's whole harness** (task row 99, `claude-own.ts`): its own prompt with this one's appended, its own tools
   *  behind Briefy's dial, the developer's settings. Absent: none of it — an aside's session, which holds nothing. */
  readonly harness?: Harness;
  /** The chat's own conversation, which the CLI saves as it does its own. Absent: nothing is saved. */
  readonly on?: OpenedOn; /** What the chat was told of who pays, shared by its sessions. */ readonly told?: Set<string>; /** A tool call stays open for as long as the whole conversation takes (`drive/talk.ts`). */ readonly waits?: true;
};

const DRAIN_MS = 10_000;
/** How long after a turn's end the CLI's own guess at your next line is waited for (task row 96): it is made after
 *  the result, from the same cached chat — 5 to 8 s on Haiku 4.5, measured here on 2026-10-08. */
const SUGGEST_MS = 30_000;
const MCP_NAME = 'briefy';

const ALIVE: StreamEvent = { type: 'alive' };

/** The chat's session: nothing said, so the CLI's own default — measured 2026-10-08: Opus 5 told "thinking off" cut
 *  a one-line answer short in 82 tokens and with its default thought and answered in full; Sonnet 5.5 thought either
 *  way. Any other: 'none'/'minimal' → thinking off (the fastest path), anything else → adaptive thinking at that
 *  effort. Its text is never asked for: with `display: 'summarized'` the summary came whole just before the answer,
 *  and the answer ~1.4 s later on the turns that thought (measured 2026-10-07, Sonnet 5, 20 turns a side). */
const reasoning = ({ effort, thinks }: Pick<SessionOptions, 'effort' | 'thinks'>): Pick<Options, 'thinking' | 'effort'> => {
  if (thinks === true) return {};
  return effort === 'none' || effort === 'minimal' ? { thinking: { type: 'disabled' } } : { thinking: { type: 'adaptive' }, effort };
};

const mcpTools = (opts: SessionOptions, { createSdkMcpServer, tool }: typeof import('@anthropic-ai/claude-agent-sdk')): Pick<Options, 'mcpServers' | 'allowedTools'> => {
  const hosted = opts.harness === undefined ? opts.tools : opts.tools.filter((t) => opts.harness?.hosts(t.name) === true);
  if (hosted.length === 0) return {};
  const server = createSdkMcpServer({
    name: MCP_NAME,
    // Declared here, not through the SDK's own options: they know the first of the two facts alone.
    tools: hosted.map((t) => Object.assign(tool(t.name, t.description, t.shape, async (args) => {
      const r = await opts.dispatch(t.name, args);
      return { content: [...[r.ok ? toolText(r.value) : r.error, ...beside(r)].map((text) => ({ type: 'text' as const, text })), ...shownIn(r)], isError: !r.ok };
    }), toolMeta(t))),
  });
  // In the whole harness they reach its permission callback, which lets them through (`claude-own.ts`): allowed by name
  // as well, the SDK warns on every session that the callback is shadowed for them.
  return { mcpServers: { [MCP_NAME]: server }, ...(opts.harness === undefined ? { allowedTools: hosted.map((t) => `mcp__${MCP_NAME}__${t.name}`) } : {}) };
};

/** The last request the front itself made: its context and the model that served it (`Reading`). */
/** The thinking block open now, by its place in the message, and the CLI's estimate of it so far. */
export type Thought = { readonly index: number; readonly tokens: number };
type Seen = { readonly heard: ClaudeHeard; readonly sawDelta: boolean; readonly last: Last | null; readonly thought: Thought | null; /** The call the model is writing (task row 100). */ readonly writing: Writing | null; /** A text block opened after words were said: its first word starts a paragraph. */ readonly apart?: boolean };

/** **A text block opened after words were already said** — the model's answer after a call, in the next message — is a
 *  paragraph of its own: each block's words ran straight on from the last (the first-time walk, 2026-11-28: "…and I will
 *  file it.I cannot: …"). A sub-agent's blocks are its own. */
const opensText = (m: SDKMessage): boolean =>
  m.type === 'stream_event' && m.parent_tool_use_id === null && m.event.type === 'content_block_start' && m.event.content_block.type === 'text';
const spaced = (seen: Seen, out: StreamEvent): StreamEvent =>
  out.type === 'delta' && seen.apart === true && out.text !== '' && !/^\s/u.test(out.text) ? { ...out, text: `\n\n${out.text}` } : out;
/** What is seen after this message's words: said, and apart only until a word is. */
const saidAfter = (seen: Seen, out: StreamEvent): Seen => (out.type === 'delta' ? { ...seen, sawDelta: true, apart: seen.apart === true && out.text === '' } : seen);

/** The model's real window as the CLI reports it (R23): 1M on current models, not a static 200k. Null where it says none. */
export const windowOf = (m: { readonly modelUsage: Readonly<Record<string, { readonly contextWindow: number }>> }, model: string): number | null => {
  const exact = m.modelUsage[model]?.contextWindow;
  const windows = Object.values(m.modelUsage);
  const window = exact ?? (windows.length === 1 ? windows[0]?.contextWindow : undefined);
  return window !== undefined && window > 0 ? window : null;
};

const fromResult = (m: Extract<SDKMessage, { type: 'result' }>, { last, heard }: Pick<Seen, 'last' | 'heard'>, t: Answered, totals?: ModelTotals): StreamEvent => {
  const { used, alone } = turnUse(m, last?.model, t, totals);
  if (m.subtype !== 'success') return { ...failedEvent(`${m.subtype}: ${m.errors.join('; ')}`), ...causedBy(claudeCause(heard, null)), usageObservation: failedUsage(used.usage, used.others) };
  if (m.is_error) return { ...failedEvent(m.result, { status: m.api_error_status }), ...causedBy(claudeCause(heard, m.api_error_status)), usageObservation: failedUsage(used.usage, used.others) };
  return {
    type: 'done',
    finish: m.stop_reason === 'max_tokens' ? 'length' : 'stop',
    providerTtftMs: m.ttft_ms ?? null,
    ...used, ...alone,
    ...(last === null ? {} : { reading: { context: last.context, window: windowOf(m, last.model), model: last.model } }),
  };
};

/** The text piece inside a partial-message event, if this event carries one. */
export const textDelta = (m: SDKMessage): string | null =>
  m.type === 'stream_event' && m.event.type === 'content_block_delta' && m.event.delta.type === 'text_delta' ? m.event.delta.text : null;

/** **The model thinking** (task row 98): its thinking block opening, the CLI's running estimate of it — the SDK's
 *  `thinking_tokens`, "approximate progress for spinners", 50 to 350 a second or so apart on Opus 5.5 (measured
 *  2026-10-08) — and the block closing. Its words never come: the thinking display on this path is `omitted`, and the
 *  one-line `highlights` were accepted and sent nothing (2026-10-08): the API keeps them for hosted sessions. A
 *  sub-agent's thought is its own. Null when this message says nothing of a thought. A worker's is read here too
 *  (`claude-stream.ts`). */
type Thinks = { readonly thought: Thought | null; readonly out: StreamEvent } | null;
export const thoughtOf = (m: SDKMessage, open: Thought | null): Thinks => {
  if (m.type === 'system' && m.subtype === 'thinking_tokens') return open === null ? null : { thought: { ...open, tokens: m.estimated_tokens }, out: { type: 'thinking', tokens: m.estimated_tokens, ended: false } };
  return m.type === 'stream_event' && m.parent_tool_use_id === null ? blockOf(m.event, open) : null;
};

/** A thinking block opening, or the open one closing. */
const blockOf = (e: Extract<SDKMessage, { type: 'stream_event' }>['event'], open: Thought | null): Thinks => {
  if (e.type === 'content_block_start' && (e.content_block.type === 'thinking' || e.content_block.type === 'redacted_thinking')) return { thought: { index: e.index, tokens: 0 }, out: { type: 'thinking', tokens: 0, ended: false } };
  return e.type === 'content_block_stop' && open !== null && e.index === open.index ? { thought: null, out: { type: 'thinking', tokens: open.tokens, ended: true } } : null;
};

/** What a message says of the turn beside its words: a thought opening, counting or closing (task row 98), and the call
 *  the model is writing (task row 100). A sub-agent's are its own. */
const newsIn = (m: SDKMessage, seen: Seen, cwd: string): { readonly seen: Seen; readonly out: readonly StreamEvent[] } => {
  const thought = thoughtOf(m, seen.thought);
  const call = m.type === 'stream_event' && m.parent_tool_use_id === null ? writingStep(m.event, seen.writing, { naming: writtenAs, cwd, now: Date.now() }) : null;
  const said = call?.out ?? null;
  return {
    seen: { ...seen, ...(thought === null ? {} : { thought: thought.thought }), ...(call === null ? {} : { writing: call.writing }) },
    out: [...(thought === null ? [] : [thought.out]), ...(said === null ? [] : [said])],
  };
};

/** Without partial messages the text arrives only in the result: it is surfaced as a delta before `done`. */
const resultText = (m: Extract<SDKMessage, { type: 'result' }>, totals?: ModelTotals): string =>
  m.subtype === 'success' && !m.is_error ? m.result || (totals === undefined ? '' : 'The installed CLI returned no text.') : '';
const fromMessage = (m: SDKMessage, seen: Seen, t: Pick<Turn, 'totals' | 'resumed' | 'model' | 'wrote'>): StreamEvent[] => {
  const text = textDelta(m);
  if (text !== null) return [{ type: 'delta', text }];
  if (m.type === 'system' && m.subtype === 'api_retry') return [claudeRetry(m)];
  if (m.type !== 'result') return askedCompact(m);
  const done = fromResult(m, seen, t, t.resumed === true ? undefined : t.totals);
  const fallback = resultText(m, t.totals);
  return !seen.sawDelta && fallback !== '' ? [{ type: 'delta', text: fallback }, done] : [done];
};

type Turn = Answered & {
  /** The plan's window as it was last heard shut: the CLI says it on a change, not on every turn. */
  window?: ClaudeHeard['shut'];
  /** The CLI's version, as its first message says it: what its plain output is counted under. */
  version?: string;
  readonly session: ClaudeQuery;
  readonly inbox: Channel<SDKUserMessage>;
  readonly prefix: string;
  /** Opened with tools of ours: they are the session's from creation, and no request can take them away. */
  readonly tooled: boolean;
  poisoned: boolean;
  /** The one outstanding `next()`: an abandoned promise would otherwise swallow the next message. */
  inflight: Promise<IteratorResult<SDKMessage>> | null;
  /** Settles when every turn already started on this session has finished — its own reply read to the end, or
   *  drained after an abort. */
  idle: Promise<void>;
  /** Aborted at `close`: a session being closed takes no next turn, so nothing is drained for one. */
  readonly shut: AbortSignal;
  /** The lines said to the turn that is running (`claude-steered.ts`). */
  readonly steered: Steered;
  /** Whether a result of the running turn has come, with a line still to be answered. */
  ended: boolean; /** What a stopped turn's drain heard begun (`overAt`), said before the turn's end; null while none is stopping. */ stopping: StreamEvent[] | null;
  /** Turns started on this session: a guess heard after a newer turn began is that turn's message, not a guess. */
  turns: number;
  /** Who hears the CLI's guess at your next line (`Provider.hears`), or nobody. */
  hear: ((line: string) => void) | null;
  /** What the whole harness hears in the stream: the answers to its own calls (`claude-own.ts`). */
  readonly heard: (m: SDKMessage) => void; /** The reply a tool's result already was, taken once. */ readonly reply: () => string | null;
  /** The folder the session works in: a call being written is named from it (`calling.ts`). */
  readonly cwd: string; /** What its turns are billed. */ readonly bill: Bill;
  /** Opt-in for the binary's cumulative model counters; the SDK branch retains its original result bytes. */
  totals?: ModelTotals;
  /** Until its first result, where nobody kept the total it was saved with: the CLI counts on from it, and it is booked. */
  resumed?: true;
  /** Hears the id the CLI saves the conversation under, and what is booked of it. */
  named: ((id: string, totals?: ModelTotals) => void) | null; said?: true;
};

/** **One turn at a time on one session** (R20 pass 6, B8). The session has one inbox and one stream of replies,
 *  and nothing says which reply answers which message: two turns started together each read the first reply to
 *  arrive, and the second one's own reply was left for whoever called next — the planner, or another worker's
 *  question. A turn waits for the ones before it, and a turn that gives up waiting still holds its place until
 *  they are done, so the one behind it cannot start early. */
const queued = (t: Turn): { readonly ready: Promise<void>; readonly done: () => void } => {
  const ready = t.idle;
  let done = (): void => undefined;
  const mine = new Promise<void>((resolve) => {
    done = resolve;
  });
  t.idle = ready.then(() => mine);
  return { ready, done };
};

const pull = (t: Turn): Promise<IteratorResult<SDKMessage>> => {
  t.inflight ??= t.session.next().finally(() => {
    t.inflight = null;
  });
  return t.inflight;
};

/** After an abort the CLI still finishes the turn; drain it so its messages never leak into the next one. **Not on a
 *  session being closed** (R20 pass 8, aside filed): an aside's session is closed after its one call, so draining it
 *  kept the caller — a worker held on the answerer's five seconds — waiting up to `DRAIN_MS` for a next turn that
 *  never comes. A close ends a drain already under way. */
const drain = async (t: Turn, pending: Promise<IteratorResult<SDKMessage>>): Promise<void> => {
  if (t.shut.aborted) {
    t.poisoned = true;
    return;
  }
  t.stopping = [];
  const deadline = AbortSignal.any([AbortSignal.timeout(DRAIN_MS), t.shut]);
  await tryCatch(() => withAbort(t.session.interrupt(t.steered.size > 0 ? { cancelQueued: true } : {}), deadline));
  for (;;) {
    const next = await tryCatch(() => withAbort(pending, deadline));
    if (!next.ok || next.value.done) {
      t.poisoned = true;
      return;
    }
    t.bill.hears(next.value.value);
    // No done event books a drained result; leave its usage for the next successful turn.
    if (overAt(t.steered, next.value.value, t)) return;
    pending = pull(t);
  }
};

type Pulled = { readonly message: SDKMessage | null; readonly error: Extract<StreamEvent, { type: 'error' }> | null };

/** One message from the session, or the reason there is none (abort, timeout, session gone). */
const pullOne = async (t: Turn, signal?: AbortSignal): Promise<Pulled> => {
  const pending = pull(t);
  const next = await tryCatch((): Promise<IteratorResult<SDKMessage, void>> => withAbort(pending, signal));
  if (!next.ok) {
    await drain(t, pending);
    return { message: null, error: failedEvent(`claude-session: ${next.error.message}`, next.error) };
  }
  if (next.value.done) {
    t.poisoned = true;
    return { message: null, error: { type: 'error', message: 'claude-session: session ended', fault: SESSION_ENDED } };
  }
  return { message: next.value.value, error: null };
};

const unusable = (t: Turn, req: ChatRequest): string | null => {
  if (t.poisoned) return 'claude-session: poisoned by a failed drain; reopen the front';
  if (req.prefix !== t.prefix) return 'claude-session: the prefix is fixed at creation';
  // **So are the tools** (R20 pass 6, B7). This path read neither `tools` nor `toolChoice` off a request, so a
  // call that asked for no tools ran with every tool the session was opened with — one that reads any file on
  // the machine among them. It cannot withhold them for a turn, so it refuses to pretend it has: a caller that
  // needs none is given a session opened without them (`Candidate.sealed`).
  const fixed = fixedToolsRefusal(req, t.tooled ? 'tools' : 'nothing');
  if (fixed !== null) return `claude-session: ${fixed}`;
  if (lastUserContent(req.messages) === '' && (t.totals === undefined || lastUserImages(req.messages).length === 0)) return 'claude-session: a user message is required';
  return null;
};

async function* turn(t: Turn, req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  const place = queued(t);
  try {
    const waited = await tryCatch(() => withAbort(place.ready, signal));
    const reason = waited.ok ? unusable(t, req) : `claude-session: ${waited.error.message}`;
    if (reason !== null) {
      yield waited.ok ? { type: 'error', message: reason } : failedEvent(reason, waited.error);
      return;
    }
    yield* replies(t, req, signal);
  } finally {
    place.done();
  }
}

/** **The CLI's guess at your next line** (task row 96): one `prompt_suggestion` after a turn's `result`, from a fork
 *  of the same chat on its prompt cache. Read while no turn is reading: the next turn shares the one pull in flight
 *  (`pull`), so a message that is its own reaches it too, and this reader stops at the first sign of a newer turn. */
const listenAfter = (t: Turn): void => {
  const turn = t.turns, deadline = AbortSignal.any([AbortSignal.timeout(SUGGEST_MS), t.shut]);
  const listen = async (): Promise<void> => {
    for (;;) {
      const next = await tryCatch(() => withAbort(pull(t), deadline));
      if (!next.ok || next.value.done || t.turns !== turn) return;
      const m = next.value.value;
      if (m.type === 'prompt_suggestion') { t.hear?.(m.suggestion); return; }
    }
  };
  if (t.hear !== null) void listen();
};

/** Emitted known usage advances the cumulative baseline; unknown errors and drained results remain in the next delta. */
const accounted = (t: Turn, message: SDKMessage, out: StreamEvent): StreamEvent => {
  const measured = out.type === 'done' || (out.usageObservation?.completeness === 'partial' && out.usageObservation.usage !== null);
  if (measured && t.totals !== undefined && message.type === 'result') { t.totals = tokensIn(message.modelUsage); delete t.resumed; t.named?.(message.session_id, t.totals); }
  return out;
};

/** What a message tells beside its words: the harness's calls, the request it came in, and the plan's limit. */
const noted = (t: Turn, requests: Set<string>, m: SDKMessage): void => {
  t.heard(m); t.bill.hears(m);
  // Said with what is booked so far, so a turn cut off before its end is counted when the conversation is taken up.
  if (t.said === undefined && t.named !== null && 'session_id' in m && typeof m.session_id === 'string') { t.named(m.session_id, t.resumed === true ? undefined : t.totals); t.said = true; }
  if (m.type === 'rate_limit_event') planHeard({ adapter: 'claude-code', ...planLimitOf(m), ...planWindowsOf(m.rate_limit_info), chat: true });
  answeredBy(m, t, requests);
};
/** None seen is unknown, never zero: every answer is at least one request, and a stream without whole messages names none. */
const counted = (out: StreamEvent, requests: ReadonlySet<string>): StreamEvent => (out.type === 'done' && requests.size > 0 ? { ...out, requests: requests.size } : out);

async function* replies(t: Turn, req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  t.turns += 1; t.bill.begins(t.totals);
  t.steered.clear(); t.reply(); t.ended = false; t.stopping = null; t.wrote = false;
  t.inbox.push({ type: 'user', message: { role: 'user', content: userBlocks(lastUserContent(req.messages), lastUserImages(req.messages)) }, parent_tool_use_id: null, uuid: randomUUID() });
  let seen: Seen = { heard: { shut: t.window }, sawDelta: false, last: null, thought: null, writing: null };
  // **The model requests of the turn**: one message id each (a message comes a block at a time). The result's `num_turns`
  // is not this: one request with one call read 3 there (CLI 2.1.335, 2026-12-03).
  const requests = new Set<string>();
  for (;;) {
    const { message, error } = await pullOne(t, signal);
    // A cut turn's booked tokens are saved with the conversation too, so one taken up after a restart does not count them
    // again from the CLI's running total. One taken up with no total kept books its turns as their own and saves none.
    if (message === null) { yield* begunIn(t); yield* billedEnd(t.bill, error ?? { type: 'error', message: 'claude-session: no message' }, { id: randomUUID(), books: (totals, saved) => { if (t.totals === undefined) return; t.totals = tokensIn(totals); if (t.resumed !== true && saved !== '') t.named?.(saved, t.totals); } }); return; }
    noted(t, requests, message);
    const news = repliedIn(newsIn(message, { ...seen, last: lastOf(message, seen.last, t.model) }, t.cwd), t.reply());
    const heard = claudeHeard(message, seen.heard);
    t.window = heard.shut;
    seen = { ...news.seen, heard, ...(opensText(message) ? { apart: news.seen.sawDelta } : {}) };
    yield* news.out;
    yield* plainIn(message, t);
    yield* steeredIn(t.steered, message);
    // A line that came as the last words were written is answered next, in this turn: its result is the turn's, and counts both.
    if (moreToCome(t.steered, message)) { t.ended = true; continue; }
    for (const out of fromMessage(message, seen, t)) {
      const said = spaced(seen, out);
      seen = saidAfter(seen, out);
      yield* billedEnd(t.bill, accounted(t, message, counted(said, requests)));
    }
    if (working(message)) yield ALIVE;
    if (message.type === 'result') {
      listenAfter(t);
      return;
    }
  }
}

/** What is booked already of the conversation a session opens on. */
const bookedOf = (on: OpenedOn | undefined, { counts }: { readonly counts: boolean }): Pick<Turn, 'totals' | 'resumed'> =>
  ({ ...(typeof on?.resume === 'string' && on.totals === undefined ? { resumed: true } : {}), ...(counts ? { totals: on?.totals ?? {} } : {}) });

export const claudeSessionProvider = (opts: SessionOptions, binary?: (inbox: Channel<SDKUserMessage>) => ClaudeQuery): Provider => {
  const inbox = channel<SDKUserMessage>();
  const session = binary?.(inbox) ?? sdkClaudeQuery(inbox, (sdk) => ({
      ...claudeExecutable(),
      ...(opts.env === undefined ? {} : { env: { ...process.env, ...opts.env } }),
      model: opts.model,
      cwd: opts.cwd,
      ...reasoning(opts),
      ...mcpTools(opts, sdk),
      includePartialMessages: true,
      // Bare (an aside): our prompt alone, no tool of the CLI's own, no settings, and only our MCP server — the user's
      // global servers would otherwise ride along (seen in E4: Canva, Drive, Linear).
      ...(opts.harness?.options ?? { systemPrompt: opts.prefix, tools: [], settingSources: [], strictMcpConfig: true }),
      persistSession: false,
      permissionMode: 'default',
      // The chat guesses your next line after each turn; an aside has no conversation of yours to guess from.
      promptSuggestions: opts.tools.length > 0 && opts.waits !== true,
  }));
  const shut = new AbortController();
  /** The CLI's id for this session, once a message said it: its temp folders go when it closes (`cli-temp.ts`). */
  const named: { id?: string } = {};
  const t: Turn = { session, inbox, prefix: opts.prefix, tooled: opts.tools.length > 0 || opts.harness !== undefined, poisoned: false, ended: false, stopping: null, inflight: null, idle: Promise.resolve(), bill: claudeBill({ resumed: typeof opts.on?.resume === 'string', told: opts.told ?? new Set() }), shut: shut.signal, turns: 0, steered: new Map(), hear: null, named: null, ...bookedOf(opts.on, { counts: binary !== undefined }), heard: (m) => { if ('session_id' in m && typeof m.session_id === 'string') named.id = m.session_id; opts.harness?.heard(m); }, reply: () => opts.harness?.reply?.() ?? null, cwd: opts.cwd };
  return {
    id: 'claude-session',
    toolMode: 'managed',
    keepsHistory: true,
    // Everything sent, cached or not, and the answer that joins it.
    heldTokens: (u) => u.input + u.cacheRead + u.cacheWrite + u.output,
    stream: (req, signal) => turn(t, req, signal),
    ...steersInto(t, session), finish: async () => { await session.interrupt(); }, gone: () => session.ended?.() === true,
    ...(session.commands === undefined ? {} : { commands: session.commands }),
    hears: (listener) => { t.hear = listener; },
    ...(opts.on === undefined ? {} : { saved: { named: (listener: NonNullable<Turn['named']>) => { t.named = listener; }, /** Failed once it takes no line again: whoever holds it opens another on what it saved. */ kept: () => Promise.resolve(t.poisoned || session.ended?.() === true ? 'failed' as const : 'new' as const) } }),
    speaks: (listener) => { session.between?.((m) => { t.heard(m); t.bill.hears(m); const words = spokenWords(m); if (words !== null) listener(words); }); },
    // The dial's level on the live session: a flag setting the CLI applies from the next turn, thinking left as it opened.
    tune: async (effort) => { await tryCatch(() => session.applyFlagSettings({ effortLevel: effort })); },
    close: async () => {
      shut.abort(); inbox.close();
      await session.close();
      if (named.id !== undefined) await emptyCliSession(onDiskSoFar(opts.cwd), named.id);
    },
  };
};
