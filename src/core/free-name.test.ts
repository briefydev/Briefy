import { describe, expect, it } from 'vitest';
import { besideNames, firstFree, moveOnto } from './free-name.js';
import { lstat, mkdtemp, readdir, readFile, readlink, stat, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

describe('a name no other writer can take between a look and its use', () => {
  // Another process's file at the first name is passed over, never moved onto: the move itself refuses a name that is
  // there, so no look comes before it to be outrun.
  it('moves a file to the first name nothing holds, and leaves what holds the others as it was', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-free-'));
    const [from, first] = [join(dir, 'kept'), join(dir, 'kept.aside')];
    await writeFile(from, 'mine');
    await writeFile(first, 'theirs');
    const moved = await firstFree(besideNames(first, '7'), moveOnto(from));
    expect([moved.ok && moved.value, await readFile(first, 'utf8'), await readFile(join(dir, 'kept.aside.7'), 'utf8')]).toEqual([join(dir, 'kept.aside.7'), 'theirs', 'mine']);
  });

  // A settings file kept in the user's dotfiles is a link: it is moved as itself, and their file stays one file.
  it('moves a link as itself, its target as it was and still one file', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-free-link-'));
    const [real, from, to] = [join(dir, 'dotfiles.json'), join(dir, 'config.json'), join(dir, 'config.json.aside')];
    await writeFile(real, 'theirs');
    await symlink(real, from);
    const moved = await firstFree(besideNames(to, '7'), moveOnto(from));
    expect([moved.ok && moved.value, (await lstat(to)).isSymbolicLink(), await readlink(to), await readFile(real, 'utf8'), (await stat(real)).nlink]).toEqual([to, true, real, 'theirs', 1]);
    expect((await readdir(dir)).sort()).toEqual(['config.json.aside', 'dotfiles.json']);
  });

  it('says why a file that is gone could not be moved, and leaves no name held for it', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'briefy-free-gone-'));
    const moved = await firstFree(besideNames(join(dir, 'kept.aside'), '7'), moveOnto(join(dir, 'kept')));
    expect([moved.ok ? '' : moved.error.message, await readdir(dir)]).toEqual([expect.stringContaining('ENOENT'), []]);
  });

  it('stops at a refusal that is not a name already there, and says it', async () => {
    const tried: string[] = [];
    const got = await firstFree((n) => `n${String(n)}`, (at) => { tried.push(at); return Promise.reject(Object.assign(new Error('EACCES'), { code: at === 'n0' ? 'EEXIST' : 'EACCES' })); });
    expect([tried, got.ok ? '' : got.error.message]).toEqual([['n0', 'n1'], 'EACCES']);
  });
});
