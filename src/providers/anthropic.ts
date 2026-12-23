// Raw Messages API: a cache breakpoint on the prefix, and one on the conversation's tail. Through the SDK's beta door:
// old tool outputs are cleared by the API's context editing, which only that door takes (task row 52).
import type Anthropic from '@anthropic-ai/sdk';
import { capabilityOf, roomToReason, windowIn } from './models.js';
import { ownNaming, writingStep, type Writing } from './calling.js';
import { pdfsWithin } from './pdf.js';
import { once, streamOn, type Step } from './stream.js';
import { observeFetch, SDK_RETRIES, withCoverage, type FetchTransport } from './fetch-observation.js';
import { EMPTY_USAGE, parseToolInput, type ChatMessage, type ChatRequest, type Finish, type Image, type Pdf, type Provider, type ReplayBlock, type StreamEvent, type ToolSpec, type Usage } from './types.js';

/** The block the stream is assembling, as far as it has come: a call's JSON arrives in pieces, a thinking block's
 *  seal in one `signature_delta` just before it closes, and its running estimate (`THOUGHT_COUNT`) in each delta. */
type Open =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'tool_use'; readonly id: string; readonly name: string; readonly json: string }
  | { readonly type: 'thinking'; readonly thinking: string; readonly signature: string; readonly tokens: number }
  | { readonly type: 'redacted_thinking'; readonly data: string };
/** `model`: the one the vendor says served the request (`message_start`); `blocks`: the answer so far, in order. */
type State = { readonly usageEnded: boolean; readonly usage: Usage; readonly open: Open | null; readonly blocks: readonly ReplayBlock[]; readonly finish: Finish; readonly model: string | null; /** The call being written, as it was last said (task row 100). */ readonly writing: Writing | null };

type Params = Anthropic.Beta.Messages.MessageCreateParamsStreaming;
type MessageParam = Anthropic.Beta.BetaMessageParam;

/** No cache count: null, or the field left out — JSON from a server that omits it reads as undefined. */
const noCacheCount = (u: { readonly cache_read_input_tokens?: number | null }): boolean => (u.cache_read_input_tokens ?? null) === null;

/** A start with no cache count is an unknown cache (`Usage.cacheKnown`), until a delta sends one. */
const fromStart = (u: Anthropic.Beta.BetaUsage): Usage => ({
  input: u.input_tokens,
  output: u.output_tokens,
  cacheRead: u.cache_read_input_tokens ?? 0,
  cacheWrite: u.cache_creation_input_tokens ?? 0,
  ...(noCacheCount(u) ? { cacheKnown: false as const } : {}),
});

/** The open block with a delta added: the words, the call's next piece of JSON, the reasoning, its seal. */
const grown = (open: Open | null, d: Anthropic.Beta.BetaRawContentBlockDelta): Open | null => {
  if (open === null) return null;
  if (open.type === 'thinking') return grownThought(open, d);
  if (d.type === 'text_delta' && open.type === 'text') return { ...open, text: open.text + d.text };
  if (d.type === 'input_json_delta' && open.type === 'tool_use') return { ...open, json: open.json + d.partial_json };
  return open;
};

/** A thought with a delta added: its reasoning and the estimate's increment, or its seal. */
const grownThought = (open: Extract<Open, { type: 'thinking' }>, d: Anthropic.Beta.BetaRawContentBlockDelta): Open => {
  if (d.type === 'thinking_delta') return { ...open, thinking: open.thinking + d.thinking, tokens: open.tokens + (d.estimated_tokens ?? 0) };
  return d.type === 'signature_delta' ? { ...open, signature: open.signature + d.signature } : open;
};

/** A piece of the answer said as it comes, and a thought's estimate (`THOUGHT_COUNT`) each time it grows. */
const onDelta = (ev: Anthropic.Beta.BetaRawContentBlockDeltaEvent, s: State): Step<State> => {
  const open = grown(s.open, ev.delta);
  if (ev.delta.type === 'text_delta') return { state: { ...s, open }, out: { type: 'delta', text: ev.delta.text } };
  const counted = open?.type === 'thinking' && s.open?.type === 'thinking' && open.tokens > s.open.tokens;
  return { state: { ...s, open }, out: counted ? { type: 'thinking', tokens: open.tokens, ended: false } : null };
};

