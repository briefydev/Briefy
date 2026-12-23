// Usage accounting shared by the two headless worker transports.
import type { SDKMessage } from '@anthropic-ai/claude-agent-sdk';
import { wroteItself } from '../providers/claude-compacted.js';
import { addUsage, EMPTY_USAGE, modelUsageDelta, vendorUsage, type ModelTotals, type Usage } from '../providers/types.js';
import { costUsd } from '../providers/models.js';
import { windowOf } from '../providers/claude-session.js';
import type { WorkerEvent } from './adapter.js';
import type { WorkerUsageSettlement } from '../core/worker-usage.js';
import type { Marks } from './claude-stream.js';

/** **Whether this turn's dollars were billed** (task row 75). The CLI prices every turn at list price, a plan's too
 *  (`costBasis: 'list'`), and Anthropic says that figure "isn't relevant for billing purposes" on Pro and Max. On the
 *  owner's Max login, 2026-10-06: init `apiKeySource: 'none'`, rate limit `isUsingOverage: false`, and the turn still
 *  reported $0.011. Booked as spent, that was a $5 goal and a $25 day of money nobody paid. Billed is an API key, or
 *  a plan drawing its extra usage; a session that has not said yet is billed, because a ceiling should err on money. */
export const paid = (s: Marks): boolean => s.key !== false || s.credits === true;

/** The login and the plan's state, off the two messages that say them (row 75). `'oauth'` is a legacy name for a
 *  plan login that current CLIs no longer send; the env scrub keeps every cloud provider's login out of a worker. */
export const billingOf = (m: SDKMessage, s: Marks): void => {
  if (m.type === 'system' && m.subtype === 'init') s.key = m.apiKeySource !== 'none' && m.apiKeySource !== 'oauth';
  if (m.type === 'rate_limit_event') s.credits = m.rate_limit_info.isUsingOverage === true || m.rate_limit_info.overageInUse === true;
};
/** Missing nullable SDK cache counters remain unknown, including on interrupted turns. */
const measuredUsage = (u: { readonly input_tokens: number; readonly output_tokens: number; readonly cache_read_input_tokens: number | null; readonly cache_creation_input_tokens: number | null }): Usage => ({
  ...vendorUsage({ ...u, cache_read_input_tokens: u.cache_read_input_tokens ?? 0, cache_creation_input_tokens: u.cache_creation_input_tokens ?? 0 }).usage,
  ...((u.cache_read_input_tokens ?? null) === null || (u.cache_creation_input_tokens ?? null) === null ? { cacheKnown: false as const } : {}),
});

/** **The larger of the two, counter by counter** (S159): the result's usage is the main loop's only — the SDK says
 *  so (`sdk.d.ts` `SDKResultSuccess.usage`) — so a turn of two requests reported one request's 260 output tokens, and
 *  a sub-agent's requests were missing from it. Each request was counted once already (`priced`), so the leg books
 *  at least their sum; a counter the vendor reported higher keeps its own figure. Never both added. */
const largerOf = (reported: Usage, counted: Usage | undefined): Usage =>
  counted === undefined
    ? reported
    : { input: Math.max(reported.input, counted.input), output: Math.max(reported.output, counted.output), cacheRead: Math.max(reported.cacheRead, counted.cacheRead), cacheWrite: Math.max(reported.cacheWrite, counted.cacheWrite), ...(reported.cacheKnown === false || counted.cacheKnown === false ? { cacheKnown: false as const } : {}) };

const unbooked = (reported: Usage, booked: Usage | undefined): Usage => booked === undefined ? reported : {
  input: Math.max(0, reported.input - booked.input), output: Math.max(0, reported.output - booked.output),
  cacheRead: Math.max(0, reported.cacheRead - booked.cacheRead), cacheWrite: Math.max(0, reported.cacheWrite - booked.cacheWrite),
  ...(reported.cacheKnown === false || booked.cacheKnown === false ? { cacheKnown: false as const } : {}),
};

/** New producers name every consumed prompt; older ones name only the last. */
export const consumedIds = (m: Extract<SDKMessage, { type: 'result' }>): readonly string[] =>
  [...new Set([...(m.user_message_uuids ?? []), ...(m.user_message_uuid === undefined ? [] : [m.user_message_uuid])])];

const resultUsage = (m: Extract<SDKMessage, { type: 'result' }>, s: Marks): Usage => {
  const cut = cutOf(m, s);
  for (const id of consumedIds(m)) s.cutTurns?.delete(id);
  const reported = unbooked(measuredUsage(m.usage), cut?.usage);
  if (s.modelTotals === undefined) return reported;
  // A resumed process's first cumulative snapshot includes history billed by its previous owner.
  const usage = s.resumed === true ? reported : largerOf(reported, vendorUsage(modelUsageDelta(m.modelUsage, s.modelTotals)).usage);
  s.modelTotals = m.modelUsage;
  return usage;
};

