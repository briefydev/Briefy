// The socket written down (`docs/sdk.md`, plan step 2b): every event the bus carries is in its events list, and the
// list names none the bus lost. The methods are E59's to hold, off the daemon's real handler table.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const doc = readFileSync(new URL('../../docs/sdk.md', import.meta.url), 'utf8');
const source = readFileSync(new URL('./events.ts', import.meta.url), 'utf8');

describe('docs/sdk.md', () => {
  it('names every event the bus carries, and none it does not', () => {
    const types = [...source.matchAll(/type: z\.literal\('([a-z.]+)'\)/gu)].map((m) => m[1]);
    const listed = [...doc.slice(doc.indexOf('## Events')).matchAll(/`([a-z]+\.[a-z.]+)`/gu)].map((m) => m[1]);
    expect(types.length).toBeGreaterThan(0);
    expect(types.filter((t) => !listed.includes(t))).toEqual([]);
    expect(listed.filter((t) => !types.includes(t))).toEqual([]);
  });
});
