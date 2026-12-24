// A checkout gets the packages at the project's top. A folder below it with its own started without them, its tests ran on
// the top's version of the runner, and nothing said so.
import { beforeEach, describe, expect, it } from 'vitest';
import { lstatSync, readdirSync, readFileSync, readlinkSync } from 'node:fs';
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commitAll, NO_RULES, tempDir, tempRepo } from './fixture.js';
import { lackedNotice, lackedSaid } from './lacked-below.js';
import { createWorktree, gitIn, renameBranch, type Worktree } from './worktree.js';

/** A package installed under `at`, as a manager leaves it. */
const install = async (at: string, name: string, version = '3.2.7'): Promise<void> => {
  const dir = join(at, 'node_modules', name);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name, version }));
};

/** A project with packages at its top, and these folders below it, each with a manifest. */
const project = async (folders: readonly string[]): Promise<string> => {
  const repo = await tempRepo();
  await writeFile(join(repo, '.gitignore'), 'node_modules\n');
  for (const folder of ['', ...folders]) {
    await mkdir(join(repo, folder), { recursive: true });
    await writeFile(join(repo, folder, 'package.json'), '{}');
  }
  commitAll(repo, 'folders');
  await install(repo, 'vitest', '4.1.12');
  return repo;
};

const cut = async (repo: string): Promise<Worktree> => {
  const made = await createWorktree(repo, 'feat/below', NO_RULES, { detach: true });
  if (!made.ok) throw made.error;
  return made.value;
};
const rulesIn = (w: Worktree): Promise<string> => readFile(join(w.path, 'AGENTS.md'), 'utf8');
const said = (w: Worktree): Promise<string> => lackedSaid(gitIn, { repo: w.repo, dir: w.path });

/** Every path under a folder with what it is, its times and its bytes: equal only where nothing was written, moved or removed. */
const treeOf = (root: string): readonly string[] => readdirSync(root).filter((name) => name !== '.git').sort().flatMap((name) => {
  const at = join(root, name), entry = lstatSync(at);
  const held = entry.isSymbolicLink() ? readlinkSync(at) : entry.isFile() ? readFileSync(at, 'utf8') : '';
  return [[at, entry.ino, entry.mode, entry.mtimeMs, entry.ctimeMs, held].join('|'), ...(entry.isDirectory() ? treeOf(at) : [])];
});

const RUNS_ON = 'a command run there uses what is installed above it, which can be another version';

describe('packages below the top that a checkout has not got', () => {
  let repo = '';
  beforeEach(async () => {
    repo = await project(['packages/pricing', 'apps/web', 'client', 'packages/plain']);
    await install(join(repo, 'packages/pricing'), 'vitest');
    await install(join(repo, 'apps/web'), '@scope/runner');
  });

  it('are named to the worker, on the start line and as the checks start, and the user’s own tree is left as it was', async () => {
    const before = treeOf(repo);
    const w = await cut(repo);
    const fact = `apps/web, packages/pricing have installed packages in the main checkout that are not in this one: ${RUNS_ON}`;
    expect(await rulesIn(w)).toContain(`- When this checkout was set up: ${fact}.`);
    expect(lackedNotice(w.path)).toBe(fact);
    expect(await said(w)).toBe(`as the checks started, ${fact}`);
    expect(treeOf(repo)).toEqual(before);
  });

  it('are not claimed where a folder holds only caches and links to programs, or is not on the task’s branch', async () => {
    await rm(join(repo, 'packages/pricing/node_modules'), { recursive: true });
    await rm(join(repo, 'apps/web/node_modules'), { recursive: true });
    await mkdir(join(repo, 'client/node_modules/.vite'), { recursive: true });
    await mkdir(join(repo, 'client/node_modules/.bin'));
    const w = await cut(repo);
    await mkdir(join(repo, 'later'));
    await writeFile(join(repo, 'later/package.json'), '{}');
    commitAll(repo, 'a folder the task does not have');
    await install(join(repo, 'later'), 'vitest');
    expect([await said(w), lackedNotice(w.path), (await rulesIn(w)).includes('When this checkout was set up')]).toEqual(['', '', false]);
  });

  it('are named while a folder is half filled or links to nothing, and no longer once it is whole', async () => {
    await rm(join(repo, 'apps/web/node_modules'), { recursive: true });
    await install(join(repo, 'packages/pricing'), 'vite');
    const w = await cut(repo), member = join(w.path, 'packages/pricing');
    await install(member, 'vitest');
    expect(await said(w)).toContain('packages/pricing has installed packages');
    await symlink(join(w.path, 'gone'), join(member, 'node_modules/vite'));
    expect(await said(w)).toContain('packages/pricing has installed packages');
    await rm(join(member, 'node_modules/vite'));
    await mkdir(join(member, 'node_modules/vite'));
    expect(await said(w)).toContain('packages/pricing has installed packages');
    await install(member, 'vite');
    expect(await said(w)).toBe('');
  });

  it('are looked for without a write through a link the worker left in their place', async () => {
    const w = await cut(repo), outside = await tempDir();
    await writeFile(join(outside, 'mine'), 'kept');
    await symlink(outside, join(w.path, 'packages/pricing/node_modules'));
    const before = [treeOf(outside), treeOf(repo)];
    expect(await said(w)).toContain('apps/web, packages/pricing have');
    expect([treeOf(outside), treeOf(repo)]).toEqual(before);
  });

  it('are looked for again when a spare is claimed, so a folder installed since is named', async () => {
    await rm(join(repo, 'apps/web/node_modules'), { recursive: true });
    const w = await cut(repo);
    await install(join(repo, 'client'), 'vitest');
    const claimed = await renameBranch(w, 'feat/claimed', NO_RULES, { fresh: true });
    if (!claimed.ok) throw claimed.error;
    expect(lackedNotice(claimed.value.path)).toContain('client, packages/pricing have');
    expect(await rulesIn(claimed.value)).toContain('client, packages/pricing have');
  });
});

it('names twelve folders on a line, says how many more, and gives the verdict all of them', async () => {
  const folders = Array.from({ length: 14 }, (_, i) => `packages/p${String(i).padStart(2, '0')}`);
  const repo = await project(folders);
  await Promise.all(folders.map((folder) => install(join(repo, folder), 'vitest')));
  const w = await cut(repo);
  const lines = (await said(w)).split('\n');
  expect(lines[0]).toContain('packages/p11 and 2 more have installed packages');
  expect(lines[1]).toBe(`all of them: ${folders.join(', ')}`);
});
