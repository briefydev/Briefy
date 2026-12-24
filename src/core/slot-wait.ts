// A worker's place for work with no task row: what holds it is said to whoever asked for it, in the words a queued row
// uses (`limits.ts queuedLine`).
import type { EventBus } from './events.js';
import { queuedLine } from './limits.js';
import type { Start } from './pressure.js';
import type { Semaphore } from './semaphore.js';
import { STARTING_ROW } from './words.js';

type Waits = {
  readonly slots: Pick<Semaphore, 'take' | 'cancel' | 'state' | 'here' | 'positionOf' | 'blockedBy'>;
  readonly limits: { readonly holds: () => number; readonly slowed: (start?: Start) => string };
  readonly bus: Pick<EventBus, 'subscribe'>;
};

/** Takes a worker's place as `id`, ahead of new builds: what holds it is told while it waits, again each time that
 *  changes, and that it starts once it has waited. Nothing is told of a place that was free. Rejects once `signal` ends it. */
export const takeAloud = async ({ slots, limits, bus }: Waits, at: { readonly id: string; readonly group: string; readonly start: Start; readonly signal: AbortSignal | undefined }, tell: (line: string) => void): Promise<void> => {
  at.signal?.throwIfAborted();
  const said: string[] = [];
  const say = (): void => {
    const place = slots.positionOf(at.id);
    if (place === 0) return;
    const line = queuedLine({ here: slots.here(at.group), all: slots.state(), place, holds: limits.holds(), slowed: limits.slowed(at.start), blocked: slots.blockedBy(at.id) });
    if (line === said.at(-1)) return;
    said.push(line);
    tell(line);
  };
  const stop = (): void => { slots.cancel(at.id); };
  at.signal?.addEventListener('abort', stop, { once: true });
  const off = bus.subscribe((e) => { if (e.type === 'wip.changed' || e.type === 'worker.quota') say(); });
  try {
    const taken = slots.take(at.id, at.group, 'review', () => at.start);
    say();
    await taken;
  } finally {
    off();
    at.signal?.removeEventListener('abort', stop);
  }
  if (said.length > 0) tell(STARTING_ROW);
};
