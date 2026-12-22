import { rawInvocation, supportedRawSettlement } from './raw-invocation.js';
import type { WorkerInvocation } from './worker-invocation.js';
// The raw-harness worker (R13, §7): our own loop over any API model — OpenAI, the Messages API, an Ollama model —
// with our tools, our permission gate, our output filter and our report schema. No vendor loop in the middle.
import { RAW } from '../core/budgets.js';
import { FINAL_MESSAGE_RULE } from '../core/worker-instructions.js';
import { costUsd, outputRoom } from '../providers/models.js';
import { asLines } from './render.js';
import { addUsage, type ChatMessage, type ChatRequest, EMPTY_USAGE, type Provider, type Reading, type ReplayBlock, type StreamEvent, type ToolCall, type Usage } from '../providers/types.js';
import { rateLimited, type AdapterId, type Capability, type SpawnOptions, type WorkerAdapter, type WorkerEvent, type SendOptions } from './adapter.js';
import { callRawTool, RAW_TOOLS, REPORT_TOOL } from './raw-tools.js';
import { shownTo } from './mask.js';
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

/** Byte-identical across turns and workers (R1): the model's cache sees the same prefix every time. Every mode shares
 *  it, so it names no checks of its own: the brief's rule says which (`brief.ts` ONCE_RULE, REVIEW_RULE), and the
 *  verifier is the one full pass (owner, 2026-10-20). */
const PREFIX = [
  'You are a coding worker inside a git worktree that is yours alone. Work only with the tools you are given; every path is relative to the worktree.',
  'Read before you edit. Keep changes small and committed on the current branch. Run only the checks your brief allows: Briefy’s verifier is the one full pass.',
].join('\n');
const REPORT_RULE = 'When the task is done, or when you have done a coherent chunk of a large task, call `report` exactly once with kind "report" or kind "checkpoint". Never answer in prose instead of calling `report`.';
/** A round that called nothing and handed nothing back is told this once; a second in a row ends the leg, its words in
 *  prose taken as the report (`proseReport`), or with `NO_REPORT_ERROR` where it said none. No count of rounds ends a
 *  leg, as none ends a plain agent's: each request is held to its task's money room before it is sent (`heldRound`). */
