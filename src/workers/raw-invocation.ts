import { createHash, randomUUID } from 'node:crypto';
import type { ChatRequest, Provider, StreamEvent, Usage } from '../providers/types.js';
import type { WorkerInvocation } from './worker-invocation.js';

/** The raw routes whose calls settle their leg's claim: each call's usage is observed whole, from one fetch, under its
 *  dispatch (`providers/fetch-observation.ts withCoverage`). The claim's producer keeps its first name for both. */
export const supportedRawSettlement = (route: string, provider: Provider): boolean => (route === 'raw-openai' && provider.id === 'openai') || (route === 'raw-anthropic' && provider.id === 'anthropic');
type Options = { readonly binding: WorkerInvocation | undefined; readonly route: string; readonly signal: AbortSignal | undefined; readonly cost: (usage: Usage) => number | null };
/** Use the shared invocation observer; never observe or write the same provider usage twice. */
export const rawInvocation = (provider: Provider, request: ChatRequest, options: Options): { readonly id: string | null; readonly events: AsyncIterable<StreamEvent> } => {
  if (options.binding === undefined) return { id: null, events: provider.stream(request, options.signal) };
  const id = randomUUID();
  const start = { ...options.binding.start, id, dispatchId: supportedRawSettlement(options.route, provider) ? options.binding.start.dispatchId : null, model: request.model, inputHash: createHash('sha256').update(JSON.stringify(request)).digest('hex') };
  return { id, events: options.binding.stream(provider, request, { start, ...(options.signal === undefined ? {} : { signal: options.signal }), cost: options.cost }) };
};
