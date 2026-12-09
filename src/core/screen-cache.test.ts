import { describe, expect, it } from 'vitest';
import { blank } from './cell.js';
import { keepScreen, lastScreen } from './screen-cache.js';
import { mkdtempSync, mkdirSync, symlinkSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { paths } from './paths.js';

const snapshot = { folder: '/a/test/folder', theme: 'bone', depth: 'truecolor' as const, grid: { cols: 2, rows: 1, cells: [{ ...blank(''), ch: 'A' }, blank('')] } };

describe('last picture on open', () => {
  it('opens the same folder through its real path or a filesystem alias', () => {
    const root = mkdtempSync(join(paths.home, 'frame-folder-'));
    const folder = join(root, 'actual');
    const alias = join(root, 'alias');
    try {
      mkdirSync(folder); symlinkSync(folder, alias);
      expect(keepScreen({ ...snapshot, folder: alias }).ok).toBe(true);
      expect(lastScreen({ folder, theme: snapshot.theme, depth: snapshot.depth, cols: 2, rows: 1 })).toEqual(snapshot.grid);
      expect(lastScreen({ folder: alias, theme: snapshot.theme, depth: snapshot.depth, cols: 2, rows: 1 })).toEqual(snapshot.grid);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('keeps the drawn picture, with links removed, only for the matching folder and terminal', () => {
    expect(keepScreen({ ...snapshot, grid: { ...snapshot.grid, cells: [{ ...snapshot.grid.cells[0], link: 'https://example.com' }, blank('')] } }).ok).toBe(true);
    const opening = { folder: snapshot.folder, theme: snapshot.theme, depth: snapshot.depth, cols: 2, rows: 1 };
    expect(lastScreen(opening)).toEqual(snapshot.grid);
    expect(lastScreen({ ...opening, folder: '/another/folder' })).toBeNull();
    expect(lastScreen({ ...opening, cols: 3 })).toBeNull();
    expect(lastScreen({ ...opening, theme: 'paper' })).toBeNull();
    expect(lastScreen({ ...opening, depth: 'mono' })).toBeNull();
  });

  it('keeps a picture sent as one string as it keeps one sent cell by cell, and refuses one that does not parse (scale step 1)', () => {
    const { grid, ...rest } = snapshot;
    expect(keepScreen({ ...rest, frame: JSON.stringify(grid) }).ok).toBe(true);
    expect(lastScreen({ folder: snapshot.folder, theme: snapshot.theme, depth: snapshot.depth, cols: 2, rows: 1 })).toEqual(grid);
    expect(keepScreen({ ...rest, frame: '{"cols": 2' }).ok).toBe(false);
  });

  it('refuses terminal controls, malformed grids, and unbounded sizes', () => {
    expect(keepScreen({ ...snapshot, grid: { ...snapshot.grid, cells: [{ ...blank(''), ch: '\u001b]52;c;payload\u0007' }, blank('')] } }).ok).toBe(false);
    expect(keepScreen({ ...snapshot, grid: { ...snapshot.grid, cells: [{ ...blank(''), ch: '\u009b31m' }, blank('')] } }).ok).toBe(false);
    expect(keepScreen({ ...snapshot, grid: { ...snapshot.grid, cells: [] } }).ok).toBe(false);
    expect(keepScreen({ ...snapshot, grid: { ...snapshot.grid, cols: 10000 } }).ok).toBe(false);
  });
});
