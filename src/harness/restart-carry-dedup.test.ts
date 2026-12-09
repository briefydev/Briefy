// Review of task #2670: restart-carry.test.ts's only case, 'places a saved slot waiter back
// in the worker queue on attach', repeats restart.test.ts's 'carries slot waiters in their old
// order once' case, which already asserts slots.state().waiting after attachRepo. AGENTS.md
// says to extend an existing test rather than add a second one for the same thing, so the fix
// removes the duplicate file.
import { existsSync } from 'node:fs';
import { expect, it } from 'vitest';

it('leaves no restart-carry.test.ts duplicating the slot-waiter case already covered in restart.test.ts', () => {
  expect(existsSync(new URL('./restart-carry.test.ts', import.meta.url))).toBe(false);
});
