import { describe, expect, it } from 'vitest';
import { cancellationIO, cancellationSignal, createCancellation, onAbort, withAbort } from './abort.js';

describe('withAbort', () => {
  it('interrupts a caller while retaining its I/O until cleanup and isolates other scopes', async () => {
    const scope = createCancellation(), other = createCancellation();
    const cleanup = Promise.withResolvers<undefined>();
    const stopping = Promise.withResolvers<undefined>();
    let drained = false;
    const pending = scope.run(() => cancellationIO(async (signal) => {
      expect(signal).toBe(scope.signal);
      const unlisten = onAbort(signal, () => { stopping.resolve(undefined); });
      try { await stopping.promise; await cleanup.promise; } finally { unlisten(); }
    }));
    const rejected = expect(pending).rejects.toThrow('planned work stopped for shutdown');
    scope.stop();
    await rejected;
    const idle = scope.drain().then(() => { drained = true; });
    await stopping.promise;
    expect(drained).toBe(false);
    expect(other.enter(cancellationSignal)?.aborted).toBe(false);
    expect(() => { scope.enter(() => undefined); }).toThrow('planned work stopped for shutdown');
    cleanup.resolve(undefined);
    await idle;
    expect(drained).toBe(true);
    expect(cancellationSignal()).toBeUndefined();
  });

  it('passes through without a signal', async () => {
    expect(await withAbort(Promise.resolve(1))).toBe(1);
  });
  it('rejects when the signal fires before the promise settles', async () => {
    const ctl = new AbortController();
    const pending = withAbort(new Promise<number>(() => undefined), ctl.signal);
    ctl.abort();
    await expect(pending).rejects.toThrow('aborted');
  });
  it('surfaces the signal reason so a timeout is distinguishable from a manual abort', async () => {
    const pending = withAbort(new Promise<number>(() => undefined), AbortSignal.timeout(1));
    await expect(pending).rejects.toThrow(/timeout|timed out/i);
  });
});
