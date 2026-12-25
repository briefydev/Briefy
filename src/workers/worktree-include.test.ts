// `.worktreeinclude` (rooms P1b, task row 4): what it names and the repo ignores reaches a room's checkout; nothing else.
import { describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { commitAll, fixtureRepo, tempDir, tempRepo } from './fixture.js';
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
    expect(await copyIncluded(repo, to)).toEqual({ copied: ['.env'], left: [] });
    expect(readFileSync(join(to, '.env'), 'utf8')).toBe('A=1\n');
    expect(readFileSync(join(to, '.env.local'), 'utf8')).toBe('mine\n');
    expect(existsSync(join(to, 'config/secret.json'))).toBe(false);
    expect(existsSync(join(to, '.env.example'))).toBe(false);
  });

  it('copies nothing where the repo keeps no such file', async () => {
    expect(await copyIncluded(await tempRepo(), await tempDir())).toEqual({ copied: [], left: [] });
  });

  it('writes only inside the checkout: a file whose path a link there stands on is left out and named', async () => {
    const named = ['.env', '.env.local', 'config/secret.json'], list = `${named.join('\n')}\n`;
    const repo = await fixtureRepo({ '.gitignore': list, '.worktreeinclude': list }, 'the project'), to = await tempDir(), elsewhere = await tempDir();
    mkdirSync(join(repo, 'config'));
    for (const path of named) writeFileSync(join(repo, path), 'yours\n');
    symlinkSync(join(elsewhere, 'not-there'), join(to, '.env'));
    symlinkSync(elsewhere, join(to, 'config'));
    const { copied, left } = await copyIncluded(repo, to);
    expect([copied, left]).toEqual([['.env.local'], ['.env', 'config/secret.json'].map((path) => `${path} (a link or a file stands on its path)`)]);
    expect(readdirSync(elsewhere)).toEqual([]);
  });

  it('names nothing of an install linked in, a file whose folder is a plain file there, and a linked folder once, with how many files it keeps out', async () => {
    const list = '.venv\nconfig/secret.json\nvendor\n', repo = await fixtureRepo({ '.gitignore': list, '.worktreeinclude': list }, 'the project'), to = await tempDir();
    for (const path of ['.venv/bin/python', '.venv/pyvenv.cfg', 'config/secret.json', 'vendor/a.txt', 'vendor/lib/b.txt']) { mkdirSync(dirname(join(repo, path)), { recursive: true }); writeFileSync(join(repo, path), 'yours\n'); }
    symlinkSync(join(repo, '.venv'), join(to, '.venv'));
    writeFileSync(join(to, 'config'), 'a file\n');
    symlinkSync(await tempDir(), join(to, 'vendor'));
    const { copied, left } = await copyIncluded(repo, to);
    expect([copied, [...left].sort()]).toEqual([[], ['config/secret.json (a link or a file stands on its path)', 'vendor (2 files: a link or a file stands on their path)']]);
  });
});
