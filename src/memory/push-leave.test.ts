// The owner's leave to push, read whole (T73, gate slice S3): one table for the rows the grammar answered before the
// gate was a word in it — each keeps its answer — and for what the leave now carries: the branch it names and the
// green gate it waits on. Nothing pushes on either yet (slice S4); a refusal, an ask, a paste, a mention, a leave
// taken back and another remote are still no leave at all (rows 41 and 53).
import { describe, expect, it } from 'vitest';
import { effectOf, pushLeaveOf, type PushLeave } from './rules.js';

const ANY: PushLeave = { branch: null, gated: false };
const MAIN: PushLeave = { branch: 'main', gated: false };
const GATED: PushLeave = { branch: null, gated: true };
const MAIN_GATED: PushLeave = { branch: 'main', gated: true };

const TABLE: readonly (readonly [string, PushLeave | null])[] = [
  // Leave as `merge-after.test.ts` gives it (row 41), and "…without asking" said another way (row 53).
  ['push task branches to origin', ANY],
  ['push to origin is fine', ANY],
  ['push merged work to origin', ANY],
  ['always push after a merge', ANY],
  ['pushing to origin is fine', ANY],
  ['merged work may be pushed', ANY],
  ['Push to the remote once the merge is green.', ANY],
  ['push to origin without asking', ANY],
  ['push to origin', ANY],
  ['push to origin after the merge is green', ANY],
  ['push to origin after every merge', ANY],
  ['push it to origin', ANY],
  ['push everything to origin', ANY],
  // The owner's three forms, and the gate said the other ways the grammar reads it.
  ['push to origin main after a green gate', MAIN_GATED],
  ['push to origin after a green gate', GATED],
  ['push main to origin after a green gate', MAIN_GATED],
  ['push to origin once a green gate', GATED],
  ['push to origin when the passing gate', GATED],
  ['Push to the remote after the green gate.', GATED],
  ['push to origin main after a green gate without asking', MAIN_GATED],
  ['pushing to origin main after a green gate is fine', MAIN_GATED],
  // The branch, said before origin or, before a gate, after it, and never two of them.
  ['push main to origin', MAIN],
  ['push main after a merge', MAIN],
  ['push main to origin main after a green gate', MAIN_GATED],
  ['push to origin release/1.2 after a green gate', { branch: 'release/1.2', gated: true }],
  ['push to origin task-12 once the green gate', { branch: 'task-12', gated: true }],
  ['push main to origin dev after a green gate', null],
  ['push main to origin dev', null],
  ['push to origin main dev', null],
  // Said bare after origin, a branch was never leave, and read as one it pushed whatever landed.
  ['push to origin main', null],
  ['push to origin release/1.2', null],
  ['push main to origin main', null],
  ['push to origin release/1.2 after a merge', null],
  ['merged work may be pushed to origin main', null],
  // A branch is read where it plainly is one; any other word names none, and after origin it is no leave.
  ['push never to origin', ANY],
  ['push yesterday to origin', ANY],
  ['push to origin never', null],
  ['push to origin no', null],
  ['push to origin nope', null],
  ['push to origin yesterday', null],
  ['push to origin slowly', null],
  ['push to origin never after a green gate', null],
  ['push to origin nope after a green gate', null],
  ['push to origin right-now after a green gate', null],
  // Mentions (row 41), refusals, asks and questions.
  ['the staging push needs a vpn token', null],
  ['push to origin failed yesterday', null],
  ['push to origin failed', null],
  ['push to origin works', null],
  ['push to origin once', null],
  ['push to origin?', null],
  ['push to origin main after a green gate?', null],
  ['never push to origin', null],
  ['never push to origin main after a green gate', null],
  ['ask me before you push to origin main', null],
  [`push to origin main after a green gate ${'src/a.ts '.repeat(60)}`, null],
  // Taken back, or waiting on what nothing here checks: the condition ends the rule.
  ['nobody said to push to origin', null],
  ['nobody said to push to origin after a green gate', null],
  ['push to origin after a green gate, said nobody', null],
  ['push to origin after a green gate or not', null],
  ['push to origin after a green gate if you dare', null],
  ['push to origin when i say so', null],
  ['push to origin after a red gate', null],
  ['push to origin after a gate', null],
  ['push to origin after green gates', null],
  ['push after a green gate', null],
  // Another remote is another push.
  ['push to staging after every merge', null],
  ['push to staging after a green gate', null],
  ['push to upstream main after a green gate', null],
  ['push to origin-fork after a green gate', null],
];

describe('the owner’s leave to push', () => {
  it('reads each rule whole, and gives a leave exactly where it reads one', () => {
    for (const [rule, leave] of TABLE) {
      expect([rule, pushLeaveOf(rule), pushLeaveOf(rule) !== null]).toEqual([rule, leave, leave !== null]);
    }
  });

  // Slice S4 waits on the gate; until it does, a leave that waits on one pushes nothing, and is never acked as pushing.
  it('says a leave pushes only where it waits on no gate', () => {
    for (const [rule, leave] of TABLE) expect([rule, effectOf(rule)?.short]).toEqual([rule, leave?.gated === false ? 'lets briefy push landed work' : undefined]);
  });
});
