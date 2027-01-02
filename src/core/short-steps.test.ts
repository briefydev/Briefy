// A stop waits for a branch move under way, refuses a new one, and only on its own attachment.
import { expect, it } from 'vitest';
import { stepped, stepping, stepRefused, stepsOn } from './short-steps.js';

/** More turns of the microtask queue than a close takes to finish once nothing holds it. */
const TURNS = 20;
/** Whether `p` has settled once what is queued before it has run. */
const settled = async (p: Promise<void>): Promise<boolean> => {
  let done = false;
  void p.then(() => { done = true; });
  for (let i = 0; i < TURNS; i += 1) await Promise.resolve();
  return done;
};

it('waits for a move under way, refusing a new one meanwhile, and lets go once it ends', async () => {
  const steps = stepsOn('/held');
  stepping('/held', '7');
  const closing = steps.close();
  expect(await settled(closing)).toBe(false);
  expect(stepRefused('/held')).toBe('Briefy is stopping');
  // A folder in the repo is the repo; a neighbour whose name starts the same is not.
  expect(stepRefused('/held/src')).toBe('Briefy is stopping');
  expect(stepRefused('/held-too')).toBeNull();
  stepped('/held', '7');
  expect(await settled(closing)).toBe(true);
  // The rest of the stop drains after this: nothing it does may move a branch there any more.
  expect(stepRefused('/held')).toBe('Briefy is stopping');
});

it('stops one repo while another goes on, its moves neither refused nor waited for', async () => {
  const closing = stepsOn('/one'), going = stepsOn('/two');
  stepping('/two', '3');
  expect(await settled(closing.close())).toBe(true);
  expect([stepRefused('/one'), stepRefused('/two')]).toEqual(['Briefy is stopping', null]);
  const second = going.close();
  expect(await settled(second)).toBe(false);
  stepped('/two', '3');
  expect(await settled(second)).toBe(true);
});

it('leaves no stop behind for the same folder attached again, in any spelling of it', async () => {
  await stepsOn('/again').close();
  expect(stepRefused('/again/')).toBe('Briefy is stopping');
  const next = stepsOn('/again');
  expect(stepRefused('/again')).toBeNull();
  stepping('/again', '1');
  stepped('/again', '1');
  expect(await settled(next.close())).toBe(true);
});

it('waits for nothing outside an attachment, and for nothing in a bare folder', async () => {
  stepping('/nowhere', '1');
  expect(stepRefused('/nowhere')).toBeNull();
  const bare = stepsOn('');
  stepping('', '1');
  expect(await settled(bare.close())).toBe(true);
});
