// The engine's own sampler, for real (`held-by.ts`): a synchronous wait is named with the line in Briefy's code
// that made it, and a hold no script ran in names none.
import { describe, expect, it } from 'vitest';
import { commonest, heldBy, heldWords, NO_SCRIPT } from './held-by.js';

const waitHere = (ms: number): void => {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
};

describe('what held a loop', () => {
  it('names a synchronous wait and where in our code it was made', () => {
    const held = heldBy();
    held.tick();
    waitHere(150);
    held.tick();
    expect(held.named()[0]).toMatch(/^wait ← waitHere core\/held-by\.test\.ts:\d+ \d+%$/u);
  });

  it('counts each stack once and says its share', () => {
    const at = (name: string, line: number) => ({ name, sourceURL: '/x/Briefy/src/memory/store.ts', line });
    const native = { name: 'run', sourceURL: null, line: 0xffff_ffff };
    expect(commonest([[native, at('put', 313)], [native, at('put', 313)], [native, at('put', 313)], [at('parse', 9)]])).toEqual([
      'run ← put memory/store.ts:313 75%',
      'parse memory/store.ts:9 25%',
    ]);
    // No stack at all is a hold no script ran in: the process was given no CPU.
    expect(heldWords(commonest([]))).toBe(NO_SCRIPT);
    // A read through the store's one wrapper is named by whose read it was, past the wrapper.
    const wrapper = { name: '', sourceURL: '/x/Briefy/src/memory/db.ts', line: 49 };
    expect(commonest([[{ ...native, name: 'get' }, wrapper, at('holdingsOf', 33)]])).toEqual(['get ← holdingsOf memory/store.ts:33 100%']);
  });
});
