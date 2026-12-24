import { rawInvocation, supportedRawSettlement } from './raw-invocation.js';
import type { WorkerInvocation } from './worker-invocation.js';
// The raw-harness worker (R13, §7): our own loop over any API model — OpenAI, the Messages API, an Ollama model —
// with our tools, our permission gate, our output filter and our report schema. No vendor loop in the middle.
import { FRONT, RAW } from '../core/budgets.js';
import { FINAL_MESSAGE_RULE } from '../core/worker-instructions.js';
import { CAPPED, costUsd, roundRoom } from '../providers/models.js';
import { givenBack, HAS_THE_MODEL, modelTurn, saidUntilFirst, untilFirstWord, WAITS_FOR_MODEL } from '../providers/model-turns.js';
import { asLines } from './render.js';
import { withCause, withFault, type Cause, type Fault } from '../core/fault.js';
import { addUsage, answered, type ChatMessage, type ChatRequest, type Effort, EMPTY_USAGE, type Finish, type Provider, type Reading, type ReplayBlock, type StreamEvent, type ToolCall, type Usage } from '../providers/types.js';
import type { CommandClock } from './command-clock.js';
import { rateLimited, type AdapterId, type Capability, type SpawnOptions, type WorkerAdapter, type WorkerEvent, type SendOptions } from './adapter.js';
import { callRawTool, RAW_TOOLS, REPORT_TOOL } from './raw-tools.js';
import { answerOf } from './filter.js';
import { fuller, shownLess } from './mask.js';
import { NO_REPORT_ERROR, parseWorkerOutput, proseReport, type ReportContext } from './report.js';

export type RawSpec = {
  readonly id: AdapterId;
  readonly model: string;
  /** What the model is *now*, asked once per spawn, for a path whose model can change while the daemon runs. */
  readonly atSpawn?: () => string;
  /** Every model it can run, strongest first, read when asked (task row 109): a key's own list, so a role can pick any of
   *  them. Absent, the one `model`. */
  readonly models?: () => readonly string[];
  readonly window: number;
  readonly quota: 'plan' | 'api';
  readonly open: () => Provider;
};

/** Byte-identical across turns and workers (R1): the model's cache sees the same prefix every time. This loop is the
 *  worker's whole harness, so it says where the worker is and how it hands back; how to work is the brief's and the
 *  project's own rules'. */
const PREFIX = 'You are a coding worker inside a git worktree that is yours alone. Work only with the tools you are given; every path is relative to the worktree.';
const REPORT_RULE = 'When the task is done, or you have to stop before it is, call `report` exactly once with kind "report" or kind "checkpoint". Never answer in prose instead of calling `report`.';
/** A round that called nothing and handed nothing back is told this once; a second in a row ends the leg, its words in
 *  prose taken as the report (`proseReport`), or with `NO_REPORT_ERROR` where it said none. No count of rounds ends a
 *  leg, as none ends a plain agent's: each request is held to its task's money room before it is sent (`heldRound`). */
const NUDGE = 'Continue with the tools, and call `report` when done.';
/** After a round with no final output: whether the leg has now been told to carry on (`next`), or `end` on a second
 *  such round. One whose words stopped at its output cap was still writing: it is told so each time
 *  and is no such round, and the stop is said (`notes`). Its words fill the window or the leg's money room at the last. */
const afterRound = (history: ChatMessage[], r: Pick<Round, 'text' | 'calls' | 'finish' | 'cap'>, { nudged }: { readonly nudged: boolean }): { readonly notes: readonly WorkerEvent[]; readonly next: boolean | 'end' } => {
  if (r.calls.length > 0) return { notes: [], next: false };
  const cut = r.finish === 'length';
  const notes: readonly WorkerEvent[] = cut ? [{ type: 'unmodeled', kind: 'output cap', text: CAPPED.said(r.cap) }] : [];
  const wrote = cut && r.text.trim() !== '';
  if (nudged && !wrote) return { notes, next: 'end' };
  history.push({ role: 'user', content: cut ? CAPPED.told : NUDGE });
  return { notes, next: !wrote };
};
/** How a leg ends on its second round in a row with no output: what it said before and after the nudge. */
const unreportedEnd = (said: readonly string[]): WorkerEvent => {
  const prose = proseReport(said);
  return prose === null ? NO_REPORT_ERROR : { type: 'output', output: prose, source: 'prose' };
};
const prefixOf = (report: ReportContext | undefined): string => `${PREFIX}\n${report === undefined ? REPORT_RULE : FINAL_MESSAGE_RULE}`;

