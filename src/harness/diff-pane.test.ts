// The diff pane's call (`diff-pane.ts`, scale step 1): asked again and again while the task stands still — every beat
// of a worker's stream — it reads git once; a stored event of the task, a change of its row or of its checkout's git
// files reads it again, and another task's events do not.
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { createBus } from '../core/events.js';
import { commitFiles, fixtureRepo, gitSync, headSha, tempDir } from '../workers/fixture.js';
import { paneHandler } from './diff-pane.js';
import { doneTask } from './fixture.js';

/** Every git the daemon itself ran, by its first word. */
const ran = vi.hoisted(() => ({ git: 0 }));
vi.mock('../core/git-output.js', async (load) => (await import('../core/git-fixture.js')).gitCounted(load<typeof import('../core/git-output.js')>, () => { ran.git += 1; }));

describe('the diff pane, asked on every beat', () => {
  it('reads git once while the task stands still, and again once it moves', async () => {
    // A task's checkout as the pool cuts one: its own worktree on a detached HEAD, its branch beside it.
    const repo = await fixtureRepo({ 'f.txt': 'a\n' }, 'base');
    const base = headSha(repo);
    const checkout = join(await tempDir(), 'checkout');
    gitSync(repo, ['branch', 'feat/x']);
    gitSync(repo, ['worktree', 'add', '-q', '--detach', checkout, 'feat/x']);
    await commitFiles(checkout, { 'f.txt': 'b\n' }, 'the change');
    const { store, id } = doneTask({ repo, base });
    expect(store.updateTask(id, { worktree: checkout, branch: 'feat/x' }).ok).toBe(true);
    const bus = createBus();
    const ask = paneHandler({ store, bus, inRepo: (then) => then(repo) });
    const asked = async (): Promise<number> => {
      const before = ran.git;
      const answer = await ask({ taskId: id });
      expect(answer.ok).toBe(true);
      return ran.git - before;
    };
    expect(await asked()).toBeGreaterThan(0);
    expect([await asked(), await asked(), await asked()]).toEqual([0, 0, 0]);
    // Another task's call moves nothing here; this task's own does.
    const call = (taskId: string): void => { bus.emit({ type: 'worker.tool', taskId, workerId: 'w', name: 'Write', input: {}, parent: null, id: 'c' }); };
    call(`${id}0`);
    expect(await asked()).toBe(0);
    call(id);
    expect(await asked()).toBeGreaterThan(0);
    // A commit in its checkout moves git's own files.
    await commitFiles(checkout, { 'f.txt': 'c\n' }, 'another change');
    expect(await asked()).toBeGreaterThan(0);
    expect(await asked()).toBe(0);
  });
});
