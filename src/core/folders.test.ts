// `+ add a folder`'s seeds (plan.md 31.2a): git repos beside the ones the daemon already has, the ones it has
// marked, and no name prompt anywhere — the repo is named after the folder.
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { foldersNear } from './folders.js';

const tree = (): { readonly root: string; readonly known: string } => {
  const root = mkdtempSync(join(tmpdir(), 'briefy-folders-'));
  for (const name of ['p-map', 'p-limit', 'notes', 'personal']) mkdirSync(join(root, name));
  for (const name of ['p-map', 'p-limit', 'personal']) mkdirSync(join(root, name, '.git'));
  mkdirSync(join(root, '.hidden'));
  return { root, known: join(root, 'p-map') };
};

describe('the folders + add a folder offers', () => {
  it('finds the git repos beside the ones the daemon has, and says which it already knows', () => {
    const { root, known } = tree();
    const found = foldersNear([known]);
    expect(found.filter((f) => f.repo).map((f) => f.name)).toEqual(['p-limit', 'personal', 'p-map']);
    expect(found.find((f) => f.name === 'p-map')?.added).toBe(true);
    expect(found.find((f) => f.name === 'p-limit')?.added).toBe(false);
    expect(found.map((f) => f.path)).toContain(join(root, 'notes'));
  });

  it('offers a folder that is no repo, so the card can offer to git init there', () => {
    const { known } = tree();
    expect(foldersNear([known]).find((f) => f.name === 'notes')).toMatchObject({ repo: false, added: false });
  });

  it('never offers a hidden directory, and answers nothing for a path that is not there', () => {
    const { known } = tree();
    expect(foldersNear([known]).some((f) => f.name.startsWith('.'))).toBe(false);
    expect(foldersNear(['/nowhere/at/all'])).toEqual([]);
    expect(foldersNear([])).toEqual([]);
  });
});
