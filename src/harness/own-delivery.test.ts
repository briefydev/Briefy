import { afterEach, describe, expect, it, vi } from 'vitest';
import { mayBriefy } from './own-delivery.js';

afterEach(() => { vi.unstubAllEnvs(); });

describe('Briefy delivering on its own', () => {
  it('holds an unattended merge, PR, push or deploy while the jail is off', () => {
    vi.stubEnv('BRIEFY_JAIL', 'off');
    for (const verb of ['merge', 'pr', 'push', 'deploy'] as const) {
      const held = mayBriefy({ unattended: true }, verb);
      expect(held.ok ? '' : held.error, verb).toContain('the jail is off (BRIEFY_JAIL=off)');
    }
  });

  it('lets the same act through when it was typed', () => {
    vi.stubEnv('BRIEFY_JAIL', 'off');
    expect(mayBriefy({}, 'merge').ok).toBe(true);
  });

  it('lets an unattended act through while the jail is on', () => {
    vi.stubEnv('BRIEFY_JAIL', '');
    expect(mayBriefy({ unattended: true }, 'merge').ok).toBe(true);
  });
});