/** A block the stream opens, of the kinds an answer here holds; any other kind is not kept. */
const opened = (b: Anthropic.Beta.BetaRawContentBlockStartEvent['content_block']): Open | null => {
  if (b.type === 'text') return { type: 'text', text: b.text };
  if (b.type === 'tool_use') return { type: 'tool_use', id: b.id, name: b.name, json: '' };
  if (b.type === 'thinking') return { type: 'thinking', thinking: b.thinking, signature: b.signature, tokens: 0 };
  if (b.type === 'redacted_thinking') return { type: 'redacted_thinking', data: b.data };
  return null;
};

/** A thinking block, sealed or redacted: the model thinking, said as such (task row 98) — its start, the vendor's running
 *  estimate as it grows, and its end. */
const thinks = (open: Open | null): boolean => open?.type === 'thinking' || open?.type === 'redacted_thinking';

const onStart = (ev: Anthropic.Beta.BetaRawContentBlockStartEvent, s: State): Step<State> => {
  const open = opened(ev.content_block);
  return { state: { ...s, open }, out: thinks(open) ? { type: 'thinking', tokens: 0, ended: false } : null };
};

/** A closed block as it is sent back — or not at all: an empty text is refused by the API and says nothing, and a
 *  thinking block that closed with no seal was cut off before its end — one sent back with none is refused, and a
 *  block dropped from the end voids none before it (preserved thinking, read 2026-10-03). */
const closed = (open: Open): ReplayBlock | null => {
  switch (open.type) {
    case 'text':
      return open.text === '' ? null : open;
    case 'tool_use':
      return { type: 'tool_use', id: open.id, name: open.name, input: parseToolInput(open.json) };
    case 'thinking':
      // The estimate was the screen's; the block goes back as the API sent it.
      return open.signature === '' ? null : { type: 'thinking', thinking: open.thinking, signature: open.signature };
    case 'redacted_thinking':
      return open;
  }
};

/** A block closes: kept in the answer, a call said as one, and a thought said to be over. */
const onStop = (s: State): Step<State> => {
  const block = s.open === null ? null : closed(s.open);
  const state = { ...s, open: null, blocks: block === null ? s.blocks : [...s.blocks, block] };
  if (block?.type === 'tool_use') return { state, out: { type: 'tool_call', call: { id: block.id, name: block.name, input: block.input } } };
  return { state, out: thinks(s.open) ? { type: 'thinking', tokens: s.open?.type === 'thinking' ? s.open.tokens : 0, ended: true } : null };
};

const finishOf = (reason: string | null): Finish => (reason === 'max_tokens' ? 'length' : reason === 'tool_use' ? 'tool' : reason === null ? 'unknown' : 'stop');

const onMessageDelta = (ev: Anthropic.Beta.BetaRawMessageDeltaEvent, s: State): Step<State> => {
  const usage: Usage = { input: s.usage.input, output: ev.usage.output_tokens, cacheRead: ev.usage.cache_read_input_tokens ?? s.usage.cacheRead, cacheWrite: ev.usage.cache_creation_input_tokens ?? s.usage.cacheWrite, ...(s.usage.cacheKnown === false && noCacheCount(ev.usage) ? { cacheKnown: false as const } : {}) };
  return { state: { ...s, usageEnded: true, finish: finishOf(ev.delta.stop_reason), usage }, out: { type: 'alive', usageObservation: { usage, completeness: 'partial' } } };
};

/** The call the model is writing, said as it grows (task row 100), beside whatever the block itself says — a block's
 *  own word is a piece of the answer or the call whole, never both with one of these. */
const withCall = (base: Step<State>, ev: Anthropic.Beta.BetaRawMessageStreamEvent, s: State): Step<State> => {
  const call = writingStep(ev, s.writing, { naming: ownNaming, cwd: '', now: Date.now() });
  return { state: { ...base.state, writing: call.writing }, out: base.out ?? call.out };
};

