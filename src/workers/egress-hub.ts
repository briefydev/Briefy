// The egress thread's place beside the daemon's loop (scale step 2): what the daemon tells it and hears back — the
// engine's own messages (`egress-engine.ts`) under the daemon's seat — and the hub it runs on (`thread-hub.ts`). Types
// alone cross to the thread (`egress-thread.ts`); `egress-link.ts` is the daemon's half.
import type { FromEngine, ToEngine } from './egress-engine.js';
import { threadHub, type Ear } from './thread-hub.js';

export type ToEgress = { readonly k: number } & ToEngine;
export type FromEgress = { readonly k: number } & FromEngine;

export const egressHub = threadHub<ToEgress, FromEgress, Ear<FromEgress>>({ path: 'workers/egress-thread', named: 'the egress thread', closed: 'the egress thread closed' });
