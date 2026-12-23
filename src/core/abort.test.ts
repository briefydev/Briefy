import { describe, expect, it } from 'vitest';
import { cancellationIO, cancellationSignal, cardStop, createCancellation, onAbort, withAbort } from './abort.js';

describe('cardStop', () => {
  it('puts a clock beside the turn’s own stop on the daemon’s news, a phone and a script, and none on a line typed here', () => {
    const stop = new AbortController(), stopping = { signal: stop.signal }, typed = { kind: 'chat', door: 'here', from: undefined };
    expect(cardStop(typed, stopping)).toBe(stopping);
    const clocked = [{ ...typed, kind: 'event' }, { ...typed, door: 'remote' }, { ...typed, from: 'a script' }].map((by) => cardStop(by, stopping).signal);
    expect(clocked.every((signal) => signal !== undefined && signal !== stop.signal && !signal.aborted)).toBe(true);
    stop.abort();
    expect(clocked.every((signal) => signal?.aborted === true)).toBe(true);
  });

  it('comes down for whoever asked as well as for the turn, on a line typed here and on any other', () => {
    for (const from of [undefined, 'a script']) for (const which of ['turn', 'asker']) {
      const turn = new AbortController(), asker = new AbortController();
      const { signal } = cardStop({ kind: 'chat', door: 'here', from }, { signal: turn.signal }, asker.signal);
      expect(signal?.aborted).toBe(false);
      (which === 'turn' ? turn : asker).abort();
      expect(signal?.aborted).toBe(true);
    }
  });
});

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