const step = (ev: Anthropic.Beta.BetaRawMessageStreamEvent, s: State): Step<State> => {
  switch (ev.type) {
    case 'message_start':
      return { state: { ...s, usage: fromStart(ev.message.usage), model: ev.message.model }, out: { type: 'alive', usageObservation: { usage: fromStart(ev.message.usage), completeness: 'partial' } } };
    case 'content_block_start':
      return withCall(onStart(ev, s), ev, s);
    case 'content_block_delta':
      return withCall(onDelta(ev, s), ev, s);
    case 'content_block_stop':
      return withCall(onStop(s), ev, s);
    case 'message_delta':
      return onMessageDelta(ev, s);
    case 'message_stop':
      // One request per call: its usage is the context it held, with its answer. The answer
      // goes back as it came, its reasoning sealed in place (`ReplayBlock`).
      return { state: s, out: { type: 'done', usage: s.usage, usageObservation: { usage: s.usage, completeness: s.usageEnded && s.usage.cacheKnown !== false ? 'complete' : 'partial', terminal: true }, ...(s.model === null ? { usageKnown: false as const } : {}), finish: s.finish, providerTtftMs: null, reading: { context: s.usage.input + s.usage.cacheRead + s.usage.cacheWrite + s.usage.output, window: windowIn(s.model), model: s.model }, replay: s.blocks } };
    default:
      // An event of a kind not named above says nothing and changes nothing. The SDK hands on every named event since
      // 0.136.0 ("yield server-sent events with unrecognized event names"; `core/streaming.js` fromSSEResponse, read in
      // 1.8.0 on 2026-11-16), where 0.131.0 let only these six through: with no answer here for one, the kernel
      // (`stream.ts reduceStream`) read a step that was not there and ended a good answer as an error.
      return { state: s, out: null };
  }
};

/** **What a request asks of the model's reasoning: only what the price table says the model takes** (R23; task row 52)
 *  — the dated table's row, else the fetched list's (task row 63). A model with no effort there — `null` — gets neither
 *  an effort nor adaptive thinking: the API refuses both on it (the vendor's model table, read 2026-10-03), and
 *  raw-anthropic's first model is one, so every request it sent was refused. "As fast as it goes" — 'none', 'minimal' —
 *  has no equivalent here, and `thinking: disabled` is refused (400) on the current models at every effort: it is the
 *  fastest effort the table names, or, on a model nothing has described, nothing at all — the model's own default,
 *  which every model takes. No effort asked is the model's own level: a described model is still asked to think, as some
 *  that can do not unless told, and one nothing has described is asked nothing. */
const reasoning = (req: ChatRequest): Pick<Params, 'thinking' | 'output_config'> => {
  const fastest = capabilityOf(req.model)?.fastestEffort;
  if (fastest === null) return {};
  if (req.effort === undefined) return fastest === undefined ? {} : { thinking: { type: 'adaptive' } };
  const effort = req.effort === 'none' || req.effort === 'minimal' ? fastest : req.effort;
  return effort === undefined || effort === 'none' || effort === 'minimal' ? {} : { thinking: { type: 'adaptive' }, output_config: { effort } };
};

/** **Room to think** (task row 53): thinking counts toward `max_tokens` — "a hard limit on total output (thinking plus
 *  response text)"; "A `max_tokens` sized for a response with no thinking is often too small" (the effort and thinking
 *  docs, read 2026-10-03). Every request to a model with an effort in the table asks for thinking (`reasoning`) — Opus
 *  5.5 cannot turn it off, and this path turns it off on none — so a cap sized for the answer alone (the judge's eight
 *  tokens, an acknowledgement's sixty) can end the call inside its thinking, with no word said. Such a request asks at
 *  least the room the table gives its model (`outputRoom`). The answer stays as short as asked: the prompt asks for its
 *  shape ("Answer with exactly one of these words and nothing else"), and the cap is a backstop the model never sees. */
const room = (req: ChatRequest): number => (reasoning(req).thinking === undefined ? req.maxOutputTokens : roomToReason(req.model, req.maxOutputTokens));