const TASK_TOOLS = RAW_TOOLS.map((t) => t.spec);
const TOOLS = [...TASK_TOOLS, REPORT_TOOL];
const toolsOf = (report: ReportContext | undefined) => report === undefined ? TOOLS : TASK_TOOLS;

type Round = { readonly text: string; readonly calls: readonly ToolCall[]; readonly usage: Usage; readonly reading: Reading | null; readonly replay: readonly ReplayBlock[] | undefined; readonly error: string | null; /** The status the API answered the failed round with, where it answered. */ readonly status?: number | undefined; readonly fault?: Fault | undefined; readonly cause?: Cause | undefined; readonly invocationId: string | null; readonly usageKnown: boolean; readonly finish: Finish; readonly cap: number };

/** **What a round streams before it ends** (the owner, 2026-10-23: an API worker's words showed only once its round was
 *  over): its words as they come, the call it is writing (`calling.ts`), its thought opening and closing, and what its
 *  path says that Briefy does not model — the chat's own reading of the same stream, said on the worker's pane. Null for
 *  what is the round's end, not its news. */
const liveOf = (ev: StreamEvent): WorkerEvent | null => {
  if (ev.type === 'delta') return ev.text === '' ? null : { type: 'text', text: ev.text };
  if (ev.type === 'calling') return { type: 'calling', id: ev.id, name: ev.name, input: ev.input, lines: ev.lines };
  if (ev.type === 'unmodeled') return { type: 'unmodeled', kind: ev.kind, text: ev.text };
  if (ev.type === 'retry') return ev;
  return ev.type === 'thinking' ? { type: 'thinking', subject: '', ended: ev.ended, tokens: ev.tokens } : null;
};

/** The output maximum a path sends for a request: the one it raises it to (`Provider.outputCap`), else the one asked. */
export const capSent = (request: ChatRequest, path: Pick<Provider, 'outputCap'>): number => path.outputCap?.(request) ?? request.maxOutputTokens;
/** **A call's most tokens, known before it is sent** (the plan: a hard-cap route "cannot authorize beyond its
 *  allowance"): every byte of the request — no tokenizer in use makes a token of less than a byte, and the JSON's quotes
 *  and keys outweigh a chat format's markers — and the output maximum its path sends (`capSent`), which the provider
 *  enforces: a request that reasons is sent more room than it asked, and can spend all of it. A picture is billed by its size on
 *  screen, never by its bytes: it counts as `PICTURE` tokens (2026-12-13: one screenshot was held as 600,000). */
const PICTURE = 16_000;
export const mostOf = (request: ChatRequest, path: Pick<Provider, 'outputCap'>): number => {
  // A PDF is billed by its pages, each its words and a picture of it; one whose pages could not be counted, by its bytes.
  const files = request.messages.flatMap((m) => (m.role !== 'user' ? [] : [...(m.images ?? []).map((i) => ({ bytes: i.data.length, most: PICTURE })), ...(m.pdf === undefined ? [] : [{ bytes: m.pdf.data.length, most: (m.pdf.pages ?? Infinity) * PICTURE }])]));
  return Buffer.byteLength(JSON.stringify(request), 'utf8') - files.reduce((all, f) => all + Math.max(0, f.bytes - f.most), 0) + capSent(request, path);
};

/** The levels a leg may be asked at; any other word leaves the model its own. */
const LEVELS: readonly Effort[] = ['low', 'medium', 'high', 'xhigh', 'max'];

