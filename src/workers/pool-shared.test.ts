import { describe, expect, it } from 'vitest';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { jailFor } from './jail.js';
import { packsAt, sharedWith } from './pool-shared.js';

describe('what a worker’s jail is handed to read in a hidden folder', () => {
  it('is a room’s memory and the repo’s packs, and nothing at all where there is neither', () => {
    expect(sharedWith(null, [])).toEqual({});
    expect(sharedWith('/home/.cli/memory', [])).toEqual({ shared: ['/home/.cli/memory'] });
    expect(sharedWith(null, ['/b/packs/video'])).toEqual({ shared: ['/b/packs/video'] });
    expect(sharedWith('/home/.cli/memory', ['/b/packs/video', '/b/packs/sheet'])).toEqual({ shared: ['/home/.cli/memory', '/b/packs/video', '/b/packs/sheet'] });
    // A reviewer's jail also reads the store folders of what the reviewed task's checks kept, and names them apart: its
    // cards read a look into them as no reach past its checkout (`describe.ts`).
    expect(sharedWith(null, ['/b/packs/video'], ['/b/artifacts/ab/abcd'])).toEqual({ shared: ['/b/packs/video', '/b/artifacts/ab/abcd'], shown: ['/b/artifacts/ab/abcd'] });
    expect(sharedWith(null, [], undefined)).toEqual({});
    // The scripts your hooks run, for an adapter that declares them (`WorkerAdapter.shares`), and nothing for one that does not.
    const shares = (home: string): readonly string[] => [join(home, '.claude', 'hooks')];
    expect(sharedWith('/home/.cli/memory', ['/b/packs/video'], undefined, { shares })).toEqual({ shared: ['/home/.cli/memory', join(homedir(), '.claude', 'hooks'), '/b/packs/video'] });
    expect(sharedWith(null, [], [], {})).toEqual({});
  });

  it('shows a worker no kept folders, and carries a reviewer’s onto the jail its cards read', () => {
    // No worker but a reviewer is handed any (`harness/kept-shown.ts keptFoldersFor`), so its jail names none.
    expect(sharedWith('/home/.cli/memory', ['/b/packs/video'], [])).toEqual({ shared: ['/home/.cli/memory', '/b/packs/video'] });
    const spec = { backend: 'off', worktree: '/w', writable: [], net: 'none', home: '/h', denied: [], guarded: [], vendor: [] } as const;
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