const requestKeys = (session: string, ids: readonly string[]): readonly string[] => ids.map((id) => JSON.stringify(['sdk-request', session, id]));

const cutOf = (m: Extract<SDKMessage, { type: 'result' }>, s: Marks) => {
  const cuts = consumedIds(m).flatMap((id) => { const cut = s.cutTurns?.get(id); return cut === undefined ? [] : [cut]; });
  return cuts.length === 0 ? undefined : { usage: cuts.reduce((sum, cut) => addUsage(sum, cut.usage), EMPTY_USAGE), usd: cuts.reduce((sum, cut) => sum + cut.usd, 0), requests: cuts.flatMap((cut) => [...cut.seen]) };
};
const completed = (m: Extract<SDKMessage, { type: 'result' }>, s: Marks, { usage, billed, cut, requests }: { readonly usage: Usage; readonly billed: number; readonly cut: ReturnType<typeof cutOf>; readonly requests: readonly string[] }): { readonly settlement?: WorkerUsageSettlement } => {
  const keys = consumedIds(m).map((id) => JSON.stringify([m.session_id, id]));
  const key = keys[0];
  return key === undefined ? {} : { settlement: { key, ...(keys.length > 1 ? { keys } : {}), final: true, requests, requestKeys: requestKeys(m.session_id, requests), totals: { models: m.modelUsage, costUsd: paid(s) ? m.total_cost_usd : 0 }, usage: addUsage(usage, cut?.usage ?? EMPTY_USAGE), costUsd: billed + (cut?.usd ?? 0) } };
};
const requestsIn = (s: Marks, cut: ReturnType<typeof cutOf>): readonly string[] => [...new Set([...(s.turn?.seen ?? []), ...(cut?.requests ?? [])])];
const servedModel = (m: Extract<SDKMessage, { type: 'result' }>, s: Marks): string | null => s.model ?? Object.entries(m.modelUsage).sort((a, b) => b[1].inputTokens + b[1].outputTokens - (a[1].inputTokens + a[1].outputTokens))[0]?.[0] ?? null;

const freshUsageEvent = (m: Extract<SDKMessage, { type: 'result' }>, s: Marks): Extract<WorkerEvent, { type: 'usage' }> => {
  const cut = cutOf(m, s);
  const requests = requestsIn(s, cut);
  const reported = resultUsage(m, s);
  // The running total moves on every turn, billed or not, so the next turn's share is its own. The turn bills the
  // larger of that share and its own requests, priced as they came (the S159 rule, in dollars): never below what it
  // was seen to spend, and never a resumed session's earlier turns again (S161).
  const share = s.resumed === true ? 0 : Math.max(0, m.total_cost_usd - s.costSoFar);
  const billed = paid(s) ? Math.max(share, s.turn?.usd ?? 0) : 0;
  s.costSoFar = m.total_cost_usd;
  delete s.resumed;
  const usage = largerOf(reported, s.turn?.usage);
  delete s.turn;
  // The model that did most of the turn is the served model (E13 watches it change under a task).
  const served = servedModel(m, s);
  // **The usage booked is the whole turn's, summed over every request in it** — sub-agents' included — so its
  // input is not a context at all: a turn of nine ~35k requests read 323,197 and tripped the 200k ceiling, which
  // rotated the task every leg and a fresh session 30 s in (measured 2026-09-13). The context is the last request
  // the worker itself made, read off its own message; the billed usage stays the turn's.
  return { type: 'usage', sourceKey: JSON.stringify(['sdk-result', m.session_id, m.uuid]),
    ...completed(m, s, { usage, billed, cut, requests }), usage, contextTokens: s.context, costUsd: billed, window: windowOf(m, served ?? ''), model: served };
};

/** Keep retries deliverable to the ledger, but never apply an old result to the current turn again.
 *  Counters alone cannot identify a replay: /clear legitimately resets them. Source IDs survive that reset. */
const resultKeyOf = (m: Extract<SDKMessage, { type: 'result' }>): string => JSON.stringify(['sdk-result', m.session_id, m.uuid]);
const turnKeysOf = (m: Extract<SDKMessage, { type: 'result' }>): readonly string[] => consumedIds(m).map((id) => JSON.stringify(['sdk-turn', m.session_id, id]));

/** Saved receipts fence live state too, including alternate result IDs for completed batch members. */
export const replayUsage = (m: SDKMessage, s: Marks): Extract<WorkerEvent, { type: 'usage' }> | undefined => {
  if (m.type !== 'result') return undefined;
  const previous = s.resultUsage?.get(resultKeyOf(m)) ?? turnKeysOf(m).map((key) => s.resultUsage?.get(key)).find((event) => event !== undefined);
  if (previous !== undefined) return previous;
  const seen = s.usageSeen?.(resultKeyOf(m), consumedIds(m).map((id) => JSON.stringify([m.session_id, id])));
  if (seen === undefined) return undefined;
  if (!seen.ok) throw seen.error;
  // The ledger suppresses this delivery. Isolated marks keep all active requests and baselines untouched.
  return seen.value ? freshUsageEvent(m, { costSoFar: 0, sessionId: m.session_id, context: s.context, key: s.key !== false, credits: s.credits === true }) : undefined;
};