type RoundInput = { readonly effort: Effort | undefined; readonly shown: Pick<ChatRequest, 'messages' | 'clearOutputs'>; readonly signal: AbortSignal | undefined; readonly report: ReportContext | undefined; readonly invocation: WorkerInvocation | undefined; readonly spec: RawSpec; readonly room: SendOptions['callRoom']; readonly holds: Holds };
/** Told as a round starts to wait for its model's first word, and as that wait ends. */
type Holds = (waits: boolean) => void;

/** **A round's room** (task row 53, `roundRoom`): a model's thinking counts toward the cap — "a hard limit on total
 *  output (thinking plus response text)" (the effort docs, read 2026-10-03) — so a small one left little room. */
const requestOf = (model: string, path: Pick<Provider, 'windowSaid'>, { shown, report, effort }: Pick<RoundInput, 'shown' | 'report' | 'effort'>): ChatRequest => ({ model, prefix: prefixOf(report), ...shown, tools: toolsOf(report), toolChoice: 'auto', maxOutputTokens: roundRoom(model, path), ...(effort === undefined ? {} : { effort }) });

/** A round asked of its room first (`SendOptions.callRoom`): one its leg's request cannot hold is never sent, and ends
 *  the leg in the words it was held in. */
async function* heldRound(provider: Provider, model: string, input: RoundInput): AsyncGenerator<WorkerEvent, Round> {
  const held = input.room?.(mostOf(requestOf(model, provider, input), provider)) ?? '';
  return held === '' ? yield* round(provider, model, input) : { text: '', calls: [], usage: EMPTY_USAGE, reading: null, replay: undefined, error: held, invocationId: null, usageKnown: false, finish: 'unknown', cap: 0 };
}

/** A round's events. On a server that may load the model first, the wait for the first holds the leg's clocks and is said,
 *  and a stop ends it in its own words: the request's cut would read as a network that dropped. */
async function* heard(provider: Provider, model: string, { events, signal, holds }: Pick<RoundInput, 'signal' | 'holds'> & { readonly events: () => AsyncIterable<StreamEvent> }): AsyncGenerator<StreamEvent> {
  if (provider.slowToStart !== true) { yield* events(); return; }
  let waits = true;
  holds(true);
  try {
    for await (const ev of saidUntilFirst(events(), untilFirstWord(provider, model))) {
      const first = waits && ev.type !== 'retry';
      if (first) { waits = false; holds(false); }
      yield first && ev.type === 'error' && signal?.aborted === true ? { type: 'error', message: STOPPED_UNHEARD } : ev;
    }
  } finally { holds(false); }
}

async function* round(provider: Provider, model: string, { shown, signal, report, invocation, spec, effort, holds }: RoundInput): AsyncGenerator<WorkerEvent, Round> {
  let text = '';
  const calls: ToolCall[] = [];
  let usage = EMPTY_USAGE, usageKnown = false;
  let reading: Reading | null = null;
  let replay: readonly ReplayBlock[] | undefined;
  let error: string | null = null, status: number | undefined, finish: Finish = 'unknown', fault: Fault | undefined, ended: Cause | undefined;
  const request = requestOf(model, provider, { shown, report, effort });
  let invocationId: string | null = null;
  try {
    const source = rawInvocation(provider, request, { binding: invocation, route: spec.id, signal, cost: (used) => spec.quota === 'api' ? costUsd(model, used) : 0 });
    invocationId = source.id;
    for await (const ev of heard(provider, model, { events: () => source.events, signal, holds })) {
      const live = liveOf(ev);
      if (live !== null) yield live;
      if (ev.type === 'delta') text += ev.text;
      else if (ev.type === 'tool_call') calls.push(ev.call);
      // Not `({ usage, reading = null, replay } = ev)`: bun 1.4.2 loses a target after a default in a closure and threw
      // "replay is not defined" (reproduced alone, 2026-10-03).
      else if (ev.type === 'done') { [usage, reading, replay, finish] = [ev.usage, ev.reading ?? null, ev.replay, ev.finish]; usageKnown = ev.usageKnown !== false; }
      else if (ev.type === 'error') [error, status, fault, ended] = [ev.message, ev.status, ev.fault, ev.cause];
    }
  } catch (cause: unknown) {
    error = cause instanceof Error ? cause.message : String(cause);
  }
  return { text, calls, usage, reading, replay, error, status, fault, cause: ended, invocationId, usageKnown, finish, cap: capSent(request, provider) };
}

