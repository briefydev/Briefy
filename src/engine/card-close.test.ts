// Row 10 of the 2026-09-22 drive, in `npm test` rather than in the eval run: *"Immediately after answering the
// full-auto handover card, a task line was typed and Enter pressed: no task filed, no echo in the chat, composer
// empty."* A card answered from this client stayed open here for the whole round trip to the daemon, so for that
// window the keys were still its.
//
// What it drives and what it reads is **E144's own `drive.ts`**, line for line: the gate a lane merges on and
// the test a commit runs are then the same claim, and neither can quietly weaken while the other stays green
// (R7 — one owner, two drivers). What is left here is the one thing an eval cannot say: which accept line broke.
import { describe, expect, it } from 'vitest';
import { READINGS } from '../evals/shared/card-close.js';

/** The accept lines that did not hold, by name — an empty list is the pass, and a failure names itself. */
const broke = (checks: readonly (readonly [string, boolean])[]): readonly string[] => checks.flatMap(([label, held]) => (held ? [] : [label]));

describe('a card closes when its answer goes, not when the daemon says so', () => {
  for (const [name, , drive] of READINGS) {
    it(name, async () => {
      const saw = await drive();
      // A reading with no checks would pass this silently; the drive is only worth running if it read something.
      expect(saw.checks.length).toBeGreaterThan(0);
      expect(broke(saw.checks), saw.saw).toEqual([]);
    });
  }
});
