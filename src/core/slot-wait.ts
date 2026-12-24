// What a start with no task row waits for, said to whoever asked for it in the words a queued row uses (`limits.ts queuedLine`).
import type { EventBus } from './events.js';
import { queuedLine } from './limits.js';
import type { Semaphore } from './semaphore.js';
import { STARTING_ROW } from './words.js';

type Waits = {
  readonly slots: Pick<Semaphore, 'state' | 'here' | 'positionOf' | 'blockedBy'>;
  readonly limits: { readonly holds: () => number; readonly slowed: () => string };
  readonly bus: Pick<EventBus, 'subscribe'>;
};

/** `taken`, a worker's place asked for as `id`: what holds it is told while it waits, again each time that changes, and
 *  that it starts once it has waited. Nothing is told of a place that was free. */
export const waitAloud = async ({ slots, limits, bus }: Waits, at: { readonly id: string; readonly group: string; readonly taken: Promise<void> }, tell: (line: string) => void): Promise<void> => {
  const said: string[] = [];
  const say = (): void => {
    const place = slots.positionOf(at.id);
    if (place === 0) return;
    const line = queuedLine({ here: slots.here(at.group), all: slots.state(), place, holds: limits.holds(), slowed: limits.slowed(), blocked: slots.blockedBy(at.id) });
    if (line === said.at(-1)) return;
    said.push(line);
    tell(line);
  };
  const off = bus.subscribe((e) => { if (e.type === 'wip.changed' || e.type === 'worker.quota') say(); });
  try {
    say();
    await at.taken;
  } finally {
    off();
  }
  if (said.length > 0) tell(STARTING_ROW);
};
