// `.worktreeinclude` (rooms P1b, task row 4): what it names and the repo ignores reaches a room's checkout; nothing else.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { commitAll, tempDir, tempRepo } from './fixture.js';
import { copyIncluded } from './worktree-include.js';

describe('.worktreeinclude', () => {
  it('copies what it names that the repo ignores, never what the repo does not ignore, never over what is there', async () => {
    const repo = await tempRepo();
    writeFileSync(join(repo, '.gitignore'), 'node_modules/\n.env*\n*.log\n');
    writeFileSync(join(repo, '.worktreeinclude'), '.env\n.env.local\nconfig/secret.json\n');
    commitAll(repo, 'ignore and include');
    mkdirSync(join(repo, 'config'));
    for (const [path, text] of [['.env', 'A=1\n'], ['.env.local', 'B=2\n'], ['.env.example', 'C=3\n'], ['debug.log', 'x\n'], ['config/secret.json', '{}\n']] as const) writeFileSync(join(repo, path), text);
    const to = await tempDir();
    writeFileSync(join(to, '.env.local'), 'mine\n');
    expect(await copyIncluded(repo, to)).toEqual(['.env']);
    expect(readFileSync(join(to, '.env'), 'utf8')).toBe('A=1\n');
    expect(readFileSync(join(to, '.env.local'), 'utf8')).toBe('mine\n');
    expect(existsSync(join(to, 'config/secret.json'))).toBe(false);
    expect(existsSync(join(to, '.env.example'))).toBe(false);
  });

  it('copies nothing where the repo keeps no such file', async () => {
    expect(await copyIncluded(await tempRepo(), await tempDir())).toEqual([]);
  });
});
