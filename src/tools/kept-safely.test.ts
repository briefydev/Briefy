import { describe, expect, it, vi } from 'vitest';
import { recording } from '../harness/fixture.js';
import type { Snap } from '../harness/snapshot.js';
import { snapSettled } from './kept-safely.js';

vi.mock('../harness/snapshot.js', () => ({ settleSnap: () => Promise.reject(new Error('EPERM: operation not permitted')), takeSnap: () => Promise.reject(new Error('unused')) }));

describe('the copies around a command', () => {
  it('answers nothing to take back where settling throws, and shows that the line has no ^Z', async () => {
    const { bus, seen } = recording();
    const snap: Snap = { id: 'x', root: '/p', dir: '/e/x', was: new Map(), skip: new Set(), unkept: [] };
    expect(await snapSettled(snap, 'mv a b', { bus, turnId: 't1' })).toBe(0);
    expect(seen.filter((e) => e.type === 'turn.unmodeled')).toMatchObject([{ turnId: 't1', kind: 'no copy', text: '^Z cannot put back what “mv a b” changed: EPERM: operation not permitted' }]);
  });
});
