// Test-only: the egress thread lost, as a thread that dies is — what makes the daemon run the engine itself again
// (`egress-link.ts`). The product never stops it: it ends with the daemon.
import type { Server } from 'node:net';
import { egressHub } from './egress-hub.js';
import { DOORS } from './env.js';
import { closed, holding } from './door-fixture.js';

export const loseEgressThread = (): Promise<void> => egressHub.stop();
export { closed, holding } from './door-fixture.js';
const MIN_TEST_PORT = 32768;

/** **Briefy's block of doors held full** (`env.ts DOORS`): every door this machine has free, taken by the test, so the
 *  block is full whatever else holds the rest — as orphaned daemons held it on 2026-10-29. `taken`: how many were
 *  free (0 where others hold it whole); `free` lets them all go. */
export const heldDoors = async (): Promise<{ readonly taken: number; readonly free: () => Promise<void> }> => {
  if (DOORS.first < MIN_TEST_PORT) throw new Error('Saturation requires an isolated test door block');
  const held = await Promise.all(Array.from({ length: DOORS.last - DOORS.first + 1 }, (_, i) => holding(DOORS.first + i)));
  const ours = held.filter((s): s is Server => s !== null);
  return { taken: ours.length, free: async () => { await Promise.all(ours.map(closed)); } };
};