export const usageEvent = (m: Extract<SDKMessage, { type: 'result' }>, s: Marks): WorkerEvent => {
  const previous = replayUsage(m, s);
  if (previous !== undefined) return previous;
  const saved = (s.resultUsage ??= new Map());
  const event = freshUsageEvent(m, s);
  saved.set(resultKeyOf(m), event);
  for (const key of turnKeysOf(m)) saved.set(key, event);
  return event;
};

/** Requests already booked by a cut turn advance its cumulative baseline, model by model. */
const bookCutModels = (s: Marks, models: Readonly<Record<string, Usage>>): void => {
  if (s.modelTotals === undefined) return;
  for (const [model, usage] of Object.entries(models)) {
    const before: ModelTotals[string] = s.modelTotals[model] ?? { inputTokens: 0, outputTokens: 0, cacheReadInputTokens: 0, cacheCreationInputTokens: 0 };
    s.modelTotals = { ...s.modelTotals, [model]: {
      inputTokens: before.inputTokens + usage.input,
      outputTokens: before.outputTokens + usage.output,
      cacheReadInputTokens: before.cacheReadInputTokens + usage.cacheRead,
      cacheCreationInputTokens: before.cacheCreationInputTokens + usage.cacheWrite,
    } };
  }
};

/** **A turn cut short is billed at its estimate**: it ends with no result, so no vendor figure ever comes — a
 *  stopped key worker read `$0` though it had spent. Counted into the running total, so a later
 *  result that includes the cut turn bills only what the estimate missed. **Its tokens are booked either way**: a
 *  plan login's turn cancelled or failed before its result spent them at $0, and the task and the day lost them
 *  (review of #448). Nothing where the turn made no request. */
export const cutShort = (s: Marks, uuid: string): readonly WorkerEvent[] => {
  const turn = s.turn;
  delete s.turn;
  if (turn === undefined || (turn.usd <= 0 && Object.values(turn.usage).every((n) => n === 0))) return [];
  (s.cutTurns ??= new Map()).set(uuid, { usage: turn.usage, usd: turn.usd, seen: turn.seen });
  const baseline = s.modelTotals === undefined || s.resumed === true ? {} : { baseline: { models: s.modelTotals, costUsd: s.costSoFar } };
  s.costSoFar += turn.usd;
  bookCutModels(s, turn.models ?? {});
  return [{ type: 'usage', sourceKey: JSON.stringify(['sdk-cut', s.sessionId, uuid]),
    settlement: { key: JSON.stringify([s.sessionId, uuid]), final: false, ...baseline, usage: turn.usage, costUsd: turn.usd, requests: [...turn.seen], requestKeys: requestKeys(s.sessionId, [...turn.seen]) }, usage: turn.usage, contextTokens: s.context, costUsd: turn.usd, window: null, model: s.model ?? null }];
};

/** Each assistant message carries its request's usage: the context gauge moves now, not at the result (AUDIT §2).
 *  Only the worker's own requests: a sub-agent's is a context of its own, and not this worker's. */
const cutRequestSeen = (s: Marks, id: string): boolean => {
  for (const turn of s.cutTurns?.values() ?? []) if (turn.seen.has(id)) return true;
  return false;
};
const bookModel = (turn: NonNullable<Marks['turn']>, model: string, usage: Usage): void => {
  const models = (turn.models ??= {});
  models[model] = addUsage(models[model] ?? EMPTY_USAGE, usage);
};
const recordedRequest = (m: Extract<SDKMessage, { type: 'assistant' }>, s: Marks): boolean => {
  const recorded = s.usageSeen?.(JSON.stringify(['sdk-request', m.session_id, m.message.id]), []);
  if (recorded !== undefined && !recorded.ok) throw recorded.error;
  return recorded?.value === true;
};
/** One request of this turn counted, the first time its message is seen: the stream says a message once per block.
 *  Its tokens on every session, so a turn cut short books them (`cutShort`); its price on a billed one only. */
export const priced = (m: Extract<SDKMessage, { type: 'assistant' }>, s: Marks): boolean => {
  if (wroteItself(m)) return false;
  if (cutRequestSeen(s, m.message.id)) return true;
  if (recordedRequest(m, s)) return false;
  const turn = (s.turn ??= { usd: 0, usage: EMPTY_USAGE, seen: new Set() });
  if (turn.seen.has(m.message.id)) return true;
  turn.seen.add(m.message.id);
  const u = m.message.usage;
  const usage = measuredUsage(u);
  turn.usage = addUsage(turn.usage, usage);
  if (s.modelTotals !== undefined) bookModel(turn, m.message.model, usage);
  if (paid(s)) turn.usd += costUsd(m.message.model, usage) ?? 0;
  return true;
};

