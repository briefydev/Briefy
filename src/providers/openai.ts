// Raw Responses API. Also the shape any OpenAI-compatible endpoint (Ollama) will reuse.
import { observeFetch, SDK_RETRIES, withCoverage, type FetchTransport } from './fetch-observation.js';
import type OpenAI from 'openai';
import { ownNaming, writing, wrote, type Writing, type Wrote } from './calling.js';
import { once, streamOn, type Step } from './stream.js';
import { bareModel, capabilityOf, roomToReason, windowIn } from './models.js';
import { EMPTY_USAGE, parseToolInput, type ReplayBlock, type ChatMessage, type ChatRequest, type Finish, type Image, type LocalServer, type Provider, type StreamEvent, type ToolSpec, type Usage } from './types.js';
import { approxTokens } from '../core/tokens.js';
import { CONTEXT_SETTING } from './local-window.js';
import type { Fault } from '../core/fault.js';

/** One cache key per user keeps OpenAI's automatic prefix cache routed to the same shard. */
const CACHE_KEY = 'briefy-front';

/** The vendor's own root, named: left to the SDK, `OPENAI_BASE_URL` in the environment would move every priced
 *  row onto a server of the developer's own without a word. That server is a candidate of its own (D18). */
export const OPENAI_URL = 'https://api.openai.com/v1';

/** The model the response names. The SDK types it as always there; a compatible server (Ollama, a local stub)
 *  may name none, and an absent one read as a name threw in every turn's `turn.done` (E103, 2026-09-26). */
const servedBy = (r: { readonly model?: unknown }): string | null => (typeof r.model === 'string' && r.model !== '' ? r.model : null);

/** The cache halves of a usage block as the server sent them. Ollama's `/v1/responses` sends `cached_tokens` and no
 *  `cache_write_tokens` at all (ollama 42e911b openai/responses.go:1199): read as none, not as `undefined`, which
 *  turned every sum after it — the leg's usage, the task's spend — into NaN (task row 52). */
const cacheOf = (d: { readonly cached_tokens?: number; readonly cache_write_tokens?: number }): Pick<Usage, 'cacheRead' | 'cacheWrite' | 'cacheKnown'> => ({ cacheRead: d.cached_tokens ?? 0, cacheWrite: d.cache_write_tokens ?? 0, ...(d.cached_tokens === undefined ? { cacheKnown: false as const } : {}) });

/** Whether a model takes reasoning: none to one the price list says takes none, where it is a 400. */
const takesReasoning = (model: string): boolean => capabilityOf(model)?.fastestEffort !== null;

/** The answer's reasoning items that can be sent back statelessly: those carrying their encrypted content, under the
 *  model that served them — none where the answer names no model, as nothing could say whose they are. */
const reasoningOf = (r: OpenAI.Responses.Response): readonly ReplayBlock[] => {
  const model = servedBy(r);
  return model === null ? [] : r.output.flatMap((o) => (o.type === 'reasoning' && typeof o.encrypted_content === 'string' && o.encrypted_content !== '' ? [{ type: 'reasoning' as const, id: o.id, encrypted: o.encrypted_content, summary: o.summary.map((s) => s.text), model }] : []));
};

/** The reasoning a request to `model` sends back: what that same model wrote, where it takes reasoning. Another model's
 *  is left out; its words are already in the assistant's content. */
const reasoningFor = (replay: readonly ReplayBlock[], model: string): OpenAI.Responses.ResponseReasoningItem[] =>
  takesReasoning(model) ? replay.flatMap((b) => (b.type === 'reasoning' && bareModel(b.model) === bareModel(model) ? [{ type: 'reasoning', id: b.id, encrypted_content: b.encrypted, summary: b.summary.map((text) => ({ type: 'summary_text', text })) }] : [])) : [];

/** One request per call: its usage is the context it held, with its answer — the cached part is inside
 *  `input_tokens` on this API. The API names no window; the response names the model that served it. */
const done = (r: OpenAI.Responses.Response, finish: Finish): StreamEvent => ({
  type: 'done',
  finish,
  ...(reasoningOf(r).length === 0 ? {} : { replay: reasoningOf(r) }),
  ...(r.usage ? {} : { usageKnown: false as const }),
  providerTtftMs: null,
  usage: r.usage ? { input: r.usage.input_tokens, output: r.usage.output_tokens, ...cacheOf(r.usage.input_tokens_details) } : { ...EMPTY_USAGE, cacheKnown: false },
  ...(r.usage ? { reading: { context: r.usage.input_tokens + r.usage.output_tokens, window: windowIn(servedBy(r)), model: servedBy(r) } } : {}),
});

