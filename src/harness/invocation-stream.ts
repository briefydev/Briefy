// Accounting wraps an observable stream, not its SDK's hidden retries. A receipt precedes inner dispatch.
import { createHash, randomUUID } from 'node:crypto';
import { ok, toError, type Result } from '../core/result.js';
import type { InvocationStart, InvocationObservation, InvocationStore } from '../memory/invocation-usage.js';
import type { Billed, ChatRequest, Provider, StreamEvent } from '../providers/types.js';
import { searchesLeft } from '../providers/search.js'; import { capSent, mostOf } from '../workers/raw.js';

/** What a call made for a request and no leg reserves on its own row, of its most tokens: what its day counts for it until
 *  its usage is in (`spend-reservations.ts callsToday`). */
type CallReserve = (start: InvocationStart, most: number) => number;
type Options = { readonly store: InvocationStore; readonly start: InvocationStart; readonly signal?: AbortSignal; readonly cost?: Billed['cost']; readonly reserve?: CallReserve };
type Context = Omit<InvocationStart, 'id' | 'requestHash'> & Pick<Options, 'store' | 'cost' | 'reserve'>;
/** `attempt`: the last number a retry of this call said (`triesTold`). `heard`: the most tokens its answer held so far.
 *  `hidden`: how long it worked with no count said, from its opening, and since when where it still does. `silent`: no answer. */
type Observed = { failed: boolean; completed: boolean; failure: string | null; attempt: number; heard: number; silent: boolean; hidden: { ms: number; since: number | null } };
/** More tokens than a model thinks in a second: what thought nobody counted may have cost. */
const THOUGHT_PER_S = 400, MS_PER_S = 1000;
/** Thought with no count of its own, timed from its start to the next thing heard. */
const timed = (state: Observed, event?: StreamEvent): void => {
  const now = Date.now(), { ms, since } = state.hidden;
  state.hidden = { ms: ms + (since === null ? 0 : now - since), since: event?.type === 'thinking' && event.tokens === 0 && !event.ended ? now : null };
};
const readingModel = (event: StreamEvent): Pick<InvocationObservation, 'model' | 'askedModel'> => {
  if (event.type !== 'done' || event.reading === undefined) return {};
  const { model, asked } = event.reading;
  return { ...(model === null ? {} : { model }), ...(asked === undefined ? {} : { askedModel: asked }) };
};
const observationOf = (event: StreamEvent): InvocationObservation | null => {
  if (event.usageObservation !== undefined) return { ...event.usageObservation, terminal: event.usageObservation.terminal ?? event.type === 'done', ...readingModel(event) };
  if (event.type !== 'done') return null;
  return { ...(event.others === undefined ? {} : { others: event.others }), usage: event.usageKnown === false ? null : event.usage, completeness: event.usageKnown === false ? 'unknown' : 'complete', terminal: true, ...readingModel(event) };
};
const priced = (options: Options, observation: InvocationObservation, billed?: number): InvocationObservation => {
  const cost = observation.usage === null ? null : billed ?? options.cost?.(observation.usage, observation.model ?? observation.askedModel);
  return { ...observation, ...(cost === undefined || cost === null ? {} : { costUsd: cost }), ...(observation.others === undefined ? {} : { others: observation.others.map((o) => ({ ...o, costUsd: options.cost?.(o.usage, o.model) ?? 0 })) }) };
};
const counted = (tries: number | null | undefined): number => (tries !== null && tries !== undefined && Number.isSafeInteger(tries) && tries > 0 ? tries : 0);
/** **The tries an event tells of, where it numbers them**: a transport's own count at its end (`fetch-observation.ts`), or
 *  a retry's number — every try since the last number said, or all of a count begun again, so one never heard is still
 *  counted. None where it says no number: nothing can count those. */
const triesTold = (event: StreamEvent, state: Observed): number => {
  if (event.type !== 'retry') return counted(event.usageObservation?.retries);
  const attempt = counted(event.attempt), told = attempt > state.attempt ? attempt - state.attempt : attempt;
  state.attempt = attempt;
  return told;
};
/** **A call that reserved on its own row holds its reservation once more for each try counted** (`invocationRetried`),
 *  and once ended holds no other work for them. A retry nobody numbered, any other problem, and every problem of a call
 *  its leg's claim holds are marked as they always were, and hold admission as they did. */
const markProblem = (options: Options, event: StreamEvent, state: Observed): Result<void, Error> => {
  const told = options.reserve === undefined ? 0 : triesTold(event, state);
  if (told > 0) return options.store.invocationRetried(options.start.id, told);
  const reason = event.usageObservation?.incompleteReason ?? (event.type === 'retry' ? 'provider retry has no proven aggregate usage coverage' : undefined);
  return reason === undefined ? ok(undefined) : options.store.markInvocationIncomplete(options.start.id, reason);
};
/** The most dollars a call's reservation may cost (`mostOf`): its output cap, the searches left to its turn, and its input
 *  sent or written to the cache, whichever is dearer. Zero where its route bills none; null where nobody said how it is priced. */
