import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stopper } from './daemon-stop.js';

const NEVER = (): Promise<never> => new Promise<never>(() => undefined);

/** A daemon's stop, with what it did in order. */
const stopping = (o: { readonly listening?: boolean; readonly work?: () => Promise<unknown> } = {}): { readonly did: string[]; readonly shutdown: () => void } => {
  const did: string[] = [];
  const shutdown = stopper({ socket: join(tmpdir(), 'briefy-no-such.sock'), listening: () => o.listening ?? false, close: () => did.push('closed'), work: o.work ?? NEVER, leave: () => { did.push('left'); return NEVER(); }, log: () => undefined });
  return { did, shutdown };
};

describe('a daemon stopping', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('leaves at once when asked again, its work still closing', () => {
    const { did, shutdown } = stopping();
    shutdown();
    shutdown();
    expect(did).toEqual(['closed', 'left']);
  });

  it('leaves by its deadline where its work never closes', async () => {
    vi.useFakeTimers();
    const { did, shutdown } = stopping();
    shutdown();
    expect(did).toEqual(['closed']);
    await vi.runOnlyPendingTimersAsync();
    expect(did).toEqual(['closed', 'left']);
  });

  it('stops by itself once its socket file is gone, so the next start takes over', async () => {
    vi.useFakeTimers();
    const { did } = stopping({ listening: true });
    await vi.advanceTimersToNextTimerAsync();
    await vi.waitFor(() => { expect(did).toEqual(['closed']); });
  });
});