/** A user turn's content: the text alone, or the pictures (T6) before it as blocks. */
export const userBlocks = (text: string, images: readonly Image[]): string | Anthropic.Messages.ContentBlockParam[] =>
  images.length === 0 ? text : [...images.map((i): Anthropic.Messages.ImageBlockParam => ({ type: 'image', source: { type: 'base64', media_type: i.mediaType, data: i.data } })), { type: 'text', text }];

/** The pages of PDF one request takes: 600, or 100 where the model's window is under a million tokens (the vendor's PDF
 *  guide) or is not known. */
const PDF_PAGES = { wide: 600, other: 100, wideFrom: 1_000_000 } as const;
const pdfPages = (model: string): number => ((windowIn(model) ?? 0) >= PDF_PAGES.wideFrom ? PDF_PAGES.wide : PDF_PAGES.other);

/** A PDF goes before its words, as the vendor asks. */
const withPdf = (pdf: Pdf, text: string): Anthropic.Beta.BetaContentBlockParam[] =>
  [{ type: 'document', title: pdf.name, source: { type: 'base64', media_type: 'application/pdf', data: pdf.data } }, { type: 'text', text }];

/** An answer this path kept no copy of — one from before it kept them, or one the front's turn let go — from its
 *  words and its calls. Every answer it streams goes back as it came instead (`ReplayBlock`). */
const rebuilt = (m: Extract<ChatMessage, { role: 'assistant' }>): Anthropic.Beta.BetaContentBlockParam[] => [
  ...(m.content === '' ? [] : [{ type: 'text' as const, text: m.content }]),
  ...m.toolCalls.map((c) => ({ type: 'tool_use' as const, id: c.id, name: c.name, input: c.input })),
];

/** A replay this vendor wrote; another vendor's answer is rebuilt from its words and calls. */
const ownReplay = (replay: readonly ReplayBlock[] | undefined): Anthropic.Beta.BetaContentBlockParam[] | undefined => {
  const own = replay?.flatMap((b) => (b.type === 'reasoning' ? [] : [b]));
  return own === undefined || own.length !== replay?.length ? undefined : own;
};

/** Consecutive tool results must share one user message, or the model stops calling tools in parallel. */
const toMessages = (messages: readonly ChatMessage[]): MessageParam[] => {
  const out: MessageParam[] = [];
  for (const m of messages) {
    if (m.role === 'user') out.push({ role: 'user', content: m.pdf === undefined ? userBlocks(m.content, m.images ?? []) : withPdf(m.pdf, m.content) });
    else if (m.role === 'assistant') out.push({ role: 'assistant', content: ownReplay(m.replay) ?? rebuilt(m) });
    else {
      const block: Anthropic.Beta.BetaToolResultBlockParam = { type: 'tool_result', tool_use_id: m.callId, content: m.output, is_error: m.isError };
      const last = out.at(-1);
      if (last?.role === 'user' && Array.isArray(last.content)) last.content.push(block);
      else out.push({ role: 'user', content: [block] });
    }
  }
  return out;
};

const toTool = (t: ToolSpec): Anthropic.Beta.BetaTool => ({ name: t.name, description: t.description, input_schema: { ...t.inputSchema, type: 'object' } });

/** **The conversation's own breakpoint** (task row 52): the API's automatic one, on the request's last block, beside
 *  the prefix's — two of the four it allows, both five-minute, so the longer-lives-first order holds. With the prefix's
 *  alone every round of a tool loop paid for the whole conversation again; with it, a round reads all before it from
 *  the cache and writes only what it added. Only on a request a round can follow: one that may call no tool (an aside,
 *  a closing round) would pay the write premium on bytes that nothing reads back. */
const tail = (req: ChatRequest): Pick<Params, 'cache_control'> => (req.tools.length > 0 && req.toolChoice !== 'none' ? { cache_control: { type: 'ephemeral' } } : {});

const CONTEXT_EDITING = 'context-management-2025-06-27';