/** An answer that wrote its whole cap stopped there: a server on this machine says `completed` then, never `incomplete`
 *  (Ollama, read on its `/v1/responses`). */
const finishOf = (r: OpenAI.Responses.Response): Finish => {
  if (r.usage !== undefined && typeof r.max_output_tokens === 'number' && r.usage.output_tokens >= r.max_output_tokens) return 'length';
  return r.output.some((o) => o.type === 'function_call') ? 'tool' : 'stop';
};

const onFinish = (ev: OpenAI.Responses.ResponseStreamEvent): StreamEvent | null => {
  if (ev.type === 'response.completed') return done(ev.response, finishOf(ev.response));
  if (ev.type === 'response.incomplete') return done(ev.response, 'length');
  if (ev.type === 'response.failed') return { type: 'error', message: ev.response.error?.message ?? 'response failed', usageObservation: { usage: ev.response.usage ? { input: ev.response.usage.input_tokens, output: ev.response.usage.output_tokens, ...cacheOf(ev.response.usage.input_tokens_details) } : null, completeness: ev.response.usage ? 'complete' : 'unknown', terminal: true } };
  if (ev.type === 'error') return { type: 'error', message: ev.message };
  return null;
};

const OWN = { naming: ownNaming, cwd: '' } as const;

/** **A function call the model is writing** (task row 100): an output item opening, its arguments as they come. */
const writingOf = (ev: OpenAI.Responses.ResponseStreamEvent, w: Writing | null): Wrote => {
  if (ev.type === 'response.output_item.added' && ev.item.type === 'function_call') return wrote(writing(ev.output_index, ev.item.call_id, ev.item.name), ev.item.arguments, { ...OWN, now: Date.now() });
  if (w !== null && ev.type === 'response.function_call_arguments.delta' && ev.output_index === w.index) return wrote(w, ev.delta, { ...OWN, now: Date.now() });
  return { writing: ev.type === 'response.output_item.done' ? null : w, out: null };
};

const step = (ev: OpenAI.Responses.ResponseStreamEvent, w: Writing | null): Step<Writing | null> => {
  const call = writingOf(ev, w);
  if (call.out !== null) return { state: call.writing, out: call.out };
  if (ev.type === 'response.output_text.delta') return { state: call.writing, out: { type: 'delta', text: ev.delta } };
  if (ev.type === 'response.output_item.done' && ev.item.type === 'function_call') {
    return { state: call.writing, out: { type: 'tool_call', call: { id: ev.item.call_id, name: ev.item.name, input: parseToolInput(ev.item.arguments) } } };
  }
  return { state: call.writing, out: onFinish(ev) };
};

/** A user turn's content: the text alone, or the pictures (T6) before it as input parts. */
const userContent = (text: string, images: readonly Image[]): string | OpenAI.Responses.ResponseInputMessageContentList =>
  images.length === 0 ? text : [...images.map((i): OpenAI.Responses.ResponseInputImage => ({ type: 'input_image', image_url: `data:${i.mediaType};base64,${i.data}`, detail: 'auto' })), { type: 'input_text', text }];

const toInput = (m: ChatMessage, model: string): OpenAI.Responses.ResponseInputItem[] => {
  switch (m.role) {
    case 'user':
      return [{ role: 'user', content: userContent(m.content, m.images ?? []) }];
    case 'assistant':
      return [
        ...reasoningFor(m.replay ?? [], model),
        ...(m.content === '' ? [] : [{ role: 'assistant' as const, content: m.content }]),
        ...m.toolCalls.map((c) => ({ type: 'function_call' as const, call_id: c.id, name: c.name, arguments: JSON.stringify(c.input) })),
      ];
    case 'tool':
      return [{ type: 'function_call_output', call_id: m.callId, output: m.output }];
  }
};

const toTool = (t: ToolSpec): OpenAI.Responses.FunctionTool => ({
  type: 'function',
  name: t.name,
  description: t.description,
  parameters: t.inputSchema,
  strict: false,
});

/** Reasoning counts toward the cap (openai 7.5.0, responses.d.ts), so a request that reasons keeps room to (row 53). */
const room = (req: ChatRequest): number => (req.effort === 'none' ? req.maxOutputTokens : roomToReason(req.model, req.maxOutputTokens));

/** A request's own size in tokens, as near as can be told before it is sent. */
const sizeOf = (req: ChatRequest): number => approxTokens(`${req.prefix}${JSON.stringify(req.messages)}${JSON.stringify(req.tools)}`);
/** The least room an answer is sent; a request that leaves less does not fit, and its failure says so (`unfitted`). */
const LEAST_ROOM = 16;
/** **What is left of a local server's window** (`LocalServer.said`) once the request is in it. Such a server fills its
 *  window by dropping the start of the conversation and writing on, never by stopping (Ollama, asked a 512-token window:
 *  a 283-token prompt wrote 1,100 tokens and said it completed), so the cap must end the answer first. */
