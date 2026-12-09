import { afterEach, expect, it } from 'vitest';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stageExternalGoalReferences } from './goal-external-files.js';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true }))); });

const fixture = async (): Promise<{ repo: string; home: string; root: string; goalFiles: string }> => {
  const root = await mkdtemp(join(tmpdir(), 'goal-reference-edges-'));
  roots.push(root);
  const repo = join(root, 'repo'), home = join(root, 'home');
  await Promise.all([mkdir(repo), mkdir(home)]);
  return { repo, home, root, goalFiles: join(root, 'saved') };
};

it('ignores repository aliases and URL schemes while recognizing relative paths that traverse out', async () => {
  const options = await fixture();
  const original = join(options.home, 'image.png'), alias = join(options.root, 'alias');
  await writeFile(original, 'outside');
  await writeFile(join(options.repo, 'local.png'), 'inside');
  await symlink(options.repo, alias);
  const relative = './unused/../../home/image.png';
  const words = `Use (${relative}), ${join(alias, 'local.png')} and file://${original}; ftp://example.test/image.png`;
  const result = await stageExternalGoalReferences(words, options);
  expect(result).toMatchObject({
    found: [{ text: relative, start: words.indexOf(relative), end: words.indexOf(relative) + relative.length, matches: [original] }],
    missing: [],
  });
  expect(await readFile(result.found[0]?.stored[0] ?? '', 'utf8')).toBe('outside');
});

it('copies equal basenames separately and materializes symlink children within a copied folder', async () => {
  const options = await fixture();
  const left = join(options.root, 'left'), right = join(options.root, 'right');
  await Promise.all([mkdir(left), mkdir(right)]);
  const first = join(left, 'original.png'), second = join(right, 'original.png');
  await writeFile(first, 'first image');
  await writeFile(second, 'second image');
  await symlink(first, join(right, 'linked.png'));
  const staged = await stageExternalGoalReferences(`${first} ${second} ${right}`, options);
  const paths = staged.found.flatMap((reference) => reference.stored);
  expect(new Set(paths).size).toBe(3);
  expect(await Promise.all(paths.slice(0, 2).map((path) => readFile(path, 'utf8')))).toEqual(['first image', 'second image']);
  await rm(left, { recursive: true });
  const folder = paths[2];
  if (folder === undefined) throw new Error('Folder copy was not returned');
  expect(await readFile(join(folder, 'linked.png'), 'utf8')).toBe('first image');
});

it('a repeat call keeps each source at its goal path and mirrors the originals as they are now', async () => {
  const options = await fixture();
  const folder = join(options.root, 'pictures'), file = join(options.root, 'notes.txt');
  await mkdir(folder);
  await Promise.all([writeFile(join(folder, 'kept.png'), 'kept'), writeFile(join(folder, 'gone.png'), 'gone'), writeFile(file, 'first')]);
  const words = `Compare ${folder} with ${file}`;
  const first = await stageExternalGoalReferences(words, options);
  await Promise.all([rm(join(folder, 'gone.png')), writeFile(file, 'second')]);
  const again = await stageExternalGoalReferences(words, options);
  expect(again.found.map((reference) => reference.stored)).toEqual(first.found.map((reference) => reference.stored));
  const [savedFolder = '', savedFile = ''] = again.found.flatMap((reference) => reference.stored);
  expect(await readdir(savedFolder)).toEqual(['kept.png']);
  expect(await readFile(savedFile, 'utf8')).toBe('second');
});

it('refuses invalid staging destinations and exposes copy failures to the caller', async () => {
  const options = await fixture();
  const original = join(options.home, 'original.png');
  await writeFile(original, 'input');
  await expect(stageExternalGoalReferences(original, { ...options, goalFiles: 'relative' })).rejects.toThrow('absolute filesystem path');
  await writeFile(options.goalFiles, 'a file cannot contain copies');
  await expect(stageExternalGoalReferences(original, options)).rejects.toThrow();
});

it('a slash word in prose is neither found nor missing, never killing the goal before planning', async () => {
  const options = await fixture();
  const slashCommand = await stageExternalGoalReferences("A typed /merge does not go through it", options);
  expect(slashCommand).toEqual({ found: [], missing: [] });
  const apiRoute = await stageExternalGoalReferences('GET /api/users returns 200', options);
  expect(apiRoute).toEqual({ found: [], missing: [] });
});

it('staging prose with a bare slash word succeeds instead of reporting it as a missing path', async () => {
  const options = await fixture();
  await writeFile(join(options.home, 'reference.txt'), 'owner handover');
  const staged = await stageExternalGoalReferences('A typed /merge does not go through it; use ~/reference.txt.', options);
  expect(staged.missing).toEqual([]);
  expect(staged.found.map((reference) => reference.text)).toEqual(['~/reference.txt']);
  const [saved] = staged.found.flatMap((reference) => reference.stored);
  expect(await readFile(saved ?? '', 'utf8')).toBe('owner handover');
});

it('an apostrophe pair around prose does not swallow a home-relative or absolute external reference as a quoted span', async () => {
  const options = await fixture();
  const atHome = join(options.home, 'x.png');
  const absolute = join(options.root, 'elsewhere.png');
  await Promise.all([writeFile(atHome, 'home image'), writeFile(absolute, 'elsewhere image')]);
  const homeResult = await stageExternalGoalReferences("Don't skip ~/x.png, it's the reference", options);
  expect(homeResult.missing).toEqual([]);
  expect(homeResult.found.map((reference) => reference.matches)).toEqual([[atHome]]);
  const absoluteResult = await stageExternalGoalReferences(`Don't skip ${absolute}, it's the reference`, options);
  expect(absoluteResult.missing).toEqual([]);
  expect(absoluteResult.found.map((reference) => reference.matches)).toEqual([[absolute]]);
});

it('staging an apostrophe-wrapped reference copies the existing file into the goal folder', async () => {
  const options = await fixture();
  const original = join(options.home, 'x.png');
  await writeFile(original, 'home image');
  const staged = await stageExternalGoalReferences("Don't skip ~/x.png, it's the reference", options);
  expect(staged.missing).toEqual([]);
  const stored = staged.found[0]?.stored[0];
  expect(stored?.startsWith(`${options.goalFiles}/`)).toBe(true);
  expect(stored === undefined ? '' : await readFile(stored, 'utf8')).toBe('home image');
});
