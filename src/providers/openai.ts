// Raw Responses API. Also the shape any OpenAI-compatible endpoint (Ollama) will reuse.
import { observeFetch, SDK_RETRIES, withCoverage, type FetchTransport } from './fetch-observation.js';
import type OpenAI from 'openai';
import { ownNaming, SAID_EVERY_MS, writing, wrote, type Writing, type Wrote } from './calling.js';
import { pdfsWithin } from './pdf.js';
import { NO_SEARCH } from './search.js';
import { once, streamOn, type Step } from './stream.js';
import { bareModel, capabilityOf, roomToReason, windowIn } from './models.js';
import { EMPTY_USAGE, parseToolInput, type ReplayBlock, type ChatMessage, type ChatRequest, type Finish, type Image, type Pdf, type Provider, type StreamEvent, type ToolSpec, type Usage } from './types.js';
import { isLoopbackUrl } from '../core/hosts.js';
import { approxTokens } from '../core/tokens.js';
import { windowOr, type ModelServer, type ServedWindow } from './local-window.js';
import { withCause, type Fault } from '../core/fault.js';
import { openaiCause } from './cause.js';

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
 *  turned every sum after it — the leg's usage, the task's spend — into NaN. */
const cacheOf = (d: { readonly cached_tokens?: number; readonly cache_write_tokens?: number }): Pick<Usage, 'cacheRead' | 'cacheWrite' | 'cacheKnown'> => ({ cacheRead: d.cached_tokens ?? 0, cacheWrite: d.cache_write_tokens ?? 0, ...(d.cached_tokens === undefined ? { cacheKnown: false as const } : {}) });

/** A usage block as it came over the wire. The SDK types every field as present; a compatible server may leave any out. */
type WireUsage = { readonly input_tokens?: number; readonly output_tokens?: number; readonly input_tokens_details?: Parameters<typeof cacheOf>[0] };

/** The usage a response reports: null where it names no token counts, so a missing count reads as unknown, never 0 or NaN. */
const usageOf = (u: WireUsage | undefined | null): Usage | null =>
  u === undefined || u === null || typeof u.input_tokens !== 'number' || typeof u.output_tokens !== 'number' ? null : { input: u.input_tokens, output: u.output_tokens, ...cacheOf(u.input_tokens_details ?? {}) };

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
const done = (r: OpenAI.Responses.Response, finish: Finish): StreamEvent => {
  const usage = usageOf(r.usage);
  return {
    type: 'done',
    finish,
    ...(reasoningOf(r).length === 0 ? {} : { replay: reasoningOf(r) }),
    ...(usage ? {} : { usageKnown: false as const }),
    providerTtftMs: null,
    usage: usage ?? { ...EMPTY_USAGE, cacheKnown: false },
    ...(usage ? { reading: { context: usage.input + usage.output, window: windowIn(servedBy(r)), model: servedBy(r) } } : {}),
  };
};

/** A failed response's error, with whatever usage it still reports. */
const failed = (r: OpenAI.Responses.Response): StreamEvent => {
  const usage = usageOf(r.usage);
  return { type: 'error', message: r.error?.message ?? 'response failed', ...withCause(openaiCause(r.error?.code)), usageObservation: { usage, completeness: usage ? 'complete' : 'unknown', terminal: true } };
};

/** An answer that wrote its whole cap stopped there: a server on this machine says `completed` then, never `incomplete`
 *  (Ollama, read on its `/v1/responses`). */
const finishOf = (r: OpenAI.Responses.Response): Finish => {
  const output = usageOf(r.usage)?.output;
  if (output !== undefined && typeof r.max_output_tokens === 'number' && output >= r.max_output_tokens) return 'length';
  return r.output.some((o) => o.type === 'function_call') ? 'tool' : 'stop';
};

const onFinish = (ev: OpenAI.Responses.ResponseStreamEvent): StreamEvent | null => {
  if (ev.type === 'response.completed') return done(ev.response, finishOf(ev.response));
  if (ev.type === 'response.incomplete') return done(ev.response, 'length');
  if (ev.type === 'response.failed') return failed(ev.response);
  if (ev.type === 'error') return { type: 'error', message: ev.message, ...withCause(openaiCause(ev.code)) };
  return null;
};

const OWN = { naming: ownNaming, cwd: '' } as const;

