// Shorter clocks for a test: `budgets.ts` as it is, with one value changed — the mechanism is the product's, the minutes
// the test's. Its only import is a type, so a `vi.mock` of `budgets.ts` loads it without loading what it mocks.
import type * as Budgets from './budgets.js';

/** `budgets.ts` with the first-event clock at `ms`. */
export const firstEventAt = (real: typeof Budgets, ms: number): Record<string, unknown> => ({ ...real, WORKER: { ...real.WORKER, firstEventMs: ms } });

/** `budgets.ts` with a managed round's clock (the chat's tool loop on a plan login) at `ms`. */
export const managedRoundAt = (real: typeof Budgets, ms: number): Record<string, unknown> => ({ ...real, LATENCY: { ...real.LATENCY, managedRoundTimeoutMs: ms } });
