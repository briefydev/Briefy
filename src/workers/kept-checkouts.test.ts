import { mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from './fixture.js';
import { keptCheckouts } from './kept-checkouts.js';
import type { Worktree } from './worktree.js';

const at = (path: string, branch = 'feat/one'): Worktree => ({ path, branch, repo: '/r', base: 'main' });
const ended = (id: string, taskId: string, worktree: Worktree): Parameters<ReturnType<typeof keptCheckouts>['add']>[0] => ({ worker: { id }, taskId, worktree });

describe('the checkouts kept for a task’s next worker', () => {
  it('forget one whose folder is gone, and keep the others', async () => {
    const root = await tempDir(), there = at(join(root, 'there')), gone = at(join(root, 'gone'));
    await Promise.all([there, gone].map((w) => mkdir(w.path)));
    const kept = keptCheckouts();
    kept.add(ended('w1', '1', gone));
    kept.add(ended('w2', '2', there));
    await kept.prune();
    expect(kept.without([])).toEqual([gone, there]);
    await rm(gone.path, { recursive: true });
    await kept.prune();
    expect(kept.without([])).toEqual([there]);
  });

  it('name a branch renamed after its worker ended', () => {
    const kept = keptCheckouts(), before = at('/w/one'), after = at('/w/one', 'feat/named');
    kept.add(ended('room-1', '1', before));
    kept.renamed(ended('room-1', '1', after));
    // One already taken up is not put back by its old lease's new name.
    kept.renamed(ended('room-2', '2', after));
    expect([kept.take('1'), kept.take('1'), kept.take('2')]).toEqual([[after], [], []]);
  });
});
