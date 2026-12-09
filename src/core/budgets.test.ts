import { describe, expect, it, vi } from 'vitest';
import { checkpointLimit, rotationOff, WORKER } from './budgets.js';

describe('the rotation point (E162 arm, task row 32 lever 3)', () => {
  it('is the smaller of the window share and checkpointTokens, unless a bench arm sets it', () => {
    expect(checkpointLimit(1_000_000)).toBe(WORKER.checkpointTokens);
    process.env['BRIEFY_CHECKPOINT_TOKENS'] = '100000';
    try {
      expect(checkpointLimit(1_000_000)).toBe(100_000);
      expect(checkpointLimit(100_000)).toBe(60_000);
    } finally {
      delete process.env['BRIEFY_CHECKPOINT_TOKENS'];
    }
  });

  it('has no ceiling a context reaches in a bench arm with rotation off, and stays a JSON number', () => {
    vi.stubEnv('BRIEFY_CHECKPOINT_TOKENS', 'off');
    try {
      expect(rotationOff()).toBe(true);
      for (const window of [100_000, 1_000_000]) expect(checkpointLimit(window)).toBe(Number.MAX_SAFE_INTEGER);
      expect(JSON.parse(JSON.stringify({ ceiling: checkpointLimit(200_000) }))).toEqual({ ceiling: Number.MAX_SAFE_INTEGER });
    } finally { vi.unstubAllEnvs(); }
    expect(rotationOff()).toBe(false);
    expect(checkpointLimit(1_000_000)).toBe(WORKER.checkpointTokens);
  });
});
