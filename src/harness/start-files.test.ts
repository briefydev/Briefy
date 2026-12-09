// The files a phone starts a project with (2026-11-24): hostile paths, limits, and what is taken back when a write fails.
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { identity, refusedFiles, takenAway, writeFiles } from './start-files.js';
import { err, ok } from '../core/result.js';
import { tempDir } from '../workers/fixture.js';

const named = (...paths: readonly string[]): { path: string; text: string }[] => paths.map((path) => ({ path, text: path }));
const sized = (...sizes: readonly number[]): { path: string; text: string }[] => sizes.map((n, i) => ({ path: `f${String(i)}`, text: 'x'.repeat(n) }));
const EXECUTE = 0o111;

describe('the files of a new project', () => {
  it.each(['README.md', 'src/a b/_x-1.ts', 'a/b/c/d/e/f', '.gitignore', '.env.example', '.editorconfig', 'a/x.b'])('takes the path %s', (path) => {
    expect(refusedFiles(named(path))).toBeNull();
  });

  it.each([
    '', '.', '..', '../x', 'a/../b', 'a/..', '/etc/x', 'a//b', 'a/', '/', 'a\\b', './a', '~/a', '-rf', ' a', 'a ', 'a.', 'a /b', 'a./b',
    '.git', '.git/hooks/pre-commit', '.GIT/config', 'a/.git/config', '.GITIGNORE', 'a/.gitignore', 'a/.env.example', '.env', '.gitattributes',
    '.gitmodules', '.husky/pre-commit', '.gitignore/x', 'a/b/c/d/e/f/g', 'café', 'cafe\u0301', 'a\nb', 'a\n', 'a\0b', 'a:b', 'git~1', 'C:\\x', '\u202Ea', 'a*',
  ])('refuses the path %j', (path) => {
    expect(refusedFiles(named('fine', path))).toBe('file 2 has a path a project cannot start with');
  });

  it.each([[['a', 'a']], [['a', 'A']], [['.gitignore', '.gitignore']], [['a', 'a/b']], [['A/b/c', 'a/B']], [['src/a', 'Src/b']], [['x/y/a', 'x/Y/b']]])('refuses paths that meet on a disk: %j', (paths) => {
    expect(refusedFiles(named(...paths))).toBe('two of the files have the same path, or one is also a folder');
  });

  it('holds the limits to the byte, in UTF-8', () => {
    expect(refusedFiles(sized(...Array.from({ length: 20 }, () => 1)))).toBeNull();
    expect(refusedFiles(sized(...Array.from({ length: 21 }, () => 1)))).toBe('a project starts with 20 files at most');
    expect(refusedFiles(sized(100_000, 100_000, 100_000))).toBeNull();
    expect(refusedFiles(sized(1, 100_001))).toBe('file 2 is over 100000 bytes');
    expect(refusedFiles(sized(100_000, 100_000, 100_000, 1))).toBe('the files are over 300000 bytes together');
    expect(refusedFiles([{ path: 'a', text: 'é'.repeat(50_001) }])).toBe('file 1 is over 100000 bytes');
  });
});

/** A folder just made, and nothing written in it yet. */
const fresh = async (): Promise<{ readonly folder: string; readonly w: Parameters<typeof writeFiles>[0] }> => {
  const folder = join(realpathSync(await tempDir()), 'new');
  mkdirSync(folder);
  return { folder, w: { top: await identity(folder), written: [] } };
};

describe('writing them', () => {
  it('writes each plain and not executable, and takes back all of it and the folder', async () => {
    const { folder, w } = await fresh();
    expect(await writeFiles(w, named('a/b/one', 'a/two', '.gitignore'))).toEqual(ok(null));
    expect(readFileSync(join(folder, 'a/b/one'), 'utf8')).toBe('a/b/one');
    expect(lstatSync(join(folder, 'a/two')).mode & EXECUTE).toBe(0);
    mkdirSync(join(folder, '.git'));
    expect(await takenAway(w)).toBe(true);
    expect(existsSync(folder)).toBe(false);
  });

  it('never writes through a link or over a file or folder already there', async () => {
    const { folder, w } = await fresh();
    const outside = join(folder, '..', 'outside');
    mkdirSync(outside);
    symlinkSync(outside, join(folder, 'dir'));
    symlinkSync(join(outside, 'made'), join(folder, 'link'));
    writeFileSync(join(folder, 'mine'), 'mine');
    for (const path of ['dir/x', 'link', 'mine']) expect(await writeFiles(w, named(path))).toEqual(err('EEXIST'));
    expect([readdirSync(outside), readFileSync(join(folder, 'mine'), 'utf8')]).toEqual([[], 'mine']);
    expect(await takenAway(w)).toBe(false);
    expect(readdirSync(folder).sort()).toEqual(['dir', 'link', 'mine']);
  });

  it('writes nothing in a folder that took the name of the one it made', async () => {
    const { folder, w } = await fresh();
    renameSync(folder, `${folder}-was`);
    mkdirSync(folder);
    expect(await writeFiles(w, named('a/b', 'c'))).toEqual(err(''));
    expect(await takenAway(w)).toBe(false);
    expect([readdirSync(folder), readdirSync(`${folder}-was`)]).toEqual([[], []]);
  });

  it('follows no link put in place of a folder it made', async () => {
    const { folder, w } = await fresh();
    await writeFiles(w, named('a/one'));
    renameSync(join(folder, 'a'), join(folder, '..', 'a-was'));
    symlinkSync(join(folder, '..', 'a-was'), join(folder, 'a'));
    expect(await writeFiles(w, named('a/two'))).toEqual(err(''));
    expect(await takenAway(w)).toBe(false);
    expect(readdirSync(join(folder, '..', 'a-was'))).toEqual(['one']);
  });

  it.each([
    ['a file edited since', (folder: string) => { writeFileSync(join(folder, 'a/one'), 'longer than it was'); }],
    ['a file put in deep', (folder: string) => { writeFileSync(join(folder, 'a/stray'), 'mine'); }],
    ['a .git that is not at the top', (folder: string) => { mkdirSync(join(folder, 'a/.git')); }],
  ])('takes nothing back after %s', async (_, touch) => {
    const { folder, w } = await fresh();
    await writeFiles(w, named('a/one', 'two'));
    touch(folder);
    expect(await takenAway(w)).toBe(false);
    expect([existsSync(join(folder, 'a/one')), existsSync(join(folder, 'two'))]).toEqual([true, true]);
  });
});
