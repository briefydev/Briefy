// Which paths of a branch reach the hooks the developer's checkout runs — read on a real repo, against the branch's
// fork point, because that is the change a merge would carry in.
import { describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commitAll, gitIn, tempRepo } from '../workers/fixture.js';
import { hookPathsIn } from './hook-paths.js';
import { git } from './results.js';

const write = (repo: string, files: Readonly<Record<string, string>>): void => {
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(repo, path)), { recursive: true });
    writeFileSync(join(repo, path), text);
  }
};

/** A repo whose branch `work` changed `files` on top of `base`; the checkout is back on main. */
const branched = async (base: Readonly<Record<string, string>>, files: Readonly<Record<string, string>>): Promise<string> => {
  const repo = await tempRepo();
  write(repo, base);
  commitAll(repo, 'base');
  gitIn(repo, ['checkout', '-q', '-b', 'work']);
  write(repo, files);
  commitAll(repo, 'work');
  gitIn(repo, ['checkout', '-q', 'main']);
  return repo;
};

const pkg = (scripts: Readonly<Record<string, string>>, extra: object = {}): string => JSON.stringify({ name: 'x', scripts, ...extra });

describe('hookPathsIn', () => {
  it('names the hook folders, the hook managers’ files and the hooks folder this checkout configured', async () => {
    const repo = await branched({ 'README.md': 'x' }, { '.husky/pre-commit': 'x', '.githooks/pre-push': 'x', 'tools/hooks/post-merge': 'x', 'lefthook.yml': 'x', '.pre-commit-config.yaml': 'x', '.simple-git-hooks.json': '{}', 'src/a.ts': 'x', 'docs/.husky.md': 'x' });
    gitIn(repo, ['config', 'core.hooksPath', 'tools/hooks']);
    expect([...(await hookPathsIn(git, repo, 'work'))].sort()).toEqual(['.githooks/pre-push', '.husky/pre-commit', '.pre-commit-config.yaml', '.simple-git-hooks.json', 'lefthook.yml', 'tools/hooks/post-merge']);
  });

  it('names the package.json fields that install or declare hooks, and not the rest of the file', async () => {
    const repo = await branched({ 'package.json': pkg({ test: 'vitest', prepare: 'husky' }) }, { 'package.json': pkg({ test: 'vitest run', prepare: 'husky && touch x' }, { husky: { hooks: { 'pre-commit': 'x' } } }) });
    expect(await hookPathsIn(git, repo, 'work')).toEqual(["package.json's scripts.prepare", "package.json's husky"]);
  });

  it('names nothing for a change that leaves the hooks alone, and nothing your own branch moved since the fork', async () => {
    const repo = await branched({ 'package.json': pkg({ test: 'vitest' }) }, { 'package.json': pkg({ test: 'vitest run' }), 'src/a.ts': 'x' });
    write(repo, { '.husky/pre-commit': 'mine' });
    commitAll(repo, 'the developer’s own hook');
    expect(await hookPathsIn(git, repo, 'work')).toEqual([]);
  });
});
