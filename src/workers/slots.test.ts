// A warm slot no task claimed, left by a daemon that crashed or restarted (`slots.ts pruneSlots`). The prune removed
// only checkouts on a `briefy/slot-*` branch, and since task row 107 a slot stands on none: such a slot stayed on
// disk for good. Now it goes at the next start, unless its daemon lives, a row names it, or it holds uncommitted work.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NO_RULES, tempRepo } from './fixture.js';
import { pruneSlots } from './slots.js';
import { createWorktree, gitIn } from './worktree.js';

const HALF_DONE = 'half-done.txt';
const WORK = 'the work in progress\n';

/** The checkouts git lists for `repo`, as `git worktree list --porcelain` prints them. */
const checkoutsOf = async (repo: string): Promise<string> => {
  const listed = await gitIn(repo, ['worktree', 'list', '--porcelain']);
  if (!listed.ok) throw listed.error;
  return listed.value;
};

describe('a warm slot a dead daemon left', () => {
  const [DEAD, LIVE] = [4_000_001, 4_000_002];
  const alive = (pid: number): boolean => pid === LIVE;
  /** A repo with one slot cut the way the pool cuts one, its folder naming the daemon `pid`. */
  const slotOf = async (pid: number): Promise<{ readonly repo: string; readonly path: string }> => {
    const repo = await tempRepo();
    const name = `briefy/slot-${String(pid)}-cafe-1`;
    const wt = await createWorktree(repo, name, NO_RULES, { detach: true, clone: true, slot: true, dir: name });
    if (!wt.ok) throw wt.error;
    return { repo, path: wt.value.path };
  };

  it('is removed at the next start when no row names it', async () => {
    const { repo, path } = await slotOf(DEAD);
    await pruneSlots(repo, { named: () => [], alive });
    expect([existsSync(path), (await checkoutsOf(repo)).includes(path)]).toEqual([false, false]);
  });

  it('stays while its daemon lives', async () => {
    const { repo, path } = await slotOf(LIVE);
    await pruneSlots(repo, { named: () => [], alive });
    expect(await checkoutsOf(repo)).toContain(path);
  });

  it('stays while a row names it', async () => {
    const { repo, path } = await slotOf(DEAD);
    await pruneSlots(repo, { named: () => [path], alive });
    expect(await checkoutsOf(repo)).toContain(path);
  });

  it('stays while it holds uncommitted work, or while the rows cannot be read', async () => {
    const [held, unread] = [await slotOf(DEAD), await slotOf(DEAD)];
    writeFileSync(join(held.path, HALF_DONE), WORK);
    await pruneSlots(held.repo, { named: () => [], alive });
    await pruneSlots(unread.repo, { named: () => null, alive });
    expect([readFileSync(join(held.path, HALF_DONE), 'utf8'), (await checkoutsOf(unread.repo)).includes(unread.path)]).toEqual([WORK, true]);
  });
});
