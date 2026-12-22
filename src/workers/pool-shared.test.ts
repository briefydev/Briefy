import { describe, expect, it } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { jailFor } from './jail.js';
import { packsAt, preparedOn, sharedWith, yoursOf } from './pool-shared.js';

describe('what a worker’s jail is handed to read in a hidden folder', () => {
  const spec = { backend: 'off', worktree: '/w', writable: [], net: 'none', home: '/h', denied: [], guarded: [], vendor: [] } as const;
  it('is a room’s memory and the repo’s packs, and nothing at all where there is neither', () => {
    expect(sharedWith(null, [])).toEqual({});
    expect(sharedWith('/home/.cli/memory', [])).toEqual({ shared: ['/home/.cli/memory'] });
    expect(sharedWith(null, ['/b/packs/video'])).toEqual({ shared: ['/b/packs/video'] });
    expect(sharedWith('/home/.cli/memory', ['/b/packs/video', '/b/packs/sheet'])).toEqual({ shared: ['/home/.cli/memory', '/b/packs/video', '/b/packs/sheet'] });
    // A reviewer's jail also reads the store folders of what the reviewed task's checks kept, and names them apart: its
    // cards read a look into them as no reach past its checkout (`describe.ts`).
    expect(sharedWith(null, ['/b/packs/video'], ['/b/artifacts/ab/abcd'])).toEqual({ shared: ['/b/packs/video', '/b/artifacts/ab/abcd'], shown: ['/b/artifacts/ab/abcd'] });
    expect(sharedWith(null, [], undefined)).toEqual({});
    // The folders of yours its adapter's CLI reads (`WorkerAdapter.shares`), named apart so a respawn on the jail reads the same.
    expect(sharedWith('/home/.cli/memory', ['/b/packs/video'], undefined, ['/home/.claude/hooks'])).toEqual({ shared: ['/home/.cli/memory', '/home/.claude/hooks', '/b/packs/video'], yours: ['/home/.claude/hooks'] });
    expect(sharedWith(null, [], [], [])).toEqual({});
  });

  it('finds the folders of yours an adapter reads before each spawn, as it hands them, and none for one that reads none', async () => {
    const asked: string[] = [];
    const shares = (home: string): Promise<readonly string[]> => { asked.push(home); return Promise.resolve([join(home, '.claude', 'hooks')]); };
    expect([await yoursOf({ shares }), await yoursOf({ shares: () => Promise.resolve([]) }), await yoursOf({})]).toEqual([{ yours: [join(homedir(), '.claude', 'hooks')] }, {}, {}]);
    expect(asked).toEqual([homedir()]);
    // …and a respawn on the jail is prepared with the same.
    expect(preparedOn(jailFor({ ...spec, shells: '/s', ...sharedWith(null, [], [], ['/home/.claude/hooks']) }))).toEqual({ shells: '/s', yours: ['/home/.claude/hooks'] });
  });

  it('shows a worker no kept folders, and carries a reviewer’s onto the jail its cards read', () => {
    // No worker but a reviewer is handed any (`harness/kept-shown.ts keptFoldersFor`), so its jail names none.
    expect(sharedWith('/home/.cli/memory', ['/b/packs/video'], [])).toEqual({ shared: ['/home/.cli/memory', '/b/packs/video'] });
    const shownOn = (shown: readonly string[]): readonly string[] | undefined => jailFor({ ...spec, ...sharedWith(null, ['/b/packs/video'], shown) }).shown;
    expect([shownOn(['/b/artifacts/ab/abcd']), shownOn([])]).toEqual([['/b/artifacts/ab/abcd'], undefined]);
  });

  it('reads the packs once a spawn, and none where the pool was given no reader', () => {
    let reads = 0;
    expect(packsAt(() => { reads += 1; return ['/b/packs/video']; })).toEqual(['/b/packs/video']);
    expect([reads, packsAt(undefined)]).toEqual([1, []]);
    expect(packsAt(() => ['/b/packs/video'], { textOnly: true })).toEqual([]);
  });
});