/** **The oldest tool outputs, cleared by the API** (task row 52): the count `workers/mask.ts` would have masked, in
 *  the same steps so the cache holds between them, cleared before the model reads the request — where it voids
 *  nothing, as an output edited on our side voids every thinking block after it. The API is stateless here: each
 *  request it clears the oldest results down to `keep`, once more than the trigger stand — met by construction.
 *  Its reference bounds `keep` at 0 and a tool-use trigger at 1, and ties neither to the other (read 2026-10-03). */
const clearing = (req: ChatRequest): Pick<Params, 'context_management'> => {
  const clear = req.clearOutputs ?? 0;
  if (clear === 0) return {};
  const keep = req.messages.filter((m) => m.role === 'tool').length - clear;
  return { context_management: { edits: [{ type: 'clear_tool_uses_20250919', trigger: { type: 'tool_uses', value: keep }, keep: { type: 'tool_uses', value: keep } }] } };
};

/** **The model's thought, counted as it goes** (the owner, 2026-12-16: the chat's row said `Deep in thought` for 7 min 41
 *  s, "a person cannot tell thinking from stuck"): with this beta each `thinking_delta` of a thought whose words are not
 *  shown carries the increment of a running estimate — "a deliberately lossy display hint" (@anthropic-ai/sdk 1.8.0
 *  `BetaThinkingDelta.estimated_tokens`), the one the CLI sums into its own `thinking_tokens` "for spinners/pills"
 *  (Agent SDK 0.3.325). Without it the stream sends only pings while the model thinks. */
const THOUGHT_COUNT = 'thinking-token-count-2026-05-13';

/** The betas a request needs: the clearing's, and the thought's count where it thinks. */
const betas = (req: ChatRequest): Pick<Params, 'betas'> => {
  const asked = [...(clearing(req).context_management === undefined ? [] : [CONTEXT_EDITING]), ...(reasoning(req).thinking === undefined ? [] : [THOUGHT_COUNT])];
  return asked.length === 0 ? {} : { betas: asked };
};

/** Each call through a client of its own whose one fetch is observed (`fetch-observation.ts`), as the Responses path's
 *  is: its terminal usage then says whether one request carried it, which a raw route's claim settles on. */
type Client = { readonly client: Anthropic; readonly fetch: FetchTransport };
async function* streamAnthropic(client: () => Promise<Client>, req: ChatRequest, signal?: AbortSignal): AsyncGenerator<StreamEvent> {
  const base = await client(), observed = observeFetch(base.fetch);
  const events = streamOn(
    () => Promise.resolve(base.client.withOptions({ fetch: observed.fetch })),
    (c) =>
      c.beta.messages.create(
        {
          model: req.model,
          max_tokens: room(req),
          // The API refuses an empty text block, and a pick's one-word question has no prefix (`answers.ts`).
          ...(req.prefix === '' ? {} : { system: [{ type: 'text' as const, text: req.prefix, cache_control: { type: 'ephemeral' as const } }] }),
          messages: toMessages(pdfsWithin(req.messages, pdfPages(req.model))),
          tools: req.tools.map(toTool),
          ...(req.toolChoice === 'none' && req.tools.length > 0 ? { tool_choice: { type: 'none' as const } } : {}),
          ...tail(req),
          ...clearing(req),
          ...reasoning(req),
          ...betas(req),
          stream: true,
        },
        signal ? { signal } : {},
      ),
    step,
    { usageEnded: false, usage: EMPTY_USAGE, open: null, blocks: [], finish: 'unknown', model: null, writing: null },
  );
  yield* withCoverage(events, observed, (event) => event.usageObservation);
}

export const anthropicProvider = (apiKey: string): Provider => {
  const client = once(() => import('@anthropic-ai/sdk').then((m) => { const transport = globalThis.fetch; return { client: new m.default({ apiKey, fetch: transport, maxRetries: SDK_RETRIES }), fetch: transport }; }));
  return {
    id: 'anthropic',
    toolMode: 'dispatch',
    keepsHistory: false,
    clearsOutputs: true,
    outputCap: room,
    stream: (req, signal) => streamAnthropic(client, req, signal),
    close: () => Promise.resolve(),
  };
};