const mostUsd = (options: Options, provider: Provider, request: ChatRequest, { output, searches } = { output: capSent(request, provider), searches: searchesLeft(request.search) }): number | null => {
  if (options.cost === undefined) return null;
  const input = mostOf(request, provider) - capSent(request, provider), none = { input: 0, output, cacheRead: 0, cacheWrite: 0, searches };
  return Math.max(options.cost({ ...none, input }) ?? 0, options.cost({ ...none, cacheWrite: input }) ?? 0);
};
/** The most tokens of the answer an event tells of: a byte each of what was written, and the vendor's own count of thought. */
const heardIn = (event: StreamEvent): number =>
  event.type === 'thinking' ? event.tokens : event.type === 'delta' ? Buffer.byteLength(event.text) : event.type === 'calling' || event.type === 'tool_call' ? Buffer.byteLength(JSON.stringify(event)) : 0;
/** **What a call that ended here, with no whole count, may have spent**: its input, the answer heard, the searches it made
 *  and the thought nobody counted, by its time — never output nobody wrote, which would hold the day's other work — and
 *  nothing where the vendor refused it before any. A crash never comes here. */
const mostSpent = (options: Options, { provider, request }: { readonly provider: Provider; readonly request: ChatRequest }, state: Observed): { readonly tokens: number; readonly usd: number | null } => {
  timed(state);
  const cap = capSent(request, provider), output = Math.min(cap, state.heard + Math.ceil((state.hidden.ms / MS_PER_S) * THOUGHT_PER_S));
  return state.failed && state.silent && options.signal?.aborted !== true ? { tokens: 0, usd: 0 } : { tokens: mostOf(request, provider) - cap + output, usd: mostUsd(options, provider, request, { output, searches: request.search?.made ?? 0 }) };
};
const recordEvent = (options: Options, event: StreamEvent, state: Observed): void => {
  if (event.type === 'error') state.failed = true; else if (event.type !== 'retry') state.silent = false;
  state.heard += heardIn(event);
  timed(state, event);
  const marked = markProblem(options, event, state);
  if (!marked.ok) { state.failure = marked.error.message; return; }
  const observation = observationOf(event);
  if (observation === null) return;
  const saved = options.store.observeInvocation(options.start.id, priced(options, observation, event.billedUsd));
  if (!saved.ok) state.failure = saved.error.message;
};
const end = (options: Options, sent: { readonly provider: Provider; readonly request: ChatRequest }, state: Observed): void => {
  const outcome = options.signal?.aborted === true ? 'cancelled' : !state.completed ? 'closed' : state.failed ? 'error' : 'success';
  const saved = options.store.endInvocation(options.start.id, { outcome, ...(outcome === 'success' ? {} : { most: mostSpent(options, sent, state) }) });
  if (!saved.ok) throw new Error(`invocation finalization failed: ${saved.error.message}`);
};
export async function* invocationStream(provider: Provider, request: ChatRequest, options: Options): AsyncGenerator<StreamEvent> {
  const { reserve, start } = options;
  const admitted = options.store.beginInvocation(start, reserve === undefined ? undefined : () => reserve(start, mostOf(request, provider)), mostUsd(options, provider, request));
  if (!admitted.ok || !admitted.value.inserted) { yield { type: 'error', message: admitted.ok ? 'this invocation was already dispatched; it will not be sent again' : admitted.error.message }; return; }
  const state: Observed = { failed: false, completed: false, failure: null, attempt: 0, heard: 0, silent: true, hidden: { ms: 0, since: Date.now() } };
  try {
    for await (const event of provider.stream(request, options.signal)) {
      recordEvent(options, event, state);
      if (state.failure !== null) { state.failed = true; break; }
      yield event;
    }
    state.completed = true;
  } catch (cause: unknown) { state.failed = true; state.completed = true; state.failure = toError(cause).message; }
  finally { end(options, { provider, request }, state); }
  if (state.failure !== null) yield { type: 'error', message: `invocation accounting: ${state.failure}` };
}
const startOf = ({ parent, dispatchId, taskId, goalId, workerId, role, model }: Context, path: string, requestHash: string): InvocationStart =>
  ({ id: randomUUID(), parent, dispatchId, taskId, goalId, workerId, path, role, model, requestHash, inputHash: requestHash });
export const invocationProvider = (provider: Provider, context: Context): Provider => ({
  ...provider,
  async *stream(request, signal) {
    const { store, reserve } = context, { path = context.path, cost = context.cost } = (await provider.billed?.(request, signal)) ?? {};
    const start = startOf(context, path, createHash('sha256').update(JSON.stringify(request)).digest('hex'));
    yield* invocationStream(provider, request, { store, start, ...(signal === undefined ? {} : { signal }), ...(cost === undefined ? {} : { cost }), ...(reserve === undefined ? {} : { reserve }) });
  },
});