/** **The context is the one the provider measured** (`Reading`), never re-added here: each vendor counts its cache
 *  its own way — the Responses API and Ollama put the cached part inside `input`, the Messages API puts both cache
 *  halves beside it — and `input + cacheRead` counted the first twice, so those workers rotated at half the size
 *  they were meant to (task row 52). Null where the provider measured nothing: the watch counts tool calls then.
 *  The window is the one the server says it runs the model at, where it says one (Ollama), else the path's own.
 *  A metered model the table does not price — one a role named off the key's own list — is booked as nothing (D18).
 *  The model is the one the provider's answer named, or none: the price is the asked model's, the name never is. */
const usageEvent = (spec: RawSpec, r: Pick<Round, 'usage' | 'reading' | 'invocationId'>): WorkerEvent => ({ type: 'usage', ...(r.invocationId === null ? {} : { invocationMetered: r.invocationId }), usage: r.usage, contextTokens: r.reading?.context ?? null, costUsd: spec.quota === 'api' ? (costUsd(spec.model, r.usage) ?? 0) : 0, window: r.reading?.window ?? spec.window, model: r.reading?.model ?? null });

/** How many of the oldest tool outputs are let go after a round: more once its request held the share of its window a
 *  chat's thread lets go at, and none before. A provider that measured nothing cannot say, so there they go in steps
 *  from the start. */
const letGo = ({ spec, history, hidden }: Pick<Session, 'spec' | 'history' | 'hidden'>, reading: Reading | null): number =>
  reading === null || reading.context >= (reading.window ?? spec.window) * FRONT.letGoShare ? fuller(history, RAW.keepOutputs, hidden.count) : hidden.count;

/** The model called `report`: its argument is the leg's output, or the reason it was not. */
const reported = (raw: unknown, report: ReportContext | undefined, finalMessage = false): WorkerEvent => {
  const output = parseWorkerOutput(raw, report);
  return output ? { type: 'output', output, ...(finalMessage ? { source: 'final-message' as const } : {}) } : { type: 'error', message: 'report did not match the schema' };
};

const finalOutput = (r: Round, report: ReportContext | undefined): WorkerEvent | null => {
  const call = r.calls.find((c) => c.name === REPORT_TOOL.name);
  if (call !== undefined) return reported(call.input, report);
  if (r.calls.length > 0) return null;
  if (report !== undefined) return reported(r.text, report, true);
  // A report written as JSON in the answer instead of through `report`: the same schema holds it, and nothing else passes.
  const output = parseWorkerOutput(r.text);
  return output === null ? null : { type: 'output', output, source: 'final-message' };
};

/** `wait.cut`: set while the leg waits its turn on a local model, or its first word (`model-turns.ts`). The wait holds the
 *  leg's clocks as a card does, and `interrupt` ends it. `thinks.at`: the effort chosen for it (`Worker.tune`), read each round.
 *  `hidden`: how many of the oldest tool outputs its requests let go (`mask.ts`). */
/** What an open worker's commands run with (`SpawnOptions.asYou`): started at the first one, tried again at the next where
 *  that failed, and let go with the worker. */
const ownEnvOf = ({ start }: NonNullable<SpawnOptions['asYou']>) => {
  let started: ReturnType<typeof start> | undefined, clock: CommandClock | undefined;
  return {
    env: async (now: CommandClock, over: Readonly<Record<string, string>>): Promise<Readonly<Record<string, string>>> => {
      clock = now;
      started ??= start(over, { asking: { waits: (answer) => { clock?.hold(answer); } } }).catch((e: unknown) => { started = undefined; throw e; });
      return (await started).env;
    },
    done: async (): Promise<void> => { await started?.then(({ done }) => { done(); }, () => undefined); },
  };
};

