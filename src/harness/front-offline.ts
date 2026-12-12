// **The chat's plan at its limit** (S128): on a plan limit the chat retried every ~20 s, ~20 times, turn.error +
// login.lapsed each time, while the owner had answered "Wait". While the chat's plan is shut nothing goes to it by
// itself: the limit card's answer moves the chat off the plan (your key lent, `spill.ts`), or the plan opens again
// (its reset, or its word that it answers).
import type { EventBus } from '../core/events.js';
import { KEYS } from '../providers/keys.js';

/** The chat's plan at its limit, by the plan's own word on the bus (`worker.quota`, the chat's and every worker's): a
 *  window shut from `rejected` until its reset passes or that same window says it answers again — another window open
 *  is not this one open. `held` reads the chat's model now. */
export const planShut = (bus: Pick<EventBus, 'subscribe'>, candidate: () => string): { readonly held: () => boolean; readonly stop: () => void } => {
  const until = new Map<string, Map<string, number>>();
  const stop = bus.subscribe((e) => {
    if (e.type !== 'worker.quota') return;
    const spec = KEYS.find((k) => k.plan.adapter === e.adapter);
    if (spec === undefined) return;
    const windows = until.get(spec.plan.family) ?? new Map<string, number>();
    until.set(spec.plan.family, windows);
    if (e.status === 'rejected') windows.set(e.window, e.resetsAt ?? Number.POSITIVE_INFINITY);
    else windows.delete(e.window);
  });
  return { held: () => [...(until.get(candidate().split(':')[0] ?? '')?.values() ?? [])].some((at) => at > Date.now()), stop };
};
