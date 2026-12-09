// Controller-owned accounting channels, never supplied by model text or an external worker process.
import type { Result } from '../core/result.js';
import type { Provider, ChatRequest, StreamEvent, Usage } from '../providers/types.js';
import type { InvocationStart, InvocationStore } from '../memory/invocation-usage.js';

export type WorkerInvocation = {
  readonly store: InvocationStore;
  readonly stream: (provider: Provider, request: ChatRequest, options: { readonly start: InvocationStart; readonly signal?: AbortSignal; readonly cost?: (usage: Usage) => number | null }) => AsyncIterable<StreamEvent>;
  readonly start: Omit<InvocationStart, 'id' | 'model' | 'inputHash'>;
  readonly opened: () => Result<void, Error>;
  readonly closed: () => Result<void, Error>;
};