type Session = { readonly own: ReturnType<typeof ownEnvOf> | undefined; readonly spec: RawSpec; readonly provider: Provider; readonly o: SpawnOptions; readonly history: ChatMessage[]; readonly wait: { cut: AbortController | null }; readonly thinks: { at: Effort | undefined }; readonly hidden: { count: number } };

async function* leg({ own, spec, provider, o, history, thinks, hidden }: Session, signal: AbortSignal | undefined, options: { readonly report: ReportContext | undefined; readonly invocation: WorkerInvocation | undefined; readonly room: SendOptions['callRoom']; readonly holds: Holds }): AsyncGenerator<WorkerEvent> {
  const { report, invocation, room, holds } = options;
  let total = EMPTY_USAGE;
  let nudged = false, unreported = '';
  for (;;) {
    // The round's words were said as they came (`liveOf`); its end says what it cost.
    const r = yield* heldRound(provider, spec.model, { shown: shownLess(provider, history, hidden.count), signal, report, invocation, spec, room, holds, effort: thinks.at });
    total = addUsage(total, r.usage);
    if (r.error !== null) {
      yield* rateLimited(r.status);
      yield { type: 'error', message: r.error, ...withFault(r.fault), ...withCause(r.cause) };
      return;
    }
    if (!r.usageKnown) { yield { type: 'error', message: 'worker usage totals are unknown; its spend reservation remains held' }; return; }
    yield usageEvent(spec, r);
    // The answer as its vendor returned it rides beside the words, where the path keeps one: sent back unchanged, its
    // reasoning sealed in place — and this history only ever grows, so no seal is voided (task row 52).
    history.push(answered(r));
    for (const call of r.calls) {
      yield { type: 'tool', id: call.id, name: call.name, input: call.input, parent: null };
      const result = call.name === REPORT_TOOL.name ? { ok: true as const, value: 'reported' } : await callRawTool(o, call.name, call.input, own?.env);
      const output = result.ok ? result.value : result.error;
      history.push({ role: 'tool', callId: call.id, name: call.name, output, isError: !result.ok });
      // The call's end: until it, a command still running holds the turn's silence clock (`harness/silence.ts`).
      yield { type: 'result', id: call.id, ...answerOf(output, { ok: result.ok }) };
    }
    hidden.count = letGo({ spec, history, hidden }, r.reading);
    const final = finalOutput(r, report);
    if (final !== null) {
      yield final;
      return;
    }
    const { notes, next } = afterRound(history, r, { nudged });
    yield* notes;
    if (next === 'end') {
      yield unreportedEnd([unreported, r.text]);
      return;
    }
    nudged = next;
    unreported = r.text;
  }
}

type SendRaw = { readonly signal: AbortSignal | undefined; readonly report: ReportContext | undefined; readonly invocation: WorkerInvocation | undefined; readonly room: SendOptions['callRoom'] };

/** What a leg stopped while it waited for its turn on the model ends as: nothing was sent. */
export const STOPPED_WAITING = 'stopped while it waited for its turn on the model; nothing was sent';
/** …and one stopped after its request was sent, with no word of the answer in. */
const STOPPED_UNHEARD = 'stopped while it waited for the model’s first word';

/** A leg runs on its turn of the model, waited for where another conversation holds it, and gives it back at its end.
 *  Its signal or `interrupt` ends the wait: the wait is Briefy's own, so a stop reaches it though none reaches a round.
 *  The input is the session's once sent, as a CLI's is: a wait cut by a tell or a switch leaves the brief for the leg
 *  that follows on. */
async function* sendRaw(session: Session, input: string, options: SendRaw): AsyncGenerator<WorkerEvent> {
  session.history.push({ role: 'user', content: input });
  const cut = new AbortController();
  const stop = options.signal === undefined ? cut.signal : AbortSignal.any([options.signal, cut.signal]);
  const turn = modelTurn(session.provider, session.spec.model, stop);
  session.wait.cut = cut;
  try {
    if (turn.busy) yield { type: 'retry', attempt: null, of: null, inMs: null, reason: WAITS_FOR_MODEL };
    await turn.taken.finally(() => { session.wait.cut = null; });
    if (stop.aborted) { yield { type: 'error', message: STOPPED_WAITING }; return; }
    // The wait was said as a retry, which stands until the next event: said over, so it is never read as the vendor's.
    if (turn.busy) yield { type: 'unmodeled', kind: 'model turn', text: HAS_THE_MODEL };
    yield* sendOnTurn(session, { ...options, signal: stop }, (waits) => { session.wait.cut = waits ? cut : null; });
  } finally { session.wait.cut = null; givenBack(turn); }
}

