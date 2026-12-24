// A merge leaves a submodule it adds empty, and one it moves at its old commit, as git's own does: the landing says so.
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { formOf } from '../ui/forms.js';
import { submoduleAdded, submoduled, submoduleMoved } from '../workers/submodule-fixture.js';
import { recording } from './fixture.js';
import { wakeLine } from './front-wake.js';
import { reclaimSpent } from './reclaim.js';
import { mergeTask } from './results.js';
import { board, git, readyTask, type Ready } from './task-fixture.js';

/** The task merged by `/merge`: its line, the news of it, its row in the conversation, and what is said of its checkout. */
const landed = async (r: Ready) => {
  const { bus, seen } = recording();
  const merged = await mergeTask({ store: r.store, bus }, r.repo, r.id);
  if (!merged.ok) throw new Error(merged.error);
  const news = seen.filter((e) => e.type === 'task.merged');
  const kept = (): readonly string[] => seen.flatMap((e) => (e.type === 'task.alert' && e.kind === 'kept' ? [e.detail] : []));
  return { bus, kept, said: [merged.value, ...news.map((e) => wakeLine(e) ?? ''), ...news.map((e) => { const row = formOf(e); return row?.kind === 'pair' ? row.result : ''; })] };
};

describe('a landing that adds or moves a submodule', () => {
  it('names a new one with the command that fills it, fetches nothing, and keeps the checkout that holds its commits', async () => {
    const r = await readyTask();
    await submoduleAdded(r.path, 'my lib');
    const { bus, kept, said } = await landed(r);
    expect(said).toHaveLength(3);
    for (const line of said) expect(line).toContain("submodules added or moved: my lib — not fetched here; `git submodule update --init -- 'my lib'` fills them");
    expect([readdirSync(join(r.repo, 'my lib')), existsSync(join(r.repo, '.git', 'modules'))]).toEqual([[], false]);
    // Its commits may be nowhere else: never forced away, and said once however often a sweep comes by.
    await reclaimSpent(r.store, r.repo, Date.now(), { bus });
    expect(kept()).toEqual([expect.stringContaining(`${r.path} is kept: it holds submodules, and commits made in them may exist nowhere else`)]);
    expect([existsSync(join(r.path, 'my lib', '.git')), board(r.store, r.id)?.worktree]).toEqual([true, r.path]);
  });

  it('names one moved to another commit, and says nothing where the work touched none', async () => {
    const before = (repo: string): void => { git(repo, ['pull', '-q', '--no-rebase', '--allow-unrelated-histories', '--no-edit', sub, 'HEAD']); };
    const sub = await submoduled();
    const moved = await readyTask({ before });
    submoduleMoved(moved.path, 'sub');
    for (const line of (await landed(moved)).said) expect(line).toContain('submodules added or moved: sub — not fetched here; `git submodule update --init -- sub` fills them');
    const none = await readyTask({ before });
    const quiet = await landed(none);
    expect([quiet.said.filter((line) => line.includes('submodule')), quiet.kept(), existsSync(none.path)]).toEqual([[], [], false]);
  });
});
