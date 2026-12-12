// One call on a session taken for it: closed once when the call ends, at its deadline or on shutdown, and a close that
// fails is the call's own result.
import { describe, expect, it, vi } from 'vitest';
import { spend } from './aside.js';
import { tryCatch } from '../core/result.js';
import { sleep } from '../core/time.js';
import type { ChatRequest, Provider, StreamEvent } from '../providers/types.js';
import { createCancellation } from '../core/abort.js';

/** The rejections `run` left unhandled, read a tick after it ends — each one a Node process ended (aside-tail row 2,
 *  §25.99 row 6). */
const unhandledBy = async (run: () => Promise<void>): Promise<readonly unknown[]> => {
  const unhandled: unknown[] = [];
  const heard = (reason: unknown): void => {
    unhandled.push(reason);
  };
  process.on('unhandledRejection', heard);
  try {
    await run();
    await sleep(20);
    return unhandled;
  } finally {
    process.off('unhandledRejection', heard);
  }
};

describe('spend', () => {
  const REQ: ChatRequest = { model: 'm', prefix: 'p', messages: [{ role: 'user', content: 'q' }], tools: [], toolChoice: 'none', maxOutputTokens: 8, effort: 'none' };
  it('cancels a stalled model stream and drains the session close once before returning', async () => {
    const scope = createCancellation();
    const entered = Promise.withResolvers<undefined>(), release = Promise.withResolvers<undefined>(), closed = Promise.withResolvers<undefined>();
    const close = vi.fn(async () => { closed.resolve(undefined); await release.promise; });
    const provider: Provider = {
      id: 'openai', toolMode: 'none', keepsHistory: false, close,
      stream: async function* () { entered.resolve(undefined); await release.promise; yield { type: 'error', message: 'late response ignored' }; },
    };
    const call = scope.run(() => spend(provider, REQ, new AbortController().signal));
    const refused = expect(call).rejects.toThrow('planned work stopped for shutdown');
    try {
      await entered.promise;
      scope.stop();
      await refused;
      await closed.promise;
      const draining = vi.fn();
      const idle = scope.drain().then(draining);
      await Promise.resolve();
      expect(draining).not.toHaveBeenCalled();
      expect(close).toHaveBeenCalledTimes(1);
      release.resolve(undefined);
      await idle;
      expect(close).toHaveBeenCalledTimes(1);
    } finally { release.resolve(undefined); scope.stop(); await scope.drain(); }
  });
  /** A session whose close fails. Cut off, its turn outlives the abort by a tick of the event loop — as a real one
   *  does while its stream winds down; answering, it throws, which is a call that ends too. */
  const failingClose = (turn: 'cut off' | 'throws'): Provider => ({
    id: 'openai',
    toolMode: 'none',
    keepsHistory: true,
    stream: async function* (_req, signal): AsyncGenerator<StreamEvent> {
      if (turn === 'throws') throw new Error('stream broke');
      await new Promise<void>((resolve) => signal?.addEventListener('abort', () => { resolve(); }, { once: true }));
      await sleep(20);
      yield { type: 'error', message: 'aborted' };
    },
    close: () => Promise.reject(new Error('close failed')),
  });

  // aside-tail row 2: the deadline's close was `void`ed, so a close that rejects rejected into nobody while the call
  // was still winding down — an unhandled rejection, which ends a Node process — and the same promise then threw out
  // of a function whose callers are promised a Result.
  it('reads a close that fails at the deadline once, in the call’s own result, and throws nothing', async () => {
    const said = async (turn: 'cut off' | 'throws'): Promise<string> => {
      const spent = await tryCatch(() => spend(failingClose(turn), REQ, AbortSignal.timeout(5)));
      return spent.ok ? (spent.value.ok ? 'answered' : spent.value.error) : `threw: ${spent.error.message}`;
    };
    const left = await unhandledBy(async () => {
      expect([await said('cut off'), await said('throws')]).toEqual(['aborted — and its session did not close: close failed', 'stream broke — and its session did not close: close failed']);
    });
    expect(left).toEqual([]);
  });
});