const roomIn = (local: LocalServer | undefined) => (req: ChatRequest): number => {
  const window = local?.said(req.model) ?? null;
  return window === null ? room(req) : Math.max(LEAST_ROOM, Math.min(room(req), window - sizeOf(req)));
};

type Client = { readonly client: OpenAI; readonly fetch: FetchTransport };
async function* streamOpenai(client: () => Promise<Client>, cap: (req: ChatRequest) => number, req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  const base = await client(), observed = observeFetch(base.fetch);
  const scoped = base.client.withOptions({ fetch: observed.fetch });
  const events = streamOn(
    () => Promise.resolve(scoped),
    (c) =>
      c.responses.create(
        {
          model: req.model,
          instructions: req.prefix,
          input: req.messages.flatMap((m) => toInput(m, req.model)),
          tools: req.tools.map(toTool),
          tool_choice: req.toolChoice === 'none' ? 'none' : 'auto',
          max_output_tokens: cap(req),
          // Unstored, reasoning comes back encrypted to resend.
          ...(takesReasoning(req.model) ? { reasoning: { effort: req.effort }, include: ['reasoning.encrypted_content' as const] } : {}),
          store: false,
          prompt_cache_key: CACHE_KEY,
          stream: true,
        },
        signal ? { signal } : {},
      ),
    step,
    null,
  );
  yield* withCoverage(events, observed, (event) => (event.type === 'done' ? { usage: event.usageKnown === false ? null : event.usage, completeness: event.usageKnown === false ? 'unknown' as const : 'complete' as const, terminal: true } : event.usageObservation));
}

/** A failed request larger than the window the server says it runs the model at: that, and the fix, in plain words. */
const unfitted = (window: number | null, req: ChatRequest): Fault | null => {
  const asked = sizeOf(req);
  if (window === null || asked < window) return null;
  const n = (k: number): string => k.toLocaleString('en-US');
  return { what: 'The chat does not fit in this model’s window', why: `${req.model} runs with a ${n(window)}-token window, and this chat needs about ${n(asked)}.`, next: `Start Ollama with ${CONTEXT_SETTING} (or more), or choose a model whose num_ctx is bigger with /use`, fix: null };
};

/** What an answer that ran past its window is said with: the server went on without the start of the conversation. */
const shifted = (model: string, window: number, context: number): StreamEvent => {
  const n = (k: number): string => k.toLocaleString('en-US');
  return { type: 'unmodeled', kind: 'context shift', text: `${model} ran past its ${n(window)}-token window (${n(context)} tokens): its server dropped the start of the conversation to go on, so the rest of this answer was written without it` };
};

/** The answer's reading with the window the server says, where it says one (task row 52); an answer that ran past it,
 *  said; and a failure the window explains. */
async function* windowed(events: AsyncIterable<StreamEvent>, windowOf: LocalServer['window'], req: ChatRequest): AsyncGenerator<StreamEvent> {
  for await (const ev of events) {
    if (ev.type === 'done' && ev.reading !== undefined) {
      const window = await windowOf(req.model);
      if (window !== null && ev.reading.context > window) yield shifted(req.model, window, ev.reading.context);
      yield { ...ev, reading: { ...ev.reading, window } };
    } else if (ev.type === 'error' && ev.fault === undefined) {
      const fault = unfitted(await windowOf(req.model), req);
      yield fault === null ? ev : { ...ev, fault };
    } else yield ev;
  }
}

/** `baseURL` points the same client at any OpenAI-compatible server: Ollama's `/v1`, an endpoint of the
 *  developer's own, or the vendor's root — always given, never left to the environment. `local`: a server on this
 *  machine, and what it says of the window it runs a model at (Ollama, `auth.ts ollamaServer`); the vendor's API says none. */
export const openaiProvider = (apiKey: string, baseURL: string, local?: LocalServer): Provider => {
  const cap = roomIn(local);
  const client = once(() => import('openai').then((m) => { const transport = globalThis.fetch; return { client: new m.default({ apiKey, baseURL, fetch: transport, maxRetries: SDK_RETRIES }), fetch: transport }; }));
  return {
    id: 'openai',
    toolMode: 'dispatch',
    keepsHistory: false,
    outputCap: cap,
    ...(local === undefined ? {} : { local: { ...local, server: baseURL } }),
    stream: (req, signal) => (local === undefined ? streamOpenai(client, cap, req, signal) : windowed(streamOpenai(client, cap, req, signal), local.window, req)),
    close: () => Promise.resolve(),
  };
};