/** **A function call the model is writing** (task row 100): an output item opening, its arguments as they come. */
const writingOf = (ev: OpenAI.Responses.ResponseStreamEvent, w: Writing | null): Wrote => {
  if (ev.type === 'response.output_item.added' && ev.item.type === 'function_call') return wrote(writing(ev.output_index, ev.item.call_id, ev.item.name), ev.item.arguments, { ...OWN, now: Date.now() });
  if (w !== null && ev.type === 'response.function_call_arguments.delta' && ev.output_index === w.index) return wrote(w, ev.delta, { ...OWN, now: Date.now() });
  return { writing: ev.type === 'response.output_item.done' ? null : w, out: null };
};

type Event = OpenAI.Responses.ResponseStreamEvent;
type Thinking = Extract<StreamEvent, { type: 'thinking' }>;
/** A stretch of reasoning open in the stream: its output item, and when it was last said. */
type Thought = { readonly index: number; readonly saidAt: number };

/** No server counts its reasoning as it streams, so no count is said. */
const THINKS: Thinking = { type: 'thinking', tokens: 0, ended: false };
const THOUGHT: Thinking = { ...THINKS, ended: true };

/** The output item an event reasons in: one opening, or its text, which Ollama streams as a summary and llama.cpp and
 *  vLLM as reasoning text. Null for any other event. */
const reasonsIn = (ev: Event): number | null => {
  if (ev.type === 'response.output_item.added') return ev.item.type === 'reasoning' ? ev.output_index : null;
  return ev.type === 'response.reasoning_summary_text.delta' || ev.type === 'response.reasoning_text.delta' ? ev.output_index : null;
};

/** **The model reasoning**: its opening, again about once a second while its text comes, so whoever waits hears it is at
 *  work, and its end. The text itself is dropped: it is no part of the answer. `spoke`: the event says something of the
 *  answer, which ends the stretch too, as llama.cpp closes its reasoning item only once the whole answer is written. */
const thoughtOf = (ev: Event, was: Thought | null, { spoke, now }: { readonly spoke: boolean; readonly now: number }): { readonly thought: Thought | null; readonly said: Thinking | null } => {
  const index = reasonsIn(ev);
  if (index !== null) return was !== null && now - was.saidAt < SAID_EVERY_MS ? { thought: { ...was, index }, said: null } : { thought: { index, saidAt: now }, said: THINKS };
  if (was === null) return { thought: null, said: null };
  const ends = spoke || ev.type === 'response.output_item.added' || (ev.type === 'response.output_item.done' && ev.output_index === was.index);
  return ends ? { thought: null, said: THOUGHT } : { thought: was, said: null };
};

/** What an event says of the answer: its words, a call being written or whole, its end. */
const answerOf = (ev: Event, w: Writing | null): Step<Writing | null> => {
  const call = writingOf(ev, w);
  if (call.out !== null) return { state: call.writing, out: call.out };
  if (ev.type === 'response.output_text.delta') return { state: call.writing, out: { type: 'delta', text: ev.delta } };
  if (ev.type === 'response.output_item.done' && ev.item.type === 'function_call') {
    return { state: call.writing, out: { type: 'tool_call', call: { id: ev.item.call_id, name: ev.item.name, input: parseToolInput(ev.item.arguments) } } };
  }
  return { state: call.writing, out: onFinish(ev) };
};

type State = { readonly writing: Writing | null; readonly thought: Thought | null };
const step = (ev: Event, s: State): Step<State> => {
  const answer = answerOf(ev, s.writing);
  const { thought, said } = thoughtOf(ev, s.thought, { spoke: answer.out !== null, now: Date.now() });
  return { state: { writing: answer.state, thought }, before: said, out: answer.out };
};

/** A user turn's content: the text alone, or the pictures (T6) before it as input parts. */
const userContent = (text: string, images: readonly Image[]): string | OpenAI.Responses.ResponseInputMessageContentList =>
  images.length === 0 ? text : [...images.map((i): OpenAI.Responses.ResponseInputImage => ({ type: 'input_image', image_url: `data:${i.mediaType};base64,${i.data}`, detail: 'auto' })), { type: 'input_text', text }];

/** A PDF whole, before its words. The vendor names a size a request may hold, and no count of pages. */
const withPdf = (pdf: Pdf, text: string): OpenAI.Responses.ResponseInputMessageContentList =>
  [{ type: 'input_file', filename: pdf.name, file_data: `data:application/pdf;base64,${pdf.data}` }, { type: 'input_text', text }];

