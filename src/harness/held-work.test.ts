import { describe, expect, it, vi } from 'vitest';
import { gaveBack, heldIn, roomsHeld, startedOrBack, timedMap, workersHeld } from './held-work.js';

describe('what a stop would cut, as the daemon names it', () => {
  it('names each lease the runner holds: running, checking, or parked on your answer, and since when', () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000 });
    try {
      const active = timedMap<string>();
      active.set('12', 'lease');
      vi.setSystemTime(2_000);
      active.set('12', 'rotated');
      active.set('14', 'lease');
      active.set('15', 'lease');
      expect(workersHeld(active, { waits: (id) => id === '14', checking: (id) => id === '15', reviewing: (id) => id === '12' || id === '15' })).toEqual([
        { id: '12', doing: 'reviewing', since: 1_000 },
        { id: '14', doing: 'waiting on your answer', since: 2_000 },
        { id: '15', doing: 'running its checks', since: 2_000 },
      ]);
      active.delete('12');
      vi.setSystemTime(3_000);
      active.set('12', 'again');
      expect(active.since('12')).toBe(3_000);
      active.clear();
      expect([active.size, active.since('14')]).toEqual([0, undefined]);
    } finally {
      vi.useRealTimers();
    }
  });

  // The third walk (2026-11-28): five reviews failed on a thrown error and stayed "running 22m" to `briefy stop`.
  it('gives a thrown run’s worker back, and keeps the hold only where the worker would not stop', async () => {
    const park = vi.fn<(lease: string) => Promise<void>>().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('retirement unconfirmed'));
    expect(await gaveBack({ park }, undefined)).toBeNull();
    expect(park).not.toHaveBeenCalled();
    expect(await gaveBack({ park }, 'lease')).toBeNull();
    expect(await gaveBack({ park }, 'stuck')).toBe('paused because its worker could not be stopped: retirement unconfirmed; /resume to continue');
    expect(park.mock.calls).toEqual([['lease'], ['stuck']]);
  });

  // An independent read, 2026-11-29: a throw between the lease and the task's first hold of it left the worker open.
  it('parks the worker of a start that throws before its task holds it, and throws on', async () => {
    const park = vi.fn<(lease: string) => Promise<void>>().mockResolvedValue(undefined);
    await expect(startedOrBack({ park }, 'fresh', () => false, () => Promise.reject(new Error('no base')))).rejects.toThrow('no base');
    await expect(startedOrBack({ park }, 'kept', () => true, () => Promise.reject(new Error('later')))).rejects.toThrow('later');
    expect(await startedOrBack({ park }, 'fine', () => false, () => Promise.resolve('begun'))).toBe('begun');
    expect(park.mock.calls).toEqual([['fresh']]);
  });

  it('holds an agent tab whose program runs or opens, never one closed or failed to resume', () => {
    const rooms = new Map([
      ['18', { phase: 'open', state: 'working' as const }],
      ['19', { phase: 'open', state: 'idle' as const }],
      ['20', { phase: 'resuming', state: 'starting' as const }],
      ['4818', { phase: 'ended', state: 'closed' as const }],
    ]);
    expect(roomsHeld(rooms)).toEqual([{ id: '18', doing: 'agent tab, working' }, { id: '19', doing: 'agent tab, your turn' }, { id: '20', doing: 'agent tab, starting' }]);
  });

  it('names the repo each held task is in, a bare folder by its own name', () => {
    const tasks = (ids: readonly string[]) => ({ holding: () => ids.map((id) => ({ id, doing: 'running' })) });
    expect(heldIn([{ repo: '/Users/dev/linkbox', folder: '/Users/dev/linkbox', tasks: tasks(['12']) }, { repo: '', folder: '/Users/dev/notes', tasks: tasks(['3']) }, { repo: '/Users/dev/old', folder: '/Users/dev/old', tasks: {} }])).toEqual([
      { id: '12', doing: 'running', repo: 'linkbox' },
      { id: '3', doing: 'running', repo: 'notes' },
    ]);
  });
});
