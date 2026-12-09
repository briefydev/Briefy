import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { commitFiles, fixtureRepo, gitSync, headSha, tempDir } from '../../workers/fixture.js';
import { diffPathOf, keepDiff } from './kept-diff.js';

it('keeps the whole work of a branch beside its rows, and says why where there is none to keep', async () => {
  const repo = await fixtureRepo({ 'a.ts': 'export const a = 1;\n' }, 'base');
  const base = headSha(repo), live = join(await tempDir(), 'e162-arm.live.jsonl');
  gitSync(repo, ['checkout', '-q', '-b', 'work']);
  await commitFiles(repo, { 'a.ts': 'export const a = 2;\n' }, 'one');
  await commitFiles(repo, { 'b.ts': 'export const b = 1;\n' }, 'two');
  expect(await keepDiff(live, 'h-1-1', { repo, base, branch: 'work' })).toBe('');
  const kept = await readFile(diffPathOf(live, 'h-1-1'), 'utf8');
  expect(kept).toContain('+export const a = 2;');
  expect(kept).toContain('+export const b = 1;');
  expect(await keepDiff(live, 'h-2-1', { repo, base, branch: null })).toBe('no start commit or no branch to read');
  expect(await keepDiff(live, 'h-3-1', { repo, base, branch: 'gone' })).not.toBe('');
});