const toInput = (m: ChatMessage, model: string): OpenAI.Responses.ResponseInputItem[] => {
  switch (m.role) {
    case 'user':
      return [{ role: 'user', content: m.pdf === undefined ? userContent(m.content, m.images ?? []) : withPdf(m.pdf, m.content) }];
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
/** The least room an answer is sent; a request that leaves less does not fit (`unfitted`). */
const LEAST_ROOM = 16;
/** Whether a request leaves an answer room in `window`; null is a window not said, where nothing can tell. */
const fits = (window: number | null, req: ChatRequest): boolean => window === null || window - sizeOf(req) >= LEAST_ROOM;
/** **What is left of a model server's window** once the request is in it. One that `drops` fills its window by dropping
 *  the start of the conversation and writing on, never by stopping (Ollama, asked a 512-token window: a 283-token
 *  prompt wrote 1,100 tokens and said it completed), so the cap must end the answer first. Any other counts the request
 *  itself and stops or refuses there (vLLM `get_max_tokens`, llama-server without `--context-shift`), so where the
 *  estimate leaves nothing the cap goes as asked: a few tokens would cut an answer that may fit. */
const roomWith = ({ window, words }: ServedWindow, req: ChatRequest): number =>
  window === null || (words.drops !== true && !fits(window, req)) ? room(req) : Math.max(LEAST_ROOM, Math.min(room(req), window - sizeOf(req)));
/** The same in the window the server last said (`ModelServer.said`). */
const roomIn = (server: ModelServer | undefined) => (req: ChatRequest): number => (server === undefined ? room(req) : roomWith(server.said(req.model), req));

type Client = { readonly client: OpenAI; readonly fetch: FetchTransport };
async function* streamOpenai(client: () => Promise<Client>, cap: number, req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  const base = await client(), observed = observeFetch(base.fetch);
  const scoped = base.client.withOptions({ fetch: observed.fetch });
  const events = streamOn(
    () => Promise.resolve(scoped),
    (c) =>
      c.responses.create(
        {
          model: req.model,
          instructions: req.search === undefined ? req.prefix : `${req.prefix}\n\n${NO_SEARCH}`,
          input: req.messages.flatMap((m) => toInput(m, req.model)),
          tools: req.tools.map(toTool),
          tool_choice: req.toolChoice === 'none' ? 'none' : 'auto',
          max_output_tokens: cap,
          // Unstored, reasoning comes back encrypted to resend.
          ...(takesReasoning(req.model) ? { ...(req.effort === undefined ? {} : { reasoning: { effort: req.effort } }), include: ['reasoning.encrypted_content' as const] } : {}),
          store: false,
          prompt_cache_key: CACHE_KEY,
          stream: true,
        },
        signal ? { signal } : {},
      ),
    step,
    { writing: null, thought: null },
  );
  yield* withCoverage(events, observed, (event) => (event.type === 'done' ? { usage: event.usageKnown === false ? null : event.usage, completeness: event.usageKnown === false ? 'unknown' as const : 'complete' as const, terminal: true } : event.usageObservation));
}

/** A request that leaves no room in the window the server says it runs the model at: that, and the fix, in plain words. */
const unfitted = ({ window, words }: ServedWindow, req: ChatRequest): Fault | null => {
  if (window === null || fits(window, req)) return null;
  const asked = sizeOf(req);
  const n = (k: number): string => k.toLocaleString('en-US');
  const next = [words.fix, 'choose a model with a bigger window with /use'].filter((w) => w !== '').join(', or ');
  return { what: 'The chat does not fit in this model’s window', why: `${req.model} runs with a ${n(window)}-token window, and this chat needs about ${n(asked)}.`, next: `${next.charAt(0).toUpperCase()}${next.slice(1)}`, fix: null };
};

/** What an answer that ran past its window is said with: the server went on without the start of the conversation. */
const shifted = (model: string, window: number, context: number): StreamEvent => {
  const n = (k: number): string => k.toLocaleString('en-US');
  return { type: 'unmodeled', kind: 'context shift', text: `${model} ran past its ${n(window)}-token window (${n(context)} tokens): its server dropped the start of the conversation to go on, so the rest of this answer was written without it` };
};

/** Each answer with a reading: one whose usage the server did not report is read at its estimated size, as with none its
 *  conversation would never be seen to fill. Its usage stays unknown. */
async function* measured(events: AsyncIterable<StreamEvent>, req: ChatRequest): AsyncGenerator<StreamEvent> {
  let written = '';
  for await (const ev of events) {
    if (ev.type === 'delta') written += ev.text;
    else if (ev.type === 'tool_call') written += JSON.stringify(ev.call.input);
    yield ev.type === 'done' && ev.reading === undefined ? { ...ev, reading: { context: sizeOf(req) + approxTokens(written), window: windowIn(req.model), model: null } } : ev;
  }
}

/** The answer's reading with the window the server says, where it says one, else the price list's for the model that
 *  served it where the server's words let it stand in (`windowOr`); an answer that ran past the server's own window,
 *  said; and a failure the server's window explains. */
async function* windowed(events: AsyncIterable<StreamEvent>, windowOf: ModelServer['windowOf'], req: ChatRequest): AsyncGenerator<StreamEvent> {
  for await (const ev of events) {
    if (ev.type === 'done' && ev.reading !== undefined) {
      const { reading } = ev;
      const served = await windowOf(req.model);
      // A server that cut the request down to its window reports only what it kept, within the window.
      const asked = sizeOf(req);
      if (served.window !== null && (reading.context > served.window || asked >= served.window)) yield shifted(req.model, served.window, Math.max(reading.context, asked));
      yield { ...ev, reading: { ...reading, window: windowOr(served, reading.window) } };
    } else if (ev.type === 'error' && ev.fault === undefined) {
      const fault = unfitted(await windowOf(req.model, true), req);
      yield fault === null ? ev : { ...ev, fault };
    } else yield ev;
  }
}

/** **A request that leaves no room to answer in the window of a server that `drops`** is not sent: the server would drop
 *  the start of the conversation and stop at once. The window is asked again first, as the server may run the model at
 *  another since. */
async function* sendable(req: ChatRequest, server: ModelServer | undefined, send: (cap: number) => AsyncIterable<StreamEvent>): AsyncGenerator<StreamEvent> {
  const said = server?.said(req.model);
  if (server === undefined || said?.words.drops !== true || fits(said.window, req)) {
    yield* send(roomIn(server)(req));
    return;
  }
  const served = await server.windowOf(req.model, true);
  const fault = unfitted(served, req);
  if (fault === null) yield* send(roomWith(served, req));
  // A worker's leg reads the words alone, so they carry the fix too.
  else yield { type: 'error', message: `${fault.what}: ${fault.why} ${fault.next}.`, fault };
}

/** The SDK's own limit on a request without headers, as long as a timer can hold: it has no word for none. */
const NO_LIMIT_MS = 2_147_483_647;
/** Bun's fetch ends a request whose headers are not in after five minutes, unless its own `timeout` option is off. */
const NO_HEADER_LIMIT = { timeout: false } as const;
const unhurried = (transport: FetchTransport): FetchTransport => (input, init) => transport(input, { ...init, ...NO_HEADER_LIMIT });

/** `baseURL` points the same client at any OpenAI-compatible server: Ollama's `/v1`, an endpoint of the
 *  developer's own, or the vendor's root — always given, never left to the environment. `server`: where that is a model
 *  server (`server-window.ts`), whose last said window bounds an answer's room; the vendor's API is none. */
export const openaiProvider = (apiKey: string, baseURL: string, server?: ModelServer): Provider => {
  const cap = roomIn(server);
  const slow = server !== undefined && (server.local !== undefined || isLoopbackUrl(baseURL));
  const client = once(() => import('openai').then((m) => { const transport = slow ? unhurried(globalThis.fetch) : globalThis.fetch; return { client: new m.default({ apiKey, baseURL, fetch: transport, maxRetries: SDK_RETRIES, ...(slow ? { timeout: NO_LIMIT_MS } : {}) }), fetch: transport }; }));
  return {
    id: 'openai',
    toolMode: 'dispatch',
    keepsHistory: false,
    outputCap: cap,
    ...(server === undefined ? {} : { windowSaid: (model: string) => server.said(model).window }),
    ...(server?.local === undefined ? {} : { local: { ...server.local, server: baseURL } }),
    ...(slow ? { slowToStart: true as const } : {}),
    stream: (asked, signal) => {
      // A model server is not known to take a PDF: it is told so in the file's place.
      const req = server === undefined ? asked : { ...asked, messages: pdfsWithin(asked.messages, 0) };
      const sent = sendable(req, server, (room) => streamOpenai(client, room, req, signal));
      return server === undefined ? sent : windowed(measured(sent, req), server.windowOf, req);
    },
    close: () => Promise.resolve(),
  };
};