async function* sendOnTurn(session: Session, options: SendRaw, holds: Holds): AsyncGenerator<WorkerEvent> {
  const binding = options.invocation;
  const supported = binding !== undefined && supportedRawSettlement(session.spec.id, session.provider);
  if (supported) { const opened = binding.opened(); if (!opened.ok) { yield { type: 'error', message: opened.error.message }; return; } }
  try { yield* leg(session, options.signal, { report: options.report, invocation: binding, room: options.room, holds }); }
  finally { if (supported) { const closed = binding.closed(); if (!closed.ok) throw closed.error; } }
}

export const rawAdapter = (spec: RawSpec): WorkerAdapter => {
  // An API model gets one user message: markdown headings buy structure the labels already carry, and cost
  // tokens on every turn (A12).
  const capability: Capability = {
    // The daemon runs every tool call itself, past the rule and the card (`raw-tools.ts callRawTool`), and books each
    // model request as it returns. `interrupt` below ends only a leg's wait for its turn on a local model, or for
    // its first word — only a leg's own signal ends a round — and nothing steers a turn. Its cap is hard: each call is asked of its request before it is sent, at its most input and output
    // (`mostOf`, `SendOptions.callRoom`), and one that cannot fit is not sent. Its shell runs in the jail, its one way out
    // the egress proxy every sandboxed worker has (`pool-room.ts netOf`); the loop, its file tools and the model calls are the daemon's.
    controls: { stop: 'none', steer: 'none', permissions: 'per-call', usage: 'during-turn', spendCap: 'hard', confinement: 'commands', egress: 'commands' },
    id: spec.id, window: spec.window, toolReliability: 'medium', structuredOutput: true, cacheSemantics: 'automatic', rulesFile: 'AGENTS.md', quota: spec.quota, bootMs: 0, network: 'daemon', screen: 'stream', attach: false, render: asLines,
    // The key stays with the daemon, which makes the model calls: no command of the worker's is given it.
    mayOpen: '/bin/sh',
    get models(): readonly string[] {
      return spec.models?.() ?? (spec.atSpawn ? [] : [spec.model]);
    },
  };
  // The local path re-reads its model at every spawn (A8), so a list taken at boot would name one that may be
  // gone by the review; it lists none and reviews itself honestly (R20 review). A role can still name one.
  return {
    capability,
    spawn: (o) => {
      // The model is resolved at *spawn*, not at construction: a local model pulled while the daemon runs is
      // used by the next task rather than after a restart (A8). `atSpawn` is absent for every API path, where
      // the model is a dated constant and re-resolving it would mean nothing.
      // A role that named a model wins over both; it is the developer's word (16.5).
      const session: Session = { own: o.asYou === undefined ? undefined : ownEnvOf(o.asYou), spec: { ...spec, model: o.model ?? spec.atSpawn?.() ?? spec.models?.()[0] ?? spec.model }, provider: spec.open(), o, history: [], wait: { cut: null }, thinks: { at: undefined }, hidden: { count: 0 } };
      return {
        id: o.workerId,
        capability,
        send: (input, signal, report, options: SendOptions | undefined) => sendRaw(session, input, { signal, report, invocation: options?.invocation, room: options?.callRoom }),
        interrupt: () => { session.wait.cut?.abort(); return Promise.resolve(); },
        tune: ({ effort }) => { session.thinks.at = LEVELS.find((l) => l === effort); return Promise.resolve(); },
        waitsTurn: () => session.wait.cut !== null,
        close: async () => { await session.own?.done(); await session.provider.close(); },
      };
    },
  };
};
