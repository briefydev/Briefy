// One headless turn of the vendor's CLI, as the SDK hands it over (P1). It is written against the vendor's own
// published message types on **2026-09-08** — the compiler is the judge that it still matches the contract, and
// a version that changes the shape breaks this file rather than the gate that reads it (R23: a dated vendor
// fact, asserted rather than assumed).
//
// It carries the four things the accept lines are about: the session's id (what `--resume` opens a terminal
// on), a tool call and the one line its answer came back as, a question with the options the model offered,
// and a result with the turn's usage. **No hook is anywhere in it**: headless there is no hook to fire, so a
// question or a permission arriving from anywhere but this stream would be visible as an absence here.
import type { NonNullableUsage, SDKMessage } from '@anthropic-ai/claude-agent-sdk';

export const SESSION_ID = 'ffb8f1e6-2f0c-4d0a-9a83-0b5a01ee7b21';
export const TOOL_USE_ID = 'toolu_01BashCheck';
export const ASK_USE_ID = 'toolu_01AskWhich';
export const CONTEXT_TOKENS = 18_400;
export const INPUT_TOKENS = 400;
export const CACHE_READ = 18_000;
export const OUTPUT_TOKENS = 260;
export const COST_USD = 0.0312;

const MODEL = 'claude-opus-5';
const WINDOW = 200_000;
const MAX_OUTPUT = 64_000;
const uuid = (n: string): `${string}-${string}-${string}-${string}-${string}` => `00000000-0000-4000-8000-00000000000${n}`;

const usage: NonNullableUsage = {
  input_tokens: INPUT_TOKENS,
  output_tokens: OUTPUT_TOKENS,
  cache_read_input_tokens: CACHE_READ,
  cache_creation_input_tokens: 0,
  cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
  fallback_credit: { status: { type: 'not_applied', reason: 'not_enabled' } },
  inference_geo: 'unknown',
  iterations: [],
  output_tokens_details: { thinking_tokens: 0 },
  server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
  service_tier: 'standard',
  speed: 'standard',
};

/** The four fields the vendor's message type carries that nothing here reads: a fixture must still name them,
 *  and naming them once says plainly which parts of the contract this stream is not about. */
const UNREAD = { container: null, context_management: null, diagnostics: null, stop_details: null } as const;

/** The report the worker ends on: what the runner judges the task by, off the stream and not off a file. */
const REPORT = { kind: 'report', summary: 'the limiter now runs on the retry path', changes: [], decisions: [], open_questions: [], lessons: [], confidence: 1, done_when: [], findings: [] };

export const HEADLESS_TURN: readonly SDKMessage[] = [
  {
    type: 'assistant',
    uuid: uuid('1'),
    session_id: SESSION_ID,
    parent_tool_use_id: null,
    message: { ...UNREAD, id: 'msg_01', type: 'message', role: 'assistant', model: MODEL, stop_reason: null, stop_sequence: null, usage, content: [{ type: 'tool_use', id: TOOL_USE_ID, name: 'Bash', input: { command: 'npm run check' } }] },
  },
  {
    type: 'user',
    uuid: uuid('2'),
    session_id: SESSION_ID,
    parent_tool_use_id: null,
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: TOOL_USE_ID, content: [{ type: 'text', text: '874 tests / 160 files passed\n0 clones\n' }] }] },
  },
  {
    type: 'assistant',
    uuid: uuid('3'),
    session_id: SESSION_ID,
    parent_tool_use_id: null,
    message: {
      ...UNREAD,
      id: 'msg_02',
      type: 'message',
      role: 'assistant',
      model: MODEL,
      stop_reason: null,
      stop_sequence: null,
      usage,
      content: [{ type: 'tool_use', id: ASK_USE_ID, name: 'AskUserQuestion', input: { questions: [{ question: 'Which limiter should the retry path use?', header: 'Limiter', options: [{ label: 'the shared token bucket', description: 'one budget for every route' }, { label: 'a per-route bucket', description: 'retries cannot starve uploads' }] }] } }],
    },
  },
  {
    type: 'result',
    subtype: 'success',
    uuid: uuid('4'),
    session_id: SESSION_ID,
    duration_ms: 9_000,
    duration_api_ms: 8_100,
    is_error: false,
    num_turns: 2,
    result: JSON.stringify(REPORT),
    stop_reason: 'end_turn',
    total_cost_usd: COST_USD,
    usage,
    modelUsage: { [MODEL]: { inputTokens: INPUT_TOKENS, outputTokens: OUTPUT_TOKENS, cacheReadInputTokens: CACHE_READ, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: COST_USD, contextWindow: WINDOW, maxOutputTokens: MAX_OUTPUT } },
    permission_denials: [],
    structured_output: REPORT,
  },
];

/** **The first turn of a resumed session, at #477's figures** (S161): a parked worker reopened with `--resume` made one
 *  request of $0.2312 — 11,560 output tokens on Opus 5.5 — and its result said $1.7312. The SDK's own word on that total
 *  (`sdk.d.ts` `SDKResultSuccess.total_cost_usd`): a resumed session "continues from the total its transcript saved,
 *  when it has one (so the first result already carries the earlier turns)" — the $1.50 its earlier turns had billed. */
export const RESUMED_TURN_USD = 0.2312;
export const RESUMED_TOTAL_USD = 1.7312;
const RESUMED_MODEL = 'claude-opus-5-5';
const RESUMED_OUTPUT = 11_560;
const RESUMED_USAGE: NonNullableUsage = { ...usage, input_tokens: 0, output_tokens: RESUMED_OUTPUT, cache_read_input_tokens: 0 };
export const RESUMED_TURN: readonly SDKMessage[] = [
  {
    type: 'assistant',
    uuid: uuid('5'),
    session_id: SESSION_ID,
    parent_tool_use_id: null,
    message: { ...UNREAD, id: 'msg_r1', type: 'message', role: 'assistant', model: RESUMED_MODEL, stop_reason: 'end_turn', stop_sequence: null, usage: RESUMED_USAGE, content: [{ type: 'text', text: 'carried on', citations: null }] },
  },
  {
    type: 'result',
    subtype: 'success',
    uuid: uuid('6'),
    session_id: SESSION_ID,
    duration_ms: 4_000,
    duration_api_ms: 3_600,
    is_error: false,
    num_turns: 1,
    result: JSON.stringify(REPORT),
    stop_reason: 'end_turn',
    total_cost_usd: RESUMED_TOTAL_USD,
    usage: RESUMED_USAGE,
    modelUsage: { [RESUMED_MODEL]: { inputTokens: 0, outputTokens: RESUMED_OUTPUT, cacheReadInputTokens: 0, cacheCreationInputTokens: 0, webSearchRequests: 0, costUSD: RESUMED_TOTAL_USD, contextWindow: WINDOW, maxOutputTokens: MAX_OUTPUT } },
    permission_denials: [],
    structured_output: REPORT,
  },
];