const NUDGE = 'Continue with the tools, and call `report` when done.';
/** After a round with no final output: whether the leg has now been told to carry on, or `end` on a second such round. */
const afterRound = (history: ChatMessage[], round: { readonly calls: readonly ToolCall[]; readonly nudged: boolean }): boolean | 'end' => {
  if (round.calls.length > 0) return false;
  if (round.nudged) return 'end';
  history.push({ role: 'user', content: NUDGE });
  return true;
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

type Round = { readonly text: string; readonly calls: readonly ToolCall[]; readonly usage: Usage; readonly reading: Reading | null; readonly replay: readonly ReplayBlock[] | undefined; readonly error: string | null; /** The status the API answered the failed round with, where it answered. */ readonly status?: number | undefined; readonly invocationId: string | null; readonly usageKnown: boolean };

/** **A round's room** (task row 53): the vendor's agentic cap where the table knows the model's max (`outputRoom`), the
 *  old small cap where it does not. 4,000 for every model left a round at `medium` little room: a model's thinking, or
 *  its reasoning, counts toward the cap — "a hard limit on total output (thinking plus response text)" (the effort
 *  docs, read 2026-10-03) — and one model here cannot turn its thinking off. */
const capOf = (model: string): number => outputRoom(model) ?? RAW.maxOutputTokens;

/** **What a round streams before it ends** (the owner, 2026-10-23: an API worker's words showed only once its round was
 *  over): its words as they come, the call it is writing (`calling.ts`), and its thought opening and closing — the
 *  chat's own reading of the same stream, said on the worker's pane. Null for what is the round's end, not its news. */
const liveOf = (ev: StreamEvent): WorkerEvent | null => {
  if (ev.type === 'delta') return ev.text === '' ? null : { type: 'text', text: ev.text };
  if (ev.type === 'calling') return { type: 'calling', id: ev.id, name: ev.name, input: ev.input, lines: ev.lines };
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
  const pictures = request.messages.flatMap((m) => ('images' in m ? m.images ?? [] : []));
  return Buffer.byteLength(JSON.stringify(request), 'utf8') - pictures.reduce((all, p) => all + Math.max(0, p.data.length - PICTURE), 0) + capSent(request, path);
};

type RoundInput = { readonly shown: Pick<ChatRequest, 'messages' | 'clearOutputs'>; readonly signal: AbortSignal | undefined; readonly report: ReportContext | undefined; readonly invocation: WorkerInvocation | undefined; readonly spec: RawSpec; readonly room: SendOptions['callRoom'] };

const requestOf = (model: string, { shown, report }: Pick<RoundInput, 'shown' | 'report'>): ChatRequest => ({ model, prefix: prefixOf(report), ...shown, tools: toolsOf(report), toolChoice: 'auto', maxOutputTokens: capOf(model), effort: 'medium' });

/** A round asked of its room first (`SendOptions.callRoom`): one its leg's request cannot hold is never sent, and ends
 *  the leg in the words it was held in. */
async function* heldRound(provider: Provider, model: string, input: RoundInput): AsyncGenerator<WorkerEvent, Round> {
  const held = input.room?.(mostOf(requestOf(model, input), provider)) ?? '';
  return held === '' ? yield* round(provider, model, input) : { text: '', calls: [], usage: EMPTY_USAGE, reading: null, replay: undefined, error: held, invocationId: null, usageKnown: false };
}

async function* round(provider: Provider, model: string, { shown, signal, report, invocation, spec }: RoundInput): AsyncGenerator<WorkerEvent, Round> {
  let text = '';
  const calls: ToolCall[] = [];
  let usage = EMPTY_USAGE, usageKnown = false;
  let reading: Reading | null = null;
  let replay: readonly ReplayBlock[] | undefined;
  let error: string | null = null, status: number | undefined;
  const request = requestOf(model, { shown, report });
  let invocationId: string | null = null;
  try {
    const source = rawInvocation(provider, request, { binding: invocation, route: spec.id, signal, cost: (used) => spec.quota === 'api' ? costUsd(model, used) : 0 });
    invocationId = source.id;
    for await (const ev of source.events) {
      const live = liveOf(ev);
      if (live !== null) yield live;
      if (ev.type === 'delta') text += ev.text;
      else if (ev.type === 'tool_call') calls.push(ev.call);
      // Not `({ usage, reading = null, replay } = ev)`: bun 1.4.2 loses a target after a default in a closure and threw
      // "replay is not defined" (reproduced alone, 2026-10-03).
      else if (ev.type === 'done') { [usage, reading, replay] = [ev.usage, ev.reading ?? null, ev.replay]; usageKnown = ev.usageKnown !== false; }
      else if (ev.type === 'error') [error, status] = [ev.message, ev.status];
    }
  } catch (cause: unknown) {
    error = cause instanceof Error ? cause.message : String(cause);
  }
  return { text, calls, usage, reading, replay, error, status, invocationId, usageKnown };
}

/** **The context is the one the provider measured** (`Reading`), never re-added here: each vendor counts its cache
 *  its own way — the Responses API and Ollama put the cached part inside `input`, the Messages API puts both cache
 *  halves beside it — and `input + cacheRead` counted the first twice, so those workers rotated at half the size
 *  they were meant to (task row 52). Null where the provider measured nothing: the watch counts tool calls then.
 *  The window is the one the server says it runs the model at, where it says one (Ollama), else the path's own.
 *  A metered model the table does not price — one a role named off the key's own list — is booked as nothing (D18). */
const usageEvent = (spec: RawSpec, r: Pick<Round, 'usage' | 'reading' | 'invocationId'>): WorkerEvent => ({ type: 'usage', ...(r.invocationId === null ? {} : { invocationMetered: r.invocationId }), usage: r.usage, contextTokens: r.reading?.context ?? null, costUsd: spec.quota === 'api' ? (costUsd(spec.model, r.usage) ?? 0) : 0, window: r.reading?.window ?? spec.window, model: spec.model });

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

type Session = { readonly spec: RawSpec; readonly provider: Provider; readonly o: SpawnOptions; readonly history: ChatMessage[] };

async function* leg({ spec, provider, o, history }: Session, input: string, signal: AbortSignal | undefined, options: { readonly report: ReportContext | undefined; readonly invocation: WorkerInvocation | undefined; readonly room: SendOptions['callRoom'] }): AsyncGenerator<WorkerEvent> {
  const { report, invocation, room } = options;
  history.push({ role: 'user', content: input });
  let total = EMPTY_USAGE;
  let nudged = false, unreported = '';
  for (;;) {
    // The round's words were said as they came (`liveOf`); its end says what it cost.
    const r = yield* heldRound(provider, spec.model, { shown: shownTo(provider, history, RAW.keepOutputs), signal, report, invocation, spec, room });
    total = addUsage(total, r.usage);
    if (r.error !== null) {
      yield* rateLimited(r.status);
      yield { type: 'error', message: r.error };
      return;
    }
    if (!r.usageKnown) { yield { type: 'error', message: 'worker usage totals are unknown; its spend reservation remains held' }; return; }
    yield usageEvent(spec, r);
    // The answer as its vendor returned it rides beside the words, where the path keeps one: sent back unchanged, its
    // reasoning sealed in place — and this history only ever grows, so no seal is voided (task row 52).
    history.push({ role: 'assistant', content: r.text, toolCalls: r.calls, ...(r.replay === undefined ? {} : { replay: r.replay }) });
    for (const call of r.calls) {
      yield { type: 'tool', id: '', name: call.name, input: call.input, parent: null };
      const result = call.name === REPORT_TOOL.name ? { ok: true as const, value: 'reported' } : await callRawTool(o, call.name, call.input);
      history.push({ role: 'tool', callId: call.id, name: call.name, output: result.ok ? result.value : result.error, isError: !result.ok });
    }
    const final = finalOutput(r, report);
    if (final !== null) {
      yield final;
      return;
    }
    const next = afterRound(history, { calls: r.calls, nudged });
    if (next === 'end') {
      yield unreportedEnd([unreported, r.text]);
      return;
    }
    nudged = next;
    unreported = r.text;
  }
}

async function* sendRaw(session: Session, input: string, options: { readonly signal: AbortSignal | undefined; readonly report: ReportContext | undefined; readonly invocation: WorkerInvocation | undefined; readonly room: SendOptions['callRoom'] }): AsyncGenerator<WorkerEvent> {
  const binding = options.invocation;
  const supported = binding !== undefined && supportedRawSettlement(session.spec.id, session.provider);
  if (supported) { const opened = binding.opened(); if (!opened.ok) { yield { type: 'error', message: opened.error.message }; return; } }
  try { yield* leg(session, input, options.signal, { report: options.report, invocation: binding, room: options.room }); }
  finally { if (supported) { const closed = binding.closed(); if (!closed.ok) throw closed.error; } }
}

export const rawAdapter = (spec: RawSpec): WorkerAdapter => {
  // An API model gets one user message: markdown headings buy structure the labels already carry, and cost
  // tokens on every turn (A12).
  const capability: Capability = {
    // The daemon runs every tool call itself, past the rule and the card (`raw-tools.ts callRawTool`), and books each
    // model request as it returns. `interrupt` below does nothing — only a leg's own signal ends a round — and nothing
    // steers a turn. Its cap is hard: each call is asked of its request before it is sent, at its most input and output
    // (`mostOf`, `SendOptions.callRoom`), and one that cannot fit is not sent. Its shell runs in the jail with no network
    // past loopback (`raw-tools.ts runCommand`, `jail.ts netFor`); the loop, its file tools and the model calls are the daemon's.
    controls: { stop: 'none', steer: 'none', permissions: 'per-call', usage: 'during-turn', spendCap: 'hard', confinement: 'commands', egress: 'commands' },
    id: spec.id, window: spec.window, toolReliability: 'medium', structuredOutput: true, cacheSemantics: 'automatic', rulesFile: 'AGENTS.md', quota: spec.quota, bootMs: 0, network: 'daemon', screen: 'stream', attach: false, render: asLines,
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
      const session: Session = { spec: { ...spec, model: o.model ?? spec.atSpawn?.() ?? spec.models?.()[0] ?? spec.model }, provider: spec.open(), o, history: [] };
      return {
        id: o.workerId,
        capability,
        send: (input, signal, report, options: SendOptions | undefined) => sendRaw(session, input, { signal, report, invocation: options?.invocation, room: options?.callRoom }),
        interrupt: () => Promise.resolve(),
        close: () => session.provider.close(),
      };
    },
  };
};
